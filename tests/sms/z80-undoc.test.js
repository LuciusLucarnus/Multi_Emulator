import test from 'node:test';
import assert from 'node:assert/strict';
import { FLAG } from '../../systems/sms/Z80.js';
import { makeZ80, loadProgram } from './helpers.js';

function op(bytes, setup, options) {
  const env = makeZ80(options);
  if (setup) setup(env);
  loadProgram(env.cpu, env.mem, bytes);
  const cycles = env.cpu.step();
  return { ...env, cycles };
}

test('Z80: SLL (CB / DDCB / FDCB) shifts left and inserts 1', () => {
  let r = op([0xcb, 0x30], (e) => { e.cpu.b = 0x81; }); // SLL B
  assert.equal(r.cpu.b, 0x03);
  assert.equal(r.cpu.f & FLAG.C, FLAG.C);
  assert.equal(r.cpu.f & FLAG.Z, 0);
  assert.equal(r.cycles, 8);

  r = op([0xcb, 0x37], (e) => { e.cpu.a = 0x00; }); // SLL A
  assert.equal(r.cpu.a, 0x01);
  assert.equal(r.cpu.f & FLAG.C, 0);
  assert.equal(r.cpu.f & FLAG.PV, 0); // odd parity of 0x01 -> P/V clear

  // Undocumented DDCB/FDCB SLL forms with register copy.
  r = op([0xdd, 0xcb, 0x05, 0x36], (e) => {
    e.cpu.ix = 0x2000; e.mem[0x2005] = 0x80;
  }); // SLL (IX+5)
  assert.equal(r.mem[0x2005], 0x01);
  assert.equal(r.cycles, 23);

  r = op([0xfd, 0xcb, 0xfe, 0x31], (e) => {
    e.cpu.iy = 0x2001; e.mem[0x1fff] = 0x40;
  }); // SLL (IY-2),C
  assert.equal(r.mem[0x1fff], 0x81);
  assert.equal(r.cpu.c, 0x81); // autocopy into C
  assert.equal(r.cpu.f & FLAG.C, 0);
  assert.equal(r.cycles, 23);
});

test('Z80: IXH/IXL undocumented forms', () => {
  // LD IXH,n / LD IXL,n
  let r = op([0xdd, 0x26, 0x12], (e) => { e.cpu.ix = 0x3456; });
  assert.equal(r.cpu.ix, 0x1256);
  assert.equal(r.cycles, 11);
  r = op([0xdd, 0x2e, 0x78], (e) => { e.cpu.ix = 0x3456; });
  assert.equal(r.cpu.ix, 0x3478);
  assert.equal(r.cycles, 11);
  r = op([0xfd, 0x26, 0xab], (e) => { e.cpu.iy = 0x0000; });
  assert.equal(r.cpu.iy, 0xab00);
  r = op([0xfd, 0x2e, 0xcd], (e) => { e.cpu.iy = 0x0000; });
  assert.equal(r.cpu.iy, 0x00cd);

  // LD IXH,IXL / LD IXL,IXH and transfers to/from normal registers
  r = op([0xdd, 0x65], (e) => { e.cpu.ix = 0x1234; }); // LD IXH,IXL
  assert.equal(r.cpu.ix, 0x3434);
  r = op([0xdd, 0x6c], (e) => { e.cpu.ix = 0x1234; }); // LD IXL,IXH
  assert.equal(r.cpu.ix, 0x1212);
  r = op([0xdd, 0x67], (e) => { e.cpu.ix = 0x1200; e.cpu.a = 0x99; }); // LD IXH,A
  assert.equal(r.cpu.ix, 0x9900);
  r = op([0xdd, 0x7d], (e) => { e.cpu.ix = 0x12ab; }); // LD A,IXL
  assert.equal(r.cpu.a, 0xab);
  r = op([0xdd, 0x60], (e) => { e.cpu.ix = 0x1200; e.cpu.b = 0x34; }); // LD IXH,B
  assert.equal(r.cpu.ix, 0x3400);

  // INC/DEC IXH/IXL
  r = op([0xdd, 0x24], (e) => { e.cpu.ix = 0x12ff; }); // INC IXH
  assert.equal(r.cpu.ix, 0x13ff);
  r = op([0xdd, 0x2d], (e) => { e.cpu.ix = 0x1200; }); // DEC IXL
  assert.equal(r.cpu.ix, 0x12ff);
  r = op([0xfd, 0x24], (e) => { e.cpu.iy = 0xff00; }); // INC IYH
  assert.equal(r.cpu.iy, 0x0000);
  assert.equal(r.cpu.f & FLAG.Z, FLAG.Z);

  // ALU with IXH/IXL
  r = op([0xdd, 0x84], (e) => { e.cpu.a = 0x10; e.cpu.ix = 0x0500; }); // ADD A,IXH
  assert.equal(r.cpu.a, 0x15);
  r = op([0xdd, 0x95], (e) => { e.cpu.a = 0x10; e.cpu.ix = 0x0003; }); // SUB IXL
  assert.equal(r.cpu.a, 0x0d);
  r = op([0xfd, 0xa5], (e) => { e.cpu.a = 0xf0; e.cpu.iy = 0x000f; }); // AND IYL
  assert.equal(r.cpu.a, 0x00);
  r = op([0xfd, 0xb4], (e) => { e.cpu.a = 0x80; e.cpu.iy = 0x0100; }); // OR IYH
  assert.equal(r.cpu.a, 0x81);
  r = op([0xdd, 0xac], (e) => { e.cpu.a = 0x0f; e.cpu.ix = 0x0500; }); // XOR IXH
  assert.equal(r.cpu.a, 0x0a);
  r = op([0xdd, 0xbd], (e) => { e.cpu.a = 0x10; e.cpu.ix = 0x0010; }); // CP IXL
  assert.equal(r.cpu.f & FLAG.Z, FLAG.Z);

  // Memory forms still use H/L (not IXH/IXL) for the register operand.
  r = op([0xdd, 0x66, 0x00], (e) => {
    e.cpu.ix = 0x2000; e.cpu.h = 0x00; e.cpu.l = 0x00; e.mem[0x2000] = 0xaa;
  }); // LD H,(IX+0)
  assert.equal(r.cpu.h, 0xaa);
  assert.equal(r.cpu.ix, 0x2000);
  r = op([0xdd, 0x74, 0x00], (e) => {
    e.cpu.ix = 0x2000; e.cpu.h = 0x77; e.cpu.l = 0x00;
  }); // LD (IX+0),H
  assert.equal(r.mem[0x2000], 0x77);
});

test('Z80: DDCB/FDCB all rotate/shift/BIT/RES/SET forms and flags/copies', () => {
  // All rotate/shift ops and autocopy on DDCB.
  const rots = [
    [0x00, 0x81, 0x03], // RLC
    [0x08, 0x01, 0x80], // RRC
    [0x10, 0x80, 0x01], // RL (C=1)
    [0x18, 0x01, 0x80], // RR (C=1)
    [0x20, 0x81, 0x02], // SLA
    [0x28, 0x81, 0xc0], // SRA
    [0x30, 0x80, 0x01], // SLL
    [0x38, 0x81, 0x40]  // SRL
  ];
  for (const [base, input, expected] of rots) {
    const r = op([0xdd, 0xcb, 0x02, base | 1], (e) => {
      e.cpu.ix = 0x2000; e.mem[0x2002] = input; e.cpu.f = FLAG.C | FLAG.Z;
      e.cpu.c = 0x55;
    }); // op into (IX+2), copy to C
    assert.equal(r.mem[0x2002], expected, `DDCB ${base.toString(16)} memory`);
    assert.equal(r.cpu.c, expected, `DDCB ${base.toString(16)} copy C`);
    assert.equal(r.cycles, 23);
  }

  // BIT 0..7 on FDCB with negative displacement; no register copy, flags X/Y.
  for (let bit = 0; bit < 8; bit++) {
    const value = (bit === 7) ? 0xff : 0x00;
    const r = op([0xfd, 0xcb, 0xfe, 0x40 | (bit << 3) | 2], (e) => {
      e.cpu.iy = 0x2002; e.mem[0x2000] = value; e.cpu.d = 0x77; e.cpu.f = 0;
    }); // BIT bit,(IY-2),D
    assert.equal(r.cpu.d, 0x77, 'BIT must not copy into register');
    assert.equal(r.cycles, 20);
    if (bit === 7) {
      assert.equal(r.cpu.f & FLAG.S, FLAG.S);
      assert.equal(r.cpu.f & FLAG.Z, 0);
      assert.equal(r.cpu.f & FLAG.PV, 0);
    } else {
      assert.equal(r.cpu.f & FLAG.S, 0);
      assert.equal(r.cpu.f & FLAG.Z, FLAG.Z);
      assert.equal(r.cpu.f & FLAG.PV, FLAG.PV);
    }
    // Bits 3 and 5 come from the tested memory operand.
    assert.equal(r.cpu.f & 0x28, value & 0x28);
    assert.equal(r.cpu.f & FLAG.H, FLAG.H);
    assert.equal(r.cpu.f & FLAG.N, 0);
  }

  // RES and SET all bit positions, with register autocopy.
  for (let bit = 0; bit < 8; bit++) {
    let r = op([0xdd, 0xcb, 0x01, 0x80 | (bit << 3) | 4], (e) => {
      e.cpu.ix = 0x2000; e.mem[0x2001] = 0xff; e.cpu.h = 0x00;
    }); // RES bit,(IX+1),H
    assert.equal(r.mem[0x2001], (0xff & ~(1 << bit)) & 0xff);
    assert.equal(r.cpu.h, (0xff & ~(1 << bit)) & 0xff);
    assert.equal(r.cycles, 23);

    r = op([0xfd, 0xcb, 0x03, 0xc0 | (bit << 3) | 7], (e) => {
      e.cpu.iy = 0x2000; e.mem[0x2003] = 0x00; e.cpu.a = 0x00;
    }); // SET bit,(IY+3),A
    assert.equal(r.mem[0x2003], 1 << bit);
    assert.equal(r.cpu.a, 1 << bit);
    assert.equal(r.cycles, 23);
  }

  // Plain (HL) CB BIT flags use memory operand bits 3/5 too.
  const r = op([0xcb, 0x46], (e) => {
    e.cpu.h = 0x20; e.cpu.l = 0; e.mem[0x2000] = 0xff;
  }); // BIT 0,(HL)
  assert.equal(r.cpu.f & 0x28, 0x28);
  assert.equal(r.cpu.f & FLAG.Z, 0);
});

test('Z80: INI/IND/INIR/INDR and OUTI/OUTD/OTIR/OTDR flags are exact', () => {
  // INI: v=0x20, B=2, C=0x10, HL=0x2000 -> B=1, k=0x20+0x11=0x31, PV even parity 0.
  let r = op([0xed, 0xa2], (e) => {
    e.cpu.b = 2; e.cpu.c = 0x10; e.cpu.h = 0x20; e.cpu.l = 0;
  }, { inputs: { 0x10: 0x20 } });
  assert.equal(r.cpu.b, 1);
  assert.equal(r.cpu.h, 0x20); assert.equal(r.cpu.l, 0x01);
  assert.equal(r.mem[0x2000], 0x20);
  assert.equal(r.ioReads[0], 0x0210);
  assert.equal(r.cpu.f, 0x04);
  assert.equal(r.cycles, 16);

  // INI with byte bit7 set, C=0xff: k=v+(C+1)&0xff, no carry, N=1.
  r = op([0xed, 0xa2], (e) => {
    e.cpu.b = 1; e.cpu.c = 0xff; e.cpu.h = 0x20; e.cpu.l = 0;
  }, { inputs: { 0xff: 0xff } });
  assert.equal(r.cpu.b, 0);
  // B after = 0 -> Z=1; N=1 (value bit 7); parity((7^0))=odd -> P/V=0.
  assert.equal(r.cpu.f, FLAG.Z | FLAG.N);

  // INI carry: v=0x80, C=0x80 -> k=0x101 -> H=C=1; B after=1, N=1, PV even.
  r = op([0xed, 0xa2], (e) => {
    e.cpu.b = 2; e.cpu.c = 0x80; e.cpu.h = 0x20; e.cpu.l = 0;
  }, { inputs: { 0x80: 0x80 } });
  assert.equal(r.cpu.f, FLAG.H | FLAG.C | FLAG.N | FLAG.PV);

  // IND: C-1; B=2,C=0, v=0x00 -> k=0xff, B=1, N=0, parity((7^1)=6 even) -> PV.
  r = op([0xed, 0xaa], (e) => {
    e.cpu.b = 2; e.cpu.c = 0x00; e.cpu.h = 0x20; e.cpu.l = 0x01;
  }, { inputs: { 0x00: 0x00 } });
  assert.equal(r.cpu.b, 1);
  assert.equal(r.cpu.h, 0x20); assert.equal(r.cpu.l, 0x00);
  assert.equal(r.cpu.f, FLAG.PV);

  // INIR repeats while B != 0; final iteration returns 16.
  const env = makeZ80({ in8: (port) => (port === 0x0200 ? 0x11 : 0x22) });
  loadProgram(env.cpu, env.mem, [0xed, 0xb2]);
  env.cpu.b = 2; env.cpu.c = 0; env.cpu.h = 0x20; env.cpu.l = 0;
  assert.equal(env.cpu.step(), 21);
  assert.equal(env.cpu.pc, 0);
  assert.equal(env.cpu.f & FLAG.Z, 0);
  assert.equal(env.cpu.step(), 16);
  assert.equal(env.cpu.pc, 2);
  assert.equal(env.mem[0x2000], 0x11);
  assert.equal(env.mem[0x2001], 0x22);

  // OUTI: port uses old B, flag k = value + L after HL increment.
  r = op([0xed, 0xa3], (e) => {
    e.cpu.b = 1; e.cpu.c = 0x00; e.cpu.h = 0x20; e.cpu.l = 0xff; e.mem[0x20ff] = 0x80;
  });
  assert.equal(r.ioWrites[0][0], 0x0100);
  assert.equal(r.ioWrites[0][1], 0x80);
  assert.equal(r.cpu.b, 0);
  assert.equal(r.cpu.h, 0x21); assert.equal(r.cpu.l, 0x00);
  // k = 0x80 + 0x00 = 0x80, no H/C; B=0 -> Z=1; N=1; parity((0^0))=even -> PV.
  assert.equal(r.cpu.f, FLAG.Z | FLAG.N | FLAG.PV);
  assert.equal(r.cycles, 16);

  // OUTI carry: L after = 0x90, v=0x80 -> k=0x110 => H=C; B=0, N=1, PV even.
  r = op([0xed, 0xa3], (e) => {
    e.cpu.b = 1; e.cpu.c = 0x34; e.cpu.h = 0x20; e.cpu.l = 0x8f; e.mem[0x208f] = 0x80;
  });
  assert.equal(r.ioWrites[0][0], 0x0134);
  // k&7 = 0; B after=0 -> Z=1, parity even; H/C/N.
  assert.equal(r.cpu.f, FLAG.Z | FLAG.H | FLAG.C | FLAG.N | FLAG.PV);

  // OUTD decrements HL and uses L after decrement.
  r = op([0xed, 0xab], (e) => {
    e.cpu.b = 2; e.cpu.c = 0x10; e.cpu.h = 0x20; e.cpu.l = 0x00; e.mem[0x2000] = 0x01;
  });
  assert.equal(r.ioWrites[0][0], 0x0210);
  assert.equal(r.cpu.b, 1);
  assert.equal(r.cpu.h, 0x1f); assert.equal(r.cpu.l, 0xff);
  // k = 0x01 + 0xff = 0x100 -> H=C; B=1; N=0; parity((0^1))=odd -> no PV.
  assert.equal(r.cpu.f & (FLAG.H | FLAG.C), FLAG.H | FLAG.C);
  assert.equal(r.cpu.f & FLAG.N, 0);
  assert.equal(r.cpu.f & FLAG.PV, 0);

  // OTIR blocks: 2 iterations, first 21 cycles, second 16.
  const out = makeZ80();
  out.mem[0x2000] = 0x11; out.mem[0x2001] = 0x22;
  loadProgram(out.cpu, out.mem, [0xed, 0xb3]);
  out.cpu.b = 2; out.cpu.c = 0x30; out.cpu.h = 0x20; out.cpu.l = 0;
  assert.equal(out.cpu.step(), 21);
  assert.equal(out.ioWrites[0][0], 0x0230);
  assert.equal(out.cpu.step(), 16);
  assert.equal(out.ioWrites[1][0], 0x0130);
  assert.equal(out.ioWrites[1][1], 0x22);
});

test('Z80: interrupt accept timing, HALT wake and R register', () => {
  // Interrupt requested during an instruction is accepted at the next boundary.
  const env = makeZ80();
  env.cpu.sp = 0xdff0;
  env.cpu.iff1 = true; env.cpu.iff2 = true;
  let requested = false;
  const oldRead = env.cpu.read8.bind(env.cpu);
  env.cpu.read8 = (addr) => {
    if (!requested && addr === 0) { requested = true; env.cpu.setIrq(true); }
    return oldRead(addr);
  };
  loadProgram(env.cpu, env.mem, [0x3e, 0x42]); // LD A,$42 (7)
  assert.equal(env.cpu.step(), 7); // current instruction finishes
  assert.equal(env.cpu.a, 0x42);
  assert.equal(env.cpu.pc, 2);
  assert.equal(env.cpu.step(), 13); // accepted before next opcode fetch
  assert.equal(env.cpu.pc, 0x0038);
  assert.equal(env.mem[0xdfee], 0x02); // return address = next instruction
  assert.equal(env.mem[0xdfef], 0x00);

  // EI shadow with HALT: EI; HALT; NOP + IRQ line high.
  const h = makeZ80();
  h.cpu.sp = 0xdff0;
  h.cpu.iff1 = false; h.cpu.iff2 = false;
  loadProgram(h.cpu, h.mem, [0xfb, 0x76, 0x00]);
  h.cpu.setIrq(true);
  assert.equal(h.cpu.step(), 4); // EI
  assert.equal(h.cpu.iff1, false);
  assert.equal(h.cpu.step(), 4); // HALT executes, IFF enabled after it
  assert.equal(h.cpu.halted, true);
  assert.equal(h.cpu.iff1, true);
  assert.equal(h.cpu.step(), 13); // IRQ accepted without extra HALT cycle
  assert.equal(h.cpu.halted, false);
  assert.equal(h.cpu.pc, 0x0038);
  assert.equal(h.mem[0xdfee], 0x02); // return after HALT
  assert.equal(h.mem[0xdfef], 0x00);

  // HALT wake by NMI (11 cycles) and IRQ wait states (4 cycles each).
  const w = makeZ80();
  w.cpu.sp = 0xdff0;
  loadProgram(w.cpu, w.mem, [0x76, 0x00]);
  w.cpu.iff1 = true; w.cpu.iff2 = true;
  assert.equal(w.cpu.step(), 4);
  assert.equal(w.cpu.step(), 4); // halted wait
  assert.equal(w.cpu.step(), 4);
  w.cpu.nmi();
  assert.equal(w.cpu.step(), 11);
  assert.equal(w.cpu.halted, false);
  assert.equal(w.cpu.pc, 0x0066);
  assert.equal(w.mem[0xdfee], 0x01);
  assert.equal(w.mem[0xdfef], 0x00);

  // R: increments once per opcode M1, twice for prefixes, once on interrupt.
  let r = op([0x00], (e) => { e.cpu.r = 0x00; });
  assert.equal(r.cpu.r, 1);
  r = op([0xed, 0x44], (e) => { e.cpu.r = 0x00; }); // NEG
  assert.equal(r.cpu.r, 2);
  r = op([0xcb, 0x00], (e) => { e.cpu.r = 0x00; e.cpu.b = 1; });
  assert.equal(r.cpu.r, 2);
  r = op([0xdd, 0x09], (e) => { e.cpu.r = 0x00; });
  assert.equal(r.cpu.r, 2);
  r = op([0xdd, 0xcb, 0x00, 0x06], (e) => { // RLC (IX+0)
    e.cpu.r = 0x00; e.cpu.ix = 0x2000;
  });
  assert.equal(r.cpu.r, 2);
  r = op([0xfd, 0xcb, 0x00, 0xce], (e) => { // SET 1,(IY+0)
    e.cpu.r = 0x00; e.cpu.iy = 0x2000;
  });
  assert.equal(r.cpu.r, 2);

  // Block repeat increments R each iteration.
  const rep = makeZ80();
  loadProgram(rep.cpu, rep.mem, [0xed, 0xb0]); // LDIR
  rep.cpu.b = 0; rep.cpu.c = 2; rep.cpu.h = 0x20; rep.cpu.l = 0;
  rep.cpu.d = 0x30; rep.cpu.e = 0;
  rep.cpu.r = 0;
  assert.equal(rep.cpu.step(), 21);
  assert.equal(rep.cpu.r, 2);
  assert.equal(rep.cpu.step(), 16);
  assert.equal(rep.cpu.r, 4);

  // LD R,A writes all 8 bits; LD A,R reads R after both fetches.
  const rr = makeZ80();
  loadProgram(rr.cpu, rr.mem, [0xed, 0x4f, 0x00, 0x00]);
  rr.cpu.a = 0xfe;
  assert.equal(rr.cpu.step(), 9); // LD R,A
  assert.equal(rr.cpu.r, 0xfe);
  assert.equal(rr.cpu.step(), 4); // NOP: low 7 bits wrap, bit 7 kept
  assert.equal(rr.cpu.r, 0xff);
  assert.equal(rr.cpu.step(), 4);
  assert.equal(rr.cpu.r, 0x80);

  const ar = makeZ80();
  loadProgram(ar.cpu, ar.mem, [0xed, 0x5f]);
  ar.cpu.r = 0x29;
  ar.cpu.a = 0;
  ar.cpu.iff2 = true;
  ar.cpu.f = 0;
  assert.equal(ar.cpu.step(), 9); // LD A,R
  assert.equal(ar.cpu.a, 0x2b); // 0x29 -> 0x2a (ED) -> 0x2b (5F)
  assert.equal(ar.cpu.f, 0x04 | 0x28); // P/V=IFF2, X/Y from value

  // Interrupt acceptance increments R once.
  const ir = makeZ80();
  ir.cpu.sp = 0xdff0;
  ir.cpu.iff1 = true; ir.cpu.iff2 = true;
  ir.cpu.r = 0;
  loadProgram(ir.cpu, ir.mem, [0x00]);
  ir.cpu.setIrq(true);
  assert.equal(ir.cpu.step(), 13);
  assert.equal(ir.cpu.r, 1);
  ir.cpu.setIrq(false);
  ir.cpu.nmi();
  assert.equal(ir.cpu.step(), 11);
  assert.equal(ir.cpu.r, 2);
});
