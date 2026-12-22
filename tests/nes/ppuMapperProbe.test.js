import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Nes } from '../../systems/nes/Nes.js';
import { makeInesRom } from '../helpers/fixtures.js';

function systemFor(options) {
  return new Nes(new NesCartridge(parseInes(makeInesRom(options))));
}

// Deterministic contents of the four physical 1 KiB nametable banks. Tile and
// attribute bytes depend on both the bank and the offset, so a wrong mirroring
// decision or attribute address produces a different value.
function tileByte(bank, offset) {
  return (bank * 53 + offset * 7 + 11) & 0xff;
}

function attrByte(bank, offset) {
  return (bank * 67 + offset * 11 + 5) & 0xff;
}

function fillPpuVram(ppu) {
  for (let bank = 0; bank < 4; bank++) {
    for (let offset = 0; offset < 0x400; offset++) {
      ppu.vram[bank * 0x400 + offset] =
        offset >= 0x3c0 ? attrByte(bank, offset - 0x3c0) : tileByte(bank, offset);
    }
  }
}

function physicalBank(mirroring, table) {
  switch (mirroring) {
    case 'vertical':
      return table & 1;
    case 'horizontal':
      return (table >> 1) & 1;
    case 'four':
      return table;
    case 'single-high':
      return 1;
    default:
      return 0;
  }
}

// Run the real background fetch steps 1..7 directly against the current v.
// This exercises the PPU nametable, attribute and pattern read paths without
// advancing the shift-register/reload timing.
function probeFetch(ppu, v) {
  ppu.v = v & 0x7fff;
  ppu.backgroundTick(1);
  const tile = ppu.fetchTileId;
  ppu.backgroundTick(2);
  ppu.backgroundTick(3);
  const attr = ppu.fetchAttrPal;
  ppu.backgroundTick(4);
  ppu.backgroundTick(5);
  const low = ppu.fetchTileLow;
  ppu.backgroundTick(6);
  ppu.backgroundTick(7);
  const high = ppu.fetchTileHigh;
  return { tile, attr, low, high };
}

// [nametable, coarse X, coarse Y, fine Y]
const PROBE_CASES = [
  [0, 0, 0, 0],
  [0, 1, 0, 3],
  [0, 2, 2, 5],
  [0, 4, 2, 1],
  [0, 6, 6, 7],
  [1, 31, 29, 6],
  [2, 5, 17, 4],
  [3, 14, 25, 2],
];

function makeV([nt, col, row, fineY]) {
  return ((fineY & 7) << 12) | ((nt & 3) << 10) | ((row & 31) << 5) | (col & 31);
}

function expectedTile(mirroring, v) {
  const bank = physicalBank(mirroring, (v >> 10) & 3);
  return tileByte(bank, v & 0x3ff);
}

function expectedAttr(mirroring, v) {
  const address =
    0x23c0 | (v & 0x0c00) | ((v >> 4) & 0x38) | ((v >> 2) & 0x07);
  const bank = physicalBank(mirroring, (address >> 10) & 3);
  const byte = attrByte(bank, (address & 0x3ff) - 0x3c0);
  const shift = ((v >> 4) & 4) | (v & 2);
  return (byte >> shift) & 3;
}

function assertProbe(ppu, mirroring, patternAt) {
  const bgPattern = (ppu.ctrl & 0x10) ? 0x1000 : 0;
  for (const probe of PROBE_CASES) {
    const v = makeV(probe);
    const got = probeFetch(ppu, v);
    const tile = expectedTile(mirroring, v);
    assert.equal(got.tile, tile, `tile id at v=$${v.toString(16)} (${mirroring})`);
    assert.equal(
      got.attr,
      expectedAttr(mirroring, v),
      `attribute palette at v=$${v.toString(16)} (${mirroring})`,
    );
    const fineY = (v >> 12) & 7;
    const address = bgPattern + tile * 16 + fineY;
    assert.equal(got.low, patternAt(address), `pattern low at $${address.toString(16)}`);
    assert.equal(got.high, patternAt(address + 8), `pattern high at $${address.toString(16)}`);
  }
}

function mmc1Write(sys, address, value) {
  for (let bit = 0; bit < 5; bit++) sys.bus.write8(address, (value >> bit) & 1);
}

function mmc3BankFor(address, regs, inverted) {
  if (!inverted) {
    if (address < 0x0800) return (regs[0] & 0xfe) + (address >> 10);
    if (address < 0x1000) return (regs[1] & 0xfe) + ((address - 0x0800) >> 10);
    return regs[2 + ((address - 0x1000) >> 10)];
  }
  if (address < 0x1000) return regs[2 + (address >> 10)];
  if (address < 0x1800) return (regs[0] & 0xfe) + ((address - 0x1000) >> 10);
  return (regs[1] & 0xfe) + ((address - 0x1800) >> 10);
}

function mmc3PatternAt(chr, regs, inverted) {
  return (address) => {
    const bank = mmc3BankFor(address & 0x1fff, regs, inverted);
    return chr[bank * 0x400 + (address & 0x3ff)];
  };
}

test('mapper probe NROM: nametable/attribute mirroring and CHR pattern reads', () => {
  const chr = new Uint8Array(8192);
  for (let i = 0; i < chr.length; i++) chr[i] = (i * 13 + 7) & 0xff;
  for (const mirroring of ['vertical', 'horizontal']) {
    const sys = systemFor({ mapper: 0, prg: new Uint8Array(32768), chr, mirroring });
    fillPpuVram(sys.ppu);
    sys.ppu.ctrl = 0x00; // background table $0000
    assertProbe(sys.ppu, mirroring, (address) => chr[address & 0x1fff]);
    sys.ppu.ctrl = 0x10; // background table $1000
    assertProbe(sys.ppu, mirroring, (address) => chr[address & 0x1fff]);
  }
});

test('mapper probe MMC1: serial register writes change mirroring and CHR banks', () => {
  const chr = new Uint8Array(16384); // four 4 KiB banks
  for (let i = 0; i < chr.length; i++) {
    chr[i] = (i * 17 + Math.floor(i / 0x1000) * 23 + 5) & 0xff;
  }
  const sys = systemFor({ mapper: 1, prg: new Uint8Array(32768), chr, mirroring: 'horizontal' });
  fillPpuVram(sys.ppu);

  // Reset state: control $0C, single-screen lower mirroring, CHR 8 KiB bank 0.
  assert.equal(sys.ppu.mirroring, 'single');
  assertProbe(sys.ppu, 'single', (address) => chr[address]);

  // Control $0E: vertical mirroring, PRG mode 3, 8 KiB CHR mode.
  mmc1Write(sys, 0x8000, 0x0e);
  assert.equal(sys.mapper.control, 0x0e);
  assert.equal(sys.ppu.mirroring, 'vertical');
  assertProbe(sys.ppu, 'vertical', (address) => chr[address]);

  // CHR bank 0 register = 2 selects the second 8 KiB (4 KiB banks 2 and 3).
  mmc1Write(sys, 0xa000, 0x02);
  assertProbe(sys.ppu, 'vertical', (address) => chr[0x2000 + address]);

  // Control $1E: vertical mirroring + 4 KiB CHR mode; independent banks 1/3.
  mmc1Write(sys, 0x8000, 0x1e);
  mmc1Write(sys, 0xa000, 0x01);
  mmc1Write(sys, 0xc000, 0x03);
  const fourK = (address) =>
    address < 0x1000
      ? chr[0x1000 + address]
      : chr[0x3000 + (address - 0x1000)];
  sys.ppu.ctrl = 0x00;
  assertProbe(sys.ppu, 'vertical', fourK);
  sys.ppu.ctrl = 0x10;
  assertProbe(sys.ppu, 'vertical', fourK);

  // Horizontal and single-screen-high mirroring through the same register.
  mmc1Write(sys, 0x8000, 0x1f);
  assert.equal(sys.ppu.mirroring, 'horizontal');
  assertProbe(sys.ppu, 'horizontal', fourK);
  mmc1Write(sys, 0x8000, 0x1d);
  assert.equal(sys.ppu.mirroring, 'single-high');
  assertProbe(sys.ppu, 'single-high', fourK);
});

test('mapper probe UxROM: header mirroring, CHR RAM writes and PRG bank switch', () => {
  const sys = systemFor({
    mapper: 2,
    prg: new Uint8Array(32768),
    chr: new Uint8Array(0),
    mirroring: 'horizontal',
  });
  fillPpuVram(sys.ppu);
  for (let address = 0; address < 0x2000; address++) {
    sys.ppu.ppuBusWrite(address, (address * 19 + 3) & 0xff);
  }
  sys.bus.write8(0x8000, 0x01); // PRG bank switch must not disturb PPU reads
  assert.equal(sys.mapper.prgBank, 1);
  assertProbe(sys.ppu, 'horizontal', (address) => ((address & 0x1fff) * 19 + 3) & 0xff);

  // Nametable writes take the same horizontal mirroring path: $2000/$2400 alias.
  sys.ppu.ppuBusWrite(0x2005, 0xab);
  assert.equal(sys.ppu.ppuBusRead(0x2405), 0xab);
  assert.notEqual(sys.ppu.ppuBusRead(0x2805), 0xab);
});

test('mapper probe CNROM: fixed nametable mirroring and CHR bank switching', () => {
  const chr = new Uint8Array(16384); // two 8 KiB CHR banks
  for (let i = 0; i < chr.length; i++) {
    chr[i] = (i * 23 + Math.floor(i / 0x2000) * 37 + 9) & 0xff;
  }
  const prg = new Uint8Array(32768);
  prg[0] = 0x01; // value at $8000: keeps the bank write bus-conflict-safe on a real board
  const sys = systemFor({ mapper: 3, prg, chr, mirroring: 'vertical' });
  fillPpuVram(sys.ppu);

  assertProbe(sys.ppu, 'vertical', (address) => chr[address & 0x1fff]);
  sys.bus.write8(0x8000, 0x01);
  assert.equal(sys.mapper.chrBank, 1);
  assertProbe(sys.ppu, 'vertical', (address) => chr[0x2000 + (address & 0x1fff)]);

  // CHR banking does not change the nametable/attribute mirroring path.
  sys.ppu.ppuBusWrite(0x2007, 0x5a);
  assert.equal(sys.ppu.ppuBusRead(0x2807), 0x5a, 'NT0/NT2 alias under vertical mirroring');
});

test('mapper probe MMC3: CHR banking, $A000 mirroring, inversion and four-screen', () => {
  const chr = new Uint8Array(16384); // sixteen 1 KiB banks
  for (let i = 0; i < chr.length; i++) {
    chr[i] = (i * 29 + Math.floor(i / 0x400) * 41 + 13) & 0xff;
  }
  const sys = systemFor({ mapper: 4, prg: new Uint8Array(32768), chr, mirroring: 'vertical' });
  fillPpuVram(sys.ppu);
  const setReg = (reg, value) => {
    sys.bus.write8(0x8000, reg);
    sys.bus.write8(0x8001, value);
  };
  setReg(0, 4);
  setReg(1, 6);
  setReg(2, 8);
  setReg(3, 9);
  setReg(4, 10);
  setReg(5, 11);
  const regs = Array.from(sys.mapper.bankRegs);
  assert.deepEqual(regs.slice(0, 6), [4, 6, 8, 9, 10, 11]);

  // Normal mode: background table $1000 uses R2-R5, table $0000 uses R0/R1.
  sys.ppu.ctrl = 0x10;
  assertProbe(sys.ppu, 'vertical', mmc3PatternAt(chr, regs, false));
  sys.ppu.ctrl = 0x00;
  assertProbe(sys.ppu, 'vertical', mmc3PatternAt(chr, regs, false));

  // $A000 changes mirroring at runtime.
  sys.bus.write8(0xa000, 1);
  assert.equal(sys.mapper.mirroring, 'horizontal');
  assert.equal(sys.ppu.mirroring, 'horizontal');
  sys.ppu.ctrl = 0x10;
  assertProbe(sys.ppu, 'horizontal', mmc3PatternAt(chr, regs, false));
  sys.bus.write8(0xa000, 0);
  assert.equal(sys.ppu.mirroring, 'vertical');

  // CHR inversion bit (bank-select bit 7): R2-R5 at $0000, R0/R1 at $1000.
  sys.bus.write8(0x8000, 0x80);
  assert.equal(sys.mapper.bankSelect, 0x80);
  sys.ppu.ctrl = 0x00;
  assertProbe(sys.ppu, 'vertical', mmc3PatternAt(chr, regs, true));
  sys.ppu.ctrl = 0x10;
  assertProbe(sys.ppu, 'vertical', mmc3PatternAt(chr, regs, true));

  // Four-screen header cartridges keep all four nametables separate and
  // ignore $A000 mirroring writes.
  const four = systemFor({
    mapper: 4,
    prg: new Uint8Array(32768),
    chr,
    mirroring: 'horizontal',
    fourScreen: true,
  });
  fillPpuVram(four.ppu);
  assert.equal(four.mapper.fourScreen, true);
  assert.equal(four.ppu.mirroring, 'four');
  four.bus.write8(0xa000, 0);
  assert.equal(four.ppu.mirroring, 'four', 'four-screen ignores $A000');
  assertProbe(four.ppu, 'four', mmc3PatternAt(chr, new Array(8).fill(0), false));
});
