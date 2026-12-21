/**
 * PolyCore frontend – Web Audio output.
 * The APU produces mono Float32 samples at 44.1 kHz; a ScriptProcessorNode
 * pulls them from a small queue so emulation and audio stay decoupled.
 */
export class AudioOutput {
  constructor() {
    this.context = null;
    this.node = null;
    this.gain = null;
    this.enabled = false;
    this.queue = new Float32Array(0);
    this.queuePos = 0;
    this.maxQueueSamples = 44100 * 0.5;
  }

  get supported() {
    return typeof window !== 'undefined' && !!(window.AudioContext || window.webkitAudioContext);
  }

  async enable() {
    if (!this.supported) throw new Error('Web Audio wird von diesem Browser nicht unterstützt.');
    if (!this.context) {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      try {
        this.context = new Ctor({ sampleRate: 44100 });
      } catch {
        this.context = new Ctor();
      }
      this.gain = this.context.createGain();
      this.gain.gain.value = 0.7;
      this.node = this.context.createScriptProcessor(2048, 0, 1);
      this.node.onaudioprocess = (event) => {
        this.fill(event.outputBuffer.getChannelData(0));
      };
      this.node.connect(this.gain);
      this.gain.connect(this.context.destination);
    }
    if (this.context.state === 'suspended') await this.context.resume();
    this.enabled = true;
  }

  disable() {
    this.enabled = false;
    this.clear();
  }

  clear() {
    this.queue = new Float32Array(0);
    this.queuePos = 0;
  }

  /** Queue samples produced by the APU for the next audio callback. */
  push(samples) {
    if (!this.enabled || !samples || samples.length === 0) return;
    const remaining = this.queue.length - this.queuePos;
    if (remaining + samples.length > this.maxQueueSamples) {
      // Drop the oldest queued audio to keep latency low.
      const keep = Math.max(0, this.maxQueueSamples - samples.length);
      const next = new Float32Array(keep + samples.length);
      if (keep > 0) next.set(this.queue.subarray(this.queue.length - keep));
      next.set(samples, keep);
      this.queue = next;
      this.queuePos = 0;
      return;
    }
    const next = new Float32Array(remaining + samples.length);
    if (remaining > 0) next.set(this.queue.subarray(this.queuePos));
    next.set(samples, remaining);
    this.queue = next;
    this.queuePos = 0;
  }

  /** Fill an output buffer; plays silence on underrun. */
  fill(output) {
    const available = this.queue.length - this.queuePos;
    const count = Math.min(output.length, available);
    if (count > 0) {
      output.set(this.queue.subarray(this.queuePos, this.queuePos + count));
      this.queuePos += count;
    }
    if (count < output.length) output.fill(0, count);
    if (this.queuePos >= this.queue.length) {
      this.queue = new Float32Array(0);
      this.queuePos = 0;
    }
  }
}
