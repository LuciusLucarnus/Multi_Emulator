import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MIXER_PULSE_TABLE, MIXER_TND_TABLE, MIXER_DMC_TABLE, MIXER_DMC_FULL,
  MIXER_PCM_FULL_SWING, MIXER_PCM_UNITS, MIXER_MAX_TND_INDEX,
  NES_APU_MIXER_MODEL, MMC5_AUDIO_ANALOG, mixChannels,
} from '../../systems/nes/index.js';

function pulseFormula(n) {
  return n === 0 ? 0 : 95.52 / (8128 / n + 100);
}
function tndLookupFormula(n) {
  return n === 0 ? 0 : 163.67 / (24329 / n + 100);
}
// Exact NESdev APU_Mixer (blargg DAC measurement) formula.
function tndExact(triangle, noise, dmc) {
  const sum = triangle / 8227 + noise / 12241 + dmc / 22638;
  return sum === 0 ? 0 : 159.79 / (1 / sum + 100);
}

test('Round 51 NES analog pins: pulse/TND lookup tables match NESdev APU_Mixer', () => {
  assert.equal(MIXER_MAX_TND_INDEX, 202);
  assert.equal(MIXER_PULSE_TABLE.length, 61);
  assert.equal(MIXER_TND_TABLE.length, 204);
  assert.equal(MIXER_PULSE_TABLE[0], 0);
  assert.equal(MIXER_TND_TABLE[0], 0);
  for (let n = 1; n <= 30; n++) {
    assert.ok(Math.abs(MIXER_PULSE_TABLE[n] - pulseFormula(n)) < 1e-15, `pulse ${n}`);
    assert.ok(Math.abs(MIXER_PULSE_TABLE[n + 30] - pulseFormula(n + 30)) < 1e-15, `pulse ${n + 30}`);
  }
  for (let n = 1; n <= 202; n++) {
    assert.ok(Math.abs(MIXER_TND_TABLE[n] - tndLookupFormula(n)) < 1e-15, `TND ${n}`);
  }
  // The lookup approximation stays within 5% of the exact nonlinear formula
  // for single channels and full-scale combinations.
  const samples = [
    [0, 0, 0], [15, 0, 0], [0, 15, 0], [0, 0, 127],
    [15, 15, 0], [15, 0, 127], [0, 15, 127], [15, 15, 127],
    [1, 0, 0], [0, 1, 0], [0, 0, 1],
  ];
  for (const [tri, noise, dmc] of samples) {
    const exact = tndExact(tri, noise, dmc);
    const lookup = MIXER_TND_TABLE[3 * tri + 2 * noise + dmc];
    if (exact === 0) {
      assert.equal(lookup, 0);
      continue;
    }
    const rel = Math.abs(lookup - exact) / exact;
    assert.ok(rel < 0.05, `TND [${tri},${noise},${dmc}] lookup ${lookup} exact ${exact} rel ${rel}`);
  }
});

test('Round 51 NES analog pins: DMC level table 0..127 from the TND lookup', () => {
  assert.equal(MIXER_PCM_UNITS, 254);
  assert.equal(MIXER_DMC_TABLE.length, 128);
  assert.equal(MIXER_DMC_TABLE[0], 0);
  assert.equal(MIXER_DMC_TABLE[127], MIXER_DMC_FULL);
  assert.equal(MIXER_PCM_FULL_SWING, 2 * MIXER_DMC_FULL);
  assert.ok(Object.isFrozen(MIXER_DMC_TABLE));
  let previous = -1;
  for (let n = 0; n < 128; n++) {
    assert.equal(MIXER_DMC_TABLE[n], tndLookupFormula(n), `DMC step ${n}`);
    assert.equal(MIXER_DMC_TABLE[n], MIXER_TND_TABLE[n], `DMC step ${n} equals TND[${n}]`);
    assert.ok(MIXER_DMC_TABLE[n] >= previous, `monotonic at ${n}`);
    previous = MIXER_DMC_TABLE[n];
    // mixChannels with DMC only reproduces the same table entry.
    assert.equal(mixChannels(0, 0, 0, 0, n), MIXER_DMC_TABLE[n], `mixChannels DMC ${n}`);
  }
  // Exact NESdev DMC coefficient is 22638; the lookup table's 24329/n is the
  // documented approximation (within 5%).
  const exactFull = tndExact(0, 0, 127);
  assert.ok(Math.abs(MIXER_DMC_FULL - exactFull) / exactFull < 0.05);
});

test('Round 51 NES analog pins: MMC5 polarity, PCM weight and analog model labels', () => {
  // Both MMC5 pulses share the APU pulse curve and are subtracted.
  assert.equal(mixChannels(15, 15, 0, 0, 0, 0, 15, 15), 0);
  assert.equal(mixChannels(0, 0, 0, 0, 0, 0, 15, 0), -MIXER_PULSE_TABLE[15]);
  assert.equal(mixChannels(0, 0, 0, 0, 0, 0, 15, 15), -MIXER_PULSE_TABLE[30]);
  assert.equal(mixChannels(10, 0, 0, 0, 0, 0, 10, 0), 0);

  // PCM is inverted and linear at 2x the full DMC swing (255 = full scale).
  for (let pcm = 0; pcm <= 255; pcm += 17) {
    const out = mixChannels(0, 0, 0, 0, 0, pcm);
    const expected = -(pcm / 255) * 2 * MIXER_DMC_FULL;
    assert.ok(Math.abs(out - expected) < 1e-15, `PCM ${pcm}`);
  }
  assert.ok(Math.abs(mixChannels(0, 0, 0, 0, 0, 255) + MIXER_PCM_FULL_SWING) < 1e-15);

  // Model/source metadata: digital pins are marked pinned, analog is a model.
  assert.match(NES_APU_MIXER_MODEL.source, /NESdev APU_Mixer/);
  for (const key of ['pulseTable', 'tndTable', 'dmcLevelTable', 'mmc5PulsePolarity', 'mmc5PcmWeight']) {
    assert.equal(NES_APU_MIXER_MODEL.digital[key].kind, 'pinned', key);
    assert.ok(NES_APU_MIXER_MODEL.digital[key].source.length > 5, `${key} source`);
    assert.ok(NES_APU_MIXER_MODEL.digital[key].formula.length > 5, `${key} formula`);
  }
  assert.equal(NES_APU_MIXER_MODEL.analog.kind, 'model');
  assert.match(NES_APU_MIXER_MODEL.analog.note, /modelled|model/i);
  assert.equal(MMC5_AUDIO_ANALOG.modelled, false, 'MMC5 board network remains an explicit model boundary');
  assert.equal(MMC5_AUDIO_ANALOG.pinDac, 2);
  assert.equal(MMC5_AUDIO_ANALOG.rDacSeriesOhms, 15000);
});
