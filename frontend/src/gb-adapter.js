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
//   - Super Game Boy: option `sgb: true` enables the SGB receiver (DMG-based;
//     commands need a user-supplied DMG boot ROM handshake). Cartridge camera
//     captures receive a deterministic 128x112 mock image (4 levels) through
//     the core's camera callback, kept for the debugger.
//   - Save states: the core's PGB1 blob (version 5: CPU incl. STOP state, PPU
//     incl. framebuffer and SGB shade buffer, APU incl. DAC fade state and
//     pending audio samples, WRAM/VRAM/OAM, HRAM, timer, joypad, serial
//     shifter/timer/SC/SB, SGB and IR state, cartridge RAM/RTC plus
//     MBC7/HuC1/HuC3/MMM01/TAMA5/Camera/MBC6 state) is base64-encoded in a JSON
//     object (version 5) together with frames/ticks. Legacy core blobs (PGB1
//     version 1-4) and older JSON envelopes (version 1-4) are accepted: the
//     core verifies the checksum and converts the old layouts to v5. Round-12
//     v5 blobs (before the 40-byte DAC fade/HPF fields in the APU block) are
//     upgraded by migrateGbV5StateBlob() before they reach the core. Corrupt or
//     incompatible states are rejected without changing the running machine;
//     breakpoints are owned by the frontend and stay untouched. After
//     loadState() the picture and audio queue are immediately restored.
//   - Save RAM: getSaveRam()/loadSaveRam() expose the battery save image:
//     cartridge RAM plus a 16-byte MBC3 RTC trailer ("RTC1") for RTC carts.
//   - Serial link: option `onSerialByte(sent, received)` receives every
//     completed 8-bit transfer; sendByte(byte) completes an active
//     external-clock transfer with a host byte; connectSerial(other) couples
//     two adapters bit-for-bit (internal clock master / external clock slave);
//     disconnectSerial() uncouples and updates the linked flag on both sides.
//     Round 13 adds cableDelay (ticks) and connectSerialRing(others) for 3-4
//     core rings. The checked-in WASM builds expose the C++ pair link but not
//     the round-13 ring/cable-delay C API, so rings and non-zero delays use a
//     JS byte-level bridge over the existing host serial interface (full
//     duplex, one master clock, buffered unarmed slave bytes).
//   - DMG/CGB: the system descriptor decides the save-state/system tag ('gb'
//     for DMG, 'gbc' for CGB); the core still detects the CGB flag from the
//     ROM header (snapshot.cgb/header.cgbFlag) and the frontend selects the
//     matching system entry after loading.
//   - Debugger: getDebugSnapshot() reads the packed register/debug words from
//     the C API and returns the 8-bit layout (A,B,C,D,E,F,H,L + PC/SP, pairs
//     BC/DE/HL, flags Z/N/H/C; the panel shows Z/N/H/C and the DMG/CGB mode)
//     plus extras: IME, EI pending, HALT/HALT bug, locked, CGB mode, double
//     speed, PPU position, mapper (incl. MBC1M, the round-9 mappers and MBC6),
//     rumble, GBC IR port (FF56), STOP state, MBC7 sensor/EEPROM, Camera,
//     MBC6 flash flags (word 10 bits 12-14) and HuC1/HuC3/MMM01 flags,
//     effective hardware (CGB / DMG compatibility),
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
export const GB_CABLE_DELAY_MAX = 65535;

function normalizeCableDelay(ticks) {
  const n = Math.round(Number(ticks));
  return Number.isFinite(n) ? Math.max(0, Math.min(GB_CABLE_DELAY_MAX, n)) : 0;
}

/** JS host-side serial ring for 3-4 GB cores and/or non-zero cable delay.
 * The core's round-13 C++ ring/delay API is not exported by the checked-in
 * WASM build; this bridge implements the same byte-level routing with the
 * existing serial send/receive host interface. One member generates the
 * internal clock; its completed byte is captured together with every other
 * member's outgoing SB byte and delivered to successor ports (with optional
 * delay in T-cycles). */
class JsSerialRingBridge {
  constructor(members, delay = 0) {
    this.members = members;
    this.delay = normalizeCableDelay(delay);
    this._handling = false;
    for (const member of members) {
      member._serialBridge = this;
      member._serialRing = members;
      member._serialPeer = null;
      member._serialPending = [];
    }
  }

  _index(member) {
    return this.members.indexOf(member);
  }

  _readSb(member) {
    return member.w._gb_bus_read(member.core, 0xff01) & 0xff;
  }

  _writeSb(member, value) {
    member.w._gb_bus_write(member.core, 0xff01, value & 0xff);
  }

  _armedExternal(member) {
    if (!member.core) return false;
    const sc = member.w._gb_bus_read(member.core, 0xff02) & 0xff;
    return (sc & 0x80) !== 0 && (sc & 0x01) === 0;
  }

  onTransfer(member, sent, received) {
    if (!this.members.includes(member)) {
      member._emitSerialByte(sent, received);
      return;
    }
    const sc = member.core ? (member.w._gb_bus_read(member.core, 0xff02) & 0xff) : 0;
    if ((sc & 0x01) === 0 || this._handling) {
      // External-clock completion (delivered byte) or nested callback.
      member._emitSerialByte(sent, received);
      return;
    }
    this._handling = true;
    try {
      const n = this.members.length;
      const index = this._index(member);
      const outgoing = this.members.map((m, i) => (i === index ? sent & 0xff : (m.core ? this._readSb(m) : 0xff)));
      if (typeof member.onSerialRound === 'function') {
        try {
          member.onSerialRound(outgoing, this.members);
        } catch {
          // statistics hooks must never break a serial transfer
        }
      }
      const incomingFor = (i) => outgoing[(i - 1 + n) % n];
      const masterIn = incomingFor(index);
      // Patch the master's SB before complete_transfer() raises the serial IRQ.
      if (member.core) this._writeSb(member, masterIn);
      member._emitSerialByte(sent, masterIn);
      for (let step = 1; step < n; step++) {
        const j = (index + step) % n;
        this._schedule(this.members[j], incomingFor(j));
      }
    } finally {
      this._handling = false;
    }
  }

  _schedule(target, byte) {
    if (!target || !target.core) return;
    if (this.delay <= 0) {
      if (this._deliver(target, byte)) return;
      if (target._serialPending.length >= 8) target._serialPending.shift();
      target._serialPending.push({ byte: byte & 0xff, remaining: 0 });
      return;
    }
    if (target._serialPending.length >= 8) target._serialPending.shift();
    target._serialPending.push({ byte: byte & 0xff, remaining: this.delay });
  }

  _deliver(target, byte) {
    if (!this._armedExternal(target)) return false;
    return target.w._gb_serial_send_byte(target.core, byte & 0xff) !== 0;
  }

  drain() {
    for (const member of this.members) {
      if (!member.core) continue;
      while (member._serialPending.length && member._serialPending[0].remaining <= 0 && this._armedExternal(member)) {
        const item = member._serialPending[0];
        if (member.w._gb_serial_send_byte(member.core, item.byte & 0xff) === 0) break;
        member._serialPending.shift();
      }
    }
  }

  advance(cycles) {
    const n = Math.max(0, Math.floor(cycles));
    if (!n) {
      this.drain();
      return;
    }
    for (const member of this.members) {
      for (const item of member._serialPending) {
        if (item.remaining > 0) item.remaining = Math.max(0, item.remaining - n);
      }
    }
    this.drain();
  }

  clearPending() {
    for (const member of this.members) member._serialPending = [];
  }

  setDelay(ticks) {
    this.delay = normalizeCableDelay(ticks);
  }

  disconnect() {
    for (const member of this.members) {
      if (member._serialBridge === this) {
        member._serialBridge = null;
        member._serialRing = null;
        member._serialPeer = null;
        member._serialPending = [];
      }
    }
    this.members = [];
  }
}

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
  { id: 'mbc7', name: 'MBC7' },
  { id: 'huc1', name: 'HuC1' },
  { id: 'huc3', name: 'HuC3' },
  { id: 'mmm01', name: 'MMM01' },
  { id: 'tama5', name: 'TAMA5' },
  { id: 'camera', name: 'Game Boy Camera' },
  { id: 'mbc6', name: 'MBC6' },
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
    description: 'Real Game Boy / Game Boy Color core (SM83 CPU, PPU, APU, MBC1/MBC2/MBC3/MBC5/MBC6/MBC7/HuC1/HuC3/MMM01/TAMA5/Camera, SGB, IR, boot ROM support) from systems/gb/, compiled to WebAssembly.',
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
   *           sgb?: boolean, colorCorrection?: boolean, cableDelay?: number,
   *           onSerialByte?: ((sent: number, received: number) => void)|null }} options
   */
  constructor({ system, rom = null, audio = true, bootRom = null, hardware = 'auto', sgb = false, colorCorrection = false, cableDelay = 0, onSerialByte = null } = {}) {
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
    this.sgb = sgb === true;
    this._colorCorrection = colorCorrection === true;
    this.onSerialByte = typeof onSerialByte === 'function' ? onSerialByte : null;
    this._serialCallback = null;
    this._serialCallbackPtr = 0;
    this._serialPeer = null;
    this._serialBridge = null;
    this._serialRing = null;
    this._serialPending = [];
    this.onSerialRound = null;
    this._cableDelay = normalizeCableDelay(cableDelay);
    this._lastAudioPeak = 0;
    this._lastAudioRms = 0;
    this._cameraCallback = null;
    this._cameraCallbackPtr = 0;
    this._cameraImage = null;
    this.core = 0;
    this.w = wasm;
    if (!rom) throw new Error('GB core needs a ROM image (.gb/.gbc)');
    this.core = wasm._gb_create() >>> 0;
    if (!this.core) throw new Error('GB core could not be created');
    try {
      this._syncColorCorrection();
      // SGB hardware is DMG-based; an explicit hardware mode below overrides it.
      if (this.sgb && !wasm._gb_set_sgb(this.core, 1)) {
        throw new Error(wasm.UTF8ToString(wasm._gb_last_error(this.core)) || 'GB core rejected the SGB mode');
      }
      if (hardwareMode !== 0 && !wasm._gb_set_hardware_mode(this.core, hardwareMode)) {
        throw new Error(wasm.UTF8ToString(wasm._gb_last_error(this.core)) || 'GB core rejected the hardware mode');
      }
      // Always install the callback so the JS serial ring bridge also works
      // for adapters created without an onSerialByte listener.
      this._serialCallback = (user, sent, received) => {
        if (this._serialBridge) {
          this._serialBridge.onTransfer(this, sent & 0xff, received & 0xff);
          return;
        }
        this._emitSerialByte(sent & 0xff, received & 0xff);
      };
      this._serialCallbackPtr = wasm.addFunction(this._serialCallback, 'viii');
      wasm._gb_set_serial_callback(this.core, 0, this._serialCallbackPtr);
      // Game Boy Camera mock: fill 128x112 pixel levels (0..3) with the same
      // deterministic block pattern as the core's default mock image.
      this._cameraCallback = (user, ptr, width, height) => {
        const heap = this.w.HEAPU8;
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) heap[ptr + y * width + x] = ((x >> 4) + (y >> 4)) & 3;
        }
        this._cameraImage = heap.slice(ptr, ptr + width * height);
      };
      this._cameraCallbackPtr = wasm.addFunction(this._cameraCallback, 'viiii');
      wasm._gb_set_camera_image_callback(this.core, 0, this._cameraCallbackPtr);
      if (bootRom !== null && bootRom !== undefined) this._applyBootRom(bootRom);
      this.loadROM(rom);
    } catch (err) {
      if (this._serialCallbackPtr) {
        wasm.removeFunction(this._serialCallbackPtr);
        this._serialCallbackPtr = 0;
      }
      if (this._cameraCallbackPtr) {
        wasm.removeFunction(this._cameraCallbackPtr);
        this._cameraCallbackPtr = 0;
      }
      wasm._gb_destroy(this.core);
      this.core = 0;
      throw err;
    }
  }

  _emitSerialByte(sent, received) {
    if (typeof this.onSerialByte === 'function') this.onSerialByte(sent & 0xff, received & 0xff);
  }

  /** Host option: GBC LCD colour correction (standard off, not in save states). */
  _syncColorCorrection() {
    if (!this.core) return;
    if (typeof this.w._gb_set_color_correction === 'function') {
      this.w._gb_set_color_correction(this.core, this._colorCorrection ? 1 : 0);
    }
  }

  /** Current colour-correction state from the core (or the cached option). */
  get colorCorrection() {
    if (this.core && typeof this.w._gb_color_correction === 'function') {
      return this.w._gb_color_correction(this.core) !== 0;
    }
    return this._colorCorrection;
  }

  /** Toggle GBC LCD colour correction live without resetting the machine. */
  setColorCorrection(enabled = true) {
    if (!this.core) throw new Error('GB core is destroyed');
    this._colorCorrection = enabled === true;
    if (typeof this.w._gb_set_color_correction !== 'function') {
      throw new Error('GB WASM build lacks gb_set_color_correction');
    }
    this.w._gb_set_color_correction(this.core, this._colorCorrection ? 1 : 0);
    return this.colorCorrection;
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
    this._syncColorCorrection();
    this._syncFramebuffer();
  }

  /** Free the native core object. Optional (the adapter is usable without calling it). */
  destroy() {
    if (this._serialBridge) this._serialBridge.disconnect();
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
    if (this._cameraCallbackPtr) {
      this.w.removeFunction(this._cameraCallbackPtr);
      this._cameraCallbackPtr = 0;
      this._cameraCallback = null;
    }
    this._cameraImage = null;
  }

  // --- serial link host interface -------------------------------------------

  /** Deliver a partner byte to a core waiting in external-clock mode.
   * Completes the 8-bit transfer (and fires onSerialByte); returns true if a
   * transfer completed. */
  sendByte(byte) {
    if (!this.core) throw new Error('GB core is destroyed');
    return this.w._gb_serial_send_byte(this.core, byte & 0xff) !== 0;
  }

  /** True while this adapter is coupled to a serial partner or ring. */
  get serialLinked() {
    return this._serialPeer !== null || this._serialBridge !== null;
  }

  /** Direct partner adapter for a pair link (null for a ring). */
  get linkPeer() {
    return this._serialPeer;
  }

  /** Cable delay in T-cycles (clock-edge delay for the clock-emitting port). */
  get serialCableDelay() {
    return this._cableDelay;
  }

  /** Set the cable delay live (kept when reconnecting; host option). */
  setSerialCableDelay(ticks = 0) {
    const n = normalizeCableDelay(ticks);
    this._cableDelay = n;
    if (this._serialBridge) this._serialBridge.setDelay(n);
    return n;
  }

  /** Ring membership (array) while connected in a JS ring, else null. */
  get serialRing() {
    return this._serialRing;
  }

  /** Underlying JS serial bridge while a ring or non-zero delay is active. */
  get serialBridge() {
    return this._serialBridge;
  }

  _disconnectExistingLink() {
    if (this._serialBridge) {
      this._serialBridge.disconnect();
      return;
    }
    if (this._serialPeer) {
      const peer = this._serialPeer;
      if (peer._serialPeer === this) {
        peer.w._gb_serial_disconnect(peer.core);
        peer._serialPeer = null;
      }
      this.w._gb_serial_disconnect(this.core);
      this._serialPeer = null;
    }
  }

  _connectBridge(members, delay) {
    const seen = new Set();
    for (const member of members) {
      if (!member || !member.core) throw new TypeError('connectSerial needs another GbAdapter');
      if (seen.has(member)) throw new Error('cannot connect a GB core to itself');
      seen.add(member);
    }
    // Drop old links on every member first (pair or ring).
    for (const member of members) {
      if (member._serialBridge) member._serialBridge.disconnect();
      for (const other of members) {
        if (other !== member && member._serialPeer === other) member._disconnectExistingLink();
      }
      if (member._serialPeer && !members.includes(member._serialPeer)) member._disconnectExistingLink();
    }
    new JsSerialRingBridge(members, delay);
    return true;
  }

  /** Couple two GB adapters bit-for-bit (full duplex: internal-clock master
   * on one side, external-clock slave on the other). Any previous partner of
   * either side is uncoupled. With a non-zero cable delay the pair runs over
   * the JS byte bridge so the clock edge delay can be applied. */
  connectSerial(other) {
    if (!this.core) throw new Error('GB core is destroyed');
    if (!other || !other.core) throw new TypeError('connectSerial needs another GbAdapter');
    if (other === this) throw new Error('cannot connect a GB core to itself');
    const delay = Math.max(this._cableDelay, other._cableDelay || 0);
    if (delay > 0) return this._connectBridge([this, other], delay);
    this._disconnectExistingLink();
    if (other._serialBridge) other._serialBridge.disconnect();
    if (other._serialPeer && other._serialPeer !== this) other._disconnectExistingLink();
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

  /** Couple 2-4 adapters in a ring (this adapter is port 0). Each port sends
   * to the next and receives from the previous one; one port uses the
   * internal clock, the others external clock. Returns true when linked. */
  connectSerialRing(others) {
    if (!this.core) throw new Error('GB core is destroyed');
    const rest = Array.isArray(others) ? others : [others];
    const members = [this, ...rest];
    if (members.length < 2 || members.length > 4) {
      throw new RangeError('Serial ring needs 2 to 4 GB adapters');
    }
    const delay = Math.max(...members.map((m) => (m && m._cableDelay) || 0));
    if (members.length === 2 && delay <= 0) return this.connectSerial(members[1]);
    return this._connectBridge(members, delay);
  }

  /** Uncouple from the serial partner/ring (both sides become unlinked). */
  disconnectSerial() {
    if (!this.core) return false;
    if (this._serialBridge) {
      const had = this._serialBridge.members.length > 0;
      this._serialBridge.disconnect();
      this._serialPending = [];
      return had;
    }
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
    this._syncColorCorrection();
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
    this._lastAudioPeak = 0;
    this._lastAudioRms = 0;
    if (this._serialBridge) this._serialBridge.clearPending();
    this._syncColorCorrection();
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
    if (this._serialBridge) this._serialBridge.drain();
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
    if (this._serialBridge) this._serialBridge.drain();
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
      if (this._serialBridge) this._serialBridge.advance(n);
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
    let peak = 0;
    let sumSq = 0;
    for (let i = 0; i < count; i++) {
      const left = (samples[ptr + i * 2] << 16) >> 16;
      const right = (samples[ptr + i * 2 + 1] << 16) >> 16;
      const value = ((left + right) / 2) / 32768;
      out[i] = value;
      const abs = Math.abs(value);
      if (abs > peak) peak = abs;
      sumSq += value * value;
    }
    this._lastAudioPeak = peak;
    this._lastAudioRms = count ? Math.sqrt(sumSq / count) : 0;
    w._gb_clear_audio(core);
    return out;
  }

  getAudioSampleRate() {
    return GB_SAMPLE_RATE;
  }

  // --- save states -----------------------------------------------------------

  /** Raw PGB1 v5 save-state blob straight from the core (read-only snapshot). */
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
      // Older JSON envelopes (v1-v4) carry legacy PGB1 blobs; the core checks
      // the checksum and converts them to v5. Anything newer is unknown.
      if (!(Number.isInteger(state.version) && state.version >= 1 && state.version <= GB_STATE_VERSION)) {
        throw new Error(`Unsupported Game Boy save state version: ${state.version}`);
      }
    }
    let bytes;
    try {
      bytes = base64ToBytes(state.state);
    } catch {
      throw new Error('Game Boy save state has invalid data');
    }
    if (bytes.length === 0) throw new Error('Game Boy save state is incomplete');
    let mapperId = 0;
    try {
      mapperId = this.getDebugSnapshot().mapper.id === 'mbc6' ? 12 : 0;
    } catch {
      mapperId = 0;
    }
    // Round-12 v5 blobs predate the 40-byte DAC fade/HPF fields in the APU
    // block; upgrade them before the core parses the current v5 layout.
    bytes = migrateGbV5StateBlob(bytes, { mapperId });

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
    this._syncColorCorrection();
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

  /** Set the raw MBC7 accelerometer X/Y values used on the next latch (neutral $81D0). */
  setAccelerometer(x, y) {
    if (!this.core) throw new Error('GB core is destroyed');
    this.w._gb_set_mbc7_accel(this.core, x & 0xffff, y & 0xffff);
  }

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
    const flags = d[ptr + 9] >>> 0;
    const flags2 = d[ptr + 10] >>> 0;
    const accel = d[ptr + 11] >>> 0;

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
    const mbc1Multicart = (flags & 0x08) !== 0;
    let mapper = GB_MAPPERS[mapperId] || { id: `unknown-${mapperId}`, name: `Unknown (${mapperId})` };
    if (mapperId === 1 && mbc1Multicart) mapper = { id: 'mbc1m', name: 'MBC1M' };
    const headerInfo = {
      cgbFlag: header & 0xff,
      cartType: (header >>> 8) & 0xff,
      battery: (header & (1 << 16)) !== 0,
      rtc: (header & (1 << 17)) !== 0,
      rumble: (header & (1 << 18)) !== 0,
      romBanks: d[ptr + 6] >>> 0,
      ramSize: d[ptr + 7] >>> 0,
    };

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
      colorCorrection: this.colorCorrection,
      ppu: {
        mode: ppuWord & 0xff,
        line: (ppuWord >>> 8) & 0xff,
        dot: (ppuWord >>> 16) & 0x1ff,
        lcdOn: (status & 0x80) !== 0,
      },
      header: headerInfo,
      // Round 8/9/10 debug words [9], [10], [11] (see gb_adapter.hpp).
      mbc1Multicart,
      sgb: {
        hardware: (flags & 0x02) !== 0,
        active: (flags & 0x04) !== 0,
      },
      stop: {
        speedSwitchWait: (flags & 0x10) !== 0,
        lowPowerHalt: (flags & 0x20) !== 0,
        speedSwitchPending: (flags & 0x40) !== 0,
      },
      rumbleActive: (flags & 0x01) !== 0,
      ir: {
        ledOn: (flags & 0x80) !== 0,
        receivingLight: (flags & 0x100) !== 0,
      },
      huc1: {
        irMode: (flags2 & 0x01) !== 0,
        led: (flags2 & 0x02) !== 0,
        light: (flags2 & 0x04) !== 0,
      },
      huc3: {
        irMode: (flags2 & 0x08) !== 0,
        led: (flags2 & 0x10) !== 0,
        light: (flags2 & 0x20) !== 0,
      },
      mmm01: { mapped: (flags2 & 0x40) !== 0 },
      mbc7: {
        present: mapperId === 6,
        latched: (flags2 & 0x80) !== 0,
        rumble: (flags2 & 0x100) !== 0,
        eepromEwen: (flags2 & 0x800) !== 0,
        accelX: accel & 0xffff,
        accelY: (accel >>> 16) & 0xffff,
      },
      camera: {
        regsSelected: (flags2 & 0x200) !== 0,
        busy: (flags2 & 0x400) !== 0,
      },
      mbc6: {
        present: mapperId === 12,
        flashEnabled: (flags2 & 0x1000) !== 0,
        flashWriteEnabled: (flags2 & 0x2000) !== 0,
        sector0Protected: (flags2 & 0x4000) !== 0,
      },
    };
  }

  /**
   * Live debugger snapshot read without side effects. The WASM C API only
   * exposes packed debug words, so this peeks at the core's existing PGB1 v5
   * state blob (`gb_save_state`, which serializes without changing machine
   * state) and reads the PPU block (VRAM both banks, OAM, palette RAM, DMG
   * shades, LCD registers), the APU registers/channels, the serial block and
   * the Camera registers. SGB, IR, MBC7 and Camera status come from the
   * round-8/9 debug words and getters.
   */
  getGraphicsSnapshot() {
    const snap = this.getDebugSnapshot();
    // MBC6 v5 blobs append a ~1 MiB flash tail to the cartridge block, so the
    // PPU/APU offsets shift by that amount for mapper 12 only.
    const gfx = parsePgb5Graphics(this._readStateBlob(), { mapperId: snap.mapper.id === 'mbc6' ? 12 : 0 });
    // The PPU state is authoritative: a CGB ROM loaded under the 'gb' descriptor is still CGB.
    gfx.system = gfx.cgb ? 'gbc' : 'gb';
    gfx.serial.linked = this.serialLinked;
    gfx.colorCorrection = this.colorCorrection;
    const w = this.w;
    const core = this.core;
    // Round 13 CGB PCM12/PCM34 taps (read-only; DMG reads $FF) and the last
    // drained audio level for the debugger's audible-output check. Kept next
    // to (not inside) gfx.audio so existing audio snapshots stay unchanged.
    gfx.pcm = gfx.cgb
      ? { pcm12: this._readByte(0xff76), pcm34: this._readByte(0xff77) }
      : null;
    gfx.audioOutput = {
      pendingFrames: w._gb_audio_frames(core) >>> 0,
      lastPeak: this._lastAudioPeak,
      lastRms: this._lastAudioRms,
    };
    gfx.rom = {
      mapper: snap.mapper,
      cartType: snap.header.cartType,
      cgbFlag: snap.header.cgbFlag,
      battery: snap.header.battery,
      rtc: snap.header.rtc,
      rumble: snap.header.rumble,
      romBanks: snap.header.romBanks,
      ramSize: snap.header.ramSize,
      mbc1Multicart: snap.mbc1Multicart,
      // Motor output (MBC5 RAM-bank bit 3 or MBC7 bit 3) from debug word [9].
      rumbleActive: snap.rumbleActive,
    };

    // Super Game Boy: PAL set (4 x 4 BGR555), 20 x 18 tile attributes, MASK_EN.
    const palettes = [];
    for (let p = 0; p < 4; p++) {
      const colors = [];
      for (let c = 0; c < 4; c++) colors.push(w._gb_sgb_palette(core, p, c) & 0x7fff);
      palettes.push(colors);
    }
    const attributes = new Uint8Array(20 * 18);
    for (let ty = 0; ty < 18; ty++) {
      for (let tx = 0; tx < 20; tx++) attributes[ty * 20 + tx] = w._gb_sgb_attribute(core, tx, ty) & 3;
    }
    gfx.sgb = {
      hardware: snap.sgb.hardware,
      active: snap.sgb.active,
      maskMode: w._gb_sgb_mask_mode(core) & 3,
      commandCount: w._gb_sgb_command_count(core) >>> 0,
      lastCommand: w._gb_sgb_last_command(core) & 0xff,
      sound: w._gb_sgb_sound(core) >>> 0,
      palettes,
      attributes,
    };

    gfx.rumble = {
      active: snap.rumbleActive,
      mbc5: snap.mapper.id === 'mbc5',
      mbc7: snap.mbc7.rumble,
      header: snap.header.rumble,
    };

    gfx.ir = {
      ledOn: snap.ir.ledOn,
      receivingLight: snap.ir.receivingLight,
      huc1: {
        mode: w._gb_huc1_ir_mode(core) !== 0,
        led: w._gb_huc1_ir_led(core) !== 0,
        light: w._gb_huc1_ir_light(core) !== 0,
      },
      huc3: {
        mode: w._gb_huc3_ir_mode(core) !== 0,
        led: w._gb_huc3_ir_led(core) !== 0,
        light: w._gb_huc3_ir_light(core) !== 0,
      },
    };

    const eepromSize = w._gb_mbc7_eeprom_size(core) >>> 0;
    const eeprom = new Uint8Array(eepromSize);
    for (let i = 0; i < eepromSize; i++) eeprom[i] = w._gb_mbc7_eeprom_byte(core, i) & 0xff;
    gfx.mbc7 = {
      present: snap.mbc7.present,
      latched: snap.mbc7.latched,
      rumble: snap.mbc7.rumble,
      eepromEwen: snap.mbc7.eepromEwen,
      eepromSize,
      eeprom,
      accelX: snap.mbc7.accelX,
      accelY: snap.mbc7.accelY,
    };

    gfx.mbc6 = snap.mbc6;

    gfx.camera = {
      present: snap.mapper.id === 'camera',
      regsSelected: snap.camera.regsSelected,
      busy: w._gb_camera_active(core) !== 0,
      remaining: w._gb_camera_remaining(core) >>> 0,
      total: w._gb_camera_total(core) >>> 0,
      rejections: w._gb_camera_rejections(core) >>> 0,
      lastRejected: w._gb_camera_last_rejected(core) & 0xff,
      registers: gfx.camera.regs,
      latched: gfx.camera.latched,
      image: this._cameraImage ? this._cameraImage.slice() : null,
      imageWidth: 128,
      imageHeight: 112,
    };
    return gfx;
  }
}

// PGB1 v5 layout (systems/gb/src/gameboy.cpp, version 5): 16-byte header,
// cartridge block (15 bytes + RAM vector + 11 bytes RTC + 781 bytes round-9
// mapper state), 20-byte CPU block, PPU block (PPU::serialize, incl. round-7
// FIFO/fetcher state and the round-8 2-bit SGB shade buffer), APU block (fixed
// part + pending samples vector), 7-byte timer, 6-byte serial block, 4-byte
// joypad (incl. wake_edge), then WRAM/HRAM/system/DMA/round-8 state and the
// checksum. MBC6 carts append window registers, flash state, 128-byte
// program buffers, 256 hidden bytes and the 1 MiB flash vector (+4-byte count)
// to the cartridge block, shifting everything after it.
// Round 13 keeps version 5 but inserts 40 bytes of DAC level/fade fields after
// sum_cycles_ in the APU block (before the sample count); round-12 v5 blobs
// are upgraded by migrateGbV5StateBlob() before loading.
const PGB_MAGIC = 0x31424750; // "PGB1"
const GB_STATE_VERSION = 5;
const PGB5_PPU_BASE = 847; // 16 header + 811 cart + 20 CPU; + cartridge RAM size
const PGB5_MBC6_EXTRA = 1049108; // round-10 MBC6 cart tail (11 + 4 + 1 + 128 + 128 + 256 + 4 + 1048576)
const PGB5_PPU_SIZE = 132226; // serialized PPU fields + VRAM/OAM/palette/framebuffer/SGB shades/DMG colours
// Game Boy Camera registers/capture in the cartridge block (round 9).
const PGB5_CAMERA_REGS = 704; // cam_regs[0x36], cam_latched[0x36], busy, paused, remaining, total, rejections, lastRejected
// PPU block offsets (relative to PPU base): 16 header bytes (cgb, compat,
// 14 registers), timing words, OAM scan/latches, round-5 mode 3 state and the
// round-7 pixel FIFOs, fetcher latches and LCD quirk counters.
const PGB5_PPU_VRAM = 338;
const PGB5_PPU_OAM = PGB5_PPU_VRAM + 0x4000;
const PGB5_PPU_BG_CRAM = PGB5_PPU_OAM + 0xa0;
const PGB5_PPU_OBJ_CRAM = PGB5_PPU_BG_CRAM + 0x40;
const PGB5_PPU_DMG_COLORS = PGB5_PPU_OBJ_CRAM + 0x40 + 160 * 144 * 4 + 160 * 144;
const PGB5_APU_OLD_SIZE = 202; // round 1-12 fixed part before pending samples
const PGB5_APU_OLD_SAMPLES = 198; // old sample-count offset inside the APU block
const PGB5_APU_ADDED_BYTES = 40; // round 13: 4*i32 + 4*i32 + 4*u16 DAC fade fields
const PGB5_APU_SIZE = PGB5_APU_OLD_SIZE + PGB5_APU_ADDED_BYTES; // 242
const PGB5_APU_SAMPLES = PGB5_APU_OLD_SAMPLES + PGB5_APU_ADDED_BYTES; // 238
const PGB5_APU_NR = 3; // offset of nr_[0x20] (FF10..FF2F)
const PGB5_APU_CH_ON = [72, 105, 138, 154]; // CH1..CH4 .on offsets (round 6 APU layout)
const PGB5_TIMER_SIZE = 7; // counter u16, tima, tma, tac, overflow_delay, prev_signal
const PGB5_SERIAL_SIZE = 6; // sb, sc, bits_left, shift_out, timer i16
const PGB5_JOYPAD_SIZE = 4; // select, buttons, line_low, wake_edge (round 8)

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

function pgbV5ApuBase(bytes, mapperExtra = 0) {
  const ramSize = pgbU32(bytes, 12);
  return PGB5_PPU_BASE + ramSize + mapperExtra + PGB5_PPU_SIZE;
}

// A PGB5 layout candidate is plausible when the sample count and every offset
// derived from it stay in bounds and the following WRAM vector has size 0x8000.
function pgbV5LayoutValid(bytes, apuBase, fixedSize, sampleOffset) {
  if (apuBase < 16 || apuBase + fixedSize + PGB5_TIMER_SIZE + PGB5_SERIAL_SIZE + PGB5_JOYPAD_SIZE + 4 > bytes.length - 4) return false;
  const sampleCount = pgbU32(bytes, apuBase + sampleOffset);
  if (sampleCount > (1 << 20)) return false;
  const serial = apuBase + fixedSize + sampleCount * 2 + PGB5_TIMER_SIZE;
  const machine = serial + PGB5_SERIAL_SIZE + PGB5_JOYPAD_SIZE;
  if (machine + 4 > bytes.length - 4) return false;
  return pgbU32(bytes, machine) === 0x8000;
}

function pgbV5ChecksumValid(bytes) {
  if (bytes.length < 24) return false;
  const stored = pgbU32(bytes, bytes.length - 4);
  return fnv1a32(bytes.subarray(0, bytes.length - 4)) === stored;
}

/** Upgrade a round-12 PGB1 version-5 state blob (APU without the 40-byte DAC
 * fade/HPF fields) to the current round-13 v5 layout by inserting 40 zero
 * bytes between the APU fixed part and the pending samples and rewriting the
 * trailing FNV-1a checksum. Blobs that already use the new layout, other
 * versions or blobs with an invalid checksum are returned unchanged. */
export function migrateGbV5StateBlob(bytes, { mapperId = 0 } = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 24) return bytes;
  if (pgbU32(bytes, 0) !== PGB_MAGIC || pgbU32(bytes, 4) !== GB_STATE_VERSION) return bytes;
  if (!pgbV5ChecksumValid(bytes)) return bytes;
  const extras = mapperId === 12 ? [PGB5_MBC6_EXTRA, 0] : [0, PGB5_MBC6_EXTRA];
  for (const extra of extras) {
    const apuBase = pgbV5ApuBase(bytes, extra);
    if (pgbV5LayoutValid(bytes, apuBase, PGB5_APU_SIZE, PGB5_APU_SAMPLES)) return bytes;
  }
  for (const extra of extras) {
    const apuBase = pgbV5ApuBase(bytes, extra);
    if (!pgbV5LayoutValid(bytes, apuBase, PGB5_APU_OLD_SIZE, PGB5_APU_OLD_SAMPLES)) continue;
    const insertAt = apuBase + PGB5_APU_OLD_SAMPLES;
    const out = new Uint8Array(bytes.length + PGB5_APU_ADDED_BYTES);
    out.set(bytes.subarray(0, insertAt), 0);
    // out[insertAt .. insertAt + 39] stays zero (DAC offsets/fade counters).
    out.set(bytes.subarray(insertAt, bytes.length - 4), insertAt + PGB5_APU_ADDED_BYTES);
    const bodyLen = out.length - 4;
    const checksum = fnv1a32(out.subarray(0, bodyLen));
    out[bodyLen] = checksum & 0xff;
    out[bodyLen + 1] = (checksum >>> 8) & 0xff;
    out[bodyLen + 2] = (checksum >>> 16) & 0xff;
    out[bodyLen + 3] = (checksum >>> 24) & 0xff;
    return out;
  }
  return bytes;
}

/** Parse the PPU, APU/audio, serial and DMA/boot blocks of a PGB5 blob.
 * `mapperId` 12 (MBC6) skips the round-10 MBC6 flash tail in the cart block. */
export function parsePgb5Graphics(bytes, { mapperId = 0 } = {}) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('PGB5 state must be a Uint8Array');
  if (bytes.length < 24) throw new Error('PGB5 state is too small');
  if (pgbU32(bytes, 0) !== PGB_MAGIC) throw new Error('not a PolyCore GB save state');
  const version = pgbU32(bytes, 4);
  if (version !== GB_STATE_VERSION) {
    throw new Error(`unsupported GB save-state version ${version} (current version ${GB_STATE_VERSION})`);
  }
  const ramSize = pgbU32(bytes, 12);
  const base = PGB5_PPU_BASE + ramSize + (mapperId === 12 ? PGB5_MBC6_EXTRA : 0);
  const ppuEnd = base + PGB5_PPU_SIZE;
  if (bytes.length < ppuEnd) throw new Error('PGB5 state is truncated');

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
    const value = pgbU32(bytes, base + PGB5_PPU_DMG_COLORS + i * 4);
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
  // MBC5/MBC7 rumble bit 3; the header bit is added by the adapter).
  const cart = {
    ramEnabled: bytes[16] !== 0,
    bank1: bytes[17],
    bank2: bytes[18],
    bankingMode: bytes[19],
    romBank: pgbU16(bytes, 20),
    ramBank: bytes[22],
  };
  // Game Boy Camera registers and capture counters (cartridge block, round 9).
  const cam = ramSize + PGB5_CAMERA_REGS;
  if (bytes.length < cam + 0x36 * 2 + 11) throw new Error('PGB5 state is truncated');
  const camera = {
    regs: bytes.slice(cam, cam + 0x36),
    latched: bytes.slice(cam + 0x36, cam + 0x6c),
    busy: bytes[cam + 0x6c] !== 0,
    paused: bytes[cam + 0x6d] !== 0,
    remaining: pgbU32(bytes, cam + 0x6e),
    total: pgbU32(bytes, cam + 0x72),
    rejections: pgbU32(bytes, cam + 0x76),
    lastRejected: bytes[cam + 0x7a],
  };

  // APU block: powered, fs_step, fs_skip, nr[0x20], wave_ram[16],
  // wave_window, vin_level, high-pass caps, CH1 (33), CH2 (33), CH3 (16),
  // CH4 (20), accumulators, [round 13: DAC fade/offset fields], then the
  // pending samples. Detect the round-12 v5 layout for read-only snapshots
  // (loadState migrates old blobs before the core sees them).
  const apu = ppuEnd;
  const apuNew = pgbV5LayoutValid(bytes, apu, PGB5_APU_SIZE, PGB5_APU_SAMPLES);
  const apuOld = !apuNew && pgbV5LayoutValid(bytes, apu, PGB5_APU_OLD_SIZE, PGB5_APU_OLD_SAMPLES);
  const apuLayout = apuOld
    ? { fixed: PGB5_APU_OLD_SIZE, samples: PGB5_APU_OLD_SAMPLES, legacyApu: true }
    : { fixed: PGB5_APU_SIZE, samples: PGB5_APU_SAMPLES, legacyApu: false };
  if (bytes.length < apu + apuLayout.fixed) throw new Error('PGB5 state is truncated');
  const powered = bytes[apu] !== 0;
  const nr = apu + PGB5_APU_NR;
  const active = PGB5_APU_CH_ON.map((offset) => powered && bytes[apu + offset] !== 0);
  const nr52 = (0x70 | (powered ? 0x80 : 0) | (active[0] ? 1 : 0) | (active[1] ? 2 : 0) | (active[2] ? 4 : 0) | (active[3] ? 8 : 0)) & 0xff;
  const audio = {
    powered,
    nr52,
    nr50: bytes[nr + 0x14] & 0xff, // FF24
    nr51: bytes[nr + 0x15] & 0xff, // FF25
    channels: active,
  };

  // Serial block sits after APU samples + timer (forward parse, bounds-checked).
  const sampleCount = pgbU32(bytes, apu + apuLayout.samples);
  if (sampleCount > (1 << 20)) throw new Error('PGB5 state is corrupt');
  const serial = apu + apuLayout.fixed + sampleCount * 2 + PGB5_TIMER_SIZE;
  if (serial + PGB5_SERIAL_SIZE + PGB5_JOYPAD_SIZE + 4 > bytes.length) throw new Error('PGB5 state is truncated');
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
  let cursor = serial + PGB5_SERIAL_SIZE + PGB5_JOYPAD_SIZE;
  const wramSize = pgbU32(bytes, cursor);
  if (wramSize > (1 << 20)) throw new Error('PGB5 state is corrupt');
  cursor += 4 + wramSize + 127; // wram vector, HRAM
  // wram_bank, if, ie, cgb, hardware_cgb, dmg_compat, requested_hardware,
  // boot_enabled, boot_cgb_active, double_speed, key1_prepare
  const machineEnd = cursor + 11 + 4 + 13 + 1 + 4;
  if (machineEnd > bytes.length) throw new Error('PGB5 state is truncated');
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
  // Round 11 stores the VRAM base bit ($8000) in the internal destination;
  // expose the VRAM offset (0x0000-0x1fff) like the HDMA3/HDMA4 registers.
  const hdmaDest = pgbU16(bytes, h + 2) & 0x1fff;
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
    format: 'pgb5',
    version,
    cgb,
    dmgCompat: compat,
    registers,
    vram: bytes.slice(base + PGB5_PPU_VRAM, base + PGB5_PPU_VRAM + 0x4000),
    oam: bytes.slice(base + PGB5_PPU_OAM, base + PGB5_PPU_OAM + 0xa0),
    bgCram: bytes.slice(base + PGB5_PPU_BG_CRAM, base + PGB5_PPU_BG_CRAM + 0x40),
    objCram: bytes.slice(base + PGB5_PPU_OBJ_CRAM, base + PGB5_PPU_OBJ_CRAM + 0x40),
    dmgColors,
    ppuTiming,
    cart,
    camera,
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
    apuLayout: apuLayout.legacyApu ? 'round12' : 'round13',
  };
}
