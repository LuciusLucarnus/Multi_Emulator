import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Nes } from '../../systems/nes/Nes.js';
import { Mapper85 } from '../../systems/nes/Mapper85.js';
import { Vrc7Audio, Vrc7Opll } from '../../systems/nes/Vrc7Opll.js';
import {
  NES_SAVE_STATE_VERSION,
  NES_SAVE_STATE_LEGACY_VERSION,
  NES_SAVE_STATE_BLOCK_TAG,
  NES_SAVE_STATE_BLOCK_VERSION,
  NES_CPU_BUS_TRACE_BITS,
  NES_CPU_BUS_TRACE_HEX_LENGTH,
  hashNesState,
  packNesBusTrace,
  unpackNesBusTrace,
} from '../../systems/nes/index.js';
import {
  ROUND31_ROMS,
  buildSavestateMidframeRom,
  buildSavestateDmcRom,
  buildSavestateIrqRom,
  buildVrc7FmRom,
  buildMapper247BankingRom,
} from '../../scripts/round31-roms.js';
import { bytesEqual } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

function loadRom(file, options = {}) {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, file)));
  const cartridge = new NesCartridge(parseInes(bytes));
  return { sys: new Nes(cartridge, { rewind: false, ...options }), cartridge, bytes };
}

test('Round 31 test ROMs: builders match checked-in files, headers and markers', () => {
  const builders = new Map(ROUND31_ROMS);
  assert.deepEqual([...builders.keys()], [
    'polycore-savestate-midframe.nes',
    'polycore-savestate-dmc.nes',
    'polycore-savestate-irq.nes',
    'polycore-vrc7-fm.nes',
    'polycore-mapper247-banking.nes',
  ]);
  for (const [file, build] of ROUND31_ROMS) {
    const expected = new Uint8Array(readFileSync(join(ROM_DIR, file)));
    assert.equal(bytesEqual(build(), expected), true, `${file} builder matches checked-in ROM`);
  }
  assert.equal(bytesEqual(buildSavestateMidframeRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-savestate-midframe.nes')))), true);
  assert.equal(bytesEqual(buildSavestateDmcRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-savestate-dmc.nes')))), true);
  assert.equal(bytesEqual(buildSavestateIrqRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-savestate-irq.nes')))), true);
  assert.equal(bytesEqual(buildVrc7FmRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-vrc7-fm.nes')))), true);
  assert.equal(bytesEqual(buildMapper247BankingRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-mapper247-banking.nes')))), true);

  const expectations = [
    ['polycore-savestate-midframe.nes', 'iNES', 0, 0, 32 * 1024, 8 * 1024, [0x5e, 1]],
    ['polycore-savestate-dmc.nes', 'iNES', 0, 0, 32 * 1024, 8 * 1024, [0x5e, 1, 1, 0xd0]],
    ['polycore-savestate-irq.nes', 'iNES', 4, 0, 128 * 1024, 64 * 1024, [0x5e, 1, 1, 0xd0]],
    ['polycore-vrc7-fm.nes', 'NES 2.0', 85, 2, 128 * 1024, 64 * 1024, [0x5e, 1, 1, 0xd0]],
    ['polycore-mapper247-banking.nes', 'iNES', 247, 0, 128 * 1024, 32 * 1024, [0x5e, 1, 1, 1, 1, 0xd0]],
  ];
  for (const [file, format, mapperId, submapper, prgSize, chrSize, markers] of expectations) {
    const { cartridge, bytes } = loadRom(file);
    assert.equal(cartridge.format, format, `${file} format`);
    assert.equal(cartridge.mapperId, mapperId, `${file} mapper`);
    assert.equal(cartridge.submapper, submapper, `${file} submapper`);
    assert.equal(cartridge.prgRom.length, prgSize, `${file} PRG size`);
    assert.equal(cartridge.chrRom.length, chrSize, `${file} CHR size`);
    assert.equal(bytes.length, 16 + prgSize + chrSize, `${file} file size`);
    const { sys } = loadRom(file, { headless: true });
    for (let i = 0; i < 12; i++) sys.runFrame();
    assert.deepEqual(Array.from(sys.ram.subarray(0, markers.length)), markers, `${file} markers`);
  }
});

test('Round 31 ROMs: mapper behaviour behind the self-tests (MMC3 IRQ, VRC7a OPLL, mapper 247)', () => {
  const irq = loadRom('polycore-savestate-irq.nes', { headless: true });
  for (let i = 0; i < 12; i++) irq.sys.runFrame();
  assert.equal(irq.sys.mapper.name, 'MMC3');
  assert.equal(irq.sys.mapper.irqEnabled, true);
  assert.ok(irq.sys.ram[0x10] >= 3, 'MMC3 IRQ handler ran repeatedly');
  assert.ok(Number.isFinite(irq.sys.apu.pulse1.output));

  const vrc7 = loadRom('polycore-vrc7-fm.nes', { headless: true });
  for (let i = 0; i < 12; i++) vrc7.sys.runFrame();
  assert.equal(vrc7.sys.mapper.variant, 'VRC7a');
  assert.equal(vrc7.sys.mapper.audioSupported, true);
  assert.deepEqual(Array.from(vrc7.sys.mapper.audio.patchBytes), [0x21, 0x21, 0x0a, 0x07, 0xf0, 0xf0, 0x2f, 0x0f]);
  assert.deepEqual(
    Array.from(vrc7.sys.mapper.audio.channels, (channel) => [channel.instrument, channel.trigger, channel.regInstrumentVolume]),
    [[0, true, 0x00], [1, true, 0x12], [2, true, 0x21], [3, true, 0x3f], [4, true, 0x40], [5, true, 0x51]],
  );
  assert.equal(vrc7.sys.mapper.audio.testRegister, 0);
  assert.equal(vrc7.sys.mapper.audioRejectedWrites, 0, 'all ROM writes respected 6/42-cycle windows');
  assert.equal(vrc7.sys.mapper.audioMix.vrc7ActiveChannels, 6);
  assert.ok(vrc7.sys.mapper.audioMix.vrc7Level > 0.1, 'all six OPLL channels produce output');
  assert.ok(Math.abs(vrc7.sys.mapper.audioMix.vrc7Mix) > 1e-6);
  const mix = vrc7.sys.mapper.audioMix;
  const sum = mix.vrc7Channels.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(mix.vrc7Mix - sum / 6) < 1e-12, 'VRC7 mix is the signed six-channel mean');

  const m247 = loadRom('polycore-mapper247-banking.nes', { headless: true });
  for (let i = 0; i < 12; i++) m247.sys.runFrame();
  assert.equal(m247.sys.mapper.name, 'Multicart (undocumented 247)');
  assert.equal(m247.sys.mapper.busConflicts, false);
  assert.equal(m247.sys.mapper.prgBank, 3);
  assert.equal(m247.sys.mapper.chrBank, 3);
  assert.equal(m247.sys.mapper.irqLine, false);
  assert.equal(typeof m247.sys.mapper.saveState().irq, 'undefined');
});

test('Round 31 save-state v2: NES2 block format, validation, v1 compatibility and CPU trace', () => {
  assert.equal(NES_SAVE_STATE_VERSION, 2);
  assert.equal(NES_SAVE_STATE_LEGACY_VERSION, 1);
  assert.equal(NES_SAVE_STATE_BLOCK_TAG, 'NES2');
  assert.equal(NES_SAVE_STATE_BLOCK_VERSION, 1);
  assert.equal(NES_CPU_BUS_TRACE_BITS, 4096);
  assert.equal(NES_CPU_BUS_TRACE_HEX_LENGTH, 1024);

  const ring = new Uint8Array(NES_CPU_BUS_TRACE_BITS);
  ring[0] = 1;
  ring[7] = 1;
  ring[8] = 1;
  ring[4095] = 1;
  const packed = packNesBusTrace(ring);
  assert.equal(packed.length, NES_CPU_BUS_TRACE_HEX_LENGTH);
  assert.deepEqual(Array.from(unpackNesBusTrace(packed)), Array.from(ring));
  assert.throws(() => unpackNesBusTrace('zz'), /CPU bus trace/);

  const { sys, cartridge } = loadRom('polycore-savestate-dmc.nes', { headless: true });
  for (let i = 0; i < 2; i++) sys.runFrame();
  sys.apu.drainSamples();
  const state = sys.serializeState();
  assert.equal(state.version, 2);
  assert.equal(state.block.tag, 'NES2');
  assert.equal(state.block.version, 1);
  assert.equal(state.block.length, Buffer.byteLength(JSON.stringify(state.block.payload), 'utf8'));
  assert.deepEqual(Object.keys(state.block.payload).sort(), ['apu', 'cpu', 'ppu']);
  assert.equal(state.block.payload.cpu.busTraceBits.length, 1024);
  assert.equal(state.block.payload.ppu.lineHasSprite0 !== undefined, true);
  assert.equal(typeof state.block.payload.ppu.oamDecayDirty, 'boolean');
  assert.equal(typeof state.block.payload.ppu.oamDecayBatch, 'boolean');
  assert.ok(Array.isArray(state.block.payload.apu.sampleBuffer));
  assert.equal(state.block.payload.apu.sampleBuffer.length, 0, 'drained sample buffer serialized');
  assert.ok(state.mapper && state.apu && state.ppu && state.cpu);

  // A v2 state round-trips exactly, including rewind snapshots.
  const cloned = JSON.parse(JSON.stringify(state));
  const restored = new Nes(new NesCartridge(parseInes(readFileSync(join(ROM_DIR, 'polycore-savestate-dmc.nes')))), { rewind: false, headless: true });
  restored.deserializeState(cloned);
  assert.deepEqual(restored.serializeState(), state);
  const rewindState = sys.serializeState({ forRewind: true });
  assert.equal(rewindState.version, 2);
  assert.equal(rewindState.block.tag, 'NES2');

  // Old v1 states (no block) still load; v2-only fields reset to defaults.
  const { block: _block, ...v1 } = cloned;
  v1.version = 1;
  const v1loaded = new Nes(new NesCartridge(parseInes(readFileSync(join(ROM_DIR, 'polycore-savestate-dmc.nes')))), { rewind: false, headless: true });
  v1loaded.deserializeState(v1);
  assert.equal(v1loaded.cpu.busTraceRing.length, NES_CPU_BUS_TRACE_BITS);
  assert.equal(v1loaded.cpu.busTraceRing.some((value) => value !== 0), false, 'v1 load resets bus trace');
  assert.equal(v1loaded.cpu.currentWriteCycle, null);
  assert.equal(v1loaded.cpu.brkHit, false);
  assert.equal(v1loaded.ppu._oamDecayDirty, true);
  assert.equal(v1loaded.ppu._oamDecayBatch, false);
  assert.deepEqual(v1loaded.apu.sampleBuffer, []);
  assert.equal(typeof v1loaded.dmaCycles, 'number');
  for (let i = 0; i < 2; i++) v1loaded.runFrame();
  const upgraded = v1loaded.serializeState();
  assert.equal(upgraded.version, 2);
  assert.equal(upgraded.block.tag, 'NES2');
  assert.equal(upgraded.block.length, Buffer.byteLength(JSON.stringify(upgraded.block.payload), 'utf8'));

  // Malformed v2 blocks are rejected before anything changes.
  const { sys: victim } = loadRom('polycore-savestate-dmc.nes', { headless: true });
  for (let i = 0; i < 2; i++) victim.runFrame();
  const before = victim.serializeState();
  const withPayload = (payload) => {
    const block = { ...state.block, payload };
    block.length = Buffer.byteLength(JSON.stringify(payload), 'utf8');
    return { ...state, block };
  };
  const badStates = [
    [{ ...state, block: undefined }, /missing the NES2 extension block/],
    [{ ...state, block: null }, /missing the NES2 extension block/],
    [{ ...state, block: { ...state.block, tag: 'NES1' } }, /unsupported tag "NES1"/],
    [{ ...state, block: { ...state.block, version: 2 } }, /unsupported version 2/],
    [{ ...state, block: { ...state.block, length: state.block.length + 1 } }, /payload length mismatch/],
    [withPayload({ ...state.block.payload, cpu: [] }), /cpu payload must be an object/],
    [withPayload({ ...state.block.payload, ppu: null }), /ppu payload must be an object/],
    [withPayload({ ...state.block.payload, apu: { sampleBuffer: 'nope' } }), /apu\.sampleBuffer must be an array/],
  ];
  for (const [bad, pattern] of badStates) {
    assert.throws(() => victim.deserializeState(bad), pattern);
    assert.deepEqual(victim.serializeState(), before, 'rejected v2 block leaves system untouched');
  }
  // A bad CPU trace hex string rejects through validateNesSaveStateBlock.
  const badTracePayload = {
    ...state.block.payload,
    cpu: { ...state.block.payload.cpu, busTraceBits: 'ABC' },
  };
  const badTraceBlock = { ...state.block, payload: badTracePayload };
  badTraceBlock.length = Buffer.byteLength(JSON.stringify(badTracePayload), 'utf8');
  assert.throws(
    () => victim.deserializeState({ ...state, block: badTraceBlock }),
    /CPU bus trace must be 1024 lowercase hex digits/,
  );
  assert.deepEqual(victim.serializeState(), before);

  // Unknown versions still produce the expected message.
  assert.throws(() => victim.deserializeState({ ...state, version: 3 }), /Unsupported NES save state version 3 \(expected 2\)/);
  const { version: _v, ...noVersion } = state;
  assert.throws(() => victim.deserializeState(noVersion), /Unsupported NES save state version \(missing\) \(expected 2\)/);
});

function collectFrameSamples(sys, frames) {
  const apu = sys.apu;
  let latest = null;
  apu.drainSamples = function drainSamplesCapture() {
    const out = Float32Array.from(this.sampleBuffer);
    this.sampleBuffer.length = 0;
    latest = out;
    return out;
  };
  const collected = [];
  try {
    for (let i = 0; i < frames; i++) {
      latest = null;
      sys.runFrame();
      assert.ok(latest, `frame ${i} drained samples`);
      collected.push(latest);
    }
  } finally {
    delete apu.drainSamples;
  }
  return collected;
}

function compare300Frames(label, file, prepare) {
  const { sys, bytes } = loadRom(file, { headless: true, rewind: false });
  const info = prepare(sys);
  sys.apu.drainSamples();
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.equal(state.version, 2);
  assert.equal(state.block.tag, 'NES2');
  const restored = new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false });
  restored.deserializeState(state);
  assert.equal(hashNesState(restored.serializeState()), hashNesState(sys.serializeState()), `${label}: restored state hash matches`);

  const originalFrames = collectFrameSamples(sys, 300);
  const restoredFrames = collectFrameSamples(restored, 300);
  assert.equal(originalFrames.length, 300);
  assert.equal(restoredFrames.length, 300);
  let totalSamples = 0;
  let audibleSamples = 0;
  let firstDifferingFrame = -1;
  outer: for (let frame = 0; frame < 300; frame++) {
    const a = originalFrames[frame];
    const b = restoredFrames[frame];
    assert.equal(a.length, b.length, `${label}: frame ${frame} sample count`);
    for (let i = 0; i < a.length; i++) {
      if (!Object.is(a[i], b[i])) {
        firstDifferingFrame = frame;
        break outer;
      }
      if (Math.abs(a[i]) > 1e-7) audibleSamples += 1;
    }
    totalSamples += a.length;
  }
  assert.equal(firstDifferingFrame, -1, `${label}: frame/sample mismatch at frame ${firstDifferingFrame}`);
  assert.ok(totalSamples > 200000, `${label}: 300 frames produced audio samples (${totalSamples})`);
  assert.ok(audibleSamples > 1000, `${label}: audio output is non-silent (${audibleSamples} audible samples)`);
  assert.equal(restored.frameCount, sys.frameCount, `${label}: frame counters match after 300 frames`);
  assert.equal(sys.frameCount, info.startFrameCount + 300, `${label}: exactly 300 frames advanced`);
  assert.equal(hashNesState(restored.serializeState()), hashNesState(sys.serializeState()), `${label}: final state hash matches`);
  return { info, totalSamples, audibleSamples };
}

test('Round 31 save-state v2: 300 frames frame- and sample-exact from the middle of a visible frame (PPU pipeline, OAM/sprite-0, APU)', () => {
  const result = compare300Frames('midframe', 'polycore-savestate-midframe.nes', (sys) => {
    for (let i = 0; i < 3; i++) sys.runFrame();
    let guard = 0;
    while (!(sys.ppu.scanline === 41 && sys.ppu.dot >= 100 && sys.ppu.dot <= 240 && sys.ppu._lineHasSprite0)) {
      sys.step();
      if (++guard > 300000) throw new Error('mid-frame save point not reached');
    }
    assert.equal(sys.ppu.scanline, 41);
    assert.equal(sys.ppu._lineHasSprite0, true);
    assert.equal((sys.ppu.status & 0x40) !== 0, true, 'sprite-0 hit flag pending at save');
    assert.ok(sys.ppu.dot > 0 && sys.ppu.dot < 256);
    assert.equal(sys.ppu.oamDecayTimers instanceof Uint32Array, true);
    assert.equal(sys.ppu.oamDecayTimers.length, 32);
    assert.equal(typeof sys.ppu.bgShiftLow, 'number');
    return { startFrameCount: sys.frameCount, scanline: sys.ppu.scanline, dot: sys.ppu.dot };
  });
  assert.equal(result.info.scanline, 41);
});

test('Round 31 save-state v2: 300 frames frame- and sample-exact from the middle of a DMC sample (all APU channels, RC filter)', () => {
  const result = compare300Frames('mid-dmc', 'polycore-savestate-dmc.nes', (sys) => {
    for (let i = 0; i < 2; i++) sys.runFrame();
    const dmc = sys.apu.dmc;
    let guard = 0;
    while (!(
      dmc.enabled && dmc.bitsRemaining >= 1 && dmc.bitsRemaining <= 7 &&
      dmc.bytesRemaining > 4 && dmc.bytesRemaining < 61 &&
      dmc.currentAddress > 0xc000 && dmc.currentAddress < 0xc041
    )) {
      sys.step();
      if (++guard > 300000) throw new Error('mid-DMC save point not reached');
    }
    assert.equal(dmc.enabled, true);
    assert.ok(dmc.bitsRemaining >= 1 && dmc.bitsRemaining <= 7, 'DMC saved in the middle of a sample byte');
    assert.ok(dmc.bytesRemaining > 4 && dmc.bytesRemaining < 61, 'DMC saved in the middle of the sample');
    assert.ok(dmc.currentAddress > 0xc000 && dmc.currentAddress < 0xc041);
    assert.equal(sys.apu.pulse1.enabled, true);
    assert.equal(sys.apu.pulse2.enabled, true);
    assert.equal(sys.apu.triangle.enabled, true);
    assert.equal(sys.apu.noise.enabled, true);
    assert.equal(sys.apu.rcFilterEnabled, true);
    return { startFrameCount: sys.frameCount, dmcAddress: dmc.currentAddress, dmcBits: dmc.bitsRemaining };
  });
  assert.equal(result.info.dmcBits >= 1, true);
});

test('Round 31 save-state v2: 300 frames frame- and sample-exact from a pending mapper IRQ (MMC3 counter/scrolling/CHR banks)', () => {
  const result = compare300Frames('mid-irq', 'polycore-savestate-irq.nes', (sys) => {
    for (let i = 0; i < 2; i++) sys.runFrame();
    let guard = 0;
    while (!(sys.mapper.irqPending && sys.cpu.irqLine && (sys.cpu.p & 0x04) !== 0)) {
      sys.step();
      if (++guard > 300000) throw new Error('pending mapper IRQ save point not reached');
    }
    assert.equal(sys.mapper.irqPending, true, 'mapper IRQ pending at save');
    assert.equal(sys.mapper.irqEnabled, true);
    assert.equal(sys.mapper.irqLatch, 0x14);
    assert.equal(sys.cpu.irqLine, true);
    assert.ok(sys.mapper.irqCounter >= 0 && sys.mapper.irqCounter <= 0x14);
    assert.ok(sys.ram[0x10] >= 1, 'IRQ handler was entered before the save');
    return { startFrameCount: sys.frameCount, irqCounter: sys.mapper.irqCounter };
  });
  assert.ok(result.info.irqCounter <= 0x14);
});

test('Round 31 VRC7 OPLL: real emu2413 core, patch ROM, feedback, volume, LFO, key-off, test register and state', () => {
  const audio = new Vrc7Audio();
  const write = (reg, value) => {
    audio.writeSelect(reg);
    audio.writeData(value);
  };
  const patch = [0x21, 0x21, 0x0a, 0x07, 0xf0, 0xf0, 0x2f, 0x0f];
  for (let i = 0; i < 8; i++) write(i, patch[i]);
  write(0x10, 0x80);
  write(0x20, 0x19); // octave 4, fnum bit 8 = 1, key on
  write(0x30, 0x00); // custom instrument, volume 0
  assert.deepEqual(Array.from(audio.patchBytes), patch);
  let peak = 0;
  const samples = [];
  for (let i = 0; i < 3000; i++) {
    audio.tickSample();
    const value = audio.audioMix.vrc7Channels[0];
    samples.push(value);
    peak = Math.max(peak, Math.abs(value));
  }
  assert.ok(peak > 1, `custom OPLL patch produces strong output (${peak})`);
  assert.equal(audio.channels[0].envelope.car.stage, 'sustain');
  assert.equal(audio.channels[0].trigger, true);
  assert.ok(samples.some((value) => value !== samples[0]), 'OPLL output oscillates');
  assert.equal(audio.audioMix.vrc7ActiveChannels, 1);

  // Feedback changes the waveform deterministically (same phase, different
  // output when feedback is enabled vs disabled).
  const noFeedback = new Vrc7Audio();
  const writeNo = (reg, value) => {
    noFeedback.writeSelect(reg);
    noFeedback.writeData(value);
  };
  for (let i = 0; i < 8; i++) writeNo(i, patch[i]);
  writeNo(0x03, 0x00); // feedback 0, carrier waveform kept 0
  writeNo(0x10, 0x80);
  writeNo(0x20, 0x19);
  writeNo(0x30, 0x00);
  for (let i = 0; i < 3000; i++) noFeedback.tickSample();
  const fbOut = new Vrc7Audio();
  const writeFb = (reg, value) => {
    fbOut.writeSelect(reg);
    fbOut.writeData(value);
  };
  for (let i = 0; i < 8; i++) writeFb(i, patch[i]);
  writeFb(0x10, 0x80);
  writeFb(0x20, 0x19);
  writeFb(0x30, 0x00);
  for (let i = 0; i < 3000; i++) fbOut.tickSample();
  assert.notEqual(fbOut.opll.chOut[0], noFeedback.opll.chOut[0], 'feedback changes the OPLL channel output');

  // Key-off enters release and eventually reaches the silent off stage.
  write(0x20, 0x09);
  assert.equal(audio.channels[0].trigger, false);
  assert.equal(audio.channels[0].envelope.car.stage, 'release');
  for (let i = 0; i < 7000; i++) audio.tickSample();
  assert.equal(audio.channels[0].envelope.car.stage, 'off');
  assert.equal(audio.audioMix.vrc7Channels[0], 0);

  // Built-in patches 1..15 each decode to a playable instrument; channel 1
  // with patch 1 produces output and is distinct from patch 2.
  const builtin = new Vrc7Audio();
  const writeB = (reg, value) => {
    builtin.writeSelect(reg);
    builtin.writeData(value);
  };
  writeB(0x10, 0x80);
  writeB(0x20, 0x19);
  writeB(0x30, 0x10);
  let builtinPeak = 0;
  for (let i = 0; i < 6000; i++) {
    builtin.tickSample();
    builtinPeak = Math.max(builtinPeak, Math.abs(builtin.audioMix.vrc7Channels[0]));
  }
  assert.ok(builtinPeak > 0.5, `built-in patch 1 produces output (${builtinPeak})`);
  assert.equal(builtin.channels[0].currentPatch().carrier.multiplier, 1);

  // $0F bit 1 resets the AM/PM LFO phases; bit 2 holds phases; bit 0 test
  // mode forces envelopes open; bit 3 speeds the LFO.
  const lfo = new Vrc7Audio();
  const writeL = (reg, value) => {
    lfo.writeSelect(reg);
    lfo.writeData(value);
  };
  for (let i = 0; i < 8; i++) writeL(i, patch[i]);
  writeL(0x10, 0x80);
  writeL(0x20, 0x19);
  writeL(0x30, 0x00);
  writeL(0x0f, 0x08); // fast LFO
  for (let i = 0; i < 17; i++) lfo.tickSample();
  assert.ok(lfo.opll.pmPhase > 17, 'test register bit 3 advances PM phase faster');
  writeL(0x0f, 0x02);
  const pmBefore = lfo.opll.pmPhase;
  lfo.tickSample();
  assert.equal(lfo.opll.pmPhase, 0, 'test register bit 1 resets LFO phases');
  assert.notEqual(pmBefore, 0);
  writeL(0x0f, 0x00);

  // OPLL internal state is complete and deterministic across save/load.
  const seeded = new Vrc7Audio();
  const writeS = (reg, value) => {
    seeded.writeSelect(reg);
    seeded.writeData(value);
  };
  for (let i = 0; i < 8; i++) writeS(i, patch[i]);
  writeS(0x10, 0x80);
  writeS(0x20, 0x19);
  writeS(0x30, 0x22);
  for (let i = 0; i < 1234; i++) seeded.tickSample();
  const opllState = JSON.parse(JSON.stringify(seeded.opll.saveState()));
  const twin = new Vrc7Audio();
  twin.loadState({ ...JSON.parse(JSON.stringify(seeded.saveState())), opll: opllState });
  for (let i = 0; i < 777; i++) {
    seeded.tickSample();
    twin.tickSample();
  }
  assert.deepEqual(twin.opll.saveState(), seeded.opll.saveState());
  assert.deepEqual(twin.audioMix.vrc7Channels, seeded.audioMix.vrc7Channels);

  // $E000 bit 6 audio reset keeps the vibrato LFO phase, clears tremolo LFO,
  // registers and the channel output mix.
  const pm = seeded.opll.pmPhase;
  seeded.resetRegisters();
  assert.equal(seeded.opll.pmPhase, pm, 'audio reset keeps PM LFO phase');
  assert.equal(seeded.opll.amPhase, 0, 'audio reset clears AM LFO phase');
  assert.deepEqual(Array.from(seeded.patchBytes), new Array(8).fill(0));
  assert.deepEqual(seeded.audioMix.vrc7Channels, new Array(6).fill(0));
  assert.equal(seeded.audioMix.vrc7Mix, 0);

  // Mapper 85 keeps the VRC7a/VRC7b split and the emu2413-based core lives in
  // a reusable module rather than the old approximation.
  assert.equal(typeof Vrc7Opll, 'function');
  assert.equal(typeof Mapper85, 'function');
});
