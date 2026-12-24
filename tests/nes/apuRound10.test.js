import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Apu,
  FRAME_SEQUENCER_4_STEP_PERIOD,
  MIXER_MAX_TND_INDEX,
  MIXER_PCM_UNITS,
  MIXER_PULSE_TABLE,
  MIXER_TND_TABLE,
  mixChannels,
} from '../../systems/nes/Apu.js';
import { Cpu6502 } from '../../systems/nes/Cpu6502.js';
import { MemoryBus } from '../../core/MemoryBus.js';
import { Nes, NesCartridge, parseInes } from '../../systems/nes/index.js';
import { assembleNesRom } from '../helpers/fixtures.js';

function makeTraceCpu(origin = 0x8000) {
  const bus = new MemoryBus(0x10000);
  const ram = new Uint8Array(0x10000);
  let cpu = null;
  let observedWriteCycle = null;
  bus.map(0, 0xffff, {
    read: (offset) => ram[offset],
    write: (offset, address, value) => {
      ram[offset] = value;
      if (address === 0x4015) observedWriteCycle = cpu ? cpu.currentWriteCycle : null;
    },
  });
  ram[0xfffc] = origin & 0xff;
  ram[0xfffd] = (origin >> 8) & 0xff;
  ram[0xfffe] = 0x00;
  ram[0xffff] = 0x90;
  ram[0xfffa] = 0x00;
  ram[0xfffb] = 0x90;
  cpu = new Cpu6502(bus, { decimalMode: false });
  cpu.reset();
  return {
    bus,
    ram,
    cpu,
    getObservedWriteCycle: () => observedWriteCycle,
    setProgram(bytes) {
      ram.set(bytes, origin);
    },
  };
}

test('Round 10 CPU bus trace: instruction read/write cycle patterns and write-cycle anchor', () => {
  const { cpu, ram, setProgram, getObservedWriteCycle } = makeTraceCpu();
  // LDA #$10; STA $4015; INC $20; JSR $9000; RTS; PHA
  setProgram([
    0xa9, 0x10,
    0x8d, 0x15, 0x40,
    0xe6, 0x20,
    0x20, 0x00, 0x90,
    0x48,
  ]);
  ram.set([0x60], 0x9000); // RTS

  const traceOf = (start, count) => Array.from({ length: count }, (_, i) => cpu.busCycleAt(start + i));
  const base = cpu.cycleBase;
  assert.equal(base, 7, 'reset consumes 7 absolute cycles');
  assert.equal(cpu.cycles, 0, 'debugger tick counter stays zero-based');

  assert.equal(cpu.busCycleAt(base - 1), undefined, 'no bus history before the first instruction');
  cpu.step(); // LDA #$10, 2 cycles, all reads
  assert.equal(cpu.cycles, 2);
  assert.deepEqual(traceOf(base + 0, 2), ['read', 'read']);

  cpu.step(); // STA $4015, 4 cycles: R R R W
  assert.equal(cpu.cycles, 6);
  assert.deepEqual(traceOf(base + 2, 4), ['read', 'read', 'read', 'write']);
  assert.equal(getObservedWriteCycle(), base + 5, 'STA write cycle is start + 3 while on the bus');
  assert.equal(cpu.lastWriteCycle, base + 5);
  assert.equal(ram[0x4015], 0x10, 'write reached the bus');

  cpu.step(); // INC $20, 5 cycles: R R R W W (RMW read + two writes)
  assert.equal(cpu.cycles, 11);
  assert.deepEqual(traceOf(base + 6, 5), ['read', 'read', 'read', 'write', 'write']);

  cpu.step(); // JSR $9000, 6 cycles: R R R W W R (two stack pushes)
  assert.equal(cpu.cycles, 17);
  assert.deepEqual(traceOf(base + 11, 6), ['read', 'read', 'read', 'write', 'write', 'read']);

  cpu.step(); // RTS, 6 cycles, all reads
  assert.equal(cpu.cycles, 23);
  assert.deepEqual(traceOf(base + 17, 6), ['read', 'read', 'read', 'read', 'read', 'read']);
  assert.equal(cpu.pc, 0x800a);

  cpu.step(); // PHA, 3 cycles: R R W
  assert.equal(cpu.cycles, 26);
  assert.deepEqual(traceOf(base + 23, 3), ['read', 'read', 'write']);

  // Interrupt entry has two dummy reads, three pushes and two vector reads.
  cpu.p = 0x24; // I set, U set
  cpu.irqLine = true;
  cpu.step(); // IRQ masked by I
  const maskedStart = cpu.cycles;
  cpu.p &= ~0x04; // clear I so the next step services the IRQ
  cpu.step();
  assert.deepEqual(traceOf(maskedStart, 7), ['read', 'read', 'write', 'write', 'write', 'read', 'read']);
  assert.equal(cpu.pc, 0x9000);

  // History is bounded: old cycles expire, save/load clears stale bus history.
  const state = cpu.saveState();
  assert.equal(state.lastWriteCycle, cpu.lastWriteCycle);
  cpu.loadState(state);
  assert.equal(cpu.busCycleAt(maskedStart), undefined, 'bus history is cleared on state load');
});

test('Round 10 DMC DMA bus phase: halt retries on CPU write cycles and aligns to get/put', () => {
  // Without a source (standalone) the old read/parity alignment is kept.
  const plain = new Apu();
  const plainReads = [];
  plain.readMemory = () => {
    plainReads.push(plain.clock.cycles);
    return 0xff;
  };
  plain.writeReg(0x4010, 0x0f);
  plain.writeReg(0x4013, 0x00);
  plain.writeReg(0x4015, 0x10);
  plain.step(6);
  assert.deepEqual(plainReads, [6]);
  assert.equal(plain.dmc.lastDmaCycles, 3);

  // A load DMA that attempts to halt on a CPU write cycle waits one cycle.
  // Cycle 4 is a write, cycle 5 is a put-phase read: halt on put -> 4 stalls.
  const apu = new Apu();
  const reads = [];
  apu.readMemory = (addr) => {
    reads.push({ addr, cycle: apu.clock.cycles, halt: apu.dmc.dmaHaltAt, stall: apu.dmc.lastDmaCycles });
    return 0xff;
  };
  apu.writeReg(0x4010, 0x0f);
  apu.writeReg(0x4012, 0x01);
  apu.writeReg(0x4013, 0x00);
  apu.setBusPhaseSource((cycle) => (cycle === 4 ? 'write' : 'read'));
  apu.writeReg(0x4015, 0x10);
  assert.equal(apu.dmc.dmaReadyAt, 4, 'load DMA is scheduled on the get cycle');
  apu.step(10);
  assert.equal(reads.length, 1);
  assert.equal(reads[0].cycle, 8, 'halt at 5 + dummy 6 + alignment 7 + get 8');
  assert.equal(reads[0].halt, 5, 'write cycle 4 failed, retry on cycle 5');
  assert.equal(reads[0].stall, 4, 'put-phase halt needs the alignment cycle');
  assert.equal(apu.dmc.dmaHaltAt, null, 'halt latch clears after the fetch');
  assert.equal(apu.takeCpuStallCycles(), 4, 'only the 4 DMA cycles are stalls');
  assert.equal(apu.dmc.dmaStallCyclesTotal, 4);

  // Two write cycles delay the halt to a get cycle: 3 stalls, same fetch cycle.
  const twoWrites = new Apu();
  const reads2 = [];
  twoWrites.readMemory = () => {
    reads2.push({ cycle: twoWrites.clock.cycles, halt: twoWrites.dmc.dmaHaltAt, stall: twoWrites.dmc.lastDmaCycles });
    return 0xff;
  };
  twoWrites.writeReg(0x4010, 0x0f);
  twoWrites.writeReg(0x4013, 0x00);
  twoWrites.setBusPhaseSource((cycle) => (cycle === 4 || cycle === 5 ? 'write' : 'read'));
  twoWrites.writeReg(0x4015, 0x10);
  twoWrites.step(10);
  assert.equal(reads2.length, 1);
  assert.equal(reads2[0].halt, 6);
  assert.equal(reads2[0].stall, 3);
  assert.equal(reads2[0].cycle, 8);
  assert.equal(twoWrites.takeCpuStallCycles(), 3);

  // Reload DMA schedules on a put cycle; an odd write delay flips it to a
  // get-phase halt and reduces the cost from 4 to 3 stalls.
  const reload = new Apu();
  const reloadReads = [];
  reload.readMemory = () => {
    reloadReads.push({ cycle: reload.clock.cycles, halt: reload.dmc.dmaHaltAt, stall: reload.dmc.lastDmaCycles });
    return 0xff;
  };
  reload.step(2);
  reload.dmc.enabled = true;
  reload.dmc.bufferValid = false;
  reload.dmc.bytesRemaining = 4;
  reload.setBusPhaseSource((cycle) => (cycle === 3 ? 'write' : 'read'));
  assert.equal(reload.dmc.requestBufferFetch('reload'), true);
  assert.equal(reload.dmc.dmaReadyAt, 3, 'next put cycle after clock 2');
  reload.step(5);
  assert.equal(reloadReads.length, 1);
  assert.equal(reloadReads[0].halt, 4, 'put cycle 3 is a write -> retry on get cycle 4');
  assert.equal(reloadReads[0].stall, 3);
  assert.equal(reloadReads[0].cycle, 6);
  assert.equal(reload.takeCpuStallCycles(), 3);

  // Configurable get/put phase: with odd cycles as get, a write at clock 0
  // schedules the load DMA 3 cycles later on get cycle 3.
  const oddGet = new Apu();
  oddGet.getOnEvenCycles = false;
  const oddReads = [];
  oddGet.readMemory = () => {
    oddReads.push(oddGet.clock.cycles);
    return 0xff;
  };
  oddGet.writeReg(0x4010, 0x0f);
  oddGet.writeReg(0x4013, 0x00);
  oddGet.writeReg(0x4015, 0x10);
  assert.equal(oddGet.dmc.dmaReadyAt, 3);
  oddGet.step(5);
  assert.deepEqual(oddReads, [5], 'get cycle 3 -> halt+dummy+get at 5');
  assert.equal(oddGet.dmc.lastDmaCycles, 3);
});

test('Round 10 DMC DMA integration: Nes CPU bus trace anchors $4015 loads and clears write retries', () => {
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

  let writeAnchor = null;
  for (let i = 0; i < 30; i++) {
    sys.step();
    if (writeAnchor === null && sys.apu.dmc.bytesRemaining > 0 && sys.cpu.lastWriteCycle !== null) {
      writeAnchor = sys.cpu.lastWriteCycle;
    }
  }
  assert.ok(writeAnchor !== null, 'STA $4015 executed');
  assert.equal(sys.apu.dmc.dmaStallCyclesTotal, 3, 'load DMA ran with the real get/put phase');
  assert.equal(sys.apu.clock.cycles, sys.cpu.absoluteCycles, 'CPU and APU timelines stay aligned');

  // Real write-cycle collision: the 7-cycle reset shifts every instruction by
  // an odd cycle count, so the source carries one 3-cycle BIT $00 parity pad
  // (old anchor 28 -> new absolute anchor 38, even). STA $4015 at cycle 38
  // schedules its load DMA to attempt a halt on cycle 42, which is the write
  // cycle of the following STA $0200. The halt fails, retries on put cycle 43
  // and costs 4 stalls (read completes at cycle 46) instead of 3.
  const collisionSource = [
    'reset:',
    '  SEI',
    '  LDA #$0F',
    '  STA $4010',
    '  LDA #$00',
    '  STA $4012',
    '  STA $4013',
    '  LDA #$00',
    '  BEQ skip',
    '  NOP',
    'skip:',
    '  BIT $00',
    '  LDA #$10',
    '  STA $4015', // write cycle 38 (even)
    '  STA $0200', // write cycle 42 collides with the DMA halt attempt
    '  NOP',
    'loop:',
    '  JMP loop',
  ].join('\n');
  const collision = new Nes(new NesCartridge(parseInes(assembleNesRom(collisionSource).rom)));
  const collisionReads = [];
  const origRead = collision.apu.readMemory;
  collision.apu.readMemory = (address) => {
    collisionReads.push({ address, cycle: collision.apu.clock.cycles, halt: collision.apu.dmc.dmaHaltAt });
    return origRead(address);
  };
  let sawAnchor = null;
  for (let i = 0; i < 20; i++) {
    collision.step();
    if (sawAnchor === null && collision.apu.dmc.dmaPending) sawAnchor = collision.cpu.lastWriteCycle;
  }
  assert.equal(sawAnchor, 38, '$4015 write cycle captured from the real CPU');
  assert.equal(collision.apu.dmc.dmaStallCyclesTotal, 4, 'write-cycle halt failure added the alignment cycle');
  assert.equal(collision.apu.dmc.lastDmaCycles, 4);
  assert.deepEqual(collisionReads, [{ address: 0xc000, cycle: 46, halt: 43 }]);
  assert.equal(collision.apu.clock.cycles, collision.cpu.absoluteCycles, 'stalled timeline stays aligned');
});

test('Round 10 frame counter: power-on three-cycle window, CPU-anchored $4017 delay and inhibit', () => {
  const apu = new Apu();
  const window = [];
  for (let i = 0; i < 29840; i++) {
    apu.step(1);
    if (apu.frameIrq && apu.clock.cycles < 29840) {
      window.push(apu.clock.cycles);
      apu.readStatus();
    }
  }
  assert.deepEqual(window, [29828, 29829, 29830], 'power-on IRQ flag spans 29828-29830');

  // $4017 write anchored at an odd CPU write cycle gets the 4-cycle delay.
  const anchored = new Apu();
  anchored.setCpuCycleProvider(() => 3);
  anchored.writeReg(0x4017, 0x00);
  assert.equal(anchored.framePendingFireAt, 7, 'odd write cycle -> reset 4 CPU cycles later');
  anchored.step(7);
  assert.equal(anchored.frameResetAt, 7);
  // Step 1 clocks at reset + 7456, step 4 clocks at reset + 29828, IRQ window
  // starts one cycle earlier at reset + 29827.
  const events = [];
  const q = anchored.clockQuarterFrame.bind(anchored);
  const h = anchored.clockHalfFrame.bind(anchored);
  anchored.clockQuarterFrame = () => {
    events.push(['Q', anchored.clock.cycles]);
    q();
  };
  anchored.clockHalfFrame = () => {
    events.push(['H', anchored.clock.cycles]);
    h();
  };
  anchored.step(29830);
  assert.deepEqual(events.filter((e) => e[1] < 7 + 29830), [
    ['Q', 7 + 7456],
    ['Q', 7 + 14912],
    ['H', 7 + 14912],
    ['Q', 7 + 22370],
    ['Q', 7 + 29828],
    ['H', 7 + 29828],
  ]);
  assert.equal(anchored.clock.cycles, 7 + 29830);

  // Even write cycle uses the 3-cycle delay.
  const even = new Apu();
  even.setCpuCycleProvider(() => 2);
  even.writeReg(0x4017, 0x00);
  assert.equal(even.framePendingFireAt, 5);

  // Inhibit ($40): flag readable on pre and step-4, cleared at post.
  const inh = new Apu();
  inh.writeReg(0x4017, 0x40); // write at cycle 0 even -> reset at 3
  inh.step(29830); // 29830: power-on write's window would start, but reset at 3 shifts to 29830? verify below
  // write at 0 -> reset at 3 -> window starts at 3 + 29827 = 29830
  assert.equal(inh.frameIrq, true, 'inhibited flag readable at pre cycle');
  assert.equal(inh.irqLine, false, 'IRQ line stays low while inhibited');
  inh.step(1);
  assert.equal(inh.frameIrq, true, 'inhibited flag readable at step 4');
  inh.step(1);
  assert.equal(inh.frameIrq, false, 'post cycle clears the readable flag when inhibited');
  inh.step(FRAME_SEQUENCER_4_STEP_PERIOD);
  assert.equal(inh.frameIrq, false);
});

test('Round 10/34 mixer: measured LUT curve, inverted MMC5 pulses/pulse-PCM channel', () => {
  assert.equal(mixChannels(0, 0, 0, 0, 0), 0);
  assert.equal(MIXER_PULSE_TABLE[0], 0);
  assert.equal(MIXER_TND_TABLE[0], 0);
  assert.equal(MIXER_PULSE_TABLE.length, 61);
  assert.equal(MIXER_MAX_TND_INDEX, 202);

  const pulse = (n) => (n === 0 ? 0 : 95.52 / (8128 / n + 100));
  const tnd = (index) => (index === 0 ? 0 : 163.67 / (24329 / index + 100));

  // APU pulse branch: sum 0..30 positive.
  for (let sum = 1; sum <= 30; sum++) {
    const out = mixChannels(sum, 0, 0, 0, 0);
    assert.ok(Math.abs(out - pulse(sum)) < 1e-12, `pulse sum ${sum}`);
  }
  // MMC5 pulses use the same curve and weight but invert polarity.
  for (let sum = 1; sum <= 30; sum++) {
    const out = mixChannels(0, 0, 0, 0, 0, 0, Math.min(15, sum), Math.max(0, sum - 15));
    assert.ok(Math.abs(out + pulse(sum)) < 1e-12, `MMC5 pulse sum ${sum}`);
  }
  assert.equal(mixChannels(15, 15, 0, 0, 0, 0, 15, 15), 0, 'equal APU/MMC5 pulse sums cancel');
  assert.ok(Math.abs(mixChannels(0, 0, 0, 0, 0, 0, 15, 15) + pulse(30)) < 1e-12);

  // TND branch: index 3*triangle + 2*noise + dmc.
  for (const [t, n, d] of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [15, 0, 0], [0, 15, 0], [0, 0, 127], [7, 5, 33], [15, 15, 127]]) {
    const expected = tnd(3 * t + 2 * n + d);
    assert.ok(Math.abs(mixChannels(0, 0, t, n, d) - expected) < 1e-12, `tnd ${t}/${n}/${d}`);
  }
  assert.ok(Math.abs(mixChannels(0, 0, 15, 0, 0) - MIXER_TND_TABLE[45]) < 1e-12);
  const all = mixChannels(15, 15, 15, 15, 127);
  assert.ok(Math.abs(all - (pulse(30) + tnd(202))) < 1e-12);
  assert.ok(all > 0.99 && all < 1.0001);

  // MMC5 PCM is inverted linear 8-bit with 2x DMC full-scale (128 ~ DMC full).
  assert.ok(Math.abs(MIXER_PCM_UNITS - 254) < 1e-12);
  assert.ok(Math.abs(mixChannels(0, 0, 0, 0, 0, 255) + 2 * tnd(127)) < 1e-12);
  assert.ok(Math.abs(mixChannels(0, 0, 0, 0, 0, 64) + (64 / 255) * 2 * MIXER_TND_TABLE[127]) < 1e-12);
  const lowPcm = mixChannels(0, 0, 0, 0, 0, 64);
  const midPcm = mixChannels(0, 0, 0, 0, 0, 128);
  const highPcm = mixChannels(0, 0, 0, 0, 0, 255);
  assert.ok(lowPcm < 0 && midPcm < lowPcm && highPcm < midPcm, 'PCM curve is negative and monotonic');

  // Combined pulse + TND + PCM + both MMC5 pulses stays consistent with the tables.
  const combined = mixChannels(10, 20, 5, 3, 40, 100, 15, 7);
  const expectedCombined =
    pulse(10 + 20) +
    tnd(3 * 5 + 2 * 3 + 40) -
    pulse(15 + 7) -
    (100 / 255) * 2 * MIXER_TND_TABLE[127];
  assert.ok(Math.abs(combined - expectedCombined) < 1e-12);

  // Legacy 5/6 argument calls keep working without MMC5 channels.
  const legacy = mixChannels(15, 15, 15, 15, 127);
  assert.equal(mixChannels(15, 15, 15, 15, 127, 0, 0, 0), legacy);
});

test('Round 10 APU save state keeps get/put phase, DMC halt fields and anchored frame schedule', () => {
  const apu = new Apu();
  apu.getOnEvenCycles = false;
  apu.setCpuCycleProvider(() => 5);
  apu.writeReg(0x4017, 0x00);
  apu.writeReg(0x4010, 0x0f);
  apu.writeReg(0x4013, 0x00);
  apu.writeReg(0x4015, 0x10);
  apu.step(1);
  const state = apu.saveState();
  const loaded = new Apu();
  loaded.loadState(state);
  assert.equal(loaded.getOnEvenCycles, false);
  assert.equal(loaded.framePendingFireAt, apu.framePendingFireAt);
  assert.equal(loaded.dmc.dmaReadyAt, apu.dmc.dmaReadyAt);
  assert.equal(loaded.dmc.dmaType, 'load');
  assert.equal(loaded.frameResetAt, apu.frameResetAt);
  // With odd-cycle get phase the pending load DMA still completes in 3 cycles.
  loaded.readMemory = () => 0xff;
  loaded.step(20);
  assert.equal(loaded.dmc.bytesRemaining, 0);
  assert.equal(loaded.dmc.lastDmaCycles, 3);
});
