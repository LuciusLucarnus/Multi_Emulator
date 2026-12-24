import test from 'node:test';
import assert from 'node:assert/strict';
import { Psg, ATTENUATION_TABLE } from '../../systems/sms/Psg.js';

test('PSG: attenuation table and 16-level volume envelope', () => {
  assert.deepEqual(ATTENUATION_TABLE, [
    32767, 26028, 20675, 16422, 13045, 10362, 8231, 6568,
    5193, 4125, 3277, 2603, 2067, 1642, 1304, 0
  ]);
  const psg = new Psg();
  // Reset: all channels muted (attenuation 15)
  for (let ch = 0; ch < 4; ch++) assert.equal(psg.volume[ch], 15);
  psg.step(1000);
  assert.equal(psg.mix(), 0);
  // Set volume level 0 on channel 0 -> full level
  psg.write(0x90);
  assert.equal(psg.volume[0], 0);
  assert.equal(psg.channelLevel(0), 1);
  // Volume data byte form (bit7=0, low nibble used)
  psg.write(0x95);
  assert.equal(psg.volume[0], 5);
  assert.ok(Math.abs(psg.channelLevel(0) - 10362 / 32767) < 1e-9);
  // Step volume down to silence (software envelope using attenuation levels)
  for (let v = 6; v <= 15; v++) {
    psg.write(0x90 | v);
    assert.equal(psg.volume[0], v);
  }
  assert.equal(psg.channelLevel(0), 0);
  psg.step(1000);
  assert.equal(psg.mix(), 0);
});

test('PSG: tone registers (latch + data bytes) and square wave period for 3 channels', () => {
  const psg = new Psg();
  // Channel 0: latch tone low nibble $C, data high 6 bits $1F -> 10-bit $1FC
  psg.write(0x80 | 0x0c);
  psg.write(0x1f);
  assert.equal(psg.tone[0], 0x1fc);
  // Channel 1: $A0 latch low 0, data $15 -> $150
  psg.write(0xa0);
  psg.write(0x15);
  assert.equal(psg.tone[1], 0x150);
  // Channel 2: $C3 latch low 3, data $2A -> $2A3
  psg.write(0xc3);
  psg.write(0x2a);
  assert.equal(psg.tone[2], 0x2a3);

  // Square wave timing: N=4 toggles every N PSG ticks (N*16 CPU cycles)
  const p = new Psg();
  p.write(0x84); // ch0 tone low nibble 4
  p.write(0x00); // high 6 bits 0 -> tone = 4
  p.write(0x90); // ch0 volume 0
  assert.equal(p.tone[0], 4);
  assert.equal(p.toneOutput[0], 1);
  p.step(16 * 4 - 1); // 3 ticks
  assert.equal(p.toneOutput[0], -1); // toggled on first tick, next toggle after 4 ticks
  p.step(1); // 4th tick
  assert.equal(p.toneOutput[0], -1);
  p.step(16); // 5th tick toggles back
  assert.equal(p.toneOutput[0], 1);
  assert.ok(p.mix() > 0);

  // Period 0 produces DC +1 (PCM mode), period 1 toggles on every tick.
  const dc = new Psg();
  dc.write(0x80); dc.write(0x00); dc.write(0x90); // tone 0, volume 0
  for (let i = 0; i < 100; i++) dc.step(256);
  assert.equal(dc.toneOutput[0], 1);
  assert.ok(dc.mix() > 0);
  const one = new Psg();
  one.write(0x81); one.write(0x90); // tone 1, volume 0
  assert.equal(one.tone[0], 1);
  for (let i = 0; i < 10; i++) {
    one.step(16);
    assert.equal(one.toneOutput[0], (i & 1) ? 1 : -1);
  }

  // Clock division: 15 cycles do not advance a tick, 16 do
  const c = new Psg();
  c.write(0x84); c.write(0x00); c.write(0x90);
  const before = c.toneCounter[0];
  c.step(15);
  assert.equal(c.toneCounter[0], before);
  c.step(1);
  assert.equal(c.toneCounter[0], 4);
});

test('PSG: noise channel LFSR (white/periodic), rates and reset', () => {
  const psg = new Psg();
  assert.equal(psg.noisePeriod(), 0x10);
  psg.write(0xe4); // noise latch: white noise (bit2=1), rate 0 (+ bit? data=4 -> mode 1, rate 00)
  assert.equal(psg.noise, 4);
  assert.equal(psg.lfsr, 0x8000);
  psg.write(0xf0); // noise volume 0
  assert.equal(psg.volume[3], 0);
  psg.step(16 * 0x10 * 40); // 40 noise periods = 20 LFSR shifts (half rate)
  assert.notEqual(psg.lfsr, 0x8000);
  const whiteState = psg.lfsr;

  // Periodic noise (bit2=0)
  const per = new Psg();
  per.write(0xe0); // periodic, rate 0, LFSR reset
  assert.equal(per.noise, 0);
  per.step(16 * 0x10 * 40);
  const periodicState = per.lfsr;
  assert.notEqual(periodicState, whiteState);
  // Writing the noise register resets the LFSR
  per.write(0xe0);
  assert.equal(per.lfsr, 0x8000);

  // Rate selections: 00=$10, 01=$20, 10=$40, 11=tone2 period (or 1)
  psg.write(0xe1); assert.equal(psg.noisePeriod(), 0x20);
  psg.write(0xe2); assert.equal(psg.noisePeriod(), 0x40);
  psg.tone[2] = 0x123;
  psg.write(0xe3); assert.equal(psg.noisePeriod(), 0x123);
  psg.tone[2] = 0;
  assert.equal(psg.noisePeriod(), 0);

  // Noise output mixes into channel 3
  const n = new Psg();
  n.write(0xe4); n.write(0xf0);
  n.step(16 * 0x10 * 2);
  assert.ok(n.mix() !== 0);
});

test('PSG: Game Gear stereo register routes channels left/right', () => {
  const psg = new Psg();
  assert.equal(psg.stereo, 0xff);
  psg.write(0x84); psg.write(0x00); psg.write(0x90); // ch0 loud square
  psg.write(0xa4); psg.write(0x00); psg.write(0xb0); // ch1 loud square
  psg.step(16 * 100);
  // Right only channel 0 (bit 0), left only channel 1 (bit 5)
  psg.setStereo((1 << 5) | (1 << 0));
  assert.equal(psg.stereo, 0x21);
  const s = psg.mixStereo();
  assert.ok(s.left !== 0);
  assert.ok(s.right !== 0);
  // Left silent route: only right channel 0 enabled
  psg.setStereo(0x01);
  const s2 = psg.mixStereo();
  assert.equal(s2.left, 0);
  assert.ok(s2.right !== 0);
  // Right silent route: only left channel 0 enabled
  psg.setStereo(0x10);
  const s3 = psg.mixStereo();
  assert.ok(s3.left !== 0);
  assert.equal(s3.right, 0);
  // Mono mix is average of left and right
  psg.setStereo(0x21);
  const st = psg.mixStereo();
  assert.ok(Math.abs(psg.mix() - (st.left + st.right) / 2) < 1e-9);
  // All off
  psg.setStereo(0x00);
  assert.equal(psg.mix(), 0);
});
