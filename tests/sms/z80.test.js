import test from 'node:test';
import assert from 'node:assert/strict';
import { FLAG } from '../../systems/sms/Z80.js';
import { makeZ80, loadProgram, runSteps, runUntilPc } from './helpers.js';

function op(bytes, setup, options) {
  const env = makeZ80(options);
  if (setup) setup(env);
  loadProgram(env.cpu, env.mem, bytes);
  const cycles = env.cpu.step();
  return { ...env, cycles };
}

test('Z80: 8-bit loads and memory addressing cycles', () => {
  const env = makeZ80();
  const { cpu, mem } = env;
  loadProgram(cpu, mem, [
    0x3e, 0x12,             // LD A,$12 (7)
    0x47,                   // LD B,A (4)
    0x0e, 0x34,             // LD C,$34 (7)
    0x32, 0x00, 0x20,       // LD ($2000),A (13)
    0x21, 0x00, 0x20,       // LD HL,$2000 (10)
    0x56,                   // LD D,(HL) (7)
    0x71,                   // LD (HL),C (7)
    0x1e, 0x56,             // LD E,$56 (7)
    0x3a, 0x00, 0x20,       // LD A,($2000) (13)
    0x36, 0x99,             // LD (HL),$99 (10)
    0x22, 0x01, 0x20,       // LD ($2001),HL (16)
    0x2a, 0x01, 0x20,       // LD HL,($2001) (16)
    0x02,                   // LD (BC),A (7)
    0x0a,                   // LD A,(BC) (7)
    0x12,                   // LD (DE),A (7)
    0x1a,                   // LD A,(DE) (7)
    0xf9,                   // LD SP,HL (6)
    0x76                    // HALT
  ]);
  const expected = [7, 4, 7, 13, 10, 7, 7, 7, 13, 10, 16, 16, 7, 7, 7, 7, 6];
  for (let i = 0; i < expected.length; i++) assert.equal(cpu.step(), expected[i], `cycle ${i}`);
  assert.equal(cpu.step(), 4); // HALT
  assert.equal(cpu.halted, true);
  assert.equal(cpu.a, 0x34);
  assert.equal(cpu.b, 0x12);
  assert.equal(cpu.c, 0x34);
  assert.equal(cpu.d, 0x12);
  assert.equal(cpu.e, 0x56);
  assert.equal(cpu.h, 0x20);
  assert.equal(cpu.l, 0x00);
  assert.equal(mem[0x2000], 0x99);
  assert.equal(mem[(cpu.b << 8) | cpu.c], 0x34);
  assert.equal(cpu.sp, 0x2000);
});

test('Z80: 8-bit ALU flags', () => {
  let r = op([0x80], (e) => { e.cpu.a = 0x7f; e.cpu.b = 0x01; }); // ADD A,B
  assert.equal(r.cpu.a, 0x80);
  assert.equal(r.cpu.f, FLAG.S | FLAG.H | FLAG.PV);
  assert.equal(r.cycles, 4);

  r = op([0x88], (e) => { e.cpu.a = 0xff; e.cpu.b = 0x00; e.cpu.f = FLAG.C; }); // ADC A,B
  assert.equal(r.cpu.a, 0x00);
  assert.equal(r.cpu.f, FLAG.Z | FLAG.H | FLAG.C);

  r = op([0x90], (e) => { e.cpu.a = 0x10; e.cpu.b = 0x01; }); // SUB B
  assert.equal(r.cpu.a, 0x0f);
  assert.equal(r.cpu.f, FLAG.H | FLAG.N | FLAG.X);

  r = op([0x98], (e) => { e.cpu.a = 0x00; e.cpu.b = 0x00; e.cpu.f = FLAG.C; }); // SBC A,B
  assert.equal(r.cpu.a, 0xff);
  assert.equal(r.cpu.f, FLAG.S | FLAG.H | FLAG.N | FLAG.C | FLAG.X | FLAG.Y);

  r = op([0xb8], (e) => { e.cpu.a = 0x80; e.cpu.b = 0x80; }); // CP B
  assert.equal(r.cpu.a, 0x80);
  assert.equal(r.cpu.f, FLAG.Z | FLAG.N);

  r = op([0xa0], (e) => { e.cpu.a = 0xf0; e.cpu.b = 0x0f; }); // AND B
  assert.equal(r.cpu.a, 0x00);
  assert.equal(r.cpu.f, FLAG.Z | FLAG.H | FLAG.PV);

  r = op([0xb0], (e) => { e.cpu.a = 0x01; e.cpu.b = 0x02; }); // OR B
  assert.equal(r.cpu.a, 0x03);
  assert.equal(r.cpu.f, FLAG.PV);

  r = op([0xa8], (e) => { e.cpu.a = 0x03; e.cpu.b = 0x01; }); // XOR B
  assert.equal(r.cpu.a, 0x02);
  assert.equal(r.cpu.f, 0);

  r = op([0xc6, 0x80]); // ADD A,$80
  assert.equal(r.cpu.a, 0x80);
  assert.equal(r.cpu.f, FLAG.S);
  assert.equal(r.cycles, 7);

  r = op([0x86], (e) => { e.cpu.h = 0x20; e.cpu.l = 0x00; e.mem[0x2000] = 0x01; e.cpu.a = 0x7f; }); // ADD A,(HL)
  assert.equal(r.cpu.a, 0x80);
  assert.equal(r.cpu.f, FLAG.S | FLAG.H | FLAG.PV);
  assert.equal(r.cycles, 7);
});

test('Z80: INC/DEC, DAA, CPL, SCF, CCF', () => {
  let r = op([0x3c], (e) => { e.cpu.a = 0x7f; e.cpu.f = FLAG.C; }); // INC A
  assert.equal(r.cpu.a, 0x80);
  assert.equal(r.cpu.f, FLAG.C | FLAG.S | FLAG.H | FLAG.PV);

  r = op([0x3d], (e) => { e.cpu.a = 0x80; e.cpu.f = 0; }); // DEC A
  assert.equal(r.cpu.a, 0x7f);
  assert.equal(r.cpu.f, FLAG.H | FLAG.PV | FLAG.N | FLAG.X | FLAG.Y);

  r = op([0x34], (e) => { e.cpu.h = 0x20; e.cpu.l = 0x00; e.mem[0x2000] = 0x0f; e.cpu.f = FLAG.C; }); // INC (HL)
  assert.equal(r.mem[0x2000], 0x10);
  assert.equal(r.cpu.f, FLAG.C | FLAG.H);
  assert.equal(r.cycles, 11);

  r = op([0x27], (e) => { e.cpu.a = 0x9a; e.cpu.f = 0; }); // DAA
  assert.equal(r.cpu.a, 0x00);
  assert.equal(r.cpu.f, FLAG.Z | FLAG.H | FLAG.PV | FLAG.C);

  r = op([0x27], (e) => { e.cpu.a = 0x15; e.cpu.f = FLAG.N | FLAG.H; }); // DAA after subtraction
  assert.equal(r.cpu.a, 0x0f);
  assert.equal(r.cpu.f & FLAG.N, FLAG.N);

  r = op([0x27], (e) => { e.cpu.a = 0x15; e.cpu.f = 0; });
  assert.equal(r.cpu.a, 0x15);

  r = op([0x2f], (e) => { e.cpu.a = 0x55; e.cpu.f = FLAG.Z | FLAG.C; }); // CPL
  assert.equal(r.cpu.a, 0xaa);
  assert.equal(r.cpu.f, FLAG.Z | FLAG.C | FLAG.H | FLAG.N | FLAG.X | FLAG.Y);

  r = op([0x37], (e) => { e.cpu.f = FLAG.Z | FLAG.S; }); // SCF
  assert.equal(r.cpu.f, FLAG.Z | FLAG.S | FLAG.C);

  r = op([0x3f], (e) => { e.cpu.f = FLAG.C | FLAG.S; }); // CCF
  assert.equal(r.cpu.f, FLAG.S | FLAG.H);
});

test('Z80: 16-bit arithmetic, loads, exchange and stack', () => {
  let r = op([0x19], (e) => { e.cpu.h = 0x0f; e.cpu.l = 0xff; e.cpu.d = 0; e.cpu.e = 1; e.cpu.f = FLAG.S | FLAG.Z | FLAG.PV; }); // ADD HL,DE
  assert.equal((r.cpu.h << 8) | r.cpu.l, 0x1000);
  assert.equal(r.cpu.f, FLAG.S | FLAG.Z | FLAG.PV | FLAG.H);
  assert.equal(r.cycles, 11);

  r = op([0xed, 0x4a], (e) => { e.cpu.h = 0x7f; e.cpu.l = 0xff; e.cpu.b = 0; e.cpu.c = 1; }); // ADC HL,BC
  assert.equal((r.cpu.h << 8) | r.cpu.l, 0x8000);
  assert.equal(r.cpu.f, FLAG.S | FLAG.H | FLAG.PV);
  assert.equal(r.cycles, 15);

  r = op([0xed, 0x52], (e) => { e.cpu.h = 0; e.cpu.l = 0; e.cpu.d = 0; e.cpu.e = 1; }); // SBC HL,DE
  assert.equal((r.cpu.h << 8) | r.cpu.l, 0xffff);
  assert.equal(r.cpu.f, FLAG.S | FLAG.H | FLAG.N | FLAG.C | FLAG.X | FLAG.Y);

  r = op([0x23]); assert.equal(r.cycles, 6);
  r = op([0x2b], (e) => { e.cpu.h = 0; e.cpu.l = 0; });
  assert.equal((r.cpu.h << 8) | r.cpu.l, 0xffff);

  // EX DE,HL / EX AF,AF' / EXX
  r = op([0xeb], (e) => { e.cpu.d = 0x12; e.cpu.e = 0x34; e.cpu.h = 0x56; e.cpu.l = 0x78; });
  assert.equal((r.cpu.d << 8) | r.cpu.e, 0x5678);
  assert.equal((r.cpu.h << 8) | r.cpu.l, 0x1234);

  r = op([0x08], (e) => { e.cpu.a = 0x11; e.cpu.f = 0x22; e.cpu.a2 = 0x33; e.cpu.f2 = 0x44; });
  assert.equal(r.cpu.a, 0x33); assert.equal(r.cpu.f, 0x44);
  assert.equal(r.cpu.a2, 0x11); assert.equal(r.cpu.f2, 0x22);

  r = op([0xd9], (e) => { e.cpu.b = 1; e.cpu.c = 2; e.cpu.d = 3; e.cpu.e = 4; e.cpu.h = 5; e.cpu.l = 6; });
  assert.equal(r.cpu.b, 0); assert.equal(r.cpu.l, 0);
  assert.equal(r.cpu.b2, 1); assert.equal(r.cpu.l2, 6);

  // PUSH BC / POP DE
  const env = makeZ80();
  loadProgram(env.cpu, env.mem, [0x01, 0x34, 0x12, 0xc5, 0xd1, 0x76]);
  env.cpu.sp = 0xdff0;
  assert.equal(env.cpu.step(), 10);
  assert.equal(env.cpu.step(), 11);
  assert.equal(env.mem[0xdfee], 0x34);
  assert.equal(env.mem[0xdfef], 0x12);
  assert.equal(env.cpu.step(), 10);
  assert.equal((env.cpu.d << 8) | env.cpu.e, 0x1234);

  // EX (SP),HL
  r = op([0xe3], (e) => {
    e.cpu.sp = 0xdf00; e.mem[0xdf00] = 0xcd; e.mem[0xdf01] = 0xab;
    e.cpu.h = 0x12; e.cpu.l = 0x34;
  });
  assert.equal((r.cpu.h << 8) | r.cpu.l, 0xabcd);
  assert.equal(r.mem[0xdf00], 0x34);
  assert.equal(r.mem[0xdf01], 0x12);
  assert.equal(r.cycles, 19);

  // LD (nn),HL / LD HL,(nn)
  r = op([0x22, 0x00, 0x30], (e) => { e.cpu.h = 0xbe; e.cpu.l = 0xef; });
  assert.equal(r.mem[0x3000], 0xef); assert.equal(r.mem[0x3001], 0xbe);
  assert.equal(r.cycles, 16);
  r = op([0x2a, 0x00, 0x30], (e) => { e.mem[0x3000] = 0x11; e.mem[0x3001] = 0x22; });
  assert.equal((r.cpu.h << 8) | r.cpu.l, 0x2211);
});

test('Z80: accumulator rotates and CB rotate/shift instructions', () => {
  let r = op([0x07], (e) => { e.cpu.a = 0x81; e.cpu.f = FLAG.Z | FLAG.S | FLAG.PV; }); // RLCA
  assert.equal(r.cpu.a, 0x03);
  assert.equal(r.cpu.f, FLAG.Z | FLAG.S | FLAG.PV | FLAG.C);

  r = op([0x0f], (e) => { e.cpu.a = 0x01; }); // RRCA
  assert.equal(r.cpu.a, 0x80); assert.equal(r.cpu.f, FLAG.C);

  r = op([0x17], (e) => { e.cpu.a = 0x80; e.cpu.f = FLAG.C; }); // RLA
  assert.equal(r.cpu.a, 0x01); assert.equal(r.cpu.f, FLAG.C);

  r = op([0x1f], (e) => { e.cpu.a = 0x01; e.cpu.f = FLAG.C; }); // RRA
  assert.equal(r.cpu.a, 0x80); assert.equal(r.cpu.f, FLAG.C);

  r = op([0xcb, 0x00], (e) => { e.cpu.b = 0x81; }); // RLC B
  assert.equal(r.cpu.b, 0x03); assert.equal(r.cpu.f, FLAG.PV | FLAG.C); assert.equal(r.cycles, 8);

  r = op([0xcb, 0x08], (e) => { e.cpu.b = 0x01; }); // RRC B
  assert.equal(r.cpu.b, 0x80); assert.equal(r.cpu.f, FLAG.S | FLAG.C);

  r = op([0xcb, 0x10], (e) => { e.cpu.b = 0x80; e.cpu.f = FLAG.C; }); // RL B
  assert.equal(r.cpu.b, 0x01); assert.equal(r.cpu.f, FLAG.C);

  r = op([0xcb, 0x18], (e) => { e.cpu.b = 0x01; e.cpu.f = FLAG.C; }); // RR B
  assert.equal(r.cpu.b, 0x80); assert.equal(r.cpu.f, FLAG.S | FLAG.C);

  r = op([0xcb, 0x20], (e) => { e.cpu.b = 0x81; }); // SLA B
  assert.equal(r.cpu.b, 0x02); assert.equal(r.cpu.f, FLAG.C);

  r = op([0xcb, 0x28], (e) => { e.cpu.b = 0x81; }); // SRA B
  assert.equal(r.cpu.b, 0xc0); assert.equal(r.cpu.f, FLAG.S | FLAG.PV | FLAG.C);

  r = op([0xcb, 0x38], (e) => { e.cpu.b = 0x81; }); // SRL B
  assert.equal(r.cpu.b, 0x40); assert.equal(r.cpu.f, FLAG.C);

  // (HL) variants cycles
  r = op([0xcb, 0x06], (e) => { e.cpu.h = 0x20; e.cpu.l = 0; e.mem[0x2000] = 0x81; }); // RLC (HL)
  assert.equal(r.mem[0x2000], 0x03); assert.equal(r.cycles, 15);

  r = op([0xcb, 0x46], (e) => { e.cpu.h = 0x20; e.cpu.l = 0; e.mem[0x2000] = 0x05; }); // BIT 0,(HL)
  assert.equal(r.mem[0x2000], 0x05);
  assert.equal(r.cpu.f & FLAG.Z, 0);
  assert.equal(r.cpu.f & (FLAG.H | FLAG.PV), FLAG.H);
  assert.equal(r.cycles, 12);

  r = op([0xcb, 0x7c], (e) => { e.cpu.h = 0x20; e.cpu.l = 0; e.mem[0x2000] = 0x80; e.cpu.f = FLAG.C; }); // BIT 7,H
  assert.equal(r.cpu.h, 0x20); // BIT 7,H uses H itself
  // Use real register test below
  r = op([0xcb, 0x7f], (e) => { e.cpu.a = 0x80; e.cpu.f = FLAG.C; }); // BIT 7,A
  assert.equal(r.cpu.f, FLAG.C | FLAG.S | FLAG.H);
  assert.equal(r.cycles, 8);

  r = op([0xcb, 0xbe], (e) => { e.cpu.h = 0x20; e.cpu.l = 0; e.mem[0x2000] = 0xff; e.cpu.f = FLAG.C | FLAG.Z; }); // RES 7,(HL)
  assert.equal(r.mem[0x2000], 0x7f);
  assert.equal(r.cpu.f, FLAG.C | FLAG.Z);
  assert.equal(r.cycles, 15);

  r = op([0xcb, 0xff], (e) => { e.cpu.a = 0x00; }); // SET 7,A
  assert.equal(r.cpu.a, 0x80);
});

test('Z80: DD/FD indexed instructions and cycles', () => {
  const env = makeZ80();
  const { cpu, mem } = env;
  mem[0x4000] = 0x00; mem[0x4001] = 0x31; mem[0x30ff] = 0x42;
  loadProgram(cpu, mem, [
    0xdd, 0x21, 0x00, 0x30,       // LD IX,$3000 (14)
    0xdd, 0x36, 0x05, 0x42,       // LD (IX+5),$42 (19)
    0xdd, 0x7e, 0x05,             // LD A,(IX+5) (19)
    0xfd, 0x21, 0x00, 0x50,       // LD IY,$5000 (14)
    0xfd, 0x77, 0x02,             // LD (IY+2),A (19)
    0xdd, 0x34, 0x05,             // INC (IX+5) (23)
    0xdd, 0x35, 0x05,             // DEC (IX+5) (23)
    0xdd, 0x23,                   // INC IX (10)
    0xdd, 0x2b,                   // DEC IX (10)
    0xdd, 0x21, 0x00, 0x31,       // LD IX,$3100
    0xdd, 0x22, 0x00, 0x40,       // LD ($4000),IX (20)
    0xdd, 0x2a, 0x00, 0x40,       // LD IX,($4000) (20)
    0x01, 0x01, 0x00,             // LD BC,1
    0xdd, 0x09,                   // ADD IX,BC (15)
    0xdd, 0x86, 0xfe,             // ADD A,(IX-2) (19)
    0xdd, 0xe5,                   // PUSH IX (15)
    0xdd, 0xe1,                   // POP IX (14)
    0xdd, 0xf9,                   // LD SP,IX (10)
    0x76
  ]);
  const expected = [14, 19, 19, 14, 19, 23, 23, 10, 10, 14, 20, 20, 10, 15, 19, 15, 14, 10];
  for (let i = 0; i < expected.length; i++) assert.equal(cpu.step(), expected[i], `indexed step ${i}`);
  assert.equal(mem[0x3005], 0x42);
  assert.equal(mem[0x5002], 0x42);
  assert.equal(cpu.ix, 0x3101);
  assert.equal(cpu.sp, 0x3101);
  // (IX-2) = 0x30ff was set to 0x42; A was 0x42 -> 0x84
  assert.equal(cpu.a, 0x84);

  // JP (IX)
  let r = op([0xdd, 0xe9], (e) => { e.cpu.ix = 0x4567; });
  assert.equal(r.cpu.pc, 0x4567);
  assert.equal(r.cycles, 8);

  // EX (SP),IX
  r = op([0xdd, 0xe3], (e) => {
    e.cpu.sp = 0xdf00; e.mem[0xdf00] = 0x34; e.mem[0xdf01] = 0x12; e.cpu.ix = 0xabcd;
  });
  assert.equal(r.cpu.ix, 0x1234);
  assert.equal(r.mem[0xdf00], 0xcd);
  assert.equal(r.mem[0xdf01], 0xab);
  assert.equal(r.cycles, 23);

  // LD IXH/LDX undocumented forms still work sensibly
  r = op([0xdd, 0x26, 0x5a], null);
  assert.equal(r.cpu.ix, 0x5a00);
  assert.equal(r.cycles, 11);
});

test('Z80: DDCB/FDCB indexed bit operations', () => {
  const env = makeZ80();
  const { cpu, mem } = env;
  loadProgram(cpu, mem, [
    0xdd, 0x21, 0x00, 0x30,       // LD IX,$3000
    0xdd, 0xcb, 0x03, 0x06,       // RLC (IX+3) (23)
    0xdd, 0xcb, 0x03, 0x4e,       // BIT 1,(IX+3) (23)
    0xdd, 0xcb, 0x03, 0x96,       // RES 2,(IX+3) (23)
    0xdd, 0xcb, 0x03, 0xee,       // SET 5,(IX+3) (23)
    0xfd, 0xcb, 0xfe, 0x00,       // RLC (IY-2),B (23, undocumented copy)
    0x76
  ]);
  let total = 0;
  total += cpu.step(); assert.equal(total, 14);
  mem[0x3003] = 0x85;
  assert.equal(cpu.step(), 23); // RLC -> 0x0b, carry 1
  assert.equal(mem[0x3003], 0x0b);
  assert.equal(cpu.f & FLAG.C, FLAG.C);
  cpu.step(); // BIT 1: 0x0b has bit1 set -> Z=0
  assert.equal(cpu.f & FLAG.Z, 0);
  cpu.step(); // RES 2 -> 0x0b & ~4 = 0x0b? 0x0b = 1011 no bit2; use value changed
  cpu.step(); // SET 5 -> 0x2b
  assert.equal(mem[0x3003], 0x2b);
  cpu.iy = 0x3005;
  mem[0x3003] = 0x81;
  assert.equal(cpu.step(), 23); // RLC (IY-2),B: 0x81 -> 0x03, B=0x03
  assert.equal(mem[0x3003], 0x03);
  assert.equal(cpu.b, 0x03);
  assert.equal(cpu.step(), 4); // HALT
  assert.equal(cpu.halted, true);
});

test('Z80: ED block loads, block compare and repeat cycles', () => {
  const env = makeZ80();
  const { cpu, mem } = env;
  mem.set([0x11, 0x22, 0x33], 0x2000);
  mem.set([0x11, 0x22, 0x44], 0x2100);
  // LDIR: copy 3 bytes 0x2000 -> 0x2100
  loadProgram(cpu, mem, [
    0x21, 0x00, 0x20,       // LD HL,$2000
    0x11, 0x00, 0x21,       // LD DE,$2100
    0x01, 0x03, 0x00,       // LD BC,3
    0xed, 0xb0,             // LDIR
    0x76
  ]);
  cpu.step(); cpu.step(); cpu.step();
  assert.equal(cpu.step(), 21); // repeat 1
  assert.equal(cpu.step(), 21); // repeat 2
  assert.equal(cpu.step(), 16); // final
  assert.equal(cpu.bc, undefined); // no bc getter
  assert.equal(cpu.b, 0); assert.equal(cpu.c, 0);
  assert.equal(cpu.h, 0x20); assert.equal(cpu.l, 0x03);
  assert.equal(cpu.d, 0x21); assert.equal(cpu.e, 0x03);
  assert.equal(mem[0x2102], 0x33);
  assert.equal(cpu.f & FLAG.PV, 0);

  // LDDR backwards copy 2 bytes
  const env2 = makeZ80();
  env2.mem.set([0xaa, 0xbb], 0x2200);
  loadProgram(env2.cpu, env2.mem, [0x21, 0x01, 0x22, 0x11, 0x01, 0x23, 0x01, 0x02, 0x00, 0xed, 0xb8]);
  env2.cpu.step(); env2.cpu.step(); env2.cpu.step();
  assert.equal(env2.cpu.step(), 21);
  assert.equal(env2.cpu.step(), 16);
  assert.equal(env2.mem[0x2300], 0xaa);
  assert.equal(env2.mem[0x2301], 0xbb);

  // CPIR finds byte in 2 iterations
  const env3 = makeZ80();
  env3.mem.set([0x01, 0x02, 0x03], 0x2400);
  loadProgram(env3.cpu, env3.mem, [0x3e, 0x03, 0x21, 0x00, 0x24, 0x01, 0x03, 0x00, 0xed, 0xb1, 0x76]);
  env3.cpu.step(); env3.cpu.step(); env3.cpu.step();
  assert.equal(env3.cpu.step(), 21);
  assert.equal(env3.cpu.step(), 21);
  assert.equal(env3.cpu.step(), 16);
  assert.equal(env3.cpu.f & FLAG.Z, FLAG.Z);
  assert.equal(env3.cpu.l, 0x03);
  assert.equal(env3.cpu.c, 0x00);

  // CPD
  const env4 = makeZ80();
  env4.mem[0x2502] = 0x55;
  loadProgram(env4.cpu, env4.mem, [0x3e, 0x55, 0x21, 0x02, 0x25, 0x01, 0x03, 0x00, 0xed, 0xa9]);
  env4.cpu.step(); env4.cpu.step(); env4.cpu.step();
  assert.equal(env4.cpu.step(), 16);
  assert.equal(env4.cpu.l, 0x01);
  assert.equal(env4.cpu.f & FLAG.Z, FLAG.Z);
});

test('Z80: ED I/O, block I/O, NEG, RRD/RLD, IM/LD I,R', () => {
  // IN A,(n) / OUT (n),A use (A<<8)|n
  let env = makeZ80({ inputs: { 0x55: 0x77 } });
  loadProgram(env.cpu, env.mem, [0x3e, 0x12, 0xdb, 0x55, 0xd3, 0x66]);
  env.cpu.step(); // LD A,$12
  assert.equal(env.cpu.step(), 11);
  assert.equal(env.cpu.a, 0x77);
  assert.equal(env.ioReads[0], 0x1255);
  env.cpu.a = 0x34;
  assert.equal(env.cpu.step(), 11);
  assert.deepEqual(env.ioWrites[0], [0x3466, 0x34]);

  // IN B,(C) flags, OUT (C),D
  env = makeZ80({ inputs: { 0x34: 0x80 } });
  env.cpu.b = 0x12; env.cpu.c = 0x34; env.cpu.d = 0x56;
  loadProgram(env.cpu, env.mem, [0xed, 0x40, 0xed, 0x51]);
  assert.equal(env.cpu.step(), 12);
  assert.equal(env.cpu.b, 0x80);
  assert.equal(env.cpu.f, FLAG.S);
  assert.equal(env.cpu.step(), 12);
  assert.deepEqual(env.ioWrites[0], [0x8034, 0x56]);

  // INI / INIR / OUTI / OTIR
  env = makeZ80({ inputs: { 0x10: 0xaa } });
  env.cpu.b = 0x02; env.cpu.c = 0x10; env.cpu.h = 0x20; env.cpu.l = 0;
  loadProgram(env.cpu, env.mem, [0xed, 0xa2, 0x76]); // INI
  assert.equal(env.cpu.step(), 16);
  assert.equal(env.mem[0x2000], 0xaa);
  assert.equal(env.cpu.b, 1);
  assert.equal(env.cpu.l, 1);
  assert.equal(env.cpu.f & FLAG.Z, 0);

  env = makeZ80();
  env.mem[0x2000] = 0x11; env.mem[0x2001] = 0x22;
  env.cpu.b = 0x02; env.cpu.c = 0x30; env.cpu.h = 0x20; env.cpu.l = 0;
  loadProgram(env.cpu, env.mem, [0xed, 0xb3, 0x76]); // OTIR
  assert.equal(env.cpu.step(), 21);
  assert.equal(env.cpu.step(), 16);
  assert.equal(env.ioWrites.length, 2);
  assert.equal(env.ioWrites[0][1], 0x11);
  assert.equal(env.ioWrites[1][1], 0x22);

  // NEG
  let r = op([0xed, 0x44], (e) => { e.cpu.a = 0x01; });
  assert.equal(r.cpu.a, 0xff);
  assert.equal(r.cpu.f, FLAG.S | FLAG.H | FLAG.N | FLAG.C | FLAG.X | FLAG.Y);
  assert.equal(r.cycles, 8);
  r = op([0xed, 0x44], (e) => { e.cpu.a = 0x00; });
  assert.equal(r.cpu.a, 0);
  assert.equal(r.cpu.f, FLAG.Z | FLAG.N);

  // LD (nn),BC / LD DE,(nn)
  r = op([0xed, 0x43, 0x00, 0x30], (e) => { e.cpu.b = 0x12; e.cpu.c = 0x34; });
  assert.equal(r.mem[0x3000], 0x34); assert.equal(r.mem[0x3001], 0x12);
  assert.equal(r.cycles, 20);
  r = op([0xed, 0x5b, 0x00, 0x30], (e) => { e.mem[0x3000] = 0x78; e.mem[0x3001] = 0x56; });
  assert.equal(r.cpu.d, 0x56); assert.equal(r.cpu.e, 0x78);

  // RRD / RLD
  r = op([0xed, 0x67], (e) => { e.cpu.a = 0x84; e.cpu.h = 0x20; e.cpu.l = 0; e.mem[0x2000] = 0x20; e.cpu.f = FLAG.C; });
  assert.equal(r.cpu.a, 0x80);
  assert.equal(r.mem[0x2000], 0x42);
  assert.equal(r.cpu.f & FLAG.C, FLAG.C);
  assert.equal(r.cycles, 18);
  r = op([0xed, 0x6f], (e) => { e.cpu.a = 0x31; e.cpu.h = 0x20; e.cpu.l = 0; e.mem[0x2000] = 0x7a; });
  assert.equal(r.cpu.a, 0x37);
  assert.equal(r.mem[0x2000], 0xa1);

  // IM / LD I,A / LD A,I (P/V = IFF2)
  env = makeZ80();
  loadProgram(env.cpu, env.mem, [0xed, 0x5e, 0xed, 0x47, 0xed, 0x57, 0xed, 0x56, 0x76]);
  assert.equal(env.cpu.im, 0);
  assert.equal(env.cpu.step(), 8); assert.equal(env.cpu.im, 2);
  env.cpu.a = 0x40;
  assert.equal(env.cpu.step(), 9); assert.equal(env.cpu.i, 0x40);
  env.cpu.a = 0;
  assert.equal(env.cpu.step(), 9);
  assert.equal(env.cpu.a, 0x40);
  assert.equal(env.cpu.f, 0);
  assert.equal(env.cpu.step(), 8); assert.equal(env.cpu.im, 1);
});

test('Z80: jumps, calls, returns, DJNZ, RST', () => {
  // JR forward/back and condition
  let env = makeZ80();
  loadProgram(env.cpu, env.mem, [0x18, 0x02, 0x00, 0x00, 0x76]);
  assert.equal(env.cpu.step(), 12);
  assert.equal(env.cpu.pc, 4);
  assert.equal(env.cpu.step(), 4);

  env = makeZ80();
  env.cpu.f = FLAG.Z;
  loadProgram(env.cpu, env.mem, [0x20, 0x05, 0x76]); // JR NZ not taken
  assert.equal(env.cpu.step(), 7);
  assert.equal(env.cpu.pc, 2);
  env.cpu.f = 0;
  env.cpu.pc = 0;
  assert.equal(env.cpu.step(), 12);
  assert.equal(env.cpu.pc, 7);

  // DJNZ loop
  env = makeZ80();
  loadProgram(env.cpu, env.mem, [0x06, 0x03, 0x10, 0xfe, 0x76]); // LD B,3; DJNZ $
  env.cpu.step();
  assert.equal(env.cpu.step(), 13);
  assert.equal(env.cpu.pc, 2);
  assert.equal(env.cpu.step(), 13);
  assert.equal(env.cpu.pc, 2);
  assert.equal(env.cpu.step(), 8);
  assert.equal(env.cpu.pc, 4);
  assert.equal(env.cpu.step(), 4);

  // JP cc / JP nn
  let r = op([0xc3, 0x00, 0x40]);
  assert.equal(r.cpu.pc, 0x4000); assert.equal(r.cycles, 10);
  r = op([0xca, 0x00, 0x40], (e) => { e.cpu.f = FLAG.Z; });
  assert.equal(r.cpu.pc, 0x4000);
  r = op([0xc2, 0x00, 0x40], (e) => { e.cpu.f = FLAG.Z; });
  assert.equal(r.cpu.pc, 3); assert.equal(r.cycles, 10);

  // CALL / RET
  env = makeZ80();
  loadProgram(env.cpu, env.mem, [0xcd, 0x00, 0x40]);
  env.mem[0x4000] = 0xc9; // RET
  env.cpu.sp = 0xdff0;
  assert.equal(env.cpu.step(), 17);
  assert.equal(env.cpu.pc, 0x4000);
  assert.equal(env.mem[0xdfee], 0x03);
  assert.equal(env.mem[0xdfef], 0x00);
  assert.equal(env.cpu.step(), 10);
  assert.equal(env.cpu.pc, 3);
  assert.equal(env.cpu.sp, 0xdff0);

  // CALL cc not taken/taken
  env = makeZ80();
  env.cpu.f = 0;
  loadProgram(env.cpu, env.mem, [0xcc, 0x00, 0x40]); // CALL Z not taken
  assert.equal(env.cpu.step(), 10);
  assert.equal(env.cpu.pc, 3);
  env.cpu.f = FLAG.Z; env.cpu.pc = 0;
  assert.equal(env.cpu.step(), 17);
  assert.equal(env.cpu.pc, 0x4000);

  // RET cc
  env = makeZ80();
  env.cpu.sp = 0xdf00; env.mem[0xdf00] = 0x34; env.mem[0xdf01] = 0x12;
  env.cpu.f = FLAG.Z;
  loadProgram(env.cpu, env.mem, [0xc0, 0xc8]); // RET NZ; RET Z
  assert.equal(env.cpu.step(), 5);
  assert.equal(env.cpu.sp, 0xdf00);
  assert.equal(env.cpu.step(), 11);
  assert.equal(env.cpu.pc, 0x1234);
  assert.equal(env.cpu.sp, 0xdf02);

  // RST 38h
  env = makeZ80();
  env.cpu.sp = 0xdff0;
  loadProgram(env.cpu, env.mem, [0xff]);
  assert.equal(env.cpu.step(), 11);
  assert.equal(env.cpu.pc, 0x0038);
  assert.equal(env.mem[0xdfee], 0x01);
});

test('Z80: NMI, IRQ (IM 0/1/2), EI delay, HALT', () => {
  // NMI (accepted at instruction boundary; HALT case takes only the 11 NMI cycles)
  let env = makeZ80();
  env.cpu.sp = 0xdff0;
  loadProgram(env.cpu, env.mem, [0x76, 0x00]);
  env.cpu.iff1 = true; env.cpu.iff2 = true;
  assert.equal(env.cpu.step(), 4); // HALT
  env.cpu.nmi();
  assert.equal(env.cpu.step(), 11);
  assert.equal(env.cpu.pc, 0x0066);
  assert.equal(env.cpu.iff1, false);
  assert.equal(env.cpu.iff2, true);
  // RETN at 0x66
  env.mem[0x66] = 0xed; env.mem[0x67] = 0x45;
  assert.equal(env.cpu.step(), 14);
  assert.equal(env.cpu.pc, 1);
  assert.equal(env.cpu.iff1, true);

  // IM1 IRQ: EI delay and accept at boundary
  env = makeZ80();
  env.cpu.sp = 0xdff0;
  loadProgram(env.cpu, env.mem, [0xfb, 0x00, 0x00]); // EI; NOP; NOP
  env.cpu.setIrq(true);
  assert.equal(env.cpu.step(), 4); // EI executed, IFF not yet set
  assert.equal(env.cpu.pc, 1);
  assert.equal(env.cpu.iff1, false);
  assert.equal(env.cpu.step(), 4); // NOP executes, IFF set after the EI shadow
  assert.equal(env.cpu.pc, 2);
  assert.equal(env.cpu.iff1, true);
  assert.equal(env.cpu.step(), 13); // IRQ accepted at the next instruction boundary
  assert.equal(env.cpu.pc, 0x0038);
  assert.equal(env.cpu.iff1, false);
  assert.equal(env.mem[0xdfee], 0x02);
  assert.equal(env.mem[0xdfef], 0x00);
  env.cpu.setIrq(false);
  env.mem[0x38] = 0xed; env.mem[0x39] = 0x4d; // RETI
  assert.equal(env.cpu.step(), 14);
  assert.equal(env.cpu.pc, 2);

  // IM2 vector via (I<<8)|$FF
  env = makeZ80();
  env.cpu.sp = 0xdff0;
  env.cpu.i = 0x20; env.cpu.im = 2; env.cpu.iff1 = true; env.cpu.iff2 = true;
  env.mem[0x20ff] = 0x00; env.mem[0x2100] = 0x40;
  loadProgram(env.cpu, env.mem, [0x76], 0x1000);
  assert.equal(env.cpu.step(), 4); // HALT
  env.cpu.setIrq(true);
  assert.equal(env.cpu.step(), 19);
  assert.equal(env.cpu.halted, false);
  assert.equal(env.cpu.pc, 0x4000);
  assert.equal(env.mem[0xdfee], 0x01);
  assert.equal(env.mem[0xdfef], 0x10);

  // HALT wakes on IRQ
  env = makeZ80();
  env.cpu.sp = 0xdff0;
  env.cpu.iff1 = true; env.cpu.iff2 = true;
  loadProgram(env.cpu, env.mem, [0x76, 0x00], 0x0100);
  assert.equal(env.cpu.step(), 4);
  assert.equal(env.cpu.halted, true);
  assert.equal(env.cpu.step(), 4); // halted NOP
  assert.equal(env.cpu.pc, 0x0101);
  env.cpu.setIrq(true);
  assert.equal(env.cpu.step(), 13);
  assert.equal(env.cpu.halted, false);
  assert.equal(env.cpu.pc, 0x0038);
  assert.equal(env.mem[0xdfee], 0x01);
  assert.equal(env.mem[0xdfef], 0x01);
});

test('Z80: all base/CB opcodes execute without throwing', () => {
  for (let opcode = 0; opcode < 256; opcode++) {
    if (opcode === 0xcb || opcode === 0xdd || opcode === 0xed || opcode === 0xfd) continue;
    const env = makeZ80();
    env.cpu.sp = 0xd000; env.cpu.hl = undefined;
    env.cpu.h = 0x20; env.cpu.l = 0x00; env.cpu.pc = 0;
    env.mem.set([opcode, 0, 0, 0]);
    // Make (HL) valid and stop before HALT lingering is fine for one step.
    const cycles = env.cpu.step();
    assert.ok(cycles >= 4 && cycles <= 23, `opcode ${opcode.toString(16)} cycles ${cycles}`);
  }
  for (let opcode = 0; opcode < 256; opcode++) {
    const env = makeZ80();
    env.cpu.h = 0x20; env.cpu.l = 0x00;
    env.mem.set([0xcb, opcode]);
    const cycles = env.cpu.step();
    const reg = opcode & 7;
    if (reg === 6) assert.ok(cycles === 12 || cycles === 15, `CB ${opcode.toString(16)}`);
    else assert.equal(cycles, 8, `CB ${opcode.toString(16)}`);
  }
});
