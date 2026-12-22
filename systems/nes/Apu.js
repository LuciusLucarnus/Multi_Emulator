/**
 * PolyCore – NES 2A03 APU.
 *
 * Implemented:
 * - two pulse channels (duty, envelope, sweep unit, length counter)
 * - triangle channel (linear counter, length counter, 32-step sequence)
 * - noise channel (envelope, length counter, LFSR)
 * - DMC channel (sample fetch through the CPU bus, delta playback, loop, IRQ)
 * - frame sequencer ($4017, exact 4-step / 5-step event schedule, frame IRQ)
 * - status register ($4015) and a downsampled mono sample buffer
 *
 * Mixing uses the Nesdev nonlinear formulas for pulse and TND (with the DMC
 * level included in the TND term), without the analog high-/low-pass filters.
 *
 * Frame counter writes take effect after the hardware reset delay (3 or 4 CPU
 * cycles, depending on APU phase); the 4-step frame IRQ flag pulses across
 * the final three CPU cycles and reading $4015 clears only the frame flag.
 * DMC fetches go through a scheduled DMA transaction (load/reload alignment),
 * not through a synchronous memory read, and expose their CPU stall cycles.
 *
 * Known simplifications: CPU bus cycles are not exposed to the APU, so DMC
 * halt alignment uses CPU cycle parity rather than the exact CPU read/write
 * cycle type, and DMC DMA/OAM DMA overlap and register-conflict side effects
 * are not modelled.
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

/** NTSC DMC playback rate periods in CPU cycles. */
export const DMC_RATE_TABLE = [428, 380, 340, 320, 286, 254, 226, 214, 190, 160, 142, 128, 106, 84, 72, 54];

// Frame sequencer nominal event times (CPU cycles from the start of a
// sequencer run, as listed by Nesdev). Writes to $4017 shift the first step
// by the 3/4-cycle reset delay plus the APU phase alignment below.
export const FRAME_SEQUENCER_4_STEP = Object.freeze([7457, 14913, 22371, 29829]);
export const FRAME_SEQUENCER_4_STEP_PERIOD = 29830;
export const FRAME_SEQUENCER_5_STEP = Object.freeze([7457, 14913, 22371, 37281]);
export const FRAME_SEQUENCER_5_STEP_PERIOD = 37282;

// Event-to-event intervals starting at step 1. The 4-step sequence sums to
// 29830 CPU cycles, the 5-step sequence to 37282 (NTSC timing).
const FRAME_INTERVALS_4 = [7456, 7458, 7458, 7458];
const FRAME_INTERVALS_5 = [7456, 7458, 7456, 7454, 7458];

/**
 * Nesdev nonlinear APU mixer, exposed for tests and callers. The optional
 * sixth argument is an external 8-bit PCM channel (MMC5 $5011) added to the
 * TND term with the same full-scale weight as the 7-bit DMC level. The
 * optional seventh and eighth arguments are the two MMC5 pulse outputs
 * (0..15 each); they join the pulse sum with the same weight as the APU
 * pulse channels. Calls with five or six arguments are unchanged.
 */
export function mixChannels(pulse1, pulse2, triangle, noise, dmc, pcm = 0, mmc5Pulse1 = 0, mmc5Pulse2 = 0) {
  const pulse = pulse1 + pulse2 + mmc5Pulse1 + mmc5Pulse2;
  const pulseOut = pulse === 0 ? 0 : 95.88 / (8128 / pulse + 100);
  const tnd = triangle / 8227 + noise / 12241 + dmc / 22638 + ((pcm & 0xff) / 255) * (127 / 22638);
  const tndOut = tnd === 0 ? 0 : 159.79 / (1 / tnd + 100);
  return pulseOut + tndOut;
}

export const MIXER_PULSE_SCALE = 8128;
export const MIXER_TND_TRIANGLE_SCALE = 8227;
export const MIXER_TND_NOISE_SCALE = 12241;
export const MIXER_TND_DMC_SCALE = 22638;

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

  /** Load a length table entry; ignored while the channel is disabled. */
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

export class SweepUnit {
  constructor(isChannel1) {
    this.isChannel1 = isChannel1;
    this.enabled = false;
    this.period = 0;
    this.negate = false;
    this.shift = 0;
    this.reload = false;
    this.divider = 0;
  }

  write(value) {
    this.enabled = (value & 0x80) !== 0;
    this.period = (value >> 4) & 7;
    this.negate = (value & 0x08) !== 0;
    this.shift = value & 7;
    this.reload = true;
  }

  /** Target period for the current shift/negate settings (clamped at 0). */
  target(period) {
    const change = period >> this.shift;
    const target = this.negate ? period - change - (this.isChannel1 ? 1 : 0) : period + change;
    return Math.max(0, target);
  }

  /** True when the sweep unit silences the channel for this period. */
  isMuting(period) {
    return period < 8 || this.target(period) > 0x7ff;
  }

  /**
   * Clock the sweep unit on a half frame.
   * @param {number} period current pulse period
   * @returns {number} the new period (unchanged if no update happened)
   */
  clock(period) {
    let next = period;
    if (this.divider === 0 && this.enabled && this.shift > 0 && !this.isMuting(period)) {
      next = this.target(period);
    }
    if (this.divider === 0 || this.reload) {
      this.divider = this.period;
      this.reload = false;
    } else {
      this.divider--;
    }
    return next;
  }

  saveState() {
    return {
      isChannel1: this.isChannel1,
      enabled: this.enabled,
      period: this.period,
      negate: this.negate,
      shift: this.shift,
      reload: this.reload,
      divider: this.divider,
    };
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
    this.sweep = new SweepUnit(isChannel1);
    this.enabled = false;
    this.duty = 0;
    this.dutyIndex = 0;
    this.period = 0;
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
    return this.sweep.target(this.period);
  }

  updateMute() {
    this.muted = this.sweep.isMuting(this.period);
  }

  write(reg, value) {
    switch (reg) {
      case 0:
        this.duty = (value >> 6) & 3;
        this.length.halt = (value & 0x20) !== 0;
        this.envelope.write(value);
        break;
      case 1:
        this.sweep.write(value);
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
        this.dutyIndex = 0; // writing $4003/$4007 resets the duty sequencer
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
    const next = this.sweep.clock(this.period);
    if (next !== this.period) {
      this.period = next;
      this.applyPeriod();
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
      muted: this.muted,
      timerPeriod: this.timer.period,
      timerElapsed: this.timer.elapsed,
      envelope: this.envelope.saveState(),
      length: this.length.saveState(),
      sweep: this.sweep.saveState(),
    };
  }

  loadState(state) {
    Object.assign(this, {
      enabled: state.enabled,
      duty: state.duty,
      dutyIndex: state.dutyIndex,
      period: state.period,
      muted: state.muted,
    });
    this.envelope.loadState(state.envelope);
    this.length.loadState(state.length);
    if (state.sweep) {
      this.sweep.loadState(state.sweep);
    } else {
      // Backwards compatibility with Runde-1 save states.
      this.sweep.enabled = state.sweepEnabled;
      this.sweep.period = state.sweepPeriod;
      this.sweep.negate = state.sweepNegate;
      this.sweep.shift = state.sweepShift;
      this.sweep.reload = state.sweepReload;
      this.sweep.divider = state.sweepDivider;
    }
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

export class DmcChannel {
  constructor(apu) {
    this.apu = apu;
    this.timer = apu.clock.addTimer(DMC_RATE_TABLE[0], () => this.clockTimer());
    this.reset();
  }

  reset() {
    this.enabled = false;
    this.irqEnabled = false;
    this.loop = false;
    this.rateIndex = 0;
    this.outputLevel = 0; // 7-bit counter, directly writable via $4011
    this.sampleAddress = 0;
    this.sampleLength = 0;
    this.currentAddress = 0xc000;
    this.bytesRemaining = 0;
    this.bufferValid = false;
    this.sampleBuffer = 0;
    this.shiftRegister = 0;
    this.bitsRemaining = 0;
    this.irqFlag = false;
    // DMC memory-reader DMA transaction. Load DMAs (after $4015) and reload
    // DMAs (after the output unit empties the buffer) schedule separately.
    this.dmaPending = false;
    this.dmaType = null;
    this.dmaReadyAt = null;
    this.dmaActive = false;
    this.dmaFetchAt = null;
    this.lastDmaCycles = 0;
    this.dmaStallCyclesTotal = 0;
    this.timer.period = DMC_RATE_TABLE[0];
    this.timer.elapsed = 0;
  }

  /** Output level sent to the mixer (0..127), even when playback is idle. */
  get output() {
    return this.outputLevel;
  }

  write(reg, value) {
    value &= 0xff;
    switch (reg) {
      case 0: // $4010
        this.irqEnabled = (value & 0x80) !== 0;
        if (!this.irqEnabled) this.irqFlag = false;
        this.loop = (value & 0x40) !== 0;
        this.rateIndex = value & 0x0f;
        setTimerPeriod(this.timer, DMC_RATE_TABLE[this.rateIndex]);
        break;
      case 1: // $4011
        this.outputLevel = value & 0x7f;
        break;
      case 2: // $4012
        this.sampleAddress = value;
        break;
      case 3: // $4013
        this.sampleLength = value;
        break;
      default:
        break;
    }
  }

  cancelDma() {
    this.dmaPending = false;
    this.dmaType = null;
    this.dmaReadyAt = null;
    this.dmaActive = false;
    this.dmaFetchAt = null;
  }

  setEnabled(enabled) {
    if (!enabled) {
      this.enabled = false;
      this.bytesRemaining = 0;
      this.cancelDma();
      return;
    }
    this.enabled = true;
    if (this.bytesRemaining === 0) this.restartSample();
    this.requestBufferFetch('load');
  }

  restartSample() {
    this.currentAddress = 0xc000 + (this.sampleAddress << 6);
    this.bytesRemaining = (this.sampleLength << 4) + 1;
  }

  read(addr) {
    return this.apu.readMemory ? this.apu.readMemory(addr) & 0xff : 0;
  }

  /** Queue a DMC DMA fetch when the sample buffer is empty and bytes remain. */
  requestBufferFetch(type = 'reload') {
    if (!this.enabled || this.bufferValid || this.bytesRemaining === 0) return false;
    if (this.dmaPending || this.dmaActive) return false;
    const now = this.apu.clock.cycles;
    let readyAt;
    if (type === 'load') {
      // The load DMA tries to halt on a get cycle during the 2nd APU cycle
      // after the $4015 write: 3 or 4 CPU cycles later, landing on get.
      const delay = (now & 1) === 0 ? 4 : 3;
      readyAt = now + delay;
    } else {
      // Reload DMAs wait for the next put cycle before starting the halt.
      readyAt = now + ((now & 1) === 0 ? 1 : 2);
    }
    this.dmaPending = true;
    this.dmaType = type;
    this.dmaReadyAt = readyAt;
    this.dmaActive = false;
    this.dmaFetchAt = null;
    return true;
  }

  /** Compatibility helper: request a refill instead of reading synchronously. */
  fillBuffer() {
    return this.requestBufferFetch('reload');
  }

  /** Start the halt/dummy/alignment/get transaction at its scheduled cycle. */
  startDma(at) {
    this.dmaPending = false;
    this.dmaType = null;
    this.dmaReadyAt = null;
    this.dmaActive = true;
    // Get cycles are even CPU cycles in this model. A halt on a get cycle
    // needs halt + dummy + get (3 cycles); a halt on a put cycle needs an
    // extra alignment cycle before the get (4 cycles).
    const getCycle = (at & 1) === 0;
    const cycles = getCycle ? 3 : 4;
    this.dmaFetchAt = at + cycles - 1;
    this.lastDmaCycles = cycles;
    this.dmaStallCyclesTotal += cycles;
    this.apu.cpuStallCycles = (this.apu.cpuStallCycles ?? 0) + cycles;
    return cycles;
  }

  /** Complete the memory read after the DMA stall cycles have elapsed. */
  completeDmaFetch() {
    this.dmaActive = false;
    this.dmaFetchAt = null;
    if (!this.enabled || this.bytesRemaining === 0 || this.bufferValid) return false;
    this.sampleBuffer = this.read(this.currentAddress);
    this.bufferValid = true;
    this.currentAddress++;
    if (this.currentAddress > 0xffff) this.currentAddress = 0x8000;
    this.bytesRemaining--;
    if (this.bytesRemaining === 0) {
      if (this.loop) {
        this.restartSample();
      } else if (this.irqEnabled) {
        this.irqFlag = true;
      }
    }
    return true;
  }

  clockTimer() {
    // Output unit: start a new byte cycle when the shifter is empty. It only
    // checks the 1-byte buffer at timer clocks; a DMA fills it asynchronously.
    if (this.bitsRemaining === 0) {
      if (!this.bufferValid) return;
      this.shiftRegister = this.sampleBuffer;
      this.bufferValid = false;
      this.bitsRemaining = 8;
      if (this.enabled && this.bytesRemaining > 0) this.requestBufferFetch('reload');
    }

    if (this.shiftRegister & 1) {
      if (this.outputLevel < 126) this.outputLevel += 2;
    } else if (this.outputLevel > 1) {
      this.outputLevel -= 2;
    }
    this.shiftRegister >>= 1;
    this.bitsRemaining--;
  }

  saveState() {
    return {
      enabled: this.enabled,
      irqEnabled: this.irqEnabled,
      loop: this.loop,
      rateIndex: this.rateIndex,
      outputLevel: this.outputLevel,
      sampleAddress: this.sampleAddress,
      sampleLength: this.sampleLength,
      currentAddress: this.currentAddress,
      bytesRemaining: this.bytesRemaining,
      bufferValid: this.bufferValid,
      sampleBuffer: this.sampleBuffer,
      shiftRegister: this.shiftRegister,
      bitsRemaining: this.bitsRemaining,
      irqFlag: this.irqFlag,
      dmaPending: this.dmaPending,
      dmaType: this.dmaType,
      dmaReadyAt: this.dmaReadyAt,
      dmaActive: this.dmaActive,
      dmaFetchAt: this.dmaFetchAt,
      lastDmaCycles: this.lastDmaCycles,
      dmaStallCyclesTotal: this.dmaStallCyclesTotal,
      timerPeriod: this.timer.period,
      timerElapsed: this.timer.elapsed,
    };
  }

  loadState(state) {
    const { timerPeriod, timerElapsed, ...fields } = state;
    Object.assign(this, fields);
    this.dmaPending = state.dmaPending ?? false;
    this.dmaType = state.dmaType ?? null;
    this.dmaReadyAt = state.dmaReadyAt ?? null;
    this.dmaActive = state.dmaActive ?? false;
    this.dmaFetchAt = state.dmaFetchAt ?? null;
    this.lastDmaCycles = state.lastDmaCycles ?? 0;
    this.dmaStallCyclesTotal = state.dmaStallCyclesTotal ?? 0;
    this.timer.period = timerPeriod;
    this.timer.elapsed = timerElapsed;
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
    /** Hook for DMC sample fetches, wired by Nes to the CPU bus. */
    this.readMemory = null;
    /** CPU stall cycles reported by DMC DMA transactions, consumed by Nes. */
    this.cpuStallCycles = 0;
    /**
     * Optional external audio callback, wired by Nes for MMC5 audio. It may
     * return a numeric 8-bit PCM level (legacy) or an object
     * `{ pcm, pulse1, pulse2 }` with the PCM level and both MMC5 pulse outputs.
     */
    this.externalAudio = null;
    this.pulse1 = new PulseChannel(this, true);
    this.pulse2 = new PulseChannel(this, false);
    this.triangle = new TriangleChannel(this);
    this.noise = new NoiseChannel(this);
    this.dmc = new DmcChannel(this);
    // The frame sequencer is driven cycle-exactly by Apu.step(), not by a
    // generic Clock timer, so its 3/4-cycle reset delay and the three-cycle
    // IRQ window can be scheduled on exact CPU cycles.
    this.frameTimer = { period: FRAME_SEQUENCER_4_STEP_PERIOD, elapsed: 0 };
    this.sampleTimer = this.clock.addTimer(this.timing.cpuFrequency / this.sampleRate, () => this.pushSample());
    this.sampleBuffer = [];

    const freshPulse = (channel) => {
      channel.enabled = false;
      channel.duty = 0;
      channel.dutyIndex = 0;
      channel.period = 0;
      channel.muted = true;
      channel.envelope = new Envelope();
      channel.length = new LengthCounter();
      channel.sweep = new SweepUnit(channel.isChannel1);
      setTimerPeriod(channel.timer, 2);
    };
    this.freshPulse = freshPulse;
    this.reset();
  }

  reset() {
    this.clock.reset();
    this.frameMode5 = false;
    this.frameIrqInhibit = false;
    this.frameIrq = false;
    this.frameStep = 0;
    this.framePendingValue = null;
    this.framePendingFireAt = null;
    this.frameEventAt = null;
    this.frameIrqPreAt = null;
    this.frameIrqPostAt = null;
    this.frameResetAt = 0;
    this.frameTimerElapsed = 0;
    this.cpuStallCycles = 0;
    this.sampleBuffer.length = 0;

    this.freshPulse(this.pulse1);
    this.freshPulse(this.pulse2);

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

    this.dmc.reset();
    this.frameTimer.period = FRAME_SEQUENCER_4_STEP_PERIOD;
    this.frameTimer.elapsed = 0;
    this.sampleTimer.period = this.timing.cpuFrequency / this.sampleRate;
    this.sampleTimer.elapsed = 0;
    // Power-on acts like a 4-step sequence anchored one cycle past reset so
    // its nominal schedule starts at 7457/14913/22371/29829.
    this.resetFrameSequencer(1, false, { enablePreIrq: false });
  }

  /** True when the APU asserts the CPU IRQ line. */
  get irqLine() {
    return (this.frameIrq && !this.frameIrqInhibit) || this.dmc.irqFlag;
  }

  /** Consume and return CPU stall cycles raised by DMC DMA since the last call. */
  takeCpuStallCycles() {
    const stalls = this.cpuStallCycles;
    this.cpuStallCycles = 0;
    return stalls;
  }

  /** Advance the APU by a number of CPU cycles, processing exact events. */
  step(cycles) {
    if (!(cycles > 0)) return;
    let remaining = cycles;
    let guard = 0;
    while (remaining > 0) {
      const now = this.clock.cycles;
      const target = now + remaining;
      let next = target;
      const consider = (time) => {
        if (Number.isFinite(time) && time > now && time < next) next = time;
      };
      consider(this.framePendingFireAt);
      consider(this.frameEventAt);
      consider(this.frameIrqPreAt);
      consider(this.frameIrqPostAt);
      if (this.dmc.dmaPending) consider(this.dmc.dmaReadyAt);
      if (this.dmc.dmaActive) consider(this.dmc.dmaFetchAt);
      // Split long steps at the DMC timer so its callback sees the exact cycle.
      if (this.dmc.timer.enabled) {
        let due = this.dmc.timer.period - this.dmc.timer.elapsed;
        if (due <= 0) due = this.dmc.timer.period;
        consider(now + due);
      }

      const delta = next - now;
      if (!(delta > 0)) break;
      this.clock.tick(delta);
      remaining -= delta;
      const t = this.clock.cycles;

      if (Number.isFinite(this.framePendingFireAt) && this.framePendingFireAt <= t) {
        const value = this.framePendingValue;
        this.framePendingValue = null;
        this.framePendingFireAt = null;
        this.resetFrameSequencer(t, (value & 0x80) !== 0, { enablePreIrq: true });
      }

      if (this.dmc.dmaPending && this.dmc.dmaReadyAt <= t) {
        this.dmc.startDma(this.dmc.dmaReadyAt);
      }
      if (this.dmc.dmaActive && this.dmc.dmaFetchAt <= t) {
        this.dmc.completeDmaFetch();
      }

      if (Number.isFinite(this.frameIrqPreAt) && this.frameIrqPreAt <= t) {
        if (!this.frameMode5 && !this.frameIrqInhibit) this.frameIrq = true;
        this.frameIrqPreAt = null;
      }
      if (Number.isFinite(this.frameEventAt) && this.frameEventAt <= t) {
        this.processFrameEvent(this.frameEventAt);
      }
      if (Number.isFinite(this.frameIrqPostAt) && this.frameIrqPostAt <= t) {
        if (!this.frameMode5 && !this.frameIrqInhibit) this.frameIrq = true;
        this.frameIrqPostAt = null;
      }

      this.frameTimerElapsed = Math.max(0, this.clock.cycles - this.frameResetAt);
      this.frameTimer.elapsed = this.frameTimerElapsed;
      if (++guard > cycles * 8 + 1000) break;
    }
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
    } else if (address >= 0x4010 && address <= 0x4013) {
      this.dmc.write(address - 0x4010, value);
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
    this.dmc.irqFlag = false; // any write to $4015 clears the DMC IRQ flag
    this.dmc.setEnabled((value & 0x10) !== 0);
  }

  /** Value of $4015 without the read side effect (frame IRQ flag stays set). */
  peekStatus() {
    let result = 0;
    if (this.pulse1.length.value > 0) result |= 0x01;
    if (this.pulse2.length.value > 0) result |= 0x02;
    if (this.triangle.length.value > 0) result |= 0x04;
    if (this.noise.length.value > 0) result |= 0x08;
    if (this.dmc.bytesRemaining > 0) result |= 0x10;
    if (this.dmc.irqFlag) result |= 0x80;
    if (this.frameIrq) result |= 0x40;
    return result;
  }

  readStatus() {
    const result = this.peekStatus();
    this.frameIrq = false; // reading $4015 only clears the frame IRQ flag
    return result;
  }

  writeFrameCounter(value) {
    // Interrupt inhibit takes effect immediately; mode and sequencer reset
    // are applied 3 or 4 CPU cycles later (APU phase alignment).
    this.frameIrqInhibit = (value & 0x40) !== 0;
    if (this.frameIrqInhibit) this.frameIrq = false;
    const now = this.clock.cycles;
    this.framePendingValue = value & 0xff;
    this.framePendingFireAt = now + ((now & 1) === 0 ? 3 : 4);
  }

  resetFrameSequencer(resetTime, mode5, { enablePreIrq = true, clockImmediate = true } = {}) {
    this.frameMode5 = !!mode5;
    this.frameStep = 0;
    this.frameResetAt = resetTime;
    this.frameEventAt = resetTime + 7456;
    this.frameIrqPostAt = null;
    this.frameIrqPreAt = !this.frameMode5 && enablePreIrq ? resetTime + 29827 : null;
    this.frameTimer.period = this.frameMode5 ? FRAME_SEQUENCER_5_STEP_PERIOD : FRAME_SEQUENCER_4_STEP_PERIOD;
    this.frameTimer.elapsed = 0;
    this.frameTimerElapsed = 0;
    if (this.frameMode5 && clockImmediate) {
      // Writing $4017 with bit 7 set clocks quarter + half frame once after
      // the 3/4-cycle reset delay (envelopes/linear counter and length/sweep).
      this.clockQuarterFrame();
      this.clockHalfFrame();
    }
  }

  processFrameEvent(at) {
    const mode5 = this.frameMode5;
    const step = this.frameStep;
    if (mode5) {
      if (step === 0) {
        this.clockQuarterFrame();
      } else if (step === 1) {
        this.clockQuarterFrame();
        this.clockHalfFrame();
      } else if (step === 2) {
        this.clockQuarterFrame();
      } else if (step === 4) {
        this.clockQuarterFrame();
        this.clockHalfFrame();
      }
    } else if (step === 0) {
      this.clockQuarterFrame();
    } else if (step === 1) {
      this.clockQuarterFrame();
      this.clockHalfFrame();
    } else if (step === 2) {
      this.clockQuarterFrame();
    } else if (step === 3) {
      this.clockQuarterFrame();
      this.clockHalfFrame();
      if (!this.frameIrqInhibit) this.frameIrq = true;
      this.frameIrqPostAt = at + 1;
      this.frameIrqPreAt = at + FRAME_SEQUENCER_4_STEP_PERIOD - 1;
    }
    const intervals = mode5 ? FRAME_INTERVALS_5 : FRAME_INTERVALS_4;
    this.frameEventAt = at + intervals[step];
    this.frameStep = (step + 1) % intervals.length;
  }

  clockFrameSequencer() {
    this.processFrameEvent(this.clock.cycles);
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
    let pcm = 0;
    let mmc5Pulse1 = 0;
    let mmc5Pulse2 = 0;
    const external = typeof this.externalAudio === 'function' ? this.externalAudio() : 0;
    if (typeof external === 'number') {
      pcm = external;
    } else if (external && typeof external === 'object') {
      pcm = external.pcm ?? 0;
      mmc5Pulse1 = external.pulse1 ?? 0;
      mmc5Pulse2 = external.pulse2 ?? 0;
    }
    return mixChannels(
      this.pulse1.output,
      this.pulse2.output,
      this.triangle.output,
      this.noise.output,
      this.dmc.output,
      pcm,
      mmc5Pulse1,
      mmc5Pulse2,
    );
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
      framePendingValue: this.framePendingValue,
      framePendingFireAt: this.framePendingFireAt,
      frameEventAt: this.frameEventAt,
      frameIrqPreAt: this.frameIrqPreAt,
      frameIrqPostAt: this.frameIrqPostAt,
      frameResetAt: this.frameResetAt,
      frameTimerElapsed: Math.max(0, this.clock.cycles - this.frameResetAt),
      frameTimerPeriod: this.frameTimer.period,
      sampleTimerElapsed: this.sampleTimer.elapsed,
      cpuStallCycles: this.cpuStallCycles,
      pulse1: this.pulse1.saveState(),
      pulse2: this.pulse2.saveState(),
      triangle: this.triangle.saveState(),
      noise: this.noise.saveState(),
      dmc: this.dmc.saveState(),
    };
  }

  loadState(state) {
    this.clock.cycles = state.clockCycles;
    this.frameMode5 = state.frameMode5;
    this.frameIrqInhibit = state.frameIrqInhibit;
    this.frameIrq = state.frameIrq;
    this.frameStep = state.frameStep;
    this.frameTimerElapsed = state.frameTimerElapsed ?? 0;
    this.frameTimer.period = state.frameTimerPeriod ?? FRAME_SEQUENCER_4_STEP_PERIOD;
    this.frameTimer.elapsed = this.frameTimerElapsed;
    this.sampleTimer.elapsed = state.sampleTimerElapsed;
    this.sampleTimer.period = this.timing.cpuFrequency / this.sampleRate;
    this.cpuStallCycles = state.cpuStallCycles ?? 0;
    this.pulse1.loadState(state.pulse1);
    this.pulse2.loadState(state.pulse2);
    this.triangle.loadState(state.triangle);
    this.noise.loadState(state.noise);
    if (state.dmc) this.dmc.loadState(state.dmc);

    if (Number.isFinite(state.frameEventAt)) {
      this.framePendingValue = state.framePendingValue ?? null;
      this.framePendingFireAt = state.framePendingFireAt ?? null;
      this.frameEventAt = state.frameEventAt;
      this.frameIrqPreAt = state.frameIrqPreAt ?? null;
      this.frameIrqPostAt = state.frameIrqPostAt ?? null;
      this.frameResetAt = state.frameResetAt ?? this.clock.cycles;
    } else {
      // Legacy save state without the cycle-exact frame schedule: restart
      // the sequencer at the saved position instead of dropping events.
      this.framePendingValue = null;
      this.framePendingFireAt = null;
      this.frameResetAt = this.clock.cycles;
      // Do not generate the 5-step immediate quarter/half clock while loading:
      // that write-only side effect must not mutate restored envelope/length/sweep state.
      this.resetFrameSequencer(this.clock.cycles, this.frameMode5, {
        enablePreIrq: false,
        clockImmediate: false,
      });
      this.frameStep = Math.min(state.frameStep ?? 0, this.frameMode5 ? 4 : 3);
    }
    this.sampleBuffer.length = 0;
  }
}

export { Timer };
