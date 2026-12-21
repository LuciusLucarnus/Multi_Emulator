// Real Master System / Game Gear adapter: bridges the pure-JS core in
// systems/sms/ to the frontend's v1 core interface (see core-interface.md §9).
//
//   - One adapter class for both models: `system.id` ('sms' / 'gg') or the
//     `model` option ('sms' / 'gg') selects the model; otherwise the Sega
//     header in the ROM decides (headerless files fall back to the descriptor).
//   - The core's Sms.saveState()/loadState() are wrapped in a versioned
//     envelope (`format: 'polycore-sms-state'`) with model, ROM hash and
//     frames/ticks; loadState validates before it touches the running core.
//   - runFrame drives Sms.step() itself so breakpoints can stop mid-frame and
//     the Z80's HALT (waiting for IRQ/NMI) simply keeps producing cycles. HALT
//     is not a fatal halt: isHalted() is false, the Z80 tab shows HALT.
//   - The frontend's 12-bit mask maps to the Sega joystick (A -> button 1,
//     B -> button 2, START -> Pause on SMS or Start on Game Gear; X/Y/L/R and
//     SELECT are ignored). Pause/Start trigger the core's edge-detected NMI.
//   - Audio: SMS is mono; the Game Gear core emits interleaved stereo
//     (L, R, L, R ...) which is downmixed to mono here because the frontend
//     audio engine takes mono samples.
//   - getGraphicsSnapshot() returns copies of VRAM, CRAM, VDP/PSG/Z80 state
//     and ROM info without side effects; the debugger renders the VDP, PSG
//     and Z80 tabs from it. getDebugSnapshot() returns arch: 'z80'.

import { Sms, parseSmsRom, SMS_BUTTONS, CPU_CLOCK_NTSC, CPU_CLOCK_PAL } from '../../systems/sms/index.js';
import { INPUT_BITS } from './input.js';
import { fnv1a32, hashHex } from './bytes.js';
import { disassembleZ80, disassembleAroundZ80 } from './sms-disasm.js';

export const SMS_ADAPTER_MEMORY_SIZE = 0x10000;

const MODEL_NAMES = { sms: 'Master System', gg: 'Game Gear' };

// Frontend input bit -> Sega joystick mask (SMS_BUTTONS).
const SMS_BUTTON_BITS = [
  [INPUT_BITS.UP, SMS_BUTTONS.UP],
  [INPUT_BITS.DOWN, SMS_BUTTONS.DOWN],
  [INPUT_BITS.LEFT, SMS_BUTTONS.LEFT],
  [INPUT_BITS.RIGHT, SMS_BUTTONS.RIGHT],
  [INPUT_BITS.A, SMS_BUTTONS.BUTTON1],
  [INPUT_BITS.B, SMS_BUTTONS.BUTTON2],
  [INPUT_BITS.START, SMS_BUTTONS.START],
];

/** Convert the frontend's 12-bit button mask to the Sega joystick byte. */
export function toSmsButtons(mask) {
  let byte = 0;
  for (const [bit, smsBit] of SMS_BUTTON_BITS) {
    if (mask & bit) byte |= smsBit;
  }
  return byte & 0xff;
}

function toBytes(rom) {
  if (rom instanceof Uint8Array) return rom;
  if (ArrayBuffer.isView(rom)) return new Uint8Array(rom.buffer, rom.byteOffset, rom.byteLength);
  if (rom instanceof ArrayBuffer) return new Uint8Array(rom);
  throw new TypeError('ROM must be a Uint8Array');
}

function ascii(bytes, offset, length) {
  let out = '';
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[offset + i] ?? 0);
  return out;
}

/** Human-readable foreign format, or null when the bytes look like an SMS/GG ROM. */
export function detectForeignRom(bytes) {
  if (bytes.length >= 4 && bytes[0] === 0x4e && bytes[1] === 0x45 && bytes[2] === 0x53 && bytes[3] === 0x1a) {
    return 'NES ROM (.nes)';
  }
  if (bytes.length >= 0x110
    && bytes[0x104] === 0xce && bytes[0x105] === 0xed && bytes[0x106] === 0x66
    && bytes[0x107] === 0x66 && bytes[0x108] === 0xcc && bytes[0x109] === 0x0d) {
    return 'Game Boy ROM (.gb/.gbc)';
  }
  if (bytes.length >= 0x104 && ascii(bytes, 0x100, 4) === 'SEGA') {
    return 'Mega Drive / Genesis ROM (.md/.gen)';
  }
  return null;
}

export class SmsAdapter {
  static coreInfo = Object.freeze({
    id: 'sms',
    name: 'Sega Master System / Game Gear',
    description: 'Real Sega Master System / Game Gear core (Z80 CPU, VDP, SN76489 PSG, Sega mapper) from systems/sms/.',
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
   * @param {{ system: object, rom?: Uint8Array|null, model?: 'sms'|'gg'|null,
   *           region?: 'ntsc'|'pal', audio?: boolean, sampleRate?: number }} options
   */
  constructor({ system, rom = null, model = null, region = 'ntsc', audio = true, sampleRate = 44100 } = {}) {
    if (!system || typeof system !== 'object') throw new TypeError('SmsAdapter needs a system descriptor');
    if (model !== null && model !== undefined && model !== 'sms' && model !== 'gg') {
      throw new Error(`model must be "sms" or "gg" (got ${String(model)})`);
    }
    this.coreInfo = SmsAdapter.coreInfo;
    this.system = system;
    this.modelOption = model ?? null;
    this.region = region === 'pal' ? 'pal' : 'ntsc';
    this.audio = audio !== false;
    this.sampleRate = sampleRate || 44100;
    this.breakpoints = new Set();
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this.sms = null;
    this.model = 'sms';
    this.header = null;
    this.romBytes = new Uint8Array(0);
    this.romHash = '';
    if (!rom) throw new Error('SMS/GG core needs a Sega Master System or Game Gear ROM image (.sms/.gg)');
    this.loadROM(rom);
  }

  // --- ROM / reset -----------------------------------------------------------

  loadROM(rom) {
    const bytes = toBytes(rom);
    if (bytes.length === 0) throw new Error('ROM file is empty');
    if (bytes.length < 0x400) throw new Error('ROM file is too small for a Master System / Game Gear ROM');
    const foreign = detectForeignRom(bytes);
    if (foreign) {
      throw new Error(`Unsupported ROM format: looks like a ${foreign}, not a Master System / Game Gear ROM`);
    }
    const parsed = parseSmsRom(bytes, { region: this.region });
    let model = this.modelOption;
    if (!model) model = parsed.header ? parsed.header.model : (this.system && this.system.id === 'gg' ? 'gg' : 'sms');
    const cartridge = parseSmsRom(bytes, { model, region: this.region });
    const sys = new Sms(cartridge, { model, region: this.region, sampleRate: this.sampleRate });
    this.model = model;
    this.cartridge = cartridge;
    this.header = cartridge.header;
    this.sms = sys;
    this.romBytes = bytes.slice();
    this.romHash = hashHex(fnv1a32(this.romBytes));
    this.fb = new Uint8ClampedArray(sys.width * sys.height * 4);
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this.breakpoints = new Set();
    this._syncFramebuffer();
  }

  reset() {
    this.sms.reset();
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this._syncFramebuffer();
  }

  /** Z80 HALT waits for interrupts and keeps running; it is not a fatal stop. */
  isHalted() {
    return false;
  }

  get fps() {
    const clock = this.sms.region === 'pal' ? CPU_CLOCK_PAL : CPU_CLOCK_NTSC;
    const lines = this.sms.region === 'pal' ? 313 : 262;
    return clock / (228 * lines);
  }

  // --- input -----------------------------------------------------------------

  _applyInput(mask) {
    const sys = this.sms;
    const buttons = toSmsButtons(mask);
    sys.setButtons(0, buttons);
    sys.setButtons(1, 0);
    if (sys.model === 'sms') sys.setPause((buttons & SMS_BUTTONS.START) !== 0);
    // Game Gear: setButtons(0, ...) already applies the edge-detected Start NMI.
  }

  // --- running ---------------------------------------------------------------

  runFrame(inputMask = 0) {
    const sys = this.sms;
    const mask = inputMask & 0xfff;
    this.inputMask = mask;
    this._applyInput(mask);

    const startFrame = sys.vdp.frame;
    let cycles = 0;
    let instructions = 0;
    let stopped = 'frame';
    let breakpoint = null;
    let guard = 0;

    while (sys.vdp.frame === startFrame) {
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
      if (++guard > 5_000_000) throw new Error('SMS/GG frame did not complete');
    }
    if (stopped === 'frame') sys.frames += 1;
    if (!this.audio) sys.drainSamples();
    this._syncFramebuffer();
    return {
      stopped,
      breakpoint,
      brk: null,
      cycles,
      instructions,
      frames: sys.frames,
      ticks: sys.cpu.cycles,
    };
  }

  stepInstruction() {
    const sys = this.sms;
    const cycles = sys.step();
    sys.drainSamples(); // discard samples produced while paused/stepping
    this.ignoreBreakpoint = -1;
    this._syncFramebuffer();
    const cpu = sys.cpu;
    const line = disassembleZ80((address) => this._readByte(address), cpu.pc & 0xffff);
    return {
      executed: true,
      halted: false,
      brk: false,
      brkAddress: null,
      z80Halted: !!cpu.halted,
      pc: cpu.pc & 0xffff,
      cycles,
      ticks: cpu.cycles,
      text: line.text,
    };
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
    if (this.sms) this.fb.set(this.sms.framebuffer);
  }

  getFramebuffer() {
    this._syncFramebuffer();
    return this.fb;
  }

  getScreenSize() {
    return { width: this.sms.width, height: this.sms.height };
  }

  drainAudio() {
    const raw = this.sms.drainSamples();
    if (this.sms.model !== 'gg') return raw;
    const pairs = raw.length >> 1;
    const out = new Float32Array(pairs);
    for (let i = 0; i < pairs; i++) out[i] = (raw[i * 2] + raw[i * 2 + 1]) * 0.5;
    return out;
  }

  getAudioSampleRate() {
    return this.sms.sampleRate;
  }

  // --- save states -----------------------------------------------------------

  saveState() {
    const sys = this.sms;
    return {
      format: 'polycore-sms-state',
      version: 1,
      system: this.model,
      model: this.model,
      region: sys.region,
      romSize: this.romBytes.length,
      romHash: this.romHash,
      core: sys.saveState(),
    };
  }

  loadState(state) {
    if (!state || typeof state !== 'object' || state.format !== 'polycore-sms-state') {
      throw new Error('Not a Master System / Game Gear save state');
    }
    if (state.version !== 1) {
      throw new Error(`Unsupported Master System / Game Gear save state version: ${state.version}`);
    }
    const core = state.core;
    const bad = (msg) => { throw new Error(`SMS/GG save state is incomplete: ${msg}`); };
    if (!core || typeof core !== 'object') bad('core');
    if (!core.cpu || typeof core.cpu !== 'object') bad('CPU');
    if (!core.vdp || typeof core.vdp !== 'object') bad('VDP');
    if (!core.psg || typeof core.psg !== 'object') bad('PSG');
    if (!core.mapper || typeof core.mapper !== 'object') bad('mapper');
    const model = core.model || state.model;
    if (model !== this.model) {
      throw new Error(`Save state is for ${MODEL_NAMES[model] || model}, not ${MODEL_NAMES[this.model]}`);
    }
    const arr = (v, len) => Array.isArray(v) && v.length === len;
    const sys = this.sms;
    if (!arr(core.vdp.vram, 16384)) bad('VRAM');
    if (!arr(core.vdp.cram, 64)) bad('CRAM');
    if (!arr(core.vdp.regs, 16)) bad('VDP registers');
    if (!arr(core.vdp.framebuffer, sys.width * sys.height * 4)) bad('framebuffer');
    if (!arr(core.psg.volume, 4) || !arr(core.psg.tone, 3)) bad('PSG');
    if (!arr(core.mapper.ram, 0x2000) || !arr(core.mapper.cartRam, 0x4000)) bad('mapper RAM');
    if (!Array.isArray(core.sampleBuffer) || !Array.isArray(core.ggRegs)) bad('audio/GG registers');
    try {
      sys.loadState(core);
    } catch (error) {
      throw new Error(`Invalid SMS/GG save state: ${error.message}`);
    }
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this._syncFramebuffer();
  }

  // --- debugger --------------------------------------------------------------

  getMemorySize() {
    return SMS_ADAPTER_MEMORY_SIZE;
  }

  /** Side-effect-free read through the mapper (no I/O port access). */
  _readByte(address) {
    return this.sms.read8(address & 0xffff) & 0xff;
  }

  readMemory(address, length) {
    const start = Math.max(0, Math.min(0xffff, address | 0));
    const len = Math.max(0, Math.min(SMS_ADAPTER_MEMORY_SIZE - start, length | 0));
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
      const line = disassembleZ80(read, pc);
      out.push(line);
      pc = (pc + line.length) & 0xffff;
    }
    return out;
  }

  disassembleAround(pc, before = 3, after = 9) {
    return disassembleAroundZ80((value) => this._readByte(value), pc, before, after);
  }

  _z80State() {
    const cpu = this.sms.cpu;
    const f = cpu.f & 0xff;
    return {
      registers: {
        A: cpu.a & 0xff, F: f, B: cpu.b & 0xff, C: cpu.c & 0xff,
        D: cpu.d & 0xff, E: cpu.e & 0xff, H: cpu.h & 0xff, L: cpu.l & 0xff,
        PC: cpu.pc & 0xffff, SP: cpu.sp & 0xffff,
        IX: cpu.ix & 0xffff, IY: cpu.iy & 0xffff, I: cpu.i & 0xff, R: cpu.r & 0xff,
      },
      flags: {
        s: (f & 0x80) !== 0,
        z: (f & 0x40) !== 0,
        h: (f & 0x10) !== 0,
        pv: (f & 0x04) !== 0,
        n: (f & 0x02) !== 0,
        c: (f & 0x01) !== 0,
      },
      pairs: {
        BC: ((cpu.b << 8) | cpu.c) & 0xffff,
        DE: ((cpu.d << 8) | cpu.e) & 0xffff,
        HL: ((cpu.h << 8) | cpu.l) & 0xffff,
        IX: cpu.ix & 0xffff,
        IY: cpu.iy & 0xffff,
        "AF'": ((cpu.a2 << 8) | cpu.f2) & 0xffff,
        "BC'": ((cpu.b2 << 8) | cpu.c2) & 0xffff,
        "DE'": ((cpu.d2 << 8) | cpu.e2) & 0xffff,
        "HL'": ((cpu.h2 << 8) | cpu.l2) & 0xffff,
      },
      alt: {
        A: cpu.a2, F: cpu.f2, B: cpu.b2, C: cpu.c2,
        D: cpu.d2, E: cpu.e2, H: cpu.h2, L: cpu.l2,
      },
      interrupt: {
        im: cpu.im,
        iff1: !!cpu.iff1,
        iff2: !!cpu.iff2,
        halted: !!cpu.halted,
        eiDelay: !!cpu.eiDelay,
        irqLine: !!cpu.irqLine,
        nmiPending: !!cpu.nmiPending,
      },
      cycles: cpu.cycles,
    };
  }

  getDebugSnapshot() {
    const sys = this.sms;
    const vdp = sys.vdp;
    const psg = sys.psg;
    const z = this._z80State();
    const regs = Array.from(vdp.regs);
    return {
      core: 'sms',
      coreName: 'SMS/GG Z80',
      arch: 'z80',
      system: this.system ? this.system.id : this.model,
      model: this.model,
      region: sys.region,
      registers: z.registers,
      flags: z.flags,
      pairs: z.pairs,
      alt: z.alt,
      interrupt: z.interrupt,
      im: z.interrupt.im,
      iff1: z.interrupt.iff1,
      iff2: z.interrupt.iff2,
      z80Halted: z.interrupt.halted,
      frames: sys.frames,
      ticks: sys.cpu.cycles,
      halted: false,
      haltReason: null,
      inputMask: this.inputMask,
      romSize: this.romBytes.length,
      romHash: this.romHash,
      memorySize: SMS_ADAPTER_MEMORY_SIZE,
      mapper: {
        id: 'sega',
        name: 'Sega Mapper',
        registers: { fffc: sys.mapper.fffc, fffd: sys.mapper.fffd, fffe: sys.mapper.fffe, ffff: sys.mapper.ffff },
      },
      header: this.header ? { ...this.header } : null,
      vdp: {
        width: vdp.width,
        height: vdp.height,
        line: vdp.line,
        dot: vdp.dot,
        frame: vdp.frame,
        linesPerFrame: vdp.linesPerFrame,
        dotsPerLine: vdp.dotsPerLine,
        activeLines: vdp.activeLines,
        regs,
        scrollX: regs[8],
        scrollY: regs[9],
        scrollYLatch: vdp.scrollYLatch,
        framePending: !!vdp.framePending,
        linePending: !!vdp.linePending,
        lineCounter: vdp.lineCounter,
        overflowFlag: !!vdp.overflowFlag,
        collisionFlag: !!vdp.collisionFlag,
      },
      psg: {
        tone: psg.tone.slice(),
        volume: psg.volume.slice(),
        noise: psg.noise,
        stereo: psg.stereo,
        lfsr: psg.lfsr,
      },
    };
  }

  /**
   * Side-effect-free copies of the live VDP/PSG/Z80 state for the debugger.
   * No bus accesses: arrays are copied straight from the pure-JS core.
   */
  getGraphicsSnapshot() {
    const sys = this.sms;
    const vdp = sys.vdp;
    const psg = sys.psg;
    const regs = Array.from(vdp.regs);
    const mode4 = (regs[0] & 0x04) !== 0;
    const mode = mode4 ? 4 : ((regs[0] & 0x02) ? 3 : (regs[1] & 0x08) ? 2 : (regs[1] & 0x10) ? 1 : 0);
    const satBase = mode4 ? ((regs[5] & 0x7e) << 7) : ((regs[5] & 0x7f) << 7);
    const z = this._z80State();
    const lineEnabled = (regs[0] & 0x10) !== 0;
    const vblankEnabled = (regs[1] & 0x20) !== 0;
    return {
      kind: 'sms',
      model: this.model,
      region: sys.region,
      width: vdp.width,
      height: vdp.height,
      vram: vdp.vram.slice(),
      cram: vdp.cram.slice(),
      registers: Uint8Array.from(regs),
      mode,
      mode4,
      displayOn: (regs[1] & 0x40) !== 0,
      satBase,
      vdpState: {
        line: vdp.line, dot: vdp.dot, frame: vdp.frame, framesRendered: vdp.framesRendered,
        linesPerFrame: vdp.linesPerFrame, dotsPerLine: vdp.dotsPerLine, activeLines: vdp.activeLines,
        framePending: !!vdp.framePending, linePending: !!vdp.linePending,
        overflowFlag: !!vdp.overflowFlag, collisionFlag: !!vdp.collisionFlag,
        lineCounter: vdp.lineCounter, scrollYLatch: vdp.scrollYLatch,
        readBuffer: vdp.readBuffer, address: vdp.address, code: vdp.code, toggle: !!vdp.toggle,
      },
      scroll: {
        x: regs[8] & 0xff,
        y: regs[9] & 0xff,
        yLatch: vdp.scrollYLatch & 0xff,
        hScrollLock: (regs[0] & 0x40) !== 0,
        vScrollLock: (regs[0] & 0x80) !== 0,
        nameBase: (regs[2] & 0x0e) << 10,
      },
      lineIrq: {
        enabled: lineEnabled,
        pending: !!vdp.linePending,
        lineCounter: vdp.lineCounter & 0xff,
        reload: regs[10] & 0xff,
        framePending: !!vdp.framePending,
        vblankEnabled,
        irqLine: !!vdp.irqPending(),
      },
      psg: {
        tone: psg.tone.slice(),
        volume: psg.volume.slice(),
        noise: psg.noise & 0x07,
        stereo: psg.stereo & 0xff,
        toneOutput: psg.toneOutput.slice(),
        toneCounter: psg.toneCounter.slice(),
        noiseOutput: psg.noiseOutput,
        noiseCounter: psg.noiseCounter,
        lfsr: psg.lfsr & 0xffff,
        latchedChannel: psg.latchedChannel,
        latchedType: psg.latchedType,
        clockAcc: psg.clockAcc,
      },
      z80: z,
      mapper: {
        fffc: sys.mapper.fffc, fffd: sys.mapper.fffd, fffe: sys.mapper.fffe, ffff: sys.mapper.ffff,
      },
      rom: {
        model: this.model,
        region: sys.region,
        size: this.romBytes.length,
        hash: this.romHash,
        header: this.header ? { ...this.header } : null,
      },
    };
  }
}
