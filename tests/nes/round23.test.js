import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONTROLLER_BUTTONS,
  INPUT_RECORDING_VERSION,
  IREM78_CHR_BANK_SIZE,
  IREM78_MAX_CHR_SIZE,
  IREM78_MAX_PRG_SIZE,
  IREM78_PRG_BANK_SIZE,
  InputRecording,
  Mapper75,
  Mapper78,
  NES_SAVE_STATE_VERSION,
  Nes,
  NesCartridge,
  VRC1_CHR_BANK_SIZE,
  VRC1_MAX_CHR_SIZE,
  VRC1_MAX_PRG_SIZE,
  VRC1_PRG_BANK_SIZE,
  computeRomChecksum,
  hashNesState,
  parseInes,
  supportedMappers,
} from '../../systems/nes/index.js';
import {
  buildIremChrRom,
  buildIremRom,
  buildVrc1ChrRom,
  buildVrc1Rom,
} from '../../scripts/make-test-rom.js';
import { bytesEqual, makeInesRom } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

function readRom(file) {
  return new Uint8Array(readFileSync(join(ROM_DIR, file)));
}

function loadRom(file, options = {}) {
  const bytes = readRom(file);
  const cartridge = new NesCartridge(parseInes(bytes));
  return { sys: new Nes(cartridge, options), cartridge, bytes };
}

function signaturePrg(bankSize, banks, base = 0x40) {
  const prg = new Uint8Array(bankSize * banks);
  for (let bank = 0; bank < banks; bank++) {
    prg.fill((base + bank) & 0xff, bank * bankSize, (bank + 1) * bankSize);
  }
  return prg;
}

function signatureChr(bankSize, banks, base = 0x80) {
  const chr = new Uint8Array(bankSize * banks);
  for (let bank = 0; bank < banks; bank++) {
    chr.fill((base + bank) & 0xff, bank * bankSize, (bank + 1) * bankSize);
  }
  return chr;
}

/** Fake cartridge-like object for mapper constructor validation tests. */
function fakeCartridge(overrides = {}) {
  return {
    mapperId: 0,
    mirroring: 'vertical',
    prgRom: new Uint8Array(16384),
    chrRom: new Uint8Array(8192),
    hasChrRam: false,
    chrRam: null,
    header: {},
    ...overrides,
  };
}

test('Round 23 input recording: frames, buttons, per-frame checksums and deterministic replay', () => {
  assert.equal(INPUT_RECORDING_VERSION, 1);
  const { sys } = loadRom('polycore-demo.nes', { headless: true, rewind: false });
  assert.equal(sys.isInputRecording(), false);
  assert.equal(sys.getInputReplayInfo().active, false);
  assert.equal(sys.stopInputRecording(), null);

  const recording = sys.startInputRecording();
  assert.equal(sys.isInputRecording(), true);
  assert.equal(recording, sys.getInputRecording());
  assert.equal(recording.version, 1);
  assert.equal(recording.system, 'nes');
  assert.equal(recording.startFrame, 0);
  assert.deepEqual(recording.devices, ['standard', 'standard']);

  const inputs = [
    CONTROLLER_BUTTONS.A,
    CONTROLLER_BUTTONS.RIGHT,
    CONTROLLER_BUTTONS.RIGHT | CONTROLLER_BUTTONS.B,
    0,
    CONTROLLER_BUTTONS.LEFT,
    CONTROLLER_BUTTONS.START,
    CONTROLLER_BUTTONS.DOWN | CONTROLLER_BUTTONS.UP,
    CONTROLLER_BUTTONS.SELECT,
  ];
  for (let i = 0; i < inputs.length; i++) {
    sys.setController(0, inputs[i]);
    sys.setController(1, i % 2 === 0 ? 0 : CONTROLLER_BUTTONS.UP);
    sys.runFrame();
  }
  assert.equal(sys.isInputRecording(), true, 'recording stays active until stopped');
  const finished = sys.stopInputRecording();
  assert.equal(finished, recording);
  assert.equal(sys.isInputRecording(), false);
  assert.equal(sys.stopInputRecording(), null);

  assert.equal(recording.frames.length, inputs.length);
  for (let i = 0; i < inputs.length; i++) {
    const entry = recording.frames[i];
    assert.equal(entry.frame, i, `entry ${i} frame number`);
    assert.deepEqual(entry.buttons, [inputs[i], i % 2 === 0 ? 0 : CONTROLLER_BUTTONS.UP, 0, 0]);
    assert.match(entry.checksum, /^[0-9a-f]{16}$/, `entry ${i} checksum`);
  }
  assert.deepEqual(recording.entryForFrame(3).buttons, [0, CONTROLLER_BUTTONS.UP, 0, 0]);
  assert.equal(recording.entryForFrame(99), null);
  assert.equal(
    recording.frames[recording.frames.length - 1].checksum,
    hashNesState(sys.serializeState({ forRewind: true })),
    'last frame checksum matches the end-of-frame state hash',
  );

  // JSON round-trip produces a plain recording that still replays exactly.
  const plain = JSON.parse(JSON.stringify(recording));
  assert.equal(plain.version, 1);
  assert.equal(plain.frames.length, inputs.length);
  const restored = InputRecording.from(plain);
  assert.deepEqual(restored.toJSON(), plain);
  assert.equal(restored.frameCount, inputs.length);

  const { sys: fresh } = loadRom('polycore-demo.nes', { headless: true, rewind: false });
  const startInfo = fresh.replayInputRecording(restored);
  assert.equal(startInfo.active, true);
  assert.equal(startInfo.completed, false);
  assert.equal(startInfo.replayStartFrame, 0);
  assert.equal(startInfo.replayEndFrame, inputs.length - 1);
  assert.equal(startInfo.totalFrames, inputs.length);
  for (let i = 0; i < inputs.length; i++) {
    // Manual input before a replayed frame is overwritten by the recording.
    fresh.setController(0, 0xff);
    fresh.runFrame();
    assert.equal(fresh.controllers[0], inputs[i], `frame ${i} replay applied the recorded buttons`);
    assert.equal(fresh.controllers[1], i % 2 === 0 ? 0 : CONTROLLER_BUTTONS.UP);
  }
  const replayInfo = fresh.getInputReplayInfo();
  assert.equal(replayInfo.active, false);
  assert.equal(replayInfo.completed, true);
  assert.equal(replayInfo.ok, true);
  assert.equal(replayInfo.replayedFrames, inputs.length);
  assert.equal(replayInfo.mismatchCount, 0);
  assert.deepEqual(replayInfo.mismatches, []);
  assert.equal(replayInfo.firstMismatch, null);
  assert.equal(replayInfo.currentFrame, inputs.length - 1);
  assert.deepEqual(fresh.serializeState(), sys.serializeState(), 'replay reproduces the recorded run exactly');

  const stopped = fresh.stopInputReplay();
  assert.equal(stopped.active, false);
  assert.equal(stopped.replayedFrames, inputs.length);
  assert.equal(fresh.getInputReplayInfo().active, false);
  assert.equal(fresh.getInputReplayInfo().totalFrames, 0);

  // A wrong checksum is reported (non-strict) or throws (strict).
  const tampered = recording.clone();
  tampered.frames[2].checksum = '0000000000000000';
  const { sys: nonStrict } = loadRom('polycore-demo.nes', { headless: true, rewind: false });
  nonStrict.replayInputRecording(tampered);
  for (let i = 0; i < inputs.length; i++) nonStrict.runFrame();
  const mismatchInfo = nonStrict.getInputReplayInfo();
  assert.equal(mismatchInfo.completed, true);
  assert.equal(mismatchInfo.ok, false);
  assert.equal(mismatchInfo.mismatchCount, 1);
  assert.equal(mismatchInfo.firstMismatch.frame, 2);
  assert.equal(mismatchInfo.firstMismatch.expected, '0000000000000000');
  assert.match(mismatchInfo.firstMismatch.actual, /^[0-9a-f]{16}$/);
  assert.notEqual(mismatchInfo.firstMismatch.actual, '0000000000000000');
  assert.equal(nonStrict.controllers[0], CONTROLLER_BUTTONS.SELECT, 'buttons still replay when checksums differ');

  const { sys: strict } = loadRom('polycore-demo.nes', { headless: true, rewind: false });
  strict.replayInputRecording(tampered, { strict: true });
  strict.runFrame();
  strict.runFrame();
  assert.throws(() => strict.runFrame(), /Input replay checksum mismatch at frame 2: expected 0000000000000000, got [0-9a-f]{16}/);
  const strictInfo = strict.getInputReplayInfo();
  assert.equal(strictInfo.active, false);
  assert.equal(strictInfo.completed, true);
  assert.equal(strictInfo.mismatchCount, 1);
  assert.equal(strictInfo.strict, true);

  // verify: false skips the checksum comparison.
  const { sys: unverified } = loadRom('polycore-demo.nes', { headless: true, rewind: false });
  unverified.replayInputRecording(tampered, { verify: false });
  for (let i = 0; i < inputs.length; i++) unverified.runFrame();
  assert.equal(unverified.getInputReplayInfo().ok, true);
  assert.equal(unverified.getInputReplayInfo().mismatchCount, 0);

  // Recording/replay exclusivity and clear validation errors.
  sys.startInputRecording();
  assert.throws(() => sys.replayInputRecording(recording), /Stop the input recording before starting a replay/);
  sys.stopInputRecording();
  const { sys: busy } = loadRom('polycore-demo.nes', { headless: true, rewind: false });
  busy.replayInputRecording(recording);
  assert.throws(() => busy.startInputRecording(), /Cannot start an input recording while an input replay is active/);
  busy.stopInputReplay();
  assert.throws(() => InputRecording.from({ system: 'gb', frames: [] }), /Not an NES input recording/);
  assert.throws(() => InputRecording.from({ version: 99, frames: [] }), /Unsupported NES input recording version 99/);
  assert.throws(
    () => sys.replayInputRecording({ version: 1, system: 'nes', frames: [] }),
    /NES input recording has no frames/,
  );
  assert.throws(() => sys.replayInputRecording(recording, { startFrame: 100 }), /no frames from frame 100/);
  assert.throws(() => InputRecording.from({ frames: [{ frame: -1, buttons: [0] }] }), /invalid frame number/);
  assert.throws(() => InputRecording.from({ frames: [{ frame: 0, buttons: [0x100] }] }), /invalid button mask/);
  assert.throws(() => InputRecording.from({ frames: [{ frame: 0, buttons: [0], checksum: 'xyz' }] }), /invalid checksum/);
});

test('Round 23 save states: version and ROM checksum are enforced with clear errors', () => {
  assert.equal(NES_SAVE_STATE_VERSION, 2);
  const { sys, cartridge } = loadRom('polycore-demo.nes', { headless: true, rewind: { frames: 4 } });
  for (let i = 0; i < 2; i++) sys.runFrame();
  const state = sys.serializeState();
  assert.equal(state.version, NES_SAVE_STATE_VERSION);
  assert.match(state.romChecksum, /^[0-9a-f]{16}$/);
  assert.equal(sys.romChecksum, state.romChecksum);
  assert.equal(state.romChecksum, computeRomChecksum(cartridge));
  assert.equal(computeRomChecksum(cartridge), state.romChecksum, 'ROM checksum is cached per cartridge');
  const rewindState = sys.serializeState({ forRewind: true });
  assert.equal(rewindState.version, NES_SAVE_STATE_VERSION);
  assert.equal(rewindState.romChecksum, state.romChecksum);

  // Same ROM (even after a JSON round trip) loads normally.
  const { sys: twin } = loadRom('polycore-demo.nes', { headless: true, rewind: false });
  twin.deserializeState(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(twin.serializeState(), state);

  // Modified ROM bytes change the checksum.
  const modified = readRom('polycore-demo.nes');
  modified[16] ^= 0xff;
  const modifiedChecksum = computeRomChecksum(new NesCartridge(parseInes(modified)));
  assert.notEqual(modifiedChecksum, state.romChecksum);

  // A different ROM is rejected before anything is restored.
  const { sys: other } = loadRom('polycore-example.nes', { headless: true, rewind: false });
  assert.notEqual(other.romChecksum, state.romChecksum);
  const otherBefore = other.serializeState();
  assert.throws(
    () => other.deserializeState(state),
    /NES save state belongs to a different ROM \(state checksum [0-9a-f]{16}, current ROM checksum [0-9a-f]{16}\)/,
  );
  assert.deepEqual(other.serializeState(), otherBefore, 'rejected state leaves the system untouched');

  // Wrong, missing or non-numeric versions and missing/mismatched checksums.
  const before = sys.serializeState();
  assert.throws(() => sys.deserializeState({ ...state, version: 3 }), /Unsupported NES save state version 3 \(expected 2\)/);
  assert.equal(state.block.tag, 'NES2');
  assert.equal(state.block.version, 1);
  assert.equal(state.block.length, Buffer.byteLength(JSON.stringify(state.block.payload), 'utf8'));
  const { version: _version, ...noVersion } = state;
  assert.throws(() => sys.deserializeState(noVersion), /Unsupported NES save state version \(missing\) \(expected 2\)/);
  assert.throws(() => sys.deserializeState({ ...state, version: '2' }), /Unsupported NES save state version 2 \(expected 2\)/);
  const { romChecksum: _checksum, ...noChecksum } = state;
  assert.throws(() => sys.deserializeState(noChecksum), /NES save state is missing the ROM checksum/);
  assert.throws(() => sys.deserializeState({ ...state, romChecksum: '' }), /missing the ROM checksum/);
  assert.throws(
    () => sys.deserializeState({ ...state, romChecksum: '0000000000000000' }),
    /belongs to a different ROM/,
  );
  assert.deepEqual(sys.serializeState(), before, 'failed loads never mutate the system');

  // Internal rewind snapshots carry the same version/checksum and still restore.
  sys.runFrame();
  const afterFrame3 = sys.serializeState();
  sys.runFrame();
  assert.equal(sys.rewindFrames(1), 1);
  assert.equal(sys.serializeState().frameCount, 3);
  assert.deepEqual(sys.serializeState(), afterFrame3);
});

test('Round 23 rewind and input recording: rewind, replay and full replay give the same state', () => {
  const { sys } = loadRom('polycore-demo.nes', { headless: true, rewind: { frames: 24 } });
  const recording = sys.startInputRecording();
  const inputs = [];
  for (let i = 0; i < 12; i++) {
    const mask = (i % 3 === 0 ? CONTROLLER_BUTTONS.RIGHT : 0) |
      (i % 3 === 1 ? CONTROLLER_BUTTONS.A | CONTROLLER_BUTTONS.LEFT : 0) |
      (i % 3 === 2 ? CONTROLLER_BUTTONS.B | CONTROLLER_BUTTONS.DOWN : 0);
    inputs.push(mask);
    sys.setController(0, mask);
    sys.runFrame();
  }
  sys.stopInputRecording();
  assert.equal(recording.frames.length, 12);
  assert.equal(sys.frameCount, 12);
  const finalState = sys.serializeState();
  const finalFramebuffer = Buffer.from(sys.framebuffer);

  // Rewind five frames: the state matches the recorded checksum of frame 6.
  assert.equal(sys.rewindFrames(5), 5);
  assert.equal(sys.frameCount, 7);
  assert.equal(
    hashNesState(sys.serializeState({ forRewind: true })),
    recording.frames[6].checksum,
    'rewound state equals the recorded end-of-frame-6 checksum',
  );

  // Replaying from the rewound point lines up by frameCount and reproduces
  // every checksum and the identical final state/framebuffer.
  const replay = sys.replayInputRecording(recording);
  assert.equal(replay.replayStartFrame, 7);
  assert.equal(replay.replayEndFrame, 11);
  assert.equal(replay.totalFrames, 5);
  for (let i = 0; i < 5; i++) {
    sys.setController(0, 0); // replay must apply the recorded mask itself
    sys.runFrame();
    assert.equal(sys.controllers[0], inputs[7 + i], `replayed frame ${7 + i} uses the recorded buttons`);
  }
  const info = sys.getInputReplayInfo();
  assert.equal(info.active, false);
  assert.equal(info.completed, true);
  assert.equal(info.ok, true);
  assert.equal(info.replayedFrames, 5);
  assert.equal(info.mismatchCount, 0);
  assert.deepEqual(sys.serializeState(), finalState, 'rewind + replay reproduces the original final state');
  assert.equal(Buffer.compare(Buffer.from(sys.framebuffer), finalFramebuffer), 0, 'framebuffer matches too');

  // Rewind all the way back to the start and replay the whole recording.
  assert.equal(sys.rewindFrames(100), 12, 'initial state plus twelve frames are in the rewind buffer');
  assert.equal(sys.frameCount, 0);
  assert.equal(sys.canRewind, false);
  const fullReplay = sys.replayInputRecording(recording);
  assert.equal(fullReplay.replayStartFrame, 0);
  assert.equal(fullReplay.replayEndFrame, 11);
  assert.equal(fullReplay.totalFrames, 12);
  for (let i = 0; i < 12; i++) sys.runFrame();
  const fullInfo = sys.getInputReplayInfo();
  assert.equal(fullInfo.completed, true);
  assert.equal(fullInfo.ok, true);
  assert.equal(fullInfo.replayedFrames, 12);
  assert.equal(fullInfo.mismatchCount, 0);
  assert.deepEqual(sys.serializeState(), finalState, 'full replay after rewind matches the recorded run');
  assert.equal(Buffer.compare(Buffer.from(sys.framebuffer), finalFramebuffer), 0);
});

test('Round 23 Mapper 75 (Konami VRC1): PRG/CHR banking, mirroring and test ROM', () => {
  assert.ok(supportedMappers().includes(75));
  assert.equal(VRC1_PRG_BANK_SIZE, 8192);
  assert.equal(VRC1_CHR_BANK_SIZE, 4096);
  assert.equal(VRC1_MAX_PRG_SIZE, 128 * 1024);
  assert.equal(VRC1_MAX_CHR_SIZE, 128 * 1024);

  const prg = signaturePrg(8192, 16, 0x40);
  const chr = signatureChr(4096, 32, 0x80);
  const cartridge = new NesCartridge(parseInes(makeInesRom({
    mapper: 75,
    prg,
    chr,
    mirroring: 'vertical',
  })));
  const mapper = new Mapper75(cartridge);
  assert.equal(mapper.id, 75);
  assert.equal(mapper.name, 'VRC1');
  assert.equal(mapper.prgBanks, 16);
  assert.equal(mapper.chrBanks, 32);
  assert.equal(mapper.fourScreen, false);
  assert.equal(mapper.mirroring, 'vertical');

  // Reset: all three switchable windows use bank 0, the last bank is fixed.
  assert.equal(mapper.cpuRead(0x8000), 0x40);
  assert.equal(mapper.cpuRead(0xa000), 0x40);
  assert.equal(mapper.cpuRead(0xc000), 0x40);
  assert.equal(mapper.cpuRead(0xe000), 0x4f);
  assert.equal(mapper.cpuRead(0xffff), 0x4f);

  // $8000/$A000/$C000 select the three 8 KiB windows; 4-bit registers wrap.
  mapper.cpuWrite(0x8000, 0x02);
  mapper.cpuWrite(0xa000, 0x05);
  mapper.cpuWrite(0xc000, 0x07);
  assert.equal(mapper.cpuRead(0x8000), 0x42);
  assert.equal(mapper.cpuRead(0x9fff), 0x42);
  assert.equal(mapper.cpuRead(0xa000), 0x45);
  assert.equal(mapper.cpuRead(0xc000), 0x47);
  assert.equal(mapper.cpuRead(0xe000), 0x4f, '$E000 stays fixed');
  mapper.cpuWrite(0x8000, 0x13);
  assert.equal(mapper.prgBank0, 3, 'only the low nibble is stored');
  assert.equal(mapper.cpuRead(0x8000), 0x43);
  mapper.cpuWrite(0xa000, 0xff);
  mapper.cpuWrite(0xc000, 0x0e);
  assert.equal(mapper.cpuRead(0xa000), 0x4f);
  assert.equal(mapper.cpuRead(0xc000), 0x4e);
  mapper.cpuWrite(0xb000, 0x00);
  mapper.cpuWrite(0xd000, 0x00);
  assert.equal(mapper.cpuRead(0x8000), 0x43, 'unmapped $B000/$D000 writes are ignored');

  // CHR low nibbles at $E000/$F000 and high bits in $9000 bits 1/2.
  mapper.cpuWrite(0xe000, 0x03);
  mapper.cpuWrite(0xf000, 0x05);
  mapper.cpuWrite(0x9000, 0x00);
  assert.equal(mapper.mirroring, 'vertical');
  assert.equal(mapper.ppuRead(0x0000), 0x83);
  assert.equal(mapper.ppuRead(0x0fff), 0x83);
  assert.equal(mapper.ppuRead(0x1000), 0x85);
  assert.equal(mapper.ppuRead(0x1fff), 0x85);
  mapper.cpuWrite(0x9000, 0x02);
  assert.equal(mapper.chrBank0, 0x13);
  assert.equal(mapper.chrBank1, 0x05);
  assert.equal(mapper.ppuRead(0x0000), 0x93);
  assert.equal(mapper.ppuRead(0x1000), 0x85);
  mapper.cpuWrite(0x9000, 0x04);
  assert.equal(mapper.chrBank0, 0x03);
  assert.equal(mapper.chrBank1, 0x15);
  assert.equal(mapper.ppuRead(0x0000), 0x83);
  assert.equal(mapper.ppuRead(0x1000), 0x95);
  assert.equal(mapper.ppuRead(0x1fff), 0x95);
  mapper.cpuWrite(0x9000, 0x06);
  assert.equal(mapper.ppuRead(0x0000), 0x93);
  assert.equal(mapper.ppuRead(0x1000), 0x95);
  mapper.cpuWrite(0xe000, 0xff);
  mapper.cpuWrite(0xf000, 0xfa);
  assert.equal(mapper.chrBank0, 0x1f, 'low nibble masked, high bit kept');
  assert.equal(mapper.chrBank1, 0x1a);
  assert.equal(mapper.ppuRead(0x0000), 0x9f);
  assert.equal(mapper.ppuRead(0x1000), 0x9a);

  // $9000 bit 0 switches H/V; bits 3-7 are ignored and high CHR bits stay.
  mapper.cpuWrite(0x9000, 0x07);
  assert.equal(mapper.mirroring, 'horizontal');
  assert.equal(mapper.chrBank0, 0x1f);
  assert.equal(mapper.chrBank1, 0x1a);
  assert.equal(mapper.ppuRead(0x0000), 0x9f);
  mapper.cpuWrite(0x9000, 0xfe);
  assert.equal(mapper.mirroring, 'vertical', 'bit 0 clear, upper bits ignored');
  assert.equal(mapper.chrBank0, 0x1f);
  assert.equal(mapper.chrBank1, 0x1a);

  // No PRG RAM: $6000-$7FFF reads open bus and ignores writes.
  mapper.openBus = () => 0xab;
  mapper.cpuWrite(0x6000, 0x55);
  assert.equal(mapper.cpuRead(0x6000), 0xab);
  assert.equal(mapper.cpuRead(0x7fff), 0xab);
  assert.equal(mapper.cpuRead(0x4020), 0xab);

  // Save state keeps all banks and mirroring.
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.chrBank0, 0x1f);
  assert.equal(state.mirroring, 'vertical');
  const restored = new Mapper75(cartridge);
  restored.loadState(state);
  assert.equal(restored.cpuRead(0x8000), mapper.cpuRead(0x8000));
  assert.equal(restored.cpuRead(0xa000), mapper.cpuRead(0xa000));
  assert.equal(restored.cpuRead(0xc000), mapper.cpuRead(0xc000));
  assert.equal(restored.ppuRead(0x0000), 0x9f);
  assert.equal(restored.ppuRead(0x1000), 0x9a);
  assert.equal(restored.mirroring, 'vertical');
  const legacy = new Mapper75(cartridge);
  legacy.loadState({ prgBank0: 1, chrLow0: 2, chrHigh0: 1, mirroring: 'horizontal' });
  assert.equal(legacy.cpuRead(0x8000), 0x41);
  assert.equal(legacy.chrBank0, 0x12);
  assert.equal(legacy.mirroring, 'horizontal');

  // 4-screen boards ignore the mirroring bit.
  const fourScreen = new Mapper75(new NesCartridge(parseInes(makeInesRom({
    mapper: 75,
    prg,
    chr,
    fourScreen: true,
  }))));
  assert.equal(fourScreen.fourScreen, true);
  assert.equal(fourScreen.mirroring, 'four');
  fourScreen.cpuWrite(0x9000, 0x01);
  assert.equal(fourScreen.mirroring, 'four');
  fourScreen.cpuWrite(0x9000, 0x00);
  assert.equal(fourScreen.mirroring, 'four');

  // CHR RAM is accepted and banked in 4 KiB windows.
  const chrRamCart = new NesCartridge(parseInes(makeInesRom({
    mapper: 75,
    prg,
    chr: new Uint8Array(0),
    mirroring: 'vertical',
  })));
  assert.equal(chrRamCart.hasChrRam, true);
  const ramMapper = new Mapper75(chrRamCart);
  assert.equal(ramMapper.chrBanks, 2);
  ramMapper.cpuWrite(0xe000, 0x01);
  ramMapper.cpuWrite(0xf000, 0x00);
  ramMapper.cpuWrite(0x9000, 0x00);
  ramMapper.ppuWrite(0x0000, 0x42);
  assert.equal(chrRamCart.chrRam[4096], 0x42);
  assert.equal(ramMapper.ppuRead(0x0000), 0x42);
  assert.equal(ramMapper.ppuRead(0x1000), 0x00);

  // Validation errors.
  assert.throws(
    () => new Mapper75(fakeCartridge({ mapperId: 75, prgRom: new Uint8Array(5 * 8192 + 1) })),
    /VRC1 needs PRG ROM in 8 KiB banks/,
  );
  assert.throws(
    () => new Mapper75(fakeCartridge({ mapperId: 75, prgRom: new Uint8Array(18 * 8192) })),
    /VRC1 supports at most 128 KiB PRG ROM/,
  );
  assert.throws(
    () => new Mapper75(fakeCartridge({ mapperId: 75, chrRom: new Uint8Array(4096 + 1) })),
    /VRC1 needs CHR ROM in 4 KiB banks or CHR RAM/,
  );
  assert.throws(
    () => new Mapper75(fakeCartridge({ mapperId: 75, chrRom: new Uint8Array(33 * 4096) })),
    /VRC1 supports at most 128 KiB CHR ROM/,
  );

  // Own test ROM: iNES mapper 75, 128 KiB PRG, 128 KiB CHR, markers and state.
  const rom = loadRom('polycore-vrc1.nes');
  assert.equal(rom.cartridge.header.format, 'iNES');
  assert.equal(rom.cartridge.header.mapper, 75);
  assert.equal(rom.cartridge.submapper, 0);
  assert.equal(rom.cartridge.prgRom.length, 131072);
  assert.equal(rom.cartridge.chrRom.length, 131072);
  assert.equal(bytesEqual(buildVrc1Rom(), rom.bytes), true, 'VRC1 ROM matches generator');
  assert.equal(bytesEqual(buildVrc1ChrRom(), rom.cartridge.chrRom), true, 'VRC1 CHR matches generator');
  for (let i = 0; i < 8; i++) rom.sys.runFrame();
  assert.equal(rom.sys.mapper.name, 'VRC1');
  assert.equal(rom.sys.mapper.id, 75);
  assert.deepEqual(Array.from(rom.sys.ram.subarray(0, 5)), [0x5e, 1, 1, 1, 0x9a]);
  assert.equal(rom.sys.mapper.prgBank0, 2);
  assert.equal(rom.sys.mapper.prgBank1, 5);
  assert.equal(rom.sys.mapper.prgBank2, 7);
  assert.equal(rom.sys.mapper.chrBank0, 0x0f);
  assert.equal(rom.sys.mapper.chrBank1, 0x0a);
  assert.equal(rom.sys.mapper.mirroring, 'vertical');
  const serialized = JSON.parse(JSON.stringify(rom.sys.serializeState()));
  const restoredRom = loadRom('polycore-vrc1.nes');
  restoredRom.sys.deserializeState(serialized);
  assert.deepEqual(Array.from(restoredRom.sys.ram.subarray(0, 5)), [0x5e, 1, 1, 1, 0x9a]);
  assert.equal(restoredRom.sys.mapper.cpuRead(0x8000), rom.sys.mapper.cpuRead(0x8000));
  assert.equal(restoredRom.sys.mapper.ppuRead(0x0000), rom.sys.mapper.ppuRead(0x0000));
});

test('Round 23 Mapper 78 (Irem Holy Diver/Uchuusen): bus conflicts, banking, mirroring and test ROM', () => {
  assert.ok(supportedMappers().includes(78));
  assert.equal(IREM78_PRG_BANK_SIZE, 16384);
  assert.equal(IREM78_CHR_BANK_SIZE, 8192);
  assert.equal(IREM78_MAX_PRG_SIZE, 128 * 1024);
  assert.equal(IREM78_MAX_CHR_SIZE, 128 * 1024);

  // 8 x 16 KiB PRG (signature byte at each bank start, rest $FF for safe
  // bus-conflict writes), 16 x 8 KiB CHR marked $80+bank.
  const prg = new Uint8Array(8 * 16384).fill(0xff);
  for (let bank = 0; bank < 8; bank++) prg[bank * 16384] = 0x40 + bank;
  const chr = signatureChr(8192, 16, 0x80);
  const cartridge = new NesCartridge(parseInes(makeInesRom({
    mapper: 78,
    prg,
    chr,
    nes2: true,
    submapper: 3,
    mirroring: 'horizontal',
  })));
  const mapper = new Mapper78(cartridge);
  assert.equal(mapper.id, 78);
  assert.equal(mapper.name, 'Irem');
  assert.equal(mapper.game, 'holyDiver');
  assert.equal(mapper.prgBanks, 8);
  assert.equal(mapper.chrBanks, 16);
  assert.equal(mapper.mirroring, 'horizontal');
  assert.equal(mapper.cpuRead(0x8000), 0x40);
  assert.equal(mapper.cpuRead(0xc000), 0x47, 'last 16 KiB bank fixed at $C000');
  assert.equal(mapper.cpuRead(0xffff), 0xff, 'rest of the fixed bank is the test pattern');

  // Bus conflict: $8000 has $40, so writing $42 latches $40 (CHR bank 4).
  mapper.cpuWrite(0x8000, 0x42);
  assert.equal(mapper.bankSelect, 0x40);
  assert.equal(mapper.prgBank, 0);
  assert.equal(mapper.mirrorBit, 0);
  assert.equal(mapper.chrBank, 4);
  assert.equal(mapper.ppuRead(0x0000), 0x84);
  // A $FF byte in the same window lets the full value through.
  mapper.cpuWrite(0x8100, 0x02);
  assert.equal(mapper.bankSelect, 0x02);
  assert.equal(mapper.cpuRead(0x8000), 0x42);
  assert.equal(mapper.cpuRead(0xbfff), 0xff, 'bank 2 uses the $FF pattern after its signature byte');
  assert.equal(mapper.cpuRead(0xc000), 0x47, 'fixed bank unaffected');
  mapper.cpuWrite(0x8100, 0x05);
  assert.equal(mapper.cpuRead(0x8000), 0x45);
  mapper.cpuWrite(0x8100, 0x03);
  assert.equal(mapper.cpuRead(0x8000), 0x43);

  // CHR bank bits 4-7 (8 KiB at PPU $0000-$1FFF).
  mapper.cpuWrite(0x8100, 0x50);
  assert.equal(mapper.chrBank, 5);
  assert.equal(mapper.ppuRead(0x0000), 0x85);
  assert.equal(mapper.ppuRead(0x1fff), 0x85);
  mapper.cpuWrite(0x8100, 0xa0);
  assert.equal(mapper.ppuRead(0x0000), 0x8a);
  mapper.cpuWrite(0x8100, 0xf3);
  assert.equal(mapper.chrBank, 15);
  assert.equal(mapper.prgBank, 3);
  assert.equal(mapper.mirrorBit, 0);
  assert.equal(mapper.ppuRead(0x0000), 0x8f);
  assert.equal(mapper.cpuRead(0x8000), 0x43);

  // Holy Diver mirroring: bit 3 = 0 horizontal, 1 vertical.
  mapper.cpuWrite(0x8100, 0x08);
  assert.equal(mapper.mirrorBit, 1);
  assert.equal(mapper.mirroring, 'vertical');
  mapper.cpuWrite(0x8100, 0x00);
  assert.equal(mapper.mirroring, 'horizontal');

  // Save state round-trip, plus a state without bankSelect.
  mapper.cpuWrite(0x8100, 0xb9);
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.bankSelect, 0xb9);
  assert.equal(state.game, 'holyDiver');
  const restored = new Mapper78(cartridge);
  restored.loadState(state);
  assert.equal(restored.bankSelect, 0xb9);
  assert.equal(restored.prgBank, 1);
  assert.equal(restored.chrBank, 11);
  assert.equal(restored.mirrorBit, 1);
  assert.equal(restored.mirroring, 'vertical');
  assert.equal(restored.cpuRead(0x8000), mapper.cpuRead(0x8000));
  assert.equal(restored.ppuRead(0x0000), mapper.ppuRead(0x0000));
  const partial = new Mapper78(cartridge);
  partial.loadState({ prgBank: 2, chrBank: 5, mirrorBit: 0, mirroring: 'horizontal' });
  assert.equal(partial.bankSelect, 0x52);
  assert.equal(partial.cpuRead(0x8000), 0x42);
  assert.equal(partial.ppuRead(0x0000), 0x85);
  assert.equal(partial.mirroring, 'horizontal');

  // Uchuusen (NES 2.0 submapper 1): single-screen A/B mirroring.
  const uchuusen = new Mapper78(new NesCartridge(parseInes(makeInesRom({
    mapper: 78,
    prg,
    chr,
    nes2: true,
    submapper: 1,
    mirroring: 'horizontal',
  }))));
  assert.equal(uchuusen.game, 'uchuusen');
  assert.equal(uchuusen.mirroring, 'single');
  uchuusen.cpuWrite(0x8100, 0x08);
  assert.equal(uchuusen.mirroring, 'single-high');
  uchuusen.cpuWrite(0x8100, 0x00);
  assert.equal(uchuusen.mirroring, 'single');

  // iNES heuristic: four-screen header flag selects Holy Diver, otherwise
  // the default is Uchuusen (single-screen A/B).
  const holyInes = new Mapper78(new NesCartridge(parseInes(makeInesRom({
    mapper: 78,
    prg,
    chr,
    fourScreen: true,
  }))));
  assert.equal(holyInes.game, 'holyDiver');
  assert.equal(holyInes.mirroring, 'horizontal');
  holyInes.cpuWrite(0x8100, 0x08);
  assert.equal(holyInes.mirroring, 'vertical');
  const cosmoInes = new Mapper78(new NesCartridge(parseInes(makeInesRom({
    mapper: 78,
    prg,
    chr,
    mirroring: 'vertical',
  }))));
  assert.equal(cosmoInes.game, 'uchuusen');
  assert.equal(cosmoInes.mirroring, 'single');

  // CHR RAM is accepted and banked in 8 KiB windows.
  const chrRamCart = new NesCartridge(parseInes(makeInesRom({
    mapper: 78,
    prg,
    chr: new Uint8Array(0),
  })));
  assert.equal(chrRamCart.hasChrRam, true);
  const ramMapper = new Mapper78(chrRamCart);
  assert.equal(ramMapper.chrBanks, 1);
  ramMapper.ppuWrite(0x0123, 0x5a);
  assert.equal(ramMapper.ppuRead(0x0123), 0x5a);

  // Validation errors.
  assert.throws(
    () => new Mapper78(fakeCartridge({ mapperId: 78, prgRom: new Uint8Array(16384 + 1) })),
    /Irem \(mapper 78\) needs PRG ROM in 16 KiB banks/,
  );
  assert.throws(
    () => new Mapper78(fakeCartridge({ mapperId: 78, prgRom: new Uint8Array(9 * 16384) })),
    /Irem \(mapper 78\) supports at most 128 KiB PRG ROM/,
  );
  assert.throws(
    () => new Mapper78(fakeCartridge({ mapperId: 78, chrRom: new Uint8Array(8192 + 1) })),
    /Irem \(mapper 78\) needs CHR ROM in 8 KiB banks or CHR RAM/,
  );
  assert.throws(
    () => new Mapper78(fakeCartridge({ mapperId: 78, chrRom: new Uint8Array(17 * 8192) })),
    /Irem \(mapper 78\) supports at most 128 KiB CHR ROM/,
  );

  // Own test ROM: NES 2.0 mapper 78 submapper 3 (Holy Diver), markers/state.
  const rom = loadRom('polycore-irem.nes');
  assert.equal(rom.cartridge.header.format, 'NES 2.0');
  assert.equal(rom.cartridge.header.mapper, 78);
  assert.equal(rom.cartridge.submapper, 3);
  assert.equal(rom.cartridge.prgRom.length, 131072);
  assert.equal(rom.cartridge.chrRom.length, 131072);
  assert.equal(bytesEqual(buildIremRom(), rom.bytes), true, 'Irem ROM matches generator');
  assert.equal(bytesEqual(buildIremChrRom(), rom.cartridge.chrRom), true, 'Irem CHR matches generator');
  for (let i = 0; i < 8; i++) rom.sys.runFrame();
  assert.equal(rom.sys.mapper.name, 'Irem');
  assert.equal(rom.sys.mapper.id, 78);
  assert.equal(rom.sys.mapper.game, 'holyDiver');
  assert.deepEqual(Array.from(rom.sys.ram.subarray(0, 5)), [0x5e, 1, 1, 1, 0x8f]);
  assert.equal(rom.sys.mapper.bankSelect, 0x08);
  assert.equal(rom.sys.mapper.prgBank, 0);
  assert.equal(rom.sys.mapper.chrBank, 0);
  assert.equal(rom.sys.mapper.mirrorBit, 1);
  assert.equal(rom.sys.mapper.mirroring, 'vertical');
  const serialized = JSON.parse(JSON.stringify(rom.sys.serializeState()));
  const restoredRom = loadRom('polycore-irem.nes');
  restoredRom.sys.deserializeState(serialized);
  assert.deepEqual(Array.from(restoredRom.sys.ram.subarray(0, 5)), [0x5e, 1, 1, 1, 0x8f]);
  assert.equal(restoredRom.sys.mapper.mirroring, 'vertical');
  assert.equal(restoredRom.sys.mapper.cpuRead(0x8000), rom.sys.mapper.cpuRead(0x8000));
  assert.equal(restoredRom.sys.mapper.ppuRead(0x0000), rom.sys.mapper.ppuRead(0x0000));
});
