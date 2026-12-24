import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Apu,
  FAMICOM_RC_HIGHPASS_HZ,
  NES_RC_HIGHPASS_HZ,
  NES_RC_LOWPASS_HZ,
  NesRcFilter,
} from '../../systems/nes/Apu.js';
import { Nes, NesCartridge, parseInes } from '../../systems/nes/index.js';
import { assembleNesRom } from '../helpers/fixtures.js';

function makeSystem(source) {
  const { rom } = assembleNesRom(source);
  return new Nes(new NesCartridge(parseInes(rom)));
}

function dmcApu(options = {}, { length = 0, loop = false, rate = 0x0f } = {}) {
  const apu = new Apu({ sampleRate: 44100, ...options });
  const reads = [];
  apu.readMemory = (address) => {
    reads.push({ address, cycle: apu.clock.cycles });
    return 0x55;
  };
  apu.writeReg(0x4010, (loop ? 0x40 : 0x00) | rate);
  apu.writeReg(0x4012, 0x00);
  apu.writeReg(0x4013, length);
  apu.reads = reads;
  return apu;
}

test('Round 11 RC filter: corners, step/impulse response and sample-rate coefficients', () => {
  assert.equal(NES_RC_HIGHPASS_HZ, 90);
  assert.equal(NES_RC_LOWPASS_HZ, 14000);
  assert.equal(FAMICOM_RC_HIGHPASS_HZ, 37);

  const nes = new NesRcFilter(48000, 'nes');
  const dt = 1 / 48000;
  const hpRc = 1 / (2 * Math.PI * 90);
  const lpRc = 1 / (2 * Math.PI * 14000);
  assert.ok(Math.abs(nes.highpassAlpha - hpRc / (hpRc + dt)) < 1e-12);
  assert.ok(Math.abs(nes.lowpassAlpha - dt / (lpRc + dt)) < 1e-12);
  const famicom = new NesRcFilter(48000, 'famicom');
  assert.ok(famicom.highpassAlpha > nes.highpassAlpha, '37 Hz high-pass decays slower than 90 Hz');
  assert.throws(() => new NesRcFilter(0), RangeError);

  // A unit impulse gives a smooth positive output and settles back toward zero.
  const impulse = nes.process(1);
  assert.ok(impulse > 0 && impulse < 1);
  let settled = impulse;
  for (let i = 0; i < 2000; i++) settled = nes.process(0);
  assert.ok(Math.abs(settled) < 1e-6);
  nes.reset();

  // DC input is removed by the high-pass stage.
  let dc = 0;
  for (let i = 0; i < 4800; i++) dc = nes.process(0.75);
  assert.ok(Math.abs(dc) < 0.01, `DC blocked after 0.1 s (${dc})`);

  // Nyquist-frequency alternation is strongly attenuated by the 14 kHz low-pass.
  nes.reset();
  let nyquistPeak = 0;
  for (let i = 0; i < 200; i++) nyquistPeak = Math.max(nyquistPeak, Math.abs(nes.process(i & 1 ? 1 : -1)));
  assert.ok(nyquistPeak < 0.75, `14 kHz low-pass attenuates near Nyquist (${nyquistPeak})`);
  assert.ok(nyquistPeak > 0.4, 'the high-pass keeps high frequencies from being removed');

  // Same input at a different host sample rate changes the discrete response.
  const f44 = new NesRcFilter(44100, 'nes');
  const f48 = new NesRcFilter(48000, 'nes');
  assert.notEqual(f44.process(1), f48.process(1));

  // Filter state is save/load deterministic.
  const state = f44.saveState();
  const before = [f44.process(0.2), f44.process(-0.1), f44.process(0.3)];
  const restored = new NesRcFilter(48000, 'nes');
  restored.loadState(state);
  const after = [restored.process(0.2), restored.process(-0.1), restored.process(0.3)];
  assert.deepEqual(after, before);
});

test('Round 11 APU output path: default RC filter, raw bypass, model switch and save state', () => {
  const configureDc = (options) => {
    const apu = new Apu({ sampleRate: 44100, ...options });
    apu.writeReg(0x4011, 64); // constant DMC DAC level ~0.58 before filtering
    return apu;
  };

  const raw = configureDc({ rcFilter: false });
  const filtered = configureDc();
  assert.equal(raw.rcFilterEnabled, false);
  assert.equal(filtered.rcFilterEnabled, true);
  assert.equal(filtered.rcFilterModel, 'nes');
  assert.equal(raw.mix(), filtered.mix(), 'mix() still exposes the raw nonlinear mixer');

  raw.step(40000);
  filtered.step(40000);
  const rawSamples = raw.drainSamples();
  const filteredSamples = filtered.drainSamples();
  assert.ok(rawSamples.length > 500 && rawSamples.length === filteredSamples.length);
  const rawLevel = rawSamples[rawSamples.length - 1];
  assert.ok(rawLevel > 0.3);
  assert.ok(rawSamples.every((v) => Math.abs(v - rawLevel) < 1e-6), 'bypass keeps constant raw DAC level');
  // The high-pass starts at the idle triangle baseline (15), so the step to
  // DMC 64 is smaller than from a zero-charged capacitor but still clearly
  // passes the initial step with the full Round 12 chain.
  assert.ok(filteredSamples[0] > 0.1, 'filter passes the initial step');
  assert.ok(Math.max(...filteredSamples) > 0.15, 'filtered transient remains audible through the full Round 12 chain');
  assert.ok(Math.abs(filteredSamples[filteredSamples.length - 1]) < 0.02, 'high-pass removes the DC level');

  const famicom = configureDc({ rcFilter: 'famicom' });
  assert.equal(famicom.rcFilterModel, 'famicom');
  famicom.step(40000);
  const famSamples = famicom.drainSamples();
  assert.ok(Math.abs(famSamples[famSamples.length - 1]) > Math.abs(filteredSamples[filteredSamples.length - 1]),
    '37 Hz Famicom high-pass decays slower than the 90 Hz NES filter');

  // Save state keeps the RC state and the DMC stop-glitch bookkeeping.
  const a = configureDc();
  for (let i = 0; i < 2500; i++) a.step(7);
  a.drainSamples();
  const state = a.saveState();
  assert.ok(state.rcFilter && state.rcFilter.hpPrevOutput !== undefined);
  const b = configureDc();
  b.loadState(state);
  assert.deepEqual(b.saveState(), state);
  a.step(9000);
  b.step(9000);
  assert.deepEqual(Array.from(a.drainSamples()), Array.from(b.drainSamples()));

  // The disabled triangle holds DAC position 0 (15): the raw path stays at the
  // constant baseline while the high-pass filter removes the DC level.
  const idleRaw = new Apu({ sampleRate: 44100, rcFilter: false });
  idleRaw.step(2000);
  const idleBaseline = idleRaw.mix();
  assert.ok(idleBaseline > 0.25, 'held triangle DAC level is audible in the raw mix');
  assert.ok(idleRaw.drainSamples().every((v) => Math.abs(v - idleBaseline) < 1e-6));
  const silent = new Apu({ sampleRate: 44100 });
  silent.step(2000);
  const filteredIdle = silent.drainSamples();
  assert.ok(Math.abs(filteredIdle[filteredIdle.length - 1]) < 0.05, 'high-pass removes the held DAC DC level');
});

test('Round 11 DMC explicit stop glitch: 1-cycle aborted DMA only 2-3 cycles before reload halt', () => {
  // 17-byte sample at rate $F: load fetch at cycle 6, first buffer consumption
  // at timer cycle 54; reload halt would be attempted at cycle 55.
  const make = () => {
    const apu = dmcApu({}, { length: 1, loop: false });
    apu.writeReg(0x4015, 0x10);
    apu.dmc.reads = apu.reads;
    apu.step(52);
    assert.equal(apu.dmc.bufferValid, true);
    return apu;
  };

  const hit = make();
  hit.writeReg(0x4015, 0x00); // disable 3 cycles before halt attempt 55
  assert.equal(hit.dmc.abortPendingAt, 55);
  assert.equal(hit.dmc.abortedDmaCount, 1);
  assert.equal(hit.dmc.dmaPending, false, 'full reload DMA is cancelled');
  hit.step(3);
  assert.equal(hit.dmc.lastDmaCycles, 1, 'aborted DMA costs one CPU cycle');
  assert.equal(hit.dmc.dmaStallCyclesTotal, 4, 'load DMA 3 + aborted DMA 1');
  assert.equal(hit.reads.length, 1, 'aborted DMA does not read memory');
  assert.equal(hit.dmc.bytesRemaining, 0, 'disable clears bytes-remaining');
  assert.equal(hit.dmc.enabled, false);
  assert.equal(hit.dmc.shiftRegister, 0x2a, 'already-buffered byte was shifted once and is retained');
  assert.equal(hit.dmc.bitsRemaining, 7);
  assert.equal(hit.dmc.outputLevel, 2, 'DMC DAC tail continues after disable');
  assert.ok(hit.mix() > 0, 'tail remains audible after stopping playback');

  // 2 cycles before the halt attempt is also inside the abort window.
  const hit53 = (() => {
    const apu = dmcApu({}, { length: 1 });
    apu.writeReg(0x4015, 0x10);
    apu.step(53);
    apu.writeReg(0x4015, 0x00);
    return apu;
  })();
  assert.equal(hit53.dmc.abortedDmaCount, 1);
  hit53.step(2);
  assert.equal(hit53.dmc.lastDmaCycles, 1);
  assert.equal(hit53.reads.length, 1);

  // One cycle earlier (cycle 51) or at the halt cycle (54) no abort occurs.
  const safe = (() => {
    const apu = dmcApu({}, { length: 1 });
    apu.writeReg(0x4015, 0x10);
    apu.step(51);
    apu.writeReg(0x4015, 0x00);
    return apu;
  })();
  assert.equal(safe.dmc.abortedDmaCount, 0);
  assert.equal(safe.dmc.abortPendingAt, null);
  safe.step(60);
  assert.equal(safe.dmc.dmaStallCyclesTotal, 3);

  // A CPU write cycle delaying the reload halt suppresses the aborted DMA.
  const delayed = dmcApu({}, { length: 1 });
  delayed.writeReg(0x4015, 0x10);
  delayed.step(52);
  delayed.setCpuCycleProvider(() => 52);
  delayed.setBusPhaseSource((cycle) => (cycle === 55 ? 'write' : 'read'));
  delayed.writeReg(0x4015, 0x00);
  assert.equal(delayed.dmc.abortedDmaCount, 0);
  assert.equal(delayed.dmc.abortPendingAt, null);
  delayed.step(60);
  assert.equal(delayed.dmc.dmaStallCyclesTotal, 3);
});

test('Round 11 DMC implicit stop glitch: aborted reload window and late-CPU duplicate byte', () => {
  // 1-byte non-looping sample at rate $F. Enabling 9/8 cycles before the
  // would-be reload halt gives the 1-cycle aborted DMA blip.
  for (const pre of [46, 47]) {
    const apu = dmcApu({}, { length: 0, loop: false });
    apu.step(pre);
    apu.writeReg(0x4015, 0x10);
    apu.step(80);
    assert.equal(apu.reads.length, 1, `pre=${pre}: only the load DMA read`);
    assert.equal(apu.dmc.abortedDmaCount, 1, `pre=${pre}: aborted implicit DMA`);
    assert.equal(apu.dmc.unexpectedDmaCount, 0);
    assert.equal(apu.dmc.dmaStallCyclesTotal, 4, `pre=${pre}: load 3 + abort 1`);
    assert.equal(apu.dmc.bytesRemaining, 0);
  }

  // Enabling 7/6 cycles before the halt lands the load DMA on the timer
  // boundary: late RP2A03G/H CPUs fetch the same byte twice, the second byte
  // staying in the buffer and playing after the first.
  for (const pre of [48, 49]) {
    const late = dmcApu({}, { length: 0, loop: false });
    late.step(pre);
    late.writeReg(0x4015, 0x10);
    late.step(80);
    assert.equal(late.dmc.unexpectedDmaCount, 1, `pre=${pre}: late-CPU duplicate reload`);
    assert.equal(late.dmc.abortedDmaCount, 0);
    assert.deepEqual(late.reads.map((r) => r.address), [0xc000, 0xc000]);
    assert.deepEqual(late.reads.map((r) => r.cycle), [54, 58]);
    assert.equal(late.dmc.dmaStallCyclesTotal, 7, 'load 3 + duplicate reload 4');
    assert.equal(late.dmc.bytesRemaining, 0);
    assert.equal(late.dmc.bufferValid, true, 'duplicate byte is buffered for the second byte cycle');
    assert.equal(late.dmc.outputLevel, 2);
  }

  // Earlier NTSC revisions do not perform the duplicate reload DMA.
  const early = dmcApu({ dmcLateRevision: false }, { length: 0, loop: false });
  early.step(48);
  early.writeReg(0x4015, 0x10);
  early.step(80);
  assert.equal(early.dmc.unexpectedDmaCount, 0);
  assert.equal(early.reads.length, 1);
  assert.equal(early.dmc.dmaStallCyclesTotal, 3);

  // The aborted blip still occurs on earlier revisions.
  const earlyAbort = dmcApu({ dmcLateRevision: false }, { length: 0, loop: false });
  earlyAbort.step(46);
  earlyAbort.writeReg(0x4015, 0x10);
  earlyAbort.step(80);
  assert.equal(earlyAbort.dmc.abortedDmaCount, 1);
  assert.equal(earlyAbort.reads.length, 1);
  assert.equal(earlyAbort.dmc.dmaStallCyclesTotal, 4);
});

test('Round 11 OAM/DMC DMA overlap: DMC gets win, OAM realigns and timelines stay aligned', () => {
  const source = [
    'reset:',
    '  SEI',
    '  LDX #$FF',
    '  TXS',
    '  LDA #$4F', // loop, IRQ off, rate $F
    '  STA $4010',
    '  LDA #$00',
    '  STA $4012',
    '  STA $4013', // 1-byte looping sample => frequent reloads
    '  LDA #$10',
    '  STA $4015',
    '  LDA #$02',
    '  STA $4014',
    '  NOP',
    '  NOP',
    'loop:',
    '  JMP loop',
  ].join('\n');
  const sys = makeSystem(source);
  for (let i = 0; i < 256; i++) sys.ram[0x0200 + i] = (i ^ 0x5a) & 0xff;
  const events = [];
  const origRead = sys.bus.read8.bind(sys.bus);
  sys.bus.read8 = (address) => {
    if ((address & 0xff00) === 0x0200) events.push({ type: 'oam', address, cycle: sys.cpu.absoluteCycles });
    return origRead(address);
  };
  const origMem = sys.apu.readMemory;
  sys.apu.readMemory = (address) => {
    if (address === 0xc000) events.push({ type: 'dmc', address, cycle: sys.apu.clock.cycles });
    return origMem(address);
  };

  for (let i = 0; i < 12 && !(sys.oamDmaSubmitStats && !sys.oamDmaTx); i++) sys.step();
  const stats = sys.oamDmaSubmitStats;
  assert.ok(stats, 'OAM DMA transaction completed');
  assert.equal(stats.bytes, 256);
  assert.ok(stats.baseCycles === 513 || stats.baseCycles === 514, `base OAM cycles ${stats.baseCycles}`);
  assert.equal(stats.dmcOverlapCycles, 4, 'two DMC gets during OAM add 2 cycles each');
  assert.equal(stats.totalCycles, stats.baseCycles + stats.dmcOverlapCycles);
  assert.equal(sys.lastOamDmaCycles, stats.totalCycles);
  assert.equal(sys.dmcOamOverlapCycles, 4);
  assert.equal(sys.apu.dmc.oamOverlapExtensions, 4);
  assert.equal(sys.apu.dmc.oamPostCycles, 0);
  assert.equal(sys.apu.dmc.dmaStallCyclesTotal, 7, 'load 3 + two overlapping DMC gets (2 + 2)');
  assert.equal(sys.cpu.absoluteCycles, sys.apu.clock.cycles, 'CPU and APU timelines stay aligned');
  assert.equal(sys.dmaCycles, 0);
  assert.equal(sys.oamDmaTx, null);
  assert.equal(sys.ppu.oam.every((value, index) => value === ((index ^ 0x5a) & 0xff)), true);

  const oamReads = events.filter((event) => event.type === 'oam');
  const dmcReads = events.filter((event) => event.type === 'dmc');
  assert.equal(oamReads.length, 256, 'one bus read per OAM byte on get cycles');
  assert.deepEqual(oamReads.map((event) => event.address), Array.from({ length: 256 }, (_, i) => 0x0200 + i));
  const duringOam = dmcReads.filter((event) => event.cycle > oamReads[0].cycle && event.cycle < oamReads[255].cycle);
  assert.equal(duringOam.length, 2, 'two DMC fetches occur during OAM DMA');
  assert.ok(duringOam.every((event) => event.address === 0xc000));
  for (const dmc of duringOam) {
    const next = oamReads.find((event) => event.cycle > dmc.cycle);
    const previous = oamReads.filter((event) => event.cycle < dmc.cycle).at(-1);
    assert.ok(next && previous);
    assert.equal(next.cycle - previous.cycle, 4, 'DMC get + OAM alignment widen the get gap from 2 to 4 cycles');
    assert.equal(oamReads.some((event) => event.cycle === dmc.cycle), false, 'DMC wins the colliding get');
  }

  // The post-DMA state round-trips through the NES save state.
  const state = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.equal(state.oamDmaSubmitStats.dmcOverlapCycles, 4);
  const fresh = makeSystem(source);
  fresh.deserializeState(state);
  assert.deepEqual(fresh.oamDmaSubmitStats, stats);
  assert.equal(fresh.lastOamDmaCycles, stats.totalCycles);
  assert.equal(fresh.dmcOamOverlapCycles, 4);
});

test('Round 11 CPU OAM DMA base 513/514 cycles, OAMADDR wrap and no-DMC timeline', () => {
  const run = (source, oamAddr) => {
    const sys = makeSystem(source);
    for (let i = 0; i < 256; i++) sys.ram[0x0300 + i] = (0xff - i) & 0xff;
    sys.ppu.oamAddr = oamAddr;
    let reads = 0;
    const orig = sys.bus.read8.bind(sys.bus);
    sys.bus.read8 = (address) => {
      if ((address & 0xff00) === 0x0300) reads++;
      return orig(address);
    };
    for (let i = 0; i < 4 && !(sys.oamDmaSubmitStats && !sys.oamDmaTx); i++) sys.step();
    assert.equal(reads, 256);
    assert.equal(sys.oamDmaSubmitStats.dmcOverlapCycles, 0);
    assert.equal(sys.lastOamDmaCycles, sys.oamDmaSubmitStats.baseCycles);
    assert.equal(sys.cpu.absoluteCycles, sys.apu.clock.cycles);
    return sys;
  };

  const oddStart = run('reset:\n  LDA #$03\n  STA $4014\n  JMP reset\n', 0);
  const evenStart = run('reset:\n  LDA $00\n  LDA #$03\n  STA $4014\n  JMP reset\n', 0);
  // With the 7-cycle reset base the two prologues land on the opposite
  // parity compared with a zero-based timeline: first source 513, second 514.
  assert.equal(oddStart.oamDmaSubmitStats.baseCycles, 513);
  assert.equal(evenStart.oamDmaSubmitStats.baseCycles, 514);
  assert.equal(oddStart.ppu.oam.every((value, index) => value === ((0xff - index) & 0xff)), true);

  const shifted = run('reset:\n  LDA #$03\n  STA $4014\n  JMP reset\n', 0x10);
  assert.equal(shifted.ppu.oam[0x10], 0xff);
  assert.equal(shifted.ppu.oam[0x00], 0x0f, 'OAMADDR wrap after 240 bytes');
  assert.equal(shifted.ppu.oam[0x0f], 0x00);
});
