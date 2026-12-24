import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Apu,
  DMC_RATE_TABLE,
  DmcChannel,
  FRAME_SEQUENCER_4_STEP,
  FRAME_SEQUENCER_4_STEP_PERIOD,
  FRAME_SEQUENCER_5_STEP,
  FRAME_SEQUENCER_5_STEP_PERIOD,
  SweepUnit,
  mixChannels,
} from '../../systems/nes/Apu.js';

/** Step one CPU cycle at a time so event callbacks see their exact cycle. */
function stepCycles(apu, totalCycles) {
  for (let i = 0; i < totalCycles; i++) apu.step(1);
}

function recordFrameEvents(apu, totalCycles) {
  const events = [];
  const quarter = apu.clockQuarterFrame.bind(apu);
  const half = apu.clockHalfFrame.bind(apu);
  apu.clockQuarterFrame = () => {
    events.push({ type: 'Q', cycle: apu.clock.cycles });
    quarter();
  };
  apu.clockHalfFrame = () => {
    events.push({ type: 'H', cycle: apu.clock.cycles });
    half();
  };
  stepCycles(apu, totalCycles);
  return events;
}

test('DMC rate table matches NTSC hardware values', () => {
  assert.deepEqual(DMC_RATE_TABLE, [428, 380, 340, 320, 286, 254, 226, 214, 190, 160, 142, 128, 106, 84, 72, 54]);
});

test('frame sequencer: exact 4-step event schedule and period', () => {
  const apu = new Apu();
  const events = recordFrameEvents(apu, 60000);
  const first = events.filter((e) => e.cycle < FRAME_SEQUENCER_4_STEP_PERIOD);
  assert.deepEqual(
    first,
    [
      { type: 'Q', cycle: 7457 },
      { type: 'Q', cycle: 14913 },
      { type: 'H', cycle: 14913 },
      { type: 'Q', cycle: 22371 },
      { type: 'Q', cycle: 29829 },
      { type: 'H', cycle: 29829 },
    ],
    'mode 0 fires quarter at 7457/14913/22371/29829 and half at 14913/29829',
  );
  assert.deepEqual([...FRAME_SEQUENCER_4_STEP], [7457, 14913, 22371, 29829]);
  // Second frame begins at 29830: events repeat at +29830.
  const second = events.filter((e) => e.cycle >= FRAME_SEQUENCER_4_STEP_PERIOD && e.cycle < 2 * FRAME_SEQUENCER_4_STEP_PERIOD);
  assert.deepEqual(
    second.map((e) => [e.type, e.cycle - FRAME_SEQUENCER_4_STEP_PERIOD]),
    [
      ['Q', 7457],
      ['Q', 14913],
      ['H', 14913],
      ['Q', 22371],
      ['Q', 29829],
      ['H', 29829],
    ],
  );
});

test('frame sequencer: 5-step reset delay, exact period and no IRQ', () => {
  const apu = new Apu();
  apu.readStatus(); // clear anything
  const events = [];
  const quarter = apu.clockQuarterFrame.bind(apu);
  const half = apu.clockHalfFrame.bind(apu);
  apu.clockQuarterFrame = () => {
    events.push({ type: 'Q', cycle: apu.clock.cycles });
    quarter();
  };
  apu.clockHalfFrame = () => {
    events.push({ type: 'H', cycle: apu.clock.cycles });
    half();
  };
  apu.writeReg(0x4017, 0x80);
  assert.deepEqual(events, [], 'reset is delayed, no immediate clock');
  apu.step(2);
  assert.deepEqual(events, [], 'still pending after 2 cycles');
  apu.step(1); // even write cycle -> reset after 3 CPU cycles
  assert.deepEqual(events.splice(0), [
    { type: 'Q', cycle: 3 },
    { type: 'H', cycle: 3 },
  ]);
  stepCycles(apu, 60000);
  assert.deepEqual([...FRAME_SEQUENCER_5_STEP], [7457, 14913, 22371, 37281]);
  const firstCycle = events.filter((e) => e.cycle < 3 + FRAME_SEQUENCER_5_STEP_PERIOD);
  assert.deepEqual(
    firstCycle,
    [
      { type: 'Q', cycle: 7459 },
      { type: 'Q', cycle: 14915 },
      { type: 'H', cycle: 14915 },
      { type: 'Q', cycle: 22373 },
      { type: 'Q', cycle: 37283 },
      { type: 'H', cycle: 37283 },
    ],
    'mode 1 skips the 29829 slot and repeats Q+H at 37283',
  );
  const second = events.filter((e) => e.cycle >= 3 + FRAME_SEQUENCER_5_STEP_PERIOD);
  assert.deepEqual(
    second[0],
    { type: 'Q', cycle: 3 + FRAME_SEQUENCER_5_STEP_PERIOD + 7456 },
    'next sequence starts one 37282-cycle period after the reset',
  );
  assert.equal(apu.frameIrq, false);
  assert.equal(apu.irqLine, false);
});

test('frame IRQ flag spans 29828-29830 on power-on; $4015 read and inhibit clear it', () => {
  const apu = new Apu();
  apu.step(29827);
  assert.equal(apu.frameIrq, false);
  assert.equal(apu.irqLine, false);
  apu.step(1); // 29828: pre-assert
  assert.equal(apu.frameIrq, true);
  assert.equal(apu.irqLine, true);
  apu.step(1); // 29829: step 4 (Q/H)
  assert.equal(apu.frameIrq, true);
  apu.step(1); // 29830: post-assert
  assert.equal(apu.frameIrq, true);
  apu.step(1); // 29831: window ends, flag remains latched
  assert.equal(apu.frameIrq, true);
  assert.equal(apu.readStatus() & 0x40, 0x40);
  assert.equal(apu.frameIrq, false);
  assert.equal(apu.irqLine, false);

  // $4015 read during the window clears it; the next window cycle re-asserts.
  const reread = new Apu();
  reread.step(29828);
  assert.equal(reread.frameIrq, true);
  assert.equal(reread.readStatus() & 0x40, 0x40);
  assert.equal(reread.frameIrq, false);
  reread.step(1); // 29829 step 4 sets it again
  assert.equal(reread.frameIrq, true);
  reread.readStatus();
  reread.step(1); // 29830 post sets it again
  assert.equal(reread.frameIrq, true);

  // With interrupt inhibit ($4017 bit 6) the readable flag still appears on
  // the pre and step-4 cycles, then the post cycle clears it.
  const inhibited = new Apu();
  inhibited.writeReg(0x4017, 0x40); // write at cycle 0 even -> reset at 3
  inhibited.step(29829); // step to 29829 (still before window at 29830)
  assert.equal(inhibited.frameIrq, false);
  inhibited.step(1); // 29830 pre-assert readable, IRQ line stays low
  assert.equal(inhibited.frameIrq, true);
  assert.equal(inhibited.irqLine, false);
  inhibited.step(1); // 29831 step 4: flag readable, IRQ inhibited
  assert.equal(inhibited.frameIrq, true);
  assert.equal(inhibited.irqLine, false);
  inhibited.step(1); // 29832 post cycle clears it because inhibit is set
  assert.equal(inhibited.frameIrq, false);
  assert.equal(inhibited.irqLine, false);
  inhibited.step(29830);
  assert.equal(inhibited.frameIrq, false);
});

test('SweepUnit: target calculation, channel 1/2 negate, overflow muting and divider reload', () => {
  const sweep1 = new SweepUnit(true);
  sweep1.write(0x81); // enabled, period 0, add, shift 1
  assert.equal(sweep1.enabled, true);
  assert.equal(sweep1.period, 0);
  assert.equal(sweep1.shift, 1);
  assert.equal(sweep1.reload, true);
  assert.equal(sweep1.target(0x100), 0x180);
  assert.equal(sweep1.target(0x400), 0x600);
  assert.equal(sweep1.isMuting(0x400), false, 'target $600 does not overflow');
  assert.equal(sweep1.isMuting(0x600), true, 'target $900 > $7FF mutes');
  assert.equal(sweep1.isMuting(7), true, 'period < 8 mutes');
  assert.equal(sweep1.isMuting(8), false);
  // First half-frame: reload flag set → counter reloaded from period and
  // cleared; divider was 0 so the update still happens in the same clock.
  assert.equal(sweep1.clock(0x100), 0x180);
  assert.equal(sweep1.divider, 0);
  assert.equal(sweep1.reload, false);

  // A sweep write marks reload; the following half-frame reloads the divider
  // and does not decrement in the same step.
  sweep1.write(0xf1); // enabled, period 7, add, shift 1
  assert.equal(sweep1.clock(0x100), 0x180);
  assert.equal(sweep1.divider, 7);
  assert.equal(sweep1.reload, false);
  // Divider 7 decrements without updating.
  assert.equal(sweep1.clock(0x100), 0x100);
  assert.equal(sweep1.divider, 6);

  const sweep2 = new SweepUnit(false);
  sweep2.write(0x09); // negate, shift 1 (pulse 2 uses two's complement)
  assert.equal(sweep2.target(0x100), 0x100 - 0x80);
  assert.equal(sweep2.target(1), 1, 'target is clamped at zero');
  assert.equal(sweep2.isMuting(0x100), false, 'negate never overflows upward');
  sweep1.write(0x09);
  assert.equal(sweep1.target(0x100), 0x100 - 0x80 - 1, 'pulse 1 subtracts change + 1');
  // Negate makes even a disabled sweep stop muting an overflowing period.
  const addSweep = new SweepUnit(true);
  addSweep.write(0x01); // sweep disabled, add, shift 1
  assert.equal(addSweep.isMuting(0x600), true, 'disabled sweep still mutes on add overflow');
  addSweep.write(0x09); // negate
  assert.equal(addSweep.isMuting(0x600), false);
});

test('pulse sweep integration: muting is reflected on the channel output', () => {
  const apu = new Apu();
  apu.writeReg(0x4015, 0x03);
  apu.writeReg(0x4000, 0xbf); // pulse 1: halt, constant 15, duty 2
  apu.writeReg(0x4002, 0x00);
  apu.writeReg(0x4003, 0x07); // period $700
  apu.writeReg(0x4001, 0x81); // add, shift 1 -> target $A80 > $7FF
  assert.equal(apu.pulse1.muted, true);
  assert.equal(apu.pulse1.output, 0);
  apu.writeReg(0x4001, 0x09); // negate -> target below $700, not muted
  assert.equal(apu.pulse1.muted, false);
  // Pulse 2 with add and shift 0 succeeds: writing $05 sets N=0, S=0? No -
  // use reg1 $01 (disabled, add, shift 1) with period $400 -> muted.
  apu.writeReg(0x4004, 0x3f);
  apu.writeReg(0x4006, 0x00);
  apu.writeReg(0x4007, 0x06); // period $600
  apu.writeReg(0x4005, 0x01); // sweep disabled, add, shift 1 -> target $900
  assert.equal(apu.pulse2.muted, true);
});

test('DMC: $4011 direct load drives the mixer even when idle', () => {
  const apu = new Apu();
  assert.equal(apu.dmc.output, 0);
  const baseline = mixChannels(0, 0, apu.triangle.output, 0, 0);
  assert.equal(apu.mix(), baseline, 'held triangle DAC level (15) is the idle baseline');
  apu.writeReg(0x4011, 0x40);
  assert.equal(apu.dmc.output, 0x40);
  assert.ok(Math.abs(apu.mix() - mixChannels(0, 0, apu.triangle.output, 0, 0x40)) < 1e-12,
    'DMC level feeds the TND mixer lookup table');
  apu.writeReg(0x4011, 0xff); // only 7 bits are stored
  assert.equal(apu.dmc.output, 0x7f);
  apu.writeReg(0x4011, 0x00);
  assert.equal(apu.mix(), baseline);
});

test('DMC: load DMA, one-byte sample ±2 steps, IRQ on last fetch, and silence after', () => {
  const apu = new Apu();
  let reads = 0;
  apu.readMemory = () => {
    reads++;
    return 0xff;
  };
  apu.writeReg(0x4011, 0x00);
  apu.writeReg(0x4012, 0x00); // start $C000
  apu.writeReg(0x4013, 0x00); // length = 1 byte
  apu.writeReg(0x4010, 0x8f); // IRQ enabled, rate $F = 54 cycles
  apu.writeReg(0x4015, 0x10);
  // Activation starts the sample and schedules a load DMA; the byte is not
  // read synchronously on the register write.
  assert.equal(apu.readStatus() & 0x10, 0x10, 'DMC activation/bytes-remaining visible');
  assert.equal(apu.readStatus() & 0x80, 0, 'no IRQ before the DMA fetch completed');
  assert.equal(apu.dmc.bytesRemaining, 1);
  assert.equal(reads, 0, 'load DMA is scheduled, not immediate');
  assert.equal(apu.dmc.dmaPending, true);
  apu.step(5);
  assert.equal(reads, 0, 'DMA still in progress at cycle 5');
  apu.step(1); // fetch completes at cycle 6
  assert.equal(reads, 1);
  assert.equal(apu.dmc.lastDmaCycles, 3, 'load DMA halts for 3 cycles on a get cycle');
  assert.equal(apu.readStatus() & 0x10, 0, 'sample reader is done');
  assert.equal(apu.readStatus() & 0x80, 0x80, 'DMC IRQ flag set after the last fetch');
  assert.equal(apu.irqLine, true);
  assert.equal(apu.dmc.bytesRemaining, 0);
  assert.equal(apu.dmc.bitsRemaining, 0, 'output unit starts on the first timer clock');
  assert.equal(apu.dmc.sampleBuffer, 0xff);

  apu.step(48); // cycle 54: first DMC timer clock
  assert.equal(apu.dmc.outputLevel, 2, 'first bit (1) adds 2');
  apu.step(54 * 7); // eight 1-bits
  assert.equal(apu.dmc.outputLevel, 16, 'eight 1-bits add 16');
  assert.equal(apu.dmc.bitsRemaining, 0);
  apu.step(54 * 5);
  assert.equal(apu.dmc.outputLevel, 16, 'no further updates without a sample');
  assert.equal(apu.mix() > 0, true);

  // Writing $4010 with bit 7 clear clears the DMC IRQ flag.
  apu.writeReg(0x4010, 0x0f);
  assert.equal(apu.dmc.irqFlag, false);
  assert.equal(apu.irqLine, false);
  assert.equal(apu.readStatus() & 0x80, 0);

  // Restarting the finished sample schedules another load DMA and sets IRQ
  // after its fetch; any $4015 write clears the IRQ flag.
  apu.writeReg(0x4010, 0x8f);
  apu.writeReg(0x4015, 0x10);
  assert.equal(apu.dmc.irqFlag, false);
  apu.step(6);
  assert.equal(apu.dmc.irqFlag, true);
  apu.writeReg(0x4015, 0x00);
  assert.equal(apu.dmc.irqFlag, false);
  assert.equal(apu.dmc.bytesRemaining, 0);
});

test('DMC: zero bits subtract 2 with clamping at the 7-bit limits', () => {
  const apu = new Apu();
  apu.readMemory = () => 0x00;
  apu.writeReg(0x4011, 0x05);
  apu.writeReg(0x4013, 0x00);
  apu.writeReg(0x4010, 0x0f); // rate 54
  apu.writeReg(0x4015, 0x10);
  apu.step(54);
  assert.equal(apu.dmc.outputLevel, 3, '5 -> 3');
  apu.step(54);
  assert.equal(apu.dmc.outputLevel, 1, '3 -> 1');
  apu.step(54);
  assert.equal(apu.dmc.outputLevel, 1, 'level 1 stays 1 on a 0 bit');
  apu.step(54 * 5);
  assert.equal(apu.dmc.outputLevel, 1);

  // Level 126 stays at 126 on 1-bits; 2 decrements to 0 on a 0-bit.
  const up = new Apu();
  up.readMemory = () => 0xff;
  up.writeReg(0x4011, 0x7e); // 126
  up.writeReg(0x4010, 0x0f);
  up.writeReg(0x4015, 0x10);
  up.step(54);
  assert.equal(up.dmc.outputLevel, 126, '126 stays on a 1 bit (only < 126 increments)');
  const down = new Apu();
  down.readMemory = () => 0x00;
  down.writeReg(0x4011, 0x02);
  down.writeReg(0x4010, 0x0f);
  down.writeReg(0x4015, 0x10);
  down.step(54);
  assert.equal(down.dmc.outputLevel, 0, '2 -> 0');
});

test('DMC: loop restarts the sample and never raises the IRQ flag', () => {
  const apu = new Apu();
  let reads = 0;
  apu.readMemory = () => {
    reads++;
    return 0xff;
  };
  apu.writeReg(0x4011, 0x00);
  apu.writeReg(0x4012, 0x04);
  apu.writeReg(0x4013, 0x00); // 1 byte
  apu.writeReg(0x4010, 0x4f); // loop, IRQ disabled, rate $F
  apu.writeReg(0x4015, 0x10);
  assert.equal(apu.dmc.bytesRemaining, 1, 'loop reloads the length immediately');
  apu.step(54 * 70);
  // One fetch per byte cycle (every 8 clocks) plus the initial fetch.
  assert.equal(reads, 10, 'sample bytes keep being fetched while looping');
  assert.equal(apu.dmc.outputLevel, 126, 'level clamps at 126 on repeated 1-bits');
  assert.equal(apu.dmc.irqFlag, false);
  assert.equal(apu.readStatus() & 0x80, 0);
  assert.equal(apu.readStatus() & 0x10, 0x10, 'looping sample stays active');
});

test('DMC: load/reload DMA uses $4012/$4013 address and length, sequential reads, IRQ on last fetch', () => {
  const apu = new Apu();
  const reads = [];
  apu.readMemory = (addr) => {
    reads.push({ addr, cycle: apu.clock.cycles, cycles: apu.dmc.lastDmaCycles });
    return 0xff;
  };
  apu.writeReg(0x4012, 0x01); // $C000 + 1*64 = $C040
  apu.writeReg(0x4013, 0x01); // 17 bytes
  apu.writeReg(0x4010, 0x8f);
  apu.writeReg(0x4015, 0x10);
  assert.equal(reads.length, 0, 'first byte fetched by scheduled load DMA');
  assert.equal(apu.dmc.bytesRemaining, 17);
  assert.equal(apu.readStatus() & 0x10, 0x10);
  assert.equal(apu.readStatus() & 0x80, 0);

  apu.step(6); // load DMA: 4 cycle schedule + halt/dummy/get (3 cycles)
  assert.equal(reads.length, 1);
  assert.equal(reads[0].addr, 0xc040);
  assert.equal(reads[0].cycle, 6);
  assert.equal(reads[0].cycles, 3, 'load DMA takes 3 stall cycles');
  assert.equal(apu.dmc.bytesRemaining, 16);
  assert.equal(apu.takeCpuStallCycles(), 3, 'load DMA reports its CPU stall');

  // Byte 0 loads into the shifter on timer tick 1; each following byte is
  // fetched by a reload DMA (4 stall cycles) before the next 8-bit boundary.
  // Byte 17 is fetched when byte 16 loads at tick 8*15 + 1 = 121.
  apu.step(54 * 121 - 6 + 4);
  assert.equal(reads.length, 17);
  assert.deepEqual(reads.map((r) => r.addr), Array.from({ length: 17 }, (_, i) => 0xc040 + i));
  assert.equal(reads[16].cycles, 4, 'reload DMA on a put cycle takes 4 stall cycles');
  assert.equal(reads[16].cycle, 54 * 121 + 4);
  assert.equal(apu.dmc.bytesRemaining, 0);
  assert.equal(apu.dmc.irqFlag, true);
  assert.equal(apu.readStatus() & 0x90, 0x80, 'reader idle, sample-end IRQ pending');
  assert.equal(apu.takeCpuStallCycles(), 16 * 4, 'all reload DMA stalls were reported');
});

test('DMC: address counter wraps from $FFFF to $8000', () => {
  const apu = new Apu();
  const reads = [];
  apu.readMemory = (addr) => {
    reads.push(addr);
    return 0;
  };
  apu.writeReg(0x4012, 0xff); // $FFC0
  apu.writeReg(0x4013, 0x04); // 65 bytes
  apu.writeReg(0x4010, 0x0f);
  apu.writeReg(0x4015, 0x10);
  // Fetch #1 is the load DMA at cycle 6; reload fetches follow at tick
  // 8*(k-1)+1 plus 4 DMA cycles. Fetch #65 lands at tick 8*63+1 = 505.
  apu.step(54 * 505 + 4);
  assert.equal(reads.length, 65);
  assert.equal(reads[0], 0xffc0);
  assert.equal(reads[63], 0xffff);
  assert.equal(reads[64], 0x8000);
  assert.equal(apu.dmc.bytesRemaining, 0);
});

test('APU save state round-trips DMC, sweep and frame sequencer state', () => {
  const build = () => {
    const apu = new Apu({ sampleRate: 44100 });
    apu.readMemory = (addr) => (addr * 37 + 11) & 0xff;
    apu.writeReg(0x4015, 0x1f);
    apu.writeReg(0x4000, 0xbf);
    apu.writeReg(0x4001, 0x81);
    apu.writeReg(0x4002, 0x80);
    apu.writeReg(0x4003, 0x08);
    apu.writeReg(0x400c, 0x3f);
    apu.writeReg(0x400e, 0x06);
    apu.writeReg(0x400f, 0x08);
    apu.writeReg(0x4011, 0x20);
    apu.writeReg(0x4012, 0x10);
    apu.writeReg(0x4013, 0x02);
    apu.writeReg(0x4010, 0x8f);
    apu.writeReg(0x4015, 0x1f);
    return apu;
  };
  const a = build();
  a.step(12345);
  a.drainSamples();
  const state = a.saveState();
  const b = build();
  b.loadState(state);
  assert.deepEqual(b.saveState(), state);

  a.step(30000);
  b.step(30000);
  const samplesA = a.drainSamples();
  const samplesB = b.drainSamples();
  assert.ok(samplesA.length > 500);
  assert.equal(samplesA.length, samplesB.length);
  assert.deepEqual(Array.from(samplesA), Array.from(samplesB));
  assert.equal(a.mix(), b.mix());
  assert.equal(a.irqLine, b.irqLine);
  assert.equal(a.readStatus(), b.readStatus());
  assert.deepEqual(a.saveState(), b.saveState());
});

test('DmcChannel can be constructed standalone and resets cleanly', () => {
  const apu = new Apu();
  const dmc = new DmcChannel(apu);
  assert.equal(dmc.output, 0);
  assert.equal(dmc.bytesRemaining, 0);
  dmc.write(0, 0x85);
  assert.equal(dmc.rateIndex, 5);
  assert.equal(dmc.timer.period, 254);
  dmc.write(1, 0x33);
  assert.equal(dmc.output, 0x33);
  dmc.reset();
  assert.equal(dmc.output, 0);
  assert.equal(dmc.timer.period, 428);
});
