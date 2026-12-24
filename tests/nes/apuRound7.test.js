import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Apu,
  FRAME_SEQUENCER_4_STEP_PERIOD,
  FRAME_SEQUENCER_5_STEP_PERIOD,
  LengthCounter,
  mixChannels,
  SweepUnit,
} from '../../systems/nes/Apu.js';
import { Nes, NesCartridge, mixChannels as mixViaIndex, parseInes } from '../../systems/nes/index.js';
import { assembleNesRom } from '../helpers/fixtures.js';

function stepCycles(apu, totalCycles) {
  for (let i = 0; i < totalCycles; i++) apu.step(1);
}

function recordFrameClocks(apu) {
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
  return events;
}

test('Round 7 frame counter: $4017 reset delay, 4-step schedule, 29830 period and 29830-29832 IRQ window', () => {
  const apu = new Apu();
  const events = recordFrameClocks(apu);
  const irqCycles = [];

  apu.writeReg(0x4017, 0x00); // even cycle write -> reset after 3 CPU cycles
  for (let i = 0; i < 2 * FRAME_SEQUENCER_4_STEP_PERIOD + 10; i++) {
    apu.step(1);
    if (apu.frameIrq && apu.clock.cycles < 30000) irqCycles.push(apu.clock.cycles);
    apu.readStatus(); // clear the frame flag so each re-assert shows up separately
  }

  assert.deepEqual(
    events.slice(0, 8).map((e) => [e.type, e.cycle]),
    [
      ['Q', 7459],
      ['Q', 14915],
      ['H', 14915],
      ['Q', 22373],
      ['Q', 29831],
      ['H', 29831],
      ['Q', 37289],
      ['Q', 44745],
    ],
    'events after the write are shifted by the reset delay/APU alignment',
  );
  const allHalfClocks = events.filter((e) => e.type === 'H').map((e) => e.cycle);
  const step4Clocks = allHalfClocks.filter((_, i) => i % 2 === 1);
  assert.equal(step4Clocks[0], 29831);
  assert.equal(step4Clocks[1] - step4Clocks[0], FRAME_SEQUENCER_4_STEP_PERIOD, 'step-4 half clocks repeat every 29830 cycles');
  assert.equal(step4Clocks[1], 59661);
  assert.deepEqual(irqCycles, [29830, 29831, 29832], 'frame IRQ flag spans the 3-cycle window');
  assert.equal(apu.frameIrq, false, 'final read cleared the flag');
});

test('Round 7 frame counter: $4015 read returns frame IRQ bit, clears it, and the post pulse re-asserts', () => {
  const apu = new Apu();
  apu.writeReg(0x4017, 0x00);
  stepCycles(apu, 29829);
  assert.equal(apu.frameIrq, false);
  assert.equal((apu.readStatus() & 0x40), 0);

  apu.step(1); // 29830 pre-assert
  assert.equal(apu.frameIrq, true);
  assert.equal(apu.irqLine, true);
  assert.equal(apu.peekStatus() & 0x40, 0x40, 'peek keeps the flag');
  assert.equal(apu.frameIrq, true);
  assert.equal(apu.readStatus() & 0x40, 0x40, 'read returns old flag');
  assert.equal(apu.frameIrq, false, 'read clears the frame flag');
  assert.equal(apu.irqLine, false);

  apu.step(1); // 29831: step 4 clocks Q/H and sets the flag again
  assert.equal(apu.frameIrq, true);
  assert.equal(apu.readStatus() & 0x40, 0x40);
  assert.equal(apu.frameIrq, false);

  apu.step(1); // 29832: post pulse re-asserts even though nothing clocked
  assert.equal(apu.frameIrq, true);
  assert.equal(apu.irqLine, true);
  assert.equal(apu.readStatus() & 0x40, 0x40);
  apu.step(1); // 29833: window is over
  assert.equal(apu.frameIrq, false);
  assert.equal(apu.irqLine, false);

  // DMC IRQ flag is bit 7 and is not cleared by reading $4015.
  apu.dmc.irqFlag = true;
  assert.equal(apu.readStatus() & 0x80, 0x80);
  assert.equal(apu.dmc.irqFlag, true);
});

test('Round 7 frame counter: odd-cycle $4017 write uses the 4-cycle reset delay', () => {
  const apu = new Apu();
  apu.step(1); // odd CPU cycle
  const events = recordFrameClocks(apu);
  apu.writeReg(0x4017, 0x80);
  apu.step(3);
  assert.deepEqual(events, [], '3 cycles are not enough for an odd-cycle write');
  apu.step(1);
  assert.deepEqual(events, [
    { type: 'Q', cycle: 5 },
    { type: 'H', cycle: 5 },
  ]);
  stepCycles(apu, 7459 - 5 + 2);
  assert.equal(events.some((e) => e.type === 'Q' && e.cycle === 5 + 7456), true);
});

test('Round 7 frame counter: 5-step period is 37282 cycles, no IRQ, inhibit clears flag', () => {
  const apu = new Apu();
  const events = recordFrameClocks(apu);
  apu.writeReg(0x4017, 0x80);
  stepCycles(apu, 3 * FRAME_SEQUENCER_5_STEP_PERIOD + 100);
  const resetQH = events.find((e) => e.cycle === 3);
  assert.deepEqual(resetQH, { type: 'Q', cycle: 3 });
  const qhPairs = [];
  for (let i = 0; i < events.length - 1; i++) {
    if (events[i].type === 'Q' && events[i + 1].type === 'H' && events[i].cycle === events[i + 1].cycle) {
      qhPairs.push(events[i].cycle);
    }
  }
  assert.deepEqual(qhPairs.slice(0, 7), [3, 14915, 37283, 52197, 74565, 89479, 111847]);
  assert.equal(qhPairs[4] - qhPairs[2], FRAME_SEQUENCER_5_STEP_PERIOD);
  assert.equal(qhPairs[6] - qhPairs[4], FRAME_SEQUENCER_5_STEP_PERIOD);
  assert.equal(qhPairs[5] - qhPairs[1], 2 * FRAME_SEQUENCER_5_STEP_PERIOD);
  assert.equal(apu.frameIrq, false);
  assert.equal(apu.readStatus() & 0x40, 0);

  // Inhibit bit clears an already pending frame IRQ immediately.
  const irqApu = new Apu();
  irqApu.writeReg(0x4017, 0x00);
  stepCycles(irqApu, 29830);
  assert.equal(irqApu.frameIrq, true);
  irqApu.writeReg(0x4017, 0x40);
  assert.equal(irqApu.frameIrq, false);
  assert.equal(irqApu.irqLine, false);
});

test('Round 7 length counters: all four load registers, halt toggles and status bits', () => {
  const apu = new Apu();
  apu.writeReg(0x4015, 0x0f);

  // $4003/$4007/$400b/$400f each load their channel's length counter.
  apu.writeReg(0x4003, 0x03 << 3); // index 3 -> 2
  apu.writeReg(0x4007, 0x00); // index 0 -> 10
  apu.writeReg(0x400b, 0x01 << 3); // index 1 -> 254
  apu.writeReg(0x400f, 0x05 << 3); // index 5 -> 4
  assert.equal(apu.pulse1.length.value, 2);
  assert.equal(apu.pulse2.length.value, 10);
  assert.equal(apu.triangle.length.value, 254);
  assert.equal(apu.noise.length.value, 4);
  assert.equal(apu.readStatus() & 0x0f, 0x0f);

  // Pulse 1 halt on: counter stays; halt off: next half frame decrements.
  apu.writeReg(0x4000, 0x20);
  apu.clockHalfFrame();
  assert.equal(apu.pulse1.length.value, 2, 'halted pulse 1 does not decrement');
  apu.writeReg(0x4000, 0x00);
  apu.clockHalfFrame();
  assert.equal(apu.pulse1.length.value, 1, 'unhalted running counter resumes');
  assert.equal(apu.pulse1.enabled, true);

  // Pulse 2 reload while running replaces the length.
  apu.writeReg(0x4004, 0x20); // halt
  apu.writeReg(0x4007, 0x07 << 3); // index 7 -> 6
  assert.equal(apu.pulse2.length.value, 6, 'reload while running replaces value');
  apu.clockHalfFrame();
  assert.equal(apu.pulse2.length.value, 6);

  // Noise halt via $400c; triangle halt via $4008 bit 7.
  apu.writeReg(0x400f, 0x05 << 3); // reload noise length 4
  apu.writeReg(0x400c, 0x20);
  apu.clockHalfFrame();
  assert.equal(apu.noise.length.value, 4);
  apu.writeReg(0x400c, 0x00);
  apu.clockHalfFrame();
  assert.equal(apu.noise.length.value, 3);
  apu.writeReg(0x400b, 0x01 << 3); // reload triangle length 254
  apu.writeReg(0x4008, 0x80);
  apu.clockHalfFrame();
  assert.equal(apu.triangle.length.value, 254);
  apu.writeReg(0x4008, 0x00);
  apu.clockHalfFrame();
  assert.equal(apu.triangle.length.value, 253);

  // Channel disable clears immediately and ignores loads until re-enabled.
  apu.writeReg(0x4015, 0x05); // pulse1 + triangle on
  assert.equal(apu.pulse2.length.value, 0);
  assert.equal(apu.noise.length.value, 0);
  apu.writeReg(0x4007, 0x01 << 3);
  apu.writeReg(0x400f, 0x01 << 3);
  assert.equal(apu.pulse2.length.value, 0);
  assert.equal(apu.noise.length.value, 0);
  apu.writeReg(0x4015, 0x0f);
  assert.equal(apu.pulse2.length.value, 0, 're-enabling alone does not load a length');
  apu.writeReg(0x4007, 0x01 << 3);
  assert.equal(apu.pulse2.length.value, 254);
  apu.writeReg(0x4003, 0x00);
  apu.writeReg(0x400b, 0x02 << 3);
  apu.writeReg(0x400f, 0x03 << 3);
  assert.equal(apu.readStatus() & 0x0f, 0x0f);

  // A running counter that reaches zero drops its status bit.
  const length = new LengthCounter();
  length.setEnabled(true);
  length.load(3);
  assert.equal(length.value, 2);
  length.clock();
  length.clock();
  assert.equal(length.value, 0);
  length.clock();
  assert.equal(length.value, 0, 'zero does not underflow');
});

test('Round 7 length counters: half-frame clock at 14915/29831 after $4017 and halt timing', () => {
  const apu = new Apu();
  apu.writeReg(0x4015, 0x01);
  apu.writeReg(0x4000, 0x00); // halt off
  apu.writeReg(0x4003, 0x07 << 3); // length index 7 -> 6
  apu.writeReg(0x4017, 0x00);
  apu.step(14914);
  assert.equal(apu.pulse1.length.value, 6, 'before first half frame at 14915');
  apu.step(1);
  assert.equal(apu.pulse1.length.value, 5, 'half frame at 14915 decrements');
  apu.step(29831 - 14915 - 1);
  assert.equal(apu.pulse1.length.value, 5);
  apu.step(1);
  assert.equal(apu.pulse1.length.value, 4, 'second half frame at 29831 decrements');
  apu.clockFrameSequencer();
  assert.equal(apu.pulse1.length.value, 4, 'manual sequencer tick does not clock step 4 twice');
});

test('Round 7 sweep units: target/mute/overflow corner cases for pulse 1 and 2', () => {
  const s1 = new SweepUnit(true);
  const s2 = new SweepUnit(false);

  // Shift 0: change = period, so add doubles, and negate clamps to zero on
  // both channels (pulse 1 subtracts an extra 1 before clamping).
  s1.write(0x80); // shift 0, add
  assert.equal(s1.target(0x400), 0x800);
  assert.equal(s1.isMuting(0x400), true, 'shift-0 add overflows $7FF');
  s1.write(0x88); // shift 0, negate
  assert.equal(s1.target(0x400), 0);
  s2.write(0x88);
  assert.equal(s2.target(0x400), 0);
  assert.equal(s2.isMuting(0x400), false, 'negate zero target does not mute above period 8');

  // Negate subtraction difference and zero clamp.
  s1.write(0x79); // period 7, shift 1, negate
  s2.write(0x79);
  assert.equal(s1.target(0x101), 0x101 - (0x101 >> 1) - 1);
  assert.equal(s2.target(0x101), 0x101 - (0x101 >> 1));
  s1.write(0x0f); // shift 7, negate -> change = 0 for period 3
  assert.equal(s1.target(3), 2, 'pulse 1 subtracts the extra 1');
  s2.write(0x0f);
  assert.equal(s2.target(3), 3);
  s1.write(0x09); // shift 1, negate: period 2 - 1 - 1 clamps to zero
  s2.write(0x09);
  assert.equal(s1.target(2), 0, 'pulse 1 target clamps to zero');
  assert.equal(s2.target(2), 1, 'pulse 2 target is one higher before clamping');
  assert.equal(s1.isMuting(3), true, 'period < 8 mutes regardless of sweep');
  assert.equal(s1.isMuting(8), false);
  assert.equal(s1.isMuting(0x600), false, 'negate cannot overflow upward');

  // Add overflow muting even with disabled sweep, only if target > $7FF.
  s1.write(0x01); // disabled, add, shift 1
  assert.equal(s1.target(0x400), 0x600);
  assert.equal(s1.isMuting(0x400), false);
  assert.equal(s1.target(0x600), 0x900);
  assert.equal(s1.isMuting(0x600), true, 'disabled sweep still mutes above $7FF');
  s1.write(0x09); // negate removes the overflow mute
  assert.equal(s1.isMuting(0x600), false);

  // Clock update gating, divider period and reload flag.
  const clocked = new SweepUnit(true);
  clocked.write(0xb1); // enabled, period 3, add, shift 1, reload
  assert.equal(clocked.clock(0x100), 0x180, 'divider 0 + reload clocks and updates');
  assert.equal(clocked.divider, 3);
  assert.equal(clocked.reload, false);
  assert.equal(clocked.clock(0x180), 0x180, 'divider 3 decrements without update');
  assert.equal(clocked.divider, 2);
  assert.equal(clocked.clock(0x180), 0x180);
  assert.equal(clocked.divider, 1);
  assert.equal(clocked.clock(0x180), 0x180);
  assert.equal(clocked.divider, 0);
  assert.equal(clocked.clock(0x180), 0x180 + (0x180 >> 1), 'next divider 0 updates');
  assert.equal(clocked.divider, 3);

  // Reload writes do not shorten a running divider and take effect next half frame.
  clocked.write(0xd1); // enabled, period 5, shift 1
  assert.equal(clocked.clock(0x200), 0x200, 'reload with nonzero divider does not update');
  assert.equal(clocked.divider, 5);
  assert.equal(clocked.reload, false);
  clocked.divider = 0;
  assert.equal(clocked.clock(0x200), 0x300);
  assert.equal(clocked.divider, 5);
  clocked.write(0xf1); // enabled, period 7 reload flag
  assert.equal(clocked.reload, true);
  assert.equal(clocked.clock(0x300), 0x300, 'reload with nonzero divider does not update immediately');
  assert.equal(clocked.divider, 7, 'reload flag loads new period');
  assert.equal(clocked.reload, false);

  // Disabled sweep or shift 0 never updates the pulse period.
  const disabled = new SweepUnit(false);
  disabled.write(0x31); // disabled, period 3, add, shift 1
  assert.equal(disabled.clock(0x100), 0x100);
  const shift0 = new SweepUnit(false);
  shift0.write(0x80);
  assert.equal(shift0.clock(0x100), 0x100);
});

test('Round 7 DMC: asynchronous DMA stalls, status bits, stop/restart and loop', () => {
  const apu = new Apu();
  const reads = [];
  apu.readMemory = (addr) => {
    reads.push({ addr, cycle: apu.clock.cycles, stall: apu.dmc.lastDmaCycles });
    return 0xff;
  };
  apu.writeReg(0x4011, 0x00);
  apu.writeReg(0x4012, 0x02); // $C080
  apu.writeReg(0x4013, 0x01); // 17 bytes
  apu.writeReg(0x4010, 0x8f); // IRQ, rate $f
  apu.writeReg(0x4015, 0x10);
  assert.equal(apu.readStatus() & 0x10, 0x10, '$4015 D flag while bytes remain');
  assert.equal(reads.length, 0, 'no synchronous fetch');
  assert.equal(apu.dmc.dmaPending, true);
  assert.equal(apu.dmc.dmaType, 'load');

  apu.step(6);
  assert.equal(reads.length, 1);
  assert.deepEqual(reads[0], { addr: 0xc080, cycle: 6, stall: 3 });
  assert.equal(apu.takeCpuStallCycles(), 3, 'load DMA stall reported to Nes');

  // Re-writing $4015 with D set while bytes remain does not restart the sample.
  apu.writeReg(0x4015, 0x10);
  assert.equal(apu.dmc.bytesRemaining, 16);
  assert.equal(apu.dmc.currentAddress, 0xc081);

  // Stop cancels a pending reload DMA and clears the active status bit.
  apu.step(54 - 6); // timer tick 1 loads byte 0 and schedules reload
  assert.equal(apu.dmc.dmaPending, true);
  assert.equal(apu.dmc.dmaType, 'reload');
  apu.writeReg(0x4015, 0x00);
  assert.equal(apu.dmc.bytesRemaining, 0);
  assert.equal(apu.dmc.dmaPending, false);
  assert.equal(apu.readStatus() & 0x10, 0);
  const readsBefore = reads.length;
  apu.step(54 * 7);
  assert.equal(reads.length, readsBefore, 'cancelled reload DMA does not fetch');
  assert.equal(apu.dmc.outputLevel, 16, 'shifter still finishes its loaded byte');

  // Loop: 1-byte sample fetches repeatedly, status stays active, no IRQ.
  const loopApu = new Apu();
  let loopReads = 0;
  loopApu.readMemory = () => {
    loopReads++;
    return 0xff;
  };
  loopApu.writeReg(0x4011, 0);
  loopApu.writeReg(0x4012, 0);
  loopApu.writeReg(0x4013, 0); // 1 byte
  loopApu.writeReg(0x4010, 0x4f); // loop, IRQ off, rate $f
  loopApu.writeReg(0x4015, 0x10);
  assert.equal(loopApu.dmc.bytesRemaining, 1);
  loopApu.step(54 * 70);
  assert.ok(loopReads >= 10, `looping reads keep coming (${loopReads})`);
  assert.equal(loopApu.dmc.irqFlag, false);
  assert.equal(loopApu.readStatus() & 0x80, 0);
  assert.equal(loopApu.readStatus() & 0x10, 0x10, 'looping DMC stays active');
  assert.equal(loopApu.dmc.outputLevel, 126);

  // A reload DMA uses 4 stall cycles (put-cycle alignment), verified on the
  // second fetch of a 17-byte sample.
  const boardApu = new Apu();
  const boardReads = [];
  boardApu.readMemory = (addr) => {
    boardReads.push({ addr, cycle: boardApu.clock.cycles, stall: boardApu.dmc.lastDmaCycles });
    return 0;
  };
  boardApu.writeReg(0x4012, 0);
  boardApu.writeReg(0x4013, 1);
  boardApu.writeReg(0x4010, 0x0f);
  boardApu.writeReg(0x4015, 0x10);
  boardApu.step(58);
  assert.equal(boardReads.length, 2);
  assert.equal(boardReads[0].stall, 3);
  assert.equal(boardReads[1].stall, 4);
  assert.equal(boardReads[1].cycle, 58);
  assert.equal(boardApu.dmc.dmaStallCyclesTotal, 7);
  assert.equal(boardApu.takeCpuStallCycles(), 7);
});

test('Round 7 DMC integration: Nes.step charges DMC DMA stall cycles to the timeline', () => {
  const source = [
    'reset:',
    '  SEI',
    '  LDA #$0F',
    '  STA $4010',
    '  LDA #$00',
    '  STA $4012',
    '  STA $4013',
    '  LDA #$10',
    '  STA $4015',
    'loop:',
    '  NOP',
    '  JMP loop',
  ].join('\n');
  const { rom } = assembleNesRom(source);
  const sys = new Nes(new NesCartridge(parseInes(rom)));
  let seenDma = false;
  let maxCycles = 0;
  for (let i = 0; i < 30; i++) {
    const cycles = sys.step();
    maxCycles = Math.max(maxCycles, cycles);
    if (sys.apu.dmc.dmaStallCyclesTotal > 0) seenDma = true;
    if (seenDma && sys.apu.dmc.bytesRemaining === 0) break;
  }
  assert.equal(seenDma, true, 'DMC load DMA ran while the CPU program executed');
  assert.equal(sys.apu.dmc.dmaStallCyclesTotal, 3, 'one-byte sample load DMA costs 3 cycles');
  assert.ok(maxCycles >= 3, `Nes.step returned the DMA stall (${maxCycles} cycles)`);
  assert.equal(sys.apu.clock.cycles, sys.cpu.absoluteCycles + (sys.dmaCycles ?? 0), 'CPU, APU and PPU stay on the same cycle timeline');
  assert.equal(sys.apu.dmc.bytesRemaining, 0);
  assert.equal(sys.readIo(0x4015) & 0x10, 0);
});

test('Round 7 mixer: hardware-measured lookup tables and pulse/TND amplitude ramps', () => {
  assert.equal(mixViaIndex, mixChannels, 'mixer helper is exported from the NES index');
  assert.equal(mixChannels(0, 0, 0, 0, 0), 0);

  // NESdev hardware-measured lookup-table form (blargg DAC measurements).
  const pulseFormula = (sum) => (sum === 0 ? 0 : 95.52 / (8128 / sum + 100));
  const tndFormula = (t, n, d) => {
    const index = 3 * t + 2 * n + d;
    return index === 0 ? 0 : 163.67 / (24329 / index + 100);
  };

  // Pulse amplitude ramp: 0..30 (two channels 0..15 each).
  let prev = -1;
  for (let p = 0; p <= 30; p++) {
    const out = mixChannels(p, 0, 0, 0, 0);
    assert.ok(Math.abs(out - pulseFormula(p)) < 1e-12, `pulse level ${p}`);
    assert.ok(out > prev, `pulse ramp monotonic at ${p}`);
    prev = out;
  }
  assert.ok(Math.abs(mixChannels(15, 15, 0, 0, 0) - pulseFormula(30)) < 1e-12);

  // Triangle ramp 0..15, noise ramp 0..15, DMC ramp 0..127 (one at a time).
  prev = -1;
  for (let t = 0; t <= 15; t++) {
    const out = mixChannels(0, 0, t, 0, 0);
    assert.ok(Math.abs(out - tndFormula(t, 0, 0)) < 1e-12, `triangle level ${t}`);
    assert.ok(out > prev, `triangle ramp monotonic at ${t}`);
    prev = out;
  }
  prev = -1;
  for (let n = 0; n <= 15; n++) {
    const out = mixChannels(0, 0, 0, n, 0);
    assert.ok(Math.abs(out - tndFormula(0, n, 0)) < 1e-12, `noise level ${n}`);
    assert.ok(out > prev, `noise ramp monotonic at ${n}`);
    prev = out;
  }
  prev = -1;
  for (let d = 0; d <= 127; d++) {
    const out = mixChannels(0, 0, 0, 0, d);
    assert.ok(Math.abs(out - tndFormula(0, 0, d)) < 1e-12, `dmc level ${d}`);
    assert.ok(out > prev, `dmc ramp monotonic at ${d}`);
    prev = out;
  }

  // Combined TND and pulse are summed, with max near 1.0.
  const all = mixChannels(15, 15, 15, 15, 127);
  assert.ok(Math.abs(all - (pulseFormula(30) + tndFormula(15, 15, 127))) < 1e-12);
  assert.ok(all > 0.99 && all < 1.0001);
  assert.ok(all > mixChannels(15, 15, 0, 0, 0));

  // Through Apu.mix(): direct $4011 DMC ramp and a pulse volume ramp. The
  // disabled triangle holds sequence position 0 (value 15), contributing 45
  // to the TND index for every sample.
  const apu = new Apu();
  const heldTriangle = apu.triangle.output;
  assert.equal(heldTriangle, 15, 'triangle DAC reset position is 15');
  for (let d = 0; d <= 127; d++) {
    apu.writeReg(0x4011, d);
    assert.ok(Math.abs(apu.mix() - tndFormula(heldTriangle, 0, d)) < 1e-12, `Apu DMC ramp ${d}`);
  }
  apu.writeReg(0x4011, 0);
  apu.writeReg(0x4015, 0x01);
  apu.writeReg(0x4003, 0x08); // length enabled
  apu.writeReg(0x4002, 0x80);
  apu.writeReg(0x4000, 0x9f); // 50% duty, halt, constant volume 15
  let pulseMax = 0;
  for (let i = 0; i < 200; i++) {
    apu.step(20);
    pulseMax = Math.max(pulseMax, apu.mix());
  }
  assert.ok(Math.abs(pulseMax - (pulseFormula(15) + tndFormula(heldTriangle, 0, 0))) < 1e-12,
    'pulse level 15 matches the nonlinear curve above the held triangle baseline');
});
