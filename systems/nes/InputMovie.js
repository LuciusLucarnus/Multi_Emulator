/**
 * PolyCore – NES input recording and deterministic replay.
 *
 * A recording stores one entry per emulated frame:
 *   { frame, buttons: [p1, p2, p3, p4], checksum }
 * - `frame` is the value of Nes.frameCount before that frame runs (0 on a
 *   fresh console), so a replay can align to the current frame counter after
 *   a rewind or a save-state load.
 * - `buttons` are the controller bit masks applied for that frame (same bit
 *   order as CONTROLLER_BUTTONS; Four Score players use entries 2 and 3).
 * - `checksum` is the 16-hex-digit hashNesState() checksum of the complete
 *   NES state at the end of that frame. Replaying compares each frame's
 *   checksum and records mismatches, so a run that diverges is visible.
 *
 * The class is JSON-safe: JSON.stringify(recording) produces a plain object
 * that InputRecording.from() accepts again. Recording and replay are host
 * tools and are not part of the emulated save state.
 */
import { hashNesState, NES_ROM_CHECKSUM_PATTERN } from './SaveState.js';

export const INPUT_RECORDING_VERSION = 1;
export const INPUT_CONTROLLER_PORTS = 4;

function normalizeFrameEntry(entry, index) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new TypeError(`NES input recording frame ${index} must be an object`);
  }
  const frame = entry.frame;
  if (!Number.isInteger(frame) || frame < 0) {
    throw new RangeError(`NES input recording frame ${index} has an invalid frame number: ${String(frame)}`);
  }
  if (!Array.isArray(entry.buttons)) {
    throw new TypeError(`NES input recording frame ${frame} has no buttons array`);
  }
  const buttons = [0, 0, 0, 0];
  for (let port = 0; port < INPUT_CONTROLLER_PORTS; port++) {
    const value = entry.buttons[port] ?? 0;
    if (!Number.isInteger(value) || value < 0 || value > 0xff) {
      throw new RangeError(
        `NES input recording frame ${frame} has an invalid button mask for port ${port}: ${String(value)}`,
      );
    }
    buttons[port] = value;
  }
  const checksum = entry.checksum ?? null;
  if (checksum !== null && (typeof checksum !== 'string' || !NES_ROM_CHECKSUM_PATTERN.test(checksum))) {
    throw new TypeError(`NES input recording frame ${frame} has an invalid checksum: ${String(checksum)}`);
  }
  return { frame, buttons, checksum };
}

export class InputRecording {
  constructor(options = {}) {
    if (!options || typeof options !== 'object') {
      throw new TypeError('InputRecording options must be an object');
    }
    this.version = INPUT_RECORDING_VERSION;
    this.system = 'nes';
    this.region = options.region === 'pal' || options.region === 'dendy' ? options.region : 'ntsc';
    this.fps = Number.isFinite(options.fps) ? options.fps : 60;
    this.startFrame = Number.isFinite(options.startFrame) ? Math.max(0, Math.floor(options.startFrame)) : 0;
    this.devices = Array.isArray(options.devices)
      ? [String(options.devices[0] ?? 'standard'), String(options.devices[1] ?? options.devices[0] ?? 'standard')]
      : ['standard', 'standard'];
    this.frames = [];
    if (options.frames !== undefined) {
      if (!Array.isArray(options.frames)) throw new TypeError('NES input recording frames must be an array');
      for (let i = 0; i < options.frames.length; i++) {
        this.frames.push(normalizeFrameEntry(options.frames[i], i));
      }
    }
  }

  get frameCount() {
    return this.frames.length;
  }

  addFrame(frame, buttons, checksum = null) {
    const entry = normalizeFrameEntry({ frame, buttons, checksum }, this.frames.length);
    this.frames.push(entry);
    return entry;
  }

  entryForFrame(frame) {
    for (const entry of this.frames) {
      if (entry.frame === frame) return entry;
    }
    return null;
  }

  toJSON() {
    return {
      version: this.version,
      system: this.system,
      region: this.region,
      fps: this.fps,
      startFrame: this.startFrame,
      devices: [...this.devices],
      frames: this.frames.map((entry) => ({
        frame: entry.frame,
        buttons: [...entry.buttons],
        checksum: entry.checksum,
      })),
    };
  }

  clone() {
    return InputRecording.from(this.toJSON());
  }

  /** Accept an InputRecording instance or a plain/JSON-decoded object. */
  static from(source) {
    if (source instanceof InputRecording) return source;
    if (!source || typeof source !== 'object' || Array.isArray(source)) {
      throw new TypeError('NES input recording must be an InputRecording or a plain object');
    }
    if (source.system !== undefined && source.system !== 'nes') {
      throw new Error(`Not an NES input recording (system ${String(source.system)})`);
    }
    if (source.version !== undefined && source.version !== INPUT_RECORDING_VERSION) {
      throw new Error(
        `Unsupported NES input recording version ${String(source.version)} (expected ${INPUT_RECORDING_VERSION})`,
      );
    }
    if (!Array.isArray(source.frames)) {
      throw new Error('NES input recording has no frames array');
    }
    return new InputRecording({
      region: source.region,
      fps: source.fps,
      devices: source.devices,
      startFrame: source.startFrame,
      frames: source.frames,
    });
  }
}

export { hashNesState };
