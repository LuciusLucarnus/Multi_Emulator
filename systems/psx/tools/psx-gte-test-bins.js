#!/usr/bin/env node
/**
 * Builds PolyCore's Round-43 PSX GTE test programs into tests/psx/programs/*.hex.
 *
 * Every program is a self-checking MIPS R3000A program: it loads GTE registers
 * through MTC2/CTC2, executes COP2 commands, reads results with MFC2/CFC2 and
 * writes a bitmask of passed checks to 8001F000h plus marker 600Dh to
 * 8001F004h. Register/FLAG snapshots are logged at 8001F010h+ for the
 * round43-programs test. All expected values are derived from the PSX-SPX
 * formulas and the DuckStation/PsxEmu test cases (see systems/psx/README.md).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assembleMips } from './asm-mips.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
export const ROUND43_OUT_DIR = join(ROOT, 'tests', 'psx', 'programs');
export const ROUND43_ORIGIN = 0x80000000;
export const ROUND43_LOG_BASE = 0x8001f000;

const pack16 = (low, high) => (((low & 0xffff) | ((high & 0xffff) << 16)) >>> 0);

const D = {
  VXY0: 0, VZ0: 1, VXY1: 2, VZ1: 3, VXY2: 4, VZ2: 5, RGBC: 6, OTZ: 7,
  IR0: 8, IR1: 9, IR2: 10, IR3: 11,
  SXY0: 12, SXY1: 13, SXY2: 14, SXYP: 15,
  SZ0: 16, SZ1: 17, SZ2: 18, SZ3: 19,
  RGB0: 20, RGB1: 21, RGB2: 22, RES1: 23,
  MAC0: 24, MAC1: 25, MAC2: 26, MAC3: 27,
  IRGB: 28, ORGB: 29, LZCS: 30, LZCR: 31,
};

const C = {
  RT11_RT12: 0, RT13_RT21: 1, RT22_RT23: 2, RT31_RT32: 3, RT33: 4,
  TRX: 5, TRY: 6, TRZ: 7,
  L11_L12: 8, L13_L21: 9, L22_L23: 10, L31_L32: 11, L33: 12,
  RBK: 13, GBK: 14, BBK: 15,
  LR1_LR2: 16, LR3_LG1: 17, LG2_LG3: 18, LB1_LB2: 19, LB3: 20,
  RFC: 21, GFC: 22, BFC: 23,
  OFX: 24, OFY: 25, H: 26, DQA: 27, DQB: 28, ZSF3: 29, ZSF4: 30, FLAG: 31,
};

const OP = {
  RTPS: 0x01, NCLIP: 0x06, OP: 0x0c, DPCS: 0x10, INTPL: 0x11, MVMVA: 0x12,
  NCDS: 0x13, CDP: 0x14, NCDT: 0x16, NCCS: 0x1b, CC: 0x1c, NCS: 0x1e,
  NCT: 0x20, SQR: 0x28, DCPL: 0x29, DPCT: 0x2a, AVSZ3: 0x2d, AVSZ4: 0x2e,
  RTPT: 0x30, GPF: 0x3d, GPL: 0x3e, NCCT: 0x3f,
};

function command(op, { sf = false, lm = false, mx = 0, v = 0, tx = 0, fake = 0 } = {}) {
  return (
    (op & 0x3f) |
    (sf ? 1 << 19 : 0) |
    (lm ? 1 << 10 : 0) |
    ((mx & 3) << 17) |
    ((v & 3) << 15) |
    ((tx & 3) << 13) |
    (fake & 0x01f00000)
  ) >>> 0;
}

function hex32(value) {
  return `0x${(Number(value) >>> 0).toString(16).padStart(8, '0')}`;
}

class Builder {
  constructor(name) {
    this.name = name;
    this.lines = [];
    this.checks = 0;
    this.logOffset = 0x10;
    this.logs = {};
  }

  emit(line) {
    this.lines.push(line);
  }

  li(reg, value) {
    this.emit(`  li ${reg}, ${hex32(value)}`);
  }

  setD(reg, value) {
    this.li('$t0', value);
    this.emit(`  mtc2 $t0, $${reg}`);
  }

  setC(reg, value) {
    this.li('$t0', value);
    this.emit(`  ctc2 $t0, $${reg}`);
  }

  cmd(word, comment = '') {
    this.emit(`  cop2 ${hex32(word)}${comment ? ` ; ${comment}` : ''}`);
  }

  _check(reg, expected, kind, mask = 0xffffffff) {
    if (this.checks >= 32) throw new Error(`${this.name}: more than 32 checks`);
    const bit = this.checks++;
    const masked = (Number(expected) & Number(mask)) >>> 0;
    if (kind === 'data') this.emit(`  mfc2 $t1, $${reg}`);
    else this.emit(`  cfc2 $t1, $${reg}`);
    this.emit('  nop');
    const fullMask = (mask >>> 0) === 0xffffffff;
    if (!fullMask) {
      this.li('$t2', mask);
      this.emit('  and $t1, $t1, $t2');
    }
    this.li('$t3', masked);
    this.emit('  xor $t4, $t1, $t3');
    this.emit('  sltiu $t4, $t4, 1');
    this.emit(`  sll $t4, $t4, ${bit}`);
    this.emit('  or $s6, $s6, $t4');
  }

  checkD(reg, expected, mask = 0xffffffff) {
    this._check(reg, expected, 'data', mask);
  }

  checkC(reg, expected, mask = 0xffffffff) {
    this._check(reg, expected, 'control', mask);
  }

  _log(key, reg, expected, kind) {
    if (Object.prototype.hasOwnProperty.call(this.logs, key)) throw new Error(`${this.name}: duplicate log ${key}`);
    const offset = this.logOffset;
    this.logOffset += 4;
    if (kind === 'data') this.emit(`  mfc2 $t1, $${reg}`);
    else this.emit(`  cfc2 $t1, $${reg}`);
    this.emit('  nop');
    this.emit(`  sw $t1, ${hex32(offset)}($s7)`);
    this.logs[key] = { offset, kind, reg, value: Number(expected) >>> 0 };
  }

  logD(key, reg, expected) {
    this._log(key, reg, expected, 'data');
  }

  logC(key, reg, expected) {
    this._log(key, reg, expected, 'control');
  }

  build() {
    const footer = [
      '  sw $s6, 0($s7)',
      `  li $t0, ${hex32(0x600d)}`,
      '  sw $t0, 4($s7)',
      '_halt:',
      '  j _halt',
      '  nop',
    ];
    const source = [
      `; PolyCore Round 43 GTE test program: ${this.name}`,
      '_start:',
      `  li $s7, ${hex32(ROUND43_LOG_BASE)}`,
      '  li $s6, 0',
      ...this.lines,
      ...footer,
      '',
    ].join('\n');
    const passMask = this.checks === 32 ? 0xffffffff : ((2 ** this.checks - 1) >>> 0);
    return {
      filename: `${this.name}.hex`,
      origin: ROUND43_ORIGIN,
      source,
      checks: this.checks,
      passMask,
      logs: this.logs,
    };
  }
}

function identityRotation(p) {
  p.setC(C.RT11_RT12, pack16(0x1000, 0));
  p.setC(C.RT13_RT21, 0);
  p.setC(C.RT22_RT23, pack16(0x1000, 0));
  p.setC(C.RT31_RT32, 0);
  p.setC(C.RT33, 0x1000);
}

function identityLighting(p) {
  p.setC(C.L11_L12, pack16(0x1000, 0));
  p.setC(C.L13_L21, 0);
  p.setC(C.L22_L23, pack16(0x1000, 0));
  p.setC(C.L31_L32, 0);
  p.setC(C.L33, 0x1000);
  p.setC(C.LR1_LR2, pack16(0x1000, 0));
  p.setC(C.LR3_LG1, 0);
  p.setC(C.LG2_LG3, pack16(0x1000, 0));
  p.setC(C.LB1_LB2, 0);
  p.setC(C.LB3, 0x1000);
}

function lightVectors(p) {
  p.setD(D.VXY0, pack16(0x400, 0x800));
  p.setD(D.VZ0, 0x800);
  p.setD(D.VXY1, pack16(0x800, 0x400));
  p.setD(D.VZ1, 0x800);
  p.setD(D.VXY2, pack16(0x800, 0x800));
  p.setD(D.VZ2, 0x400);
}

function setFarColour(p) {
  p.setC(C.RFC, 0x400);
  p.setC(C.GFC, 0x500);
  p.setC(C.BFC, 0x600);
}

// 1. Register masks, sign extension, protected registers, FIFOs and FLAG masks.
function programRegisters() {
  const p = new Builder('gte-registers');
  p.setD(D.VXY0, 0xbbbbaaaa);
  p.checkD(D.VXY0, 0xbbbbaaaa);
  p.logD('vxy0', D.VXY0, 0xbbbbaaaa);
  p.setD(D.VZ0, 0x0000ffff);
  p.checkD(D.VZ0, 0xffffffff);
  p.logD('vz0_sign', D.VZ0, 0xffffffff);
  p.setD(D.IR1, 0x00008000);
  p.checkD(D.IR1, 0xffff8000);
  p.setD(D.OTZ, 0x1234ffff);
  p.checkD(D.OTZ, 0x0000ffff);
  p.setD(D.SZ3, 0xabcd8001);
  p.checkD(D.SZ3, 0x00008001);

  p.setD(D.SXY0, 0x00010002);
  p.setD(D.SXY1, 0x00030004);
  p.setD(D.SXY2, 0x00050006);
  p.checkD(D.SXYP, 0);
  p.setD(D.SXYP, 0x00080009);
  p.checkD(D.SXY0, 0x00030004);
  p.checkD(D.SXY1, 0x00050006);
  p.checkD(D.SXY2, 0x00080009);
  p.checkD(D.SXYP, 0);
  p.logD('sxy2_pushed', D.SXY2, 0x00080009);

  p.setD(D.IRGB, 31 | (1 << 5) | (2 << 10));
  p.checkD(D.IR1, 31 * 128);
  p.checkD(D.IR2, 1 * 128);
  p.checkD(D.IR3, 2 * 128);
  p.checkD(D.IRGB, 0);
  p.logD('ir1_irgb', D.IR1, 31 * 128);
  p.logD('ir3_irgb', D.IR3, 2 * 128);
  p.setD(D.ORGB, 0x7fff);
  p.checkD(D.ORGB, 0);
  p.checkD(D.IR1, 31 * 128);
  p.setD(D.LZCS, 0x00ffffff);
  p.checkD(D.LZCS, 0x00ffffff);
  p.checkD(D.LZCR, 0);

  p.setC(C.RT13_RT21, 0x22221111);
  p.checkC(C.RT13_RT21, 0x22221111);
  p.setC(C.RT33, 0x0000ffff);
  p.checkC(C.RT33, 0xffffffff);
  p.setC(C.H, 0x0000abcd);
  p.checkC(C.H, 0xffffabcd);
  p.logC('h_sign', C.H, 0xffffabcd);
  p.setC(C.FLAG, 0xffffffff);
  p.checkC(C.FLAG, 0xfffff000);
  p.logC('flag_mask1', C.FLAG, 0xfffff000);
  p.setC(C.FLAG, 0x80001000);
  p.checkC(C.FLAG, 0x00001000);
  return p.build();
}

// 2. Cycle count table (all 22 official commands, unknown and fake bits).
function programCycles() {
  const p = new Builder('gte-cycles');
  const table = [
    [OP.RTPS, 15, 'rtps_cycles'],
    [OP.RTPT, 23, 'rtpt_cycles'],
    [OP.MVMVA, 8, 'mvmva_cycles'],
    [OP.NCLIP, 8, null],
    [OP.AVSZ3, 5, null],
    [OP.AVSZ4, 6, null],
    [OP.OP, 6, null],
    [OP.DPCS, 8, null],
    [OP.INTPL, 8, null],
    [OP.DCPL, 8, null],
    [OP.DPCT, 17, null],
    [OP.NCDS, 19, null],
    [OP.NCDT, 44, 'ncdt_cycles'],
    [OP.NCCS, 17, null],
    [OP.NCCT, 39, 'ncct_cycles'],
    [OP.NCS, 14, null],
    [OP.NCT, 30, null],
    [OP.SQR, 5, 'sqr_cycles'],
    [OP.GPF, 5, null],
    [OP.GPL, 5, null],
    [OP.CDP, 13, null],
    [OP.CC, 11, null],
  ];
  for (const [op, cycles, logKey] of table) {
    p.cmd(command(op), `cycles ${cycles}`);
    p.checkD(D.LZCR, cycles);
    if (logKey) p.logD(logKey, D.LZCR, cycles);
  }
  p.cmd(command(0x02), 'unknown opcode');
  p.checkD(D.LZCR, 1);
  p.logD('unknown_cycles', D.LZCR, 1);
  p.cmd(command(OP.RTPS, { fake: 0x00100000 }), 'RTPS with fake bits, sf=0');
  p.checkD(D.LZCR, 15);
  p.cmd(command(OP.NCLIP));
  p.checkD(D.LZCR, 8);
  p.checkC(C.FLAG, 0);
  return p.build();
}

// 3. UNR divide: special 1FFFF cap, boundary, H>=2*SZ3, SZ3=0 and negative Z.
function programDivide() {
  const p = new Builder('gte-divide');

  // Case A: H=FE3F, SZ3=7F20 -> UNR result 20000h capped to 1FFFFh, no FLAG.17.
  identityRotation(p);
  p.setD(D.VXY0, pack16(100, 0));
  p.setD(D.VZ0, 0x7f20);
  p.setC(C.H, 0xfe3f);
  p.cmd(command(OP.RTPS, { sf: true }), 'FE3F/7F20 divide');
  p.checkD(D.SXY2, pack16(199, 0));
  p.checkC(C.FLAG, 0);
  p.logC('cap_flag', C.FLAG, 0);
  p.logD('cap_sxy2', D.SXY2, pack16(199, 0));

  // Case B: H=FE40 = 2*SZ3 -> divide overflow, result still projects (screen clamp path).
  p.setC(C.H, 0xfe40);
  p.cmd(command(OP.RTPS, { sf: true }));
  p.checkC(C.FLAG, 0x80020000);
  p.checkD(D.SXY2, pack16(199, 0));
  p.logC('overflow_flag', C.FLAG, 0x80020000);

  // Case C: SZ3=0 -> divide by zero sets FLAG.17.
  p.setD(D.VZ0, 0);
  p.setC(C.H, 100);
  p.cmd(command(OP.RTPS, { sf: true }));
  p.checkC(C.FLAG, 0x80020000);
  p.checkD(D.SZ3, 0);
  p.checkD(D.SXY2, pack16(199, 0));

  // Case D: negative projected Z clips SZ3 to 0 (bit 18) then divides by zero (bit 17).
  p.setD(D.VZ0, 0xfffffffb); // -5
  p.cmd(command(OP.RTPS, { sf: true }));
  p.checkC(C.FLAG, 0x80060000);
  p.checkD(D.SZ3, 0);
  p.logC('negz_flag', C.FLAG, 0x80060000);
  p.logD('negz_sz3', D.SZ3, 0);

  // Case E: boundary H=2*SZ3-1 (199/100) works, H=2*SZ3 (200/100) overflows.
  p.setD(D.VXY0, 0);
  p.setD(D.VZ0, 100);
  p.setC(C.H, 199);
  p.cmd(command(OP.RTPS, { sf: true }));
  p.checkC(C.FLAG, 0);
  p.setC(C.H, 200);
  p.cmd(command(OP.RTPS, { sf: true }));
  p.checkC(C.FLAG, 0x80020000);
  return p.build();
}

// 4. RTPS projection, translation, screen offset, FIFO, clamp, IR0 depth cue, IR3 quirk.
function programRtps() {
  const p = new Builder('gte-rtps');
  identityRotation(p);
  p.setD(D.VXY0, pack16(100, 200));
  p.setD(D.VZ0, 300);
  p.setC(C.H, 500);
  p.setC(C.OFX, 10 << 16);
  p.setC(C.OFY, 20 << 16);
  p.setC(C.DQA, 0);
  p.setC(C.DQB, 0x2000);
  p.cmd(command(OP.RTPS, { sf: true }));
  p.checkD(D.MAC1, 100);
  p.checkD(D.MAC2, 200);
  p.checkD(D.MAC3, 300);
  p.checkD(D.SZ3, 300);
  p.checkD(D.SXY2, 0x016100b0);
  p.checkD(D.MAC0, 0x2000);
  p.checkD(D.IR0, 2);
  p.checkC(C.FLAG, 0);
  p.logD('proj_sxy2', D.SXY2, 0x016100b0);
  p.logD('proj_mac0', D.MAC0, 0x2000);
  p.logC('proj_flag', C.FLAG, 0);

  // Translation and screen offset.
  p.setD(D.VXY0, pack16(1, 2));
  p.setD(D.VZ0, 3);
  p.setC(C.TRX, 10);
  p.setC(C.TRY, 20);
  p.setC(C.TRZ, 30);
  p.setC(C.H, 60);
  p.setC(C.OFX, 320 << 16);
  p.setC(C.OFY, 240 << 16);
  p.setC(C.DQB, 0);
  p.cmd(command(OP.RTPS, { sf: true }));
  p.checkD(D.MAC1, 11);
  p.checkD(D.MAC2, 22);
  p.checkD(D.MAC3, 33);
  p.checkC(C.FLAG, 0);
  p.logD('tr_mac3', D.MAC3, 33);

  // Screen X/Y saturation and MAC0 overflow.
  p.setC(C.TRX, 0);
  p.setC(C.TRY, 0);
  p.setC(C.TRZ, 0);
  p.setD(D.VXY0, pack16(1, -1));
  p.setD(D.VZ0, 100);
  p.setC(C.H, 100);
  p.setC(C.OFX, 0x7fffffff);
  p.setC(C.OFY, 0x80000000);
  p.cmd(command(OP.RTPS, { sf: true }));
  p.checkC(C.FLAG, 0x8001e000);
  p.checkD(D.SXY2, 0xfc0003ff);
  p.logC('clamp_flag', C.FLAG, 0x8001e000);
  p.logD('clamp_sxy2', D.SXY2, 0xfc0003ff);

  // IR3 flag quirk: sf=0, z>>12=4000h is in range although stored IR3 clamps to 7FFFh.
  p.setD(D.VXY0, 0);
  p.setD(D.VZ0, 0x4000);
  p.setC(C.OFX, 0);
  p.setC(C.OFY, 0);
  p.setC(C.H, 1000);
  p.cmd(command(OP.RTPS), 'sf=0 IR3 quirk');
  p.checkD(D.MAC3, 0x04000000);
  p.checkD(D.IR3, 0x7fff);
  p.checkC(C.FLAG, 0);
  p.logD('quirk_ir3', D.IR3, 0x7fff);

  // Depth FIFO pushes SZ1/SZ2/SZ3 to SZ0/SZ1/SZ2 and new z to SZ3.
  p.setC(C.TRZ, 1000);
  p.setD(D.VZ0, 100);
  p.setD(D.SZ1, 1);
  p.setD(D.SZ2, 2);
  p.setD(D.SZ3, 3);
  p.setC(C.H, 100);
  p.cmd(command(OP.RTPS, { sf: true }));
  p.checkD(D.SZ0, 1);
  p.checkD(D.SZ1, 2);
  p.checkD(D.SZ2, 3);
  p.checkD(D.SZ3, 1100);
  return p.build();
}

// 5. RTPT triple transform, FIFO sharing, last-vertex IR0/MAC0 and cycles.
function programRtpt() {
  const p = new Builder('gte-rtpt');
  identityRotation(p);
  p.setD(D.VXY0, pack16(1, 1));
  p.setD(D.VZ0, 100);
  p.setD(D.VXY1, pack16(2, 2));
  p.setD(D.VZ1, 200);
  p.setD(D.VXY2, pack16(3, 3));
  p.setD(D.VZ2, 300);
  p.setC(C.H, 150);
  p.setC(C.DQA, 0);
  p.setC(C.DQB, 0x2000);
  p.cmd(command(OP.RTPT, { sf: true }));
  p.checkD(D.SZ1, 100);
  p.checkD(D.SZ2, 200);
  p.checkD(D.SZ3, 300);
  p.checkD(D.MAC3, 300);
  p.checkD(D.IR3, 300);
  p.checkD(D.MAC0, 0x2000);
  p.checkD(D.IR0, 2);
  p.checkC(C.FLAG, 0);
  p.checkD(D.LZCR, 23);
  p.logD('depth_mac0', D.MAC0, 0x2000);
  p.logD('depth_ir0', D.IR0, 2);
  p.logC('depth_flag', C.FLAG, 0);
  p.logD('cycles', D.LZCR, 23);

  // Uniform depth keeps scale=1 so the SXY FIFO holds the three projected points.
  p.setD(D.VXY0, pack16(1, 1));
  p.setD(D.VZ0, 100);
  p.setD(D.VXY1, pack16(2, 2));
  p.setD(D.VZ1, 100);
  p.setD(D.VXY2, pack16(3, 3));
  p.setD(D.VZ2, 100);
  p.setC(C.H, 100);
  p.setC(C.DQB, 0);
  p.cmd(command(OP.RTPT, { sf: true }));
  p.checkD(D.SXY0, pack16(1, 1));
  p.checkD(D.SXY1, pack16(2, 2));
  p.checkD(D.SXY2, pack16(3, 3));
  p.checkC(C.FLAG, 0);
  p.logD('sxy2_uniform', D.SXY2, pack16(3, 3));
  return p.build();
}

// 6. MVMVA normal combinations (all matrices/vectors/translations).
function programMvmva() {
  const p = new Builder('gte-mvmva');
  identityRotation(p);
  identityLighting(p);
  p.setD(D.VXY0, pack16(7, 8));
  p.setD(D.VZ0, 9);
  p.cmd(command(OP.MVMVA, { sf: true, tx: 3 }));
  p.checkD(D.MAC1, 7);
  p.checkD(D.MAC2, 8);
  p.checkD(D.MAC3, 9);
  p.checkC(C.FLAG, 0);
  p.logD('identity_mac1', D.MAC1, 7);
  p.logD('identity_mac3', D.MAC3, 9);
  p.logD('cycles', D.LZCR, 8);

  p.setD(D.VXY1, pack16(11, 12));
  p.setD(D.VZ1, 13);
  p.cmd(command(OP.MVMVA, { sf: true, v: 1, tx: 3 }));
  p.checkD(D.MAC1, 11);
  p.setD(D.VXY2, pack16(21, 22));
  p.setD(D.VZ2, 23);
  p.cmd(command(OP.MVMVA, { sf: true, v: 2, tx: 3 }));
  p.checkD(D.MAC1, 21);
  p.setD(D.IR1, 31);
  p.setD(D.IR2, 32);
  p.setD(D.IR3, 33);
  p.cmd(command(OP.MVMVA, { sf: true, v: 3, tx: 3 }));
  p.checkD(D.MAC1, 31);
  p.checkD(D.MAC2, 32);
  p.checkD(D.MAC3, 33);
  p.logD('irvector_mac2', D.MAC2, 32);

  p.setC(C.TRX, 5);
  p.setC(C.RBK, 7);
  p.setD(D.VXY0, pack16(1, 0));
  p.setD(D.VZ0, 0);
  p.cmd(command(OP.MVMVA, { sf: true, tx: 0 }));
  p.checkD(D.MAC1, 6);
  p.cmd(command(OP.MVMVA, { sf: true, tx: 1 }));
  p.checkD(D.MAC1, 8);
  p.logD('bk_mac1', D.MAC1, 8);

  // Light and colour matrices selected explicitly (mx=1, mx=2).
  p.setD(D.VXY0, pack16(7, 8));
  p.setD(D.VZ0, 9);
  p.cmd(command(OP.MVMVA, { sf: true, mx: 1, tx: 3 }));
  p.checkD(D.MAC1, 7);
  p.checkD(D.MAC2, 8);
  p.cmd(command(OP.MVMVA, { sf: true, mx: 2, tx: 3 }));
  p.checkD(D.MAC1, 7);
  p.logC('flag', C.FLAG, 0);
  return p.build();
}

// 7. MVMVA invalid/bugged combinations (mx=3, v=3, cv=2, cv=3) and partial sums.
function programMvmvaInvalid() {
  const p = new Builder('gte-mvmva-invalid');

  // mx=3 garbage matrix: [-R*16, +R*16, IR0; RT13 x3; RT22 x3].
  p.setC(C.RT13_RT21, pack16(0x400, 0));
  p.setC(C.RT22_RT23, pack16(0x800, 0));
  p.setC(C.RT33, 0x1000);
  p.setD(D.RGBC, 0x10);
  p.setD(D.IR0, 0x1234);
  p.setD(D.VXY0, pack16(1, 2));
  p.setD(D.VZ0, 3);
  p.cmd(command(OP.MVMVA, { sf: true, mx: 3, tx: 3 }));
  p.checkD(D.MAC1, 3);
  p.checkD(D.MAC2, 1);
  p.checkD(D.MAC3, 3);
  p.checkC(C.FLAG, 0);
  p.logD('garbage_mac1', D.MAC1, 3);
  p.logD('garbage_mac2', D.MAC2, 1);

  // cv=2 FC bug: discarded translation+first product flags overflow/IR, result keeps only products 2+3.
  identityRotation(p);
  p.setC(C.RFC, 0x7fffffff);
  p.setC(C.GFC, 0);
  p.setC(C.BFC, 0);
  p.setD(D.VXY0, pack16(1, 1));
  p.setD(D.VZ0, 1);
  p.cmd(command(OP.MVMVA, { sf: true, tx: 2 }));
  p.checkD(D.MAC1, 0);
  p.checkD(D.MAC2, 1);
  p.checkD(D.MAC3, 1);
  p.checkC(C.FLAG, 0xc1000000);
  p.logC('cv2_flag', C.FLAG, 0xc1000000);
  p.logD('cv2_mac1', D.MAC1, 0);

  // cv=3 means no translation even when TRX is set.
  p.setD(D.IR1, 1);
  p.setD(D.IR2, 2);
  p.setD(D.IR3, 3);
  p.cmd(command(OP.MVMVA, { sf: true, mx: 0, v: 3, tx: 3 }));
  p.checkD(D.MAC1, 1);
  p.checkD(D.MAC2, 2);

  // Partial sums are wrapped and flagged after every product (amidog bug 79).
  p.setC(C.RFC, 0);
  p.setC(C.RT11_RT12, pack16(0x7fff, -0x8000));
  p.setC(C.TRX, 0x7fffffff);
  p.setD(D.VXY0, pack16(0x7fff, 0x7fff));
  p.setD(D.VZ0, 0);
  p.cmd(command(OP.MVMVA, { sf: true, mx: 0, v: 0, tx: 0 }));
  p.checkC(C.FLAG, 0xc9000000);
  p.checkD(D.MAC1, 0x7ffffff7);
  p.logC('partial_flag', C.FLAG, 0xc9000000);
  p.logD('partial_mac1', D.MAC1, 0x7ffffff7);
  return p.build();
}

// 8. NCLIP signed area, winding, degenerate triangle, overflow.
function programNclip() {
  const p = new Builder('gte-nclip');
  p.setD(D.SXY0, pack16(0, 0));
  p.setD(D.SXY1, pack16(10, 0));
  p.setD(D.SXY2, pack16(0, 10));
  p.cmd(command(OP.NCLIP));
  p.checkD(D.MAC0, 100);
  p.checkC(C.FLAG, 0);
  p.logD('area_positive', D.MAC0, 100);

  p.setD(D.SXY1, pack16(0, 10));
  p.setD(D.SXY2, pack16(10, 0));
  p.cmd(command(OP.NCLIP));
  p.checkD(D.MAC0, 0xffffff9c);
  p.checkC(C.FLAG, 0);
  p.logD('area_negative', D.MAC0, 0xffffff9c);

  p.setD(D.SXY0, pack16(5, 5));
  p.setD(D.SXY1, pack16(5, 5));
  p.setD(D.SXY2, pack16(5, 5));
  p.cmd(command(OP.NCLIP));
  p.checkD(D.MAC0, 0);
  p.checkC(C.FLAG, 0);

  p.setD(D.SXY0, pack16(0x7fff, 0x7fff));
  p.setD(D.SXY1, pack16(-0x8000, 0x7fff));
  p.setD(D.SXY2, pack16(0x7fff, -0x8000));
  p.cmd(command(OP.NCLIP));
  p.checkD(D.MAC0, 0xfffe0001);
  p.checkC(C.FLAG, 0x80010000);
  p.logD('overflow_pos_mac0', D.MAC0, 0xfffe0001);
  p.logC('overflow_pos_flag', C.FLAG, 0x80010000);

  p.setD(D.SXY0, pack16(0x7fff, 0x7fff));
  p.setD(D.SXY1, pack16(0x7fff, -0x8000));
  p.setD(D.SXY2, pack16(-0x8000, -0x8000));
  p.cmd(command(OP.NCLIP));
  p.checkD(D.MAC0, 0x0001ffff);
  p.checkC(C.FLAG, 0x80008000);
  p.logD('overflow_neg_mac0', D.MAC0, 0x0001ffff);
  p.logC('overflow_neg_flag', C.FLAG, 0x80008000);
  return p.build();
}

// 9. AVSZ3/AVSZ4 average Z, signed ZSF, OTZ saturation and MAC0 overflow.
function programAvsz() {
  const p = new Builder('gte-avsz');
  p.setD(D.SZ0, 1000);
  p.setD(D.SZ1, 100);
  p.setD(D.SZ2, 200);
  p.setD(D.SZ3, 300);
  p.setC(C.ZSF3, Math.trunc(0x1000 / 3));
  p.cmd(command(OP.AVSZ3));
  p.checkD(D.MAC0, Math.trunc(0x1000 / 3) * 600);
  p.checkD(D.OTZ, 199);
  p.checkC(C.FLAG, 0);
  p.logD('avg3_otz', D.OTZ, 199);
  p.logD('avg3_mac0', D.MAC0, Math.trunc(0x1000 / 3) * 600);

  p.setD(D.SZ0, 100);
  p.setD(D.SZ1, 200);
  p.setD(D.SZ2, 300);
  p.setD(D.SZ3, 400);
  p.setC(C.ZSF4, 0x400);
  p.cmd(command(OP.AVSZ4));
  p.checkD(D.MAC0, 0x400 * 1000);
  p.checkD(D.OTZ, 250);
  p.checkC(C.FLAG, 0);
  p.logD('avg4_otz', D.OTZ, 250);

  p.setD(D.SZ1, 100);
  p.setD(D.SZ2, 100);
  p.setD(D.SZ3, 100);
  p.setC(C.ZSF3, 0xfffff000); // -0x1000
  p.cmd(command(OP.AVSZ3));
  p.checkD(D.OTZ, 0);
  p.checkC(C.FLAG, 0x80040000);
  p.logC('neg_flag', C.FLAG, 0x80040000);

  p.setD(D.SZ0, 0xffff);
  p.setD(D.SZ1, 0xffff);
  p.setD(D.SZ2, 0xffff);
  p.setD(D.SZ3, 0xffff);
  p.setC(C.ZSF4, 0x7fff);
  p.cmd(command(OP.AVSZ4));
  p.checkD(D.MAC0, 0xfffa0004);
  p.checkD(D.OTZ, 0xffff);
  p.checkC(C.FLAG, 0x80050000);
  p.logD('overflow_mac0', D.MAC0, 0xfffa0004);
  p.logC('overflow_flag', C.FLAG, 0x80050000);
  return p.build();
}

// 10. OP outer product/cross product, sf=1 and IR saturation.
function programOp() {
  const p = new Builder('gte-op');
  p.setC(C.RT11_RT12, pack16(2, 0));
  p.setC(C.RT22_RT23, pack16(3, 0));
  p.setC(C.RT33, 4);
  p.setD(D.IR1, 5);
  p.setD(D.IR2, 6);
  p.setD(D.IR3, 7);
  p.cmd(command(OP.OP));
  p.checkD(D.MAC1, 0xfffffffd);
  p.checkD(D.MAC2, 6);
  p.checkD(D.MAC3, 0xfffffffd);
  p.checkD(D.IR1, 0xfffffffd);
  p.checkD(D.IR2, 6);
  p.checkC(C.FLAG, 0);
  p.logD('mac1_simple', D.MAC1, 0xfffffffd);
  p.logD('mac2_simple', D.MAC2, 6);

  p.setC(C.RT11_RT12, pack16(0x1000, 0));
  p.setC(C.RT22_RT23, pack16(0x1000, 0));
  p.setC(C.RT33, 0x1000);
  p.setD(D.IR1, 0x1000);
  p.setD(D.IR2, 0x2000);
  p.setD(D.IR3, 0x3000);
  p.cmd(command(OP.OP, { sf: true }));
  p.checkD(D.MAC1, 0x1000);
  p.checkD(D.MAC2, 0xffffe000);
  p.checkD(D.MAC3, 0x1000);
  p.checkC(C.FLAG, 0);
  p.logD('mac2_shifted', D.MAC2, 0xffffe000);

  p.setC(C.RT11_RT12, pack16(0x7fff, 0));
  p.setC(C.RT22_RT23, pack16(0x7fff, 0));
  p.setC(C.RT33, 0x7fff);
  p.setD(D.IR1, 1);
  p.setD(D.IR2, 2);
  p.setD(D.IR3, 3);
  p.cmd(command(OP.OP));
  p.checkD(D.IR2, 0xffff8000);
  p.checkC(C.FLAG, 0x80800000);
  p.logD('sat_ir2', D.IR2, 0xffff8000);
  p.logC('sat_flag', C.FLAG, 0x80800000);
  return p.build();
}

// 11. SQR square vector, negative, sf=1 and IR saturation.
function programSqr() {
  const p = new Builder('gte-sqr');
  p.setD(D.IR1, 4);
  p.setD(D.IR2, 5);
  p.setD(D.IR3, 6);
  p.cmd(command(OP.SQR));
  p.checkD(D.MAC1, 16);
  p.checkD(D.MAC2, 25);
  p.checkD(D.MAC3, 36);
  p.checkD(D.IR1, 16);
  p.checkC(C.FLAG, 0);
  p.logD('mac1_simple', D.MAC1, 16);

  p.setD(D.IR1, 0xfffffffc); // -4
  p.cmd(command(OP.SQR));
  p.checkD(D.MAC1, 16);
  p.checkD(D.IR1, 16);

  p.setD(D.IR1, 0x1000);
  p.cmd(command(OP.SQR, { sf: true }));
  p.checkD(D.MAC1, 0x1000);
  p.logD('mac1_shifted', D.MAC1, 0x1000);

  p.setD(D.IR1, 0x7fff);
  p.setD(D.IR2, 0);
  p.setD(D.IR3, 0);
  p.cmd(command(OP.SQR));
  p.checkD(D.MAC1, 0x3fff0001);
  p.checkD(D.IR1, 0x7fff);
  p.checkC(C.FLAG, 0x81000000);
  p.logC('sat_flag', C.FLAG, 0x81000000);
  p.logD('cycles', D.LZCR, 5);
  return p.build();
}

// 12. GPF general-purpose interpolation, color clamp and FIFO/CODE.
function programGpf() {
  const p = new Builder('gte-gpf');
  p.setD(D.IR0, 0x1000);
  p.setD(D.IR1, 0x400);
  p.setD(D.IR2, 0x800);
  p.setD(D.IR3, 0x1000);
  p.setD(D.RGBC, 0xb0000000);
  p.cmd(command(OP.GPF, { sf: true }));
  p.checkD(D.MAC1, 0x400);
  p.checkD(D.IR3, 0x1000);
  p.checkD(D.RGB2, 0xb0ff8040);
  p.checkC(C.FLAG, 0x00080000);
  p.logD('rgb2_first', D.RGB2, 0xb0ff8040);
  p.logC('flag_first', C.FLAG, 0x00080000);
  p.logD('cycles', D.LZCR, 5);

  // Negative IR clamps all three color channels to 0; FIFO shifts old RGB2 to RGB1.
  p.setD(D.IR0, 0x1000);
  p.setD(D.IR1, 0xfffff000);
  p.setD(D.IR2, 0xfffff000);
  p.setD(D.IR3, 0xfffff000);
  p.setD(D.RGBC, 0x11000000);
  p.cmd(command(OP.GPF, { sf: true }));
  p.checkD(D.MAC1, 0xfffff000);
  p.checkD(D.RGB2, 0x11000000);
  p.checkD(D.RGB1, 0xb0ff8040);
  p.checkC(C.FLAG, 0x00380000);
  p.logD('rgb2_negative', D.RGB2, 0x11000000);
  p.logD('rgb1_shifted', D.RGB1, 0xb0ff8040);
  p.logC('flag_negative', C.FLAG, 0x00380000);
  return p.build();
}

// 13. GPL base interpolation, sf=1 pre-shift overflow and color clamp.
function programGpl() {
  const p = new Builder('gte-gpl');
  p.setD(D.MAC1, 100);
  p.setD(D.MAC2, 200);
  p.setD(D.MAC3, 300);
  p.setD(D.IR0, 2);
  p.setD(D.IR1, 1);
  p.setD(D.IR2, 2);
  p.setD(D.IR3, 3);
  p.setD(D.RGBC, 0x77000000);
  p.cmd(command(OP.GPL));
  p.checkD(D.MAC1, 102);
  p.checkD(D.MAC2, 204);
  p.checkD(D.MAC3, 306);
  p.checkD(D.RGB2, 0x77130c06);
  p.checkC(C.FLAG, 0);
  p.logD('mac1_simple', D.MAC1, 102);

  p.setD(D.MAC1, 0x7fffffff);
  p.setD(D.MAC2, 0);
  p.setD(D.MAC3, 0);
  p.setD(D.IR0, 0x1000);
  p.setD(D.IR1, 0x1000);
  p.setD(D.IR2, 0);
  p.setD(D.IR3, 0);
  p.setD(D.RGBC, 0x77000000);
  p.cmd(command(OP.GPL, { sf: true }));
  p.checkD(D.MAC1, 0x80000fff);
  p.checkD(D.IR1, 0xffff8000);
  p.checkD(D.RGB2, 0x77000000);
  p.checkC(C.FLAG, 0xc1200000);
  p.logD('mac1_overflow', D.MAC1, 0x80000fff);
  p.logD('ir1_overflow', D.IR1, 0xffff8000);
  p.logD('rgb2_overflow', D.RGB2, 0x77000000);
  p.logC('flag_overflow', C.FLAG, 0xc1200000);
  return p.build();
}

// 14. DPCS depth cue single, CODE pass-through and FIFO shift.
function programDpcs() {
  const p = new Builder('gte-dpcs');
  p.setD(D.RGBC, 0xab302010);
  setFarColour(p);
  p.setD(D.IR0, 0x800);
  p.cmd(command(OP.DPCS, { sf: true }));
  p.checkD(D.MAC1, 0x280);
  p.checkD(D.MAC2, 0x380);
  p.checkD(D.MAC3, 0x480);
  p.checkD(D.RGB2, 0xab483828);
  p.checkC(C.FLAG, 0);
  p.logD('mac1_mid', D.MAC1, 0x280);
  p.logD('rgb2_mid', D.RGB2, 0xab483828);
  p.logC('flag_mid', C.FLAG, 0);

  // IR0=0 leaves the source colour but still carries CODE 5Ah; prior RGB2 shifts to RGB1.
  p.setD(D.RGBC, 0x5a807060);
  p.setD(D.IR0, 0);
  p.cmd(command(OP.DPCS, { sf: true }));
  p.checkD(D.MAC1, 0x600);
  p.checkD(D.RGB2, 0x5a807060);
  p.checkD(D.RGB1, 0xab483828);
  p.checkC(C.FLAG, 0);
  p.logD('rgb2_source', D.RGB2, 0x5a807060);
  p.logD('rgb1_shifted', D.RGB1, 0xab483828);
  return p.build();
}

// 15. DPCT depth cue triple, reads RGB0/1/2 in FIFO order and rewrites the FIFO.
function programDpct() {
  const p = new Builder('gte-dpct');
  p.setD(D.RGBC, 0xcd000000);
  setFarColour(p);
  p.setD(D.IR0, 0x800);
  p.setD(D.RGB0, 0x00302010);
  p.setD(D.RGB1, 0x00605040);
  p.setD(D.RGB2, 0x00a09080);
  p.cmd(command(OP.DPCT, { sf: true }));
  p.checkD(D.RGB0, 0xcd483828);
  p.checkD(D.RGB1, 0xcd605040);
  p.checkD(D.RGB2, 0xcd807060);
  p.checkD(D.IR1, 0x600);
  p.checkD(D.IR2, 0x700);
  p.checkD(D.IR3, 0x800);
  p.checkC(C.FLAG, 0);
  p.checkD(D.LZCR, 17);
  p.logD('rgb0', D.RGB0, 0xcd483828);
  p.logD('rgb1', D.RGB1, 0xcd605040);
  p.logD('rgb2', D.RGB2, 0xcd807060);
  p.logD('ir3', D.IR3, 0x800);
  return p.build();
}

// 16. DCPL depth cue color light.
function programDcpl() {
  const p = new Builder('gte-dcpl');
  p.setD(D.IR1, 0x400);
  p.setD(D.IR2, 0x800);
  p.setD(D.IR3, 0x800);
  p.setD(D.RGBC, 0xab302010);
  setFarColour(p);
  p.setD(D.IR0, 0x800);
  p.cmd(command(OP.DCPL, { sf: true }));
  p.checkD(D.MAC1, 0x220);
  p.checkD(D.MAC2, 0x300);
  p.checkD(D.MAC3, 0x3c0);
  p.checkD(D.IR1, 0x220);
  p.checkD(D.RGB2, 0xab3c3022);
  p.checkC(C.FLAG, 0);
  p.logD('mac1', D.MAC1, 0x220);
  p.logD('rgb2', D.RGB2, 0xab3c3022);
  p.logC('flag', C.FLAG, 0);
  return p.build();
}

// 17. INTPL interpolation of IR vector and far colour.
function programIntpl() {
  const p = new Builder('gte-intpl');
  p.setD(D.IR1, 0x400);
  p.setD(D.IR2, 0x800);
  p.setD(D.IR3, 0x800);
  p.setD(D.RGBC, 0xab000000);
  setFarColour(p);
  p.setD(D.IR0, 0x800);
  p.cmd(command(OP.INTPL, { sf: true }));
  p.checkD(D.MAC1, 0x400);
  p.checkD(D.MAC2, 0x680);
  p.checkD(D.MAC3, 0x700);
  p.checkD(D.IR2, 0x680);
  p.checkD(D.RGB2, 0xab706840);
  p.checkC(C.FLAG, 0);
  p.logD('mac2', D.MAC2, 0x680);
  p.logD('rgb2', D.RGB2, 0xab706840);
  p.logC('flag', C.FLAG, 0);
  return p.build();
}

// 18. NCS normal color single with light matrix, colour matrix, BK and CODE.
function programNcs() {
  const p = new Builder('gte-ncs');
  identityLighting(p);
  p.setD(D.VXY0, pack16(0x400, 0x800));
  p.setD(D.VZ0, 0x800);
  p.setD(D.RGBC, 0xab605040);
  p.cmd(command(OP.NCS, { sf: true }));
  p.checkD(D.MAC1, 0x400);
  p.checkD(D.MAC2, 0x800);
  p.checkD(D.MAC3, 0x800);
  p.checkD(D.IR1, 0x400);
  p.checkD(D.RGB2, 0xab808040);
  p.checkC(C.FLAG, 0);
  p.logD('mac1', D.MAC1, 0x400);
  p.logD('rgb2', D.RGB2, 0xab808040);
  p.logD('cycles', D.LZCR, 14);

  // Background colour BK participates in the second matrix step.
  p.setC(C.RBK, 0x100);
  p.setC(C.GBK, 0x200);
  p.setC(C.BBK, 0x300);
  p.cmd(command(OP.NCS, { sf: true }));
  p.checkD(D.MAC1, 0x500);
  p.checkD(D.MAC2, 0xa00);
  p.checkD(D.MAC3, 0xb00);
  p.checkD(D.RGB2, 0xabb0a050);
  p.checkC(C.FLAG, 0);
  p.logD('bk_mac1', D.MAC1, 0x500);
  p.logD('bk_rgb2', D.RGB2, 0xabb0a050);

  // Non-identity LLM: halve the light matrix diagonal, LCM stays identity.
  p.setC(C.L11_L12, pack16(0x800, 0));
  p.setC(C.L22_L23, pack16(0x800, 0));
  p.setC(C.L33, 0x800);
  p.setC(C.RBK, 0);
  p.setC(C.GBK, 0);
  p.setC(C.BBK, 0);
  p.setD(D.VXY0, pack16(0x800, 0x800));
  p.setD(D.VZ0, 0x800);
  p.cmd(command(OP.NCS, { sf: true }));
  p.checkD(D.MAC1, 0x400);
  p.checkD(D.RGB2, 0xab404040);
  p.checkC(C.FLAG, 0);
  p.logD('half_mac1', D.MAC1, 0x400);
  p.logD('half_rgb2', D.RGB2, 0xab404040);
  return p.build();
}

// 19. NCT normal color triple and color FIFO.
function programNct() {
  const p = new Builder('gte-nct');
  identityLighting(p);
  lightVectors(p);
  p.setD(D.RGBC, 0xcd000000);
  p.cmd(command(OP.NCT, { sf: true }));
  p.checkD(D.RGB0, 0xcd808040);
  p.checkD(D.RGB1, 0xcd804080);
  p.checkD(D.RGB2, 0xcd408080);
  p.checkD(D.IR3, 0x400);
  p.checkC(C.FLAG, 0);
  p.checkD(D.LZCR, 30);
  p.logD('rgb0', D.RGB0, 0xcd808040);
  p.logD('rgb1', D.RGB1, 0xcd804080);
  p.logD('rgb2', D.RGB2, 0xcd408080);
  p.logD('ir3', D.IR3, 0x400);
  p.logD('cycles', D.LZCR, 30);
  return p.build();
}

// 20. NCCS normal color + primary color, color saturation.
function programNccs() {
  const p = new Builder('gte-nccs');
  identityLighting(p);
  p.setD(D.VXY0, pack16(0x400, 0x800));
  p.setD(D.VZ0, 0x800);
  p.setD(D.RGBC, 0xab605040);
  p.cmd(command(OP.NCCS, { sf: true }));
  p.checkD(D.MAC1, 0x100);
  p.checkD(D.MAC2, 0x280);
  p.checkD(D.MAC3, 0x300);
  p.checkD(D.IR3, 0x300);
  p.checkD(D.RGB2, 0xab302810);
  p.checkC(C.FLAG, 0);
  p.logD('mac1', D.MAC1, 0x100);
  p.logD('rgb2', D.RGB2, 0xab302810);
  p.logD('cycles', D.LZCR, 17);

  // R=G=B=FFh with IR=1100h gives MAC=10EFh and clamps colors to FFh.
  p.setD(D.VXY0, pack16(0x1100, 0x1100));
  p.setD(D.VZ0, 0x1100);
  p.setD(D.RGBC, 0xabffffff);
  p.cmd(command(OP.NCCS, { sf: true }));
  p.checkD(D.MAC1, 0x10ef);
  p.checkD(D.IR1, 0x10ef);
  p.checkD(D.RGB2, 0xabffffff);
  p.checkC(C.FLAG, 0x00380000);
  p.logD('sat_mac1', D.MAC1, 0x10ef);
  p.logD('sat_rgb2', D.RGB2, 0xabffffff);
  p.logC('sat_flag', C.FLAG, 0x00380000);
  return p.build();
}

// 21. NCCT normal color + primary color triple.
function programNcct() {
  const p = new Builder('gte-ncct');
  identityLighting(p);
  lightVectors(p);
  p.setD(D.RGBC, 0xab605040);
  p.cmd(command(OP.NCCT, { sf: true }));
  p.checkD(D.RGB0, 0xab302810);
  p.checkD(D.RGB1, 0xab301420);
  p.checkD(D.RGB2, 0xab182820);
  p.checkD(D.IR1, 0x200);
  p.checkD(D.IR2, 0x280);
  p.checkD(D.IR3, 0x180);
  p.checkC(C.FLAG, 0);
  p.checkD(D.LZCR, 39);
  p.logD('rgb0', D.RGB0, 0xab302810);
  p.logD('rgb1', D.RGB1, 0xab301420);
  p.logD('rgb2', D.RGB2, 0xab182820);
  p.logD('cycles', D.LZCR, 39);
  return p.build();
}

// 22. NCDS normal color depth cue single.
function programNcds() {
  const p = new Builder('gte-ncds');
  identityLighting(p);
  p.setD(D.VXY0, pack16(0x400, 0x800));
  p.setD(D.VZ0, 0x800);
  p.setD(D.RGBC, 0xab605040);
  setFarColour(p);
  p.setD(D.IR0, 0x800);
  p.cmd(command(OP.NCDS, { sf: true }));
  p.checkD(D.MAC1, 0x280);
  p.checkD(D.MAC2, 0x3c0);
  p.checkD(D.MAC3, 0x480);
  p.checkD(D.IR1, 0x280);
  p.checkD(D.RGB2, 0xab483c28);
  p.checkC(C.FLAG, 0);
  p.logD('mac1_mid', D.MAC1, 0x280);
  p.logD('rgb2_mid', D.RGB2, 0xab483c28);
  p.logD('cycles', D.LZCR, 19);

  // IR0=1000h reaches the far color (FC is 1.27.4: FC/16 is the 8-bit far color).
  p.setD(D.IR0, 0x1000);
  p.cmd(command(OP.NCDS, { sf: true }));
  p.checkD(D.MAC1, 0x400);
  p.checkD(D.RGB2, 0xab605040);
  p.checkC(C.FLAG, 0);
  p.logD('rgb2_far', D.RGB2, 0xab605040);
  p.logC('far_flag', C.FLAG, 0);
  return p.build();
}

// 23. NCDT normal color depth cue triple.
function programNcdt() {
  const p = new Builder('gte-ncdt');
  identityLighting(p);
  lightVectors(p);
  p.setD(D.RGBC, 0xab605040);
  setFarColour(p);
  p.setD(D.IR0, 0x800);
  p.cmd(command(OP.NCDT, { sf: true }));
  p.checkD(D.RGB0, 0xab483c28);
  p.checkD(D.RGB1, 0xab483230);
  p.checkD(D.RGB2, 0xab3c3c30);
  p.checkD(D.IR1, 0x300);
  p.checkD(D.IR2, 0x3c0);
  p.checkD(D.IR3, 0x3c0);
  p.checkC(C.FLAG, 0);
  p.checkD(D.LZCR, 44);
  p.logD('rgb0', D.RGB0, 0xab483c28);
  p.logD('rgb1', D.RGB1, 0xab483230);
  p.logD('rgb2', D.RGB2, 0xab3c3c30);
  p.logD('cycles', D.LZCR, 44);
  return p.build();
}

// 24. CC color matrix + primary color, with BK.
function programCc() {
  const p = new Builder('gte-cc');
  identityLighting(p);
  p.setD(D.IR1, 0x400);
  p.setD(D.IR2, 0x800);
  p.setD(D.IR3, 0x800);
  p.setD(D.RGBC, 0xab605040);
  p.cmd(command(OP.CC, { sf: true }));
  p.checkD(D.MAC1, 0x100);
  p.checkD(D.MAC2, 0x280);
  p.checkD(D.MAC3, 0x300);
  p.checkD(D.IR3, 0x300);
  p.checkD(D.RGB2, 0xab302810);
  p.checkC(C.FLAG, 0);
  p.logD('mac1', D.MAC1, 0x100);
  p.logD('rgb2', D.RGB2, 0xab302810);
  p.logD('cycles', D.LZCR, 11);

  p.setC(C.RBK, 0x100);
  p.setC(C.GBK, 0x200);
  p.setC(C.BBK, 0x300);
  p.setD(D.IR1, 0x400);
  p.setD(D.IR2, 0x800);
  p.setD(D.IR3, 0x800);
  p.cmd(command(OP.CC, { sf: true }));
  p.checkD(D.MAC1, 0x140);
  p.checkD(D.MAC2, 0x320);
  p.checkD(D.MAC3, 0x420);
  p.checkD(D.RGB2, 0xab423214);
  p.checkC(C.FLAG, 0);
  p.logD('bk_mac1', D.MAC1, 0x140);
  p.logD('bk_rgb2', D.RGB2, 0xab423214);
  return p.build();
}

// 25. CDP color + depth cue.
function programCdp() {
  const p = new Builder('gte-cdp');
  identityLighting(p);
  p.setD(D.IR1, 0x400);
  p.setD(D.IR2, 0x800);
  p.setD(D.IR3, 0x800);
  p.setD(D.RGBC, 0xab605040);
  setFarColour(p);
  p.setD(D.IR0, 0x800);
  p.cmd(command(OP.CDP, { sf: true }));
  p.checkD(D.MAC1, 0x280);
  p.checkD(D.MAC2, 0x3c0);
  p.checkD(D.MAC3, 0x480);
  p.checkD(D.IR2, 0x3c0);
  p.checkD(D.RGB2, 0xab483c28);
  p.checkC(C.FLAG, 0);
  p.logD('mac1_mid', D.MAC1, 0x280);
  p.logD('rgb2_mid', D.RGB2, 0xab483c28);
  p.logD('cycles', D.LZCR, 13);

  p.setD(D.IR0, 0x1000);
  p.setD(D.IR1, 0x400);
  p.setD(D.IR2, 0x800);
  p.setD(D.IR3, 0x800);
  p.cmd(command(OP.CDP, { sf: true }));
  p.checkD(D.MAC1, 0x400);
  p.checkD(D.RGB2, 0xab605040);
  p.checkC(C.FLAG, 0);
  p.logD('rgb2_far', D.RGB2, 0xab605040);
  return p.build();
}

// 26. Negative flag checks: partial sums, IR saturation, color clamp, continuation.
function programFlags() {
  const p = new Builder('gte-flags');

  // MVMVA partial sums overflow positive then negative (amidog bug 79).
  p.setC(C.RT11_RT12, pack16(0x7fff, -0x8000));
  p.setC(C.TRX, 0x7fffffff);
  p.setD(D.VXY0, pack16(0x7fff, 0x7fff));
  p.setD(D.VZ0, 0);
  p.cmd(command(OP.MVMVA, { sf: true, mx: 0, v: 0, tx: 0 }));
  p.checkC(C.FLAG, 0xc9000000);
  p.checkD(D.MAC1, 0x7ffffff7);
  p.checkD(D.IR1, 0x7fff);
  p.logC('partial_flag', C.FLAG, 0xc9000000);
  p.logD('partial_mac1', D.MAC1, 0x7ffffff7);

  // NCS background step checks partial sums too; result clamped, color flag red.
  p.setC(C.L11_L12, pack16(1, 0));
  p.setC(C.L22_L23, pack16(1, 0));
  p.setC(C.L33, 0);
  p.setC(C.LR1_LR2, pack16(0x7fff, -0x8000));
  p.setC(C.RBK, 0x7fffffff);
  p.setC(C.GBK, 0);
  p.setC(C.BBK, 0);
  p.setC(C.LR3_LG1, 0);
  p.setC(C.LG2_LG3, 0);
  p.setC(C.LB1_LB2, 0);
  p.setC(C.LB3, 0);
  p.setD(D.RGBC, 0);
  p.cmd(command(OP.NCS));
  p.checkC(C.FLAG, 0xc9200000);
  p.checkD(D.MAC1, 0xffff7001);
  p.checkD(D.IR1, 0xffff8000);
  p.logC('ncs_partial_flag', C.FLAG, 0xc9200000);
  p.logD('ncs_partial_mac1', D.MAC1, 0xffff7001);

  // IR positive saturation via RTPS; command continues despite FLAG.24/31.
  p.setC(C.TRX, 0);
  p.setC(C.TRY, 0);
  p.setC(C.TRZ, 0);
  identityRotation(p);
  p.setC(C.RT11_RT12, pack16(0x7fff, 0));
  p.setD(D.VXY0, pack16(0x7fff, 0));
  p.setD(D.VZ0, 100);
  p.setC(C.H, 1);
  p.cmd(command(OP.RTPS, { sf: true }));
  p.checkD(D.IR1, 0x7fff);
  p.checkC(C.FLAG, 0x81000000);
  p.logD('ir1_sat', D.IR1, 0x7fff);
  p.logC('ir1_sat_flag', C.FLAG, 0x81000000);

  // lm=1 clamps negative IR to zero, still sets the saturation flag.
  p.setC(C.RT11_RT12, pack16(0x7fff, 0));
  p.setD(D.VXY0, pack16(-0x7fff, 0));
  p.cmd(command(OP.RTPS, { sf: true, lm: true }));
  p.checkD(D.IR1, 0);
  p.checkC(C.FLAG, 0x81000000);
  p.logD('ir1_lm', D.IR1, 0);

  // Color clamp to 0 for negative MAC: flags R/G/B (bits 21..19), no error bit 31.
  p.setD(D.IR0, 0x1000);
  p.setD(D.IR1, 0xfffff000);
  p.setD(D.IR2, 0xfffff000);
  p.setD(D.IR3, 0xfffff000);
  p.setD(D.RGBC, 0x99000000);
  p.cmd(command(OP.GPF, { sf: true }));
  p.checkD(D.RGB2, 0x99000000);
  p.checkD(D.MAC1, 0xfffff000);
  p.checkC(C.FLAG, 0x00380000);
  p.logD('color_zero', D.RGB2, 0x99000000);
  p.logC('color_flag', C.FLAG, 0x00380000);

  // Wrong winding / overflow in NCLIP sets MAC0 negative + error bit 31.
  p.setD(D.SXY0, pack16(0x7fff, 0x7fff));
  p.setD(D.SXY1, pack16(0x7fff, -0x8000));
  p.setD(D.SXY2, pack16(-0x8000, -0x8000));
  p.cmd(command(OP.NCLIP));
  p.checkD(D.MAC0, 0x0001ffff);
  p.checkC(C.FLAG, 0x80008000);
  p.logC('nclip_overflow_flag', C.FLAG, 0x80008000);
  return p.build();
}

export const ROUND43_TEST_SOURCES = Object.fromEntries(
  [
    programRegisters(),
    programCycles(),
    programDivide(),
    programRtps(),
    programRtpt(),
    programMvmva(),
    programMvmvaInvalid(),
    programNclip(),
    programAvsz(),
    programOp(),
    programSqr(),
    programGpf(),
    programGpl(),
    programDpcs(),
    programDpct(),
    programDcpl(),
    programIntpl(),
    programNcs(),
    programNct(),
    programNccs(),
    programNcct(),
    programNcds(),
    programNcdt(),
    programCc(),
    programCdp(),
    programFlags(),
  ].map((spec) => [spec.filename, spec]),
);

export function buildRound43TestBinaries() {
  const built = {};
  for (const [filename, spec] of Object.entries(ROUND43_TEST_SOURCES)) {
    built[filename] = assembleMips(spec.source, {
      origin: spec.origin,
      title: `PolyCore PSX R43 GTE test: ${filename}`,
    });
  }
  return built;
}

export function writeRound43TestBinaries(outputDir = ROUND43_OUT_DIR) {
  mkdirSync(outputDir, { recursive: true });
  const built = buildRound43TestBinaries();
  const written = [];
  for (const [filename, binary] of Object.entries(built)) {
    const target = join(outputDir, filename);
    writeFileSync(target, binary.hex, 'utf8');
    written.push({ filename, path: target, bytes: Buffer.byteLength(binary.hex) });
  }
  return { built, written, outputDir };
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedDirectly) {
  const round43 = writeRound43TestBinaries();
  for (const item of round43.written) {
    console.log(`${item.filename}: ${item.bytes} bytes -> ${item.path}`);
  }
  console.log(`Wrote ${round43.written.length} PSX Round 43 GTE programs to ${round43.outputDir}`);
}
