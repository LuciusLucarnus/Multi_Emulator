import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PsxGte,
  GTE_COMMAND,
  GTE_COMMAND_CYCLES,
  GTE_FLAG,
  GTE_FLAG_ERROR_MASK,
  GTE_FLAG_WRITE_MASK,
  GTE_UNR_TABLE,
  GTE_SAVE_STATE_BLOCK,
  GTE_SAVE_STATE_VERSION,
} from '../../systems/psx/Gte.js';
import { PsxSystem } from '../../systems/psx/System.js';
import { R3000A, R3000A_EXCEPTION } from '../../systems/psx/R3000A.js';
import { PsxBus } from '../../systems/psx/Memory.js';
import { assembleMips } from '../../systems/psx/tools/asm-mips.js';

const R = {
  zero: 0, v0: 2, v1: 3, a0: 4, a1: 5, a2: 6, a3: 7,
  t0: 8, t1: 9, t2: 10, t3: 11, t4: 12, t5: 13, t6: 14, t7: 15,
  s0: 16, s1: 17, s2: 18, s3: 19, s4: 20, s5: 21, s6: 22, s7: 23,
  t8: 24, t9: 25, k0: 26, k1: 27, gp: 28, sp: 29, fp: 30, ra: 31,
};

const U32 = (value) => value >>> 0;
const pack = (low, high) => (((low & 0xffff) | ((high & 0xffff) << 16)) >>> 0);

function command(opcode, sf = false, lm = false, mx = 0, v = 0, tx = 0, extra = 0) {
  return (
    (opcode & 0x3f) |
    (sf ? 1 << 19 : 0) |
    (lm ? 1 << 10 : 0) |
    ((mx & 3) << 17) |
    ((v & 3) << 15) |
    ((tx & 3) << 13) |
    extra
  ) >>> 0;
}

const GTE = {
  VXY0: 0, VZ0: 1, VXY1: 2, VZ1: 3, VXY2: 4, VZ2: 5, RGBC: 6, OTZ: 7,
  IR0: 8, IR1: 9, IR2: 10, IR3: 11,
  SXY0: 12, SXY1: 13, SXY2: 14, SXYP: 15,
  SZ0: 16, SZ1: 17, SZ2: 18, SZ3: 19,
  RGB0: 20, RGB1: 21, RGB2: 22, RES1: 23,
  MAC0: 24, MAC1: 25, MAC2: 26, MAC3: 27,
  IRGB: 28, ORGB: 29, LZCS: 30, LZCR_OR_CYCLES: 31,
};

const CTRL = {
  RT11_RT12: 0, RT13_RT21: 1, RT22_RT23: 2, RT31_RT32: 3, RT33: 4,
  TRX: 5, TRY: 6, TRZ: 7,
  L11_L12: 8, L13_L21: 9, L22_L23: 10, L31_L32: 11, L33: 12,
  RBK: 13, GBK: 14, BBK: 15,
  LR1_LR2: 16, LR3_LG1: 17, LG2_LG3: 18, LB1_LB2: 19, LB3: 20,
  RFC: 21, GFC: 22, BFC: 23,
  OFX: 24, OFY: 25, H: 26, DQA: 27, DQB: 28, ZSF3: 29, ZSF4: 30, FLAG: 31,
};

function read(gte, reg) { return gte.readDataRegister(reg) >>> 0; }
function readC(gte, reg) { return gte.readControlRegister(reg) >>> 0; }
function write(gte, reg, value) { gte.writeDataRegister(reg, value); }
function writeC(gte, reg, value) { gte.writeControlRegister(reg, value); }
function flag(gte) { return readC(gte, CTRL.FLAG); }

function setIdentityRotation(gte) {
  writeC(gte, CTRL.RT11_RT12, pack(0x1000, 0));
  writeC(gte, CTRL.RT13_RT21, 0);
  writeC(gte, CTRL.RT22_RT23, pack(0x1000, 0));
  writeC(gte, CTRL.RT31_RT32, 0);
  writeC(gte, CTRL.RT33, 0x1000);
}

function setIdentityLighting(gte) {
  writeC(gte, CTRL.L11_L12, pack(0x1000, 0));
  writeC(gte, CTRL.L13_L21, 0);
  writeC(gte, CTRL.L22_L23, pack(0x1000, 0));
  writeC(gte, CTRL.L31_L32, 0);
  writeC(gte, CTRL.L33, 0x1000);
  writeC(gte, CTRL.LR1_LR2, pack(0x1000, 0));
  writeC(gte, CTRL.LR3_LG1, 0);
  writeC(gte, CTRL.LG2_LG3, pack(0x1000, 0));
  writeC(gte, CTRL.LB1_LB2, 0);
  writeC(gte, CTRL.LB3, 0x1000);
}

function setLightVectors(gte) {
  write(gte, GTE.VXY0, pack(0x400, 0x800));
  write(gte, GTE.VZ0, 0x800);
  write(gte, GTE.VXY1, pack(0x800, 0x400));
  write(gte, GTE.VZ1, 0x800);
  write(gte, GTE.VXY2, pack(0x800, 0x800));
  write(gte, GTE.VZ2, 0x400);
}

test('Round 43 GTE registers: data read masks, sign extension, FIFOs, protected registers and cycle register', () => {
  const gte = new PsxGte();
  // Vector pair and signed Z components.
  write(gte, GTE.VXY0, 0xbbbbaaaa);
  assert.equal(read(gte, GTE.VXY0), 0xbbbbaaaa);
  write(gte, GTE.VZ0, 0x0000ffff);
  assert.equal(read(gte, GTE.VZ0), 0xffffffff);
  write(gte, GTE.VZ0, 0x00007fff);
  assert.equal(read(gte, GTE.VZ0), 0x00007fff);
  // IR0-3 all sign-extend on read, and bytes are low-byte addressed (IR0=8..IR3=11).
  for (let i = 0; i < 4; i++) {
    write(gte, GTE.IR0 + i, 0x00008000);
    assert.equal(read(gte, GTE.IR0 + i), 0xffff8000, `IR${i} reads sign-extended`);
    assert.equal(read(gte, GTE.IR0 + i) | 0, -0x8000);
  }
  // OTZ and SZ0-3 are unsigned 16-bit.
  write(gte, GTE.OTZ, 0x1234ffff);
  assert.equal(read(gte, GTE.OTZ), 0x0000ffff);
  for (let i = 16; i <= 19; i++) {
    write(gte, i, 0xabcd8001);
    assert.equal(read(gte, i), 0x00008001, `SZ register ${i} zero-extends`);
  }
  // RGBC keeps all four bytes, MAC0-3 keep raw 32-bit words.
  write(gte, GTE.RGBC, 0x89abcdef);
  assert.equal(read(gte, GTE.RGBC), 0x89abcdef);
  for (let i = 24; i <= 27; i++) {
    write(gte, i, 0x80001234);
    assert.equal(read(gte, i), 0x80001234);
  }
  // SXYP reads 0 in this round model, but writing it pushes the SXY FIFO.
  write(gte, GTE.SXY0, 0x00010002);
  write(gte, GTE.SXY1, 0x00030004);
  write(gte, GTE.SXY2, 0x00050006);
  assert.equal(read(gte, GTE.SXYP), 0);
  write(gte, GTE.SXYP, 0x00080009);
  assert.equal(read(gte, GTE.SXY0), 0x00030004);
  assert.equal(read(gte, GTE.SXY1), 0x00050006);
  assert.equal(read(gte, GTE.SXY2), 0x00080009);
  assert.equal(read(gte, GTE.SXYP), 0);
  // IRGB/ORGB read 0; writing IRGB expands into IR1-3, ORGB is write-protected.
  const fresh = new PsxGte();
  write(fresh, GTE.IRGB, 31 | (1 << 5) | (2 << 10));
  assert.equal(read(fresh, GTE.IR1), 31 * 128);
  assert.equal(read(fresh, GTE.IR2), 1 * 128);
  assert.equal(read(fresh, GTE.IR3), 2 * 128);
  assert.equal(read(fresh, GTE.IRGB), 0);
  assert.equal(read(fresh, GTE.ORGB), 0);
  write(fresh, GTE.ORGB, 0x7fff);
  assert.equal(read(fresh, GTE.IR1), 31 * 128);
  assert.equal(read(fresh, GTE.IR2), 1 * 128);
  assert.equal(read(fresh, GTE.IR3), 2 * 128);
  // LZCS computes LZCR; register 31 returns command cycles, not LZCR.
  write(fresh, GTE.LZCS, 0x00ffffff);
  assert.equal(fresh.readLzcr(), 8);
  assert.equal(read(fresh, GTE.LZCR_OR_CYCLES), 0, 'register 31 has no LZCR readback');
  write(fresh, GTE.LZCR_OR_CYCLES, 5);
  assert.equal(read(fresh, GTE.LZCR_OR_CYCLES), 0);
  for (const value of [0x00000000, 0x80000000, 0xffffffff]) {
    write(fresh, GTE.LZCS, value);
    assert.equal(fresh.readLzcr(), value === 0 ? 32 : value === 0xffffffff ? 32 : 1);
  }
  // RES1 is a plain read/write word.
  write(gte, GTE.RES1, 0x12345678);
  assert.equal(read(gte, GTE.RES1), 0x12345678);
});

test('Round 43 GTE registers: control pair packing, sign-extended single entries, H bug and FLAG write mask', () => {
  const gte = new PsxGte();
  writeC(gte, CTRL.RT13_RT21, pack(0x1111, 0x2222));
  assert.equal(readC(gte, CTRL.RT13_RT21), 0x22221111);
  writeC(gte, CTRL.RT33, 0x0000ffff);
  assert.equal(readC(gte, CTRL.RT33), 0xffffffff);
  writeC(gte, CTRL.L33, 0x00008000);
  assert.equal(readC(gte, CTRL.L33), 0xffff8000);
  writeC(gte, CTRL.DQA, 0xffff8001);
  assert.equal(readC(gte, CTRL.DQA), 0xffff8001);
  writeC(gte, CTRL.ZSF3, 0xffff8000);
  assert.equal(readC(gte, CTRL.ZSF3), 0xffff8000);
  writeC(gte, CTRL.ZSF4, 0x00007fff);
  assert.equal(readC(gte, CTRL.ZSF4), 0x00007fff);
  writeC(gte, CTRL.DQB, 0x87654321);
  assert.equal(readC(gte, CTRL.DQB), 0x87654321);
  writeC(gte, CTRL.RBK, 0x12345678);
  writeC(gte, CTRL.GBK, 0x9abcdef0);
  writeC(gte, CTRL.BBK, 0x0badf00d);
  assert.equal(readC(gte, CTRL.RBK), 0x12345678);
  assert.equal(readC(gte, CTRL.GBK), 0x9abcdef0);
  assert.equal(readC(gte, CTRL.BBK), 0x0badf00d);
  // H is used as 16-bit unsigned but CFC2/readControlRegister sign-extends it.
  writeC(gte, CTRL.H, 0x0000ffff);
  assert.equal(readC(gte, CTRL.H), 0xffffffff);
  writeC(gte, CTRL.H, 0x00008000);
  assert.equal(readC(gte, CTRL.H), 0xffff8000);
  // FLAG write mask: only bits 12..30, bit 31 is derived from error bits.
  writeC(gte, CTRL.FLAG, 0xffffffff);
  assert.equal(flag(gte), 0xfffff000);
  writeC(gte, CTRL.FLAG, 0x7ffff000);
  assert.equal(flag(gte), 0xfffff000);
  writeC(gte, CTRL.FLAG, 0x80001000);
  assert.equal(flag(gte), 0x00001000, 'bit 31 cannot be stored without error bits');
  writeC(gte, CTRL.FLAG, 0x80000000);
  assert.equal(flag(gte), 0);
  assert.equal(GTE_FLAG_WRITE_MASK, 0x7ffff000);
  assert.equal(GTE_FLAG_ERROR_MASK, 0x7f87e000);
});

test('Round 43 GTE cycles: every official command returns the Polyphemus/DuckStation cycle count via register 31', () => {
  assert.equal(GTE_UNR_TABLE.length, 257);
  const expected = {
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
  };
  assert.deepEqual({ ...GTE_COMMAND_CYCLES }, expected);
  for (const [opcode, cycles] of Object.entries(expected)) {
    const gte = new PsxGte();
    // Safe identity state for commands that would otherwise divide by zero.
    setIdentityRotation(gte);
    setIdentityLighting(gte);
    write(gte, GTE.VZ0, 0x100);
    writeC(gte, CTRL.H, 0x100);
    const known = gte.executeCommand(command(Number(opcode), true));
    assert.equal(known, true, `opcode ${opcode} is known`);
    assert.equal(gte.lastCycles, cycles, `opcode ${opcode} cycles`);
    assert.equal(read(gte, GTE.LZCR_OR_CYCLES), cycles, `opcode ${opcode} register 31`);
    assert.equal(gte.getCommandCyclesLast(), cycles);
  }
  const unknown = new PsxGte();
  writeC(unknown, CTRL.FLAG, 0xfffff000);
  assert.equal(unknown.executeCommand(0x02), false);
  assert.equal(unknown.lastCycles, 1);
  assert.equal(read(unknown, GTE.LZCR_OR_CYCLES), 1);
  assert.equal(flag(unknown), 0, 'unknown command clears FLAG');
  assert.equal(unknown.unknownCommands, 1);
  // Command bits 20..25 are ignored (no fake-command side effects).
  const a = new PsxGte();
  const b = new PsxGte();
  for (const g of [a, b]) {
    setIdentityRotation(g);
    write(g, GTE.VXY0, pack(12, 34));
    write(g, GTE.VZ0, 56);
  }
  a.executeCommand(command(GTE_COMMAND.MVMVA, true, false, 0, 0, 3));
  b.executeCommand(command(GTE_COMMAND.MVMVA, true, false, 0, 0, 3, 0x01f00000));
  assert.equal(read(b, GTE.MAC1), read(a, GTE.MAC1));
  assert.equal(read(b, GTE.MAC3), read(a, GTE.MAC3));
  assert.equal(read(a, GTE.LZCR_OR_CYCLES), 8);
});

test('Round 43 GTE UNR divide: table values, 1FFFF saturation without flag, overflow and zero/negative SZ3', () => {
  const gte = new PsxGte();
  assert.equal(GTE_UNR_TABLE[0], 0xff);
  assert.equal(GTE_UNR_TABLE[127], 0x55);
  assert.equal(GTE_UNR_TABLE[256], 0x00);
  // fe3f/7f20: result saturates to 1FFFF without setting FLAG.17.
  assert.equal(gte.unrDivide(0xfe3f, 0x7f20), 0x1ffff);
  assert.equal(gte.flag, 0);
  // Exact and reciprocals.
  assert.equal(gte.unrDivide(1000, 1000), 0x10000);
  assert.equal(gte.unrDivide(0x1000, 0x4000), 0x4000);
  assert.equal(gte.unrDivide(0x8000, 0x8000), 0x10000);
  // Overflow when H >= 2*SZ3 (including division by zero).
  for (const [n, d] of [[600, 300], [1000, 0], [0, 0], [0x8000, 0x4000]]) {
    const g = new PsxGte();
    assert.equal(g.unrDivide(n, d), 0x1ffff, `${n}/${d} overflow result`);
    assert.equal(flag(g), GTE_FLAG.DIVIDE_OVERFLOW, `${n}/${d} flag 17`);
  }
  // H=0 with SZ3=1 is not overflow and gives 0; H=0xFFFF, SZ3=0x8000 is just below 2*SZ3.
  assert.equal(gte.unrDivide(0, 1), 0);
  assert.equal(gte.flag, 0);
  assert.equal(gte.unrDivide(0xffff, 0x8000), 0x1fffe);
  assert.equal(gte.flag, 0);
  // No NaN/infinity or floating-point rounding leaks forever: results stay 20-bit.
  for (let n = 0; n <= 0xffff; n += 257) {
    for (let d = 1; d <= 0xffff; d += 1023) {
      const q = new PsxGte().unrDivide(n, d);
      assert.ok(Number.isInteger(q) && q >= 0 && q <= 0x1ffff);
    }
  }
});

test('Round 43 GTE FLAG: cleared per command, sticky error bits, bit 31 OR, MAC0/MAC44/IR/color saturation', () => {
  const gte = new PsxGte();
  writeC(gte, CTRL.FLAG, 0x7ffff000);
  write(gte, GTE.SXY0, 0);
  gte.executeCommand(command(GTE_COMMAND.NCLIP));
  assert.equal(flag(gte), 0, 'clean command clears old FLAG');
  // MAC0 overflow via AVSZ4: 0xFFFF*4*0x7FFF overflows signed 32-bit.
  write(gte, GTE.SZ0, 0xffff);
  write(gte, GTE.SZ1, 0xffff);
  write(gte, GTE.SZ2, 0xffff);
  write(gte, GTE.SZ3, 0xffff);
  writeC(gte, CTRL.ZSF4, 0x7fff);
  gte.executeCommand(command(GTE_COMMAND.AVSZ4));
  assert.equal(flag(gte) & GTE_FLAG.MAC0_POSITIVE, GTE_FLAG.MAC0_POSITIVE);
  assert.equal(flag(gte) & GTE_FLAG.SZ3_OTZ_SATURATED, GTE_FLAG.SZ3_OTZ_SATURATED);
  assert.equal(read(gte, GTE.OTZ), 0xffff);
  assert.equal((flag(gte) & GTE_FLAG.ERROR) >>> 0, GTE_FLAG.ERROR);
  // Negative MAC0 overflow via NCLIP with opposite signs.
  const neg = new PsxGte();
  write(neg, GTE.SXY0, pack(0x7fff, 0x7fff));
  write(neg, GTE.SXY1, pack(-0x8000, 0x7fff));
  write(neg, GTE.SXY2, pack(0x7fff, -0x8000));
  neg.executeCommand(command(GTE_COMMAND.NCLIP));
  assert.ok(flag(neg) & (GTE_FLAG.MAC0_POSITIVE | GTE_FLAG.MAC0_NEGATIVE));
  // IR saturation negative/positive, lm=1 clamps to zero and still flags.
  const ir = new PsxGte();
  setIdentityRotation(ir);
  writeC(ir, CTRL.RT11_RT12, pack(0x7fff, 0));
  write(ir, GTE.VXY0, pack(0x7fff, 0));
  write(ir, GTE.VZ0, 0);
  writeC(ir, CTRL.H, 100);
  ir.executeCommand(command(GTE_COMMAND.RTPS, false, false));
  assert.equal(read(ir, GTE.IR1), 0x7fff);
  assert.ok(flag(ir) & GTE_FLAG.IR1_SATURATED);
  const lm = new PsxGte();
  setIdentityRotation(lm);
  writeC(lm, CTRL.RT11_RT12, pack(0x7fff, 0));
  write(lm, GTE.VXY0, pack(-0x7fff, 0));
  writeC(lm, CTRL.H, 100);
  lm.executeCommand(command(GTE_COMMAND.RTPS, false, true));
  assert.equal(read(lm, GTE.IR1), 0);
  assert.ok(flag(lm) & GTE_FLAG.IR1_SATURATED);
  // Color saturation flags R/G/B and clamps to 0/255.
  const color = new PsxGte();
  write(color, GTE.IR0, 0x7fff);
  write(color, GTE.IR1, 0x7fff);
  write(color, GTE.IR2, 0x7fff);
  write(color, GTE.IR3, 0x7fff);
  color.executeCommand(command(GTE_COMMAND.GPF));
  assert.equal(read(color, GTE.RGB2) & 0xff, 0xff);
  assert.ok(flag(color) & GTE_FLAG.COLOR_R_SATURATED);
  assert.ok(flag(color) & GTE_FLAG.COLOR_G_SATURATED);
  assert.ok(flag(color) & GTE_FLAG.COLOR_B_SATURATED);
});

test('Round 43 GTE RTPS: identity, translation, screen offset, projection divide and IR0 depth cue', () => {
  const gte = new PsxGte();
  setIdentityRotation(gte);
  write(gte, GTE.VXY0, pack(100, 200));
  write(gte, GTE.VZ0, 300);
  writeC(gte, CTRL.H, 1000);
  gte.executeCommand(command(GTE_COMMAND.RTPS, true));
  assert.equal(read(gte, GTE.MAC1), 100);
  assert.equal(read(gte, GTE.MAC2), 200);
  assert.equal(read(gte, GTE.MAC3), 300);
  assert.equal(read(gte, GTE.IR1), 100);
  assert.equal(read(gte, GTE.IR2), 200);
  assert.equal(read(gte, GTE.IR3), 300);
  assert.equal(read(gte, GTE.SZ3), 300);

  // Translation and screen offset.
  const tr = new PsxGte();
  setIdentityRotation(tr);
  writeC(tr, CTRL.TRX, 10);
  writeC(tr, CTRL.TRY, 20);
  writeC(tr, CTRL.TRZ, 30);
  write(tr, GTE.VXY0, pack(1, 2));
  write(tr, GTE.VZ0, 3);
  writeC(tr, CTRL.H, 1000);
  tr.executeCommand(command(GTE_COMMAND.RTPS, true));
  assert.equal(read(tr, GTE.MAC1), 11);
  assert.equal(read(tr, GTE.MAC2), 22);
  assert.equal(read(tr, GTE.MAC3), 33);

  const off = new PsxGte();
  setIdentityRotation(off);
  write(off, GTE.VXY0, pack(0, 0));
  write(off, GTE.VZ0, 1000);
  writeC(off, CTRL.H, 1000);
  writeC(off, CTRL.OFX, 320 << 16);
  writeC(off, CTRL.OFY, 240 << 16);
  writeC(off, CTRL.DQB, 0x1000);
  off.executeCommand(command(GTE_COMMAND.RTPS, true));
  assert.equal(read(off, GTE.SXY2), pack(320, 240));
  assert.equal(read(off, GTE.MAC0), 0x1000);
  assert.equal(read(off, GTE.IR0), 1);
  assert.equal(flag(off), 0);

  // H=500, SZ3=300, x=100, y=200 with offsets: scale = UNR(500,300)=0x1AAAB.
  const proj = new PsxGte();
  setIdentityRotation(proj);
  write(proj, GTE.VXY0, pack(100, 200));
  write(proj, GTE.VZ0, 300);
  writeC(proj, CTRL.H, 500);
  writeC(proj, CTRL.OFX, 10 << 16);
  writeC(proj, CTRL.OFY, 20 << 16);
  proj.executeCommand(command(GTE_COMMAND.RTPS, true));
  assert.equal(read(proj, GTE.SXY2), 0x016100b0);
  assert.equal(read(proj, GTE.SXY2) & 0xffff, 176);
  assert.equal(read(proj, GTE.SXY2) >>> 16, 353);
  assert.equal(flag(proj), 0);

  // IR0 comes from the full depth-cue sum, not wrapped MAC0.
  const cue = new PsxGte();
  setIdentityRotation(cue);
  write(cue, GTE.VZ0, 1000);
  writeC(cue, CTRL.H, 1000);
  writeC(cue, CTRL.DQA, 0x7fff);
  writeC(cue, CTRL.DQB, 0x7fffffff);
  cue.executeCommand(command(GTE_COMMAND.RTPS, true));
  assert.ok(flag(cue) & GTE_FLAG.MAC0_POSITIVE);
  assert.equal(read(cue, GTE.IR0), 0x1000);
  assert.ok(flag(cue) & GTE_FLAG.IR0_SATURATED);

  // Depth FIFO pushes SZ1/SZ2/SZ3 to SZ0/SZ1/SZ2.
  const fifo = new PsxGte();
  setIdentityRotation(fifo);
  write(fifo, GTE.SZ1, 1);
  write(fifo, GTE.SZ2, 2);
  write(fifo, GTE.SZ3, 3);
  write(fifo, GTE.VZ0, 400);
  writeC(fifo, CTRL.H, 1000);
  fifo.executeCommand(command(GTE_COMMAND.RTPS, true));
  assert.equal(read(fifo, GTE.SZ0), 1);
  assert.equal(read(fifo, GTE.SZ1), 2);
  assert.equal(read(fifo, GTE.SZ2), 3);
  assert.equal(read(fifo, GTE.SZ3), 400);
});

test('Round 43 GTE RTPS: divide overflow H>=2*SZ3, SZ3=0/negative, screen clamp and IR3 flag quirk', () => {
  // H >= 2*SZ3 boundary: 600/300 overflows, 599/300 works.
  for (const [h, expectedFlag] of [[600, true], [599, false]]) {
    const gte = new PsxGte();
    setIdentityRotation(gte);
    write(gte, GTE.VXY0, pack(1, 0));
    write(gte, GTE.VZ0, 300);
    writeC(gte, CTRL.H, h);
    gte.executeCommand(command(GTE_COMMAND.RTPS, true));
    assert.equal(Boolean(flag(gte) & GTE_FLAG.DIVIDE_OVERFLOW), expectedFlag, `H=${h}`);
    if (expectedFlag) {
      assert.equal(read(gte, GTE.IR1), 1, 'command continues after flag');
    }
  }
  // SZ3=0 sets DIVIDE_OVERFLOW too (0 is used as divisor after clipping).
  const zero = new PsxGte();
  setIdentityRotation(zero);
  write(zero, GTE.VXY0, pack(0, 0));
  write(zero, GTE.VZ0, 0);
  writeC(zero, CTRL.H, 100);
  zero.executeCommand(command(GTE_COMMAND.RTPS, true));
  assert.ok(flag(zero) & GTE_FLAG.DIVIDE_OVERFLOW);
  assert.equal(read(zero, GTE.SZ3), 0);
  // Negative projected Z clips SZ3 to 0 (bit 18), then divides by zero (bit 17).
  const negZ = new PsxGte();
  setIdentityRotation(negZ);
  write(negZ, GTE.VXY0, 0);
  write(negZ, GTE.VZ0, -50);
  writeC(negZ, CTRL.H, 100);
  negZ.executeCommand(command(GTE_COMMAND.RTPS, true));
  assert.ok(flag(negZ) & GTE_FLAG.SZ3_OTZ_SATURATED);
  assert.ok(flag(negZ) & GTE_FLAG.DIVIDE_OVERFLOW);
  assert.equal(read(negZ, GTE.SZ3), 0);
  // Screen X/Y saturate to -0x400..0x3FF and flag bits 14/13, MAC0 overflow still flagged.
  const clamp = new PsxGte();
  setIdentityRotation(clamp);
  write(clamp, GTE.VXY0, pack(1, -1));
  write(clamp, GTE.VZ0, 100);
  writeC(clamp, CTRL.H, 100);
  writeC(clamp, CTRL.OFX, 0x7fffffff);
  writeC(clamp, CTRL.OFY, 0x80000000);
  clamp.executeCommand(command(GTE_COMMAND.RTPS, true));
  assert.ok(flag(clamp) & GTE_FLAG.SX2_SATURATED);
  assert.ok(flag(clamp) & GTE_FLAG.SY2_SATURATED);
  assert.ok(flag(clamp) & GTE_FLAG.MAC0_POSITIVE);
  assert.ok(flag(clamp) & GTE_FLAG.MAC0_NEGATIVE);
  const sxy = read(clamp, GTE.SXY2);
  assert.equal(sxy & 0xffff, 0x03ff);
  assert.equal((sxy >>> 16) & 0xffff, 0xfc00);
  // IR3 flag is judged on z>>12 even when sf=0; stored IR3 still clamps.
  const quirk = new PsxGte();
  setIdentityRotation(quirk);
  write(quirk, GTE.VXY0, 0);
  write(quirk, GTE.VZ0, 0x4000);
  writeC(quirk, CTRL.H, 1000);
  quirk.executeCommand(command(GTE_COMMAND.RTPS, false));
  assert.equal(read(quirk, GTE.MAC3), 0x04000000);
  assert.equal(read(quirk, GTE.IR3), 0x7fff);
  assert.equal(flag(quirk) & GTE_FLAG.IR3_SATURATED, 0, 'z>>12=0x4000 is in range, no bit 22');
  // Translation pushes z>>12 above 0x7fff -> bit 22 set.
  const quirk2 = new PsxGte();
  setIdentityRotation(quirk2);
  write(quirk2, GTE.VXY0, 0);
  write(quirk2, GTE.VZ0, 0x7fff);
  writeC(quirk2, CTRL.TRZ, 1);
  writeC(quirk2, CTRL.H, 1000);
  quirk2.executeCommand(command(GTE_COMMAND.RTPS, false));
  assert.ok(flag(quirk2) & GTE_FLAG.IR3_SATURATED);
});

test('Round 43 GTE RTPT: transforms V0-V2, shares SZY/SX/colour FIFOs and updates IR0 only at the last vertex', () => {
  const gte = new PsxGte();
  setIdentityRotation(gte);
  write(gte, GTE.VXY0, pack(1, 1));
  write(gte, GTE.VZ0, 100);
  write(gte, GTE.VXY1, pack(2, 2));
  write(gte, GTE.VZ1, 200);
  write(gte, GTE.VXY2, pack(3, 3));
  write(gte, GTE.VZ2, 300);
  writeC(gte, CTRL.H, 100);
  gte.executeCommand(command(GTE_COMMAND.RTPT, true));
  assert.equal(read(gte, GTE.SZ1), 100);
  assert.equal(read(gte, GTE.SZ2), 200);
  assert.equal(read(gte, GTE.SZ3), 300);
  assert.equal(read(gte, GTE.MAC3), 300);
  assert.equal(read(gte, GTE.IR3), 300);
  // Uniform depth keeps scale=1 so the SXY FIFO holds the three projected vertices.
  const sxy = new PsxGte();
  setIdentityRotation(sxy);
  write(sxy, GTE.VXY0, pack(1, 1));
  write(sxy, GTE.VZ0, 100);
  write(sxy, GTE.VXY1, pack(2, 2));
  write(sxy, GTE.VZ1, 100);
  write(sxy, GTE.VXY2, pack(3, 3));
  write(sxy, GTE.VZ2, 100);
  writeC(sxy, CTRL.H, 100);
  sxy.executeCommand(command(GTE_COMMAND.RTPT, true));
  assert.equal(read(sxy, GTE.SXY0), pack(1, 1));
  assert.equal(read(sxy, GTE.SXY1), pack(2, 2));
  assert.equal(read(sxy, GTE.SXY2), pack(3, 3));
  // Only the last vertex computes IR0/MAC0 (H=SZ=300 -> 0x10000; DQA=0, DQB=0x2000 -> IR0=2).
  writeC(gte, CTRL.DQA, 0);
  writeC(gte, CTRL.DQB, 0x2000);
  const g2 = new PsxGte();
  setIdentityRotation(g2);
  write(g2, GTE.VZ0, 100);
  write(g2, GTE.VZ1, 200);
  write(g2, GTE.VZ2, 300);
  writeC(g2, CTRL.H, 300);
  writeC(g2, CTRL.DQA, 0);
  writeC(g2, CTRL.DQB, 0x2000);
  g2.executeCommand(command(GTE_COMMAND.RTPT, true));
  assert.equal(read(g2, GTE.IR0), 2);
  assert.equal(read(g2, GTE.MAC0), 0x2000);
  // RTPT cycle count is 23, not 3*15.
  assert.equal(read(g2, GTE.LZCR_OR_CYCLES), 23);
});

test('Round 43 GTE NCLIP and AVSZ3/AVSZ4: signed area, average Z, saturation and cancellation', () => {
  const gte = new PsxGte();
  write(gte, GTE.SXY0, pack(0, 0));
  write(gte, GTE.SXY1, pack(10, 0));
  write(gte, GTE.SXY2, pack(0, 10));
  gte.executeCommand(command(GTE_COMMAND.NCLIP));
  assert.equal(read(gte, GTE.MAC0), 100);
  write(gte, GTE.SXY1, pack(0, 10));
  write(gte, GTE.SXY2, pack(10, 0));
  gte.executeCommand(command(GTE_COMMAND.NCLIP));
  assert.equal(read(gte, GTE.MAC0), U32(-100));
  write(gte, GTE.SXY0, pack(5, 5));
  write(gte, GTE.SXY1, pack(5, 5));
  write(gte, GTE.SXY2, pack(5, 5));
  gte.executeCommand(command(GTE_COMMAND.NCLIP));
  assert.equal(read(gte, GTE.MAC0), 0);
  // AVSZ3 uses SZ1..SZ3 and ZSF3 (signed 16-bit).
  const avg = new PsxGte();
  write(avg, GTE.SZ0, 1000);
  write(avg, GTE.SZ1, 100);
  write(avg, GTE.SZ2, 200);
  write(avg, GTE.SZ3, 300);
  writeC(avg, CTRL.ZSF3, Math.trunc(0x1000 / 3));
  avg.executeCommand(command(GTE_COMMAND.AVSZ3));
  const expected3 = Math.trunc(0x1000 / 3) * 600;
  assert.equal(read(avg, GTE.MAC0), expected3);
  assert.equal(read(avg, GTE.OTZ), expected3 >> 12);
  assert.equal(flag(avg), 0);
  // AVSZ4 uses all four SZ values.
  const avg4 = new PsxGte();
  write(avg4, GTE.SZ0, 100);
  write(avg4, GTE.SZ1, 200);
  write(avg4, GTE.SZ2, 300);
  write(avg4, GTE.SZ3, 400);
  writeC(avg4, CTRL.ZSF4, 0x400);
  avg4.executeCommand(command(GTE_COMMAND.AVSZ4));
  assert.equal(read(avg4, GTE.MAC0), 0x400 * 1000);
  assert.equal(read(avg4, GTE.OTZ), 250);
  // Negative average clips OTZ to 0 and flags bit 18.
  const neg = new PsxGte();
  write(neg, GTE.SZ1, 100);
  write(neg, GTE.SZ2, 100);
  write(neg, GTE.SZ3, 100);
  writeC(neg, CTRL.ZSF3, -0x1000);
  neg.executeCommand(command(GTE_COMMAND.AVSZ3));
  assert.equal(read(neg, GTE.OTZ), 0);
  assert.ok(flag(neg) & GTE_FLAG.SZ3_OTZ_SATURATED);
});

test('Round 43 GTE MVMVA: all matrices/vectors/translations including mx=3, v=3, cv=2 bug and cv=3', () => {
  const gte = new PsxGte();
  setIdentityRotation(gte);
  write(gte, GTE.VXY0, pack(7, 8));
  write(gte, GTE.VZ0, 9);
  gte.executeCommand(command(GTE_COMMAND.MVMVA, true, false, 0, 0, 3));
  assert.equal(read(gte, GTE.MAC1), 7);
  assert.equal(read(gte, GTE.MAC2), 8);
  assert.equal(read(gte, GTE.MAC3), 9);

  // V1, V2 and v=3 (IR vector).
  write(gte, GTE.VXY1, pack(11, 12));
  write(gte, GTE.VZ1, 13);
  gte.executeCommand(command(GTE_COMMAND.MVMVA, true, false, 0, 1, 3));
  assert.equal(read(gte, GTE.MAC1), 11);
  write(gte, GTE.VXY2, pack(21, 22));
  write(gte, GTE.VZ2, 23);
  gte.executeCommand(command(GTE_COMMAND.MVMVA, true, false, 0, 2, 3));
  assert.equal(read(gte, GTE.MAC1), 21);
  write(gte, GTE.IR1, 31);
  write(gte, GTE.IR2, 32);
  write(gte, GTE.IR3, 33);
  gte.executeCommand(command(GTE_COMMAND.MVMVA, true, false, 0, 3, 3));
  assert.equal(read(gte, GTE.MAC1), 31);
  assert.equal(read(gte, GTE.MAC2), 32);
  assert.equal(read(gte, GTE.MAC3), 33);

  // Translations TR, BK, no translation; FC bugged translation discards product 1.
  const tr = new PsxGte();
  setIdentityRotation(tr);
  writeC(tr, CTRL.TRX, 5);
  writeC(tr, CTRL.RBK, 7);
  writeC(tr, CTRL.RFC, 0x7fffffff);
  write(tr, GTE.VXY0, pack(1, 1));
  write(tr, GTE.VZ0, 1);
  tr.executeCommand(command(GTE_COMMAND.MVMVA, true, false, 0, 0, 0));
  assert.equal(read(tr, GTE.MAC1), 6);
  tr.executeCommand(command(GTE_COMMAND.MVMVA, true, false, 0, 0, 1));
  assert.equal(read(tr, GTE.MAC1), 8);
  tr.executeCommand(command(GTE_COMMAND.MVMVA, true, false, 0, 0, 2));
  assert.equal(read(tr, GTE.MAC1), 0, 'cv=2 keeps only M12*Vy+M13*Vz');
  assert.ok(flag(tr) & GTE_FLAG.MAC1_POSITIVE, 'discarded FC translation still flags bit 30');

  // mx=3 garbage matrix: [-R*16, +R*16, IR0; RT13 x3; RT22 x3].
  const garbage = new PsxGte();
  writeC(garbage, CTRL.RT13_RT21, pack(0x400, 0));
  writeC(garbage, CTRL.RT22_RT23, pack(0x800, 0));
  writeC(garbage, CTRL.RT33, 0x1000);
  write(garbage, GTE.RGBC, 0x10);
  write(garbage, GTE.IR0, 0x1234);
  write(garbage, GTE.VXY0, pack(1, 2));
  write(garbage, GTE.VZ0, 3);
  garbage.executeCommand(command(GTE_COMMAND.MVMVA, true, false, 3, 0, 3));
  assert.equal(read(garbage, GTE.MAC1), 3);
  assert.equal(read(garbage, GTE.MAC2), 1);
  assert.equal(read(garbage, GTE.MAC3), 3);
  assert.equal(flag(garbage), 0);

  // All 64 mx/v/cv combinations execute without aborting and leave finite register state.
  for (let mx = 0; mx < 4; mx++) {
    for (let v = 0; v < 4; v++) {
      for (let cv = 0; cv < 4; cv++) {
        const g = new PsxGte();
        setIdentityRotation(g);
        setIdentityLighting(g);
        setLightVectors(g);
        write(g, GTE.RGBC, 0xffffffff);
        writeC(g, CTRL.RFC, 0x7fffffff);
        const known = g.executeCommand(command(GTE_COMMAND.MVMVA, true, false, mx, v, cv));
        assert.equal(known, true);
        assert.equal(read(g, GTE.LZCR_OR_CYCLES), 8);
        for (const reg of [GTE.MAC1, GTE.MAC2, GTE.MAC3, GTE.IR1, GTE.IR2, GTE.IR3]) {
          assert.ok(Number.isInteger(read(g, reg)));
        }
      }
    }
  }

  // Partial sums are checked and wrapped after every product (amidog bug 79).
  const partial = new PsxGte();
  writeC(partial, CTRL.RT11_RT12, pack(0x7fff, -0x8000));
  writeC(partial, CTRL.TRX, 0x7fffffff);
  write(partial, GTE.VXY0, pack(0x7fff, 0x7fff));
  partial.executeCommand(command(GTE_COMMAND.MVMVA, true, false, 0, 0, 0));
  assert.equal(
    flag(partial),
    U32(0x80000000 | GTE_FLAG.MAC1_POSITIVE | GTE_FLAG.MAC1_NEGATIVE | GTE_FLAG.IR1_SATURATED),
  );
  assert.equal(read(partial, GTE.MAC1), 0x7ffffff7);
});

test('Round 43 GTE light/color commands: NCS/NCT, NCCS/NCCT, NCDS/NCDT, CC/CDP, depth cue/INTPL/GPF/GPL', () => {
  // NCS: light vector, light-color matrix, background, color FIFO and CODE.
  const ncs = new PsxGte();
  setIdentityLighting(ncs);
  write(ncs, GTE.VXY0, pack(0x400, 0x800));
  write(ncs, GTE.VZ0, 0x800);
  write(ncs, GTE.RGBC, 0xab605040);
  ncs.executeCommand(command(GTE_COMMAND.NCS, true));
  assert.equal(read(ncs, GTE.MAC1), 0x400);
  assert.equal(read(ncs, GTE.MAC2), 0x800);
  assert.equal(read(ncs, GTE.MAC3), 0x800);
  assert.equal(read(ncs, GTE.IR1), 0x400);
  assert.equal(read(ncs, GTE.RGB2), 0xab808040);
  assert.equal(flag(ncs), 0);

  // Background BK is added in the second matrix step.
  const bk = new PsxGte();
  setIdentityLighting(bk);
  writeC(bk, CTRL.RBK, 0x100);
  writeC(bk, CTRL.GBK, 0x200);
  writeC(bk, CTRL.BBK, 0x300);
  write(bk, GTE.VXY0, pack(0x400, 0x800));
  write(bk, GTE.VZ0, 0x800);
  write(bk, GTE.RGBC, 0xab605040);
  bk.executeCommand(command(GTE_COMMAND.NCS, true));
  assert.equal(read(bk, GTE.MAC1), 0x500);
  assert.equal(read(bk, GTE.RGB2), 0xabb0a050);

  // NCT pushes three colours: RGB0=V0, RGB1=V1, RGB2=V2.
  const nct = new PsxGte();
  setIdentityLighting(nct);
  setLightVectors(nct);
  write(nct, GTE.RGBC, 0xcd000000);
  nct.executeCommand(command(GTE_COMMAND.NCT, true));
  assert.equal(read(nct, GTE.RGB0), 0xcd808040);
  assert.equal(read(nct, GTE.RGB1), 0xcd804080);
  assert.equal(read(nct, GTE.RGB2), 0xcd408080);
  assert.equal(read(nct, GTE.IR3), 0x400);

  // NCCS: surface colour multiplies the lit IR vector (sf=1, /4096 gives 8-bit colour).
  const nccs = new PsxGte();
  setIdentityLighting(nccs);
  write(nccs, GTE.VXY0, pack(0x400, 0x800));
  write(nccs, GTE.VZ0, 0x800);
  write(nccs, GTE.RGBC, 0xab605040);
  nccs.executeCommand(command(GTE_COMMAND.NCCS, true));
  assert.equal(read(nccs, GTE.MAC1), 0x100);
  assert.equal(read(nccs, GTE.MAC2), 0x280);
  assert.equal(read(nccs, GTE.MAC3), 0x300);
  assert.equal(read(nccs, GTE.RGB2), 0xab302810);
  assert.equal(read(nccs, GTE.IR3), 0x300);

  // NCCT pushes three surface colours.
  const ncct = new PsxGte();
  setIdentityLighting(ncct);
  setLightVectors(ncct);
  write(ncct, GTE.RGBC, 0xab605040);
  ncct.executeCommand(command(GTE_COMMAND.NCCT, true));
  assert.equal(read(ncct, GTE.RGB0), 0xab302810);
  assert.equal(read(ncct, GTE.RGB1), 0xab301420);
  assert.equal(read(ncct, GTE.RGB2), 0xab182820);

  // NCDS: far colour (RFC/GFC/BFC in 1.27.4, i.e. colour*16) with IR0=0.5.
  const ncds = new PsxGte();
  setIdentityLighting(ncds);
  write(ncds, GTE.VXY0, pack(0x400, 0x800));
  write(ncds, GTE.VZ0, 0x800);
  write(ncds, GTE.RGBC, 0xab605040);
  writeC(ncds, CTRL.RFC, 0x400);
  writeC(ncds, CTRL.GFC, 0x500);
  writeC(ncds, CTRL.BFC, 0x600);
  write(ncds, GTE.IR0, 0x800);
  ncds.executeCommand(command(GTE_COMMAND.NCDS, true));
  assert.equal(read(ncds, GTE.RGB2), 0xab483c28);
  assert.equal(read(ncds, GTE.MAC1), 0x280);
  assert.equal(flag(ncds), 0);

  // NCDT pushes three depth-cued colours.
  const ncdt = new PsxGte();
  setIdentityLighting(ncdt);
  setLightVectors(ncdt);
  write(ncdt, GTE.RGBC, 0xab605040);
  writeC(ncdt, CTRL.RFC, 0x400);
  writeC(ncdt, CTRL.GFC, 0x500);
  writeC(ncdt, CTRL.BFC, 0x600);
  write(ncdt, GTE.IR0, 0x800);
  ncdt.executeCommand(command(GTE_COMMAND.NCDT, true));
  assert.equal(read(ncdt, GTE.RGB0), 0xab483c28);
  assert.equal(read(ncdt, GTE.RGB1), 0xab483230);
  assert.equal(read(ncdt, GTE.RGB2), 0xab3c3c30);

  // CC: colour matrix * current IR + BK, then surface colour.
  const cc = new PsxGte();
  setIdentityLighting(cc);
  write(cc, GTE.IR1, 0x400);
  write(cc, GTE.IR2, 0x800);
  write(cc, GTE.IR3, 0x800);
  write(cc, GTE.RGBC, 0xab605040);
  cc.executeCommand(command(GTE_COMMAND.CC, true));
  assert.equal(read(cc, GTE.RGB2), 0xab302810);
  assert.equal(read(cc, GTE.MAC1), 0x100);

  // CDP: same as CC followed by depth cue.
  const cdp = new PsxGte();
  setIdentityLighting(cdp);
  write(cdp, GTE.IR1, 0x400);
  write(cdp, GTE.IR2, 0x800);
  write(cdp, GTE.IR3, 0x800);
  write(cdp, GTE.RGBC, 0xab605040);
  writeC(cdp, CTRL.RFC, 0x400);
  writeC(cdp, CTRL.GFC, 0x500);
  writeC(cdp, CTRL.BFC, 0x600);
  write(cdp, GTE.IR0, 0x800);
  cdp.executeCommand(command(GTE_COMMAND.CDP, true));
  assert.equal(read(cdp, GTE.RGB2), 0xab483c28);

  // DPCS: interpolate RGBC toward FC with IR0, CODE passes through.
  const dpcs = new PsxGte();
  write(dpcs, GTE.RGBC, 0xab302010);
  writeC(dpcs, CTRL.RFC, 0x400);
  writeC(dpcs, CTRL.GFC, 0x500);
  writeC(dpcs, CTRL.BFC, 0x600);
  write(dpcs, GTE.IR0, 0x800);
  dpcs.executeCommand(command(GTE_COMMAND.DPCS, true));
  assert.equal(read(dpcs, GTE.RGB2), 0xab483828);
  assert.equal(read(dpcs, GTE.MAC1), 0x280);

  // DPCT reads RGB0, RGB1, RGB2 in turn and rewrites the FIFO with the results.
  const dpct = new PsxGte();
  write(dpct, GTE.RGBC, 0xcd000000);
  writeC(dpct, CTRL.RFC, 0x400);
  writeC(dpct, CTRL.GFC, 0x500);
  writeC(dpct, CTRL.BFC, 0x600);
  write(dpct, GTE.IR0, 0x800);
  write(dpct, GTE.RGB0, 0x00302010);
  write(dpct, GTE.RGB1, 0x00605040);
  write(dpct, GTE.RGB2, 0x00a09080);
  dpct.executeCommand(command(GTE_COMMAND.DPCT, true));
  assert.equal(read(dpct, GTE.RGB0), 0xcd483828);
  assert.equal(read(dpct, GTE.RGB1), 0xcd605040);
  assert.equal(read(dpct, GTE.RGB2), 0xcd807060);

  // DCPL and INTPL.
  const dcpl = new PsxGte();
  write(dcpl, GTE.IR1, 0x400);
  write(dcpl, GTE.IR2, 0x800);
  write(dcpl, GTE.IR3, 0x800);
  write(dcpl, GTE.RGBC, 0xab302010);
  writeC(dcpl, CTRL.RFC, 0x400);
  writeC(dcpl, CTRL.GFC, 0x500);
  writeC(dcpl, CTRL.BFC, 0x600);
  write(dcpl, GTE.IR0, 0x800);
  dcpl.executeCommand(command(GTE_COMMAND.DCPL, true));
  assert.equal(read(dcpl, GTE.RGB2), 0xab3c3022);
  assert.equal(read(dcpl, GTE.MAC1), 0x220);

  const intpl = new PsxGte();
  write(intpl, GTE.IR1, 0x400);
  write(intpl, GTE.IR2, 0x800);
  write(intpl, GTE.IR3, 0x800);
  write(intpl, GTE.RGBC, 0xab000000);
  writeC(intpl, CTRL.RFC, 0x400);
  writeC(intpl, CTRL.GFC, 0x500);
  writeC(intpl, CTRL.BFC, 0x600);
  write(intpl, GTE.IR0, 0x800);
  intpl.executeCommand(command(GTE_COMMAND.INTPL, true));
  assert.equal(read(intpl, GTE.RGB2), 0xab706840);
  assert.equal(read(intpl, GTE.MAC2), 0x680);

  // GPF scales IR by IR0 and clamps colours; GPL adds to the pre-shifted MAC.
  const gpf = new PsxGte();
  write(gpf, GTE.IR0, 0x1000);
  write(gpf, GTE.IR1, 0x400);
  write(gpf, GTE.IR2, 0x800);
  write(gpf, GTE.IR3, 0x1000);
  write(gpf, GTE.RGBC, 0xb0000000);
  gpf.executeCommand(command(GTE_COMMAND.GPF, true));
  assert.equal(read(gpf, GTE.RGB2), 0xb0ff8040);
  assert.ok(flag(gpf) & GTE_FLAG.COLOR_B_SATURATED);

  const gpl = new PsxGte();
  write(gpl, GTE.MAC1, 100);
  write(gpl, GTE.MAC2, 200);
  write(gpl, GTE.MAC3, 300);
  write(gpl, GTE.IR0, 2);
  write(gpl, GTE.IR1, 1);
  write(gpl, GTE.IR2, 2);
  write(gpl, GTE.IR3, 3);
  gpl.executeCommand(command(GTE_COMMAND.GPL));
  assert.equal(read(gpl, GTE.MAC1), 102);
  assert.equal(read(gpl, GTE.MAC2), 204);
  assert.equal(read(gpl, GTE.MAC3), 306);
});

test('Round 43 GTE SQR and OP: squares, cross product, shift and saturation', () => {
  const sqr = new PsxGte();
  write(sqr, GTE.IR1, 4);
  write(sqr, GTE.IR2, 5);
  write(sqr, GTE.IR3, 6);
  sqr.executeCommand(command(GTE_COMMAND.SQR));
  assert.equal(read(sqr, GTE.MAC1), 16);
  assert.equal(read(sqr, GTE.MAC2), 25);
  assert.equal(read(sqr, GTE.MAC3), 36);
  assert.equal(read(sqr, GTE.IR1), 16);
  const neg = new PsxGte();
  write(neg, GTE.IR1, U32(-4));
  neg.executeCommand(command(GTE_COMMAND.SQR));
  assert.equal(read(neg, GTE.MAC1), 16);
  // SQR with sf=1 shifts the square right by 12.
  const shifted = new PsxGte();
  write(shifted, GTE.IR1, 0x1000);
  shifted.executeCommand(command(GTE_COMMAND.SQR, true));
  assert.equal(read(shifted, GTE.MAC1), 0x1000);
  // Positive saturation of IR1 from a 32-bit square sets FLAG.24.
  const sat = new PsxGte();
  write(sat, GTE.IR1, 0x7fff);
  sat.executeCommand(command(GTE_COMMAND.SQR));
  assert.equal(read(sat, GTE.MAC1), 0x3fff0001);
  assert.equal(read(sat, GTE.IR1), 0x7fff);
  assert.ok(flag(sat) & GTE_FLAG.IR1_SATURATED);

  const op = new PsxGte();
  writeC(op, CTRL.RT11_RT12, pack(2, 0));
  writeC(op, CTRL.RT22_RT23, pack(3, 0));
  writeC(op, CTRL.RT33, 4);
  write(op, GTE.IR1, 5);
  write(op, GTE.IR2, 6);
  write(op, GTE.IR3, 7);
  op.executeCommand(command(GTE_COMMAND.OP));
  assert.equal(read(op, GTE.MAC1), U32(3 * 7 - 4 * 6));
  assert.equal(read(op, GTE.MAC2), 4 * 5 - 2 * 7);
  assert.equal(read(op, GTE.MAC3), U32(2 * 6 - 3 * 5));
  assert.equal(read(op, GTE.IR1) | 0, 3 * 7 - 4 * 6);
  assert.equal(read(op, GTE.IR2), 6);
  assert.equal(read(op, GTE.IR3) | 0, 2 * 6 - 3 * 5);
});

test('Round 43 GTE CPU wiring: COP2 moves execute, MFC2/CFC2 load delay and LWC2/SWC2 alignment', () => {
  const bus = new PsxBus();
  const system = new PsxSystem({ bus });
  const program = assembleMips(`
_start:
  li $t0, 0x00001234
  mtc2 $t0, $9          ; IR1 = 0x1234
  li $t0, 0x0000abcd
  ctc2 $t0, $26         ; H = 0xabcd (reads back sign-extended)
  mfc2 $t1, $9
  addiu $t2, $t1, 1     ; load-delay slot: still old $t1 = 0
  nop
  addiu $t3, $t1, 1     ; now 0x1235
  cfc2 $t4, $26
  nop
  li $s0, 0x80010400
  li $t5, 0x11223344
  sw $t5, 0($s0)
  lwc2 $0, 0($s0)       ; GTE VXY0 = memory word
  swc2 $0, 4($s0)       ; store GTE VXY0
  mfc2 $t6, $0
  nop
  li $t0, 100
  mtc2 $t0, $9          ; IR1 = 100 for a non-saturating SQR
  cop2 0x00001228       ; SQR
  mfc2 $s1, $25         ; MAC1 = IR1^2
  nop
  mfc2 $s2, $31         ; cycles register = 5
  nop
  cfc2 $s3, $31         ; FLAG
  nop
_halt:
  j _halt
  nop
`, { origin: 0x80000000 });
  system.bus.loadWords(program.origin, program.words);
  system.cpu.pc = program.origin;
  let steps = 0;
  while (steps < 200 && !system.isSelfJump()) {
    system.step();
    steps++;
  }
  assert.ok(system.isSelfJump());
  assert.equal(system.cpu.lastException, null);
  assert.equal(system.cpu.regs[R.t2], 1, 'MFC2 result is not visible in its delay slot');
  assert.equal(system.cpu.regs[R.t3], 0x1235, 'MFC2 result visible after delay slot');
  assert.equal(system.cpu.regs[R.t4], 0xffffabcd, 'CFC2 H sign-extended with load delay');
  assert.equal(system.cpu.regs[R.t6], 0x11223344, 'LWC2/MFC2 round trip');
  assert.equal(system.bus.read32(0x80010404), 0x11223344, 'SWC2 stores GTE data register');
  assert.equal(system.cpu.regs[R.s1], 100 * 100, 'COP2 SQR executed through CPU');
  assert.equal(system.cpu.regs[R.s2], 5, 'MFC2 reg31 returns last command cycles');
  assert.equal(system.cpu.regs[R.s3], 0);
  assert.equal(system.gte.unknownCommands, 0);

  // LWC2/SWC2 raise address errors for unaligned addresses; unaligned SWC2 is ADES.
  const alignment = new PsxSystem();
  alignment.bus.loadWords(0x80000000, [
    0x24080001, // addiu $t0,$zero,1 (base 1)
    0x3c090001, // lui $t1,0x8001 -> 0x80010000 (unmapped ok)
    // lwc2 $0,0($t0) -> address 1 ADEL
    0xc9000000,
  ]);
  alignment.cpu.pc = 0x80000000;
  alignment.step();
  alignment.step();
  alignment.step();
  assert.ok(alignment.cpu.lastException);
  assert.equal(alignment.cpu.lastException.code, R3000A_EXCEPTION.ADEL);
  // SWC2 misaligned -> ADES.
  const sw = new PsxSystem();
  sw.bus.loadWords(0x80000000, [
    0x24080001, // addiu $t0,$zero,1
    0xe9000000, // swc2 $0,0($t0)
  ]);
  sw.cpu.pc = 0x80000000;
  sw.step();
  sw.step();
  assert.equal(sw.cpu.lastException.code, R3000A_EXCEPTION.ADES);
  // Without a GTE attached, COP2 is reserved (CPU standalone compatibility).
  const bareBus = new PsxBus();
  const bare = new R3000A(bareBus);
  bareBus.loadWords(0x80000000, [0x4a000028]); // COP2 SQR
  bare.pc = 0x80000000;
  bare.step();
  assert.equal(bare.lastException.code, R3000A_EXCEPTION.RESERVED_INSTRUCTION);
});

test('Round 43 GTE save state: versioned block round-trips, System v5 wraps it, old PSX states reset GTE', () => {
  const sys = new PsxSystem();
  sys.bus.loadWords(0x80000000, [0x24010007, 0, 0, 0]);
  sys.cpu.pc = 0x80000000;
  sys.step();
  const gte = sys.gte;
  setIdentityRotation(gte);
  setIdentityLighting(gte);
  write(gte, GTE.VXY0, pack(0x400, 0x800));
  write(gte, GTE.VZ0, 0x800);
  write(gte, GTE.RGBC, 0xab605040);
  gte.executeCommand(command(GTE_COMMAND.NCCS, true));
  write(gte, GTE.LZCS, 0x00ffffff);
  const saved = sys.saveState();
  assert.equal(saved.system, 'PSX');
  assert.equal(saved.version, 5);
  assert.equal(saved.blocks.tlb.block, 'tlb');
  assert.equal(saved.blocks.cache.block, 'cache');
  assert.equal(saved.blocks.gte.block, GTE_SAVE_STATE_BLOCK);
  assert.equal(saved.blocks.gte.version, GTE_SAVE_STATE_VERSION);
  assert.equal(saved.blocks.spu.block, 'spu');
  assert.equal(saved.blocks.spu.version, 1);
  assert.equal(saved.blocks.gte.state.lastCycles, 17);
  const expected = {
    ir1: read(gte, GTE.IR1),
    mac1: read(gte, GTE.MAC1),
    mac2: read(gte, GTE.MAC2),
    mac3: read(gte, GTE.MAC3),
    rgb2: read(gte, GTE.RGB2),
    cycles: read(gte, GTE.LZCR_OR_CYCLES),
    flag: flag(gte),
    lzcr: gte.readLzcr(),
  };
  // Mutate current instance so restoration is observable.
  gte.reset();
  write(gte, GTE.IR1, 0x7777);
  gte.executeCommand(command(GTE_COMMAND.NCLIP));
  assert.equal(read(gte, GTE.IR1), 0x7777);
  assert.equal(sys.loadState(saved), true);
  assert.equal(read(sys.gte, GTE.IR1), expected.ir1);
  assert.equal(read(sys.gte, GTE.MAC1), expected.mac1);
  assert.equal(read(sys.gte, GTE.MAC2), expected.mac2);
  assert.equal(read(sys.gte, GTE.MAC3), expected.mac3);
  assert.equal(read(sys.gte, GTE.RGB2), expected.rgb2);
  assert.equal(read(sys.gte, GTE.LZCR_OR_CYCLES), expected.cycles);
  assert.equal(flag(sys.gte), expected.flag);
  assert.equal(sys.gte.readLzcr(), expected.lzcr);
  assert.equal(sys.cpu.regs[1], 7);

  // Old version-1 PSX state with only cpu+spu blocks loads and resets the GTE.
  const restoredOld = new PsxSystem();
  write(restoredOld.gte, GTE.IR1, 0x5555);
  restoredOld.gte.executeCommand(command(GTE_COMMAND.RTPS));
  const oldBlocks = { cpu: saved.blocks.cpu, spu: saved.blocks.spu };
  assert.equal(restoredOld.loadState({ system: 'PSX', version: 1, blocks: oldBlocks }), true);
  assert.equal(restoredOld.cpu.regs[1], 7);
  assert.equal(read(restoredOld.gte, GTE.IR1), 0);
  assert.equal(read(restoredOld.gte, GTE.MAC1), 0);
  assert.equal(flag(restoredOld.gte), 0);
  assert.equal(read(restoredOld.gte, GTE.LZCR_OR_CYCLES), 0);
  // Raw legacy CPU snapshot also loads and resets the GTE.
  const rawOld = new PsxSystem();
  write(rawOld.gte, GTE.IR1, 0x4444);
  assert.equal(rawOld.loadState(saved.blocks.cpu), true);
  assert.equal(rawOld.cpu.regs[1], 7);
  assert.equal(read(rawOld.gte, GTE.IR1), 0);
  // Unsupported GTE block version is rejected.
  const bad = new PsxGte();
  assert.throws(() => bad.loadState({ block: 'gte', version: 99, state: {} }), /Unsupported GTE save-state version/);
  assert.throws(() => bad.loadState({ block: 'cpu', version: 1, state: {} }), /Unsupported PSX save-state block/);
});
