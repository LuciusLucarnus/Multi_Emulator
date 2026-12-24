import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Apu,
  FAMICOM_RC_HIGHPASS_HZ,
  NES_RC_HIGHPASS_HZ,
  NES_RC_HIGHPASS2_HZ,
  NES_RC_LOWPASS_HZ,
  NES_RC_LOWPASS2_HZ,
  NesRcFilter,
  createNesRcFilter,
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

test('Round 12 RC filter: complete NES/Famicom chain, stages, coefficients and legacy state', () => {
  assert.equal(NES_RC_HIGHPASS_HZ, 90);
  assert.equal(NES_RC_HIGHPASS2_HZ, 440);
  assert.equal(NES_RC_LOWPASS_HZ, 14000);
  assert.equal(NES_RC_LOWPASS2_HZ, 243000);
  assert.equal(FAMICOM_RC_HIGHPASS_HZ, 37);

  const nes = createNesRcFilter(48000, 'nes');
  assert.deepEqual(nes.stages, ['hp90', 'hp440', 'lp14k', 'lp243k']);
  assert.equal(nes.usesSecondHighpass, true);
  const famicom = new NesRcFilter(48000, 'famicom');
  assert.deepEqual(famicom.stages, ['hp37', 'lp14k', 'lp243k']);
  assert.equal(famicom.usesSecondHighpass, false);

  // Coefficients of all four first-order RC stages match the bilinear-free
  // backward-Euler forms used by NesRcFilter.
  const dt = 1 / 48000;
  const alphaHp = (hz) => {
    const rc = 1 / (2 * Math.PI * hz);
    return rc / (rc + dt);
  };
  const alphaLp = (hz) => {
    const rc = 1 / (2 * Math.PI * hz);
    return dt / (rc + dt);
  };
  assert.ok(Math.abs(nes.highpassAlpha - alphaHp(90)) < 1e-12);
  assert.ok(Math.abs(nes.highpass2Alpha - alphaHp(440)) < 1e-12);
  assert.ok(Math.abs(nes.lowpassAlpha - alphaLp(14000)) < 1e-12);
  assert.ok(Math.abs(nes.lowpass2Alpha - alphaLp(243000)) < 1e-12);
  assert.ok(nes.highpass2Alpha < nes.highpassAlpha, '440 Hz high-pass removes more low end than 90 Hz');
  assert.ok(nes.lowpass2Alpha > nes.lowpassAlpha, '243 kHz stage is far above the 14 kHz stage');

  // Process equals an explicit cascade of the four documented first-order stages.
  const input = [0.7, -0.2, 0.4, 1.0, -0.8, 0.3, 0.0, 0.9];
  const reference = {
    h1x: 0, h1y: 0, h2x: 0, h2y: 0, l1: 0, l2: 0,
    step(x) {
      const y1 = alphaHp(90) * (this.h1y + x - this.h1x);
      this.h1x = x; this.h1y = y1;
      const y2 = alphaHp(440) * (this.h2y + y1 - this.h2x);
      this.h2x = y1; this.h2y = y2;
      const l1 = this.l1 + alphaLp(14000) * (y2 - this.l1);
      this.l1 = l1;
      const l2 = this.l2 + alphaLp(243000) * (l1 - this.l2);
      this.l2 = l2;
      return l2;
    },
  };
  const actual = input.map((x) => nes.process(x));
  const expected = input.map((x) => reference.step(x));
  for (let i = 0; i < input.length; i++) {
    assert.ok(Math.abs(actual[i] - expected[i]) < 1e-12, `stage cascade sample ${i}`);
  }

  // The 440 Hz high-pass suppresses a 440 Hz square fundamental more than the
  // Round 11 two-stage filter did, while preserving audible high-frequency edges.
  const squareResponse = (filter, freq) => {
    let peak = 0;
    const n = 4410;
    for (let i = 0; i < n; i++) {
      const x = 0.5 * Math.sin((2 * Math.PI * freq * i) / 44100);
      peak = Math.max(peak, Math.abs(filter.process(x)));
    }
    return peak;
  };
  const nes440 = squareResponse(new NesRcFilter(44100, 'nes'), 440);
  const famicom440 = squareResponse(new NesRcFilter(44100, 'famicom'), 440);
  assert.ok(nes440 < famicom440, 'NES 440 Hz high-pass attenuates 440 Hz more than Famicom 37 Hz model');
  assert.ok(nes440 > 0.1, '440 Hz passband remains audible');

  // Old Round 11 save state without the two new stage states loads cleanly.
  const legacy = {
    model: 'nes',
    sampleRate: 44100,
    hpPrevInput: 0.1,
    hpPrevOutput: 0.2,
    lpPrevOutput: 0.3,
    lastOutput: 0.3,
  };
  const loaded = new NesRcFilter(44100, 'nes');
  loaded.loadState(legacy);
  assert.equal(loaded.hp2PrevInput, 0);
  assert.equal(loaded.hp2PrevOutput, 0);
  assert.equal(loaded.lp2PrevOutput, 0);
  assert.equal(loaded.hpPrevOutput, 0.2);
  assert.equal(loaded.lpPrevOutput, 0.3);
  assert.equal(typeof loaded.process(0.5), 'number');

  // Full state round-trip stays deterministic including all new fields.
  const state = loaded.saveState();
  assert.ok('hp2PrevInput' in state && 'lp2PrevOutput' in state);
  const restored = new NesRcFilter(48000, 'famicom');
  restored.loadState(state);
  assert.deepEqual(restored.stages, ['hp90', 'hp440', 'lp14k', 'lp243k']);
  assert.deepEqual(restored.saveState(), state);
});

test('Round 12 DMC-$2007 conflict: repeated CPU reads on halt/dummy/alignment cycles skip data', () => {
  const sourceWithNops = (nops) => [
    'reset:',
    '  SEI',
    '  LDX #$FF',
    '  TXS',
    '  LDA #$00',
    '  STA $2000',
    '  STA $2001',
    '  LDA #$20',
    '  STA $2006',
    '  LDA #$00',
    '  STA $2006',
    '  LDX #$00',
    'fill:',
    '  TXA',
    '  STA $2007',
    '  INX',
    '  CPX #$40',
    '  BNE fill',
    '  LDA #$20',
    '  STA $2006',
    '  LDA #$00',
    '  STA $2006',
    '  LDA $2007', // prime read buffer with mem[$2000] = 0
    '  LDA #$4F', // loop, IRQ off, rate $F
    '  STA $4010',
    '  LDA #$00',
    '  STA $4012',
    '  STA $4013', // 1-byte looping sample
    '  BIT $00', // 3-cycle pad flips the DMC slot parity after the 7-cycle reset
    '  LDA #$10',
    '  STA $4015',
    ...Array(nops).fill('  NOP'),
    '  LDA $2007', // target read: collides with a DMC DMA halt cycle
    '  STA $00',
    'loop:',
    '  JMP loop',
  ].join('\n');

  // With no NOP after the BIT pad the LDA $2007 data read lands on the
  // 3-cycle load DMA halt cycle at 912: 3 PPU reads total (two extra), CPU
  // receives mem[$2002] = 2. (The absolute cycle includes the 7-cycle reset
  // and 3-cycle pad.)
  const sys3 = makeSystem(sourceWithNops(0));
  for (let i = 0; i < 600 && sys3.ram[0x00] === 0; i++) sys3.step();
  assert.equal(sys3.apu.dmc.readConflictCount, 1);
  assert.equal(sys3.apu.dmc.lastReadConflictExtraReads, 2, '3-cycle DMA inserts two extra $2007 reads');
  assert.equal(sys3.apu.dmc.lastReadConflictCycle, 912);
  assert.equal(sys3.ram[0x00], 0x02, 'CPU got the value after the two skipped bytes');
  assert.equal(sys3.ppu.v & 0x3fff, 0x2004, 'VRAM address advanced by all 3 PPU reads');
  assert.equal(sys3.cpu.absoluteCycles, sys3.apu.clock.cycles);
  assert.equal(sys3.apu.dmc.lastFetchCount, 1, 'DMC fetch itself still ran once');

  // 25 NOPs move the read onto a 4-cycle reload DMA halt cycle at 965:
  // 4 PPU reads total (three extra), CPU receives mem[$2003] = 3.
  const sys4 = makeSystem(sourceWithNops(25));
  for (let i = 0; i < 600 && sys4.ram[0x00] === 0; i++) sys4.step();
  assert.equal(sys4.apu.dmc.readConflictCount, 1);
  assert.equal(sys4.apu.dmc.lastReadConflictExtraReads, 3, '4-cycle DMA inserts three extra $2007 reads');
  assert.equal(sys4.apu.dmc.lastReadConflictCycle, 965);
  assert.equal(sys4.ram[0x00], 0x03, 'CPU got the value after the three skipped bytes');
  assert.equal(sys4.ppu.v & 0x3fff, 0x2005, 'VRAM address advanced by all 4 PPU reads');
  assert.equal(sys4.cpu.absoluteCycles, sys4.apu.clock.cycles);

  // The conflict bookkeeping survives save/load.
  const state = JSON.parse(JSON.stringify(sys4.serializeState()));
  assert.equal(state.apu.dmc.readConflictCount, 1);
  assert.equal(state.apu.dmc.lastReadConflictExtraReads, 3);
  assert.equal(state.apu.dmc.lastReadConflictCycle, 965);
  const fresh = makeSystem(sourceWithNops(25));
  fresh.deserializeState(state);
  assert.equal(fresh.apu.dmc.readConflictCount, 1);
  assert.equal(fresh.apu.dmc.lastReadConflictExtraReads, 3);
  assert.equal(fresh.apu.predictDmcDmaAt(999999), null);
});

test('Round 12 DMC active 4-cycle window: disable cuts a running reload DMA to one cycle', () => {
  // 17-byte looping sample at rate $F. Load fetch at cycle 6; timer clock at
  // 54 empties the buffer and schedules reload at put cycle 55 (halt cycle 55,
  // dummy 56, alignment 57, get 58).
  const apu = dmcApu({}, { length: 1, loop: true });
  apu.writeReg(0x4015, 0x10);
  apu.step(6);
  assert.equal(apu.reads.length, 1);
  assert.equal(apu.dmc.dmaStallCyclesTotal, 3);
  apu.step(50); // clock 56: reload DMA is active inside its 4-cycle window
  assert.equal(apu.clock.cycles, 56);
  assert.equal(apu.dmc.dmaActive, true);
  assert.equal(apu.dmc.dmaHaltAt, 55);
  assert.equal(apu.dmc.dmaFetchAt, 58);
  assert.equal(apu.dmc.lastDmaCycles, 4);
  assert.equal(apu.dmc.dmaStallCyclesTotal, 7);

  apu.writeReg(0x4015, 0x00); // explicit stop while the 4-cycle DMA is running
  assert.equal(apu.dmc.abortedDmaCount, 1);
  assert.equal(apu.dmc.dmaActive, false, 'full reload DMA is cancelled');
  assert.equal(apu.dmc.abortPendingAt, null);
  assert.equal(apu.dmc.lastDmaCycles, 1, 'aborted DMA costs one cycle');
  assert.equal(apu.dmc.lastDmaExtraCycles, 1);
  assert.equal(apu.dmc.dmaStallCyclesTotal, 4, 'load 3 + aborted 1 (4-cycle DMA cut by 3)');
  assert.equal(apu.cpuStallCycles, 4);
  assert.equal(apu.dmc.bytesRemaining, 0, 'disable clears bytes-remaining');
  assert.equal(apu.dmc.enabled, false);

  apu.step(20);
  assert.equal(apu.reads.length, 1, 'aborted DMA never performs the sample read');
  assert.equal(apu.dmc.dmaStallCyclesTotal, 4);
  assert.equal(apu.dmc.lastDmaCycles, 1);
  assert.equal(apu.dmc.shiftRegister, 0x2a, 'already-buffered byte continues in the shifter');

  // An active load DMA can also be cut down to the single abort cycle.
  const load = dmcApu({}, { length: 1, loop: true });
  load.writeReg(0x4015, 0x10);
  load.step(5); // load DMA halt at 4, dummy 5, get 6 -> active at clock 5
  assert.equal(load.clock.cycles, 5);
  assert.equal(load.dmc.dmaActive, true);
  assert.equal(load.dmc.lastDmaCycles, 3);
  load.writeReg(0x4015, 0x00);
  assert.equal(load.dmc.abortedDmaCount, 1);
  assert.equal(load.dmc.dmaActive, false);
  assert.equal(load.dmc.lastDmaCycles, 1);
  assert.equal(load.dmc.dmaStallCyclesTotal, 1);
  load.step(10);
  assert.equal(load.reads.length, 0);
});

test('Round 12 CPU write lag in the NES integration path: explicit stop at 2/3 before halt and inside the window', () => {
  const sourceWithNops = (nops) => [
    'reset:',
    '  SEI',
    '  LDX #$FF',
    '  TXS',
    '  LDA #$0F',
    '  STA $4010',
    '  LDA #$00',
    '  STA $4012',
    '  LDA #$01', // 17-byte sample so a reload DMA is scheduled
    '  STA $4013',
    '  LDA #$10',
    '  STA $4015',
    ...Array(nops).fill('  NOP'),
    '  BIT $00', // 3-cycle pad retunes the reload window after the reset base
    '  LDA #$00',
    '  STA $4015', // explicit stop
    'loop:',
    '  JMP loop',
  ].join('\n');

  const run = (nops) => {
    const sys = makeSystem(sourceWithNops(nops));
    const writes = [];
    const orig = sys.apu.writeReg.bind(sys.apu);
    sys.apu.writeReg = (address, value) => {
      if (address === 0x4015) {
        writes.push({ value, cycle: sys.cpu.currentWriteCycle, apuClock: sys.apu.clock.cycles });
      }
      orig(address, value);
    };
    for (let i = 0; i < 120; i++) sys.step();
    return { sys, writes };
  };

  // 2 NOPs plus the BIT pad: STA $4015 write cycle 52, 3 cycles before the
  // reload halt attempt at cycle 55 while the APU clock is still behind (49).
  const hit = run(2);
  assert.equal(hit.writes.length, 2);
  assert.equal(hit.writes[1].cycle, 52);
  assert.ok(hit.writes[1].apuClock < hit.writes[1].cycle, 'APU clock lags the CPU write cycle');
  assert.equal(hit.sys.apu.dmc.abortedDmaCount, 1);
  assert.equal(hit.sys.apu.dmc.lastDmaCycles, 1);
  assert.equal(hit.sys.apu.dmc.lastFetchCount, 1, 'only the load fetch read memory');
  assert.equal(hit.sys.apu.dmc.dmaStallCyclesTotal, 4, 'load 3 + aborted 1');
  assert.equal(hit.sys.cpu.absoluteCycles, hit.sys.apu.clock.cycles, 'CPU/APU timeline stays aligned');

  // 4 NOPs plus the BIT pad: STA $4015 write cycle 56 lands inside the running
  // 4-cycle reload DMA window (halt 55, get 58) with the APU clock still
  // behind at 53. The write cuts that DMA to a single aborted cycle.
  const inWindow = run(4);
  assert.equal(inWindow.writes[1].cycle, 56);
  assert.ok(inWindow.writes[1].apuClock < inWindow.writes[1].cycle);
  assert.equal(inWindow.sys.apu.dmc.abortedDmaCount, 1);
  assert.equal(inWindow.sys.apu.dmc.lastDmaCycles, 1);
  assert.equal(inWindow.sys.apu.dmc.lastFetchCount, 1, 'reload fetch never happened');
  assert.equal(inWindow.sys.apu.dmc.dmaStallCyclesTotal, 4, 'load 3 + aborted 1');
  assert.equal(inWindow.sys.apu.dmc.bytesRemaining, 0);
  assert.equal(inWindow.sys.cpu.absoluteCycles, inWindow.sys.apu.clock.cycles);
});
