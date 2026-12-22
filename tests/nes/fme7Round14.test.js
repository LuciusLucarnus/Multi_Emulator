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
  assert.equal(audio.registers[7], 0x3f, 'mixer is 6 bits');
  writeAudio(mapper, 8, 0xff);
  assert.equal(audio.registers[8], 0x1f, 'volume/enable register is 5 bits');
  writeAudio(mapper, 13, 0xff);
  assert.equal(audio.registers[13], 0x0f, 'shape register is 4 bits');

  // Reset registers for tone A: period 1 -> toggles every 16 CPU cycles.
  const tone = makeMapper().mapper;
  writeAudio(tone, 7, 0x3e); // tone A enabled, all other tone/noise disabled
  writeAudio(tone, 0, 1);
  writeAudio(tone, 1, 0);
  writeAudio(tone, 8, 15);
  assert.equal(tone.audioMix.sunsoftPulse1, 0);
  tone.advanceCpuCycles(15);
  assert.equal(tone.audioMix.sunsoftPulse1, 0);
  tone.advanceCpuCycles(1);
  assert.equal(tone.audioMix.sunsoftPulse1, 15, 'tone toggles on after 16 cycles');
  tone.advanceCpuCycles(15);
  assert.equal(tone.audioMix.sunsoftPulse1, 15);
  tone.advanceCpuCycles(1);
  assert.equal(tone.audioMix.sunsoftPulse1, 0, 'tone toggles off after 32 cycles');
  assert.equal(tone.audioLevel, 0);

  // Period 0 behaves like period 1.
  writeAudio(tone, 0, 0);
  tone.audio.toneCounters[0] = 0;
  tone.audio.toneOutputs[0] = 0;
  tone.advanceCpuCycles(16);
  assert.equal(tone.audio.toneOutputs[0], 1, 'period 0 uses the period-1 cadence');
  assert.equal(tone.audioMix.sunsoftPulse1, 15);

  // Period 2 toggles every 32 CPU cycles.
  writeAudio(tone, 0, 2);
  tone.audio.toneCounters[0] = 0;
  tone.audio.toneOutputs[0] = 0;
  tone.advanceCpuCycles(31);
  assert.equal(tone.audio.toneOutputs[0], 0);
  tone.advanceCpuCycles(1);
  assert.equal(tone.audio.toneOutputs[0], 1);
  assert.equal(tone.audioMix.sunsoftPulse1, 15);

  // Volume 0 is silent even when the channel gate is open; fixed volume with
  // both tone and noise disabled outputs a constant level.
  writeAudio(tone, 0, 1);
  tone.audio.toneOutputs[0] = 1;
  writeAudio(tone, 8, 0x00);
  assert.equal(tone.audioMix.sunsoftPulse1, 0, 'volume 0 is completely silent');
  writeAudio(tone, 7, 0x3f); // all tone and noise off -> constant volume
  writeAudio(tone, 8, 0x09);
  tone.advanceCpuCycles(500);
  assert.equal(tone.audioMix.sunsoftPulse1, 9, 'both disabled outputs constant volume');
  assert.equal(tone.audioMix.sunsoftPulse2, 0, 'other channels still have volume 0');
  assert.equal(tone.audioMix.sunsoftPulse3, 0);

  // Independent channel outputs and fields.
  writeAudio(tone, 9, 0x0c);
  writeAudio(tone, 10, 0x05);
  writeAudio(tone, 7, 0x3f);
  const mix = tone.audioMix;
  assert.equal(mix.sunsoftPulse1, 9);
  assert.equal(mix.sunsoftPulse2, 12);
  assert.equal(mix.sunsoftPulse3, 5);
  assert.equal(tone.audioLevel, 26);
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
  assert.equal(mapper.audioMix.sunsoftPulse2, 0);
  mapper.advanceCpuCycles(16);
  assert.equal(mapper.audio.envelopeLevel, 1);
  assert.equal(mapper.audioMix.sunsoftPulse2, 0, 'level 1 maps to volume 0');
  mapper.advanceCpuCycles(16);
  assert.equal(mapper.audio.envelopeLevel, 2);
  assert.equal(mapper.audioMix.sunsoftPulse2, 1, 'level 2 maps to volume 1');
  mapper.advanceCpuCycles(29 * 16);
  assert.equal(mapper.audio.envelopeLevel, 31);
  assert.equal(mapper.audioMix.sunsoftPulse2, 15, 'level 31 maps to volume 15');
  mapper.advanceCpuCycles(16);
  assert.equal(mapper.audio.envelopeLevel, 0, 'continued saw up restarts at 0');
  assert.equal(mapper.audioMix.sunsoftPulse2, 0);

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
  assert.equal(mapper.audioMix.sunsoftPulse2, 15);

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

  // Noise generator: channel C noise only, period 1.
  const noise = makeMapper().mapper;
  noise.audio.noiseLfsr = 1;
  writeAudio(noise, 6, 1);
  writeAudio(noise, 7, 0x1f); // C tone disabled, C noise enabled, everything else disabled
  writeAudio(noise, 10, 15);
  const outputs = new Set();
  let sawNoiseOn = 0;
  let cyclesToFirstOn = null;
  for (let i = 0; i < 400; i++) {
    noise.advanceCpuCycles(16);
    const out = noise.audioMix.sunsoftPulse3;
    outputs.add(out);
    if (out === 15) sawNoiseOn += 1;
    if (out === 15 && cyclesToFirstOn === null) cyclesToFirstOn = (i + 1) * 16;
    assert.equal(noise.audioMix.sunsoftNoise, noise.audio.noiseOutput ? 15 : 0);
  }
  assert.deepEqual([...outputs].sort((a, b) => a - b), [0, 15], 'noise gates channel C between 0 and volume');
  assert.ok(sawNoiseOn > 0);
  assert.ok(cyclesToFirstOn > 0 && cyclesToFirstOn % 16 === 0);

  // A longer noise period produces the first noise pulse later.
  const slow = makeMapper().mapper;
  slow.audio.noiseLfsr = 1;
  writeAudio(slow, 6, 2);
  writeAudio(slow, 7, 0x1f);
  writeAudio(slow, 10, 15);
  let slowFirstOn = null;
  for (let i = 0; i < 400 && slowFirstOn === null; i++) {
    slow.advanceCpuCycles(16);
    if (slow.audioMix.sunsoftPulse3 === 15) slowFirstOn = (i + 1) * 16;
  }
  assert.ok(slowFirstOn > cyclesToFirstOn, `period 2 is slower (${slowFirstOn} > ${cyclesToFirstOn})`);

  // Both tone and noise enabled for a channel gives logical AND of both gates.
  const both = makeMapper().mapper;
  both.audio.toneOutputs[0] = 1;
  both.audio.noiseOutput = 0;
  writeAudio(both, 7, 0x00); // tone A and noise A enabled
  writeAudio(both, 8, 15);
  assert.equal(both.audioMix.sunsoftPulse1, 0, 'tone on + noise off -> 0');
  both.audio.noiseOutput = 1;
  assert.equal(both.audioMix.sunsoftPulse1, 15, 'tone on + noise on -> volume');
  both.audio.toneOutputs[0] = 0;
  assert.equal(both.audioMix.sunsoftPulse1, 0, 'tone off + noise on -> 0');
  both.audio.toneOutputs[0] = 1;
  both.audio.noiseOutput = 0;
  writeAudio(both, 7, 0x3b); // tone A on, noise A disabled
  assert.equal(both.audioMix.sunsoftPulse1, 15, 'tone only ignores noise');
  writeAudio(both, 7, 0x3e); // tone A on, noise A disabled; tone B/C disabled
  both.audio.toneOutputs[0] = 0;
  assert.equal(both.audioMix.sunsoftPulse1, 0, 'tone disabled gate still follows tone');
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
  assert.ok(mixBefore.sunsoftPulse1 >= 0 && mixBefore.sunsoftPulse1 <= 15);
  assert.ok(mixBefore.sunsoftPulse2 >= 0 && mixBefore.sunsoftPulse2 <= 15);
  assert.ok(mixBefore.sunsoftPulse3 >= 0 && mixBefore.sunsoftPulse3 <= 15);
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
