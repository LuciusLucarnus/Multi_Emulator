import test from 'node:test';
import assert from 'node:assert/strict';
import { Psg, ATTENUATION_TABLE, lfsrShift, lfsrTestPattern } from '../../systems/sms/Psg.js';

test('PSG: T-state clocking ticks every 16 T-states', () => {
  const p = new Psg();
  p.write(0x84); // ch0 tone low nibble 4 -> period 4
  p.write(0x00); // ch0 tone high 0 (data byte)
  assert.equal(p.tone[0], 4);
  assert.equal(p.toneCounter[0], 0);
  p.stepTStates(15);
  assert.equal(p.tStates, 15);
  assert.equal(p.toneCounter[0], 0);
  assert.equal(p.toneOutput[0], 1);
  p.stepTStates(1);
  assert.equal(p.tStates, 16);
  assert.equal(p.clockAcc, 0);
  assert.equal(p.toneCounter[0], 4);
  assert.equal(p.toneOutput[0], -1);
  p.stepTStates(15);
  assert.equal(p.toneCounter[0], 4);
  p.stepTStates(1);
  assert.equal(p.toneCounter[0], 3);
  assert.equal(p.toneOutput[0], -1);

  // step(n) equals n single T-state steps.
  const a = new Psg();
  const b = new Psg();
  for (const c of [a, b]) {
    c.write(0x9f); c.write(0x88); c.write(0xaf); c.write(0x21);
  }
  a.step(37);
  for (let i = 0; i < 37; i++) b.step(1);
  assert.deepEqual(a.saveState(), b.saveState());
  assert.equal(a.tStates, 37);
  assert.equal(a.clockAcc, 5);
  const before = a.saveState();
  a.step(0);
  a.step(-10);
  assert.deepEqual(a.saveState(), before);
});

test('PSG: noise LFSR with deterministic test pattern', () => {
  // White noise taps bit 0 and bit 3; periodic noise taps bit 0 only.
  const whiteBits = lfsrTestPattern('white', 40).map((v) => (v > 0 ? '1' : '0')).join('');
  const periodicBits = lfsrTestPattern('periodic', 40).map((v) => (v > 0 ? '1' : '0')).join('');
  assert.equal(whiteBits, '0000000000000010000000000001001000000000');
  assert.equal(periodicBits, '0000000000000010000000000000001000000000');
  assert.notEqual(whiteBits, periodicBits);

  const p = new Psg();
  p.write(0xe4); // ch3 noise, rate 0, white
  assert.equal(p.noise, 4);
  assert.deepEqual(p.noiseTestPattern(16), lfsrTestPattern('white', 16));
  p.write(0xe0); // ch3 noise, rate 0, periodic
  assert.equal(p.noise, 0);
  assert.deepEqual(p.noiseTestPattern(16), lfsrTestPattern('periodic', 16));

  // Noise clocking: period 0x10 ticks, LFSR shifts on every second period
  // (rising edge of the internal half-rate flip-flop).
  p.reset();
  p.write(0xe0); // periodic, rate 0 (period 0x10)
  // One PSG noise tick is 16 T-states; rate 0 has period 0x10 (16 ticks).
  p.stepTStates(16 * 16 * 14); // 14 periods = 7 shifts (half rate)
  assert.equal(p.lfsr, 0x0100);
  assert.equal(p.noiseOutput, -1);
  p.stepTStates(16 * 16 * 14); // 28 periods = 14 shifts -> 0x0002
  assert.equal(p.lfsr, 0x0002);
  assert.equal(p.noiseOutput, -1);
  p.stepTStates(16 * 16 * 2); // 30 periods = 15 shifts: 0x0001
  assert.equal(p.lfsr, 0x0001);
  assert.equal(p.noiseOutput, 1);
  p.stepTStates(16 * 16 * 2); // 32 periods = 16 shifts wraps back to 0x8000
  assert.equal(p.lfsr, 0x8000);
  assert.equal(p.noiseOutput, -1);
  assert.equal(lfsrShift(0x0001, false), 0x8000);

  // White noise changes output on the 28th shift (bit0=1 at step 28):
  // 28 shifts need 55 noise periods at half rate.
  p.reset();
  p.write(0xe4); // white
  p.stepTStates(16 * 16 * 53); // 27 shifts
  assert.equal(p.noiseOutput, -1);
  p.stepTStates(16 * 16 * 2); // 28th shift
  assert.equal(p.noiseOutput, 1);
});

test('PSG: Game Gear stereo is independent per channel', () => {
  const p = new Psg();
  // Silence channels 1, 2, 3; channel 0 full volume with period 0 (DC high).
  p.write(0x90); // ch0 vol 0
  p.write(0xbf); // ch1 vol 15
  p.write(0xdf); // ch2 vol 15
  p.write(0xff); // ch3 vol 15
  assert.equal(p.channelOutput(0), 1);
  assert.equal(p.channelOutput(1), 0);
  assert.equal(p.channelOutput(2), 0);
  assert.equal(p.channelOutput(3), 0);

  p.setStereo(0x10); // ch0 left only
  assert.deepEqual(p.channelStereo(0), { left: true, right: false });
  assert.deepEqual(p.mixStereo(), { left: 0.25, right: 0 });

  p.setStereo(0x01); // ch0 right only
  assert.deepEqual(p.channelStereo(0), { left: false, right: true });
  assert.deepEqual(p.mixStereo(), { left: 0, right: 0.25 });

  // Give channel 1 full volume too and route it independently.
  p.write(0xb0); // ch1 vol 0 (period 0, DC high)
  assert.equal(p.channelOutput(1), 1);
  p.setStereo(0x21); // ch1 left, ch0 right
  assert.deepEqual(p.mixStereo(), { left: 0.25, right: 0.25 });
  p.setStereo(0x30); // ch0 + ch1 left, right silent
  assert.deepEqual(p.mixStereo(), { left: 0.5, right: 0 });
  p.setStereo(0x03); // ch0 + ch1 right, left silent
  assert.deepEqual(p.mixStereo(), { left: 0, right: 0.5 });

  // Channel 2 on left and channel 3 (noise) on right are also separate.
  p.setStereo(0x40 | 0x08); // ch2 left, ch3 right
  assert.equal(p.channelStereo(2).left, true);
  assert.equal(p.channelStereo(2).right, false);
  assert.equal(p.channelStereo(3).left, false);
  assert.equal(p.channelStereo(3).right, true);
  p.write(0x9f); // silence ch0
  p.write(0xbf); // silence ch1
  p.write(0xd0); // ch2 vol 0 (period 0 -> DC high)
  p.write(0xf0); // ch3 vol 0 (periodic noise, rate 0)
  p.setStereo(0x48); // only ch2 left, only ch3 right
  p.stepTStates(16 * 16 * 29); // 15th noise shift -> noise output +1
  assert.equal(p.channelOutput(2), 1);
  assert.equal(p.channelOutput(3), 1);
  assert.deepEqual(p.mixStereo(), { left: 0.25, right: 0.25 });
  p.setStereo(0x80 | 0x04); // swap sides: ch2 right, ch3 left
  assert.deepEqual(p.mixStereo(), { left: 0.25, right: 0.25 });
  assert.deepEqual(p.channelStereo(2), { left: false, right: true });
  assert.deepEqual(p.channelStereo(3), { left: true, right: false });
});

test('PSG: attenuation table matches the datasheet (2 dB steps)', () => {
  assert.equal(ATTENUATION_TABLE.length, 16);
  assert.deepEqual(ATTENUATION_TABLE, [
    32767, 26028, 20675, 16422, 13045, 10362, 8231, 6568,
    5193, 4125, 3277, 2603, 2067, 1642, 1304, 0
  ]);
  assert.equal(ATTENUATION_TABLE[0], 32767);
  assert.equal(ATTENUATION_TABLE[15], 0);
  for (let i = 1; i < 15; i++) {
    const expected = 32767 * Math.pow(10, (-2 * i) / 20);
    assert.ok(Math.abs(ATTENUATION_TABLE[i] - expected) / expected < 0.008,
      `step ${i}: ${ATTENUATION_TABLE[i]} vs ${expected.toFixed(1)}`);
  }
  const p = new Psg();
  p.write(0x90); // ch0 volume 0 = full
  assert.equal(p.channelLevel(0), 1);
  assert.equal(p.channelLevel(1), 0); // reset volume 15 = silent
  p.write(0x93); // ch0 volume 3
  assert.equal(p.channelLevel(0), ATTENUATION_TABLE[3] / 32767);
  // 12 dB down at step 6 = about 1/4 amplitude.
  assert.ok(Math.abs(ATTENUATION_TABLE[6] / 32767 - 0.25) < 0.002);
});
