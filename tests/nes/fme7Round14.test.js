import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { supportedMappers } from '../../systems/nes/Mapper.js';
import {
  Mapper69,
  Sunsoft5bAudio,
  SUNSOFT5B_TONE_DIVIDER,
} from '../../systems/nes/Mapper69.js';
import { makeInesRom } from '../helpers/fixtures.js';

function patternPrg(banks = 16) {
  const prg = new Uint8Array(banks * 8192);
  for (let bank = 0; bank < banks; bank++) {
    const base = bank * 8192;
    prg.fill((0x40 + bank) & 0xff, base, base + 8192);
    prg[base + 0x1234] = (0x90 + bank) & 0xff;
  }
  return prg;
}

function markerChr(kib = 8) {
  const chr = new Uint8Array(kib * 1024);
  for (let bank = 0; bank < kib; bank++) {
    chr.fill((0x80 + bank) & 0xff, bank * 1024, (bank + 1) * 1024);
  }
  return chr;
}

function makeMapper(options = {}) {
  const prg = options.prg ?? patternPrg();
  const chr = options.chr ?? markerChr();
  const rom = makeInesRom({
    mapper: 69,
    prg,
    chr,
    mirroring: options.mirroring ?? 'vertical',
    nes2: options.nes2 ?? false,
    prgRamShift: options.prgRamShift ?? 0,
  });
  const cartridge = new NesCartridge(parseInes(rom));
  return { cartridge, mapper: new Mapper69(cartridge), prg, chr };
}

function writeCommand(mapper, command, value) {
  mapper.cpuWrite(0x8000, command);
  mapper.cpuWrite(0xa000, value);
}

function writeAudio(mapper, register, value) {
  mapper.cpuWrite(0xc000, register & 0x0f);
  mapper.cpuWrite(0xe000, value);
}

test('Round 14 mapper 69: registration, constructor validation and reset defaults', () => {
  assert.ok(supportedMappers().includes(69));
  const { mapper } = makeMapper();
  assert.equal(mapper.name, 'Sunsoft FME-7');
  assert.equal(mapper.mirroring, 'vertical');
  assert.equal(mapper.cpuRead(0x8000), 0x40, 'bank 0 at $8000 after reset');
  assert.equal(mapper.cpuRead(0xa000), 0x40, 'bank 0 at $A000 after reset');
  assert.equal(mapper.cpuRead(0xc000), 0x40, 'bank 0 at $C000 after reset');
  assert.equal(mapper.cpuRead(0xe000), 0x4f, '$E000 fixed to last bank');
  assert.equal(mapper.cpuRead(0x6000), 0x40, 'reset $6000 window reads bank 0 ROM');
  for (let window = 0; window < 8; window++) {
    assert.equal(mapper.ppuRead(window * 0x400), 0x80, `CHR window ${window} bank 0`);
  }
  assert.equal(mapper.irqLine, false);
  assert.deepEqual(mapper.audioMix, {
    sunsoftPulse1: 0,
    sunsoftPulse2: 0,
    sunsoftPulse3: 0,
    sunsoftNoise: 0,
    sunsoftMix: 0,
  });

  const fakeCartridge = (prgLength, chrLength) => ({
    mapperId: 69,
    mirroring: 'vertical',
    prgRom: new Uint8Array(prgLength),
    chrRom: new Uint8Array(chrLength),
    hasChrRam: false,
    prgRam: new Uint8Array(8192),
    chrRam: null,
  });
  assert.throws(() => new Mapper69(fakeCartridge(8192 + 1024, 1024)), /8 KiB banks/);
  assert.throws(() => new Mapper69(fakeCartridge(16384, 1024 + 100)), /1 KiB banks/);
});

test('Round 14 mapper 69: PRG/CHR/RAM banking, mirroring and save state', () => {
  const { mapper } = makeMapper();
  writeCommand(mapper, 9, 2);
  writeCommand(mapper, 10, 5);
  writeCommand(mapper, 11, 7);
  assert.equal(mapper.cpuRead(0x8000), 0x42);
  assert.equal(mapper.cpuRead(0x9234), 0x92, 'bank marker at offset $1234');
  assert.equal(mapper.cpuRead(0xa000), 0x45);
  assert.equal(mapper.cpuRead(0xc000), 0x47);
  assert.equal(mapper.cpuRead(0xe000), 0x4f, 'fixed last bank unaffected');
  writeCommand(mapper, 9, 0xff);
  assert.equal(mapper.cpuRead(0x8000), 0x4f, 'PRG bank wraps modulo available banks');

  const chrBanks = [3, 1, 4, 1, 5, 7, 2, 6];
  for (let i = 0; i < 8; i++) writeCommand(mapper, i, chrBanks[i]);
  for (let i = 0; i < 8; i++) {
    assert.equal(mapper.ppuRead(i * 0x400), 0x80 + chrBanks[i], `CHR window ${i}`);
    assert.equal(mapper.ppuRead(i * 0x400 + 0x3ff), 0x80 + chrBanks[i], `CHR window ${i} end`);
  }
  writeCommand(mapper, 7, 0xff);
  assert.equal(mapper.ppuRead(0x1c00), 0x87, 'CHR bank wraps modulo available banks');

  const seen = [];
  mapper.onMirroring = (mode) => seen.push(mode);
  writeCommand(mapper, 12, 0); // already vertical: no callback
  writeCommand(mapper, 12, 1);
  writeCommand(mapper, 12, 2);
  writeCommand(mapper, 12, 3);
  writeCommand(mapper, 12, 0);
  assert.deepEqual(seen, ['horizontal', 'single', 'single-high', 'vertical']);
  assert.equal(mapper.mirroring, 'vertical');

  // Command $8 ROM window, then enabled/disabled banked PRG RAM (16 KiB).
  const ramCart = makeMapper({ nes2: true, prgRamShift: 8, mirroring: 'horizontal' });
  const ramMapper = ramCart.mapper;
  ramMapper.openBus = () => 0xa5;
  writeCommand(ramMapper, 8, 4);
  assert.equal(ramMapper.cpuRead(0x6000), 0x44, 'ROM bank 4 in the $6000 window');
  ramMapper.cpuWrite(0x6000, 0x99);
  assert.equal(ramMapper.cpuRead(0x6000), 0x44, 'writes ignored while ROM selected');
  writeCommand(ramMapper, 8, 0xc1); // RAM selected, enabled, bank 1
  ramMapper.cpuWrite(0x6000, 0x11);
  ramMapper.cpuWrite(0x7fff, 0x22);
  assert.equal(ramMapper.cpuRead(0x6000), 0x11);
  assert.equal(ramMapper.cpuRead(0x7fff), 0x22);
  writeCommand(ramMapper, 8, 0xc0); // bank 0
  assert.equal(ramMapper.cpuRead(0x6000), 0x00, 'bank 0 RAM is distinct from bank 1');
  ramMapper.cpuWrite(0x6000, 0x33);
  writeCommand(ramMapper, 8, 0xc1);
  assert.equal(ramMapper.cpuRead(0x6000), 0x11, 'bank 1 RAM survives switch away');
  writeCommand(ramMapper, 8, 0x41); // RAM selected but disabled
  assert.equal(ramMapper.cpuRead(0x6000), 0xa5, 'disabled PRG RAM returns open bus');
  ramMapper.cpuWrite(0x6000, 0x44);
  writeCommand(ramMapper, 8, 0xc1);
  assert.equal(ramMapper.cpuRead(0x6000), 0x11, 'writes to disabled PRG RAM are ignored');
  ramMapper.openBus = null;
  writeCommand(ramMapper, 8, 0x41);
  assert.equal(ramMapper.cpuRead(0x6000), 0x00, 'open bus falls back to 0');

  // CHR RAM uses the same 1 KiB bank mapping for reads and writes.
  const chrRamCart = makeMapper({ prg: patternPrg(2), chr: new Uint8Array(0) });
  const chrRamMapper = chrRamCart.mapper;
  assert.equal(chrRamMapper.cartridge.hasChrRam, true);
  writeCommand(chrRamMapper, 1, 3);
  writeCommand(chrRamMapper, 2, 5);
  chrRamMapper.ppuWrite(0x400 + 0x12, 0xaa);
  chrRamMapper.ppuWrite(0x800 + 0x34, 0xbb);
  assert.equal(chrRamMapper.ppuRead(0x400 + 0x12), 0xaa);
  assert.equal(chrRamMapper.ppuRead(0x800 + 0x34), 0xbb);
  assert.notEqual(chrRamMapper.ppuRead(0x000 + 0x12), 0xaa, 'different CHR bank is separate');

  // Save/load keeps banks, mirroring, PRG-RAM and audio registers.
  writeAudio(ramMapper, 8, 0x0d);
  writeAudio(ramMapper, 0, 0x34);
  writeCommand(ramMapper, 12, 3);
  const state = JSON.parse(JSON.stringify(ramMapper.saveState()));
  const cartridgeState = JSON.parse(JSON.stringify(ramCart.cartridge.saveState()));
  const restored = makeMapper({ nes2: true, prgRamShift: 8, mirroring: 'horizontal' }).mapper;
  restored.cartridge.loadState(cartridgeState);
  restored.loadState(state);
  assert.equal(restored.mirroring, 'single-high');
  assert.equal(restored.cpuRead(0x8000), 0x40);
  assert.equal(restored.cpuRead(0xa000), 0x40);
  assert.equal(restored.cpuRead(0xc000), 0x40);
  assert.equal(restored.audio.registers[8], 0x0d);
  assert.equal(restored.audio.registers[0], 0x34);
  writeCommand(restored, 8, 0xc1);
  assert.equal(restored.cpuRead(0x6000), 0x11, 'PRG-RAM contents restored by cartridge state');

  const oldState = { ...state };
  delete oldState.audio;
  delete oldState.irqCounterEnabled;
  const legacy = makeMapper().mapper;
  legacy.loadState(oldState);
  assert.equal(legacy.audio.registers[0], 0, 'legacy state defaults missing audio state');
});

test('Round 14 mapper 69: CPU-cycle IRQ counter, enable/ack and save state', () => {
  const { mapper } = makeMapper();
  writeCommand(mapper, 14, 0x03);
  writeCommand(mapper, 15, 0x00);
  writeCommand(mapper, 13, 0x81);
  assert.equal(mapper.irqCounter, 3);
  assert.equal(mapper.irqLine, false);
  mapper.advanceCpuCycles(3);
  assert.equal(mapper.irqCounter, 0);
  assert.equal(mapper.irqLine, false, 'no IRQ before $0000 wraps');
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqCounter, 0xffff);
  assert.equal(mapper.irqLine, true, '$0000 -> $FFFF wraps and asserts IRQ');

  // Any write to command $D acknowledges and updates the enable flags.
  writeCommand(mapper, 13, 0x81);
  assert.equal(mapper.irqLine, false);
  assert.equal(mapper.irqCounter, 0xffff);
  mapper.advanceCpuCycles(1);
  assert.equal(mapper.irqCounter, 0xfffe);
  assert.equal(mapper.irqLine, false, 'acknowledged IRQ does not retrigger before next wrap');

  // Counter disabled: no decrement and no IRQ.
  writeCommand(mapper, 13, 0x01);
  mapper.advanceCpuCycles(100);
  assert.equal(mapper.irqCounter, 0xfffe);
  assert.equal(mapper.irqLine, false);
  writeCommand(mapper, 13, 0x00);
  assert.equal(mapper.irqEnabled, false);
  assert.equal(mapper.irqCounterEnabled, false);

  // IRQ output disabled: counter still wraps but does not assert.
  writeCommand(mapper, 14, 0x02);
  writeCommand(mapper, 15, 0x00);
  writeCommand(mapper, 13, 0x80);
  mapper.advanceCpuCycles(3);
  assert.equal(mapper.irqCounter, 0xffff);
  assert.equal(mapper.irqLine, false, 'IRQ output enable bit gates the line');
  writeCommand(mapper, 13, 0x01);
  assert.equal(mapper.irqEnabled, true);
  assert.equal(mapper.irqLine, false);

  // Multi-cycle batches across the wrap and repeated wraps.
  writeCommand(mapper, 14, 0x05);
  writeCommand(mapper, 15, 0x00);
  writeCommand(mapper, 13, 0x81);
  mapper.advanceCpuCycles(6);
  assert.equal(mapper.irqCounter, 0xffff);
  assert.equal(mapper.irqLine, true);
  writeCommand(mapper, 13, 0x81);
  mapper.advanceCpuCycles(0x10000 + 0x10);
  assert.equal(mapper.irqCounter, 0xffef, 'bulk cycles decrement through repeated wraps');
  assert.equal(mapper.irqLine, true);

  // High/low byte writes are direct, not a reload latch.
  writeCommand(mapper, 14, 0x34);
  writeCommand(mapper, 15, 0x12);
  assert.equal(mapper.irqCounter, 0x1234);
  assert.equal(mapper.irqLine, true, 'counter writes do not acknowledge');
  writeCommand(mapper, 13, 0x81);
  assert.equal(mapper.irqLine, false);

  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  writeCommand(mapper, 14, 0x00);
  writeCommand(mapper, 15, 0x00);
  mapper.advanceCpuCycles(0x4000);
  assert.equal(mapper.irqLine, true);
  const fresh = makeMapper().mapper;
  fresh.loadState(state);
  assert.equal(fresh.irqCounter, 0x1234);
  assert.equal(fresh.irqCounterEnabled, true);
  assert.equal(fresh.irqEnabled, true);
  assert.equal(fresh.irqLine, false);
  fresh.advanceCpuCycles(0x1235);
  assert.equal(fresh.irqCounter, 0xffff);
  assert.equal(fresh.irqLine, true, 'restored counter wraps at the same cycle');
});

test('Round 14 mapper 69: 5B register gating, tone channels and audioMix', () => {
  const { mapper } = makeMapper();
  const { audio } = mapper;
  assert.ok(audio instanceof Sunsoft5bAudio);
  assert.equal(SUNSOFT5B_TONE_DIVIDER, 16);

  // Nonzero upper nibble on $C000 disables $E000 writes.
  mapper.cpuWrite(0xc000, 0x10); // select reg 0 but writes disabled
  mapper.cpuWrite(0xe000, 0x55);
  assert.equal(audio.registers[0], 0x00);
  mapper.cpuWrite(0xc000, 0x00);
  mapper.cpuWrite(0xe000, 0x12);
  assert.equal(audio.registers[0], 0x12);
  writeAudio(mapper, 1, 0xff);
  assert.equal(audio.registers[1], 0x0f, 'tone high register is 4 bits');
  writeAudio(mapper, 6, 0xff);
  assert.equal(audio.registers[6], 0x1f, 'noise period is 5 bits');
  writeAudio(mapper, 7, 0xff);
  assert.equal(audio.registers[7], 0xff, 'mixer and port direction bits 6/7 are stored');
  writeAudio(mapper, 8, 0xff);
  assert.equal(audio.registers[8], 0x1f, 'volume/enable register is 5 bits');
  writeAudio(mapper, 13, 0xff);
  assert.equal(audio.registers[13], 0x0f, 'shape register is 4 bits');

  // Reset registers for tone A: period 1 -> toggles every 16 CPU cycles.
  // Raw channel gates are exact; audioMix carries the signed, AC-coupled
  // amplifier output (-15..15).
  const tone = makeMapper().mapper;
  writeAudio(tone, 7, 0x3e); // tone A enabled, all other tone/noise disabled
  writeAudio(tone, 0, 1);
  writeAudio(tone, 1, 0);
  writeAudio(tone, 8, 15);
  assert.equal(tone.audio.channelOutput(0), 0);
  assert.equal(tone.audioMix.sunsoftPulse1, 0);
  tone.advanceCpuCycles(15);
  assert.equal(tone.audio.toneOutputs[0], 0);
  assert.equal(tone.audioMix.sunsoftPulse1, 0);
  tone.advanceCpuCycles(1);
  assert.equal(tone.audio.toneOutputs[0], 1, 'tone toggles on after 16 cycles');
  assert.equal(tone.audio.channelOutput(0), 15, 'raw channel gate is on');
  const firstTick = tone.audioMix.sunsoftPulse1;
  assert.ok(firstTick > 0 && firstTick <= 15, 'filtered output is in -15..15');
  assert.ok(firstTick < 15, 'high-pass output ramps rather than jumping');
  tone.advanceCpuCycles(15);
  assert.equal(tone.audio.toneOutputs[0], 1, 'raw tone stays on between 16-cycle ticks');
  assert.equal(tone.audioMix.sunsoftPulse1, firstTick, 'filter only updates on generator ticks');
  tone.advanceCpuCycles(1);
  assert.equal(tone.audio.toneOutputs[0], 0, 'tone toggles off after 32 cycles');
  assert.equal(tone.audio.channelOutput(0), 0);
  assert.ok(tone.audioMix.sunsoftPulse1 < 0, 'AC-coupled high-pass swings negative when the gate turns off');
  assert.ok(Math.abs(tone.audioMix.sunsoftPulse1) <= 15);

  // Period 0 behaves like period 1.
  writeAudio(tone, 0, 0);
  tone.audio.toneCounters[0] = 0;
  tone.audio.toneOutputs[0] = 0;
  tone.advanceCpuCycles(16);
  assert.equal(tone.audio.toneOutputs[0], 1, 'period 0 uses the period-1 cadence');
  assert.equal(tone.audio.channelOutput(0), 15);
  assert.ok(Math.abs(tone.audioMix.sunsoftPulse1) > 0 && Math.abs(tone.audioMix.sunsoftPulse1) <= 15);

  // Period 2 toggles every 32 CPU cycles.
  writeAudio(tone, 0, 2);
  tone.audio.toneCounters[0] = 0;
  tone.audio.toneOutputs[0] = 0;
  tone.advanceCpuCycles(31);
  assert.equal(tone.audio.toneOutputs[0], 0);
  tone.advanceCpuCycles(1);
  assert.equal(tone.audio.toneOutputs[0], 1);
  assert.equal(tone.audio.channelOutput(0), 15);
  assert.ok(Math.abs(tone.audioMix.sunsoftPulse1) > 0 && Math.abs(tone.audioMix.sunsoftPulse1) <= 15);

  // Volume 0 is silent even when the channel gate is open.
  const steady = makeMapper().mapper;
  writeAudio(steady, 7, 0x3e);
  steady.audio.toneOutputs[0] = 1;
  writeAudio(steady, 8, 0x00);
  assert.equal(steady.audio.channelOutput(0), 0, 'raw volume 0 is silent');
  steady.advanceCpuCycles(16 * 40);
  assert.equal(steady.audioMix.sunsoftPulse1, 0, 'filtered volume 0 is completely silent');
  // Constant DC is blocked by the ~20 Hz channel high-pass and the ~12 Hz
  // shared output high-pass; the raw gate stays at 9.
  writeAudio(steady, 7, 0x3f); // all tone and noise off -> constant volume
  writeAudio(steady, 8, 0x09);
  steady.advanceCpuCycles(16);
  assert.equal(steady.audio.channelOutput(0), 9);
  assert.equal(steady.audio.channelDacLevel(0), 19);
  assert.ok(steady.audioMix.sunsoftPulse1 > 0 && steady.audioMix.sunsoftPulse1 < 2);
  steady.advanceCpuCycles(16 * 6000);
  assert.ok(Math.abs(steady.audioMix.sunsoftPulse1) < 0.05, 'constant DC decays through the AC coupling');
  assert.equal(steady.audio.channelOutput(0), 9);
  assert.ok(Math.abs(steady.audioMix.sunsoftPulse2) < 1e-12, 'other channels still have volume 0');
  assert.ok(Math.abs(steady.audioMix.sunsoftPulse3) < 1e-15);

  // Independent raw channel levels are 9/12/5; audioMix splits the signed
  // output across the active channels and exposes the signed sum.
  writeAudio(steady, 9, 0x0c);
  writeAudio(steady, 10, 0x05);
  writeAudio(steady, 7, 0x3f);
  steady.advanceCpuCycles(16 * 40);
  assert.equal(steady.audio.channelOutput(0), 9);
  assert.equal(steady.audio.channelOutput(1), 12);
  assert.equal(steady.audio.channelOutput(2), 5);
  const mix = steady.audioMix;
  assert.ok(mix.sunsoftPulse1 >= -15 && mix.sunsoftPulse1 <= 15);
  assert.ok(mix.sunsoftPulse2 >= -15 && mix.sunsoftPulse2 <= 15);
  assert.ok(mix.sunsoftPulse3 >= -15 && mix.sunsoftPulse3 <= 15);
  assert.ok(mix.sunsoftPulse2 > mix.sunsoftPulse3, 'volume 12 DAC level exceeds volume 5');
  assert.ok(mix.sunsoftMix >= -45 && mix.sunsoftMix <= 45);
  assert.equal(mix.sunsoftMix, mix.sunsoftPulse1 + mix.sunsoftPulse2 + mix.sunsoftPulse3);
  assert.equal(steady.audioLevel, mix.sunsoftMix);
  assert.ok(mix.sunsoftNoise === 0 || mix.sunsoftNoise === 15);
});

test('Round 14 mapper 69: 5B envelope shapes, 17-bit noise LFSR and mixer gating', () => {
  // Channel B uses the envelope with both tone and noise disabled -> constant gate.
  const { mapper } = makeMapper();
  writeAudio(mapper, 7, 0x3f); // all tone/noise disabled
  writeAudio(mapper, 9, 0x10); // channel B envelope enable, fixed volume 0
  writeAudio(mapper, 11, 1); // envelope period low
  writeAudio(mapper, 12, 0); // envelope period high
  writeAudio(mapper, 13, 0x0c); // continue, attack, no alternate, no hold (saw up)
  assert.equal(mapper.audio.envelopeLevel, 0);
  assert.equal(mapper.audio.channelOutput(1), 0);
  assert.equal(mapper.audioMix.sunsoftPulse2, 0);
  mapper.advanceCpuCycles(16);
  assert.equal(mapper.audio.envelopeLevel, 1);
  assert.equal(mapper.audio.channelOutput(1), 0, 'level 1 maps to raw volume 0');
  assert.equal(mapper.audioMix.sunsoftPulse2, 0);
  mapper.advanceCpuCycles(16);
  assert.equal(mapper.audio.envelopeLevel, 2);
  assert.equal(mapper.audio.channelOutput(1), 1, 'level 2 maps to raw volume 1');
  assert.ok(mapper.audioMix.sunsoftPulse2 > 0 && mapper.audioMix.sunsoftPulse2 <= 1, 'filtered envelope rises');
  mapper.advanceCpuCycles(29 * 16);
  assert.equal(mapper.audio.envelopeLevel, 31);
  assert.equal(mapper.audio.channelOutput(1), 15, 'level 31 maps to raw volume 15');
  assert.equal(mapper.audio.channelAmplitude(1), 1);
  assert.ok(Math.abs(mapper.audioMix.sunsoftPulse2) <= 15);
  mapper.advanceCpuCycles(16);
  assert.equal(mapper.audio.envelopeLevel, 0, 'continued saw up restarts at 0');
  assert.equal(mapper.audio.channelOutput(1), 0);

  // Shape $0B (continue + alternate + hold): decay to 0, flip to 31, hold.
  writeAudio(mapper, 13, 0x0b);
  assert.equal(mapper.audio.envelopeLevel, 31);
  mapper.advanceCpuCycles(31 * 16);
  assert.equal(mapper.audio.envelopeLevel, 0);
  assert.equal(mapper.audio.envelopeFinished, false);
  mapper.advanceCpuCycles(16);
  assert.equal(mapper.audio.envelopeLevel, 31, 'alternate+hold flips to top after attack');
  assert.equal(mapper.audio.envelopeFinished, true);
  mapper.advanceCpuCycles(100 * 16);
  assert.equal(mapper.audio.envelopeLevel, 31, 'held envelope stays at 31');
  assert.equal(mapper.audio.channelOutput(1), 15);
  assert.equal(mapper.audio.channelDacLevel(1), 31);
  assert.ok(Math.abs(mapper.audioMix.sunsoftPulse2) <= 15, 'held level reaches audioMix');

  // One-shot shape $04: attack to 31, then drop to 0 and hold.
  writeAudio(mapper, 13, 0x04);
  assert.equal(mapper.audio.envelopeFinished, false);
  mapper.advanceCpuCycles(31 * 16);
  assert.equal(mapper.audio.envelopeLevel, 31);
  mapper.advanceCpuCycles(16);
  assert.equal(mapper.audio.envelopeLevel, 0);
  assert.equal(mapper.audio.envelopeFinished, true);
  mapper.advanceCpuCycles(100 * 16);
  assert.equal(mapper.audio.envelopeLevel, 0);
  assert.equal(mapper.audio.channelOutput(1), 0);
  assert.equal(mapper.audio.channelAmplitude(1), 0);
  assert.ok(Math.abs(mapper.audioMix.sunsoftPulse2) <= 15, 'one-shot envelope release stays in range');

  // Noise generator: channel C noise only, period 1.
  const noise = makeMapper().mapper;
  noise.audio.noiseLfsr = 1;
  writeAudio(noise, 6, 1);
  writeAudio(noise, 7, 0x1f); // C tone disabled, C noise enabled, everything else disabled
  writeAudio(noise, 10, 15);
  let sawRawNoiseOn = 0;
  let cyclesToFirstOn = null;
  let sawFilteredNoise = false;
  for (let i = 0; i < 400; i++) {
    noise.advanceCpuCycles(16);
    const raw = noise.audio.channelOutput(2);
    assert.ok(raw === 0 || raw === 15, 'noise gates channel C between raw 0 and volume 15');
    if (raw === 15) {
      sawRawNoiseOn += 1;
      if (cyclesToFirstOn === null) cyclesToFirstOn = (i + 1) * 16;
    }
    const out = noise.audioMix.sunsoftPulse3;
    assert.ok(out >= -15 && out <= 15);
    if (Math.abs(out) > 1e-9) sawFilteredNoise = true;
    assert.equal(noise.audioMix.sunsoftNoise, noise.audio.noiseOutput ? 15 : 0);
  }
  assert.ok(sawRawNoiseOn > 0);
  assert.ok(sawFilteredNoise, 'noise reaches the filtered audioMix');
  assert.ok(cyclesToFirstOn > 0 && cyclesToFirstOn % 16 === 0);

  // A longer noise period produces the first noise pulse later.
  const slow = makeMapper().mapper;
  slow.audio.noiseLfsr = 1;
  writeAudio(slow, 6, 2);
  writeAudio(slow, 7, 0x1f);
  writeAudio(slow, 10, 15);
  let slowFirstOn = null;
  let slowFiltered = false;
  for (let i = 0; i < 800 && slowFirstOn === null; i++) {
    slow.advanceCpuCycles(16);
    if (slow.audio.channelOutput(2) === 15) slowFirstOn = (i + 1) * 16;
    if (Math.abs(slow.audioMix.sunsoftPulse3) > 1e-9) slowFiltered = true;
  }
  assert.ok(slowFirstOn > cyclesToFirstOn, `period 2 is slower (${slowFirstOn} > ${cyclesToFirstOn})`);
  for (let i = 0; i < 20; i++) {
    slow.advanceCpuCycles(16);
    if (Math.abs(slow.audioMix.sunsoftPulse3) > 1e-9) slowFiltered = true;
  }
  assert.ok(slowFiltered, 'slower noise also reaches audioMix');

  // Both tone and noise enabled for a channel gives logical AND of both gates.
  const both = makeMapper().mapper;
  both.audio.toneOutputs[0] = 1;
  both.audio.noiseOutput = 0;
  writeAudio(both, 0, 2); // keep the raw tone gate stable across the next tick
  writeAudio(both, 6, 0x1f); // slow noise so the held noise bit stays 0 for 20 ticks
  writeAudio(both, 7, 0x00); // tone A and noise A enabled
  writeAudio(both, 8, 15);
  assert.equal(both.audio.channelOutput(0), 0, 'tone on + noise off -> raw 0');
  both.advanceCpuCycles(16 * 20);
  assert.ok(Math.abs(both.audioMix.sunsoftPulse1) < 1e-9);
  both.audio.noiseOutput = 1;
  assert.equal(both.audio.channelOutput(0), 15, 'tone on + noise on -> raw volume');
  both.advanceCpuCycles(16);
  assert.ok(both.audioMix.sunsoftPulse1 > 0 && both.audioMix.sunsoftPulse1 <= 15);
  both.audio.toneOutputs[0] = 0;
  assert.equal(both.audio.channelOutput(0), 0, 'tone off + noise on -> raw 0');
  both.audio.toneOutputs[0] = 1;
  both.audio.noiseOutput = 0;
  writeAudio(both, 7, 0x3b); // tone A on, noise A disabled
  assert.equal(both.audio.channelOutput(0), 15, 'tone only ignores noise');
  writeAudio(both, 7, 0x3e); // tone A on, noise A disabled; tone B/C disabled
  both.audio.toneOutputs[0] = 0;
  assert.equal(both.audio.channelOutput(0), 0, 'tone disabled gate still follows tone');
});

test('Round 14 mapper 69: 512 KiB FME-7 has no 5B audio and keeps 6-bit banking', () => {
  const { mapper } = makeMapper({ prg: patternPrg(64) });
  assert.equal(mapper.prgBanks, 64);
  assert.equal(mapper.audioSupported, false);
  writeAudio(mapper, 0, 3);
  writeAudio(mapper, 1, 0x55);
  writeAudio(mapper, 7, 0x3f);
  writeAudio(mapper, 8, 0x0f);
  mapper.advanceCpuCycles(5000);
  assert.equal(mapper.audio.registerSelect, 0);
  assert.equal(mapper.audio.registers[0], 0);
  assert.equal(mapper.audio.prescaler, 0);
  assert.equal(mapper.audioMix.sunsoftMix, 0);
  assert.equal(mapper.audioLevel, 0);
  assert.deepEqual(mapper.audioMix, {
    sunsoftPulse1: 0,
    sunsoftPulse2: 0,
    sunsoftPulse3: 0,
    sunsoftNoise: 0,
    sunsoftMix: 0,
  });
  // PRG banks 32-63 are reachable through the 6-bit bank registers.
  writeCommand(mapper, 9, 0x20);
  assert.equal(mapper.cpuRead(0x8000), (0x40 + 0x20) & 0xff);
  writeCommand(mapper, 9, 0x3f);
  assert.equal(mapper.cpuRead(0x8000), (0x40 + 0x3f) & 0xff);
  // IRQ still runs on the audio-less FME-7.
  writeCommand(mapper, 13, 0x81);
  mapper.advanceCpuCycles(0x10000);
  assert.equal(mapper.irqPending, true);
  // 128 KiB and 256 KiB boards keep the 5B audio path.
  assert.equal(makeMapper({ prg: patternPrg(16) }).mapper.audioSupported, true);
  assert.equal(makeMapper({ prg: patternPrg(32) }).mapper.audioSupported, true);
  assert.equal(makeMapper({ prg: patternPrg(64) }).mapper.audioSupported, false);
});

test('Round 14 mapper 69: deterministic 5B audio save/load and full mapper state', () => {
  const { mapper } = makeMapper();
  writeCommand(mapper, 9, 3);
  writeAudio(mapper, 0, 3);
  writeAudio(mapper, 1, 0);
  writeAudio(mapper, 2, 5);
  writeAudio(mapper, 3, 0);
  writeAudio(mapper, 6, 2);
  writeAudio(mapper, 7, 0x2a); // tone A/C and noise A/C mixed
  writeAudio(mapper, 8, 0x0d);
  writeAudio(mapper, 9, 0x1a); // envelope enabled on B? bit4 set => 0x10 + 0x0a
  writeAudio(mapper, 10, 0x07);
  writeAudio(mapper, 11, 0x34);
  writeAudio(mapper, 12, 0x12);
  writeAudio(mapper, 13, 0x0a);
  mapper.advanceCpuCycles(1234);
  const mixBefore = mapper.audioMix;
  assert.ok(mixBefore.sunsoftPulse1 >= -15 && mixBefore.sunsoftPulse1 <= 15);
  assert.ok(mixBefore.sunsoftPulse2 >= -15 && mixBefore.sunsoftPulse2 <= 15);
  assert.ok(mixBefore.sunsoftPulse3 >= -15 && mixBefore.sunsoftPulse3 <= 15);
  assert.equal(mixBefore.sunsoftMix, mixBefore.sunsoftPulse1 + mixBefore.sunsoftPulse2 + mixBefore.sunsoftPulse3);
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  const restored = makeMapper().mapper;
  restored.loadState(state);
  assert.deepEqual(restored.audio.saveState(), mapper.audio.saveState());
  assert.deepEqual(restored.audioMix, mapper.audioMix);
  for (let i = 0; i < 8; i++) mapper.advanceCpuCycles(97);
  for (let i = 0; i < 8; i++) restored.advanceCpuCycles(97);
  assert.deepEqual(restored.audioMix, mapper.audioMix, 'continued audio stays deterministic');
  assert.deepEqual(restored.audio.saveState(), mapper.audio.saveState());
  assert.equal(restored.cpuRead(0x8000), 0x43);
});
