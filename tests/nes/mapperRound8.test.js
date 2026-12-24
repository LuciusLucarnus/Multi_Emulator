import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Mapper5 } from '../../systems/nes/Mapper5.js';
import { Nes, mixChannels } from '../../systems/nes/index.js';
import { makeInesRom } from '../helpers/fixtures.js';

function patternPrg(size, unit = 0x2000) {
  const prg = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    prg[i] = (Math.floor(i / unit) * 16 + (i & 0x0f)) & 0xff;
  }
  return prg;
}

function patternChr(size) {
  const chr = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    chr[i] = (Math.floor(i / 0x400) * 16 + (i & 0x0f)) & 0xff;
  }
  return chr;
}

function makeMmc5(options = {}) {
  const prg = options.prg ?? patternPrg(0x10000);
  const chr = options.chr ?? patternChr(0x4000);
  const rom = makeInesRom({
    mapper: 5,
    nes2: true,
    submapper: options.submapper ?? 0,
    prgRamShift: options.prgRamShift ?? 10,
    prg,
    chr,
    mirroring: options.mirroring ?? 'horizontal',
  });
  const cartridge = new NesCartridge(parseInes(rom));
  const mapper = new Mapper5(cartridge);
  return { cartridge, mapper, prg, chr, rom };
}

function fakePpu(rendering = true) {
  return {
    ctrl: 0,
    mask: rendering ? 0x18 : 0,
    renderingEnabled: () => rendering,
  };
}

test('MMC5 PRG: reset values, modes 0-3, ROM/RAM slot toggle and upper bank window', () => {
  const { mapper, prg, cartridge } = makeMmc5();
  assert.equal(mapper.name, 'MMC5');
  assert.equal(mapper.prgMode, 3);
  assert.deepEqual(Array.from(mapper.prgRegs), [0xfc, 0xfd, 0xfe, 0xff]);
  assert.deepEqual([0, 1, 2, 3].map((slot) => mapper.slotRomBank[slot]), [4, 5, 6, 7]);
  assert.equal(mapper.cpuRead(0x8000), prg[4 * 0x2000]);
  assert.equal(mapper.cpuRead(0xe000), prg[7 * 0x2000]);

  // Mode 3: four explicit 8 KiB banks ($5114-$5117).
  mapper.cpuWrite(0x5114, 0x81);
  mapper.cpuWrite(0x5115, 0x82);
  mapper.cpuWrite(0x5116, 0x83);
  mapper.cpuWrite(0x5117, 0x87);
  assert.deepEqual([0, 1, 2, 3].map((slot) => mapper.prgBankFor(0x8000 + slot * 0x2000)), [1, 2, 3, 7]);
  assert.equal(mapper.cpuRead(0x8000), prg[1 * 0x2000]);
  assert.equal(mapper.cpuRead(0xa000), prg[2 * 0x2000]);
  assert.equal(mapper.cpuRead(0xc000), prg[3 * 0x2000]);
  assert.equal(mapper.cpuRead(0xe000), prg[7 * 0x2000]);

  // Mode 0: one 32 KiB bank from $5117, low bits ignored.
  mapper.cpuWrite(0x5100, 0);
  mapper.cpuWrite(0x5117, 4);
  assert.deepEqual([0, 1, 2, 3].map((slot) => mapper.prgBankFor(0x8000 + slot * 0x2000)), [4, 5, 6, 7]);
  mapper.cpuWrite(0x5117, 1);
  assert.deepEqual([0, 1, 2, 3].map((slot) => mapper.prgBankFor(0x8000 + slot * 0x2000)), [0, 1, 2, 3]);

  // Mode 1: $5115 is 16 KiB at $8000, $5117 is 16 KiB at $C000.
  mapper.cpuWrite(0x5100, 1);
  mapper.cpuWrite(0x5115, 0x82);
  mapper.cpuWrite(0x5117, 0x86);
  assert.deepEqual([0, 1, 2, 3].map((slot) => mapper.prgBankFor(0x8000 + slot * 0x2000)), [2, 3, 6, 7]);

  // Mode 2: $5115 16 KiB, $5116 8 KiB, $5117 8 KiB.
  mapper.cpuWrite(0x5100, 2);
  mapper.cpuWrite(0x5115, 0x84);
  mapper.cpuWrite(0x5116, 0x86);
  mapper.cpuWrite(0x5117, 0x82);
  assert.deepEqual([0, 1, 2, 3].map((slot) => mapper.prgBankFor(0x8000 + slot * 0x2000)), [4, 5, 6, 2]);

  // Mode 3 RAM/ROM toggle: $5114-$5116 bit 7 clear maps PRG-RAM; $5117 is always ROM.
  mapper.cpuWrite(0x5100, 3);
  mapper.cpuWrite(0x5102, 2);
  mapper.cpuWrite(0x5103, 1);
  mapper.cpuWrite(0x5114, 0x02); // RAM bank 2 at $8000-$9FFF
  mapper.cpuWrite(0x5115, 0x81); // ROM bank 1 at $A000-$BFFF
  mapper.cpuWrite(0x5116, 0x03); // RAM bank 3 at $C000-$DFFF
  mapper.cpuWrite(0x5117, 0x02); // ROM bank 2 at $E000-$FFFF (bit 7 clear is still ROM)
  assert.equal(mapper.slotRam[0], true);
  assert.equal(mapper.slotRam[1], false);
  assert.equal(mapper.slotRam[2], true);
  assert.equal(mapper.slotRam[3], false);
  mapper.cpuWrite(0x8000, 0x5a);
  mapper.cpuWrite(0xc000, 0xa5);
  assert.equal(cartridge.prgRam[2 * 0x2000], 0x5a);
  assert.equal(cartridge.prgRam[3 * 0x2000], 0xa5);
  assert.equal(mapper.cpuRead(0x8000), 0x5a);
  assert.equal(mapper.cpuRead(0xa000), prg[1 * 0x2000]);
  assert.equal(mapper.cpuRead(0xc000), 0xa5);
  assert.equal(mapper.cpuRead(0xe000), prg[2 * 0x2000]);
});

test('MMC5 PRG-RAM: $5113 banking, write protection in $5102/$5103 and bank wrap', () => {
  const { mapper, cartridge } = makeMmc5();
  assert.equal(mapper.prgRamWritable(), false, 'reset protects PRG-RAM');
  mapper.cpuWrite(0x5102, 2);
  mapper.cpuWrite(0x5103, 1);
  assert.equal(mapper.prgRamWritable(), true);

  mapper.cpuWrite(0x5113, 3);
  mapper.cpuWrite(0x6123, 0x77);
  assert.equal(cartridge.prgRam[3 * 0x2000 + 0x123], 0x77);
  assert.equal(mapper.cpuRead(0x6123), 0x77);
  mapper.cpuWrite(0x5113, 2);
  assert.equal(mapper.cpuRead(0x6123), 0);
  mapper.cpuWrite(0x5113, 0xf3); // bits 7-4 ignored, bank 3 selected
  assert.equal(mapper.cpuRead(0x6123), 0x77);
  mapper.cpuWrite(0x5113, 0x08 + 1); // bank 9 wraps modulo 8 banks
  assert.equal(mapper.wramBase, 1);

  // Protect must be exactly %10 / %01.
  mapper.cpuWrite(0x5102, 0);
  mapper.cpuWrite(0x6123, 0x11);
  assert.equal(mapper.cpuRead(0x6123), 0);
  mapper.cpuWrite(0x5102, 2);
  mapper.cpuWrite(0x5103, 3);
  mapper.cpuWrite(0x6123, 0x22);
  assert.equal(mapper.cpuRead(0x6123), 0);
  mapper.cpuWrite(0x5103, 1);
  mapper.cpuWrite(0x6123, 0x33);
  assert.equal(mapper.cpuRead(0x6123), 0x33);

  // 16 KiB RAM window in mode 1 uses adjacent 8 KiB banks for slots 0/1.
  mapper.cpuWrite(0x5100, 1);
  mapper.cpuWrite(0x5115, 0x01); // RAM banks 0 and 1 at $8000-$BFFF
  mapper.cpuWrite(0x8000, 0x44);
  mapper.cpuWrite(0xa000, 0x55);
  assert.equal(cartridge.prgRam[0 * 0x2000], 0x44);
  assert.equal(cartridge.prgRam[1 * 0x2000], 0x55);
  assert.equal(mapper.cpuRead(0x8000), 0x44);
  assert.equal(mapper.cpuRead(0xa000), 0x55);
});

test('MMC5 NES 2.0 submapper detection and reset defaults', () => {
  const mmc5 = makeMmc5({ submapper: 0 });
  assert.equal(mmc5.cartridge.format, 'NES 2.0');
  assert.equal(mmc5.cartridge.submapper, 0);
  assert.equal(mmc5.mapper.variant, 'MMC5');
  assert.equal(mmc5.mapper.isMmc5a, false);
  assert.equal(mmc5.mapper.cpuRead(0x5010) & 0x01, 0);

  const mmc5a = makeMmc5({ submapper: 1 });
  assert.equal(mmc5a.cartridge.format, 'NES 2.0');
  assert.equal(mmc5a.cartridge.submapper, 1);
  assert.equal(mmc5a.mapper.variant, 'MMC5A');
  assert.equal(mmc5a.mapper.isMmc5a, true);
  assert.equal(mmc5a.mapper.cpuRead(0x5010) & 0x01, 1);
  assert.equal(mmc5a.mapper.cpuRead(0x5010) & 0x01, 1, 'revision bit persists across reads');

  assert.equal(mmc5.mapper.ramProtect1, 1);
  assert.equal(mmc5.mapper.ramProtect2, 2);
  assert.equal(mmc5.mapper.exramMode, 3);
  assert.equal(mmc5.mapper.highChr, 0);
  assert.equal(mmc5.mapper.cpuRead(0x5100), 0, 'write-only register reads as zero');
});

test('MMC5 CHR: modes 0-3, 10-bit bank registers, $5130 upper bits, CHR-RAM and 8x16 sets', () => {
  const { mapper, chr, cartridge } = makeMmc5();
  mapper.ppu = fakePpu(false);

  // Mode 3: 1 KiB banks, all eight slots.
  mapper.cpuWrite(0x5101, 3);
  for (let slot = 0; slot < 8; slot++) mapper.cpuWrite(0x5120 + slot, slot + 1);
  for (let slot = 0; slot < 8; slot++) {
    assert.equal(mapper.ppuRead(slot * 0x400), chr[(slot + 1) * 0x400], `1 KiB slot ${slot}`);
  }
  mapper.cpuWrite(0x5130, 2);
  mapper.cpuWrite(0x5127, 0x12);
  assert.equal(mapper.chrAddressFor(7, 0x03ff), (0x212 << 10) | 0x3ff);
  assert.equal(mapper.vromBank[7], 0x212);

  // Mode 2: 2 KiB banks use $5121/$5123/$5125/$5127; high bit from $5130.0.
  mapper.cpuWrite(0x5101, 2);
  mapper.cpuWrite(0x5130, 1);
  mapper.cpuWrite(0x5121, 3);
  assert.equal(mapper.ppuRead(0x0000), chr[(3 * 0x800) % chr.length]);
  assert.equal(mapper.ppuRead(0x07ff), chr[(4 * 0x800 - 1) % chr.length]);
  mapper.cpuWrite(0x5123, 4);
  assert.equal(mapper.ppuRead(0x0800), chr[(4 * 0x800) % chr.length]);
  mapper.cpuWrite(0x5125, 1);
  assert.equal(mapper.chrAddressFor(4, 0x1000), (0x101 << 11) | 0, '2 KiB bank 257 = high bit + data 1');

  // Mode 1: 4 KiB banks use $5123/$5127/$512B.
  mapper.cpuWrite(0x5101, 1);
  mapper.cpuWrite(0x5123, 2);
  assert.equal(mapper.ppuRead(0x0000), chr[(2 * 0x1000) % chr.length]);
  assert.equal(mapper.ppuRead(0x0fff), chr[(3 * 0x1000 - 1) % chr.length]);
  mapper.cpuWrite(0x5127, 3);
  assert.equal(mapper.ppuRead(0x1000), chr[(3 * 0x1000) % chr.length]);

  // Mode 0: 8 KiB bank from $5127 (set A) and $512B (set B).
  mapper.cpuWrite(0x5101, 0);
  mapper.cpuWrite(0x5127, 1);
  assert.equal(mapper.ppuRead(0x0000), chr[0x2000]);
  mapper.cpuWrite(0x512b, 2);
  assert.equal(mapper.ppuRead(0x0000), chr[0x2000], '$512B alone is ignored without 8x16 mode');
  mapper.ppu = fakePpu(true);
  mapper.ppu.ctrl = 0x20; // 8x16 sprites
  mapper.ppu.mask = 0x18;
  assert.equal(mapper.ppuRead(0x0000, { rendering: true, sprite: false }), chr[0x4000 % chr.length], 'BG uses $512B bank 2');
  assert.equal(mapper.ppuRead(0x0000, { rendering: true, sprite: true }), chr[0x2000], 'sprites use $5127 bank 1');

  // Independent BG/sprite sets in 1 KiB mode: $5120-$5127 sprites, $5128-$512B BG.
  mapper.cpuWrite(0x5101, 3);
  mapper.cpuWrite(0x5130, 0);
  mapper.cpuWrite(0x5120, 1);
  mapper.cpuWrite(0x5128, 2);
  assert.equal(mapper.ppuRead(0x0000, { rendering: true, sprite: true }), chr[0x400]);
  assert.equal(mapper.ppuRead(0x0000, { rendering: true, sprite: false }), chr[0x800]);
  // PPUDATA uses the last-written set when independent banks are active.
  mapper.cpuWrite(0x512b, 3);
  assert.equal(mapper.ppuRead(0x0000, { rendering: false }), chr[0x800], 'PPUDATA uses set B slot 0 ($5128)');

  // CHR-RAM writes go through the mapped bank.
  const ramCart = new NesCartridge(
    parseInes(makeInesRom({ mapper: 5, prg: patternPrg(0x8000), chr: new Uint8Array(0), prgRamShift: 10 })),
  );
  assert.equal(ramCart.hasChrRam, true);
  const ramMapper = new Mapper5(ramCart);
  ramMapper.ppu = fakePpu(false);
  ramMapper.cpuWrite(0x5101, 3);
  ramMapper.cpuWrite(0x5120, 1);
  ramMapper.ppuWrite(0x0010, 0xbe);
  assert.equal(ramCart.chrRam[0x400 + 0x10], 0xbe);
  ramMapper.cpuWrite(0x5120, 0);
  assert.equal(ramMapper.ppuRead(0x0010), 0);
  ramMapper.cpuWrite(0x5120, 1);
  assert.equal(ramMapper.ppuRead(0x0010), 0xbe);
});

test('MMC5 ExRAM: CPU access modes 0-3, nametable mapping, fill mode and saves', () => {
  const { mapper, cartridge } = makeMmc5();
  let rendering = false;
  mapper.ppu = { ctrl: 0, mask: 0, renderingEnabled: () => rendering };

  // Mode 2: CPU read/write.
  mapper.cpuWrite(0x5104, 2);
  mapper.cpuWrite(0x5c00, 0x12);
  mapper.cpuWrite(0x5fff, 0x34);
  assert.equal(mapper.cpuRead(0x5c00), 0x12);
  assert.equal(mapper.cpuRead(0x5fff), 0x34);

  // Mode 3: CPU read-only.
  mapper.cpuWrite(0x5104, 3);
  assert.equal(mapper.cpuRead(0x5c00), 0x12);
  mapper.cpuWrite(0x5c00, 0x99);
  assert.equal(mapper.cpuRead(0x5c00), 0x12);
  assert.equal(mapper.cpuRead(0x5fff), 0x34);

  // Modes 0/1: CPU reads are open bus (0); writes only while rendering.
  mapper.cpuWrite(0x5104, 0);
  assert.equal(mapper.cpuRead(0x5c00), 0);
  mapper.cpuWrite(0x5c00, 0xaa);
  assert.equal(mapper.exram[0], 0x00, 'write outside rendering stores 0');
  rendering = true;
  mapper.cpuWrite(0x5c00, 0xaa);
  assert.equal(mapper.exram[0], 0xaa, 'write accepted while rendering');
  mapper.cpuWrite(0x5104, 1);
  assert.equal(mapper.cpuRead(0x5c00), 0);
  rendering = false;

  // Nametable mapping: vertical-like $50 -> pages 0,0,1,1 (CIRAM 0/1).
  mapper.cpuWrite(0x5104, 0);
  mapper.cpuWrite(0x5105, 0x50);
  mapper.ppuWriteNametable(0x2000, 0x11);
  assert.equal(mapper.ppuReadNametable(0x2400), 0x11);
  mapper.ppuWriteNametable(0x2400, 0x22);
  assert.equal(mapper.ppuReadNametable(0x2000), 0x22);
  mapper.ppuWriteNametable(0x2800, 0x33);
  assert.equal(mapper.ppuReadNametable(0x2800), 0x33);
  assert.equal(mapper.ppuReadNametable(0x2c00), 0x33);
  assert.equal(mapper.ppuReadNametable(0x3000), 0x22, '$3000 mirrors $2000');

  // Single CIRAM page 1.
  mapper.cpuWrite(0x5105, 0x55);
  mapper.ppuWriteNametable(0x2000, 0x33);
  assert.equal(mapper.ppuReadNametable(0x2400), 0x33);
  assert.equal(mapper.ppuReadNametable(0x2800), 0x33);
  assert.equal(mapper.ppuReadNametable(0x2c00), 0x33);

  // ExRAM as nametable (mode 0): readable/writable; modes 2/3 read zero.
  mapper.cpuWrite(0x5105, 0xaa);
  mapper.cpuWrite(0x5104, 0);
  mapper.ppuWriteNametable(0x2000, 0x42);
  assert.equal(mapper.ppuReadNametable(0x2000), 0x42);
  assert.equal(mapper.exram[0], 0x42);
  mapper.cpuWrite(0x5104, 2);
  assert.equal(mapper.ppuReadNametable(0x2000), 0);
  mapper.ppuWriteNametable(0x2000, 0x77);
  assert.equal(mapper.exram[0], 0x42, 'ExRAM not writable as nametable in mode 2');

  // Fill-mode nametable ($5106 tile, $5107 palette replicated).
  mapper.cpuWrite(0x5105, 0xff);
  mapper.cpuWrite(0x5106, 0x5a);
  mapper.cpuWrite(0x5107, 2);
  assert.equal(mapper.ppuReadNametable(0x2000), 0x5a);
  assert.equal(mapper.ppuReadNametable(0x23c0), 0xaa);
  assert.equal(mapper.ppuReadNametable(0x2c00), 0x5a);
  mapper.ppuWriteNametable(0x2000, 0x01);
  assert.equal(mapper.ppuReadNametable(0x2000), 0x5a, 'fill mode ignores PPU writes');

  // Save-state roundtrip.
  mapper.cpuWrite(0x5104, 2);
  mapper.cpuWrite(0x5c10, 0xcd);
  mapper.cpuWrite(0x5105, 0x50);
  const snapshot = mapper.saveState();
  const fresh = new Mapper5(cartridge);
  fresh.loadState(snapshot);
  assert.equal(fresh.cpuRead(0x5c10), 0xcd);
  assert.equal(fresh.exramMode, 2);
  assert.equal(fresh.ntMap[0], 0);
  assert.equal(fresh.ntMap[2], 1);
  assert.equal(fresh.ppuReadNametable(0x2000), 0x22);
  assert.equal(fresh.ppuReadNametable(0x2800), 0x33);
});

test('MMC5 extended attribute mode: palette from ExRAM bits 7-6 and 4 KiB CHR bank from bits 0-5 + $5130', () => {
  const { mapper, chr } = makeMmc5();
  mapper.ppu = fakePpu(true);
  // Normal CIRAM nametable, tile $11 at offset 0, ExRAM byte = palette 2 + bank 5.
  mapper.cpuWrite(0x5105, 0x00);
  mapper.ppuWriteNametable(0x2000, 0x11);
  mapper.cpuWrite(0x5104, 2);
  mapper.cpuWrite(0x5c00, (2 << 6) | 5);
  mapper.cpuWrite(0x5c01, (1 << 6) | 7);
  mapper.cpuWrite(0x5104, 1);
  mapper.cpuWrite(0x5130, 1);

  const tileCtx = { rendering: true, attribute: false, scanline: 0, tileColumn: 0 };
  const attrCtx = { rendering: true, attribute: true, scanline: 0, tileColumn: 0 };
  assert.equal(mapper.ppuReadNametable(0x2000, tileCtx), 0x11, 'tile still comes from CIRAM');
  assert.equal(mapper.ppuReadNametable(0x23c0, attrCtx), 0xaa, 'palette 2 replicated');
  assert.equal(mapper.backgroundChrAddress(0x0000, { rendering: true, sprite: false }), ((5 | (1 << 6)) << 12));

  // Second tile uses different ExRAM bank/palette.
  mapper.ppuReadNametable(0x2001, { rendering: true, attribute: false });
  assert.equal(mapper.ppuReadNametable(0x23c0, attrCtx), 0x55, 'palette 1 replicated');
  assert.equal(mapper.backgroundChrAddress(0x0000, { rendering: true, sprite: false }), ((7 | (1 << 6)) << 12));

  // PPUDATA/render-false and sprite fetches do not use extended attributes.
  assert.notEqual(mapper.backgroundChrAddress(0x0000, { rendering: false, sprite: false }), ((5 | (1 << 6)) << 12));
  assert.notEqual(mapper.backgroundChrAddress(0x0000, { rendering: true, sprite: true }), ((5 | (1 << 6)) << 12));

  // Extended attributes apply to every nametable source (even CIRAM page 1).
  mapper.cpuWrite(0x5105, 0x55);
  mapper.ppuWriteNametable(0x2400, 0x22);
  mapper.ppuReadNametable(0x2401, { rendering: true, attribute: false });
  assert.equal(mapper.ppuReadNametable(0x27c0, attrCtx), 0x55, 'ExRAM is 1-screen mirrored');
});

test('MMC5 vertical split: $5200 threshold/side, $5201 scroll wrap, $5202 CHR bank and ExRAM tile table', () => {
  const { mapper, chr } = makeMmc5();
  mapper.ppu = fakePpu(true);
  mapper.cpuWrite(0x5105, 0x00);
  mapper.ppuWriteNametable(0x2000, 0x11);
  mapper.ppuWriteNametable(0x23c0, 0x00);
  mapper.cpuWrite(0x5104, 0); // split allowed in ExRAM modes 0/1
  for (let i = 0; i < 0x400; i++) mapper.exram[i] = (i * 7 + 3) & 0xff;

  // Right split at tile 16: tiles 16+ use ExRAM nametable row 0, tiles 0-15 normal.
  mapper.cpuWrite(0x5200, 0xc0 | 16);
  mapper.cpuWrite(0x5201, 0);
  mapper.cpuWrite(0x5202, 3);
  const left = { rendering: true, attribute: false, scanline: 0, tileColumn: 15 };
  const right = { rendering: true, attribute: false, scanline: 0, tileColumn: 16 };
  assert.equal(mapper.ppuReadNametable(0x2000, left), 0x11, 'left side uses CIRAM');
  assert.equal(mapper.ppuReadNametable(0x2000, right), mapper.exram[16], 'right side uses ExRAM row 0 col 16');
  const rightAttr = { rendering: true, attribute: true, scanline: 0, tileColumn: 16 };
  const splitAttrByte = mapper.exram[0x3c0 | (16 >> 2)];
  assert.equal(
    mapper.ppuReadNametable(0x23c0, rightAttr),
    (splitAttrByte & 3) * 0x55,
    'split attribute uses the selected NES attribute quadrant, replicated',
  );
  assert.equal(mapper.backgroundChrAddress(0x0100, { rendering: true, sprite: false, scanline: 0, tileColumn: 16 }), (3 << 12) | 0x0100);
  assert.equal(
    mapper.backgroundChrAddress(0x0007, { rendering: true, sprite: false, scanline: 0, tileColumn: 16 }),
    (3 << 12) | 0x0007,
    'CL wiring passes PPU A11-A0 (including fine Y) straight through',
  );

  // Split vertical scroll: scanline 1 with $5201=8 -> row 9 (fine row 1), wraps at 240.
  mapper.cpuWrite(0x5201, 8);
  const line1 = { rendering: true, attribute: false, scanline: 1, tileColumn: 16 };
  assert.equal(mapper.splitYFor(1), 9);
  assert.equal(mapper.ppuReadNametable(0x2000, line1), mapper.exram[(1 << 5) | 16]);
  assert.equal(
    mapper.backgroundChrAddress(0x0003, { rendering: true, sprite: false, scanline: 1, tileColumn: 16 }),
    (3 << 12) | 0x0003,
    'split scroll selects the ExRAM row but leaves the PPU fine Y address untouched',
  );
  mapper.cpuWrite(0x5201, 239);
  assert.equal(mapper.splitYFor(1), 0);
  mapper.cpuWrite(0x5201, 248);
  assert.equal(mapper.splitYFor(0), 248, 'values >=240 wrap 256->0 as on hardware');

  // Left split at tile 8: columns 0-7 split, 8+ normal.
  mapper.cpuWrite(0x5200, 0x80 | 8);
  mapper.cpuWrite(0x5201, 0);
  assert.equal(mapper.ppuReadNametable(0x2000, { rendering: true, attribute: false, scanline: 0, tileColumn: 0 }), mapper.exram[0]);
  assert.equal(mapper.ppuReadNametable(0x2000, { rendering: true, attribute: false, scanline: 0, tileColumn: 8 }), 0x11);

  // ExRAM modes 2/3 and rendering-disabled contexts disable split substitutions.
  mapper.cpuWrite(0x5104, 2);
  assert.equal(mapper.ppuReadNametable(0x2000, { rendering: true, attribute: false, scanline: 0, tileColumn: 0 }), 0x11, 'normal CIRAM source resumes when split is disabled');
  mapper.cpuWrite(0x5104, 0);
  assert.equal(mapper.backgroundChrAddress(0x0000, { rendering: false, sprite: false, scanline: 0, tileColumn: 0 }), mapper.chrAddressFor(0, 0));
});

test('MMC5 scanline IRQ: $5203 compare, $5204 enable/pending/in-frame/acknowledge and frame reset', () => {
  const { mapper } = makeMmc5();
  let rendering = true;
  mapper.ppu = { ctrl: 0, mask: 0x18, renderingEnabled: () => rendering };

  mapper.cpuWrite(0x5203, 5);
  mapper.cpuWrite(0x5204, 0x80);
  assert.equal(mapper.irqLine, false);
  for (let line = 0; line <= 4; line++) {
    mapper.onPpuScanline(line);
    assert.equal(mapper.irqPending, false, `line ${line}`);
  }
  assert.equal(mapper.cpuRead(0x5204), 0x40, 'in-frame is set during visible rendering');
  mapper.onPpuScanline(5);
  assert.equal(mapper.irqPending, true);
  assert.equal(mapper.irqLine, true);
  let status = mapper.cpuRead(0x5204);
  assert.equal(status, 0xc0, 'pending + in-frame');
  assert.equal(mapper.irqLine, false, 'read acknowledges pending');
  assert.equal(mapper.cpuRead(0x5204), 0x40, 'counter keeps running and pending stays clear');
  assert.equal(mapper.irqLine, false);

  // $5203=0 is the special "never match" value; target >=240 also never fires.
  mapper.resetScanlineCounter();
  mapper.cpuWrite(0x5203, 0);
  for (let line = 0; line <= 20; line++) mapper.onPpuScanline(line);
  assert.equal(mapper.irqPending, false);
  mapper.resetScanlineCounter();
  mapper.cpuWrite(0x5203, 240);
  for (let line = 0; line <= 20; line++) mapper.onPpuScanline(line);
  assert.equal(mapper.irqPending, false);

  // Disabled IRQ still sets pending; enabling while pending asserts IRQ immediately.
  mapper.resetScanlineCounter();
  mapper.cpuWrite(0x5203, 3);
  mapper.cpuWrite(0x5204, 0x00);
  for (let line = 0; line <= 3; line++) mapper.onPpuScanline(line);
  assert.equal(mapper.irqPending, true);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.cpuRead(0x5204) & 0x80, 0x80);
  mapper.resetScanlineCounter();
  for (let line = 0; line <= 3; line++) mapper.onPpuScanline(line);
  mapper.cpuWrite(0x5204, 0x80);
  assert.equal(mapper.irqLine, true, 'enable with pending flag raises IRQ');

  // Vblank clears in-frame; scanline 241 clears pending; rendering disabled stops scanlines.
  mapper.onPpuScanline(240);
  assert.equal(mapper.cpuRead(0x5204) & 0x40, 0);
  mapper.cpuWrite(0x5204, 0x80);
  mapper.cpuWrite(0x5203, 2);
  mapper.resetScanlineCounter();
  rendering = false;
  for (let line = 0; line <= 10; line++) mapper.onPpuScanline(line);
  assert.equal(mapper.irqPending, false);
  assert.equal(mapper.cpuRead(0x5204) & 0x40, 0);
});

test('MMC5 multiplier: all 256x256 products through $5205/$5206', () => {
  const { mapper } = makeMmc5();
  let mismatches = 0;
  for (let a = 0; a < 256; a++) {
    mapper.cpuWrite(0x5205, a);
    for (let b = 0; b < 256; b++) {
      mapper.cpuWrite(0x5206, b);
      const product = (a * b) & 0xffff;
      if (mapper.cpuRead(0x5205) !== (product & 0xff) || mapper.cpuRead(0x5206) !== (product >> 8)) mismatches++;
    }
  }
  assert.equal(mismatches, 0);
  mapper.cpuWrite(0x5205, 0xff);
  mapper.cpuWrite(0x5206, 0xff);
  assert.equal(mapper.cpuRead(0x5205), 0x01);
  assert.equal(mapper.cpuRead(0x5206), 0xfe);
});

test('MMC5 PCM audio, $5010/$5011/$5015 status and mixing into the APU', () => {
  const { mapper } = makeMmc5();
  // $5015 enables the pulses; read reports the two length-counter status bits.
  mapper.cpuWrite(0x5015, 3);
  assert.equal(mapper.cpuRead(0x5015), 0, 'no length counter loaded yet');
  mapper.cpuWrite(0x5003, 0x08);
  mapper.cpuWrite(0x5007, 0x08);
  assert.equal(mapper.cpuRead(0x5015), 3);
  mapper.cpuWrite(0x5015, 1);
  mapper.cpuWrite(0x5003, 0x08);
  assert.equal(mapper.cpuRead(0x5015), 1);
  mapper.cpuWrite(0x5015, 0);
  assert.equal(mapper.cpuRead(0x5015), 0);

  // Write-mode PCM: $5011 updates DAC; zero trips IRQ and leaves DAC unchanged.
  mapper.cpuWrite(0x5011, 0x80);
  assert.equal(mapper.audioLevel, 0x80);
  mapper.cpuWrite(0x5011, 0x00);
  assert.equal(mapper.audioLevel, 0x80, 'zero write leaves the DAC unchanged');
  assert.equal(mapper.irqLine, false, 'PCM IRQ is disabled by default');
  mapper.cpuWrite(0x5010, 0x80);
  assert.equal(mapper.irqLine, true, 'enabling with a tripped PCM IRQ raises IRQ');
  mapper.cpuWrite(0x5010, 0x00);
  assert.equal(mapper.irqLine, false);
  mapper.cpuWrite(0x5010, 0x80);
  assert.equal(mapper.irqLine, true);
  assert.equal(mapper.cpuRead(0x5010) & 0x80, 0x80);
  assert.equal(mapper.irqLine, false, 'reading $5010 acknowledges PCM IRQ');
  assert.equal(mapper.cpuRead(0x5010) & 0x80, 0);
  mapper.cpuWrite(0x5011, 0x7f);
  assert.equal(mapper.audioLevel, 0x7f);

  // Read mode: reads from $8000-$BFFF feed the DAC; $5011 writes are ignored.
  mapper.cpuWrite(0x5100, 3);
  mapper.cpuWrite(0x5117, 7);
  mapper.cpuWrite(0x5114, 0x80);
  mapper.cartridge.prgRom[0] = 0x44;
  mapper.cartridge.prgRom[1] = 0x00;
  mapper.cpuWrite(0x5010, 0x01); // read mode, IRQ disabled
  mapper.cpuWrite(0x5011, 0x22);
  assert.equal(mapper.audioLevel, 0x7f, '$5011 write ignored in read mode');
  assert.equal(mapper.cpuRead(0x8000), 0x44);
  assert.equal(mapper.audioLevel, 0x44);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.cpuRead(0x8001), 0x00);
  assert.equal(mapper.audioLevel, 0x44);
  mapper.cpuWrite(0x5010, 0x81);
  assert.equal(mapper.irqLine, true, 'zero sample read trips PCM IRQ when enabled');
  assert.equal(mapper.cpuRead(0x5010) & 0x80, 0x80);
  assert.equal(mapper.irqLine, false);

  // Mixer includes inverted linear PCM with 2x DMC swing; external hook wires MMC5 into Apu.
  assert.equal(mixChannels(0, 0, 0, 0, 0, 0), 0);
  const low = mixChannels(0, 0, 0, 0, 0, 64);
  const mid = mixChannels(0, 0, 0, 0, 0, 128);
  const high = mixChannels(0, 0, 0, 0, 0, 255);
  assert.ok(low < 0 && mid < low && high < mid && high > -1.2);

  const { cartridge } = makeMmc5();
  const sys = new Nes(cartridge);
  assert.ok(sys.apu.externalAudio);
  const silent = sys.apu.mix();
  sys.bus.write8(0x5011, 0xc0);
  const loud = sys.apu.mix();
  assert.equal(loud, mixChannels(0, 0, sys.apu.triangle.output, 0, 0, 0xc0));
  assert.ok(loud < silent);
});

test('MMC5 save state round-trips PRG/CHR/ExRAM/split/IRQ/PCM state', () => {
  const { cartridge, mapper } = makeMmc5();
  mapper.ppu = fakePpu(true);
  mapper.cpuWrite(0x5100, 2);
  mapper.cpuWrite(0x5101, 3);
  mapper.cpuWrite(0x5102, 2);
  mapper.cpuWrite(0x5103, 1);
  mapper.cpuWrite(0x5104, 2);
  mapper.cpuWrite(0x5c12, 0x9a);
  mapper.cpuWrite(0x5105, 0x50);
  mapper.cpuWrite(0x5115, 0x85);
  mapper.cpuWrite(0x5116, 0x86);
  mapper.cpuWrite(0x5117, 0x87);
  mapper.cpuWrite(0x5130, 2);
  mapper.cpuWrite(0x5123, 0x21);
  mapper.cpuWrite(0x5200, 0xc8);
  mapper.cpuWrite(0x5201, 17);
  mapper.cpuWrite(0x5202, 4);
  mapper.cpuWrite(0x5203, 9);
  mapper.cpuWrite(0x5204, 0x80);
  mapper.cpuWrite(0x5205, 0x12);
  mapper.cpuWrite(0x5206, 0x34);
  mapper.cpuWrite(0x5010, 0x80);
  mapper.cpuWrite(0x5011, 0x56);
  mapper.cpuWrite(0x5015, 1);
  mapper.cpuWrite(0x5003, 0x08);
  mapper.ppuWriteNametable(0x2000, 0x77);
  for (let line = 0; line <= 9; line++) mapper.onPpuScanline(line);
  const snapshot = mapper.saveState();

  const fresh = new Mapper5(cartridge);
  fresh.ppu = fakePpu(true);
  fresh.loadState(snapshot);
  assert.equal(fresh.prgMode, 2);
  assert.equal(fresh.chrMode, 3);
  assert.equal(fresh.cpuRead(0x5c12), 0x9a);
  assert.equal(fresh.exramMode, 2);
  assert.equal(fresh.ntMap[0], 0);
  assert.equal(fresh.ntMap[2], 1);
  assert.equal(fresh.ppuReadNametable(0x2000), 0x77);
  assert.equal(fresh.cpuRead(0x5205), (0x12 * 0x34) & 0xff);
  assert.equal(fresh.cpuRead(0x5206), ((0x12 * 0x34) >> 8) & 0xff);
  assert.equal(fresh.audioLevel, 0x56);
  assert.equal(fresh.irqLine, true);
  assert.equal(fresh.cpuRead(0x5015), 1);
  assert.equal(fresh.irqPending, true);
  assert.equal(fresh.inFrame, true);
  assert.equal(fresh.splitEnabled, true);
  assert.equal(fresh.splitRight, true);
  assert.equal(fresh.splitThreshold, 8);
  assert.equal(fresh.splitScroll, 17);
  assert.equal(fresh.splitBank, 4);
  assert.equal(fresh.prgMode, 2);
  assert.equal(fresh.cpuRead(0x5114), 0);
  assert.equal(fresh.vromBank[3], 0x221);
});
