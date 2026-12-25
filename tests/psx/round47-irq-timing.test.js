import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PsxSystem } from '../../systems/psx/System.js';
import {
  Gpu,
  GPU_SCANLINE_CPU_CYCLES,
  GPU_SCANLINES_NTSC,
  GPU_VBLANK_START_LINE,
  GPU_FRAME_CPU_CYCLES,
} from '../../systems/psx/Gpu.js';
import {
  PsxTimers,
  DOT_CLOCK_DIVIDER_BY_WIDTH,
  DOT_CLOCK_VIDEO_DENOMINATOR,
  DOT_CLOCK_VIDEO_NUMERATOR,
} from '../../systems/psx/Timers.js';
import {
  PsxIntc,
  INTC_PRIORITY_ORDER,
  INTC_SOURCE,
  INTC_VALID_MASK,
} from '../../systems/psx/Interrupt.js';
import { INTC_SAVE_STATE_VERSION } from '../../systems/psx/Interrupt.js';
import { assembleMips, parseHex } from '../../systems/psx/tools/asm-mips.js';
import {
  ROUND47_TEST_SOURCES,
  ROUND47_OUT_DIR,
  ROUND47_LOG_BASE,
  ROUND47_MARKER_VALUE,
  ROUND47_OT_ADDR,
  buildRound47TestBinaries,
} from '../../systems/psx/tools/psx-round47-test-bins.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROGRAMS_DIR = join(HERE, 'programs');
const DBG_IRQ_HASH = '2a589ae1f2fa2a6328223ff195a29c9244bec633dca49139f6f231e1d79c0eb2';

function selfLoopProgram() {
  return assembleMips(`.org 0x80000000
_loop:
  j _loop
  nop
`, { origin: 0x80000000 });
}

function loadSelfLoop(options = {}) {
  const sys = new PsxSystem({ rewind: false, ...options });
  const bin = selfLoopProgram();
  sys.bus.loadWords(bin.origin, bin.words);
  sys.cpu.pc = bin.origin;
  return sys;
}

function runIrqProgram() {
  const bin = parseHex(readFileSync(join(PROGRAMS_DIR, 'dbg-irq.hex'), 'utf8'));
  const sys = new PsxSystem({ rewind: false });
  sys.bus.loadWords(bin.origin, bin.words);
  sys.cpu.pc = bin.origin;
  const steps = sys.runUntilHalt(700000);
  const log = (offset) => sys.bus.read32(ROUND47_LOG_BASE + offset) >>> 0;
  return {
    sys,
    steps,
    log,
    order: [0, 1, 2, 3, 4].map((i) => log(0x20 + i * 4)),
    masks: [0, 1, 2, 3, 4].map((i) => log(0x40 + i * 4)),
  };
}

test('Round 47 test programs: dbg-irq.hex and dbg-cpuot.hex match the generator', () => {
  assert.deepEqual(Object.keys(ROUND47_TEST_SOURCES), ['dbg-irq.hex', 'dbg-cpuot.hex']);
  const built = buildRound47TestBinaries();
  assert.equal(ROUND47_OUT_DIR, PROGRAMS_DIR);
  for (const [file, binary] of Object.entries(built)) {
    const target = join(PROGRAMS_DIR, file);
    assert.equal(readFileSync(target, 'utf8'), binary.hex, `${file} is up to date (run node systems/psx/tools/psx-round47-test-bins.js)`);
  }
  const dbgFiles = readdirSync(PROGRAMS_DIR).filter((name) => name.startsWith('dbg-') && name.endsWith('.hex'));
  assert.equal(dbgFiles.length, 5);
});

test('Round 47 GPU timing: 263x2154 scanlines, VBlank pulse exactly at line 240, frame wrap', () => {
  assert.equal(GPU_SCANLINES_NTSC, 263);
  assert.equal(GPU_VBLANK_START_LINE, 240);
  assert.equal(GPU_SCANLINE_CPU_CYCLES, 2154);
  assert.equal(GPU_FRAME_CPU_CYCLES, 263 * 2154);
  const gpu = new Gpu();
  assert.deepEqual(
    { scanline: gpu.getTiming().scanline, lineCycle: gpu.getTiming().lineCycle, inVblank: gpu.getTiming().inVblank },
    { scanline: 0, lineCycle: 0, inVblank: false },
  );

  const before = gpu.tick(GPU_VBLANK_START_LINE * GPU_SCANLINE_CPU_CYCLES - 1);
  assert.equal(before.vblankPulses, 0);
  assert.equal(before.scanline, 239);
  assert.equal(gpu.getTiming().lineCycle, 2153);
  assert.equal(gpu.getTiming().inVblank, false);
  assert.equal(gpu.getTiming().vblankCount, 0);

  const atVblank = gpu.tick(1);
  assert.equal(atVblank.vblankPulses, 1, 'VBlank pulse starts at line 240, not line 239');
  assert.equal(atVblank.scanline, 240);
  assert.equal(gpu.getTiming().lineCycle, 0);
  assert.equal(gpu.getTiming().inVblank, true);
  assert.equal(gpu.getTiming().vblankCount, 1);

  // One full frame later (263 lines) the pulse occurs exactly once again.
  const nextFrame = gpu.tick(GPU_FRAME_CPU_CYCLES);
  assert.equal(nextFrame.vblankPulses, 1);
  assert.equal(nextFrame.scanline, 240);
  assert.equal(gpu.getTiming().vblankCount, 2);
  assert.equal(gpu.getTiming().frameCount, 1);
  assert.equal(gpu.getTiming().lineCycle, 0);

  // No pulse at other lines within a frame.
  const quiet = new Gpu();
  const events = quiet.tick(GPU_VBLANK_START_LINE * GPU_SCANLINE_CPU_CYCLES - 1);
  assert.equal(events.vblankPulses, 0);
  assert.equal(quiet.getTiming().scanline, 239);
});

test('Round 47 GPU IRQ1: GP0(1Fh) sets GPUSTAT.24 and INTC source 1, GP1(02h)/GP1(00h) clear the line', () => {
  const sys = new PsxSystem({ rewind: false });
  sys.intc.write32(4, 1 << INTC_SOURCE.GPU);
  assert.equal(sys.gpu.irq, false);
  assert.equal(sys.intc.lineStates[INTC_SOURCE.GPU], 0);

  sys.gpu.writeGp0(0x1f000000); // GP0(1Fh) GPU IRQ request
  assert.equal(sys.gpu.irq, true);
  assert.equal((sys.gpu.read32(4) & 0x01000000) >>> 0, 0x01000000);
  assert.equal(sys.intc.lineStates[INTC_SOURCE.GPU], 1);
  assert.equal((sys.intc.iStat & (1 << INTC_SOURCE.GPU)) !== 0, true);
  assert.deepEqual(sys.intc.getPendingSources(), [INTC_SOURCE.GPU]);
  assert.equal(sys.cpu.cop0[13] & 0x0400, 0x0400, 'Cause.IP2 follows I_STAT & I_MASK');

  sys.gpu.writeGp1(0x02000000); // GP1(02h) acknowledge GPU IRQ
  assert.equal(sys.gpu.irq, false);
  assert.equal(sys.intc.lineStates[INTC_SOURCE.GPU], 0);
  assert.equal((sys.gpu.read32(4) & 0x01000000) >>> 0, 0);
  assert.deepEqual(sys.intc.getPendingSources(), [INTC_SOURCE.GPU], 'I_STAT bit stays pending until acked');

  sys.intc.write32(0, 0);
  assert.deepEqual(sys.intc.getPendingSources(), []);
  sys.gpu.writeGp0(0x1f000000);
  assert.deepEqual(sys.intc.getPendingSources(), [INTC_SOURCE.GPU], 'a new rising edge raises source 1 again');

  sys.gpu.writeGp1(0x00000000); // GP1(00h) reset also clears the IRQ flag/line
  assert.equal(sys.gpu.irq, false);
  assert.equal((sys.gpu.read32(4) & 0x01000000) >>> 0, 0);
  assert.equal(sys.intc.lineStates[INTC_SOURCE.GPU], 0);
  assert.equal(sys.intc.updateCpu(), true, 'pending I_STAT bit stays until software clears it');
  sys.intc.write32(0, 0);
  assert.equal(sys.intc.updateCpu(), false);
});

test('Round 47 VBlank wiring: System step pulses INTC source 0 at the line 239 -> 240 boundary', () => {
  const sys = loadSelfLoop();
  sys.intc.write32(4, 1 << INTC_SOURCE.VBLANK);
  sys.gpu.scanline = GPU_VBLANK_START_LINE - 1;
  sys.gpu.lineCycle = GPU_SCANLINE_CPU_CYCLES - 1;
  sys.gpu.vblankCount = 0;
  assert.equal(sys.intc.lineStates[INTC_SOURCE.VBLANK], 0);
  sys.step();
  assert.equal(sys.gpu.getTiming().scanline, GPU_VBLANK_START_LINE);
  assert.equal(sys.gpu.getTiming().lineCycle, 0);
  assert.equal(sys.gpu.getTiming().vblankCount, 1);
  assert.equal(sys.intc.lineStates[INTC_SOURCE.VBLANK], 0, 'VBlank is a pulse edge, not a held level');
  assert.equal((sys.intc.iStat & (1 << INTC_SOURCE.VBLANK)) !== 0, true);
  assert.deepEqual(sys.intc.getPendingSources(), [INTC_SOURCE.VBLANK]);

  // Clearing I_STAT does not re-trigger while the source line is low.
  sys.intc.write32(0, 0x7fe);
  sys.step();
  assert.equal((sys.intc.iStat & 1) !== 0, false);
  assert.equal(sys.cpu.lastException, null, 'IEc=0 so IP2 does not enter an exception');
});

test('Round 47 timer clock modes: dotclock/hblank use GPU events, sysclk/8 uses CPU cycles', () => {
  const timers = new PsxTimers();
  timers.write32(8, 100);
  timers.write32(4, 0x0158); // T0 dotclock | ZRET | CMP | REPT
  timers.write32(0x18, 100);
  timers.write32(0x14, 0x0158); // T1 hblank | ZRET | CMP | REPT
  timers.write32(0x28, 100);
  timers.write32(0x24, 0x0258); // T2 sysclk/8 | ZRET | CMP | REPT

  timers.tick(400, { dotTicks: 23, hblankTicks: 7, vblankPulses: 0 });
  assert.equal(timers.timers[0].counter, 23, 'T0 counts GPU dot ticks');
  assert.equal(timers.timers[1].counter, 7, 'T1 counts GPU hblank ticks');
  assert.equal(timers.timers[2].counter, 50, 'T2 counts CPU cycles / 8');
  assert.equal(timers.dotAccumulator, 0, 'GPU events replace the internal dot accumulator');
  assert.equal(timers.hblankAccumulator, 0, 'GPU events replace the internal hblank accumulator');

  timers.tick(200, { dotTicks: 11, hblankTicks: 3, vblankPulses: 0 });
  assert.equal(timers.timers[0].counter, 34);
  assert.equal(timers.timers[1].counter, 10);
  assert.equal(timers.timers[2].counter, 75);
});

test('Round 47 timer IRQ timing: exact first IRQ cycle follows GPU dotclock/hblank and sysclk/8', () => {
  const sys = loadSelfLoop();
  // Width 256 (GP1(08h) reset display mode 0) -> dotclock divider N=10.
  sys.timers.write32(8, 100);
  sys.timers.write32(4, 0x0158);
  sys.timers.write32(0x18, 1);
  sys.timers.write32(0x14, 0x0158);
  sys.timers.write32(0x28, 1);
  sys.timers.write32(0x24, 0x0258);
  sys.intc.write32(4, 0x70);
  const first = {};
  for (let step = 1; step <= 2200; step++) {
    sys.step();
    for (const [bit, name] of [[4, 'T0'], [5, 'T1'], [6, 'T2']]) {
      if (first[name] === undefined && (sys.intc.iStat & (1 << bit)) !== 0) first[name] = step;
    }
  }
  const expectedT0 = Math.ceil((100 * DOT_CLOCK_VIDEO_DENOMINATOR * DOT_CLOCK_DIVIDER_BY_WIDTH[256]) / DOT_CLOCK_VIDEO_NUMERATOR);
  assert.equal(first.T2, 8, 'Timer2 sysclk/8 target 1 fires after 8 CPU cycles');
  assert.equal(first.T0, expectedT0, `Timer0 dotclock target 100 fires after ${expectedT0} CPU cycles`);
  assert.equal(first.T0, 631);
  assert.equal(first.T1, 2154, 'Timer1 hblank target 1 fires at the first GPU line boundary');
  assert.equal(sys.gpu.getTiming().scanline, 1);
  assert.equal(sys.gpu.getTiming().lineCycle, 2200 - 2154);
  assert.equal(sys.cpu.lastException, null);
  assert.equal((sys.intc.iStat & 0x70) >>> 0, 0x70);

  // Width 320 changes the dotclock divider to N=8: same target fires earlier.
  const wide = loadSelfLoop();
  wide.gpu.writeGp1(0x08000001); // 320x240 display mode
  wide.timers.write32(8, 100);
  wide.timers.write32(4, 0x0158);
  wide.intc.write32(4, 1 << 4);
  let wideStep = null;
  for (let step = 1; step <= 700 && wideStep === null; step++) {
    wide.step();
    if ((wide.intc.iStat & (1 << 4)) !== 0) wideStep = step;
  }
  const expectedWide = Math.ceil((100 * DOT_CLOCK_VIDEO_DENOMINATOR * DOT_CLOCK_DIVIDER_BY_WIDTH[320]) / DOT_CLOCK_VIDEO_NUMERATOR);
  assert.equal(wideStep, expectedWide);
  assert.ok(wideStep < expectedT0, '320px dotclock (N=8) is faster than 256px (N=10)');
});

test('Round 47 INTC priority: pending sources are served in ascending I_STAT bit order and restored exactly', () => {
  assert.equal(Object.isFrozen(INTC_PRIORITY_ORDER), true);
  assert.deepEqual(INTC_PRIORITY_ORDER, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const intc = new PsxIntc();
  intc.write32(4, 0x73); // enable VBlank, GPU, Timer0/1/2
  for (const source of [6, 4, 1, 5, 0]) intc.setLine(source, true);
  assert.equal(intc.iStat, 0x73);
  assert.deepEqual(intc.getPendingSources(), [0, 1, 4, 5, 6]);
  assert.equal(intc.getHighestPriorityPending(), 0);
  assert.equal(intc.irqLine, true);
  assert.equal(intc.getPendingSources(false).join(','), '0,1,4,5,6');

  // Unmasked sources are ordered the same way, but excluded from masked lookups.
  intc.setLine(2, true);
  intc.setLine(10, true);
  assert.deepEqual(intc.getPendingSources(), [0, 1, 4, 5, 6]);
  assert.deepEqual(intc.getPendingSources(false), [0, 1, 2, 4, 5, 6, 10]);

  // Acknowledge one source at a time in priority order.
  intc.write32(0, 0x7fe); // clear bit 0 only
  assert.deepEqual(intc.getPendingSources(), [1, 4, 5, 6]);
  assert.equal(intc.getHighestPriorityPending(), 1);
  intc.write32(0, 0x7fd); // clear bit 1
  assert.deepEqual(intc.getPendingSources(), [4, 5, 6]);
  assert.equal(intc.getHighestPriorityPending(), 4);
  intc.write32(0, 0);
  assert.deepEqual(intc.getPendingSources(), []);
  assert.equal(intc.getHighestPriorityPending(), null);
  assert.equal((intc.iStat & ~INTC_VALID_MASK) >>> 0, 0);

  // Edge behaviour: while a line stays high, clearing I_STAT does not set it again.
  assert.equal(intc.lineStates[4], 1);
  intc._driveCpu();
  assert.equal((intc.iStat & (1 << 4)) !== 0, false);
  intc.setLine(4, false);
  intc.setLine(4, true);
  assert.equal((intc.iStat & (1 << 4)) !== 0, true);

  // Save state keeps I_STAT, I_MASK, line levels and diagnostics; load restores them without a new edge.
  const saved = intc.saveState();
  assert.equal(saved.block, 'intc');
  assert.equal(saved.version, INTC_SAVE_STATE_VERSION);
  const restored = new PsxIntc();
  restored.setLine(3, true);
  assert.equal(restored.loadState(saved), true);
  assert.deepEqual(restored.saveState(), saved);
  assert.equal(restored.irqLine, intc.irqLine);
  assert.equal(restored.irqEdges, intc.irqEdges);
  assert.equal(restored.loadState(null), false);
  assert.throws(() => restored.loadState({ block: 'timers', version: 1, state: {} }), /Unsupported PSX save-state block/);
  assert.throws(() => restored.loadState({ block: 'intc', version: 2, state: {} }), /Unsupported INTC save-state version 2 \(max 1\)/);
});

test('Round 47 dbg-irq.hex golden: VBlank/GPU/Timer order 0,1,4,5,6 with pending masks and counters', () => {
  const first = runIrqProgram();
  const { sys, steps, log } = first;
  assert.equal(sys.isSelfJump(), true, 'dbg-irq halts');
  assert.equal(sys.cpu.lastException.code, 0, 'only handled interrupt exceptions occurred');
  assert.equal(steps, 517294);
  assert.equal(log(0x00), 1, 'pass word');
  assert.equal(log(0x04), ROUND47_MARKER_VALUE, 'marker 600Dh');

  // Golden exit values sampled at the VBlank wakeup (line 240).
  assert.equal(log(0x08), 0x73, 'I_STAT at VBlank exit: VBlank+GPU+Timer0/1/2 pending');
  assert.equal(log(0x0c), 0x79e, 'Timer0 dotclock counter at exit');
  assert.equal(log(0x10), 0x9, 'Timer1 hblank counter at exit');
  assert.equal(log(0x14), 0x1208, 'Timer2 sysclk/8 counter at exit');
  assert.equal(log(0x18), 0x01000000, 'GPUSTAT.24 GPU IRQ latch set before acknowledge');
  assert.equal(log(0x1c), 5, 'five handler entries, one per source');
  assert.deepEqual(first.order, [0, 1, 4, 5, 6], 'service order: VBlank, GPU, Timer0, Timer1, Timer2');
  assert.deepEqual(first.masks.map((m) => `0x${m.toString(16)}`), ['0x73', '0x72', '0x70', '0x60', '0x40']);

  // The program exits at line 240 and drains all sources before halting.
  assert.equal(sys.intc.iStat, 0);
  assert.equal(sys.intc.iMask, 0x73);
  assert.equal((sys.gpu.read32(4) & 0x01000000) >>> 0, 0, 'handler acknowledged GPU IRQ1 via GP1(02h)');
  const timing = sys.gpu.getTiming();
  assert.equal(timing.scanline, 240);
  assert.equal(timing.lineCycle, 334);
  assert.equal(timing.inVblank, true);
  assert.equal(timing.vblankCount, 1, 'exactly one VBlank pulse in the run');
  assert.equal(timing.frameCount, 0);
  assert.equal(sys.getFrameHash(), DBG_IRQ_HASH);

  // Deterministic replay produces the same step count, log and hash.
  const second = runIrqProgram();
  assert.equal(second.steps, steps);
  assert.equal(second.sys.getFrameHash(), DBG_IRQ_HASH);
  assert.deepEqual(second.order, first.order);
  assert.deepEqual(second.masks, first.masks);
  assert.equal(second.log(0x08), 0x73);
  assert.equal(second.log(0x0c), 0x79e);
});
