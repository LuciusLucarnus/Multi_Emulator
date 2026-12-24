import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Apu,
  DMC_RATE_TABLE,
  Nes,
  NesCartridge,
  NTSC_TIMING,
  hashNesState,
  mixChannels,
  parseInes,
} from '../../systems/nes/index.js';
import { OAM_DECAY_DOTS, oamDecayByte } from '../../systems/nes/Ppu.js';
import { assemble6502 } from '../../scripts/asm6502.js';
import { buildDmcRom } from '../../scripts/make-test-rom.js';
import {
  DEFAULT_STATE_FRAMES,
  checkRomState,
  firstStateDifference,
  formatStateCheckReport,
  runStateCheckFolder,
  serializeStateBytes,
  summarizeStateCheck,
} from '../../scripts/statecheck.js';
import { createPpuFixture, makeInesRom, assembleNesRom, bytesEqual } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');
const STATE_SCRIPT = join(ROOT, 'scripts', 'statecheck.js');

function romBytes(file) {
  return new Uint8Array(readFileSync(join(ROM_DIR, file)));
}

function stateSnapshot(sys) {
  return JSON.parse(JSON.stringify(sys.serializeState()));
}

// --- Statecheck -----------------------------------------------------------

test('Round 26 statecheck: reloads byte-identically, reports and exits cleanly', () => {
  assert.equal(DEFAULT_STATE_FRAMES, 60);
  const saved = serializeStateBytes({ a: [1, 2, 3], b: 'x' });
  const same = serializeStateBytes({ a: [1, 2, 3], b: 'x' });
  const other = serializeStateBytes({ a: [1, 9, 3], b: 'x' });
  assert.equal(firstStateDifference(saved, same), -1);
  const diff = firstStateDifference(saved, other);
  assert.ok(diff >= 0 && saved[diff] !== other[diff], 'first differing byte is reported');
  assert.equal(firstStateDifference(saved, saved.subarray(0, 5)), 5, 'length differences count');

  const dir = mkdtempSync(join(tmpdir(), 'polycore-statecheck26-'));
  try {
    copyFileSync(join(ROM_DIR, 'polycore-dmc.nes'), join(dir, 'dmc.nes'));
    copyFileSync(join(ROM_DIR, 'polycore-colordreams.nes'), join(dir, 'colordreams.nes'));
    const results = runStateCheckFolder(dir, { frames: 60 });
    assert.equal(results.length, 2);
    for (const result of results) {
      assert.equal(result.result, 'OK', `${result.file}: ${result.errors.join('; ')}`);
      assert.match(result.stateChecksum, /^[0-9a-f]{16}$/);
      assert.equal(result.stateChecksum, result.reloadedChecksum);
      assert.match(result.continuedChecksum, /^[0-9a-f]{16}$/);
      assert.deepEqual(result.errors, []);
    }
    assert.deepEqual(summarizeStateCheck(results), { total: 2, ok: 2, fail: 0 });
    const report = formatStateCheckReport(results);
    assert.match(report, /dmc\.nes\s*\|\s*OK\s*\|/);
    assert.match(report, /Summary: 2 ROM\(s\): 2 OK, 0 FAIL/);

    const single = checkRomState(join(dir, 'dmc.nes'), { frames: 60 });
    assert.equal(single.result, 'OK', single.errors.join('; '));
    assert.equal(single.stateChecksum, single.reloadedChecksum);

    const cli = spawnSync(
      process.execPath,
      [STATE_SCRIPT, dir, '--frames', '3'],
      { cwd: ROOT, encoding: 'utf8', timeout: 60000 },
    );
    assert.equal(cli.status, 0, cli.stderr || cli.stdout);
    assert.match(cli.stdout, /Save-state check:/);
    assert.match(cli.stdout, /colordreams\.nes\s*\|\s*OK\s*\|/);
    assert.match(cli.stdout, /dmc\.nes\s*\|\s*OK\s*\|/);
    assert.match(cli.stdout, /Summary: 2 ROM\(s\): 2 OK, 0 FAIL/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- DMC channel ----------------------------------------------------------

function freshDmcApu({ irqInhibit = true } = {}) {
  const apu = new Apu();
  if (irqInhibit) apu.writeReg(0x4017, 0x40);
  return apu;
}

test('Round 26 DMC: hardware rate table, bit clock and direct load', () => {
  assert.deepEqual(DMC_RATE_TABLE, [428, 380, 340, 320, 286, 254, 226, 214, 190, 160, 142, 128, 106, 84, 72, 54]);
  assert.equal(DMC_RATE_TABLE.length, 16);

  for (let index = 0; index < 16; index++) {
    const apu = freshDmcApu();
    apu.readMemory = () => 0xff;
    apu.writeReg(0x4010, index);
    apu.writeReg(0x4012, 0x80);
    apu.writeReg(0x4013, 0x01);
    apu.writeReg(0x4015, 0x10);
    const period = DMC_RATE_TABLE[index];
    assert.equal(apu.dmc.timer.period, period, `rate ${index} timer period`);
    const rateHz = NTSC_TIMING.cpuFrequency / period;
    const expectedHz = [4181.71, 4709.93, 5264.04, 5593.04, 6257.95, 7046.35, 7919.35, 8363.43, 9419.86, 11186.08, 12604.04, 13982.6, 16884.65, 21306.82, 24857.96, 33143.94][index];
    assert.ok(Math.abs(rateHz - expectedHz) < 0.01, `rate ${index} = ${rateHz.toFixed(2)} Hz`);
    apu.step(period * 4);
    assert.equal(apu.dmc.timerClockCount, 4, `rate ${index} clocks four bits in 4 periods`);
    assert.equal(apu.dmc.timer.elapsed, 0);
    assert.equal(apu.dmc.bytesRemaining, 15, `rate ${index} fetched one byte plus buffer reload`);
    assert.equal(apu.dmc.bufferValid, true);
  }

  // Output unit timing at the fastest rate: one bit every 54 CPU cycles.
  const timed = freshDmcApu();
  timed.readMemory = () => 0xff;
  timed.writeReg(0x4010, 0x0f);
  timed.writeReg(0x4011, 0x00);
  timed.writeReg(0x4013, 0x01);
  timed.writeReg(0x4015, 0x10);
  timed.step(54);
  assert.equal(timed.dmc.timerClockCount, 1);
  assert.equal(timed.dmc.outputLevel, 2, 'first $FF bit raises the 7-bit DAC by 2');
  timed.step(54 * 7);
  assert.equal(timed.dmc.timerClockCount, 8);
  assert.equal(timed.dmc.outputLevel, 16, 'eight $FF bits raise the DAC by 16');
  assert.equal(timed.dmc.bitsRemaining, 0, 'the first byte has shifted out');

  // $4011 direct load works while idle and ignores bit 7.
  const direct = freshDmcApu();
  assert.equal(direct.dmc.output, 0);
  direct.writeReg(0x4011, 0x7f);
  assert.equal(direct.dmc.output, 127);
  assert.equal(direct.mix(), mixChannels(0, 0, direct.triangle.output, 0, 127));
  direct.writeReg(0x4011, 0xff);
  assert.equal(direct.dmc.output, 127, 'bit 7 is ignored');
  direct.writeReg(0x4011, 0x41);
  assert.equal(direct.dmc.output, 65);
  assert.equal(direct.mix(), mixChannels(0, 0, direct.triangle.output, 0, 65));
  assert.equal(direct.dmc.enabled, false, 'direct load does not enable playback');

  // A direct load during playback immediately overrides the current DAC level.
  const live = freshDmcApu();
  live.readMemory = () => 0xff;
  live.writeReg(0x4010, 0x0f);
  live.writeReg(0x4013, 0x01);
  live.writeReg(0x4015, 0x10);
  live.step(54);
  assert.equal(live.dmc.outputLevel, 2);
  live.writeReg(0x4011, 0x10);
  assert.equal(live.dmc.outputLevel, 16);
  live.step(54);
  assert.equal(live.dmc.outputLevel, 18, 'playback continues from the direct-load level');
});

test('Round 26 DMC: sample-end IRQ, loop, status flags and clearing', () => {
  const fetchCycles = (apu, until, limit = 50000) => {
    let cycles = 0;
    while (!until() && cycles < limit) {
      apu.step(1);
      cycles++;
    }
    return cycles;
  };

  // Non-looping 17-byte sample: $4015 bit 4 while active, bit 7 at the end.
  const apu = freshDmcApu();
  const reads = [];
  apu.readMemory = (address) => {
    reads.push(address);
    return 0xaa;
  };
  apu.writeReg(0x4010, 0x80 | 0x0f); // IRQ on, loop off, rate $F
  apu.writeReg(0x4012, 0x80); // $E000
  apu.writeReg(0x4013, 0x01); // 17 bytes
  apu.writeReg(0x4015, 0x10);
  apu.step(20);
  assert.equal(apu.peekStatus() & 0x10, 0x10, '$4015 bit 4 shows bytes remaining');
  assert.equal(apu.peekStatus() & 0x80, 0, 'DMC IRQ is not set early');
  const cyclesToIrq = fetchCycles(apu, () => apu.dmc.irqFlag);
  assert.ok(cyclesToIrq > 6000 && cyclesToIrq < 7000, `sample IRQ after ~6538 cycles (got ${cyclesToIrq})`);
  assert.equal(apu.dmc.bytesRemaining, 0);
  assert.equal(reads.length, 17);
  assert.deepEqual(reads, Array.from({ length: 17 }, (_, i) => 0xe000 + i));
  assert.equal(apu.dmc.currentAddress, 0xe011);
  assert.equal(apu.peekStatus() & 0x80, 0x80);
  assert.equal(apu.peekStatus() & 0x10, 0, 'no bytes remain at the end');
  assert.equal(apu.irqLine, true);
  const status = apu.readStatus();
  assert.equal(status & 0x80, 0x80);
  assert.equal(apu.dmc.irqFlag, true, 'reading $4015 only clears the frame IRQ flag');
  assert.equal(apu.irqLine, true);
  apu.writeReg(0x4015, 0x00);
  assert.equal(apu.dmc.irqFlag, false, 'writing $4015 clears the DMC IRQ flag');
  assert.equal(apu.irqLine, false);

  // Writing $4015 clears the DMC IRQ flag too, and disabling stops playback.
  const writeClear = freshDmcApu();
  writeClear.readMemory = () => 0xaa;
  writeClear.writeReg(0x4010, 0x80 | 0x0f);
  writeClear.writeReg(0x4013, 0x01);
  writeClear.writeReg(0x4015, 0x10);
  fetchCycles(writeClear, () => writeClear.dmc.irqFlag);
  assert.equal(writeClear.irqLine, true);
  writeClear.writeReg(0x4015, 0x00);
  assert.equal(writeClear.dmc.irqFlag, false);
  assert.equal(writeClear.dmc.enabled, false);
  assert.equal(writeClear.irqLine, false);

  // Clearing $4010 bit 7 removes a pending IRQ; IRQ-disabled samples stay quiet.
  const irqOff = freshDmcApu();
  irqOff.readMemory = () => 0xaa;
  irqOff.writeReg(0x4010, 0x80 | 0x0f);
  irqOff.writeReg(0x4013, 0x01);
  irqOff.writeReg(0x4015, 0x10);
  fetchCycles(irqOff, () => irqOff.dmc.irqFlag);
  irqOff.writeReg(0x4010, 0x0f);
  assert.equal(irqOff.dmc.irqFlag, false, 'disabling DMC IRQ clears the flag');
  assert.equal(irqOff.irqLine, false);

  const quiet = freshDmcApu();
  quiet.readMemory = () => 0xaa;
  quiet.writeReg(0x4010, 0x0f);
  quiet.writeReg(0x4013, 0x01);
  quiet.writeReg(0x4015, 0x10);
  fetchCycles(quiet, () => quiet.dmc.bytesRemaining === 0);
  assert.equal(quiet.dmc.irqFlag, false, 'IRQ disabled: no flag at sample end');
  assert.equal(quiet.irqLine, false);

  // Looping samples restart at $E000, keep bytes remaining and never raise IRQ.
  const loop = freshDmcApu();
  const loopReads = [];
  loop.readMemory = (address) => {
    loopReads.push(address);
    return 0x55;
  };
  loop.writeReg(0x4010, 0x80 | 0x40 | 0x0f);
  loop.writeReg(0x4012, 0x80);
  loop.writeReg(0x4013, 0x01);
  loop.writeReg(0x4015, 0x10);
  fetchCycles(loop, () => loopReads.length >= 40, 40000);
  assert.ok(loopReads.length >= 40);
  assert.equal(loopReads[0], 0xe000);
  assert.equal(loopReads[16], 0xe010);
  assert.equal(loopReads[17], 0xe000, 'looping sample restarts after 17 bytes');
  assert.equal(loopReads[34], 0xe000, 'second loop restarts again');
  assert.equal(loop.dmc.irqFlag, false, 'loop mode never raises the sample-end IRQ');
  assert.equal(loop.irqLine, false);
  assert.ok(loop.dmc.bytesRemaining > 0);
  const lastLoopRead = loopReads[loopReads.length - 1];
  assert.equal(loop.dmc.currentAddress, lastLoopRead === 0xe010 ? 0xe000 : lastLoopRead + 1);
});

test('Round 26 DMC + frame IRQ: both flags coexist, clear independently and combine on the IRQ line', () => {
  function bothPending() {
    const apu = new Apu();
    apu.readMemory = () => 0xaa;
    apu.step(29840); // first 4-step frame IRQ is pending
    assert.equal(apu.frameIrq, true);
    apu.writeReg(0x4010, 0x80 | 0x0f);
    apu.writeReg(0x4012, 0x80);
    apu.writeReg(0x4013, 0x01);
    apu.writeReg(0x4015, 0x10);
    let guard = 0;
    while (!apu.dmc.irqFlag && guard++ < 4000) apu.step(4);
    assert.equal(apu.frameIrq, true, 'frame IRQ flag is still pending');
    assert.equal(apu.dmc.irqFlag, true, 'DMC IRQ flag is pending');
    return apu;
  }

  // Reading $4015 reports both flags and clears only the frame flag.
  const a = bothPending();
  assert.equal(a.irqLine, true);
  assert.equal(a.peekStatus(), 0xc0);
  assert.equal(a.readStatus(), 0xc0);
  assert.equal(a.frameIrq, false, 'read clears the frame IRQ flag');
  assert.equal(a.dmc.irqFlag, true, 'read leaves the DMC IRQ flag set');
  assert.equal(a.irqLine, true, 'DMC keeps the shared IRQ line asserted');
  a.writeReg(0x4015, 0x00);
  assert.equal(a.dmc.irqFlag, false, 'write clears the DMC IRQ flag');
  assert.equal(a.irqLine, false);

  // Writing $4015 first clears only the DMC flag; the frame flag survives.
  const b = bothPending();
  b.writeReg(0x4015, 0x00);
  assert.equal(b.dmc.irqFlag, false);
  assert.equal(b.frameIrq, true, 'write leaves the frame IRQ flag set');
  assert.equal(b.irqLine, true, 'frame IRQ keeps the shared IRQ line asserted');
  assert.equal(b.readStatus(), 0x40);
  assert.equal(b.frameIrq, false);
  assert.equal(b.irqLine, false);

  // $4017 interrupt inhibit clears the frame flag only.
  const c = bothPending();
  c.writeReg(0x4017, 0x40);
  assert.equal(c.frameIrq, false, '$4017 bit 6 clears the frame flag immediately');
  assert.equal(c.dmc.irqFlag, true);
  assert.equal(c.irqLine, true);
  c.writeReg(0x4010, 0x0f);
  assert.equal(c.dmc.irqFlag, false);
  assert.equal(c.irqLine, false);
});

test('Round 26 DMC save state preserves the active channel and restores identical playback', () => {
  const bytes = romBytes('polycore-dmc.nes');
  const sys = new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false });
  let steps = 0;
  while (
    steps < 40000 &&
    !(sys.apu.dmc.enabled &&
      sys.apu.dmc.lastFetchCount >= 2 &&
      sys.apu.dmc.bytesRemaining > 0 &&
      sys.apu.dmc.bitsRemaining > 0)
  ) {
    sys.step();
    steps++;
  }
  assert.ok(sys.apu.dmc.enabled, 'DMC playback is active when the state is saved');
  assert.ok(sys.apu.dmc.bytesRemaining > 0);
  assert.ok(sys.apu.dmc.lastFetchCount >= 2, 'at least one sample reload already happened');
  const liveDmc = sys.apu.dmc.saveState();
  assert.equal(liveDmc.rateIndex, 0x0f);
  assert.equal(liveDmc.timerPeriod, 54);
  assert.ok(liveDmc.outputLevel <= 66 && liveDmc.outputLevel >= 60, 'sample output stays near the direct-load level');
  assert.equal(liveDmc.loop, false);

  const saved = stateSnapshot(sys);
  assert.equal(saved.apu.dmc.enabled, true);
  assert.equal(saved.apu.dmc.timerPeriod, 54);
  assert.ok(saved.apu.dmc.timerElapsed >= 0);
  assert.equal(saved.apu.dmc.sampleAddress, 0x80);
  assert.equal(saved.apu.dmc.sampleLength, 0x01);
  assert.ok(saved.apu.dmc.bitsRemaining > 0);
  assert.equal(saved.apu.dmc.shiftRegister, liveDmc.shiftRegister);

  const restored = new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false });
  restored.deserializeState(saved);
  assert.deepEqual(
    JSON.parse(JSON.stringify(restored.apu.dmc.saveState())),
    JSON.parse(JSON.stringify(liveDmc)),
    'every DMC field survives the save-state round trip',
  );
  assert.equal(restored.apu.dmc.timer.period, sys.apu.dmc.timer.period);
  assert.equal(restored.apu.dmc.timer.elapsed, sys.apu.dmc.timer.elapsed);
  assert.equal(restored.apu.clock.cycles, sys.apu.clock.cycles);

  // Both systems continue through the sample end, IRQ and next phase identically.
  sys.runFrame();
  restored.runFrame();
  const nextSaved = stateSnapshot(sys);
  const nextRestored = stateSnapshot(restored);
  assert.equal(hashNesState(nextRestored), hashNesState(nextSaved));
  assert.equal(firstStateDifference(serializeStateBytes(nextSaved), serializeStateBytes(nextRestored)), -1);
  assert.deepEqual(
    JSON.parse(JSON.stringify(restored.apu.dmc.saveState())),
    JSON.parse(JSON.stringify(sys.apu.dmc.saveState())),
  );
  assert.equal(restored.apu.dmc.timerClockCount, sys.apu.dmc.timerClockCount);
  assert.equal(restored.apu.dmc.bytesRemaining, sys.apu.dmc.bytesRemaining);
});

test('Round 26 DMC test ROM: direct load, rate $F, DMC IRQ and frame-IRQ overlap markers', () => {
  const bytes = romBytes('polycore-dmc.nes');
  assert.equal(bytesEqual(buildDmcRom(), bytes), true, 'polycore-dmc.nes matches its generator');
  const cartridge = new NesCartridge(parseInes(bytes));
  assert.equal(cartridge.mapperId, 0);
  assert.equal(cartridge.prgRom.length, 16384);
  assert.equal(cartridge.chrRom.length, 8192);

  const sys = new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false });
  let steps = 0;
  while (steps < 40000 && sys.ram[1] !== 0xa5) {
    sys.step();
    steps++;
  }
  assert.equal(sys.ram[0], 0x5e, 'marker written after reset');
  assert.equal(sys.ram[1], 0xa5, 'direct-load marker reached');
  assert.equal(sys.apu.dmc.enabled, false, 'direct load runs before DMC playback starts');
  assert.equal(sys.apu.dmc.outputLevel, 0x40, '$4011=$40 sets the 7-bit DAC directly');
  assert.equal(sys.apu.dmc.rateIndex, 0, 'rate register is still at its reset value');

  while (steps < 60000 && sys.ram[7] !== 0xd0) {
    sys.step();
    steps++;
  }
  assert.equal(sys.ram[7], 0xd0, 'ROM reached its final marker');
  assert.deepEqual(Array.from(sys.ram.subarray(0, 8)), [0x5e, 0xa5, 2, 0x80, 0xc0, 1, 1, 0xd0]);
  assert.equal(sys.ram[8], 0xc0, 'second handler read saw both IRQ flags');
  assert.equal(sys.ram[9], 0x00, '$4015 read after clearing both flags is zero');
  assert.equal(sys.apu.dmc.rateIndex, 0x0f);
  assert.equal(sys.apu.dmc.timer.period, 54);
  assert.equal(sys.apu.dmc.loop, false);
  assert.equal(sys.apu.dmc.sampleAddress, 0x80);
  assert.equal(sys.apu.dmc.sampleLength, 0x01);
  assert.equal(sys.apu.dmc.enabled, false, 'handler disabled DMC via $4015=$00');
  assert.equal(sys.apu.dmc.irqFlag, false);
  assert.equal(sys.apu.dmc.irqEnabled, true, '$4010 bit 7 stays set');
  assert.equal(sys.apu.irqLine, false);
  assert.ok(sys.apu.dmc.timerClockCount > 272, 'both 17-byte samples shifted their bits');
});

// --- VRC2/VRC4 variants ---------------------------------------------------

function hex(value) {
  return `$${value.toString(16)}`;
}

const VRC_VARIANTS = [
  {
    mapper: 22,
    submapper: 0,
    nes2: false,
    name: 'VRC2a',
    chrShift: 1,
    aux: 'noLatch',
    chr: { low0: 0xb000, high0: 0xb002, low7: 0xe001, high7: 0xe003 },
    irq: null,
    irqAddr: { low: 0xf000, high: 0xf002, ctrl: 0xf001, ack: 0xf003 },
  },
  {
    mapper: 23,
    submapper: 0,
    nes2: false,
    name: 'VRC4e/f',
    irq: { low: 0xf000, high: 0xf001, ctrl: 0xf002, ack: 0xf003 },
    chr: { low0: 0xb000, high0: 0xb001, low7: 0xe002, high7: 0xe003 },
  },
  {
    mapper: 23,
    submapper: 1,
    nes2: true,
    name: 'VRC4f',
    irq: { low: 0xf000, high: 0xf001, ctrl: 0xf002, ack: 0xf003 },
    chr: { low0: 0xb000, high0: 0xb001, low7: 0xe002, high7: 0xe003 },
  },
  {
    mapper: 23,
    submapper: 2,
    nes2: true,
    name: 'VRC4e',
    irq: { low: 0xf000, high: 0xf004, ctrl: 0xf008, ack: 0xf00c },
    chr: { low0: 0xb000, high0: 0xb004, low7: 0xe008, high7: 0xe00c },
  },
  {
    mapper: 23,
    submapper: 3,
    nes2: true,
    name: 'VRC2b',
    aux: 'latch',
    chr: { low0: 0xb000, high0: 0xb001, low7: 0xe002, high7: 0xe003 },
    irq: null,
    irqAddr: { low: 0xf000, high: 0xf001, ctrl: 0xf002, ack: 0xf003 },
  },
  {
    mapper: 25,
    submapper: 0,
    nes2: false,
    name: 'VRC4b/d',
    irq: { low: 0xf000, high: 0xf002, ctrl: 0xf001, ack: 0xf003 },
    chr: { low0: 0xb000, high0: 0xb002, low7: 0xe001, high7: 0xe003 },
  },
  {
    mapper: 25,
    submapper: 1,
    nes2: true,
    name: 'VRC4b',
    irq: { low: 0xf000, high: 0xf002, ctrl: 0xf001, ack: 0xf003 },
    chr: { low0: 0xb000, high0: 0xb002, low7: 0xe001, high7: 0xe003 },
  },
  {
    mapper: 25,
    submapper: 2,
    nes2: true,
    name: 'VRC4d',
    irq: { low: 0xf000, high: 0xf008, ctrl: 0xf004, ack: 0xf00c },
    chr: { low0: 0xb000, high0: 0xb008, low7: 0xe004, high7: 0xe00c },
  },
  {
    mapper: 25,
    submapper: 3,
    nes2: true,
    name: 'VRC2c',
    aux: 'ram',
    chr: { low0: 0xb000, high0: 0xb002, low7: 0xe001, high7: 0xe003 },
    irq: null,
    irqAddr: { low: 0xf000, high: 0xf002, ctrl: 0xf001, ack: 0xf003 },
  },
];

function buildVrcVariantSource(variant) {
  const chr = variant.chr;
  const irqAddresses = variant.irq ?? variant.irqAddr;
  const auxCode =
    variant.aux === 'noLatch'
      ? `
    LDA #$01
    STA $6000
    LDA $6000
    AND #$01
    BNE auxDone
    LDA #$01
    STA auxOk
`
      : variant.aux === 'latch'
        ? `
    LDA #$01
    STA $6000
    LDA $6000
    AND #$01
    CMP #$01
    BNE auxDone
    LDA #$01
    STA auxOk
`
        : variant.aux === 'ram'
          ? `
    LDA #$5a
    STA $6000
    LDA $6000
    CMP #$5a
    BNE auxDone
    LDA #$01
    STA auxOk
`
          : `
    LDA #$01
    STA auxOk
`;
  const irqCode = variant.irq
    ? `
    LDA #$0e
    STA ${hex(irqAddresses.low)}
    LDA #$0f
    STA ${hex(irqAddresses.high)}
    LDA #$02            ; scanline mode, E=1, A=0
    STA ${hex(irqAddresses.ctrl)}
    CLI
waitIrq1:
    LDA irqCount
    CMP #$01
    BCC waitIrq1
    SEI
    LDA #$0c
    STA ${hex(irqAddresses.low)}
    LDA #$0f
    STA ${hex(irqAddresses.high)}
    LDA #$06            ; cycle mode, E=1, A=0
    STA ${hex(irqAddresses.ctrl)}
    CLI
waitIrq2:
    LDA irqCount
    CMP #$02
    BCC waitIrq2
    SEI
    LDA #$01
    STA irqOk
    JMP final
`
    : `
    ; VRC2 has no IRQ device: enabling writes must be ignored.
    LDA #$00
    STA ${hex(irqAddresses.low)}
    LDA #$0f
    STA ${hex(irqAddresses.high)}
    LDA #$07
    STA ${hex(irqAddresses.ctrl)}
    CLI
    LDY #$08
vrc2Delay:
    LDX #$00
vrc2DelayInner:
    DEX
    BNE vrc2DelayInner
    DEY
    BNE vrc2Delay
    SEI
    LDA irqCount
    BNE vrc2NoIrqFail
    LDA #$01
    STA irqOk
vrc2NoIrqFail:
    JMP final
`;
  return `
.equ marker    $00
.equ prgOk     $01
.equ auxOk     $02
.equ irqCount  $03
.equ irqOk     $04
.equ finalMark $05

.org $C000
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    LDA #$40
    STA $4017
    LDX #$2F
    LDA #$00
clrZp:
    STA $00,X
    DEX
    BPL clrZp
    LDA #$5e
    STA marker

    ; PRG banking: $8000/$A000 select 8 KiB banks 0/1 (markers $A0/$A1).
    LDA $8000
    CMP #$a0
    BNE prgFail
    LDA #$01
    STA $8000
    LDA $8000
    CMP #$a1
    BNE prgFail
    LDA #$01
    STA $A000
    LDA $A000
    CMP #$a1
    BNE prgFail
    LDA #$00
    STA $A000
    LDA $A000
    CMP #$a0
    BNE prgFail
    LDA #$01
    STA prgOk
prgFail:

    ; CHR windows 0 and 7: low=5/high=1 and low=6/high=2.
    LDA #$05
    STA ${hex(chr.low0)}
    LDA #$01
    STA ${hex(chr.high0)}
    LDA #$06
    STA ${hex(chr.low7)}
    LDA #$02
    STA ${hex(chr.high7)}

    ; Mirroring: horizontal via $9000 bit 0.
    LDA #$01
    STA $9000
    ${auxCode}
auxDone:
    ${irqCode}
final:
    LDA #$d0
    STA finalMark
done:
    JMP done

irq:
    PHA
    INC irqCount
    LDA #$00
    STA ${hex(irqAddresses.ack)}
    PLA
    RTI

.org $FFFA
    .word reset
    .word reset
    .word irq
`;
}

function buildVrcVariantRom(variant) {
  const source = buildVrcVariantSource(variant);
  const { image } = assemble6502(source, { origin: 0xc000, fill: 0xff });
  if (image.length !== 0x4000) throw new Error(`VRC variant image is ${image.length} bytes`);
  const prg = new Uint8Array(0x8000);
  prg.fill(0xff);
  prg.fill(0xa0, 0x0000, 0x2000);
  prg.fill(0xa1, 0x2000, 0x4000);
  prg.set(image, 0x4000); // fixed banks 2+3 at CPU $C000-$FFFF
  const chr = new Uint8Array(0x10000); // 64 KiB = 64 x 1 KiB banks
  for (let bank = 0; bank < 64; bank++) {
    chr.fill((0x80 + bank) & 0xff, bank * 0x400, (bank + 1) * 0x400);
  }
  return makeInesRom({
    mapper: variant.mapper,
    submapper: variant.submapper,
    nes2: variant.nes2,
    prg,
    chr,
    mirroring: 'vertical',
  });
}

test('Round 26 VRC2/VRC4 variants (22/23/25): bank registers, CPU IRQ vectors and VRC2 no-IRQ behavior', () => {
  for (const variant of VRC_VARIANTS) {
    const label = `M${variant.mapper}.${variant.submapper} ${variant.name}`;
    const rom = buildVrcVariantRom(variant);
    const sys = new Nes(new NesCartridge(parseInes(rom)), { headless: true, rewind: false });
    assert.equal(sys.mapper.name, variant.name, `${label} mapper name`);

    for (let frame = 0; frame < 3 && sys.ram[5] !== 0xd0; frame++) sys.runFrame();
    assert.equal(sys.ram[5], 0xd0, `${label}: ROM reached its final marker`);
    assert.equal(sys.ram[0], 0x5e, `${label}: marker`);
    assert.equal(sys.ram[1], 1, `${label}: PRG banking via $8000/$A000`);
    assert.equal(sys.ram[2], 1, `${label}: board-specific $6000 behavior`);

    // CHR bank registers were written through the variant wiring. VRC2a loses
    // written bit 0 (>> 1); the others use the full 9-bit value.
    const shift = variant.chrShift ?? 0;
    const chr0 = 0x15 >> shift;
    const chr7 = 0x26 >> shift;
    assert.equal(sys.mapper.chrLow[0], 5, `${label}: CHR window 0 low nibble`);
    assert.equal(sys.mapper.chrHigh[0], 1, `${label}: CHR window 0 high nibble`);
    assert.equal(sys.mapper.chrLow[7], 6, `${label}: CHR window 7 low nibble`);
    assert.equal(sys.mapper.chrHigh[7], 2, `${label}: CHR window 7 high nibble`);
    assert.equal(sys.mapper.chrBankFor(0x0000), chr0, `${label}: CHR window 0 bank`);
    assert.equal(sys.mapper.chrBankFor(0x1c00), chr7, `${label}: CHR window 7 bank`);
    assert.equal(sys.mapper.ppuRead(0x0000), (0x80 + chr0) & 0xff, `${label}: CHR window 0 data`);
    assert.equal(sys.mapper.ppuRead(0x1c00), (0x80 + chr7) & 0xff, `${label}: CHR window 7 data`);
    assert.equal(sys.ppu.mirroring, 'horizontal', `${label}: mirroring via $9000 bit 0`);

    if (variant.aux === 'latch') {
      assert.equal(sys.mapper.vrc2Latch, 1, `${label}: Microwire latch set via $6000`);
    } else if (variant.aux === 'noLatch') {
      assert.equal(sys.mapper.vrc2Latch, 0, `${label}: no Microwire latch`);
    } else if (variant.aux === 'ram') {
      assert.equal(sys.mapper.vrc2Ram, true, `${label}: VRC2c has 8 KiB PRG RAM`);
      assert.equal(sys.mapper.cpuRead(0x6000), 0x5a, `${label}: PRG RAM readback`);
    }

    if (variant.irq) {
      assert.equal(sys.ram[3], 2, `${label}: scanline and cycle mode IRQs both reached the CPU`);
      assert.equal(sys.ram[4], 1, `${label}: IRQ phases succeeded`);
      assert.equal(sys.mapper.irqLatch, 0xfc, `${label}: final latch`);
      assert.ok(
        sys.mapper.irqCounter >= 0xfc && sys.mapper.irqCounter <= 0xff,
        `${label}: cycle-mode counter stops within the last four values (got $${sys.mapper.irqCounter.toString(16)})`,
      );
      assert.equal(sys.mapper.irqCycleMode, true, `${label}: final phase used cycle mode`);
      assert.equal(sys.mapper.irqEnabled, false, `${label}: handler acknowledge disabled the IRQ`);
      assert.equal(sys.mapper.irqPending, false);
      assert.equal(sys.mapper.irqLine, false);
    } else {
      assert.equal(sys.ram[3], 0, `${label}: no IRQ reached the CPU`);
      assert.equal(sys.ram[4], 1, `${label}: no-IRQ check succeeded`);
      assert.equal(sys.mapper.isVrc2, true, `${label}: VRC2 core`);
      assert.equal(sys.mapper.irqLatch, 0, `${label}: IRQ writes ignored`);
      assert.equal(sys.mapper.irqCounter, 0);
      assert.equal(sys.mapper.irqEnabled, false);
      assert.equal(sys.mapper.irqLine, false);
    }
  }
});

// --- MMC3 across a frame boundary -----------------------------------------

test('Round 26 MMC3 A12 counter runs across a frame boundary without resetting', () => {
  const source = `
reset:
    SEI
    CLD
    LDX #$FF
    TXS
    LDA #$00
    STA $2000
    STA $2001
    STA $00
    STA $01
    STA $02
    LDA #$40
    STA $4017           ; inhibit the APU frame IRQ
    LDA #$10
    STA $2000           ; background pattern table $1000 -> A12 rises each line
    LDA #$0A
    STA $2001           ; background on, show left column
    LDA #250
    STA $C000           ; IRQ latch = 250 (crosses one frame boundary)
    STA $C001           ; reload request
    STA $E001           ; enable IRQ
    CLI
loop:
    INC $01
    JMP loop
irq:
    PHA
    INC $02
    LDA #$00
    STA $E000           ; disable + acknowledge
    STA $C001           ; request reload
    PLA
    RTI
`;
  const { rom } = assembleNesRom(source, { mapper: 4, prgSize: 32768, irq: 'irq' });
  const sys = new Nes(new NesCartridge(parseInes(rom)), { headless: true, rewind: false });
  assert.equal(sys.mapper.name, 'MMC3');

  // Frame 0 supplies 241 A12-timed clocks (240 visible + pre-render line):
  // the first clock reloads 250 and the other 240 leave the counter at 10.
  sys.runFrame();
  assert.equal(sys.ppu.frame, 1);
  assert.equal(sys.mapper.irqLatch, 250);
  assert.equal(sys.mapper.irqCounter, 10, 'counter preserves its value across the frame boundary');
  assert.equal(sys.mapper.irqEnabled, true);
  assert.equal(sys.mapper.irqPending, false);
  assert.equal(sys.ram[2], 0, 'IRQ has not fired before the boundary crossing');

  // A state saved right at the boundary keeps the mid-count counter and the
  // exact A12 edge detector phase.
  const boundaryState = stateSnapshot(sys);
  assert.equal(boundaryState.mapper.irqCounter, 10);
  const restored = new Nes(new NesCartridge(parseInes(rom)), { headless: true, rewind: false });
  restored.deserializeState(boundaryState);

  sys.runFrame();
  restored.runFrame();
  assert.equal(sys.ppu.frame, 2);
  assert.equal(sys.ram[2], 1, 'IRQ handler ran in frame 1 after the boundary crossing');
  // The handler acknowledged/disabled the IRQ and requested a reload; the
  // counter keeps tracking A12 clocks, reloading 250 at line 10 and ending
  // this frame at 20 after the remaining 231 rendered lines.
  assert.equal(sys.mapper.irqCounter, 20);
  assert.equal(sys.mapper.irqReload, false);
  assert.equal(sys.mapper.irqEnabled, false, 'handler acknowledged and disabled the IRQ');
  assert.equal(sys.mapper.irqPending, false);
  assert.equal(firstStateDifference(serializeStateBytes(stateSnapshot(sys)), serializeStateBytes(stateSnapshot(restored))), -1);
  assert.deepEqual(stateSnapshot(restored).mapper, stateSnapshot(sys).mapper);
});

// --- OAM decay fast path --------------------------------------------------

test('Round 26 OAM decay batching matches per-dot ticking and saturates exactly', () => {
  const ref = createPpuFixture().ppu;
  const fast = createPpuFixture().ppu;
  for (const ppu of [ref, fast]) {
    ppu.oam.fill(0xff);
    ppu.oamAddr = 0x08; // row 1 is the always-refreshed row
  }
  const refDots = (count) => {
    for (let i = 0; i < count; i++) ref.tick();
  };
  refDots(1000);
  fast.stepDots(1000);
  assert.deepEqual(Array.from(fast.oamDecayTimers), Array.from(ref.oamDecayTimers));
  assert.deepEqual(Array.from(fast.oam), Array.from(ref.oam));

  for (const ppu of [ref, fast]) ppu.oamAddr = 0x10; // row 2 becomes active
  refDots(2500);
  fast.stepDots(2500);
  assert.deepEqual(Array.from(fast.oamDecayTimers), Array.from(ref.oamDecayTimers));
  assert.deepEqual(Array.from(fast.oam), Array.from(ref.oam));

  for (const ppu of [ref, fast]) ppu.writeReg(4, 0x99); // writes row 2, refreshes it
  refDots(7000);
  fast.stepDots(7000);
  assert.deepEqual(Array.from(fast.oamDecayTimers), Array.from(ref.oamDecayTimers));
  assert.deepEqual(Array.from(fast.oam), Array.from(ref.oam));
  assert.equal(fast.oam[0x10], 0x99);
  assert.equal(fast.oamDecayTimers[2], 0, 'active row timer stays refreshed');

  // Exact decay boundary through the batched path.
  const edge = createPpuFixture().ppu;
  edge.oam.fill(0xff);
  edge.oamAddr = 0;
  edge.stepDots(OAM_DECAY_DOTS - 1);
  assert.equal(edge.oam[0x80], 0xff, 'no row decays one dot early');
  edge.stepDots(1);
  assert.equal(edge.oam[0x00], 0xff, 'active row stays fresh');
  for (let i = 0; i < 8; i++) {
    assert.equal(edge.oam[0x08 + i], oamDecayByte(0x08 + i), `row 1 decayed at the exact dot (${i})`);
  }
  assert.equal(edge.oamDecayTimers[1], OAM_DECAY_DOTS);

  // Once every non-active row is saturated, stepping a long time stays O(1)
  // and keeps the exact saturating timers. Changing the active row starts
  // aging the old row again.
  edge.stepDots(OAM_DECAY_DOTS * 2);
  assert.equal(edge._oamDecaySaturatedRow, 0);
  assert.equal(edge.oamDecayTimers[0], 0);
  assert.equal(edge.oamDecayTimers[31], OAM_DECAY_DOTS);
  assert.equal(edge.oam[0x08], oamDecayByte(0x08));
  edge.oamAddr = 0x08;
  edge.stepDots(100);
  assert.equal(edge._oamDecaySaturatedRow, -1);
  assert.equal(edge.oamDecayTimers[1], 0, 'new active row is refreshed every dot');
  assert.equal(edge.oamDecayTimers[0], 100, 'old active row starts aging');
  edge.stepDots(OAM_DECAY_DOTS);
  assert.equal(edge._oamDecaySaturatedRow, 1);
  assert.equal(edge.oam[0x00], oamDecayByte(0x00), 'old active row decayed after a full window');
  assert.equal(edge.oam[0x08], oamDecayByte(0x08), 'new active row kept its decayed data');
});
