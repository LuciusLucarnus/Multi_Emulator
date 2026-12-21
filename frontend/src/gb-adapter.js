// Real Game Boy / Game Boy Color core adapter: lets the frontend and debugger
// talk to the shared C++ PolyCore GB core (systems/gb/) compiled to WebAssembly
// through the frontend's v1 core interface (see core-interface.md).
//
// Bridge:
//   - systems/gb/wasm/gb_core.mjs + gb_core.wasm are built by
//     systems/gb/wasm/build.sh (Emscripten) from the C++ core; the C API in
//     systems/gb/include/polycore/gb/gb_adapter.hpp is the only entry point.
//   - The module is instantiated once at import time (top-level await), so the
//     adapter constructor stays synchronous. Every adapter owns its own GbCore
//     object inside the shared WASM heap.
//
// Behaviour notes:
//   - Frames: runFrame() latches the input, then either runs the C fast path
//     (gb_run_frame) when no breakpoints are set, or steps instruction by
//     instruction in JS so breakpoints can stop before an instruction executes.
//     `frames` increments on every runFrame() call, `ticks` is tracked here.
//   - Input: the 12-bit frontend mask is mapped to the core's joypad bits
//     (toGbButtons); X/Y/L/R have no Game Boy equivalent and are ignored.
//   - Video: 160x144, 0xAARRGGBB -> RGBA8888 (alpha 255) in a reused buffer.
//   - Audio: 44100 Hz, the core's stereo int16 samples are mixed to mono
//     Float32 in [-1, 1] and cleared afterwards.
//   - HALT: the SM83 HALT instruction is a normal transient state (interrupts,
//     timers and the PPU wake it) and does not stop runFrame(). Only a locked
//     CPU (undefined opcode, a fatal stop in the core) counts as halted:
//     isHalted() is true, runFrame() returns stopped: 'halt' with 0 cycles
//     until reset().
//   - Boot ROM: optional `bootRom` (256 bytes DMG or 2304 bytes CGB) is
//     passed to the core; no boot ROM files are bundled. Without a matching
//     boot ROM the core starts in its post-boot state.
//   - Hardware: option `hardware: 'auto' | 'dmg' | 'cgb'` (auto = CGB for
//     CGB-capable cartridges, else DMG). DMG cartridges on CGB hardware run
//     in DMG compatibility colour mode (BGP/OBP index CGB palette RAM).
//   - Save states: the core's PGB3 blob (version 3: CPU, PPU incl. framebuffer,
//     APU incl. pending audio samples, WRAM/VRAM/OAM, HRAM, timer, joypad,
//     serial shifter/timer/SC/SB, cartridge RAM/RTC) is base64-encoded in a
//     JSON object (version 3) together with frames/ticks. Old slots (JSON
//     version 1/2 or core blob version 1/2) are rejected with a clear error
//     before the core is touched; breakpoints are owned by the frontend and
//     stay untouched. After loadState() the picture and audio queue are
//     immediately restored.
//   - Save RAM: getSaveRam()/loadSaveRam() expose the battery save image:
//     cartridge RAM plus a 16-byte MBC3 RTC trailer ("RTC1") for RTC carts.
//   - Serial link: option `onSerialByte(sent, received)` receives every
//     completed 8-bit transfer; sendByte(byte) completes an active
//     external-clock transfer with a host byte; connectSerial(other) couples
//     two adapters bit-for-bit (internal clock master / external clock slave);
//     disconnectSerial() uncouples and updates the linked flag on both sides.
//   - DMG/CGB: the system descriptor decides the save-state/system tag ('gb'
//     for DMG, 'gbc' for CGB); the core still detects the CGB flag from the
//     ROM header (snapshot.cgb/header.cgbFlag) and the frontend selects the
//     matching system entry after loading.
//   - Debugger: getDebugSnapshot() reads the packed register/debug words from
//     the C API and returns the 8-bit layout (A,B,C,D,E,F,H,L + PC/SP, pairs
//     BC/DE/HL, flags Z/N/H/C; the panel shows Z/N/H/C and the DMG/CGB mode)
//     plus extras: IME, EI pending, HALT/HALT bug, locked, CGB mode, double
//     speed, PPU position, mapper, effective hardware (CGB / DMG compatibility),
//     boot ROM mapping and cartridge header summary. readMemory() uses the bus
//     read (same access as the CPU, no write side effects).
//   - Disassembler: own SM83 decoder in gb-disasm.js (all base + CB opcodes,
//     undefined opcodes as `DB $XX`); disassembleAround() scans back up to 24
//     bytes and never below address 0, like the NES adapter.

import { INPUT_BITS } from './input.js';
import { base64ToBytes, bytesToBase64, fnv1a32, hashHex } from './bytes.js';
import { disassembleSm83, disassembleAroundSm83 } from './gb-disasm.js';
import createGbCore from '../../systems/gb/wasm/gb_core.mjs';

export const GB_ADAPTER_MEMORY_SIZE = 0x10000;
export const GB_SCREEN_WIDTH = 160;
export const GB_SCREEN_HEIGHT = 144;
export const GB_SAMPLE_RATE = 44100;
export const GB_CYCLES_PER_FRAME = 70224;

// Frontend input bit -> core joypad mask bits (see systems/gb/include/polycore/gb/joypad.hpp).
const GB_BUTTON_BITS = [
  [INPUT_BITS.RIGHT, 0x01],
  [INPUT_BITS.LEFT, 0x02],
  [INPUT_BITS.UP, 0x04],
  [INPUT_BITS.DOWN, 0x08],
  [INPUT_BITS.A, 0x10],
  [INPUT_BITS.B, 0x20],
  [INPUT_BITS.SELECT, 0x40],
  [INPUT_BITS.START, 0x80],
];

/** Convert the frontend's 12-bit button mask to the GB core joypad bitmask. */
export function toGbButtons(mask) {
  let bits = 0;
  for (const [bit, gbBit] of GB_BUTTON_BITS) {
    if (mask & bit) bits |= gbBit;
  }
  return bits & 0xff;
}

// Mapper ids as returned by gb_debug_u32()[5].
const GB_MAPPERS = [
  { id: 'rom-only', name: 'ROM-only' },
  { id: 'mbc1', name: 'MBC1' },
  { id: 'mbc3', name: 'MBC3' },
  { id: 'mbc5', name: 'MBC5' },
  { id: 'mbc2', name: 'MBC2' },
  { id: 'unsupported', name: 'Unsupported' },
];

const GB_HARDWARE_MODES = { auto: 0, dmg: 1, cgb: 2 };

// One shared WASM instance for all adapters (the heap holds every GbCore).
const wasm = await createGbCore();

function toBytes(rom) {
  if (rom instanceof Uint8Array) return rom;
  if (ArrayBuffer.isView(rom)) return new Uint8Array(rom.buffer, rom.byteOffset, rom.byteLength);
  if (rom instanceof ArrayBuffer) return new Uint8Array(rom);
  throw new TypeError('ROM must be a Uint8Array');
}

export class GbAdapter {
  static coreInfo = Object.freeze({
    id: 'gb',
    name: 'Game Boy / Color',
    description: 'Real Game Boy / Game Boy Color core (SM83 CPU, PPU, APU, MBC1/MBC2/MBC3/MBC5, boot ROM support) from systems/gb/, compiled to WebAssembly.',
    mock: false,
    capabilities: Object.freeze({
      debugger: true,
      graphics: true,
      saveStates: true,
      audio: true,
      breakpoints: true,
      disassembleAround: true,
      stepInstruction: true,
    }),
  });

  /**
   * @param {{ system: object, rom?: Uint8Array|null, audio?: boolean,
   *           bootRom?: Uint8Array|null, hardware?: 'auto'|'dmg'|'cgb',
   *           onSerialByte?: ((sent: number, received: number) => void)|null }} options
   */
  constructor({ system, rom = null, audio = true, bootRom = null, hardware = 'auto', onSerialByte = null } = {}) {
    if (!system || typeof system !== 'object') throw new TypeError('GbAdapter needs a system descriptor');
    const hardwareMode = GB_HARDWARE_MODES[hardware];
    if (hardwareMode === undefined) {
      throw new Error(`hardware must be "auto", "dmg" or "cgb" (got ${String(hardware)})`);
    }
    this.coreInfo = GbAdapter.coreInfo;
    this.system = system;
    this.audio = audio !== false;
    this.breakpoints = new Set();
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this.frames = 0;
    this.ticks = 0;
    this.fb = new Uint8ClampedArray(GB_SCREEN_WIDTH * GB_SCREEN_HEIGHT * 4);
    this.romBytes = new Uint8Array(0);
    this.romHash = '';
    this.bootRom = null;
    this.hardware = hardware;
    this.onSerialByte = typeof onSerialByte === 'function' ? onSerialByte : null;
    this._serialCallback = null;
    this._serialCallbackPtr = 0;
    this._serialPeer = null;
    this.core = 0;
    this.w = wasm;
    if (!rom) throw new Error('GB core needs a ROM image (.gb/.gbc)');
    this.core = wasm._gb_create() >>> 0;
    if (!this.core) throw new Error('GB core could not be created');
    try {
      if (hardwareMode !== 0 && !wasm._gb_set_hardware_mode(this.core, hardwareMode)) {
        throw new Error(wasm.UTF8ToString(wasm._gb_last_error(this.core)) || 'GB core rejected the hardware mode');
      }
      if (this.onSerialByte) {
        this._serialCallback = (user, sent, received) => {
          this.onSerialByte(sent & 0xff, received & 0xff);
        };
        this._serialCallbackPtr = wasm.addFunction(this._serialCallback, 'viii');
        wasm._gb_set_serial_callback(this.core, 0, this._serialCallbackPtr);
      }
      if (bootRom !== null && bootRom !== undefined) this._applyBootRom(bootRom);
      this.loadROM(rom);
    } catch (err) {
      if (this._serialCallbackPtr) {
        wasm.removeFunction(this._serialCallbackPtr);
        this._serialCallbackPtr = 0;
      }
      wasm._gb_destroy(this.core);
      this.core = 0;
      throw err;
    }
  }

  /** Push a boot ROM image (or null/empty to clear) into the core. */
  _applyBootRom(bootRom) {
    const w = this.w;
    const core = this.core;
    let bytes = null;
    if (bootRom !== null && bootRom !== undefined) {
      const view = toBytes(bootRom);
      if (view.length > 0) bytes = view;
    }
    if (bytes === null) {
      w._gb_set_boot_rom(core, 0, 0);
      this.bootRom = null;
      return;
    }
    const ptr = w._malloc(bytes.length) >>> 0;
    if (!ptr) throw new Error('out of memory while loading boot ROM');
    let ok = false;
    try {
      w.HEAPU8.set(bytes, ptr);
      ok = w._gb_set_boot_rom(core, ptr, bytes.length) !== 0;
    } finally {
      w._free(ptr);
    }
    if (!ok) {
      const msg = w.UTF8ToString(w._gb_last_error(core));
      throw new Error(msg || 'GB core rejected the boot ROM image');
    }
    this.bootRom = bytes.slice();
  }

  /** Replace or clear (null) the boot ROM and reset the running machine. */
  loadBootRom(bootRom = null) {
    if (!this.core) throw new Error('GB core is destroyed');
    this._applyBootRom(bootRom);
    const w = this.w;
    w._gb_reset(this.core);
    w._gb_set_buttons(this.core, 0);
    w._gb_clear_audio(this.core);
    this.frames = 0;
    this.ticks = 0;
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this._syncFramebuffer();
  }

  /** Free the native core object. Optional (the adapter is usable without calling it). */
  destroy() {
    const peer = this._serialPeer;
    if (peer && peer._serialPeer === this) peer._serialPeer = null;
    this._serialPeer = null;
    if (this.core) {
      this.w._gb_destroy(this.core);
      this.core = 0;
    }
    if (this._serialCallbackPtr) {
      this.w.removeFunction(this._serialCallbackPtr);
      this._serialCallbackPtr = 0;
      this._serialCallback = null;
    }
  }

  // --- serial link host interface -------------------------------------------

  /** Deliver a partner byte to a core waiting in external-clock mode.
   * Completes the 8-bit transfer (and fires onSerialByte); returns true if a
   * transfer completed. */
  sendByte(byte) {
    if (!this.core) throw new Error('GB core is destroyed');
    return this.w._gb_serial_send_byte(this.core, byte & 0xff) !== 0;
  }

  /** True while this adapter is coupled to a serial partner. */
  get serialLinked() {
    return this._serialPeer !== null;
  }

  /** Couple two GB adapters bit-for-bit (full duplex: internal-clock master
   * on one side, external-clock slave on the other). Any previous partner of
   * either side is uncoupled. */
  connectSerial(other) {
    if (!this.core) throw new Error('GB core is destroyed');
    if (!other || !other.core) throw new TypeError('connectSerial needs another GbAdapter');
    if (other === this) throw new Error('cannot connect a GB core to itself');
    const ok = this.w._gb_serial_connect(this.core, other.core) !== 0;
    if (!ok) return false;
    const oldPeer = this._serialPeer;
    if (oldPeer && oldPeer !== other) oldPeer._serialPeer = null;
    const otherOld = other._serialPeer;
    if (otherOld && otherOld !== this) otherOld._serialPeer = null;
    this._serialPeer = other;
    other._serialPeer = this;
    return true;
  }

  /** Uncouple from the serial partner (both sides become unlinked). */
  disconnectSerial() {
    if (!this.core) return false;
    const peer = this._serialPeer;
    const ok = this.w._gb_serial_disconnect(this.core) !== 0;
    if (ok) {
      if (peer && peer._serialPeer === this) peer._serialPeer = null;
      this._serialPeer = null;
    }
    return ok;
  }

  // --- ROM / reset -----------------------------------------------------------

  loadROM(rom) {
    const bytes = toBytes(rom);
    if (bytes.length === 0) throw new Error('ROM file is empty');
    const w = this.w;
    const core = this.core;
    const ptr = w._malloc(bytes.length) >>> 0;
    if (!ptr) throw new Error('out of memory while loading ROM');
    let ok = false;
    try {
      w.HEAPU8.set(bytes, ptr);
      ok = w._gb_load_rom(core, ptr, bytes.length) !== 0;
    } finally {
      w._free(ptr);
    }
    if (!ok) {
      const msg = w.UTF8ToString(w._gb_last_error(core));
      throw new Error(msg || 'GB core rejected the ROM image');
    }
    this.romBytes = bytes.slice();
    this.romHash = hashHex(fnv1a32(this.romBytes));
    this.frames = 0;
    this.ticks = 0;
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    w._gb_set_buttons(core, 0);
    this._syncFramebuffer();
  }

  reset() {
    const w = this.w;
    const core = this.core;
    w._gb_reset(core);
    w._gb_set_buttons(core, 0);
    w._gb_clear_audio(core);
    this.frames = 0;
    this.ticks = 0;
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this._syncFramebuffer();
  }

  isHalted() {
    if (!this.core) return false;
    return (this._debugWord(3) & 0x10) !== 0;
  }

  // --- running ---------------------------------------------------------------

  /** See core-interface.md. See the file header for fast path vs. breakpoint path. */
  runFrame(inputMask = 0) {
    const w = this.w;
    const core = this.core;
    const mask = inputMask & 0xfff;
    this.inputMask = mask;
    w._gb_set_buttons(core, toGbButtons(mask));

    let cycles = 0;
    let instructions = 0;
    let stopped = 'frame';
    let breakpoint = null;

    if (this.isHalted()) {
      stopped = 'halt';
    } else if (this.breakpoints.size === 0) {
      const before = w._gb_instruction_count(core) >>> 0;
      cycles = w._gb_run_frame_raw(core) | 0;
      instructions = ((w._gb_instruction_count(core) >>> 0) - before) >>> 0;
      if (this.isHalted()) stopped = 'halt';
    } else {
      w._gb_clear_frame_complete(core);
      let guard = 0;
      for (;;) {
        if (w._gb_frame_complete(core)) break;
        if (cycles >= w._gb_frame_budget(core)) break;
        const p = w._gb_debug_u32(core) >>> 2;
        const d = w.HEAPU32;
        const pc = (d[p + 2] >>> 16) & 0xffff;
        if (this.breakpoints.has(pc) && pc !== this.ignoreBreakpoint) {
          stopped = 'breakpoint';
          breakpoint = pc;
          this.ignoreBreakpoint = pc;
          break;
        }
        this.ignoreBreakpoint = -1;
        const stepCycles = w._gb_step_instruction(core) | 0;
        cycles += stepCycles;
        instructions += 1;
        if ((w.HEAPU32[p + 3] & 0x10) !== 0) {
          stopped = 'halt';
          break;
        }
        if (++guard > 5_000_000) throw new Error('GB frame did not complete');
      }
    }

    this.frames += 1;
    this.ticks += cycles;
    this._syncFramebuffer();
    return { stopped, breakpoint, cycles, instructions, frames: this.frames, ticks: this.ticks };
  }

  /**
   * Run a sub-frame slice of up to `cycles` T-cycles in instruction steps,
   * without syncing the framebuffer (the caller syncs once per frame). Used
   * by runFrameLockstep() for the link cable: the two coupled cores exchange
   * serial bits inside their execution, so a master that runs a whole frame
   * would clock both bytes before the slave CPU can re-arm for the second.
   */
  runSlice(inputMask = 0, cycles = GB_CYCLES_PER_FRAME) {
    if (!this.core) throw new Error('GB core is destroyed');
    const w = this.w;
    const core = this.core;
    const mask = inputMask & 0xfff;
    this.inputMask = mask;
    w._gb_set_buttons(core, toGbButtons(mask));
    const budget = Math.max(1, Math.floor(cycles));
    let total = 0;
    let guard = 0;
    while (total < budget) {
      if (this.isHalted()) break;
      const step = w._gb_step_instruction(core) | 0;
      if (step <= 0) break;
      total += step;
      // A locked CPU (fatal stop) must not burn the rest of the slice.
      if ((++guard & 63) === 0 && this.isHalted()) break;
      if (guard > 1_000_000) throw new Error('GB slice did not advance');
    }
    this.ticks += total;
    return total;
  }

  /**
   * Run one nominal frame (70224 T-cycles) of two coupled adapters in
   * 256-cycle slices, partner first so the external-clock side is armed
   * before the internal-clock side starts a transfer. Both adapters update
   * frames/ticks; the main framebuffer is synced at the end (the partner's
   * syncs when getFramebuffer() is called). Returns the main FrameResult.
   */
  runFrameLockstep(partner, inputMask = 0, partnerMask = 0, slice = 256) {
    if (!this.core) throw new Error('GB core is destroyed');
    if (!partner || typeof partner.runSlice !== 'function') throw new TypeError('runFrameLockstep needs another GbAdapter');
    const mask = inputMask & 0xfff;
    const pmask = partnerMask & 0xfff;
    this.inputMask = mask;
    partner.inputMask = pmask;
    const before = this._instructionCount();
    let cycles = 0;
    let stopped = 'frame';
    const width = Math.max(1, Math.floor(slice));
    for (let t = 0; t < GB_CYCLES_PER_FRAME; t += width) {
      const n = Math.min(width, GB_CYCLES_PER_FRAME - t);
      partner.runSlice(pmask, n);
      cycles += this.runSlice(mask, n);
      if (this.isHalted()) {
        stopped = 'halt';
        break;
      }
    }
    this.frames += 1;
    partner.frames += 1;
    this._syncFramebuffer();
    const instructions = (this._instructionCount() - before) >>> 0;
    return { stopped, breakpoint: null, cycles, instructions, frames: this.frames, ticks: this.ticks };
  }

  _instructionCount() {
    return this.w._gb_instruction_count(this.core) >>> 0;
  }

  stepInstruction() {
    const w = this.w;
    const core = this.core;
    if (this.isHalted()) {
      this._syncFramebuffer();
      const pc = this._pc();
      const line = disassembleSm83((address) => this._readByte(address), pc);
      return { executed: false, halted: true, brk: false, pc, cycles: 0, ticks: this.ticks, text: line.text };
    }
    const cycles = w._gb_step_instruction(core) | 0;
    this.ticks += cycles;
    w._gb_clear_audio(core); // discard samples produced while paused/stepping
    this.ignoreBreakpoint = -1;
    this._syncFramebuffer();
    const pc = this._pc();
    const line = disassembleSm83((address) => this._readByte(address), pc);
    return {
      executed: true,
      halted: this.isHalted(),
      brk: false,
      pc,
      cycles,
      ticks: this.ticks,
      text: line.text,
    };
  }

  get fps() {
    return this.system && typeof this.system.fps === 'number' ? this.system.fps : 59.7275;
  }

  // --- breakpoints -----------------------------------------------------------

  setBreakpoints(addresses) {
    const next = new Set();
    for (const addr of addresses || []) {
      const value = Number(addr);
      if (Number.isInteger(value) && value >= 0 && value <= 0xffff) next.add(value);
    }
    this.breakpoints = next;
    if (!next.has(this.ignoreBreakpoint)) this.ignoreBreakpoint = -1;
  }

  getBreakpoints() {
    return [...this.breakpoints].sort((a, b) => a - b);
  }

  // --- video / audio ---------------------------------------------------------

  _syncFramebuffer() {
    if (!this.core) return;
    const w = this.w;
    const ptr = w._gb_framebuffer(this.core) >>> 2;
    const pixels = w.HEAPU32;
    const out = this.fb;
    for (let i = 0, n = GB_SCREEN_WIDTH * GB_SCREEN_HEIGHT; i < n; i++) {
      const px = pixels[ptr + i];
      const o = i * 4;
      out[o] = (px >>> 16) & 0xff;
      out[o + 1] = (px >>> 8) & 0xff;
      out[o + 2] = px & 0xff;
      out[o + 3] = 255;
    }
  }

  getFramebuffer() {
    this._syncFramebuffer();
    return this.fb;
  }

  getScreenSize() {
    return { width: GB_SCREEN_WIDTH, height: GB_SCREEN_HEIGHT };
  }

  drainAudio() {
    if (!this.audio || !this.core) return new Float32Array(0);
    const w = this.w;
    const core = this.core;
    const count = w._gb_audio_frames(core) >>> 0;
    if (count === 0) return new Float32Array(0);
    const ptr = w._gb_audio_data(core) >>> 1;
    const samples = w.HEAPU16;
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const left = (samples[ptr + i * 2] << 16) >> 16;
      const right = (samples[ptr + i * 2 + 1] << 16) >> 16;
      out[i] = ((left + right) / 2) / 32768;
    }
    w._gb_clear_audio(core);
    return out;
  }

  getAudioSampleRate() {
    return GB_SAMPLE_RATE;
  }

  // --- save states -----------------------------------------------------------

  /** Raw PGB3 save-state blob straight from the core (read-only snapshot). */
  _readStateBlob() {
    const w = this.w;
    const core = this.core;
    const size = w._gb_save_state(core, 0, 0) >>> 0;
    if (!size) throw new Error('GB core could not create a save state');
    const ptr = w._malloc(size) >>> 0;
    if (!ptr) throw new Error('out of memory while saving state');
    try {
      w._gb_save_state(core, ptr, size);
      return w.HEAPU8.slice(ptr, ptr + size);
    } finally {
      w._free(ptr);
    }
  }

  saveState() {
    const blob = this._readStateBlob();
    return {
      system: this.system && this.system.id === 'gbc' ? 'gbc' : 'gb',
      version: GB_STATE_VERSION,
      format: 'polycore-gb-wasm',
      romSize: this.romBytes.length,
      romHash: this.romHash,
      frames: this.frames,
      ticks: this.ticks,
      state: bytesToBase64(blob),
    };
  }

  loadState(state) {
    if (!state || typeof state !== 'object' || (state.system !== 'gb' && state.system !== 'gbc')) {
      throw new Error('Not a Game Boy save state');
    }
    if (typeof state.state !== 'string' || state.state.length === 0) {
      throw new Error('Game Boy save state is incomplete');
    }
    if (state.version !== undefined && state.version !== GB_STATE_VERSION) {
      if (state.version === 1 || state.version === 2) {
        throw new Error(`Game Boy save-state version ${state.version} is no longer supported (current version ${GB_STATE_VERSION}). The slot was left unchanged.`);
      }
      throw new Error(`Unsupported Game Boy save state version: ${state.version}`);
    }
    let bytes;
    try {
      bytes = base64ToBytes(state.state);
    } catch {
      throw new Error('Game Boy save state has invalid data');
    }
    if (bytes.length === 0) throw new Error('Game Boy save state is incomplete');
    // Reject old core blobs (versions 1/2) before touching the core so an
    // incompatible slot cannot change or corrupt the running machine.
    if (bytes.length >= 8 && pgbU32(bytes, 0) === PGB_MAGIC) {
      const blobVersion = pgbU32(bytes, 4);
      if (blobVersion === 1 || blobVersion === 2) {
        throw new Error(`Game Boy save-state version ${blobVersion} is no longer supported (current version ${GB_STATE_VERSION}). The slot was left unchanged.`);
      }
    }

    const w = this.w;
    const core = this.core;
    const ptr = w._malloc(bytes.length) >>> 0;
    if (!ptr) throw new Error('out of memory while loading state');
    let ok = false;
    try {
      w.HEAPU8.set(bytes, ptr);
      ok = w._gb_load_state(core, ptr, bytes.length) !== 0;
    } finally {
      w._free(ptr);
    }
    if (!ok) {
      const msg = w.UTF8ToString(w._gb_last_error(core));
      throw new Error(msg || 'invalid Game Boy save state');
    }
    this.frames = Number.isFinite(state.frames) && state.frames >= 0 ? Math.floor(state.frames) : 0;
    this.ticks = Number.isFinite(state.ticks) && state.ticks >= 0 ? Math.floor(state.ticks) : 0;
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    w._gb_set_buttons(core, 0);
    this._syncFramebuffer();
  }

  // --- save RAM --------------------------------------------------------------

  /** Copy of the battery save image: cartridge RAM plus the 16-byte RTC trailer
   * ("RTC1") for MBC3 RTC cartridges; empty for ROM-only cartridges. */
  getSaveRam() {
    const w = this.w;
    const core = this.core;
    const size = w._gb_get_save_ram_size(core) >>> 0;
    if (!size) return new Uint8Array(0);
    const ptr = w._malloc(size) >>> 0;
    if (!ptr) throw new Error('out of memory while reading save RAM');
    try {
      w._gb_read_save_ram(core, ptr, size);
      return w.HEAPU8.slice(ptr, ptr + size);
    } finally {
      w._free(ptr);
    }
  }

  /** Replace the cartridge RAM; the image must match the cartridge's RAM size. */
  loadSaveRam(data) {
    const bytes = toBytes(data);
    const w = this.w;
    const core = this.core;
    const size = w._gb_get_save_ram_size(core) >>> 0;
    if (bytes.length !== size) {
      throw new Error(`Save RAM size mismatch: expected ${size} bytes, got ${bytes.length}`);
    }
    if (size === 0) return;
    const ptr = w._malloc(size) >>> 0;
    if (!ptr) throw new Error('out of memory while writing save RAM');
    try {
      w.HEAPU8.set(bytes, ptr);
      if (!w._gb_write_save_ram(core, ptr, size)) {
        throw new Error('GB core rejected the save RAM image');
      }
    } finally {
      w._free(ptr);
    }
  }

  // --- debugger --------------------------------------------------------------

  getMemorySize() {
    return GB_ADAPTER_MEMORY_SIZE;
  }

  _debugWord(index) {
    const w = this.w;
    const ptr = w._gb_debug_u32(this.core) >>> 2;
    return w.HEAPU32[ptr + index] >>> 0;
  }

  _pc() {
    return (this._debugWord(2) >>> 16) & 0xffff;
  }

  /** Bus read, same access as the CPU (used for memory view and disassembly). */
  _readByte(address) {
    return this.w._gb_bus_read(this.core, address & 0xffff) & 0xff;
  }

  /** Copy of a memory range (clamped to the 64 KiB address space). */
  readMemory(address, length) {
    const start = Math.max(0, Math.min(0xffff, address | 0));
    const len = Math.max(0, Math.min(GB_ADAPTER_MEMORY_SIZE - start, length | 0));
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) out[i] = this._readByte(start + i);
    return out;
  }

  disassemble(address, count = 8) {
    const out = [];
    let pc = address & 0xffff;
    const n = Math.max(1, Math.min(256, count | 0));
    const read = (value) => this._readByte(value);
    for (let i = 0; i < n; i++) {
      const line = disassembleSm83(read, pc);
      out.push(line);
      pc = (pc + line.length) & 0xffff;
    }
    return out;
  }

  /** Disassembly window around PC; scans back up to 24 bytes, never below address 0. */
  disassembleAround(pc, before = 3, after = 9) {
    return disassembleAroundSm83((address) => this._readByte(address), pc, before, after);
  }

  getDebugSnapshot() {
    const w = this.w;
    const core = this.core;
    const ptr = w._gb_debug_u32(core) >>> 2;
    const d = w.HEAPU32;
    const w0 = d[ptr] >>> 0;
    const w1 = d[ptr + 1] >>> 0;
    const w2 = d[ptr + 2] >>> 0;
    const status = d[ptr + 3] >>> 0;
    const ppuWord = d[ptr + 4] >>> 0;
    const mapperId = d[ptr + 5] >>> 0;
    const header = d[ptr + 8] >>> 0;

    const a = w0 & 0xff;
    const f = (w0 >>> 8) & 0xff;
    const b = (w0 >>> 16) & 0xff;
    const c = (w0 >>> 24) & 0xff;
    const dd = w1 & 0xff;
    const e = (w1 >>> 8) & 0xff;
    const h = (w1 >>> 16) & 0xff;
    const l = (w1 >>> 24) & 0xff;
    const sp = w2 & 0xffff;
    const pc = (w2 >>> 16) & 0xffff;
    const locked = (status & 0x10) !== 0;
    const mapper = GB_MAPPERS[mapperId] || { id: `unknown-${mapperId}`, name: `Unknown (${mapperId})` };

    return {
      core: 'gb',
      coreName: 'GB/GBC SM83',
      arch: 'sm83',
      system: this.system ? this.system.id : 'gb',
      registers: { A: a, F: f, B: b, C: c, D: dd, E: e, H: h, L: l, PC: pc, SP: sp },
      flags: {
        z: (f & 0x80) !== 0,
        n: (f & 0x40) !== 0,
        h: (f & 0x20) !== 0,
        c: (f & 0x10) !== 0,
      },
      pairs: { BC: (b << 8) | c, DE: (dd << 8) | e, HL: (h << 8) | l },
      frames: this.frames,
      ticks: this.ticks,
      cyclesPerFrame: GB_CYCLES_PER_FRAME,
      instructions: w._gb_instruction_count(core) >>> 0,
      halted: (status & 0x14) !== 0, // HALT instruction or locked (fatal stop)
      haltReason: locked ? 'halt' : null,
      inputMask: this.inputMask,
      romSize: this.romBytes.length,
      romHash: this.romHash,
      memorySize: GB_ADAPTER_MEMORY_SIZE,
      mapper,
      ime: (status & 0x01) !== 0,
      eiPending: (status & 0x02) !== 0,
      haltBug: (status & 0x08) !== 0,
      locked,
      cgb: (status & 0x20) !== 0,
      bootRomActive: (status & 0x200) !== 0,
      dmgCompat: (status & 0x400) !== 0,
      hardwareCgb: (status & 0x800) !== 0,
      doubleSpeed: (status & 0x40) !== 0,
      ppu: {
        mode: ppuWord & 0xff,
        line: (ppuWord >>> 8) & 0xff,
        dot: (ppuWord >>> 16) & 0x1ff,
        lcdOn: (status & 0x80) !== 0,
      },
      header: {
        cgbFlag: header & 0xff,
        cartType: (header >>> 8) & 0xff,
        battery: (header & (1 << 16)) !== 0,
        rtc: (header & (1 << 17)) !== 0,
        rumble: (header & (1 << 18)) !== 0,
        romBanks: d[ptr + 6] >>> 0,
        ramSize: d[ptr + 7] >>> 0,
      },
    };
  }

  /**
   * Live debugger snapshot read without side effects. The WASM C API only
   * exposes packed debug words, so this peeks at the core's existing PGB3
   * state blob (`gb_save_state`, which serializes without changing machine
   * state) and reads the PPU block (VRAM both banks, OAM, palette RAM, DMG
   * shades, LCD registers), the APU registers/channels and the serial block.
   * No core code is changed and no registers are read through the bus.
   */
  getGraphicsSnapshot() {
    const gfx = parsePgb3Graphics(this._readStateBlob());
    // The PPU state is authoritative: a CGB ROM loaded under the 'gb' descriptor is still CGB.
    gfx.system = gfx.cgb ? 'gbc' : 'gb';
    gfx.serial.linked = this._serialPeer !== null;
    const snap = this.getDebugSnapshot();
    gfx.rom = {
      mapper: snap.mapper,
      cartType: snap.header.cartType,
      cgbFlag: snap.header.cgbFlag,
      battery: snap.header.battery,
      rtc: snap.header.rtc,
      rumble: snap.header.rumble,
      romBanks: snap.header.romBanks,
      ramSize: snap.header.ramSize,
      // MBC5 RAM-bank register bit 3 drives the rumble motor on rumble carts.
      rumbleActive: !!snap.header.rumble && snap.mapper.id === 'mbc5' && ((gfx.cart?.ramBank ?? 0) & 0x08) !== 0,
    };
    return gfx;
  }
}

// PGB3 layout (systems/gb/src/gameboy.cpp, version 3): 16-byte header,
// cartridge block (8 bytes + RAM vector + 11 bytes RTC), 17-byte CPU block,
// PPU block (PPU::serialize, incl. round-7 FIFO/fetcher state), APU block
// (fixed part + pending samples vector), 7-byte timer, 6-byte serial block,
// 3-byte joypad, then WRAM/HRAM/system/DMA state and the checksum.
const PGB_MAGIC = 0x31424750; // "PGB1"
const GB_STATE_VERSION = 3;
const PGB3_PPU_BASE = 56; // 16 header + 23 cart + 17 CPU; + cartridge RAM size
const PGB3_PPU_SIZE = 109186; // serialized PPU fields + VRAM/OAM/palette/framebuffer/DMG colours
// PPU block offsets (relative to PPU base): 16 header bytes (cgb, compat,
// 14 registers), timing words, OAM scan/latches, round-5 mode 3 state and the
// round-7 pixel FIFOs, fetcher latches and LCD quirk counters.
const PGB3_PPU_VRAM = 338;
const PGB3_PPU_OAM = PGB3_PPU_VRAM + 0x4000;
const PGB3_PPU_BG_CRAM = PGB3_PPU_OAM + 0xa0;
const PGB3_PPU_OBJ_CRAM = PGB3_PPU_BG_CRAM + 0x40;
const PGB3_PPU_DMG_COLORS = PGB3_PPU_OBJ_CRAM + 0x40 + 160 * 144 * 4;
const PGB3_APU_SIZE = 202; // fixed part before the pending samples
const PGB3_APU_SAMPLES = 198; // offset of the u32 sample count inside the APU block
const PGB3_APU_NR = 3; // offset of nr_[0x20] (FF10..FF2F)
const PGB3_APU_CH_ON = [72, 105, 138, 154]; // CH1..CH4 .on offsets (round 6 APU layout)
const PGB3_TIMER_SIZE = 7; // counter u16, tima, tma, tac, overflow_delay, prev_signal
const PGB3_SERIAL_SIZE = 6; // sb, sc, bits_left, shift_out, timer i16
const PGB3_JOYPAD_SIZE = 3; // select, buttons, line_low

function pgbU16(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8)) & 0xffff;
}

function pgbU32(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function pgbI16(bytes, offset) {
  const value = pgbU16(bytes, offset);
  return value & 0x8000 ? value - 0x10000 : value;
}

function pgbI32(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) | 0;
}

/** Parse the PPU, APU/audio, serial and DMA/boot blocks of a PGB3 blob. */
export function parsePgb3Graphics(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('PGB3 state must be a Uint8Array');
  if (bytes.length < 24) throw new Error('PGB3 state is too small');
  if (pgbU32(bytes, 0) !== PGB_MAGIC) throw new Error('not a PolyCore GB save state');
  const version = pgbU32(bytes, 4);
  if (version !== GB_STATE_VERSION) {
    throw new Error(`unsupported GB save-state version ${version} (current version ${GB_STATE_VERSION})`);
  }
  const ramSize = pgbU32(bytes, 12);
  const base = PGB3_PPU_BASE + ramSize;
  const ppuEnd = base + PGB3_PPU_SIZE;
  if (bytes.length < ppuEnd) throw new Error('PGB3 state is truncated');

  const cgb = bytes[base] !== 0;
  const compat = bytes[base + 1] !== 0;
  const lcdc = bytes[base + 2];
  const line = bytes[base + 16];
  const mode = bytes[base + 19];
  const lcdOn = (lcdc & 0x80) !== 0;
  const lyc = bytes[base + 6];
  const statRaw = bytes[base + 3];
  const registers = {
    lcdc,
    stat: 0x80 | (statRaw & 0x78) | (line === lyc ? 0x04 : 0) | (lcdOn ? mode & 3 : 0),
    ly: lcdOn ? line : 0,
    lyc,
    scx: bytes[base + 5],
    scy: bytes[base + 4],
    wx: bytes[base + 11],
    wy: bytes[base + 10],
    bgp: bytes[base + 7],
    obp0: bytes[base + 8],
    obp1: bytes[base + 9],
    vbk: bytes[base + 12],
    bcps: bytes[base + 13],
    ocps: bytes[base + 14],
    opri: bytes[base + 15],
    mode,
    dot: pgbI16(bytes, base + 17),
    line,
    statLine: bytes[base + 20],
    windowLine: bytes[base + 21],
    renderWinLine: bytes[base + 22],
    lcdOn,
    compat,
  };
  const dmgColors = [];
  for (let i = 0; i < 4; i++) {
    const value = pgbU32(bytes, base + PGB3_PPU_DMG_COLORS + i * 4);
    dmgColors.push([(value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
  }

  // PPU pipeline: pixel FIFOs, OAM scan/fetch latches, mode 3 timing and the
  // LCD off/on quirk state appended by the round-5/7 PPU serializer.
  const ppuTiming = {
    bgFifoCount: pgbI16(bytes, base + 117),
    objFifoCount: pgbI16(bytes, base + 168),
    bgFifoHead: pgbI16(bytes, base + 115),
    bgDiscard: bytes[base + 119],
    bgFetcherStep: bytes[base + 102],
    bgFetcherTimer: bytes[base + 316],
    fetchTile: bytes[base + 322],
    fetchAttr: bytes[base + 323],
    fetchBank: bytes[base + 324],
    fetchOffset: pgbU16(bytes, base + 318),
    winFetchOffset: pgbU16(bytes, base + 320),
    pixelX: pgbI16(bytes, base + 105),
    firstPixelDot: pgbI16(bytes, base + 107),
    stallDots: pgbI16(bytes, base + 109),
    mode3Length: pgbI16(bytes, base + 111),
    windowStarted: bytes[base + 103] !== 0,
    windowLineCounted: bytes[base + 104] !== 0,
    spriteFetchCount: bytes[base + 100],
    lastSpriteFetchOam: bytes[base + 101],
    lineSpriteCount: bytes[base + 37],
    spritePendingValid: bytes[base + 266],
    lcdFirstFrame: bytes[base + 329] !== 0,
    lcdOffGlitch: bytes[base + 330] !== 0,
    lcdOffHeld: bytes[base + 331] !== 0,
    dmgGlitchFrame: bytes[base + 332] !== 0,
    dmgOffMidframe: bytes[base + 333] !== 0,
    lcdOffDots: pgbI32(bytes, base + 334),
  };

  // Salvage-able cartridge registers (the RAM bank register also carries the
  // MBC5 rumble bit 3; the header bit is added by the adapter).
  const cart = {
    ramEnabled: bytes[16] !== 0,
    bank1: bytes[17],
    bank2: bytes[18],
    bankingMode: bytes[19],
    romBank: pgbU16(bytes, 20),
    ramBank: bytes[22],
  };

  // APU block: powered, fs_step, fs_skip, nr[0x20], wave_ram[16],
  // wave_window, vin_level, high-pass caps, CH1 (33), CH2 (33), CH3 (16),
  // CH4 (20), accumulators, then the pending samples.
  const apu = ppuEnd;
  if (bytes.length < apu + PGB3_APU_SIZE) throw new Error('PGB3 state is truncated');
  const powered = bytes[apu] !== 0;
  const nr = apu + PGB3_APU_NR;
  const active = PGB3_APU_CH_ON.map((offset) => powered && bytes[apu + offset] !== 0);
  const nr52 = (0x70 | (powered ? 0x80 : 0) | (active[0] ? 1 : 0) | (active[1] ? 2 : 0) | (active[2] ? 4 : 0) | (active[3] ? 8 : 0)) & 0xff;
  const audio = {
    powered,
    nr52,
    nr50: bytes[nr + 0x14] & 0xff, // FF24
    nr51: bytes[nr + 0x15] & 0xff, // FF25
    channels: active,
  };

  // Serial block sits after APU samples + timer (forward parse, bounds-checked).
  const sampleCount = pgbU32(bytes, apu + PGB3_APU_SAMPLES);
  if (sampleCount > (1 << 20)) throw new Error('PGB3 state is corrupt');
  const serial = apu + PGB3_APU_SIZE + sampleCount * 2 + PGB3_TIMER_SIZE;
  if (serial + PGB3_SERIAL_SIZE + PGB3_JOYPAD_SIZE + 4 > bytes.length) throw new Error('PGB3 state is truncated');
  const scStored = bytes[serial + 1];
  const bitsLeft = bytes[serial + 2];
  const transferring = (scStored & 0x80) !== 0 && bitsLeft > 0;
  const serialState = {
    sb: bytes[serial],
    sc: (0x7c | (scStored & 0x81) | (cgb ? scStored & 0x02 : 0x02)) & 0xff,
    scStored,
    bitsLeft,
    shiftOut: bytes[serial + 3],
    timer: pgbI16(bytes, serial + 4),
    transferring,
    internalClock: transferring && (scStored & 0x01) !== 0,
    externalClock: transferring && (scStored & 0x01) === 0,
    linked: false,
  };

  // Machine block after joypad: WRAM vector, HRAM, system flags, OAM/HDMA DMA
  // state and the frame-sequencer edge. Parse forward so a layout change fails
  // loudly instead of returning shifted values.
  let cursor = serial + PGB3_SERIAL_SIZE + PGB3_JOYPAD_SIZE;
  const wramSize = pgbU32(bytes, cursor);
  if (wramSize > (1 << 20)) throw new Error('PGB3 state is corrupt');
  cursor += 4 + wramSize + 127; // wram vector, HRAM
  // wram_bank, if, ie, cgb, hardware_cgb, dmg_compat, requested_hardware,
  // boot_enabled, boot_cgb_active, double_speed, key1_prepare
  const machineEnd = cursor + 11 + 4 + 13 + 1 + 4;
  if (machineEnd > bytes.length) throw new Error('PGB3 state is truncated');
  const m = cursor;
  const bootMapped = bytes[m + 7] !== 0;
  const bootCgbActive = bytes[m + 8] !== 0;
  const doubleSpeed = bytes[m + 9] !== 0;
  const key1Prepare = bytes[m + 10] & 1;
  const dmaOff = m + 11;
  const oamSource = bytes[dmaOff];
  const oamIndex = bytes[dmaOff + 1];
  const oamRemaining = bytes[dmaOff + 2];
  const oamDelay = bytes[dmaOff + 3];
  const h = dmaOff + 4;
  const hdmaSource = pgbU16(bytes, h);
  const hdmaDest = pgbU16(bytes, h + 2);
  const hdmaBlocks = bytes[h + 4];
  const hdmaActive = bytes[h + 5] !== 0;
  const hdmaGdma = bytes[h + 6] !== 0;
  const hdmaBusy = bytes[h + 7] !== 0;
  const hdmaStartDelay = bytes[h + 8];
  const hdmaBlockPos = bytes[h + 9];
  const hdmaPause = pgbU16(bytes, h + 10);
  const hdmaDotAccum = bytes[h + 12];
  const key1Value = cgb ? (0x7e | key1Prepare | (doubleSpeed ? 0x80 : 0)) & 0xff : 0xff;

  return {
    kind: 'gb',
    format: 'pgb3',
    version,
    cgb,
    dmgCompat: compat,
    registers,
    vram: bytes.slice(base + PGB3_PPU_VRAM, base + PGB3_PPU_VRAM + 0x4000),
    oam: bytes.slice(base + PGB3_PPU_OAM, base + PGB3_PPU_OAM + 0xa0),
    bgCram: bytes.slice(base + PGB3_PPU_BG_CRAM, base + PGB3_PPU_BG_CRAM + 0x40),
    objCram: bytes.slice(base + PGB3_PPU_OBJ_CRAM, base + PGB3_PPU_OBJ_CRAM + 0x40),
    dmgColors,
    ppuTiming,
    cart,
    key1: {
      value: key1Value,
      currentSpeed: doubleSpeed,
      prepare: key1Prepare !== 0,
      cgb,
    },
    dma: {
      oamSource,
      oamIndex,
      oamRemaining,
      oamDelay,
      oamActive: oamRemaining > 0,
      hdmaSource,
      hdmaDest,
      hdmaBlocks,
      hdmaActive,
      hdmaGdma,
      hdmaBusy,
      hdmaStartDelay,
      hdmaBlockPos,
      hdmaPause,
      hdmaDotAccum,
      hdma1: (hdmaSource >>> 8) & 0xff,
      hdma2: hdmaSource & 0xf0,
      hdma3: (hdmaDest >>> 8) & 0x1f,
      hdma4: hdmaDest & 0xf0,
      hdma5: hdmaActive ? (hdmaBlocks & 0x7f) : (0x80 | (hdmaBlocks & 0x7f)),
    },
    boot: {
      mapped: bootMapped,
      cgbActive: bootCgbActive,
      ff50: bootMapped ? 0x00 : 0x01,
    },
    serial: serialState,
    audio,
  };
}
