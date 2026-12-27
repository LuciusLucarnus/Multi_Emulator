import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ATTENUATION_TABLE, Psg, createSmsSystem } from '../../systems/sms/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SMS_DIR = join(ROOT, 'tests', 'roms', 'sms');

test('Round 52 stereo: every PSG channel exposes a left/right gain pair', () => {
  const p = new Psg({ nonlinearDac: false, lowPassHz: 0 });
  // Channel 0 full volume, channel 1 attenuated to step 6, channels 2/3 silent.
  p.write(0x90);
  p.write(0xb6);
  p.write(0xdf);
  p.write(0xff);
  assert.equal(p.channelLevel(0), 1);
  assert.equal(p.channelLevel(1), ATTENUATION_TABLE[6] / 32767);

  // SMS default 0xFF: every channel is centered and unchanged.
  assert.equal(p.stereo, 0xff);
  assert.deepEqual(p.stereoGains()[0], { left: 1, right: 1 });
  assert.deepEqual(p.stereoGains()[1], {
    left: ATTENUATION_TABLE[6] / 32767,
    right: ATTENUATION_TABLE[6] / 32767,
  });
  assert.deepEqual(p.stereoGains()[2], { left: 0, right: 0 });
  assert.deepEqual(p.mixStereo(), {
    left: (1 + ATTENUATION_TABLE[6] / 32767) / 4,
    right: (1 + ATTENUATION_TABLE[6] / 32767) / 4,
  });

  // GG stereo port $06 gates each channel side independently; the PSG
  // attenuation register supplies the loudness, so the pair differs when a
  // loud channel is routed to one side and a quieter channel to the other.
  p.setStereo(0x21); // channel 1 left, channel 0 right
  assert.deepEqual(p.channelStereo(0), { left: false, right: true });
  assert.deepEqual(p.channelStereo(1), { left: true, right: false });
  const gains = p.stereoGains();
  assert.deepEqual(gains[0], { left: 0, right: 1 });
  assert.deepEqual(gains[1], { left: ATTENUATION_TABLE[6] / 32767, right: 0 });
  assert.deepEqual(p.channelStereoLevels(0), { left: 0, right: 1 });
  assert.deepEqual(p.channelStereoLevels(1), { left: ATTENUATION_TABLE[6] / 32767, right: 0 });
  const mixed = p.mixStereo();
  assert.ok(mixed.right > mixed.left && mixed.left > 0);
  assert.equal(mixed.left, ATTENUATION_TABLE[6] / 32767 / 4);
  assert.equal(mixed.right, 1 / 4);

  // Route a channel to both sides; both sides receive the same loudness.
  p.setStereo(0x30); // channel 0 and 1 left only
  assert.deepEqual(p.stereoGains()[0], { left: 1, right: 0 });
  assert.deepEqual(p.stereoGains()[1], { left: ATTENUATION_TABLE[6] / 32767, right: 0 });

  // Port $06 bits 0-3 right, bits 4-7 left: 1 = audible switch, not volume.
  const sys = createSmsSystem(new Uint8Array(0x8000), { model: 'gg' });
  sys.ioWrite(0x06, 0x21);
  assert.equal(sys.ioRead(0x06), 0x21);
  assert.equal(sys.psg.stereo, 0x21);
});

test('Round 52 stereo: GG demo ROM has different RMS on left and right, SMS stays mono', () => {
  // polycore-gg-demo.gg sets stereo $21: channel 0 (volume 0, full) on the
  // right, channel 1 (volume 2) on the left. After the boot samples are
  // dropped, one full frame is measured per side with RMS.
  const ggData = readFileSync(join(SMS_DIR, 'polycore-gg-demo.gg'));
  const gg = createSmsSystem(ggData);
  for (let i = 0; i < 7; i++) gg.runFrame();
  gg.drainSamples();
  gg.runFrame();
  assert.equal(gg.psg.stereo, 0x21);
  const pairs = gg.psg.stereoGains();
  assert.deepEqual(pairs[0], { left: 0, right: 1 });
  assert.equal(pairs[1].right, 0);
  assert.ok(pairs[1].left > 0.5, 'channel 1 attenuated but audible');
  const samples = gg.drainSamples();
  assert.equal(samples.length % 2, 0);
  assert.ok(samples.length > 1400);
  let leftSq = 0, rightSq = 0;
  for (let i = 0; i < samples.length; i += 2) {
    leftSq += samples[i] * samples[i];
    rightSq += samples[i + 1] * samples[i + 1];
  }
  const half = samples.length / 2;
  const rmsLeft = Math.sqrt(leftSq / half);
  const rmsRight = Math.sqrt(rightSq / half);
  assert.ok(rmsLeft > 0.05, `left RMS ${rmsLeft}`);
  assert.ok(rmsRight > rmsLeft, `right RMS ${rmsRight} should exceed left ${rmsLeft}`);
  const ratio = rmsLeft / rmsRight;
  assert.ok(ratio > 0.7 && ratio < 0.95, `left/right RMS ratio ${ratio}`);

  // SMS uses the mono path and centers every channel: pairs are symmetric.
  const smsData = readFileSync(join(SMS_DIR, 'polycore-sms-demo.sms'));
  const sms = createSmsSystem(smsData);
  for (let i = 0; i < 7; i++) sms.runFrame();
  sms.drainSamples();
  sms.runFrame();
  assert.equal(sms.psg.stereo, 0xff);
  for (const pair of sms.psg.stereoGains()) assert.equal(pair.left, pair.right);
  const mono = sms.drainSamples();
  assert.ok(mono.length > 700);
  assert.ok(mono.some((v) => Math.abs(v) > 0.05));
});
