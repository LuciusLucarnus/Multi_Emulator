import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Mapper18 } from '../../systems/nes/Mapper18.js';
import { makeInesRom } from '../helpers/fixtures.js';

function cartridgeFor(options) {
  return new NesCartridge(parseInes(makeInesRom({ mapper: 18, ...options })));
}

function patternPrg(banks8k) {
  const prg = new Uint8Array(banks8k * 8192);
  for (let bank = 0; bank < banks8k; bank++) {
    prg.fill((0x40 + bank) & 0xff, bank * 8192, (bank + 1) * 8192);
  }
  return prg;
}

function markerChr(banks1k) {
  const chr = new Uint8Array(banks1k * 1024);
  for (let bank = 0; bank < banks1k; bank++) {
    chr.fill((0x80 + bank) & 0xff, bank * 1024, (bank + 1) * 1024);
  }
  return chr;
}

function writeChrBank(mapper, window, bank) {
  const lowAddresses = [0xa000, 0xa002, 0xb000, 0xb002, 0xc000, 0xc002, 0xd000, 0xd002];
  const low = lowAddresses[window];
  mapper.cpuWrite(low, bank & 0x0f);
  mapper.cpuWrite(low + 1, (bank >> 4) & 0x0f);
}

function writePrgBank(mapper, bankIndex, bank) {
  const lowAddresses = [0x8000, 0x8002, 0x9000];
  mapper.cpuWrite(lowAddresses[bankIndex], bank & 0x0f);
  mapper.cpuWrite(lowAddresses[bankIndex] + 1, (bank >> 4) & 0x03);
}

function makeMapper(options = {}) {
  return new Mapper18(cartridgeFor({
    prg: patternPrg(16),
    chr: markerChr(64),
    mirroring: 'horizontal',
    ...options,
  }));
}

test('Mapper 18 (Jaleco SS88006): construction, name, reset defaults and validation', () => {
  const mapper = makeMapper();
  assert.equal(mapper.name, 'Jaleco SS88006');
  assert.equal(mapper.id, 18);
  assert.deepEqual(Array.from(mapper.prgBankRegs), [0, 0, 0]);
  assert.deepEqual(Array.from(mapper.chrBankRegs), [0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(mapper.irqEnabled, false);
  assert.equal(mapper.irqPending, false);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.wramProtect, 0);
  assert.equal(mapper.mirroring, 'horizontal');
  assert.equal(mapper.cpuRead(0x8000), 0x40);
  assert.equal(mapper.cpuRead(0xe000), 0x40 + 15, 'last 8 KiB bank fixed');

  const fakeCart = (overrides = {}) => ({
    mapperId: 18,
    mirroring: 'horizontal',
    prgRom: patternPrg(4),
    chrRom: markerChr(8),
    hasChrRam: false,
    chrRam: null,
    prgRam: new Uint8Array(8192),
    ...overrides,
  });
  assert.throws(
    () => new Mapper18(fakeCart({ prgRom: new Uint8Array(8192 + 100) })),
    /8 KiB banks/,
  );
  assert.throws(
    () => new Mapper18(fakeCart({ prgRom: new Uint8Array(0x80000 + 8192) })),
    /512 KiB/,
  );
  assert.throws(
    () => new Mapper18(fakeCart({ chrRom: new Uint8Array(1024 + 10) })),
    /1 KiB banks/,
  );
  assert.throws(
    () => new Mapper18(fakeCart({ chrRom: markerChr(257) })),
    /256 KiB/,
  );
});

test('Mapper 18: PRG nibble registers, 6-bit mask, mirroring of write address bits and fixed last bank', () => {
  const mapper = makeMapper();
  // Low nibble at the even address, high two bits at the following odd address.
  mapper.cpuWrite(0x8000, 0x05);
  assert.equal(mapper.prgBankRegs[0], 0x05);
  assert.equal(mapper.cpuRead(0x8000), 0x40 + 5);
  mapper.cpuWrite(0x8001, 0x01);
  assert.equal(mapper.prgBankRegs[0], 0x15);
  assert.equal(mapper.cpuRead(0x8000), 0x40 + (0x15 % 16));
  // Only two high bits exist: value $0F contributes bits 4-5 = 3.
  mapper.cpuWrite(0x8001, 0x0f);
  assert.equal(mapper.prgBankRegs[0], 0x35);
  assert.equal(mapper.cpuRead(0x8000), 0x40 + (0x35 % 16));

  // Register 1 at $8002/$8003, register 2 at $9000/$9001.
  writePrgBank(mapper, 1, 2);
  writePrgBank(mapper, 2, 3);
  assert.equal(mapper.cpuRead(0xa000), 0x40 + 2);
  assert.equal(mapper.cpuRead(0xc000), 0x40 + 3);
  assert.equal(mapper.cpuRead(0xe000), 0x40 + 15, 'fixed bank unaffected');

  // A2-A11 are ignored: $8ABC mirrors $8000 (even -> low nibble) and $8ABD mirrors $8001.
  mapper.cpuWrite(0x8abc, 0x07);
  mapper.cpuWrite(0x8abd, 0x00);
  assert.equal(mapper.prgBankRegs[0], 0x07);
  assert.equal(mapper.cpuRead(0x8000), 0x40 + 7);
  // $97F2 mirrors $9002 (PRG RAM protect); $9ABC/$9ABD mirror $9000/$9001 (register 2).
  mapper.cpuWrite(0x9abc, 0x04);
  mapper.cpuWrite(0x9abd, 0x00);
  assert.equal(mapper.cpuRead(0xc000), 0x40 + 4);

  // Bank numbers wrap modulo the available 8 KiB PRG banks.
  writePrgBank(mapper, 0, 0x3f);
  assert.equal(mapper.prgBankRegs[0], 0x3f);
  assert.equal(mapper.cpuRead(0x8000), 0x40 + (0x3f % 16));
});

test('Mapper 18: eight 1 KiB CHR registers, full 8-bit bank numbers, high nibbles, CHR RAM', () => {
  const mapper = makeMapper();
  const expected = [0x11, 0x22, 0x33, 0x04, 0x05, 0x06, 0x07, 0x08];
  for (let window = 0; window < 8; window++) {
    writeChrBank(mapper, window, expected[window]);
    assert.equal(mapper.chrBankRegs[window], expected[window]);
    assert.equal(mapper.ppuRead(window * 0x400), (0x80 + expected[window]) & 0xff, `window ${window}`);
    assert.equal(mapper.ppuRead(window * 0x400 + 0x3ff), (0x80 + expected[window]) & 0xff);
  }
  // Full high nibble is used (CHR capacity 256 KiB = 256 1 KiB banks), then wraps.
  writeChrBank(mapper, 0, 0x45);
  assert.equal(mapper.chrBankRegs[0], 0x45);
  assert.equal(mapper.ppuRead(0x0000), (0x80 + (0x45 % 64)) & 0xff);
  mapper.cpuWrite(0xa000, 0x00);
  mapper.cpuWrite(0xa001, 0x08); // 0x80 % 64 = 0
  assert.equal(mapper.ppuRead(0x0000), 0x80);
  // Address bits A2-A11 ignored for CHR registers too: $A7F2 -> $A002 (CHR window 1 low).
  mapper.cpuWrite(0xa7f2, 0x0e);
  assert.equal(mapper.chrBankRegs[1] & 0x0f, 0x0e);

  // CHR RAM uses the same 1 KiB bank mapping for reads and writes.
  const ramMapper = new Mapper18(cartridgeFor({
    prg: patternPrg(16),
    chr: new Uint8Array(0),
    chrRamShift: 7, // 64 << 7 = 8192 bytes = 8 banks
  }));
  assert.equal(ramMapper.chrBanks, 8);
  writeChrBank(ramMapper, 2, 0x23); // 0x23 % 8 = 3
  ramMapper.ppuWrite(0x0bf0, 0xaa);
  ramMapper.ppuWrite(0x0bf1, 0xbb);
  assert.equal(ramMapper.ppuRead(0x0bf0), 0xaa);
  assert.equal(ramMapper.ppuRead(0x0bf1), 0xbb);
  assert.equal(ramMapper.cartridge.chrRam[3 * 1024 + 0x3f0], 0xaa);
  assert.equal(ramMapper.cartridge.chrRam[3 * 1024 + 0x3f1], 0xbb);
  assert.equal(ramMapper.ppuRead(0x0000), 0x00, 'other window maps a different bank');
});

test('Mapper 18: mirroring control $F002 supports all four modes and notifies PPU', () => {
  const mapper = makeMapper({ mirroring: 'vertical' });
  assert.equal(mapper.mirroring, 'vertical');
  const seen = [];
  mapper.onMirroring = (mode) => seen.push(mode);
  const modes = [
    [0, 'horizontal'],
    [1, 'vertical'],
    [2, 'single'],
    [3, 'single-high'],
  ];
  for (const [value, name] of modes) {
    mapper.cpuWrite(0xf002, value | 0xf0); // only bits 0-1 matter
    assert.equal(mapper.mirroring, name);
    assert.equal(mapper.mirroringMode, value);
  }
  // Address mask: $F7FA & $F003 == $F002.
  mapper.cpuWrite(0xf7fa, 0);
  assert.equal(mapper.mirroring, 'horizontal');
  assert.deepEqual(seen, ['horizontal', 'vertical', 'single', 'single-high', 'horizontal']);
});

test('Mapper 18: PRG RAM enable/write protection via $9002 and open-bus reads', () => {
  const mapper = makeMapper();
  mapper.openBus = () => 0xa5;

  // Reset: RAM disabled -> reads open bus, writes ignored.
  assert.equal(mapper.wramProtect, 0);
  assert.equal(mapper.cpuRead(0x6000), 0xa5);
  mapper.cpuWrite(0x6000, 0x11);
  assert.equal(mapper.cartridge.prgRam[0], 0);

  // Bit 0: chip enable, bit 1: write enable (opposite of MMC3).
  mapper.cpuWrite(0x9002, 0x01);
  assert.equal(mapper.cpuRead(0x6000), 0x00, 'enabled RAM is readable');
  mapper.cpuWrite(0x6000, 0x22);
  assert.equal(mapper.cartridge.prgRam[0], 0x00, 'writes denied while bit 1 is clear');
  mapper.cpuWrite(0x9002, 0x02);
  assert.equal(mapper.cpuRead(0x6000), 0xa5, 'disabled RAM reads open bus even with bit 1 set');
  mapper.cpuWrite(0x6000, 0x33);
  assert.equal(mapper.cartridge.prgRam[0], 0x00, 'disabled RAM ignores writes');
  mapper.cpuWrite(0x9002, 0x03);
  mapper.cpuWrite(0x6000, 0x44);
  mapper.cpuWrite(0x7fff, 0x55);
  assert.equal(mapper.cpuRead(0x6000), 0x44);
  assert.equal(mapper.cpuRead(0x7fff), 0x55);
  assert.equal(mapper.wramProtect, 0x03);
  // Address mirror $97F2 -> $9002 (mask $F003).
  mapper.cpuWrite(0x97f2, 0x00);
  assert.equal(mapper.wramProtect, 0x00);
  assert.equal(mapper.cpuRead(0x6000), 0xa5);
});

test('Mapper 18 IRQ: reload nibbles, cycle countdown, 4/8/12/16-bit widths, ack and priority', () => {
  const mapper = makeMapper();

  // Reload nibbles LSB first: $1232.
  mapper.cpuWrite(0xe000, 0x02);
  mapper.cpuWrite(0xe001, 0x03);
  mapper.cpuWrite(0xe002, 0x02);
  mapper.cpuWrite(0xe003, 0x01);
  assert.equal(mapper.irqReloadValue, 0x1232);
  mapper.cpuWrite(0xf000, 0); // reload + ack
  assert.equal(mapper.irqCounter, 0x1232);
  assert.equal(mapper.irqPending, false);

  // Control $09: enable + 4-bit counter (bit 3 selects 4 bits).
  mapper.cpuWrite(0xf001, 0x09);
  assert.equal(mapper.irqEnabled, true);
  assert.equal(mapper.irqMask, 0x000f);
  assert.equal(mapper.irqPending, false);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqCounter, 0x1231);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqCounter, 0x1230);
  assert.equal(mapper.irqPending, false);
  mapper.advanceCpuCycles(1); // 0 -> F wraps, borrow asserts IRQ, upper bits kept
  assert.equal(mapper.irqCounter, 0x123f);
  assert.equal(mapper.irqPending, true);
  assert.equal(mapper.irqLine, true);
  mapper.advanceCpuCycles(1); // keeps counting while pending
  assert.equal(mapper.irqCounter, 0x123e);
  assert.equal(mapper.irqPending, true);

  // Writing $F001 acknowledges without changing the counter; disabling stops counting.
  mapper.cpuWrite(0xf001, 0x08); // enable bit clear, still 4-bit
  assert.equal(mapper.irqPending, false);
  assert.equal(mapper.irqEnabled, false);
  assert.equal(mapper.irqCounter, 0x123e);
  mapper.advanceCpuCycles(20);
  assert.equal(mapper.irqCounter, 0x123e, 'disabled counter does not tick');

  // Writing $F000 reloads the full 16 bits and acknowledges regardless of width.
  mapper.cpuWrite(0xf000, 0);
  mapper.cpuWrite(0xf001, 0x09);
  mapper.advanceCpuCycles(3);
  assert.equal(mapper.irqPending, true);
  mapper.cpuWrite(0xf000, 0); // mirror address also works: $F7F0 & $F003 == $F000
  assert.equal(mapper.irqCounter, 0x1232);
  assert.equal(mapper.irqPending, false);

  // 8-bit mode: reload $0102, upper byte $01 preserved, wrap 02->01->00->FF.
  const r8 = makeMapper();
  for (const [addr, value] of [[0xe000, 2], [0xe001, 0], [0xe002, 1], [0xe003, 0]]) r8.cpuWrite(addr, value);
  r8.cpuWrite(0xf000, 0);
  r8.cpuWrite(0xf001, 0x05); // enable + bit 2
  assert.equal(r8.irqMask, 0x00ff);
  r8.advanceCpuCycles(2);
  assert.equal(r8.irqCounter, 0x0100);
  assert.equal(r8.irqPending, false);
  r8.advanceCpuCycles(1);
  assert.equal(r8.irqCounter, 0x01ff);
  assert.equal(r8.irqPending, true);

  // 12-bit mode: reload $1005, upper nibble $1 preserved, wrap 005->006...->FFF.
  const r12 = makeMapper();
  for (const [addr, value] of [[0xe000, 5], [0xe001, 0], [0xe002, 0], [0xe003, 1]]) r12.cpuWrite(addr, value);
  r12.cpuWrite(0xf000, 0);
  r12.cpuWrite(0xf001, 0x03); // enable + bit 1
  assert.equal(r12.irqMask, 0x0fff);
  r12.advanceCpuCycles(5);
  assert.equal(r12.irqCounter, 0x1000);
  assert.equal(r12.irqPending, false);
  r12.advanceCpuCycles(1);
  assert.equal(r12.irqCounter, 0x1fff);
  assert.equal(r12.irqPending, true);

  // 16-bit default when no size bit is set: reload $0002 -> 2->1->0->FFFF.
  const r16 = makeMapper();
  r16.cpuWrite(0xe000, 2);
  r16.cpuWrite(0xf000, 0);
  r16.cpuWrite(0xf001, 0x01);
  assert.equal(r16.irqMask, 0xffff);
  r16.advanceCpuCycles(2);
  assert.equal(r16.irqCounter, 0);
  assert.equal(r16.irqPending, false);
  r16.advanceCpuCycles(1);
  assert.equal(r16.irqCounter, 0xffff);
  assert.equal(r16.irqPending, true);

  // Priority: bit 3 (4-bit) overrides bit 2 (8-bit) overrides bit 1 (12-bit).
  const priority = makeMapper();
  priority.cpuWrite(0xf001, 0x0f);
  assert.equal(priority.irqMask, 0x000f);
  priority.cpuWrite(0xf001, 0x07);
  assert.equal(priority.irqMask, 0x00ff);
  priority.cpuWrite(0xf001, 0x03);
  assert.equal(priority.irqMask, 0x0fff);
  priority.cpuWrite(0xf001, 0x01);
  assert.equal(priority.irqMask, 0xffff);

  // $F003 stores the external ADPCM control register without generating audio.
  mapper.cpuWrite(0xf003, 0xfe);
  assert.equal(mapper.soundRegister, 0xfe);
});

test('Mapper 18: save/load restores banks, mirroring, PRG-RAM protection and IRQ state', () => {
  const mapper = makeMapper({ mirroring: 'horizontal' });
  writePrgBank(mapper, 0, 0x15);
  writePrgBank(mapper, 1, 0x0a);
  writePrgBank(mapper, 2, 0x0d);
  writeChrBank(mapper, 0, 0x45);
  writeChrBank(mapper, 7, 0x3c);
  mapper.cpuWrite(0x9002, 0x03);
  mapper.cpuWrite(0x6000, 0x7e);
  for (const [addr, value] of [[0xe000, 2], [0xe001, 3], [0xe002, 2], [0xe003, 1]]) mapper.cpuWrite(addr, value);
  mapper.cpuWrite(0xf000, 0);
  mapper.cpuWrite(0xf001, 0x09);
  mapper.advanceCpuCycles(3); // pending, counter $123F
  mapper.cpuWrite(0xf002, 3);
  assert.equal(mapper.irqPending, true);
  assert.equal(mapper.mirroring, 'single-high');

  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  const fresh = makeMapper({ mirroring: 'horizontal' });
  fresh.cartridge.prgRam[0] = 0x7e;
  const seenMirroring = [];
  fresh.onMirroring = (mode) => seenMirroring.push(mode);
  fresh.loadState(state);
  assert.deepEqual(Array.from(fresh.prgBankRegs), [0x15, 0x0a, 0x0d]);
  assert.deepEqual(Array.from(fresh.chrBankRegs), Array.from(mapper.chrBankRegs));
  assert.equal(fresh.mirroring, 'single-high');
  assert.equal(fresh.mirroringMode, 3);
  assert.deepEqual(seenMirroring, ['single-high'], 'loadState resyncs PPU mirroring');
  assert.equal(fresh.wramProtect, 0x03);
  assert.equal(fresh.cpuRead(0x6000), 0x7e);
  assert.equal(fresh.irqReloadValue, 0x1232);
  assert.deepEqual(Array.from(fresh.irqReloadNibbles), [2, 3, 2, 1]);
  assert.equal(fresh.irqCounter, 0x123f);
  assert.equal(fresh.irqControl, 0x09);
  assert.equal(fresh.irqEnabled, true);
  assert.equal(fresh.irqMask, 0x000f);
  assert.equal(fresh.irqPending, true);
  assert.equal(fresh.soundRegister, 0);
  assert.equal(fresh.cpuRead(0x8000), mapper.cpuRead(0x8000));
  assert.equal(fresh.cpuRead(0xa000), mapper.cpuRead(0xa000));
  assert.equal(fresh.cpuRead(0xc000), mapper.cpuRead(0xc000));
  assert.equal(fresh.ppuRead(0x0000), mapper.ppuRead(0x0000));
  assert.equal(fresh.ppuRead(0x1c00), mapper.ppuRead(0x1c00));
  assert.equal(fresh.irqLine, true);
  fresh.advanceCpuCycles(1);
  assert.equal(fresh.irqCounter, 0x123e);

  // Minimal/legacy state loads defaults safely.
  const legacy = makeMapper();
  legacy.loadState({ prgBankRegs: [1], chrBankRegs: [2] });
  assert.deepEqual(Array.from(legacy.prgBankRegs), [1, 0, 0]);
  assert.equal(legacy.irqPending, false);
  assert.equal(legacy.wramProtect, 0);
});
