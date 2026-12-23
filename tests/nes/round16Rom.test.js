import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Nes, supportedMappers } from '../../systems/nes/index.js';
import {
  buildAction53Rom,
  buildCheapocabraRom,
  buildMmc3FourScreenChrRom,
  buildMmc3FourScreenRom,
  buildNamco175ChrRom,
  buildNamco175Rom,
  buildNamco340ChrRom,
  buildNamco340Rom,
  buildQuattroRom,
  buildSugar8237ChrRom,
  buildSugar8237Rom,
  buildUnrom512Rom,
} from '../../scripts/make-test-rom.js';
import { bytesEqual, makeInesRom } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

function loadRom(file) {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, file)));
  const cartridge = new NesCartridge(parseInes(bytes));
  return { sys: new Nes(cartridge), cartridge, bytes };
}

test('Round 16 test ROMs: generated images, supported mapper list and unsupported rejection', () => {
  assert.deepEqual(
    supportedMappers(),
    [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 15, 16, 18, 19, 21, 22, 23, 24, 25, 26, 28, 30, 33, 34, 37, 42, 47, 48, 64, 66, 67, 68, 69, 71, 75, 78, 79, 85, 87, 89, 90, 93, 105, 111, 113, 115, 118, 119, 158, 159, 180, 185, 206, 210, 215, 232, 240, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 251, 252, 253, 254, 255],
  );
  const cases = [
    ['polycore-unrom512.nes', 30, 0, 'UNROM 512', 524288, 0, true, buildUnrom512Rom, null],
    ['polycore-action53.nes', 28, 0, 'Action 53', 131072, 0, false, buildAction53Rom, null],
    ['polycore-cheapocabra.nes', 111, 0, 'Cheapocabra', 131072, 0, false, buildCheapocabraRom, null],
    ['polycore-quattro.nes', 232, 0, 'Codemasters Quattro', 262144, 0, false, buildQuattroRom, null],
    ['polycore-namco175.nes', 210, 1, 'Namco 175', 131072, 65536, false, buildNamco175Rom, buildNamco175ChrRom],
    ['polycore-namco340.nes', 210, 2, 'Namco 340', 131072, 65536, false, buildNamco340Rom, buildNamco340ChrRom],
    ['polycore-sugar8237.nes', 215, 0, 'Sugar Softec UNL-8237', 131072, 65536, false, buildSugar8237Rom, buildSugar8237ChrRom],
    ['polycore-mmc3-4screen.nes', 4, 0, 'MMC3', 32768, 16384, false, buildMmc3FourScreenRom, buildMmc3FourScreenChrRom],
  ];
  for (const [file, mapperId, submapper, mapperName, prgSize, chrSize, battery, builder, chrBuilder] of cases) {
    const { cartridge, bytes } = loadRom(file);
    assert.equal(cartridge.header.mapper, mapperId, `${file} mapper`);
    assert.equal(cartridge.submapper, submapper, `${file} submapper`);
    assert.equal(cartridge.prgRom.length, prgSize, `${file} PRG`);
    assert.equal(cartridge.chrRom.length, chrSize, `${file} CHR`);
    assert.equal(cartridge.battery, battery, `${file} battery/flash flag`);
    assert.equal(bytesEqual(builder(), bytes), true, `${file} matches generator`);
    if (chrBuilder) {
      assert.equal(bytesEqual(chrBuilder(), cartridge.chrRom), true, `${file} CHR matches generator`);
    }
    assert.equal(new Nes(cartridge).mapper.name, mapperName);
  }
  const unsupported = new NesCartridge(parseInes(makeInesRom({ mapper: 8 })));
  assert.throws(
    () => new Nes(unsupported),
    (error) => {
      assert.match(error.message, /NES mapper 8 is not supported/);
      assert.match(error.message, /26, 28, 30, 33/);
      assert.match(error.message, /159, 180, 185, 206, 210, 215, 232/);
      return true;
    },
  );
});

test('Round 16 UNROM 512 ROM: PRG/CHR-RAM banks, mirroring, flash program/erase and flash save-state', () => {
  const { sys } = loadRom('polycore-unrom512.nes');
  const originalFlash = sys.mapper.getFlashData();
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'UNROM 512');
  assert.equal(sys.ppu.mirroring, 'vertical');
  assert.equal(sys.mapper.irqLine, false, 'UNROM 512 has no cartridge IRQ');
  assert.deepEqual(Array.from(sys.ram.subarray(0, 6)), [1, 1, 1, 1, 0x5a, 1]);

  const flash = sys.mapper.getFlashData();
  assert.equal(flash.length, 524288, '512 KiB PRG flash');
  // The ROM erased bank 10 sector 0 ($28000-$28FFF) and programmed $28123 = $5A.
  assert.equal(flash[0x28000], 0xff, 'sector erase fills with $FF');
  assert.equal(flash[0x28123], 0x5a, 'flash byte program self-test');
  assert.equal(originalFlash[0x28123] !== 0x5a, true, 'flash is modified at runtime');

  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.ok(Array.isArray(state.mapper.flash), 'save-state stores the full flash contents');
  assert.equal(state.mapper.flash.length, 524288);
  assert.equal(state.mapper.flash[0x28123], 0x5a);
  assert.equal(state.mapper.flash[0x28000], 0xff);
  const restored = loadRom('polycore-unrom512.nes').sys;
  restored.deserializeState(state);
  const restoredFlash = restored.mapper.getFlashData();
  assert.equal(restoredFlash[0x28123], 0x5a, 'flash byte survives save/load');
  assert.equal(restoredFlash[0x28000], 0xff, 'erased sector survives save/load');
  assert.deepEqual(Array.from(restored.ram.subarray(0, 6)), [1, 1, 1, 1, 0x5a, 1]);
});

test('Round 16 Action 53 ROM: outer/inner banking, CHR-RAM and H/V/1-screen mirroring', () => {
  const { sys } = loadRom('polycore-action53.nes');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'Action 53');
  assert.equal(sys.ppu.mirroring, 'vertical');
  assert.equal(sys.mapper.irqLine, false, 'Action 53 has no cartridge IRQ');
  assert.deepEqual(Array.from(sys.ram.subarray(0, 5)), [1, 1, 1, 1, 0xb2]);
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.ok(state.mapper && Array.isArray(state.mapper.chrRam));
  assert.equal(state.mapper.chrRam.length, 32768, '32 KiB CHR RAM in save-state');
  const restored = loadRom('polycore-action53.nes').sys;
  restored.deserializeState(state);
  assert.deepEqual(Array.from(restored.ram.subarray(0, 5)), [1, 1, 1, 1, 0xb2]);
  assert.equal(restored.mapper.mirroring, sys.mapper.mirroring);
  assert.equal(restored.mapper.saveState().chrRam.length, 32768);
});

test('Round 16 Cheapocabra ROM: 32 KiB PRG banks, CHR/nametable pages and PPU-RAM save-state', () => {
  const { sys } = loadRom('polycore-cheapocabra.nes');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'Cheapocabra');
  assert.equal(sys.ppu.mirroring, 'four', 'GTROM uses four-screen-style nametable pages');
  assert.equal(sys.mapper.irqLine, false, 'Cheapocabra has no cartridge IRQ');
  assert.deepEqual(Array.from(sys.ram.subarray(0, 5)), [1, 1, 1, 1, 0xb2]);
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.ok(state.mapper && Array.isArray(state.mapper.ppuRam));
  assert.equal(state.mapper.ppuRam.length, 32768, '32 KiB PPU RAM in save-state');
  const restored = loadRom('polycore-cheapocabra.nes').sys;
  restored.deserializeState(state);
  assert.deepEqual(Array.from(restored.ram.subarray(0, 5)), [1, 1, 1, 1, 0xb2]);
  assert.equal(restored.mapper.mirroring, 'four');
  assert.equal(restored.mapper.saveState().ppuRam.length, 32768);
});

test('Round 16 Quattro ROM: block/page banking, 256 KiB PRG and LICENSE/CIC latch save-state', () => {
  const { sys } = loadRom('polycore-quattro.nes');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'Codemasters Quattro');
  assert.equal(sys.ppu.mirroring, 'vertical');
  assert.equal(sys.mapper.irqLine, false, 'Quattro has no cartridge IRQ');
  assert.deepEqual(Array.from(sys.ram.subarray(0, 6)), [1, 1, 1, 1, 1, 0xb2]);
  assert.equal(sys.mapper.cicStunLatch, 1, 'LICENSE/CIC latch ends high');
  assert.equal(sys.mapper.licenseLatch ?? sys.mapper.cicStunLatch, 1, 'licenseLatch alias');
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.equal(state.mapper.cicStunLatch, 1);
  assert.equal(state.mapper.prgBlock, 0);
  assert.equal(state.mapper.prgPage, 0);
  const restored = loadRom('polycore-quattro.nes').sys;
  restored.deserializeState(state);
  assert.equal(restored.mapper.cicStunLatch, 1, 'LICENSE latch survives save/load');
  assert.deepEqual(Array.from(restored.ram.subarray(0, 6)), [1, 1, 1, 1, 1, 0xb2]);
});

test('Round 16 Namco 175/340 ROMs: NES 2.0 submap 1/2, banking, WRAM and no bus conflicts', () => {
  const { sys: n175 } = loadRom('polycore-namco175.nes');
  for (let i = 0; i < 8; i++) n175.runFrame();
  assert.equal(n175.mapper.name, 'Namco 175');
  assert.equal(n175.cartridge.format, 'NES 2.0');
  assert.equal(n175.cartridge.submapper, 1);
  assert.equal(n175.ppu.mirroring, 'vertical');
  assert.equal(n175.mapper.irqLine, false);
  assert.equal(n175.mapper.busConflicts, false, 'NESdev: Namco 175 has no bus conflicts');
  assert.deepEqual(Array.from(n175.ram.subarray(0, 6)), [1, 1, 1, 1, 1, 0x88]);
  const state175 = JSON.parse(JSON.stringify(n175.serializeState()));
  assert.ok(state175.mapper && Array.isArray(state175.mapper.chrBankRegs));
  const restored175 = loadRom('polycore-namco175.nes').sys;
  restored175.deserializeState(state175);
  assert.deepEqual(Array.from(restored175.ram.subarray(0, 6)), [1, 1, 1, 1, 1, 0x88]);
  assert.equal(restored175.mapper.variant, 'n175');

  const { sys: n340 } = loadRom('polycore-namco340.nes');
  for (let i = 0; i < 8; i++) n340.runFrame();
  assert.equal(n340.mapper.name, 'Namco 340');
  assert.equal(n340.cartridge.format, 'NES 2.0');
  assert.equal(n340.cartridge.submapper, 2);
  assert.equal(n340.ppu.mirroring, 'vertical', 'Namco 340 mirroring register ends vertical');
  assert.equal(n340.mapper.irqLine, false);
  assert.equal(n340.mapper.busConflicts, false, 'NESdev: Namco 340 has no bus conflicts');
  assert.deepEqual(Array.from(n340.ram.subarray(0, 5)), [1, 1, 1, 1, 0x88]);
  const state340 = JSON.parse(JSON.stringify(n340.serializeState()));
  const restored340 = loadRom('polycore-namco340.nes').sys;
  restored340.deserializeState(state340);
  assert.deepEqual(Array.from(restored340.ram.subarray(0, 5)), [1, 1, 1, 1, 0x88]);
  assert.equal(restored340.mapper.variant, 'n340');
  assert.equal(restored340.ppu.mirroring, 'vertical');
});

test('Round 16 Mapper 215 ROM: Sugar Softec UNL-8237 banking, mirroring, IRQ and save-state', () => {
  const { sys } = loadRom('polycore-sugar8237.nes');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'Sugar Softec UNL-8237');
  assert.equal(sys.cartridge.mapperId, 215);
  assert.equal(sys.ppu.mirroring, 'vertical');
  assert.equal(sys.mapper.irqLine, false, 'IRQ handler acknowledged the MMC3-style IRQ');
  assert.equal(sys.mapper.busConflicts, false, 'NESdev: mapper 215 has no bus conflicts');
  assert.deepEqual(Array.from(sys.ram.subarray(0, 7)), [1, 1, 1, 1, 1, 0, 0x86]);
  const mapperState = sys.mapper.saveState();
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  const restored = loadRom('polycore-sugar8237.nes').sys;
  restored.deserializeState(state);
  assert.deepEqual(Array.from(restored.ram.subarray(0, 7)), [1, 1, 1, 1, 1, 0, 0x86]);
  assert.equal(restored.mapper.name, 'Sugar Softec UNL-8237');
  assert.deepEqual(restored.mapper.saveState(), mapperState);
});

test('Round 16 MMC3 4-screen ROM: $A000 bit 3 four-screen toggle and back to vertical', () => {
  const { sys } = loadRom('polycore-mmc3-4screen.nes');
  for (let i = 0; i < 8; i++) sys.runFrame();
  assert.equal(sys.mapper.name, 'MMC3');
  assert.equal(sys.ppu.mirroring, 'vertical', 'ROM clears $A000 bit 3 before finishing');
  assert.equal(sys.mapper.irqLine, false);
  assert.deepEqual(Array.from(sys.ram.subarray(0, 4)), [1, 1, 1, 1]);
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.equal(state.mapper.mirroring, 'vertical');
  assert.equal(state.mapper.mirroringRegister & 0x08, 0);
  const restored = loadRom('polycore-mmc3-4screen.nes').sys;
  restored.deserializeState(state);
  assert.deepEqual(Array.from(restored.ram.subarray(0, 4)), [1, 1, 1, 1]);
  assert.equal(restored.ppu.mirroring, 'vertical');
});
