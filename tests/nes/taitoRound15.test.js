import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { isMapperSupported, supportedMappers } from '../../systems/nes/Mapper.js';
import { Mapper33 } from '../../systems/nes/Mapper33.js';
import { Mapper48, TC0690_IRQ_DELAY_CYCLES } from '../../systems/nes/Mapper48.js';
import { makeInesRom } from '../helpers/fixtures.js';

function makePrg(banks = 8) {
  const prg = new Uint8Array(banks * 8192);
  for (let bank = 0; bank < banks; bank++) {
    prg[bank * 8192] = bank & 0xff;
    prg[bank * 8192 + 1] = (bank >> 8) & 0xff;
    prg[bank * 8192 + 0x1fff] = (bank + 0x80) & 0xff;
  }
  return prg;
}

function makeChr(banks = 32) {
  const chr = new Uint8Array(banks * 1024);
  for (let bank = 0; bank < banks; bank++) {
    const base = bank * 1024;
    chr[base] = bank & 0xff;
    chr[base + 1] = (bank >> 8) & 0xff;
    chr[base + 0x3ff] = (bank + 0x55) & 0xff;
  }
  return chr;
}

function make(options = {}) {
  const mapperId = options.mapper ?? 33;
  const prg = options.prg ?? makePrg(options.prgBanks ?? 8);
  const chr = options.chr ?? makeChr(options.chrBanks ?? 32);
  const cartridge = new NesCartridge(
    parseInes(
      makeInesRom({
        mapper: mapperId,
        prg,
        chr,
        mirroring: options.mirroring ?? 'vertical',
      }),
    ),
  );
  const Cls = mapperId === 48 ? Mapper48 : Mapper33;
  const mapper = new Cls(cartridge);
  return { cartridge, mapper, prg, chr };
}

function pulseA12(mapper) {
  mapper.ppuRead(0x0000); // A12 low
  mapper.ppuRead(0x1000); // A12 rising edge
}

test('Round 15 Taito mappers 33/48: registration, reset defaults and size validation', () => {
  assert.equal(isMapperSupported(33), true);
  assert.equal(isMapperSupported(48), true);
  assert.ok(supportedMappers().includes(33));
  assert.ok(supportedMappers().includes(48));

  const { mapper: m33 } = make({ mapper: 33 });
  assert.ok(m33 instanceof Mapper33);
  assert.equal(m33.name, 'Taito TC0190');
  assert.equal(m33.irqLine, false, 'mapper 33 has no IRQ');
  assert.equal(typeof m33.advanceCpuCycles, 'undefined');
  assert.equal(m33.mirroring, 'vertical');
  assert.equal(m33.cpuRead(0x8000), 0, 'reset PRG reg 0 = bank 0');
  assert.equal(m33.cpuRead(0xa000), 0, 'reset PRG reg 1 = bank 0');
  assert.equal(m33.cpuRead(0xc000), 6, 'second-last PRG bank fixed at $C000');
  assert.equal(m33.cpuRead(0xe000), 7, 'last PRG bank fixed at $E000');
  assert.equal(m33.ppuRead(0x0000), 0, 'reset CHR 2K bank 0 at $0000');
  assert.equal(m33.ppuRead(0x0400), 1);
  assert.equal(m33.ppuRead(0x0800), 0, 'reset CHR 2K bank 0 at $0800');
  assert.equal(m33.ppuRead(0x0c00), 1);
  for (let slot = 0; slot < 4; slot++) {
    assert.equal(m33.ppuRead(0x1000 + slot * 0x400), 0, `reset CHR 1K slot ${slot}`);
  }

  const { mapper: m48 } = make({ mapper: 48 });
  assert.ok(m48 instanceof Mapper48);
  assert.equal(m48.name, 'Taito TC0690');
  assert.equal(m48.irqLine, false);
  assert.equal(typeof m48.advanceCpuCycles, 'function');
  assert.equal(m48.mirroring, 'vertical');
  assert.equal(m48.cpuRead(0xc000), 6);
  assert.equal(m48.cpuRead(0xe000), 7);
  assert.equal(TC0690_IRQ_DELAY_CYCLES, 4);

  for (const id of [33, 48]) {
    const name = id === 33 ? 'Taito TC0190' : 'Taito TC0690';
    assert.throws(
      () => make({ mapper: id, prg: new Uint8Array(16384), chr: makeChr(8) }),
      new RegExp(`${name} needs PRG ROM in 8 KiB banks`),
    );
    const badPrg = parseInes(makeInesRom({ mapper: id, prg: makePrg(8), chr: makeChr(8) }));
    badPrg.prgRom = new Uint8Array(4096);
    assert.throws(() => new (id === 48 ? Mapper48 : Mapper33)(new NesCartridge(badPrg)), /PRG ROM/);
    const badChr = parseInes(makeInesRom({ mapper: id, prg: makePrg(8), chr: makeChr(8) }));
    badChr.chrRom = new Uint8Array(2048);
    badChr.chrRomSize = 2048;
    assert.throws(
      () => new (id === 48 ? Mapper48 : Mapper33)(new NesCartridge(badChr)),
      new RegExp(`${name} needs CHR ROM in 1 KiB banks`),
    );
  }
});

test('mapper 33: PRG/CHR registers, $A003 decode mask, PRG RAM and mirroring bit in $8000', () => {
  const { mapper, cartridge } = make({ mapper: 33, mirroring: 'vertical' });
  const changes = [];
  mapper.onMirroring = (value) => changes.push(value);

  mapper.cpuWrite(0x8001, 5);
  assert.equal(mapper.cpuRead(0xa000), 5, '$8001 selects PRG bank at $A000');
  assert.equal(mapper.cpuRead(0xc000), 6, 'second-last bank stays fixed');
  mapper.cpuWrite(0x8001, 0xff);
  assert.equal(mapper.prgBankRegs[1], 0x3f, 'PRG register uses six bits');
  assert.equal(mapper.cpuRead(0xa000), 0x3f % 8, 'bank values wrap over PRG size');

  // $8000: bit 6 toggles mirroring; bit 7 ignored; bits 5-0 select PRG bank.
  mapper.cpuWrite(0x8000, 0xc1);
  assert.equal(mapper.prgBankRegs[0], 1);
  assert.equal(mapper.cpuRead(0x8000), 1);
  assert.equal(mapper.mirroring, 'horizontal');
  assert.deepEqual(changes, ['horizontal']);
  mapper.cpuWrite(0xa000, 4);
  assert.equal(mapper.mirroring, 'horizontal', '$A000 is CHR only and does not change mirroring');
  mapper.cpuWrite(0xa001, 5);
  mapper.cpuWrite(0xa002, 6);
  mapper.cpuWrite(0xa003, 7);

  // A12-A2 are ignored inside $8000-$BFFF: $9000 mirrors $8000 (vertical,
  // bank 2), $A800 mirrors $A000 (CHR reg 2).
  mapper.cpuWrite(0x9000, 0x02);
  assert.equal(mapper.cpuRead(0x8000), 2);
  assert.equal(mapper.mirroring, 'vertical');
  mapper.cpuWrite(0xa802, 9);
  assert.equal(mapper.chrBankRegs[4], 9, '$A802 aliases register $A002');
  mapper.cpuWrite(0x8001, 5);
  mapper.cpuWrite(0x8000, 2);
  mapper.cpuWrite(0x8002, 3);
  mapper.cpuWrite(0x8003, 5);

  // CHR mapping: two 2 KiB windows (value in 2 KiB units) and four 1 KiB.
  assert.equal(mapper.ppuRead(0x0000), 6, '$8002=3 selects 1 KiB bank 6 at $0000');
  assert.equal(mapper.ppuRead(0x0400), 7);
  assert.equal(mapper.ppuRead(0x0800), 10, '$8003=5 selects 1 KiB bank 10 at $0800');
  assert.equal(mapper.ppuRead(0x0c00), 11);
  mapper.cpuWrite(0xa000, 4);
  assert.equal(mapper.ppuRead(0x1000), 4);
  mapper.cpuWrite(0xa001, 5);
  assert.equal(mapper.ppuRead(0x1400), 5);
  mapper.cpuWrite(0xa002, 6);
  assert.equal(mapper.ppuRead(0x1800), 6);
  mapper.cpuWrite(0xa003, 7);
  assert.equal(mapper.ppuRead(0x1c00), 7);

  // Writes outside $8000-$BFFF do not reach mapper 33 registers.
  mapper.cpuWrite(0xc000, 0x41);
  assert.equal(mapper.prgBankRegs[0], 2, '$C000 does not update PRG reg 0');
  assert.equal(mapper.mirroring, 'vertical');
  assert.deepEqual(changes, ['horizontal', 'vertical']);

  // PRG RAM at $6000-$7FFF uses the cartridge's PRG RAM.
  mapper.cpuWrite(0x6000, 0x5a);
  mapper.cpuWrite(0x7fff, 0xa5);
  assert.equal(mapper.cpuRead(0x6000), 0x5a);
  assert.equal(mapper.cpuRead(0x7fff), 0xa5);
  assert.equal(cartridge.prgRam[0], 0x5a);
});

test('mapper 33/48 CHR registers: 2 KiB MSB reaches 512 KiB, 1 KiB regs stop at 256 KiB, CHR RAM', () => {
  const chr = new Uint8Array(512 * 1024);
  for (let bank = 0; bank < 512; bank++) {
    chr[bank * 1024] = bank & 0xff;
    chr[bank * 1024 + 1] = (bank >> 8) & 0xff;
  }
  for (const id of [33, 48]) {
    const { mapper } = make({ mapper: id, chr, chrBanks: 512 });
    mapper.cpuWrite(0x8002, 0x80); // 2 KiB bank 128 = 1 KiB banks 256/257
    assert.equal(mapper.ppuRead(0x0000), 0x00, '2 KiB register bit 7 reaches bank 256');
    assert.equal(mapper.ppuRead(0x0001), 0x01);
    assert.equal(mapper.ppuRead(0x0400), 0x01, 'second half is 1 KiB bank 257');
    mapper.cpuWrite(0x8003, 0xff); // 2 KiB bank 255 = 1 KiB banks 510/511
    assert.equal(mapper.ppuRead(0x0800), 0xfe);
    assert.equal(mapper.ppuRead(0x0801), 0x01);
    assert.equal(mapper.ppuRead(0x0c00), 0xff);
    // The four 1 KiB registers are 8-bit values: maximum bank 255.
    mapper.cpuWrite(0xa000, 0xff);
    assert.equal(mapper.ppuRead(0x1000), 0xff, '1 KiB bank 255');
    assert.equal(mapper.ppuRead(0x1001), 0x00);
  }

  for (const id of [33, 48]) {
    const { mapper, cartridge } = make({ mapper: id, prg: makePrg(4), chr: new Uint8Array(0) });
    assert.equal(cartridge.hasChrRam, true);
    mapper.cpuWrite(0x8002, 1); // 2 KiB bank 1 = 1 KiB banks 2/3
    mapper.ppuWrite(0x0010, 0x5a);
    assert.equal(cartridge.chrRam[2 * 1024 + 0x10], 0x5a, 'CHR RAM write follows 2 KiB banking');
    assert.equal(mapper.ppuRead(0x0010), 0x5a);
    mapper.ppuWrite(0x0410, 0xa5);
    assert.equal(cartridge.chrRam[3 * 1024 + 0x10], 0xa5);
    assert.equal(mapper.ppuRead(0x0410), 0xa5);
    mapper.cpuWrite(0xa002, 1); // 1 KiB reg at $1800 -> bank 1
    mapper.ppuWrite(0x1805, 0x77);
    assert.equal(cartridge.chrRam[1 * 1024 + 5], 0x77);
    assert.equal(mapper.ppuRead(0x1805), 0x77);
  }
});

test('mapper 33: save/load restores banks and mirroring and resyncs the PPU callback', () => {
  const { mapper } = make({ mapper: 33, mirroring: 'vertical' });
  mapper.cpuWrite(0x8000, 0x43); // PRG bank 3, horizontal mirroring
  mapper.cpuWrite(0x8001, 2);
  mapper.cpuWrite(0x8002, 4);
  mapper.cpuWrite(0x8003, 6);
  mapper.cpuWrite(0xa000, 8);
  mapper.cpuWrite(0xa001, 9);
  mapper.cpuWrite(0xa002, 10);
  mapper.cpuWrite(0xa003, 11);
  assert.equal(mapper.mirroring, 'horizontal');
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.deepEqual(state.prgBankRegs, [3, 2]);
  assert.deepEqual(state.chrBankRegs, [4, 6, 8, 9, 10, 11]);
  assert.equal(state.mirroring, 'horizontal');

  const fresh = make({ mapper: 33, mirroring: 'vertical' }).mapper;
  const changes = [];
  fresh.onMirroring = (value) => changes.push(value);
  fresh.loadState(state);
  assert.deepEqual(changes, ['horizontal']);
  assert.equal(fresh.mirroring, 'horizontal');
  assert.equal(fresh.cpuRead(0x8000), 3);
  assert.equal(fresh.cpuRead(0xa000), 2);
  assert.equal(fresh.ppuRead(0x0000), 8);
  assert.equal(fresh.ppuRead(0x0400), 9);
  assert.equal(fresh.ppuRead(0x1000), 8);
  assert.equal(fresh.ppuRead(0x1c00), 11);
  assert.deepEqual(fresh.saveState(), state);
});

test('mapper 48: PRG/CHR banking, $E003 decode mask and mirroring register at $E000', () => {
  const { mapper } = make({ mapper: 48, mirroring: 'vertical' });
  const changes = [];
  mapper.onMirroring = (value) => changes.push(value);

  // $8000 bit 6 is part of the PRG value only masked to six bits and does NOT
  // select mirroring on mapper 48.
  mapper.cpuWrite(0x8000, 0x43);
  assert.equal(mapper.prgBankRegs[0], 3);
  assert.equal(mapper.cpuRead(0x8000), 3);
  assert.equal(mapper.mirroring, 'vertical');
  assert.deepEqual(changes, []);

  mapper.cpuWrite(0x8001, 5);
  assert.equal(mapper.cpuRead(0xa000), 5);
  assert.equal(mapper.cpuRead(0xc000), 6);
  assert.equal(mapper.cpuRead(0xe000), 7);
  assert.equal(mapper.cpuRead(0x6000), 0, 'PRG RAM starts zeroed');
  mapper.cpuWrite(0x6000, 0x3c);
  assert.equal(mapper.cpuRead(0x6000), 0x3c);

  // $E000 bit 6 selects mirroring; other bits ignored. A12 is ignored, so
  // $F000 aliases $E000, and $E002 remains an unhandled address.
  mapper.cpuWrite(0xe000, 0x40);
  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0xe002, 0x00);
  assert.equal(mapper.mirroring, 'horizontal', '$E002 is not the mirroring register');
  mapper.cpuWrite(0xf000, 0x00);
  assert.equal(mapper.mirroring, 'vertical');
  assert.deepEqual(changes, ['horizontal', 'vertical']);

  // Register decode mirrors within $8000-$FFFF via addr & $E003.
  mapper.cpuWrite(0x9000, 1); // aliases $8000
  assert.equal(mapper.cpuRead(0x8000), 1);
  mapper.cpuWrite(0xa802, 7); // aliases $A002
  assert.equal(mapper.chrBankRegs[4], 7);
  mapper.cpuWrite(0x8002, 3);
  mapper.cpuWrite(0x8003, 5);
  assert.equal(mapper.ppuRead(0x0000), 6);
  assert.equal(mapper.ppuRead(0x0400), 7);
  assert.equal(mapper.ppuRead(0x0800), 10);
  assert.equal(mapper.ppuRead(0x0c00), 11);
  mapper.cpuWrite(0xa000, 4);
  mapper.cpuWrite(0xa001, 5);
  assert.equal(mapper.ppuRead(0x1000), 4);
  assert.equal(mapper.ppuRead(0x1400), 5);
  assert.equal(mapper.ppuRead(0x1800), 7);
});

test('mapper 48 IRQ: inverted latch, reload flag, A12 edges, enable/ack and 4-cycle delay', () => {
  const { mapper } = make({ mapper: 48 });
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.irqEnabled, false);

  // Writing $06 behaves like an MMC3 reload of $F9 (XOR $FF).
  mapper.cpuWrite(0xc000, 0x06);
  assert.equal(mapper.irqLatch, 0xf9);
  mapper.cpuWrite(0xc000, 0xfc); // latch = 3
  assert.equal(mapper.irqLatch, 3);
  assert.equal(mapper.irqPending, false);
  mapper.cpuWrite(0xc001, 0);
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqReload, true);
  mapper.cpuWrite(0xc002, 0);
  assert.equal(mapper.irqEnabled, true);

  // Rising A12 edges: first reloads the latch, then decrements 3 -> 2 -> 1 -> 0.
  pulseA12(mapper);
  assert.equal(mapper.irqCounter, 3);
  assert.equal(mapper.irqReload, false);
  assert.equal(mapper.irqLine, false);

  // A high level held across reads does not clock again.
  mapper.ppuRead(0x1fff);
  mapper.ppuRead(0x1000);
  assert.equal(mapper.irqCounter, 3, 'no clock without a fresh A12 rising edge');

  pulseA12(mapper);
  assert.equal(mapper.irqCounter, 2);
  pulseA12(mapper);
  assert.equal(mapper.irqCounter, 1);
  pulseA12(mapper);
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqDelay, TC0690_IRQ_DELAY_CYCLES);
  assert.equal(mapper.irqLine, false, 'IRQ is delayed after the counter reaches zero');
  mapper.advanceCpuCycles(3);
  assert.equal(mapper.irqDelay, 1);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqDelay, 0);
  assert.equal(mapper.irqPending, true);
  assert.equal(mapper.irqLine, true);
  mapper.advanceCpuCycles(10);
  assert.equal(mapper.irqLine, true, 'IRQ stays asserted until acknowledged');

  // $C000 also acknowledges, like C001 and C003 on TC0690 boards.
  mapper.cpuWrite(0xc000, 0xfc);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.irqPending, false);

  // Reload/acknowledge via $C001 clears the counter and arms reload.
  mapper.cpuWrite(0xc001, 0);
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqReload, true);
  assert.equal(mapper.irqLine, false);

  // Disabling via $C003 clears pending/delay and suppresses further IRQs.
  mapper.cpuWrite(0xc003, 0);
  assert.equal(mapper.irqEnabled, false);
  mapper.cpuWrite(0xc001, 0);
  pulseA12(mapper); // reload to 3
  pulseA12(mapper); // 2
  pulseA12(mapper); // 1
  pulseA12(mapper); // 0, disabled -> no pending, no delay
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqDelay, 0);
  assert.equal(mapper.irqLine, false);

  // Re-enable without reload: next edge reloads latch, then decrement to zero
  // schedules the delayed IRQ again; $C000 ack while delay is running cancels.
  mapper.cpuWrite(0xc002, 0);
  pulseA12(mapper);
  assert.equal(mapper.irqCounter, 3);
  pulseA12(mapper);
  pulseA12(mapper);
  pulseA12(mapper);
  assert.equal(mapper.irqDelay, TC0690_IRQ_DELAY_CYCLES);
  mapper.cpuWrite(0xc000, 0xfc);
  assert.equal(mapper.irqDelay, 0);
  assert.equal(mapper.irqLine, false);
});

test('mapper 48: address decode aliases for IRQ registers and save/load of full state', () => {
  const { mapper } = make({ mapper: 48, mirroring: 'vertical' });
  // $D000/$D001 alias $C000/$C001 (A12 ignored by the $E003 mask).
  mapper.cpuWrite(0xd000, 0xfd); // latch 2
  assert.equal(mapper.irqLatch, 2);
  mapper.cpuWrite(0xd001, 0);
  assert.equal(mapper.irqReload, true);
  mapper.cpuWrite(0xc002, 0);
  pulseA12(mapper); // 2
  pulseA12(mapper); // 1
  pulseA12(mapper); // 0 -> delay pending
  assert.equal(mapper.irqDelay, TC0690_IRQ_DELAY_CYCLES);

  mapper.cpuWrite(0xc000, 0xfc);
  mapper.cpuWrite(0x8000, 4);
  mapper.cpuWrite(0x8001, 2);
  mapper.cpuWrite(0x8002, 3);
  mapper.cpuWrite(0x8003, 5);
  mapper.cpuWrite(0xa000, 8);
  mapper.cpuWrite(0xa001, 9);
  mapper.cpuWrite(0xa002, 10);
  mapper.cpuWrite(0xa003, 11);
  mapper.cpuWrite(0xe000, 0x40);
  mapper.cpuWrite(0xc001, 0);
  mapper.cpuWrite(0xc002, 0);
  pulseA12(mapper); // counter = 3
  pulseA12(mapper); // 2
  pulseA12(mapper); // 1
  pulseA12(mapper); // 0 -> delay 4
  mapper.advanceCpuCycles(2); // delay 2
  mapper.cpuWrite(0x6000, 0x77);

  assert.equal(mapper.irqDelay, 2);
  assert.equal(mapper.mirroring, 'horizontal');
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.deepEqual(state.prgBankRegs, [4, 2]);
  assert.deepEqual(state.chrBankRegs, [3, 5, 8, 9, 10, 11]);
  assert.equal(state.mirroring, 'horizontal');
  assert.equal(state.irqLatch, 3);
  assert.equal(state.irqCounter, 0);
  assert.equal(state.irqEnabled, true);
  assert.equal(state.irqDelay, 2);

  const cartridgeState = JSON.parse(JSON.stringify(mapper.cartridge.saveState()));
  const { mapper: fresh } = make({ mapper: 48, mirroring: 'vertical' });
  const changes = [];
  fresh.onMirroring = (value) => changes.push(value);
  fresh.cartridge.loadState(cartridgeState);
  fresh.loadState(state);
  assert.deepEqual(changes, ['horizontal']);
  assert.equal(fresh.mirroring, 'horizontal');
  assert.equal(fresh.cpuRead(0x8000), 4);
  assert.equal(fresh.cpuRead(0xa000), 2);
  assert.equal(fresh.cpuRead(0x6000), 0x77, 'PRG RAM restores through cartridge state');
  assert.equal(fresh.irqLine, false);
  fresh.advanceCpuCycles(1);
  assert.equal(fresh.irqDelay, 1);
  assert.equal(fresh.irqLine, false);
  fresh.advanceCpuCycles(1);
  assert.equal(fresh.irqLine, true, 'remaining IRQ delay survives save/load');
  assert.deepEqual(fresh.saveState(), { ...state, irqPending: true, irqDelay: 0 });
  // CHR reads after the IRQ check must not be confused with state restoration;
  // the first A12 rising edge reloads the latch now that the counter is 0.
  assert.equal(fresh.ppuRead(0x0000), 6);
  assert.equal(fresh.ppuRead(0x0400), 7);
  assert.equal(fresh.ppuRead(0x1000), 8);
  assert.equal(fresh.ppuRead(0x1c00), 11);
  assert.equal(fresh.irqCounter, 3, 'A12 reads clock the IRQ counter');
});
