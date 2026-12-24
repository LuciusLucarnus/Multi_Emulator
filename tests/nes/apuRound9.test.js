import test from 'node:test';
import assert from 'node:assert/strict';
import { Apu, mixChannels, FRAME_SEQUENCER_4_STEP_PERIOD } from '../../systems/nes/Apu.js';
import { Nes, NesCartridge, parseInes } from '../../systems/nes/index.js';
import { assembleNesRom } from '../helpers/fixtures.js';

function stepCycles(apu, cycles) {
  for (let i = 0; i < cycles; i++) apu.step(1);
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

test('Round 9 frame counter: 4-step IRQ spans three CPU cycles and stays asserted until acknowledged', () => {
  const apu = new Apu();
  apu.writeReg(0x4017, 0x00); // even cycle -> reset after 3 cycles
  const events = recordFrameClocks(apu);
  const irqCycles = [];
  for (let i = 0; i < 2 * FRAME_SEQUENCER_4_STEP_PERIOD + 10; i++) {
    apu.step(1);
    if (apu.frameIrq && apu.clock.cycles < 30000) {
      irqCycles.push(apu.clock.cycles);
      apu.readStatus();
    }
  }
  assert.deepEqual(irqCycles, [29830, 29831, 29832], 'IRQ flag is set across the 3-cycle window');
  const halfClocks = events.filter((e) => e.type === 'H').map((e) => e.cycle);
  const step4HalfClocks = halfClocks.filter((_, i) => i % 2 === 1);
  assert.equal(step4HalfClocks[0], 29831);
  assert.equal(step4HalfClocks[1] - step4HalfClocks[0], FRAME_SEQUENCER_4_STEP_PERIOD);

  // Without an acknowledge the flag stays asserted, and inhibit clears it.
  const held = new Apu();
  stepCycles(held, 29827);
  assert.equal(held.frameIrq, false);
  stepCycles(held, 1); // 29828: pre-assert of the power-on IRQ window
  assert.equal(held.frameIrq, true);
  stepCycles(held, 1000);
  assert.equal(held.frameIrq, true, 'frame IRQ remains pending until $4015 read or inhibit');
  assert.equal(held.irqLine, true);
  held.writeReg(0x4017, 0x40);
  assert.equal(held.frameIrq, false);
  assert.equal(held.irqLine, false);
});

test('Round 9 frame counter: $4017 5-step write clocks quarter/half frame after the reset delay, including sweeps', () => {
  const apu = new Apu();
  apu.writeReg(0x4015, 0x0f);
  apu.writeReg(0x4000, 0x10); // pulse 1 constant volume, length clock enabled
  apu.writeReg(0x4001, 0x81); // sweep enabled, add, shift 1, period 0
  apu.writeReg(0x4002, 0x00);
  apu.writeReg(0x4003, 0x09); // period $100, length index 1 -> 254
  apu.writeReg(0x4007, 0x38); // pulse 2 length index 7 -> 6
  apu.writeReg(0x400b, 0x38); // triangle length 6
  apu.writeReg(0x400f, 0x38); // noise length 6
  assert.equal(apu.pulse1.period, 0x100);
  assert.equal(apu.pulse1.length.value, 254);

  const events = recordFrameClocks(apu);
  apu.writeReg(0x4017, 0x80); // 5-step, even write cycle -> reset at cycle 3
  apu.step(2);
  assert.deepEqual(events, [], 'no immediate clock before the 3-cycle reset delay');
  assert.equal(apu.pulse1.period, 0x100, 'sweep has not clocked yet');
  apu.step(1);
  assert.deepEqual(events, [
    { type: 'Q', cycle: 3 },
    { type: 'H', cycle: 3 },
  ]);
  // The half-frame signal clocks length counters and sweep units.
  assert.equal(apu.pulse1.length.value, 253);
  assert.equal(apu.pulse2.length.value, 5);
  assert.equal(apu.triangle.length.value, 5);
  assert.equal(apu.noise.length.value, 5);
  assert.equal(apu.pulse1.period, 0x180, 'sweep add/shift 1 updated period $100 -> $180');
  assert.equal(apu.pulse1.sweep.reload, false, 'sweep reload flag consumed by the immediate half clock');

  // The bit 7 write also inhibits frame IRQs in 5-step mode.
  stepCycles(apu, 60000);
  assert.equal(apu.frameIrq, false);
  assert.equal(apu.irqLine, false);
});

test('Round 9 length counters: halt freezes each channel and $4015 disable clears length', () => {
  const apu = new Apu();
  apu.writeReg(0x4015, 0x0f);
  apu.writeReg(0x4000, 0x20); // pulse 1 halted
  apu.writeReg(0x4004, 0x00); // pulse 2 not halted
  apu.writeReg(0x4008, 0x00); // triangle control/halt off
  apu.writeReg(0x400c, 0x20); // noise halted
  apu.writeReg(0x4003, 0x38);
  apu.writeReg(0x4007, 0x38);
  apu.writeReg(0x400b, 0x38);
  apu.writeReg(0x400f, 0x38);
  assert.deepEqual(
    [apu.pulse1.length.value, apu.pulse2.length.value, apu.triangle.length.value, apu.noise.length.value],
    [6, 6, 6, 6],
  );
  apu.writeReg(0x4017, 0x80); // even cycle -> immediate half clock at cycle 3
  apu.step(3);
  assert.deepEqual(
    [apu.pulse1.length.value, apu.pulse2.length.value, apu.triangle.length.value, apu.noise.length.value],
    [6, 5, 5, 6],
    'halted pulse 1 and noise stay at 6, pulse 2 and triangle decrement',
  );
  assert.equal(apu.readStatus() & 0x0f, 0x0f, '$4015 reports all four active length counters');

  // Clear the halt flags; the next $4017 5-step write is at odd cycle 3, so
  // the immediate half clock arrives 4 cycles later.
  apu.writeReg(0x4000, 0x00);
  apu.writeReg(0x400c, 0x00);
  apu.writeReg(0x4017, 0x80);
  apu.step(3);
  assert.deepEqual(
    [apu.pulse1.length.value, apu.pulse2.length.value, apu.triangle.length.value, apu.noise.length.value],
    [6, 5, 5, 6],
  );
  apu.step(1);
  assert.deepEqual(
    [apu.pulse1.length.value, apu.pulse2.length.value, apu.triangle.length.value, apu.noise.length.value],
    [5, 4, 4, 5],
    'unhalted channels decrement on the next half-frame clock',
  );

  // Disabling a channel forces its length counter to 0; re-enabling does not restore it.
  apu.writeReg(0x4015, 0x0e);
  assert.equal(apu.pulse1.length.value, 0);
  assert.equal(apu.readStatus() & 0x01, 0);
  apu.writeReg(0x4015, 0x0f);
  assert.equal(apu.pulse1.length.value, 0);
});

test('Round 9 DMC DMA stalls: active load and reload fetch cycles are charged to the CPU timeline', () => {
  const apu = new Apu();
  const reads = [];
  apu.readMemory = (addr) => {
    reads.push({ addr, cycle: apu.clock.cycles, stall: apu.dmc.lastDmaCycles });
    return 0xff;
  };
  apu.writeReg(0x4012, 0x01);
  apu.writeReg(0x4013, 0x01); // 17 bytes: one load + 16 reload fetches
  apu.writeReg(0x4010, 0x0f);
  apu.writeReg(0x4015, 0x10);
  assert.equal(reads.length, 0);
  apu.step(6);
  assert.equal(reads.length, 1);
  assert.equal(reads[0].cycle, 6);
  assert.equal(apu.takeCpuStallCycles(), 3, 'load DMA steals 3 CPU cycles on a get alignment');
  apu.step(54 * 121 - 6 + 4);
  assert.equal(reads.length, 17);
  assert.equal(reads[16].stall, 4, 'reload DMA steals 4 CPU cycles on a put alignment');
  assert.equal(apu.takeCpuStallCycles(), 16 * 4, 'all 16 reload stalls are reported');
  assert.equal(apu.dmc.dmaStallCyclesTotal, 67);

  // Through Nes, stolen DMC cycles advance CPU, PPU and APU together.
  const source = [
    'reset:',
    '  LDA #$0F',
    '  STA $4010',
    '  LDA #$00',
    '  STA $4012',
    '  STA $4013',
    '  LDA #$10',
    '  STA $4015',
    'loop:',
    '  INC $20',
    '  JMP loop',
  ].join('\n');
  const { rom } = assembleNesRom(source);
  const sys = new Nes(new NesCartridge(parseInes(rom)));
  let sawStall = false;
  let totalReturned = 0;
  const startCycles = sys.cpu.cycles;
  for (let i = 0; i < 30; i++) {
    const cycles = sys.step();
    totalReturned += cycles;
    if (sys.apu.dmc.dmaStallCyclesTotal > 0) sawStall = true;
  }
  assert.equal(sawStall, true, 'DMC load DMA ran while the CPU program executed');
  assert.equal(sys.apu.dmc.dmaStallCyclesTotal, 3);
  assert.equal(sys.apu.clock.cycles, sys.cpu.absoluteCycles, 'CPU and APU timelines stay aligned after the stolen cycles');
  assert.equal(totalReturned, sys.cpu.cycles - startCycles, 'Nes.step returns instruction cycles plus DMA stalls (excluding the 7 reset cycles)');
  assert.equal(sys.apu.takeCpuStallCycles(), 0, 'stall counter was consumed');
});

test('Round 9 APU state: legacy 5-step save state load does not clock length or sweep', () => {
  const apu = new Apu();
  apu.writeReg(0x4015, 0x0f);
  apu.writeReg(0x4000, 0x30);
  apu.writeReg(0x4001, 0x81);
  apu.writeReg(0x4002, 0x00);
  apu.writeReg(0x4003, 0x09); // period $100, length 254
  apu.writeReg(0x4007, 0x38);
  apu.writeReg(0x4017, 0x80);
  apu.step(20);
  const state = apu.saveState();
  const expected = {
    period: apu.pulse1.period,
    length1: apu.pulse1.length.value,
    length2: apu.pulse2.length.value,
    sweepDivider: apu.pulse1.sweep.divider,
  };
  // Simulate a legacy state that lacks the cycle-exact schedule fields.
  delete state.frameEventAt;
  delete state.frameIrqPreAt;
  delete state.frameIrqPostAt;
  delete state.framePendingValue;
  delete state.framePendingFireAt;
  const loaded = new Apu();
  loaded.loadState(state);
  assert.equal(loaded.frameMode5, true);
  assert.equal(loaded.pulse1.period, expected.period);
  assert.equal(loaded.pulse1.length.value, expected.length1);
  assert.equal(loaded.pulse2.length.value, expected.length2);
  assert.equal(loaded.pulse1.sweep.divider, expected.sweepDivider);
});

test('Round 9/34 mixer: MMC5 pulse outputs invert the pulse term and externalAudio supports numeric and object hooks', () => {
  assert.equal(mixChannels(0, 0, 0, 0, 0), 0);
  const legacy = mixChannels(15, 15, 0, 0, 0, 0);
  assert.equal(mixChannels(15, 15, 0, 0, 0, 0, 0, 0), legacy, 'extra zero args do not change legacy output');
  assert.equal(mixChannels(0, 0, 0, 0, 0, 0, 15, 15), -legacy, 'MMC5 pulses use the same curve with inverted polarity');
  const oneMmc5 = mixChannels(0, 0, 0, 0, 0, 0, 15, 0);
  assert.ok(oneMmc5 < 0);
  assert.equal(oneMmc5, -mixChannels(15, 0, 0, 0, 0, 0));
  assert.ok(mixChannels(0, 0, 0, 0, 0, 0, 15, 15) < mixChannels(0, 0, 0, 0, 0, 0, 15, 0));

  const apu = new Apu();
  const heldTriangle = apu.triangle.output;
  apu.externalAudio = () => 0x40;
  assert.equal(apu.mix(), mixChannels(0, 0, heldTriangle, 0, 0, 0x40), 'legacy numeric PCM hook stays compatible');
  apu.externalAudio = () => ({ pcm: 0x40, pulse1: 15, pulse2: 5 });
  assert.equal(apu.mix(), mixChannels(0, 0, heldTriangle, 0, 0, 0x40, 15, 5));
  apu.externalAudio = () => null;
  assert.equal(apu.mix(), mixChannels(0, 0, heldTriangle, 0, 0));
});
