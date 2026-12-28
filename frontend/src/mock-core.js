// @ts-check
// Mock-8 reference core for PolyCore.
//
// A small, complete fake console that implements the same core interface as
// real systems (see core-interface.md). It exists so the frontend and debugger
// can run, be demoed and be tested without any copyrighted ROM.
//
// MEMORY MAP (64 KiB)
//   0x0000-0x7FFF  ROM   first 32 KiB of the loaded image, read-only, entry at 0x0100
//                        (PC starts at 0x0000 if the image is 0x100 bytes or shorter)
//   0x8000-0xFFFF  RAM   32 KiB, readable and writable
//   Memory-mapped bytes the core/ renderer interpret (all inside RAM):
//     0xFF00  JOY_LO   read-only, written by the core each frame:
//                      bit0 Up, bit1 Down, bit2 Left, bit3 Right, bit4 A, bit5 B, bit6 X, bit7 Y
//     0xFF01  JOY_HI   read-only: bit0 L, bit1 R, bit2 Start, bit3 Select
//     0xFF10  PLAYER_X 0..255, renderer maps it across the screen width
//     0xFF11  PLAYER_Y 0..255, renderer maps it across the screen height
//     0xFF14  FX_TIMER 1..12 draws expanding shockwave rings; rising value triggers a noise burst
//     0xFF15  PALETTE_PHASE bit 0 rotates the accent colours and orbit direction
//     0xFF16  SCANLINES bit 0 darkens every other scanline
//     0xFF22  FRAME_LO written by the core at the start of every runFrame()
//     0xFF23  FRAME_HI
//
// REGISTERS: A B C D E H L (8-bit), F (flags Z=0x80, N=0x40, C=0x20), PC, SP (16-bit)
// Pairs: BC, DE, HL. SP starts at 0xFFFE and grows down.
//
// INSTRUCTION SET (cycles in brackets)
//   0x00 NOP [4]                 0x01 HALT [4] (PC stays on HALT)
//   0x02 RET [16]                0x03 RET Z [16/4]      0x04 RET NZ [16/4]
//   0x05 CALL a16 [24]           0x06 JP a16 [16]       0x07 JP NZ,a16 [16/12]  0x08 JP Z,a16 [16/12]
//   0x09 JR r8 [12]              0x0A JR NZ,r8 [12/8]   0x0B JR Z,r8 [12/8]
//   0x10-0x16 LD r,d8 [8]        0x17 LD (HL),d8 [12]
//   0x18-0x1E LD r,(HL) [8]      0x20-0x26 LD (HL),r [8]
//   0x27 LD (a16),A [16]         0x28 LD A,(a16) [16]
//   0x2A LD (BC),A [8]           0x2B LD (DE),A [8]     0x2C LD A,(BC) [8]      0x2D LD A,(DE) [8]
//   0x30-0x37 ADD A,r [4/8]      0x38-0x3F SUB A,r [4/8] 0x40-0x47 AND A,r [4/8]
//   0x48-0x4F OR A,r [4/8]       0x50-0x57 XOR A,r [4/8] 0x58-0x5F CP A,r [4/8]
//                                 (index 7 of each group is (HL))
//   0x60-0x66 INC r [4]          0x67 INC (HL) [12]     0x68-0x6E DEC r [4]     0x6F DEC (HL) [12]
//   0x70-0x75 ADD/SUB/AND/OR/XOR/CP A,d8 [8]
//   0x80 LD BC,d16 [12]          0x81 LD DE,d16 [12]    0x82 LD HL,d16 [12]
//   0x83-0x85 INC BC/DE/HL [8]   0x86-0x88 DEC BC/DE/HL [8]  0x89 ADD HL,BC [8]  0x8A RND A [4]
//   0xB0-0xE0 LD dst,src [4]     opcode = 0xB0 + dst*7 + src (dst, src = A..L as 0..6)
//   0xFF BRK [4] (halts like HALT, haltReason = "brk", PC stays on BRK)
//   Any other byte is a 1-byte NOP and disassembles as "DB $xx".
//
// CODE INSTRUCTION CODES: 0 ADD, 1 SUB, 2 AND, 3 OR, 4 XOR, 5 CP.
// FLAGS: ADD/SUB/CP set Z, N, C; AND/OR/XOR clear N and C and set Z; INC/DEC set Z and N (C unchanged).

import { MockRenderer } from './mock-renderer.js';
import { bytesToBase64, base64ToBytes, fnv1a32, hashHex } from './bytes.js';

export const MOCK_MEM_SIZE = 0x10000;
export const MOCK_ROM_LIMIT = 0x8000;
export const MOCK_ENTRY_POINT = 0x0100;
export const MOCK_CYCLES_PER_FRAME = 29780; // NES-like: 1.79 MHz / 60.0988 Hz
export const MOCK_SAMPLE_RATE = 44100;
export const MOCK_ROM_TAG = 'polycore-demo.rom';
export const MOCK_STATE_FORMAT = 'polycore-mock-state';

export const MOCK_MMIO = Object.freeze({
  JOY_LO: 0xff00,
  JOY_HI: 0xff01,
  PLAYER_X: 0xff10,
  PLAYER_Y: 0xff11,
  FX_TIMER: 0xff14,
  PALETTE_PHASE: 0xff15,
  SCANLINES: 0xff16,
  FRAME_LO: 0xff22,
  FRAME_HI: 0xff23,
});

export const MOCK_FLAGS = Object.freeze({ Z: 0x80, N: 0x40, C: 0x20 });

const REG_NAMES = ['A', 'B', 'C', 'D', 'E', 'H', 'L'];
const ALU_NAMES = ['ADD', 'SUB', 'AND', 'OR', 'XOR', 'CP'];
const PAIR_NAMES = ['BC', 'DE', 'HL'];

// --- disassembler ------------------------------------------------------------

const hx2 = (v) => (v & 0xff).toString(16).toUpperCase().padStart(2, '0');
const hx4 = (v) => (v & 0xffff).toString(16).toUpperCase().padStart(4, '0');
const abs16 = (bytes, offset) => bytes[offset] | (bytes[offset + 1] << 8);

function signed8(value) {
  return (value << 24) >> 24;
}

function buildDisasmTable() {
  const table = new Array(256).fill(null);
  const def = (op, length, text) => {
    table[op] = { length, text };
  };
  def(0x00, 1, () => 'NOP');
  def(0x01, 1, () => 'HALT');
  def(0x02, 1, () => 'RET');
  def(0x03, 1, () => 'RET Z');
  def(0x04, 1, () => 'RET NZ');
  def(0x05, 3, (b) => `CALL $${hx4(abs16(b, 1))}`);
  def(0x06, 3, (b) => `JP $${hx4(abs16(b, 1))}`);
  def(0x07, 3, (b) => `JP NZ,$${hx4(abs16(b, 1))}`);
  def(0x08, 3, (b) => `JP Z,$${hx4(abs16(b, 1))}`);
  def(0x09, 2, (b, a) => `JR $${hx4((a + 2 + signed8(b[1])) & 0xffff)}`);
  def(0x0a, 2, (b, a) => `JR NZ,$${hx4((a + 2 + signed8(b[1])) & 0xffff)}`);
  def(0x0b, 2, (b, a) => `JR Z,$${hx4((a + 2 + signed8(b[1])) & 0xffff)}`);
  def(0xff, 1, () => 'BRK');
  for (let r = 0; r < 7; r++) {
    def(0x10 + r, 2, (b) => `LD ${REG_NAMES[r]},$${hx2(b[1])}`);
    def(0x18 + r, 1, () => `LD ${REG_NAMES[r]},(HL)`);
    def(0x20 + r, 1, () => `LD (HL),${REG_NAMES[r]}`);
  }
  def(0x17, 2, (b) => `LD (HL),$${hx2(b[1])}`);
  def(0x27, 3, (b) => `LD ($${hx4(abs16(b, 1))}),A`);
  def(0x28, 3, (b) => `LD A,($${hx4(abs16(b, 1))})`);
  def(0x2a, 1, () => 'LD (BC),A');
  def(0x2b, 1, () => 'LD (DE),A');
  def(0x2c, 1, () => 'LD A,(BC)');
  def(0x2d, 1, () => 'LD A,(DE)');
  for (let g = 0; g < 6; g++) {
    for (let r = 0; r < 8; r++) {
      const src = r === 7 ? '(HL)' : REG_NAMES[r];
      def(0x30 + g * 8 + r, 1, () => `${ALU_NAMES[g]} A,${src}`);
    }
  }
  for (let r = 0; r < 7; r++) {
    def(0x60 + r, 1, () => `INC ${REG_NAMES[r]}`);
    def(0x68 + r, 1, () => `DEC ${REG_NAMES[r]}`);
  }
  def(0x67, 1, () => 'INC (HL)');
  def(0x6f, 1, () => 'DEC (HL)');
  for (let g = 0; g < 6; g++) {
    def(0x70 + g, 2, (b) => `${ALU_NAMES[g]} A,$${hx2(b[1])}`);
  }
  for (let p = 0; p < 3; p++) {
    def(0x80 + p, 3, (b) => `LD ${PAIR_NAMES[p]},$${hx4(abs16(b, 1))}`);
    def(0x83 + p, 1, () => `INC ${PAIR_NAMES[p]}`);
    def(0x86 + p, 1, () => `DEC ${PAIR_NAMES[p]}`);
  }
  def(0x89, 1, () => 'ADD HL,BC');
  def(0x8a, 1, () => 'RND A');
  for (let dst = 0; dst < 7; dst++) {
    for (let src = 0; src < 7; src++) {
      def(0xb0 + dst * 7 + src, 1, () => `LD ${REG_NAMES[dst]},${REG_NAMES[src]}`);
    }
  }
  return table;
}

const DISASM_TABLE = buildDisasmTable();

/** Disassemble one instruction from a 64 KiB memory image. */
export function disassembleInstruction(memory, pc) {
  const address = pc & 0xffff;
  const op = memory[address];
  const info = DISASM_TABLE[op];
  const length = info ? info.length : 1;
  const bytes = [];
  for (let i = 0; i < length; i++) bytes.push(memory[(address + i) & 0xffff]);
  const text = info ? info.text(bytes, address) : `DB $${hx2(op)}`;
  return { address, bytes, length, text };
}

// --- audio constants ---------------------------------------------------------

const LEAD_NOTES = [220.0, 261.63, 293.66, 329.63, 392.0, 329.63, 293.66, 261.63, 196.0, 246.94, 293.66, 329.63, 440.0, 392.0, 329.63, 293.66];
const BASS_NOTES = [110.0, 110.0, 98.0, 87.31];

function createAudioState() {
  return { leadPhase: 0, bassPhase: 0, noiseLfsr: 0x7fff, noiseFrames: 0, lastFx: 0 };
}

function wrapWarn(condition, message) {
  if (!condition && typeof console !== 'undefined') console.warn(`[MockCore] ${message}`);
}

// --- core --------------------------------------------------------------------

export class MockCore {
  static coreInfo = Object.freeze({
    id: 'mock',
    name: 'Mock-8',
    description: 'Reference demo core. Runs the built-in PolyCore demo program or any file as raw Mock-8 code.',
    mock: true,
    capabilities: Object.freeze({
      debugger: true,
      saveStates: true,
      audio: true,
      breakpoints: true,
      disassembleAround: true,
      stepInstruction: true,
    }),
  });

  constructor({
    system,
    rom = null,
    audio = true,
    sampleRate = MOCK_SAMPLE_RATE,
    cyclesPerFrame = MOCK_CYCLES_PER_FRAME,
  } = /** @type {any} */ ({})) {
    if (
      !system
      || !system.screen
      || !Number.isFinite(system.screen.width)
      || !Number.isFinite(system.screen.height)
      || system.screen.width <= 0
      || system.screen.height <= 0
    ) {
      throw new Error('MockCore needs a system descriptor with positive screen.width and screen.height');
    }
    this.system = system;
    this.fps = Number.isFinite(system.fps) && system.fps > 0 ? system.fps : 60;
    this.cyclesPerFrame = Math.max(1, cyclesPerFrame | 0);
    this.audioEnabled = audio !== false;
    this.sampleRate = Math.max(8000, sampleRate | 0);
    this.samplesPerFrame = Math.max(1, Math.round(this.sampleRate / this.fps));
    this.mem = new Uint8Array(MOCK_MEM_SIZE);
    this.rom = new Uint8Array(0);
    this.romHash = 0;
    this.breakpoints = new Set();
    this.renderer = null;
    this.pendingAudio = [];
    this.regs = { A: 0, B: 0, C: 0, D: 0, E: 0, H: 0, L: 0, F: 0, PC: 0, SP: 0xfffe };
    this.frames = 0;
    this.ticks = 0;
    this.halted = false;
    this.haltReason = null;
    this.inputMask = 0;
    this.ignoreBreakpoint = -1;
    this.rng = 1;
    this.audioState = createAudioState();
    if (rom) this.loadROM(rom);
    else this.reset();
  }

  get coreInfo() {
    return MockCore.coreInfo;
  }

  // --- ROM / reset ---------------------------------------------------------

  /** Load a ROM image and reset the machine. Only the first 32 KiB are mapped. */
  loadROM(rom) {
    let bytes;
    if (rom instanceof Uint8Array) bytes = rom;
    else if (rom instanceof ArrayBuffer) bytes = new Uint8Array(rom);
    else if (ArrayBuffer.isView(rom)) bytes = new Uint8Array(rom.buffer, rom.byteOffset, rom.byteLength);
    else throw new Error('ROM must be a Uint8Array or ArrayBuffer');
    if (bytes.length > MOCK_ROM_LIMIT) {
      wrapWarn(false, `ROM is ${bytes.length} bytes; the mock core maps the first ${MOCK_ROM_LIMIT} bytes.`);
    }
    this.rom = bytes.slice(0, MOCK_ROM_LIMIT);
    this.romHash = fnv1a32(this.rom);
    this.reset();
  }

  /** Power-on reset: keeps ROM and breakpoints, clears RAM and counters. */
  reset() {
    const seed = this.romHash >>> 0;
    if (!this.renderer || this.renderer.systemId !== this.system.id || this.renderer.seed !== seed) {
      this.renderer = new MockRenderer(this.system, seed);
    }
    this.mem.fill(0);
    if (this.rom.length) this.mem.set(this.rom, 0);
    this.regs = {
      A: 0, B: 0, C: 0, D: 0, E: 0, H: 0, L: 0, F: 0,
      PC: this.rom.length > MOCK_ENTRY_POINT ? MOCK_ENTRY_POINT : 0,
      SP: 0xfffe,
    };
    this.frames = 0;
    this.ticks = 0;
    this.halted = false;
    this.haltReason = null;
    this.inputMask = 0;
    this.ignoreBreakpoint = -1;
    this.rng = tinySeed(seed || 0x9e3779b9);
    this.audioState = createAudioState();
    this.pendingAudio = [];
    this._render();
  }

  isHalted() {
    return this.halted;
  }

  // --- helpers -------------------------------------------------------------
  _read16(addr) {
    const a = addr & 0xffff;
    return this.mem[a] | (this.mem[(a + 1) & 0xffff] << 8);
  }

  _write8(addr, value) {
    const a = addr & 0xffff;
    if (a >= MOCK_ROM_LIMIT) this.mem[a] = value & 0xff;
  }

  _push16(value) {
    let sp = (this.regs.SP - 1) & 0xffff;
    this._write8(sp, (value >> 8) & 0xff);
    sp = (sp - 1) & 0xffff;
    this._write8(sp, value & 0xff);
    this.regs.SP = sp;
  }

  _pop16() {
    let sp = this.regs.SP;
    const lo = this.mem[sp];
    sp = (sp + 1) & 0xffff;
    const hi = this.mem[sp];
    sp = (sp + 1) & 0xffff;
    this.regs.SP = sp;
    return (hi << 8) | lo;
  }

  _alu(group, value) {
    const r = this.regs;
    const a = r.A;
    const F = MOCK_FLAGS;
    if (group === 0) {
      const res = a + value;
      const out = res & 0xff;
      r.A = out;
      r.F = (out === 0 ? F.Z : 0) | (res > 0xff ? F.C : 0);
    } else if (group === 1) {
      const out = (a - value) & 0xff;
      r.A = out;
      r.F = (out === 0 ? F.Z : 0) | F.N | (a < value ? F.C : 0);
    } else if (group === 2) {
      r.A = a & value;
      r.F = r.A === 0 ? F.Z : 0;
    } else if (group === 3) {
      r.A = (a | value) & 0xff;
      r.F = r.A === 0 ? F.Z : 0;
    } else if (group === 4) {
      r.A = (a ^ value) & 0xff;
      r.F = r.A === 0 ? F.Z : 0;
    } else if (group === 5) {
      const out = (a - value) & 0xff;
      r.F = (out === 0 ? F.Z : 0) | F.N | (a < value ? F.C : 0);
    }
  }

  _hl() {
    const r = this.regs;
    return (r.H << 8) | r.L;
  }

  /** Execute exactly one instruction. Returns { cycles, halted, brk, executed }. */
  _executeOne() {
    const r = this.regs;
    const mem = this.mem;
    const F = MOCK_FLAGS;
    const pc = r.PC;
    const op = mem[pc];
    const next1 = (pc + 1) & 0xffff;
    let cycles = 4;
    let nextPc = next1;

    if (op === 0x00) {
      // NOP
    } else if (op === 0x01 || op === 0xff) {
      this.halted = true;
      this.haltReason = op === 0xff ? 'brk' : 'halt';
      r.PC = pc;
      return { cycles: 4, halted: true, brk: op === 0xff, executed: true };
    } else if (op === 0x02) {
      nextPc = this._pop16();
      cycles = 16;
    } else if (op === 0x03 || op === 0x04) {
      const take = op === 0x03 ? (r.F & F.Z) !== 0 : (r.F & F.Z) === 0;
      if (take) {
        nextPc = this._pop16();
        cycles = 16;
      }
    } else if (op === 0x05) {
      const target = this._read16(next1);
      this._push16((pc + 3) & 0xffff);
      nextPc = target;
      cycles = 24;
    } else if (op === 0x06) {
      nextPc = this._read16(next1);
      cycles = 16;
    } else if (op === 0x07 || op === 0x08) {
      const take = op === 0x07 ? (r.F & F.Z) === 0 : (r.F & F.Z) !== 0;
      if (take) {
        nextPc = this._read16(next1);
        cycles = 16;
      } else {
        nextPc = (pc + 3) & 0xffff;
        cycles = 12;
      }
    } else if (op === 0x09 || op === 0x0a || op === 0x0b) {
      const take = op === 0x09 ? true : op === 0x0a ? (r.F & F.Z) === 0 : (r.F & F.Z) !== 0;
      if (take) {
        nextPc = (pc + 2 + signed8(mem[next1])) & 0xffff;
        cycles = 12;
      } else {
        nextPc = (pc + 2) & 0xffff;
        cycles = 8;
      }
    } else if (op >= 0x10 && op <= 0x16) {
      r[REG_NAMES[op - 0x10]] = mem[next1];
      nextPc = (pc + 2) & 0xffff;
      cycles = 8;
    } else if (op === 0x17) {
      this._write8(this._hl(), mem[next1]);
      nextPc = (pc + 2) & 0xffff;
      cycles = 12;
    } else if (op >= 0x18 && op <= 0x1e) {
      r[REG_NAMES[op - 0x18]] = mem[this._hl()];
      cycles = 8;
    } else if (op >= 0x20 && op <= 0x26) {
      this._write8(this._hl(), r[REG_NAMES[op - 0x20]]);
      cycles = 8;
    } else if (op === 0x27) {
      this._write8(this._read16(next1), r.A);
      nextPc = (pc + 3) & 0xffff;
      cycles = 16;
    } else if (op === 0x28) {
      r.A = mem[this._read16(next1)];
      nextPc = (pc + 3) & 0xffff;
      cycles = 16;
    } else if (op === 0x2a) {
      this._write8((r.B << 8) | r.C, r.A);
      cycles = 8;
    } else if (op === 0x2b) {
      this._write8((r.D << 8) | r.E, r.A);
      cycles = 8;
    } else if (op === 0x2c) {
      r.A = mem[(r.B << 8) | r.C];
      cycles = 8;
    } else if (op === 0x2d) {
      r.A = mem[(r.D << 8) | r.E];
      cycles = 8;
    } else if (op >= 0x30 && op <= 0x5f) {
      const group = (op - 0x30) >> 3;
      const src = op & 7;
      const value = src === 7 ? mem[this._hl()] : r[REG_NAMES[src]];
      this._alu(group, value);
      cycles = src === 7 ? 8 : 4;
    } else if (op >= 0x60 && op <= 0x6f) {
      const isDec = op >= 0x68;
      const src = op & 7;
      if (src === 7) {
        const addr = this._hl();
        const out = isDec ? (mem[addr] - 1) & 0xff : (mem[addr] + 1) & 0xff;
        this._write8(addr, out);
        r.F = (out === 0 ? F.Z : 0) | (isDec ? F.N : 0) | (r.F & F.C);
        cycles = 12;
      } else {
        const key = REG_NAMES[src];
        const out = isDec ? (r[key] - 1) & 0xff : (r[key] + 1) & 0xff;
        r[key] = out;
        r.F = (out === 0 ? F.Z : 0) | (isDec ? F.N : 0) | (r.F & F.C);
      }
    } else if (op >= 0x70 && op <= 0x75) {
      this._alu(op - 0x70, mem[next1]);
      nextPc = (pc + 2) & 0xffff;
      cycles = 8;
    } else if (op >= 0x80 && op <= 0x82) {
      const value = this._read16(next1);
      const pair = op - 0x80;
      if (pair === 0) {
        r.B = (value >> 8) & 0xff;
        r.C = value & 0xff;
      } else if (pair === 1) {
        r.D = (value >> 8) & 0xff;
        r.E = value & 0xff;
      } else {
        r.H = (value >> 8) & 0xff;
        r.L = value & 0xff;
      }
      nextPc = (pc + 3) & 0xffff;
      cycles = 12;
    } else if (op >= 0x83 && op <= 0x88) {
      const pair = (op - 0x83) % 3;
      const dec = op >= 0x86;
      let value;
      if (pair === 0) {
        value = ((r.B << 8) | r.C) & 0xffff;
        value = dec ? (value - 1) & 0xffff : (value + 1) & 0xffff;
        r.B = value >> 8;
        r.C = value & 0xff;
      } else if (pair === 1) {
        value = ((r.D << 8) | r.E) & 0xffff;
        value = dec ? (value - 1) & 0xffff : (value + 1) & 0xffff;
        r.D = value >> 8;
        r.E = value & 0xff;
      } else {
        value = dec ? (this._hl() - 1) & 0xffff : (this._hl() + 1) & 0xffff;
        r.H = value >> 8;
        r.L = value & 0xff;
      }
      cycles = 8;
    } else if (op === 0x89) {
      const sum = this._hl() + ((r.B << 8) | r.C);
      r.H = (sum >> 8) & 0xff;
      r.L = sum & 0xff;
      r.F = ((sum & 0xffff) === 0 ? F.Z : 0) | (sum > 0xffff ? F.C : 0);
      cycles = 8;
    } else if (op === 0x8a) {
      let s = this.rng || 1;
      s ^= (s << 13) >>> 0;
      s ^= s >>> 17;
      s ^= (s << 5) >>> 0;
      s >>>= 0;
      this.rng = s || 1;
      r.A = this.rng & 0xff;
      cycles = 4;
    } else if (op >= 0xb0 && op <= 0xe0) {
      const v = op - 0xb0;
      const dst = Math.floor(v / 7);
      const src = v % 7;
      r[REG_NAMES[dst]] = r[REG_NAMES[src]];
      cycles = 4;
    } else {
      // Unknown opcode: 1-byte NOP
      cycles = 4;
    }

    r.PC = nextPc & 0xffff;
    return { cycles, halted: false, brk: false, executed: true };
  }

  // --- run loop --------------------------------------------------------------

  /**
   * Run one video frame (up to cyclesPerFrame CPU cycles).
   * @param {number} inputMask button bitmask, see INPUT_BITS
   * @returns {{ stopped: 'frame'|'breakpoint'|'halt'|'brk', breakpoint: number|null, cycles: number, instructions: number, frames: number, ticks: number }}
   */
  runFrame(inputMask = 0) {
    this.inputMask = (Number.isFinite(inputMask) ? inputMask : 0) & 0xfff;
    const mem = this.mem;
    mem[MOCK_MMIO.JOY_LO] = this.inputMask & 0xff;
    mem[MOCK_MMIO.JOY_HI] = (this.inputMask >> 8) & 0xff;
    mem[MOCK_MMIO.FRAME_LO] = this.frames & 0xff;
    mem[MOCK_MMIO.FRAME_HI] = (this.frames >> 8) & 0xff;

    const budget = this.cyclesPerFrame;
    let cycles = 0;
    let instructions = 0;
    /** @type {'frame'|'breakpoint'|'halt'|'brk'} */
    let stopped = 'frame';
    let breakpoint = null;

    if (this.halted) {
      stopped = this.haltReason === 'brk' ? 'brk' : 'halt';
    } else {
      while (cycles < budget) {
        if (this.halted) {
          stopped = this.haltReason === 'brk' ? 'brk' : 'halt';
          break;
        }
        const pc = this.regs.PC;
        const skip = pc === this.ignoreBreakpoint;
        if (skip) this.ignoreBreakpoint = -1;
        if (!skip && this.breakpoints.has(pc)) {
          stopped = 'breakpoint';
          breakpoint = pc;
          this.ignoreBreakpoint = pc;
          break;
        }
        const res = this._executeOne();
        cycles += res.cycles;
        instructions += 1;
        if (res.halted) {
          stopped = res.brk ? 'brk' : 'halt';
          break;
        }
      }
    }

    this.ticks += cycles;
    this.frames += 1;
    this._render();
    this._generateAudio(stopped === 'halt' || stopped === 'brk');

    return {
      stopped,
      breakpoint,
      cycles,
      instructions,
      frames: this.frames,
      ticks: this.ticks,
    };
  }

  /**
   * Execute exactly one instruction (ignores breakpoints). Pauses are managed
   * by the frontend.
   */
  stepInstruction() {
    if (this.halted) {
      this._render();
      const line = disassembleInstruction(this.mem, this.regs.PC);
      return { executed: false, halted: true, pc: this.regs.PC, cycles: 0, ticks: this.ticks, text: line.text };
    }
    const res = this._executeOne();
    this.ticks += res.cycles;
    this._render();
    const line = disassembleInstruction(this.mem, this.regs.PC);
    return { executed: true, halted: res.halted, brk: res.brk, pc: this.regs.PC, cycles: res.cycles, ticks: this.ticks, text: line.text };
  }

  // --- breakpoints -------------------------------------------------------------

  setBreakpoints(addresses) {
    const next = new Set();
    for (const addr of addresses || []) {
      const v = Number(addr);
      if (Number.isInteger(v) && v >= 0 && v <= 0xffff) next.add(v);
    }
    this.breakpoints = next;
    if (!next.has(this.ignoreBreakpoint)) this.ignoreBreakpoint = -1;
  }

  getBreakpoints() {
    return [...this.breakpoints].sort((a, b) => a - b);
  }

  // --- framebuffer / audio -------------------------------------------------------

  getFramebuffer() {
    return this.renderer.fb;
  }

  getScreenSize() {
    return { width: this.renderer.width, height: this.renderer.height };
  }

  getAudioSampleRate() {
    return this.sampleRate;
  }

  /** Return all mono samples generated since the last call (-1..1). */
  drainAudio() {
    const chunks = this.pendingAudio;
    if (!chunks.length) return new Float32Array(0);
    this.pendingAudio = [];
    if (chunks.length === 1) return chunks[0];
    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Float32Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }

  _generateAudio(silent) {
    if (!this.audioEnabled || silent) return;
    const n = this.samplesPerFrame;
    const out = new Float32Array(n);
    const st = this.audioState;
    const sr = this.sampleRate;
    const frame = this.frames;
    const step = Math.floor(frame / 6) % LEAD_NOTES.length;
    const local = frame % 6;
    const env = 1 - 0.5 * (local / 6);
    const leadFreq = LEAD_NOTES[step];
    const bassFreq = BASS_NOTES[Math.floor(frame / 24) % BASS_NOTES.length];
    const fx = this.mem[MOCK_MMIO.FX_TIMER];
    if (fx > st.lastFx) st.noiseFrames = 8;
    st.lastFx = fx;

    const leadInc = leadFreq / sr;
    const bassInc = bassFreq / sr;
    let leadPhase = st.leadPhase;
    let bassPhase = st.bassPhase;
    let lfsr = st.noiseLfsr || 0x7fff;
    const noiseOn = st.noiseFrames > 0;
    const noiseEnv = noiseOn ? st.noiseFrames / 8 : 0;
    for (let i = 0; i < n; i++) {
      leadPhase += leadInc;
      if (leadPhase >= 1) leadPhase -= 1;
      bassPhase += bassInc;
      if (bassPhase >= 1) bassPhase -= 1;
      let s = (leadPhase < 0.25 ? 0.16 : -0.16) * env;
      s += (bassPhase < 0.5 ? 4 * bassPhase - 1 : 3 - 4 * bassPhase) * 0.11;
      if (noiseOn) {
        const bit = (lfsr ^ (lfsr >> 1)) & 1;
        lfsr = (lfsr >> 1) | (bit << 14);
        s += ((lfsr & 1) ? 1 : -1) * 0.07 * noiseEnv;
      }
      out[i] = s > 1 ? 1 : s < -1 ? -1 : s;
    }
    st.leadPhase = leadPhase;
    st.bassPhase = bassPhase;
    st.noiseLfsr = lfsr || 0x7fff;
    if (st.noiseFrames > 0) st.noiseFrames -= 1;
    this.pendingAudio.push(out);
  }

  // --- save states ---------------------------------------------------------------

  saveState() {
    return {
      format: MOCK_STATE_FORMAT,
      version: 1,
      system: this.system.id,
      romSize: this.rom.length,
      romHash: this.romHash >>> 0,
      regs: { ...this.regs },
      ram: bytesToBase64(this.mem.subarray(MOCK_ROM_LIMIT)),
      frames: this.frames,
      ticks: this.ticks,
      halted: this.halted,
      haltReason: this.haltReason,
      inputMask: this.inputMask,
      rng: this.rng >>> 0,
      audio: { ...this.audioState },
    };
  }

  loadState(state) {
    if (!state || typeof state !== 'object' || state.format !== MOCK_STATE_FORMAT || state.version !== 1) {
      throw new Error('Unsupported save state format');
    }
    if (state.system !== this.system.id) {
      throw new Error(`Save state is for "${state.system}", not "${this.system.id}"`);
    }
    if (!state.regs || typeof state.regs !== 'object') throw new Error('Save state has no registers');
    /** @type {any} */
    const nextRegs = {};
    for (const key of ['A', 'B', 'C', 'D', 'E', 'H', 'L', 'F', 'PC', 'SP']) {
      const value = state.regs[key];
      if (!Number.isFinite(value)) throw new Error(`Save state register ${key} is invalid`);
      nextRegs[key] = key === 'PC' || key === 'SP' ? value & 0xffff : value & 0xff;
    }
    const ram = base64ToBytes(state.ram);
    if (ram.length !== MOCK_MEM_SIZE - MOCK_ROM_LIMIT) throw new Error('Save state RAM has the wrong size');

    // Restore ROM area from the read-only image, then RAM from the state.
    this.mem.fill(0, 0, MOCK_ROM_LIMIT);
    if (this.rom.length) this.mem.set(this.rom, 0);
    this.mem.set(ram, MOCK_ROM_LIMIT);

    this.regs = nextRegs;
    this.frames = Math.max(0, Math.floor(Number(state.frames) || 0));
    this.ticks = Math.max(0, Math.floor(Number(state.ticks) || 0));
    this.halted = !!state.halted;
    this.haltReason = state.haltReason === 'brk' || state.haltReason === 'halt' ? state.haltReason : (this.halted ? 'halt' : null);
    this.inputMask = (Number(state.inputMask) || 0) & 0xfff;
    this.rng = (Number(state.rng) >>> 0) || 1;
    const a = state.audio && typeof state.audio === 'object' ? state.audio : {};
    this.audioState = {
      leadPhase: Number.isFinite(a.leadPhase) ? a.leadPhase : 0,
      bassPhase: Number.isFinite(a.bassPhase) ? a.bassPhase : 0,
      noiseLfsr: Number.isFinite(a.noiseLfsr) && a.noiseLfsr ? a.noiseLfsr & 0x7fff : 0x7fff,
      noiseFrames: Number.isFinite(a.noiseFrames) ? Math.max(0, Math.min(32, a.noiseFrames | 0)) : 0,
      lastFx: Number.isFinite(a.lastFx) ? a.lastFx : 0,
    };
    this.ignoreBreakpoint = -1;
    this.pendingAudio = [];
    this._render();
  }

  // --- debugger ---------------------------------------------------------------------

  getMemorySize() {
    return MOCK_MEM_SIZE;
  }

  /** Copy of a memory range. Length is clamped to the end of memory. */
  readMemory(address, length) {
    const start = Math.max(0, Math.min(MOCK_MEM_SIZE - 1, address | 0));
    const len = Math.max(0, Math.min(MOCK_MEM_SIZE - start, length | 0));
    return this.mem.slice(start, start + len);
  }

  disassemble(address, count = 8) {
    const out = [];
    let pc = address & 0xffff;
    const n = Math.max(1, Math.min(256, count | 0));
    for (let i = 0; i < n; i++) {
      const line = disassembleInstruction(this.mem, pc);
      out.push(line);
      pc = (pc + line.length) & 0xffff;
    }
    return out;
  }

  /**
   * Disassemble a window with a few instructions before PC and `after` lines
   * from PC onwards. Scans back up to 24 bytes for an instruction boundary
   * that lands exactly on PC.
   */
  disassembleAround(pc, before = 3, after = 9) {
    const target = pc & 0xffff;
    const wantBefore = Math.max(0, Math.min(8, before | 0));
    const wantAfter = Math.max(0, Math.min(32, after | 0));
    const candidates = [];
    for (let delta = 24; delta >= 1; delta--) {
      if (delta > target) continue; // never scan back across address 0
      const start = target - delta;
      let addr = start;
      let count = 0;
      for (let guard = 0; guard < 12 && count < wantBefore + 1; guard++) {
        const line = disassembleInstruction(this.mem, addr);
        addr = (addr + line.length) & 0xffff;
        count += 1;
        if (addr === target) {
          candidates.push({ start, count });
          break;
        }
        if (addr > target && start <= target) break; // walked past PC
      }
    }
    let start = target;
    let beforeCount = 0;
    let chosen = null;
    for (const c of candidates) {
      if (c.count <= wantBefore && (!chosen || c.count > chosen.count)) chosen = c;
    }
    if (chosen) {
      start = chosen.start;
      beforeCount = chosen.count;
    } else if (candidates.length) {
      // Every boundary has more instructions than requested: trim from the shortest.
      const c = candidates.reduce((a, b) => (b.count < a.count ? b : a));
      let addr = c.start;
      for (let skip = c.count - wantBefore; skip > 0; skip--) {
        addr = (addr + disassembleInstruction(this.mem, addr).length) & 0xffff;
      }
      start = addr;
      beforeCount = wantBefore;
    }
    return this.disassemble(start, beforeCount + 1 + wantAfter);
  }

  getDebugSnapshot() {
    const r = this.regs;
    const F = MOCK_FLAGS;
    return {
      core: 'mock',
      coreName: MockCore.coreInfo.name,
      system: this.system.id,
      registers: { A: r.A, B: r.B, C: r.C, D: r.D, E: r.E, H: r.H, L: r.L, F: r.F, PC: r.PC, SP: r.SP },
      flags: { z: (r.F & F.Z) !== 0, n: (r.F & F.N) !== 0, c: (r.F & F.C) !== 0 },
      pairs: { BC: (r.B << 8) | r.C, DE: (r.D << 8) | r.E, HL: (r.H << 8) | r.L },
      frames: this.frames,
      ticks: this.ticks,
      cyclesPerFrame: this.cyclesPerFrame,
      halted: this.halted,
      haltReason: this.haltReason,
      inputMask: this.inputMask,
      romSize: this.rom.length,
      romHash: hashHex(this.romHash),
      memorySize: MOCK_MEM_SIZE,
    };
  }

  // --- internals -----------------------------------------------------------------------

  _render() {
    if (!this.renderer) return;
    this.renderer.render({
      frames: this.frames,
      halted: this.halted,
      haltReason: this.haltReason,
      inputMask: this.inputMask,
      mem: this.mem,
    });
  }
}

function tinySeed(value) {
  let x = (value >>> 0) || 1;
  x ^= x << 13;
  x >>>= 0;
  x ^= x >>> 17;
  x ^= x << 5;
  x >>>= 0;
  return x || 1;
}
