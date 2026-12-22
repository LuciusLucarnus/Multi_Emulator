/**
 * PolyCore – NES rewind ring buffer.
 *
 * Keeps a bounded history of recent frames as complete serializeState()
 * snapshots. The newest snapshot is the current state; rewindFrames(n) steps
 * back n captured frames and restores that state through Nes.deserializeState.
 * Running frames after a rewind discards the abandoned future history.
 *
 * Length options (precedence: frames > capacity > seconds):
 * - frames: fixed number of snapshots independent of fps/region (PAL and
 *   NTSC keep the same length; e.g. `{ frames: 120 }` or `enableRewind({ frames: 120 })`)
 * - capacity: raw snapshot count (same as frames, legacy name)
 * - seconds: snapshots = floor(seconds * nes.fps) (default 5 seconds)
 * Values below 1 are clamped to 1. The history includes the current frame,
 * so `capacity - 1` frames can be rewound.
 *
 * Memory use:
 * Each entry is one complete NES snapshot object: CPU/APU registers, 2 KiB
 * work RAM, PPU state including 2 KiB VRAM, 256 B OAM, 32 B palette and the
 * compact RLE-encoded framebuffer (cached until the next rendered pixel), PPU
 * nametables/CIRAM and mapper/cartridge state. The framebuffer cache and
 * unchanged mapper buffers are shared between entries:
 * - NesCartridge stores 8 KiB PRG RAM (+ optional CHR RAM) as a typed-array
 *   copy per snapshot (~8 KiB + CHR RAM bytes).
 * - Mapper 30 (UNROM 512) stores its 512 KiB flash and 32 KiB CHR RAM as typed
 *   arrays shared copy-on-write across snapshots while unchanged; the first
 *   flash program/erase or CHR write detaches the live buffer, so only actual
 *   modifications add a 512 KiB/32 KiB copy.
 * As a rough guide, typical NROM snapshots are well under 100 KiB in the JS
 * heap (mostly array/object overhead and the framebuffer string); a default
 * 5 s NTSC buffer (300 entries) is a few tens of MiB. UNROM 512 with flash
 * shared is 300 x (copied PRG RAM 8 KiB + small state) + one 512 KiB flash
 * buffer until flash is written. Use `frames` for a predictable fixed entry
 * count and `getRewindInfo()` to inspect the current capacity/usage.
 */
export const DEFAULT_REWIND_SECONDS = 5;

export class RewindBuffer {
  /**
   * @param {import('./Nes.js').Nes} nes
   * @param {{seconds?: number, capacity?: number, frames?: number}} [options]
   */
  constructor(nes, options = {}) {
    this.nes = nes;
    const requestedFrames = Number.isFinite(options.frames)
      ? Math.max(1, Math.floor(options.frames))
      : null;
    const seconds = Number.isFinite(options.seconds) ? Math.max(0, options.seconds) : DEFAULT_REWIND_SECONDS;
    let requested;
    if (requestedFrames !== null) {
      requested = requestedFrames;
      this.fixedFrames = requestedFrames;
    } else if (Number.isFinite(options.capacity)) {
      requested = Math.floor(options.capacity);
      this.fixedFrames = null;
    } else {
      requested = Math.floor(seconds * nes.fps);
      this.fixedFrames = null;
    }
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
      this.entries = [this.nes.serializeState({ forRewind: true })];
      this.cursor = 0;
      return;
    }
    // Running forward from a rewound state abandons the old future branch.
    this.entries.length = this.cursor + 1;
    this.entries.push(this.nes.serializeState({ forRewind: true }));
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
      fixedFrames: this.fixedFrames,
    };
  }
}
