import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { makeInesRom } from '../helpers/fixtures.js';
import { Mapper24 } from '../../systems/nes/Mapper24.js';
import { Mapper26 } from '../../systems/nes/Mapper26.js';
import { Vrc6Audio } from '../../systems/nes/Vrc6.js';
import { supportedMappers } from '../../systems/nes/Mapper.js';

function patternPrg(kib = 128) {
  const prg = new Uint8Array(kib * 1024);
  for (let bank = 0; bank < prg.length / 8192; bank++) {
    prg.fill((0x20 + bank) & 0xff, bank * 8192, (bank + 1) * 8192);
  }
  return prg;
}

function markerChr(kib = 32) {
  const chr = new Uint8Array(kib * 1024);
  for (let bank = 0; bank < chr.length / 1024; bank++) {
    chr.fill((0x40 + bank) & 0xff, bank * 1024, (bank + 1) * 1024);
  }
  return chr;
}

function makeCartridge(mapper, options = {}) {
  const rom = makeInesRom({
    mapper,
    prg: patternPrg(128),
    chr: markerChr(32),
    mirroring: 'vertical',
    ...options,
  });
  return new NesCartridge(parseInes(rom));
}

function makeMapper(mapper) {
  const cartridge = makeCartridge(mapper);
  return mapper === 24 ? new Mapper24(cartridge) : new Mapper26(cartridge);
}

test('VRC6a (mapper 24): PRG/CHR banking, mirroring, PRG RAM gating and save state', () => {
  assert.ok(supportedMappers().includes(24));
  const mapper = makeMapper(24);
  assert.equal(mapper.name, 'VRC6a');
  assert.equal(mapper.prgBanks, 16);
  assert.equal(mapper.chrBanks, 32);
  assert.equal(mapper.mirroring, 'vertical');
  assert.equal(mapper.irqLine, false);

  // Reset: PRG bank 0 at $8000, bank 0 at $C000, last 8 KiB bank fixed.
  assert.equal(mapper.cpuRead(0x8000), 0x20);
  assert.equal(mapper.cpuRead(0xa123), 0x21, '16 KiB bank covers $8000-$BFFF as 8 KiB pages 0 and 1');
  assert.equal(mapper.cpuRead(0xc000), 0x20);
  assert.equal(mapper.cpuRead(0xffff), 0x2f);

  // $8000-$8003 16 KiB bank select (bits 0-3), including mirrors.
  mapper.cpuWrite(0x8000, 0x03);
  assert.equal(mapper.prg16Bank, 3);
  assert.equal(mapper.cpuRead(0x8000), 0x26, '16 KiB bank 3 starts at 8 KiB bank 6');
  assert.equal(mapper.cpuRead(0xa000), 0x27);
  mapper.cpuWrite(0x8abc, 0x02); // mirror of $8000
  assert.equal(mapper.cpuRead(0x8000), 0x24);
  assert.equal(mapper.cpuRead(0xbfff), 0x25);

  // $C000-$C003 8 KiB bank select (bits 0-4); $E000 stays fixed to the last bank.
  mapper.cpuWrite(0xc003, 0x05);
  assert.equal(mapper.prg8Bank, 5);
  assert.equal(mapper.cpuRead(0xc000), 0x25);
  assert.equal(mapper.cpuRead(0xdfff), 0x25);
  assert.equal(mapper.cpuRead(0xe000), 0x2f);
  mapper.cpuWrite(0xc000, 0x1f); // 31 wraps to 8 KiB bank 15
  assert.equal(mapper.cpuRead(0xc000), 0x2f);
  mapper.cpuWrite(0x8000, 0x0f); // 16 KiB bank 15 -> 8 KiB banks 14/15
  assert.equal(mapper.cpuRead(0x8000), 0x2e);
  assert.equal(mapper.cpuRead(0xb000), 0x2f);

  // CHR mode 0: eight independent 1 KiB banks R0-R7, with mirrors and wrap.
  const chrWrites = [1, 3, 5, 7, 9, 11, 13, 15];
  for (let i = 0; i < 8; i++) mapper.cpuWrite(i < 4 ? 0xd000 + i : 0xe000 + (i - 4), chrWrites[i]);
  const expectedChr = chrWrites.map((bank) => (0x40 + bank) & 0xff);
  for (let window = 0; window < 8; window++) {
    assert.equal(mapper.ppuRead(window * 0x400), expectedChr[window], `CHR window ${window}`);
    assert.equal(mapper.ppuRead(window * 0x400 + 0x3ff), expectedChr[window]);
  }
  mapper.cpuWrite(0xd800, 0xfd); // mirror of $D000: bank $FD wraps modulo 32 to 29
  assert.equal(mapper.chrRegs[0], 0xfd);
  assert.equal(mapper.ppuRead(0x0000), (0x40 + 29) & 0xff);

  // Mode 1: 2 KiB windows from R0-R3; bit 5 passes PPU A10, otherwise halves duplicate.
  mapper.cpuWrite(0xd000, 0x02); // R0 = 2
  mapper.cpuWrite(0xd001, 0x05); // R1 = 5
  mapper.cpuWrite(0xd002, 0x06); // R2 = 6
  mapper.cpuWrite(0xd003, 0x07); // R3 = 7
  mapper.cpuWrite(0xb003, 0x21); // mode 1, bit 5 set, vertical CIRAM
  assert.equal(mapper.ppuRead(0x0000), 0x42);
  assert.equal(mapper.ppuRead(0x03ff), 0x42, 'even 1 KiB half uses register LSB 0');
  assert.equal(mapper.ppuRead(0x0400), 0x43, 'odd 1 KiB half passes A10=1');
  assert.equal(mapper.ppuRead(0x0800), 0x44, 'R1 even half uses register LSB 0');
  assert.equal(mapper.ppuRead(0x0c00), 0x45, 'R1 odd half passes A10=1');
  assert.equal(mapper.ppuRead(0x1400), 0x47, 'R2 pair at $1000-$17FF');
  mapper.cpuWrite(0xb003, 0x01); // mode 1, bit 5 clear: both halves duplicate
  assert.equal(mapper.ppuRead(0x0000), 0x42);
  assert.equal(mapper.ppuRead(0x0400), 0x42);

  // Mode 2: R0-R3 cover $0000-$0FFF as 1 KiB banks, R4/R5 cover $1000-$1FFF as 2 KiB pairs.
  for (let i = 0; i < 8; i++) mapper.cpuWrite(i < 4 ? 0xd000 + i : 0xe000 + (i - 4), 8 + i);
  mapper.cpuWrite(0xb003, 0x22); // mode 2, bit 5 set
  assert.equal(mapper.ppuRead(0x0000), 0x48);
  assert.equal(mapper.ppuRead(0x0c00), 0x4b);
  assert.equal(mapper.ppuRead(0x1000), 0x4c, 'R4 even half');
  assert.equal(mapper.ppuRead(0x1400), 0x4d, 'R4 odd half');
  assert.equal(mapper.ppuRead(0x1800), 0x4c, 'R5 pair starts at even bank 12');
  assert.equal(mapper.ppuRead(0x1c00), 0x4d);

  // $B003 mirroring control (commercial mode-0 values) and PPU notification.
  const changes = [];
  mapper.onMirroring = (mode) => changes.push(mode);
  mapper.cpuWrite(0xb003, 0x20);
  assert.equal(mapper.mirroring, 'vertical');
  mapper.cpuWrite(0xb003, 0x24);
  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0xb003, 0x28);
  assert.equal(mapper.mirroring, 'single');
  mapper.cpuWrite(0xb003, 0x2c);
  assert.equal(mapper.mirroring, 'single-high');
  assert.deepEqual(changes, ['horizontal', 'single', 'single-high'], 'unchanged vertical write does not notify');

  // PRG RAM enable bit 7: disabled reads return open bus and ignore writes.
  mapper.openBus = () => 0xa5;
  mapper.cpuWrite(0xb003, 0x2c);
  assert.equal(mapper.cpuRead(0x6000), 0xa5, 'disabled PRG RAM reads open bus');
  mapper.cpuWrite(0x6000, 0x5a);
  mapper.cpuWrite(0xb003, 0xa4); // enable RAM + horizontal mirroring
  assert.equal(mapper.mirroring, 'horizontal');
  assert.equal(mapper.cpuRead(0x6000), 0x00, 'write while disabled was ignored');
  mapper.cpuWrite(0x6000, 0x5a);
  assert.equal(mapper.cpuRead(0x7fff), 0x00);
  assert.equal(mapper.cpuRead(0x6000), 0x5a);
  mapper.cpuWrite(0xb003, 0x24); // disable again
  assert.equal(mapper.cpuRead(0x6000), 0xa5);
  mapper.cpuWrite(0x6000, 0x99);
  mapper.cpuWrite(0xb003, 0xa4);
  assert.equal(mapper.cpuRead(0x6000), 0x5a, 'RAM contents persist across disable/enable');

  // Save/load preserves banks, CHR regs, banking/mirroring, IRQ and PRG RAM.
  mapper.cpuWrite(0xf000, 0xfe);
  mapper.cpuWrite(0xf001, 0x06); // cycle mode, IRQ enabled
  mapper.advanceCpuCycles(2);
  assert.equal(mapper.irqLine, true);
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.variant, 'VRC6a');
  // PRG RAM lives on the cartridge and is saved separately by Nes.serializeState.
  const freshCartridge = makeCartridge(24);
  freshCartridge.prgRam.set(mapper.cartridge.prgRam);
  const fresh = new Mapper24(freshCartridge);
  const restored = [];
  fresh.onMirroring = (mode) => restored.push(mode);
  fresh.loadState(state);
  assert.deepEqual(restored, ['horizontal'], 'loadState resyncs PPU mirroring');
  assert.equal(fresh.prg16Bank, 0x0f);
  assert.equal(fresh.prg8Bank, 0x1f);
  assert.deepEqual(Array.from(fresh.chrRegs), [8, 9, 10, 11, 12, 13, 14, 15]);
  assert.equal(fresh.mirroring, 'horizontal');
  assert.equal(fresh.bankingMode, 0xa4);
  assert.equal(fresh.cpuRead(0x6000), 0x5a);
  assert.equal(fresh.irqLine, true);
  assert.equal(fresh.cpuRead(0x8000), 0x2e);
  assert.equal(fresh.ppuRead(0x1000), 0x4c);
});

test('VRC6b (mapper 26): A0/A1 register swap covers CHR, audio, IRQ and PRG RAM', () => {
  assert.ok(supportedMappers().includes(26));
  const mapper = makeMapper(26);
  assert.equal(mapper.name, 'VRC6b');

  // Raw $D002 on VRC6b maps to normalized $D001 (R1), raw $D001 to R2.
  mapper.cpuWrite(0xd002, 0x03);
  mapper.cpuWrite(0xd001, 0x04);
  assert.equal(mapper.chrRegs[1], 0x03);
  assert.equal(mapper.chrRegs[2], 0x04);
  assert.equal(mapper.ppuRead(0x0400), 0x43, 'raw $D002 writes R1 at $0400-$07FF');
  assert.equal(mapper.ppuRead(0x0800), 0x44, 'raw $D001 writes R2 at $0800-$0BFF');
  // Raw $E002 maps to R5 ($1400-$17FF), raw $E001 to R6 ($1800-$1BFF).
  mapper.cpuWrite(0xe002, 0x05);
  mapper.cpuWrite(0xe001, 0x06);
  assert.equal(mapper.ppuRead(0x1400), 0x45);
  assert.equal(mapper.ppuRead(0x1800), 0x46);

  // $B003 (low bits 3 = 3) is unaffected by the swap and still controls mirroring.
  mapper.cpuWrite(0xb003, 0x24);
  assert.equal(mapper.mirroring, 'horizontal');
  mapper.cpuWrite(0xb003, 0x20);
  assert.equal(mapper.mirroring, 'vertical');
  mapper.openBus = () => 0x3c;
  assert.equal(mapper.cpuRead(0x6000), 0x3c);
  mapper.cpuWrite(0xb003, 0xa4);
  mapper.cpuWrite(0x6123, 0x77);
  assert.equal(mapper.cpuRead(0x6123), 0x77);

  // Audio register swap: $9002/$A002 drive period low, $9001/$A001 high + enable.
  mapper.cpuWrite(0x9000, 0x0f); // pulse 1 volume 15, duty 0
  mapper.cpuWrite(0x9002, 0x05); // normalized $9001 -> period low
  mapper.cpuWrite(0x9001, 0x81); // normalized $9002 -> period high + enable
  assert.equal(mapper.audio.pulse1.frequency, 0x105);
  assert.equal(mapper.audio.pulse1.enabled, true);
  assert.equal(mapper.audio.pulse1.timer, 1);
  assert.equal(mapper.audioMix.vrc6Pulse1, 15);

  mapper.cpuWrite(0xa000, 0x7a); // pulse 2 volume 10, duty 7
  mapper.cpuWrite(0xa002, 0x06);
  mapper.cpuWrite(0xa001, 0x82);
  assert.equal(mapper.audio.pulse2.frequency, 0x206);
  assert.equal(mapper.audio.pulse2.enabled, true);
  assert.equal(mapper.audioMix.vrc6Pulse2, 10);

  mapper.cpuWrite(0xb000, 0x08); // saw rate 8
  mapper.cpuWrite(0xb002, 0x07); // normalized $B001 -> period low
  mapper.cpuWrite(0xb001, 0x80); // normalized $B002 -> enable, high 0
  assert.equal(mapper.audio.saw.frequency, 0x007);
  assert.equal(mapper.audio.saw.enabled, true);
  mapper.cpuWrite(0xb002, 0x00); // period 0 so every CPU cycle clocks a saw step
  assert.equal(mapper.audio.saw.frequency, 0x000);
  mapper.advanceCpuCycles(2);
  assert.equal(mapper.audio.saw.accumulator, 0x08, 'saw accumulated after two saw steps');
  assert.equal(mapper.audioMix.vrc6Saw, 0, 'saw 5-bit output 1 scales to 0-15 unit 0');
  assert.equal(mapper.audioMix.vrc6Pulse1, 0, 'pulse 1 duty 0 is off on step 1');
  assert.equal(mapper.audioMix.vrc6Pulse2, 10, 'pulse 2 duty 7 stays on');
  assert.equal(mapper.audioLevel, 0 + 10 + 1, 'raw hardware sum uses 5-bit saw value');

  // IRQ register swap: raw $F002 is control, raw $F001 is acknowledge.
  mapper.cpuWrite(0xf000, 0xfe);
  mapper.cpuWrite(0xf002, 0x06); // M=1 cycle mode, E=1 enable, A=0
  assert.equal(mapper.irqMode, true);
  assert.equal(mapper.irqEnable, true);
  assert.equal(mapper.irqCounter, 0xfe);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqCounter, 0xff);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqCounter, 0xfe);
  assert.equal(mapper.irqLine, true);
  mapper.cpuWrite(0xf001, 0x00); // raw $F001 -> normalized $F002 acknowledge
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.irqEnable, false, 'A control bit 0 copied on acknowledge');
  mapper.advanceCpuCycles(4);
  assert.equal(mapper.irqLine, false, 'disabled IRQ no longer fires');

  // A control bit (bit 0) keeps the IRQ enabled after acknowledge.
  mapper.cpuWrite(0xf002, 0x07); // M=1, E=1, A=1
  mapper.advanceCpuCycles(2);
  assert.equal(mapper.irqLine, true);
  mapper.cpuWrite(0xf001, 0x00);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.irqEnable, true);
  mapper.advanceCpuCycles(2);
  assert.equal(mapper.irqLine, true, 'one-shot/auto-ack A bit re-enables and fires again');

  // Save/load on mapper 26 keeps swapped behavior and the analog audio state.
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.variant, 'VRC6b');
  const fresh = makeMapper(26);
  fresh.loadState(state);
  assert.equal(fresh.name, 'VRC6b');
  assert.equal(fresh.audioMix.vrc6Pulse1, mapper.audioMix.vrc6Pulse1);
  assert.equal(fresh.audioMix.vrc6Pulse2, mapper.audioMix.vrc6Pulse2);
  assert.equal(fresh.audioMix.vrc6Saw, mapper.audioMix.vrc6Saw);
  assert.equal(fresh.irqLine, true);
  mapper.advanceCpuCycles(3);
  fresh.advanceCpuCycles(3);
  assert.deepEqual(fresh.audioMix, mapper.audioMix);
});

test('VRC6 audio: pulse duty, volume, ignore-duty, phase, frequency and $9003 shift/halt', () => {
  const audio = new Vrc6Audio();
  assert.deepEqual(audio.audioMix, { vrc6Pulse1: 0, vrc6Pulse2: 0, vrc6Saw: 0 });

  // Pulse 1: duty 3 (4/16 steps), volume 12, period 0 (one step per CPU cycle).
  audio.writeRegister(0x9000, 0x3c);
  audio.writeRegister(0x9001, 0x00);
  audio.writeRegister(0x9002, 0x80);
  assert.equal(audio.pulse1.frequency, 0);
  assert.equal(audio.pulse1.enabled, true);
  assert.equal(audio.pulse1.output, 12, 'step 0 is within duty 3');
  let highCycles = 0;
  for (let i = 0; i < 16; i++) {
    audio.clock();
    if (audio.audioMix.vrc6Pulse1 === 12) highCycles += 1;
  }
  assert.equal(highCycles, 4, 'duty 3 outputs volume on 4 of 16 steps');
  assert.equal(audio.pulse1.step, 0, '16 clocks wrap the duty counter');

  // Duty 0 outputs volume on only 1 of 16 steps.
  audio.writeRegister(0x9000, 0x0f);
  highCycles = 0;
  for (let i = 0; i < 16; i++) {
    audio.clock();
    if (audio.audioMix.vrc6Pulse1 === 15) highCycles += 1;
  }
  assert.equal(highCycles, 1, 'duty 0 is 1/16');

  // Mode bit 7 ignores duty; volume 7 stays constant.
  audio.writeRegister(0x9000, 0x87);
  for (let i = 0; i < 5; i++) {
    audio.clock();
    assert.equal(audio.audioMix.vrc6Pulse1, 7, 'ignore-duty keeps volume');
  }
  audio.writeRegister(0x9000, 0x80);
  assert.equal(audio.audioMix.vrc6Pulse1, 0, 'volume 0 is silent');

  // Disable forces output 0 and resets step; clock does not advance timer.
  audio.writeRegister(0x9000, 0x8f);
  audio.writeRegister(0x9002, 0x00);
  assert.equal(audio.pulse1.enabled, false);
  assert.equal(audio.pulse1.step, 0);
  assert.equal(audio.audioMix.vrc6Pulse1, 0);
  const frozenTimer = audio.pulse1.timer;
  audio.clock();
  assert.equal(audio.pulse1.timer, frozenTimer);
  assert.equal(audio.pulse1.step, 0);

  // Frequency divider: period t takes t+1 CPU cycles per duty step.
  const timed = new Vrc6Audio();
  timed.writeRegister(0x9000, 0x8f); // ignore duty, volume 15
  timed.writeRegister(0x9001, 0x03);
  timed.writeRegister(0x9002, 0x80);
  timed.clock(); // initial timer 1 -> step 1, reload t+1 = 4
  assert.equal(timed.pulse1.step, 1);
  assert.equal(timed.pulse1.timer, 4);
  for (let i = 0; i < 3; i++) timed.clock();
  assert.equal(timed.pulse1.step, 1, 'three more cycles leave the step unchanged');
  timed.clock();
  assert.equal(timed.pulse1.step, 2, 'four cycles per step for period 3');
  assert.equal(timed.audioMix.vrc6Pulse1, 15, 'ignore-duty still drives volume 15');

  // Pulse 2 is independent and can have its own duty/volume/period.
  audio.writeRegister(0xa000, 0x7a); // duty 7, volume 10
  audio.writeRegister(0xa001, 0x00);
  audio.writeRegister(0xa002, 0x80);
  assert.equal(audio.audioMix.vrc6Pulse2, 10);
  assert.equal(audio.pulse1.output, 0, 'pulse 1 remained disabled');

  // $9003 bit 1 = 16x frequency (period >> 4), bit 2 = 256x (>> 8), bit 0 = halt.
  const scaled = new Vrc6Audio();
  scaled.writeRegister(0x9000, 0x8f);
  scaled.writeRegister(0x9001, 0x0f); // period 15
  scaled.writeRegister(0x9002, 0x80);
  scaled.writeRegister(0x9003, 0x02); // shift 4 -> reload (15 >> 4) + 1 = 1
  assert.equal(scaled.frequencyShift, 4);
  assert.equal(scaled.pulse1.frequencyShift, 4);
  scaled.clock();
  assert.equal(scaled.pulse1.step, 1);
  assert.equal(scaled.pulse1.timer, 1);
  scaled.clock();
  assert.equal(scaled.pulse1.step, 2, '16x shift makes every cycle a duty step');

  const scaled256 = new Vrc6Audio();
  scaled256.writeRegister(0x9000, 0x8f);
  scaled256.writeRegister(0x9001, 0xff);
  scaled256.writeRegister(0x9002, 0x80);
  scaled256.writeRegister(0x9003, 0x06); // both bits: 256x overrides 16x -> shift 8
  assert.equal(scaled256.frequencyShift, 8);
  assert.equal(scaled256.pulse1.frequencyShift, 8);
  scaled256.clock();
  assert.equal(scaled256.pulse1.timer, 1, '(255 >> 8) + 1 = 1');
  scaled256.clock();
  assert.equal(scaled256.pulse1.step, 2);

  const halted = new Vrc6Audio();
  halted.writeRegister(0x9000, 0x8f);
  halted.writeRegister(0x9001, 0x00);
  halted.writeRegister(0x9002, 0x80);
  halted.writeRegister(0xb000, 0x08);
  halted.writeRegister(0xb001, 0x00);
  halted.writeRegister(0xb002, 0x80);
  halted.writeRegister(0x9003, 0x01); // halt, no shift
  assert.equal(halted.halted, true);
  for (let i = 0; i < 8; i++) halted.clock();
  assert.equal(halted.pulse1.step, 0, 'halt freezes oscillator phase');
  assert.equal(halted.saw.step, 0, 'halt freezes sawtooth phase');
  assert.equal(halted.audioMix.vrc6Pulse1, 15, 'halt holds current output');
  halted.writeRegister(0x9003, 0x00);
  halted.clock();
  assert.equal(halted.pulse1.step, 1, 'clearing halt resumes oscillators');
  assert.equal(halted.saw.step, 1);
});

test('VRC6 audio: sawtooth 14-step accumulator, rate/volume scaling and disable', () => {
  const audio = new Vrc6Audio();
  audio.writeRegister(0xb000, 0x08); // rate 8
  audio.writeRegister(0xb001, 0x00); // period 0
  audio.writeRegister(0xb002, 0x80); // enable, high 0
  assert.equal(audio.saw.enabled, true);
  assert.equal(audio.saw.frequency, 0);
  assert.equal(audio.audioMix.vrc6Saw, 0);

  const steps = [];
  const accs = [];
  const raw = [];
  const scaled = [];
  for (let i = 0; i < 14; i++) {
    audio.clock();
    steps.push(audio.saw.step);
    accs.push(audio.saw.accumulator);
    raw.push(audio.saw.rawOutput);
    scaled.push(audio.audioMix.vrc6Saw);
  }
  assert.deepEqual(steps, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 0]);
  assert.deepEqual(accs, [0, 8, 8, 16, 16, 24, 24, 32, 32, 40, 40, 48, 48, 0]);
  assert.deepEqual(raw, [0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 0]);
  assert.deepEqual(scaled, [0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 0]);
  assert.equal(audio.audioLevel, 0, 'accumulator reset at step 0');

  // Maximum recommended rate 42 accumulates 6 * 42 = 252 -> 5-bit output 31 -> scaled 15.
  const max = new Vrc6Audio();
  max.writeRegister(0xb000, 0x2a);
  max.writeRegister(0xb001, 0x00);
  max.writeRegister(0xb002, 0x80);
  for (let i = 0; i < 12; i++) max.clock();
  assert.equal(max.saw.step, 12);
  assert.equal(max.saw.accumulator, 252);
  assert.equal(max.saw.rawOutput, 31);
  assert.equal(max.audioMix.vrc6Saw, 15, '31 >> 4 = 15 in 0-15 mixer units');
  assert.equal(max.audioLevel, 31, 'raw hardware sum keeps the 5-bit saw level');
  max.clock();
  assert.equal(max.saw.step, 13);
  assert.equal(max.saw.rawOutput, 31);
  max.clock();
  assert.equal(max.saw.step, 0);
  assert.equal(max.saw.accumulator, 0);
  assert.equal(max.saw.rawOutput, 0);

  // Rate is masked to 6 bits; clearing E forces accumulator/phase to 0 and freezes timer.
  const disabled = new Vrc6Audio();
  disabled.writeRegister(0xb000, 0xff); // masked to 63
  assert.equal(disabled.saw.accumulatorRate, 63);
  disabled.writeRegister(0xb001, 0x00);
  disabled.writeRegister(0xb002, 0x80);
  disabled.clock();
  disabled.clock();
  assert.equal(disabled.saw.accumulator, 63);
  disabled.writeRegister(0xb002, 0x00);
  assert.equal(disabled.saw.enabled, false);
  assert.equal(disabled.saw.accumulator, 0);
  assert.equal(disabled.saw.step, 0);
  assert.equal(disabled.audioMix.vrc6Saw, 0);
  const timer = disabled.saw.timer;
  disabled.clock();
  assert.equal(disabled.saw.timer, timer, 'disabled saw freezes its frequency divider');
  disabled.writeRegister(0xb002, 0x80);
  disabled.clock();
  assert.equal(disabled.saw.step, 1, 're-enable resumes from reset phase');

  // Saw frequency divider: period t takes t+1 cycles per step (14 * (t + 1) per cycle).
  const timed = new Vrc6Audio();
  timed.writeRegister(0xb000, 0x08);
  timed.writeRegister(0xb001, 0x01); // period 1 -> 2 cycles per step
  timed.writeRegister(0xb002, 0x80);
  timed.clock(); // initial timer 1 -> step 1, reload 2
  assert.equal(timed.saw.step, 1);
  assert.equal(timed.saw.timer, 2);
  timed.clock();
  assert.equal(timed.saw.step, 1, 'one cycle later still on step 1');
  timed.clock();
  assert.equal(timed.saw.step, 2, 'two cycles per step');
  assert.equal(timed.saw.accumulator, 8);
});

test('VRC6 mapper integrates all three channels as audioMix/audioLevel and saves them', () => {
  for (const id of [24, 26]) {
    const mapper = makeMapper(id);
    // Use mapper-24 register addresses for 24 and swapped addresses for 26.
    const p1Ctrl = 0x9000;
    const p1Low = id === 24 ? 0x9001 : 0x9002;
    const p1High = id === 24 ? 0x9002 : 0x9001;
    const p2Ctrl = 0xa000;
    const p2Low = id === 24 ? 0xa001 : 0xa002;
    const p2High = id === 24 ? 0xa002 : 0xa001;
    const sawRate = 0xb000;
    const sawLow = id === 24 ? 0xb001 : 0xb002;
    const sawHigh = id === 24 ? 0xb002 : 0xb001;

    mapper.cpuWrite(p1Ctrl, 0x7f); // duty 7, volume 15
    mapper.cpuWrite(p1Low, 0x00);
    mapper.cpuWrite(p1High, 0x80);
    mapper.cpuWrite(p2Ctrl, 0xfa); // ignore duty, volume 10
    mapper.cpuWrite(p2Low, 0x00);
    mapper.cpuWrite(p2High, 0x80);
    mapper.cpuWrite(sawRate, 0x08);
    mapper.cpuWrite(sawLow, 0x00);
    mapper.cpuWrite(sawHigh, 0x80);
    assert.deepEqual(mapper.audioMix, { vrc6Pulse1: 15, vrc6Pulse2: 10, vrc6Saw: 0 });
    mapper.advanceCpuCycles(2); // saw: step2 accumulator 8 (raw 1, scaled 0)
    assert.equal(mapper.audioMix.vrc6Pulse1, 15);
    assert.equal(mapper.audioMix.vrc6Pulse2, 10);
    assert.equal(mapper.audioMix.vrc6Saw, 0);
    assert.equal(mapper.audioLevel, 15 + 10 + 1);
    mapper.advanceCpuCycles(2); // saw step4 accumulator 16 -> raw 2, scaled 1
    assert.equal(mapper.audioMix.vrc6Saw, 1);
    assert.equal(mapper.audioLevel, 15 + 10 + 2);

    // Save the live audio state, advance both original and restored mapper and
    // confirm identical outputs.
    mapper.cpuWrite(0x9003, 0x02); // 16x frequency shift (address has A1=A0=0, not swapped)
    const state = JSON.parse(JSON.stringify(mapper.saveState()));
    const fresh = makeMapper(id);
    fresh.loadState(state);
    for (let i = 0; i < 10; i++) {
      mapper.advanceCpuCycles(1);
      fresh.advanceCpuCycles(1);
      assert.deepEqual(fresh.audioMix, mapper.audioMix, `${id} audioMix cycle ${i}`);
      assert.equal(fresh.audioLevel, mapper.audioLevel, `${id} audioLevel cycle ${i}`);
    }
  }
});
