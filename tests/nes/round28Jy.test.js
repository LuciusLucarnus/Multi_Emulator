import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Nes } from '../../systems/nes/Nes.js';
import { Mapper90 } from '../../systems/nes/Mapper90.js';
import { Mapper105 } from '../../systems/nes/Mapper105.js';
import { Mapper242 } from '../../systems/nes/Mapper242.js';
import { Mapper246 } from '../../systems/nes/Mapper246.js';
import {
  ROUND28_JY_ROMS,
  buildMapper90Rom,
  buildMapper105Rom,
  buildMapper242Rom,
  buildMapper246Rom,
} from '../../scripts/round28-jy-roms.js';
import { bytesEqual, makeInesRom } from '../helpers/fixtures.js';

function cartFor(options) {
  return new NesCartridge(parseInes(makeInesRom(options)));
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

test('Mapper 90: PRG modes, outer bank, CHR banking, PRG RAM, IRQ and save state', () => {
  const prg = new Uint8Array(0x100000); // 128 x 8 KiB banks
  for (let bank = 0; bank < 128; bank++) prg[bank * 0x2000] = bank & 0xff;
  const chr = new Uint8Array(0x10000); // 64 x 1 KiB banks
  for (let bank = 0; bank < 64; bank++) chr[bank * 0x400] = bank & 0xff;
  const cartridge = cartFor({ mapper: 90, prg, chr, mirroring: 'vertical' });
  const mapper = new Mapper90(cartridge);
  mapper.openBus = () => 0xee;
  assert.equal(mapper.name, 'J.Y. Company ASIC');

  // Power-on: 32 KiB mode, fixed last 32 KiB of outer bank 0 (banks 60-63).
  assert.equal(mapper.cpuRead(0x8000), 60);
  assert.equal(mapper.cpuRead(0xe000), 63);

  // 8 KiB mode with switchable upper bank.
  mapper.cpuWrite(0xd000, 0x06); // PP=2, bit2=1, CHR 8K
  mapper.cpuWrite(0x8000, 1);
  mapper.cpuWrite(0x8001, 2);
  mapper.cpuWrite(0x8002, 3);
  mapper.cpuWrite(0x8003, 4);
  assert.equal(mapper.cpuRead(0x8000), 1);
  assert.equal(mapper.cpuRead(0xa000), 2);
  assert.equal(mapper.cpuRead(0xc000), 3);
  assert.equal(mapper.cpuRead(0xe000), 4);

  // 8 KiB mode with fixed upper bank (last bank of outer bank 0 = bank 63).
  mapper.cpuWrite(0xd000, 0x02);
  mapper.cpuWrite(0x8003, 9);
  assert.equal(mapper.cpuRead(0xe000), 63, 'upper bank fixed inside the outer bank');

  // Outer 512 KiB bank ($D003 bits 2-1, PP) moves the fixed bank to 127.
  mapper.cpuWrite(0xd003, 2);
  assert.equal(mapper.cpuRead(0xe000), 127);
  assert.equal(mapper.cpuRead(0x8000), 65); // bank 1 -> 64 + 1
  mapper.cpuWrite(0xd003, 0);

  // 16 KiB mode: $8001 lower, $8003 upper.
  mapper.cpuWrite(0xd000, 0x05); // PP=1, switchable upper
  mapper.cpuWrite(0x8001, 2); // 16 KiB bank 2 -> 8 KiB banks 4, 5
  mapper.cpuWrite(0x8003, 3); // 16 KiB bank 3 -> 8 KiB banks 6, 7
  assert.equal(mapper.cpuRead(0x8000), 4);
  assert.equal(mapper.cpuRead(0xa000), 5);
  assert.equal(mapper.cpuRead(0xc000), 6);
  assert.equal(mapper.cpuRead(0xe000), 7);

  // 32 KiB mode: $8003 selects 32 KiB bank 1 -> banks 4..7.
  mapper.cpuWrite(0xd000, 0x04);
  mapper.cpuWrite(0x8003, 1);
  assert.equal(mapper.cpuRead(0x8000), 4);
  assert.equal(mapper.cpuRead(0xe000), 7);

  // PRG RAM at $6000-$7FFF; bit 7 maps PRG ROM via $8003 instead.
  mapper.cpuWrite(0xd000, 0x02);
  mapper.cpuWrite(0x6000, 0x5a);
  assert.equal(mapper.cpuRead(0x6000), 0x5a);
  mapper.cpuWrite(0x8003, 5);
  mapper.cpuWrite(0xd000, 0x82);
  assert.equal(mapper.cpuRead(0x6000), 5, '$6000 maps the PRG ROM bank from $8003');
  mapper.cpuWrite(0x6000, 0x11);
  mapper.cpuWrite(0xd000, 0x02);
  assert.equal(mapper.cpuRead(0x6000), 0x5a, 'PRG RAM survives the ROM mapping');

  // CHR 1 KiB mode: $9000-$9007 low bits, $A000-$A007 high bits.
  mapper.cpuWrite(0xd000, 0x1a); // CHR mode 3, PRG 8K fixed
  mapper.cpuWrite(0x9000, 5);
  mapper.cpuWrite(0xa000, 0);
  mapper.cpuWrite(0x9001, 9);
  assert.equal(mapper.ppuRead(0x0000), 5);
  assert.equal(mapper.ppuRead(0x0400), 9);
  // 2 KiB mode: pair 0 selects 2 KiB bank 3 -> 1 KiB bank 6.
  mapper.cpuWrite(0xd000, 0x12); // CHR mode 2, PRG 8K fixed
  mapper.cpuWrite(0x9000, 3);
  mapper.cpuWrite(0xa000, 0);
  assert.equal(mapper.ppuRead(0x0000), 6);
  assert.equal(mapper.ppuRead(0x0400), 7);
  // 4 KiB mode: pair 0 -> $0000-$0FFF, pair 4 -> $1000-$1FFF.
  mapper.cpuWrite(0xd000, 0x0a); // CHR mode 1
  mapper.cpuWrite(0x9000, 2); // 4 KiB bank 2 -> 1 KiB bank 8
  mapper.cpuWrite(0x9004, 4); // 4 KiB bank 4 -> 1 KiB bank 16
  assert.equal(mapper.ppuRead(0x0000), 8);
  assert.equal(mapper.ppuRead(0x1000), 16);
  // 8 KiB mode: pair 0 -> whole table.
  mapper.cpuWrite(0xd000, 0x02);
  mapper.cpuWrite(0x9000, 1); // 8 KiB bank 1 -> 1 KiB bank 8
  assert.equal(mapper.ppuRead(0x0000), 8);
  assert.equal(mapper.ppuRead(0x1c00), 15);

  // Mirroring register.
  mapper.cpuWrite(0xd001, 0);
  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0xd001, 2);
  assert.equal(mapper.mirroring, 'single');
  mapper.cpuWrite(0xd001, 3);
  assert.equal(mapper.mirroring, 'single-high');
  mapper.cpuWrite(0xd001, 1);
  assert.equal(mapper.mirroring, 'vertical');

  // CHR RAM write enable ($D002 bit 6).
  const ramCart = cartFor({ mapper: 90, prg: prg.slice(0, 0x20000), chr: new Uint8Array(0) });
  const ramMapper = new Mapper90(ramCart);
  ramMapper.cpuWrite(0xd000, 0x1a); // CHR 1K mode
  ramMapper.ppuWrite(0x0010, 0x42);
  assert.equal(ramMapper.ppuRead(0x0010), 0, 'CHR RAM writes disabled after reset');
  ramMapper.cpuWrite(0xd002, 0x40);
  ramMapper.ppuWrite(0x0010, 0x42);
  assert.equal(ramMapper.ppuRead(0x0010), 0x42);

  // IRQ: CPU M2 source, prescaler mask $07, incrementing counter.
  mapper.cpuWrite(0xc003, 0); // disable first
  mapper.cpuWrite(0xc006, 0x55);
  mapper.cpuWrite(0xc005, 0xaa); // counter = $FF
  mapper.cpuWrite(0xc004, 0x55); // prescaler = 0
  mapper.cpuWrite(0xc001, 0x44); // increment, prescaler mask 7, CPU M2 source
  mapper.cpuWrite(0xc003, 1);
  mapper.advanceCpuCycles(7);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqLine, true, 'counter wrap 0xFF -> 0x00 raises IRQ');
  mapper.advanceCpuCycles(100);
  assert.equal(mapper.irqLine, true, 'pending IRQ stays asserted');
  mapper.cpuWrite(0xc002, 0);
  assert.equal(mapper.irqLine, false, '$C002 acknowledges and disables');
  assert.equal(mapper.irqPrescaler, 0);

  // PPU A12 rising-edge source.
  mapper.cpuWrite(0xc006, 0);
  mapper.cpuWrite(0xc005, 0xff);
  mapper.cpuWrite(0xc004, 0);
  mapper.cpuWrite(0xc001, 0x45); // increment, prescaler mask 7, PPU A12 rise
  mapper.cpuWrite(0xc003, 1);
  for (let i = 0; i < 8; i++) {
    mapper.ppuRead(0x0000);
    mapper.ppuRead(0x1000);
  }
  assert.equal(mapper.irqLine, true, 'eight A12 rises clock the counter');
  mapper.cpuWrite(0xc002, 0);

  // Save state round trip.
  mapper.cpuWrite(0xd000, 0x1a);
  mapper.cpuWrite(0x9000, 7);
  mapper.cpuWrite(0x8000, 11);
  const state = clone(mapper.saveState());
  const restored = new Mapper90(cartridge);
  restored.loadState(state);
  assert.deepEqual(clone(restored.saveState()), state);
  assert.equal(restored.ppuRead(0x0000), 7);
  assert.equal(restored.cpuRead(0x8000), 11);
  assert.equal(restored.mirroring, 'vertical');

  // Validation.
  const fake = (overrides = {}) => ({
    mapperId: 90,
    mirroring: 'vertical',
    prgRom: new Uint8Array(0x8000),
    chrRom: new Uint8Array(0),
    hasChrRam: true,
    chrRam: new Uint8Array(8192),
    prgRam: new Uint8Array(8192),
    header: {},
    ...overrides,
  });
  assert.throws(() => new Mapper90(fake({ prgRom: new Uint8Array(8192 + 1) })), /needs PRG ROM in 8 KiB banks/);
  assert.throws(() => new Mapper90(fake({ prgRom: new Uint8Array(8192) })), /needs at least 32 KiB/);
  assert.throws(() => new Mapper90(fake({ prgRom: new Uint8Array(0x102000) })), /at most 1024 KiB PRG/);
  assert.throws(() => new Mapper90(fake({ hasChrRam: false, chrRam: null, chrRom: new Uint8Array(1024 + 1) })), /CHR ROM in 1 KiB banks/);
});

test('Mapper 105: serial registers, unlock, PRG modes, mirroring, timer IRQ and save state', () => {
  const prg = new Uint8Array(0x40000); // 32 x 8 KiB
  for (let bank = 0; bank < 32; bank++) prg[bank * 0x2000] = bank & 0xff;
  const cartridge = cartFor({ mapper: 105, prg, chr: new Uint8Array(0), mirroring: 'horizontal' });
  const mapper = new Mapper105(cartridge);
  mapper.openBus = () => 0xee;
  assert.equal(mapper.name, 'NES-EVENT');

  const write5 = (address, value) => {
    for (let bit = 0; bit < 5; bit++) mapper.cpuWrite(address, (value >> bit) & 1);
  };

  // Power-on: first 32 KiB hard-wired regardless of PRG writes.
  assert.equal(mapper.cpuRead(0x8000), 0);
  assert.equal(mapper.cpuRead(0xc000), 2);
  assert.equal(mapper.cpuRead(0xe000), 3);
  write5(0xa000, 0x02); // O=0, A=1, I=0; not unlocked yet
  assert.equal(mapper.cpuRead(0x8000), 0, 'PRG banking locked before I=0 -> I=1');

  // PRG RAM and W disable bit.
  mapper.cpuWrite(0x6000, 0x5a);
  assert.equal(mapper.cpuRead(0x6000), 0x5a);
  write5(0xe000, 0x10); // W=1 disables WRAM
  assert.equal(mapper.cpuRead(0x6000), 0xee);
  mapper.cpuWrite(0x6000, 0x11);
  write5(0xe000, 0x00);
  assert.equal(mapper.cpuRead(0x6000), 0x5a, 'write while disabled was ignored');

  // Unlock and first-chip 32 KiB banking (O=0, A bits).
  write5(0xa000, 0x00); // I=0
  write5(0xa000, 0x10); // I=1 unlocks, A=0, O=0
  assert.equal(mapper.unlocked, true);
  assert.equal(mapper.cpuRead(0x8000), 0);
  write5(0xa000, 0x02); // I=0, O=0, A=1 -> 32 KiB bank 1 (8 KiB banks 4..7)
  assert.equal(mapper.cpuRead(0x8000), 4);
  assert.equal(mapper.cpuRead(0xc000), 6);
  assert.equal(mapper.cpuRead(0xe000), 7);

  // Second chip O=1, 32 KiB mode: second 128 KiB starts at 8 KiB bank 16.
  write5(0x8000, 0x00); // control: single-low, PRG mode 0/1 (32 KiB)
  write5(0xa000, 0x18); // I=1, O=1, A=0
  write5(0xe000, 0x00); // B=0
  assert.equal(mapper.cpuRead(0x8000), 16);
  assert.equal(mapper.cpuRead(0xe000), 19);

  // MMC1-style PRG mode 2 (fixed first 16 KiB + B at $C000).
  write5(0x8000, 0x0a); // mirroring vertical (2), PRG mode 2
  write5(0xe000, 0x03); // B=3
  assert.equal(mapper.mirroring, 'vertical');
  assert.equal(mapper.cpuRead(0x8000), 16);
  assert.equal(mapper.cpuRead(0xc000), 22);
  // PRG mode 3 (B at $8000 + fixed last 16 KiB).
  write5(0x8000, 0x0e); // mode 3, vertical
  write5(0xe000, 0x03);
  assert.equal(mapper.cpuRead(0x8000), 22);
  assert.equal(mapper.cpuRead(0xc000), 30);

  // Control reset bit (bit 7) forces PRG mode 3 and keeps mirroring bits.
  write5(0x8000, 0x09); // mirroring single low? bits 0-1 = 1 => single-high; PRG mode 2
  assert.equal(mapper.mirroring, 'single-high');
  mapper.cpuWrite(0x8000, 0x80);
  assert.equal(mapper.control & 0x0c, 0x0c);
  assert.equal(mapper.control & 0x03, 0x01);
  assert.equal(mapper.mirroring, 'single-high');

  // Timer IRQ with a small test threshold.
  mapper.setIrqThreshold(20);
  write5(0xa000, 0x00); // I=0 runs timer
  assert.equal(mapper.timerRunning, true);
  mapper.advanceCpuCycles(19);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqLine, true, 'timer reached threshold');
  write5(0xa000, 0x10); // I=1 resets and acknowledges
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.irqTimer, 0);
  assert.equal(mapper.timerRunning, false);
  assert.equal(mapper.irqThreshold, 20);

  // Save state mid-timer and mid-shift.
  write5(0xa000, 0x00);
  mapper.advanceCpuCycles(5);
  write5(0xe000, 0x03);
  mapper.cpuWrite(0x8000, 1);
  mapper.cpuWrite(0x8000, 0);
  const state = clone(mapper.saveState());
  assert.equal(state.shiftCount, 2);
  const restored = new Mapper105(cartridge);
  restored.loadState(state);
  assert.deepEqual(clone(restored.saveState()), state);
  assert.equal(restored.cpuRead(0x8000), mapper.cpuRead(0x8000));
  assert.equal(restored.cpuRead(0x6000), 0x5a);

  // Validation.
  assert.throws(() => new Mapper105(cartFor({ mapper: 105, prg: new Uint8Array(16384), chr: new Uint8Array(0) })), /at least 32 KiB/);
  assert.throws(() => new Mapper105(cartFor({ mapper: 105, prg: new Uint8Array(0x44000), chr: new Uint8Array(0) })), /PRG ROM in 16 KiB banks|at most 256 KiB/);
});

test('Mapper 242: UNROM/NROM modes, chip select, mirroring, CHR write protect, PRG RAM and save state', () => {
  const prg = new Uint8Array(0x80000); // 32 x 16 KiB
  for (let bank = 0; bank < 32; bank++) prg[bank * 0x4000] = 0x60 + bank;
  const cartridge = cartFor({ mapper: 242, prg, chr: new Uint8Array(0), battery: true });
  const mapper = new Mapper242(cartridge);
  mapper.openBus = () => 0xee;
  assert.equal(mapper.name, 'Address-latch multicart (UNL-43272)');

  // Reset: latch 0 -> both windows bank 0, vertical mirroring.
  assert.equal(mapper.cpuRead(0x8000), 0x60);
  assert.equal(mapper.cpuRead(0xc000), 0x60);
  assert.equal(mapper.mirroring, 'vertical');

  // UNROM-like L=0: $8000=inner bank PPp, $C000 fixed inner bank 0.
  mapper.cpuWrite(0x8408, 0x00); // C=1, PP=1, p=0, S=0, O=0, L=0
  assert.equal(mapper.cpuRead(0x8000), 0x62);
  assert.equal(mapper.cpuRead(0xc000), 0x60);
  mapper.cpuWrite(0x8608, 0x00); // L=1 -> fixed inner bank 7 at $C000
  assert.equal(mapper.cpuRead(0x8000), 0x62);
  assert.equal(mapper.cpuRead(0xc000), 0x67);

  // NROM-128 (O=1,S=0): switchable 16 KiB bank mirrored in both windows.
  mapper.cpuWrite(0x8488, 0x00); // C=1, O=1, PP=1, p=0
  assert.equal(mapper.cpuRead(0x8000), 0x62);
  assert.equal(mapper.cpuRead(0xc000), 0x62);
  // NROM-256 (O=1,S=1): 32 KiB bank PP at $8000-$FFFF.
  mapper.cpuWrite(0x8489, 0x00);
  assert.equal(mapper.cpuRead(0x8000), 0x62);
  assert.equal(mapper.cpuRead(0xc000), 0x63);

  // Mirroring from address bit 1 (M).
  mapper.cpuWrite(0x840a, 0x00);
  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0x8408, 0x00);
  assert.equal(mapper.mirroring, 'vertical');

  // CHR RAM writes are enabled for O=0 and disabled for O=1.
  mapper.ppuWrite(0x0100, 0x42);
  assert.equal(mapper.ppuRead(0x0100), 0x42);
  mapper.cpuWrite(0x8488, 0x00); // O=1
  mapper.ppuWrite(0x0100, 0x99);
  assert.equal(mapper.ppuRead(0x0100), 0x42, 'NROM mode protects CHR RAM');

  // PRG RAM: battery variant returns RAM, plain variant returns open bus.
  mapper.cpuWrite(0x6000, 0xa5);
  assert.equal(mapper.cpuRead(0x6000), 0xa5);
  const noRamCart = cartFor({ mapper: 242, prg: prg.slice(0, 0x10000), chr: new Uint8Array(0) });
  const noRam = new Mapper242(noRamCart);
  noRam.openBus = () => 0xee;
  noRam.cpuWrite(0x6000, 0xa5);
  assert.equal(noRam.cpuRead(0x6000), 0xee);

  // 640 KiB ET-113 image: C=0 selects the second 128 KiB chip at +512 KiB.
  const etPrg = new Uint8Array(0xa0000);
  for (let bank = 0; bank < 40; bank++) etPrg[bank * 0x4000] = bank & 0xff;
  const etMapper = new Mapper242(cartFor({ mapper: 242, prg: etPrg, chr: new Uint8Array(0) }));
  assert.equal(etMapper.cpuRead(0x8000), 32, 'reset selects the second 128 KiB chip');
  etMapper.cpuWrite(0x8000, 0); // C=0
  assert.equal(etMapper.cpuRead(0x8000), 32);
  etMapper.cpuWrite(0x8400, 0); // C=1, PP=0 -> first chip bank 0
  assert.equal(etMapper.cpuRead(0x8000), 0);

  // Save state round trip.
  mapper.cpuWrite(0x8489, 0x00);
  const state = clone(mapper.saveState());
  const restored = new Mapper242(cartridge);
  restored.loadState(state);
  assert.deepEqual(clone(restored.saveState()), state);
  assert.equal(restored.cpuRead(0x8000), 0x62);
  assert.equal(restored.cpuRead(0xc000), 0x63);
  assert.equal(restored.mirroring, 'vertical');

  const fakeCart = {
    mapperId: 242,
    mirroring: 'vertical',
    prgRom: new Uint8Array(16384 + 1),
    chrRom: new Uint8Array(0),
    hasChrRam: true,
    chrRam: new Uint8Array(8192),
    prgRam: new Uint8Array(8192),
    battery: false,
    header: {},
  };
  assert.throws(() => new Mapper242(fakeCart), /PRG ROM in 16 KiB banks/);
});

test('Mapper 246: PRG/CHR windows, reset-vector A17 force, PRG RAM and save state', () => {
  const prg = new Uint8Array(0x80000); // 64 x 8 KiB
  for (let bank = 0; bank < 64; bank++) prg[bank * 0x2000] = 0x80 + bank;
  prg[31 * 0x2000 + 0x1ffc] = 0xaa;
  prg[63 * 0x2000 + 0x1ffc] = 0xbb;
  prg[15 * 0x2000 + 0x1ff8] = 0x7a;
  const chr = new Uint8Array(0x10000); // 32 x 2 KiB
  for (let bank = 0; bank < 32; bank++) chr[bank * 0x800] = 0x30 + bank;
  const cartridge = cartFor({ mapper: 246, prg, chr, battery: true, mirroring: 'vertical' });
  const mapper = new Mapper246(cartridge);
  mapper.openBus = () => 0xee;
  assert.equal(mapper.name, 'C&E G0151-1');

  // Power-on: $6003 = $FF -> window 3 bank 63; other windows bank 0.
  assert.equal(mapper.cpuRead(0x8000), 0x80);
  assert.equal(mapper.cpuRead(0xe000), 0x80 + 63);
  assert.equal(mapper.cpuRead(0xfffc), 0xbb, 'power-on window 3 maps bank 63');

  // Switch the four PRG windows.
  mapper.cpuWrite(0x6000, 5);
  mapper.cpuWrite(0x6001, 6);
  mapper.cpuWrite(0x6002, 7);
  assert.equal(mapper.cpuRead(0x8000), 0x85);
  assert.equal(mapper.cpuRead(0xa000), 0x86);
  assert.equal(mapper.cpuRead(0xc000), 0x87);
  // $6003 without bit 4: normal $E000 uses bank 15, reset area bank 31.
  mapper.cpuWrite(0x6003, 0x0f);
  assert.equal(mapper.cpuRead(0xe000), 0x8f);
  assert.equal(mapper.cpuRead(0xfffc), 0xaa, 'reset-vector area forces PRG A17 high');
  assert.equal(mapper.cpuRead(0xfff8), 0x7a, 'non-vector area uses the plain bank');

  // CHR 2 KiB windows.
  mapper.cpuWrite(0x6004, 5);
  mapper.cpuWrite(0x6005, 6);
  mapper.cpuWrite(0x6006, 7);
  mapper.cpuWrite(0x6007, 9);
  assert.equal(mapper.ppuRead(0x0000), 0x35);
  assert.equal(mapper.ppuRead(0x0800), 0x36);
  assert.equal(mapper.ppuRead(0x1000), 0x37);
  assert.equal(mapper.ppuRead(0x1800), 0x39);

  // 2 KiB PRG RAM at $6800-$6FFF only; other $6000-$7FFF addresses open bus.
  mapper.cpuWrite(0x6800, 0x5a);
  mapper.cpuWrite(0x6fff, 0xa5);
  assert.equal(mapper.cpuRead(0x6800), 0x5a);
  assert.equal(mapper.cpuRead(0x6fff), 0xa5);
  assert.equal(mapper.cpuRead(0x6000), 0xee);
  assert.equal(mapper.cpuRead(0x7000), 0xee);
  assert.equal(mapper.cpuRead(0x67ff), 0xee);

  // CHR RAM variant uses the same 2 KiB windows into its buffer.
  const ramCart = cartFor({ mapper: 246, prg: prg.slice(0, 0x8000), chr: new Uint8Array(0) });
  const ramMapper = new Mapper246(ramCart);
  ramMapper.cpuWrite(0x6004, 0);
  ramMapper.ppuWrite(0x0123, 0x77);
  assert.equal(ramCart.chrRam[0x0123], 0x77);
  assert.equal(ramMapper.ppuRead(0x0123), 0x77);

  // Save state round trip (including the raw power-on $FF in $6003).
  const state = clone(mapper.saveState());
  const restored = new Mapper246(cartridge);
  restored.loadState(state);
  assert.deepEqual(clone(restored.saveState()), state);
  assert.equal(restored.cpuRead(0x8000), 0x85);
  assert.equal(restored.ppuRead(0x1800), 0x39);
  assert.equal(restored.cpuRead(0x6800), 0x5a);

  const fake = (overrides = {}) => ({
    mapperId: 246,
    mirroring: 'vertical',
    prgRom: new Uint8Array(0x8000),
    chrRom: new Uint8Array(0),
    hasChrRam: true,
    chrRam: new Uint8Array(8192),
    prgRam: new Uint8Array(8192),
    header: {},
    ...overrides,
  });
  assert.throws(() => new Mapper246(fake({ prgRom: new Uint8Array(8192 + 1) })), /PRG ROM in 8 KiB banks/);
  assert.throws(() => new Mapper246(fake({ prgRom: new Uint8Array(0x82000) })), /at most 512 KiB PRG/);
  assert.throws(() => new Mapper246(fake({ hasChrRam: false, chrRam: null, chrRom: new Uint8Array(2048 + 1) })), /CHR ROM in 2 KiB banks/);
});

test('Round 28 JY test ROMs boot, self-test and survive a save-state round trip', () => {
  assert.deepEqual(
    ROUND28_JY_ROMS.map(([name]) => name),
    ['polycore-mapper90.nes', 'polycore-mapper105.nes', 'polycore-mapper242.nes', 'polycore-mapper246.nes'],
  );
  const builders = new Map([
    ['polycore-mapper90.nes', buildMapper90Rom],
    ['polycore-mapper105.nes', buildMapper105Rom],
    ['polycore-mapper242.nes', buildMapper242Rom],
    ['polycore-mapper246.nes', buildMapper246Rom],
  ]);
  const expectedMapper = {
    'polycore-mapper90.nes': 90,
    'polycore-mapper105.nes': 105,
    'polycore-mapper242.nes': 242,
    'polycore-mapper246.nes': 246,
  };
  for (const [name, builder] of builders) {
    const bytes = builder();
    assert.equal(bytesEqual(bytes, builder()), true, `${name} is deterministic`);
    const parse = parseInes(bytes);
    assert.equal(parse.mapper, expectedMapper[name]);
    const createSystem = () =>
      new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false });
    const sys = createSystem();
    let frames = 0;
    while (frames < 20 && sys.ram[0x04] !== 0xd0) {
      sys.runFrame();
      frames++;
    }
    assert.equal(sys.ram[0x04], 0xd0, `${name} finished in ${frames} frames`);
    assert.deepEqual(
      Array.from(sys.ram.subarray(0, 5)),
      [0x5e, 1, 1, 1, 0xd0],
      `${name} markers`,
    );

    // Save state mid-run, restore into a fresh console, finish identically.
    const running = createSystem();
    for (let i = 0; i < 1; i++) running.runFrame();
    const snapshot = clone(running.serializeState());
    const restored = createSystem();
    restored.deserializeState(clone(snapshot));
    for (let i = 0; i < 20 && (running.ram[0x04] !== 0xd0 || restored.ram[0x04] !== 0xd0); i++) {
      running.runFrame();
      restored.runFrame();
    }
    assert.equal(running.ram[0x04], 0xd0, `${name} running reached final marker`);
    assert.equal(restored.ram[0x04], 0xd0, `${name} restored reached final marker`);
    assert.deepEqual(Array.from(restored.ram.subarray(0, 5)), Array.from(running.ram.subarray(0, 5)));
    assert.deepEqual(clone(restored.serializeState()), clone(running.serializeState()), `${name} state`);
  }
});

test('Round 28 JY ROM files match their generators when present in tests/roms', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  for (const [name, builder] of ROUND28_JY_ROMS) {
    const path = join(root, 'tests', 'roms', name);
    if (!existsSync(path)) continue;
    const bytes = new Uint8Array(readFileSync(path));
    assert.equal(bytesEqual(bytes, builder()), true, `${name} matches generator`);
  }
});
