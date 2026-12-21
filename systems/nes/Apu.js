/**
 * PolyCore – NES 2A03 APU (basic).
 *
 * Implemented:
 * - two pulse channels (duty, envelope, sweep, length counter)
 * - triangle channel (linear counter, length counter, 32-step sequence)
 * - noise channel (envelope, length counter, LFSR)
 * - frame sequencer ($4017, 4-step / 5-step, frame IRQ)
 * - status register ($4015) and a downsampled mono sample buffer
 *
 * Not implemented yet: DMC sample playback (status bit stays 0) and exact
 * hardware frame-sequencer timing (the sequencer uses a uniform 7457-cycle
 * timer; real hardware has slightly different final step intervals).
 * Mixing uses the common nonlinear approximations for pulse and TND.
 */
import { Clock, Timer } from '../../core/Clock.js';
import { NTSC_TIMING } from './Timing.js';

export const DUTY_TABLE = [
  [0, 1, 0, 0, 0, 0, 0, 0],
  [0, 1, 1, 0, 0, 0, 0, 0],
  [0, 1, 1, 1, 1, 0, 0, 0],
  [1, 0, 0, 1, 1, 1, 1, 1],
];

export const LENGTH_TABLE = [
  10, 254, 20, 2, 40, 4, 80, 6, 160, 8, 60, 10, 14, 12, 26, 14,
  12, 16, 24, 18, 48, 20, 96, 22, 192, 24, 72, 26, 16, 28, 32, 30,
];

export const TRIANGLE_SEQUENCE = [
  15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0,
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
];

export const NOISE_PERIOD_TABLE = [4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068];

const FRAME_STEP_CYCLES = 7457;

function setTimerPeriod(timer, period) {
  timer.period = period;
  if (timer.elapsed > period) timer.elapsed = period;
}

export class Envelope {
  constructor() {
    this.start = false;
    this.loop = false;
    this.constant = false;
    this.volume = 0;
    this.divider = 0;
    this.decay = 0;
  }

  write(value) {
    this.loop = (value & 0x20) !== 0;
    this.constant = (value & 0x10) !== 0;
    this.volume = value & 0x0f;
  }

  clock() {
    if (this.start) {
      this.start = false;
      this.decay = 15;
      this.divider = this.volume;
    } else if (this.divider === 0) {
      this.divider = this.volume;
      if (this.decay > 0) this.decay--;
      else if (this.loop) this.decay = 15;
    } else {
      this.divider--;
    }
  }

  get output() {
    return this.constant ? this.volume : this.decay;
  }

  saveState() {
    return {
      start: this.start,
      loop: this.loop,
      constant: this.constant,
      volume: this.volume,
      divider: this.divider,
      decay: this.decay,
    };
  }

  loadState(state) {
    Object.assign(this, state);
  }
}

export class LengthCounter {
  constructor() {
    this.value = 0;
    this.halt = false;
    this.enabled = false;
  }

  load(index) {
    if (this.enabled) this.value = LENGTH_TABLE[index & 0x1f];
  }

  clock() {
    if (!this.halt && this.value > 0) this.value--;
  }

  setEnabled(enabled) {
    this.enabled = !!enabled;
    if (!this.enabled) this.value = 0;
  }

  saveState() {
    return { value: this.value, halt: this.halt, enabled: this.enabled };
  }

  loadState(state) {
    Object.assign(this, state);
  }
}

export class PulseChannel {
  constructor(apu, isChannel1) {
    this.apu = apu;
    this.isChannel1 = isChannel1;
    this.envelope = new Envelope();
    this.length = new LengthCounter();
    this.enabled = false;
    this.duty = 0;
    this.dutyIndex = 0;
    this.period = 0;
    this.sweepEnabled = false;
    this.sweepPeriod = 0;
    this.sweepNegate = false;
    this.sweepShift = 0;
    this.sweepReload = false;
    this.sweepDivider = 0;
    this.muted = true;
    this.timer = apu.clock.addTimer(2, () => this.clockTimer());
  }

  clockTimer() {
    this.dutyIndex = (this.dutyIndex + 1) & 7;
    this.applyPeriod();
  }

  applyPeriod() {
    setTimerPeriod(this.timer, Math.max(1, (this.period + 1) * 2));
    this.updateMute();
  }

  sweepTarget() {
    const change = this.period >> this.sweepShift;
    if (this.sweepNegate) {
      return this.period - change - (this.isChannel1 ? 1 : 0);
    }
    return this.period + change;
  }

  updateMute() {
    if (this.period < 8) {
      this.muted = true;
      return;
    }
    this.muted = this.sweepShift > 0 && this.sweepTarget() > 0x7ff;
  }

  write(reg, value) {
    switch (reg) {
      case 0:
        this.duty = (value >> 6) & 3;
        this.length.halt = (value & 0x20) !== 0;
        this.envelope.write(value);
        break;
      case 1:
        this.sweepEnabled = (value & 0x80) !== 0;
        this.sweepPeriod = (value >> 4) & 7;
        this.sweepNegate = (value & 0x08) !== 0;
        this.sweepShift = value & 7;
        this.sweepReload = true;
        this.updateMute();
        break;
      case 2:
        this.period = (this.period & 0x0700) | value;
        this.applyPeriod();
        break;
      case 3:
        this.period = (this.period & 0x00ff) | ((value & 0x07) << 8);
        this.length.load(value >> 3);
        this.envelope.start = true;
        this.applyPeriod();
        break;
      default:
        break;
    }
  }

  clockEnvelope() {
    this.envelope.clock();
  }

  clockLength() {
    this.length.clock();
  }

  clockSweep() {
    if (this.sweepDivider === 0 && this.sweepEnabled && this.sweepShift > 0 && !this.muted) {
      const target = this.sweepTarget();
      if (target >= 0 && target <= 0x7ff) {
        this.period = target;
        this.applyPeriod();
      }
    }
    if (this.sweepDivider === 0 || this.sweepReload) {
      this.sweepDivider = this.sweepPeriod;
      this.sweepReload = false;
    } else {
      this.sweepDivider--;
    }
  }

  get output() {
    if (!this.enabled || this.length.value === 0 || this.muted) return 0;
    return DUTY_TABLE[this.duty][this.dutyIndex] ? this.envelope.output : 0;
  }

  setEnabled(enabled) {
    this.enabled = !!enabled;
    this.length.setEnabled(this.enabled);
  }

  saveState() {
    return {
      enabled: this.enabled,
      duty: this.duty,
      dutyIndex: this.dutyIndex,
      period: this.period,
      sweepEnabled: this.sweepEnabled,
      sweepPeriod: this.sweepPeriod,
      sweepNegate: this.sweepNegate,
      sweepShift: this.sweepShift,
      sweepReload: this.sweepReload,
      sweepDivider: this.sweepDivider,
      muted: this.muted,
      timerPeriod: this.timer.period,
      timerElapsed: this.timer.elapsed,
      envelope: this.envelope.saveState(),
      length: this.length.saveState(),
    };
  }

  loadState(state) {
    Object.assign(this, {
      enabled: state.enabled,
      duty: state.duty,
      dutyIndex: state.dutyIndex,
      period: state.period,
      sweepEnabled: state.sweepEnabled,
      sweepPeriod: state.sweepPeriod,
      sweepNegate: state.sweepNegate,
      sweepShift: state.sweepShift,
      sweepReload: state.sweepReload,
      sweepDivider: state.sweepDivider,
      muted: state.muted,
    });
    this.envelope.loadState(state.envelope);
    this.length.loadState(state.length);
    this.timer.period = state.timerPeriod;
    this.timer.elapsed = state.timerElapsed;
  }
}

export class TriangleChannel {
  constructor(apu) {
    this.length = new LengthCounter();
    this.enabled = false;
    this.control = false;
    this.linearReloadValue = 0;
    this.linearCounter = 0;
    this.linearReloadFlag = false;
    this.period = 0;
    this.sequenceIndex = 0;
    this.timer = apu.clock.addTimer(1, () => this.clockTimer());
  }

  applyPeriod() {
    setTimerPeriod(this.timer, Math.max(1, this.period + 1));
  }

  clockTimer() {
    const active = this.enabled && this.length.value > 0 && this.linearCounter > 0 && this.period >= 2;
    if (active) this.sequenceIndex = (this.sequenceIndex + 1) & 31;
  }

  clockLinearCounter() {
    if (this.linearReloadFlag) this.linearCounter = this.linearReloadValue;
    else if (this.linearCounter > 0) this.linearCounter--;
    if (!this.control) this.linearReloadFlag = false;
  }

  write(reg, value) {
    switch (reg) {
      case 0:
        this.control = (value & 0x80) !== 0;
        this.length.halt = this.control;
        this.linearReloadValue = value & 0x7f;
        this.linearReloadFlag = true;
        break;
      case 2:
        this.period = (this.period & 0x0700) | value;
        this.applyPeriod();
        break;
      case 3:
        this.period = (this.period & 0x00ff) | ((value & 0x07) << 8);
        this.length.load(value >> 3);
        this.linearReloadFlag = true;
        this.applyPeriod();
        break;
      default:
        break;
    }
  }

  clockLength() {
    this.length.clock();
  }

  get output() {
    if (!this.enabled || this.length.value === 0 || this.linearCounter === 0) return 0;
    return TRIANGLE_SEQUENCE[this.sequenceIndex];
  }

  setEnabled(enabled) {
    this.enabled = !!enabled;
    this.length.setEnabled(this.enabled);
  }

  saveState() {
    return {
      enabled: this.enabled,
      control: this.control,
      linearReloadValue: this.linearReloadValue,
      linearCounter: this.linearCounter,
      linearReloadFlag: this.linearReloadFlag,
      period: this.period,
      sequenceIndex: this.sequenceIndex,
      timerElapsed: this.timer.elapsed,
      length: this.length.saveState(),
    };
  }

  loadState(state) {
    Object.assign(this, {
      enabled: state.enabled,
      control: state.control,
      linearReloadValue: state.linearReloadValue,
      linearCounter: state.linearCounter,
      linearReloadFlag: state.linearReloadFlag,
      period: state.period,
      sequenceIndex: state.sequenceIndex,
    });
    this.length.loadState(state.length);
    this.timer.elapsed = state.timerElapsed;
    this.timer.period = Math.max(1, this.period + 1);
  }
}

export class NoiseChannel {
  constructor(apu) {
    this.envelope = new Envelope();
    this.length = new LengthCounter();
    this.enabled = false;
    this.mode = false;
    this.periodIndex = 0;
    this.lfsr = 1;
    this.timer = apu.clock.addTimer(NOISE_PERIOD_TABLE[0], () => this.clockTimer());
  }

  applyPeriod() {
    setTimerPeriod(this.timer, NOISE_PERIOD_TABLE[this.periodIndex & 0x0f]);
  }

  clockTimer() {
    const tap = this.mode ? 6 : 1;
    const feedback = (this.lfsr & 1) ^ ((this.lfsr >> tap) & 1);
    this.lfsr = (this.lfsr >> 1) | (feedback << 14);
  }

  write(reg, value) {
    switch (reg) {
      case 0:
        this.length.halt = (value & 0x20) !== 0;
        this.envelope.write(value);
        break;
      case 2:
        this.mode = (value & 0x80) !== 0;
        this.periodIndex = value & 0x0f;
        this.applyPeriod();
        break;
      case 3:
        this.length.load(value >> 3);
        this.envelope.start = true;
        this.lfsr = 1;
        break;
      default:
        break;
    }
  }

  clockEnvelope() {
    this.envelope.clock();
  }

  clockLength() {
    this.length.clock();
  }

  get output() {
    if (!this.enabled || this.length.value === 0 || (this.lfsr & 1) !== 0) return 0;
    return this.envelope.output;
  }

  setEnabled(enabled) {
    this.enabled = !!enabled;
    this.length.setEnabled(this.enabled);
  }

  saveState() {
    return {
      enabled: this.enabled,
      mode: this.mode,
      periodIndex: this.periodIndex,
      lfsr: this.lfsr,
      timerElapsed: this.timer.elapsed,
      envelope: this.envelope.saveState(),
      length: this.length.saveState(),
    };
  }

  loadState(state) {
    Object.assign(this, {
      enabled: state.enabled,
      mode: state.mode,
      periodIndex: state.periodIndex,
      lfsr: state.lfsr,
    });
    this.envelope.loadState(state.envelope);
    this.length.loadState(state.length);
    this.timer.elapsed = state.timerElapsed;
    this.applyPeriod();
  }
}

export class Apu {
  /**
   * @param {{sampleRate?: number, timing?: object, maxBufferedSamples?: number}} [options]
   */
  constructor(options = {}) {
    this.timing = options.timing ?? NTSC_TIMING;
    this.sampleRate = options.sampleRate ?? 44100;
    if (!(this.sampleRate > 0)) throw new RangeError('APU sampleRate must be > 0');
    this.maxBufferedSamples = options.maxBufferedSamples ?? 48000;

    this.clock = new Clock(this.timing.cpuFrequency);
    this.pulse1 = new PulseChannel(this, true);
    this.pulse2 = new PulseChannel(this, false);
    this.triangle = new TriangleChannel(this);
    this.noise = new NoiseChannel(this);
    this.frameTimer = this.clock.addTimer(FRAME_STEP_CYCLES, () => this.clockFrameSequencer());
    this.sampleTimer = this.clock.addTimer(this.timing.cpuFrequency / this.sampleRate, () => this.pushSample());
    this.sampleBuffer = [];
    this.reset();
  }

  reset() {
    this.clock.reset();
    this.frameMode5 = false;
    this.frameIrqInhibit = false;
    this.frameIrq = false;
    this.frameStep = 0;
    this.sampleBuffer.length = 0;

    const freshPulse = (channel) => {
      channel.enabled = false;
      channel.duty = 0;
      channel.dutyIndex = 0;
      channel.period = 0;
      channel.sweepEnabled = false;
      channel.sweepPeriod = 0;
      channel.sweepNegate = false;
      channel.sweepShift = 0;
      channel.sweepReload = false;
      channel.sweepDivider = 0;
      channel.muted = true;
      channel.envelope = new Envelope();
      channel.length = new LengthCounter();
      setTimerPeriod(channel.timer, 2);
    };
    freshPulse(this.pulse1);
    freshPulse(this.pulse2);

    this.triangle.enabled = false;
    this.triangle.control = false;
    this.triangle.linearReloadValue = 0;
    this.triangle.linearCounter = 0;
    this.triangle.linearReloadFlag = false;
    this.triangle.period = 0;
    this.triangle.sequenceIndex = 0;
    this.triangle.length = new LengthCounter();
    setTimerPeriod(this.triangle.timer, 1);

    this.noise.enabled = false;
    this.noise.mode = false;
    this.noise.periodIndex = 0;
    this.noise.lfsr = 1;
    this.noise.envelope = new Envelope();
    this.noise.length = new LengthCounter();
    setTimerPeriod(this.noise.timer, NOISE_PERIOD_TABLE[0]);
  }

  /** True when the APU asserts the CPU IRQ line. */
  get irqLine() {
    return this.frameIrq && !this.frameIrqInhibit;
  }

  /** Advance the APU by a number of CPU cycles. */
  step(cycles) {
    if (cycles > 0) this.clock.tick(cycles);
  }

  writeReg(address, value) {
    value &= 0xff;
    if (address >= 0x4000 && address <= 0x4003) {
      this.pulse1.write(address - 0x4000, value);
    } else if (address >= 0x4004 && address <= 0x4007) {
      this.pulse2.write(address - 0x4004, value);
    } else if (address >= 0x4008 && address <= 0x400b) {
      this.triangle.write(address - 0x4008, value);
    } else if (address >= 0x400c && address <= 0x400f) {
      this.noise.write(address - 0x400c, value);
    } else if (address === 0x4015) {
      this.writeStatus(value);
    } else if (address === 0x4017) {
      this.writeFrameCounter(value);
    }
  }

  writeStatus(value) {
    this.pulse1.setEnabled((value & 0x01) !== 0);
    this.pulse2.setEnabled((value & 0x02) !== 0);
    this.triangle.setEnabled((value & 0x04) !== 0);
    this.noise.setEnabled((value & 0x08) !== 0);
    // DMC (bit 4) is not implemented.
  }

  readStatus() {
    let result = 0;
    if (this.pulse1.length.value > 0) result |= 0x01;
    if (this.pulse2.length.value > 0) result |= 0x02;
    if (this.triangle.length.value > 0) result |= 0x04;
    if (this.noise.length.value > 0) result |= 0x08;
    if (this.frameIrq) result |= 0x40;
    this.frameIrq = false;
    return result;
  }

  writeFrameCounter(value) {
    this.frameMode5 = (value & 0x80) !== 0;
    this.frameIrqInhibit = (value & 0x40) !== 0;
    if (this.frameIrqInhibit) this.frameIrq = false;
    this.frameStep = 0;
    this.frameTimer.reset();
    if (this.frameMode5) {
      this.clockQuarterFrame();
      this.clockHalfFrame();
    }
  }

  clockFrameSequencer() {
    this.frameStep++;
    if (this.frameMode5) {
      if (this.frameStep === 1) this.clockQuarterFrame();
      else if (this.frameStep === 2) this.clockHalfFrame();
      else if (this.frameStep === 3) this.clockQuarterFrame();
      else if (this.frameStep === 5) {
        this.clockQuarterFrame();
        this.clockHalfFrame();
        this.frameStep = 0;
      }
    } else {
      if (this.frameStep === 1) this.clockQuarterFrame();
      else if (this.frameStep === 2) this.clockHalfFrame();
      else if (this.frameStep === 3) this.clockQuarterFrame();
      else if (this.frameStep === 4) {
        this.clockQuarterFrame();
        this.clockHalfFrame();
        if (!this.frameIrqInhibit) this.frameIrq = true;
      } else if (this.frameStep === 5) {
        this.frameStep = 0;
      }
    }
  }

  clockQuarterFrame() {
    this.pulse1.clockEnvelope();
    this.pulse2.clockEnvelope();
    this.triangle.clockLinearCounter();
    this.noise.clockEnvelope();
  }

  clockHalfFrame() {
    this.pulse1.clockLength();
    this.pulse2.clockLength();
    this.triangle.clockLength();
    this.noise.clockLength();
    this.pulse1.clockSweep();
    this.pulse2.clockSweep();
  }

  /** Current mixed output, roughly 0..1. */
  mix() {
    const pulse = this.pulse1.output + this.pulse2.output;
    const pulseOut = pulse === 0 ? 0 : 95.88 / (8128 / pulse + 100);
    const tnd = this.triangle.output / 8227 + this.noise.output / 12241;
    const tndOut = tnd === 0 ? 0 : 159.79 / (1 / tnd + 100);
    return pulseOut + tndOut;
  }

  pushSample() {
    this.sampleBuffer.push(this.mix());
    if (this.sampleBuffer.length > this.maxBufferedSamples) {
      this.sampleBuffer.splice(0, this.sampleBuffer.length - this.maxBufferedSamples);
    }
  }

  /** Return and clear all buffered audio samples (Float32Array). */
  drainSamples() {
    const out = Float32Array.from(this.sampleBuffer);
    this.sampleBuffer.length = 0;
    return out;
  }

  saveState() {
    return {
      clockCycles: this.clock.cycles,
      frameMode5: this.frameMode5,
      frameIrqInhibit: this.frameIrqInhibit,
      frameIrq: this.frameIrq,
      frameStep: this.frameStep,
      frameTimerElapsed: this.frameTimer.elapsed,
      sampleTimerElapsed: this.sampleTimer.elapsed,
      pulse1: this.pulse1.saveState(),
      pulse2: this.pulse2.saveState(),
      triangle: this.triangle.saveState(),
      noise: this.noise.saveState(),
    };
  }

  loadState(state) {
    this.clock.cycles = state.clockCycles;
    this.frameMode5 = state.frameMode5;
    this.frameIrqInhibit = state.frameIrqInhibit;
    this.frameIrq = state.frameIrq;
    this.frameStep = state.frameStep;
    this.frameTimer.elapsed = state.frameTimerElapsed;
    this.frameTimer.period = FRAME_STEP_CYCLES;
    this.sampleTimer.elapsed = state.sampleTimerElapsed;
    this.sampleTimer.period = this.timing.cpuFrequency / this.sampleRate;
    this.pulse1.loadState(state.pulse1);
    this.pulse2.loadState(state.pulse2);
    this.triangle.loadState(state.triangle);
    this.noise.loadState(state.noise);
    this.sampleBuffer.length = 0;
  }
}

export { Timer };
