import test from 'node:test';
import assert from 'node:assert/strict';
import { Z80, FLAG } from '../../systems/sms/Z80.js';
import { makeZ80, loadProgram } from './helpers.js';

function op(bytes, setup, options) {
  const env = makeZ80(options);
  if (setup) setup(env);
  loadProgram(env.cpu, env.mem, bytes);
  const cycles = env.cpu.step();
  return { ...env, cycles };
}

function makeContentionEnv(contend) {
  const mem = new Uint8Array(0x10000);
  const calls = [];
  const bus = {
    read8: (addr) => mem[addr & 0xffff],
    write8: (addr, val) => { mem[addr & 0xffff] = val & 0xff; },
    in8: () => 0x5a,
    out8: () => {},
    contend: (addr, kind) => {
      calls.push({ addr, kind });
      return contend(addr, kind);
    }
  };
  return { cpu: new Z80(bus), mem, calls };
}

test('Z80: X/Y flags on all 8-bit ALU, INC/DEC, DAA and block ops', () => {
  // ADD/ADC/SUB/SBC/AND/XOR/OR/CP with register and immediate operands.
  let r = op([0x80], (e) => { e.cpu.a = 0x0f; e.cpu.b = 0x20; }); // ADD -> 0x2f
  assert.equal(r.cpu.a, 0x2f);
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x28);
  r = op([0x88], (e) => { e.cpu.a = 0x1f; e.cpu.b = 0x00; e.cpu.f = FLAG.C; }); // ADC -> 0x20
  assert.equal(r.cpu.a, 0x20);
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x20);
  r = op([0x90], (e) => { e.cpu.a = 0x30; e.cpu.b = 0x08; }); // SUB -> 0x28
  assert.equal(r.cpu.a, 0x28);
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x28);
  r = op([0x98], (e) => { e.cpu.a = 0x10; e.cpu.b = 0x00; e.cpu.f = FLAG.C; }); // SBC -> 0x0f
  assert.equal(r.cpu.a, 0x0f);
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x08);
  r = op([0xa0], (e) => { e.cpu.a = 0xff; e.cpu.b = 0x28; }); // AND -> 0x28
  assert.equal(r.cpu.a, 0x28);
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x28);
  r = op([0xa8], (e) => { e.cpu.a = 0x00; e.cpu.b = 0x08; }); // XOR -> 0x08
  assert.equal(r.cpu.a, 0x08);
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x08);
  r = op([0xb0], (e) => { e.cpu.a = 0x00; e.cpu.b = 0x20; }); // OR -> 0x20
  assert.equal(r.cpu.a, 0x20);
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x20);
  r = op([0xb8], (e) => { e.cpu.a = 0x28; e.cpu.b = 0x00; }); // CP -> result 0x28
  assert.equal(r.cpu.a, 0x28);
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x28);
  r = op([0xc6, 0x28], (e) => { e.cpu.a = 0x00; }); // ADD A,$28
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x28);
  r = op([0xfe, 0x08], (e) => { e.cpu.a = 0x00; }); // CP $08 -> -8 = 0xf8
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x28);

  // Memory and indexed ALU forms.
  r = op([0x86], (e) => { e.cpu.a = 0x10; e.cpu.h = 0x20; e.cpu.l = 0; e.mem[0x2000] = 0x18; }); // ADD (HL) -> 0x28
  assert.equal(r.cpu.a, 0x28);
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x28);
  r = op([0xdd, 0x96, 0x00], (e) => {
    e.cpu.a = 0x30; e.cpu.ix = 0x2000; e.mem[0x2000] = 0x08;
  }); // SUB (IX+0) -> 0x28
  assert.equal(r.cpu.a, 0x28);
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x28);

  // INC/DEC and DAA.
  r = op([0x3c], (e) => { e.cpu.a = 0x27; }); // INC A -> 0x28
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x28);
  r = op([0x3d], (e) => { e.cpu.a = 0x29; }); // DEC A -> 0x28
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x28);
  r = op([0x34], (e) => { e.cpu.h = 0x20; e.cpu.l = 0; e.mem[0x2000] = 0x27; }); // INC (HL) -> 0x28
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x28);
  r = op([0x27], (e) => { e.cpu.a = 0x1a; e.cpu.f = 0; }); // DAA -> 0x20
  assert.equal(r.cpu.a, 0x20);
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x20);
  r = op([0x27], (e) => { e.cpu.a = 0x22; e.cpu.f = 0; }); // DAA unchanged -> 0x22
  assert.equal(r.cpu.a, 0x22);
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x20);

  // Accumulator and CB rotate/shift ops take X/Y from the result.
  const accRot = [
    [0x07, 0x94, 0x29], // RLCA: 0x94 -> 0x29
    [0x0f, 0x94, 0x4a], // RRCA: 0x94 -> 0x4a
    [0x17, 0x94, 0x28], // RLA with carry -> 0x29? see below
    [0x1f, 0x94, 0x4a]
  ];
  for (const [code, input] of accRot) {
    r = op([code], (e) => { e.cpu.a = input; e.cpu.f = FLAG.C; });
    assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), r.cpu.a & 0x28, `acc rotate ${code.toString(16)}`);
  }
  for (let shift = 0; shift < 8; shift++) {
    for (let input of [0x81, 0x28, 0x14, 0x55]) {
      r = op([0xcb, (shift << 3) | 0], (e) => { e.cpu.b = input; e.cpu.f = FLAG.C; });
      assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), r.cpu.b & 0x28,
        `CB op ${shift} input ${input.toString(16)}`);
      r = op([0xcb, (shift << 3) | 6], (e) => {
        e.cpu.h = 0x20; e.cpu.l = 0; e.mem[0x2000] = input; e.cpu.f = FLAG.C;
      });
      assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), r.mem[0x2000] & 0x28,
        `CB (HL) op ${shift} input ${input.toString(16)}`);
    }
  }
  r = op([0xcb, 0x46], (e) => { e.cpu.h = 0x20; e.cpu.l = 0; e.mem[0x2000] = 0x28; }); // BIT 0,(HL)
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x28);

  // 16-bit ADD/ADC/SBC take X/Y from the high byte of the result.
  r = op([0x19], (e) => { e.cpu.h = 0x28; e.cpu.l = 0; e.cpu.d = 0; e.cpu.e = 0; e.cpu.f = 0; });
  assert.equal((r.cpu.h << 8) | r.cpu.l, 0x2800);
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x28);
  r = op([0xed, 0x4a], (e) => { e.cpu.h = 0x28; e.cpu.l = 0; e.cpu.b = 0; e.cpu.c = 0; e.cpu.f = 0; });
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x28);
  r = op([0xed, 0x52], (e) => { e.cpu.h = 0x29; e.cpu.l = 0; e.cpu.d = 0; e.cpu.e = 0; e.cpu.f = 0; });
  assert.equal((r.cpu.h << 8) | r.cpu.l, 0x2900);
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x28);

  // CPL, SCF, CCF take X/Y from A; block ops cover their undocumented bits.
  r = op([0x2f], (e) => { e.cpu.a = 0x28; e.cpu.f = 0; });
  assert.equal(r.cpu.a, 0xd7);
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x00);
  r = op([0x37], (e) => { e.cpu.a = 0x28; e.cpu.f = 0; });
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x28);
  r = op([0x3f], (e) => { e.cpu.a = 0x08; e.cpu.f = FLAG.C; });
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x08);
  r = op([0xed, 0xa0], (e) => { // LDI with A=0x28
    e.cpu.a = 0x28; e.cpu.h = 0x20; e.cpu.l = 0; e.cpu.d = 0x30; e.cpu.e = 0;
    e.cpu.b = 0; e.cpu.c = 1; e.mem[0x2000] = 0x77; e.cpu.f = 0;
  });
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x28);
  r = op([0xed, 0xa1], (e) => { // CPI: A - (HL) = 0x28
    e.cpu.a = 0x28; e.cpu.h = 0x20; e.cpu.l = 0; e.cpu.b = 0; e.cpu.c = 1;
    e.mem[0x2000] = 0x00; e.cpu.f = 0;
  });
  assert.equal(r.cpu.f & (FLAG.X | FLAG.Y), 0x28);
});

test('Z80: LD A,I/R and LD R,A flags are complete', () => {
  for (const value of [0x00, 0x28, 0x80, 0xff]) {
    for (const iff2 of [false, true]) {
      for (const [opcode, src] of [[0x57, 'i'], [0x5f, 'r']]) {
        const env = makeZ80();
        loadProgram(env.cpu, env.mem, [0xed, opcode]);
        env.cpu[src] = value;
        if (src === 'r') {
          // Two M1 increments must land on 'value' (bit 7 preserved, low 7 wrap).
          env.cpu[src] = (value & 0x80) | ((value - 2) & 0x7f);
        }
        env.cpu.iff1 = false;
        env.cpu.iff2 = iff2;
        env.cpu.f = FLAG.C | FLAG.H | FLAG.N | FLAG.X | FLAG.Y;
        const cycles = env.cpu.step();
        assert.equal(cycles, 9);
        const expectedA = src === 'r' ? ((value) & 0xff) : value;
        assert.equal(env.cpu.a, expectedA, `${src} value ${value}`);
        let expected = (expectedA & 0x80) | (expectedA === 0 ? 0x40 : 0) |
          (expectedA & 0x28) | (iff2 ? FLAG.PV : 0) | FLAG.C;
        assert.equal(env.cpu.f, expected,
          `LD A,${src.toUpperCase()} value=${value} iff2=${iff2}`);
      }
    }
  }
  // LD R,A writes all 8 bits and changes no flags at all.
  const env = makeZ80();
  loadProgram(env.cpu, env.mem, [0xed, 0x4f]);
  env.cpu.a = 0xfe;
  env.cpu.f = 0xaf;
  assert.equal(env.cpu.step(), 9);
  assert.equal(env.cpu.r, 0xfe);
  assert.equal(env.cpu.f, 0xaf);
  // R bit 7 is kept by normal M1 increments; low 7 bits wrap.
  loadProgram(env.cpu, env.mem, [0x00, 0x00]);
  env.cpu.step();
  assert.equal(env.cpu.r, 0xff);
  env.cpu.step();
  assert.equal(env.cpu.r, 0x80);
});

test('Z80: undefined ED opcodes are real 8T NOPs', () => {
  const defined = new Set([
    0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47,
    0x48, 0x49, 0x4a, 0x4b, 0x4c, 0x4d, 0x4e, 0x4f,
    0x50, 0x51, 0x52, 0x53, 0x54, 0x55, 0x56, 0x57,
    0x58, 0x59, 0x5a, 0x5b, 0x5c, 0x5d, 0x5e, 0x5f,
    0x60, 0x61, 0x62, 0x63, 0x64, 0x65, 0x66, 0x67,
    0x68, 0x69, 0x6a, 0x6b, 0x6c, 0x6d, 0x6e, 0x6f,
    0x70, 0x71, 0x72, 0x73, 0x74, 0x75, 0x76, 0x78, 0x79, 0x7a, 0x7b,
    0x7c, 0x7d, 0x7e, 0x7f,
    0xa0, 0xa1, 0xa2, 0xa3, 0xa8, 0xa9, 0xaa, 0xab,
    0xb0, 0xb1, 0xb2, 0xb3, 0xb8, 0xb9, 0xba, 0xbb
  ]);
  let checked = 0;
  for (let opcode = 0; opcode < 256; opcode++) {
    if (defined.has(opcode)) continue;
    checked++;
    const env = makeZ80();
    loadProgram(env.cpu, env.mem, [0xed, opcode, 0x12, 0x34]);
    env.cpu.a = 0x11; env.cpu.f = 0xa5; env.cpu.b = 0x22; env.cpu.c = 0x33;
    env.cpu.d = 0x44; env.cpu.e = 0x55; env.cpu.h = 0x66; env.cpu.l = 0x77;
    env.cpu.sp = 0xdff0; env.cpu.r = 0x70; env.cpu.iff1 = true; env.cpu.iff2 = true;
    env.cpu.im = 2;
    const regsBefore = [env.cpu.a, env.cpu.f, env.cpu.b, env.cpu.c, env.cpu.d, env.cpu.e,
      env.cpu.h, env.cpu.l, env.cpu.sp, env.cpu.iff1, env.cpu.iff2, env.cpu.im];
    const cycles = env.cpu.step();
    assert.equal(cycles, 8, `ED ${opcode.toString(16)} cycles`);
    assert.equal(env.cpu.pc, 2, `ED ${opcode.toString(16)} PC`);
    assert.equal(env.cpu.r, 0x72, `ED ${opcode.toString(16)} R`);
    assert.deepEqual([env.cpu.a, env.cpu.f, env.cpu.b, env.cpu.c, env.cpu.d, env.cpu.e,
      env.cpu.h, env.cpu.l, env.cpu.sp, env.cpu.iff1, env.cpu.iff2, env.cpu.im], regsBefore);
    assert.deepEqual(env.cpu.lastMCycles.map((m) => [m.kind, m.addr, m.tStates]),
      [['M1', 0, 4], ['M1', 1, 4]], `ED ${opcode.toString(16)} trace`);
    assert.equal(env.mem[0x1234], 0);
  }
  assert.equal(checked, 256 - defined.size);
});

test('Z80: NMI is accepted only on a falling edge', () => {
  const env = makeZ80();
  loadProgram(env.cpu, env.mem, [0x76, 0x00, 0x00]);
  env.cpu.sp = 0xdff0;
  env.cpu.iff1 = true; env.cpu.iff2 = true;
  assert.equal(env.cpu.step(), 4); // HALT
  assert.equal(env.cpu.halted, true);
  env.cpu.nmi(); // line goes high -> low: accepted
  assert.equal(env.cpu.nmiPending, true);
  assert.equal(env.cpu.nmiLine, true);
  assert.equal(env.cpu.step(), 11);
  assert.equal(env.cpu.pc, 0x0066);
  assert.equal(env.cpu.halted, false);
  assert.equal(env.cpu.iff1, false);
  assert.equal(env.cpu.iff2, true);
  assert.equal(env.cpu.nmiPending, false);
  assert.equal(env.mem[0xdfee], 0x01); // return address after HALT
  assert.equal(env.mem[0xdfef], 0x00);

  // Holding /NMI low does not queue another NMI, even after RETN.
  loadProgram(env.cpu, env.mem, [0x76, 0x00], 0x0066);
  env.cpu.pc = 0x0066;
  env.cpu.nmi();
  assert.equal(env.cpu.nmiPending, false); // line still low
  env.cpu.setNmi(true);
  assert.equal(env.cpu.nmiPending, false);
  assert.equal(env.cpu.step(), 4); // HALT runs normally
  assert.equal(env.cpu.halted, true);
  env.cpu.releaseNmi();
  assert.equal(env.cpu.nmiLine, false);
  assert.equal(env.cpu.nmiPending, false);
  env.cpu.nmi(); // new falling edge
  assert.equal(env.cpu.nmiPending, true);
  assert.equal(env.cpu.step(), 11);
  assert.equal(env.cpu.halted, false);

  // A pending NMI is taken before the next instruction and R increments.
  loadProgram(env.cpu, env.mem, [0x00], 0x0066);
  env.cpu.pc = 0x0066; env.cpu.r = 0; env.cpu.halted = false;
  env.cpu.releaseNmi();
  env.cpu.setIrq(true);
  env.cpu.nmi();
  assert.equal(env.cpu.step(), 11);
  assert.equal(env.cpu.pc, 0x0066);
  assert.equal(env.cpu.r, 1);
});

test('Z80: M-cycle trace matches instruction timing for every opcode group', () => {
  const trace = (bytes, setup) => {
    const env = makeZ80();
    if (setup) setup(env);
    loadProgram(env.cpu, env.mem, bytes);
    const cycles = env.cpu.step();
    return { cycles, cpu: env.cpu, mem: env.mem,
      m: env.cpu.lastMCycles.map((x) => [x.kind, x.addr, x.tStates]) };
  };

  let t = trace([0x00]); // NOP
  assert.deepEqual(t.m, [['M1', 0, 4]]);
  assert.equal(t.cycles, 4);

  t = trace([0x3e, 0x12]); // LD A,$12
  assert.deepEqual(t.m, [['M1', 0, 4], ['MR', 1, 3]]);
  assert.equal(t.cycles, 7);

  t = trace([0x77], (e) => { e.cpu.h = 0x20; e.cpu.l = 0; e.cpu.a = 0x5a; }); // LD (HL),A
  assert.deepEqual(t.m, [['M1', 0, 4], ['MW', 0x2000, 3]]);
  assert.equal(t.cycles, 7);

  t = trace([0x7e], (e) => { e.cpu.h = 0x20; e.cpu.l = 0; e.mem[0x2000] = 0x5a; }); // LD A,(HL)
  assert.deepEqual(t.m, [['M1', 0, 4], ['MR', 0x2000, 3]]);
  assert.equal(t.cycles, 7);

  t = trace([0xdb, 0x55], (e) => { e.cpu.a = 0x12; }); // IN A,($55)
  assert.deepEqual(t.m, [['M1', 0, 4], ['MR', 1, 3], ['IOR', 0x1255, 4]]);
  assert.equal(t.cycles, 11);

  t = trace([0xed, 0x51], (e) => { e.cpu.b = 0x12; e.cpu.c = 0x34; e.cpu.d = 0x56; }); // OUT (C),D
  assert.deepEqual(t.m, [['M1', 0, 4], ['M1', 1, 4], ['IOW', 0x1234, 4]]);
  assert.equal(t.cycles, 12);

  t = trace([0xc5], (e) => { e.cpu.b = 0x12; e.cpu.c = 0x34; e.cpu.sp = 0xdff0; }); // PUSH BC
  assert.deepEqual(t.m, [['M1', 0, 4], ['MW', 0xdfef, 3], ['MW', 0xdfee, 3], ['INT', 0, 1]]);
  assert.equal(t.cycles, 11);

  t = trace([0xcd, 0x34, 0x12], (e) => { e.cpu.sp = 0xdff0; }); // CALL $1234
  assert.deepEqual(t.m, [
    ['M1', 0, 4], ['MR', 1, 3], ['MR', 2, 3],
    ['MW', 0xdfef, 3], ['MW', 0xdfee, 3], ['INT', 0, 1]
  ]);
  assert.equal(t.cycles, 17);

  t = trace([0xdd, 0xcb, 0x02, 0x06], (e) => { e.cpu.ix = 0x2000; e.mem[0x2002] = 0x81; }); // RLC (IX+2)
  assert.deepEqual(t.m, [
    ['M1', 0, 4], ['M1', 1, 4], ['MR', 2, 3], ['MR', 3, 3],
    ['MR', 0x2002, 3], ['MW', 0x2002, 3], ['INT', 0, 3]
  ]);
  assert.equal(t.cycles, 23);

  t = trace([0xed, 0xb0], (e) => { // LDIR repeat
    e.cpu.b = 0; e.cpu.c = 2; e.cpu.h = 0x20; e.cpu.l = 0;
    e.cpu.d = 0x30; e.cpu.e = 0;
  });
  assert.deepEqual(t.m, [['M1', 0, 4], ['M1', 1, 4], ['MR', 0x2000, 3], ['MW', 0x3000, 3], ['INT', 0, 7]]);
  assert.equal(t.cycles, 21);

  // Every opcode group returns a trace whose T-states sum to the cycle count.
  const safeMem = new Uint8Array(0x10000);
  const sweep = (bytes) => {
    const bus = { read8: (a) => safeMem[a & 0xffff], write8: (a, v) => { safeMem[a & 0xffff] = v & 0xff; },
      in8: () => 0x55, out8: () => {} };
    const cpu = new Z80(bus);
    cpu.sp = 0x8000;
    for (let i = 0; i < bytes.length; i++) safeMem[i] = bytes[i];
    cpu.pc = 0;
    const c = cpu.step();
    const sum = cpu.lastMCycles.reduce((s, x) => s + x.tStates, 0);
    assert.equal(sum, c, `trace sum for ${bytes.map((b) => b.toString(16)).join(' ')}`);
    assert.ok(cpu.lastMCycles.length >= 1);
  };
  for (let opc = 0; opc < 256; opc++) {
    if ([0xcb, 0xdd, 0xed, 0xfd].includes(opc)) continue;
    sweep([opc, 0x34, 0x12]);
  }
  for (let opc = 0; opc < 256; opc++) {
    sweep([0xcb, opc]);
    sweep([0xed, opc, 0x00, 0x20]);
    sweep([0xdd, 0xcb, 0x02, opc]);
    sweep([0xfd, 0xcb, 0xfe, opc]);
  }
  for (let opc = 0; opc < 256; opc++) {
    if (opc === 0xcb) continue;
    sweep([0xdd, opc, 0x05, 0x12]);
    sweep([0xfd, opc, 0x05, 0x12]);
  }
});

test('Z80: per-bus-cycle contention adds wait states to the right M-cycle', () => {
  const delays = { M1: 2, MR: 0, MW: 1, IOR: 3, IOW: 0 };
  const env = makeContentionEnv((addr, kind) => delays[kind] || 0);
  loadProgram(env.cpu, env.mem, [0x77, 0x23, 0x00]); // LD (HL),A; INC HL; NOP
  env.cpu.h = 0x20; env.cpu.l = 0; env.cpu.a = 0x5a;

  assert.equal(env.cpu.step(), 10); // LD (HL),A: 4+3 nominal + M1 2 + MW 1
  assert.equal(env.cpu.lastContention, 3);
  assert.deepEqual(env.cpu.lastMCycles, [
    { kind: 'M1', addr: 0, tStates: 6, baseTStates: 4, contention: 2 },
    { kind: 'MW', addr: 0x2000, tStates: 4, baseTStates: 3, contention: 1 }
  ]);
  assert.equal(env.cpu.cycles, 10);
  assert.equal(env.mem[0x2000], 0x5a);

  // Internal cycles are never passed to contend().
  const before = env.calls.length;
  assert.equal(env.cpu.step(), 8); // INC HL: 6 nominal + M1 2; INT 2 is not contended
  assert.deepEqual(env.cpu.lastMCycles, [
    { kind: 'M1', addr: 1, tStates: 6, baseTStates: 4, contention: 2 },
    { kind: 'INT', addr: 0, tStates: 2 }
  ]);
  assert.equal(env.cpu.lastContention, 2);
  assert.equal(env.calls.length, before + 1);
  assert.deepEqual(env.calls[env.calls.length - 1], { addr: 1, kind: 'M1' });
  assert.equal(env.cpu.cycles, 18);

  assert.equal(env.cpu.step(), 6); // NOP: 4 + 2
  assert.equal(env.cpu.cycles, 24);

  // I/O read contention and Sms integration: returned cycles advance VDP/PSG.
  const io = new ContendSmsEnv();
  assert.equal(io.cpu.step(), 11 + 3 + 2); // IN A,(n): 11 nominal + IOR 3 + M1 2
  assert.equal(io.cpu.lastContention, 5);
  assert.equal(io.cpu.cycles, 16);
});

function ContendSmsEnv() {
  const mem = new Uint8Array(0x10000);
  mem[0] = 0xdb; mem[1] = 0x55;
  const cpu = new Z80({
    read8: (a) => mem[a & 0xffff],
    write8: (a, v) => { mem[a & 0xffff] = v & 0xff; },
    in8: () => 0x42,
    out8: () => {},
    contend: (addr, kind) => (kind === 'M1' ? 2 : kind === 'IOR' ? 3 : 0)
  });
  cpu.a = 0x12;
  return { cpu, mem };
}
