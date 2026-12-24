/**
 * PolyCore – MOS 6502 / Ricoh 2A03 CPU.
 *
 * Official instruction set: all 151 opcodes with page-cross and branch
 * cycle penalties. Unofficial opcodes:
 * - Stable illegal opcodes are implemented as documented on NESdev:
 *   LAX, SAX, SLO, RLA, SRE, RRA, DCP, ISC, ANC, ALR, ARR, SBX, LAS, SBC $EB.
 * - Assumption/model boundaries for unstable opcodes (Round 38):
 *   LXA ($AB) is modelled as A = X = imm (written as ORA #$FF -> & imm).
 *   There is no settled 2A03 hardware measurement: MesenCE implements $AB as
 *   ATX (A = X = imm), MAME's rp2a03 maps it to lxa_imm (also A = X = imm),
 *   and NESdev hardware tests report unstable/magic behaviour. This is a
 *   documented model assumption, not a proven silicon constant.
 *   ANE ($8B) is modelled as A = (A | ANE_MAGIC) & X & imm with
 *   ANE_MAGIC = $EE (the emulator convention used by MesenCE and some 6502
 *   results tables). No source establishes $EE as the 2A03 magic value:
 *   Visual6502 reports chip-dependent magic values, a NESdev hardware test
 *   reported $FF on a Famicom, and MAME's rp2a03 uses an effective magic of
 *   $00. The constant is an explicit assumption, not a hardware guarantee.
 *   SHA/SHX/SHY/TAS implement the canonical (base high byte + 1) mask
 *   and page-crossing destination-high substitution (MAME/MesenCE, no DMA);
 *   ARR has deterministic 2A03 flags and SBC $EB duplicates $E9 (no decimal
 *   mode). No DMA-dependent Shx/Tas masking is modelled.
 * - JAM/KIL opcodes halt the CPU until reset.
 * - Reset runs the 7-cycle /RESET sequence: two dummy PC reads, three dummy
 *   stack reads with SP decrement (no writes), then $FFFC/$FFFD. The first
 *   opcode starts at absolute cycle 7. `cycles` remains the instruction tick
 *   counter used by the debugger/frontend; `cycleBase` holds the 7 reset
 *   cycles for bus timestamps and APU/PPU alignment.
 * - The remaining unofficial opcodes are multi-byte NOPs with correct lengths
 *   and cycle counts.
 *
 * Used by the NES core with `decimalMode: false` (the 2A03 has no BCD mode).
 */
import { CpuBase } from '../../core/CpuBase.js';
import { packNesBusTrace, unpackNesBusTrace } from './SaveState.js';

export const CPU_RESET_CYCLES = 7;
/** Documented emulator assumption for ANE/XAA ($8B); not a proven 2A03 value. */
export const ANE_MAGIC = 0xee;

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

// Unofficial opcodes. All entries default to a 2-cycle implied NOP, so only
// the non-NOP variants of NOP and the real illegal instructions are listed.
const UNOFFICIAL_DEFINITIONS = {
  NOP: {
    imm: [0x80, 2],
    zp: [0x04, 3],
    zpx: [0x14, 4],
    abs: [0x0c, 4],
    absx: [0x1c, 4, true],
  },
  NOPX: {
    imm: [0x82, 2],
    zp: [0x44, 3],
    zpx: [0x34, 4],
    absx: [0x3c, 4, true],
  },
  NOPY: {
    imm: [0x89, 2],
    zp: [0x64, 3],
    zpx: [0x54, 4],
    absx: [0x5c, 4, true],
  },
  NOPZ: {
    imm: [0xc2, 2],
    zpx: [0x74, 4],
    absx: [0x7c, 4, true],
  },
  NOPW: {
    imm: [0xe2, 2],
    zpx: [0xd4, 4],
    absx: [0xdc, 4, true],
  },
  NOPV: {
    zpx: [0xf4, 4],
    absx: [0xfc, 4, true],
  },
  SLO: {
    indx: [0x03, 8],
    zp: [0x07, 5],
    abs: [0x0f, 6],
    indy: [0x13, 8],
    zpx: [0x17, 6],
    absy: [0x1b, 7],
    absx: [0x1f, 7],
  },
  RLA: {
    indx: [0x23, 8],
    zp: [0x27, 5],
    abs: [0x2f, 6],
    indy: [0x33, 8],
    zpx: [0x37, 6],
    absy: [0x3b, 7],
    absx: [0x3f, 7],
  },
  SRE: {
    indx: [0x43, 8],
    zp: [0x47, 5],
    abs: [0x4f, 6],
    indy: [0x53, 8],
    zpx: [0x57, 6],
    absy: [0x5b, 7],
    absx: [0x5f, 7],
  },
  RRA: {
    indx: [0x63, 8],
    zp: [0x67, 5],
    abs: [0x6f, 6],
    indy: [0x73, 8],
    zpx: [0x77, 6],
    absy: [0x7b, 7],
    absx: [0x7f, 7],
  },
  SAX: { indx: [0x83, 6], zp: [0x87, 3], abs: [0x8f, 4], zpy: [0x97, 4] },
  LAX: {
    indx: [0xa3, 6],
    zp: [0xa7, 3],
    abs: [0xaf, 4],
    indy: [0xb3, 5, true],
    zpy: [0xb7, 4],
    absy: [0xbf, 4, true],
  },
  DCP: {
    indx: [0xc3, 8],
    zp: [0xc7, 5],
    abs: [0xcf, 6],
    indy: [0xd3, 8],
    zpx: [0xd7, 6],
    absy: [0xdb, 7],
    absx: [0xdf, 7],
  },
  ISC: {
    indx: [0xe3, 8],
    zp: [0xe7, 5],
    abs: [0xef, 6],
    indy: [0xf3, 8],
    zpx: [0xf7, 6],
    absy: [0xfb, 7],
    absx: [0xff, 7],
  },
  ANC: { imm: [0x0b, 2] },
  ANC2: { imm: [0x2b, 2] },
  ALR: { imm: [0x4b, 2] },
  ARR: { imm: [0x6b, 2] },
  SBX: { imm: [0xcb, 2] },
  SBC: { imm: [0xeb, 2] },
  LAS: { absy: [0xbb, 4, true] },
  SHA: { indy: [0x93, 6], absy: [0x9f, 5] },
  SHX: { absy: [0x9e, 5] },
  SHY: { absx: [0x9c, 5] },
  TAS: { absy: [0x9b, 5] },
  ANE: { imm: [0x8b, 2] },
  LAX2: { imm: [0xab, 2] },
  JAM: {
    imp: [0x02, 2],
  },
  JAM2: { imp: [0x12, 2] },
  JAM3: { imp: [0x22, 2] },
  JAM4: { imp: [0x32, 2] },
  JAM5: { imp: [0x42, 2] },
  JAM6: { imp: [0x52, 2] },
  JAM7: { imp: [0x62, 2] },
  JAM8: { imp: [0x72, 2] },
  JAM9: { imp: [0x92, 2] },
  JAMA: { imp: [0xb2, 2] },
  JAMB: { imp: [0xd2, 2] },
  JAMC: { imp: [0xf2, 2] },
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

const assignedOpcodes = new Set();
for (const [name, modes] of Object.entries(DEFINITIONS)) {
  for (const [mode, spec] of Object.entries(modes)) {
    const [opcode, cycles, pageCross = false] = spec;
    if (assignedOpcodes.has(opcode)) {
      throw new Error(`Duplicate 6502 opcode 0x${opcode.toString(16)}`);
    }
    assignedOpcodes.add(opcode);
    OPCODES[opcode] = { opcode, name, mode, cycles, pageCross, official: true };
  }
}

// Canonical names for the unofficial entries (the table above uses unique
// internal names for the NOP/JAM families to detect accidental duplicates).
const UNOFFICIAL_ALIASES = {
  NOPX: 'NOP',
  NOPY: 'NOP',
  NOPZ: 'NOP',
  NOPW: 'NOP',
  NOPV: 'NOP',
  LAX2: 'LAX',
  ANC2: 'ANC',
  JAM: 'JAM',
  JAM2: 'JAM',
  JAM3: 'JAM',
  JAM4: 'JAM',
  JAM5: 'JAM',
  JAM6: 'JAM',
  JAM7: 'JAM',
  JAM8: 'JAM',
  JAM9: 'JAM',
  JAMA: 'JAM',
  JAMB: 'JAM',
  JAMC: 'JAM',
};

for (const [internalName, modes] of Object.entries(UNOFFICIAL_DEFINITIONS)) {
  for (const [mode, spec] of Object.entries(modes)) {
    const [opcode, cycles, pageCross = false] = spec;
    if (assignedOpcodes.has(opcode)) {
      throw new Error(`Duplicate 6502 opcode 0x${opcode.toString(16)}`);
    }
    assignedOpcodes.add(opcode);
    OPCODES[opcode] = {
      opcode,
      name: UNOFFICIAL_ALIASES[internalName] ?? internalName,
      mode,
      cycles,
      pageCross,
      official: false,
    };
  }
}

export const OFFICIAL_OPCODE_COUNT = OPCODES.filter((op) => op.official).length;
export const UNOFFICIAL_OPCODE_COUNT = OPCODES.filter((op) => !op.official).length;

export const UNOFFICIAL_OPCODE_NAMES = Object.freeze([
  ...new Set(OPCODES.filter((op) => !op.official).map((op) => op.name)),
]);

const READ_OPS = new Set([
  'LDA',
  'LDX',
  'LDY',
  'EOR',
  'AND',
  'ORA',
  'ADC',
  'SBC',
  'CMP',
  'CPX',
  'CPY',
  'BIT',
  'LAX',
  'ANC',
  'ALR',
  'ARR',
  'SBX',
  'LAS',
  'ANE',
]);
const WRITE_OPS = new Set(['STA', 'STX', 'STY', 'SAX']);
const RMW_OPS = new Set(['ASL', 'LSR', 'ROL', 'ROR', 'INC', 'DEC']);
// Read-modify-write instructions that combine a modification with a read op.
const COMBINED_RMW = {
  SLO: { modify: 'ASL', read: 'ORA' },
  RLA: { modify: 'ROL', read: 'AND' },
  SRE: { modify: 'LSR', read: 'EOR' },
  RRA: { modify: 'ROR', read: 'ADC' },
  DCP: { modify: 'DEC', read: 'CMP' },
  ISC: { modify: 'INC', read: 'SBC' },
};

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
    /** CLI/SEI/PLP delay the next IRQ poll by one instruction (6502 quirk). */
    this.irqPollDelayed = false;
    this.lastOpcode = 0;
    this.halted = false;
    this.haltReason = null;
    /** True for the step() call that executed a BRK opcode; CPU keeps running. */
    this.brkHit = false;
    this.brkAddress = 0;
    /** Absolute CPU cycle of the write currently on the bus (used by APU writes). */
    this.currentWriteCycle = null;
    /** Absolute CPU cycle of the data read currently on the bus (DMC $2007 conflicts). */
    this.currentReadCycle = null;
    /** Absolute CPU cycle of the most recent CPU write cycle. */
    this.lastWriteCycle = null;
    /** Rolling per-cycle CPU bus types: 1 = write (PUT), 0 = read (GET). */
    this.busTraceRing = new Uint8Array(4096);
    this.busTraceStartCycle = 0;
    this.busTraceEndCycle = 0;
    /** Absolute-cycle offset consumed by the 7-cycle reset sequence. */
    this.cycleBase = 0;
    /** Address/cycle trace of the most recent reset sequence (debug/tests). */
    this.lastResetBusTrace = [];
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
    const previousPc = this.pc & 0xffff;
    this.a = 0;
    this.x = 0;
    this.y = 0;
    this.sp = 0xfd;
    this.p = FLAG.I | FLAG.U;
    this.nmiPending = false;
    this.irqLine = false;
    this.irqPollDelayed = false;
    this.lastOpcode = 0;
    this.halted = false;
    this.haltReason = null;
    this.brkHit = false;
    this.brkAddress = 0;
    this.currentWriteCycle = null;
    this.currentReadCycle = null;
    this.lastWriteCycle = null;
    this.busTraceRing.fill(0);
    this.cycles = 0;
    this.cycleBase = 0;
    this.instructions = 0;
    // 7-cycle /RESET sequence (NESdev CPU interrupts, MAME om6502):
    // cycles 0-1: two dummy reads at the old PC (PC not incremented)
    // cycles 2-4: three dummy stack reads with SP decrement, no writes
    // cycles 5-6: PCL/PCH from $FFFC/$FFFD, I set during the sequence.
    const trace = [];
    const resetRead = (cycle, address) => {
      const addr = address & 0xffff;
      trace.push({ cycle, address: addr });
      return this.read8(addr);
    };
    resetRead(0, previousPc);
    resetRead(1, previousPc);
    this.sp = 0x00;
    for (let cycle = 2; cycle <= 4; cycle++) {
      resetRead(cycle, 0x0100 | this.sp);
      this.sp = (this.sp - 1) & 0xff;
    }
    this.p = FLAG.I | FLAG.U;
    const low = resetRead(5, 0xfffc);
    const high = resetRead(6, 0xfffd);
    this.pc = low | (high << 8);
    // `cycles` stays zero-based for the debugger/frontend tick counter (the
    // documented core interface zeroes ticks on reset); `cycleBase` carries
    // the 7 reset cycles into every absolute bus timestamp and instruction
    // boundary. The first opcode therefore starts at absolute cycle 7.
    this.cycles = 0;
    this.cycleBase = CPU_RESET_CYCLES;
    this.lastResetBusTrace = trace;
    this.busTraceStartCycle = this.cycleBase + this.cycles;
    this.busTraceEndCycle = this.cycleBase + this.cycles;
  }

  /** Absolute CPU timeline in cycles, including the 7-cycle reset. */
  get absoluteCycles() {
    return this.cycleBase + this.cycles;
  }

  /**
   * Record the read/write type of each CPU cycle of an instruction.
   * `pattern` has one character per cycle: 'R' (read/GET) or 'W' (write/PUT).
   */
  recordBusTrace(pattern, startCycle) {
    const count = pattern.length;
    if (count === 0) return;
    for (let i = 0; i < count; i++) {
      this.busTraceRing[(startCycle + i) & 0x0fff] = pattern.charCodeAt(i) === 0x57 ? 1 : 0;
    }
    this.busTraceEndCycle = startCycle + count;
    this.busTraceStartCycle = Math.max(this.busTraceStartCycle, this.busTraceEndCycle - 4096);
  }

  /** Record a precomputed per-cycle bus trace (0 = read, 1 = write). */
  recordBusTraceBits(trace, startCycle) {
    const count = trace.length;
    if (count === 0) return;
    let index = startCycle & 0x0fff;
    for (let i = 0; i < count; i++) {
      this.busTraceRing[index] = trace[i];
      index = (index + 1) & 0x0fff;
    }
    this.busTraceEndCycle = startCycle + count;
    this.busTraceStartCycle = Math.max(this.busTraceStartCycle, this.busTraceEndCycle - 4096);
  }

  /**
   * Actual CPU bus type for a recent absolute CPU cycle: 'read', 'write' or
   * undefined when the cycle is outside the recorded history.
   */
  busCycleAt(cycle) {
    const index = Math.floor(cycle);
    if (!Number.isFinite(index) || index < this.busTraceStartCycle || index >= this.busTraceEndCycle) {
      return undefined;
    }
    return this.busTraceRing[index & 0x0fff] ? 'write' : 'read';
  }

  /** Build the read/write cycle pattern of a 6502 instruction. */
  static buildBusCyclePattern(name, mode, cycles) {
    if (!(cycles > 0)) return '';
    const pattern = new Array(cycles).fill('R');
    if (WRITE_OPS.has(name) || name === 'SHA' || name === 'SHX' || name === 'SHY' || name === 'TAS') {
      pattern[cycles - 1] = 'W';
    } else if ((RMW_OPS.has(name) && mode !== 'acc') || COMBINED_RMW[name]) {
      if (cycles >= 2) {
        pattern[cycles - 2] = 'W';
        pattern[cycles - 1] = 'W';
      }
    } else if (name === 'PHA' || name === 'PHP') {
      pattern[cycles - 1] = 'W';
    } else if (name === 'JSR') {
      // opcode, ADL, dummy read, push PCH, push PCL, ADH
      if (cycles >= 6) {
        pattern[3] = 'W';
        pattern[4] = 'W';
      } else {
        pattern[cycles - 1] = 'W';
      }
    } else if (name === 'BRK' && cycles >= 5) {
      // opcode, padding, push PCH, push PCL, push P, vector lo/hi
      pattern[2] = 'W';
      pattern[3] = 'W';
      pattern[4] = 'W';
    }
    return pattern.join('');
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
  interrupt(vector, isBrk, dummyReads = 2) {
    // IRQ/NMI spend cycles 1-2 on internal/dummy reads at PC before pushing;
    // BRK already fetched its padding byte in step() instead.
    for (let i = 0; i < dummyReads; i++) this.read8(this.pc);
    this.push16(this.pc);
    const status = (this.p & ~FLAG.B) | FLAG.U | (isBrk ? FLAG.B : 0);
    this.push8(status);
    this.p = (this.p | FLAG.I | FLAG.U) & ~FLAG.B;
    // NMI hijacking: an NMI edge between the interrupt's opcode/padding phase
    // and the vector fetch redirects IRQ/BRK to $FFFA. The pushed status still
    // reflects BRK (B set) or IRQ (B clear).
    if (this.nmiPending && vector !== 0xfffa) {
      this.nmiPending = false;
      vector = 0xfffa;
    }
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
    this.currentWriteCycle = null;
    this.currentReadCycle = null;
    if (this.halted) return 0;
    if (this.nmiPending) {
      this.nmiPending = false;
      const startCycle = this.cycleBase + this.cycles;
      const cycles = this.interrupt(0xfffa, false);
      this.recordBusTraceBits(INTERRUPT_BUS_TRACE, startCycle);
      return this.endInstruction(cycles);
    }
    // The IRQ line is polled at the end of the previous instruction. CLI, SEI
    // and PLP delay that poll by one instruction: the next instruction always
    // executes before a pending IRQ can be taken.
    const irqPollDelayed = this.irqPollDelayed;
    this.irqPollDelayed = false;
    if (this.irqLine && !this.getFlag(FLAG.I) && !irqPollDelayed) {
      const startCycle = this.cycleBase + this.cycles;
      const cycles = this.interrupt(0xfffe, false);
      this.recordBusTraceBits(INTERRUPT_BUS_TRACE, startCycle);
      return this.endInstruction(cycles);
    }

    const instructionStartCycle = this.cycleBase + this.cycles;
    const instructionAddress = this.pc & 0xffff;
    const opcode = this.fetch8();
    this.lastOpcode = opcode;
    const op = OPCODES[opcode];
    const name = op.name;
    const kind = op.kind;
    let cycles = op.cycles;
    let addr = 0;
    let addrHighBase = 0;
    let operand = 0;
    let pageCrossed = false;

    // Dummy reads are actual bus reads on the 6502 and are performed in the
    // same order as the hardware cycle table (including page-crossing and
    // indexed/indirect modes).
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
      case 'zpx': {
        const base = this.fetch8();
        this.read8(base); // dummy read of the unindexed zero-page address
        addr = (base + this.x) & 0xff;
        break;
      }
      case 'zpy': {
        const base = this.fetch8();
        this.read8(base); // dummy read of the unindexed zero-page address
        addr = (base + this.y) & 0xff;
        break;
      }
      case 'abs':
        if (kind === 'jsr') {
          // opcode, ADL, dummy stack read, push PCH, push PCL, ADH
          const low = this.fetch8();
          this.read8(0x0100 | this.sp);
          this.push16(this.pc & 0xffff);
          const high = this.fetch8();
          addr = low | (high << 8);
        } else {
          addr = this.fetch16();
        }
        break;
      case 'absx': {
        const base = this.fetch16();
        addr = (base + this.x) & 0xffff;
        addrHighBase = base;
        pageCrossed = (base & 0xff00) !== (addr & 0xff00);
        if (kind !== 'read' || pageCrossed) {
          this.read8((base & 0xff00) | (addr & 0xff)); // dummy read before carry fix
        }
        break;
      }
      case 'absy': {
        const base = this.fetch16();
        addr = (base + this.y) & 0xffff;
        addrHighBase = base;
        pageCrossed = (base & 0xff00) !== (addr & 0xff00);
        if (kind !== 'read' || pageCrossed) {
          this.read8((base & 0xff00) | (addr & 0xff)); // dummy read before carry fix
        }
        break;
      }
      case 'indx': {
        const raw = this.fetch8();
        this.read8(raw); // dummy read of the zero-page pointer before X is added
        const ptr = (raw + this.x) & 0xff;
        addr = this.read8(ptr) | (this.read8((ptr + 1) & 0xff) << 8);
        break;
      }
      case 'indy': {
        const ptr = this.fetch8();
        const base = this.read8(ptr) | (this.read8((ptr + 1) & 0xff) << 8);
        addr = (base + this.y) & 0xffff;
        addrHighBase = base;
        pageCrossed = (base & 0xff00) !== (addr & 0xff00);
        if (kind !== 'read' || pageCrossed) {
          this.read8((base & 0xff00) | (addr & 0xff)); // dummy read before carry fix
        }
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
    if (kind === 'jam') {
      this.read8(this.pc); // JAM performs a read before freezing
      // Illegal JAM/KIL opcodes freeze the CPU; PC stays on the opcode.
      this.pc = instructionAddress;
      this.halted = true;
      this.haltReason = 'halt';
      cycles = 2;
    } else if (kind === 'read') {
      if (op.mode !== 'imm') {
        this.currentReadCycle = instructionStartCycle + cycles - 1;
        operand = this.read8(addr);
        this.currentReadCycle = null;
      }
      this.executeReadOp(name, operand);
    } else if (kind === 'write') {
      const value =
        name === 'STA' ? this.a : name === 'STX' ? this.x : name === 'STY' ? this.y : this.a & this.x;
      this.currentWriteCycle = instructionStartCycle + cycles - 1;
      this.lastWriteCycle = this.currentWriteCycle;
      this.write8(addr, value);
      this.currentWriteCycle = null;
    } else if (kind === 'unstable') {
      this.currentWriteCycle = instructionStartCycle + cycles - 1;
      this.lastWriteCycle = this.currentWriteCycle;
      this.unstableStore(name, addr, addrHighBase, pageCrossed);
      this.currentWriteCycle = null;
    } else if (kind === 'rmw') {
      if (op.mode === 'acc') {
        this.read8(this.pc); // dummy read of the next byte (PC not incremented)
        const result = this.modify(name, this.a);
        this.a = result;
      } else {
        this.currentReadCycle = instructionStartCycle + cycles - 3;
        const value = this.read8(addr);
        this.currentReadCycle = null;
        const result = this.modify(name, value);
        // RMW writes the old value first (dummy write), then the result.
        this.currentWriteCycle = instructionStartCycle + cycles - 2;
        this.write8(addr, value);
        this.currentWriteCycle = instructionStartCycle + cycles - 1;
        this.lastWriteCycle = this.currentWriteCycle;
        this.write8(addr, result);
        this.currentWriteCycle = null;
      }
    } else if (kind === 'combined') {
      const combined = op.combined;
      this.currentReadCycle = instructionStartCycle + cycles - 3;
      const value = this.read8(addr);
      this.currentReadCycle = null;
      const result = this.modify(combined.modify, value);
      this.currentWriteCycle = instructionStartCycle + cycles - 2;
      this.write8(addr, value);
      this.currentWriteCycle = instructionStartCycle + cycles - 1;
      this.lastWriteCycle = this.currentWriteCycle;
      this.write8(addr, result);
      this.currentWriteCycle = null;
      this.executeReadOp(combined.read, result);
    } else if (kind === 'jmp') {
      this.pc = addr;
    } else if (kind === 'jsr') {
      // Stack pushes and ADH fetch already happened in the abs mode above.
      this.pc = addr;
    } else if (kind === 'brk') {
      this.read8(this.pc); // read the padding byte, then skip it
      this.pc = (this.pc + 1) & 0xffff;
      cycles = this.interrupt(0xfffe, true, 0);
      this.brkHit = true;
      this.brkAddress = instructionAddress;
    } else {
      cycles = this.executeImplied(op, operand, cycles);
    }

    let trace = op.busTrace;
    if (op.busTrace.length !== cycles) trace = READ_BUS_TRACES[cycles];
    this.recordBusTraceBits(trace, instructionStartCycle);
    return this.endInstruction(cycles);
  }

  /** Unstable RMW stores (SHA/SHX/SHY/TAS) with the common high-byte approximation. */
  unstableStore(name, addr, baseAddress, pageCrossed) {
    const highPlusOne = ((baseAddress >> 8) + 1) & 0xff;
    let value;
    if (name === 'TAS') {
      this.sp = this.a & this.x;
      value = this.sp & highPlusOne;
    } else if (name === 'SHX') {
      value = this.x & highPlusOne;
    } else if (name === 'SHY') {
      value = this.y & highPlusOne;
    } else {
      value = this.a & this.x & highPlusOne;
    }
    value &= 0xff;
    const target = pageCrossed ? (addr & 0x00ff) | (value << 8) : addr;
    this.write8(target & 0xffff, value);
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
      case 'LAX':
        this.a = operand;
        this.x = operand;
        this.setZN(operand);
        break;
      case 'ANC':
        this.a = (this.a & operand) & 0xff;
        this.setZN(this.a);
        this.setFlag(FLAG.C, (this.a & 0x80) !== 0);
        break;
      case 'ALR':
        this.a = (this.a & operand) & 0xff;
        this.setFlag(FLAG.C, (this.a & 0x01) !== 0);
        this.a >>= 1;
        this.setZN(this.a);
        break;
      case 'ARR': {
        this.a = (this.a & operand) & 0xff;
        this.a = (this.a >> 1) | (this.getFlag(FLAG.C) ? 0x80 : 0);
        this.setZN(this.a);
        this.setFlag(FLAG.C, (this.a & 0x40) !== 0);
        this.setFlag(FLAG.V, ((this.a & 0x40) !== 0) !== ((this.a & 0x20) !== 0));
        break;
      }
      case 'SBX': {
        const base = this.a & this.x;
        const diff = (base - operand) & 0xff;
        this.setFlag(FLAG.C, base >= operand);
        this.x = diff;
        this.setZN(this.x);
        break;
      }
      case 'LAS': {
        const value = operand & this.sp;
        this.a = value;
        this.x = value;
        this.sp = value;
        this.setZN(value);
        break;
      }
      case 'ANE':
        // Unstable opcode: $EE is an explicit emulator assumption (MesenCE,
        // some 6502 tables); real chips vary and MAME's rp2a03 uses $00.
        this.a = (this.a | ANE_MAGIC) & this.x & operand;
        this.setZN(this.a);
        break;
      case 'NOP':
        break;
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
    const name = op.name;
    if (op.mode === 'rel') {
      let taken;
      switch (name) {
        case 'BPL':
          taken = (this.p & FLAG.N) === 0;
          break;
        case 'BMI':
          taken = (this.p & FLAG.N) !== 0;
          break;
        case 'BVC':
          taken = (this.p & FLAG.V) === 0;
          break;
        case 'BVS':
          taken = (this.p & FLAG.V) !== 0;
          break;
        case 'BCC':
          taken = (this.p & FLAG.C) === 0;
          break;
        case 'BCS':
          taken = (this.p & FLAG.C) !== 0;
          break;
        case 'BNE':
          taken = (this.p & FLAG.Z) === 0;
          break;
        default:
          taken = (this.p & FLAG.Z) !== 0;
          break;
      }
      if (taken) {
        // Cycle 3 is a dummy read at the next instruction byte; a page cross
        // adds cycle 4 with a dummy read from the uncorrected high byte.
        this.read8(this.pc);
        const target = (this.pc + CpuBase.signExtend8(operand)) & 0xffff;
        cycles += 1;
        if ((this.pc & 0xff00) !== (target & 0xff00)) {
          cycles += 1;
          this.read8((this.pc & 0xff00) | (target & 0xff));
        }
        this.pc = target;
      }
      return cycles;
    }

    if (name === 'PHA' || name === 'PHP') {
      this.read8(this.pc); // cycle 2 dummy read
      this.push8(name === 'PHA' ? this.a : (this.p | FLAG.B | FLAG.U) & 0xff);
      return cycles;
    }
    if (name === 'PLA' || name === 'PLP') {
      this.read8(this.pc); // cycle 2 dummy read
      this.read8(0x0100 | this.sp); // cycle 3 dummy stack read
      const value = this.pop8();
      if (name === 'PLA') {
        this.a = value;
        this.setZN(this.a);
      } else {
        this.p = (value & ~FLAG.B) | FLAG.U;
        this.irqPollDelayed = true;
      }
      return cycles;
    }
    if (name === 'RTI') {
      this.read8(this.pc);
      this.read8(0x0100 | this.sp);
      this.p = (this.pop8() & ~FLAG.B) | FLAG.U;
      this.pc = this.pop16();
      return cycles;
    }
    if (name === 'RTS') {
      this.read8(this.pc);
      this.read8(0x0100 | this.sp);
      const returned = this.pop16();
      this.read8(returned); // cycle 6 dummy read before PC increment
      this.pc = (returned + 1) & 0xffff;
      return cycles;
    }

    // Remaining implied/accumulator instructions (transfers, inc/dec, flags,
    // NOP) perform a dummy read at PC on their second cycle.
    this.read8(this.pc);
    switch (name) {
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
        this.irqPollDelayed = true;
        break;
      case 'SEI':
        this.setFlag(FLAG.I, true);
        this.irqPollDelayed = true;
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
      case 'NOP':
        break;
      default:
        throw new Error(`Unhandled implied op ${name}`);
    }
    return cycles;
  }

  saveState() {
    return {
      ...super.saveState(),
      lastWriteCycle: this.lastWriteCycle,
      a: this.a,
      x: this.x,
      y: this.y,
      sp: this.sp,
      pc: this.pc,
      p: this.p,
      nmiPending: this.nmiPending,
      irqLine: this.irqLine,
      irqPollDelayed: this.irqPollDelayed,
      lastOpcode: this.lastOpcode,
      haltReason: this.haltReason,
      decimalMode: this.decimalMode,
      cycleBase: this.cycleBase,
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
    this.irqPollDelayed = !!state.irqPollDelayed;
    this.lastOpcode = state.lastOpcode ?? 0;
    this.haltReason = state.haltReason === 'halt' || state.haltReason === 'brk' ? state.haltReason : (this.halted ? 'halt' : null);
    this.brkHit = false;
    this.brkAddress = 0;
    this.currentWriteCycle = null;
    this.currentReadCycle = null;
    this.lastWriteCycle = state.lastWriteCycle ?? null;
    this.cycleBase = Number.isFinite(state.cycleBase) ? Math.trunc(state.cycleBase) : 0;
    this.lastResetBusTrace = [];
    this.busTraceRing.fill(0);
    this.busTraceStartCycle = this.cycleBase + this.cycles;
    this.busTraceEndCycle = this.cycleBase + this.cycles;
    if (typeof state.decimalMode === 'boolean') this.decimalMode = state.decimalMode;
  }

  /** Save-state version 2 extras: in-flight bus latches and trace ring. */
  saveStateV2() {
    return {
      version: 2,
      cycleBase: this.cycleBase,
      currentWriteCycle: this.currentWriteCycle,
      currentReadCycle: this.currentReadCycle,
      brkHit: this.brkHit,
      brkAddress: this.brkAddress,
      irqPollDelayed: this.irqPollDelayed,
      busTraceStartCycle: this.busTraceStartCycle,
      busTraceEndCycle: this.busTraceEndCycle,
      busTraceBits: packNesBusTrace(this.busTraceRing),
    };
  }

  /** Restore version 2 extras; null (legacy v1 state) resets them. */
  loadStateV2(state) {
    if (!state) {
      // Version-1 NES2 payloads (and legacy v1 states) predate the reset
      // cycle-base field: their CPU/APU timelines are both zero-based.
      this.cycleBase = 0;
      this.brkHit = false;
      this.brkAddress = 0;
      this.irqPollDelayed = false;
      this.currentWriteCycle = null;
      this.currentReadCycle = null;
      this.busTraceRing.fill(0);
      this.busTraceStartCycle = this.cycleBase + this.cycles;
      this.busTraceEndCycle = this.cycleBase + this.cycles;
      return;
    }
    if (state.version !== undefined && state.version !== 1 && state.version !== 2) {
      throw new Error(`Invalid NES2 save-state block: unsupported CPU state version ${String(state.version)}`);
    }
    if (state.version === 2 && Number.isFinite(state.cycleBase)) {
      this.cycleBase = Math.max(0, Math.trunc(state.cycleBase));
    } else {
      // Old CPU-v2 payload without version/cycleBase: default to the
      // zero-based legacy timeline (version 1 semantics).
      this.cycleBase = 0;
    }
    const finiteOrNull = (value) => (Number.isFinite(value) ? value : null);
    this.currentWriteCycle = finiteOrNull(state.currentWriteCycle);
    this.currentReadCycle = finiteOrNull(state.currentReadCycle);
    this.brkHit = !!state.brkHit;
    this.brkAddress = (state.brkAddress ?? 0) & 0xffff;
    this.irqPollDelayed = !!state.irqPollDelayed;
    if (state.busTraceBits !== undefined) {
      this.busTraceRing.set(unpackNesBusTrace(state.busTraceBits));
    } else {
      this.busTraceRing.fill(0);
    }
    this.busTraceStartCycle = Number.isFinite(state.busTraceStartCycle)
      ? Math.trunc(state.busTraceStartCycle)
      : this.cycleBase + this.cycles;
    this.busTraceEndCycle = Number.isFinite(state.busTraceEndCycle)
      ? Math.trunc(state.busTraceEndCycle)
      : this.cycleBase + this.cycles;
  }
}

// Per-opcode classification and precomputed CPU bus traces (0 = read, 1 = write).
// Building these once avoids Set lookups, string joins and temporary arrays on
// every executed instruction.
const INTERRUPT_BUS_TRACE = Uint8Array.of(0, 0, 1, 1, 1, 0, 0);
const READ_BUS_TRACES = Array.from({ length: 16 }, (_, length) => new Uint8Array(length));

function traceFromPattern(pattern) {
  const trace = new Uint8Array(pattern.length);
  for (let i = 0; i < pattern.length; i++) trace[i] = pattern.charCodeAt(i) === 0x57 ? 1 : 0;
  return trace;
}

for (const op of OPCODES) {
  const name = op.name;
  let kind = 'implied';
  if (name === 'JAM') kind = 'jam';
  else if (name === 'JMP') kind = 'jmp';
  else if (name === 'JSR') kind = 'jsr';
  else if (name === 'BRK') kind = 'brk';
  else if (name === 'NOP' && (op.mode === 'imp' || op.mode === 'acc')) kind = 'implied';
  else if (READ_OPS.has(name) || name === 'NOP') kind = 'read';
  else if (WRITE_OPS.has(name)) kind = 'write';
  else if (name === 'SHA' || name === 'SHX' || name === 'SHY' || name === 'TAS') kind = 'unstable';
  else if (RMW_OPS.has(name)) kind = 'rmw';
  else if (COMBINED_RMW[name]) kind = 'combined';
  op.kind = kind;
  op.combined = COMBINED_RMW[name] ?? null;
  op.busTrace = traceFromPattern(Cpu6502.buildBusCyclePattern(name, op.mode, op.cycles));
}
