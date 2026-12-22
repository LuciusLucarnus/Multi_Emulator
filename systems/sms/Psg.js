// SN76489 PSG (SMS / Game Gear): 3 square channels + 16-bit LFSR noise channel,
// 4-bit attenuation per channel, Game Gear stereo register.
// Clocks per CPU T-state: the PSG has an internal /16 divider, so one chip tick
// happens every 16 T-states. The 4-bit attenuation follows the datasheet's
// 2 dB-per-step table (0 = full volume, 15 = silence).
// Note: the SN76489 has no ADSR hardware. "Envelopes" are the 4-bit attenuation
// levels (16 steps, table below), driven by software writing the volume register.
// Round 5 adds an optional nonlinear DAC curve per channel and a one-pole low-pass
// filter on the mixed output used by Sms.accumulateSamples().

export const ATTENUATION_TABLE = [
  32767, 26028, 20675, 16422, 13045, 10362, 8231, 6568,
  5193, 4125, 3277, 2603, 2067, 1642, 1304, 0
];

// Sega 16-bit noise LFSR: white noise taps bit 0 and bit 3, periodic noise
// uses bit 0 only. Feedback shifts into bit 15; output is bit 0.
export function lfsrShift(lfsr, white) {
  lfsr &= 0xffff;
  const tap = white ? ((lfsr >> 3) & 1) : 0;
  const feedback = (lfsr & 1) ^ tap;
  return ((lfsr >> 1) | (feedback << 15)) & 0xffff;
}

// Deterministic LFSR test pattern (starting from reset state $8000).
// Odd, monotonic soft-compression curve approximating the nonlinear per-channel
// DAC: 0 -> 0, +/-1 -> +/-1, intermediate levels are pulled upward.
export function dacCurve(v) {
  if (v >= 1) return 1;
  if (v <= -1) return -1;
  return v * (1.5 - 0.5 * v * v);
}

export function lfsrTestPattern(mode = 'white', steps = 16) {
  const white = mode !== 'periodic';
  let lfsr = 0x8000;
  const out = [];
  for (let i = 0; i < steps; i++) {
    lfsr = lfsrShift(lfsr, white);
    out.push((lfsr & 1) ? 1 : -1);
  }
  return out;
}

export class Psg {
  constructor(options = {}) {
    this.lowPassHz = options.lowPassHz ?? 8000;
    this.nonlinearDac = options.nonlinearDac !== false;
    this.reset();
  }

  reset() {
    this.tone = [0, 0, 0];
    this.volume = [15, 15, 15, 15];
    this.noise = 0;
    this.latchedChannel = 0;
    this.latchedType = 0; // 0 = tone/noise, 1 = volume
    this.toneCounter = [0, 0, 0];
    this.toneOutput = [1, 1, 1];
    this.noiseCounter = 0;
    this.lfsr = 0x8000;
    this.noiseOutput = -1;
    this.stereo = 0xff; // GG: bits 0-3 right, bits 4-7 left (1 = channel audible)
    this.clockAcc = 0; // T-states inside the current 16-T PSG tick
    this.tStates = 0;
    this.filterLeft = 0;
    this.filterRight = 0;
    this.filterMono = 0;
  }

  write(value) {
    value &= 0xff;
    if (value & 0x80) {
      this.latchedChannel = (value >> 5) & 3;
      this.latchedType = (value >> 4) & 1;
      const data = value & 0x0f;
      if (this.latchedType === 1) {
        this.volume[this.latchedChannel] = data & 0x0f;
      } else if (this.latchedChannel < 3) {
        const ch = this.latchedChannel;
        this.tone[ch] = (this.tone[ch] & 0x3f0) | (data & 0x0f);
      } else {
        this.noise = data & 0x07;
        this.resetNoise();
      }
    } else {
      const data = value & 0x3f;
      const ch = this.latchedChannel;
      if (this.latchedType === 1) {
        this.volume[ch] = data & 0x0f;
      } else if (ch < 3) {
        this.tone[ch] = (this.tone[ch] & 0x00f) | ((data & 0x3f) << 4);
      } else {
        this.noise = data & 0x07;
        this.resetNoise();
      }
    }
  }

  resetNoise() {
    this.lfsr = 0x8000;
    this.noiseCounter = 0;
    this.noiseOutput = -1;
  }

  setStereo(value) {
    this.stereo = value & 0xff;
  }

  noisePeriod() {
    switch (this.noise & 3) {
      case 0: return 0x10;
      case 1: return 0x20;
      case 2: return 0x40;
      default: return this.tone[2] !== 0 ? this.tone[2] : 1;
    }
  }

  // Current noise mode as a deterministic test pattern without changing state.
  noiseTestPattern(steps = 16) {
    return lfsrTestPattern((this.noise & 4) ? 'white' : 'periodic', steps);
  }

  tick() {
    for (let ch = 0; ch < 3; ch++) {
      const n = this.tone[ch];
      if (n <= 1) {
        this.toneOutput[ch] = 1; // DC output for period 0/1 (PCM mode)
      } else {
        this.toneCounter[ch]--;
        if (this.toneCounter[ch] <= 0) {
          this.toneCounter[ch] = n;
          this.toneOutput[ch] = -this.toneOutput[ch];
        }
      }
    }
    this.noiseCounter--;
    if (this.noiseCounter <= 0) {
      this.noiseCounter = this.noisePeriod();
      this.lfsr = lfsrShift(this.lfsr, (this.noise & 4) !== 0);
      this.noiseOutput = (this.lfsr & 1) ? 1 : -1;
    }
  }

  // Advance one CPU T-state; ticks the PSG every 16 T-states.
  tickTState() {
    this.tStates = (this.tStates + 1) >>> 0;
    this.clockAcc++;
    if (this.clockAcc >= 16) {
      this.clockAcc = 0;
      this.tick();
    }
  }

  stepTStates(tStates) {
    let n = Math.max(0, tStates | 0);
    while (n-- > 0) this.tickTState();
    return tStates;
  }

  step(cpuCycles) {
    return this.stepTStates(cpuCycles);
  }

  channelLevel(ch) {
    return ATTENUATION_TABLE[this.volume[ch] & 0x0f] / 32767;
  }

  channelOutput(ch) {
    const sign = ch < 3 ? this.toneOutput[ch] : this.noiseOutput;
    const level = this.channelLevel(ch < 3 ? ch : 3);
    const linear = sign * level;
    const out = this.nonlinearDac ? dacCurve(linear) : linear;
    return out + 0; // normalize -0 from silenced negative channels
  }

  // Returns the per-side route for one channel: { left, right } booleans.
  channelStereo(ch) {
    ch &= 3;
    return {
      left: (this.stereo & (1 << (ch + 4))) !== 0,
      right: (this.stereo & (1 << ch)) !== 0
    };
  }

  // Channels are mixed independently into left and right; a channel routed to
  // only one side contributes zero to the other side.
  mixStereo() {
    let left = 0, right = 0;
    for (let ch = 0; ch < 4; ch++) {
      const v = this.channelOutput(ch);
      const route = this.channelStereo(ch);
      if (route.left) left += v;
      if (route.right) right += v;
    }
    return { left: (left / 4) + 0, right: (right / 4) + 0 };
  }

  mix() {
    const s = this.mixStereo();
    return (s.left + s.right) / 2 + 0;
  }

  filterAlpha(sampleRate) {
    if (!(this.lowPassHz > 0) || !(sampleRate > 0)) return 1;
    return 1 - Math.exp(-2 * Math.PI * this.lowPassHz / sampleRate);
  }

  // One-pole low-pass filter applied to the stereo mix at the output sample
  // rate. The filter state lives in the PSG and is part of the save state.
  sampleStereo(sampleRate = 44100) {
    const raw = this.mixStereo();
    if (!(this.lowPassHz > 0) || !(sampleRate > 0)) return raw;
    const a = this.filterAlpha(sampleRate);
    this.filterLeft += a * (raw.left - this.filterLeft);
    this.filterRight += a * (raw.right - this.filterRight);
    return { left: this.filterLeft + 0, right: this.filterRight + 0 };
  }

  sampleMono(sampleRate = 44100) {
    const s = this.mixStereo();
    const raw = (s.left + s.right) / 2;
    if (!(this.lowPassHz > 0) || !(sampleRate > 0)) return raw + 0;
    const a = this.filterAlpha(sampleRate);
    this.filterMono += a * (raw - this.filterMono);
    return this.filterMono + 0;
  }

  saveState() {
    return {
      tone: this.tone.slice(), volume: this.volume.slice(), noise: this.noise,
      latchedChannel: this.latchedChannel, latchedType: this.latchedType,
      toneCounter: this.toneCounter.slice(), toneOutput: this.toneOutput.slice(),
      noiseCounter: this.noiseCounter, lfsr: this.lfsr, noiseOutput: this.noiseOutput,
      stereo: this.stereo, clockAcc: this.clockAcc, tStates: this.tStates,
      lowPassHz: this.lowPassHz, nonlinearDac: this.nonlinearDac,
      filterLeft: this.filterLeft, filterRight: this.filterRight, filterMono: this.filterMono
    };
  }
  loadState(s) {
    this.tone = s.tone.slice(); this.volume = s.volume.slice(); this.noise = s.noise;
    this.latchedChannel = s.latchedChannel; this.latchedType = s.latchedType;
    this.toneCounter = s.toneCounter.slice(); this.toneOutput = s.toneOutput.slice();
    this.noiseCounter = s.noiseCounter; this.lfsr = s.lfsr; this.noiseOutput = s.noiseOutput;
    this.stereo = s.stereo; this.clockAcc = s.clockAcc; this.tStates = s.tStates ?? 0;
    this.lowPassHz = s.lowPassHz ?? 8000;
    this.nonlinearDac = s.nonlinearDac !== false;
    this.filterLeft = s.filterLeft ?? 0;
    this.filterRight = s.filterRight ?? 0;
    this.filterMono = s.filterMono ?? 0;
  }
}

export default Psg;
