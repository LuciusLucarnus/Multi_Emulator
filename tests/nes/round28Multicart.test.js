import test from 'node:test';
import assert from 'node:assert/strict';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Nes } from '../../systems/nes/Nes.js';
import { parseInes } from '../../systems/nes/InesParser.js';
import { Mapper240 } from '../../systems/nes/Mapper240.js';
import { Mapper241 } from '../../systems/nes/Mapper241.js';
import { Mapper243 } from '../../systems/nes/Mapper243.js';
import { Mapper244, MAPPER244_CHR_LUT, MAPPER244_PRG_LUT } from '../../systems/nes/Mapper244.js';
import { Mapper247 } from '../../systems/nes/Mapper247.js';
import { Mapper248 } from '../../systems/nes/Mapper248.js';
import { Mapper115 } from '../../systems/nes/Mapper115.js';
import { Mapper252, MAPPER252_CHR_RAM_WINDOWS } from '../../systems/nes/Mapper252.js';
import { MAPPER253_CHR_RAM_WINDOWS } from '../../systems/nes/Mapper252.js';
import { Mapper253 } from '../../systems/nes/Mapper253.js';
import { Mapper255 } from '../../systems/nes/Mapper255.js';
import { ROUND28_MULTICART_ROMS } from '../../scripts/round28-multicart-roms.js';
import { makeInesRom } from '../helpers/fixtures.js';

function cartFor(mapper, prg, chr, options = {}) {
  return new NesCartridge(parseInes(makeInesRom({ mapper, prg, chr, ...options })));
}

function fillBanks(length, unit, base) {
  const bytes = new Uint8Array(length);
  for (let bank = 0; bank < length / unit; bank++) {
    bytes.fill((base + bank) & 0xff, bank * unit, (bank + 1) * unit);
  }
  return bytes;
}

function jsonRoundtrip(value) {
  return JSON.parse(JSON.stringify(value));
}

function fakeCart(mapperId, prgLength, chrLength = 0) {
  return {
    mapperId,
    mirroring: 'vertical',
    format: 'iNES',
    submapper: 0,
    prgRom: new Uint8Array(prgLength),
    chrRom: new Uint8Array(chrLength),
    hasChrRam: chrLength === 0,
    chrRam: chrLength === 0 ? new Uint8Array(8192) : null,
    prgRam: new Uint8Array(8192),
    header: {},
  };
}

test('Round 28 mapper 240: both register decodes, banking, PRG RAM and save state', () => {
  const prg = fillBanks(4 * 32768, 32768, 0x40);
  const chr = fillBanks(4 * 8192, 8192, 0x80);
  const cart = cartFor(240, prg, chr, { mirroring: 'vertical' });
  const mapper = new Mapper240(cart);
  assert.equal(mapper.name, 'CnE multicart');
  assert.equal(mapper.mirroring, 'vertical');
  assert.equal(mapper.cpuRead(0x8000), 0x40);
  assert.equal(mapper.ppuRead(0x0000), 0x80);

  mapper.cpuWrite(0x4800, 0x31); // mask A: PRG 3, CHR 1
  assert.equal(mapper.prgBank, 3);
  assert.equal(mapper.chrBank, 1);
  assert.equal(mapper.cpuRead(0x8000), 0x43);
  assert.equal(mapper.ppuRead(0x1234), 0x81);

  mapper.cpuWrite(0x4100, 0x22); // mask B: PRG 2, CHR 2
  assert.equal(mapper.prgBank, 2);
  assert.equal(mapper.chrBank, 2);
  assert.equal(mapper.cpuRead(0xbfff), 0x42);
  assert.equal(mapper.ppuRead(0x1fff), 0x82);

  mapper.cpuWrite(0x4300, 0x10); // mirrored mask B window
  assert.equal(mapper.prgBank, 1);
  mapper.cpuWrite(0x4000, 0x33); // not a register address
  assert.equal(mapper.prgBank, 1);

  mapper.cpuWrite(0x6000, 0x5a);
  mapper.cpuWrite(0x7fff, 0xa5);
  assert.equal(mapper.cpuRead(0x6000), 0x5a);
  assert.equal(mapper.cpuRead(0x7fff), 0xa5);
  mapper.openBus = () => 0xee;
  assert.equal(mapper.cpuRead(0x5000), 0xee);

  const state = jsonRoundtrip(mapper.saveState());
  const restored = new Mapper240(cart);
  restored.loadState(state);
  assert.equal(restored.prgBank, 1);
  assert.equal(restored.chrBank, 0);
  assert.equal(restored.cpuRead(0x8000), 0x41);
  assert.equal(restored.ppuRead(0x0000), 0x80);
  assert.equal(restored.mirroring, 'vertical');
});

test('Round 28 mapper 241: 32 KiB PRG banks, CHR RAM and 8 KiB WRAM', () => {
  const prg = fillBanks(4 * 32768, 32768, 0x40);
  const chr = new Uint8Array(0);
  const cart = cartFor(241, prg, chr, { mirroring: 'horizontal' });
  const mapper = new Mapper241(cart);
  assert.equal(mapper.name, 'BxROM (WRAM)');
  assert.equal(mapper.mirroring, 'horizontal');
  assert.equal(mapper.cpuRead(0x8000), 0x40);

  mapper.cpuWrite(0x8000, 0x02);
  assert.equal(mapper.prgBank, 2);
  assert.equal(mapper.cpuRead(0x8000), 0x42);
  mapper.cpuWrite(0xffff, 0x0d); // low nibble 13 % 4 = 1
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.cpuRead(0xfff0), 0x41);
  mapper.cpuWrite(0x9234, 0x10); // low nibble 0
  assert.equal(mapper.prgBank, 0);

  mapper.cpuWrite(0x6000, 0x33);
  mapper.cpuWrite(0x7fff, 0xcc);
  assert.equal(mapper.cpuRead(0x6000), 0x33);
  assert.equal(mapper.cpuRead(0x7fff), 0xcc);

  mapper.ppuWrite(0x0010, 0xab);
  mapper.ppuWrite(0x1ff0, 0xcd);
  assert.equal(mapper.ppuRead(0x0010), 0xab);
  assert.equal(mapper.ppuRead(0x1ff0), 0xcd);

  mapper.cpuWrite(0x8000, 0x03);
  const restored = new Mapper241(cart);
  restored.loadState(jsonRoundtrip(mapper.saveState()));
  assert.equal(restored.prgBank, 3);
  assert.equal(restored.cpuRead(0x8000), 0x43);
  assert.equal(restored.cpuRead(0x6000), 0x33);
  assert.equal(restored.mirroring, 'horizontal');

  assert.throws(
    () => new Mapper241(fakeCart(241, 32768 + 1)),
    /needs PRG ROM in 32 KiB banks/,
  );
  assert.throws(
    () => new Mapper241(cartFor(241, new Uint8Array(17 * 32768), new Uint8Array(0))),
    /supports at most 512 KiB PRG ROM/,
  );
});

test('Round 28 mapper 243: Sachen register file, PRG/CHR banks, nametable modes and save state', () => {
  const prg = fillBanks(4 * 32768, 32768, 0x40);
  const chr = fillBanks(16 * 8192, 8192, 0x80);
  const cart = cartFor(243, prg, chr, { mirroring: 'vertical' });
  const mapper = new Mapper243(cart);
  assert.equal(mapper.name, 'Sachen SA-020A');
  assert.equal(mapper.cpuRead(0x8000), 0x40);
  assert.equal(mapper.ppuRead(0x0000), 0x80);

  // Index/data register decode and three-bit readback.
  mapper.cpuWrite(0x4100, 0x00);
  mapper.cpuWrite(0x4101, 0xff);
  mapper.cpuWrite(0x4100, 0x00);
  assert.equal(mapper.cpuRead(0x4101), 0x07);
  mapper.cpuWrite(0x4300, 0x01); // mirrored index register
  mapper.cpuWrite(0x5d01, 0x05); // mirrored data register -> R1 = 5
  mapper.cpuWrite(0x4100, 0x01);
  assert.equal(mapper.cpuRead(0x4101), 0x05);
  mapper.openBus = () => 0xee;
  assert.equal(mapper.cpuRead(0x6000), 0xee);
  mapper.cpuWrite(0x6000, 0x5a);
  assert.equal(mapper.cpuRead(0x6000), 0xee, 'no PRG RAM');

  // R5 bits 1-0 select the 32 KiB PRG bank.
  mapper.cpuWrite(0x4100, 0x05);
  mapper.cpuWrite(0x4101, 0x01);
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.cpuRead(0x8000), 0x41);
  mapper.cpuWrite(0x4101, 0x02);
  assert.equal(mapper.prgBank, 2);
  assert.equal(mapper.cpuRead(0x8000), 0x42);

  // R2 bit 0 = CHR A13, R4 bit 0 = CHR A14, R6 bits 1-0 = CHR A16-A15.
  for (const [register, value] of [[2, 1], [4, 1], [6, 1]]) {
    mapper.cpuWrite(0x4100, register);
    mapper.cpuWrite(0x4101, value);
  }
  assert.equal(mapper.chrBank, 1 | 2 | 4);
  assert.equal(mapper.ppuRead(0x0000), 0x87);
  mapper.cpuWrite(0x4100, 6);
  mapper.cpuWrite(0x4101, 3);
  assert.equal(mapper.chrBank, 0x0f);
  assert.equal(mapper.ppuRead(0x1fff), 0x8f);

  // R7 mirroring modes: [0,0,0,1], horizontal, vertical, single page 1.
  mapper.cpuWrite(0x4100, 7);
  const writeTables = (base) => {
    mapper.ppuWriteNametable(0x2000, base + 1);
    mapper.ppuWriteNametable(0x2400, base + 2);
    mapper.ppuWriteNametable(0x2800, base + 3);
    mapper.ppuWriteNametable(0x2c00, base + 4);
  };
  const readTables = () => [
    mapper.ppuReadNametable(0x2000),
    mapper.ppuReadNametable(0x2400),
    mapper.ppuReadNametable(0x2800),
    mapper.ppuReadNametable(0x2c00),
  ];
  mapper.cpuWrite(0x4101, 0);
  writeTables(0x00);
  let values = readTables();
  assert.deepEqual(values, [0x03, 0x03, 0x03, 0x04]);
  mapper.cpuWrite(0x4101, 1); // horizontal: tables 0/1 share, 2/3 share
  writeTables(0x10);
  values = readTables();
  assert.deepEqual(values, [0x12, 0x12, 0x14, 0x14]);
  mapper.cpuWrite(0x4101, 2); // vertical: tables 0/2 share, 1/3 share
  writeTables(0x20);
  values = readTables();
  assert.deepEqual(values, [0x23, 0x24, 0x23, 0x24]);
  mapper.cpuWrite(0x4101, 3); // single page 1: all four tables alias
  writeTables(0x30);
  values = readTables();
  assert.deepEqual(values, [0x34, 0x34, 0x34, 0x34]);

  const state = jsonRoundtrip(mapper.saveState());
  assert.equal(state.registers.length, 8);
  assert.equal(state.ciram.length, 0x800);
  const restored = new Mapper243(cart);
  restored.loadState(state);
  assert.equal(restored.prgBank, 2);
  assert.equal(restored.chrBank, 0x0f);
  assert.equal(restored.ppuReadNametable(0x2000), 0x34);
  assert.equal(restored.mirroring, 'vertical');
});

test('Round 28 mapper 244: PRG and CHR permutation LUTs and save state', () => {
  const prg = fillBanks(4 * 32768, 32768, 0x40);
  const chr = fillBanks(8 * 8192, 8192, 0x80);
  const cart = cartFor(244, prg, chr, { mirroring: 'vertical' });
  const mapper = new Mapper244(cart);
  assert.equal(mapper.name, 'C&E Decathlon');
  assert.equal(mapper.cpuRead(0x8000), 0x40);
  assert.equal(mapper.ppuRead(0x0000), 0x80);
  assert.equal(MAPPER244_PRG_LUT[3][1], 1);
  assert.equal(MAPPER244_CHR_LUT[7][1], 6);

  mapper.cpuWrite(0x8000, 0x01); // bit 3 clear: PRG LUT[0][1] = 1
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.cpuRead(0x8000), 0x41);
  mapper.cpuWrite(0x8000, 0x23); // LUT[2][3] = 3
  assert.equal(mapper.prgBank, 3);
  assert.equal(mapper.cpuRead(0x8000), 0x43);
  mapper.cpuWrite(0x8000, 0x70); // LUT[3][0] = 3
  assert.equal(mapper.prgBank, 3);
  mapper.cpuWrite(0x8000, 0x32); // LUT[3][2] = 2
  assert.equal(mapper.prgBank, 2);

  mapper.cpuWrite(0x8000, 0x0b); // bit 3 set: CHR LUT[0][3] = 3
  assert.equal(mapper.chrBank, 3);
  assert.equal(mapper.ppuRead(0x0000), 0x83);
  mapper.cpuWrite(0x8000, 0xf9); // LUT[7][1] = 6
  assert.equal(mapper.chrBank, 6);
  assert.equal(mapper.ppuRead(0x0000), 0x86);

  mapper.openBus = () => 0xee;
  mapper.cpuWrite(0x6000, 0x5a);
  assert.equal(mapper.cpuRead(0x6000), 0xee, 'no PRG RAM');

  const restored = new Mapper244(cart);
  restored.loadState(jsonRoundtrip(mapper.saveState()));
  assert.equal(restored.prgBank, 2);
  assert.equal(restored.chrBank, 6);
  assert.equal(restored.cpuRead(0x8000), 0x42);
  assert.equal(restored.ppuRead(0x0000), 0x86);
  assert.equal(restored.mirroring, 'vertical');

  assert.throws(
    () => new Mapper244(fakeCart(244, 32768 + 1, 8192)),
    /needs PRG ROM in 32 KiB banks/,
  );
});

test('Round 28 mapper 247: simple multicart banks, PRG RAM and save state', () => {
  const prg = fillBanks(4 * 32768, 32768, 0x40);
  const chr = fillBanks(4 * 8192, 8192, 0x80);
  const cart = cartFor(247, prg, chr, { mirroring: 'vertical' });
  const mapper = new Mapper247(cart);
  assert.equal(mapper.name, 'Multicart (undocumented 247)');
  assert.equal(mapper.cpuRead(0x8000), 0x40);
  assert.equal(mapper.ppuRead(0x0000), 0x80);

  mapper.cpuWrite(0x8000, 0x21); // PRG bank 1, CHR bank 2
  assert.equal(mapper.prgBank, 1);
  assert.equal(mapper.chrBank, 2);
  assert.equal(mapper.cpuRead(0x8000), 0x41);
  assert.equal(mapper.ppuRead(0x0000), 0x82);
  mapper.cpuWrite(0xffff, 0x33);
  assert.equal(mapper.prgBank, 3);
  assert.equal(mapper.chrBank, 3);
  assert.equal(mapper.cpuRead(0x8000), 0x43);
  assert.equal(mapper.ppuRead(0x0000), 0x83);

  mapper.cpuWrite(0x6000, 0x5a);
  mapper.cpuWrite(0x7dfe, 0xa5);
  assert.equal(mapper.cpuRead(0x6000), 0x5a);
  assert.equal(mapper.cpuRead(0x7dfe), 0xa5);

  const restored = new Mapper247(cart);
  restored.loadState(jsonRoundtrip(mapper.saveState()));
  assert.equal(restored.prgBank, 3);
  assert.equal(restored.chrBank, 3);
  assert.equal(restored.cpuRead(0x8000), 0x43);
  assert.equal(restored.ppuRead(0x0000), 0x83);
  assert.equal(restored.cpuRead(0x6000), 0x5a);
  assert.equal(restored.mirroring, 'vertical');
});

test('Round 29 mapper 248: exact alias of mapper 115 (Kasheng SFC)', () => {
  const prg = fillBanks(64 * 8192, 8192, 0x40);
  for (let bank = 0; bank < 64; bank++) prg[bank * 8192 + 0x400] = bank;
  const chr = new Uint8Array(512 * 1024);
  for (let bank = 0; bank < 512; bank++) {
    chr[bank * 1024] = bank & 0xff;
    chr[bank * 1024 + 1] = (bank >> 8) & 1;
  }
  const cart = cartFor(248, prg, chr, { mirroring: 'vertical' });
  const mapper = new Mapper248(cart);
  assert.ok(mapper instanceof Mapper115);
  assert.equal(mapper.name, 'Kasheng SFC (mapper 248 alias)');
  assert.equal(mapper.cpuRead(0x8400), 0);
  assert.equal(mapper.cpuRead(0xe400), 31, 'MMC3 fixed last bank at power-on');

  mapper.cpuWrite(0x8000, 6);
  mapper.cpuWrite(0x8001, 1);
  assert.equal(mapper.cpuRead(0x8400), 1);
  mapper.cpuWrite(0x6000, 0x20); // PRG A18
  assert.equal(mapper.cpuRead(0x8400), 33);
  assert.equal(mapper.cpuRead(0xe400), 63);
  mapper.cpuWrite(0x6000, 0x82); // NROM-128 16 KiB bank 2
  assert.equal(mapper.cpuRead(0x8400), 4);
  assert.equal(mapper.cpuRead(0xc400), 4);
  mapper.cpuWrite(0x6000, 0x90); // NROM-256 32 KiB block 0
  assert.equal(mapper.cpuRead(0x8400), 0);
  assert.equal(mapper.cpuRead(0xc400), 2);
  mapper.cpuWrite(0x6000, 0x00);
  mapper.cpuWrite(0x8000, 0x82); // MMC3 1 KiB CHR mode, R2
  mapper.cpuWrite(0x8001, 5);
  mapper.cpuWrite(0x6001, 0); // CHR A18
  assert.equal(mapper.ppuRead(0x0000), 5);
  assert.equal(mapper.ppuRead(0x0001), 0);
  mapper.cpuWrite(0x6001, 1);
  assert.equal(mapper.ppuRead(0x0000), 5);
  assert.equal(mapper.ppuRead(0x0001), 1);
  assert.equal(mapper.ppuRead(0x0400), 0);
  assert.equal(mapper.ppuRead(0x0401), 1);

  mapper.openBus = () => 0xee;
  assert.equal(mapper.cpuRead(0x6000), 0xee, '$6000 is write-only');
  mapper.cpuWrite(0x6100, 0x5a);
  assert.equal(mapper.cpuRead(0x6100), 0xee, 'no PRG RAM: $6000-$7FFF are register mirrors');
  mapper.cpuWrite(0x6ab8, 0x20); // A1-A0=0 -> $6000 register
  assert.equal(mapper.prgModeReg, 0x20);
  mapper.cpuWrite(0x6000, 0x00);
  assert.equal(mapper.cpuRead(0x6ffe), 0x00, '$6002 pad mirror');

  const state = jsonRoundtrip(mapper.saveState());
  mapper.cpuWrite(0x6000, 0x20);
  const state2 = jsonRoundtrip(mapper.saveState());
  const restored = new Mapper248(cart);
  restored.loadState(state2);
  assert.equal(restored.prgModeReg, 0x20);
  assert.equal(restored.chrOuter, 1);
  assert.equal(restored.cpuRead(0x8400), 33);
  assert.equal(restored.ppuRead(0x0001), 1);
  restored.loadState(state);
  assert.equal(restored.prgModeReg, 0x00);

  assert.throws(
    () => new Mapper248(cartFor(248, new Uint8Array(16384), new Uint8Array(8192))),
    /needs at least 32 KiB PRG ROM/,
  );
  assert.throws(
    () => new Mapper248(cartFor(248, new Uint8Array(0x100000), new Uint8Array(8192))),
    /supports at most 512 KiB PRG ROM/,
  );
  assert.throws(
    () => new Mapper248(cartFor(248, new Uint8Array(32768), new Uint8Array(65 * 8192))),
    /supports at most 512 KiB CHR ROM/,
  );
});

test('Round 28 mappers 252 and 253: VRC4e clone, CHR RAM windows, PRG RAM, IRQ and save state', () => {
  for (const [id, MapperClass, expectedName, ramWindows] of [
    [252, Mapper252, 'VRC4e (Waixing 252)', MAPPER252_CHR_RAM_WINDOWS],
    [253, Mapper253, 'VRC4e (Waixing 253)', MAPPER253_CHR_RAM_WINDOWS],
  ]) {
    const prg = fillBanks(16 * 8192, 8192, 0x40);
    const chr = fillBanks(64 * 1024, 1024, 0x80);
    const cart = cartFor(id, prg, chr, { mirroring: 'vertical' });
    const mapper = new MapperClass(cart);
    assert.equal(mapper.name, expectedName);
    assert.equal(mapper.isVrc4, true);
    assert.equal(mapper.cpuRead(0x8000), 0x40);
    assert.equal(mapper.ppuRead(0x0000), 0x80);

    // VRC4e PRG register 0 at $8000: select 8 KiB bank 3.
    mapper.cpuWrite(0x8000, 0x03);
    assert.equal(mapper.prgReg0, 3);
    assert.equal(mapper.cpuRead(0x8000), 0x43);
    // Second switchable bank at $A000 (register 1).
    mapper.cpuWrite(0xa000, 0x05);
    assert.equal(mapper.cpuRead(0xa000), 0x45);

    // PRG RAM: disabled after reset, enabled by $9002 (VRC4e address $9008).
    mapper.openBus = () => 0xee;
    mapper.cpuWrite(0x6000, 0x5a);
    assert.equal(mapper.cpuRead(0x6000), 0xee);
    mapper.cpuWrite(0x9008, 0x01);
    mapper.cpuWrite(0x6000, 0x5a);
    mapper.cpuWrite(0x7fff, 0xa5);
    assert.equal(mapper.cpuRead(0x6000), 0x5a);
    assert.equal(mapper.cpuRead(0x7fff), 0xa5);

    // Non-RAM CHR window 0 uses banked CHR ROM; writes are ignored.
    mapper.ppuWrite(0x0000, 0x00);
    assert.equal(mapper.ppuRead(0x0000), 0x80);
    mapper.cpuWrite(0xb000, 0x01); // CHR bank 0 low nibble
    mapper.cpuWrite(0xb004, 0x00); // CHR bank 0 high nibble
    assert.equal(mapper.ppuRead(0x0000), 0x81);
    mapper.ppuWrite(0x0000, 0x12);
    assert.equal(mapper.ppuRead(0x0000), 0x81);

    // Two internal 1 KiB CHR RAM pages at the class-specific PPU windows.
    const [first, second] = ramWindows;
    const firstAddress = (first << 10) | 0x0123;
    const secondAddress = (second << 10) | 0x01fe;
    mapper.ppuWrite(firstAddress, 0xa5);
    mapper.ppuWrite(secondAddress, 0x5a);
    assert.equal(mapper.ppuRead(firstAddress), 0xa5);
    assert.equal(mapper.ppuRead(secondAddress), 0x5a);
    // Separate storage per page.
    assert.notEqual(mapper.ppuRead(firstAddress), mapper.ppuRead(secondAddress));

    // Mirroring control: canonical $9000 register 0.
    mapper.cpuWrite(0x9000, 0x01);
    assert.equal(mapper.mirroring, 'horizontal');
    mapper.cpuWrite(0x9000, 0x02);
    assert.equal(mapper.mirroring, 'single');
    mapper.cpuWrite(0x9000, 0x00);
    assert.equal(mapper.mirroring, 'vertical');

    // Cycle IRQ: latch $FE, enable + cycle mode, wraps after two CPU cycles.
    mapper.cpuWrite(0xf000, 0x0e); // latch low nibble
    mapper.cpuWrite(0xf004, 0x0f); // latch high nibble -> $FE
    mapper.cpuWrite(0xf008, 0x06); // E + M (cycle), A = 0
    assert.equal(mapper.irqLine, false);
    mapper.advanceCpuCycles(1);
    assert.equal(mapper.irqLine, false);
    mapper.advanceCpuCycles(1);
    assert.equal(mapper.irqCounter, 0xfe);
    assert.equal(mapper.irqLine, true);
    mapper.cpuWrite(0xf00c, 0x00); // acknowledge
    assert.equal(mapper.irqLine, false);
    assert.equal(mapper.irqEnabled, false);

    const state = jsonRoundtrip(mapper.saveState());
    assert.equal(state.chrRamPages.length, 2);
    assert.equal(state.chrRamPages[0].length, 1024);
    const restored = new MapperClass(cart);
    restored.loadState(state);
    assert.equal(restored.prgReg0, 3);
    assert.equal(restored.prgReg1, 5);
    assert.equal(restored.cpuRead(0x8000), 0x43);
    assert.equal(restored.cpuRead(0xa000), 0x45);
    assert.equal(restored.cpuRead(0x6000), 0x5a);
    assert.equal(restored.ppuRead(0x0000), 0x81);
    assert.equal(restored.ppuRead(firstAddress), 0xa5);
    assert.equal(restored.ppuRead(secondAddress), 0x5a);
    assert.equal(restored.mirroring, 'vertical');
    assert.equal(restored.irqLatch, 0xfe);
    assert.equal(restored.irqCounter, 0xfe);
  }
});

test('Round 28 mapper 255: address latch, 32K/16K PRG modes, CHR banks and save state', () => {
  const prg = fillBanks(8 * 16384, 16384, 0x40);
  const chr = fillBanks(4 * 8192, 8192, 0x80);
  const cart = cartFor(255, prg, chr, { mirroring: 'vertical' });
  const mapper = new Mapper255(cart);
  assert.equal(mapper.name, '110-in-1 (mapper 225 duplicate)');
  assert.equal(mapper.cpuRead(0x8000), 0x40);
  assert.equal(mapper.cpuRead(0xc000), 0x41);
  assert.equal(mapper.ppuRead(0x0000), 0x80);
  assert.equal(mapper.mirroring, 'vertical');

  // Latch $8081: B=0, M=0, Z=0, P=1 -> 32 KiB bank 1 = 16 KiB banks 2/3,
  // CHR bank 1. Data byte is ignored.
  mapper.cpuWrite(0x8081, 0xff);
  assert.equal(mapper.latch, 0x8081);
  assert.equal(mapper.cpuRead(0x8000), 0x42);
  assert.equal(mapper.cpuRead(0xc000), 0x43);
  assert.equal(mapper.ppuRead(0x0000), 0x81);

  // Z=1 16 KiB mode: B=0, P5=1, p=0 -> 16 KiB bank 5 at both windows.
  mapper.cpuWrite(0x9140, 0x00);
  assert.equal(mapper.cpuRead(0x8000), 0x45);
  assert.equal(mapper.cpuRead(0xc000), 0x45);
  // CHR bank 0 because A5-A0 = 0.
  assert.equal(mapper.ppuRead(0x0000), 0x80);

  // M=1 selects horizontal mirroring (keep P=1 so 32 KiB bank 1 stays).
  mapper.cpuWrite(0xa081, 0x00);
  assert.equal(mapper.mirroring, 'horizontal');
  assert.equal(mapper.cpuRead(0x8000), 0x42);
  assert.equal(mapper.ppuRead(0x0000), 0x81);

  // No PRG RAM at $6000-$7FFF.
  mapper.openBus = () => 0xee;
  mapper.cpuWrite(0x6000, 0x5a);
  assert.equal(mapper.cpuRead(0x6000), 0xee);

  const restored = new Mapper255(cart);
  restored.loadState(jsonRoundtrip(mapper.saveState()));
  assert.equal(restored.latch, 0xa081);
  assert.equal(restored.mirroring, 'horizontal');
  assert.equal(restored.cpuRead(0x8000), 0x42);
  assert.equal(restored.cpuRead(0xc000), 0x43);
  assert.equal(restored.ppuRead(0x0000), 0x81);
});

test('Round 28 multicart test ROMs match their builders and pass all markers', () => {
  assert.equal(ROUND28_MULTICART_ROMS.length, 9);
  const expectedMappers = new Map([
    ['polycore-mapper240.nes', 240],
    ['polycore-mapper241.nes', 241],
    ['polycore-mapper243.nes', 243],
    ['polycore-mapper244.nes', 244],
    ['polycore-mapper247.nes', 247],
    ['polycore-mapper248.nes', 248],
    ['polycore-mapper252.nes', 252],
    ['polycore-mapper253.nes', 253],
    ['polycore-mapper255.nes', 255],
  ]);
  for (const [filename, builder] of ROUND28_MULTICART_ROMS) {
    const bytes = builder();
    const parsed = parseInes(bytes);
    assert.equal(parsed.mapper, expectedMappers.get(filename), filename);
    assert.equal(parsed.mirroring, 'vertical', filename);
    const sys = new Nes(new NesCartridge(parsed), { headless: true, rewind: false });
    let frames = 0;
    while (frames < 12) {
      sys.runFrame();
      frames++;
      if (Array.from(sys.ram.subarray(0, 16)).includes(0xd0)) break;
    }
    const markers = Array.from(sys.ram.subarray(0, 16));
    assert.equal(markers[0], 0x5e, `${filename}: magic marker`);
    const finalIndex = markers.indexOf(0xd0);
    assert.ok(finalIndex >= 2, `${filename}: final marker (markers ${markers.join(',')})`);
    for (let i = 1; i < finalIndex; i++) {
      assert.equal(markers[i], 0x01, `${filename}: check ${i} passed (markers ${markers.join(',')})`);
    }
    assert.equal(sys.ram[finalIndex], 0xd0, filename);
    assert.ok(frames < 12, `${filename} finished in ${frames} frames`);
  }
});
