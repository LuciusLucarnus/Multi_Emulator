import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import {
  Nes,
  mixChannels,
  mixExpansionAudio,
  supportedMappers,
} from '../../systems/nes/index.js';
import {
  buildNamco163Rom,
  buildVrc4Rom,
  buildVrc6Rom,
} from '../../scripts/make-test-rom.js';
import { bytesEqual, makeInesRom } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

function loadRom(file) {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, file)));
  const cartridge = new NesCartridge(parseInes(bytes));
  return { sys: new Nes(cartridge), cartridge, bytes };
}

test('Round 13 test ROMs: generated images, supported mapper list and unsupported rejection', () => {
  assert.deepEqual(
    supportedMappers(),
    [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 15, 16, 18, 19, 21, 22, 23, 24, 25, 26, 28, 30, 33, 34, 37, 42, 47, 48, 64, 66, 67, 68, 69, 71, 75, 78, 79, 85, 87, 89, 90, 93, 105, 111, 113, 115, 118, 119, 158, 159, 180, 185, 206, 210, 215, 232, 240, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 251, 252, 253, 254, 255],
  );
  const cases = [
    ['polycore-vrc4.nes', 23, 'VRC4e/f', buildVrc4Rom],
    ['polycore-vrc6.nes', 24, 'VRC6a', buildVrc6Rom],
    ['polycore-namco163.nes', 19, 'Namco 163', buildNamco163Rom],
  ];
  for (const [file, mapperId, mapperName, builder] of cases) {
    const { cartridge, bytes } = loadRom(file);
    assert.equal(cartridge.header.format, 'iNES');
    assert.equal(cartridge.header.mapper, mapperId, `${file} mapper`);
    assert.equal(cartridge.prgRom.length, 131072, `${file} PRG`);
    assert.equal(cartridge.chrRom.length, 65536, `${file} CHR`);
    assert.equal(cartridge.mirroring, 'vertical', `${file} header mirroring`);
    assert.equal(bytesEqual(builder(), bytes), true, `${file} matches generator`);
  }
  const unsupported = new NesCartridge(parseInes(makeInesRom({ mapper: 8 })));
  assert.throws(
    () => new Nes(unsupported),
    (error) => {
      assert.match(error.message, /NES mapper 8 is not supported/);
      assert.match(error.message, /19, 21, 22, 23, 24, 25, 26/);
      return true;
    },
  );
});

test('Round 13 VRC4 test ROM: bank registers, mirroring, IRQ markers and full save-state', () => {
  const { sys } = loadRom('polycore-vrc4.nes');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'VRC4e/f');
  const markers = Array.from(sys.ram.subarray(0, 9));
  assert.deepEqual(markers, [0x4e, 1, 1, 1, 1, 1, 1, 1, 0xbf]);
  assert.equal(sys.mapper.irqEnabled, false, 'IRQ handler acknowledged and disabled VRC IRQ');
  assert.equal(sys.mapper.irqLine, false);
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.ok(state.mapper && Array.isArray(state.mapper.chrLow));
  const restored = loadRom('polycore-vrc4.nes').sys;
  restored.deserializeState(state);
  assert.deepEqual(Array.from(restored.ram.subarray(0, 9)), markers);
  assert.equal(restored.mapper.mirroring, sys.mapper.mirroring);
  assert.equal(restored.mapper.saveState().irqCounter, sys.mapper.saveState().irqCounter);
  assert.equal(restored.mapper.saveState().irqLatch, sys.mapper.saveState().irqLatch);
});

test('Round 13 VRC6 test ROM: bank switching and all three audio channels mixed by the APU', () => {
  const { sys } = loadRom('polycore-vrc6.nes');
  assert.equal(sys.apu.mix(), mixChannels(0, 0, sys.apu.triangle.output, 0, 0),
    'APU mix is at the held triangle DAC baseline before the ROM configures VRC6 audio');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'VRC6a');
  assert.deepEqual(Array.from(sys.ram.subarray(0, 10)), [1, 1, 1, 1, 1, 1, 1, 1, 1, 0x88]);
  const audio = sys.mapper.audioMix;
  assert.ok(audio.vrc6Pulse1 >= 0 && audio.vrc6Pulse1 <= 15);
  assert.ok(audio.vrc6Pulse2 >= 0 && audio.vrc6Pulse2 <= 15);
  assert.ok(audio.vrc6Saw >= 0 && audio.vrc6Saw <= 15);
  assert.ok(audio.vrc6Pulse1 + audio.vrc6Pulse2 + audio.vrc6Saw > 0, 'VRC6 channels produce output');
  assert.ok(audio.vrc6Pulse2 === 12 || audio.vrc6Pulse1 > 0, 'pulse channels are clocked');
  const expected = mixChannels(
    sys.apu.pulse1.output,
    sys.apu.pulse2.output,
    sys.apu.triangle.output,
    sys.apu.noise.output,
    sys.apu.dmc.output,
    0,
    0,
    0,
    audio,
  );
  assert.equal(sys.apu.mix(), expected, 'APU mix includes VRC6 expansion audio');
  assert.ok(sys.apu.mix() > 0.02, `VRC6 audio is audible in APU mix (${sys.apu.mix()})`);
  assert.ok(mixExpansionAudio(audio) > 0);

  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.ok(state.mapper.audio && state.mapper.audio.pulse1);
  const restored = loadRom('polycore-vrc6.nes').sys;
  restored.deserializeState(state);
  assert.equal(restored.apu.mix(), sys.apu.mix(), 'VRC6 audio state survives save/load');
  assert.deepEqual(Array.from(restored.ram.subarray(0, 10)), [1, 1, 1, 1, 1, 1, 1, 1, 1, 0x88]);
});

test('Round 13 Namco 163 test ROM: banks, wavetable RAM, IRQ and wavetable audio mixed by the APU', () => {
  const { sys } = loadRom('polycore-namco163.nes');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'Namco 163');
  assert.deepEqual(Array.from(sys.ram.subarray(0, 11)), [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0x88]);
  assert.equal(sys.mapper.soundRam[0x7f] & 0x70, 0x70, 'sound RAM enable mask intact');
  assert.equal(sys.mapper.irqPending, false);
  assert.equal(sys.mapper.irqEnable, false, 'IRQ handler acknowledged and disabled counter');
  assert.equal(sys.mapper.soundDisabled, false);
  const audio = sys.mapper.audioMix;
  assert.equal(audio.namcoEnabled, 8);
  assert.equal(audio.namco.length, 8);
  assert.ok(audio.namcoRaw.some((value) => value !== 0), 'wavetable channels produce output');
  assert.ok(audio.namcoRaw.every((value) => value >= -120 && value <= 105));
  const expected = mixChannels(
    sys.apu.pulse1.output,
    sys.apu.pulse2.output,
    sys.apu.triangle.output,
    sys.apu.noise.output,
    sys.apu.dmc.output,
    0,
    0,
    0,
    audio,
  );
  assert.equal(sys.apu.mix(), expected, 'APU mix includes Namco 163 expansion audio');
  assert.ok(Math.abs(sys.apu.mix()) > 1e-4, `Namco audio reaches APU mix (${sys.apu.mix()})`);
  assert.ok(mixExpansionAudio({ namcoMix: 2 }) > 0);
  assert.ok(mixExpansionAudio({ namcoMix: -2 }) < 0);

  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.ok(state.mapper && Array.isArray(state.mapper.soundRam));
  assert.equal(state.mapper.soundRam.length, 128);
  const restored = loadRom('polycore-namco163.nes').sys;
  restored.deserializeState(state);
  assert.equal(restored.apu.mix(), sys.apu.mix(), 'Namco audio state survives save/load');
  assert.deepEqual(Array.from(restored.ram.subarray(0, 11)), [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0x88]);

  // Legacy mixChannels calls keep their exact meaning when no expansion is passed.
  const legacy = mixChannels(15, 15, 15, 15, 127, 64, 15, 7);
  assert.equal(mixChannels(15, 15, 15, 15, 127, 64, 15, 7, null), legacy);
});
