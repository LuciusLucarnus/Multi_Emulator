// @ts-check
// Tiny assembler + built-in demo ROM for the reference mock core (Mock-8).
//
// The demo ROM is our own program (no copyrighted code or data). It reacts to
// input: the d-pad moves the ship, A fires a shockwave ring, B toggles the
// palette phase, Start recenters the ship and Select toggles the scanline
// overlay. All state is written to memory-mapped bytes so the debugger shows
// live changes.
//
// ISA summary: see mock-core.js. Program starts at 0x0100.

export const DEMO_ROM_NAME = 'polycore-demo.rom';
export const DEMO_ORIGIN = 0x0100;
export const DEMO_ROM_SIZE = 0x0200;

const REG = { A: 0, B: 1, C: 2, D: 3, E: 4, H: 5, L: 6 };
const ALU_BASE = { ADD: 0x30, SUB: 0x38, AND: 0x40, OR: 0x48, XOR: 0x50, CP: 0x58 };
const ALU_IMM = { ADD: 0x70, SUB: 0x71, AND: 0x72, OR: 0x73, XOR: 0x74, CP: 0x75 };
const PAIR = { BC: 0, DE: 1, HL: 2 };

/**
 * Two-pass assembler with labels. Addresses are absolute (16-bit).
 */
export class Assembler {
  constructor(origin = 0) {
    this.origin = origin & 0xffff;
    this.addr = this.origin;
    this.bytes = new Map();
    this.labels = new Map();
    this.fixups = [];
  }

  label(name) {
    if (this.labels.has(name)) throw new Error(`Duplicate label "${name}"`);
    this.labels.set(name, this.addr);
    return this;
  }

  emit(...values) {
    for (const value of values) {
      if (this.addr > 0xffff) throw new Error('Program exceeds the 64 KiB address space');
      this.bytes.set(this.addr, value & 0xff);
      this.addr += 1;
    }
    return this;
  }

  // --- data / operands -----------------------------------------------------
  _emitAbs16(target) {
    if (typeof target === 'string') {
      this.fixups.push({ type: 'abs16', at: this.addr, label: target });
      return this.emit(0, 0);
    }
    if (!Number.isInteger(target) || target < 0 || target > 0xffff) throw new Error(`Invalid 16-bit operand ${target}`);
    return this.emit(target & 0xff, (target >> 8) & 0xff);
  }

  _emitRel8(label) {
    if (typeof label !== 'string') throw new Error('JR target must be a label');
    this.fixups.push({ type: 'rel8', at: this.addr, label });
    return this.emit(0);
  }

  // --- instructions ----------------------------------------------------------
  nop() { return this.emit(0x00); }
  halt() { return this.emit(0x01); }
  brk() { return this.emit(0xff); }
  ret(cond = null) { return this.emit(cond === 'z' ? 0x03 : cond === 'nz' ? 0x04 : 0x02); }
  call(target) { return this.emit(0x05)._emitAbs16(target); }
  jp(target, cond = null) { return this.emit(cond === 'nz' ? 0x07 : cond === 'z' ? 0x08 : 0x06)._emitAbs16(target); }
  jr(target, cond = null) { return this.emit(cond === 'nz' ? 0x0a : cond === 'z' ? 0x0b : 0x09)._emitRel8(target); }

  /** LD r,d8 | LD r,(HL) | LD A,(BC) | LD A,(DE). */
  ldReg(reg, value) {
    if (!(reg in REG)) throw new Error(`Invalid register "${reg}"`);
    if (value === '(HL)') return this.emit(0x18 + REG[reg]);
    if (value === '(BC)' || value === '(DE)') {
      if (reg !== 'A') throw new Error('Only A can load from (BC)/(DE)');
      return this.emit(value === '(BC)' ? 0x2c : 0x2d);
    }
    if (!Number.isInteger(value) || value < 0 || value > 0xff) throw new Error(`Invalid 8-bit immediate ${value}`);
    return this.emit(0x10 + REG[reg], value);
  }

  /** LD dst,src (register to register, 0xB0..0xE0). */
  ldRegReg(dst, src) {
    if (!(dst in REG) || !(src in REG)) throw new Error(`Invalid registers "${dst}", "${src}"`);
    return this.emit(0xb0 + REG[dst] * 7 + REG[src]);
  }

  /** LD (HL),r | LD (HL),d8. */
  ldMemHL(value) {
    if (typeof value === 'string') {
      if (!(value in REG)) throw new Error(`Invalid register "${value}"`);
      return this.emit(0x20 + REG[value]);
    }
    if (!Number.isInteger(value) || value < 0 || value > 0xff) throw new Error(`Invalid 8-bit immediate ${value}`);
    return this.emit(0x17, value);
  }

  /** LD (a16),A. */
  ldAbsA(addr) { return this.emit(0x27)._emitAbs16(addr); }
  /** LD A,(a16). */
  ldAAbs(addr) { return this.emit(0x28)._emitAbs16(addr); }

  /** LD BC/DE/HL,d16. */
  ldPair(pair, value) {
    if (!(pair in PAIR)) throw new Error(`Invalid register pair "${pair}"`);
    return this.emit(0x80 + PAIR[pair])._emitAbs16(value);
  }

  /** INC/DEC on A..L or (HL). */
  inc(reg) {
    if (reg === '(HL)') return this.emit(0x67);
    if (!(reg in REG)) throw new Error(`Invalid register "${reg}"`);
    return this.emit(0x60 + REG[reg]);
  }

  dec(reg) {
    if (reg === '(HL)') return this.emit(0x6f);
    if (!(reg in REG)) throw new Error(`Invalid register "${reg}"`);
    return this.emit(0x68 + REG[reg]);
  }

  /** ALU A,reg | ALU A,(HL) | ALU A,d8. */
  alu(op, operand) {
    if (!(op in ALU_BASE)) throw new Error(`Invalid ALU op "${op}"`);
    if (typeof operand === 'string') {
      if (operand === '(HL)') return this.emit(ALU_BASE[op] + 7);
      if (!(operand in REG)) throw new Error(`Invalid register "${operand}"`);
      return this.emit(ALU_BASE[op] + REG[operand]);
    }
    if (!Number.isInteger(operand) || operand < 0 || operand > 0xff) throw new Error(`Invalid 8-bit immediate ${operand}`);
    return this.emit(ALU_IMM[op], operand);
  }

  xorA() { return this.alu('XOR', 'A'); }
  addHLBC() { return this.emit(0x89); }
  rndA() { return this.emit(0x8a); }

  /** INC/DEC on BC/DE/HL. */
  incPair(pair) {
    if (!(pair in PAIR)) throw new Error(`Invalid register pair "${pair}"`);
    return this.emit(0x83 + PAIR[pair]);
  }

  decPair(pair) {
    if (!(pair in PAIR)) throw new Error(`Invalid register pair "${pair}"`);
    return this.emit(0x86 + PAIR[pair]);
  }

  /** Resolve labels and return the ROM image (padded with zeros to imageSize). */
  finish(imageSize = this.addr) {
    if (this.addr > imageSize) throw new Error(`Program ends at 0x${this.addr.toString(16)}, beyond image size 0x${imageSize.toString(16)}`);
    const image = new Uint8Array(imageSize);
    for (const [address, value] of this.bytes) image[address] = value & 0xff;
    for (const fix of this.fixups) {
      if (!this.labels.has(fix.label)) throw new Error(`Unknown label "${fix.label}"`);
      const target = this.labels.get(fix.label);
      if (fix.type === 'abs16') {
        image[fix.at] = target & 0xff;
        image[fix.at + 1] = (target >> 8) & 0xff;
      } else {
        const offset = target - (fix.at + 1);
        if (offset < -128 || offset > 127) throw new Error(`JR to "${fix.label}" is out of range (${offset})`);
        image[fix.at] = offset & 0xff;
      }
    }
    return image;
  }
}

// Memory-mapped bytes used by the demo program (documented in mock-core.js).
const JOY_LO = 0xff00;
const JOY_HI = 0xff01;
const PLAYER_X = 0xff10;
const PLAYER_Y = 0xff11;
const FX_TIMER = 0xff14;
const PALETTE_PHASE = 0xff15;
const SCANLINES = 0xff16;
const FRAME_LO = 0xff22;
const LAST_FRAME = 0x8000;
const LAST_B = 0x8001;
const LAST_SELECT = 0x8002;

/**
 * Build the built-in PolyCore demo ROM (512 bytes, entry at 0x0100).
 * @returns {Uint8Array}
 */
export function buildDemoRom() {
  const a = new Assembler(DEMO_ORIGIN);

  a.call('center');
  a.ldReg('A', 0xff);
  a.ldAbsA(LAST_FRAME); // make the first frame look "new"
  a.xorA();
  a.ldAbsA(FX_TIMER);
  a.ldAbsA(PALETTE_PHASE);
  a.ldAbsA(SCANLINES);
  a.ldAbsA(LAST_B);
  a.ldAbsA(LAST_SELECT);

  // Main loop: one logic pass per video frame, then spin until the frame changes.
  a.label('main');
  a.ldAAbs(FRAME_LO);
  a.ldRegReg('B', 'A');
  a.ldAAbs(LAST_FRAME);
  a.alu('CP', 'B');
  a.jr('main', 'z');
  a.ldRegReg('A', 'B');
  a.ldAbsA(LAST_FRAME);

  a.ldAAbs(JOY_LO);
  a.ldRegReg('C', 'A');

  // D-pad up
  a.alu('AND', 0x01);
  a.jr('chk_down', 'z');
  a.ldAAbs(PLAYER_Y);
  a.alu('CP', 24);
  a.jr('chk_down', 'z');
  a.dec('A');
  a.ldAbsA(PLAYER_Y);

  a.label('chk_down');
  a.ldRegReg('A', 'C');
  a.alu('AND', 0x02);
  a.jr('chk_left', 'z');
  a.ldAAbs(PLAYER_Y);
  a.alu('CP', 232);
  a.jr('chk_left', 'z');
  a.inc('A');
  a.ldAbsA(PLAYER_Y);

  a.label('chk_left');
  a.ldRegReg('A', 'C');
  a.alu('AND', 0x04);
  a.jr('chk_right', 'z');
  a.ldAAbs(PLAYER_X);
  a.alu('CP', 16);
  a.jr('chk_right', 'z');
  a.dec('A');
  a.ldAbsA(PLAYER_X);

  a.label('chk_right');
  a.ldRegReg('A', 'C');
  a.alu('AND', 0x08);
  a.jr('chk_a', 'z');
  a.ldAAbs(PLAYER_X);
  a.alu('CP', 240);
  a.jr('chk_a', 'z');
  a.inc('A');
  a.ldAbsA(PLAYER_X);

  // A: fire a shockwave when the timer is idle
  a.label('chk_a');
  a.ldRegReg('A', 'C');
  a.alu('AND', 0x10);
  a.jr('chk_b', 'z');
  a.ldAAbs(FX_TIMER);
  a.alu('CP', 0);
  a.jr('chk_b', 'nz');
  a.ldReg('A', 12);
  a.ldAbsA(FX_TIMER);

  // B: toggle palette phase on press edge
  a.label('chk_b');
  a.ldRegReg('A', 'C');
  a.alu('AND', 0x20);
  a.ldRegReg('B', 'A');
  a.ldAAbs(LAST_B);
  a.alu('CP', 'B');
  a.jr('chk_start', 'z');
  a.ldRegReg('A', 'B');
  a.ldAbsA(LAST_B);
  a.alu('CP', 0);
  a.jr('chk_start', 'z');
  a.ldAAbs(PALETTE_PHASE);
  a.alu('XOR', 0x01);
  a.ldAbsA(PALETTE_PHASE);

  // Start: recenter the ship
  a.label('chk_start');
  a.ldAAbs(JOY_HI);
  a.alu('AND', 0x04);
  a.jr('chk_select', 'z');
  a.call('center');

  // Select: toggle scanline overlay on press edge
  a.label('chk_select');
  a.ldAAbs(JOY_HI);
  a.alu('AND', 0x08);
  a.ldRegReg('B', 'A');
  a.ldAAbs(LAST_SELECT);
  a.alu('CP', 'B');
  a.jr('fx', 'z');
  a.ldRegReg('A', 'B');
  a.ldAbsA(LAST_SELECT);
  a.alu('CP', 0);
  a.jr('fx', 'z');
  a.ldAAbs(SCANLINES);
  a.alu('XOR', 0x01);
  a.ldAbsA(SCANLINES);

  // Count down the shockwave timer
  a.label('fx');
  a.ldAAbs(FX_TIMER);
  a.alu('CP', 0);
  a.jr('done', 'z');
  a.dec('A');
  a.ldAbsA(FX_TIMER);

  a.label('done');
  a.jp('main');

  // Subroutine: put the ship in the middle
  a.label('center');
  a.ldReg('A', 128);
  a.ldAbsA(PLAYER_X);
  a.ldAbsA(PLAYER_Y);
  a.ret();

  return a.finish(DEMO_ROM_SIZE);
}
