// Thin Web Audio wrapper: queues mono Float32 samples from the core, applies
// volume / mute through a GainNode. The AudioContext is created lazily on the
// first user gesture so browser autoplay rules are respected.

function clamp01(value) {
  return Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
}

export class AudioEngine {
  constructor({ volume = 0.7, muted = false, createContext = null } = {}) {
    this.volume = clamp01(volume);
    this.muted = !!muted;
    this._createContext = createContext || (() => {
      const Ctor = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
      return Ctor ? new Ctor() : null;
    });
    this.ctx = null;
    this.gain = null;
    this.nextTime = 0;
    this._sources = new Set();
  }

  get gainValue() {
    return this.muted ? 0 : this.volume;
  }

  get running() {
    return !!this.ctx && this.ctx.state === 'running';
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

  /**
   * Schedule one block of mono samples (-1..1).
   * @param {Float32Array} samples
   * @param {number} sampleRate sample rate of the core
   */
  push(samples, sampleRate = 44100) {
    if (!samples) return false;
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
    if (this.nextTime < now + 0.02) this.nextTime = now + 0.06;
    if (this.nextTime > now + 0.75) this.nextTime = now + 0.06; // drop backlog after a stall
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
  }
}
