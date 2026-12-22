import test from 'node:test';
import assert from 'node:assert/strict';
import { Psg, dacCurve, ATTENUATION_TABLE } from '../../systems/sms/Psg.js';
import { Sms } from '../../systems/sms/Sms.js';

test('PSG: DAC curve is odd, monotonic and maps full scale to +/-1', () => {
  assert.equal(dacCurve(0), 0);
  assert.equal(dacCurve(1), 1);
  assert.equal(dacCurve(-1), -1);
  assert.equal(dacCurve(2), 1);
  assert.equal(dacCurve(-3), -1);
  let prev = -Infinity;
  for (let i = -100; i <= 100; i++) {
    const v = i / 100;
    const y = dacCurve(v);
    assert.ok(Math.abs(y) <= 1);
    assert.ok(y >= prev, `monotonic at ${v}: ${y} < ${prev}`);
    assert.ok(Math.abs(dacCurve(-v) + y) < 1e-12);
    assert.ok(Math.abs(y) >= Math.abs(v) - 1e-12); // low levels pulled upward
    prev = y;
  }
  // Intermediate level differs from a plain linear DAC.
  assert.ok(dacCurve(0.5) > 0.5 + 0.1);
});

test('PSG: per-channel nonlinear DAC applies to all channels and can be disabled', () => {
  const p = new Psg();
  const linear = new Psg({ nonlinearDac: false });
  for (const psg of [p, linear]) {
    psg.write(0x93); // ch0 volume 3 (~0.5)
    psg.write(0xb6); // ch1 volume 6 (~0.25)
    psg.write(0xd9); // ch2 volume 9 (~0.125)
    psg.write(0xf3); // ch3 volume 3
  }
  // Default tone period 0 keeps tone outputs at +1; noise output starts at -1.
  for (let ch = 0; ch < 3; ch++) {
    const level = ATTENUATION_TABLE[p.volume[ch]] / 32767;
    assert.ok(Math.abs(p.channelOutput(ch) - dacCurve(level)) < 1e-12);
    assert.ok(Math.abs(linear.channelOutput(ch) - level) < 1e-12);
    assert.ok(p.channelOutput(ch) > linear.channelOutput(ch));
    assert.ok(p.channelOutput(ch) < 1);
  }
  // Noise channel is nonlinear too.
  assert.equal(p.volume[3], 3);
  assert.equal(p.noiseOutput, -1);
  assert.ok(p.channelOutput(3) < 0);
  assert.ok(Math.abs(p.channelOutput(3) - dacCurve(-ATTENUATION_TABLE[3] / 32767)) < 1e-12);

  // Negative half-wave keeps odd symmetry.
  p.write(0x84); // ch0 tone low nibble 4
  p.write(0x00); // period 4
  p.stepTStates(16); // first PSG tick flips tone 0 to -1
  assert.equal(p.toneOutput[0], -1);
  const level0 = ATTENUATION_TABLE[p.volume[0]] / 32767;
  assert.ok(Math.abs(p.channelOutput(0) - (-dacCurve(level0))) < 1e-12);

  // Silence stays exactly zero, without negative zero.
  p.write(0x9f);
  assert.equal(p.channelOutput(0), 0);
  assert.ok(Object.is(p.channelOutput(0), 0));

  // Full-scale channels still reach +/-1 and the 4-channel mix stays in range.
  const full = new Psg({ nonlinearDac: false });
  for (let ch = 0; ch < 4; ch++) full.write(0x80 | (ch << 5) | 0x10 | 0x0);
  assert.equal(full.channelOutput(0), 1);
  const m = full.mixStereo();
  assert.ok(m.left <= 1 && m.left >= -1 && m.right <= 1 && m.right >= -1);
});

test('PSG: one-pole low-pass filter smooths output and keeps state in save states', () => {
  // DC step: first filtered sample is below the raw value, then converges.
  const p = new Psg(); // default lowPassHz 8000, nonlinearDac on
  p.write(0x90); // ch0 full volume, period 0 -> DC +1
  p.setStereo(0x11); // ch0 on both sides
  const raw = p.mixStereo();
  assert.deepEqual(raw, { left: 0.25, right: 0.25 });
  const first = p.sampleStereo(44100);
  assert.ok(first.left > 0 && first.left < raw.left);
  assert.ok(first.right > 0 && first.right < raw.right);
  let s = first;
  for (let i = 0; i < 500; i++) s = p.sampleStereo(44100);
  assert.ok(Math.abs(s.left - raw.left) < 1e-4);
  assert.ok(Math.abs(s.right - raw.right) < 1e-4);

  // Mono filter behaves the same way.
  const pm = new Psg();
  pm.write(0x90);
  const rawMono = pm.mix();
  assert.equal(rawMono, 0.25);
  const firstMono = pm.sampleMono(44100);
  assert.ok(firstMono > 0 && firstMono < rawMono);
  let sm = firstMono;
  for (let i = 0; i < 500; i++) sm = pm.sampleMono(44100);
  assert.ok(Math.abs(sm - rawMono) < 1e-4);

  // Alternating square wave: filter cuts the amplitude relative to unfiltered.
  function alternatingRange(lowPassHz) {
    const q = new Psg({ lowPassHz });
    q.write(0x90); // ch0 full volume, period 1 -> toggling output
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < 400; i++) {
      q.toneOutput[0] = -q.toneOutput[0];
      const x = q.sampleMono(44100);
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
    }
    return { lo, hi };
  }
  const rawRange = alternatingRange(0);
  const filtered = alternatingRange(1000);
  assert.ok(rawRange.hi > 0.2 && rawRange.lo < -0.2);
  assert.ok(filtered.hi > 0 && filtered.hi < rawRange.hi * 0.2);
  assert.ok(filtered.lo < 0 && filtered.lo > rawRange.lo * 0.2);

  // Filter disabled (lowPassHz 0): output is the raw mix, state untouched.
  const off = new Psg({ lowPassHz: 0 });
  off.write(0x90);
  off.setStereo(0x11);
  assert.deepEqual(off.sampleStereo(44100), { left: 0.25, right: 0.25 });
  assert.equal(off.sampleMono(44100), 0.25);
  assert.equal(off.filterLeft, 0);
  assert.equal(off.filterRight, 0);
  assert.equal(off.filterMono, 0);

  // Stereo filters are independent per side.
  const st = new Psg();
  st.write(0x90);
  st.setStereo(0x10); // left only
  st.sampleStereo(44100);
  assert.ok(st.filterLeft > 0);
  assert.equal(st.filterRight, 0);

  // Save/load keeps filter state, cutoff and DAC mode; next samples match.
  const a = new Psg({ lowPassHz: 5000 });
  a.write(0x90);
  a.sampleMono(44100);
  a.sampleMono(44100);
  a.sampleStereo(44100);
  const snap = JSON.parse(JSON.stringify(a.saveState()));
  const b = new Psg();
  b.loadState(snap);
  assert.equal(b.lowPassHz, 5000);
  assert.equal(b.nonlinearDac, true);
  assert.equal(b.filterMono, a.filterMono);
  assert.equal(b.filterLeft, a.filterLeft);
  assert.equal(b.filterRight, a.filterRight);
  for (let i = 0; i < 5; i++) {
    assert.equal(a.sampleMono(44100), b.sampleMono(44100));
    assert.deepEqual(a.sampleStereo(44100), b.sampleStereo(44100));
  }
  const linear = new Psg({ nonlinearDac: false, lowPassHz: 0 });
  const lb = new Psg();
  lb.loadState(JSON.parse(JSON.stringify(linear.saveState())));
  assert.equal(lb.nonlinearDac, false);
});

test('SMS/GG: accumulateSamples uses filtered nonlinear PSG output', () => {
  const rom = new Uint8Array(0x8000);
  rom.fill(0x00);

  // SMS mono: DC step on channel 0, low-pass starts below 0.25 and converges.
  const sms = new Sms(rom, { sampleRate: 8000, psgLowPassHz: 2000 });
  sms.psg.write(0x90); // ch0 full volume
  let guard = 0;
  while (sms.sampleBuffer.length < 400 && guard++ < 100000) sms.step();
  const mono = sms.drainSamples();
  assert.ok(mono.length >= 400);
  for (const v of mono) assert.ok(Number.isFinite(v) && Math.abs(v) <= 1);
  assert.ok(mono[0] > 0 && mono[0] < 0.25);
  assert.ok(Math.abs(mono[mono.length - 1] - 0.25) < 1e-3);
  assert.ok(sms.psg.nonlinearDac === true);

  // GG stereo: channel 0 routed left only; right stays silent, left smooths.
  const gg = new Sms(rom, { model: 'gg', sampleRate: 8000, psgLowPassHz: 2000 });
  gg.psg.setStereo(0x10); // ch0 left only
  gg.ioWrite(0x06, 0x10);
  gg.psg.write(0x90);
  guard = 0;
  while (gg.sampleBuffer.length < 800 && guard++ < 100000) gg.step();
  const stereo = gg.drainSamples();
  assert.ok(stereo.length >= 800);
  assert.equal(stereo[1], 0); // first right sample stays 0
  assert.ok(stereo[0] > 0 && stereo[0] < 0.25);
  for (let i = 0; i < stereo.length; i += 2) {
    assert.ok(Number.isFinite(stereo[i]) && Math.abs(stereo[i]) <= 1);
    assert.equal(stereo[i + 1], 0);
  }
  assert.ok(Math.abs(stereo[stereo.length - 2] - 0.25) < 1e-3);

  // Linear DAC option reaches the same DC value on the first sample (no filter
  // beyond the cutoff-off mode): first sample equals raw mix.
  const lin = new Sms(rom, { sampleRate: 8000, psgLowPassHz: 0, psgNonlinearDac: false });
  assert.equal(lin.psg.nonlinearDac, false);
  assert.equal(lin.psg.lowPassHz, 0);
  lin.psg.write(0x90);
  guard = 0;
  while (lin.sampleBuffer.length < 1 && guard++ < 1000) lin.step();
  assert.equal(lin.drainSamples()[0], 0.25);
});
