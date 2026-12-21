/**
 * PolyCore – MOS 6502 CPU (official instruction set, 151 opcodes).
 *
 * Used by the NES core with `decimalMode: false` (Ricoh 2A03 has no BCD).
 * The unofficial/illegal opcodes are treated as 2-cycle NOPs for now.
 * Cycle counts include page-crossing and branch penalties.
 */
import { CpuBase } from '../../core/CpuBase.js';

export const FLAG = {
  C: 0x01,
  Z: 0x02,
  I: 0x04,
  D: 0x08,
  B: 0x10,
  U: 0x20,
  V: 0x40,
  N: 0x80,
};

// [opcode, base cycles, pageCrossPenalty?] per addressing mode.
const DEFINITIONS = {
  ADC: { imm: [0x69, 2], zp: [0x65, 3], zpx: [0x75, 4], abs: [0x6d, 4], absx: [0x7d, 4, true], absy: [0x79, 4, true], indx: [0x61, 6], indy: [0x71, 5, true] },
  AND: { imm: [0x29, 2], zp: [0x25, 3], zpx: [0x35, 4], abs: [0x2d, 4], absx: [0x3d, 4, true], absy: [0x39, 4, true], indx: [0x21, 6], indy: [0x31, 5, true] },
  ASL: { acc: [0x0a, 2], zp: [0x06, 5], zpx: [0x16, 6], abs: [0x0e, 6], absx: [0x1e, 7] },
  BCC: { rel: [0x90, 2] },
  BCS: { rel: [0xb0, 2] },
  BEQ: { rel: [0xf0, 2] },
  BIT: { zp: [0x24, 3], abs: [0x2c, 4] },
  BMI: { rel: [0x30, 2] },
  BNE: { rel: [0xd0, 2] },
  BPL: { rel: [0x10, 2] },
  BRK: { imp: [0x00, 7] },
  BVC: { rel: [0x50, 2] },
  BVS: { rel: [0x70, 2] },
  CLC: { imp: [0x18, 2] },
  CLD: { imp: [0xd8, 2] },
  CLI: { imp: [0x58, 2] },
  CLV: { imp: [0xb8, 2] },
  CMP: { imm: [0xc9, 2], zp: [0xc5, 3], zpx: [0xd5, 4], abs: [0xcd, 4], absx: [0xdd, 4, true], absy: [0xd9, 4, true], indx: [0xc1, 6], indy: [0xd1, 5, true] },
  CPX: { imm: [0xe0, 2], zp: [0xe4, 3], abs: [0xec, 4] },
  CPY: { imm: [0xc0, 2], zp: [0xc4, 3], abs: [0xcc, 4] },
  DEC: { zp: [0xc6, 5], zpx: [0xd6, 6], abs: [0xce, 6], absx: [0xde, 7] },
  DEX: { imp: [0xca, 2] },
  DEY: { imp: [0x88, 2] },
  EOR: { imm: [0x49, 2], zp: [0x45, 3], zpx: [0x55, 4], abs: [0x4d, 4], absx: [0x5d, 4, true], absy: [0x59, 4, true], indx: [0x41, 6], indy: [0x51, 5, true] },
  INC: { zp: [0xe6, 5], zpx: [0xf6, 6], abs: [0xee, 6], absx: [0xfe, 7] },
  INX: { imp: [0xe8, 2] },
  INY: { imp: [0xc8, 2] },
  JMP: { abs: [0x4c, 3], ind: [0x6c, 5] },
  JSR: { abs: [0x20, 6] },
  LDA: { imm: [0xa9, 2], zp: [0xa5, 3], zpx: [0xb5, 4], abs: [0xad, 4], absx: [0xbd, 4, true], absy: [0xb9, 4, true], indx: [0xa1, 6], indy: [0xb1, 5, true] },
  LDX: { imm: [0xa2, 2], zp: [0xa6, 3], zpy: [0xb6, 4], abs: [0xae, 4], absy: [0xbe, 4, true] },
  LDY: { imm: [0xa0, 2], zp: [0xa4, 3], zpx: [0xb4, 4], abs: [0xac, 4], absx: [0xbc, 4, true] },
  LSR: { acc: [0x4a, 2], zp: [0x46, 5], zpx: [0x56, 6], abs: [0x4e, 6], absx: [0x5e, 7] },
  NOP: { imp: [0xea, 2] },
  ORA: { imm: [0x09, 2], zp: [0x05, 3], zpx: [0x15, 4], abs: [0x0d, 4], absx: [0x1d, 4, true], absy: [0x19, 4, true], indx: [0x01, 6], indy: [0x11, 5, true] },
  PHA: { imp: [0x48, 3] },
  PHP: { imp: [0x08, 3] },
  PLA: { imp: [0x68, 4] },
  PLP: { imp: [0x28, 4] },
  ROL: { acc: [0x2a, 2], zp: [0x26, 5], zpx: [0x36, 6], abs: [0x2e, 6], absx: [0x3e, 7] },
  ROR: { acc: [0x6a, 2], zp: [0x66, 5], zpx: [0x76, 6], abs: [0x6e, 6], absx: [0x7e, 7] },
  RTI: { imp: [0x40, 6] },
  RTS: { imp: [0x60, 6] },
  SBC: { imm: [0xe9, 2], zp: [0xe5, 3], zpx: [0xf5, 4], abs: [0xed, 4], absx: [0xfd, 4, true], absy: [0xf9, 4, true], indx: [0xe1, 6], indy: [0xf1, 5, true] },
  SEC: { imp: [0x38, 2] },
  SED: { imp: [0xf8, 2] },
  SEI: { imp: [0x78, 2] },
  STA: { zp: [0x85, 3], zpx: [0x95, 4], abs: [0x8d, 4], absx: [0x9d, 5], absy: [0x99, 5], indx: [0x81, 6], indy: [0x91, 6] },
  STX: { zp: [0x86, 3], zpy: [0x96, 4], abs: [0x8e, 4] },
  STY: { zp: [0x84, 3], zpx: [0x94, 4], abs: [0x8c, 4] },
  TAX: { imp: [0xaa, 2] },
  TAY: { imp: [0xa8, 2] },
  TSX: { imp: [0xba, 2] },
  TXA: { imp: [0x8a, 2] },
  TXS: { imp: [0x9a, 2] },
  TYA: { imp: [0x98, 2] },
};

/** Decode table built from DEFINITIONS. Unused entries are 2-cycle NOPs. */
export const OPCODES = Array.from({ length: 256 }, (_, opcode) => ({
  opcode,
  name: 'NOP',
  mode: 'imp',
  cycles: 2,
  pageCross: false,
  official: false,
}));

for (const [name, modes] of Object.entries(DEFINITIONS)) {
  for (const [mode, spec] of Object.entries(modes)) {
    const [opcode, cycles, pageCross = false] = spec;
    if (OPCODES[opcode].official) {
      throw new Error(`Duplicate 6502 opcode 0x${opcode.toString(16)}`);
    }
    OPCODES[opcode] = { opcode, name, mode, cycles, pageCross, official: true };
  }
}

/** Illegal JAM/KIL opcodes: the CPU freezes until reset (PC stays on the opcode). */
export const JAM_OPCODES = Object.freeze([0x02, 0x12, 0x22, 0x32, 0x42, 0x52, 0x62, 0x72, 0x92, 0xb2, 0xd2, 0xf2]);
for (const opcode of JAM_OPCODES) {
  OPCODES[opcode] = { opcode, name: 'JAM', mode: 'imp', cycles: 0, pageCross: false, official: false };
}

export const OFFICIAL_OPCODE_COUNT = OPCODES.filter((op) => op.official).length;

const READ_OPS = new Set(['LDA', 'LDX', 'LDY', 'EOR', 'AND', 'ORA', 'ADC', 'SBC', 'CMP', 'CPX', 'CPY', 'BIT']);
const WRITE_OPS = new Set(['STA', 'STX', 'STY']);
const RMW_OPS = new Set(['ASL', 'LSR', 'ROL', 'ROR', 'INC', 'DEC']);

export class Cpu6502 extends CpuBase {
  /**
   * @param {import('../../core/MemoryBus.js').MemoryBus|null} bus
   * @param {{decimalMode?: boolean}} [options] decimalMode: true for MOS 6502, false for NES 2A03
   */
  constructor(bus = null, options = {}) {
    super(bus, { name: '6502' });
    this.decimalMode = options.decimalMode ?? false;
    this.a = 0;
    this.x = 0;
    this.y = 0;
    this.sp = 0xfd;
    this.pc = 0;
    this.p = FLAG.I | FLAG.U;
    this.nmiPending = false;
    this.irqLine = false;
    this.lastOpcode = 0;
    this.halted = false;
    this.haltReason = null;
    /** True for the step() call that executed a BRK opcode; CPU keeps running. */
    this.brkHit = false;
    this.brkAddress = 0;
  }

  /** Trigger a non-maskable interrupt (edge). */
  nmi() {
    this.nmiPending = true;
  }

  /** Set the level-sensitive IRQ line. */
  setIrq(asserted) {
    this.irqLine = !!asserted;
  }

  irq() {
    this.irqLine = true;
  }

  clearIrq() {
    this.irqLine = false;
  }

  reset() {
    this.a = 0;
    this.x = 0;
    this.y = 0;
    this.sp = 0xfd;
    this.p = FLAG.I | FLAG.U;
    this.nmiPending = false;
    this.irqLine = false;
    this.lastOpcode = 0;
    this.halted = false;
    this.haltReason = null;
    this.brkHit = false;
    this.brkAddress = 0;
    this.cycles = 0;
    this.instructions = 0;
    this.pc = this.read16(0xfffc);
  }

  getFlag(mask) {
    return (this.p & mask) !== 0;
  }

  setFlag(mask, condition) {
    if (condition) this.p |= mask;
    else this.p &= ~mask;
    this.p = (this.p | FLAG.U) & ~FLAG.B;
  }

  setZN(value) {
    value &= 0xff;
    this.p = (this.p & ~(FLAG.Z | FLAG.N)) | (value === 0 ? FLAG.Z : 0) | (value & FLAG.N);
  }

  push8(value) {
    this.write8(0x0100 | this.sp, value & 0xff);
    this.sp = (this.sp - 1) & 0xff;
  }

  pop8() {
    this.sp = (this.sp + 1) & 0xff;
    return this.read8(0x0100 | this.sp);
  }

  push16(value) {
    this.push8((value >> 8) & 0xff);
    this.push8(value & 0xff);
  }

  pop16() {
    const low = this.pop8();
    const high = this.pop8();
    return low | (high << 8);
  }

  fetch8() {
    const value = this.read8(this.pc);
    this.pc = (this.pc + 1) & 0xffff;
    return value;
  }

  fetch16() {
    const low = this.fetch8();
    const high = this.fetch8();
    return low | (high << 8);
  }

  /** Common interrupt entry sequence. Returns 7 (cycles). */
  interrupt(vector, isBrk) {
    this.push16(this.pc);
    const status = (this.p & ~FLAG.B) | FLAG.U | (isBrk ? FLAG.B : 0);
    this.push8(status);
    this.p = (this.p | FLAG.I | FLAG.U) & ~FLAG.B;
    this.pc = this.read16(vector);
    return 7;
  }

  endInstruction(cycles) {
    this.cycles += cycles;
    this.instructions++;
    return cycles;
  }

  /** Execute one instruction and return the cycles it took. */
  step() {
    this.brkHit = false;
    if (this.halted) return 0;
    if (this.nmiPending) {
      this.nmiPending = false;
      return this.endInstruction(this.interrupt(0xfffa, false));
    }
    if (this.irqLine && !this.getFlag(FLAG.I)) {
      return this.endInstruction(this.interrupt(0xfffe, false));
    }

    const instructionAddress = this.pc & 0xffff;
    const opcode = this.fetch8();
    this.lastOpcode = opcode;
    const op = OPCODES[opcode];
    const name = op.name;
    if (name === 'JAM') {
      // Illegal JAM/KIL opcodes freeze the CPU; keep PC on the opcode.
      this.pc = instructionAddress;
      this.halted = true;
      this.haltReason = 'halt';
      return 0;
    }
    let cycles = op.cycles;
    let addr = 0;
    let operand = 0;
    let pageCrossed = false;

    switch (op.mode) {
      case 'imp':
      case 'acc':
        break;
      case 'imm':
        operand = this.fetch8();
        break;
      case 'zp':
        addr = this.fetch8();
        break;
      case 'zpx':
        addr = (this.fetch8() + this.x) & 0xff;
        break;
      case 'zpy':
        addr = (this.fetch8() + this.y) & 0xff;
        break;
      case 'abs':
        addr = this.fetch16();
        break;
      case 'absx': {
        const base = this.fetch16();
        addr = (base + this.x) & 0xffff;
        pageCrossed = (base & 0xff00) !== (addr & 0xff00);
        break;
      }
      case 'absy': {
        const base = this.fetch16();
        addr = (base + this.y) & 0xffff;
        pageCrossed = (base & 0xff00) !== (addr & 0xff00);
        break;
      }
      case 'indx': {
        const ptr = (this.fetch8() + this.x) & 0xff;
        addr = this.read8(ptr) | (this.read8((ptr + 1) & 0xff) << 8);
        break;
      }
      case 'indy': {
        const ptr = this.fetch8();
        const base = this.read8(ptr) | (this.read8((ptr + 1) & 0xff) << 8);
        addr = (base + this.y) & 0xffff;
        pageCrossed = (base & 0xff00) !== (addr & 0xff00);
        break;
      }
      case 'rel':
        operand = this.fetch8();
        break;
      case 'ind': {
        // 6502 JMP ($xxFF) page-wrap bug.
        const ptr = this.fetch16();
        const low = this.read8(ptr);
        const high = this.read8((ptr & 0xff00) | ((ptr + 1) & 0xff));
        addr = low | (high << 8);
        break;
      }
      default:
        throw new Error(`Unknown addressing mode '${op.mode}'`);
    }

    if (pageCrossed && op.pageCross) cycles += 1;

    // --- Memory-address instructions ---
    if (READ_OPS.has(name)) {
      if (op.mode !== 'imm') operand = this.read8(addr);
      this.executeReadOp(name, operand);
    } else if (WRITE_OPS.has(name)) {
      const value = name === 'STA' ? this.a : name === 'STX' ? this.x : this.y;
      this.write8(addr, value);
    } else if (RMW_OPS.has(name)) {
      if (op.mode === 'acc') {
        const result = this.modify(name, this.a);
        this.a = result;
      } else {
        const value = this.read8(addr);
        const result = this.modify(name, value);
        this.write8(addr, result);
      }
    } else if (name === 'JMP') {
      this.pc = addr;
    } else if (name === 'JSR') {
      this.push16((this.pc - 1) & 0xffff);
      this.pc = addr;
    } else if (name === 'BRK') {
      this.pc = (this.pc + 1) & 0xffff; // skip padding byte
      cycles = this.interrupt(0xfffe, true);
      this.brkHit = true;
      this.brkAddress = instructionAddress;
    } else {
      cycles = this.executeImplied(op, operand, cycles);
    }

    return this.endInstruction(cycles);
  }

  executeReadOp(name, operand) {
    switch (name) {
      case 'LDA':
        this.a = operand;
        this.setZN(this.a);
        break;
      case 'LDX':
        this.x = operand;
        this.setZN(this.x);
        break;
      case 'LDY':
        this.y = operand;
        this.setZN(this.y);
        break;
      case 'ORA':
        this.a = (this.a | operand) & 0xff;
        this.setZN(this.a);
        break;
      case 'AND':
        this.a = (this.a & operand) & 0xff;
        this.setZN(this.a);
        break;
      case 'EOR':
        this.a = (this.a ^ operand) & 0xff;
        this.setZN(this.a);
        break;
      case 'ADC':
        this.adc(operand);
        break;
      case 'SBC':
        this.sbc(operand);
        break;
      case 'CMP':
        this.compare(this.a, operand);
        break;
      case 'CPX':
        this.compare(this.x, operand);
        break;
      case 'CPY':
        this.compare(this.y, operand);
        break;
      case 'BIT': {
        this.setFlag(FLAG.Z, (this.a & operand) === 0);
        this.setFlag(FLAG.V, (operand & FLAG.V) !== 0);
        this.setFlag(FLAG.N, (operand & FLAG.N) !== 0);
        break;
      }
      default:
        throw new Error(`Unhandled read op ${name}`);
    }
  }

  compare(register, operand) {
    this.setFlag(FLAG.C, register >= operand);
    this.setZN((register - operand) & 0xff);
  }

  modify(name, value) {
    value &= 0xff;
    switch (name) {
      case 'ASL': {
        this.setFlag(FLAG.C, (value & 0x80) !== 0);
        const result = (value << 1) & 0xff;
        this.setZN(result);
        return result;
      }
      case 'LSR': {
        this.setFlag(FLAG.C, (value & 0x01) !== 0);
        const result = value >> 1;
        this.setZN(result);
        return result;
      }
      case 'ROL': {
        const carryIn = this.getFlag(FLAG.C) ? 1 : 0;
        this.setFlag(FLAG.C, (value & 0x80) !== 0);
        const result = ((value << 1) | carryIn) & 0xff;
        this.setZN(result);
        return result;
      }
      case 'ROR': {
        const carryIn = this.getFlag(FLAG.C) ? 0x80 : 0x00;
        this.setFlag(FLAG.C, (value & 0x01) !== 0);
        const result = (value >> 1) | carryIn;
        this.setZN(result);
        return result;
      }
      case 'INC': {
        const result = (value + 1) & 0xff;
        this.setZN(result);
        return result;
      }
      case 'DEC': {
        const result = (value - 1) & 0xff;
        this.setZN(result);
        return result;
      }
      default:
        throw new Error(`Unhandled modify op ${name}`);
    }
  }

  adc(operand) {
    if (this.decimalMode) {
      this.adcDecimal(operand);
      return;
    }
    const a = this.a;
    const carry = this.getFlag(FLAG.C) ? 1 : 0;
    const sum = a + operand + carry;
    const result = sum & 0xff;
    this.setFlag(FLAG.C, sum > 0xff);
    this.setFlag(FLAG.V, (~(a ^ operand) & (a ^ result) & 0x80) !== 0);
    this.a = result;
    this.setZN(result);
  }

  sbc(operand) {
    if (this.decimalMode) {
      this.sbcDecimal(operand);
      return;
    }
    this.adc(operand ^ 0xff);
  }

  adcDecimal(operand) {
    const a = this.a;
    const b = operand;
    const carry = this.getFlag(FLAG.C) ? 1 : 0;
    const binary = a + b + carry;
    const binaryResult = binary & 0xff;
    this.setFlag(FLAG.Z, binaryResult === 0);
    this.setFlag(FLAG.V, (~(a ^ b) & (a ^ binaryResult) & 0x80) !== 0);
    this.setFlag(FLAG.N, (binaryResult & 0x80) !== 0);

    let low = (a & 0x0f) + (b & 0x0f) + carry;
    if (low >= 0x0a) low = ((low + 0x06) & 0x0f) + 0x10;
    let sum = (a & 0xf0) + (b & 0xf0) + low;
    if (sum >= 0xa0) sum += 0x60;
    this.setFlag(FLAG.C, sum >= 0x100);
    this.a = sum & 0xff;
  }

  sbcDecimal(operand) {
    const a = this.a;
    const b = operand;
    const carry = this.getFlag(FLAG.C) ? 1 : 0;
    const binary = a - b - (1 - carry);
    const binaryResult = binary & 0xff;
    this.setFlag(FLAG.Z, binaryResult === 0);
    this.setFlag(FLAG.V, ((a ^ b) & (a ^ binaryResult) & 0x80) !== 0);
    this.setFlag(FLAG.N, (binaryResult & 0x80) !== 0);

    let low = (a & 0x0f) - (b & 0x0f) + carry - 1;
    if (low < 0) low = ((low - 0x06) & 0x0f) - 0x10;
    let diff = (a & 0xf0) - (b & 0xf0) + low;
    if (diff < 0) diff -= 0x60;
    this.setFlag(FLAG.C, diff >= 0);
    this.a = diff & 0xff;
  }

  executeImplied(op, operand, cycles) {
    switch (op.name) {
      case 'TAX':
        this.x = this.a;
        this.setZN(this.x);
        break;
      case 'TXA':
        this.a = this.x;
        this.setZN(this.a);
        break;
      case 'TAY':
        this.y = this.a;
        this.setZN(this.y);
        break;
      case 'TYA':
        this.a = this.y;
        this.setZN(this.a);
        break;
      case 'TSX':
        this.x = this.sp;
        this.setZN(this.x);
        break;
      case 'TXS':
        this.sp = this.x;
        break;
      case 'INX':
        this.x = (this.x + 1) & 0xff;
        this.setZN(this.x);
        break;
      case 'DEX':
        this.x = (this.x - 1) & 0xff;
        this.setZN(this.x);
        break;
      case 'INY':
        this.y = (this.y + 1) & 0xff;
        this.setZN(this.y);
        break;
      case 'DEY':
        this.y = (this.y - 1) & 0xff;
        this.setZN(this.y);
        break;
      case 'CLC':
        this.setFlag(FLAG.C, false);
        break;
      case 'SEC':
        this.setFlag(FLAG.C, true);
        break;
      case 'CLI':
        this.setFlag(FLAG.I, false);
        break;
      case 'SEI':
        this.setFlag(FLAG.I, true);
        break;
      case 'CLV':
        this.setFlag(FLAG.V, false);
        break;
      case 'CLD':
        this.setFlag(FLAG.D, false);
        break;
      case 'SED':
        this.setFlag(FLAG.D, true);
        break;
      case 'PHA':
        this.push8(this.a);
        break;
      case 'PHP':
        this.push8((this.p | FLAG.B | FLAG.U) & 0xff);
        break;
      case 'PLA':
        this.a = this.pop8();
        this.setZN(this.a);
        break;
      case 'PLP':
        this.p = (this.pop8() & ~FLAG.B) | FLAG.U;
        break;
      case 'RTI':
        this.p = (this.pop8() & ~FLAG.B) | FLAG.U;
        this.pc = this.pop16();
        break;
      case 'RTS':
        this.pc = (this.pop16() + 1) & 0xffff;
        break;
      case 'NOP':
        break;
      case 'BPL':
      case 'BMI':
      case 'BVC':
      case 'BVS':
      case 'BCC':
      case 'BCS':
      case 'BNE':
      case 'BEQ': {
        const conditions = {
          BPL: !this.getFlag(FLAG.N),
          BMI: this.getFlag(FLAG.N),
          BVC: !this.getFlag(FLAG.V),
          BVS: this.getFlag(FLAG.V),
          BCC: !this.getFlag(FLAG.C),
          BCS: this.getFlag(FLAG.C),
          BNE: !this.getFlag(FLAG.Z),
          BEQ: this.getFlag(FLAG.Z),
        };
        if (conditions[op.name]) {
          const target = (this.pc + CpuBase.signExtend8(operand)) & 0xffff;
          cycles += 1;
          if ((this.pc & 0xff00) !== (target & 0xff00)) cycles += 1;
          this.pc = target;
        }
        break;
      }
      default:
        throw new Error(`Unhandled implied op ${op.name}`);
    }
    return cycles;
  }

  saveState() {
    return {
      ...super.saveState(),
      a: this.a,
      x: this.x,
      y: this.y,
      sp: this.sp,
      pc: this.pc,
      p: this.p,
      nmiPending: this.nmiPending,
      irqLine: this.irqLine,
      lastOpcode: this.lastOpcode,
      haltReason: this.haltReason,
      decimalMode: this.decimalMode,
    };
  }

  loadState(state) {
    super.loadState(state);
    this.a = state.a;
    this.x = state.x;
    this.y = state.y;
    this.sp = state.sp;
    this.pc = state.pc;
    this.p = state.p;
    this.nmiPending = state.nmiPending ?? false;
    this.irqLine = state.irqLine ?? false;
    this.lastOpcode = state.lastOpcode ?? 0;
    this.haltReason = state.haltReason === 'halt' || state.haltReason === 'brk' ? state.haltReason : (this.halted ? 'halt' : null);
    this.brkHit = false;
    this.brkAddress = 0;
    if (typeof state.decimalMode === 'boolean') this.decimalMode = state.decimalMode;
  }
}
