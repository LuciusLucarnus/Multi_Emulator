// Real NES core adapter: lets the frontend and debugger talk to the shared
// PolyCore NES core (core/ + systems/nes/) through the frontend's v1 core
// interface (see core-interface.md). The NES core itself is not modified.
//
// Bridge:
//   - ROM loading goes through core/Cartridge.js (RomLoader + RomFormat for
//     iNES/NES 2.0 from systems/nes/InesParser.js via registerNesRomFormat).
//   - Runtime state lives in systems/nes/Nes (CPU, PPU, APU, mapper 0).
//   - Input masks, framebuffers, save states and debugger data are translated
//     below.
//
// Known gaps of the NES core API (documented here instead of changing the core):
//   - runFrame(inputMask): Nes.runFrame() takes no input mask and has no
//     breakpoint hook. The adapter maps the frontend bitmask to the NES
//     controller byte (setController) and drives Nes.step() itself so CPU
//     breakpoints can stop a frame before an instruction executes.
//   - No HALT/BRK stop: the 6502 core never halts, so runFrame never returns
//     'halt' or 'brk'. The 0x00 BRK opcode is an ordinary interrupt.
//   - Controller: NES has A/B/Select/Start/Up/Down/Left/Right only; the
//     frontend's X/Y/L/R bits are ignored on this core.
//   - Memory viewer: $0000-$1FFF (RAM mirrors) and $4020-$FFFF (cartridge:
//     PRG-ROM, PRG-RAM) are read without side effects. $2000-$401F (PPU,
//     APU and IO registers) are read through the CPU bus, so reading them can
//     have the same side effects as the CPU ($2002 clears VBlank, $2007
//     advances the VRAM address, $4016 clocks the controller). Only relevant
//     when the memory viewer is pointed into that range.
//   - No VRAM/OAM/palette viewer: the debugger memory view covers the CPU
//     address space only (the CPU snapshot includes a read-only PPU summary).
//   - Save states: Nes.serializeState()/deserializeState() cover CPU, PPU,
//     APU, mapper, cartridge RAM and work RAM, but not the rendered
//     framebuffer. After loadState() the canvas keeps the previous pixels
//     until the next runFrame()/stepInstruction() repaints scanlines.
//   - Reset: Cpu6502.reset() adds 7 cycles to cpu.cycles instead of zeroing
//     it (core behaviour), so `ticks` keeps growing across resets; `frames`
//     restarts at 0.
//   - Disassembler: uses the official 6502 opcode table (OPCODES) from
//     systems/nes/Cpu6502.js; unofficial opcodes disassemble as one-byte NOP.
//   - Mappers: only mapper 0 (NROM) is implemented by the core today; other
//     iNES images fail with the core's "mapper N is not supported" error.

import { RomLoader, toUint8Array } from '../../core/Cartridge.js';
import { Nes, registerNesRomFormat, OPCODES, FLAG } from '../../systems/nes/index.js';
import { INPUT_BITS } from './input.js';
import { fnv1a32, hashHex } from './bytes.js';

export const NES_ADAPTER_MEMORY_SIZE = 0x10000;
const SCREEN_WIDTH = 256;
const SCREEN_HEIGHT = 240;

const romLoader = new RomLoader();
registerNesRomFormat(romLoader);

// Frontend input bit -> NES controller byte (A, B, Select, Start, Up, Down, Left, Right).
const NES_BUTTON_BITS = [
  [INPUT_BITS.A, 0x01],
  [INPUT_BITS.B, 0x02],
  [INPUT_BITS.SELECT, 0x04],
  [INPUT_BITS.START, 0x08],
  [INPUT_BITS.UP, 0x10],
  [INPUT_BITS.DOWN, 0x20],
  [INPUT_BITS.LEFT, 0x40],
  [INPUT_BITS.RIGHT, 0x80],
];

/** Convert the frontend's 12-bit button mask to an NES controller byte. */
export function toNesButtons(mask) {
  let byte = 0;
  for (const [bit, nesBit] of NES_BUTTON_BITS) {
    if (mask & bit) byte |= nesBit;
  }
  return byte & 0xff;
}

const MODE_LENGTHS = {
  imp: 1,
  acc: 1,
  imm: 2,
  zp: 2,
  zpx: 2,
  zpy: 2,
  rel: 2,
  indx: 2,
  indy: 2,
  abs: 3,
  absx: 3,
  absy: 3,
  ind: 3,
};

const hex2 = (value) => (value & 0xff).toString(16).toUpperCase().padStart(2, '0');
const hex4 = (value) => (value & 0xffff).toString(16).toUpperCase().padStart(4, '0');

/**
 * Disassemble one 6502 instruction at `address`. Reads opcode bytes through
 * `readByte(address)`. Returns a DisasmLine ({ address, bytes, length, text }).
 */
export function disassemble6502(readByte, address) {
  const addr = address & 0xffff;
  const opcode = readByte(addr) & 0xff;
  const op = OPCODES[opcode];
  const length = MODE_LENGTHS[op.mode] ?? 1;
  const b1 = length > 1 ? readByte((addr + 1) & 0xffff) & 0xff : 0;
  const b2 = length > 2 ? readByte((addr + 2) & 0xffff) & 0xff : 0;
  const word = b1 | (b2 << 8);

  let operand = '';
  switch (op.mode) {
    case 'imp':
      operand = '';
      break;
    case 'acc':
      operand = 'A';
      break;
    case 'imm':
      operand = `#$${hex2(b1)}`;
      break;
    case 'zp':
      operand = `$${hex2(b1)}`;
      break;
    case 'zpx':
      operand = `$${hex2(b1)},X`;
      break;
    case 'zpy':
      operand = `$${hex2(b1)},Y`;
      break;
    case 'abs':
      operand = `$${hex4(word)}`;
      break;
    case 'absx':
      operand = `$${hex4(word)},X`;
      break;
    case 'absy':
      operand = `$${hex4(word)},Y`;
      break;
    case 'indx':
      operand = `($${hex2(b1)},X)`;
      break;
    case 'indy':
      operand = `($${hex2(b1)}),Y`;
      break;
    case 'ind':
      operand = `($${hex4(word)})`;
      break;
    case 'rel': {
      const offset = b1 & 0x80 ? b1 - 0x100 : b1;
      operand = `$${hex4((addr + 2 + offset) & 0xffff)}`;
      break;
    }
    default:
      operand = '';
  }

  const bytes = [opcode];
  if (length > 1) bytes.push(b1);
  if (length > 2) bytes.push(b2);
  return {
    address: addr,
    bytes,
    length,
    text: operand ? `${op.name} ${operand}` : op.name,
  };
}

export class NesAdapter {
  static coreInfo = Object.freeze({
    id: 'nes',
    name: 'NES',
    description: 'Real NES core (6502 CPU, 2C02 PPU, APU, NROM mapper 0) from core/ + systems/nes/.',
    mock: false,
    capabilities: Object.freeze({
      debugger: true,
      saveStates: true,
      audio: true,
      breakpoints: true,
      disassembleAround: true,
      stepInstruction: true,
    }),
  });

  /**
   * @param {{ system: object, rom?: Uint8Array|null, sampleRate?: number, audio?: boolean }} options
   */
  constructor({ system, rom = null, sampleRate = 44100 } = {}) {
    if (!system || typeof system !== 'object') throw new TypeError('NesAdapter needs a system descriptor');
    this.coreInfo = NesAdapter.coreInfo;
    this.system = system;
    this.sampleRate = sampleRate;
    this.breakpoints = new Set();
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this.fb = new Uint8ClampedArray(SCREEN_WIDTH * SCREEN_HEIGHT * 4);
    this.nes = null;
    if (!rom) throw new Error('NES core needs an iNES ROM image (load a .nes file or the demo)');
    this.loadROM(rom);
  }

  // --- ROM / reset -----------------------------------------------------------

  loadROM(rom) {
    const bytes = toUint8Array(rom);
    if (bytes.length === 0) throw new Error('ROM file is empty');
    const cartridge = romLoader.load(bytes);
    const nes = new Nes(cartridge, { sampleRate: this.sampleRate });
    this.cartridge = cartridge;
    this.nes = nes;
    this.romBytes = bytes.slice();
    this.romHash = hashHex(fnv1a32(this.romBytes));
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this._syncFramebuffer();
  }

  reset() {
    this.nes.reset();
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this._syncFramebuffer();
  }

  isHalted() {
    return !!this.nes.cpu.halted;
  }

  // --- running ---------------------------------------------------------------

  /** See core-interface.md. Runs Nes.step() in a loop so breakpoints can stop mid-frame. */
  runFrame(inputMask = 0) {
    const sys = this.nes;
    const mask = inputMask & 0xfff;
    this.inputMask = mask;
    sys.setController(0, toNesButtons(mask));

    const startFrame = sys.ppu.frame;
    let cycles = 0;
    let instructions = 0;
    let stopped = 'frame';
    let breakpoint = null;
    let guard = 0;

    while (sys.ppu.frame === startFrame) {
      const pc = sys.cpu.pc & 0xffff;
      if (this.breakpoints.has(pc) && pc !== this.ignoreBreakpoint) {
        stopped = 'breakpoint';
        breakpoint = pc;
        this.ignoreBreakpoint = pc;
        break;
      }
      this.ignoreBreakpoint = -1;
      cycles += sys.step();
      instructions += 1;
      if (++guard > 5_000_000) throw new Error('NES frame did not complete');
    }
    if (stopped === 'frame') sys.frameCount += 1;

    this._syncFramebuffer();
    return { stopped, breakpoint, cycles, instructions, frames: sys.frameCount, ticks: sys.cpu.cycles };
  }

  stepInstruction() {
    const sys = this.nes;
    const cycles = sys.step();
    sys.apu.drainSamples(); // discard samples produced while paused/stepping
    this.ignoreBreakpoint = -1;
    this._syncFramebuffer();
    const line = disassemble6502((address) => this._readByte(address), sys.cpu.pc);
    return { executed: true, halted: false, brk: false, pc: sys.cpu.pc & 0xffff, cycles, ticks: sys.cpu.cycles, text: line.text };
  }

  get fps() {
    return this.nes.fps;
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
    if (this.nes) this.fb.set(this.nes.ppu.framebuffer);
  }

  getFramebuffer() {
    // The PPU framebuffer is a Uint8Array; ImageData needs Uint8ClampedArray.
    this._syncFramebuffer();
    return this.fb;
  }

  getScreenSize() {
    return { width: this.nes.width, height: this.nes.height };
  }

  drainAudio() {
    return this.nes.apu.drainSamples();
  }

  getAudioSampleRate() {
    return this.nes.apu.sampleRate;
  }

  // --- save states -----------------------------------------------------------

  saveState() {
    return this.nes.serializeState();
  }

  loadState(state) {
    if (!state || typeof state !== 'object' || state.system !== 'nes') {
      throw new Error('Not an NES save state');
    }
    if (!state.cpu || !state.ppu || !state.apu || !state.mapper || !state.cartridge) {
      throw new Error('NES save state is incomplete');
    }
    this.nes.deserializeState(state);
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    // PPU save states do not include the rendered framebuffer; the canvas
    // repaints on the next runFrame()/stepInstruction().
    this._syncFramebuffer();
  }

  // --- debugger --------------------------------------------------------------

  getMemorySize() {
    return NES_ADAPTER_MEMORY_SIZE;
  }

  /** Side-effect-free read for RAM and cartridge space; MMIO goes through the bus. */
  _readByte(address) {
    const addr = address & 0xffff;
    const nes = this.nes;
    if (addr < 0x2000) return nes.ram[addr & 0x07ff];
    if (addr >= 0x4020) return nes.mapper.cpuRead(addr) & 0xff;
    return nes.bus.read8(addr) & 0xff;
  }

  /** Copy of a CPU memory range (clamped to the 64 KiB address space). */
  readMemory(address, length) {
    const start = Math.max(0, Math.min(0xffff, address | 0));
    const len = Math.max(0, Math.min(NES_ADAPTER_MEMORY_SIZE - start, length | 0));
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
      const line = disassemble6502(read, pc);
      out.push(line);
      pc = (pc + line.length) & 0xffff;
    }
    return out;
  }

  /** Disassembly window around PC; scans back up to 24 bytes, never below address 0. */
  disassembleAround(pc, before = 3, after = 9) {
    const target = pc & 0xffff;
    const wantBefore = Math.max(0, Math.min(8, before | 0));
    const wantAfter = Math.max(0, Math.min(32, after | 0));
    let start = target;
    let beforeCount = 0;
    let best = 0;
    for (let delta = Math.min(24, target); delta >= 1; delta--) {
      const candidateStart = target - delta;
      let addr = candidateStart;
      let count = 0;
      let landed = false;
      for (let guard = 0; guard <= wantBefore; guard++) {
        const line = disassemble6502((value) => this._readByte(value), addr);
        addr += line.length;
        count += 1;
        if (addr === target) {
          landed = true;
          break;
        }
        if (addr > target) break;
      }
      if (landed && count <= wantBefore && count > best) {
        best = count;
        start = candidateStart;
        beforeCount = count;
      }
    }
    return this.disassemble(start, beforeCount + 1 + wantAfter);
  }

  getDebugSnapshot() {
    const sys = this.nes;
    const cpu = sys.cpu;
    const ppu = sys.ppu;
    const p = cpu.p;
    return {
      core: 'nes',
      coreName: 'NES 6502',
      arch: '6502',
      system: this.system ? this.system.id : 'nes',
      registers: { A: cpu.a, X: cpu.x, Y: cpu.y, P: cpu.p, SP: cpu.sp, PC: cpu.pc & 0xffff },
      flags: {
        n: (p & FLAG.N) !== 0,
        v: (p & FLAG.V) !== 0,
        d: (p & FLAG.D) !== 0,
        i: (p & FLAG.I) !== 0,
        z: (p & FLAG.Z) !== 0,
        c: (p & FLAG.C) !== 0,
      },
      frames: sys.frameCount,
      ticks: cpu.cycles,
      instructions: cpu.instructions,
      halted: false,
      haltReason: null,
      inputMask: this.inputMask,
      romSize: this.romBytes.length,
      romHash: this.romHash,
      memorySize: NES_ADAPTER_MEMORY_SIZE,
      mapper: { id: sys.cartridge.mapperId, name: sys.mapper.name },
      region: sys.region,
      ppu: { scanline: ppu.scanline, dot: ppu.dot, frame: ppu.frame, ctrl: ppu.ctrl, mask: ppu.mask, status: ppu.status },
    };
  }
}
