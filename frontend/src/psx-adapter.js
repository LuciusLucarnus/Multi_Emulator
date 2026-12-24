// Real PlayStation 1 adapter for the R3000A foundation in systems/psx/.
//
// The PSX core is pure JavaScript (no WASM build exists or is needed), so this
// adapter talks directly to the R3000A CPU and the PsxBus RAM stub. It imports
// `R3000A.js` and `Memory.js` directly instead of `systems/psx/index.js`,
// because the core entry point also re-exports the Node-only assembler CLI
// (`tools/asm-mips.js` imports `node:fs`), which a browser cannot load.
//
// Loaded files are plain-text test programs only: PolyCore hex format
// (`@Origin` plus 8-digit hex words, `#`/`;` comments) as produced by
// `systems/psx/tools/psx-test-bins.js` into `tests/psx/bins/*.hex`. BIOS
// dumps, CD images, PS-X EXE and ELF binaries are rejected with a clear error.
// GPU, CD-ROM, SPU, timers, DMA and INTC do not exist in the core yet: the
// framebuffer is a dark placeholder, audio is empty and no save states or
// inputs are implemented. Those limits are shown as notes in the UI.

import { R3000A } from '../../systems/psx/R3000A.js';
import {
  PsxBus,
  PSX_RAM_SIZE,
  PSX_PHYSICAL_MASK,
  PSX_REGION,
  PSX_REGION_RANGES,
  psxAddressRegion,
} from '../../systems/psx/Memory.js';
import { fnv1a32, hashHex } from './bytes.js';
import { disassembleMips, disassembleAroundMips, MIPS_GPR_NAMES } from './psx-disasm.js';

/** Virtual address space the debugger can show: KUSEG + KSEG0 + KSEG1. */
export const PSX_ADAPTER_MEMORY_SIZE = 0xc0000000;
export const PSX_CPU_CLOCK = 33868800;
/** R3000A cycles per 59.94 Hz video frame (model budget; one instruction = one cycle). */
export const PSX_CYCLES_PER_FRAME = Math.floor(PSX_CPU_CLOCK / 59.94);
export const PSX_FRAME_WIDTH = 320;
export const PSX_FRAME_HEIGHT = 240;
export const PSX_HEX_FORMAT = 'PolyCore PSX hex';

const MAX_PROGRAM_BYTES = PSX_RAM_SIZE;
const BINARY_SCAN = 64 * 1024;

const hex8 = (value) => (value >>> 0).toString(16).toUpperCase().padStart(8, '0');

function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (Array.isArray(input)) return Uint8Array.from(input);
  throw new TypeError('PSX test program must be a Uint8Array or ArrayBuffer');
}

function asciiAt(bytes, offset, length) {
  if (offset < 0 || offset + length > bytes.length) return null;
  let text = '';
  for (let i = 0; i < length; i++) text += String.fromCharCode(bytes[offset + i]);
  return text;
}

function containsAscii(bytes, needle, limit = bytes.length) {
  const end = Math.min(bytes.length, limit);
  const first = needle.charCodeAt(0);
  for (let i = 0; i <= end - needle.length; i++) {
    if (bytes[i] !== first) continue;
    let match = true;
    for (let j = 1; j < needle.length; j++) {
      if (bytes[i + j] !== needle.charCodeAt(j)) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

/** Same token rules as systems/psx/tools/asm-mips.js parseHex, but without Node imports. */
function parseHexText(text) {
  let origin = null;
  const words = [];
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.replace(/[#;].*$/, '').trim();
    if (line === '') continue;
    for (const token of line.split(/\s+/)) {
      if (token.startsWith('@')) {
        const value = token.slice(1);
        if (!/^[0-9a-fA-F]{1,8}$/.test(value)) throw new SyntaxError(`Bad origin '${token}'`);
        origin = parseInt(value, 16) >>> 0;
        continue;
      }
      if (!/^[0-9a-fA-F]{1,8}$/.test(token)) throw new SyntaxError(`Bad hex word '${token}'`);
      words.push(parseInt(token, 16) >>> 0);
    }
  }
  return { origin, words };
}

/**
 * Parse and validate a PSX test program (plain-text PolyCore hex format).
 * Returns { ok: true, origin, words, wordCount, size, physical } or
 * { ok: false, code, error } with a clear English error message.
 */
export function parsePsxTestProgram(input) {
  let bytes;
  try {
    bytes = toBytes(input);
  } catch (error) {
    return { ok: false, code: 'type', error: error.message };
  }
  if (bytes.length === 0) {
    return { ok: false, code: 'empty', error: 'PSX test program is empty' };
  }
  if (asciiAt(bytes, 0, 8) === 'PS-X EXE') {
    return {
      ok: false,
      code: 'exe',
      error: 'Unsupported PSX file: PS-X EXE executables are not supported (only plain-text test programs in PolyCore hex format)',
    };
  }
  if (bytes.length >= 4 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) {
    return {
      ok: false,
      code: 'elf',
      error: 'Unsupported PSX file: ELF executables are not supported (only plain-text test programs in PolyCore hex format)',
    };
  }
  if (containsAscii(bytes, 'Sony Computer Entertainment', BINARY_SCAN)
    || containsAscii(bytes, 'Sony Interactive Entertainment', BINARY_SCAN)) {
    return {
      ok: false,
      code: 'bios',
      error: 'Unsupported PSX file: BIOS dumps are not supported; the core has no BIOS and loads plain-text test programs only',
    };
  }
  if (bytes.length > 0x8001 + 5 && asciiAt(bytes, 0x8001, 5) === 'CD001') {
    return {
      ok: false,
      code: 'cd',
      error: 'Unsupported PSX file: CD-ROM images are not supported; the core has no CD-ROM and loads plain-text test programs only',
    };
  }

  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0 || (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) || b === 0x7f) {
      return {
        ok: false,
        code: 'binary',
        error: 'Unsupported PSX file: binary data is not supported; load a plain-text test program in PolyCore hex format (@origin + 8-digit hex words)',
      };
    }
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return {
      ok: false,
      code: 'binary',
      error: 'Unsupported PSX file: not UTF-8 text; load a plain-text test program in PolyCore hex format (@origin + 8-digit hex words)',
    };
  }

  if (!/@[0-9a-fA-F]{1,8}(?![0-9a-fA-F])/.test(text)) {
    return {
      ok: false,
      code: 'origin',
      error: 'Invalid PSX test program: missing @origin line (PolyCore hex format: @80010000 followed by 8-digit hex words)',
    };
  }
  let parsed;
  try {
    parsed = parseHexText(text);
  } catch (error) {
    return { ok: false, code: 'format', error: `Invalid PSX test program: ${error.message}` };
  }
  if (parsed.origin === null) {
    return {
      ok: false,
      code: 'origin',
      error: 'Invalid PSX test program: missing @origin line (PolyCore hex format: @80010000 followed by 8-digit hex words)',
    };
  }
  if (parsed.words.length === 0) {
    return { ok: false, code: 'format', error: 'Invalid PSX test program: no instruction words after @origin' };
  }
  const origin = parsed.origin >>> 0;
  if ((origin & 3) !== 0) {
    return {
      ok: false,
      code: 'origin',
      error: `Invalid PSX test program: origin 0x${hex8(origin)} is not word-aligned (MIPS instructions are 4 bytes)`,
    };
  }
  if (psxAddressRegion(origin).name === PSX_REGION.KSEG2) {
    return {
      ok: false,
      code: 'origin',
      error: `Invalid PSX test program: origin 0x${hex8(origin)} lies in KSEG2, which is unmapped (this core has no TLB)`,
    };
  }
  const words = parsed.words;
  const size = words.length * 4;
  if (size > MAX_PROGRAM_BYTES) {
    return {
      ok: false,
      code: 'range',
      error: `Invalid PSX test program: ${size} bytes do not fit in the 2 MiB main RAM`,
    };
  }
  const physical = origin & PSX_PHYSICAL_MASK;
  if (physical + size > PSX_RAM_SIZE) {
    return {
      ok: false,
      code: 'range',
      error: `Invalid PSX test program: ${size} bytes at 0x${hex8(origin)} exceed the 2 MiB main RAM (physical 0x${hex8(physical)} + ${size})`,
    };
  }
  return { ok: true, origin, words: words.slice(), wordCount: words.length, size, physical };
}

function emptyAudio() {
  return new Float32Array(0);
}

export class PsxAdapter {
  static coreInfo = Object.freeze({
    id: 'psx',
    name: 'PlayStation R3000A',
    mock: false,
    capabilities: Object.freeze({
      debugger: true,
      graphics: true,
      audio: false,
      saveStates: false,
      breakpoints: true,
      disassembleAround: true,
      stepInstruction: true,
      inputs: false,
    }),
  });

  constructor({ system, rom = null, sampleRate = 44100, audio = true } = {}) {
    if (!system || typeof system !== 'object') throw new Error('PsxAdapter needs a system descriptor');
    this.coreInfo = PsxAdapter.coreInfo;
    this.system = system;
    this.audio = audio !== false;
    this.sampleRate = Number.isFinite(sampleRate) ? sampleRate : 44100;
    this.breakpoints = new Set();
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this.frames = 0;
    this.halted = false;
    this.bus = null;
    this.cpu = null;
    this.program = null;
    this.romBytes = new Uint8Array(0);
    this.romHash = '';
    this.width = system.screen?.width || PSX_FRAME_WIDTH;
    this.height = system.screen?.height || PSX_FRAME_HEIGHT;
    this.framebuffer = new Uint8ClampedArray(this.width * this.height * 4);
    for (let i = 0; i < this.framebuffer.length; i += 4) {
      this.framebuffer[i] = 10;
      this.framebuffer[i + 1] = 12;
      this.framebuffer[i + 2] = 16;
      this.framebuffer[i + 3] = 255;
    }
    if (!rom) {
      throw new Error('PSX core needs a plain-text PSX test program (.psx/.bin in PolyCore hex format, e.g. tests/psx/bins/alu.hex)');
    }
    this.loadROM(rom);
  }

  get fps() {
    return Number.isFinite(this.system?.fps) ? this.system.fps : 59.94;
  }

  // --- ROM / reset ---------------------------------------------------------

  loadROM(rom) {
    const parsed = parsePsxTestProgram(rom);
    if (!parsed.ok) throw new Error(parsed.error);
    const bytes = toBytes(rom);
    this.romBytes = bytes.slice();
    this.romHash = hashHex(fnv1a32(this.romBytes));
    this.program = Object.freeze({
      format: PSX_HEX_FORMAT,
      origin: parsed.origin,
      entry: parsed.origin,
      physical: parsed.physical,
      wordCount: parsed.wordCount,
      size: parsed.size,
      romSize: this.romBytes.length,
      romHash: this.romHash,
      words: Object.freeze(parsed.words.slice()),
    });
    this.breakpoints = new Set();
    this._buildMachine();
    return this.program;
  }

  reset() {
    if (!this.program) return;
    this._buildMachine();
  }

  _buildMachine() {
    const bus = new PsxBus();
    bus.loadWords(this.program.origin, this.program.words);
    const cpu = new R3000A(bus);
    cpu.reset();
    cpu.pc = this.program.entry >>> 0;
    this.bus = bus;
    this.cpu = cpu;
    this.frames = 0;
    this.halted = false;
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
  }

  destroy() {
    this.bus = null;
    this.cpu = null;
  }

  // --- video / audio -------------------------------------------------------

  getScreenSize() {
    return { width: this.width, height: this.height };
  }

  getFramebuffer() {
    return this.framebuffer;
  }

  drainAudio() {
    return emptyAudio();
  }

  getAudioSampleRate() {
    return this.sampleRate;
  }

  // --- execution -----------------------------------------------------------

  isHalted() {
    if (this.halted) return true;
    return !!this.cpu && this._isHaltLoop(this.cpu.pc >>> 0);
  }

  /**
   * True when `pc` holds a branch/jump back to itself: the test binaries end
   * in `_halt: j _halt` (with a nop delay slot), the PSX equivalent of the
   * NES JAM loop. Registers and RAM stay readable; reset restarts the program.
   */
  _isHaltLoop(pc) {
    if (!this.cpu || !this.bus || (pc & 3) !== 0) return false;
    const instr = this._readWord(pc) >>> 0;
    const op = (instr >>> 26) & 0x3f;
    if (op === 0x02 || op === 0x03) {
      const target = ((((pc + 4) & 0xf0000000) | ((instr & 0x03ffffff) << 2)) >>> 0);
      return target === pc;
    }
    if ((op >= 0x01 && op <= 0x07)) {
      if (op === 0x01) {
        const rt = (instr >>> 16) & 0x1f;
        if (rt !== 0x00 && rt !== 0x01 && rt !== 0x10 && rt !== 0x11) return false;
      }
      const simm = ((instr & 0xffff) << 16) >> 16;
      const target = (pc + 4 + (simm << 2)) >>> 0;
      return target === pc;
    }
    return false;
  }

  runFrame(inputMask = 0) {
    if (!this.cpu) throw new Error('PSX core is not initialized');
    this.inputMask = Number.isFinite(inputMask) ? (inputMask >>> 0) : 0;
    if (this.halted || this._isHaltLoop(this.cpu.pc >>> 0)) {
      this.halted = true;
      this.frames += 1;
      return { stopped: 'halt', frames: this.frames, cycles: 0, instructions: 0, ticks: this.cpu.cycles };
    }
    let cycles = 0;
    let instructions = 0;
    for (let i = 0; i < PSX_CYCLES_PER_FRAME; i++) {
      const pc = this.cpu.pc >>> 0;
      if (this.breakpoints.has(pc) && pc !== this.ignoreBreakpoint) {
        this.ignoreBreakpoint = -1;
        return { stopped: 'breakpoint', breakpoint: pc, frames: this.frames, cycles, instructions, ticks: this.cpu.cycles };
      }
      if (this._isHaltLoop(pc)) {
        this.halted = true;
        this.frames += 1;
        return { stopped: 'halt', frames: this.frames, cycles, instructions, ticks: this.cpu.cycles };
      }
      const elapsed = this.cpu.step();
      cycles += elapsed;
      instructions += 1;
    }
    this.ignoreBreakpoint = -1;
    this.frames += 1;
    return { stopped: 'frame', frames: this.frames, cycles, instructions, ticks: this.cpu.cycles };
  }

  stepInstruction() {
    if (!this.cpu) throw new Error('PSX core is not initialized');
    const pc0 = this.cpu.pc >>> 0;
    if (this.halted || this._isHaltLoop(pc0)) {
      this.halted = true;
      const line = disassembleMips((a) => this._readWord(a), pc0);
      return {
        executed: false,
        halted: true,
        brk: false,
        brkAddress: null,
        pc: pc0,
        cycles: 0,
        ticks: this.cpu.cycles,
        text: line.text,
      };
    }
    const cycles = this.cpu.step();
    this.ignoreBreakpoint = -1;
    const pc = this.cpu.pc >>> 0;
    if (this._isHaltLoop(pc)) this.halted = true;
    const line = disassembleMips((a) => this._readWord(a), pc);
    return {
      executed: true,
      halted: this.halted,
      brk: false,
      brkAddress: null,
      pc,
      cycles,
      ticks: this.cpu.cycles,
      text: line.text,
    };
  }

  // --- breakpoints ---------------------------------------------------------

  setBreakpoints(addresses) {
    const next = new Set();
    for (const address of addresses || []) {
      const value = Number(address);
      if (Number.isInteger(value) && value >= 0 && value <= 0xffffffff) next.add(value >>> 0);
    }
    this.breakpoints = next;
  }

  // --- debugger / memory ---------------------------------------------------

  getMemorySize() {
    return PSX_ADAPTER_MEMORY_SIZE;
  }

  /** Side-effect-free byte read: KUSEG/KSEG0/KSEG1 alias 2 MiB RAM, KSEG2 reads 0. */
  _readByte(address) {
    const a = address >>> 0;
    if (a >= PSX_ADAPTER_MEMORY_SIZE) return 0;
    const physical = a & PSX_PHYSICAL_MASK;
    if (physical >= PSX_RAM_SIZE) return 0;
    return (this.bus ? this.bus.ram[physical] : 0) & 0xff;
  }

  readMemory(address, length) {
    let base = Number(address);
    if (!Number.isFinite(base)) base = 0;
    base = Math.trunc(base) >>> 0;
    const requested = Math.trunc(Number(length));
    const size = Number.isFinite(requested) ? Math.max(0, Math.min(0x10000, requested)) : 0;
    const out = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
      const a = (base + i) >>> 0;
      if (base + i >= PSX_ADAPTER_MEMORY_SIZE) break;
      out[i] = this._readByte(a);
    }
    return out;
  }

  _readWord(address) {
    const a = address >>> 0;
    return (this._readByte(a) | (this._readByte((a + 1) >>> 0) << 8)
      | (this._readByte((a + 2) >>> 0) << 16) | (this._readByte((a + 3) >>> 0) << 24)) >>> 0;
  }

  disassemble(address, count = 8) {
    let pc = Number(address) >>> 0;
    const n = Math.max(1, Math.min(256, Math.trunc(Number(count)) || 1));
    const lines = [];
    for (let i = 0; i < n; i++) {
      lines.push(disassembleMips((a) => this._readWord(a), pc));
      pc = (pc + 4) >>> 0;
    }
    return lines;
  }

  disassembleAround(pc, before = 3, after = 9) {
    return disassembleAroundMips((a) => this._readWord(a), pc, before, after);
  }

  _cop0Snapshot() {
    const cop0 = this.cpu.cop0;
    return {
      sr: cop0[12] >>> 0,
      cause: cop0[13] >>> 0,
      epc: cop0[14] >>> 0,
      badvaddr: cop0[8] >>> 0,
    };
  }

  _executionSnapshot() {
    const cpu = this.cpu;
    const halted = this.isHalted();
    const branch = cpu.pendingBranch;
    const load = cpu.loadDelay && cpu.loadDelay.reg !== 0
      ? { reg: cpu.loadDelay.reg & 31, name: MIPS_GPR_NAMES[cpu.loadDelay.reg & 31] ?? null, value: cpu.loadDelay.value >>> 0 }
      : null;
    const pendingLoad = cpu.loadDelayNext && cpu.loadDelayNext.reg !== 0
      ? { reg: cpu.loadDelayNext.reg & 31, name: MIPS_GPR_NAMES[cpu.loadDelayNext.reg & 31] ?? null, value: cpu.loadDelayNext.value >>> 0 }
      : null;
    const ex = cpu.lastException;
    return {
      halted,
      endLoop: this.halted,
      inDelaySlot: branch !== null,
      pendingBranch: branch ? { taken: !!branch.taken, target: branch.target >>> 0 } : null,
      loadDelay: load,
      loadDelayNext: pendingLoad,
      lastException: ex
        ? {
          code: ex.code,
          epc: ex.epc >>> 0,
          bd: !!ex.bd,
          bt: !!ex.bt,
          vector: ex.vector >>> 0,
          badVaddr: ex.badVaddr === null || ex.badVaddr === undefined ? null : (ex.badVaddr >>> 0),
          instruction: ex.instruction === null || ex.instruction === undefined ? null : (ex.instruction >>> 0),
        }
        : null,
      cycles: cpu.cycles,
      instructions: cpu.instructions,
      frames: this.frames,
    };
  }

  _memorySnapshot() {
    const regions = ['KUSEG', 'KSEG0', 'KSEG1'].map((name) => ({
      name,
      start: PSX_REGION_RANGES[name].start,
      end: PSX_REGION_RANGES[name].end,
      cached: name !== 'KSEG1',
      mapped: true,
      physicalBase: 0,
      mirrorSize: PSX_RAM_SIZE,
      physicalMask: PSX_PHYSICAL_MASK,
    }));
    regions.push({
      name: 'KSEG2',
      start: PSX_REGION_RANGES.KSEG2.start,
      end: PSX_REGION_RANGES.KSEG2.end,
      cached: true,
      mapped: false,
      physicalBase: null,
      mirrorSize: 0,
      physicalMask: PSX_PHYSICAL_MASK,
    });
    return {
      ramSize: PSX_RAM_SIZE,
      physicalMask: PSX_PHYSICAL_MASK,
      tlb: false,
      regions,
    };
  }

  _programSnapshot() {
    const p = this.program;
    return {
      format: p.format,
      origin: p.origin,
      entry: p.entry,
      physical: p.physical,
      wordCount: p.wordCount,
      size: p.size,
      romSize: p.romSize,
      romHash: p.romHash,
    };
  }

  getDebugSnapshot() {
    if (!this.cpu) return null;
    const registers = {};
    for (let i = 0; i < 32; i++) registers[MIPS_GPR_NAMES[i]] = this.cpu.regs[i] >>> 0;
    registers.PC = this.cpu.pc >>> 0;
    registers.HI = this.cpu.hi >>> 0;
    registers.LO = this.cpu.lo >>> 0;
    const cop0 = this._cop0Snapshot();
    const execution = this._executionSnapshot();
    const memory = this._memorySnapshot();
    const program = this._programSnapshot();
    const region = psxAddressRegion(this.cpu.pc);
    return {
      core: 'psx',
      coreName: 'PSX R3000A',
      arch: 'mips',
      system: this.system?.id || 'ps1',
      registers,
      flags: {},
      pairs: {},
      frames: this.frames,
      ticks: this.cpu.cycles,
      instructions: this.cpu.instructions,
      // No cycleBase in the PSX core: the debugger shows the absolute counter
      // as "not available" instead of inventing a value.
      cycleBase: null,
      absoluteCycles: null,
      halted: execution.halted,
      haltReason: execution.halted ? 'halt' : null,
      inputMask: this.inputMask,
      romSize: program.romSize,
      romHash: program.romHash,
      memorySize: PSX_ADAPTER_MEMORY_SIZE,
      region: region.name,
      cop0,
      execution,
      program,
      memory,
    };
  }

  getGraphicsSnapshot() {
    const snap = this.getDebugSnapshot();
    if (!snap) return null;
    return {
      ...snap,
      kind: 'psx',
      model: 'psx',
      rom: {
        format: snap.program.format,
        size: snap.program.romSize,
        hash: snap.program.romHash,
      },
      audio: { supported: false, reason: 'SPU is not implemented in the PSX core yet' },
      saveState: { supported: false },
      controller: { supported: false },
      inputs: { supported: false },
      modelLimits: Object.freeze(['GPU', 'CD-ROM', 'SPU', 'timer', 'DMA', 'INTC']),
    };
  }
}
