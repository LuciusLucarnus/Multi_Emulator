import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Nes, supportedMappers } from '../../systems/nes/index.js';
import {
  buildBandaiFcgChrRom,
  buildBandaiFcgRom,
  buildRambo1ChrRom,
  buildRambo1Rom,
  buildSunsoft3ChrRom,
  buildSunsoft3Rom,
  buildSunsoft4ChrRom,
  buildSunsoft4Rom,
  buildTc0190ChrRom,
  buildTc0190Rom,
  buildTc0690ChrRom,
  buildTc0690Rom,
} from '../../scripts/make-test-rom.js';
import { bytesEqual, makeInesRom } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

function loadRom(file) {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, file)));
  const cartridge = new NesCartridge(parseInes(bytes));
  return { sys: new Nes(cartridge), cartridge, bytes };
}

test('Round 15 test ROMs: generated images, supported mapper list and unsupported rejection', () => {
  assert.deepEqual(
    supportedMappers(),
    [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 15, 16, 18, 19, 21, 22, 23, 24, 25, 26, 28, 30, 33, 34, 37, 42, 47, 48, 64, 66, 67, 68, 69, 71, 75, 78, 79, 85, 87, 89, 90, 93, 105, 111, 113, 115, 118, 119, 158, 159, 180, 185, 206, 210, 215, 232, 240, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 251, 252, 253, 254, 255],
  );
  const cases = [
    ['polycore-bandai-fcg.nes', 16, 'Bandai FCG', 131072, 65536, buildBandaiFcgRom, buildBandaiFcgChrRom],
    ['polycore-rambo1.nes', 64, 'Tengen RAMBO-1', 131072, 65536, buildRambo1Rom, buildRambo1ChrRom],
    ['polycore-sunsoft3.nes', 67, 'Sunsoft-3', 131072, 65536, buildSunsoft3Rom, buildSunsoft3ChrRom],
    ['polycore-sunsoft4.nes', 68, 'Sunsoft-4', 131072, 262144, buildSunsoft4Rom, buildSunsoft4ChrRom],
    ['polycore-tc0190.nes', 33, 'Taito TC0190', 131072, 65536, buildTc0190Rom, buildTc0190ChrRom],
    ['polycore-tc0690.nes', 48, 'Taito TC0690', 131072, 65536, buildTc0690Rom, buildTc0690ChrRom],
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
      assert.match(error.message, /16, 18, 19/);
      assert.match(error.message, /64, 66, 67, 68, 69/);
      assert.match(error.message, /158, 159, 180, 185, 206, 210, 215, 232/);
      return true;
    },
  );
});

test('Round 15 Bandai FCG ROM: PRG/CHR banks, mirroring, IRQ and 256-byte EEPROM save-state', () => {
  const { sys } = loadRom('polycore-bandai-fcg.nes');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'Bandai FCG');
  assert.equal(sys.ppu.mirroring, 'vertical');
  assert.equal(sys.mapper.irqLine, false, 'IRQ handler acknowledged the Bandai FCG IRQ');
  assert.deepEqual(Array.from(sys.ram.subarray(0, 7)), [1, 1, 1, 1, 1, 0, 0xbf]);
  assert.equal(sys.mapper.eeprom.size, 256, 'mapper 16 has a 256-byte 24C02 EEPROM');

  const eeprom = new Uint8Array(256);
  for (let i = 0; i < eeprom.length; i++) eeprom[i] = (i * 7 + 3) & 0xff;
  sys.mapper.setEepromData(eeprom);
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.ok(Array.isArray(state.mapper.eeprom), 'save-state stores EEPROM as an array');
  assert.equal(state.mapper.eeprom.length, 256);
  assert.deepEqual(state.mapper.eeprom, Array.from(eeprom));
  assert.ok(state.mapper.eepromState && typeof state.mapper.eepromState === 'object');

  const restored = loadRom('polycore-bandai-fcg.nes').sys;
  restored.deserializeState(state);
  assert.deepEqual(Array.from(restored.mapper.getEepromData()), Array.from(eeprom));
  assert.deepEqual(Array.from(restored.ram.subarray(0, 7)), [1, 1, 1, 1, 1, 0, 0xbf]);
  assert.equal(restored.mapper.mirroring, sys.mapper.mirroring);
  assert.equal(restored.mapper.saveState().irqLatch, sys.mapper.saveState().irqLatch);
});

test('Round 15 Tengen RAMBO-1 ROM: PRG/CHR banks, mirroring, four-stage IRQ and save state', () => {
  const { sys } = loadRom('polycore-rambo1.nes');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'Tengen RAMBO-1');
  assert.equal(sys.ppu.mirroring, 'horizontal', '$A000 mirroring register selected horizontal');
  assert.equal(sys.mapper.irqLine, false, 'IRQ handler acknowledged and disabled the RAMBO-1 IRQ');
  assert.deepEqual(Array.from(sys.ram.subarray(0, 7)), [1, 1, 1, 1, 1, 0, 0x86]);

  const mapperState = sys.mapper.saveState();
  assert.ok('irqMode' in mapperState || 'irqPrescaler' in mapperState || 'irqReload' in mapperState);
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  const restored = loadRom('polycore-rambo1.nes').sys;
  restored.deserializeState(state);
  assert.deepEqual(Array.from(restored.ram.subarray(0, 7)), [1, 1, 1, 1, 1, 0, 0x86]);
  assert.equal(restored.mapper.mirroring, sys.mapper.mirroring);
  assert.deepEqual(restored.mapper.saveState(), mapperState);
});

test('Round 15 Sunsoft-3 ROM: PRG/CHR banks, nametable mirroring, 16-bit IRQ and save state', () => {
  const { sys } = loadRom('polycore-sunsoft3.nes');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'Sunsoft-3');
  assert.equal(sys.ppu.mirroring, 'vertical');
  assert.equal(sys.mapper.irqLine, false, 'IRQ handler acknowledged the Sunsoft-3 IRQ');
  assert.deepEqual(Array.from(sys.ram.subarray(0, 7)), [1, 1, 1, 1, 1, 0, 0xbf]);
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.ok(state.mapper && Array.isArray(state.mapper.chrBankRegs));
  const restored = loadRom('polycore-sunsoft3.nes').sys;
  restored.deserializeState(state);
  assert.deepEqual(Array.from(restored.ram.subarray(0, 7)), [1, 1, 1, 1, 1, 0, 0xbf]);
  assert.equal(restored.mapper.mirroring, sys.mapper.mirroring);
  assert.equal(restored.mapper.saveState().irqCounter, sys.mapper.saveState().irqCounter);
});

test('Round 15 Sunsoft-4 ROM: PRG/CHR banks, CIRAM/CHR nametable registers and save state', () => {
  const { sys } = loadRom('polycore-sunsoft4.nes');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'Sunsoft-4');
  assert.equal(sys.ppu.mirroring, 'vertical');
  assert.equal(sys.mapper.irqLine, false, 'Sunsoft-4 has no cartridge IRQ');
  assert.deepEqual(Array.from(sys.ram.subarray(0, 8)), [1, 1, 1, 0, 0, 1, 9, 1]);
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.ok(state.mapper && Array.isArray(state.mapper.chrBankRegs));
  assert.equal(state.mapper.ciram.length, 2048);
  assert.equal(state.mapper.useChrNametables, true);
  assert.equal(state.mapper.mirroring, sys.mapper.mirroring);
  const restored = loadRom('polycore-sunsoft4.nes').sys;
  restored.deserializeState(state);
  assert.deepEqual(Array.from(restored.ram.subarray(0, 8)), [1, 1, 1, 0, 0, 1, 9, 1]);
  assert.deepEqual(restored.mapper.saveState().ciram, state.mapper.ciram);
});

test('Round 15 Taito TC0190 ROM: PRG/CHR banks, mirroring register and save state', () => {
  const { sys } = loadRom('polycore-tc0190.nes');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'Taito TC0190');
  assert.equal(sys.ppu.mirroring, 'vertical');
  assert.equal(sys.mapper.irqLine, false, 'TC0190 has no cartridge IRQ');
  assert.deepEqual(Array.from(sys.ram.subarray(0, 7)), [1, 1, 1, 0, 0, 1, 0x8c]);
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.ok(state.mapper && Array.isArray(state.mapper.chrBankRegs));
  const restored = loadRom('polycore-tc0190.nes').sys;
  restored.deserializeState(state);
  assert.deepEqual(Array.from(restored.ram.subarray(0, 7)), [1, 1, 1, 0, 0, 1, 0x8c]);
  assert.equal(restored.mapper.mirroring, sys.mapper.mirroring);
});

test('Round 15 Taito TC0690 ROM: PRG/CHR banks, mirroring, A12 IRQ and save state', () => {
  const { sys } = loadRom('polycore-tc0690.nes');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'Taito TC0690');
  assert.equal(sys.ppu.mirroring, 'vertical');
  assert.equal(sys.mapper.irqLine, false, 'IRQ handler acknowledged the TC0690 IRQ');
  assert.deepEqual(Array.from(sys.ram.subarray(0, 7)), [1, 1, 1, 1, 1, 0, 0x8c]);
  const mapperState = sys.mapper.saveState();
  assert.ok('irqLatch' in mapperState && 'irqCounter' in mapperState);
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  const restored = loadRom('polycore-tc0690.nes').sys;
  restored.deserializeState(state);
  assert.deepEqual(Array.from(restored.ram.subarray(0, 7)), [1, 1, 1, 1, 1, 0, 0x8c]);
  assert.equal(restored.mapper.mirroring, sys.mapper.mirroring);
  assert.deepEqual(restored.mapper.saveState(), mapperState);
});
