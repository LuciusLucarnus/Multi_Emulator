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
//   - Save states: the core's PGB1 blob (CPU, PPU, APU, WRAM/VRAM/OAM, HRAM,
//     timer, joypad, cartridge RAM/RTC) is base64-encoded in a JSON object
//     together with frames/ticks. Pending audio is cleared on loadState();
//     breakpoints are owned by the frontend and stay untouched.
//   - Save RAM: getSaveRam()/loadSaveRam() expose the cartridge RAM (sizes
//     from the ROM header, 0 for ROM-only cartridges).
//   - DMG/CGB: the system descriptor decides the save-state/system tag ('gb'
//     for DMG, 'gbc' for CGB); the core still detects the CGB flag from the
//     ROM header (snapshot.cgb/header.cgbFlag) and the frontend selects the
//     matching system entry after loading.
//   - Debugger: getDebugSnapshot() reads the packed register/debug words from
//     the C API and returns the 8-bit layout (A,B,C,D,E,H,L,F + PC/SP, pairs
//     BC/DE/HL, flags Z/N/H/C; the panel shows Z/N/H/C and the DMG/CGB mode)
//     plus extras: IME,
//     EI pending, HALT/HALT bug, locked, CGB mode, double speed, PPU position,
//     mapper and cartridge header summary. readMemory() uses the bus read
//     (same access as the CPU, no write side effects).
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
  { id: 'unsupported', name: 'Unsupported' },
];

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
    description: 'Real Game Boy / Game Boy Color core (SM83 CPU, PPU, APU, MBC1/MBC3/MBC5) from systems/gb/, compiled to WebAssembly.',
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
   * @param {{ system: object, rom?: Uint8Array|null, audio?: boolean }} options
   */
  constructor({ system, rom = null, audio = true } = {}) {
    if (!system || typeof system !== 'object') throw new TypeError('GbAdapter needs a system descriptor');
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
    this.core = 0;
    this.w = wasm;
    if (!rom) throw new Error('GB core needs a ROM image (.gb/.gbc)');
    this.core = wasm._gb_create() >>> 0;
    if (!this.core) throw new Error('GB core could not be created');
    try {
      this.loadROM(rom);
    } catch (err) {
      wasm._gb_destroy(this.core);
      this.core = 0;
      throw err;
    }
  }

  /** Free the native core object. Optional (the adapter is usable without calling it). */
  destroy() {
    if (this.core) {
      this.w._gb_destroy(this.core);
      this.core = 0;
    }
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

  /** Raw PGB1 save-state blob straight from the core (read-only snapshot). */
  _readPgb1Blob() {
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
    const blob = this._readPgb1Blob();
    return {
      system: this.system && this.system.id === 'gbc' ? 'gbc' : 'gb',
      version: 1,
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
    if (state.version !== undefined && state.version !== 1) {
      throw new Error(`Unsupported Game Boy save state version: ${state.version}`);
    }
    let bytes;
    try {
      bytes = base64ToBytes(state.state);
    } catch {
      throw new Error('Game Boy save state has invalid data');
    }
    if (bytes.length === 0) throw new Error('Game Boy save state is incomplete');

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
    w._gb_clear_audio(core);
    this._syncFramebuffer();
  }

  // --- save RAM --------------------------------------------------------------

  /** Copy of the cartridge RAM (empty for ROM-only cartridges). */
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
   * Live PPU snapshot for the debugger graphics views. The WASM C API only
   * exposes packed debug words, so this peeks at the core's existing PGB1
   * state blob (`gb_save_state`, which serializes without changing machine
   * state) and reads the PPU block directly: VRAM (both banks), OAM, palette
   * RAM, DMG shades and the LCD registers. No core code is changed and no
   * registers are read through the bus (no side effects).
   */
  getGraphicsSnapshot() {
    const blob = this._readPgb1Blob();
    const gfx = parsePgb1Graphics(blob);
    // The PPU state is authoritative: a CGB ROM loaded under the 'gb' descriptor is still CGB.
    gfx.system = gfx.cgb ? 'gbc' : 'gb';
    return gfx;
  }
}

// PGB1 layout (systems/gb/src/gameboy.cpp): 16-byte header, cartridge block
// (8 bytes + RAM vector + 11 bytes RTC), 17-byte CPU block, then the PPU
// block serialized in PPU::serialize order.
const PGB1_MAGIC = 0x31424750; // "PGB1"
const PGB1_VERSION = 1;
const PGB1_PPU_BASE = 56; // 16 header + 23 cart + 17 CPU; + cartridge RAM size
const PGB1_PPU_VRAM = 23;
const PGB1_PPU_OAM = PGB1_PPU_VRAM + 0x4000;
const PGB1_PPU_BG_CRAM = PGB1_PPU_OAM + 0xa0;
const PGB1_PPU_OBJ_CRAM = PGB1_PPU_BG_CRAM + 0x40;
const PGB1_PPU_DMG_COLORS = PGB1_PPU_OBJ_CRAM + 0x40 + 160 * 144 * 4;
const PGB1_PPU_SIZE = PGB1_PPU_DMG_COLORS + 16;

function pgb1U32(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function pgb1I16(bytes, offset) {
  const value = bytes[offset] | (bytes[offset + 1] << 8);
  return value & 0x8000 ? value - 0x10000 : value;
}

/** Parse the PPU part of a PGB1 blob into the debugger graphics snapshot. */
export function parsePgb1Graphics(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('PGB1 state must be a Uint8Array');
  if (bytes.length < 20) throw new Error('PGB1 state is too small');
  if (pgb1U32(bytes, 0) !== PGB1_MAGIC) throw new Error('not a PolyCore GB save state');
  if (pgb1U32(bytes, 4) !== PGB1_VERSION) throw new Error('unsupported PGB1 state version');
  const ramSize = pgb1U32(bytes, 12);
  const base = PGB1_PPU_BASE + ramSize;
  if (bytes.length < base + PGB1_PPU_SIZE) throw new Error('PGB1 state is truncated');

  const lcdc = bytes[base + 1];
  const line = bytes[base + 15];
  const mode = bytes[base + 18];
  const lcdOn = (lcdc & 0x80) !== 0;
  const lyc = bytes[base + 5];
  const statRaw = bytes[base + 2];
  const registers = {
    lcdc,
    stat: 0x80 | (statRaw & 0x78) | (line === lyc ? 0x04 : 0) | (lcdOn ? mode & 3 : 0),
    ly: lcdOn ? line : 0,
    lyc,
    scx: bytes[base + 4],
    scy: bytes[base + 3],
    wx: bytes[base + 10],
    wy: bytes[base + 9],
    bgp: bytes[base + 6],
    obp0: bytes[base + 7],
    obp1: bytes[base + 8],
    vbk: bytes[base + 11],
    bcps: bytes[base + 12],
    ocps: bytes[base + 13],
    opri: bytes[base + 14],
    mode,
    dot: pgb1I16(bytes, base + 16),
    line,
    windowLine: bytes[base + 20],
    lcdOn,
  };
  const dmgColors = [];
  for (let i = 0; i < 4; i++) {
    const value = pgb1U32(bytes, base + PGB1_PPU_DMG_COLORS + i * 4);
    dmgColors.push([(value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
  }
  return {
    kind: 'gb',
    format: 'pgb1',
    cgb: bytes[base] !== 0,
    registers,
    vram: bytes.slice(base + PGB1_PPU_VRAM, base + PGB1_PPU_VRAM + 0x4000),
    oam: bytes.slice(base + PGB1_PPU_OAM, base + PGB1_PPU_OAM + 0xa0),
    bgCram: bytes.slice(base + PGB1_PPU_BG_CRAM, base + PGB1_PPU_BG_CRAM + 0x40),
    objCram: bytes.slice(base + PGB1_PPU_OBJ_CRAM, base + PGB1_PPU_OBJ_CRAM + 0x40),
    dmgColors,
  };
}
