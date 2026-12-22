import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import {
  Mapper69,
  Sunsoft5bAudio,
  SUNSOFT5B_FILTER_CUTOFF_HZ,
  SUNSOFT5B_FILTER_ALPHA,
  SUNSOFT5B_FILTER_FLOOR,
  SUNSOFT5B_COMPRESSOR_THRESHOLD,
  SUNSOFT5B_COMPRESSOR_RATIO,
  SUNSOFT5B_COMPRESSOR_RELEASE_SECONDS,
  SUNSOFT5B_COMPRESSOR_RELEASE_ALPHA,
} from '../../systems/nes/Mapper69.js';
import { makeInesRom } from '../helpers/fixtures.js';

function patternPrg(banks = 16) {
  const prg = new Uint8Array(banks * 8192);
  for (let bank = 0; bank < banks; bank++) {
    const base = bank * 8192;
    prg.fill((0x40 + bank) & 0xff, base, base + 8192);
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

function makeMapper() {
  const rom = makeInesRom({ mapper: 69, prg: patternPrg(), chr: markerChr() });
  const cartridge = new NesCartridge(parseInes(rom));
  return new Mapper69(cartridge);
}

function writeAudio(mapper, register, value) {
  mapper.cpuWrite(0xc000, register & 0x0f);
  mapper.cpuWrite(0xe000, value);
}

function closeTo(actual, expected, epsilon = 1e-6, message = '') {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${message} expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)})`,
  );
}

test('Round 15 FME-7: 5B low-pass filter step response and tick timing', () => {
  assert.equal(SUNSOFT5B_FILTER_CUTOFF_HZ, 12000);
  assert.ok(SUNSOFT5B_FILTER_ALPHA > 0 && SUNSOFT5B_FILTER_ALPHA < 1);
  assert.ok(SUNSOFT5B_FILTER_FLOOR > 0);

  const mapper = makeMapper();
  const audio = mapper.audio;
  assert.ok(audio instanceof Sunsoft5bAudio);
  assert.deepEqual(audio.filterState, [0, 0, 0]);
  assert.equal(audio.compressorGain, 1);

  // Constant raw level 9 below the compressor threshold.
  writeAudio(mapper, 7, 0x3f); // all tone/noise disabled -> constant volume
  writeAudio(mapper, 8, 9);
  assert.equal(audio.channelOutput(0), 9);
  assert.equal(mapper.audioMix.sunsoftPulse1, 0, 'filter starts at zero');
  mapper.advanceCpuCycles(15);
  assert.equal(mapper.audioMix.sunsoftPulse1, 0, 'no filter tick before 16 CPU cycles');
  mapper.advanceCpuCycles(1);
  const firstStep = 9 * SUNSOFT5B_FILTER_ALPHA;
  closeTo(mapper.audioMix.sunsoftPulse1, firstStep, 1e-12, 'first filter tick');
  assert.ok(mapper.audioMix.sunsoftPulse1 > 0 && mapper.audioMix.sunsoftPulse1 < 9);
  mapper.advanceCpuCycles(16);
  const secondStep = firstStep + (9 - firstStep) * SUNSOFT5B_FILTER_ALPHA;
  closeTo(mapper.audioMix.sunsoftPulse1, secondStep, 1e-12, 'second filter tick');
  assert.ok(mapper.audioMix.sunsoftPulse2 === 0 && mapper.audioMix.sunsoftPulse3 === 0);
  assert.equal(mapper.audioLevel, mapper.audioMix.sunsoftPulse1);

  mapper.advanceCpuCycles(16 * 40);
  closeTo(mapper.audioMix.sunsoftPulse1, 9, 1e-6, 'filter settles to below-threshold level');
  assert.equal(audio.channelOutput(0), 9);

  // Removing the input decays the filter and snaps to exact silence below the floor.
  writeAudio(mapper, 8, 0);
  mapper.advanceCpuCycles(16 * 40);
  assert.equal(mapper.audioMix.sunsoftPulse1, 0);
  assert.equal(audio.filterState[0], 0);
});

test('Round 15 FME-7: 5B compressor threshold, ratio, common gain and release', () => {
  assert.equal(SUNSOFT5B_COMPRESSOR_THRESHOLD, 14);
  assert.equal(SUNSOFT5B_COMPRESSOR_RATIO, 2.7);
  assert.equal(SUNSOFT5B_COMPRESSOR_RELEASE_SECONDS, 0.03);
  assert.ok(SUNSOFT5B_COMPRESSOR_RELEASE_ALPHA > 0 && SUNSOFT5B_COMPRESSOR_RELEASE_ALPHA < 0.001);

  // A single channel at volume 14 is below/at threshold: no compression.
  const below = makeMapper();
  writeAudio(below, 7, 0x3f);
  writeAudio(below, 8, 14);
  below.advanceCpuCycles(16 * 40);
  closeTo(below.audioMix.sunsoftPulse1, 14, 1e-6, 'volume 14 stays linear');
  assert.equal(below.audio.compressorGain, 1);

  // A single channel at volume 15 is slightly compressed (measured last step).
  const single = makeMapper();
  writeAudio(single, 7, 0x3f);
  writeAudio(single, 8, 15);
  single.advanceCpuCycles(16 * 40);
  const singleExpected = 14 + (15 - 14) / 2.7;
  closeTo(single.audioMix.sunsoftPulse1, singleExpected, 1e-6, 'single channel volume 15');
  assert.ok(single.audioMix.sunsoftPulse1 < 15);
  assert.ok(single.audio.compressorGain < 1);

  // Three full channels: sum 45 is compressed with 2.7:1 ratio above 14 and
  // one common gain preserves the channel ratios.
  const loud = makeMapper();
  writeAudio(loud, 7, 0x3f);
  writeAudio(loud, 8, 15);
  writeAudio(loud, 9, 15);
  writeAudio(loud, 10, 15);
  loud.advanceCpuCycles(16 * 40);
  const expectedSum = 14 + (45 - 14) / 2.7;
  const expectedChannel = 15 * (expectedSum / 45);
  closeTo(loud.audioMix.sunsoftPulse1, expectedChannel, 1e-6, 'channel A compressed');
  closeTo(loud.audioMix.sunsoftPulse2, expectedChannel, 1e-6, 'channel B compressed');
  closeTo(loud.audioMix.sunsoftPulse3, expectedChannel, 1e-6, 'channel C compressed');
  closeTo(loud.audioLevel, expectedSum, 1e-6, 'compressed sum');
  assert.ok(loud.audioMix.sunsoftPulse1 < 15);
  assert.ok(loud.audioLevel < 45);
  assert.ok(loud.audio.compressorGain < 1);
  assert.ok(loud.audioMix.sunsoftNoise === 0 || loud.audioMix.sunsoftNoise === 15);
  assert.equal(loud.audioMix.sunsoftNoise, loud.audio.noiseOutput ? 15 : 0);

  // Release: after dropping from three loud channels to one quiet channel,
  // the common gain recovers slowly (~30 ms time constant).
  const compressedGain = loud.audio.compressorGain;
  writeAudio(loud, 8, 9);
  writeAudio(loud, 9, 0);
  writeAudio(loud, 10, 0);
  loud.advanceCpuCycles(16 * 40); // let the filter settle while gain is still low
  const early = loud.audioMix.sunsoftPulse1;
  assert.equal(loud.audio.channelOutput(0), 9);
  assert.ok(loud.audio.compressorGain > compressedGain, 'release starts increasing gain');
  assert.ok(early > 0 && early < 7, `early release output is still attenuated (${early})`);

  loud.advanceCpuCycles(16 * 3354); // about one 30 ms release time constant
  const mid = loud.audioMix.sunsoftPulse1;
  const midGain = loud.audio.compressorGain;
  assert.ok(mid > early && mid < 9, 'gain recovers without overshoot');
  const releaseRatio = (midGain - compressedGain) / (1 - compressedGain);
  assert.ok(releaseRatio > 0.55 && releaseRatio < 0.75, `one time constant reaches ~63% (${releaseRatio})`);

  loud.advanceCpuCycles(16 * 25000);
  const late = loud.audioMix.sunsoftPulse1;
  assert.ok(late > mid && late <= 9);
  closeTo(late, 9, 0.01, 'gain returns to unity after long silence/loud recovery');

  // Save/load preserves the complete amplifier state, including filter and gain.
  const state = JSON.parse(JSON.stringify(loud.saveState()));
  assert.ok(Array.isArray(state.audio.filterState));
  assert.equal(state.audio.filterState.length, 3);
  assert.ok(Number.isFinite(state.audio.compressorGain));
  const restored = makeMapper();
  restored.loadState(state);
  assert.deepEqual(restored.audioMix, loud.audioMix);
  assert.deepEqual(restored.audio.saveState(), loud.audio.saveState());
  for (let i = 0; i < 10; i++) loud.advanceCpuCycles(16 * 37);
  for (let i = 0; i < 10; i++) restored.advanceCpuCycles(16 * 37);
  assert.deepEqual(restored.audioMix, loud.audioMix);
  assert.deepEqual(restored.audio.saveState(), loud.audio.saveState());

  // Legacy states without amplifier fields load with zero filter state and gain 1.
  const legacyState = JSON.parse(JSON.stringify(loud.saveState()));
  delete legacyState.audio.filterState;
  delete legacyState.audio.compressorGain;
  const legacy = makeMapper();
  legacy.loadState(legacyState);
  assert.deepEqual(legacy.audio.filterState, [0, 0, 0]);
  assert.equal(legacy.audio.compressorGain, 1);
});

test('Round 15 FME-7: 5B I/O ports $0E/$0F, direction bits and readback', () => {
  const mapper = makeMapper();
  const audio = mapper.audio;

  // Reset: all registers 0, ports are inputs with unconnected pull-ups -> 0xFF.
  assert.equal(audio.registers[7], 0);
  assert.equal(audio.registers[14], 0);
  assert.equal(audio.registers[15], 0);
  assert.deepEqual(audio.portInputs, [0xff, 0xff]);
  assert.equal(audio.portIsOutput(0), false);
  assert.equal(audio.portIsOutput(1), false);
  assert.equal(audio.readPort(0), 0xff);
  assert.equal(audio.readPort(1), 0xff);
  assert.equal(audio.readRegister(14), 0xff);
  assert.equal(audio.readRegister(15), 0xff);

  // Port A write (register $0E) stores the output latch, but as an input the
  // readback returns the pin state (pull-up 0xFF or externally driven value).
  writeAudio(mapper, 14, 0x5a);
  assert.equal(audio.registers[14], 0x5a, 'port A output latch stores the byte');
  assert.equal(audio.readPort(0), 0xff, 'input port ignores output latch');
  assert.equal(audio.readRegister(14), 0xff);
  audio.setPortInput(0, 0x0f);
  assert.equal(audio.readPort(0), 0x0f, 'input port reads external pin byte');
  assert.equal(audio.readRegister(14), 0x0f);

  // $07 bit 6 switches port A to output: readback now returns the latch.
  writeAudio(mapper, 7, 0x40);
  assert.equal(audio.registers[7], 0x40);
  assert.equal(audio.portIsOutput(0), true);
  assert.equal(audio.portIsOutput(1), false);
  assert.equal(audio.readPort(0), 0x5a);
  assert.equal(audio.readRegister(14), 0x5a);
  assert.equal(audio.readPort(1), 0xff, 'port B remains an input');

  // Port B write/readback and direction bit 7.
  writeAudio(mapper, 15, 0x3c);
  assert.equal(audio.registers[15], 0x3c);
  assert.equal(audio.readPort(1), 0xff);
  audio.setPortInput(1, 0xa5);
  assert.equal(audio.readPort(1), 0xa5);
  audio.setPortInputs(0x12, 0x34);
  assert.equal(audio.readPort(0), 0x5a, 'port A output ignores its input pins');
  assert.equal(audio.readPort(1), 0x34);
  writeAudio(mapper, 7, 0x80); // port A input, port B output
  assert.equal(audio.readPort(0), 0x12);
  assert.equal(audio.readPort(1), 0x3c);
  writeAudio(mapper, 7, 0xc0); // both outputs
  assert.equal(audio.readPort(0), 0x5a);
  assert.equal(audio.readPort(1), 0x3c);
  writeAudio(mapper, 7, 0x00); // both inputs
  assert.equal(audio.readPort(0), 0x12);
  assert.equal(audio.readPort(1), 0x34);

  // Upper-nibble write gating on $C000 blocks data writes to ports too.
  writeAudio(mapper, 7, 0x40);
  mapper.cpuWrite(0xc000, 0x1e); // select reg $0E but disable $E000 writes
  mapper.cpuWrite(0xe000, 0x99);
  assert.equal(audio.registers[14], 0x5a, 'gated port A write ignored');
  mapper.cpuWrite(0xc000, 0x0e);
  mapper.cpuWrite(0xe000, 0x99);
  assert.equal(audio.registers[14], 0x99);
  mapper.cpuWrite(0xc000, 0x1f); // select reg $0F, writes disabled
  mapper.cpuWrite(0xe000, 0x77);
  assert.equal(audio.registers[15], 0x3c, 'gated port B write ignored');

  // Direction bits 6/7 do not disturb the 6-bit audio mixer.
  writeAudio(mapper, 7, 0xff); // all tone/noise disabled, both ports output
  writeAudio(mapper, 8, 9);
  assert.equal(audio.channelOutput(0), 9);
  assert.equal(audio.registers[7], 0xff);

  // CPU reads of $C000/$E000 stay write-only audio; they still return PRG ROM.
  assert.equal(mapper.cpuRead(0xe000), 0x4f, '$E000 reads fixed last PRG bank');
  assert.equal(mapper.cpuRead(0xc000), 0x40, '$C000 reads PRG bank 0 after reset');
  mapper.cpuWrite(0x8000, 11);
  mapper.cpuWrite(0xa000, 2);
  assert.equal(mapper.cpuRead(0xc000), 0x42, 'audio writes do not alter mapper banking');

  // Save/load keeps port latches, direction bits and input pin state.
  audio.setPortInputs(0x12, 0x34);
  writeAudio(mapper, 7, 0x40); // A output (latch 0x99), B input (pins 0x34)
  writeAudio(mapper, 15, 0x77);
  const state = JSON.parse(JSON.stringify(mapper.saveState()));
  assert.equal(state.audio.registers[14], 0x99);
  assert.equal(state.audio.registers[15], 0x77);
  assert.deepEqual(state.audio.portInputs, [0x12, 0x34]);
  const restored = makeMapper();
  restored.loadState(state);
  assert.equal(restored.audio.readPort(0), 0x99);
  assert.equal(restored.audio.readPort(1), 0x34);
  restored.cpuWrite(0x8000, 11);
  restored.cpuWrite(0xa000, 2);
  assert.equal(restored.cpuRead(0xc000), 0x42);
  // Port B becomes an output after restore and exposes its saved output latch.
  restored.cpuWrite(0xc000, 7);
  restored.cpuWrite(0xe000, 0x80);
  assert.equal(restored.audio.readPort(1), 0x77);
  const expected = JSON.parse(JSON.stringify(state.audio));
  expected.registers[7] = 0x80;
  expected.registerSelect = 7;
  assert.deepEqual(restored.audio.saveState(), expected);
});
