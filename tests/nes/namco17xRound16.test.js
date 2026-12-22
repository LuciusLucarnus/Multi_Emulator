import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { createMapper } from '../../systems/nes/Mapper.js';
import {
  Mapper210,
  NAMCO210_MIRRORING,
} from '../../systems/nes/Mapper210.js';
import {
  Mapper215,
  UNL8237_ADDR_LUTS,
  UNL8237_DATA_LUTS,
  SUGAR_SOFTEC_OUTER_RESET,
} from '../../systems/nes/Mapper215.js';
import { makeInesRom } from '../helpers/fixtures.js';

function patternPrg(banks) {
  const prg = new Uint8Array(banks * 0x2000);
  for (let bank = 0; bank < banks; bank++) {
    const base = bank * 0x2000;
    for (let i = 0; i < 0x2000; i++) prg[base + i] = (bank + (i & 0x0f)) & 0xff;
    prg[base] = bank & 0xff;
    prg[base + 1] = (bank >> 8) & 0xff;
  }
  return prg;
}

function patternChr(banks) {
  const chr = new Uint8Array(banks * 0x400);
  for (let bank = 0; bank < banks; bank++) {
    const base = bank * 0x400;
    for (let i = 0; i < 0x400; i++) chr[base + i] = (bank * 3 + i) & 0xff;
    chr[base] = bank & 0xff;
    chr[base + 1] = (bank >> 8) & 0xff;
  }
  return chr;
}

function cartridgeFor({
  mapper = 210,
  submapper = 0,
  nes2 = false,
  prg = patternPrg(8),
  chr = patternChr(16),
  mirroring = 'vertical',
  battery = false,
  prgRamShift = 0,
} = {}) {
  const rom = makeInesRom({
    mapper,
    submapper,
    nes2,
    prg,
    chr,
    mirroring,
    battery,
    prgRamShift,
  });
  return new NesCartridge(parseInes(rom));
}

function cartridgeWithPayload({ mapper = 210, prgLen, chrLen, ...options } = {}) {
  const base = parseInes(makeInesRom({
    mapper,
    prg: options.prg ?? patternPrg(8),
    chr: options.chr ?? patternChr(16),
    mirroring: options.mirroring ?? 'vertical',
    submapper: options.submapper ?? 0,
    nes2: options.nes2 ?? false,
    battery: options.battery ?? false,
    prgRamShift: options.prgRamShift ?? 0,
  }));
  if (prgLen !== undefined) {
    base.prgRom = new Uint8Array(prgLen);
    base.prgRomSize = prgLen;
  }
  if (chrLen !== undefined) {
    base.chrRom = new Uint8Array(chrLen);
    base.chrRomSize = chrLen;
  }
  return new NesCartridge(base);
}

function mapper210(options = {}) {
  const cartridge = cartridgeFor(options);
  return { cartridge, mapper: new Mapper210(cartridge) };
}

function mapper215(options = {}) {
  const cartridge = cartridgeFor({ mapper: 215, ...options });
  return { cartridge, mapper: new Mapper215(cartridge) };
}

function expectPrgBank(mapper, prg, address, bank) {
  assert.equal(mapper.cpuRead(address), prg[bank * 0x2000 + (address & 0x1fff)], `PRG $${address.toString(16)} -> bank ${bank}`);
}

function expectChrBank(mapper, chr, address, bank) {
  const value = mapper.ppuRead(address);
  assert.equal(value, chr[bank * 0x400 + (address & 0x3ff)], `CHR $${address.toString(16)} -> bank ${bank}`);
}

// --- Mapper 210: Namco 175 / Namco 340 ------------------------------------

test('Namco 175/340 (mapper 210): NES 2.0 submitters, legacy heuristic, validation and no IRQ/audio', () => {
  assert.deepEqual(NAMCO210_MIRRORING, ['single', 'vertical', 'single-high', 'horizontal']);
  const n175 = mapper210({ nes2: true, submapper: 1 }).mapper;
  assert.equal(n175.variant, 'n175');
  assert.equal(n175.name, 'Namco 175');
  const n340 = mapper210({ nes2: true, submapper: 2 }).mapper;
  assert.equal(n340.variant, 'n340');
  assert.equal(n340.name, 'Namco 340');

  // Legacy iNES heuristic: battery -> Namco 175, otherwise Namco 340.
  assert.equal(mapper210({ battery: true }).mapper.variant, 'n175');
  assert.equal(mapper210({ battery: false }).mapper.variant, 'n340');
  // NES 2.0 submapper 0: PRG RAM in header -> 175, otherwise 340.
  assert.equal(mapper210({ nes2: true, submapper: 0, prgRamShift: 5 }).mapper.variant, 'n175');
  assert.equal(mapper210({ nes2: true, submapper: 0 }).mapper.variant, 'n340');
  // Unknown nonzero submapper falls back to the same heuristic.
  assert.equal(mapper210({ nes2: true, submapper: 7, battery: true }).mapper.variant, 'n175');

  // Registered through createMapper (imports register both 210 and 215).
  assert.equal(createMapper(cartridgeFor({ nes2: true, submapper: 1 })).name, 'Namco 175');
  assert.equal(createMapper(cartridgeFor({ nes2: true, submapper: 2 })).name, 'Namco 340');

  assert.equal(n175.busConflicts, false, 'NESdev: Namco 175 has no bus conflicts');
  assert.equal(n340.busConflicts, false, 'NESdev: Namco 340 has no bus conflicts');
  assert.equal(n175.irqLine, false);
  assert.equal(n340.irqLine, false);
  assert.equal(n175.audioMix, undefined);
  assert.equal(n340.audioMix, undefined);
  assert.equal(n175.advanceCpuCycles, undefined);

  assert.throws(
    () => new Mapper210(cartridgeWithPayload({ prgLen: 0x2000 })),
    /Namco .* needs PRG ROM in 8 KiB banks/,
  );
  assert.throws(
    () => new Mapper210(cartridgeWithPayload({ prgLen: 0x9000 })),
    /needs PRG ROM in 8 KiB banks/,
  );
  assert.throws(
    () => new Mapper210(cartridgeWithPayload({ chrLen: 0x200 })),
    /needs CHR ROM in 1 KiB banks .*CHR RAM/,
  );
  assert.throws(
    () => new Mapper210(cartridgeWithPayload({ prgLen: 0x82000 })),
    /up to 512 KiB/,
  );
  assert.throws(
    () => new Mapper210(cartridgeWithPayload({ chrLen: 0x41000 })),
    /up to 256 KiB/,
  );
});

test('Namco 340 (mapper 210): PRG/CHR banking, register windows, mirroring modes and no bus conflicts', () => {
  const prg = patternPrg(8);
  const chr = patternChr(16);
  const { mapper, cartridge } = mapper210({
    nes2: true,
    submapper: 2,
    prg,
    chr,
    mirroring: 'horizontal',
  });
  assert.equal(mapper.variant, 'n340');
  assert.equal(mapper.mirroring, 'horizontal', 'header mirroring is the reset fallback');

  // Reset: all three switchable PRG windows bank 0, $E000 fixed last bank.
  expectPrgBank(mapper, prg, 0x8000, 0);
  expectPrgBank(mapper, prg, 0xa000, 0);
  expectPrgBank(mapper, prg, 0xc000, 0);
  expectPrgBank(mapper, prg, 0xe000, 7);
  for (let bank = 0; bank < 8; bank++) expectChrBank(mapper, chr, bank * 0x400, 0);

  // PRG selects: $E000/$E800/$F000 with 6-bit masking and modulo wrap.
  mapper.cpuWrite(0xe000, 0x01); // mirroring bits 0 => one-screen A, bank 1
  assert.equal(mapper.mirroring, 'single');
  expectPrgBank(mapper, prg, 0x8000, 1);
  expectPrgBank(mapper, prg, 0xe000, 7);
  mapper.cpuWrite(0xe800, 0xc2); // upper bits ignored for PRG select 2
  assert.equal(mapper.prgBankRegs[1], 2);
  expectPrgBank(mapper, prg, 0xa000, 2);
  mapper.cpuWrite(0xf000, 0x43); // 3
  expectPrgBank(mapper, prg, 0xc000, 3);
  mapper.cpuWrite(0xf7ff, 0x0a); // same $F000 window, wraps 10 % 8 = 2
  expectPrgBank(mapper, prg, 0xc000, 2);
  assert.equal(mapper.prgBankRegs[2], 0x0a);

  // Mirroring from bits 6-7 of all PRG-select-1 aliases ($E000-$E7FF).
  const changes = [];
  mapper.onMirroring = (value) => changes.push(value);
  mapper.cpuWrite(0xe7ff, 0x40 | 0x0a); // vertical, bank 10 % 8 = 2
  assert.equal(mapper.mirroring, 'vertical');
  expectPrgBank(mapper, prg, 0x8000, 2);
  mapper.cpuWrite(0xe3ff, 0x80 | 0x03); // one-screen B (upper)
  assert.equal(mapper.mirroring, 'single-high');
  expectPrgBank(mapper, prg, 0x8000, 3);
  mapper.cpuWrite(0xe000, 0xc0 | 0x05); // horizontal
  assert.equal(mapper.mirroring, 'horizontal');
  expectPrgBank(mapper, prg, 0x8000, 5);
  mapper.cpuWrite(0xe000, 0x00); // back to one-screen A
  assert.equal(mapper.mirroring, 'single');
  assert.deepEqual(changes, ['vertical', 'single-high', 'horizontal', 'single']);

  // CHR: eight 1 KiB windows, full 8-bit register values modulo CHR banks.
  const chrValues = [3, 1, 4, 1, 5, 9, 2, 6];
  for (let i = 0; i < 8; i++) {
    mapper.cpuWrite(0x8000 + i * 0x800 + 0x22, chrValues[i]);
  }
  for (let i = 0; i < 8; i++) {
    const bank = chrValues[i] % 16;
    expectChrBank(mapper, chr, i * 0x400, bank);
    expectChrBank(mapper, chr, i * 0x400 + 0x3ff, bank);
  }
  // CHR ROM ignores PPU writes.
  const before = mapper.ppuRead(0x0123);
  mapper.ppuWrite(0x0123, before ^ 0xff);
  assert.equal(mapper.ppuRead(0x0123), before);

  // No AND-type bus conflicts: ROM byte at $8000 is bank 0's signature (0x00);
  // a conflicting write would be masked to 0, but the latch receives 3.
  assert.equal(prg[0], 0x00);
  mapper.cpuWrite(0x8000, 3);
  expectChrBank(mapper, chr, 0x0000, 3);
  assert.equal(mapper.chrBankRegs[0], 3);
});

test('Namco 175 (mapper 210): hard-wired mirroring, PRG RAM enable/mirroring, open bus and N340 no RAM', () => {
  const prg = patternPrg(8);
  const chr = patternChr(16);

  // Namco 175 with battery: hard-wired vertical mirroring ignores $E000 bits 6-7.
  const { mapper, cartridge } = mapper210({
    battery: true,
    mirroring: 'vertical',
    prg,
    chr,
  });
  assert.equal(mapper.variant, 'n175');
  const changes = [];
  mapper.onMirroring = (value) => changes.push(value);
  mapper.cpuWrite(0xe000, 0xc5);
  assert.equal(mapper.mirroring, 'vertical');
  assert.deepEqual(changes, []);
  assert.equal(mapper.prgBankRegs[0], 5);
  expectPrgBank(mapper, prg, 0x8000, 5);

  // Horizontal header mirroring stays horizontal on Namco 175.
  const horizontal = mapper210({ battery: true, mirroring: 'horizontal', prg, chr }).mapper;
  horizontal.cpuWrite(0xe000, 0x40);
  assert.equal(horizontal.mirroring, 'horizontal');

  // PRG RAM: reset disabled -> open bus reads and ignored writes.
  mapper.openBus = () => 0xa5;
  assert.equal(mapper.prgRamSize, 0x2000);
  assert.equal(mapper.cpuRead(0x6000), 0xa5);
  mapper.cpuWrite(0x6000, 0x12);
  assert.equal(mapper.cartridge.prgRam[0], 0);
  mapper.cpuWrite(0xc000, 0x01);
  assert.equal(mapper.wramEnabled, true);
  mapper.cpuWrite(0x6000, 0x12);
  mapper.cpuWrite(0x7fff, 0x34);
  assert.equal(mapper.cpuRead(0x6000), 0x12);
  assert.equal(mapper.cpuRead(0x7fff), 0x34);
  mapper.cpuWrite(0xc000, 0x00);
  assert.equal(mapper.cpuRead(0x6000), 0xa5, 'disabled Namco 175 RAM reads open bus');

  // 2 KiB RAM board (Family Circuit '91) mirrors throughout $6000-$7FFF.
  const smallCart = cartridgeFor({ battery: true, mirroring: 'vertical', prg, chr });
  smallCart.prgRam = new Uint8Array(2048);
  const small = new Mapper210(smallCart);
  assert.equal(small.prgRamSize, 2048);
  small.cpuWrite(0xc000, 1);
  small.cpuWrite(0x6000, 0x11);
  small.cpuWrite(0x67ff, 0x22);
  small.cpuWrite(0x6800, 0x33); // alias of $6000 (offset 0)
  small.cpuWrite(0x7400, 0x44); // offset $400
  small.cpuWrite(0x7c00, 0x55); // alias of $6400/$7400 (offset $400)
  assert.equal(small.cpuRead(0x6000), 0x33);
  assert.equal(small.cpuRead(0x6800), 0x33);
  assert.equal(small.cpuRead(0x7000), 0x33);
  assert.equal(small.cpuRead(0x7800), 0x33);
  assert.equal(small.cpuRead(0x67ff), 0x22);
  assert.equal(small.cpuRead(0x6fff), 0x22);
  assert.equal(small.cpuRead(0x77ff), 0x22);
  assert.equal(small.cpuRead(0x7fff), 0x22);
  assert.equal(small.cpuRead(0x6400), 0x55);
  assert.equal(small.cpuRead(0x7400), 0x55);
  assert.equal(small.cpuRead(0x7c00), 0x55);

  // NES 2.0 submapper 1 without header RAM has no external PRG RAM.
  const noRam = mapper210({ nes2: true, submapper: 1, prg, chr }).mapper;
  noRam.openBus = () => 0x5a;
  assert.equal(noRam.prgRamSize, 0);
  noRam.cpuWrite(0xc000, 1);
  noRam.cpuWrite(0x6000, 0x99);
  assert.equal(noRam.cpuRead(0x6000), 0x5a);

  // Namco 340: no PRG RAM and $C000 is ignored.
  const n340 = mapper210({ nes2: true, submapper: 2, prg, chr }).mapper;
  n340.openBus = () => 0x3c;
  assert.equal(n340.prgRamSize, 0);
  n340.cpuWrite(0xc000, 1);
  n340.cpuWrite(0x6000, 0x99);
  assert.equal(n340.cpuRead(0x6000), 0x3c);
  assert.equal(cartridge.battery, true);
});

test('Namco 175/340 (mapper 210): save-state roundtrip and PPU mirroring resync', () => {
  const prg = patternPrg(8);
  const chr = patternChr(16);

  // N340 state: banks, mirroring, CHR regs.
  const cart = cartridgeFor({ nes2: true, submapper: 2, prg, chr, mirroring: 'vertical' });
  const mapper = new Mapper210(cart);
  mapper.cpuWrite(0xe800, 2);
  mapper.cpuWrite(0xf000, 4);
  mapper.cpuWrite(0xe000, 0x40 | 3); // vertical, PRG0=3
  mapper.cpuWrite(0x8000, 5);
  mapper.cpuWrite(0x9000, 7);
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.variant, 'n340');
  assert.equal(state.mirroring, 'vertical');
  assert.deepEqual(state.prgBankRegs, [3, 2, 4]);
  assert.deepEqual(state.chrBankRegs, [5, 0, 7, 0, 0, 0, 0, 0]);
  assert.equal(state.wramEnabled, false);

  mapper.cpuWrite(0xe000, 0x00); // mutate mirroring + PRG0
  mapper.cpuWrite(0x8000, 1);
  mapper.cpuWrite(0xe800, 0);
  const restored = new Mapper210(cart);
  const changes = [];
  restored.onMirroring = (value) => changes.push(value);
  restored.loadState(state);
  assert.equal(restored.mirroring, 'vertical');
  assert.deepEqual(changes, ['vertical']);
  expectPrgBank(restored, prg, 0x8000, 3);
  expectPrgBank(restored, prg, 0xa000, 2);
  expectPrgBank(restored, prg, 0xc000, 4);
  expectChrBank(restored, chr, 0x0000, 5);
  expectChrBank(restored, chr, 0x0800, 7);
  assert.deepEqual(restored.saveState(), state);

  // N175 state includes PRG RAM enable; mirroring stays hard-wired.
  const n175Cart = cartridgeFor({ battery: true, mirroring: 'horizontal', prg, chr });
  const n175 = new Mapper210(n175Cart);
  n175.cpuWrite(0xc000, 1);
  n175.cpuWrite(0xe800, 6);
  n175.cpuWrite(0xe000, 0x82); // bits 6-7 ignored; bank 2
  const n175State = JSON.parse(JSON.stringify(n175.saveState()));
  assert.equal(n175State.variant, 'n175');
  assert.equal(n175State.wramEnabled, true);
  assert.equal(n175State.mirroring, 'horizontal');
  n175.cpuWrite(0xc000, 0);
  assert.equal(n175.wramEnabled, false);

  const n175Restored = new Mapper210(n175Cart);
  n175Restored.loadState(n175State);
  assert.equal(n175Restored.wramEnabled, true);
  assert.equal(n175Restored.mirroring, 'horizontal');
  expectPrgBank(n175Restored, prg, 0x8000, 2);
  expectPrgBank(n175Restored, prg, 0xa000, 6);
  n175Restored.cpuWrite(0x6000, 0x77);
  assert.equal(n175Restored.cpuRead(0x6000), 0x77);
  assert.deepEqual(n175Restored.saveState(), n175State);
});

// --- Mapper 215: Sugar Softec UNL-8237 / UNL-8237A ------------------------

test('Mapper 215 (Sugar Softec UNL-8237/8237A): registration, names, validation and no bus conflicts', () => {
  const cart0 = cartridgeFor({ mapper: 215, prg: patternPrg(16), chr: patternChr(32) });
  const m0 = new Mapper215(cart0);
  assert.equal(m0.name, 'Sugar Softec UNL-8237');
  assert.equal(m0.is8237A, false);
  assert.equal(m0.busConflicts, false);
  assert.deepEqual(Array.from(m0.exRegs), [0, SUGAR_SOFTEC_OUTER_RESET, 0]);
  assert.equal(m0.irqLine, false);
  assert.equal(m0.audioMix, undefined);

  const cart1 = cartridgeFor({
    mapper: 215,
    nes2: true,
    submapper: 1,
    prg: patternPrg(16),
    chr: patternChr(32),
  });
  const m1 = new Mapper215(cart1);
  assert.equal(m1.name, 'Sugar Softec UNL-8237A');
  assert.equal(m1.is8237A, true);

  // Only NES 2.0 submapper 1 selects 8237A; iNES and submapper 0 stay 8237.
  const cartNes2Sub0 = cartridgeFor({ mapper: 215, nes2: true, submapper: 0 });
  assert.equal(new Mapper215(cartNes2Sub0).name, 'Sugar Softec UNL-8237');
  assert.equal(createMapper(cart1).name, 'Sugar Softec UNL-8237A');

  assert.throws(
    () => new Mapper215(cartridgeWithPayload({ mapper: 215, prgLen: 0x3000 })),
    /needs PRG ROM in 8 KiB banks/,
  );
  assert.throws(
    () => new Mapper215(cartridgeWithPayload({ mapper: 215, chrLen: 0x200 })),
    /needs CHR ROM in 1 KiB banks or CHR RAM/,
  );

  // No AND-type bus conflicts on the $5000-$5007 registers either. ROM byte at
  // $5000 is not readable (open bus/low), but writes with arbitrary bits work.
  m0.cpuWrite(0x5000, 0x8f);
  m0.cpuWrite(0x5001, 0x2a);
  m0.cpuWrite(0x5007, 0x04);
  m0.cpuWrite(0x5008, 0x00); // alias of $5000 (mask $F007), ignored mode? low 3 = 0 => $5000
  assert.equal(m0.exRegs[0], 0x00, 'mask $F007 decodes $5008 as $5000');
  m0.cpuWrite(0x5801, 0x7f); // alias of $5001
  assert.equal(m0.exRegs[1], 0x7f);
  m0.cpuWrite(0x5807, 0x03); // alias of $5007
  assert.equal(m0.exRegs[2], 0x03);
});

test('Mapper 215: all scrambling modes permute MMC3 register addresses and $8000 data as documented', () => {
  const prg = patternPrg(16);
  const chr = patternChr(32);
  const cart = cartridgeFor({ mapper: 215, prg, chr });

  // LUT sanity checks against NESdev tables.
  assert.deepEqual(UNL8237_ADDR_LUTS[1], [3, 2, 0, 4, 1, 5, 6, 7]);
  assert.deepEqual(UNL8237_ADDR_LUTS[3], [5, 0, 1, 2, 3, 7, 6, 4]);
  assert.deepEqual(UNL8237_DATA_LUTS[1], [0, 2, 6, 1, 7, 3, 4, 5]);
  assert.deepEqual(UNL8237_DATA_LUTS[4], [0, 2, 5, 3, 6, 1, 7, 4]);

  for (let mode = 0; mode < 8; mode++) {
    const mapper = new Mapper215(cart);
    mapper.cpuWrite(0x5000, 0);
    mapper.cpuWrite(0x5001, SUGAR_SOFTEC_OUTER_RESET);
    mapper.cpuWrite(0x5007, mode);
    // Find the written address that maps to real $8000 and the $8000 data
    // value that selects R6 (bank select low bits = 6).
    const addrIdxForReal8000 = UNL8237_ADDR_LUTS[mode].indexOf(0);
    const writtenAddr8000 =
      0x8000 |
      (((addrIdxForReal8000 >> 1) & 0x03) << 13) |
      (addrIdxForReal8000 & 1);
    const dataForR6 = UNL8237_DATA_LUTS[mode].indexOf(6);
    const select6 = 0xc0 | dataForR6; // bits 6-7 preserved, R6 selected
    mapper.cpuWrite(writtenAddr8000, select6);
    assert.equal(mapper.bankSelect & 7, 6, `mode ${mode}: data LUT selects R6`);
    assert.equal(mapper.bankSelect & 0xc0, 0xc0, `mode ${mode}: bits 6-7 of $8000 are not scrambled`);

    // Write R6 bank at the written address that maps to real $8001. With bit 6
    // (PRG swap) set, R6 appears at $C000 instead of $8000.
    const addrIdxForReal8001 = UNL8237_ADDR_LUTS[mode].indexOf(1);
    const writtenAddr8001 =
      0x8000 |
      (((addrIdxForReal8001 >> 1) & 0x03) << 13) |
      (addrIdxForReal8001 & 1);
    mapper.cpuWrite(writtenAddr8001, 5);
    assert.equal(mapper.bankRegs[6], 5, `mode ${mode}: register data is not scrambled`);
    expectPrgBank(mapper, prg, 0xc000, 5);
    expectPrgBank(mapper, prg, 0xa000, 0);
  }

  // Concrete NESdev mode 1 example: $A000 -> real $8000, $C000 -> real $8001.
  const m1 = new Mapper215(cart);
  m1.cpuWrite(0x5007, 1);
  m1.cpuWrite(0xa000, 0x02); // data LUT maps 2 -> 6 (R6), bits 6-7 kept
  assert.equal(m1.bankSelect & 7, 6);
  m1.cpuWrite(0xc000, 4); // real $8001
  assert.equal(m1.bankRegs[6], 4);
  expectPrgBank(m1, prg, 0x8000, 4);

  // Mode 1 CHR: real $8000 = written $A000; real $8001 = written $C000.
  m1.cpuWrite(0xa000, 0x02); // select R2 (LUT[1][2] = 6? R2 = value 2 pre-LUT; use data index)
  const dataR2 = UNL8237_DATA_LUTS[1].indexOf(2);
  m1.cpuWrite(0xa000, dataR2); // select R2
  m1.cpuWrite(0xc000, 9); // R2 bank 9
  expectChrBank(m1, chr, 0x1000, 9);

  // Mode 3 concrete: written E001 -> real C000 latch, 8000 -> real C001 reload,
  // C001 -> real E001 enable, E000 -> real E000 disable/ack.
  const m3 = new Mapper215(cart);
  assert.equal(UNL8237_ADDR_LUTS[3][7], 4);
  assert.equal(UNL8237_ADDR_LUTS[3][0], 5);
  m3.cpuWrite(0x5007, 3);
  m3.cpuWrite(0xe001, 2); // real $C000 = latch 2
  assert.equal(m3.irqLatch, 2);
  m3.cpuWrite(0x8000, 0); // real $C001 = reload flag
  assert.equal(m3.irqReload, true);
  m3.cpuWrite(0xc001, 0); // real $E001 = enable + ack
  assert.equal(m3.irqEnabled, true);
  const low = () => m3.ppuRead(0x0000);
  const high = () => m3.ppuRead(0x1000);
  low(); high(); // reload -> 2
  assert.equal(m3.irqCounter, 2);
  low(); high(); // 1
  low(); high(); // 0 -> pending
  assert.equal(m3.irqLine, true);
  m3.cpuWrite(0xe000, 0); // real $E000 = disable + ack
  assert.equal(m3.irqLine, false);
  assert.equal(m3.irqEnabled, false);
});

test('Mapper 215 (UNL-8237): outer PRG/CHR banking, C bit and NROM override modes', () => {
  const prg = patternPrg(64); // 512 KiB = 64 x 8 KiB banks
  const chr = patternChr(512); // 512 KiB = 512 x 1 KiB banks
  const cart = cartridgeFor({ mapper: 215, prg, chr });

  // C=0: outer PP selects 256 KiB PRG outer bank; CC selects CHR A18-A19.
  const m = new Mapper215(cart);
  m.cpuWrite(0x5000, 0x00);
  m.cpuWrite(0x5001, 0x01); // PP=1, CC=0
  m.cpuWrite(0x8000, 0x06); // bank select R6
  m.cpuWrite(0x8001, 2);
  expectPrgBank(m, prg, 0x8000, 32 + 2);
  m.cpuWrite(0x8000, 0x07); // R7 -> $A000
  m.cpuWrite(0x8001, 3);
  expectPrgBank(m, prg, 0xa000, 32 + 3);
  expectPrgBank(m, prg, 0xe000, 32 + 31); // fixed last bank of outer bank

  m.cpuWrite(0x5001, 0x04); // CC=1
  m.cpuWrite(0x8000, 0x02); // R2 -> $1000 normal mode
  m.cpuWrite(0x8001, 2);
  expectChrBank(m, chr, 0x1000, 256 + 2);
  m.cpuWrite(0x5000, 0x40); // C=1 enables the c bit (CHR A17)
  m.cpuWrite(0x5001, 0x24); // CC=1 plus c=1 (CHR A17)
  expectChrBank(m, chr, 0x1000, 256 + 128 + 2);

  // C=1: outer bit 4 supplies PRG A17, lower MMC3 bank bits keep A13-A16.
  const c1 = new Mapper215(cart);
  c1.cpuWrite(0x5000, 0x40);
  c1.cpuWrite(0x5001, 0x11); // PP=1, p=1 -> base (1<<5)|16 = 48
  c1.cpuWrite(0x8000, 0x06);
  c1.cpuWrite(0x8001, 5);
  expectPrgBank(c1, prg, 0x8000, 48 + 5);
  expectPrgBank(c1, prg, 0xe000, 48 + 15); // fixed last 8 KiB in 128 KiB outer

  // M=1 NROM-128 (S=0): 16 KiB bank repeated at $8000/$C000 and $A000/$E000.
  const nrom128 = new Mapper215(cart);
  nrom128.cpuWrite(0x5001, 0x01); // PP=1
  nrom128.cpuWrite(0x5000, 0x80 | 0x02); // M=1, S=0, B=2
  const base = ((1 << 4) | 2) << 1; // 36
  expectPrgBank(nrom128, prg, 0x8000, base);
  expectPrgBank(nrom128, prg, 0xa000, base + 1);
  expectPrgBank(nrom128, prg, 0xc000, base);
  expectPrgBank(nrom128, prg, 0xe000, base + 1);

  // M=1 NROM-256 (S=1): 32 KiB using four consecutive 8 KiB pages.
  const nrom256 = new Mapper215(cart);
  nrom256.cpuWrite(0x5001, 0x01);
  nrom256.cpuWrite(0x5000, 0x80 | 0x20 | 0x02);
  expectPrgBank(nrom256, prg, 0x8000, base);
  expectPrgBank(nrom256, prg, 0xa000, base + 1);
  expectPrgBank(nrom256, prg, 0xc000, base + 2);
  expectPrgBank(nrom256, prg, 0xe000, base + 3);

  // M=1 with C=1: outer p bit feeds the 16 KiB bank high bit.
  const nromC1 = new Mapper215(cart);
  nromC1.cpuWrite(0x5001, 0x11);
  nromC1.cpuWrite(0x5000, 0x80 | 0x40 | 0x02);
  const c1Base = (((1 << 4) | 2 | (0x10 >> 1)) << 1) & 0x3f; // 52
  expectPrgBank(nromC1, prg, 0x8000, c1Base);
  expectPrgBank(nromC1, prg, 0xa000, c1Base + 1);
  expectPrgBank(nromC1, prg, 0xc000, c1Base);
  expectPrgBank(nromC1, prg, 0xe000, c1Base + 1);
});

test('Mapper 215 (UNL-8237A): overlapping outer bank bits for PRG/CHR and NROM override', () => {
  const prg = patternPrg(256); // 2 MiB
  const chr = patternChr(2048); // 2 MiB
  const cart = cartridgeFor({ mapper: 215, nes2: true, submapper: 1, prg, chr });

  // C=0: outer bits 0,1,3 select PRG A18-A20, bits 1-3 select CHR A18-A20.
  const m = new Mapper215(cart);
  assert.equal(m.is8237A, true);
  m.cpuWrite(0x5000, 0x00);
  m.cpuWrite(0x5001, 0x0a); // 0b1010: PRG A19 + A18 (bits 1,3), CHR A20? see formula
  m.cpuWrite(0x8000, 0x06);
  m.cpuWrite(0x8001, 5);
  const prgBase = ((0x0a & 0x03) << 5) | ((0x0a & 0x08) << 4); // 64 + 128 = 192
  expectPrgBank(m, prg, 0x8000, prgBase + 5);
  m.cpuWrite(0x8000, 0x02); // R2
  m.cpuWrite(0x8001, 3);
  const chrBase = (0x0a & 0x0e) << 7; // 1280
  expectChrBank(m, chr, 0x1000, chrBase + 3);

  // C=1: outer bit 4 adds PRG A17; outer bit 5 adds CHR A17.
  m.cpuWrite(0x5000, 0x40);
  m.cpuWrite(0x5001, 0x3a); // bits 5,4,3,1
  m.cpuWrite(0x8000, 0x06);
  m.cpuWrite(0x8001, 3);
  const prgC1Base = ((0x3a & 0x03) << 5) | ((0x3a & 0x08) << 4) | (0x3a & 0x10);
  expectPrgBank(m, prg, 0x8000, prgC1Base + 3);
  expectPrgBank(m, prg, 0xe000, prgC1Base + 15);
  m.cpuWrite(0x8000, 0x02);
  m.cpuWrite(0x8001, 4);
  const chrC1Base = ((0x3a & 0x0e) << 7) | ((0x3a & 0x20) << 2);
  expectChrBank(m, chr, 0x1000, chrC1Base + 4);

  // NROM override: three overlapping outer bits plus mode bits, S=1 aligns to
  // four consecutive 8 KiB pages (bank &= $FC after <<1).
  const nrom = new Mapper215(cart);
  nrom.cpuWrite(0x5001, 0x0a);
  nrom.cpuWrite(0x5000, 0x80 | 0x20 | 0x02);
  const bank = (((0x0a & 0x03) << 4) | ((0x0a & 0x08) << 3) | 0x02) << 1;
  expectPrgBank(nrom, prg, 0x8000, bank);
  expectPrgBank(nrom, prg, 0xa000, bank + 1);
  expectPrgBank(nrom, prg, 0xc000, bank + 2);
  expectPrgBank(nrom, prg, 0xe000, bank + 3);
});

test('Mapper 215: MMC3 mirroring/IRQ compatibility, save-state roundtrip and PPU resync', () => {
  const prg = patternPrg(64);
  const chr = patternChr(32);
  const cart = cartridgeFor({ mapper: 215, prg, chr, mirroring: 'vertical' });
  const mapper = new Mapper215(cart);

  // Mirroring via $A000 (bit 0: 0 vertical, 1 horizontal).
  const mirrorChanges = [];
  mapper.onMirroring = (value) => mirrorChanges.push(value);
  mapper.cpuWrite(0xa000, 1);
  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0xa000, 0);
  assert.equal(mapper.mirroring, 'vertical');
  assert.deepEqual(mirrorChanges, ['horizontal', 'vertical']);

  // MMC3 scanline IRQ still works through the scrambled register path.
  mapper.cpuWrite(0xc000, 2);
  mapper.cpuWrite(0xc001, 0);
  mapper.cpuWrite(0xe001, 0);
  mapper.ppuRead(0x0000);
  mapper.ppuRead(0x1000);
  assert.equal(mapper.irqCounter, 2);
  mapper.ppuRead(0x0000);
  mapper.ppuRead(0x1000);
  mapper.ppuRead(0x0000);
  mapper.ppuRead(0x1000);
  assert.equal(mapper.irqLine, true);
  mapper.cpuWrite(0xe000, 0);
  assert.equal(mapper.irqLine, false);

  // Configure outer bank / scramble / banks, then roundtrip save-state.
  mapper.cpuWrite(0x5000, 0x40);
  mapper.cpuWrite(0x5001, 0x11);
  mapper.cpuWrite(0x5007, 1);
  // Mode 1: real $8000 = written $A000 (value low bits LUT[1]); real $8001 = written $C000.
  const selectR6 = 0x06; // 0x8000 data unscrambled? mode 1: data LUT[1][value] = 6
  const dataForR6 = UNL8237_DATA_LUTS[1].indexOf(6);
  mapper.cpuWrite(0xa000, dataForR6);
  mapper.cpuWrite(0xc000, 7);
  expectPrgBank(mapper, prg, 0x8000, 48 + 7);
  mapper.cpuWrite(0xa000, UNL8237_DATA_LUTS[1].indexOf(2));
  mapper.cpuWrite(0xc000, 9);
  expectChrBank(mapper, chr, 0x1000, 9);
  mapper.cpuWrite(0x8001, 1); // mode 1: written $8001 maps to real $A000 (mirroring)
  assert.equal(mapper.mirroring, 'horizontal');

  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.deepEqual(state.exRegs, [0x40, 0x11, 1]);
  assert.equal(state.mirroring, 'horizontal');
  assert.equal(mapper.bankRegs[6], 7);

  mapper.cpuWrite(0x5000, 0);
  mapper.cpuWrite(0x5007, 0);
  mapper.cpuWrite(0xa000, 0);
  const restored = new Mapper215(cart);
  const restoredMirrors = [];
  restored.onMirroring = (value) => restoredMirrors.push(value);
  restored.loadState(state);
  assert.deepEqual(Array.from(restored.exRegs), [0x40, 0x11, 1]);
  assert.equal(restored.mirroring, 'horizontal');
  assert.deepEqual(restoredMirrors, ['horizontal']);
  expectPrgBank(restored, prg, 0x8000, 48 + 7);
  expectChrBank(restored, chr, 0x1000, 9);
  assert.deepEqual(restored.saveState(), state);
});
