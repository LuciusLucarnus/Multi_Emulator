import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Nes, mixChannels, mixExpansionAudio, supportedMappers } from '../../systems/nes/index.js';
import {
  buildFme7ChrRom,
  buildFme7Rom,
  buildMapper18ChrRom,
  buildMapper18Rom,
  buildVrc7ChrRom,
  buildVrc7Rom,
} from '../../scripts/make-test-rom.js';
import { bytesEqual, makeInesRom } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

function loadRom(file) {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, file)));
  const cartridge = new NesCartridge(parseInes(bytes));
  return { sys: new Nes(cartridge), cartridge, bytes };
}

test('Round 14 test ROMs: generated images, supported mapper list and unsupported rejection', () => {
  assert.deepEqual(
    supportedMappers(),
    [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 15, 16, 18, 19, 21, 22, 23, 24, 25, 26, 28, 30, 33, 34, 37, 42, 47, 48, 64, 66, 67, 68, 69, 71, 75, 78, 79, 85, 87, 89, 90, 93, 105, 111, 113, 115, 118, 119, 158, 159, 180, 185, 206, 210, 215, 232, 240, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 251, 252, 253, 254, 255],
  );
  const cases = [
    ['polycore-mapper18.nes', 18, 'Jaleco SS88006', 262144, 131072, buildMapper18Rom, buildMapper18ChrRom],
    ['polycore-fme7.nes', 69, 'Sunsoft FME-7', 131072, 65536, buildFme7Rom, buildFme7ChrRom],
    ['polycore-vrc7.nes', 85, 'VRC7', 131072, 65536, buildVrc7Rom, buildVrc7ChrRom],
  ];
  for (const [file, mapperId, mapperName, prgSize, chrSize, builder, chrBuilder] of cases) {
    const { cartridge, bytes } = loadRom(file);
    assert.equal(cartridge.header.format, 'iNES', `${file} format`);
    assert.equal(cartridge.header.mapper, mapperId, `${file} mapper`);
    assert.equal(cartridge.prgRom.length, prgSize, `${file} PRG`);
    assert.equal(cartridge.chrRom.length, chrSize, `${file} CHR`);
    assert.equal(cartridge.mirroring, 'vertical', `${file} header mirroring`);
    assert.equal(bytesEqual(builder(), bytes), true, `${file} matches generator`);
    assert.equal(bytesEqual(chrBuilder(), cartridge.chrRom), true, `${file} CHR matches generator`);
    assert.equal(new Nes(cartridge).mapper.name, mapperName);
  }
  const unsupported = new NesCartridge(parseInes(makeInesRom({ mapper: 8 })));
  assert.throws(
    () => new Nes(unsupported),
    (error) => {
      assert.match(error.message, /NES mapper 8 is not supported/);
      assert.match(error.message, /18, 19, 21/);
      assert.match(error.message, /64, 66, 67, 68, 69, 71, 75, 78, 79, 85/);
      return true;
    },
  );
});

test('Round 14 Mapper 18 test ROM: PRG/CHR banks, PRG-RAM, mirroring, IRQ and save state', () => {
  const { sys } = loadRom('polycore-mapper18.nes');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'Jaleco SS88006');
  assert.equal(sys.ppu.mirroring, 'single-high', 'mirroring register check selected mode 3');
  assert.equal(sys.mapper.irqLine, false, 'IRQ handler acknowledged the SS88006 IRQ');
  assert.deepEqual(Array.from(sys.ram.subarray(0, 8)), [1, 1, 1, 1, 1, 1, 1, 0xc1]);
  assert.equal(sys.mapper.audioMix.mapper18Adpcm, 0, 'mapper 18 ADPCM is idle after the self-test');

  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.ok(state.mapper && Array.isArray(state.mapper.chrBankRegs));
  assert.equal(state.mapper.wramProtect, sys.mapper.wramProtect);
  const restored = loadRom('polycore-mapper18.nes').sys;
  restored.deserializeState(state);
  assert.deepEqual(Array.from(restored.ram.subarray(0, 8)), [1, 1, 1, 1, 1, 1, 1, 0xc1]);
  assert.equal(restored.mapper.mirroring, sys.mapper.mirroring);
  assert.equal(restored.mapper.saveState().irqReloadValue, sys.mapper.saveState().irqReloadValue);
  assert.equal(restored.mapper.saveState().irqControl, sys.mapper.saveState().irqControl);
});

test('Round 14 FME-7 test ROM: PRG/CHR banks, IRQ, 5B pulse/noise audio in APU mix and save state', () => {
  const { sys } = loadRom('polycore-fme7.nes');
  assert.equal(sys.apu.mix(), mixChannels(0, 0, sys.apu.triangle.output, 0, 0),
    'APU mix is at the held triangle DAC baseline before the ROM configures 5B audio');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'Sunsoft FME-7');
  assert.equal(sys.ppu.mirroring, 'single-high', 'mirroring command check selected single-high');
  assert.equal(sys.mapper.irqLine, false, 'IRQ handler acknowledged and disabled the FME-7 IRQ');
  assert.deepEqual(Array.from(sys.ram.subarray(0, 8)), [1, 1, 1, 1, 1, 1, 1, 0xbf]);

  // All three pulses and the noise channel are configured; find a cycle where
  // the 5B counters are audible, then verify the APU passes the expansion mix.
  const audio = sys.mapper.audioMix;
  assert.equal(typeof audio.sunsoftNoise, 'number');
  assert.equal('sunsoftNoise' in audio, true, '5B audio exposes the noise monitor field');
  assert.ok(audio.sunsoftNoise === 0 || audio.sunsoftNoise === 15);
  let audible = 0;
  for (let i = 0; i < 2000; i++) {
    sys.step();
    if (Math.abs(sys.mapper.audioMix.sunsoftMix) > 1e-6) {
      audible = 1;
      break;
    }
  }
  assert.equal(audible, 1, '5B pulse channels produce output');
  const live = sys.mapper.audioMix;
  assert.ok(live.sunsoftPulse1 >= -15 && live.sunsoftPulse1 <= 15);
  assert.ok(live.sunsoftPulse2 >= -15 && live.sunsoftPulse2 <= 15);
  assert.ok(live.sunsoftPulse3 >= -15 && live.sunsoftPulse3 <= 15);
  assert.ok(Math.abs(live.sunsoftMix) > 0);
  assert.equal(live.sunsoftMix, live.sunsoftPulse1 + live.sunsoftPulse2 + live.sunsoftPulse3);
  const expected = mixChannels(
    sys.apu.pulse1.output,
    sys.apu.pulse2.output,
    sys.apu.triangle.output,
    sys.apu.noise.output,
    sys.apu.dmc.output,
    0,
    0,
    0,
    live,
  );
  assert.equal(sys.apu.mix(), expected, 'APU mix includes Sunsoft 5B expansion audio');
  assert.ok(Math.abs(sys.apu.mix()) > 1e-4, `5B audio reaches APU mix (${sys.apu.mix()})`);
  assert.ok(Number.isFinite(mixExpansionAudio(live)));
  assert.ok(mixExpansionAudio(live) !== 0);
  assert.ok(mixExpansionAudio({ sunsoftPulse1: 15, sunsoftPulse2: 15, sunsoftPulse3: 15 }) > 0);
  assert.ok(mixExpansionAudio({ sunsoftMix: -12 }) < 0, 'signed 5B mix drives the APU term');
  assert.equal(mixExpansionAudio({ sunsoftNoise: 15 }), 0, 'noise monitor is not double-added');

  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.ok(state.mapper.audio && Array.isArray(state.mapper.audio.registers));
  const restored = loadRom('polycore-fme7.nes').sys;
  restored.deserializeState(state);
  assert.equal(restored.apu.mix(), sys.apu.mix(), '5B audio state survives save/load');
  assert.deepEqual(restored.mapper.audioMix, live);
  assert.deepEqual(Array.from(restored.ram.subarray(0, 8)), [1, 1, 1, 1, 1, 1, 1, 0xbf]);
});

test('Round 14 VRC7 test ROM: PRG/CHR banks, IRQ, FM channels in APU mix and save state', () => {
  const { sys } = loadRom('polycore-vrc7.nes');
  assert.equal(sys.apu.mix(), mixChannels(0, 0, sys.apu.triangle.output, 0, 0),
    'APU mix is at the held triangle DAC baseline before the ROM configures VRC7 audio');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'VRC7');
  assert.equal(sys.mapper.irqLine, false, 'IRQ handler acknowledged the VRC7 IRQ');
  assert.deepEqual(Array.from(sys.ram.subarray(0, 10)), [1, 1, 1, 1, 1, 1, 1, 6, 0xbf, 0]);
  assert.equal(sys.ram[7], 6, 'ROM enabled all six hardware FM channels');
  const audio = sys.mapper.audioMix;
  assert.equal(audio.vrc7Channels.length, 6, 'real VRC7 has six FM channels');
  assert.ok(audio.vrc7Channels.some((value) => value !== 0), 'FM channels produce output');
  assert.ok(audio.vrc7Channels.every((value) => value >= -15 && value <= 15));
  assert.ok(Number.isFinite(audio.vrc7Mix));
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
  assert.equal(sys.apu.mix(), expected, 'APU mix includes VRC7 expansion audio');
  assert.ok(Math.abs(sys.apu.mix()) > 1e-4, `VRC7 audio reaches APU mix (${sys.apu.mix()})`);
  assert.ok(mixExpansionAudio({ vrc7Mix: 4 }) > 0);
  assert.ok(mixExpansionAudio({ vrc7Mix: -4 }) < 0);
  assert.ok(mixExpansionAudio({ vrc7Channels: [0, 0, 4, 0, 0, 0] }) > 0, 'channel-array fallback');

  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.ok(state.mapper.audio && Array.isArray(state.mapper.audio.channels));
  const restored = loadRom('polycore-vrc7.nes').sys;
  restored.deserializeState(state);
  assert.equal(restored.apu.mix(), sys.apu.mix(), 'VRC7 audio state survives save/load');
  assert.deepEqual(restored.mapper.audioMix.vrc7Channels, audio.vrc7Channels);
  assert.deepEqual(Array.from(restored.ram.subarray(0, 10)), [1, 1, 1, 1, 1, 1, 1, 6, 0xbf, 0]);
});
