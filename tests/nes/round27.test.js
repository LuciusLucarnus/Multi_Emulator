import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Apu,
  CONTROLLER_BUTTONS,
  DENDY_TIMING,
  FRAME_SEQUENCER_4_STEP_PERIOD,
  FRAME_SEQUENCER_5_STEP_PERIOD,
  MIXER_MAX_TND_INDEX,
  MIXER_PULSE_TABLE,
  MIXER_TND_TABLE,
  NES_PALETTE_RGB,
  NTSC_TIMING,
  Nes,
  NesCartridge,
  PAL_TIMING,
  Ppu,
  hashNesState,
  linearMixChannels,
  mixChannels,
  parseInes,
} from '../../systems/nes/index.js';
import {
  LENGTH_TABLE,
  NOISE_PERIOD_TABLE,
  TRIANGLE_SEQUENCE,
} from '../../systems/nes/Apu.js';
import {
  ZAPPER_LIGHT_BIT,
  ZAPPER_TRIGGER_BIT,
  Zapper,
  isZapperLightDetected,
} from '../../systems/nes/Input.js';
import { buildApu27Rom, buildInput27Rom } from '../../scripts/make-test-rom.js';
import {
  DEFAULT_REWIND_MOVIE_FRAMES,
  checkRomState,
  formatStateCheckReport,
  listStateRomEntries,
  runStateCheckFolder,
  serializeStateBytes,
  summarizeStateCheck,
} from '../../scripts/statecheck.js';
import {
  BENCH_REFERENCE_VERSION,
  DEFAULT_BENCH_REFERENCE,
  DEFAULT_REGRESSION_THRESHOLD_PERCENT,
  compareWithReference,
  formatBenchReport,
  formatRegressionReport,
  loadBenchReference,
  runBenchmark,
} from '../../scripts/bench.js';
import {
  bytesEqual,
  createPpuFixture,
  paletteRgb,
  pixelAt,
  writeChrTile,
  writeVramViaPpu,
} from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');
const STATE_SCRIPT = join(ROOT, 'scripts', 'statecheck.js');
const BENCH_SCRIPT = join(ROOT, 'scripts', 'bench.js');

function romBytes(file) {
  return new Uint8Array(readFileSync(join(ROM_DIR, file)));
}

function loadRom(file, options = {}) {
  const bytes = romBytes(file);
  return {
    sys: new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false, ...options }),
    bytes,
  };
}

function stateSnapshot(sys) {
  return JSON.parse(JSON.stringify(sys.serializeState()));
}

function assertSameStateBytes(a, b, message) {
  const bytesA = serializeStateBytes(a);
  const bytesB = serializeStateBytes(b);
  assert.equal(bytesA.length, bytesB.length, message);
  for (let i = 0; i < bytesA.length; i++) {
    if (bytesA[i] !== bytesB[i]) {
      assert.fail(`${message}: byte ${i} differs (${bytesA[i]} vs ${bytesB[i]})`);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 1. Statecheck: Rewind + Input-Movie                                */
/* ------------------------------------------------------------------ */

test('Round 27 statecheck: rewind plus input-movie replay is byte-identical for every ROM', () => {
  assert.equal(DEFAULT_REWIND_MOVIE_FRAMES, 4);
  assert.equal(listStateRomEntries(ROM_DIR, { extensions: ['.nes'] }).length, 116, 'all 116 checked-in NES test ROMs');
  const results = runStateCheckFolder(ROM_DIR, { frames: 2, movieFrames: 2, extensions: ['.nes'] });
  assert.equal(results.length, 116);
  assert.deepEqual(summarizeStateCheck(results), { total: 116, ok: 116, fail: 0 });
  for (const result of results) {
    assert.equal(result.result, 'OK', `${result.file}: ${result.errors.join('; ')}`);
    assert.match(result.rewindChecksum, /^[0-9a-f]{16}$/);
    assert.match(result.replayChecksum, /^[0-9a-f]{16}$/);
    assert.deepEqual(result.errors, []);
  }
  assert.notEqual(results[0].rewindChecksum, results[0].replayChecksum, 'movie advanced the state');

  const dir = mkdtempSync(join(tmpdir(), 'polycore-statecheck27-'));
  try {
    copyFileSync(join(ROM_DIR, 'polycore-demo.nes'), join(dir, 'demo.nes'));
    copyFileSync(join(ROM_DIR, 'polycore-unrom512.nes'), join(dir, 'unrom512.nes'));
    const short = runStateCheckFolder(dir, { frames: 3 });
    assert.equal(short.length, 2);
    for (const result of short) {
      assert.equal(result.result, 'OK', `${result.file}: ${result.errors.join('; ')}`);
      assert.match(result.rewindChecksum, /^[0-9a-f]{16}$/);
      assert.match(result.replayChecksum, /^[0-9a-f]{16}$/);
    }
    const report = formatStateCheckReport(short);
    assert.match(report, /File\s*\|\s*Result\s*\|\s*State checksum\s*\|\s*After \+1 frame\s*\|\s*Rewind\+Movie/);
    assert.match(report, /demo\.nes\s*\|\s*OK\s*\|/);
    assert.match(report, /Summary: 2 ROM\(s\): 2 OK, 0 FAIL/);

    const single = checkRomState(join(dir, 'demo.nes'), { frames: 3, movieFrames: 2 });
    assert.equal(single.result, 'OK', single.errors.join('; '));
    assert.equal(single.errors.length, 0);

    const cli = spawnSync(process.execPath, [STATE_SCRIPT, dir, '--frames', '3'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 60000,
    });
    assert.equal(cli.status, 0, cli.stderr || cli.stdout);
    assert.match(cli.stdout, /Save-state check:/);
    assert.match(cli.stdout, /Rewind\+Movie/);
    assert.match(cli.stdout, /Summary: 2 ROM\(s\): 2 OK, 0 FAIL/);

    const jsonCli = spawnSync(process.execPath, [STATE_SCRIPT, dir, '--frames', '2', '--json'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 60000,
    });
    assert.equal(jsonCli.status, 0, jsonCli.stderr || jsonCli.stdout);
    const rows = JSON.parse(jsonCli.stdout);
    assert.equal(rows.length, 2);
    assert.deepEqual(Object.keys(rows[0]).sort(), [
      'continuedChecksum',
      'elapsedMs',
      'errors',
      'file',
      'frames',
      'path',
      'reloadedChecksum',
      'replayChecksum',
      'result',
      'rewindChecksum',
      'stateChecksum',
    ]);
    assert.equal(rows[0].result, 'OK');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ */
/* 2. Ton: Frame-Zähler 4/5 Takte                                      */
/* ------------------------------------------------------------------ */

function recordFrameClocks(apu) {
  const events = [];
  const quarter = apu.clockQuarterFrame.bind(apu);
  const half = apu.clockHalfFrame.bind(apu);
  apu.clockQuarterFrame = () => {
    events.push(['Q', apu.clock.cycles]);
    quarter();
  };
  apu.clockHalfFrame = () => {
    events.push(['H', apu.clock.cycles]);
    half();
  };
  return events;
}

test('Round 27 APU frame counter: 4-step and 5-step modes clock exactly and keep their IRQ rules', () => {
  assert.equal(FRAME_SEQUENCER_4_STEP_PERIOD, 29830);
  assert.equal(FRAME_SEQUENCER_5_STEP_PERIOD, 37282);

  // Power-on 4-step: Q at 7457, Q+H at 14913, Q at 22371, Q+H at 29829;
  // the frame IRQ flag is readable across cycles 29828..29830.
  const fresh = new Apu({ sampleRate: 44100, rcFilter: false });
  const freshEvents = recordFrameClocks(fresh);
  const irqWindow = [];
  for (let cycle = 1; cycle <= FRAME_SEQUENCER_4_STEP_PERIOD; cycle++) {
    fresh.step(1);
    if (fresh.frameIrq) {
      irqWindow.push(fresh.clock.cycles);
      assert.equal(fresh.readStatus() & 0x40, 0x40, '$4015 shows the frame flag');
    }
  }
  assert.deepEqual(freshEvents, [
    ['Q', 7457],
    ['Q', 14913],
    ['H', 14913],
    ['Q', 22371],
    ['Q', 29829],
    ['H', 29829],
  ]);
  assert.deepEqual(irqWindow, [29828, 29829, 29830]);
  assert.equal(fresh.frameIrq, false);

  // Without a $4015 read the flag stays sticky until the next read.
  const sticky = new Apu({ sampleRate: 44100, rcFilter: false });
  sticky.step(29827);
  assert.equal(sticky.irqLine, false, 'no IRQ one cycle before the pre cycle');
  sticky.step(1);
  assert.equal(sticky.irqLine, true);
  sticky.step(500);
  assert.equal(sticky.peekStatus() & 0x40, 0x40, 'flag stays set without a read');
  assert.equal(sticky.readStatus() & 0x40, 0x40);
  assert.equal(sticky.frameIrq, false, 'reading $4015 clears the frame flag');

  // 4-step write: delayed reset at cycle 3, no immediate clock, period stays 29830.
  const four = new Apu({ sampleRate: 44100, rcFilter: false });
  const fourEvents = recordFrameClocks(four);
  four.writeReg(0x4017, 0x00);
  four.step(29840);
  assert.deepEqual(fourEvents, [
    ['Q', 7459],
    ['Q', 14915],
    ['H', 14915],
    ['Q', 22373],
    ['Q', 29831],
    ['H', 29831],
  ]);
  assert.equal(four.frameMode5, false);
  assert.equal(four.frameTimer.period, FRAME_SEQUENCER_4_STEP_PERIOD);
  assert.equal(four.frameIrq, true, '4-step write re-enables the frame IRQ');

  // 5-step write: delayed reset at cycle 3 clocks Q+H immediately and then
  // runs 4 Q + 2 H per 37282-cycle period without ever setting the frame IRQ.
  const five = new Apu({ sampleRate: 44100, rcFilter: false });
  const fiveEvents = recordFrameClocks(five);
  five.writeReg(0x4017, 0x80);
  assert.equal(five.frameMode5, false, 'mode bit applies after the reset delay');
  five.step(2);
  assert.equal(five.frameMode5, false);
  five.step(1);
  assert.equal(five.frameMode5, true, '5-step active at reset cycle 3');
  assert.deepEqual(fiveEvents, [['Q', 3], ['H', 3]], '5-step write clocks Q+H at the reset');
  let fiveFlagSeen = false;
  for (let cycle = 0; cycle < 3 * FRAME_SEQUENCER_5_STEP_PERIOD; cycle++) {
    five.step(1);
    if (five.frameIrq) fiveFlagSeen = true;
  }
  assert.equal(fiveFlagSeen, false, '5-step mode never sets the frame IRQ flag');
  assert.equal(five.irqLine, false);
  assert.equal(five.readStatus() & 0x40, 0, '$4015 frame flag stays clear in 5-step mode');
  assert.deepEqual(fiveEvents.slice(0, 12), [
    ['Q', 3],
    ['H', 3],
    ['Q', 7459],
    ['Q', 14915],
    ['H', 14915],
    ['Q', 22373],
    ['Q', 37283],
    ['H', 37283],
    ['Q', 44741],
    ['Q', 52197],
    ['H', 52197],
    ['Q', 59655],
  ]);
  assert.equal(five.frameTimer.period, FRAME_SEQUENCER_5_STEP_PERIOD);
  assert.equal(fiveEvents.filter((e) => e[0] === 'Q' && e[1] > 3).length, 12);
});

/* ------------------------------------------------------------------ */
/* 3. Ton: Längen-Zähler mit Halt-Flag und Neustart                    */
/* ------------------------------------------------------------------ */

test('Round 27 APU length counter: halt flag, restart and $4015 enable/disable', () => {
  assert.deepEqual(LENGTH_TABLE, [
    10, 254, 20, 2, 40, 4, 80, 6, 160, 8, 60, 10, 14, 12, 26, 14,
    12, 16, 24, 18, 48, 20, 96, 22, 192, 24, 72, 26, 16, 28, 32, 30,
  ]);
  const apu = new Apu({ sampleRate: 44100, rcFilter: false });
  apu.writeReg(0x4017, 0x40); // inhibit frame IRQ

  // Loading a length while the channel is disabled is ignored.
  apu.writeReg(0x4003, 0x18);
  assert.equal(apu.pulse1.length.value, 0);
  assert.equal(apu.pulse1.enabled, false);

  apu.writeReg(0x4015, 0x0f);
  // Pulse 1 halt (bit 5), pulse 2 no halt, noise halt (bit 5), triangle
  // control/halt (bit 7). Length index 3 -> 2 on all channels.
  apu.writeReg(0x4000, 0x20);
  apu.writeReg(0x4003, 0x18);
  apu.writeReg(0x4004, 0x00);
  apu.writeReg(0x4007, 0x18);
  apu.writeReg(0x400c, 0x20);
  apu.writeReg(0x400f, 0x18);
  apu.writeReg(0x4008, 0x80);
  apu.writeReg(0x400b, 0x18);
  assert.deepEqual(
    [apu.pulse1.length.value, apu.pulse2.length.value, apu.triangle.length.value, apu.noise.length.value],
    [2, 2, 2, 2],
  );
  assert.equal(apu.peekStatus() & 0x0f, 0x0f);

  // Half frames: halted pulse 1, triangle and noise keep their length;
  // pulse 2 counts 2 -> 1 -> 0 and its $4015 bit clears.
  apu.clockHalfFrame();
  assert.deepEqual(
    [apu.pulse1.length.value, apu.pulse2.length.value, apu.triangle.length.value, apu.noise.length.value],
    [2, 1, 2, 2],
  );
  apu.clockHalfFrame();
  apu.clockHalfFrame();
  assert.deepEqual(
    [apu.pulse1.length.value, apu.pulse2.length.value, apu.triangle.length.value, apu.noise.length.value],
    [2, 0, 2, 2],
  );
  assert.equal(apu.peekStatus() & 0x02, 0, 'pulse 2 reports empty after reaching zero');

  // Restart while enabled: writing $4007 reloads length index 5 (4).
  apu.writeReg(0x4007, 0x28);
  assert.equal(apu.pulse2.length.value, 4);
  assert.equal(apu.peekStatus() & 0x02, 0x02);

  // Clearing halt lets pulse 1 count down; setting it again holds the value.
  apu.writeReg(0x4000, 0x00);
  apu.clockHalfFrame();
  assert.equal(apu.pulse1.length.value, 1);
  apu.writeReg(0x4000, 0x20);
  apu.clockHalfFrame();
  apu.clockHalfFrame();
  assert.equal(apu.pulse1.length.value, 1, 'halt flag freezes the remaining length');

  // $4015 disable clears the length immediately; re-enable alone does not
  // reload it, the next $4003 write does.
  apu.writeReg(0x4015, 0x0e);
  assert.equal(apu.pulse1.length.value, 0);
  assert.equal(apu.peekStatus() & 0x01, 0);
  apu.writeReg(0x4015, 0x0f);
  assert.equal(apu.pulse1.length.value, 0, 'enabling does not reload a length');
  apu.writeReg(0x4003, 0x08); // length index 1 = 254
  assert.equal(apu.pulse1.length.value, 254);
  apu.writeReg(0x4000, 0x00); // $4015 keeps the $4000 halt bit; clear it explicitly
  apu.clockHalfFrame();
  assert.equal(apu.pulse1.length.value, 253, 'clearing halt lets the reloaded length count down');
  assert.equal(apu.pulse1.envelope.start, true, '$4003 restarts the envelope');
  assert.equal(apu.pulse1.dutyIndex, 0, '$4003 resets the duty sequencer');

  // All 32 length table entries load through an enabled pulse 1.
  for (let index = 0; index < 32; index++) {
    apu.writeReg(0x4003, index << 3);
    assert.equal(apu.pulse1.length.value, LENGTH_TABLE[index], `length index ${index}`);
  }
});

/* ------------------------------------------------------------------ */
/* 4. Ton: Dreieck-Linearzähler                                        */
/* ------------------------------------------------------------------ */

test('Round 27 APU triangle linear counter: control/halt, reload, sequence and silence', () => {
  const apu = new Apu({ sampleRate: 44100, rcFilter: false });
  apu.writeReg(0x4017, 0x40);
  apu.writeReg(0x4015, 0x04);
  apu.writeReg(0x4008, 0x80 | 5); // control/halt = 1, linear reload = 5
  apu.writeReg(0x400a, 0x02); // period = 2
  apu.writeReg(0x400b, 0x08); // length index 1 = 254, period high 0
  assert.equal(apu.triangle.control, true);
  assert.equal(apu.triangle.length.halt, true, 'control flag also halts the length counter');
  assert.equal(apu.triangle.linearReloadValue, 5);
  assert.equal(apu.triangle.linearReloadFlag, true);
  assert.equal(apu.triangle.linearCounter, 0);
  assert.equal(apu.triangle.output, TRIANGLE_SEQUENCE[apu.triangle.sequenceIndex], 'linear counter 0 halts the triangle and holds its DAC value');
  assert.equal(apu.triangle.output, 15, 'reset sequence position 0 holds 15');

  // Quarter frames: with control set the reload flag stays set, so every
  // quarter frame reloads the linear counter from the reload value.
  apu.clockQuarterFrame();
  assert.equal(apu.triangle.linearCounter, 5);
  assert.equal(apu.triangle.linearReloadFlag, true, 'control=1 holds the reload flag');
  apu.clockQuarterFrame();
  assert.equal(apu.triangle.linearCounter, 5, 'reload value is held while control is set');
  assert.equal(apu.triangle.length.value, 254);
  apu.clockHalfFrame();
  assert.equal(apu.triangle.length.value, 254, 'halted triangle length does not decrement');

  // Control=0 with reload value 3: the next quarter frame reloads once,
  // clears the reload flag and subsequent quarters decrement to zero.
  apu.writeReg(0x4008, 0x03);
  assert.equal(apu.triangle.control, false);
  assert.equal(apu.triangle.length.halt, false);
  assert.equal(apu.triangle.linearReloadFlag, true, '$4008 write sets the reload flag');
  apu.clockQuarterFrame();
  assert.equal(apu.triangle.linearCounter, 3);
  assert.equal(apu.triangle.linearReloadFlag, false);
  apu.clockQuarterFrame();
  assert.equal(apu.triangle.linearCounter, 2);
  apu.clockQuarterFrame();
  assert.equal(apu.triangle.linearCounter, 1);
  apu.clockQuarterFrame();
  assert.equal(apu.triangle.linearCounter, 0);
  const heldAfterDrain = TRIANGLE_SEQUENCE[apu.triangle.sequenceIndex];
  assert.equal(apu.triangle.output, heldAfterDrain, 'drained linear counter halts the triangle and holds last value');
  apu.clockQuarterFrame();
  assert.equal(apu.triangle.linearCounter, 0, 'counter does not underflow');

  // $400B sets the reload flag again and a half frame now decrements the
  // unhalted triangle length.
  apu.writeReg(0x400b, 0x08);
  assert.equal(apu.triangle.linearReloadFlag, true, '$400B write sets the reload flag');
  apu.clockQuarterFrame();
  assert.equal(apu.triangle.linearCounter, 3);
  apu.clockHalfFrame();
  assert.equal(apu.triangle.length.value, 253);

  // Sequence timing: period 2 gives a 3-cycle timer; the sequence advances
  // once per timer expiry while the channel is active.
  const seq = new Apu({ sampleRate: 44100, rcFilter: false });
  seq.writeReg(0x4017, 0x40);
  seq.writeReg(0x4015, 0x04);
  seq.writeReg(0x4008, 0x80 | 100);
  seq.clockQuarterFrame();
  seq.writeReg(0x400a, 0x02);
  seq.writeReg(0x400b, 0x08);
  assert.equal(seq.triangle.output, TRIANGLE_SEQUENCE[seq.triangle.sequenceIndex]);
  const startIndex = seq.triangle.sequenceIndex;
  seq.step(3);
  assert.equal(seq.triangle.sequenceIndex, (startIndex + 1) & 31, 'timer period 2 clocks the sequence every 3 cycles');
  // Step without relying on frame events: advance 30 cycles (10 timer ticks).
  const before = seq.triangle.sequenceIndex;
  seq.step(30);
  assert.equal(seq.triangle.sequenceIndex, (before + 10) & 31);

  // Periods 0 and 1 hold the sequence (active requires period >= 2).
  seq.writeReg(0x400a, 0x00);
  const frozen = seq.triangle.sequenceIndex;
  const frozenOutput = seq.triangle.output;
  seq.step(60);
  assert.equal(seq.triangle.sequenceIndex, frozen, 'period 0 does not advance the triangle sequence');
  assert.equal(seq.triangle.output, frozenOutput);

  // Linear counter integration through the real frame sequencer.
  const live = new Apu({ sampleRate: 44100, rcFilter: false });
  live.writeReg(0x4017, 0x40);
  live.writeReg(0x4015, 0x04);
  live.writeReg(0x4008, 0x80 | 2);
  live.writeReg(0x400b, 0x08);
  live.step(7460); // reset at 3, first quarter frame at 7459
  assert.equal(live.triangle.linearCounter, 2, 'quarter frame loads the linear counter');
  live.writeReg(0x4008, 0x00); // control off, reload value 0
  live.step(14920 - live.clock.cycles); // next quarter at 14915 reloads 0 and clears control
  assert.equal(live.triangle.linearReloadFlag, false);
  assert.equal(live.triangle.linearCounter, 0);
  assert.equal(live.triangle.output, TRIANGLE_SEQUENCE[live.triangle.sequenceIndex], 'silenced triangle keeps its last sequence value');
});

/* ------------------------------------------------------------------ */
/* 5. Ton: Rausch-LFSR mit allen Perioden                              */
/* ------------------------------------------------------------------ */

test('Round 27 APU noise LFSR: all 16 periods and the 93/32767-step sequences', () => {
  assert.deepEqual(NOISE_PERIOD_TABLE, [4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068]);
  const expectedPeriods = [4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068];

  for (let index = 0; index < 16; index++) {
    const apu = new Apu({ sampleRate: 44100, rcFilter: false });
    apu.writeReg(0x4017, 0x40);
    apu.writeReg(0x400c, 0x3f); // halt, constant volume 15
    apu.writeReg(0x400e, index);
    assert.equal(apu.noise.timer.period, expectedPeriods[index], `noise period index ${index}`);
    const before = apu.noise.lfsr;
    apu.step(expectedPeriods[index] - 1);
    assert.equal(apu.noise.lfsr, before, `index ${index} does not clock early`);
    apu.step(1);
    assert.notEqual(apu.noise.lfsr, before, `index ${index} clocks at its exact period`);
    assert.equal(apu.noise.timer.elapsed, 0);
  }

  const sequence = (mode) => {
    const apu = new Apu({ sampleRate: 44100, rcFilter: false });
    apu.writeReg(0x4017, 0x40);
    apu.writeReg(0x400c, 0x3f);
    apu.writeReg(0x400e, mode ? 0x80 : 0x00);
    const noise = apu.noise;
    noise.lfsr = 1;
    const seen = new Set();
    let value = noise.lfsr;
    let clocks = 0;
    do {
      seen.add(value);
      noise.clockTimer();
      value = noise.lfsr;
      clocks++;
      if (clocks > 40000) break;
    } while (value !== 1);
    return { clocks, seen };
  };

  const long = sequence(false);
  assert.equal(long.clocks, 32767, 'mode 0 uses the 32767-step LFSR sequence');
  assert.equal(long.seen.size, 32767);
  assert.equal(long.seen.has(0), false, 'LFSR never reaches the all-zero lockup');
  const short = sequence(true);
  assert.equal(short.clocks, 93, 'mode 1 uses the 93-step short sequence');
  assert.equal(short.seen.size, 93);
  assert.equal(short.seen.has(0), false);

  // Output gating and $400F length load/envelope restart.
  const apu = new Apu({ sampleRate: 44100, rcFilter: false });
  apu.writeReg(0x4017, 0x40);
  apu.writeReg(0x4015, 0x08);
  apu.writeReg(0x400c, 0x3f); // halt + constant volume 15
  apu.writeReg(0x400f, 0x08); // length index 1 = 254
  assert.equal(apu.noise.length.value, 254);
  assert.equal(apu.noise.enabled, true);
  apu.noise.lfsr = 1;
  assert.equal(apu.noise.output, 0, 'LFSR bit 0 = 1 silences the noise channel');
  apu.noise.lfsr = 0x7ffe; // bit 0 = 0, nonzero state
  assert.equal(apu.noise.output, 15, 'LFSR bit 0 = 0 outputs the envelope');
  apu.noise.mode = false;
  apu.noise.clockTimer();
  assert.equal(apu.noise.lfsr & 1, 1, 'long mode feedback sets bit 14 from bits 0 xor 1');
  // Force a repeatable short-mode edge: bit 0=0, bit 6=1 -> feedback 1.
  apu.noise.mode = true;
  apu.noise.lfsr = 0x0001;
  apu.noise.clockTimer();
  assert.equal(apu.noise.lfsr, (0x0001 >> 1) | (1 << 14), 'short mode taps bit 6');

  // Noise halt via $400C bit 5 holds the length counter.
  apu.writeReg(0x4015, 0x08);
  apu.writeReg(0x400c, 0x3f);
  apu.writeReg(0x400f, 0x18); // length index 3 = 2
  apu.clockHalfFrame();
  apu.clockHalfFrame();
  assert.equal(apu.noise.length.value, 2, 'halt flag keeps noise length');
  apu.writeReg(0x400c, 0x1f); // clear halt, constant volume
  apu.clockHalfFrame();
  apu.clockHalfFrame();
  assert.equal(apu.noise.length.value, 0);
});

/* ------------------------------------------------------------------ */
/* 6. Ton: nichtlineare Mischer-Kennlinie                              */
/* ------------------------------------------------------------------ */

test('Round 27 APU mixer: nonlinear curve, compression, interpolation and clamps', () => {
  assert.equal(MIXER_PULSE_TABLE.length, 61);
  assert.equal(MIXER_MAX_TND_INDEX, 202);
  assert.equal(MIXER_TND_TABLE[0], 0);
  for (let n = 1; n < MIXER_PULSE_TABLE.length; n++) {
    assert.ok(
      Math.abs(MIXER_PULSE_TABLE[n] - 95.52 / (8128 / n + 100)) < 1e-12,
      `pulse table entry ${n}`,
    );
  }
  for (let n = 1; n < MIXER_TND_TABLE.length; n++) {
    assert.ok(
      Math.abs(MIXER_TND_TABLE[n] - 163.67 / (24329 / n + 100)) < 1e-12,
      `TND table entry ${n}`,
    );
  }

  const pulseStep = (n) => (n === 0 ? 0 : 95.52 / (8128 / n + 100));
  const tndStep = (n) => (n === 0 ? 0 : 163.67 / (24329 / n + 100));

  // Two pulses at 15 each are compressed relative to the sum of two
  // separate 15-level channels, and both pulse branches are strictly
  // increasing.
  const onePulse = pulseStep(15);
  const twoPulses = mixChannels(15, 15, 0, 0, 0);
  assert.ok(twoPulses > onePulse, 'second pulse still adds level');
  assert.ok(twoPulses < 2 * onePulse, 'nonlinear pulse curve compresses');
  let previousPulse = 0;
  for (let level = 1; level <= 30; level++) {
    const value = mixChannels(level, 0, 0, 0, 0);
    assert.ok(value > previousPulse, `pulse curve strictly increasing at ${level}`);
    assert.ok(Math.abs(value - pulseStep(level)) < 1e-12);
    previousPulse = value;
  }
  // MMC5 pulses share the curve and weight but subtract (inverted polarity).
  const mmc5Pulse = mixChannels(0, 0, 0, 0, 0, 0, 15, 15);
  assert.ok(Math.abs(mmc5Pulse + pulseStep(30)) < 1e-12);
  assert.ok(mmc5Pulse < mixChannels(0, 0, 0, 0, 0, 0, 15, 0), 'two MMC5 pulses are more negative');

  // TND: triangle weight 3, noise weight 2, DMC weight 1; the combined
  // channel is compressed relative to the sum of the separate channels.
  assert.ok(Math.abs(mixChannels(0, 0, 15, 0, 0) - tndStep(45)) < 1e-12);
  assert.ok(Math.abs(mixChannels(0, 0, 0, 15, 0) - tndStep(30)) < 1e-12);
  assert.ok(Math.abs(mixChannels(0, 0, 0, 0, 127) - tndStep(127)) < 1e-12);
  const allTnd = mixChannels(0, 0, 15, 15, 127);
  assert.ok(
    allTnd < tndStep(45) + tndStep(30) + tndStep(127),
    'TND lookup compresses simultaneous triangle, noise and DMC',
  );
  assert.ok(Math.abs(allTnd - tndStep(202)) < 1e-12);

  // MMC5 PCM is linear, inverted and spans 2x DMC full scale (127 units).
  for (const pcm of [0, 1, 64, 128, 200, 255]) {
    const expected = -(pcm / 255) * 2 * MIXER_TND_TABLE[127];
    assert.ok(Math.abs(mixChannels(0, 0, 0, 0, 0, pcm) - expected) < 1e-12, `PCM ${pcm}`);
  }
  assert.ok(Math.abs(mixChannels(0, 0, 0, 0, 0, 128) + MIXER_TND_TABLE[127]) < 0.01, '128 ~ full DMC');
  let previousPcm = 1;
  for (let pcm = 1; pcm <= 255; pcm++) {
    const value = mixChannels(0, 0, 0, 0, 0, pcm);
    assert.ok(value < previousPcm, `PCM curve strictly decreasing at ${pcm}`);
    previousPcm = value;
  }

  // All five base channels together stay below 1 and above the linear
  // approximation; silence returns exactly zero.
  assert.equal(mixChannels(0, 0, 0, 0, 0), 0);
  const full = mixChannels(15, 15, 15, 15, 127);
  const linear = linearMixChannels(15, 15, 15, 15, 127);
  assert.ok(Math.abs(full - (pulseStep(30) + tndStep(202))) < 1e-12);
  assert.ok(full > linear, 'nonlinear curve is louder than the linear approximation');
  assert.ok(full > 0.99 && full < 1.0001);

  // Levels are clamped to their hardware ranges and non-finite inputs ignored.
  assert.equal(mixChannels(99, 99, 0, 0, 0), mixChannels(15, 15, 0, 0, 0));
  assert.equal(mixChannels(0, 0, 0, 0, 0, 0, 99, 99), mixChannels(0, 0, 0, 0, 0, 0, 15, 15));
  assert.equal(mixChannels(0, 0, 99, 0, 0), mixChannels(0, 0, 15, 0, 0));
  assert.equal(mixChannels(0, 0, 0, 99, 0), mixChannels(0, 0, 0, 15, 0));
  assert.equal(mixChannels(0, 0, 0, 0, 999), mixChannels(0, 0, 0, 0, 127));
  assert.equal(mixChannels(-5, NaN, -1, Infinity, -3), 0);
});

/* ------------------------------------------------------------------ */
/* 7. Ton: Save-State mitten im Ton                                    */
/* ------------------------------------------------------------------ */

test('Round 27 APU save state mid-sound continues sample-identically', () => {
  const makeBusyApu = () => {
    const apu = new Apu({ sampleRate: 44100 });
    apu.readMemory = (address) => ((address & 7) === 0 ? 0x55 : 0xaa);
    apu.writeReg(0x4017, 0x40);
    apu.writeReg(0x4015, 0x0f);
    // Pulse 1: duty 2, halt, constant volume 15, period $140.
    apu.writeReg(0x4000, 0xbf);
    apu.writeReg(0x4001, 0x00);
    apu.writeReg(0x4002, 0x40);
    apu.writeReg(0x4003, 0x01);
    // Pulse 2: duty 1, constant volume 10, period $280, length 20.
    apu.writeReg(0x4004, 0x5a);
    apu.writeReg(0x4005, 0x00);
    apu.writeReg(0x4006, 0x80);
    apu.writeReg(0x4007, 0x12);
    // Triangle: control, linear reload 100, period $230, length 10.
    apu.writeReg(0x4008, 0xe4);
    apu.writeReg(0x400a, 0x30);
    apu.writeReg(0x400b, 0x02);
    // Noise: halt, constant volume 12, period index 5, length 254.
    apu.writeReg(0x400c, 0x3c);
    apu.writeReg(0x400e, 0x05);
    apu.writeReg(0x400f, 0x08);
    // DMC: looping sample, no IRQ, rate $F, length 17 bytes at $E000.
    apu.writeReg(0x4010, 0x4f);
    apu.writeReg(0x4011, 0x20);
    apu.writeReg(0x4012, 0x80);
    apu.writeReg(0x4013, 0x01);
    apu.writeReg(0x4015, 0x1f);
    return apu;
  };

  const original = makeBusyApu();
  original.step(12345);
  const liveState = stateSnapshotFromApu(original);
  original.drainSamples();
  const restored = makeBusyApu();
  restored.loadState(JSON.parse(JSON.stringify(liveState)));
  restored.drainSamples();

  // Both continue through many timer/envelope/frame events with identical
  // raw/filtered samples and byte-identical state at the end.
  const originalSamples = [];
  const restoredSamples = [];
  for (let step = 0; step < 40; step++) {
    original.step(500);
    restored.step(500);
    originalSamples.push(...original.drainSamples());
    restoredSamples.push(...restored.drainSamples());
    assert.equal(original.lastRawSample, restored.lastRawSample, `raw sample step ${step}`);
    assert.equal(original.lastOutputSample, restored.lastOutputSample, `filtered sample step ${step}`);
  }
  assert.ok(originalSamples.length > 400, 'samples were produced during continuation');
  assert.equal(originalSamples.length, restoredSamples.length);
  for (let i = 0; i < originalSamples.length; i++) {
    assert.ok(
      Object.is(originalSamples[i], restoredSamples[i]),
      `sample ${i} differs (${originalSamples[i]} vs ${restoredSamples[i]})`,
    );
  }
  assertSameStateBytes(
    stateSnapshotFromApu(original),
    stateSnapshotFromApu(restored),
    'APU state after continuation',
  );

  // Full system: save during the APU timing ROM playback, restore into a
  // fresh console, drain both sample streams and compare them exactly.
  const bytes = romBytes('polycore-apu-timing.nes');
  const system = new Nes(new NesCartridge(parseInes(bytes)), {
    headless: false,
    sampleRate: 44100,
    rewind: false,
  });
  for (let frame = 0; frame < 5; frame++) system.runFrame();
  system.apu.drainSamples();
  const savedSystem = stateSnapshot(system);
  const clone = new Nes(new NesCartridge(parseInes(bytes)), {
    headless: false,
    sampleRate: 44100,
    rewind: false,
  });
  clone.deserializeState(JSON.parse(JSON.stringify(savedSystem)));
  clone.apu.drainSamples();
  for (let frame = 0; frame < 4; frame++) {
    system.runFrame();
    clone.runFrame();
  }
  const samplesA = system.apu.drainSamples();
  const samplesB = clone.apu.drainSamples();
  assert.ok(samplesA.length > 2000);
  assert.equal(samplesA.length, samplesB.length);
  for (let i = 0; i < samplesA.length; i++) {
    assert.ok(Object.is(samplesA[i], samplesB[i]), `system sample ${i} differs`);
  }
  assertSameStateBytes(stateSnapshot(system), stateSnapshot(clone), 'full system state after sound continuation');
});

function stateSnapshotFromApu(apu) {
  return JSON.parse(JSON.stringify(apu.saveState()));
}

/* ------------------------------------------------------------------ */
/* 8. Neues APU-Test-ROM                                               */
/* ------------------------------------------------------------------ */

test('Round 27 APU test ROM: frame counter modes, length halt/restart and triangle control', () => {
  const bytes = romBytes('polycore-apu27.nes');
  assert.equal(bytesEqual(buildApu27Rom(), bytes), true, 'polycore-apu27.nes matches its generator');
  const parsed = parseInes(bytes);
  assert.equal(parsed.mapper, 0);
  assert.equal(parsed.prgRom.length, 16384);
  assert.equal(parsed.chrRom.length, 8192);

  const { sys } = loadRom('polycore-apu27.nes');
  let frames = 0;
  while (frames < 30 && sys.ram[0x0d] !== 0xd0) {
    sys.runFrame();
    frames++;
  }
  assert.ok(frames < 25, `APU test ROM finished in ${frames} frame(s)`);
  assert.deepEqual(
    Array.from(sys.ram.subarray(0, 0x0e)),
    [0x5e, 0x02, 0x40, 0x00, 0x40, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0xd0],
    'all Round 27 APU markers passed',
  );

  // Save state during the middle of the ROM run continues byte-identically.
  const running = loadRom('polycore-apu27.nes').sys;
  for (let frame = 0; frame < 5; frame++) running.runFrame();
  assert.notEqual(running.ram[0x0d], 0xd0, 'snapshot taken before the final marker');
  const snapshot = stateSnapshot(running);
  const restored = loadRom('polycore-apu27.nes').sys;
  restored.deserializeState(JSON.parse(JSON.stringify(snapshot)));
  for (let frame = 0; frame < 25 && (running.ram[0x0d] !== 0xd0 || restored.ram[0x0d] !== 0xd0); frame++) {
    running.runFrame();
    restored.runFrame();
  }
  assert.equal(running.ram[0x0d], 0xd0);
  assert.equal(restored.ram[0x0d], 0xd0);
  assert.deepEqual(Array.from(restored.ram.subarray(0, 0x0e)), Array.from(running.ram.subarray(0, 0x0e)));
  assertSameStateBytes(stateSnapshot(running), stateSnapshot(restored), 'APU ROM save state continuation');
});

/* ------------------------------------------------------------------ */
/* 9. Bild: Sprite-0-Treffer exakt im Dot                              */
/* ------------------------------------------------------------------ */

function opaqueSpriteScene({ headless = false, mask = 0x1e } = {}) {
  const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
  ppu.headless = headless;
  writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0xff)); // opaque BG
  writeChrTile(chr, 2, new Array(8).fill(0xff), new Array(8).fill(0xff)); // opaque sprite
  writeVramViaPpu(ppu, 0x3f00, [0x0f, 0x30, 0x16, 0x12]);
  writeVramViaPpu(ppu, 0x3f10, [0x0f, 0x16, 0x2a, 0x12]);
  ppu.writeReg(6, 0x00);
  ppu.writeReg(6, 0x00);
  for (let i = 0; i < 960; i++) ppu.ppuBusWrite(0x2000 + i, 1);
  for (let i = 0; i < 64; i++) ppu.ppuBusWrite(0x23c0 + i, 0);
  ppu.oam.fill(0xff);
  ppu.oam.set([9, 2, 0, 20], 0); // sprite 0 at X=20, Y=9 -> scanline 10
  ppu.writeReg(0, 0x00);
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 0);
  ppu.writeReg(1, mask);
  ppu.stepDots(341 * 262);
  return ppu;
}

test('Round 27 video: sprite-0 hit is set on the exact pixel dot in normal and headless mode', () => {
  for (const headless of [false, true]) {
    const ppu = opaqueSpriteScene({ headless });
    ppu.stepDots(10 * 341); // scanline 10 dot 0
    assert.equal(ppu.scanline, 10);
    assert.equal(ppu.dot, 0);
    assert.equal(ppu.status & 0x40, 0, 'no hit before the overlapping pixel');
    ppu.stepDots(21); // processes dots 0..20 -> pixels x=0..19
    assert.equal(ppu.dot, 21);
    assert.equal(ppu.status & 0x40, 0, 'still no hit at dot 20 (pixel 19)');
    ppu.stepDots(1); // processes dot 21 -> pixel x=20
    assert.equal(ppu.dot, 22);
    assert.equal(ppu.status & 0x40, 0x40, `sprite-0 hit set while dot 21 is processed (headless=${headless})`);
    ppu.stepDots(200);
    assert.equal(ppu.status & 0x40, 0x40, 'hit flag stays set for the rest of the frame');

    // Save state right before the hit dot resumes on the exact same dot.
    const late = opaqueSpriteScene({ headless });
    late.stepDots(10 * 341 + 21);
    assert.equal(late.status & 0x40, 0);
    const snapshot = late.saveState();
    const restored = createPpuFixture({ mirroring: 'vertical' }).ppu;
    restored.headless = headless;
    restored.loadState(snapshot);
    restored.tick(); // dot 21
    assert.equal(restored.status & 0x40, 0x40, 'restored state sets the hit on the same dot');
  }

  // x=255 can never hit; transparent left clipping and hidden sprites also
  // prevent the hit (mask bits 1/2).
  const clipped = opaqueSpriteScene({ mask: 0x18 });
  clipped.stepDots(10 * 341 + 21);
  assert.equal(clipped.status & 0x40, 0, 'both left columns hidden: no sprite-0 hit');

  const spriteTransparent = createPpuFixture({ mirroring: 'vertical' });
  writeChrTile(spriteTransparent.chr, 1, new Array(8).fill(0xff), new Array(8).fill(0xff));
  writeVramViaPpu(spriteTransparent.ppu, 0x3f00, [0x0f, 0x30, 0x16, 0x12]);
  spriteTransparent.ppu.writeReg(6, 0x20);
  spriteTransparent.ppu.writeReg(6, 0x00);
  for (let i = 0; i < 960; i++) spriteTransparent.ppu.writeReg(7, 1);
  spriteTransparent.ppu.oam.fill(0xff);
  spriteTransparent.ppu.oam.set([9, 2, 0, 255], 0); // x=255; tile 2 is transparent
  spriteTransparent.ppu.writeReg(0, 0);
  spriteTransparent.ppu.writeReg(5, 0);
  spriteTransparent.ppu.writeReg(5, 0);
  spriteTransparent.ppu.writeReg(1, 0x1e);
  spriteTransparent.ppu.stepDots(341 * 262);
  spriteTransparent.ppu.stepDots(11 * 341);
  assert.equal(spriteTransparent.ppu.status & 0x40, 0, 'x=255 never sets sprite-0 hit');
});

/* ------------------------------------------------------------------ */
/* 10. Bild: Sprite-Überlauf-Bug + Sprite 0 im selben Frame            */
/* ------------------------------------------------------------------ */

test('Round 27 video: 2C02 diagonal sprite-overflow bug and sprite-0 plus overflow in one frame', () => {
  // False negative: eight sprites on line 50; sprite 8 is off-line and
  // sprite 9 is on-line, but the diagonal scan reads sprite 9's tile byte
  // (5, not in range) instead of its Y byte, so the overflow is missed.
  {
    const { ppu } = createPpuFixture({ mirroring: 'vertical' });
    ppu.oam.fill(0xff);
    for (let i = 0; i < 8; i++) ppu.oam.set([49, 5, 0, 8 + i * 16], i * 4);
    ppu.oam.set([0x80, 5, 0, 8 + 8 * 16], 8 * 4); // off-line
    ppu.oam.set([49, 5, 0, 8 + 9 * 16], 9 * 4); // on-line, missed by the bug
    ppu.writeReg(0, 0x00);
    ppu.writeReg(1, 0x1e);
    ppu.stepDots(341 * 262);
    ppu.stepDots(49 * 341 + 60);
    assert.equal(ppu.status & 0x20, 0);
    ppu.stepDots(180); // past the whole evaluation window
    assert.equal(ppu.status & 0x20, 0, 'buggy diagonal scan misses the 9th in-range sprite');
    assert.equal(ppu.secondary.length, 8);
  }

  // False positive: eight sprites on line 50, sprite 8 off-line, sprite 9
  // off-line too but its tile byte is 49 -> read as an in-range Y value.
  {
    const { ppu } = createPpuFixture({ mirroring: 'vertical' });
    ppu.oam.fill(0xff);
    for (let i = 0; i < 8; i++) ppu.oam.set([49, 5, 0, 8 + i * 16], i * 4);
    ppu.oam.set([0x80, 5, 0, 8 + 8 * 16], 8 * 4);
    ppu.oam.set([0x80, 49, 0, 8 + 9 * 16], 9 * 4);
    ppu.writeReg(0, 0x00);
    ppu.writeReg(1, 0x1e);
    ppu.stepDots(341 * 262);
    ppu.stepDots(49 * 341 + 127); // through dot 126: 7 sprites complete
    ppu.stepDots(1); // dot 127: 8th sprite complete
    assert.equal(ppu.secondary.length, 8);
    assert.equal(ppu.status & 0x20, 0, 'no overflow yet after eight sprites');
    ppu.stepDots(1); // dot 128 idle
    ppu.stepDots(1); // dot 129: sprite 8 Y misses
    assert.equal(ppu.status & 0x20, 0);
    ppu.stepDots(2); // dots 130..131: diagonal read of sprite 9 tile byte 49
    assert.equal(ppu.status & 0x20, 0x20, 'false-positive overflow via tile byte');
    assert.equal(ppu.evalOverflow, true);
    assert.equal(ppu.evalOverflowRemaining, 3);
    ppu.stepDots(6); // three ticks realign the OAM byte pointer
    assert.equal(ppu.evalDone, true);
    assert.equal(ppu.evalM, 0);
    assert.equal(ppu.evalIndex, 10);
    assert.equal(ppu.secondary.length, 8);
  }

  // Combined frame: nine in-range sprites including sprite 0. The overflow
  // flag sets at scanline 9 dot 129, the sprite-0 hit at scanline 10 dot 21;
  // both stay set in the same frame and both clear at pre-render dot 1.
  // Start from a clean frame with the changed OAM in place.
  const scene = opaqueSpriteScene();
  scene.oam.fill(0xff);
  for (let i = 0; i < 9; i++) scene.oam.set([9, 2, 0, 20 + i * 16], i * 4);
  scene.stepDots(9 * 341); // scanline 9 dot 0
  assert.equal(scene.scanline, 9);
  assert.equal(scene.dot, 0);
  assert.equal(scene.status & 0x60, 0);
  scene.stepDots(129); // processes dots 0..128
  assert.equal(scene.dot, 129);
  assert.equal(scene.status & 0x20, 0, 'overflow not yet set before dot 129');
  assert.equal(scene.secondary.length, 8, 'eight sprites complete by dot 127');
  scene.stepDots(1); // processes dot 129
  assert.equal(scene.status & 0x20, 0x20, 'overflow set mid-line while dot 129 is processed');
  assert.equal(scene.status & 0x40, 0, 'no sprite-0 hit during line 9');
  scene.stepDots(341 - 130); // finish scanline 9 -> line 10 dot 0
  assert.equal(scene.scanline, 10);
  assert.equal(scene.dot, 0);
  scene.stepDots(21); // run line 10 up to dot 21
  assert.equal(scene.dot, 21);
  assert.equal(scene.status & 0x40, 0, 'sprite-0 hit not set before dot 21');
  scene.stepDots(1); // process dot 21 (pixel x=20)
  assert.equal(scene.status & 0x60, 0x60, 'sprite-0 hit and overflow are both set in one frame');
  assert.equal(scene.frame, 1);
  scene.stepDots(10 * 341); // rest of the visible frame
  assert.equal(scene.status & 0x60, 0x60, 'both flags stay set until the pre-render line');

  // Save state in the middle of line 9 keeps the overflow and the later hit.
  const savedAt = opaqueSpriteScene();
  savedAt.oam.fill(0xff);
  for (let i = 0; i < 9; i++) savedAt.oam.set([9, 2, 0, 20 + i * 16], i * 4);
  savedAt.stepDots(9 * 341 + 130); // overflow just set while dot 129 was processed
  assert.equal(savedAt.status & 0x20, 0x20);
  const snapshot = savedAt.saveState();
  const restored = new Ppu({ mapper: savedAt.mapper, mirroring: 'vertical' });
  restored.loadState(snapshot);
  assert.equal(restored.status & 0x20, 0x20);
  restored.stepDots(341 - 130);
  restored.stepDots(21);
  restored.stepDots(1);
  assert.equal(restored.status & 0x60, 0x60, 'restored frame still reaches the sprite-0 hit');

  // Pre-render dot 1 clears both flags (and vblank) for the next frame.
  scene.scanline = 261;
  scene.dot = 0;
  scene.status |= 0xe0;
  scene.tick(); // dot 0
  assert.equal(scene.status & 0xe0, 0xe0, 'flags remain through pre-render dot 0');
  scene.tick(); // dot 1
  assert.equal(scene.status & 0xe0, 0, 'pre-render dot 1 clears vblank, hit and overflow');
});

/* ------------------------------------------------------------------ */
/* 11. Bild: Vorzeilen-Aufbau                                          */
/* ------------------------------------------------------------------ */

test('Round 27 video: pre-render line clears flags, copies vertical scroll, forces OAMADDR and hides scanline-0 sprites', () => {
  const { ppu } = createPpuFixture({ mirroring: 'vertical' });
  ppu.writeReg(1, 0x08); // rendering on
  ppu.stepDots(341);
  ppu.scanline = 261;
  ppu.dot = 279;
  ppu.status |= 0xe0;
  ppu.v = 0x0000;
  ppu.t = (5 << 12) | (1 << 11) | (3 << 5) | 7;
  ppu.oamAddr = 0x37;
  ppu.evalDone = false;
  ppu.tick(); // pre-render dot 279 processed -> dot 280
  assert.equal(ppu.status & 0xe0, 0xe0);
  for (let i = 0; i < 25; i++) ppu.tick(); // dots 280..304
  assert.equal(ppu.v & 0x7be0, ppu.t & 0x7be0, 'dots 280..304 copy fine Y and nametable Y from t');
  assert.equal(ppu.v & 0x7be0, (5 << 12) | (1 << 11) | (3 << 5), 'vertical scroll bits came from t');

  // Horizontal bits are untouched by copyVertical (not part of 0x7be0).
  ppu.v = 0x001f;
  ppu.t = 0x7be0;
  ppu.scanline = 261;
  ppu.dot = 299;
  for (let i = 0; i < 6; i++) ppu.tick(); // process 299..304
  assert.equal(ppu.v & 0x001f, 0x001f, 'copyVertical keeps coarse X and fine X');

  // OAMADDR is forced to 0 during dots 257..320 sprite fetches.
  ppu.scanline = 261;
  ppu.dot = 300;
  ppu.oamAddr = 0x37;
  for (let i = 0; i < 10; i++) ppu.tick();
  assert.equal(ppu.dot, 310);
  assert.equal(ppu.oamAddr, 0, 'OAMADDR forced to 0 during sprite fetch slots');
  ppu.scanline = 261;
  ppu.dot = 321;
  ppu.oamAddr = 0x37;
  ppu.tick();
  assert.equal(ppu.oamAddr, 0x37, 'OAMADDR is free again after dot 320');

  // Pre-render dot 1 clears flags and skips sprite evaluation.
  ppu.scanline = 261;
  ppu.dot = 0;
  ppu.status |= 0xe0;
  ppu.tick();
  assert.equal(ppu.status & 0xe0, 0xe0, 'dot 0 still has the previous flags');
  ppu.tick();
  assert.equal(ppu.status & 0xe0, 0, 'dot 1 clears vblank, sprite-0 hit and overflow');
  assert.equal(ppu.evalDone, true, 'pre-render line does not evaluate sprites');
  assert.equal(ppu.secondary.length, 0);

  // A sprite with OAM Y=0 is not shown on scanline 0, only from line 1.
  const { ppu: spritePpu, chr } = createPpuFixture({ mirroring: 'vertical' });
  writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0));
  writeChrTile(chr, 2, new Array(8).fill(0xff), new Array(8).fill(0));
  writeVramViaPpu(spritePpu, 0x3f00, [0x0f, 0x30, 0x16, 0x12]);
  writeVramViaPpu(spritePpu, 0x3f10, [0x0f, 0x16, 0x2a, 0x12]);
  spritePpu.writeReg(6, 0x20);
  spritePpu.writeReg(6, 0x00);
  for (let i = 0; i < 960; i++) spritePpu.writeReg(7, 1);
  spritePpu.writeReg(6, 0x23);
  spritePpu.writeReg(6, 0xc0);
  for (let i = 0; i < 64; i++) spritePpu.writeReg(7, 0);
  spritePpu.oam.fill(0xff);
  spritePpu.oam.set([0, 2, 0, 10], 0); // Y=0 -> row 0 on scanline 1
  spritePpu.writeReg(0, 0);
  spritePpu.writeReg(5, 0);
  spritePpu.writeReg(5, 0);
  spritePpu.writeReg(1, 0x1e);
  spritePpu.stepDots(2 * 341 * 262); // two frames so line 0 is fully rendered
  assert.deepEqual(pixelAt(spritePpu.framebuffer, 10, 0), paletteRgb(NES_PALETTE_RGB, 0x30), 'scanline 0 has background only');
  assert.deepEqual(pixelAt(spritePpu.framebuffer, 10, 1), paletteRgb(NES_PALETTE_RGB, 0x16), 'sprite appears on scanline 1');
});

/* ------------------------------------------------------------------ */
/* 12. Bild: Frame-Skip bei ungerader Frame-Zahl                       */
/* ------------------------------------------------------------------ */

test('Round 27 video: odd NTSC frame drops one dot, only while rendering; save-state safe', () => {
  const { ppu, mapper } = createPpuFixture({ mirroring: 'vertical' });
  ppu.writeReg(1, 0x1e);
  const measureFrame = () => {
    const start = ppu.frame;
    let dots = 0;
    while (ppu.frame === start) {
      ppu.tick();
      dots++;
    }
    return dots;
  };
  const lengths = [];
  for (let i = 0; i < 6; i++) lengths.push(measureFrame());
  assert.deepEqual(lengths, [89342, 89341, 89342, 89341, 89342, 89341]);
  assert.equal(lengths[0] + lengths[1], 2 * 89342 - 1, 'an even/odd frame pair loses exactly one dot');

  // Exact skip point: pre-render dot 339 jumps to scanline 0 dot 0.
  const exact = createPpuFixture({ mirroring: 'vertical' }).ppu;
  exact.writeReg(1, 0x08);
  exact.stepDots(341 * 262); // frame 0 -> frame 1 (oddFrame = true)
  assert.equal(exact.scanline, 0);
  assert.equal(exact.dot, 0);
  assert.equal(exact.oddFrame, true);
  exact.scanline = 261;
  exact.dot = 339;
  const frameBefore = exact.frame;
  exact.tick(); // process dot 339 -> would be dot 340, skipped
  assert.equal(exact.scanline, 0);
  assert.equal(exact.dot, 0);
  assert.equal(exact.frame, frameBefore + 1);
  assert.equal(exact.oddFrame, false);

  // Rendering disabled: full 341 dots even on odd frames.
  const off = createPpuFixture({ mirroring: 'vertical' }).ppu;
  off.stepDots(341 * 262);
  assert.equal(off.oddFrame, true);
  off.writeReg(1, 0x00);
  const offStart = off.frame;
  let offDots = 0;
  while (off.frame === offStart) {
    off.tick();
    offDots++;
  }
  assert.equal(offDots, 89342);

  // PAL and Dendy never skip the dot (312 scanlines, all frames full length).
  for (const timing of [PAL_TIMING, DENDY_TIMING]) {
    const pal = new Ppu({ mapper, mirroring: 'vertical', timing });
    pal.writeReg(1, 0x1e);
    pal.stepDots(timing.dotsPerScanline * timing.scanlinesPerFrame);
    assert.equal(pal.oddFrame, true);
    const start = pal.frame;
    let dots = 0;
    while (pal.frame === start) {
      pal.tick();
      dots++;
    }
    assert.equal(dots, timing.dotsPerScanline * timing.scanlinesPerFrame, `${timing.name} odd frame`);
  }

  // Save state at pre-render dot 339 keeps oddFrame and the skip point.
  const saved = createPpuFixture({ mirroring: 'vertical' }).ppu;
  saved.writeReg(1, 0x08);
  saved.stepDots(341 * 262);
  saved.scanline = 261;
  saved.dot = 339;
  const snapshot = saved.saveState();
  const restored = new Ppu({ mapper: saved.mapper, mirroring: 'vertical' });
  restored.loadState(snapshot);
  assert.equal(restored.oddFrame, true);
  restored.tick();
  assert.equal(restored.scanline, 0);
  assert.equal(restored.dot, 0);
  assert.equal(restored.frame, saved.frame + 1);
  assert.equal(NTSC_TIMING.scanlinesPerFrame, 262);
});

/* ------------------------------------------------------------------ */
/* 13. Bild: 8x16-Sprites                                              */
/* ------------------------------------------------------------------ */

test('Round 27 video: 8x16 sprites select the odd tile table and flip as a 16-pixel pair', () => {
  const scene = (tile, attr) => {
    const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
    // Even tile index $10 uses table $0000 (tiles $10/$11).
    writeChrTile(chr, 0x010, [0x80, 0, 0, 0, 0, 0, 0, 0], new Array(8).fill(0));
    writeChrTile(chr, 0x011, new Array(8).fill(0), new Array(8).fill(0));
    // Odd tile index $11 uses table $1000 (tiles $10/$11) with a distinct pattern.
    writeChrTile(chr, 0x110, [0x01, 0, 0, 0, 0, 0, 0, 0], new Array(8).fill(0));
    writeChrTile(chr, 0x111, new Array(8).fill(0), new Array(8).fill(0xff));
    writeVramViaPpu(ppu, 0x3f00, [0x0f, 0x30, 0x16, 0x12]);
    writeVramViaPpu(ppu, 0x3f10, [0x0f, 0x30, 0x16, 0x12]);
    ppu.writeReg(6, 0x00);
    ppu.writeReg(6, 0x00);
    ppu.oam.fill(0xff);
    ppu.oam.set([9, tile, attr, 20], 0); // rows 0..15 on lines 10..25
    ppu.writeReg(0, 0x20); // 8x16 sprites
    ppu.writeReg(5, 0);
    ppu.writeReg(5, 0);
    ppu.writeReg(1, 0x1e);
    ppu.stepDots(341 * 262);
    ppu.stepDots(26 * 341);
    return ppu;
  };

  // Odd tile $11: top half = table $1000 tile $10 row0 (right-edge pixel),
  // bottom half = tile $11 row7 (solid colour 2).
  let ppu = scene(0x11, 0x00);
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 10), paletteRgb(NES_PALETTE_RGB, 0x0f), 'odd table top row 0 left');
  assert.deepEqual(pixelAt(ppu.framebuffer, 27, 10), paletteRgb(NES_PALETTE_RGB, 0x30), 'odd table top row 0 right pixel');
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 25), paletteRgb(NES_PALETTE_RGB, 0x16), 'odd table bottom row solid colour 2');
  assert.deepEqual(pixelAt(ppu.framebuffer, 27, 25), paletteRgb(NES_PALETTE_RGB, 0x16));

  // Vertical flip mirrors the whole 16-row pair: bottom row appears at line 10.
  ppu = scene(0x11, 0x80);
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 10), paletteRgb(NES_PALETTE_RGB, 0x16), 'v-flip top = bottom tile row 7');
  assert.deepEqual(pixelAt(ppu.framebuffer, 27, 10), paletteRgb(NES_PALETTE_RGB, 0x16));
  assert.deepEqual(pixelAt(ppu.framebuffer, 27, 25), paletteRgb(NES_PALETTE_RGB, 0x30), 'v-flip bottom = top tile row 0 right pixel');

  // Horizontal flip moves the top row's right pixel to the left.
  ppu = scene(0x11, 0x40);
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 10), paletteRgb(NES_PALETTE_RGB, 0x30), 'h-flip top row left pixel');
  assert.deepEqual(pixelAt(ppu.framebuffer, 27, 10), paletteRgb(NES_PALETTE_RGB, 0x0f), 'h-flip top row right cleared');

  // Even tile $10 selects table $0000: top row has a left pixel, bottom is empty.
  ppu = scene(0x10, 0x00);
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 10), paletteRgb(NES_PALETTE_RGB, 0x30), 'even table top row 0 left pixel');
  assert.deepEqual(pixelAt(ppu.framebuffer, 21, 10), paletteRgb(NES_PALETTE_RGB, 0x0f), 'even table top row 0 single pixel');
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 25), paletteRgb(NES_PALETTE_RGB, 0x0f), 'even table bottom half empty');

  // Save state mid-frame (line 10 dot 1, after line sprites were fetched)
  // keeps the 8x16 control bit, line sprites and secondary OAM.
  const live = scene(0x11, 0xc0);
  live.stepDots((262 - 26 + 10) * 341 + 1);
  assert.equal(live.scanline, 10);
  assert.ok(live.dot >= 1 && live.dot < 250, `mid-line save point (dot ${live.dot})`);
  const snapshot = live.saveState();
  const restored = new Ppu({ mapper: live.mapper, mirroring: 'vertical' });
  restored.loadState(snapshot);
  assert.equal(restored.ctrl & 0x20, 0x20, '8x16 sprite mode survives the restore');
  for (let i = 0; i < 16 * 341; i++) {
    live.tick();
    restored.tick();
  }
  assert.deepEqual(pixelAt(restored.framebuffer, 20, 10), pixelAt(live.framebuffer, 20, 10));
  assert.deepEqual(pixelAt(restored.framebuffer, 27, 25), pixelAt(live.framebuffer, 27, 25));
  for (let y = 10; y <= 25; y++) {
    for (let x = 20; x <= 27; x++) {
      assert.deepEqual(pixelAt(restored.framebuffer, x, y), pixelAt(live.framebuffer, x, y));
    }
  }
});

/* ------------------------------------------------------------------ */
/* 14. Eingabe: Four Score mit vier Spielern                           */
/* ------------------------------------------------------------------ */

function configureWhiteScene(sys) {
  const ppu = sys.ppu;
  ppu.writeReg(6, 0x20);
  ppu.writeReg(6, 0x00);
  for (let i = 0; i < 960; i++) ppu.writeReg(7, 1);
  ppu.writeReg(6, 0x23);
  ppu.writeReg(6, 0xc0);
  for (let i = 0; i < 64; i++) ppu.writeReg(7, 0);
  ppu.writeReg(6, 0x3f);
  ppu.writeReg(6, 0x00);
  for (let i = 0; i < 32; i++) ppu.writeReg(7, i % 4 === 0 ? 0x0f : 0x30);
  ppu.writeReg(0, 0x00);
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 0);
  ppu.writeReg(1, 0x0a);
}

function bitString(mask) {
  const bits = [];
  for (let i = 0; i < 8; i++) bits.push((mask >> i) & 1);
  return bits;
}

test('Round 27 input Four Score: four players over two ports, read order, signatures and switching', () => {
  const bytes = romBytes('polycore-input27.nes');
  assert.equal(bytesEqual(buildInput27Rom(), bytes), true, 'polycore-input27.nes matches its generator');
  assert.equal(bytesEqual(buildInput27Rom(), bytes), true);
  const parsed = parseInes(bytes);
  assert.equal(parsed.mapper, 0);
  assert.equal(parsed.prgRom.length, 16384);
  assert.equal(parsed.chrRom.length, 8192);

  const { sys } = loadRom('polycore-input27.nes');
  sys.setInputDevice(0, 'fourScore');
  assert.deepEqual(sys.getInputDevices(), ['fourScore', 'fourScore'], 'the adapter plugs into both ports');
  const masks = [0xa5, 0x5a, 0x3c, 0xc3];
  masks.forEach((mask, index) => sys.setFourScoreController(index, mask));
  sys.runFrame();
  assert.equal(sys.ram[0x00], 0x5e);
  const sig4016 = [0, 0, 0, 1, 0, 0, 0, 0];
  const sig4017 = [0, 0, 1, 0, 0, 0, 0, 0];
  const expected4016 = [...bitString(masks[0]), ...bitString(masks[2]), ...sig4016];
  const expected4017 = [...bitString(masks[1]), ...bitString(masks[3]), ...sig4017];
  assert.deepEqual(Array.from(sys.ram.subarray(0x20, 0x38)), expected4016, '$4016 = player 1, player 3, signature');
  assert.deepEqual(Array.from(sys.ram.subarray(0x40, 0x58)), expected4017, '$4017 = player 2, player 4, signature');
  assert.equal(sys.ram[0x01], 0x41, '$4016 is idle high after 24 bits (+ open bus $40)');
  assert.equal(sys.ram[0x02], 0x41, '$4017 is idle high after 24 bits (+ open bus $40)');

  // Changing players and re-strobing restarts the 24-bit report in order.
  sys.setFourScoreController(0, 0x0f);
  sys.setFourScoreController(1, 0xf0);
  sys.setFourScoreController(2, 0x81);
  sys.setFourScoreController(3, 0x18);
  sys.runFrame();
  assert.deepEqual(
    Array.from(sys.ram.subarray(0x20, 0x38)),
    [...bitString(0x0f), ...bitString(0x81), ...sig4016],
  );
  assert.deepEqual(
    Array.from(sys.ram.subarray(0x40, 0x58)),
    [...bitString(0xf0), ...bitString(0x18), ...sig4017],
  );

  // Switching one port away from the adapter disables Four Score on both
  // ports: both now reply with standard controller streams (8 bits + ones).
  sys.setInputDevice(0, 'standard');
  assert.deepEqual(sys.getInputDevices(), ['standard', 'standard']);
  sys.setController(0, 0xa5);
  sys.setController(1, 0x3c);
  sys.runFrame();
  assert.deepEqual(Array.from(sys.ram.subarray(0x20, 0x38)), [...bitString(0xa5), ...new Array(16).fill(1)]);
  assert.deepEqual(Array.from(sys.ram.subarray(0x40, 0x58)), [...bitString(0x3c), ...new Array(16).fill(1)]);

  // Re-enabling restores all four players (controllers 3/4 were kept).
  sys.setFourScore(true);
  assert.deepEqual(sys.getInputDevices(), ['fourScore', 'fourScore']);
  sys.setFourScoreController(0, 0x12);
  sys.setFourScoreController(1, 0x34);
  sys.setFourScoreController(2, 0x56);
  sys.setFourScoreController(3, 0x78);
  sys.runFrame();
  assert.deepEqual(
    Array.from(sys.ram.subarray(0x20, 0x38)),
    [...bitString(0x12), ...bitString(0x56), ...sig4016],
  );
  assert.deepEqual(
    Array.from(sys.ram.subarray(0x40, 0x58)),
    [...bitString(0x34), ...bitString(0x78), ...sig4017],
  );

  // Selecting a Zapper also drops the adapter on both ports.
  sys.setZapper(10, 20, { port: 1 });
  assert.deepEqual(sys.getInputDevices(), ['standard', 'zapper']);
  sys.setFourScore(false);
  assert.deepEqual(sys.getInputDevices(), ['standard', 'zapper']);
});

/* ------------------------------------------------------------------ */
/* 15. Eingabe: Zapper-Trefferzeitpunkt                                */
/* ------------------------------------------------------------------ */

function whiteBeamScene(color = 0x30) {
  const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
  writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0));
  writeVramViaPpu(ppu, 0x3f00, [0x0f, color, color, color]);
  ppu.writeReg(6, 0x20);
  ppu.writeReg(6, 0x00);
  for (let i = 0; i < 960; i++) ppu.writeReg(7, 1);
  ppu.writeReg(6, 0x23);
  ppu.writeReg(6, 0xc0);
  for (let i = 0; i < 64; i++) ppu.writeReg(7, 0);
  ppu.writeReg(0, 0x00);
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 0);
  ppu.writeReg(1, 0x0a); // background only, left column shown
  ppu.stepDots(341 * 262);
  return ppu;
}

test('Round 27 input Zapper: exact beam hit dots and full-system light timing through $4017', () => {
  // Dot-exact direct beam: target (40, 60), window +-4 -> light only while
  // the beam pixel (dot - 1) is within 4 dots, i.e. dots 37..45.
  const ppu = whiteBeamScene();
  ppu.stepDots(60 * 341);
  assert.equal(ppu.scanline, 60);
  const zapper = new Zapper({ x: 40, y: 60, windowDots: 4, radius: 0, persistence: 0 });
  const hits = [];
  for (let i = 0; i < 341; i++) {
    const value = zapper.read(ppu);
    if ((value & ZAPPER_LIGHT_BIT) === 0) hits.push(ppu.dot);
    ppu.tick();
  }
  assert.deepEqual(hits, [37, 38, 39, 40, 41, 42, 43, 44, 45], 'light is detected on the exact beam dots');
  assert.equal(isZapperLightDetected(zapper, ppu), false, 'dark again after the window');

  // Window 0 hits only dot x+1; radius 1 extends the hit to adjacent lines.
  const narrowPpu = whiteBeamScene();
  narrowPpu.stepDots(60 * 341);
  const narrow = new Zapper({ x: 40, y: 60, windowDots: 0, radius: 0, persistence: 0 });
  const narrowHits = [];
  for (let i = 0; i < 341; i++) {
    if ((narrow.read(narrowPpu) & ZAPPER_LIGHT_BIT) === 0) narrowHits.push(narrowPpu.dot);
    narrowPpu.tick();
  }
  assert.deepEqual(narrowHits, [41], 'window 0 hits exactly the target pixel dot x+1');

  const radiusPpu = whiteBeamScene();
  radiusPpu.stepDots(59 * 341);
  const wide = new Zapper({ x: 40, y: 60, windowDots: 0, radius: 1, persistence: 0 });
  const radiusHits = [];
  for (let i = 0; i < 3 * 341; i++) {
    const line = radiusPpu.scanline;
    const dot = radiusPpu.dot;
    if ((wide.read(radiusPpu) & ZAPPER_LIGHT_BIT) === 0) radiusHits.push([line, dot]);
    radiusPpu.tick();
  }
  assert.deepEqual(radiusHits, [[59, 41], [60, 41], [61, 41]], 'radius 1 includes lines y-1, y and y+1');

  // Trigger bit is independent of the light-sense bit and of the hit window.
  const triggerZapper = new Zapper({ x: 40, y: 60, windowDots: 4, radius: 0, persistence: 0, trigger: true });
  assert.equal(triggerZapper.read(ppu) & ZAPPER_TRIGGER_BIT, ZAPPER_TRIGGER_BIT);
  assert.equal(triggerZapper.read(ppu) & ZAPPER_LIGHT_BIT, ZAPPER_LIGHT_BIT, 'trigger does not create light');

  // A dark target never detects light even at the exact beam dot.
  const darkPpu = whiteBeamScene(0x0f);
  darkPpu.stepDots(60 * 341 + 37);
  const darkZapper = new Zapper({ x: 40, y: 60, windowDots: 4, radius: 0, persistence: 0 });
  assert.equal(darkZapper.read(darkPpu) & ZAPPER_LIGHT_BIT, ZAPPER_LIGHT_BIT, 'dark pixel gives no hit');
  assert.equal(isZapperLightDetected(darkZapper, darkPpu), false);

  // Full system with the input ROM: white background, Zapper on port 2,
  // polling $4017 through the CPU. With 26-line persistence the beam at
  // line 80 charges the capacitor; the exponential decay crosses the 0.1
  // threshold 26 lines after the beam dot, so the poll cadence observes the
  // light bit from line 80 through line 106 (the read on line 106 still falls
  // just under 26 line-times after the charge dot).
  const sys = new Nes(new NesCartridge(parseInes(romBytes('polycore-input27.nes'))), {
    headless: true,
    renderPixels: true,
    rewind: false,
  });
  configureWhiteScene(sys);
  sys.setZapper(60, 80, { port: 1, windowDots: 8, radius: 0 });
  assert.equal(sys.input.zappers[1].persistence, 26);
  sys.runFrame(); // fill the framebuffer with white
  assert.deepEqual(pixelAt(sys.framebuffer, 60, 80), paletteRgb(NES_PALETTE_RGB, 0x30));

  const reads = [];
  const originalReadPort = sys.input.readPort.bind(sys.input);
  sys.input.readPort = (port, currentPpu) => {
    const value = originalReadPort(port, currentPpu);
    if (port === 1) {
      reads.push({ frame: currentPpu.frame, line: currentPpu.scanline, dot: currentPpu.dot, value });
    }
    return value;
  };
  sys.runFrame();
  const lightReads = reads.filter((entry) => (entry.value & ZAPPER_LIGHT_BIT) === 0);
  assert.ok(lightReads.length > 0, 'the CPU sees the Zapper light bit go active');
  assert.ok(reads.length > 100, 'the ROM polls $4017 throughout the frame');
  assert.ok(lightReads.every((entry) => entry.line >= 80 && entry.line <= 106), 'light only during the target line and afterglow');
  const lightLines = [...new Set(lightReads.map((entry) => entry.line))];
  assert.deepEqual(lightLines, Array.from({ length: 27 }, (_, i) => 80 + i), 'target line plus poll-visible afterglow through line 106');
  assert.equal(lightReads[0].line, 80);
  assert.ok(lightReads[0].dot >= 61, 'first hit read happens after the beam crosses pixel 60');
  assert.equal(lightReads[lightReads.length - 1].line, 106);

  // With trigger pulled, bit 4 is set in the raw $4017 byte the ROM stores.
  sys.setZapperTrigger(true);
  sys.runFrame();
  assert.equal(sys.ram[0x02] & ZAPPER_TRIGGER_BIT, ZAPPER_TRIGGER_BIT, 'raw $4017 read carries the trigger bit');

  // Direct-window-only mode: the ROM samples $4017 about every 81 dots, so
  // the 60-dot direct window can be caught once or twice on line 80 (no
  // afterglow, later lines stay dark).
  const direct = new Nes(new NesCartridge(parseInes(romBytes('polycore-input27.nes'))), {
    headless: true,
    renderPixels: true,
    rewind: false,
  });
  configureWhiteScene(direct);
  direct.setZapper(60, 80, { port: 1, windowDots: 60, radius: 0, persistence: 0 });
  direct.runFrame();
  const directReads = [];
  const directOriginal = direct.input.readPort.bind(direct.input);
  direct.input.readPort = (port, currentPpu) => {
    const value = directOriginal(port, currentPpu);
    if (port === 1) directReads.push({ line: currentPpu.scanline, dot: currentPpu.dot, value });
    return value;
  };
  direct.runFrame();
  const directHits = directReads.filter((entry) => (entry.value & ZAPPER_LIGHT_BIT) === 0);
  assert.ok(directHits.length >= 1 && directHits.length <= 2, `window-only mode direct hits: ${directHits.length}`);
  assert.ok(directHits.every((entry) => entry.line === 80), 'window-only hits stay on target line');
});

/* ------------------------------------------------------------------ */
/* 16. Bench: Regressionsschwelle und Runde-26-Referenz                */
/* ------------------------------------------------------------------ */

test('Round 30/53 bench regression: stored reference values, threshold comparison, report and exit codes', () => {
  assert.equal(BENCH_REFERENCE_VERSION, 1);
  assert.equal(DEFAULT_REGRESSION_THRESHOLD_PERCENT, 5);
  const reference = loadBenchReference(DEFAULT_BENCH_REFERENCE);
  assert.equal(reference.version, 1);
  assert.equal(reference.frames, 300);
  assert.equal(reference.thresholdPercent, 5);
  assert.match(reference.source, /Runde 53/);
  assert.equal(Object.keys(reference.roms).length, 89, 'reference holds all 89 Round 30 ROMs');
  assert.equal(reference.roms['polycore-mmc5.nes'].fps, 19.6);
  assert.equal(reference.roms['polycore-apu-timing.nes'].fps, 43.5);
  assert.equal(reference.roms['polycore-dmc.nes'].fps, 25.4);
  assert.equal(reference.roms['polycore-colordreams.nes'].fps, 31.6);
  const totalMs = Object.values(reference.roms).reduce((sum, entry) => sum + entry.ms, 0);
  assert.ok(Math.abs(totalMs - 883665.6) < 2, `reference ms sum matches Round 53 total (${totalMs.toFixed(1)})`);
  assert.equal(reference.roms['polycore-mapper19-audio.nes'].ms, 8670.5);
  assert.equal(reference.roms['polycore-fme7-512k.nes'].ms, 8287.3);
  assert.equal(reference.roms['polycore-vrc7b.nes'].ms, 12244.9);
  assert.equal(reference.roms['polycore-mmc5-scanline.nes'].ms, 13761.5);
  assert.equal(reference.roms['polycore-demo.nes'].ms, 17142.9);

  // Pure comparison: threshold 20 % allows 80 % of the reference FPS.
  const report = {
    frames: 300,
    roms: [
      { file: 'ok.nes', fps: 100 },
      { file: 'edge.nes', fps: 80 },
      { file: 'slow.nes', fps: 79.9 },
      { file: 'new.nes', fps: 50 },
    ],
  };
  const syntheticRef = {
    version: 1,
    source: 'synthetic',
    frames: 300,
    thresholdPercent: 20,
    roms: { 'ok.nes': { fps: 100 }, 'edge.nes': { fps: 100 }, 'slow.nes': { fps: 100 } },
  };
  const comparison = compareWithReference(report, syntheticRef, { threshold: 20 });
  assert.equal(comparison.ok, false);
  assert.equal(comparison.checked, 3);
  assert.equal(comparison.passed, 2);
  assert.equal(comparison.failed, 1);
  assert.deepEqual(comparison.unreferenced, ['new.nes']);
  assert.deepEqual(comparison.missing, []);
  assert.equal(comparison.regressions.length, 1);
  assert.equal(comparison.regressions[0].file, 'slow.nes');
  assert.ok(Math.abs(comparison.regressions[0].allowedFps - 80) < 1e-9);
  assert.ok(Math.abs(comparison.regressions[0].percentSlower - 20.1) < 1e-9);
  const strict = compareWithReference(report, syntheticRef, { threshold: 0 });
  assert.equal(strict.ok, false);
  assert.deepEqual(strict.regressions.map((entry) => entry.file), ['edge.nes', 'slow.nes']);
  const relaxed = compareWithReference(report, syntheticRef, { threshold: 25 });
  assert.equal(relaxed.ok, true, '25 % threshold passes the 79.9 FPS ROM');
  assert.throws(() => compareWithReference(report, syntheticRef, { threshold: 101 }), /between 0 and 100/);
  assert.throws(() => compareWithReference(report, syntheticRef, { threshold: -1 }), /between 0 and 100/);
  const withMissing = compareWithReference(
    { frames: 300, roms: [{ file: 'ok.nes', fps: 100 }] },
    syntheticRef,
  );
  assert.deepEqual(withMissing.missing.sort(), ['edge.nes', 'slow.nes']);
  assert.equal(withMissing.ok, true);

  const regressionText = formatRegressionReport(comparison);
  assert.match(regressionText, /Regression check \(synthetic; threshold 20%\)/);
  assert.match(regressionText, /2\/3 referenced ROM\(s\) within threshold, 1 slower, 1 unreferenced/);
  assert.match(regressionText, /REGRESSION: ROM\(s\) slower than the allowed reference threshold/);
  assert.match(regressionText, /slow\.nes: 79\.9 FPS < 80\.0 FPS allowed \(reference 100\.0 FPS, 20\.1% slower\)/);
  assert.match(regressionText, /Unreferenced \(no stored value\): new\.nes/);
  assert.match(formatRegressionReport(relaxed), /3\/3 referenced ROM\(s\) within threshold, 0 slower/);

  const textReport = formatBenchReport({
    frames: 20,
    roms: [{ file: 'a.nes', frames: 20, ms: 100, fps: 200, mapper: 0, p95Ms: 19, slowestFrames: [] }],
    totalFrames: 20,
    totalMs: 100,
    totalFps: 200,
    p95Ms: 19,
    slowestFrames: [],
    regression: comparison,
  });
  assert.match(textReport, /TOTAL \(1 ROMs, 20 frames\): 100\.0 ms, 200\.0 FPS/);
  assert.match(textReport, /Regression check \(synthetic; threshold 20%\)/);

  // Invalid reference files raise usage errors.
  const dir = mkdtempSync(join(tmpdir(), 'polycore-bench27-'));
  try {
    const writeRef = (name, data) => {
      const path = join(dir, name);
      writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data));
      return path;
    };
    assert.throws(() => loadBenchReference(join(dir, 'missing.json')), /Reference file not found/);
    assert.throws(() => loadBenchReference(writeRef('bad.json', '{not json')), /not valid JSON/);
    assert.throws(() => loadBenchReference(writeRef('version.json', { version: 9, frames: 300, roms: { a: { fps: 1 } } })), /version/);
    assert.throws(() => loadBenchReference(writeRef('frames.json', { version: 1, frames: 0, roms: { a: { fps: 1 } } })), /frames/);
    assert.throws(() => loadBenchReference(writeRef('empty.json', { version: 1, frames: 300, roms: {} })), /no ROM entries/);
    assert.throws(() => loadBenchReference(writeRef('fps.json', { version: 1, frames: 300, roms: { a: { fps: 0 } } })), /positive fps/);

    copyFileSync(join(ROM_DIR, 'polycore-demo.nes'), join(dir, 'a-demo.nes'));
    copyFileSync(join(ROM_DIR, 'polycore-mapper87.nes'), join(dir, 'b-j87.nes'));
    const highRef = writeRef('high.json', {
      version: 1,
      source: 'test reference',
      frames: 1,
      thresholdPercent: 20,
      roms: { 'a-demo.nes': { fps: 1000000, ms: 0.001 } },
    });
    const lowRef = writeRef('low.json', {
      version: 1,
      source: 'test reference',
      frames: 1,
      thresholdPercent: 20,
      roms: { 'a-demo.nes': { fps: 0.001, ms: 1000000 } },
    });
    const runBench = (args) =>
      spawnSync(process.execPath, [BENCH_SCRIPT, ...args], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 60000,
      });

    const help = runBench(['--help']);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /--reference/);
    assert.match(help.stdout, /--threshold/);
    assert.match(help.stdout, /--no-reference/);

    const failed = runBench(['--roms', dir, '--frames', '1', '--reference', highRef, '--threshold', '0']);
    assert.equal(failed.status, 1, failed.stderr || failed.stdout);
    assert.match(failed.stdout, /REGRESSION: ROM\(s\) slower than the allowed reference threshold/);
    assert.match(failed.stderr, /bench: regression: a-demo\.nes is slower than the reference threshold/);
    assert.match(failed.stdout, /Unreferenced \(no stored value\): b-j87\.nes/);

    const failedJson = runBench(['--roms', dir, '--frames', '1', '--reference', highRef, '--threshold', '0', '--json']);
    assert.equal(failedJson.status, 1, failedJson.stderr || failedJson.stdout);
    const parsedFailed = JSON.parse(failedJson.stdout);
    assert.equal(parsedFailed.regression.ok, false);
    assert.equal(parsedFailed.regression.failed, 1);
    assert.equal(parsedFailed.regression.regressions[0].file, 'a-demo.nes');
    assert.deepEqual(parsedFailed.regression.unreferenced, ['b-j87.nes']);

    const passed = runBench(['--roms', dir, '--frames', '1', '--reference', lowRef, '--threshold', '0']);
    assert.equal(passed.status, 0, passed.stderr || passed.stdout);
    assert.match(passed.stdout, /1\/1 referenced ROM\(s\) within threshold, 0 slower/);

    const skipped = runBench(['--roms', dir, '--frames', '1', '--reference', highRef, '--threshold', '0', '--no-reference']);
    assert.equal(skipped.status, 0, skipped.stderr || skipped.stdout);
    assert.doesNotMatch(skipped.stdout, /Regression check/);

    const missingRef = runBench(['--roms', dir, '--frames', '1', '--reference', join(dir, 'missing.json')]);
    assert.equal(missingRef.status, 2);
    assert.match(missingRef.stderr, /Reference file not found/);
    const badThreshold = runBench(['--roms', dir, '--frames', '1', '--reference', lowRef, '--threshold', '120']);
    assert.equal(badThreshold.status, 2);
    assert.match(badThreshold.stderr, /--threshold must be a number between 0 and 100/);

    // The default reference file is used when --reference is omitted; new
    // ROM names are unreferenced and do not fail.
    const defaultRun = runBench(['--roms', dir, '--frames', '1']);
    assert.equal(defaultRun.status, 0, defaultRun.stderr || defaultRun.stdout);
    assert.match(defaultRun.stdout, /0\/0 referenced ROM\(s\) within threshold, 0 slower, 2 unreferenced/);

    const reportFromApi = runBenchmark({ frames: 1, roms: dir });
    assert.equal(reportFromApi.roms.length, 2);
    assert.equal(reportFromApi.regression, undefined, 'runBenchmark itself stays reference-free');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
