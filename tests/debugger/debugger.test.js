import test from 'node:test';
import assert from 'node:assert/strict';
import { Debugger, disassemble6502, instructionLength } from '../../debugger/index.js';
import { Nes, NesCartridge, parseInes } from '../../systems/nes/index.js';
import { assembleNesRom } from '../helpers/fixtures.js';

function makeSystem() {
  const { rom, symbols } = assembleNesRom(
    'reset:\n' +
      '  LDA #$42\n' +
      '  STA $10\n' +
      'loop:\n' +
      '  INC $11\n' +
      '  JMP loop\n',
  );
  const sys = new Nes(new NesCartridge(parseInes(rom)));
  return { sys, symbols };
}

test('disassemble6502 formats all addressing modes', () => {
  const bytes = [
    0xa9, 0x12, // LDA #$12
    0x85, 0x10, // STA $10
    0xbd, 0x34, 0x12, // LDA $1234,X
    0xb1, 0x20, // LDA ($20),Y
    0xa1, 0x30, // LDA ($30,X)
    0xd0, 0xfe, // BNE $8000 (from $800A: 800A+2-2)
    0x6c, 0x34, 0x12, // JMP ($1234)
    0x0a, // ASL A
    0x60, // RTS
    0x1a, // illegal -> NOP
  ];
  const read8 = (address) => bytes[address - 0x8000] ?? 0;
  const lines = [];
  let pc = 0x8000;
  while (pc < 0x8000 + bytes.length) {
    const ins = disassemble6502(read8, pc);
    lines.push(ins.text);
    assert.equal(ins.bytes.length, instructionLength(ins.opcode));
    assert.equal(ins.next, pc + ins.length);
    pc = ins.next;
  }
  assert.deepEqual(lines, [
    'LDA #$12',
    'STA $10',
    'LDA $1234,X',
    'LDA ($20),Y',
    'LDA ($30,X)',
    'BNE $800B',
    'JMP ($1234)',
    'ASL A',
    'RTS',
    'NOP',
  ]);
  const illegal = disassemble6502(read8, 0x8000 + bytes.length - 1);
  assert.equal(illegal.official, false);
  assert.equal(disassemble6502(read8, 0x8000).mode, 'imm');
  assert.equal(instructionLength(0xea), 1);
  assert.equal(instructionLength(0xad), 3);
});

test('Debugger exposes state, memory access and disassembly', () => {
  const { sys, symbols } = makeSystem();
  const dbg = new Debugger(sys);
  assert.equal(dbg.cpu, sys.cpu);
  assert.throws(() => new Debugger({}), TypeError);

  const state = dbg.state();
  assert.equal(state.pc, symbols.get('RESET'));
  assert.equal(state.a, 0);
  assert.equal(state.sp, 0xfd);
  assert.equal(state.p & 0x24, 0x24);
  assert.equal(state.scanline, 0);
  assert.equal(state.frame, 0);
  assert.equal(state.cycles, 7);

  const listing = dbg.disassemble(dbg.cpu.pc, 3);
  assert.deepEqual(listing.map((ins) => ins.text), ['LDA #$42', 'STA $10', 'INC $11']);
  assert.equal(listing[0].next, symbols.get('RESET') + 2);

  dbg.write8(0x0010, 0xaa);
  assert.equal(dbg.read8(0x0010), 0xaa);
  assert.equal(dbg.read8(0x0810), 0xaa, 'reads go through the system bus');

  // Step one instruction: LDA #$42.
  assert.equal(dbg.step(), 2);
  assert.equal(dbg.state().a, 0x42);
  assert.equal(dbg.state().pc, symbols.get('RESET') + 2);
});

test('Debugger breakpoints stop execution at the right instruction', () => {
  const { sys, symbols } = makeSystem();
  const dbg = new Debugger(sys);
  const loop = symbols.get('LOOP');
  dbg.setBreakpoint(loop);
  assert.equal(dbg.hasBreakpoint(loop), true);
  assert.equal(dbg.breakpoints.size, 1);

  const result = dbg.runUntilBreakpoint(100);
  assert.equal(result.hit, true);
  assert.equal(result.address, loop);
  assert.equal(result.executed, 2, 'LDA #$42 and STA $10 run before reaching the loop');
  assert.equal(sys.ram[0x10], 0x42);

  assert.equal(dbg.step(), 5, 'INC $11');
  assert.equal(sys.ram[0x11], 1);
  assert.equal(dbg.cpu.pc, loop + 2, 'points at JMP loop');

  // Breakpoint at the JMP target is hit again on the next loop iteration.
  const second = dbg.runUntilBreakpoint(100);
  assert.equal(second.hit, true);
  assert.equal(second.address, loop);
  assert.equal(second.executed, 1, 'JMP loop returns to the breakpoint');

  // Without breakpoints the run limit is reached.
  assert.equal(dbg.clearBreakpoint(loop), true);
  assert.equal(dbg.hasBreakpoint(loop), false);
  const limited = dbg.runUntilBreakpoint(5);
  assert.equal(limited.hit, false);
  assert.equal(limited.executed, 5);
  assert.equal(dbg.clearBreakpoint(loop), false);
});
