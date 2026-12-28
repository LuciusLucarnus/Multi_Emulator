// @ts-check
// Thin Web Audio wrapper: queues mono/stereo Float32 samples from the core,
// applies volume / mute through a GainNode and compensates the device output
// latency (AudioContext.baseLatency + outputLatency) when scheduling.
// The AudioContext is created lazily on the first user gesture so browser
// autoplay rules are respected.

const JITTER_LEAD = 0.06; // seconds of scheduling lead that absorbs frame jitter
const MIN_LEAD = 0.01; // never schedule closer to "now" than this
const MAX_BACKLOG = 0.75; // drop queued audio after a long stall
const MAX_LATENCY = 0.5; // clamp bogus latency values reported by browsers

function clamp01(value) {
  return Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
}

export class AudioEngine {
  constructor({ volume = 0.7, muted = false, createContext = null } = {}) {
    this.volume = clamp01(volume);
    this.muted = !!muted;
    this._createContext = createContext || (() => {
      const Ctor = typeof window !== 'undefined' && (window.AudioContext || /** @type {any} */ (window).webkitAudioContext);
      return Ctor ? new Ctor() : null;
    });
    this.ctx = null;
    this.gain = null;
    this.nextTime = 0;
    this._sources = new Set();
    /** Peak and RMS of the most recent block handed to push/pushStereo (0..1). */
    this.lastPeak = 0;
    this.lastRms = 0;
  }

  get gainValue() {
    return this.muted ? 0 : this.volume;
  }

  get running() {
    return !!this.ctx && this.ctx.state === 'running';
  }

  /** Device output latency reported by the AudioContext (base + output), clamped. */
  get outputLatency() {
    const ctx = this.ctx;
    if (!ctx) return 0;
    const base = Number.isFinite(ctx.baseLatency) ? Math.max(0, ctx.baseLatency) : 0;
    const output = Number.isFinite(ctx.outputLatency) ? Math.max(0, ctx.outputLatency) : 0;
    return Math.min(MAX_LATENCY, base + output);
  }

  /**
   * Scheduling lead: the 60 ms jitter buffer minus the reported output
   * latency, so the sound reaches the speakers in line with the frame that
   * produced it. Never falls below 10 ms so new blocks stay in the future.
   */
  get leadTime() {
    return Math.max(MIN_LEAD, JITTER_LEAD - this.outputLatency);
  }

  setVolume(value) {
    this.volume = clamp01(value);
    this._applyGain();
    return this.volume;
  }

  setMuted(muted) {
    this.muted = !!muted;
    this._applyGain();
    return this.muted;
  }

  _applyGain() {
    if (!this.gain || !this.ctx) return;
    const target = this.gainValue;
    try {
      this.gain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
    } catch {
      this.gain.gain.value = target;
    }
  }

  /** Create / resume the AudioContext. Call from a user gesture. */
  async unlock() {
    if (!this.ctx) {
      try {
        this.ctx = this._createContext();
      } catch {
        this.ctx = null;
      }
      if (!this.ctx) return false;
      try {
        this.gain = this.ctx.createGain();
        this.gain.gain.value = this.gainValue;
        this.gain.connect(this.ctx.destination);
      } catch {
        this.ctx = null;
        this.gain = null;
        return false;
      }
      this.nextTime = 0;
    }
    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        // Ignore: we retry on the next gesture.
      }
    }
    return this.running;
  }

  _analyze(channels) {
    let peak = 0;
    let sumSq = 0;
    let count = 0;
    for (const data of channels) {
      for (let i = 0; i < data.length; i++) {
        const value = Number.isFinite(data[i]) ? data[i] : 0;
        const abs = Math.abs(value);
        if (abs > peak) peak = abs;
        sumSq += value * value;
        count += 1;
      }
    }
    this.lastPeak = Math.min(1, peak);
    this.lastRms = count > 0 ? Math.min(1, Math.sqrt(sumSq / count)) : 0;
  }

  /**
   * Schedule one block of mono samples (-1..1).
   * @param {Float32Array} samples
   * @param {number} sampleRate sample rate of the core
   */
  push(samples, sampleRate = 44100) {
    if (!samples) return false;
    this._analyze([samples]);
    return this._schedule(1, [samples], sampleRate);
  }

  /**
   * Schedule one stereo block with separate left/right channels (-1..1).
   * @param {Float32Array} left
   * @param {Float32Array} right
   * @param {number} sampleRate sample rate of the core
   */
  pushStereo(left, right, sampleRate = 44100) {
    if (!left || !right || left.length === 0 || left.length !== right.length) return false;
    this._analyze([left, right]);
    return this._schedule(2, [left, right], sampleRate);
  }

  _schedule(channels, data, sampleRate = 44100) {
    const length = data[0] ? data[0].length : 0;
    if (!this.ctx || !this.gain || this.ctx.state !== 'running' || length === 0) return false;
    const ctx = this.ctx;
    let source;
    let buffer;
    try {
      buffer = ctx.createBuffer(channels, length, sampleRate || 44100);
      for (let ch = 0; ch < channels; ch++) {
        if (typeof buffer.copyToChannel === 'function') buffer.copyToChannel(data[ch], ch);
        else buffer.getChannelData(ch).set(data[ch]);
      }
      source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(this.gain);
    } catch {
      return false;
    }
    const now = ctx.currentTime;
    const lead = this.leadTime;
    // Build / rebuild the jitter buffer when the queue is empty or has run
    // dry. The threshold scales with the (possibly latency-compensated) lead.
    if (this.nextTime < now + lead * 0.5) this.nextTime = now + lead;
    if (this.nextTime > now + MAX_BACKLOG) this.nextTime = now + lead; // drop backlog after a stall
    const startAt = this.nextTime;
    try {
      source.start(startAt);
    } catch {
      return false;
    }
    this.nextTime = startAt + length / (sampleRate || 44100);
    this._sources.add(source);
    source.onended = () => {
      this._sources.delete(source);
      try {
        source.disconnect();
      } catch {
        // already disconnected
      }
    };
    return true;
  }

  /** Stop all scheduled audio immediately (pause, reset, load state). */
  flush() {
    for (const source of [...this._sources]) {
      try {
        source.stop();
      } catch {
        // already stopped
      }
      try {
        source.disconnect();
      } catch {
        // already disconnected
      }
    }
    this._sources.clear();
    this.nextTime = 0;
    this.lastPeak = 0;
    this.lastRms = 0;
  }
}
