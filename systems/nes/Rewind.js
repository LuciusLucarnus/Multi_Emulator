/**
 * PolyCore – NES rewind ring buffer.
 *
 * Keeps a bounded history of recent frames as complete serializeState()
 * snapshots. The newest snapshot is the current state; rewindFrames(n) steps
 * back n captured frames and restores that state through Nes.deserializeState.
 * Running frames after a rewind discards the abandoned future history.
 */
export const DEFAULT_REWIND_SECONDS = 5;

export class RewindBuffer {
  /**
   * @param {import('./Nes.js').Nes} nes
   * @param {{seconds?: number, capacity?: number}} [options]
   */
  constructor(nes, options = {}) {
    this.nes = nes;
    const seconds = Number.isFinite(options.seconds) ? Math.max(0, options.seconds) : DEFAULT_REWIND_SECONDS;
    const requested = Number.isFinite(options.capacity)
      ? Math.floor(options.capacity)
      : Math.floor(seconds * nes.fps);
    this.capacity = Math.max(1, requested);
    this.entries = [];
    this.cursor = -1;
    this.restoring = false;
    this.capture();
  }

  get frameCount() {
    return this.cursor + 1;
  }

  get canRewind() {
    return this.cursor > 0;
  }

  clear() {
    this.entries = [];
    this.cursor = -1;
  }

  /** Save the current state as the newest history entry. */
  capture() {
    if (this.restoring) return;
    if (this.cursor < 0) {
      this.entries = [this.nes.serializeState()];
      this.cursor = 0;
      return;
    }
    // Running forward from a rewound state abandons the old future branch.
    this.entries.length = this.cursor + 1;
    this.entries.push(this.nes.serializeState());
    this.cursor = this.entries.length - 1;
    if (this.entries.length > this.capacity) {
      this.entries.shift();
      this.cursor--;
    }
  }

  /** Step back up to `frames` captured frames; returns the frames rewound. */
  rewindFrames(frames = 1) {
    const requested = Math.max(0, Math.floor(Number(frames) || 0));
    if (requested === 0 || !this.canRewind) return 0;
    const target = Math.max(0, this.cursor - requested);
    const actual = this.cursor - target;
    this.cursor = target;
    this.restoring = true;
    try {
      this.nes.deserializeState(this.entries[target]);
    } finally {
      this.restoring = false;
    }
    return actual;
  }

  info() {
    return {
      enabled: true,
      capacity: this.capacity,
      frames: this.frameCount,
      canRewind: this.canRewind,
      seconds: this.frameCount > 0 ? (this.frameCount - 1) / this.nes.fps : 0,
    };
  }
}
