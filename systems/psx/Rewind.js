/**
 * PolyCore – PlayStation 1 rewind ring buffer (Round 47).
 *
 * Keeps a bounded history of recent frames as complete saveState() v5
 * snapshots. The newest snapshot is the current state; rewindFrames(n) steps
 * back n captured frames and restores that state through the system's v5
 * loadState(). Running frames after a rewind discards the abandoned future
 * history.
 *
 * Length options (precedence: frames > capacity > seconds):
 * - frames: fixed number of rewindable frames (default 300, clamped to
 *   1..1800; `{ frames: 1800 }` is the maximum configuration)
 * - capacity: raw snapshot/frame capacity (same clamp; legacy name)
 * - seconds: frames = floor(seconds * 60) (PSX 60 Hz model)
 * The ring stores up to capacity + 1 snapshots: the current state plus
 * `capacity` states that can be rewound. Thus the default 300-frame buffer can
 * rewind exactly 300 frames and `info.frames` can be up to 301.
 *
 * Snapshots reuse the v5 save state:
 * - RAM is stored sparsely (4 KiB base64 pages that are non-zero only).
 * - GPU VRAM (1024x512x16 = 1 MiB -> ~1.40 MB base64) and SPU RAM (512 KiB
 *   -> ~0.70 MB base64) are shared when their version counters did not change
 *   since the previous snapshot (static scene/audio); every VRAM-/SPU-RAM-
 *   changing frame stores a fresh base64 string.
 * - CPU/TLB/cache/GTE/GPU/SPU registers/timers/INTC/pads/SIO/CD-ROM/debug
 *   blocks are small plain objects; the CD block only carries sector data
 *   while a read is active.
 * `getRewindMemoryBytes()` returns an estimate that counts a shared VRAM or
 * SPU RAM string once. Worst case per frame with changing VRAM and SPU RAM is
 * roughly 2.1 MB base64 + sparse RAM pages (~5.5 KB per 4 KiB page) +
 * ~0.1 MB block overhead; 1800 changing frames can need ~4 GB. With static
 * VRAM/SPU RAM the 300-frame default is typically ~30-40 MB. See
 * systems/psx/README.md for measured numbers.
 *
 * With `rewind: false` PsxSystem creates no buffer and endFrame()/step() only
 * test a null field; no snapshot or base64 work runs.
 */
export const PSX_REWIND_DEFAULT_FRAMES = 300;
export const PSX_REWIND_MAX_FRAMES = 1800;
export const PSX_REWIND_MIN_FRAMES = 1;
export const PSX_REWIND_FPS = 60;

function clampFrames(value) {
  if (!Number.isFinite(value)) return PSX_REWIND_DEFAULT_FRAMES;
  return Math.max(PSX_REWIND_MIN_FRAMES, Math.min(PSX_REWIND_MAX_FRAMES, Math.floor(value)));
}

/** Normalize rewind length options (frames > capacity > seconds, default 300). */
export function normalizePsxRewindOptions(options = {}) {
  const config = options && typeof options === 'object' ? options : {};
  const framesRaw = Number.isFinite(config.frames) ? config.frames : null;
  const capacityRaw = Number.isFinite(config.capacity) ? config.capacity : null;
  const secondsRaw = Number.isFinite(config.seconds) ? config.seconds : null;
  if (framesRaw !== null) {
    const capacity = clampFrames(framesRaw);
    return { capacity, fixedFrames: capacity };
  }
  if (capacityRaw !== null) {
    return { capacity: clampFrames(capacityRaw), fixedFrames: null };
  }
  if (secondsRaw !== null) {
    const capacity = clampFrames(Math.floor(Math.max(0, secondsRaw) * PSX_REWIND_FPS));
    return { capacity, fixedFrames: null };
  }
  return { capacity: clampFrames(PSX_REWIND_DEFAULT_FRAMES), fixedFrames: PSX_REWIND_DEFAULT_FRAMES };
}

function estimateValueBytes(value, seenStrings, seenObjects) {
  if (typeof value === 'string') {
    if (seenStrings.has(value)) return 0;
    seenStrings.add(value);
    return value.length;
  }
  if (typeof value === 'number') return 8;
  if (typeof value === 'boolean' || value === null || value === undefined) return 4;
  if (Array.isArray(value)) {
    if (seenObjects.has(value)) return 0;
    seenObjects.add(value);
    let total = 32 + value.length * 8;
    for (const item of value) total += estimateValueBytes(item, seenStrings, seenObjects);
    return total;
  }
  if (typeof value === 'object') {
    if (seenObjects.has(value)) return 0;
    seenObjects.add(value);
    let total = 48;
    for (const [key, item] of Object.entries(value)) {
      total += key.length + 16 + estimateValueBytes(item, seenStrings, seenObjects);
    }
    return total;
  }
  return 0;
}

export class PsxRewindBuffer {
  /**
   * @param {import('./System.js').PsxSystem} system
   * @param {{frames?: number, capacity?: number, seconds?: number}} [options]
   */
  constructor(system, options = {}) {
    this.system = system;
    const config = normalizePsxRewindOptions(options);
    this.capacity = config.capacity;
    this.fixedFrames = config.fixedFrames;
    this.entries = [];
    this.cursor = -1;
    this.restoring = false;
  }

  get frameCount() {
    return this.entries.length;
  }

  get canRewind() {
    return this.cursor > 0;
  }

  clear() {
    this.entries = [];
    this.cursor = -1;
  }

  _pushCurrentState() {
    if (this.cursor >= 0) this.entries.length = this.cursor + 1;
    const state = this.system._captureRewindState();
    const vramText = state?.blocks?.gpu?.state?.vram ?? null;
    const vramVersion = this.system.gpu ? this.system.gpu.vramVersion >>> 0 : 0;
    const spuRamText = state?.blocks?.spu?.state?.ram ?? null;
    const spuRamVersion = this.system.spu ? this.system.spu.ramVersion >>> 0 : 0;
    this.entries.push({ state, vramVersion, vramText, spuRamVersion, spuRamText });
    this.cursor = this.entries.length - 1;
    while (this.entries.length > this.capacity + 1) {
      this.entries.shift();
      this.cursor -= 1;
    }
    return true;
  }

  /** Capture the current state when the ring is still empty (lazy initial seed). */
  seedIfEmpty() {
    if (this.restoring || this.entries.length > 0) return false;
    return this._pushCurrentState();
  }

  /** Save the current state as the newest history entry. */
  capture() {
    if (this.restoring) return false;
    return this._pushCurrentState();
  }

  /**
   * Step back up to `frames` captured frames and restore that state.
   * Returns the number of frames actually rewound.
   */
  rewindFrames(frames = 1) {
    const requested = Math.max(0, Math.floor(Number(frames) || 0));
    if (requested === 0 || !this.canRewind) return 0;
    const target = Math.max(0, this.cursor - requested);
    const actual = this.cursor - target;
    this.restoring = true;
    try {
      this.system._loadRewindState(this.entries[target].state);
    } finally {
      this.restoring = false;
    }
    this.cursor = target;
    // The restored GPU bytes are identical to the entry's cached VRAM text;
    // point the entry's version at the new live version so the next capture
    // can reuse the base64 string without re-encoding unchanged VRAM.
    if (this.system.gpu) this.entries[target].vramVersion = this.system.gpu.vramVersion >>> 0;
    if (this.system.spu) this.entries[target].spuRamVersion = this.system.spu.ramVersion >>> 0;
    return actual;
  }

  info() {
    const count = this.frameCount;
    return {
      enabled: true,
      capacity: this.capacity,
      frames: count,
      canRewind: this.canRewind,
      seconds: count > 0 ? (count - 1) / PSX_REWIND_FPS : 0,
      fixedFrames: this.fixedFrames,
    };
  }

  /** Live reconfiguration: resize the ring and keep the newest history. */
  setOptions(options = {}) {
    const config = normalizePsxRewindOptions(options);
    const changed = config.capacity !== this.capacity || config.fixedFrames !== this.fixedFrames;
    this.capacity = config.capacity;
    this.fixedFrames = config.fixedFrames;
    while (this.entries.length > this.capacity + 1) {
      this.entries.shift();
      if (this.cursor > 0) this.cursor -= 1;
    }
    if (this.cursor >= this.entries.length) this.cursor = this.entries.length - 1;
    return changed;
  }

  /** Approximate heap footprint of all stored snapshots (shared strings counted once). */
  memoryBytes() {
    const seenStrings = new Set();
    const seenObjects = new Set();
    let total = 0;
    for (const entry of this.entries) {
      total += 64 + estimateValueBytes(entry.state, seenStrings, seenObjects);
      // The entry metadata holds the same VRAM string reference; do not count
      // the string twice, only the small metadata wrapper.
      total += 24;
    }
    return total;
  }
}

export { PsxRewindBuffer as Rewind };
