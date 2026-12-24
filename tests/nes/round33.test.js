import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Mapper5 } from '../../systems/nes/Mapper5.js';
import {
  Nes,
  NES_PALETTE_RGB,
  mixChannels,
  MIXER_PCM_UNITS,
  hashNesState,
} from '../../systems/nes/index.js';
import {
  ROUND33_ROMS,
  ROUND33_ROM_FILES,
  buildMmc5MemoryRom,
  buildMmc5NametablesRom,
  buildMmc5GraphicsRom,
  buildMmc5AudioRom,
  buildMmc5IrqRom,
  buildMmc5MultiplierRom,
  buildMmc5SaveStateRom,
} from '../../scripts/round33-roms.js';
import { bytesEqual, makeInesRom } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

function loadRom(file, options = {}) {
  const bytes = new Uint8Array(readFileSync(join(ROM_DIR, file)));
  const cartridge = new NesCartridge(parseInes(bytes));
  return { sys: new Nes(cartridge, { rewind: false, ...options }), cartridge, bytes };
}

function pixelAt(fb, x, y) {
  const offset = (y * 256 + x) * 4;
  return Array.from(fb.subarray(offset, offset + 3));
}

function paletteRgb(index) {
  return Array.from(NES_PALETTE_RGB.subarray(index * 3, index * 3 + 3));
}

function makeMmc5Cart({ prgSize = 64 * 1024, chrSize = 64 * 1024, prgRamShift = 10 } = {}) {
  const prg = new Uint8Array(prgSize);
  const prgBanks = prgSize / 0x2000;
  const chr = new Uint8Array(chrSize);
  const chrBanks = chrSize / 0x400;
  for (let bank = 0; bank < prgBanks; bank++) prg[bank * 0x2000] = 0x40 + bank;
  for (let bank = 0; bank < chrBanks; bank++) chr[bank * 0x400] = 0x80 + bank;
  const rom = makeInesRom({
    mapper: 5,
    nes2: true,
    submapper: 0,
    prgRamShift,
    prg,
    chr,
    mirroring: 'horizontal',
  });
  const cartridge = new NesCartridge(parseInes(rom));
  return { cartridge, mapper: new Mapper5(cartridge), prg, chr };
}

function goldenAudioHash(file, frames) {
  const { sys } = loadRom(file, { headless: true });
  const apu = sys.apu;
  let latest = null;
  apu.drainSamples = function drainSamplesCapture() {
    const out = Float32Array.from(this.sampleBuffer);
    this.sampleBuffer.length = 0;
    latest = out;
    return out;
  };
  const hash = createHash('sha256');
  let total = 0;
  try {
    for (let i = 0; i < frames; i++) {
      latest = null;
      sys.runFrame();
      assert.ok(latest, `golden ${file}: frame ${i} drained`);
      hash.update(Buffer.from(latest.buffer, latest.byteOffset, latest.byteLength));
      total += latest.length;
    }
  } finally {
    delete apu.drainSamples;
  }
  return { hash: hash.digest('hex'), total };
}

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

test('Round 33 test ROMs: builders match files, NES 2.0 headers and markers', () => {
  assert.deepEqual(ROUND33_ROM_FILES, [
    'polycore-mmc5-memory.nes',
    'polycore-mmc5-nametables.nes',
    'polycore-mmc5-graphics.nes',
    'polycore-mmc5-audio.nes',
    'polycore-mmc5-irq.nes',
    'polycore-mmc5-multiplier.nes',
    'polycore-mmc5-savestate.nes',
  ]);
  for (const [file, build] of ROUND33_ROMS) {
    const expected = new Uint8Array(readFileSync(join(ROM_DIR, file)));
    assert.equal(bytesEqual(build(), expected), true, `${file}: builder matches checked-in ROM`);
  }
  assert.equal(bytesEqual(buildMmc5MemoryRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-mmc5-memory.nes')))), true);
  assert.equal(bytesEqual(buildMmc5NametablesRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-mmc5-nametables.nes')))), true);
  assert.equal(bytesEqual(buildMmc5GraphicsRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-mmc5-graphics.nes')))), true);
  assert.equal(bytesEqual(buildMmc5AudioRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-mmc5-audio.nes')))), true);
  assert.equal(bytesEqual(buildMmc5IrqRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-mmc5-irq.nes')))), true);
  assert.equal(bytesEqual(buildMmc5MultiplierRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-mmc5-multiplier.nes')))), true);
  assert.equal(bytesEqual(buildMmc5SaveStateRom(), new Uint8Array(readFileSync(join(ROM_DIR, 'polycore-mmc5-savestate.nes')))), true);

  const expectedSizes = [
    ['polycore-mmc5-memory.nes', 64 * 1024, 64 * 1024, 65536],
    ['polycore-mmc5-nametables.nes', 32 * 1024, 64 * 1024, 8192],
    ['polycore-mmc5-graphics.nes', 32 * 1024, 64 * 1024, 8192],
    ['polycore-mmc5-audio.nes', 32 * 1024, 8 * 1024, 8192],
    ['polycore-mmc5-irq.nes', 32 * 1024, 8 * 1024, 8192],
    ['polycore-mmc5-multiplier.nes', 32 * 1024, 8 * 1024, 8192],
    ['polycore-mmc5-savestate.nes', 64 * 1024, 64 * 1024, 65536],
  ];
  for (const [file, prgSize, chrSize, prgRamSize] of expectedSizes) {
    const { cartridge, bytes, sys } = loadRom(file, { headless: true });
    assert.equal(cartridge.format, 'NES 2.0', `${file}: NES 2.0`);
    assert.equal(cartridge.mapperId, 5, `${file}: mapper 5`);
    assert.equal(cartridge.submapper, 0, `${file}: submapper 0`);
    assert.equal(cartridge.prgRom.length, prgSize, `${file}: PRG size`);
    assert.equal(cartridge.chrRom.length, chrSize, `${file}: CHR size`);
    assert.equal(cartridge.prgRam.length, prgRamSize, `${file}: PRG-RAM size`);
    assert.equal(bytes.length, 16 + prgSize + chrSize, `${file}: file size`);
    assert.equal(sys.mapper.name, 'MMC5', `${file}: mapper name`);
    for (let i = 0; i < 12; i++) sys.runFrame();
    assert.equal(sys.ram[0x00], 0x5e, `${file}: magic marker`);
    assert.equal(sys.ram[0x01], 1, `${file}: pass marker`);
    assert.equal(sys.ram[0x0f], 0xd0, `${file}: final marker`);
  }
});

test('MMC5 memory: PRG modes 0-3, 64 KiB PRG-RAM, write protection, CHR modes and ExRAM', () => {
  const { mapper, cartridge } = makeMmc5Cart();

  // PRG mode 0: $5117 selects a 32 KiB block; low two bits ignored.
  mapper.cpuWrite(0x5100, 0);
  mapper.cpuWrite(0x5117, 6);
  assert.deepEqual([0, 1, 2, 3].map((slot) => mapper.prgBankFor(0x8000 + slot * 0x2000)), [4, 5, 6, 7]);

  // Mode 1: $5115 16 KiB + $5117 16 KiB, bit 7 set for ROM at $5115.
  mapper.cpuWrite(0x5117, 6);
  mapper.cpuWrite(0x5100, 1);
  mapper.cpuWrite(0x5115, 0x82);
  mapper.cpuWrite(0x5117, 0x86);
  assert.deepEqual([0, 1, 2, 3].map((slot) => mapper.prgBankFor(0x8000 + slot * 0x2000)), [2, 3, 6, 7]);

  // Mode 2: 16 + 8 + 8 KiB.
  mapper.cpuWrite(0x5100, 2);
  mapper.cpuWrite(0x5115, 0x84);
  mapper.cpuWrite(0x5116, 0x86);
  mapper.cpuWrite(0x5117, 0x82);
  assert.deepEqual([0, 1, 2, 3].map((slot) => mapper.prgBankFor(0x8000 + slot * 0x2000)), [4, 5, 6, 2]);

  // Mode 3: four 8 KiB registers, $5114-$5116 RAM window with bit 7 clear,
  // $5117 stays ROM even when its bit 7 is clear.
  mapper.cpuWrite(0x5100, 3);
  mapper.cpuWrite(0x5102, 2);
  mapper.cpuWrite(0x5103, 1);
  mapper.cpuWrite(0x5114, 0x02);
  mapper.cpuWrite(0x5115, 0x81);
  mapper.cpuWrite(0x5116, 0x03);
  mapper.cpuWrite(0x5117, 0x02);
  assert.equal(mapper.slotRam[0], true);
  assert.equal(mapper.slotRam[1], false);
  assert.equal(mapper.slotRam[2], true);
  assert.equal(mapper.slotRam[3], false, '$5117 always maps ROM');
  assert.equal(mapper.prgBankFor(0xe000), 2);
  mapper.cpuWrite(0x8000, 0x5a);
  mapper.cpuWrite(0xc000, 0xa5);
  assert.equal(cartridge.prgRam[2 * 0x2000], 0x5a);
  assert.equal(cartridge.prgRam[3 * 0x2000], 0xa5);
  mapper.cpuWrite(0x5114, 0x80);
  mapper.cpuWrite(0x5116, 0x82);
  mapper.cpuWrite(0x5117, 0x07);

  // PRG-RAM 64 KiB: all eight 8 KiB banks distinct, $5113 bits 4-7 ignored.
  for (let bank = 0; bank < 8; bank++) {
    mapper.cpuWrite(0x5113, 0xf0 | bank);
    assert.equal(mapper.wramBase, bank);
    mapper.cpuWrite(0x6000, 0x30 + bank);
    mapper.cpuWrite(0x7fff, 0xa0 + bank);
  }
  for (let bank = 0; bank < 8; bank++) {
    mapper.cpuWrite(0x5113, bank);
    assert.equal(mapper.cpuRead(0x6000), 0x30 + bank, `PRG-RAM bank ${bank} start`);
    assert.equal(mapper.cpuRead(0x7fff), 0xa0 + bank, `PRG-RAM bank ${bank} end`);
  }
  mapper.cpuWrite(0x5113, 0x08 | 3);
  assert.equal(mapper.wramBase, 3, '$5113 bank 11 wraps modulo 8 banks');
  mapper.cpuWrite(0x5113, 5);
  for (const [protect1, protect2, writable] of [[0, 1, false], [2, 0, false], [2, 3, false], [1, 1, false], [2, 1, true]]) {
    mapper.cpuWrite(0x5102, protect1);
    mapper.cpuWrite(0x5103, protect2);
    const before = mapper.cpuRead(0x6000);
    mapper.cpuWrite(0x6000, 0xee);
    assert.equal(mapper.cpuRead(0x6000), writable ? 0xee : before, `protect ${protect1}/${protect2}`);
    if (writable) mapper.cpuWrite(0x6000, before);
  }

  // CHR mode 0-3 bank layouts and 10-bit registers with $5130 upper bits.
  mapper.cpuWrite(0x5101, 0);
  mapper.cpuWrite(0x5130, 0);
  mapper.cpuWrite(0x5127, 3);
  mapper.cpuWrite(0x512b, 4);
  mapper.ppu = { ctrl: 0, mask: 0, renderingEnabled: () => false };
  assert.equal(mapper.ppuRead(0x0000), mapper.cartridge.chrRom[3 * 8 * 1024]);
  mapper.ppu = { ctrl: 0x20, mask: 0x18, renderingEnabled: () => true };
  assert.equal(mapper.ppuRead(0x0000, { rendering: true, sprite: false }), mapper.cartridge.chrRom[4 * 8 * 1024]);
  assert.equal(mapper.ppuRead(0x0000, { rendering: true, sprite: true }), mapper.cartridge.chrRom[3 * 8 * 1024]);

  mapper.cpuWrite(0x5101, 1);
  mapper.cpuWrite(0x5123, 2);
  mapper.cpuWrite(0x5127, 3);
  assert.equal(mapper.ppuRead(0x0000), mapper.cartridge.chrRom[2 * 4 * 1024]);
  assert.equal(mapper.ppuRead(0x1000), mapper.cartridge.chrRom[3 * 4 * 1024]);

  mapper.cpuWrite(0x5101, 2);
  mapper.cpuWrite(0x5130, 1);
  mapper.cpuWrite(0x5121, 5);
  assert.equal(mapper.chrAddressFor(0, 0x0000), (0x105 << 11));
  assert.equal(mapper.chrAddressFor(0, 0x07ff), (0x105 << 11) + 0x7ff);

  mapper.cpuWrite(0x5101, 3);
  mapper.cpuWrite(0x5130, 3);
  for (let slot = 0; slot < 8; slot++) mapper.cpuWrite(0x5120 + slot, slot + 0x10);
  for (let slot = 0; slot < 8; slot++) {
    assert.equal(mapper.vromBank[slot], 0x300 | (slot + 0x10));
    assert.equal(mapper.chrAddressFor(slot, 0x3ff), ((0x300 | (slot + 0x10)) << 10) | 0x3ff);
  }
  assert.equal(mapper.vromBank[8], 0x3ff, 'unwritten CHR set B registers reset to 0x3ff');
});

test('MMC5 ExRAM CPU access modes: mode 2 R/W, mode 3 read-only, mode 0/1 in-frame writes or zero', () => {
  const { mapper } = makeMmc5Cart();
  let inFrame = false;
  mapper.ppu = {
    ctrl: 0,
    mask: 0x18,
    renderingEnabled: () => true,
    readNametable: () => 0,
  };
  mapper.cpuWrite(0x5104, 2);
  mapper.cpuWrite(0x5c00, 0x12);
  mapper.cpuWrite(0x5fff, 0x34);
  assert.equal(mapper.cpuRead(0x5c00), 0x12);
  assert.equal(mapper.cpuRead(0x5fff), 0x34);
  mapper.cpuWrite(0x5104, 3);
  mapper.cpuWrite(0x5c00, 0x99);
  assert.equal(mapper.cpuRead(0x5c00), 0x12);
  assert.equal(mapper.cpuRead(0x5fff), 0x34);

  mapper.cpuWrite(0x5104, 0);
  assert.equal(mapper.cpuRead(0x5c00), 0, 'mode 0 CPU reads are open bus');
  mapper.cpuWrite(0x5c00, 0xaa);
  assert.equal(mapper.exram[0], 0x00, 'mode 0 write outside rendering stores 0');
  inFrame = true;
  mapper.inFrame = true;
  mapper.cpuWrite(0x5c00, 0xaa);
  assert.equal(mapper.exram[0], 0xaa, 'mode 0 write in-frame stores the value');
  mapper.cpuWrite(0x5104, 1);
  assert.equal(mapper.cpuRead(0x5c00), 0);
  mapper.cpuWrite(0x5c00, 0x55);
  assert.equal(mapper.exram[0], 0x55, 'mode 1 write in-frame stores the value');
  mapper.inFrame = false;
  inFrame = false;
  mapper.cpuWrite(0x5c00, 0x77);
  assert.equal(mapper.exram[0], 0x00, 'mode 1 write outside rendering stores 0');
});

test('MMC5 nametables: four $5105 sources, fill mode, extended attributes 8x8 vs normal 16x16', () => {
  const { mapper } = makeMmc5Cart();
  mapper.ppu = { ctrl: 0, mask: 0x18, renderingEnabled: () => true };

  mapper.cpuWrite(0x5104, 0);
  mapper.cpuWrite(0x5105, 0xe4); // page0 CIRAM0, page1 CIRAM1, page2 ExRAM, page3 fill
  mapper.cpuWrite(0x5106, 0x5a);
  mapper.cpuWrite(0x5107, 2);
  mapper.ppuWriteNametable(0x2000, 0x11);
  mapper.ppuWriteNametable(0x2400, 0x22);
  mapper.ppuWriteNametable(0x2800, 0x33);
  mapper.ppuWriteNametable(0x2c00, 0x77);
  assert.equal(mapper.ppuReadNametable(0x2000), 0x11);
  assert.equal(mapper.ppuReadNametable(0x2400), 0x22);
  assert.equal(mapper.ppuReadNametable(0x2800), 0x33);
  assert.equal(mapper.ppuReadNametable(0x2c00), 0x5a, 'fill tile ignores PPU writes');
  assert.equal(mapper.ppuReadNametable(0x2fc0), 0xaa, 'fill palette 2 replicated');
  mapper.cpuWrite(0x5106, 0xc3);
  mapper.cpuWrite(0x5107, 1);
  assert.equal(mapper.ppuReadNametable(0x2c00), 0xc3, 'fill tile follows $5106');
  assert.equal(mapper.ppuReadNametable(0x2fc0), 0x55, 'fill palette 1 replicated');

  // Modes 2/3: ExRAM nametable reads as zero and ignores PPU writes.
  mapper.cpuWrite(0x5104, 2);
  assert.equal(mapper.ppuReadNametable(0x2800), 0);
  mapper.ppuWriteNametable(0x2800, 0x88);
  assert.equal(mapper.cpuRead(0x5c00), 0x33, 'ExRAM nametable not writable in mode 2');

  // Extended attributes: tile bytes still come from the nametable source,
  // attributes come from the ExRAM byte latched for every 8x8 tile.
  mapper.cpuWrite(0x5105, 0x00);
  mapper.cpuWrite(0x5106, 0x00);
  mapper.cpuWrite(0x5107, 0);
  mapper.ppuWriteNametable(0x2000, 0x11);
  mapper.ppuWriteNametable(0x2001, 0x22);
  mapper.cpuWrite(0x5104, 2);
  mapper.cpuWrite(0x5c00, (2 << 6) | 5);
  mapper.cpuWrite(0x5c01, (1 << 6) | 7);
  mapper.cpuWrite(0x5c02, (3 << 6) | 9);
  mapper.cpuWrite(0x5c03, (0 << 6) | 11);
  mapper.cpuWrite(0x5104, 1);
  mapper.cpuWrite(0x5130, 1);
  const tile = (col) => ({ rendering: true, attribute: false, scanline: 0, tileColumn: col });
  const attr = (col) => ({ rendering: true, attribute: true, scanline: 0, tileColumn: col });
  assert.equal(mapper.ppuReadNametable(0x2000, tile(0)), 0x11);
  assert.equal(mapper.ppuReadNametable(0x23c0, attr(0)), 0xaa, 'tile 0 uses ExRAM palette 2');
  assert.equal(mapper.ppuReadNametable(0x2001, tile(1)), 0x22);
  assert.equal(mapper.ppuReadNametable(0x23c0, attr(1)), 0x55, 'tile 1 uses ExRAM palette 1 (8x8)');
  assert.equal(mapper.ppuReadNametable(0x2002, tile(2)), 0x00);
  assert.equal(mapper.ppuReadNametable(0x23c0, attr(2)), 0xff, 'tile 2 uses ExRAM palette 3 (8x8)');
  mapper.ppuReadNametable(0x2003, tile(3));
  assert.equal(mapper.ppuReadNametable(0x23c0, attr(3)), 0x00, 'tile 3 uses ExRAM palette 0 (8x8)');
  mapper.ppuReadNametable(0x2000, tile(0));
  assert.equal(
    mapper.backgroundChrAddress(0x0010, { rendering: true, sprite: false }),
    ((5 | (1 << 6)) << 12) | 0x0010,
    'extended-attribute CHR bank comes from ExRAM bits 0-5 plus $5130',
  );
  assert.notEqual(
    mapper.backgroundChrAddress(0x0010, { rendering: true, sprite: true }),
    ((5 | (1 << 6)) << 12) | 0x0010,
    'sprite fetches do not use extended attributes',
  );

  // Normal attributes are fetched from the shared PPU attribute table: tiles
  // 0-1 form one 16x16 quadrant group, while extended attributes differ per
  // 8x8 tile as shown above.
  mapper.cpuWrite(0x5104, 0);
  mapper.ppuWriteNametable(0x23c0, 0x55);
  assert.equal(
    mapper.ppuReadNametable(0x23c0, { rendering: true, attribute: true, tileColumn: 0 }),
    mapper.ppuReadNametable(0x23c0, { rendering: true, attribute: true, tileColumn: 1 }),
    'normal 16x16 attribute byte is shared by adjacent tiles',
  );
  assert.equal(
    mapper.ppuReadNametable(0x23c0, { rendering: true, attribute: true, tileColumn: 0 }),
    0x55,
  );
});

test('Round 33 nametable ROM renders extended-attribute tiles with 8x8 palettes and CHR banks', () => {
  const { sys } = loadRom('polycore-mmc5-nametables.nes');
  for (let i = 0; i < 4; i++) sys.runFrame();
  assert.equal(sys.mapper.exramMode, 1);
  assert.equal(sys.mapper.highChr, 1);
  assert.equal(sys.mapper.exram[0x000], 0x85);
  assert.equal(sys.mapper.exram[0x001], 0x47);
  const fb = sys.ppu.framebuffer;
  assert.deepEqual(pixelAt(fb, 4, 4), paletteRgb(0x02), 'tile 0: ExRAM palette 2, bank 5 + $5130 bit 0');
  assert.deepEqual(pixelAt(fb, 12, 4), paletteRgb(0x11), 'tile 1: ExRAM palette 1, bank 7 + $5130 bit 0');
});

test('MMC5 vertical split: right/left thresholds, transition tile, prefetch row and CL CHR wiring', () => {
  const { mapper } = makeMmc5Cart();
  mapper.ppu = { ctrl: 0, mask: 0x18, renderingEnabled: () => true };
  mapper.cpuWrite(0x5104, 0);
  for (let i = 0; i < 0x400; i++) mapper.exram[i] = (i * 7 + 3) & 0xff;
  mapper.exram[0x3c4] = 0x1b; // attribute quadrants: 0->3, 1->2, 2->0, 3->1
  mapper.cpuWrite(0x5200, 0xc0 | 16);
  mapper.cpuWrite(0x5201, 0);
  mapper.cpuWrite(0x5202, 3);
  const ctx = (col, scanline = 0, extra = {}) => ({
    rendering: true,
    sprite: false,
    attribute: false,
    scanline,
    tileColumn: col,
    ...extra,
  });
  assert.equal(mapper.splitActiveFor(ctx(15)), false, 'tile T-1 stays normal for a right split');
  assert.equal(mapper.splitActiveFor(ctx(16)), true, 'tile T is the first split tile');
  assert.equal(mapper.splitActiveFor(ctx(31)), true);
  assert.equal(mapper.splitActiveFor(ctx(32)), true);
  assert.equal(mapper.splitActiveFor(ctx(33)), true);
  assert.equal(mapper.splitActiveFor(ctx(34)), false, 'tile columns >= 34 are not split');
  assert.equal(mapper.ppuReadNametable(0x2000, ctx(15)), mapper.ppuReadNametable(0x2000, ctx(15)));
  assert.equal(mapper.ppuReadNametable(0x2000, ctx(15)), 0x00, 'left tile reads CIRAM (0)');
  assert.equal(mapper.ppuReadNametable(0x2000, ctx(16)), mapper.exram[16], 'right tile reads ExRAM col 16');
  assert.equal(
    mapper.ppuReadNametable(0x23c0, ctx(16, 0, { attribute: true })),
    (0x1b & 3) * 0x55,
    'split attribute quadrant 0 selects palette 3',
  );
  assert.equal(
    mapper.ppuReadNametable(0x23c0, ctx(18, 0, { attribute: true })),
    ((0x1b >> 2) & 3) * 0x55,
    'split attribute quadrant 1 selects palette 2',
  );
  assert.equal(
    mapper.backgroundChrAddress(0x0107, ctx(16)),
    (3 << 12) | 0x0107,
    'CL split CHR keeps PPU A11-A0 including fine Y',
  );

  // Left split: tiles 0..T-1 use ExRAM, tile T is normal.
  mapper.cpuWrite(0x5200, 0x80 | 8);
  assert.equal(mapper.splitActiveFor(ctx(0)), true);
  assert.equal(mapper.splitActiveFor(ctx(7)), true);
  assert.equal(mapper.splitActiveFor(ctx(8)), false);
  assert.equal(mapper.splitActiveFor(ctx(9)), false);

  // Vertical split scroll uses the per-fetch scanline (including prefetched
  // tiles for the next line) and wraps 240/256 as on hardware.
  mapper.cpuWrite(0x5200, 0xc0 | 16);
  mapper.cpuWrite(0x5201, 8);
  const line1 = ctx(16, 1);
  assert.equal(mapper.splitYFor(1), 9);
  assert.equal(mapper.ppuReadNametable(0x2000, line1), mapper.exram[(1 << 5) | 16]);
  assert.equal(mapper.ppuReadNametable(0x2000, ctx(16, 0)), mapper.exram[0x30]);
  mapper.cpuWrite(0x5201, 239);
  assert.equal(mapper.splitYFor(1), 0);
  assert.equal(mapper.splitYFor(239), 238);
  mapper.cpuWrite(0x5201, 248);
  assert.equal(mapper.splitYFor(0), 248, '$5201 >= 240 counts to 255 before wrapping to 0');
  assert.equal(mapper.splitYFor(8), 0);
  assert.equal(mapper.splitYFor(9), 1);

  // ExRAM modes 2/3 and disabled split do not substitute. Mode 1 keeps the
  // split active; the split branch takes precedence over extended attributes
  // inside the split region, while the normal region uses extended attributes.
  mapper.cpuWrite(0x5200, 0xc0 | 16);
  mapper.cpuWrite(0x5201, 0);
  mapper.cpuWrite(0x5104, 2);
  assert.equal(mapper.splitActiveFor(ctx(16)), false);
  mapper.cpuWrite(0x5104, 1);
  assert.equal(mapper.splitActiveFor(ctx(16)), true, 'vertical split remains active in ExRAM mode 1');
  assert.equal(
    mapper.ppuReadNametable(0x2000, ctx(16)),
    mapper.exram[16],
    'split region takes precedence over ExRAM nametable reads',
  );
  assert.equal(mapper.ppuReadNametable(0x2000, ctx(0)), 0, 'normal CIRAM read outside split in mode 1');
  mapper.cpuWrite(0x5104, 0);
  mapper.cpuWrite(0x5200, 0x10);
  assert.equal(mapper.splitActiveFor(ctx(16)), false);
});

test('Round 33 graphics ROM: 8x16 sprites, right split transition and split scroll pixels', () => {
  const { sys } = loadRom('polycore-mmc5-graphics.nes');
  for (let i = 0; i < 4; i++) sys.runFrame();
  const mapper = sys.mapper;
  assert.equal(mapper.chrMode, 3);
  assert.equal(mapper.splitEnabled, true);
  assert.equal(mapper.splitRight, true);
  assert.equal(mapper.splitThreshold, 16);
  assert.equal(mapper.splitScroll, 8);
  assert.equal(mapper.splitBank, 2);
  assert.deepEqual(Array.from(mapper.vromBank.subarray(0, 3)), [1, 2, 5]);

  const fb = sys.ppu.framebuffer;
  assert.deepEqual(pixelAt(fb, 4, 4), paletteRgb(0x16), 'left background CIRAM tile 0 bank 0');
  assert.deepEqual(pixelAt(fb, 124, 4), paletteRgb(0x16), 'tile 15 (T-1) still left side');
  assert.deepEqual(
    pixelAt(fb, 128, 4),
    paletteRgb(0x14),
    'tile 16 (T) is the first split tile: row 1 tile 1, palette 3',
  );
  assert.deepEqual(pixelAt(fb, 132, 4), paletteRgb(0x14), 'split scroll row 1 (scanline 0..7)');
  assert.deepEqual(
    pixelAt(fb, 132, 12),
    paletteRgb(0x18),
    'split scroll advances to row 2 / tile 0 after 8 scanlines',
  );

  // 8x16 sprites use sprite set A ($5120-$5122) while the background uses
  // set B ($5128); top and bottom 8x8 halves come from the same 1 KiB bank.
  assert.deepEqual(pixelAt(fb, 24, 44), paletteRgb(0x2a), 'sprite 0 top: $5120 bank 1, tile 0, palette 0');
  assert.deepEqual(pixelAt(fb, 24, 52), paletteRgb(0x12), 'sprite 0 bottom: tile 1 of the same bank');
  assert.deepEqual(pixelAt(fb, 54, 44), paletteRgb(0x11), 'sprite 1: tile $40 selects $5121 bank 2');
  assert.deepEqual(pixelAt(fb, 84, 44), paletteRgb(0x02), 'sprite 2: tile $80 selects $5122 bank 5');
});

test('MMC5 audio: pulse frame sequencer, $5015 status, PCM write/read modes and zero-trip', () => {
  const { mapper } = makeMmc5Cart({ chrSize: 8 * 1024, prgRamShift: 0 });
  mapper.cpuWrite(0x5015, 3);
  assert.equal(mapper.cpuRead(0x5015), 0);
  mapper.cpuWrite(0x5000, 0x5f); // duty 1, halt, constant 15
  mapper.cpuWrite(0x5001, 0xff); // ignored: no sweep
  mapper.cpuWrite(0x5002, 0x04);
  mapper.cpuWrite(0x5003, 0x08); // length index 1 -> 254, phase reset
  mapper.cpuWrite(0x5004, 0x30);
  mapper.cpuWrite(0x5004, 0x94); // duty 2, constant volume 4, no halt
  mapper.cpuWrite(0x5006, 0x00);
  mapper.cpuWrite(0x5007, 0x08);
  assert.equal(mapper.pulse1.period, 4);
  assert.equal(mapper.pulse2.period, 0);
  assert.equal(mapper.pulse1.length, 254);
  assert.equal(mapper.pulse2.length, 254);
  assert.equal(mapper.cpuRead(0x5015), 3);

  // Period 0 and low periods are not muted (no sweep mute on MMC5 pulses).
  mapper.advanceCpuCycles(2);
  assert.equal(mapper.pulse2.dutyIndex, 1);
  assert.equal(mapper.pulse2.output, 4);
  mapper.cpuWrite(0x5004, 0x1f);
  assert.equal(mapper.pulse2.output, 15, 'constant volume 15 with period 0');

  // Frame sequencer clocks length and envelope every 7424 CPU cycles.
  mapper.cpuWrite(0x5000, 0x03); // halt off, envelope volume 3, not constant
  mapper.cpuWrite(0x5003, 0x08);
  mapper.advanceCpuCycles(7424);
  assert.equal(mapper.pulse1.envelope.decay, 15, 'envelope start loads decay 15 on the first clock');
  assert.equal(mapper.pulse1.length, 253, 'length clocked once');
  mapper.advanceCpuCycles(4 * 7424);
  assert.equal(mapper.pulse1.envelope.decay, 14);
  assert.equal(mapper.pulse1.length, 249);

  // Disable clears length; $5003 with disabled channel does not reload it.
  mapper.cpuWrite(0x5015, 2);
  assert.equal(mapper.cpuRead(0x5015), 2);
  mapper.cpuWrite(0x5003, 0x08);
  assert.equal(mapper.pulse1.length, 0);
  mapper.cpuWrite(0x5015, 3);
  mapper.cpuWrite(0x5003, 0x18);
  assert.equal(mapper.cpuRead(0x5015), 3);

  // PCM write mode: zero leaves the DAC level unchanged and trips IRQ; $5010
  // reports bit 7 = trip AND enable and bit 0 = MMC5A revision (0 here).
  mapper.cpuWrite(0x5010, 0x80);
  mapper.cpuWrite(0x5011, 0x80);
  assert.equal(mapper.pcmValue, 0x80);
  mapper.cpuWrite(0x5011, 0x00);
  assert.equal(mapper.pcmValue, 0x80, 'zero write leaves DAC at $80');
  assert.equal(mapper.irqLine, true);
  assert.equal(mapper.cpuRead(0x5010), 0x80);
  assert.equal(mapper.irqLine, false, '$5010 read clears PCM IRQ trip');
  assert.equal(mapper.cpuRead(0x5010), 0x00);
  mapper.cpuWrite(0x5010, 0x00);
  mapper.cpuWrite(0x5011, 0x7f);
  assert.equal(mapper.pcmValue, 0x7f);

  // Read mode: $5011 writes are ignored, reads from $8000-$BFFF update DAC;
  // read only from $C000+ does not.
  mapper.cpuWrite(0x5100, 3);
  mapper.cpuWrite(0x5114, 0x80);
  mapper.cpuWrite(0x5117, 0x80);
  mapper.cartridge.prgRom[0] = 0x44;
  mapper.cartridge.prgRom[1] = 0x00;
  mapper.cpuWrite(0x5010, 0x01);
  mapper.cpuWrite(0x5011, 0x22);
  assert.equal(mapper.pcmValue, 0x7f, '$5011 ignored in read mode');
  assert.equal(mapper.cpuRead(0x8000), 0x44);
  assert.equal(mapper.pcmValue, 0x44);
  assert.equal(mapper.cpuRead(0x8001), 0x00);
  assert.equal(mapper.pcmValue, 0x44, 'zero sample leaves DAC unchanged');
  assert.equal(mapper.cpuRead(0xc000) !== undefined, true);
  assert.equal(mapper.pcmValue, 0x44, 'reads above $BFFF do not feed PCM');
  mapper.cpuWrite(0x5010, 0x81);
  assert.equal(mapper.irqLine, true, 'tripped zero sample raises IRQ when enabled');
  assert.equal(mapper.cpuRead(0x5010) & 0x80, 0x80);
  assert.equal(mapper.irqLine, false);

  // MMC5A revision bit and pulse transfer through Apu.externalAudio.
  const { cartridge: aCarty, mapper: aMapper } = (() => {
    const rom = makeInesRom({
      mapper: 5,
      nes2: true,
      submapper: 1,
      prg: new Uint8Array(32 * 1024),
      chr: new Uint8Array(8 * 1024),
      mirroring: 'horizontal',
    });
    const cart = new NesCartridge(parseInes(rom));
    return { cartridge: cart, mapper: new Mapper5(cart) };
  })();
  assert.equal(aMapper.cpuRead(0x5010), 0x01);
  const sys = new Nes(aCarty, { rewind: false });
  sys.bus.write8(0x5015, 1);
  sys.bus.write8(0x5000, 0x1f);
  sys.bus.write8(0x5002, 0x00);
  sys.bus.write8(0x5003, 0x08);
  sys.bus.write8(0x5011, 0x40);
  sys.advanceTiming(2);
  assert.equal(sys.mapper.audioMix.pulse1, 15);
  assert.equal(
    sys.apu.mix(),
    mixChannels(0, 0, sys.apu.triangle.output, 0, 0, sys.mapper.audioMix.pcm, sys.mapper.audioMix.pulse1, sys.mapper.audioMix.pulse2),
    'APU mix includes MMC5 PCM and both pulse channels through the measured LUT chain',
  );
  assert.equal(MIXER_PCM_UNITS, 254);
});

test('Round 33 audio ROM markers and golden audio hashes for existing ROMs', () => {
  const { sys } = loadRom('polycore-mmc5-audio.nes', { headless: true });
  for (let i = 0; i < 12; i++) sys.runFrame();
  assert.equal(sys.ram[0x04], 3, '$5015 status after enabling/loading both pulse lengths');
  assert.equal(sys.ram[0x05], 0, '$5015 status after disable');
  assert.equal(sys.ram[0x06], 0x80, '$5010 reported PCM zero-write IRQ');
  assert.equal(sys.ram[0x07], 0, '$5010 acknowledge cleared PCM IRQ');
  assert.equal(sys.mapper.soundEnable, 3);
  assert.equal(sys.mapper.pulse1.enabled, true);
  assert.equal(sys.mapper.pulse2.enabled, true);
  assert.equal(sys.mapper.pulse1.period, 0x80);
  assert.equal(sys.mapper.pulse2.period, 0x40);
  assert.ok(sys.mapper.pulse1.length > 0 && sys.mapper.pulse2.length > 0);
  assert.ok(sys.mapper.pcmValue === 0x80 || sys.mapper.pcmValue === 0xc0);
  assert.equal(sys.mapper.pulse1.duty, 0);
  assert.equal(sys.mapper.pulse2.duty, 1, '$5004 duty bits');
  assert.equal(sys.mapper.pulse1.lengthHalt, true);
  assert.equal(sys.mapper.pulse2.lengthHalt, true);

  // Golden hashes freeze the audio output of existing ROMs across MMC5 work.
  // Round 36 changed two model points: (1) a silenced triangle holds its DAC
  // sequence value (NESdev APU Triangle, reset position 0 = 15) instead of
  // returning 0; (2) the RC high-pass starts at its quiescent point on the idle
  // mixer baseline (triangle 15), so a ROM that never writes the APU still
  // outputs exact zero instead of an artificial startup DC pop.
  // Round 37 models the 7-cycle /RESET bus sequence: Nes.reset() now advances
  // the APU by 7 CPU cycles and the PPU by 21 dots while reset holds, so the
  // first opcode and every later write are 7 cycles later on the APU/PPU
  // timeline. The same number of samples (22013) is still produced per 30
  // frames, but the frame window and every startup write move relative to the
  // frame boundary, changing all three hashes. The mixer/filter math itself
  // is unchanged (tested directly in round33/round37).
  assert.deepEqual(goldenAudioHash('polycore-apu-timing.nes', 30), {
    hash: '539ab96336692e64d60b4419657df60734b32ebda3d113b96a4a27c8ae42cc80',
    total: 22013,
  });
  assert.deepEqual(goldenAudioHash('polycore-mmc5.nes', 30), {
    hash: '4f61f2c2467570893cecb44036087df4264eb96bb7dc17f05331bc63209f4700',
    total: 22013,
  });
  assert.deepEqual(goldenAudioHash('polycore-mmc5a.nes', 30), {
    hash: '3a61dd57607b5e717d3f6a67be78d563b81874a5cf012871b7881df96adeeb2f',
    total: 22013,
  });
});

test('MMC5 scanline IRQ: snoop 239->241 reset, target rules, $5204 bit 7/6 order and multiplier', () => {
  const { mapper } = makeMmc5Cart({ prgSize: 32 * 1024, chrSize: 8 * 1024, prgRamShift: 0 });
  mapper.ppu = { ctrl: 0, mask: 0x18, renderingEnabled: () => true, readNametable: () => 0 };
  const nt = (address, extra = {}) => mapper.onPpuNametableRead(address, {
    rendering: true,
    sprite: false,
    ...extra,
  });
  const line = (tile = 0x2000, attr = 0x23c0) => {
    nt(tile);
    nt(tile);
    nt(tile);
    nt(attr);
  };
  mapper.cpuWrite(0x5203, 239);
  mapper.cpuWrite(0x5204, 0x80);
  line(); // scanline 0 starts the frame
  for (let i = 1; i <= 239; i++) line();
  assert.equal(mapper.inFrame, true);
  assert.equal(mapper.scanlineCounter, 239);
  assert.equal(mapper.irqPending, true, 'target 239 fires on scanline 239');
  line(); // detection after scanline 239 = 241st scanline
  assert.equal(mapper.inFrame, false, '241st scanline ends the frame');
  assert.equal(mapper.scanlineCounter, 0);
  assert.equal(mapper.irqPending, false, 'pending flag cleared by the 241st scanline reset');

  // Re-enter frame: target 0 and 240-255 never fire; target 0 clears a
  // pending flag when the next frame starts.
  mapper.cpuWrite(0x5203, 0);
  line();
  assert.equal(mapper.inFrame, true);
  assert.equal(mapper.scanlineCounter, 0);
  assert.equal(mapper.irqPending, false);
  for (let i = 1; i < 10; i++) line();
  assert.equal(mapper.scanlineCounter, 9);
  assert.equal(mapper.irqPending, false, 'target 0 never matches');
  mapper.cpuWrite(0x5203, 240);
  for (let i = 10; i <= 239; i++) line();
  assert.equal(mapper.scanlineCounter, 239);
  assert.equal(mapper.irqPending, false, 'target 240 never matches');
  line();
  assert.equal(mapper.inFrame, false, '241st scanline resets the frame');

  // Pending flag with IRQ output disabled; $5204 bit 7 pending, bit 6 in-frame.
  mapper.cpuWrite(0x5203, 3);
  mapper.cpuWrite(0x5204, 0x00);
  line();
  line();
  line();
  line();
  assert.equal(mapper.irqPending, true);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.cpuRead(0x5204), 0xc0, 'read returns bit 7 pending + bit 6 in-frame');
  assert.equal(mapper.irqPending, false, 'read clears only pending');
  assert.equal(mapper.cpuRead(0x5204), 0x40, 'in-frame remains set');

  // Write bit 7 enables output; enabling with pending asserted raises IRQ.
  mapper.irqPending = true;
  mapper.cpuWrite(0x5204, 0x80);
  assert.equal(mapper.irqLine, true);
  mapper.cpuWrite(0x5204, 0x00);
  assert.equal(mapper.irqLine, false);
  mapper.irqPending = false;

  // $5204 bits 0-5 read as zero.
  assert.equal(mapper.cpuRead(0x5204) & 0x3f, 0);

  // Multiplier: all edge products and immediate readback.
  for (const [a, b] of [[0, 0], [0, 255], [255, 0], [1, 255], [173, 211], [255, 255], [128, 128]]) {
    mapper.cpuWrite(0x5205, a);
    mapper.cpuWrite(0x5206, b);
    const product = a * b;
    assert.equal(mapper.cpuRead(0x5205), product & 0xff, `${a}*${b} low`);
    assert.equal(mapper.cpuRead(0x5206), (product >> 8) & 0xff, `${a}*${b} high`);
  }
});

test('Round 33 IRQ and multiplier ROM markers', () => {
  const irq = loadRom('polycore-mmc5-irq.nes', { headless: true }).sys;
  for (let i = 0; i < 12; i++) irq.runFrame();
  assert.equal(irq.ram[0x00], 0x5e);
  assert.equal(irq.ram[0x01], 1);
  assert.equal(irq.ram[0x02], 0xc0, 'pending flag seen with IRQ output disabled');
  assert.equal(irq.ram[0x03], 0x40, '$5204 read cleared pending, kept in-frame');
  assert.equal(irq.ram[0x04], 0xc0, 'IRQ handler saw pending + in-frame');
  assert.ok(irq.ram[0x10] >= 3, 'scanline IRQ fired every frame');
  assert.ok(irq.ram[0x20] >= 3, 'NMI frame counter advanced');
  assert.equal(irq.ram[0x0f], 0xd0);
  assert.equal(irq.mapper.irqEnabled, true);

  const mult = loadRom('polycore-mmc5-multiplier.nes', { headless: true }).sys;
  for (let i = 0; i < 12; i++) mult.runFrame();
  assert.equal(mult.ram[0x00], 0x5e);
  assert.equal(mult.ram[0x01], 1);
  assert.deepEqual(Array.from(mult.ram.subarray(0x02, 0x08)), [0xc0, 0x40, 0x97, 0x8e, 0x01, 0xfe]);
  assert.equal(mult.ram[0x0f], 0xd0);
  assert.equal(mult.mapper.mult1, 173);
  assert.equal(mult.mapper.mult2, 211);
  assert.equal(mult.mapper.irqEnabled, false, 'pending bit read works with IRQ output disabled');
});

test('Round 33 save-state: NES2 mapper block, legacy compatibility and validation', () => {
  const { sys, bytes } = loadRom('polycore-mmc5-savestate.nes', { headless: true });
  for (let i = 0; i < 3; i++) sys.runFrame();
  sys.apu.drainSamples();
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.equal(state.version, 2);
  assert.equal(state.block.tag, 'NES2');
  assert.equal(state.block.version, 1);
  assert.deepEqual(Object.keys(state.block.payload).sort(), ['apu', 'cpu', 'mapper', 'ppu']);
  assert.equal(state.block.payload.mapper.name, 'MMC5');
  assert.equal(state.block.payload.mapper.version, 3);
  for (const key of [
    'prgMode', 'chrMode', 'ramProtect1', 'ramProtect2', 'exramMode', 'ntMap',
    'fillTile', 'fillAttr', 'wramBase', 'prgRegs', 'vromBank', 'highChr',
    'splitEnabled', 'splitRight', 'splitThreshold', 'splitScroll', 'splitBank',
    'irqTarget', 'irqPending', 'irqEnabled', 'inFrame', 'scanlineCounter',
    'lastPpuReadAddr', 'ntMatchCount', 'ppuIdleCounter', 'ppuMaskRendering',
    'idleClearPending', 'idleCyclesPrecounted',
    'mult1', 'mult2', 'pcmValue', 'pcmMode', 'pcmIrqEnabled', 'pcmIrqTripped',
    'soundEnable', 'audioCycleAccumulator', 'pulse1', 'pulse2',
    'mmc5aPortControl', 'mmc5aPortData', 'mmc5aTimerValue', 'mmc5aTimerRunning',
    'mmc5aTimerIrqFlag', 'exByte', 'exramArbitration', 'exramPendingWrites',
    'exramLastConflict', 'ciram', 'exram',
  ]) {
    assert.ok(Object.prototype.hasOwnProperty.call(state.block.payload.mapper.state, key), `NES2 MMC5 state key ${key}`);
  }
  assert.deepEqual(state.block.payload.mapper.state, state.mapper);

  // A v2 state without payload.mapper (pre-Round-33 format) still loads from
  // the top-level mapper snapshot.
  const legacyPayload = { ...state.block.payload };
  delete legacyPayload.mapper;
  const legacyBlock = { ...state.block, payload: legacyPayload };
  legacyBlock.length = Buffer.byteLength(JSON.stringify(legacyPayload), 'utf8');
  const legacyState = { ...state, block: legacyBlock };
  const legacyRestored = new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false });
  legacyRestored.deserializeState(legacyState);
  assert.equal(
    hashNesState(legacyRestored.serializeState()),
    hashNesState(sys.serializeState()),
    'state without NES2 mapper block restores identically via top-level mapper state',
  );

  // Version-1 state without any NES2 block still restores the MMC5 snapshot.
  const v1 = JSON.parse(JSON.stringify(state));
  v1.version = 1;
  delete v1.block;
  const v1Restored = new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false });
  v1Restored.deserializeState(v1);
  assert.deepEqual(v1Restored.mapper.saveState(), sys.mapper.saveState());
  assert.equal(v1Restored.mapper.splitEnabled, true);
  assert.equal(v1Restored.mapper.irqEnabled, true);

  // Malformed mapper payloads are rejected before mutating state.
  const withMapperPayload = (mapperPayload, labelField = 'state') => {
    const payload = { ...state.block.payload, mapper: mapperPayload };
    if (labelField === 'state') payload.mapper = { ...mapperPayload, state: mapperPayload.state ?? {} };
    const block = { ...state.block, payload };
    block.length = Buffer.byteLength(JSON.stringify(payload), 'utf8');
    return { ...state, block };
  };
  const victim = new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false });
  assert.throws(
    () => victim.deserializeState(withMapperPayload({ name: 'MMC5', version: 4, state: state.mapper }, 'raw')),
    /unsupported mapper state version 4/
  );
  assert.throws(
    () => victim.deserializeState(withMapperPayload({ name: 'MMC5', version: 1, state: null }, 'raw')),
    /mapper\.state must be an object/,
  );
  assert.throws(
    () => victim.deserializeState({ ...state, block: { ...state.block, payload: { ...state.block.payload, mapper: [] }, length: state.block.length } }),
    /mapper payload must be an object|payload length mismatch/,
  );

  // New NROM states keep the original three-key NES2 payload.
  const nrom = loadRom('polycore-apu-timing.nes', { headless: true }).sys;
  nrom.runFrame();
  assert.deepEqual(Object.keys(nrom.serializeState().block.payload).sort(), ['apu', 'cpu', 'ppu']);
});

function compare300Frames(label, savePoint) {
  const { sys, bytes } = loadRom('polycore-mmc5-savestate.nes', { headless: true });
  for (let i = 0; i < 2; i++) sys.runFrame();
  let guard = 0;
  while (!savePoint(sys)) {
    sys.step();
    if (++guard > 300000) throw new Error(`${label}: save point not reached`);
  }
  assert.equal(sys.ram[0x01], 1, `${label}: ROM setup marker`);
  sys.apu.drainSamples();
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.equal(state.block.payload.mapper.name, 'MMC5');
  const restored = new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false });
  restored.deserializeState(state);
  assert.equal(
    hashNesState(restored.serializeState()),
    hashNesState(sys.serializeState()),
    `${label}: restored state hash matches`,
  );
  assert.deepEqual(restored.mapper.saveState(), sys.mapper.saveState(), `${label}: mapper fields restored`);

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
  assert.equal(sys.frameCount, state.frameCount + 300, `${label}: exactly 300 frames advanced`);
  assert.equal(
    hashNesState(restored.serializeState()),
    hashNesState(sys.serializeState()),
    `${label}: final state hash matches`,
  );
  assert.equal(sys.ram[0x0f], 0xd0, `${label}: final marker reached after restore`);
  return { totalSamples, audibleSamples, scanline: state.ppu.scanline, dot: state.ppu.dot, irqCount: sys.ram[0x21] };
}

test('Round 33 save-state: 300 frames exact from the middle of a split-rendered visible frame', () => {
  const result = compare300Frames('midframe', (sys) => (
    sys.ppu.scanline === 30 &&
    sys.ppu.dot >= 100 &&
    sys.ppu.dot <= 200 &&
    sys.mapper.inFrame &&
    !sys.mapper.irqPending &&
    sys.mapper.splitEnabled &&
    sys.mapper.exramMode === 0
  ));
  assert.equal(result.scanline, 30);
  assert.ok(result.dot > 0 && result.dot < 256);
  assert.ok(result.audibleSamples > 1000);
});

test('Round 33 save-state: 300 frames exact from a pending MMC5 scanline IRQ in-frame', () => {
  const result = compare300Frames('mid-irq', (sys) => (
    sys.mapper.irqPending &&
    sys.mapper.irqEnabled &&
    sys.mapper.inFrame &&
    sys.cpu.irqLine &&
    sys.ppu.scanline === 60 &&
    sys.ppu.dot >= 4 &&
    sys.ppu.dot <= 250
  ));
  assert.equal(result.scanline, 60);
  assert.ok(result.irqCount >= 3);
  assert.ok(result.audibleSamples > 1000);
});
