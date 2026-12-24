import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Apu,
  DUTY_TABLE,
  Envelope,
  LENGTH_TABLE,
  LengthCounter,
  NOISE_PERIOD_TABLE,
  TRIANGLE_SEQUENCE,
  mixChannels,
} from '../../systems/nes/Apu.js';

function configurePulse(apu, { duty = 2, volume = 15, period = 0x80, halt = true, constant = true } = {}) {
  apu.writeReg(0x4015, 0x01);
  const reg0 = (duty << 6) | (halt ? 0x20 : 0) | (constant ? 0x10 : 0) | (volume & 0x0f);
  apu.writeReg(0x4000, reg0);
  apu.writeReg(0x4001, 0x00);
  apu.writeReg(0x4002, period & 0xff);
  apu.writeReg(0x4003, ((period >> 8) & 0x07) | 0x08);
}

function collectPulseOutputs(apu, totalCycles, stepCycles = 20) {
  const seen = new Set();
  for (let elapsed = 0; elapsed < totalCycles; elapsed += stepCycles) {
    apu.step(stepCycles);
    seen.add(apu.pulse1.output);
  }
  return seen;
}

test('APU tables match the 2A03 reference data', () => {
  assert.equal(DUTY_TABLE.length, 4);
  assert.deepEqual(DUTY_TABLE[2], [0, 1, 1, 1, 1, 0, 0, 0]);
  assert.equal(LENGTH_TABLE[0], 10);
  assert.equal(LENGTH_TABLE[1], 254);
  assert.equal(LENGTH_TABLE[31], 30);
  assert.equal(TRIANGLE_SEQUENCE.length, 32);
  assert.equal(TRIANGLE_SEQUENCE[0], 15);
  assert.equal(TRIANGLE_SEQUENCE[31], 15);
  assert.equal(TRIANGLE_SEQUENCE[15], 0);
  assert.equal(NOISE_PERIOD_TABLE[0], 4);
  assert.equal(NOISE_PERIOD_TABLE[15], 4068);
});

test('Envelope and LengthCounter behave like the hardware building blocks', () => {
  const envelope = new Envelope();
  envelope.write(0x82); // loop off, decay mode, volume/divider period 2
  envelope.start = true;
  assert.equal(envelope.output, 0);
  envelope.clock();
  assert.equal(envelope.decay, 15);
  assert.equal(envelope.output, 15);
  envelope.clock();
  envelope.clock();
  envelope.clock();
  assert.equal(envelope.decay, 14);
  envelope.write(0x13); // constant volume 3
  assert.equal(envelope.output, 3);

  const envelopeLoop = new Envelope();
  envelopeLoop.write(0xa1); // loop on, decay, period 1
  envelopeLoop.start = true;
  envelopeLoop.clock();
  assert.equal(envelopeLoop.decay, 15);
  for (let i = 0; i < 2; i++) envelopeLoop.clock();
  assert.equal(envelopeLoop.decay, 14);
  for (let i = 0; i < 20; i++) envelopeLoop.clock();
  assert.ok(envelopeLoop.decay >= 0 && envelopeLoop.decay <= 15, 'loop keeps decay in range');

  const length = new LengthCounter();
  length.load(1);
  assert.equal(length.value, 0, 'disabled length counter ignores loads');
  length.setEnabled(true);
  length.load(1);
  assert.equal(length.value, 254);
  length.clock();
  assert.equal(length.value, 253);
  length.halt = true;
  length.clock();
  assert.equal(length.value, 253);
  length.halt = false;
  length.setEnabled(false);
  assert.equal(length.value, 0);
});

test('reset state holds the triangle DAC level and produces samples at the configured rate', () => {
  const apu = new Apu({ sampleRate: 44100, rcFilter: false });
  const baseline = mixChannels(0, 0, TRIANGLE_SEQUENCE[0], 0, 0);
  assert.equal(apu.mix(), baseline, 'disabled triangle keeps sequence position 0 (value 15)');
  apu.step(1789773);
  const samples = apu.drainSamples();
  assert.ok(samples instanceof Float32Array);
  assert.ok(Math.abs(samples.length - 44100) <= 1, `expected ~44100 samples, got ${samples.length}`);
  assert.ok(samples.every((value) => Math.abs(value - baseline) < 1e-6));
  assert.equal(apu.drainSamples().length, 0, 'drain clears the buffer');

  const capped = new Apu({ maxBufferedSamples: 1000 });
  capped.step(1789773);
  assert.equal(capped.drainSamples().length, 1000);
  assert.throws(() => new Apu({ sampleRate: 0 }), RangeError);
});

test('$4015 status reflects length counters and disable clears them', () => {
  const apu = new Apu();
  apu.writeReg(0x4015, 0x0f); // enable all four channels
  apu.writeReg(0x4003, 0x08); // pulse 1 length index 1 -> 254
  apu.writeReg(0x4007, 0x08);
  apu.writeReg(0x400b, 0x08);
  apu.writeReg(0x400f, 0x08);
  assert.equal(apu.readStatus() & 0x0f, 0x0f);
  assert.equal(apu.pulse1.length.value, 254);
  assert.equal(apu.pulse2.length.value, 254);
  assert.equal(apu.triangle.length.value, 254);
  assert.equal(apu.noise.length.value, 254);

  apu.writeReg(0x4015, 0x05); // disable pulse 2 and noise
  assert.equal(apu.readStatus() & 0x0f, 0x05);
  assert.equal(apu.pulse2.length.value, 0);
  assert.equal(apu.noise.length.value, 0);
  apu.writeReg(0x4015, 0x00);
  assert.equal(apu.readStatus() & 0x0f, 0);
});

test('half-frame clocks decrement length counters via the frame timer', () => {
  const apu = new Apu();
  apu.writeReg(0x4015, 0x01);
  apu.writeReg(0x4003, 0x08); // length 254
  apu.step(7457); // first quarter frame
  assert.equal(apu.pulse1.length.value, 254);
  apu.step(7457); // second tick = half frame (14914 cycles total)
  assert.equal(apu.pulse1.length.value, 253);
  apu.step(7457); // third tick = quarter frame
  assert.equal(apu.pulse1.length.value, 253);
  apu.step(7457); // 29828 cycles: the 4th step is at 29829
  assert.equal(apu.pulse1.length.value, 253);
  apu.step(1); // 29829: quarter + half frame
  assert.equal(apu.pulse1.length.value, 252);
});

test('pulse channel produces a duty waveform, mixes and mutes below period 8', () => {
  const apu = new Apu();
  configurePulse(apu);
  const seen = collectPulseOutputs(apu, 2500);
  assert.ok(seen.has(15), 'duty high phase outputs envelope volume');
  assert.ok(seen.has(0), 'duty low phase outputs zero');
  assert.ok(apu.mix() >= 0);

  let maxMix = 0;
  for (let i = 0; i < 100; i++) {
    apu.step(10);
    maxMix = Math.max(maxMix, apu.mix());
  }
  assert.ok(maxMix > 0, 'pulse contributes to the mixed output');

  apu.writeReg(0x4002, 0x03); // period 3 -> muted
  assert.equal(apu.pulse1.muted, true);
  assert.equal(apu.pulse1.output, 0);
  assert.equal(apu.mix(), mixChannels(0, 0, apu.triangle.output, 0, 0));
});

test('pulse sweep updates the period and honours negate mode', () => {
  const apu = new Apu();
  configurePulse(apu, { period: 0x80 });
  apu.writeReg(0x4001, 0x81); // enabled, period 0, add mode, shift 1
  apu.clockHalfFrame();
  assert.equal(apu.pulse1.period, 0x80 + (0x80 >> 1));
  apu.writeReg(0x4001, 0x89); // negate mode, shift 1 (channel 1 subtracts change + 1)
  apu.writeReg(0x4002, 0x96);
  apu.writeReg(0x4003, 0x08);
  const before = apu.pulse1.period;
  apu.clockHalfFrame();
  assert.equal(apu.pulse1.period, before - (before >> 1) - 1);

  // Sweep target above $7FF mutes the channel.
  configurePulse(apu, { period: 0x700 });
  apu.writeReg(0x4001, 0x81);
  assert.equal(apu.pulse1.muted, true);
});

test('triangle channel generates a sequence and mixes', () => {
  const apu = new Apu();
  apu.writeReg(0x4015, 0x04);
  apu.writeReg(0x4008, 0xff); // control + linear reload 127
  apu.writeReg(0x400a, 0x20); // timer period 32
  apu.writeReg(0x400b, 0x08); // length load, reload linear counter
  apu.step(7457); // quarter frame loads the linear counter
  const seen = new Set();
  let maxMix = 0;
  for (let i = 0; i < 100; i++) {
    apu.step(13);
    seen.add(apu.triangle.output);
    maxMix = Math.max(maxMix, apu.mix());
  }
  assert.ok(seen.size > 3, 'triangle sequence advances');
  assert.ok([...seen].some((value) => value > 0));
  assert.ok(maxMix > 0);

  const heldTriangle = apu.triangle.output;
  apu.writeReg(0x4015, 0x00);
  assert.equal(apu.triangle.output, heldTriangle, 'disabling only halts the sequencer; DAC holds last value');
  assert.equal(apu.triangle.output, TRIANGLE_SEQUENCE[apu.triangle.sequenceIndex]);
});

test('noise channel advances its LFSR and outputs through the envelope', () => {
  const apu = new Apu();
  apu.writeReg(0x4015, 0x08);
  apu.writeReg(0x400c, 0x3f); // halt + constant volume 15
  apu.writeReg(0x400e, 0x05); // timer period 96 cycles, mode 0
  apu.writeReg(0x400f, 0x08);
  const seen = new Set();
  for (let i = 0; i < 1000; i++) {
    apu.step(11);
    seen.add(apu.noise.output);
  }
  assert.ok(apu.noise.lfsr !== 1, 'LFSR has been clocked');
  assert.ok(seen.has(0) && seen.has(15), 'noise toggles between silent and audible');
  assert.ok(apu.mix() >= 0);

  apu.writeReg(0x400e, 0x85); // short mode
  const lfsrBefore = apu.noise.lfsr;
  apu.noise.clockTimer();
  assert.notEqual(apu.noise.lfsr, lfsrBefore);
});

test('frame sequencer raises the frame IRQ in 4-step mode and honours the inhibit flag', () => {
  let apu = new Apu();
  apu.step(29827);
  assert.equal(apu.frameIrq, false);
  apu.step(1); // 29828: pre-assert of the three-cycle IRQ window
  assert.equal(apu.frameIrq, true);
  assert.equal(apu.irqLine, true);
  const status = apu.readStatus();
  assert.equal(status & 0x40, 0x40);
  assert.equal(apu.frameIrq, false, 'reading $4015 clears the frame IRQ');
  assert.equal(apu.irqLine, false);
  apu.step(1); // 29829: fourth frame step clocks Q/H and re-asserts
  assert.equal(apu.frameIrq, true);
  assert.equal(apu.irqLine, true);
  apu.step(1); // 29830: post-assert re-sets the flag
  assert.equal(apu.frameIrq, true);
  apu.step(1); // 29831: window is over
  assert.equal(apu.frameIrq, true, 'flag remains latched until acknowledged');
  assert.equal(apu.readStatus() & 0x40, 0x40);
  assert.equal(apu.frameIrq, false);
  apu.step(1);
  assert.equal(apu.frameIrq, false);

  apu = new Apu();
  apu.writeReg(0x4017, 0x40); // inhibit frame IRQ, 4-step mode
  apu.step(60000);
  assert.equal(apu.frameIrq, false);
  assert.equal(apu.irqLine, false);

  apu = new Apu();
  apu.writeReg(0x4017, 0x80); // 5-step mode, no IRQ
  apu.step(60000);
  assert.equal(apu.frameIrq, false);
  apu.writeReg(0x4017, 0xc0); // 5-step + inhibit
  apu.step(60000);
  assert.equal(apu.frameIrq, false);
});

test('APU save state/load state reproduces audio and status output', () => {
  const build = () => {
    const apu = new Apu({ sampleRate: 44100 });
    apu.writeReg(0x4015, 0x0f);
    apu.writeReg(0x4000, 0xbf);
    apu.writeReg(0x4001, 0x01);
    apu.writeReg(0x4002, 0x80);
    apu.writeReg(0x4003, 0x08);
    apu.writeReg(0x4004, 0x7f);
    apu.writeReg(0x4006, 0x40);
    apu.writeReg(0x4007, 0x09);
    apu.writeReg(0x4008, 0xff);
    apu.writeReg(0x400a, 0x40);
    apu.writeReg(0x400b, 0x08);
    apu.writeReg(0x400c, 0x3f);
    apu.writeReg(0x400e, 0x06);
    apu.writeReg(0x400f, 0x08);
    return apu;
  };
  const a = build();
  a.step(9000);
  a.drainSamples();
  const state = a.saveState();
  const b = build();
  b.loadState(state);
  assert.deepEqual(b.saveState(), state);

  a.step(30000);
  b.step(30000);
  const samplesA = a.drainSamples();
  const samplesB = b.drainSamples();
  assert.ok(samplesA.length > 500);
  assert.equal(samplesA.length, samplesB.length);
  assert.deepEqual(Array.from(samplesA), Array.from(samplesB));
  assert.equal(a.mix(), b.mix());
  assert.equal(a.readStatus(), b.readStatus());
  assert.deepEqual(a.saveState(), b.saveState());
});
