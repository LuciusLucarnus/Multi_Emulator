import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Psg, ATTENUATION_TABLE, PSG_ANALOG_MODEL, dacCurve
} from '../../systems/sms/Psg.js';

test('Round 51 PSG: attenuation table matches SMS Power SN76489 source values', () => {
  assert.deepEqual(Array.from(ATTENUATION_TABLE), [
    32767, 26028, 20675, 16422, 13045, 10362, 8231, 6568,
    5193, 4125, 3277, 2603, 2067, 1642, 1304, 0,
  ]);
  assert.equal(Psg.prototype.channelLevel.call({ volume: [0, 15, 15, 15], ggVolume: 0 }, 0), 1);
  assert.equal(Psg.prototype.channelLevel.call({ volume: [15, 15, 15, 15], ggVolume: 0 }, 0), 0);
  // ggVolume is an extra attenuation step added to every channel (model).
  assert.equal(Psg.prototype.channelLevel.call({ volume: [0, 15, 15, 15], ggVolume: 3 }, 0), ATTENUATION_TABLE[3] / 32767);
});

test('Round 51 PSG: analog path labels (source vs model values)', () => {
  assert.equal(PSG_ANALOG_MODEL.attenuation.kind, 'source');
  assert.equal(PSG_ANALOG_MODEL.stereo.kind, 'source');
  assert.equal(PSG_ANALOG_MODEL.mixing.kind, 'model');
  assert.equal(PSG_ANALOG_MODEL.nonlinearDac.kind, 'model');
  assert.equal(PSG_ANALOG_MODEL.lowPass.kind, 'model');
  assert.equal(PSG_ANALOG_MODEL.ggVolume.kind, 'model');
  assert.match(PSG_ANALOG_MODEL.source, /SMS Power/);
  for (const key of ['mixing', 'nonlinearDac', 'lowPass', 'ggVolume']) {
    assert.ok(PSG_ANALOG_MODEL[key].note.length > 10, `${key} has a reason`);
  }
  // Model curve: odd, monotonic, 0 and +/-1 fixed points.
  assert.equal(dacCurve(0), 0);
  assert.equal(dacCurve(1), 1);
  assert.equal(dacCurve(-1), -1);
  assert.equal(dacCurve(-0.5), -dacCurve(0.5));
  assert.ok(dacCurve(0.5) > 0.5, 'soft compression pulls intermediate levels up');
  let previous = -Infinity;
  for (let i = -100; i <= 100; i++) {
    const y = dacCurve(i / 100);
    assert.ok(y >= previous, 'monotonic');
    previous = y;
  }
});

test('Round 51 PSG: mixing, low-pass and GG stereo routing', () => {
  // Linear mixing model: four equal channels at full volume -> sum/4 = 1.
  const linear = new Psg({ nonlinearDac: false, lowPassHz: 0 });
  linear.volume = [0, 0, 0, 0];
  linear.toneOutput = [1, 1, 1];
  linear.noiseOutput = 1;
  const mix = linear.mixStereo();
  assert.equal(mix.left, 1);
  assert.equal(mix.right, 1);
  assert.equal(linear.mix(), 1);

  // One-pole low-pass: alpha = 1 - exp(-2*pi*fc/fs), exact response on step.
  const filtered = new Psg({ nonlinearDac: false, lowPassHz: 8000 });
  const alpha = filtered.filterAlpha(44100);
  assert.ok(Math.abs(alpha - (1 - Math.exp(-2 * Math.PI * 8000 / 44100))) < 1e-15);
  filtered.volume = [0, 15, 15, 15];
  filtered.toneOutput = [1, 1, 1];
  filtered.noiseOutput = 1;
  const first = filtered.sampleMono(44100);
  assert.ok(Math.abs(first - (1 / 4) * alpha) < 1e-15, 'first sample is raw*alpha');
  const second = filtered.sampleMono(44100);
  assert.ok(Math.abs(second - (1 / 4) * (alpha + alpha * (1 - alpha))) < 1e-12);
  // lowPassHz = 0 disables the filter model.
  const unfiltered = new Psg({ nonlinearDac: false, lowPassHz: 0 });
  unfiltered.volume = [0, 15, 15, 15];
  unfiltered.toneOutput = [1, 1, 1];
  assert.equal(unfiltered.sampleMono(44100), 0.25);

  // Game Gear stereo mask: bits 0-3 right, bits 4-7 left (SMS Power source).
  const gg = new Psg({ nonlinearDac: false, lowPassHz: 0 });
  gg.volume = [0, 15, 15, 15];
  gg.toneOutput = [1, 1, 1];
  assert.deepEqual(gg.channelStereo(0), { left: true, right: true });
  gg.setStereo(0b0000_0001); // channel 0 right only
  assert.deepEqual(gg.channelStereo(0), { left: false, right: true });
  assert.deepEqual(gg.channelStereo(1), { left: false, right: false });
  const rightOnly = gg.mixStereo();
  assert.equal(rightOnly.left, 0);
  assert.ok(Math.abs(rightOnly.right - 0.25) < 1e-15);
  gg.setStereo(0b0001_0000); // channel 0 left only
  const leftOnly = gg.mixStereo();
  assert.ok(Math.abs(leftOnly.left - 0.25) < 1e-15);
  assert.equal(leftOnly.right, 0);
  gg.setStereo(0xff);
  assert.deepEqual(gg.mixStereo(), { left: 0.25, right: 0.25 });
  // SMS mono default uses 0xff so left and right are identical.
  const sms = new Psg({ nonlinearDac: false, lowPassHz: 0 });
  assert.equal(sms.stereo, 0xff);
  sms.volume = [0, 15, 15, 15];
  sms.toneOutput = [1, 1, 1];
  assert.deepEqual(sms.mixStereo(), { left: 0.25, right: 0.25 });
});
