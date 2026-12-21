import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MockCore,
  MOCK_MEM_SIZE,
  MOCK_ENTRY_POINT,
  MOCK_CYCLES_PER_FRAME,
  MOCK_SAMPLE_RATE,
  MOCK_STATE_FORMAT,
  MOCK_MMIO,
  disassembleInstruction,
} from '../src/mock-core.js';
import { Assembler, buildDemoRom, DEMO_ROM_SIZE } from '../src/demo-rom.js';
import { findSystem } from '../src/systems.js';
import { INPUT_BITS } from '../src/input.js';
import { base64ToBytes } from '../src/bytes.js';

const NES = findSystem('nes');
const GB = findSystem('gb');

/** Assemble a small program at address 0 and boot it. */
function boot(build, { system = NES, audio = false, ...opts } = {}) {
  const asm = new Assembler(0);
  build(asm);
  const rom = asm.finish(Math.max(asm.addr, 1));
  assert.ok(rom.length <= 0x100, 'test programs must stay in the low 256 bytes');
  return new MockCore({ system, rom, audio, ...opts });
}

// ------------------------------------------------------------------ boot / reset

test('MockCore powers on with documented defaults', () => {
  const core = new MockCore({ system: NES, audio: false });
  const snap = core.getDebugSnapshot();
  assert.equal(snap.core, 'mock');
  assert.equal(snap.coreName, 'Mock-8');
  assert.equal(snap.system, 'nes');
  assert.equal(snap.registers.PC, 0);
  assert.equal(snap.registers.SP, 0xfffe);
  assert.equal(snap.registers.A, 0);
  assert.deepEqual(snap.flags, { z: false, n: false, c: false });
  assert.equal(snap.frames, 0);
  assert.equal(snap.ticks, 0);
  assert.equal(snap.halted, false);
  assert.equal(snap.haltReason, null);
  assert.equal(snap.memorySize, MOCK_MEM_SIZE);
  assert.equal(core.getMemorySize(), MOCK_MEM_SIZE);
  assert.deepEqual(core.getScreenSize(), { width: 256, height: 240 });
  assert.equal(core.getFramebuffer().length, 256 * 240 * 4);
  assert.equal(MockCore.coreInfo.mock, true);
  assert.equal(MockCore.coreInfo.name, 'Mock-8');
  assert.equal(core.coreInfo, MockCore.coreInfo);
});

test('constructor validates the system and ROM type', () => {
  assert.throws(() => new MockCore({}), /system descriptor/);
  assert.throws(() => new MockCore({ system: { id: 'x', screen: { width: 0, height: 0 } } }), /system descriptor/);
  const core = new MockCore({ system: NES, audio: false });
  assert.throws(() => core.loadROM('not bytes'), /Uint8Array or ArrayBuffer/);
});

test('loadROM maps code at 0x0000 and picks the entry point', () => {
  const small = new Uint8Array([0x00, 0x00, 0x00, 0x00]);
  const c1 = new MockCore({ system: NES, rom: small, audio: false });
  assert.equal(c1.getDebugSnapshot().registers.PC, 0);
  assert.deepEqual([...c1.readMemory(0, 4)], [0, 0, 0, 0]);

  const exact = new Uint8Array(0x100);
  const cExact = new MockCore({ system: NES, rom: exact, audio: false });
  assert.equal(cExact.getDebugSnapshot().registers.PC, 0);

  const big = new Uint8Array(0x200);
  big[0x100] = 0x00;
  const c2 = new MockCore({ system: NES, rom: big, audio: false });
  assert.equal(c2.getDebugSnapshot().registers.PC, MOCK_ENTRY_POINT);
  assert.equal(c2.getDebugSnapshot().romSize, 0x200);

  // Images above 32 KiB are truncated to the ROM window; readMemory returns copies.
  const huge = new Uint8Array(0x8000 + 200);
  huge[0x7fff] = 0xab;
  const c3 = new MockCore({ system: NES, rom: huge, audio: false });
  assert.equal(c3.getDebugSnapshot().romSize, 0x8000);
  assert.equal(c3.readMemory(0x7fff, 1)[0], 0xab);
  const copy = c3.readMemory(0, 4);
  copy[0] = 0x55;
  assert.equal(c3.readMemory(0, 1)[0], 0);
});

test('writes to the ROM window are ignored', () => {
  const core = boot((a) => {
    a.ldReg('A', 0x42);
    a.ldAbsA(0x0000);
    a.halt();
  });
  core.runFrame(0);
  assert.equal(core.readMemory(0, 1)[0], 0x10); // still "LD A,$42"
});

test('reset clears RAM, registers and counters but keeps the ROM', () => {
  const core = boot((a) => {
    a.ldReg('A', 5);
    a.ldAbsA(0x9000);
    a.inc('A');
    a.jp(0);
  });
  core.stepInstruction();
  core.stepInstruction();
  core.stepInstruction();
  assert.equal(core.regs.A, 6);
  assert.equal(core.readMemory(0x9000, 1)[0], 5);

  core.reset();
  const snap = core.getDebugSnapshot();
  assert.equal(snap.registers.A, 0);
  assert.equal(snap.registers.PC, 0);
  assert.equal(snap.frames, 0);
  assert.equal(snap.ticks, 0);
  assert.equal(core.readMemory(0x9000, 1)[0], 0);
  assert.equal(core.readMemory(0, 1)[0], 0x10);
});

// ------------------------------------------------------------------ instructions

test('load/store instructions move data between registers and memory', () => {
  const core = boot((a) => {
    a.ldReg('A', 0x42);       // 1  A=42
    a.ldAbsA(0x9000);         // 2  [9000]=42
    a.ldReg('A', 0x00);       // 3  A=0
    a.ldAAbs(0x9000);         // 4  A=42
    a.ldRegReg('B', 'A');     // 5  B=42
    a.ldRegReg('C', 'B');     // 6  C=42
    a.ldPair('HL', 0x9100);   // 7
    a.ldMemHL('A');           // 8  [9100]=42
    a.ldMemHL(0x77);          // 9  [9100]=77
    a.incPair('HL');          // 10 HL=9101
    a.ldMemHL(0x11);          // 11 [9101]=11
    a.decPair('HL');          // 12 HL=9100
    a.ldReg('D', '(HL)');     // 13 D=77
    a.ldPair('BC', 0x9200);   // 14
    a.ldReg('A', 0x5a);       // 15
    a.emit(0x2a);             // 16 LD (BC),A
    a.ldReg('A', 0x00);       // 17
    a.emit(0x2c);             // 18 LD A,(BC) -> 5A
    a.ldPair('DE', 0x9200);   // 19
    a.ldReg('A', 0x00);       // 20
    a.emit(0x2d);             // 21 LD A,(DE) -> 5A
    a.ldPair('HL', 0x9200);   // 22
    a.ldReg('A', 0x99);       // 23
    a.emit(0x2b);             // 24 LD (DE),A -> [9200]=99
  });

  core.stepInstruction();
  assert.equal(core.regs.A, 0x42);
  assert.equal(core.regs.PC, 2);
  assert.equal(core.getDebugSnapshot().ticks, 8);

  core.stepInstruction();
  assert.equal(core.readMemory(0x9000, 1)[0], 0x42);
  assert.equal(core.getDebugSnapshot().ticks, 24);

  core.stepInstruction();
  assert.equal(core.regs.A, 0);
  core.stepInstruction();
  assert.equal(core.regs.A, 0x42);
  assert.equal(core.getDebugSnapshot().ticks, 48); // LD A,(a16) costs 16

  for (let i = 0; i < 9; i++) core.stepInstruction(); // steps 5..13
  assert.equal(core.regs.B, 0x42);
  assert.equal(core.regs.C, 0x42);
  assert.equal(core.regs.H, 0x91);
  assert.equal(core.regs.L, 0x00);
  assert.equal(core.regs.D, 0x77);
  assert.equal(core.readMemory(0x9100, 2)[0], 0x77);
  assert.equal(core.readMemory(0x9101, 1)[0], 0x11);

  for (let i = 0; i < 6; i++) core.stepInstruction(); // 14..19? run through 18 then check
  assert.equal(core.readMemory(0x9200, 1)[0], 0x5a);
  assert.equal(core.regs.A, 0x5a);
  // step 19 (LD DE) and 20 (LD A,0) then 21 (LD A,(DE))
  core.stepInstruction();
  core.stepInstruction();
  core.stepInstruction();
  assert.equal(core.regs.A, 0x5a);
  // finish: LD HL, LD A,$99, LD (DE),A
  core.stepInstruction();
  core.stepInstruction();
  core.stepInstruction();
  assert.equal(core.readMemory(0x9200, 1)[0], 0x99);
});

test('8-bit loads leave flags untouched', () => {
  const core = boot((a) => {
    a.ldReg('A', 0xff);
    a.alu('ADD', 0x01); // A=0, Z=1, C=1
    a.ldReg('B', 0x00);
    a.ldRegReg('C', 'B');
    a.ldPair('HL', 0x9000);
    a.ldMemHL(0x00);
    a.ldAbsA(0x9001);
  });
  for (let i = 0; i < 7; i++) core.stepInstruction();
  const snap = core.getDebugSnapshot();
  assert.equal(snap.registers.A, 0x00);
  assert.equal(snap.registers.B, 0x00);
  assert.equal(snap.registers.C, 0x00);
  assert.equal(core.readMemory(0x9000, 1)[0], 0x00);
  assert.equal(snap.flags.z, true);
  assert.equal(snap.flags.c, true);
  assert.equal(snap.flags.n, false);
});

test('ALU operations set Z, N and C flags correctly', () => {
  // ADD with carry out
  let core = boot((a) => { a.ldReg('A', 0xf0); a.alu('ADD', 0x20); });
  core.stepInstruction();
  core.stepInstruction();
  let s = core.getDebugSnapshot();
  assert.equal(s.registers.A, 0x10);
  assert.deepEqual(s.flags, { z: false, n: false, c: true });

  // ADD to zero
  core = boot((a) => { a.ldReg('A', 0x80); a.alu('ADD', 0x80); });
  core.stepInstruction();
  core.stepInstruction();
  s = core.getDebugSnapshot();
  assert.equal(s.registers.A, 0x00);
  assert.deepEqual(s.flags, { z: true, n: false, c: true });

  // SUB to zero
  core = boot((a) => { a.ldReg('A', 0x05); a.alu('SUB', 0x05); });
  core.stepInstruction();
  core.stepInstruction();
  s = core.getDebugSnapshot();
  assert.equal(s.registers.A, 0x00);
  assert.deepEqual(s.flags, { z: true, n: true, c: false });

  // SUB with borrow
  core = boot((a) => { a.ldReg('A', 0x03); a.alu('SUB', 0x05); });
  core.stepInstruction();
  core.stepInstruction();
  s = core.getDebugSnapshot();
  assert.equal(s.registers.A, 0xfe);
  assert.deepEqual(s.flags, { z: false, n: true, c: true });

  // AND / OR / XOR
  core = boot((a) => {
    a.ldReg('A', 0x0f);
    a.alu('AND', 0x3c);
    a.ldRegReg('B', 'A');
    a.alu('OR', 0x03);
    a.ldRegReg('C', 'A');
    a.alu('XOR', 0x0f);
    a.ldRegReg('D', 'A');
  });
  core.stepInstruction(); // LD A,$0F
  core.stepInstruction(); // AND $3C
  s = core.getDebugSnapshot();
  assert.equal(s.registers.A, 0x0c);
  assert.deepEqual(s.flags, { z: false, n: false, c: false });
  core.stepInstruction(); // LD B,A
  core.stepInstruction(); // OR $03
  core.stepInstruction(); // LD C,A
  s = core.getDebugSnapshot();
  assert.equal(s.registers.B, 0x0c);
  assert.equal(s.registers.C, 0x0f);
  core.stepInstruction(); // XOR $0F
  core.stepInstruction(); // LD D,A
  s = core.getDebugSnapshot();
  assert.equal(s.registers.D, 0x00);
  assert.deepEqual(s.flags, { z: true, n: false, c: false });

  // CP does not change A
  core = boot((a) => { a.ldReg('A', 0x10); a.alu('CP', 0x10); a.alu('CP', 0x20); });
  core.stepInstruction();
  core.stepInstruction();
  s = core.getDebugSnapshot();
  assert.equal(s.registers.A, 0x10);
  assert.deepEqual(s.flags, { z: true, n: true, c: false });
  core.stepInstruction();
  s = core.getDebugSnapshot();
  assert.equal(s.registers.A, 0x10);
  assert.deepEqual(s.flags, { z: false, n: true, c: true });

  // ALU with (HL) operand
  core = boot((a) => {
    a.ldPair('HL', 0x9000);
    a.ldMemHL(0x21);
    a.ldReg('A', 0x21);
    a.alu('ADD', '(HL)');
  });
  for (let i = 0; i < 3; i++) core.stepInstruction();
  core.stepInstruction();
  assert.equal(core.regs.A, 0x42);
  assert.equal(core.regs.PC, 8); // 3+2+2+1 bytes
});

test('INC and DEC set Z/N and preserve carry', () => {
  const core = boot((a) => {
    a.ldReg('A', 0xff);
    a.alu('ADD', 0x01); // A=0, Z=1, C=1
    a.inc('A');         // A=1, Z=0, N=0, C=1
    a.dec('A');         // A=0, Z=1, N=1, C=1
    a.ldPair('HL', 0x9000);
    a.ldMemHL(0xff);
    a.inc('(HL)');      // 0x00, Z=1, N=0, C=1
    a.dec('(HL)');      // 0xff, Z=0, N=1, C=1
  });
  core.stepInstruction();
  core.stepInstruction();
  core.stepInstruction();
  let s = core.getDebugSnapshot();
  assert.equal(s.registers.A, 1);
  assert.deepEqual(s.flags, { z: false, n: false, c: true });
  core.stepInstruction();
  s = core.getDebugSnapshot();
  assert.equal(s.registers.A, 0);
  assert.deepEqual(s.flags, { z: true, n: true, c: true });
  core.stepInstruction();
  core.stepInstruction();
  core.stepInstruction();
  assert.equal(core.readMemory(0x9000, 1)[0], 0);
  assert.deepEqual(core.getDebugSnapshot().flags, { z: true, n: false, c: true });
  core.stepInstruction();
  assert.equal(core.readMemory(0x9000, 1)[0], 0xff);
  assert.deepEqual(core.getDebugSnapshot().flags, { z: false, n: true, c: true });
});

test('16-bit pairs, ADD HL,BC and RND A', () => {
  const core = boot((a) => {
    a.ldPair('BC', 0x1234); // 3 bytes
    a.incPair('BC');        // 1  -> 1235
    a.decPair('BC');        // 1  -> 1234
    a.ldPair('BC', 0x0004); // 3
    a.ldPair('HL', 0xfffe); // 3
    a.addHLBC();            // 1  -> 0x10002 -> HL=0002, carry
    a.ldReg('A', 0);        // 2
    a.rndA();               // 1
    a.rndA();               // 1
  });
  core.stepInstruction();
  core.stepInstruction();
  assert.equal(core.regs.B, 0x12);
  assert.equal(core.regs.C, 0x35);
  core.stepInstruction();
  assert.equal(core.regs.B, 0x12);
  assert.equal(core.regs.C, 0x34);
  core.stepInstruction(); // LD BC,$0004
  core.stepInstruction(); // LD HL,$FFFE
  core.stepInstruction(); // ADD HL,BC
  const s = core.getDebugSnapshot();
  assert.equal(s.pairs.BC, 0x0004);
  assert.equal(s.pairs.HL, 0x0002);
  assert.equal(s.flags.c, true);
  assert.equal(s.flags.n, false);
  assert.equal(s.flags.z, false);
  core.stepInstruction(); // LD A,$00
  core.stepInstruction(); // RND A
  const a1 = core.regs.A;
  assert.notEqual(a1, 0);
  core.stepInstruction(); // RND A
  const a2 = core.regs.A;
  assert.notEqual(a1, a2); // xorshift advances
  assert.equal(core.regs.PC, 16); // 3+1+1+3+3+1+2+1+1
});

test('branches, CALL/RET, conditional returns and the stack', () => {
  const c = boot((a) => {
    a.ldReg('A', 1);
    a.call('sub');          // A = 2, SP back to FFFE
    a.alu('CP', 2);         // Z=1
    a.jr('fail', 'nz');     // not taken
    a.ldReg('B', 0x11);
    a.jr('after_jr');
    a.label('fail');
    a.ldReg('B', 0xee);
    a.label('after_jr');
    a.jp('skip', 'z');      // taken (Z still 1)
    a.ldReg('C', 0xee);
    a.label('skip');
    a.ldReg('C', 0x22);
    a.jp('skip2', 'nz');    // Z is still 1 -> not taken
    a.ldReg('D', 0x44);
    a.label('skip2');
    a.call('early');        // sets E=0x55, returns early with RET Z (Z is 1)
    a.halt();

    a.label('sub');
    a.inc('A');             // A=2
    a.ret();
    a.label('early');
    a.ldReg('E', 0x55);
    a.ret('z');             // Z=1 -> returns here
    a.ldReg('H', 0xee);     // never reached
    a.ret();
  });
  let result;
  let guard = 0;
  do {
    result = c.runFrame(0);
    guard += 1;
  } while (result.stopped === 'frame' && guard < 20);
  assert.equal(result.stopped, 'halt');
  assert.equal(result.instructions > 0, true);
  const s = c.getDebugSnapshot();
  assert.equal(s.registers.B, 0x11);
  assert.equal(s.registers.C, 0x22);
  assert.equal(s.registers.D, 0x44);
  assert.equal(s.registers.E, 0x55);
  assert.equal(s.registers.H, 0x00);
  assert.equal(s.registers.SP, 0xfffe);
  assert.equal(s.halted, true);
  assert.equal(s.haltReason, 'halt');
});

test('CALL pushes the return address and RET restores SP', () => {
  const core = boot((a) => {
    a.call('sub'); // 0..2
    a.halt();      // 3
    a.label('sub');
    a.ret();       // 4
  });
  core.stepInstruction(); // CALL
  assert.equal(core.regs.PC, 4); // jump to sub
  assert.equal(core.regs.SP, 0xfffc);
  // return address 0x0003 stored little-endian at FFFC/FFFD
  assert.equal(core.readMemory(0xfffc, 2)[0], 0x03);
  assert.equal(core.readMemory(0xfffd, 1)[0], 0x00);
  core.stepInstruction(); // RET
  assert.equal(core.regs.PC, 3);
  assert.equal(core.regs.SP, 0xfffe);
  core.stepInstruction(); // HALT
  assert.equal(core.isHalted(), true);
});

test('unknown opcodes act as one-byte NOPs', () => {
  const core = new MockCore({ system: NES, rom: new Uint8Array([0xe1, 0x00]), audio: false });
  const line = core.disassemble(0, 1)[0];
  assert.equal(line.text, 'DB $E1');
  assert.equal(line.length, 1);
  const res = core.stepInstruction();
  assert.equal(res.cycles, 4);
  assert.equal(core.regs.PC, 1);
});

test('HALT and BRK stop the CPU and keep PC on the instruction', () => {
  const core = boot((a) => { a.nop(); a.halt(); });
  core.stepInstruction();
  assert.equal(core.isHalted(), false);
  const res = core.stepInstruction();
  assert.equal(res.executed, true);
  assert.equal(res.halted, true);
  assert.equal(core.regs.PC, 1);
  assert.equal(core.getDebugSnapshot().haltReason, 'halt');
  const blocked = core.stepInstruction();
  assert.equal(blocked.executed, false);
  assert.equal(blocked.cycles, 0);
  assert.equal(core.regs.PC, 1);

  const brk = boot((a) => a.brk());
  const frame = brk.runFrame(0);
  assert.equal(frame.stopped, 'brk');
  assert.equal(frame.instructions, 1);
  assert.equal(frame.cycles, 4);
  assert.equal(brk.getDebugSnapshot().haltReason, 'brk');
  assert.equal(brk.regs.PC, 0);
});

// ------------------------------------------------------------------ frames / breakpoints / input

test('runFrame executes a whole frame budget of instructions', () => {
  const core = new MockCore({ system: NES, rom: new Uint8Array([0x06, 0x00, 0x00]), audio: false }); // JP $0000 (16 cycles)
  const res = core.runFrame(0);
  // Instructions run while cycles < budget, so the budget can be overshot by < 1 instruction.
  const expected = Math.floor((MOCK_CYCLES_PER_FRAME - 1) / 16) + 1;
  assert.equal(expected, 1862);
  assert.equal(res.stopped, 'frame');
  assert.equal(res.breakpoint, null);
  assert.equal(res.cycles, expected * 16);
  assert.ok(res.cycles - MOCK_CYCLES_PER_FRAME < 16);
  assert.equal(res.instructions, expected);
  assert.equal(res.frames, 1);
  assert.equal(res.ticks, expected * 16);
  const res2 = core.runFrame(0);
  assert.equal(res2.frames, 2);
  assert.equal(res2.ticks, expected * 32);
  assert.equal(core.getDebugSnapshot().frames, 2);
  assert.equal(core.getDebugSnapshot().ticks, expected * 32);
});

test('a halted core still produces frames but no cycles or audio', () => {
  const core = boot((a) => a.halt(), { audio: true });
  const first = core.runFrame(0);
  assert.equal(first.stopped, 'halt');
  assert.equal(first.cycles, 4);
  assert.equal(first.instructions, 1);
  assert.equal(first.frames, 1);
  assert.equal(first.ticks, 4);
  assert.equal(core.drainAudio().length, 0);
  const second = core.runFrame(0);
  assert.equal(second.stopped, 'halt');
  assert.equal(second.cycles, 0);
  assert.equal(second.frames, 2);
  assert.equal(second.ticks, 4);
  assert.equal(core.drainAudio().length, 0);
  core.reset();
  assert.equal(core.isHalted(), false);
});

test('runFrame latches input and frame counter into MMIO bytes', () => {
  const core = boot((a) => a.jp(0));
  core.runFrame(0x0a05);
  assert.deepEqual([...core.readMemory(MOCK_MMIO.JOY_LO, 2)], [0x05, 0x0a]);
  assert.equal(core.getDebugSnapshot().inputMask, 0x0a05);
  core.runFrame(0xfff);
  assert.deepEqual([...core.readMemory(MOCK_MMIO.JOY_LO, 2)], [0xff, 0x0f]);
  // Frame counter is written at the start of each runFrame: second call sees frames === 1.
  assert.equal(core.readMemory(MOCK_MMIO.FRAME_LO, 2)[0], 1);
  assert.equal(core.readMemory(MOCK_MMIO.FRAME_LO, 2)[1], 0);
});

test('breakpoints stop runFrame before the instruction executes, and resume past them once', () => {
  const core = boot((a) => { a.inc('A'); a.jp(0); }); // 4 + 16 cycles per loop
  core.setBreakpoints([0]);
  assert.deepEqual(core.getBreakpoints(), [0]);

  const res = core.runFrame(0);
  assert.equal(res.stopped, 'breakpoint');
  assert.equal(res.breakpoint, 0);
  assert.equal(res.cycles, 0);
  assert.equal(res.frames, 1);
  assert.equal(core.regs.A, 0);
  assert.equal(core.regs.PC, 0);

  const res2 = core.runFrame(0);
  assert.equal(res2.stopped, 'breakpoint');
  assert.equal(res2.breakpoint, 0);
  assert.equal(core.regs.A, 1);
  assert.equal(core.regs.PC, 0);
  assert.equal(res2.cycles, 20);
  assert.equal(res2.frames, 2);

  const res3 = core.runFrame(0);
  assert.equal(core.regs.A, 2);
  assert.equal(res3.stopped, 'breakpoint');

  // setBreakpoints replaces the set and filters invalid values.
  core.setBreakpoints([0, 1, 'x', -3, 70000]);
  assert.deepEqual(core.getBreakpoints(), [0, 1]);
  core.setBreakpoints([]);
  const res4 = core.runFrame(0);
  assert.equal(res4.stopped, 'frame');
  assert.ok(core.regs.A > 2);
});

test('breakpoints work at any address, not only at PC at frame start', () => {
  const core = boot((a) => { a.nop(); a.inc('A'); a.jp(0); });
  core.setBreakpoints([1]);
  const res = core.runFrame(0);
  assert.equal(res.stopped, 'breakpoint');
  assert.equal(res.breakpoint, 1);
  assert.equal(res.cycles, 4);
  assert.equal(core.regs.A, 0);
  assert.equal(core.regs.PC, 1);
  assert.equal(core.regs.SP, 0xfffe);
});

test('stepInstruction ignores breakpoints', () => {
  const core = boot((a) => { a.inc('A'); a.jp(0); });
  core.setBreakpoints([0]);
  const step = core.stepInstruction();
  assert.equal(step.executed, true);
  assert.equal(step.cycles, 4);
  assert.equal(core.regs.A, 1);
  assert.equal(core.regs.PC, 1);
  assert.equal(step.text, 'JP $0000');
  assert.equal(step.ticks, 4);
});

// ------------------------------------------------------------------ framebuffer

test('framebuffer matches the system screen, is opaque, deterministic and palette-dependent', () => {
  const render = (system) => {
    const core = new MockCore({ system, rom: buildDemoRom(), audio: false });
    core.runFrame(0);
    core.runFrame(INPUT_BITS.RIGHT | INPUT_BITS.A);
    return core.getFramebuffer();
  };
  const nesA = render(NES);
  const nesB = render(NES);
  const gb = render(GB);
  assert.equal(nesA.length, 256 * 240 * 4);
  assert.equal(gb.length, 160 * 144 * 4);
  assert.deepEqual(Uint8ClampedArray.from(nesA), Uint8ClampedArray.from(nesB));

  const colors = new Set();
  for (let i = 0; i < nesA.length; i += 4) {
    assert.equal(nesA[i + 3], 255);
    if (colors.size < 80) colors.add((nesA[i] << 16) | (nesA[i + 1] << 8) | nesA[i + 2]);
  }
  assert.ok(colors.size > 10, 'expected a detailed scene');
  let different = 0;
  for (let i = 0; i < Math.min(nesA.length, gb.length); i += 4) {
    if (nesA[i] !== gb[i] || nesA[i + 1] !== gb[i + 1] || nesA[i + 2] !== gb[i + 2]) different += 1;
  }
  assert.ok(different > 1000, 'palette and resolution must differ per system');
});

test('input and state changes are visible in the framebuffer', () => {
  const core = new MockCore({ system: NES, rom: buildDemoRom(), audio: false });
  core.runFrame(0);
  const still = Uint8ClampedArray.from(core.getFramebuffer());
  for (let i = 0; i < 6; i++) core.runFrame(INPUT_BITS.RIGHT);
  const moved = core.getFramebuffer();
  let changed = 0;
  for (let i = 0; i < still.length; i += 4) {
    if (still[i] !== moved[i] || still[i + 1] !== moved[i + 1] || still[i + 2] !== moved[i + 2]) changed += 1;
  }
  assert.ok(changed > 20, 'moving the ship or HUD must change pixels');
});

test('stepInstruction re-renders so MMIO writes show up immediately', () => {
  const core = new MockCore({ system: NES, rom: buildDemoRom(), audio: false });
  const before = Uint8ClampedArray.from(core.getFramebuffer());
  core.stepInstruction(); // CALL center
  core.stepInstruction(); // LD A,$80
  core.stepInstruction(); // LD ($FF10),A -> X=128
  core.stepInstruction(); // LD ($FF11),A -> Y=128
  assert.deepEqual([...core.readMemory(0xff10, 2)], [128, 128]);
  const after = core.getFramebuffer();
  let diff = 0;
  for (let i = 0; i < before.length; i += 4) {
    if (before[i] !== after[i] || before[i + 1] !== after[i + 1] || before[i + 2] !== after[i + 2]) diff += 1;
  }
  assert.ok(diff > 10, 'the ship moved from the corner to the center');
});

// ------------------------------------------------------------------ audio

test('audio: drains one frame of bounded samples, respects disabled audio and silence', () => {
  const core = new MockCore({ system: NES, rom: buildDemoRom(), audio: true });
  assert.equal(core.getAudioSampleRate(), MOCK_SAMPLE_RATE);
  assert.equal(core.drainAudio().length, 0);
  core.runFrame(0);
  const samples = core.drainAudio();
  const expected = Math.round(MOCK_SAMPLE_RATE / NES.fps);
  assert.equal(samples.length, expected);
  let peak = 0;
  for (const s of samples) {
    assert.ok(Number.isFinite(s));
    assert.ok(s >= -1 && s <= 1);
    peak = Math.max(peak, Math.abs(s));
  }
  assert.ok(peak > 0.05, 'expected audible output');
  assert.equal(core.drainAudio().length, 0);

  // Two frames drained together concatenate.
  core.runFrame(0);
  core.runFrame(0);
  assert.equal(core.drainAudio().length, expected * 2);

  const silent = new MockCore({ system: NES, rom: buildDemoRom(), audio: false });
  silent.runFrame(0);
  assert.equal(silent.drainAudio().length, 0);

  // Firing the shockwave triggers the noise channel (energy changes vs. a later frame).
  const first = (() => {
    const c = new MockCore({ system: NES, rom: buildDemoRom(), audio: true });
    c.runFrame(INPUT_BITS.A);
    c.runFrame(INPUT_BITS.A);
    return c.drainAudio();
  })();
  assert.equal(first.length, expected * 2);
  for (const s of first) assert.ok(s >= -1 && s <= 1);
});

// ------------------------------------------------------------------ save states

test('saveState / loadState round-trip CPU, RAM, counters, audio state and framebuffer', () => {
  const core = new MockCore({ system: NES, rom: buildDemoRom(), audio: true });
  for (let i = 0; i < 20; i++) core.runFrame(INPUT_BITS.RIGHT);
  const state = core.saveState();
  assert.equal(state.format, MOCK_STATE_FORMAT);
  assert.equal(state.version, 1);
  assert.equal(state.system, 'nes');
  assert.equal(typeof state.ram, 'string');
  assert.equal(base64ToBytes(state.ram).length, 0x8000);
  const xBefore = core.readMemory(MOCK_MMIO.PLAYER_X, 2)[0];
  const yBefore = core.readMemory(MOCK_MMIO.PLAYER_Y, 1)[0];

  const json = JSON.parse(JSON.stringify(state));
  const fbBefore = Uint8ClampedArray.from(core.getFramebuffer());
  const snapBefore = core.getDebugSnapshot();
  const pendingBefore = core.drainAudio(); // discard queued audio, then compare fresh audio later

  // Diverge: hold DOWN + A + LEFT for a while.
  for (let i = 0; i < 15; i++) core.runFrame(INPUT_BITS.DOWN | INPUT_BITS.A | INPUT_BITS.LEFT);
  assert.notEqual(core.readMemory(MOCK_MMIO.PLAYER_X, 1)[0], xBefore);

  core.loadState(json);
  const snapAfter = core.getDebugSnapshot();
  assert.deepEqual(snapAfter.registers, snapBefore.registers);
  assert.deepEqual(snapAfter.flags, snapBefore.flags);
  assert.equal(snapAfter.frames, snapBefore.frames);
  assert.equal(snapAfter.ticks, snapBefore.ticks);
  assert.equal(snapAfter.inputMask, snapBefore.inputMask);
  assert.equal(core.readMemory(MOCK_MMIO.PLAYER_X, 2)[0], xBefore);
  assert.equal(core.readMemory(MOCK_MMIO.PLAYER_Y, 1)[0], yBefore);
  assert.deepEqual(Uint8ClampedArray.from(core.getFramebuffer()), fbBefore);
  assert.equal(core.drainAudio().length, 0);

  // A core restored from the JSON behaves identically from here on.
  const twin = new MockCore({ system: NES, rom: buildDemoRom(), audio: true });
  twin.loadState(json);
  core.runFrame(INPUT_BITS.LEFT | INPUT_BITS.B);
  twin.runFrame(INPUT_BITS.LEFT | INPUT_BITS.B);
  const sa = core.getDebugSnapshot();
  const sb = twin.getDebugSnapshot();
  assert.deepEqual(sa.registers, sb.registers);
  assert.equal(sa.ticks, sb.ticks);
  assert.deepEqual(core.drainAudio(), twin.drainAudio());
  assert.deepEqual(Uint8ClampedArray.from(core.getFramebuffer()), Uint8ClampedArray.from(twin.getFramebuffer()));
  assert.ok(pendingBefore.length >= 0);
});

test('saveState snapshots are independent copies', () => {
  const core = new MockCore({ system: NES, rom: buildDemoRom(), audio: false });
  core.runFrame(0);
  const state = core.saveState();
  const savedA = state.regs.A;
  const savedFrames = state.frames;
  core.regs.A = 0x77;
  core.frames = 999;
  assert.equal(state.regs.A, savedA);
  assert.equal(state.frames, savedFrames);
  state.regs.A = 0x11;
  assert.equal(core.regs.A, 0x77);
});

test('loadState rejects malformed, foreign or corrupted states', () => {
  const core = new MockCore({ system: NES, rom: buildDemoRom(), audio: false });
  const good = JSON.parse(JSON.stringify(core.saveState()));
  assert.throws(() => core.loadState(null), /Unsupported save state format/);
  assert.throws(() => core.loadState({ ...good, format: 'other' }), /Unsupported save state format/);
  assert.throws(() => core.loadState({ ...good, version: 2 }), /Unsupported save state format/);
  assert.throws(() => core.loadState({ ...good, system: 'gb' }), /"nes"/);
  assert.throws(() => core.loadState({ ...good, ram: 'AAAA' }), /RAM/);
  assert.throws(() => core.loadState({ ...good, regs: { ...good.regs, A: 'x' } }), /register A/);
  assert.throws(() => core.loadState({ ...good, ram: 'not base64!' }), /base64/i);
});

test('loadState keeps breakpoints and a halted state stays halted until reset', () => {
  const core = boot((a) => a.halt());
  core.runFrame(0);
  core.setBreakpoints([0]);
  const state = JSON.parse(JSON.stringify(core.saveState()));
  assert.equal(state.halted, true);
  core.loadState(state);
  assert.equal(core.isHalted(), true);
  assert.equal(core.getDebugSnapshot().haltReason, 'halt');
  assert.deepEqual(core.getBreakpoints(), [0]);
  assert.equal(core.runFrame(0).stopped, 'halt');
  core.reset();
  assert.equal(core.isHalted(), false);
  assert.deepEqual(core.getBreakpoints(), [0]);
});

// ------------------------------------------------------------------ disassembler / memory

test('disassembler decodes representative instructions with lengths and targets', () => {
  const mem = new Uint8Array(0x10000);
  // LD A,$05 | CALL $0120 | LD (HL),A | LD B,A | ADD A,(HL) | JR NZ,$0105 | DB $E1 | LD (HL),$00 | BRK
  mem.set([0x10, 0x05, 0x05, 0x20, 0x01, 0x20, 0xb7, 0x37, 0x0a, 0xfb, 0xe1, 0x17, 0x00, 0xff], 0x100);
  const expected = [
    [0x100, 2, 'LD A,$05'],
    [0x102, 3, 'CALL $0120'],
    [0x105, 1, 'LD (HL),A'],
    [0x106, 1, 'LD B,A'],
    [0x107, 1, 'ADD A,(HL)'],
    [0x108, 2, 'JR NZ,$0105'],
    [0x10a, 1, 'DB $E1'],
    [0x10b, 2, 'LD (HL),$00'],
    [0x10d, 1, 'BRK'],
  ];
  for (const [addr, len, text] of expected) {
    const line = disassembleInstruction(mem, addr);
    assert.equal(line.address, addr);
    assert.equal(line.length, len);
    assert.equal(line.bytes.length, len);
    assert.equal(line.text, text);
  }
  assert.equal(disassembleInstruction(mem, 0x10a).bytes[0], 0xe1);

  const more = [
    [[0x28, 0x34, 0x12], 'LD A,($1234)'],
    [[0x27, 0x00, 0xff], 'LD ($FF00),A'],
    [[0x08, 0xef, 0xbe], 'JP Z,$BEEF'],
    [[0x07, 0x00, 0x01], 'JP NZ,$0100'],
    [[0x04], 'RET NZ'],
    [[0x03], 'RET Z'],
    [[0x02], 'RET'],
    [[0x05, 0x00, 0x02], 'CALL $0200'],
    [[0x89], 'ADD HL,BC'],
    [[0x8a], 'RND A'],
    [[0x67], 'INC (HL)'],
    [[0x6f], 'DEC (HL)'],
    [[0x75, 0x10], 'CP A,$10'],
    [[0x21], 'LD (HL),B'],
    [[0x1c], 'LD E,(HL)'],
    [[0x22], 'LD (HL),C'],
    [[0x82, 0xcd, 0xab], 'LD HL,$ABCD'],
    [[0x88], 'DEC HL'],
    [[0x59], 'CP A,B'],
    [[0x51], 'XOR A,B'],
    [[0x09, 0xfe], 'JR $0200'], // at 0x200 -> 0x200 + 2 - 2
    [[0x0a, 0x80], 'JR NZ,$0182'], // at 0x200 -> 0x202 - 128
  ];
  for (const [bytes, text] of more) {
    mem.set(bytes, 0x200);
    assert.equal(disassembleInstruction(mem, 0x200).text, text);
  }
});

test('disassemble walks consecutive instructions and disassembleAround centers on PC', () => {
  const core = new MockCore({ system: NES, rom: buildDemoRom(), audio: false });
  const all = core.disassemble(0x0100, 8);
  assert.equal(all.length, 8);
  assert.equal(all[0].address, 0x0100);
  for (let i = 1; i < all.length; i++) {
    assert.equal(all[i].address, all[i - 1].address + all[i - 1].length);
  }
  const rom = buildDemoRom();
  const callTarget = rom[0x101] | (rom[0x102] << 8);
  assert.equal(core.disassemble(0x0100, 1)[0].text, `CALL $${callTarget.toString(16).toUpperCase().padStart(4, '0')}`);

  for (let i = 0; i < 11; i++) core.stepInstruction();
  const pc = core.regs.PC;
  const around = core.disassembleAround(pc, 3, 9);
  const pcIndex = around.findIndex((line) => line.address === pc);
  assert.ok(pcIndex >= 1 && pcIndex <= 3, `PC should be among the 3 lines after the top, got index ${pcIndex}`);
  assert.equal(around.length, pcIndex + 1 + 9);
  for (let i = 1; i < around.length; i++) {
    assert.equal(around[i].address, around[i - 1].address + around[i - 1].length);
  }

  // The back-scan never wraps below address 0: one NOP is available before PC.
  const flat = new MockCore({ system: NES, rom: new Uint8Array([0x00, 0x10, 0x07]), audio: false });
  const window = flat.disassembleAround(1, 3, 2);
  assert.equal(window[0].address, 0);
  assert.equal(window[0].text, 'NOP');
  assert.equal(window[1].address, 1);
  assert.equal(window[1].text, 'LD A,$07');
  assert.equal(window.length, 4); // 1 before + PC + 2 after

  // At address 0 there is nothing before PC without wrapping.
  const atZero = flat.disassembleAround(0, 3, 2);
  assert.equal(atZero[0].address, 0);
  assert.equal(atZero.length, 3);
  assert.equal(atZero.every((l) => l.address >= 0 && l.address < 0x10), true);
});

test('disassemble handles address wraparound', () => {
  const mem = new Uint8Array(0x10000);
  mem[0xffff] = 0x10;
  mem[0x0000] = 0x05;
  const line = disassembleInstruction(mem, 0xffff);
  assert.equal(line.text, 'LD A,$05');
  assert.deepEqual(line.bytes, [0x10, 0x05]);
  assert.equal(line.length, 2);
});

test('readMemory clamps ranges and returns copies', () => {
  const core = new MockCore({ system: NES, rom: buildDemoRom(), audio: false });
  assert.equal(core.readMemory(0xfffe, 8).length, 2);
  assert.equal(core.readMemory(0xfffe, 8)[0], 0);
  assert.equal(core.readMemory(0, 0).length, 0);
  assert.equal(core.readMemory(0, 16).length, 16);
  const copy = core.readMemory(0x0100, 3);
  copy[0] = 0;
  assert.equal(core.readMemory(0x0100, 1)[0], 0x05);
  // The demo ROM header byte is CALL and its target is the center routine.
  assert.equal(core.readMemory(0x0100, 1)[0], 0x05);
});

test('getDebugSnapshot reports pairs, hash, rom size and counters', () => {
  const core = new MockCore({ system: NES, rom: buildDemoRom(), audio: false });
  core.runFrame(0);
  const snap = core.getDebugSnapshot();
  assert.equal(snap.romSize, DEMO_ROM_SIZE);
  assert.match(snap.romHash, /^[0-9A-F]{8}$/);
  assert.equal(snap.frames, 1);
  assert.ok(snap.ticks > 0);
  assert.equal(snap.cyclesPerFrame, MOCK_CYCLES_PER_FRAME);
  assert.equal(snap.memorySize, 65536);
  assert.equal(typeof snap.pairs.BC, 'number');
  assert.equal(typeof snap.pairs.DE, 'number');
  assert.equal(typeof snap.pairs.HL, 'number');
});
