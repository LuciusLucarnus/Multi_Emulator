/**
 * PolyCore – PlayStation 1 GTE (Geometry Transformation Engine, COP2).
 *
 * Implements data/control register access, all 22 official GTE commands and
 * the fixed-point arithmetic of the PSX GTE. The model follows the
 * DuckStation GTE core (gte.cpp) and the PsxEmu GTE core/amidog test suite
 * (psxemu-gte.cpp / psxemu-gte_test.cpp), with the PSX-SPX command and
 * register notes as documentation:
 * - MAC1-MAC3 are 44-bit accumulators that wrap on overflow and set FLAG
 *   bits 30..25; intermediate partial sums are checked and wrapped too.
 * - MAC0 is 32-bit wrapped (FLAG 16/15).
 * - IR1-IR3 saturate to -8000h..7FFFh (or 0..7FFFh with lm=1), IR0 to
 *   0..1000h; flags are sticky for the current command and never abort it.
 * - RTPS/RTPT use the 257-entry UNR Newton-Raphson reciprocal table, not a
 *   real division; H >= 2*SZ3 (including SZ3=0 or negative clipped SZ3) sets
 *   FLAG.17 and returns 1FFFFh.
 * - MVMVA accepts all mx/v/cv combinations, including mx=3 (garbage matrix),
 *   v=3 (IR vector) and cv=2 (FC translation bug) / cv=3 (no translation).
 * - FLAG bit 31 is the OR of error bits 30..23 and 18..13; FLAG is cleared at
 *   the start of every command and error bits are masked to 12..30 on write.
 *
 * Round-43 register convention (explicitly requested for this project and
 * therefore intentionally different from PSX-SPX/DuckStation):
 * - data registers 15 (SXYP), 28 (IRGB) and 29 (ORGB) read as 0; writing 15
 *   still pushes the SXY FIFO and writing 28 still expands IRGB into IR1-3,
 *   while writing 29 is ignored.
 * - data register 31 reads back the cycle count of the last GTE command
 *   (readDataRegister(31)); LZCR is still computed on LZCS writes and is
 *   available through readLzcr().
 * - unknown command opcodes execute as a no-op with FLAG cleared and cost one
 *   cycle (PsxEmu model); bits 20..25 of the command word are ignored.
 * - the CPU executes commands synchronously and does not model GTE pipeline
 *   stalls; the per-command cycle count is exposed through register 31 and
 *   lastCycles/getCommandCycles().
 */
import { CpuBase } from '../../core/CpuBase.js';

export const GTE_DATA_REGISTER_COUNT = 32;
export const GTE_CONTROL_REGISTER_COUNT = 32;
export const GTE_SAVE_STATE_SYSTEM = 'PSX';
export const GTE_SAVE_STATE_BLOCK = 'gte';
export const GTE_SAVE_STATE_VERSION = 1;

/** FLAG bit masks (PSX-SPX / DuckStation gte.cpp). */
export const GTE_FLAG = Object.freeze({
  MAC1_POSITIVE: 1 << 30,
  MAC2_POSITIVE: 1 << 29,
  MAC3_POSITIVE: 1 << 28,
  MAC1_NEGATIVE: 1 << 27,
  MAC2_NEGATIVE: 1 << 26,
  MAC3_NEGATIVE: 1 << 25,
  IR1_SATURATED: 1 << 24,
  IR2_SATURATED: 1 << 23,
  IR3_SATURATED: 1 << 22,
  COLOR_R_SATURATED: 1 << 21,
  COLOR_G_SATURATED: 1 << 20,
  COLOR_B_SATURATED: 1 << 19,
  SZ3_OTZ_SATURATED: 1 << 18,
  DIVIDE_OVERFLOW: 1 << 17,
  MAC0_POSITIVE: 1 << 16,
  MAC0_NEGATIVE: 1 << 15,
  SX2_SATURATED: 1 << 14,
  SY2_SATURATED: 1 << 13,
  IR0_SATURATED: 1 << 12,
  ERROR: 0x80000000,
});

export const GTE_FLAG_ERROR_MASK = 0x7f87e000;
export const GTE_FLAG_WRITE_MASK = 0x7ffff000;

/** Official GTE command opcodes (bits 0..5 of the COP2 command word). */
export const GTE_COMMAND = Object.freeze({
  RTPS: 0x01,
  NCLIP: 0x06,
  OP: 0x0c,
  DPCS: 0x10,
  INTPL: 0x11,
  MVMVA: 0x12,
  NCDS: 0x13,
  CDP: 0x14,
  NCDT: 0x16,
  NCCS: 0x1b,
  CC: 0x1c,
  NCS: 0x1e,
  NCT: 0x20,
  SQR: 0x28,
  DCPL: 0x29,
  DPCT: 0x2a,
  AVSZ3: 0x2d,
  AVSZ4: 0x2e,
  RTPT: 0x30,
  GPF: 0x3d,
  GPL: 0x3e,
  NCCT: 0x3f,
});

/**
 * Command cycle counts: PSX-SPX ("Polyphemus" GTE test program, timing group)
 * and DuckStation gte.cpp CyclesOf(); unknown opcodes cost one cycle.
 */
export const GTE_COMMAND_CYCLES = Object.freeze({
  [GTE_COMMAND.RTPS]: 15,
  [GTE_COMMAND.NCLIP]: 8,
  [GTE_COMMAND.OP]: 6,
  [GTE_COMMAND.DPCS]: 8,
  [GTE_COMMAND.INTPL]: 8,
  [GTE_COMMAND.MVMVA]: 8,
  [GTE_COMMAND.NCDS]: 19,
  [GTE_COMMAND.CDP]: 13,
  [GTE_COMMAND.NCDT]: 44,
  [GTE_COMMAND.NCCS]: 17,
  [GTE_COMMAND.CC]: 11,
  [GTE_COMMAND.NCS]: 14,
  [GTE_COMMAND.NCT]: 30,
  [GTE_COMMAND.SQR]: 5,
  [GTE_COMMAND.DCPL]: 8,
  [GTE_COMMAND.DPCT]: 17,
  [GTE_COMMAND.AVSZ3]: 5,
  [GTE_COMMAND.AVSZ4]: 6,
  [GTE_COMMAND.RTPT]: 23,
  [GTE_COMMAND.GPF]: 5,
  [GTE_COMMAND.GPL]: 5,
  [GTE_COMMAND.NCCT]: 39,
});

/** 257-entry UNR reciprocal seed table (PSX-SPX / DuckStation gte.cpp). */
export const GTE_UNR_TABLE = Uint8Array.from([
  0xff, 0xfd, 0xfb, 0xf9, 0xf7, 0xf5, 0xf3, 0xf1, 0xef, 0xee, 0xec, 0xea, 0xe8, 0xe6, 0xe4, 0xe3,
  0xe1, 0xdf, 0xdd, 0xdc, 0xda, 0xd8, 0xd6, 0xd5, 0xd3, 0xd1, 0xd0, 0xce, 0xcd, 0xcb, 0xc9, 0xc8,
  0xc6, 0xc5, 0xc3, 0xc1, 0xc0, 0xbe, 0xbd, 0xbb, 0xba, 0xb8, 0xb7, 0xb5, 0xb4, 0xb2, 0xb1, 0xb0,
  0xae, 0xad, 0xab, 0xaa, 0xa9, 0xa7, 0xa6, 0xa4, 0xa3, 0xa2, 0xa0, 0x9f, 0x9e, 0x9c, 0x9b, 0x9a,
  0x99, 0x97, 0x96, 0x95, 0x94, 0x92, 0x91, 0x90, 0x8f, 0x8d, 0x8c, 0x8b, 0x8a, 0x89, 0x87, 0x86,
  0x85, 0x84, 0x83, 0x82, 0x81, 0x7f, 0x7e, 0x7d, 0x7c, 0x7b, 0x7a, 0x79, 0x78, 0x77, 0x75, 0x74,
  0x73, 0x72, 0x71, 0x70, 0x6f, 0x6e, 0x6d, 0x6c, 0x6b, 0x6a, 0x69, 0x68, 0x67, 0x66, 0x65, 0x64,
  0x63, 0x62, 0x61, 0x60, 0x5f, 0x5e, 0x5d, 0x5d, 0x5c, 0x5b, 0x5a, 0x59, 0x58, 0x57, 0x56, 0x55,
  0x54, 0x53, 0x53, 0x52, 0x51, 0x50, 0x4f, 0x4e, 0x4d, 0x4d, 0x4c, 0x4b, 0x4a, 0x49, 0x48, 0x48,
  0x47, 0x46, 0x45, 0x44, 0x43, 0x43, 0x42, 0x41, 0x40, 0x3f, 0x3f, 0x3e, 0x3d, 0x3c, 0x3c, 0x3b,
  0x3a, 0x39, 0x39, 0x38, 0x37, 0x36, 0x36, 0x35, 0x34, 0x33, 0x33, 0x32, 0x31, 0x31, 0x30, 0x2f,
  0x2e, 0x2e, 0x2d, 0x2c, 0x2c, 0x2b, 0x2a, 0x2a, 0x29, 0x28, 0x28, 0x27, 0x26, 0x26, 0x25, 0x24,
  0x24, 0x23, 0x22, 0x22, 0x21, 0x20, 0x20, 0x1f, 0x1e, 0x1e, 0x1d, 0x1d, 0x1c, 0x1b, 0x1b, 0x1a,
  0x19, 0x19, 0x18, 0x18, 0x17, 0x16, 0x16, 0x15, 0x15, 0x14, 0x14, 0x13, 0x12, 0x12, 0x11, 0x11,
  0x10, 0x0f, 0x0f, 0x0e, 0x0e, 0x0d, 0x0d, 0x0c, 0x0c, 0x0b, 0x0a, 0x0a, 0x09, 0x09, 0x08, 0x08,
  0x07, 0x07, 0x06, 0x06, 0x05, 0x05, 0x04, 0x04, 0x03, 0x03, 0x02, 0x02, 0x01, 0x01, 0x00, 0x00,
  0x00,
]);

export const GTE_MODEL_VALUES = Object.freeze({
  commandCyclesSource: 'PSX-SPX / DuckStation gte.cpp CyclesOf() / PsxEmu psxemu-gte.cpp; unknown opcode 1 cycle',
  unrTableSource: 'PSX-SPX GTE divide notes / DuckStation gte.cpp kUnrTable (257 bytes)',
  arithmeticSource: 'DuckStation gte.cpp and PsxEmu psxemu-gte.cpp (amidog psxtest_gte-compatible)',
  register15Read: '0 per round-43 requirement (PSX-SPX mirrors SXYP/SXY2; write still pushes SXY FIFO)',
  register28Read: '0 per round-43 requirement (PSX-SPX returns packed IRGB from IR1-3; write expands IRGB)',
  register29Read: '0 per round-43 requirement (PSX-SPX returns packed ORGB from IR1-3; write ignored)',
  register31Read: 'last GTE command cycles per round-43 requirement (LZCR available through readLzcr())',
  unknownCommand: 'no register changes, FLAG cleared, one cycle (PsxEmu model)',
  cpuTiming: 'COP2 command runs synchronously in one CPU step; no GTE command stall pipeline',
});

const MAC_MAX = 2 ** 43 - 1;
const MAC_MIN = -(2 ** 43);
const MAC_MOD = 2 ** 44;
const MAC_HALF = 2 ** 43;
const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

function s16(value) {
  return (value << 16) >> 16;
}

function s32(value) {
  return value | 0;
}

function u32(value) {
  return value >>> 0;
}

/** C/C++ int64 arithmetic right shift for positive shift counts. */
function shiftRight(value, shift) {
  return Math.floor(value / 2 ** shift);
}

/** Wrap a number to signed 44-bit (the GTE MAC1-MAC3 accumulator width). */
function wrapSigned44(value) {
  let wrapped = value % MAC_MOD;
  if (wrapped < 0) wrapped += MAC_MOD;
  if (wrapped >= MAC_HALF) wrapped -= MAC_MOD;
  return wrapped;
}

function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function leadingCount(value) {
  const word = value >>> 0;
  const bits = (word & 0x80000000) !== 0 ? (~word) >>> 0 : word;
  if (bits === 0) return 32;
  return Math.clz32(bits);
}

export class PsxGte extends CpuBase {
  constructor() {
    super();
    this.data = new Uint32Array(GTE_DATA_REGISTER_COUNT);
    this.control = new Uint32Array(GTE_CONTROL_REGISTER_COUNT);
    this.reset();
  }

  reset() {
    this.data.fill(0);
    this.control.fill(0);
    this.flag = 0;
    this.lastCycles = 0;
    this.lzcs = 0;
    this.lzcr = 32;
    this.commands = 0;
    this.unknownCommands = 0;
    this.lastCommand = 0;
    this.lastCommandOpcode = 0;
    this.cpu = null;
    this.nclipCommands = 0;
    this.backfacesRejected = 0;
    this.nclipZero = 0;
    this.nclipKept = 0;
  }

  /** Runtime NCLIP statistics (Round 46 debug values; stored in the System debug block). */
  getNclipCounters() {
    return {
      nclipCommands: this.nclipCommands,
      backfacesRejected: this.backfacesRejected,
      nclipZero: this.nclipZero,
      nclipKept: this.nclipKept,
    };
  }

  setNclipCounters(counters = {}) {
    const value = (raw) => Math.max(0, Math.trunc(Number(raw) || 0));
    this.nclipCommands = value(counters.nclipCommands);
    this.backfacesRejected = value(counters.backfacesRejected);
    this.nclipZero = value(counters.nclipZero);
    this.nclipKept = value(counters.nclipKept);
  }

  attachCpu(cpu) {
    this.cpu = cpu ?? null;
  }

  // -------------------------------------------------------------------------
  // FLAG helpers

  clearFlag() {
    this.flag = 0;
  }

  updateFlagError() {
    if ((this.flag & GTE_FLAG_ERROR_MASK) !== 0) this.flag = (this.flag | GTE_FLAG.ERROR) >>> 0;
    else this.flag = (this.flag & 0x7fffffff) >>> 0;
  }

  checkMac(index, value) {
    if (value > MAC_MAX) this.flag = (this.flag | (GTE_FLAG.MAC1_POSITIVE >>> (index - 1))) >>> 0;
    else if (value < MAC_MIN) this.flag = (this.flag | (GTE_FLAG.MAC1_NEGATIVE >>> (index - 1))) >>> 0;
    return wrapSigned44(value);
  }

  checkMac0(value) {
    if (value > INT32_MAX) this.flag = (this.flag | GTE_FLAG.MAC0_POSITIVE) >>> 0;
    else if (value < INT32_MIN) this.flag = (this.flag | GTE_FLAG.MAC0_NEGATIVE) >>> 0;
    return s32(value);
  }

  saturateIr(index, value, lm) {
    const minimum = lm ? 0 : -0x8000;
    if (value > 0x7fff) {
      this.flag = (this.flag | (GTE_FLAG.IR1_SATURATED >>> (index - 1))) >>> 0;
      return 0x7fff;
    }
    if (value < minimum) {
      this.flag = (this.flag | (GTE_FLAG.IR1_SATURATED >>> (index - 1))) >>> 0;
      return minimum;
    }
    return value;
  }

  saturateIr0(value) {
    if (value < 0) {
      this.flag = (this.flag | GTE_FLAG.IR0_SATURATED) >>> 0;
      return 0;
    }
    if (value > 0x1000) {
      this.flag = (this.flag | GTE_FLAG.IR0_SATURATED) >>> 0;
      return 0x1000;
    }
    return value;
  }

  saturateColour(index, value) {
    if (value < 0) {
      this.flag = (this.flag | (GTE_FLAG.COLOR_R_SATURATED >>> (index - 1))) >>> 0;
      return 0;
    }
    if (value > 0xff) {
      this.flag = (this.flag | (GTE_FLAG.COLOR_R_SATURATED >>> (index - 1))) >>> 0;
      return 0xff;
    }
    return value;
  }

  saturateSz3(value) {
    if (value < 0) {
      this.flag = (this.flag | GTE_FLAG.SZ3_OTZ_SATURATED) >>> 0;
      return 0;
    }
    if (value > 0xffff) {
      this.flag = (this.flag | GTE_FLAG.SZ3_OTZ_SATURATED) >>> 0;
      return 0xffff;
    }
    return value;
  }

  saturateScreenX(value) {
    if (value < -0x400) {
      this.flag = (this.flag | GTE_FLAG.SX2_SATURATED) >>> 0;
      return -0x400;
    }
    if (value > 0x3ff) {
      this.flag = (this.flag | GTE_FLAG.SX2_SATURATED) >>> 0;
      return 0x3ff;
    }
    return value;
  }

  saturateScreenY(value) {
    if (value < -0x400) {
      this.flag = (this.flag | GTE_FLAG.SY2_SATURATED) >>> 0;
      return -0x400;
    }
    if (value > 0x3ff) {
      this.flag = (this.flag | GTE_FLAG.SY2_SATURATED) >>> 0;
      return 0x3ff;
    }
    return value;
  }

  // -------------------------------------------------------------------------
  // Perspective divide: UNR Newton-Raphson reciprocal, not a real division.

  unrDivide(numerator, denominator) {
    const lhs = numerator & 0xffff;
    const rhs = denominator & 0xffff;
    if (rhs * 2 <= lhs) {
      this.flag = (this.flag | GTE_FLAG.DIVIDE_OVERFLOW) >>> 0;
      return 0x1ffff;
    }
    const shift = Math.clz32(rhs) - 16;
    const n = lhs * 2 ** shift;
    const d = (rhs * 2 ** shift) >>> 0;
    const u = GTE_UNR_TABLE[(d - 0x7fc0) >> 7] + 0x101;
    const d1 = shiftRight(0x2000080 - d * u, 8);
    const d2 = shiftRight(0x80 + d1 * u, 8);
    const result = shiftRight(n * d2 + 0x8000, 16);
    return Math.min(0x1ffff, result);
  }

  // -------------------------------------------------------------------------
  // Register access

  /** Internal IR helper: index 0..3 maps to data register 8..11. */
  getIr(index) {
    return s16(this.data[8 + index] & 0xffff);
  }

  setIrRaw(index, value) {
    this.data[8 + index] = u32(value);
  }

  setIr(index, value, lm) {
    this.setIrRaw(index, this.saturateIr(index, value, lm));
  }

  getMac(index) {
    return s32(this.data[24 + index]);
  }

  setMac(index, value) {
    this.data[24 + index] = u32(s32(value));
  }

  getVector(index) {
    if (index < 3) {
      const xy = this.data[index * 2];
      const z = this.data[index * 2 + 1];
      return [s16(xy & 0xffff), s16((xy >>> 16) & 0xffff), s16(z & 0xffff)];
    }
    return [this.getIr(1), this.getIr(2), this.getIr(3)];
  }

  getRgbc() {
    const word = this.data[6];
    return [word & 0xff, (word >>> 8) & 0xff, (word >>> 16) & 0xff, (word >>> 24) & 0xff];
  }

  getSxy(index) {
    const word = this.data[12 + index];
    return [s16(word & 0xffff), s16((word >>> 16) & 0xffff)];
  }

  pushSxy(x, y) {
    this.data[12] = this.data[13];
    this.data[13] = this.data[14];
    this.data[14] = u32(((x & 0xffff) | ((y & 0xffff) << 16)) >>> 0);
  }

  pushSz(value) {
    this.data[16] = this.data[17];
    this.data[17] = this.data[18];
    this.data[18] = this.data[19];
    this.data[19] = u32(value & 0xffff);
  }

  pushRgb(r, g, b) {
    const code = (this.data[6] >>> 24) & 0xff;
    this.data[20] = this.data[21];
    this.data[21] = this.data[22];
    this.data[22] = u32((r & 0xff) | ((g & 0xff) << 8) | ((b & 0xff) << 16) | (code << 24));
  }

  /**
   * Read a GTE data register (0..31).
   * Round-43 overrides: 15, 28 and 29 read 0; 31 returns the last command's
   * cycle count.
   */
  readDataRegister(index) {
    const reg = index & 31;
    switch (reg) {
      case 15:
      case 28:
      case 29:
        return 0;
      case 31:
        return this.lastCycles >>> 0;
      case 7:
        return (this.data[7] & 0xffff) >>> 0;
      case 1:
      case 3:
      case 5:
      case 8:
      case 9:
      case 10:
      case 11:
        return u32(s16(this.data[reg] & 0xffff));
      default:
        return this.data[reg] >>> 0;
    }
  }

  writeDataRegister(index, value) {
    const reg = index & 31;
    const word = u32(value);
    switch (reg) {
      case 1:
      case 3:
      case 5:
      case 8:
      case 9:
      case 10:
      case 11:
        this.data[reg] = u32(s16(word & 0xffff));
        return;
      case 15: {
        const x = s16(word & 0xffff);
        const y = s16((word >>> 16) & 0xffff);
        this.pushSxy(x, y);
        return;
      }
      case 28: {
        const red = word & 0x1f;
        const green = (word >>> 5) & 0x1f;
        const blue = (word >>> 10) & 0x1f;
        this.data[9] = u32(red * 0x80);
        this.data[10] = u32(green * 0x80);
        this.data[11] = u32(blue * 0x80);
        return;
      }
      case 29:
        return;
      case 30:
        this.data[30] = word;
        this.lzcs = word;
        this.lzcr = leadingCount(word);
        return;
      case 31:
        return;
      case 7:
      case 16:
      case 17:
      case 18:
      case 19:
        this.data[reg] = u32(word & 0xffff);
        return;
      default:
        this.data[reg] = word;
    }
  }

  readLzcr() {
    return this.lzcr >>> 0;
  }

  getInt32Control(index) {
    return s32(this.control[index]);
  }

  getInt16Control(index) {
    return s16(this.control[index] & 0xffff);
  }

  readControlRegister(index) {
    const reg = index & 31;
    if (reg === 31) return this.flag >>> 0;
    switch (reg) {
      case 4:
      case 12:
      case 20:
      case 26:
      case 27:
      case 29:
      case 30:
        return u32(s16(this.control[reg] & 0xffff));
      default:
        return this.control[reg] >>> 0;
    }
  }

  writeControlRegister(index, value) {
    const reg = index & 31;
    const word = u32(value);
    if (reg === 31) {
      this.flag = (word & GTE_FLAG_WRITE_MASK) >>> 0;
      this.updateFlagError();
      return;
    }
    switch (reg) {
      case 4:
      case 12:
      case 20:
      case 26:
      case 27:
      case 29:
      case 30:
        this.control[reg] = u32(s16(word & 0xffff));
        return;
      default:
        this.control[reg] = word;
    }
  }

  // -------------------------------------------------------------------------
  // Matrix/vector helpers

  getMatrix(index) {
    if (index === 0) {
      return [
        [this.getInt16Control(0), s16(this.control[0] >>> 16), this.getInt16Control(1)],
        [s16(this.control[1] >>> 16), this.getInt16Control(2), s16(this.control[2] >>> 16)],
        [this.getInt16Control(3), s16(this.control[3] >>> 16), this.getInt16Control(4)],
      ];
    }
    if (index === 1) {
      return [
        [this.getInt16Control(8), s16(this.control[8] >>> 16), this.getInt16Control(9)],
        [s16(this.control[9] >>> 16), this.getInt16Control(10), s16(this.control[10] >>> 16)],
        [this.getInt16Control(11), s16(this.control[11] >>> 16), this.getInt16Control(12)],
      ];
    }
    if (index === 2) {
      return [
        [this.getInt16Control(16), s16(this.control[16] >>> 16), this.getInt16Control(17)],
        [s16(this.control[17] >>> 16), this.getInt16Control(18), s16(this.control[18] >>> 16)],
        [this.getInt16Control(19), s16(this.control[19] >>> 16), this.getInt16Control(20)],
      ];
    }
    const rgbc = this.getRgbc();
    const rt13 = this.getMatrix(0)[0][2];
    const rt22 = this.getMatrix(0)[1][1];
    return [
      [s16(-rgbc[0] * 16), s16(rgbc[0] * 16), this.getIr(0)],
      [rt13, rt13, rt13],
      [rt22, rt22, rt22],
    ];
  }

  getTranslation(index) {
    if (index === 0) return [this.getInt32Control(5), this.getInt32Control(6), this.getInt32Control(7)];
    if (index === 1) return [this.getInt32Control(13), this.getInt32Control(14), this.getInt32Control(15)];
    if (index === 2) return [this.getInt32Control(21), this.getInt32Control(22), this.getInt32Control(23)];
    return [0, 0, 0];
  }

  translatedDot(index, translation, row, vector) {
    let sum = this.checkMac(index, translation * 4096 + row[0] * vector[0]);
    sum = this.checkMac(index, sum + row[1] * vector[1]);
    return sum + row[2] * vector[2];
  }

  setMacAndIr(index, value, sf, lm) {
    const wrapped = this.checkMac(index, value);
    const shifted = s32(shiftRight(wrapped, sf));
    this.setMac(index, shifted);
    this.setIr(index, shifted, lm);
  }

  setMacAndIr3(x, y, z, sf, lm) {
    this.setMacAndIr(1, x, sf, lm);
    this.setMacAndIr(2, y, sf, lm);
    this.setMacAndIr(3, z, sf, lm);
  }

  multiplyMatrixByVector(matrixIndex, vector, translationIndex, sf, lm) {
    const matrix = this.getMatrix(matrixIndex);
    const translation = this.getTranslation(translationIndex);
    const values = [0, 0, 0];
    for (let row = 0; row < 3; row++) {
      values[row] = this.translatedDot(row + 1, translation[row], matrix[row], vector);
    }
    this.setMacAndIr3(values[0], values[1], values[2], sf, lm);
  }

  pushColourFromMac(lm) {
    const r = this.saturateColour(1, shiftRight(this.getMac(1), 4));
    const g = this.saturateColour(2, shiftRight(this.getMac(2), 4));
    const b = this.saturateColour(3, shiftRight(this.getMac(3), 4));
    this.pushRgb(r, g, b);
    this.setIr(1, this.getMac(1), lm);
    this.setIr(2, this.getMac(2), lm);
    this.setIr(3, this.getMac(3), lm);
  }

  interpolateFarColour(x, y, z, sf, lm) {
    const fc = [this.getInt32Control(21), this.getInt32Control(22), this.getInt32Control(23)];
    const source = [x, y, z];
    const diff = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      const difference = this.checkMac(i + 1, fc[i] * 4096 - source[i]);
      const shifted = s32(shiftRight(difference, sf));
      // The difference IR is always saturated with lm forced off.
      diff[i] = this.saturateIr(i + 1, shifted, false);
    }
    for (let i = 0; i < 3; i++) {
      const value = this.checkMac(i + 1, diff[i] * this.getIr(0) + source[i]);
      this.setMac(i + 1, s32(shiftRight(value, sf)));
    }
  }

  depthCue(r, g, b, sf, lm) {
    this.interpolateFarColour(r * 65536, g * 65536, b * 65536, sf, lm);
    this.pushColourFromMac(lm);
  }

  // -------------------------------------------------------------------------
  // Commands

  rtps(vectorIndex, computeIr0, sf, lm) {
    const vector = this.getVector(vectorIndex);
    const matrix = this.getMatrix(0);
    const translation = this.getTranslation(0);
    const x = this.checkMac(1, this.translatedDot(1, translation[0], matrix[0], vector));
    const y = this.checkMac(2, this.translatedDot(2, translation[1], matrix[1], vector));
    const z = this.checkMac(3, this.translatedDot(3, translation[2], matrix[2], vector));

    this.setMac(1, s32(shiftRight(x, sf)));
    this.setMac(2, s32(shiftRight(y, sf)));
    this.setMac(3, s32(shiftRight(z, sf)));

    this.setIr(1, this.getMac(1), lm);
    this.setIr(2, this.getMac(2), lm);

    // IR3 flag is always judged on the sf=12 shift; the stored IR3 uses sf/lm.
    const zShifted = s32(shiftRight(z, 12));
    if (zShifted < -0x8000 || zShifted > 0x7fff) {
      this.flag = (this.flag | GTE_FLAG.IR3_SATURATED) >>> 0;
    }
    const minimum = lm ? 0 : -0x8000;
    this.setIrRaw(3, clamp(this.getMac(3), minimum, 0x7fff));

    const sz3 = this.saturateSz3(zShifted);
    this.pushSz(sz3);
    const divided = this.unrDivide(this.control[26] & 0xffff, this.data[19] & 0xffff);

    const sx = divided * this.getIr(1) + this.getInt32Control(24);
    const sy = divided * this.getIr(2) + this.getInt32Control(25);
    this.checkMac0(sx);
    this.checkMac0(sy);
    const screenX = this.saturateScreenX(s32(shiftRight(sx, 16)));
    const screenY = this.saturateScreenY(s32(shiftRight(sy, 16)));
    this.pushSxy(screenX, screenY);

    if (computeIr0) {
      const depth = divided * this.getInt16Control(27) + this.getInt32Control(28);
      this.setMac(0, this.checkMac0(depth));
      this.setIrRaw(0, this.saturateIr0(s32(shiftRight(depth, 12))));
    }
  }

  rtpt(sf, lm) {
    this.rtps(0, false, sf, lm);
    this.rtps(1, false, sf, lm);
    this.rtps(2, true, sf, lm);
  }

  nclip() {
    const p0 = this.getSxy(0);
    const p1 = this.getSxy(1);
    const p2 = this.getSxy(2);
    const area =
      p0[0] * p1[1] + p1[0] * p2[1] + p2[0] * p0[1] -
      p0[0] * p2[1] - p1[0] * p0[1] - p2[0] * p1[1];
    this.setMac(0, this.checkMac0(area));
    const mac0 = this.data[24] | 0;
    this.nclipCommands += 1;
    if (mac0 < 0) this.backfacesRejected += 1;
    else if (mac0 === 0) this.nclipZero += 1;
    else this.nclipKept += 1;
  }

  avsz3() {
    const sum = this.getInt16Control(29) *
      ((this.data[17] & 0xffff) + (this.data[18] & 0xffff) + (this.data[19] & 0xffff));
    this.setMac(0, this.checkMac0(sum));
    this.data[7] = this.saturateSz3(s32(shiftRight(sum, 12)));
  }

  avsz4() {
    const sum = this.getInt16Control(30) *
      ((this.data[16] & 0xffff) + (this.data[17] & 0xffff) +
       (this.data[18] & 0xffff) + (this.data[19] & 0xffff));
    this.setMac(0, this.checkMac0(sum));
    this.data[7] = this.saturateSz3(s32(shiftRight(sum, 12)));
  }

  mvmva(command, sf, lm) {
    const matrixIndex = (command >>> 17) & 3;
    const vectorIndex = (command >>> 15) & 3;
    const translationIndex = (command >>> 13) & 3;
    const matrix = this.getMatrix(matrixIndex);
    const vector = this.getVector(vectorIndex);

    if (translationIndex === 2) {
      // cv=2 (FC translation) hardware bug: translation + first product are
      // checked and affect IR/FLAG, then discarded; only products 2 and 3 are kept.
      const translation = this.getTranslation(2);
      for (let row = 0; row < 3; row++) {
        const discarded = translation[row] * 4096 + matrix[row][0] * vector[0];
        const wrapped = this.checkMac(row + 1, discarded);
        const shifted = s32(shiftRight(wrapped, sf));
        this.setIr(row + 1, shifted, false);
      }
      const values = [0, 0, 0];
      for (let row = 0; row < 3; row++) {
        values[row] = matrix[row][1] * vector[1] + matrix[row][2] * vector[2];
      }
      this.setMacAndIr3(values[0], values[1], values[2], sf, lm);
      return;
    }

    const translation = this.getTranslation(translationIndex);
    const values = [0, 0, 0];
    for (let row = 0; row < 3; row++) {
      values[row] = this.translatedDot(row + 1, translation[row], matrix[row], vector);
    }
    this.setMacAndIr3(values[0], values[1], values[2], sf, lm);
  }

  op(sf, lm) {
    const matrix = this.getMatrix(0);
    const d1 = matrix[0][0];
    const d2 = matrix[1][1];
    const d3 = matrix[2][2];
    const ir1 = this.getIr(1);
    const ir2 = this.getIr(2);
    const ir3 = this.getIr(3);
    this.setMacAndIr3(
      d2 * ir3 - d3 * ir2,
      d3 * ir1 - d1 * ir3,
      d1 * ir2 - d2 * ir1,
      sf,
      lm,
    );
  }

  sqr(sf, lm) {
    const ir1 = this.getIr(1);
    const ir2 = this.getIr(2);
    const ir3 = this.getIr(3);
    this.setMacAndIr3(ir1 * ir1, ir2 * ir2, ir3 * ir3, sf, lm);
  }

  gpf(sf, lm) {
    const ir0 = this.getIr(0);
    this.setMacAndIr3(ir0 * this.getIr(1), ir0 * this.getIr(2), ir0 * this.getIr(3), sf, lm);
    this.pushColourFromMac(lm);
  }

  gpl(sf, lm) {
    const ir0 = this.getIr(0);
    const values = [];
    for (let i = 1; i <= 3; i++) {
      values.push(this.getMac(i) * 2 ** sf + ir0 * this.getIr(i));
    }
    this.setMacAndIr3(values[0], values[1], values[2], sf, lm);
    this.pushColourFromMac(lm);
  }

  ncs(vectorIndex, sf, lm) {
    this.multiplyMatrixByVector(1, this.getVector(vectorIndex), 3, sf, lm);
    const light = [this.getIr(1), this.getIr(2), this.getIr(3)];
    this.multiplyMatrixByVector(2, light, 1, sf, lm);
    this.pushColourFromMac(lm);
  }

  nct(sf, lm) {
    this.ncs(0, sf, lm);
    this.ncs(1, sf, lm);
    this.ncs(2, sf, lm);
  }

  nccs(vectorIndex, sf, lm) {
    this.multiplyMatrixByVector(1, this.getVector(vectorIndex), 3, sf, lm);
    const light = [this.getIr(1), this.getIr(2), this.getIr(3)];
    this.multiplyMatrixByVector(2, light, 1, sf, lm);
    const rgbc = this.getRgbc();
    this.setMacAndIr3(
      rgbc[0] * this.getIr(1) * 16,
      rgbc[1] * this.getIr(2) * 16,
      rgbc[2] * this.getIr(3) * 16,
      sf,
      lm,
    );
    this.pushColourFromMac(lm);
  }

  ncct(sf, lm) {
    this.nccs(0, sf, lm);
    this.nccs(1, sf, lm);
    this.nccs(2, sf, lm);
  }

  ncds(vectorIndex, sf, lm) {
    this.multiplyMatrixByVector(1, this.getVector(vectorIndex), 3, sf, lm);
    const light = [this.getIr(1), this.getIr(2), this.getIr(3)];
    this.multiplyMatrixByVector(2, light, 1, sf, lm);
    const rgbc = this.getRgbc();
    this.interpolateFarColour(
      rgbc[0] * this.getIr(1) * 16,
      rgbc[1] * this.getIr(2) * 16,
      rgbc[2] * this.getIr(3) * 16,
      sf,
      lm,
    );
    this.pushColourFromMac(lm);
  }

  ncdt(sf, lm) {
    this.ncds(0, sf, lm);
    this.ncds(1, sf, lm);
    this.ncds(2, sf, lm);
  }

  cc(sf, lm) {
    const source = [this.getIr(1), this.getIr(2), this.getIr(3)];
    this.multiplyMatrixByVector(2, source, 1, sf, lm);
    const rgbc = this.getRgbc();
    this.setMacAndIr3(
      rgbc[0] * this.getIr(1) * 16,
      rgbc[1] * this.getIr(2) * 16,
      rgbc[2] * this.getIr(3) * 16,
      sf,
      lm,
    );
    this.pushColourFromMac(lm);
  }

  cdp(sf, lm) {
    const source = [this.getIr(1), this.getIr(2), this.getIr(3)];
    this.multiplyMatrixByVector(2, source, 1, sf, lm);
    const rgbc = this.getRgbc();
    this.interpolateFarColour(
      rgbc[0] * this.getIr(1) * 16,
      rgbc[1] * this.getIr(2) * 16,
      rgbc[2] * this.getIr(3) * 16,
      sf,
      lm,
    );
    this.pushColourFromMac(lm);
  }

  dpcs(sf, lm) {
    const rgbc = this.getRgbc();
    this.depthCue(rgbc[0], rgbc[1], rgbc[2], sf, lm);
  }

  dpct(sf, lm) {
    for (let i = 0; i < 3; i++) {
      const word = this.data[20];
      this.depthCue(word & 0xff, (word >>> 8) & 0xff, (word >>> 16) & 0xff, sf, lm);
    }
  }

  dcpl(sf, lm) {
    const rgbc = this.getRgbc();
    this.interpolateFarColour(
      rgbc[0] * this.getIr(1) * 16,
      rgbc[1] * this.getIr(2) * 16,
      rgbc[2] * this.getIr(3) * 16,
      sf,
      lm,
    );
    this.pushColourFromMac(lm);
  }

  intpl(sf, lm) {
    this.interpolateFarColour(
      this.getIr(1) * 4096,
      this.getIr(2) * 4096,
      this.getIr(3) * 4096,
      sf,
      lm,
    );
    this.pushColourFromMac(lm);
  }

  // -------------------------------------------------------------------------
  // Dispatch

  getCommandCycles(opcode) {
    return GTE_COMMAND_CYCLES[opcode & 0x3f] ?? 1;
  }

  executeCommand(command) {
    const word = Number(command) & 0x01ffffff;
    const opcode = word & 0x3f;
    const sf = (word & (1 << 19)) !== 0 ? 12 : 0;
    const lm = (word & (1 << 10)) !== 0;
    this.lastCommand = word;
    this.lastCommandOpcode = opcode;
    this.lastCycles = this.getCommandCycles(opcode);
    this.flag = 0;
    this.commands += 1;

    switch (opcode) {
      case GTE_COMMAND.RTPS: this.rtps(0, true, sf, lm); break;
      case GTE_COMMAND.RTPT: this.rtpt(sf, lm); break;
      case GTE_COMMAND.MVMVA: this.mvmva(word, sf, lm); break;
      case GTE_COMMAND.NCLIP: this.nclip(); break;
      case GTE_COMMAND.AVSZ3: this.avsz3(); break;
      case GTE_COMMAND.AVSZ4: this.avsz4(); break;
      case GTE_COMMAND.OP: this.op(sf, lm); break;
      case GTE_COMMAND.DPCS: this.dpcs(sf, lm); break;
      case GTE_COMMAND.INTPL: this.intpl(sf, lm); break;
      case GTE_COMMAND.DCPL: this.dcpl(sf, lm); break;
      case GTE_COMMAND.DPCT: this.dpct(sf, lm); break;
      case GTE_COMMAND.NCDS: this.ncds(0, sf, lm); break;
      case GTE_COMMAND.NCDT: this.ncdt(sf, lm); break;
      case GTE_COMMAND.NCCS: this.nccs(0, sf, lm); break;
      case GTE_COMMAND.NCCT: this.ncct(sf, lm); break;
      case GTE_COMMAND.CDP: this.cdp(sf, lm); break;
      case GTE_COMMAND.CC: this.cc(sf, lm); break;
      case GTE_COMMAND.NCS: this.ncs(0, sf, lm); break;
      case GTE_COMMAND.NCT: this.nct(sf, lm); break;
      case GTE_COMMAND.SQR: this.sqr(sf, lm); break;
      case GTE_COMMAND.GPF: this.gpf(sf, lm); break;
      case GTE_COMMAND.GPL: this.gpl(sf, lm); break;
      default:
        this.unknownCommands += 1;
        break;
    }
    this.updateFlagError();
    return GTE_COMMAND_CYCLES[opcode] !== undefined;
  }

  execute(command) {
    return this.executeCommand(command);
  }

  getCommandCyclesLast() {
    return this.lastCycles >>> 0;
  }

  // -------------------------------------------------------------------------
  // Save state (versioned block, like the SPU block)

  saveState() {
    const controlSnapshot = Array.from(this.control, (value) => value >>> 0);
    controlSnapshot[31] = this.flag >>> 0;
    return {
      system: GTE_SAVE_STATE_SYSTEM,
      block: GTE_SAVE_STATE_BLOCK,
      version: GTE_SAVE_STATE_VERSION,
      state: {
        data: Array.from(this.data, (value) => value >>> 0),
        control: controlSnapshot,
        flag: this.flag >>> 0,
        lastCycles: this.lastCycles >>> 0,
        lzcs: this.lzcs >>> 0,
        lzcr: this.lzcr >>> 0,
        commands: this.commands,
        unknownCommands: this.unknownCommands,
        lastCommand: this.lastCommand >>> 0,
        lastCommandOpcode: this.lastCommandOpcode & 0x3f,
      },
    };
  }

  loadState(block) {
    if (!block || typeof block !== 'object') return false;
    const blockName = typeof block.block === 'string' ? block.block.toLowerCase() : '';
    if (blockName && blockName !== GTE_SAVE_STATE_BLOCK && blockName !== 'psx_gte' && blockName !== 'gte') {
      throw new RangeError(`Unsupported PSX save-state block '${block.block}' for GTE`);
    }
    const version = Number(block.version ?? 0);
    if (version > GTE_SAVE_STATE_VERSION) {
      throw new RangeError(`Unsupported GTE save-state version ${version} (max ${GTE_SAVE_STATE_VERSION})`);
    }
    const state = block.state && typeof block.state === 'object' ? block.state : block;
    if (!state || typeof state !== 'object') return false;

    this.reset();
    if (Array.isArray(state.data)) {
      for (let i = 0; i < GTE_DATA_REGISTER_COUNT && i < state.data.length; i++) {
        this.data[i] = u32(state.data[i]);
      }
    }
    if (Array.isArray(state.control)) {
      for (let i = 0; i < GTE_CONTROL_REGISTER_COUNT && i < state.control.length; i++) {
        this.control[i] = u32(state.control[i]);
      }
      // Normalize special control registers on load so partial/legacy blocks
      // cannot leave out-of-range values in fields that are 16-bit on hardware.
      for (const reg of [4, 12, 20, 26, 27, 29, 30]) {
        this.control[reg] = u32(s16(this.control[reg] & 0xffff));
      }
    }
    this.flag = u32(state.flag ?? state.control?.[31] ?? 0) & GTE_FLAG_WRITE_MASK;
    if (state.flag === undefined && Array.isArray(state.control) && state.control.length > 31) {
      this.flag = u32(state.control[31]) & GTE_FLAG_WRITE_MASK;
    } else {
      this.updateFlagError();
    }
    this.lastCycles = u32(state.lastCycles ?? 0);
    this.lzcs = u32(state.lzcs ?? this.data[30]);
    this.lzcr = state.lzcr !== undefined ? u32(state.lzcr) : leadingCount(this.lzcs);
    this.commands = Number(state.commands ?? 0);
    this.unknownCommands = Number(state.unknownCommands ?? 0);
    this.lastCommand = u32(state.lastCommand ?? 0);
    this.lastCommandOpcode = (state.lastCommandOpcode ?? 0) & 0x3f;
    this.data[31] = 0;
    // Re-evaluate bit 31 from the sticky error bits (bit 31 is never stored as
    // an independent bit in hardware).
    this.flag = u32(this.flag & GTE_FLAG_WRITE_MASK);
    this.updateFlagError();
    return true;
  }
}

export { PsxGte as Gte };
export default PsxGte;
