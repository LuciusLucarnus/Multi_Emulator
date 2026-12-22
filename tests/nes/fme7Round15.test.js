import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import {
  Mapper69,
  Sunsoft5bAudio,
  SUNSOFT5B_DAC_LEVELS,
  SUNSOFT5B_DAC_STEPS,
  SUNSOFT5B_DAC_STEP_DB,
  SUNSOFT5B_HIGHPASS_HZ,
  SUNSOFT5B_OUTPUT_HIGHPASS_HZ,
  SUNSOFT5B_HIGHPASS_ALPHA,
  SUNSOFT5B_OUTPUT_HIGHPASS_ALPHA,
  SUNSOFT5B_AMPLIFIER_THRESHOLD,
  SUNSOFT5B_AMPLIFIER_RATIO,
  SUNSOFT5B_OUTPUT_SCALE,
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

test('Round 15 FME-7: 5B logarithmic DAC, AC-coupling high-passes and tick timing', () => {
  assert.equal(SUNSOFT5B_DAC_STEPS, 32);
  assert.equal(SUNSOFT5B_DAC_STEP_DB, 1.5);
  assert.equal(SUNSOFT5B_DAC_LEVELS.length, 32);
  assert.equal(SUNSOFT5B_DAC_LEVELS[0], 0);
  assert.equal(SUNSOFT5B_DAC_LEVELS[1], 0, 'DAC levels 0 and 1 are muted');
  assert.ok(SUNSOFT5B_DAC_LEVELS[2] > 0);
  assert.equal(SUNSOFT5B_DAC_LEVELS[31], 1);
  closeTo(
    SUNSOFT5B_DAC_LEVELS[30] / SUNSOFT5B_DAC_LEVELS[31],
    10 ** (-1.5 / 20),
    1e-12,
    '1.5 dB per DAC step',
  );
  assert.equal(SUNSOFT5B_HIGHPASS_HZ, 20);
  assert.equal(SUNSOFT5B_OUTPUT_HIGHPASS_HZ, 12);
  assert.ok(SUNSOFT5B_HIGHPASS_ALPHA > 0 && SUNSOFT5B_HIGHPASS_ALPHA < 1);
  assert.ok(
    SUNSOFT5B_OUTPUT_HIGHPASS_ALPHA > SUNSOFT5B_HIGHPASS_ALPHA &&
    SUNSOFT5B_OUTPUT_HIGHPASS_ALPHA < 1,
    'lower 12 Hz cutoff gives a larger discrete high-pass coefficient',
  );
  assert.equal(SUNSOFT5B_OUTPUT_SCALE, 15);

  const mapper = makeMapper();
  const audio = mapper.audio;
  assert.ok(audio instanceof Sunsoft5bAudio);
  assert.deepEqual(audio.channelHighPassInput, [0, 0, 0]);
  assert.deepEqual(audio.channelHighPassOutput, [0, 0, 0]);
  assert.equal(audio.outputHighPassInput, 0);
  assert.equal(audio.outputHighPassOutput, 0);
  assert.deepEqual(audio.channelMix, [0, 0, 0]);
  assert.equal(audio.mixTotal, 0);
  assert.deepEqual(mapper.audioMix, {
    sunsoftPulse1: 0,
    sunsoftPulse2: 0,
    sunsoftPulse3: 0,
    sunsoftNoise: 0,
    sunsoftMix: 0,
  });

  // Volume mapping: v > 0 selects DAC level 2v+1; 0 is muted.
  writeAudio(mapper, 7, 0x3f); // all tone/noise disabled -> gate always open
  assert.equal(audio.channelDacLevel(0), 0);
  assert.equal(audio.channelAmplitude(0), 0);
  for (let volume = 1; volume <= 15; volume++) {
    writeAudio(mapper, 8, volume);
    assert.equal(audio.channelDacLevel(0), 2 * volume + 1, `volume ${volume} DAC level`);
    closeTo(audio.channelAmplitude(0), SUNSOFT5B_DAC_LEVELS[2 * volume + 1], 1e-15, `volume ${volume} amplitude`);
  }
  writeAudio(mapper, 8, 0x10 | 0x1f);
  assert.equal(audio.channelDacLevel(0), 31, 'envelope mode uses its raw 5-bit level');
  writeAudio(mapper, 8, 0);

  // Constant raw level 15: no tick before 16 CPU cycles, then the per-channel
  // 20 Hz high-pass and the shared 12 Hz output high-pass act in order.
  writeAudio(mapper, 7, 0x3f); // all tone/noise disabled -> constant gate
  writeAudio(mapper, 8, 15);
  assert.equal(audio.channelOutput(0), 15);
  assert.equal(mapper.audioMix.sunsoftPulse1, 0);
  const shape = (value) => {
    const magnitude = Math.abs(value);
    if (magnitude <= SUNSOFT5B_AMPLIFIER_THRESHOLD) return value;
    return value * (1 + (magnitude - SUNSOFT5B_AMPLIFIER_THRESHOLD) /
      SUNSOFT5B_AMPLIFIER_THRESHOLD) ** (1 / SUNSOFT5B_AMPLIFIER_RATIO - 1);
  };
  mapper.advanceCpuCycles(15);
  assert.equal(mapper.audioMix.sunsoftPulse1, 0, 'no analog update before 16 CPU cycles');
  mapper.advanceCpuCycles(1);
  const firstHighPass = SUNSOFT5B_HIGHPASS_ALPHA;
  const firstShaped = shape(firstHighPass);
  assert.ok(firstShaped < firstHighPass, 'volume 15 first step crosses the soft-knee threshold');
  const firstOutput = SUNSOFT5B_OUTPUT_HIGHPASS_ALPHA * firstShaped;
  const firstExpected = firstOutput * SUNSOFT5B_OUTPUT_SCALE;
  closeTo(mapper.audioMix.sunsoftPulse1, firstExpected, 1e-12, 'first tick output');
  assert.ok(mapper.audioMix.sunsoftPulse1 > 0 && mapper.audioMix.sunsoftPulse1 <= 15);
  assert.equal(mapper.audioMix.sunsoftMix, mapper.audioMix.sunsoftPulse1);
  assert.equal(mapper.audioLevel, mapper.audioMix.sunsoftMix);

  mapper.advanceCpuCycles(15);
  assert.equal(mapper.audioMix.sunsoftPulse1, firstExpected, 'analog path updates only on 16-cycle ticks');
  mapper.advanceCpuCycles(1);
  const secondHighPass = SUNSOFT5B_HIGHPASS_ALPHA * (firstHighPass + 1 - 1);
  const secondShaped = shape(secondHighPass);
  const secondOutput = SUNSOFT5B_OUTPUT_HIGHPASS_ALPHA *
    (firstOutput + secondShaped - firstShaped);
  closeTo(mapper.audioMix.sunsoftPulse1, secondOutput * SUNSOFT5B_OUTPUT_SCALE, 1e-12, 'second tick output');
  assert.ok(mapper.audioMix.sunsoftPulse1 < firstExpected, 'AC coupling starts decaying the DC step');

  // A long constant level is blocked by the high-pass (both stages).
  mapper.advanceCpuCycles(16 * 15000);
  assert.ok(Math.abs(mapper.audioMix.sunsoftPulse1) < 0.05, 'constant DC decays to near silence');
  assert.equal(audio.channelOutput(0), 15, 'raw gate remains on');

  // Removing the gate produces a negative high-pass swing and decays again.
  writeAudio(mapper, 8, 0);
  const beforeOff = audio.outputHighPassInput;
  const outputBeforeOff = audio.outputHighPassOutput;
  const channelBeforeOff = audio.channelHighPassOutput[0];
  mapper.advanceCpuCycles(16);
  const offHighPass = SUNSOFT5B_HIGHPASS_ALPHA *
    (channelBeforeOff + 0 - 1);
  assert.ok(offHighPass < 0);
  const offShaped = shape(offHighPass);
  const offOutput = SUNSOFT5B_OUTPUT_HIGHPASS_ALPHA *
    (outputBeforeOff + offShaped - beforeOff);
  closeTo(mapper.audioMix.sunsoftPulse1, offOutput * SUNSOFT5B_OUTPUT_SCALE, 1e-12, 'negative swing');
  assert.ok(mapper.audioMix.sunsoftPulse1 < 0);
  mapper.advanceCpuCycles(16 * 15000);
  assert.ok(Math.abs(mapper.audioMix.sunsoftPulse1) < 0.05);
});

test('Round 15 FME-7: 5B static soft-knee (threshold, 2.7:1, no release memory)', () => {
  assert.equal(SUNSOFT5B_AMPLIFIER_RATIO, 2.7);
  const volume12 = 10 ** (-9 / 20); // DAC level 25 = 2*12+1
  closeTo(SUNSOFT5B_AMPLIFIER_THRESHOLD, 2.24 * volume12, 1e-12, 'threshold = 2.24 * volume-12 DAC amplitude');
  assert.ok(SUNSOFT5B_AMPLIFIER_THRESHOLD > 0.79 && SUNSOFT5B_AMPLIFIER_THRESHOLD < 0.8);
  closeTo(SUNSOFT5B_DAC_LEVELS[25], volume12, 1e-15, 'volume 12 DAC level');

  // Below threshold: shaped equals the linearly summed high-passed channels.
  const quiet = makeMapper();
  writeAudio(quiet, 7, 0x3f);
  writeAudio(quiet, 8, 9);
  quiet.advanceCpuCycles(16 * 500);
  const quietSum = quiet.audio.channelHighPassOutput[0] +
    quiet.audio.channelHighPassOutput[1] +
    quiet.audio.channelHighPassOutput[2];
  assert.ok(Math.abs(quietSum) > 0 && Math.abs(quietSum) < SUNSOFT5B_AMPLIFIER_THRESHOLD);
  closeTo(quiet.audio.outputHighPassInput, quietSum, 1e-15, 'no shaping below threshold');

  // Three full channels cross the threshold on the first tick after the
  // step; the static curve is applied to the instantaneous sum.
  const loud = makeMapper();
  writeAudio(loud, 7, 0x3f);
  writeAudio(loud, 8, 15);
  writeAudio(loud, 9, 15);
  writeAudio(loud, 10, 15);
  loud.advanceCpuCycles(16);
  const filteredSum = loud.audio.channelHighPassOutput[0] +
    loud.audio.channelHighPassOutput[1] +
    loud.audio.channelHighPassOutput[2];
  assert.ok(filteredSum > SUNSOFT5B_AMPLIFIER_THRESHOLD, `HP sum ${filteredSum} above threshold`);
  const expectedGain = (1 + (filteredSum - SUNSOFT5B_AMPLIFIER_THRESHOLD) /
    SUNSOFT5B_AMPLIFIER_THRESHOLD) ** (1 / SUNSOFT5B_AMPLIFIER_RATIO - 1);
  const expectedShaped = filteredSum * expectedGain;
  assert.ok(expectedGain < 1 && expectedGain > 0.4);
  closeTo(loud.audio.outputHighPassInput, expectedShaped, 1e-12, 'soft-knee shaped sum');
  assert.ok(Math.abs(loud.audio.outputHighPassInput) < Math.abs(filteredSum));
  assert.ok(loud.audioMix.sunsoftPulse1 >= -15 && loud.audioMix.sunsoftPulse1 <= 15);
  assert.ok(loud.audioMix.sunsoftPulse2 >= -15 && loud.audioMix.sunsoftPulse2 <= 15);
  assert.ok(loud.audioMix.sunsoftPulse3 >= -15 && loud.audioMix.sunsoftPulse3 <= 15);
  assert.equal(
    loud.audioMix.sunsoftMix,
    loud.audioMix.sunsoftPulse1 + loud.audioMix.sunsoftPulse2 + loud.audioMix.sunsoftPulse3,
  );
  assert.equal(loud.audioLevel, loud.audioMix.sunsoftMix);
  assert.ok(loud.audioMix.sunsoftNoise === 0 || loud.audioMix.sunsoftNoise === 15);
  assert.equal(loud.audioMix.sunsoftNoise, loud.audio.noiseOutput ? 15 : 0);

  // Static curve: when the input falls below threshold it passes linearly
  // immediately; there is no slow gain-release state.
  writeAudio(loud, 8, 0);
  writeAudio(loud, 9, 0);
  writeAudio(loud, 10, 0);
  loud.advanceCpuCycles(16);
  const afterOffSum = loud.audio.channelHighPassOutput[0] +
    loud.audio.channelHighPassOutput[1] +
    loud.audio.channelHighPassOutput[2];
  assert.ok(Math.abs(afterOffSum) < SUNSOFT5B_AMPLIFIER_THRESHOLD);
  closeTo(loud.audio.outputHighPassInput, afterOffSum, 1e-15, 'no release memory');

  // Save/load keeps the complete analog path state (no compressor state).
  const state = JSON.parse(JSON.stringify(loud.saveState()));
  assert.equal('filterState' in state.audio, false);
  assert.equal('compressorGain' in state.audio, false);
  assert.equal(state.audio.channelHighPassInput.length, 3);
  assert.equal(state.audio.channelHighPassOutput.length, 3);
  assert.ok(Number.isFinite(state.audio.outputHighPassInput));
  assert.ok(Number.isFinite(state.audio.outputHighPassOutput));
  assert.equal(state.audio.channelMix.length, 3);
  assert.ok(Number.isFinite(state.audio.mixTotal));
  const restored = makeMapper();
  restored.loadState(state);
  assert.deepEqual(restored.audioMix, loud.audioMix);
  assert.deepEqual(restored.audio.saveState(), loud.audio.saveState());
  for (let i = 0; i < 10; i++) loud.advanceCpuCycles(16 * 37);
  for (let i = 0; i < 10; i++) restored.advanceCpuCycles(16 * 37);
  assert.deepEqual(restored.audioMix, loud.audioMix);
  assert.deepEqual(restored.audio.saveState(), loud.audio.saveState());

  // Legacy states without the analog fields load with silence/zero state;
  // obsolete filterState/compressorGain keys are harmless.
  const legacyState = JSON.parse(JSON.stringify(loud.saveState()));
  delete legacyState.audio.channelHighPassInput;
  delete legacyState.audio.channelHighPassOutput;
  delete legacyState.audio.outputHighPassInput;
  delete legacyState.audio.outputHighPassOutput;
  delete legacyState.audio.channelMix;
  delete legacyState.audio.mixTotal;
  legacyState.audio.filterState = [1, 2, 3];
  legacyState.audio.compressorGain = 0.5;
  const legacy = makeMapper();
  legacy.loadState(legacyState);
  assert.deepEqual(legacy.audio.channelHighPassInput, [0, 0, 0]);
  assert.deepEqual(legacy.audio.channelHighPassOutput, [0, 0, 0]);
  assert.equal(legacy.audio.outputHighPassInput, 0);
  assert.equal(legacy.audio.outputHighPassOutput, 0);
  assert.deepEqual(legacy.audio.channelMix, [0, 0, 0]);
  assert.equal(legacy.audio.mixTotal, 0);
  assert.deepEqual(legacy.audioMix, {
    sunsoftPulse1: 0,
    sunsoftPulse2: 0,
    sunsoftPulse3: 0,
    sunsoftNoise: 0,
    sunsoftMix: 0,
  });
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
