import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Mapper5 } from '../../systems/nes/Mapper5.js';
import { DUTY_TABLE, LENGTH_TABLE, mixChannels } from '../../systems/nes/Apu.js';
import { Nes } from '../../systems/nes/index.js';
import { makeInesRom } from '../helpers/fixtures.js';

function makeMmc5(options = {}) {
  const prg = new Uint8Array(options.prgSize ?? 0x10000);
  for (let i = 0; i < prg.length; i++) prg[i] = (Math.floor(i / 0x2000) * 16 + (i & 0x0f)) & 0xff;
  const chr = new Uint8Array(0x4000);
  for (let i = 0; i < chr.length; i++) chr[i] = (Math.floor(i / 0x400) * 16 + (i & 0x0f)) & 0xff;
  const rom = makeInesRom({
    mapper: 5,
    nes2: true,
    submapper: options.submapper ?? 0,
    prgRamShift: 10,
    prg,
    chr,
  });
  const cartridge = new NesCartridge(parseInes(rom));
  const mapper = new Mapper5(cartridge);
  return { cartridge, mapper, prg, chr, rom };
}

function withOpenBus(mapper, initial = 0) {
  let value = initial;
  mapper.openBus = () => value;
  return {
    set(v) {
      value = v & 0xff;
    },
  };
}

// --- MMC5 pulse channels ---------------------------------------------------

test('Round 9 MMC5 pulses: duty, constant volume, phase reset, period timer and $5015 length status', () => {
  const { mapper, cartridge } = makeMmc5();
  assert.equal(mapper.cpuRead(0x5015), 0);
  assert.equal(mapper.audioMix.pulse1, 0);
  assert.equal(mapper.audioMix.pulse2, 0);

  mapper.cpuWrite(0x5015, 0x03);
  assert.equal(mapper.cpuRead(0x5015), 0, 'enabling without loading a length gives status 0');
  mapper.cpuWrite(0x5000, 0x5f); // duty 1, length halt, constant volume 15
  mapper.cpuWrite(0x5001, 0xff); // ignored: no sweep unit
  mapper.cpuWrite(0x5002, 0x04); // period low
  mapper.cpuWrite(0x5003, 0x08); // period high 0, length index 1 -> 254
  assert.equal(mapper.pulse1.period, 0x0004);
  assert.equal(mapper.pulse1.length, LENGTH_TABLE[1]);
  assert.equal(mapper.cpuRead(0x5015), 0x01);
  assert.equal(mapper.pulse1.output, 0, 'duty index 0 of duty 1 is low');
  mapper.advanceCpuCycles((0x0004 + 1) * 2);
  assert.equal(mapper.pulse1.dutyIndex, 1);
  assert.equal(mapper.pulse1.output, 15, 'constant volume 15');
  assert.equal(mapper.audioMix.pulse1, 15);

  // Second pulse is independent and gets its own length/status bit.
  mapper.cpuWrite(0x5004, 0x30); // duty 0, constant volume 0
  mapper.cpuWrite(0x5004, 0x94); // duty 2, constant volume 4 (no halt)
  mapper.cpuWrite(0x5006, 0x00);
  mapper.cpuWrite(0x5007, 0x08); // period high 0, length index 1 -> 254
  assert.equal(mapper.cpuRead(0x5015), 0x03);
  mapper.advanceCpuCycles((0 + 1) * 2);
  assert.equal(mapper.pulse2.dutyIndex, 1);
  assert.equal(mapper.pulse2.output, DUTY_TABLE[2][1] ? 4 : 0);
  mapper.advanceCpuCycles(0);
  assert.equal(mapper.audioMix.pulse2, mapper.pulse2.output);

  // Phase resets to index 0 on $5003, while the period keeps running.
  mapper.cpuWrite(0x5003, 0x08);
  assert.equal(mapper.pulse1.dutyIndex, 0);
  assert.equal(mapper.pulse1.output, 0);

  // $5003 with the channel disabled does not load length.
  mapper.cpuWrite(0x5015, 0x02);
  mapper.cpuWrite(0x5003, 0x08);
  assert.equal(mapper.pulse1.length, 0);
  assert.equal(mapper.cpuRead(0x5015), 0x02, 'disabling pulse 1 cleared its length');

  // Length and envelope share the M2/7424 clock.
  mapper.cpuWrite(0x5015, 0x03);
  mapper.cpuWrite(0x5003, 0x18); // length index 3 -> 2
  mapper.cpuWrite(0x5007, 0x18);
  assert.equal(mapper.pulse1.length, LENGTH_TABLE[3]);
  mapper.advanceCpuCycles(7424);
  assert.equal(mapper.pulse1.length, LENGTH_TABLE[3] - 1);
  assert.equal(mapper.pulse2.length, LENGTH_TABLE[3] - 1);
  mapper.advanceCpuCycles(7424);
  assert.equal(mapper.pulse1.length, 0);
  assert.equal(mapper.cpuRead(0x5015), 0x00, 'expired lengths clear the status bits');
  assert.equal(mapper.pulse1.output, 0);
  assert.equal(mapper.pulse2.output, 0);

  // Save state keeps the pulse generators.
  mapper.cpuWrite(0x5015, 0x01);
  mapper.cpuWrite(0x5000, 0x3f);
  mapper.cpuWrite(0x5002, 0x10);
  mapper.cpuWrite(0x5003, 0x08);
  mapper.advanceCpuCycles(17);
  const snapshot = mapper.saveState();
  const fresh = new Mapper5(cartridge);
  fresh.loadState(snapshot);
  assert.equal(fresh.cpuRead(0x5015), 0x01);
  assert.equal(fresh.pulse1.period, 0x0010);
  assert.equal(fresh.pulse1.dutyIndex, mapper.pulse1.dutyIndex);
  assert.equal(fresh.audioMix.pulse1, mapper.audioMix.pulse1);
  assert.deepEqual(fresh.audioMix, mapper.audioMix);
});

test('Round 9 MMC5 pulses: non-constant envelope, loop/halt, and mixer insertion', () => {
  const { mapper } = makeMmc5();
  mapper.cpuWrite(0x5015, 0x01);
  mapper.cpuWrite(0x5000, 0x20 | 0x30); // halt, constant volume 0? bit4 set => constant
  mapper.cpuWrite(0x5000, 0x20 | 0x03); // halt, envelope volume 3, not constant, no loop
  mapper.cpuWrite(0x5002, 0x00);
  mapper.cpuWrite(0x5003, 0x08);
  assert.equal(mapper.pulse1.length, LENGTH_TABLE[1]);
  mapper.advanceCpuCycles(7424);
  assert.equal(mapper.pulse1.envelope.decay, 15, 'start flag loads decay 15 on the first clock');
  assert.equal(mapper.pulse1.length, LENGTH_TABLE[1], 'halt bit keeps the length counter');
  mapper.advanceCpuCycles(4 * 7424);
  assert.equal(mapper.pulse1.envelope.decay, 14, 'envelope decays after volume+1 clocks');
  assert.equal(mapper.pulse1.length, LENGTH_TABLE[1]);
  assert.equal(mapper.cpuRead(0x5015), 0x01);

  // Disabling clears the counter; clearing halt lets it count down to silence.
  mapper.cpuWrite(0x5015, 0x01);
  mapper.cpuWrite(0x5000, 0x03); // halt off, volume 3
  mapper.cpuWrite(0x5003, 0x18); // length 2
  mapper.advanceCpuCycles(2 * 7424);
  assert.equal(mapper.pulse1.length, 0);
  assert.equal(mapper.cpuRead(0x5015), 0);

  // Constant volume: the MMC5 pulse joins the APU pulse mixer term.
  mapper.cpuWrite(0x5015, 0x01);
  mapper.cpuWrite(0x5000, 0x1f); // duty 0, constant volume 15
  mapper.cpuWrite(0x5002, 0x00);
  mapper.cpuWrite(0x5003, 0x08);
  mapper.advanceCpuCycles(2); // period 0 -> 2 cycles per duty step, index 1 high
  assert.equal(mapper.audioMix.pulse1, 15);

  const zero = mixChannels(0, 0, 0, 0, 0, 0, 0, 0);
  const withMmc5 = mixChannels(0, 0, 0, 0, 0, 0, 15, 0);
  assert.equal(zero, 0);
  assert.ok(withMmc5 < zero, 'MMC5 pulse polarity is inverted');
  assert.equal(mixChannels(0, 0, 0, 0, 0, 0, 15, 0), withMmc5);
  assert.equal(mixChannels(0, 0, 0, 0, 0, 0, 0, 15), withMmc5, 'both MMC5 pulses use the same curve and weight');
  assert.ok(mixChannels(0, 0, 0, 0, 0, 0, 15, 15) < withMmc5, 'two MMC5 pulses are more negative');
  // Legacy 5/6 argument mixer calls stay unchanged.
  assert.equal(mixChannels(10, 20, 30, 40, 50, 60), mixChannels(10, 20, 30, 40, 50, 60, 0, 0));

  // Nes wires audioMix into Apu.externalAudio and mapper.advanceCpuCycles into timing.
  const sys = new Nes(new NesCartridge(parseInes(makeMmc5({ submapper: 1 }).rom)));
  sys.reset();
  sys.bus.write8(0x5015, 0x01);
  sys.bus.write8(0x5000, 0x1f);
  sys.bus.write8(0x5002, 0x00);
  sys.bus.write8(0x5003, 0x08);
  sys.advanceTiming(2);
  assert.equal(sys.mapper.audioMix.pulse1, 15);
  assert.equal(sys.apu.externalAudio().pulse1, 15);
  assert.equal(sys.apu.mix(), mixChannels(0, 0, sys.apu.triangle.output, 0, 0, sys.mapper.audioMix.pcm, 15, 0));
});

// --- MMC5A registers -------------------------------------------------------

test('Round 9 MMC5A: $5207/$5208 ports, $5800-$5BFF open bus and non-MMC5A isolation', () => {
  const plain = makeMmc5({ submapper: 0 }).mapper;
  const plainBus = withOpenBus(plain, 0x5c);
  plain.cpuWrite(0x5207, 0x00);
  plain.cpuWrite(0x5208, 0xc0);
  plain.cpuWrite(0x5209, 0x01);
  plain.cpuWrite(0x520a, 0x01);
  assert.equal(plain.cpuRead(0x5207), 0x5c);
  assert.equal(plain.cpuRead(0x5208), 0x5c, 'non-MMC5A $5208 reads open bus');
  assert.equal(plain.cpuRead(0x5209), 0x5c, 'non-MMC5A $5209 reads open bus');
  assert.equal(plain.cpuRead(0x520a), 0x5c);
  assert.equal(plain.cpuRead(0x5800), 0x5c);
  assert.equal(plain.cpuRead(0x5bff), 0x5c);
  plain.cpuWrite(0x5800, 0xaa);
  assert.equal(plain.cpuRead(0x5800), 0x5c, '$5800 has no built-in storage');
  plain.advanceCpuCycles(0x10000);
  assert.equal(plain.irqLine, false, 'no timer IRQ on plain MMC5');
  assert.equal(plain.cpuRead(0x5010) & 0x01, 0, 'plain MMC5 reports letterless revision');

  const { mapper } = makeMmc5({ submapper: 1 });
  const bus = withOpenBus(mapper, 0x00);
  assert.equal(mapper.cpuRead(0x5010) & 0x01, 1, 'MMC5A revision bit');
  assert.equal(mapper.mmc5aPortControl, 0xc0, '$5207 reset value 11xx xx00');
  assert.equal(mapper.mmc5aPortData, 0);
  // Reset: both pins inputs, external inputs read 0, lower bits are open bus.
  bus.set(0x2a);
  assert.equal(mapper.cpuRead(0x5208), 0x2a);
  assert.equal(mapper.cpuRead(0x5207), 0x2a, '$5207 is write-only -> open bus');

  // Outputs: $5208 bit7 = SL3, bit6 = CL3.
  mapper.cpuWrite(0x5207, 0x00); // both outputs
  mapper.cpuWrite(0x5208, 0x80);
  assert.equal(mapper.cpuRead(0x5208), 0x80 | (0x2a & 0x3f));
  mapper.cpuWrite(0x5208, 0x40);
  assert.equal(mapper.cpuRead(0x5208), 0x40 | (0x2a & 0x3f));
  mapper.cpuWrite(0x5208, 0xc0);
  bus.set(0x15);
  assert.equal(mapper.cpuRead(0x5208), 0xc0 | (0x15 & 0x3f));
  // Direction bits: bit7 SL3 input, bit6 CL3 input.
  mapper.cpuWrite(0x5207, 0x80); // SL3 input, CL3 output (data bit6 = 1)
  assert.equal(mapper.cpuRead(0x5208), 0x40 | (0x15 & 0x3f));
  mapper.cpuWrite(0x5207, 0x40); // SL3 output (data bit7 = 1), CL3 input
  assert.equal(mapper.cpuRead(0x5208), 0x80 | (0x15 & 0x3f));

  // Function bits: pin normally driven high, open-bus lower bits preserved.
  mapper.cpuWrite(0x5207, 0xc3);
  assert.equal(mapper.cpuRead(0x5208), 0xc0 | (0x15 & 0x3f));
  bus.set(0x00);
  assert.equal(mapper.cpuRead(0x5208), 0xc0);

  // $5207 masks unused bits; $5208 only stores bits 7-6.
  mapper.cpuWrite(0x5207, 0xff);
  assert.equal(mapper.mmc5aPortControl, 0xc3);
  mapper.cpuWrite(0x5208, 0xff);
  assert.equal(mapper.mmc5aPortData, 0xc0);

  // Peripheral range: reads return open bus, writes have no built-in memory.
  bus.set(0x6d);
  assert.equal(mapper.cpuRead(0x5800), 0x6d);
  assert.equal(mapper.cpuRead(0x5900), 0x6d);
  assert.equal(mapper.cpuRead(0x5bff), 0x6d);
  mapper.exram.fill(0);
  mapper.cpuWrite(0x5800, 0x99);
  assert.equal(mapper.exram[0], 0);
  assert.equal(mapper.cpuRead(0x5800), 0x6d);
});

test('Round 9 MMC5A: 16-bit $5209/$520A timer IRQ is independent from $5204 and acknowledged by read', () => {
  const { mapper } = makeMmc5({ submapper: 1 });
  const bus = withOpenBus(mapper, 0x00);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.cpuRead(0x5209), 0x00);

  // Only writing $520A does not start the timer.
  mapper.cpuWrite(0x520a, 0x02);
  mapper.advanceCpuCycles(0x10000);
  assert.equal(mapper.mmc5aTimerRunning, false);
  assert.equal(mapper.mmc5aTimerIrqFlag, false);

  // Writing $5209 with a non-zero 16-bit value starts it.
  mapper.cpuWrite(0x5209, 0x02);
  assert.equal(mapper.mmc5aTimerValue, 0x0202);
  assert.equal(mapper.mmc5aTimerRunning, true);
  bus.set(0x33);
  assert.equal(mapper.cpuRead(0x5209), 0x00 | (0x33 & 0x7f), 'running timer reports flag 0, lower bits open bus');
  assert.equal(mapper.cpuRead(0x5209), 0x33, 'reading while running does not expose an IRQ flag');
  mapper.advanceCpuCycles(0x201);
  assert.equal(mapper.mmc5aTimerValue, 1);
  assert.equal(mapper.mmc5aTimerRunning, true);
  assert.equal(mapper.mmc5aTimerIrqFlag, false);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.mmc5aTimerValue, 0);
  assert.equal(mapper.mmc5aTimerRunning, false);
  assert.equal(mapper.mmc5aTimerIrqFlag, true);
  assert.equal(mapper.irqLine, true);
  mapper.advanceCpuCycles(1000);
  assert.equal(mapper.irqLine, true, 'flag stays latched until $5209 is read');

  // $5204 is unrelated: disabling or reading it neither reports nor clears it.
  mapper.cpuWrite(0x5204, 0x00);
  assert.equal((mapper.cpuRead(0x5204) & 0x80), 0);
  assert.equal(mapper.irqLine, true);
  bus.set(0x00);
  assert.equal(mapper.cpuRead(0x5209), 0x80);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.cpuRead(0x5209), 0x00);

  // Writing $5209 = $00 with high byte zero does not start.
  mapper.cpuWrite(0x520a, 0x00);
  mapper.cpuWrite(0x5209, 0x00);
  assert.equal(mapper.mmc5aTimerRunning, false);
  mapper.advanceCpuCycles(10);
  assert.equal(mapper.mmc5aTimerIrqFlag, false);

  // While running, $520A overwrites the high byte; a later $5209 write can
  // reload the low byte and restart from the new 16-bit value.
  mapper.cpuWrite(0x520a, 0x01);
  mapper.cpuWrite(0x5209, 0x00); // starts 0x0100
  mapper.advanceCpuCycles(0x80);
  assert.equal(mapper.mmc5aTimerValue, 0x0080);
  mapper.cpuWrite(0x520a, 0x02);
  assert.equal(mapper.mmc5aTimerValue, 0x0280, 'high-byte write preserves the running low byte');
  mapper.advanceCpuCycles(0x27f);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqLine, true);

  // Reset clears running timer, IRQ flag and port registers.
  mapper.reset();
  assert.equal(mapper.mmc5aTimerRunning, false);
  assert.equal(mapper.mmc5aTimerValue, 0);
  assert.equal(mapper.mmc5aTimerIrqFlag, false);
  assert.equal(mapper.mmc5aPortControl, 0xc0);
  assert.equal(mapper.mmc5aPortData, 0);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.mult1, 0xff);
  assert.equal(mapper.mult2, 0xff);
  assert.equal(mapper.cpuRead(0x5205), 0x01, 'MMC5A multiplier power-on product $FE01');
  assert.equal(mapper.cpuRead(0x5206), 0xfe);

  // Save/load keeps the timer and port state.
  mapper.cpuWrite(0x5207, 0x00);
  mapper.cpuWrite(0x5208, 0x40);
  mapper.cpuWrite(0x520a, 0x00);
  mapper.cpuWrite(0x5209, 0x05);
  mapper.advanceCpuCycles(2);
  const snapshot = mapper.saveState();
  const fresh = makeMmc5({ submapper: 1 }).mapper;
  fresh.loadState(snapshot);
  assert.equal(fresh.mmc5aPortControl, 0x00);
  assert.equal(fresh.mmc5aPortData, 0x40);
  assert.equal(fresh.mmc5aTimerRunning, true);
  assert.equal(fresh.mmc5aTimerValue, 3);
  fresh.advanceCpuCycles(2);
  assert.equal(fresh.irqLine, false);
  fresh.advanceCpuCycles(1);
  assert.equal(fresh.irqLine, true);
});

// --- Open bus ---------------------------------------------------------------

test('Round 9 open bus: MemoryBus tracks last byte and MMC5 unmapped/missing areas return it', () => {
  const { mapper, cartridge } = makeMmc5({ submapper: 1 });
  const sys = new Nes(cartridge);
  sys.reset();
  // CPU reset reads the reset vector through the bus, so the latch is valid.
  assert.equal(typeof sys.bus.openBusValue, 'number');

  // MemoryBus tracks reads and writes, and unmapped regions return the latch.
  sys.bus.write8(0x0000, 0x6b);
  assert.equal(sys.bus.openBusValue, 0x6b);
  sys.bus.write8(0x0001, 0x00);
  assert.equal(sys.bus.openBusValue, 0x00);
  assert.equal(sys.bus.read8(0x0000), 0x6b, 'RAM read returns the stored byte');
  assert.equal(sys.bus.openBusValue, 0x6b, 'RAM read changes the latch to the value read');
  assert.equal(sys.bus.read8(0x0001), 0x00);
  assert.equal(sys.bus.openBusValue, 0x00, 'next read updates the latch again');

  // Setting the latch via a plain RAM write and reading MMC5 open-bus ranges.
  sys.bus.write8(0x0100, 0x6b);
  assert.equal(sys.bus.read8(0x5800), 0x6b);
  assert.equal(sys.bus.read8(0x5bff), 0x6b);
  assert.equal(sys.bus.read8(0x5008), 0x6b, 'unused $50xx register range returns open bus');
  assert.equal(sys.bus.read8(0x5207), 0x6b, 'write-only $5207 returns open bus');
  assert.equal(sys.bus.read8(0x520a), 0x6b, 'write-only $520A returns open bus');
  assert.equal(sys.bus.read8(0x5208), 0x2b, 'pin inputs 0, lower bits open bus');
  assert.equal(sys.bus.read8(0x5015), 0x00, '$5015 uses only its two status bits');

  // A write updates the latch even when the target is a write-only register.
  sys.bus.write8(0x5208, 0x80);
  assert.equal(sys.bus.openBusValue, 0x80);
  assert.equal(sys.bus.read8(0x5207), 0x80);
  assert.equal(sys.bus.read8(0x5801), 0x80);

  // ExRAM mode 0/1 reads open bus; mode 2/3 read the actual ExRAM.
  sys.mapper.cpuWrite(0x5104, 2);
  sys.mapper.cpuWrite(0x5c00, 0x77);
  assert.equal(sys.bus.read8(0x5c00), 0x77);
  sys.mapper.cpuWrite(0x5104, 3);
  assert.equal(sys.bus.read8(0x5c00), 0x77);
  sys.bus.write8(0x0000, 0x42);
  sys.mapper.cpuWrite(0x5104, 0);
  sys.mapper.cpuWrite(0x5c00, 0x99); // no PPU rendering -> hardware writes 0
  assert.equal(sys.bus.read8(0x5c00), 0x42, 'mode 0 read returns open bus');
  assert.equal(sys.mapper.exram[0], 0x00, 'mode 0 write stores 0 while not rendering (MAME/Mesen)');
  sys.mapper.cpuWrite(0x5104, 1);
  assert.equal(sys.bus.read8(0x5c00), 0x42, 'mode 1 read returns open bus');

  // Missing PRG-RAM also falls back to open bus instead of 0.
  cartridge.prgRam = new Uint8Array(0);
  sys.bus.write8(0x0000, 0x23);
  assert.equal(sys.bus.read8(0x6000), 0x23);

  // Nes save state carries the bus latch.
  sys.bus.openBusValue = 0x5e;
  const state = sys.serializeState();
  sys.bus.openBusValue = 0;
  sys.deserializeState(state);
  assert.equal(sys.bus.openBusValue, 0x5e);
});

test('Round 9 open bus: default CPU open-bus behavior of the shared MemoryBus', () => {
  const { cartridge } = makeMmc5({ submapper: 1 });
  const sys = new Nes(cartridge);
  sys.reset();
  sys.bus.write8(0x0200, 0x9a);
  assert.equal(sys.bus.openBusValue, 0x9a);
  const read = sys.bus.read8(0x4018); // no device at $4018-$401F -> open bus
  assert.equal(read, 0x9a, 'Nes returns the open-bus latch for $4018-$401F');
  assert.equal(sys.bus.openBusValue, 0x9a, 'open-bus read keeps the same latch value');
});
