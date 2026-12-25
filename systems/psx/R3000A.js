/**
 * PolyCore – PlayStation 1 R3000A CPU interpreter.
 *
 * Implemented MIPS I / R3000A core:
 * - 32 general registers (r0 hardwired to zero), HI/LO, PC;
 * - branch delay slot (the instruction after every branch/jump executes before
 *   the target; pending branch state also drives Cause.BD/BT and EPC);
 * - load delay slot with R3000A load cancelling: the instruction after a load
 *   reads the old register value, a write in the delay slot cancels the load,
 *   two loads to the same register keep only the second, and LWL/LWR merge with
 *   an in-flight load to the same register (PSX-SPX load/store opcodes, PSX
 *   Notes, DuckStation/MAME/PCSX-Redux behaviour);
 * - MIPS I ALU, shifts, branches/jumps, byte/half/word and unaligned
 *   LWL/LWR/SWL/SWR loads/stores, signed/unsigned multiply and divide;
 * - exceptions with COP0 Status/Cause/EPC/BadVAddr, general exception vector
 *   $80000080 (BEV=0) or $BFC00180 (BEV=1), reset vector $BFC00000, and
 *   COP0 basics: MFC0 (with load delay), MTC0, RFE;
 * - COP2/GTE attachment (Round 43): MFC2/CFC2 with load delay, MTC2/CTC2,
 *   LWC2/SWC2 (aligned word transfers to/from GTE data registers) and COP2
 *   command execution (rs=10h, 25-bit command word). GTE commands execute
 *   synchronously within the CPU step; the GTE records its own cycle count
 *   and exposes it through data register 31 (no CPU stall pipeline).
 *
 * Model boundaries for this foundation (not implemented yet, documented in
 * systems/psx/README.md): no instruction/data cache, no write queue, no
 * TLB/MMU (KSEG2 unmapped), no cycle-accurate pipeline or HI/LO busy stalls,
 * no COP0 register write masks beyond storing the value, and no bus-error
 * exception. Every instruction advances `cycles` by one.
 */
import { CpuBase } from '../../core/CpuBase.js';

export const R3000A_RESET_VECTOR = 0xbfc00000;

/** General exception vector when Status.BEV = 0 (PSX uses this one). */
export const R3000A_GENERAL_VECTOR = 0x80000080;

/** General exception vector when Status.BEV = 1 (reset default / boot ROM). */
export const R3000A_GENERAL_VECTOR_BEV = 0xbfc00180;

/**
 * Reset Status: BEV = 1, KUc = 0, IEc = 0. The TS bit and other reset bits
 * differ across sources (PCSX2 uses 0x00400000, PCSX-Redux 0x10900000, nocash
 * hints TS=1); this foundation keeps the documented BEV=1 and the low mode
 * bits clear, with TS=0.
 */
export const R3000A_RESET_STATUS = 0x00400000;

/** Default PRId value exposed through MFC0 r15. */
export const R3000A_PRID = 0x00000002;

export const R3000A_STATUS = Object.freeze({
  IEc: 0x00000001,
  KUc: 0x00000002,
  IEp: 0x00000004,
  KUp: 0x00000008,
  IEo: 0x00000010,
  KUo: 0x00000020,
  IM_MASK: 0x0000ff00,
  BEV: 0x00400000,
  CU0: 0x10000000,
});

export const R3000A_CAUSE = Object.freeze({
  IP_MASK: 0x0000ff00,
  EXCCODE_SHIFT: 2,
  EXCCODE_MASK: 0x0000007c,
  BD: 0x80000000,
  BT: 0x40000000,
});

export const R3000A_COP0 = Object.freeze({
  BADVADDR: 8,
  STATUS: 12,
  CAUSE: 13,
  EPC: 14,
  PRID: 15,
});

export const R3000A_EXCEPTION = Object.freeze({
  INTERRUPT: 0,
  ADEL: 4,
  ADES: 5,
  SYSCALL: 8,
  BREAK: 9,
  RESERVED_INSTRUCTION: 10,
  COPROCESSOR_UNUSABLE: 11,
  OVERFLOW: 12,
});

class PsxCpuException extends Error {
  constructor(code, options = {}) {
    super(`R3000A exception ${code}`);
    this.name = 'PsxCpuException';
    this.isPsxCpuException = true;
    this.code = code;
    this.badVaddr = options.badVaddr ?? null;
  }
}

const R0 = { reg: 0, value: 0 };

export class R3000A extends CpuBase {
  /**
   * @param {import('./Memory.js').PsxBus|null} bus
   * @param {{resetVector?: number, prid?: number}} [options]
   */
  constructor(bus = null, options = {}) {
    super(bus, { name: options.name ?? 'R3000A' });
    this.resetVector = (options.resetVector ?? R3000A_RESET_VECTOR) >>> 0;
    this.prid = (options.prid ?? R3000A_PRID) >>> 0;
    this.regs = new Uint32Array(32);
    this.hi = 0;
    this.lo = 0;
    this.cop0 = new Uint32Array(32);
    this.pc = this.resetVector;
    /** Pending branch/jump for the next instruction: { taken, target } | null. */
    this.pendingBranch = null;
    /** In-flight delayed register write from the previous instruction. */
    this.loadDelay = { ...R0 };
    /** Delayed write scheduled by the current instruction. */
    this.loadDelayNext = { ...R0 };
    /** Last raised exception (debug/tests); not part of the save format. */
    this.lastException = null;
    this.gte = null;
    if (options.gte) this.attachGte(options.gte);
    this.reset();
  }

  /** Attach a GTE (PSX COP2) implementation to this CPU. */
  attachGte(gte) {
    this.gte = gte ?? null;
    if (this.gte && typeof this.gte.attachCpu === 'function') this.gte.attachCpu(this);
    return this;
  }

  reset() {
    this.regs.fill(0);
    this.hi = 0;
    this.lo = 0;
    this.cop0.fill(0);
    this.cop0[R3000A_COP0.STATUS] = R3000A_RESET_STATUS;
    this.pc = this.resetVector;
    this.pendingBranch = null;
    this.loadDelay = { ...R0 };
    this.loadDelayNext = { ...R0 };
    this.cycles = 0;
    this.instructions = 0;
    this.halted = false;
    this.lastException = null;
    return 0;
  }

  // ---- bus helpers (little-endian, virtual addresses go to the bus) --------

  readMem8(address) {
    if (!this.bus) return 0;
    return typeof this.bus.read8 === 'function' ? this.bus.read8(address >>> 0) & 0xff : 0;
  }

  readMem16(address) {
    const a = address >>> 0;
    if (this.bus && typeof this.bus.read16 === 'function') return this.bus.read16(a) & 0xffff;
    return (this.readMem8(a) | (this.readMem8((a + 1) >>> 0) << 8)) & 0xffff;
  }

  readMem32(address) {
    const a = address >>> 0;
    if (this.bus && typeof this.bus.read32 === 'function') return this.bus.read32(a) >>> 0;
    return (
      this.readMem8(a) |
      (this.readMem8((a + 1) >>> 0) << 8) |
      (this.readMem8((a + 2) >>> 0) << 16) |
      (this.readMem8((a + 3) >>> 0) << 24)
    ) >>> 0;
  }

  writeMem8(address, value) {
    if (this.bus && typeof this.bus.write8 === 'function') this.bus.write8(address >>> 0, value & 0xff);
  }

  writeMem16(address, value) {
    const a = address >>> 0;
    if (this.bus && typeof this.bus.write16 === 'function') {
      this.bus.write16(a, value & 0xffff);
      return;
    }
    this.writeMem8(a, value & 0xff);
    this.writeMem8((a + 1) >>> 0, (value >>> 8) & 0xff);
  }

  writeMem32(address, value) {
    const a = address >>> 0;
    if (this.bus && typeof this.bus.write32 === 'function') {
      this.bus.write32(a, value >>> 0);
      return;
    }
    for (let i = 0; i < 4; i++) this.writeMem8((a + i) >>> 0, (value >>> (i * 8)) & 0xff);
  }

  // ---- register file and load-delay interlock ------------------------------

  readReg(index) {
    if (index === 0) return 0;
    return this.regs[index] >>> 0;
  }

  /** Ordinary write: visible immediately and cancels a pending load to it. */
  writeReg(index, value) {
    if (index === 0) return;
    this.regs[index] = value >>> 0;
    if (this.loadDelay.reg === index) this.loadDelay = { ...R0 };
  }

  /** Delayed write (loads/MFC0): lands after the next instruction. */
  writeRegDelayed(index, value) {
    if (index === 0) return;
    this.loadDelayNext = { reg: index, value: value >>> 0 };
    // Two loads to the same register cancel the first one.
    if (this.loadDelay.reg === index) this.loadDelay = { ...R0 };
  }

  /** LWL/LWR read the target register through the load-delay bypass. */
  readRegForUnaligned(index) {
    if (index === 0) return 0;
    if (this.loadDelay.reg === index) return this.loadDelay.value >>> 0;
    return this.regs[index] >>> 0;
  }

  /** Commit the previous delayed load and move the current one into flight. */
  processDelayedLoads() {
    const pending = this.loadDelay;
    if (pending.reg !== 0) this.regs[pending.reg] = pending.value >>> 0;
    this.loadDelay = this.loadDelayNext;
    this.loadDelayNext = { ...R0 };
  }

  // ---- COP0 and exceptions -------------------------------------------------

  readCop0(index) {
    if (index === R3000A_COP0.PRID) return this.prid >>> 0;
    return this.cop0[index] >>> 0;
  }

  writeCop0(index, value) {
    if (index === R3000A_COP0.PRID) return;
    this.cop0[index] = value >>> 0;
  }

  /** Drive interrupt pending bits IP0-IP7 from an 8-bit device mask. */
  setInterruptLines(mask) {
    const cause = this.cop0[R3000A_COP0.CAUSE] >>> 0;
    this.cop0[R3000A_COP0.CAUSE] = ((cause & ~R3000A_CAUSE.IP_MASK) | ((mask & 0xff) << 8)) >>> 0;
  }

  /** Attach an INTC-like controller that drives Cause.IP via setInterruptLines(). */
  attachInterruptController(controller) {
    this.interruptController = controller ?? null;
    if (this.interruptController && typeof this.interruptController.attachCpu === 'function') {
      this.interruptController.attachCpu(this);
    } else if (this.interruptController && typeof this.interruptController.updateCpu === 'function') {
      this.interruptController.updateCpu();
    }
    return this;
  }

  hasPendingInterrupt() {
    const status = this.cop0[R3000A_COP0.STATUS] >>> 0;
    const cause = this.cop0[R3000A_COP0.CAUSE] >>> 0;
    return (status & R3000A_STATUS.IEc) !== 0 && (status & cause & R3000A_STATUS.IM_MASK) !== 0;
  }

  exceptionVector() {
    const status = this.cop0[R3000A_COP0.STATUS] >>> 0;
    return (status & R3000A_STATUS.BEV) !== 0
      ? R3000A_GENERAL_VECTOR_BEV
      : R3000A_GENERAL_VECTOR;
  }

  /**
   * Enter a general exception. EPC for an exception in a branch delay slot
   * points to the branch instruction (EPC-4) and sets Cause.BD (and BT when
   * that branch was taken), matching PSX-SPX/MAME/DuckStation. Pending loads
   * complete during exception entry; a load scheduled by the faulting
   * instruction is discarded.
   */
  takeException(code, info = {}) {
    const instrPc = (info.instrPc ?? this.pc) >>> 0;
    const inDelaySlot = !!info.inDelaySlot;
    const branchTaken = inDelaySlot && !!info.branchTaken;
    const epc = (inDelaySlot ? (instrPc - 4) : instrPc) >>> 0;
    const oldCause = this.cop0[R3000A_COP0.CAUSE] >>> 0;
    let cause = oldCause & R3000A_CAUSE.IP_MASK;
    cause |= (code & 0x1f) << R3000A_CAUSE.EXCCODE_SHIFT;
    if (inDelaySlot) cause |= R3000A_CAUSE.BD;
    if (branchTaken) cause |= R3000A_CAUSE.BT;
    this.cop0[R3000A_COP0.CAUSE] = cause >>> 0;
    this.cop0[R3000A_COP0.EPC] = epc;
    if (info.badVaddr !== undefined && info.badVaddr !== null) {
      this.cop0[R3000A_COP0.BADVADDR] = info.badVaddr >>> 0;
    }
    const oldStatus = this.cop0[R3000A_COP0.STATUS] >>> 0;
    // Push IE/KU mode bits: current -> previous -> old, current becomes 0/0.
    this.cop0[R3000A_COP0.STATUS] = ((oldStatus & ~0x3f) | ((oldStatus << 2) & 0x3f)) >>> 0;
    if (this.loadDelay.reg !== 0) {
      this.regs[this.loadDelay.reg] = this.loadDelay.value >>> 0;
    }
    this.loadDelay = { ...R0 };
    this.loadDelayNext = { ...R0 };
    this.pendingBranch = null;
    const vector = this.exceptionVector();
    this.pc = vector;
    this.lastException = {
      code,
      epc,
      bd: inDelaySlot,
      bt: inDelaySlot && branchTaken,
      vector,
      badVaddr: info.badVaddr ?? null,
      instruction: info.instruction !== undefined ? (info.instruction >>> 0) : null,
    };
    return vector;
  }

  // ---- instruction execution ----------------------------------------------

  /**
   * Execute one instruction. Returns the number of elapsed CPU cycles (1 in
   * this foundation; no cache/pipeline/HI-LO busy stalls yet).
   */
  step() {
    if (this.halted) return 0;
    const instrPc = this.pc >>> 0;
    const branch = this.pendingBranch;
    const inDelaySlot = branch !== null;
    const branchTaken = branch ? !!branch.taken : false;
    const branchTarget = branch ? branch.target >>> 0 : 0;

    // Interrupts are taken between instructions; if a delay slot is next,
    // EPC points at the branch and BD/BT describe that delay slot.
    if (this.hasPendingInterrupt()) {
      this.takeException(R3000A_EXCEPTION.INTERRUPT, {
        instrPc,
        inDelaySlot,
        branchTaken,
        branchTarget,
      });
      this.cycles += 1;
      return 1;
    }

    if ((instrPc & 3) !== 0) {
      this.takeException(R3000A_EXCEPTION.ADEL, {
        instrPc,
        inDelaySlot,
        branchTaken,
        branchTarget,
        badVaddr: instrPc,
      });
      this.cycles += 1;
      return 1;
    }

    const instruction = this.readMem32(instrPc);
    const nextPc = branchTaken ? branchTarget : ((instrPc + 4) >>> 0);
    this.pendingBranch = null;
    try {
      this.execute(instruction, instrPc);
    } catch (error) {
      if (!(error instanceof PsxCpuException)) throw error;
      this.takeException(error.code, {
        instrPc,
        inDelaySlot,
        branchTaken,
        branchTarget,
        badVaddr: error.badVaddr,
        instruction,
      });
      this.cycles += 1;
      return 1;
    }
    this.processDelayedLoads();
    this.instructions += 1;
    this.cycles += 1;
    this.pc = nextPc >>> 0;
    return 1;
  }

  signExtend16(value) {
    return (value << 16) >> 16;
  }

  setBranch(taken, target, instrPc, linkRegister = null) {
    if (linkRegister !== null) this.writeReg(linkRegister, (instrPc + 8) >>> 0);
    this.pendingBranch = { taken: !!taken, target: target >>> 0 };
  }

  execute(instruction, instrPc) {
    const opcode = (instruction >>> 26) & 0x3f;
    const rs = (instruction >>> 21) & 0x1f;
    const rt = (instruction >>> 16) & 0x1f;
    const rd = (instruction >>> 11) & 0x1f;
    const sa = (instruction >>> 6) & 0x1f;
    const funct = instruction & 0x3f;
    const imm = instruction & 0xffff;
    const sImm = this.signExtend16(imm);

    switch (opcode) {
      case 0x00: {
        this.executeSpecial(instruction, instrPc, rs, rt, rd, sa, funct);
        return;
      }
      case 0x01: { // REGIMM branches (official and R3000A aliases)
        const target = ((instrPc + 4) + (sImm << 2)) >>> 0;
        const value = this.readReg(rs) | 0;
        if (rt === 0x00) this.setBranch(value < 0, target, instrPc);
        else if (rt === 0x01) this.setBranch(value >= 0, target, instrPc);
        else if (rt === 0x10) this.setBranch(value < 0, target, instrPc, 31);
        else if (rt === 0x11) this.setBranch(value >= 0, target, instrPc, 31);
        else this.setBranch((rt & 1) !== 0 ? value >= 0 : value < 0, target, instrPc);
        return;
      }
      case 0x02: { // J
        const target = (((instrPc + 4) & 0xf0000000) | ((instruction & 0x03ffffff) << 2)) >>> 0;
        this.setBranch(true, target, instrPc);
        return;
      }
      case 0x03: { // JAL
        const target = (((instrPc + 4) & 0xf0000000) | ((instruction & 0x03ffffff) << 2)) >>> 0;
        this.setBranch(true, target, instrPc, 31);
        return;
      }
      case 0x04: { // BEQ
        const target = ((instrPc + 4) + (sImm << 2)) >>> 0;
        this.setBranch(this.readReg(rs) === this.readReg(rt), target, instrPc);
        return;
      }
      case 0x05: { // BNE
        const target = ((instrPc + 4) + (sImm << 2)) >>> 0;
        this.setBranch(this.readReg(rs) !== this.readReg(rt), target, instrPc);
        return;
      }
      case 0x06: { // BLEZ
        const target = ((instrPc + 4) + (sImm << 2)) >>> 0;
        this.setBranch((this.readReg(rs) | 0) <= 0, target, instrPc);
        return;
      }
      case 0x07: { // BGTZ
        const target = ((instrPc + 4) + (sImm << 2)) >>> 0;
        this.setBranch((this.readReg(rs) | 0) > 0, target, instrPc);
        return;
      }
      case 0x08: { // ADDI (trap on signed overflow)
        const a = this.readReg(rs) | 0;
        const b = sImm;
        const result = (a + b) | 0;
        if (((a ^ result) & (b ^ result)) < 0) throw new PsxCpuException(R3000A_EXCEPTION.OVERFLOW);
        this.writeReg(rt, result);
        return;
      }
      case 0x09: { // ADDIU
        this.writeReg(rt, (this.readReg(rs) + sImm) >>> 0);
        return;
      }
      case 0x0a: { // SLTI
        this.writeReg(rt, (this.readReg(rs) | 0) < sImm ? 1 : 0);
        return;
      }
      case 0x0b: { // SLTIU (immediate sign-extended, then unsigned)
        this.writeReg(rt, (this.readReg(rs) >>> 0) < (sImm >>> 0) ? 1 : 0);
        return;
      }
      case 0x0c: { // ANDI
        this.writeReg(rt, (this.readReg(rs) & imm) >>> 0);
        return;
      }
      case 0x0d: { // ORI
        this.writeReg(rt, (this.readReg(rs) | imm) >>> 0);
        return;
      }
      case 0x0e: { // XORI
        this.writeReg(rt, (this.readReg(rs) ^ imm) >>> 0);
        return;
      }
      case 0x0f: { // LUI
        this.writeReg(rt, (imm << 16) >>> 0);
        return;
      }
      case 0x10: { // COP0
        if (rs === 0x00) { // MFC0 (load delay applies)
          this.writeRegDelayed(rt, this.readCop0(rd));
          return;
        }
        if (rs === 0x04) { // MTC0
          this.writeCop0(rd, this.readReg(rt));
          return;
        }
        if (rs === 0x10 && funct === 0x10) { // RFE (0x42000010)
          const sr = this.cop0[R3000A_COP0.STATUS] >>> 0;
          this.cop0[R3000A_COP0.STATUS] = ((sr & 0xfffffff0) | ((sr >>> 2) & 0x0f)) >>> 0;
          return;
        }
        throw new PsxCpuException(R3000A_EXCEPTION.RESERVED_INSTRUCTION);
      }
      case 0x12: { // COP2 / GTE
        if (!this.gte) throw new PsxCpuException(R3000A_EXCEPTION.RESERVED_INSTRUCTION);
        if (rs === 0x00) { // MFC2 (load delay applies)
          this.writeRegDelayed(rt, this.gte.readDataRegister(rd) >>> 0);
          return;
        }
        if (rs === 0x02) { // CFC2 (load delay applies)
          this.writeRegDelayed(rt, this.gte.readControlRegister(rd) >>> 0);
          return;
        }
        if (rs === 0x04) { // MTC2
          this.gte.writeDataRegister(rd, this.readReg(rt));
          return;
        }
        if (rs === 0x06) { // CTC2
          this.gte.writeControlRegister(rd, this.readReg(rt));
          return;
        }
        if (rs === 0x10) { // COP2 imm25: GTE command (bits 24..0)
          this.gte.executeCommand(instruction & 0x01ffffff);
          return;
        }
        throw new PsxCpuException(R3000A_EXCEPTION.RESERVED_INSTRUCTION);
      }
      case 0x20: { // LB
        const address = (this.readReg(rs) + sImm) >>> 0;
        const value = this.readMem8(address);
        this.writeRegDelayed(rt, ((value << 24) >> 24) >>> 0);
        return;
      }
      case 0x21: { // LH
        const address = (this.readReg(rs) + sImm) >>> 0;
        if ((address & 1) !== 0) {
          throw new PsxCpuException(R3000A_EXCEPTION.ADEL, { badVaddr: address });
        }
        const value = this.readMem16(address);
        this.writeRegDelayed(rt, ((value << 16) >> 16) >>> 0);
        return;
      }
      case 0x22: { // LWL
        const address = (this.readReg(rs) + sImm) >>> 0;
        const word = this.readMem32(address & ~3);
        const old = this.readRegForUnaligned(rt);
        const k = address & 3;
        const shift = (3 - k) * 8;
        const keepMask = shift === 0 ? 0 : ((1 << shift) - 1);
        const result = (((word << shift) >>> 0) | (old & keepMask)) >>> 0;
        this.writeRegDelayed(rt, result);
        return;
      }
      case 0x23: { // LW
        const address = (this.readReg(rs) + sImm) >>> 0;
        if ((address & 3) !== 0) {
          throw new PsxCpuException(R3000A_EXCEPTION.ADEL, { badVaddr: address });
        }
        this.writeRegDelayed(rt, this.readMem32(address));
        return;
      }
      case 0x24: { // LBU
        const address = (this.readReg(rs) + sImm) >>> 0;
        this.writeRegDelayed(rt, this.readMem8(address));
        return;
      }
      case 0x25: { // LHU
        const address = (this.readReg(rs) + sImm) >>> 0;
        if ((address & 1) !== 0) {
          throw new PsxCpuException(R3000A_EXCEPTION.ADEL, { badVaddr: address });
        }
        this.writeRegDelayed(rt, this.readMem16(address));
        return;
      }
      case 0x26: { // LWR
        const address = (this.readReg(rs) + sImm) >>> 0;
        const word = this.readMem32(address & ~3);
        const old = this.readRegForUnaligned(rt);
        const k = address & 3;
        let result;
        if (k === 0) {
          result = word >>> 0;
        } else {
          const shift = k * 8;
          const keepMask = (0xffffffff << (32 - shift)) >>> 0;
          result = (((word >>> shift) >>> 0) | (old & keepMask)) >>> 0;
        }
        this.writeRegDelayed(rt, result);
        return;
      }
      case 0x28: { // SB
        const address = (this.readReg(rs) + sImm) >>> 0;
        this.writeMem8(address, this.readReg(rt) & 0xff);
        return;
      }
      case 0x29: { // SH
        const address = (this.readReg(rs) + sImm) >>> 0;
        if ((address & 1) !== 0) {
          throw new PsxCpuException(R3000A_EXCEPTION.ADES, { badVaddr: address });
        }
        this.writeMem16(address, this.readReg(rt) & 0xffff);
        return;
      }
      case 0x2a: { // SWL
        const address = (this.readReg(rs) + sImm) >>> 0;
        const base = address & ~3;
        const word = this.readMem32(base);
        const value = this.readReg(rt);
        const k = address & 3;
        const part = value >>> ((3 - k) * 8);
        const writeMask = k === 3 ? 0xffffffff : (((1 << ((k + 1) * 8)) - 1) >>> 0);
        this.writeMem32(base, ((word & ~writeMask) | (part & writeMask)) >>> 0);
        return;
      }
      case 0x2b: { // SW
        const address = (this.readReg(rs) + sImm) >>> 0;
        if ((address & 3) !== 0) {
          throw new PsxCpuException(R3000A_EXCEPTION.ADES, { badVaddr: address });
        }
        this.writeMem32(address, this.readReg(rt));
        return;
      }
      case 0x2e: { // SWR
        const address = (this.readReg(rs) + sImm) >>> 0;
        const base = address & ~3;
        const word = this.readMem32(base);
        const value = this.readReg(rt);
        const k = address & 3;
        const shift = k * 8;
        const lowMask = k === 0 ? 0 : (((1 << shift) - 1) >>> 0);
        this.writeMem32(base, ((word & lowMask) | ((value << shift) >>> 0)) >>> 0);
        return;
      }
      case 0x32: { // LWC2: load word into GTE data register rt
        if (!this.gte) throw new PsxCpuException(R3000A_EXCEPTION.RESERVED_INSTRUCTION);
        const address = (this.readReg(rs) + sImm) >>> 0;
        if ((address & 3) !== 0) {
          throw new PsxCpuException(R3000A_EXCEPTION.ADEL, { badVaddr: address });
        }
        this.gte.writeDataRegister(rt, this.readMem32(address) >>> 0);
        return;
      }
      case 0x3a: { // SWC2: store GTE data register rt as word
        if (!this.gte) throw new PsxCpuException(R3000A_EXCEPTION.RESERVED_INSTRUCTION);
        const address = (this.readReg(rs) + sImm) >>> 0;
        if ((address & 3) !== 0) {
          throw new PsxCpuException(R3000A_EXCEPTION.ADES, { badVaddr: address });
        }
        this.writeMem32(address, this.gte.readDataRegister(rt) >>> 0);
        return;
      }
      default:
        throw new PsxCpuException(R3000A_EXCEPTION.RESERVED_INSTRUCTION);
    }
  }

  executeSpecial(instruction, instrPc, rs, rt, rd, sa, funct) {
    switch (funct) {
      case 0x00: { // SLL
        this.writeReg(rd, (this.readReg(rt) << sa) >>> 0);
        return;
      }
      case 0x02: { // SRL
        this.writeReg(rd, (this.readReg(rt) >>> sa) >>> 0);
        return;
      }
      case 0x03: { // SRA
        this.writeReg(rd, ((this.readReg(rt) | 0) >> sa) >>> 0);
        return;
      }
      case 0x04: { // SLLV
        this.writeReg(rd, (this.readReg(rt) << (this.readReg(rs) & 31)) >>> 0);
        return;
      }
      case 0x06: { // SRLV
        this.writeReg(rd, (this.readReg(rt) >>> (this.readReg(rs) & 31)) >>> 0);
        return;
      }
      case 0x07: { // SRAV
        this.writeReg(rd, ((this.readReg(rt) | 0) >> (this.readReg(rs) & 31)) >>> 0);
        return;
      }
      case 0x08: { // JR
        this.setBranch(true, this.readReg(rs), instrPc);
        return;
      }
      case 0x09: { // JALR (rd field is the link register; 0 = no link)
        const target = this.readReg(rs) >>> 0;
        this.setBranch(true, target, instrPc, rd);
        return;
      }
      case 0x0c: // SYSCALL
        throw new PsxCpuException(R3000A_EXCEPTION.SYSCALL);
      case 0x0d: // BREAK
        throw new PsxCpuException(R3000A_EXCEPTION.BREAK);
      case 0x10: // MFHI
        this.writeReg(rd, this.hi);
        return;
      case 0x11: // MTHI
        this.hi = this.readReg(rs) >>> 0;
        return;
      case 0x12: // MFLO
        this.writeReg(rd, this.lo);
        return;
      case 0x13: // MTLO
        this.lo = this.readReg(rs) >>> 0;
        return;
      case 0x18: { // MULT
        const a = this.readReg(rs) | 0;
        const b = this.readReg(rt) | 0;
        const product = BigInt.asUintN(64, BigInt(a) * BigInt(b));
        this.lo = Number(product & 0xffffffffn) >>> 0;
        this.hi = Number((product >> 32n) & 0xffffffffn) >>> 0;
        return;
      }
      case 0x19: { // MULTU
        const a = this.readReg(rs) >>> 0;
        const b = this.readReg(rt) >>> 0;
        const product = BigInt(a) * BigInt(b);
        this.lo = Number(product & 0xffffffffn) >>> 0;
        this.hi = Number((product >> 32n) & 0xffffffffn) >>> 0;
        return;
      }
      case 0x1a: { // DIV (PSX-SPX divide-error table)
        const dividend = this.readReg(rs) >>> 0;
        const divisor = this.readReg(rt) >>> 0;
        if (divisor === 0) {
          this.hi = dividend;
          this.lo = (dividend & 0x80000000) !== 0 ? 1 : 0xffffffff;
          return;
        }
        const a = dividend | 0;
        const b = divisor | 0;
        if (a === -0x80000000 && b === -1) {
          this.lo = 0x80000000;
          this.hi = 0;
          return;
        }
        const quotient = Math.trunc(a / b);
        this.lo = quotient >>> 0;
        this.hi = (a - quotient * b) >>> 0;
        return;
      }
      case 0x1b: { // DIVU
        const dividend = this.readReg(rs) >>> 0;
        const divisor = this.readReg(rt) >>> 0;
        if (divisor === 0) {
          this.hi = dividend;
          this.lo = 0xffffffff;
          return;
        }
        const quotient = Math.floor(dividend / divisor);
        this.lo = quotient >>> 0;
        this.hi = (dividend - quotient * divisor) >>> 0;
        return;
      }
      case 0x20: { // ADD (trap on signed overflow)
        const a = this.readReg(rs) | 0;
        const b = this.readReg(rt) | 0;
        const result = (a + b) | 0;
        if (((a ^ result) & (b ^ result)) < 0) throw new PsxCpuException(R3000A_EXCEPTION.OVERFLOW);
        this.writeReg(rd, result);
        return;
      }
      case 0x21: // ADDU
        this.writeReg(rd, (this.readReg(rs) + this.readReg(rt)) >>> 0);
        return;
      case 0x22: { // SUB (trap on signed overflow)
        const a = this.readReg(rs) | 0;
        const b = this.readReg(rt) | 0;
        const result = (a - b) | 0;
        if (((a ^ b) & (a ^ result)) < 0) throw new PsxCpuException(R3000A_EXCEPTION.OVERFLOW);
        this.writeReg(rd, result);
        return;
      }
      case 0x23: // SUBU
        this.writeReg(rd, (this.readReg(rs) - this.readReg(rt)) >>> 0);
        return;
      case 0x24: // AND
        this.writeReg(rd, (this.readReg(rs) & this.readReg(rt)) >>> 0);
        return;
      case 0x25: // OR
        this.writeReg(rd, (this.readReg(rs) | this.readReg(rt)) >>> 0);
        return;
      case 0x26: // XOR
        this.writeReg(rd, (this.readReg(rs) ^ this.readReg(rt)) >>> 0);
        return;
      case 0x27: // NOR
        this.writeReg(rd, (~(this.readReg(rs) | this.readReg(rt))) >>> 0);
        return;
      case 0x2a: // SLT (signed)
        this.writeReg(rd, ((this.readReg(rs) | 0) < (this.readReg(rt) | 0)) ? 1 : 0);
        return;
      case 0x2b: // SLTU (unsigned)
        this.writeReg(rd, ((this.readReg(rs) >>> 0) < (this.readReg(rt) >>> 0)) ? 1 : 0);
        return;
      default:
        throw new PsxCpuException(R3000A_EXCEPTION.RESERVED_INSTRUCTION);
    }
  }

  // ---- light snapshot helpers (future save-state foundation) --------------

  saveState() {
    return {
      cycles: this.cycles,
      instructions: this.instructions,
      halted: this.halted,
      regs: Array.from(this.regs),
      hi: this.hi,
      lo: this.lo,
      pc: this.pc,
      cop0: Array.from(this.cop0),
      pendingBranch: this.pendingBranch ? { ...this.pendingBranch } : null,
      loadDelay: { ...this.loadDelay },
      loadDelayNext: { ...this.loadDelayNext },
    };
  }

  loadState(state) {
    if (!state) return;
    this.cycles = state.cycles ?? 0;
    this.instructions = state.instructions ?? 0;
    this.halted = !!state.halted;
    this.regs.fill(0);
    if (Array.isArray(state.regs)) {
      for (let i = 1; i < 32 && i < state.regs.length; i++) this.regs[i] = state.regs[i] >>> 0;
    }
    this.hi = (state.hi ?? 0) >>> 0;
    this.lo = (state.lo ?? 0) >>> 0;
    this.pc = (state.pc ?? this.resetVector) >>> 0;
    this.cop0.fill(0);
    if (Array.isArray(state.cop0)) {
      for (let i = 0; i < 32 && i < state.cop0.length; i++) this.cop0[i] = state.cop0[i] >>> 0;
    }
    this.pendingBranch = state.pendingBranch && typeof state.pendingBranch === 'object'
      ? { taken: !!state.pendingBranch.taken, target: state.pendingBranch.target >>> 0 }
      : null;
    this.loadDelay = state.loadDelay && typeof state.loadDelay === 'object'
      ? { reg: (state.loadDelay.reg ?? 0) & 31, value: (state.loadDelay.value ?? 0) >>> 0 }
      : { ...R0 };
    this.loadDelayNext = state.loadDelayNext && typeof state.loadDelayNext === 'object'
      ? { reg: (state.loadDelayNext.reg ?? 0) & 31, value: (state.loadDelayNext.value ?? 0) >>> 0 }
      : { ...R0 };
  }
}
