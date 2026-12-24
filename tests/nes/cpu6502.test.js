import test from 'node:test';
import assert from 'node:assert/strict';
import { Cpu6502, FLAG, OPCODES, OFFICIAL_OPCODE_COUNT } from '../../systems/nes/Cpu6502.js';
import { assembleAndLoad, createCpuFixture, stepN } from '../helpers/fixtures.js';

/** Assemble a snippet, apply a setup callback and execute exactly one instruction. */
function one(source, setup = null, options = {}) {
  const fixture = assembleAndLoad(`reset:\n  ${source}\n`, options);
  if (setup) setup(fixture);
  const cycles = fixture.cpu.step();
  return { ...fixture, cycles };
}

function stepOffsets(cpu, count) {
  return stepN(cpu, count);
}

test('opcode table contains all 151 official opcodes and no duplicates', () => {
  assert.equal(OFFICIAL_OPCODE_COUNT, 151);
  const official = OPCODES.filter((op) => op.official);
  assert.equal(new Set(official.map((op) => op.opcode)).size, 151);
  assert.equal(OPCODES.length, 256);
  const at = (opcode) => OPCODES[opcode];
  assert.deepEqual(
    { name: at(0xa9).name, mode: at(0xa9).mode, cycles: at(0xa9).cycles },
    { name: 'LDA', mode: 'imm', cycles: 2 },
  );
  assert.equal(at(0x8d).name, 'STA');
  assert.equal(at(0x8d).mode, 'abs');
  assert.equal(at(0x20).name, 'JSR');
  assert.equal(at(0x6c).mode, 'ind');
  assert.equal(at(0xea).name, 'NOP');
  // Illegal opcodes are treated as 2-cycle NOPs.
  assert.equal(at(0x1a).official, false);
  assert.equal(at(0x1a).name, 'NOP');
  assert.equal(at(0x1a).cycles, 2);
  assert.equal(typeof Cpu6502, 'function');
});

test('reset loads PC from $FFFC, zeroes debugger ticks and records the 7-cycle base', () => {
  const { cpu, symbols } = assembleAndLoad('reset:\n  NOP\n');
  assert.equal(cpu.pc, symbols.get('RESET'));
  assert.equal(cpu.sp, 0xfd);
  assert.equal(cpu.p, FLAG.I | FLAG.U);
  assert.equal(cpu.a, 0);
  assert.equal(cpu.x, 0);
  assert.equal(cpu.y, 0);
  assert.equal(cpu.cycles, 0, 'frontend tick counter restarts at zero');
  assert.equal(cpu.cycleBase, 7, '7-cycle reset is carried as the absolute base');
  assert.equal(cpu.absoluteCycles, 7);
  assert.equal(cpu.instructions, 0);
  // A second reset after running restarts the tick counter and keeps base 7.
  cpu.step();
  cpu.step();
  assert.ok(cpu.cycles > 0);
  cpu.reset();
  assert.equal(cpu.cycles, 0);
  assert.equal(cpu.cycleBase, 7);
  assert.equal(cpu.absoluteCycles, 7);
  assert.equal(cpu.instructions, 0);
});

test('BRK reports its address once and the CPU continues at the IRQ vector', () => {
  const { cpu, symbols } = assembleAndLoad(
    'reset:\n  LDA #$01\nbrkpoint:\n  BRK\n  NOP\n  LDA #$02\nhandler:\n  RTI\n',
    { irq: 'handler' },
  );
  const brkAt = symbols.get('BRKPOINT');
  cpu.step(); // LDA #$01
  assert.equal(cpu.brkHit, false);
  assert.equal(cpu.brkAddress, 0);
  assert.equal(cpu.step(), 7, 'BRK is a 7-cycle interrupt');
  assert.equal(cpu.brkHit, true);
  assert.equal(cpu.brkAddress, brkAt);
  assert.equal(cpu.pc, symbols.get('HANDLER'));
  assert.equal(cpu.halted, false);
  assert.equal(cpu.haltReason, null);
  assert.equal(cpu.getFlag(FLAG.I), true);
  cpu.step(); // RTI: brkHit clears and execution resumes after the padding byte
  assert.equal(cpu.brkHit, false);
  assert.equal(cpu.pc, brkAt + 2);
  cpu.step(); // LDA #$02
  assert.equal(cpu.a, 0x02);
  assert.equal(cpu.brkHit, false);
});

test('JAM opcodes halt the CPU until reset and survive save/load state', () => {
  const { cpu, ram, symbols } = assembleAndLoad('reset:\n  LDA #$01\n');
  const jamAt = symbols.get('RESET') + 2;
  ram[jamAt] = 0x02; // JAM
  assert.equal(OPCODES[0x02].name, 'JAM');
  assert.equal(OPCODES[0x02].official, false);
  cpu.step(); // LDA #$01
  assert.equal(cpu.step(), 2, 'JAM is a 2-cycle opcode that then freezes the CPU');
  assert.equal(cpu.halted, true);
  assert.equal(cpu.haltReason, 'halt');
  assert.equal(cpu.pc, jamAt, 'PC stays on the JAM opcode');
  assert.equal(cpu.instructions, 2);
  assert.equal(cpu.step(), 0, 'a halted CPU executes nothing');

  const saved = cpu.saveState();
  cpu.reset();
  assert.equal(cpu.halted, false);
  assert.equal(cpu.haltReason, null);
  assert.equal(cpu.cycles, 0);
  assert.equal(cpu.cycleBase, 7);
  cpu.loadState(saved);
  assert.equal(cpu.halted, true);
  assert.equal(cpu.haltReason, 'halt');
  assert.equal(cpu.step(), 0);
});

test('LDA immediate sets N/Z and takes 2 cycles', () => {
  const { cpu, ram } = assembleAndLoad('reset:\n  LDA #$80\n  STA $00\n  LDA #$00\n  STA $01\n');
  assert.equal(cpu.step(), 2);
  assert.equal(cpu.a, 0x80);
  assert.equal(cpu.p & FLAG.N, FLAG.N);
  assert.equal(cpu.p & FLAG.Z, 0);
  assert.equal(cpu.step(), 3);
  assert.equal(ram[0x00], 0x80);
  assert.equal(cpu.step(), 2);
  assert.equal(cpu.a, 0);
  assert.equal(cpu.p & FLAG.Z, FLAG.Z);
  assert.equal(cpu.p & FLAG.N, 0);
});

test('LDA zero-page,X wraps within zero page', () => {
  const { cpu, ram } = assembleAndLoad(
    'reset:\n  LDX #$02\n  LDA $10,X\n  LDX #$F0\n  LDA $20,X\n',
  );
  ram[0x12] = 0x11;
  ram[0x10] = 0x22;
  ram[0x120] = 0x99; // must not be read: $20 + $F0 wraps to $10
  assert.deepEqual(stepN(cpu, 4), [2, 4, 2, 4]);
  assert.equal(cpu.a, 0x22);
});

test('LDA absolute, absolute,X and absolute,Y with page-cross penalties', () => {
  const { cpu, ram } = assembleAndLoad(
    'reset:\n  LDX #$02\n  LDY #$03\n  LDA $1234\n  LDA $12FF,X\n  LDA $12F0,X\n  LDA $12FD,Y\n  LDA $12FB,Y\n',
  );
  ram[0x1234] = 0x01;
  ram[0x1301] = 0x02;
  ram[0x12f2] = 0x03;
  ram[0x1300] = 0x03;
  ram[0x12fe] = 0x04;
  const cycles = stepN(cpu, 7);
  assert.deepEqual(cycles, [2, 2, 4, 5, 4, 5, 4]);
  assert.equal(cpu.a, 0x04);
});

test('LDA (zp,X), (zp),Y with zero-page pointer wrap and page crossing', () => {
  const { cpu, ram } = assembleAndLoad(
    'reset:\n  LDX #$02\n  LDY #$01\n  LDA ($30,X)\n  LDA ($40),Y\n  LDA ($FE,X)\n  LDY #$00\n  LDA ($FF),Y\n',
  );
  ram[0x32] = 0x01;
  ram[0x33] = 0x13; // -> $1301
  ram[0x1301] = 0x55;
  ram[0x40] = 0xff;
  ram[0x41] = 0x13; // $13FF + Y=1 -> $1400 (page cross)
  ram[0x1400] = 0x66;
  ram[0x00] = 0x15; // low byte for the wrapped pointer at $FF/$00
  ram[0x01] = 0x14; // high byte for ($FE,X) with X=2 -> pointer $00/$01 = $1415
  ram[0x1415] = 0x88;
  ram[0xff] = 0x00; // ($FF),Y wraps to pointer $FF/$00 = $1500
  ram[0x1500] = 0x77;
  const cycles = stepN(cpu, 7);
  assert.deepEqual(cycles, [2, 2, 6, 6, 6, 2, 5]);
  assert.equal(cpu.a, 0x77);
});

test('STA/STX/STY store to memory in every addressing mode', () => {
  const { cpu, ram } = assembleAndLoad(
    'reset:\n' +
      '  LDX #$02\n' +
      '  LDY #$01\n' +
      '  LDA #$AB\n' +
      '  STA $50\n' +
      '  STA $0600\n' +
      '  STA $0700,X\n' +
      '  STA $0800,Y\n' +
      '  STA ($40),Y\n' +
      '  STA ($30,X)\n',
  );
  ram[0x40] = 0x00;
  ram[0x41] = 0x09; // -> $0900 + Y = $0901
  ram[0x32] = 0x01;
  ram[0x33] = 0x0b; // -> $0B01
  const cycles = stepN(cpu, 9);
  assert.deepEqual(cycles, [2, 2, 2, 3, 4, 5, 5, 6, 6]);
  assert.equal(ram[0x50], 0xab);
  assert.equal(ram[0x0600], 0xab);
  assert.equal(ram[0x0702], 0xab);
  assert.equal(ram[0x0801], 0xab);
  assert.equal(ram[0x0901], 0xab);
  assert.equal(ram[0x0b01], 0xab);

  const second = assembleAndLoad(
    'reset:\n' +
      '  LDX #$5A\n' +
      '  LDY #$02\n' +
      '  STX $10\n' +
      '  STX $1000\n' +
      '  STX $10,Y\n' +
      '  STY $20\n' +
      '  STY $10,X\n' +
      '  STY $2000\n',
  );
  const cycles2 = stepN(second.cpu, 8);
  assert.deepEqual(cycles2, [2, 2, 3, 4, 4, 3, 4, 4]);
  assert.equal(second.ram[0x10], 0x5a);
  assert.equal(second.ram[0x1000], 0x5a);
  assert.equal(second.ram[0x12], 0x5a);
  assert.equal(second.ram[0x20], 0x02);
  assert.equal(second.ram[0x6a], 0x02);
  assert.equal(second.ram[0x2000], 0x02);
});

test('LDX and LDY addressing modes', () => {
  const { cpu, ram } = assembleAndLoad(
    'reset:\n' +
      '  LDX $10\n' +
      '  LDX $10,Y\n' +
      '  LDX $1234\n' +
      '  LDX $12FF,Y\n' +
      '  LDY $20\n' +
      '  LDY $20,X\n' +
      '  LDY $1234\n' +
      '  LDY $12FF,X\n',
  );
  ram[0x10] = 0x11;
  ram[0x10 + 0x22] = 0x22;
  ram[0x1234] = 0x33;
  ram[0x1321] = 0x44; // $12FF + Y=0x22
  ram[0x20] = 0x55;
  ram[0x20 + 0x22] = 0x66;
  cpu.x = 0;
  cpu.y = 0x22;
  const c1 = cpu.step(); // LDX $10
  assert.equal(c1, 3);
  assert.equal(cpu.x, 0x11);
  const c2 = cpu.step(); // LDX $10,Y -> $32
  assert.equal(c2, 4);
  assert.equal(cpu.x, 0x22);
  const c3 = cpu.step(); // LDX $1234
  assert.equal(c3, 4);
  assert.equal(cpu.x, 0x33);
  const c4 = cpu.step(); // LDX $12FF,Y -> $1321, page cross
  assert.equal(c4, 5);
  assert.equal(cpu.x, 0x44);
  cpu.x = 0x22;
  const c5 = cpu.step(); // LDY $20
  assert.equal(c5, 3);
  assert.equal(cpu.y, 0x55);
  const c6 = cpu.step(); // LDY $20,X -> $42
  assert.equal(c6, 4);
  assert.equal(cpu.y, 0x66);
  const c7 = cpu.step(); // LDY $1234
  assert.equal(c7, 4);
  assert.equal(cpu.y, 0x33);
  const c8 = cpu.step(); // LDY $12FF,X -> $1321, page cross
  assert.equal(c8, 5);
  assert.equal(cpu.y, 0x44);
});

test('ADC binary mode sets carry, overflow, zero and negative flags', () => {
  let r = one('ADC #$50', ({ cpu }) => {
    cpu.a = 0x50;
  });
  assert.equal(r.cpu.a, 0xa0);
  assert.equal(r.cycles, 2);
  assert.ok(r.cpu.p & FLAG.N);
  assert.equal(r.cpu.p & FLAG.C, 0);
  assert.ok(r.cpu.p & FLAG.V, 'positive + positive -> negative overflows');

  r = one('ADC #$01', ({ cpu }) => {
    cpu.a = 0xff;
  });
  assert.equal(r.cpu.a, 0x00);
  assert.ok(r.cpu.p & FLAG.C);
  assert.ok(r.cpu.p & FLAG.Z);
  assert.equal(r.cpu.p & FLAG.V, 0);
  assert.equal(r.cpu.p & FLAG.N, 0);

  r = one('ADC #$00', ({ cpu }) => {
    cpu.a = 0x7f;
    cpu.p |= FLAG.C;
  });
  assert.equal(r.cpu.a, 0x80);
  assert.ok(r.cpu.p & FLAG.V);
  assert.ok(r.cpu.p & FLAG.N);
  assert.equal(r.cpu.p & FLAG.C, 0);

  r = one('ADC #$80', ({ cpu }) => {
    cpu.a = 0x80;
  });
  assert.equal(r.cpu.a, 0x00);
  assert.ok(r.cpu.p & FLAG.C);
  assert.ok(r.cpu.p & FLAG.V);
  assert.ok(r.cpu.p & FLAG.Z);

  // Decimal flag is ignored when decimalMode is false (NES 2A03).
  r = one('ADC #$01', ({ cpu }) => {
    cpu.a = 0x09;
    cpu.p |= FLAG.D;
  });
  assert.equal(r.cpu.a, 0x0a);
});

test('SBC binary mode computes borrow, carry and overflow', () => {
  let r = one('SBC #$30', ({ cpu }) => {
    cpu.a = 0x50;
    cpu.p |= FLAG.C;
  });
  assert.equal(r.cpu.a, 0x20);
  assert.ok(r.cpu.p & FLAG.C);
  assert.equal(r.cpu.p & FLAG.V, 0);
  assert.equal(r.cpu.p & FLAG.Z, 0);

  r = one('SBC #$60', ({ cpu }) => {
    cpu.a = 0x50;
    cpu.p |= FLAG.C;
  });
  assert.equal(r.cpu.a, 0xf0);
  assert.equal(r.cpu.p & FLAG.C, 0);
  assert.ok(r.cpu.p & FLAG.N);

  r = one('SBC #$30', ({ cpu }) => {
    cpu.a = 0x50; // carry clear = borrow
  });
  assert.equal(r.cpu.a, 0x1f);
  assert.ok(r.cpu.p & FLAG.C);

  r = one('SBC #$01', ({ cpu }) => {
    cpu.a = 0x80;
    cpu.p |= FLAG.C;
  });
  assert.equal(r.cpu.a, 0x7f);
  assert.ok(r.cpu.p & FLAG.V);
  assert.ok(r.cpu.p & FLAG.C);

  r = one('SBC #$01', ({ cpu }) => {
    cpu.a = 0x00;
    cpu.p |= FLAG.C;
  });
  assert.equal(r.cpu.a, 0xff);
  assert.equal(r.cpu.p & FLAG.C, 0);
  assert.ok(r.cpu.p & FLAG.N);
});

test('ADC/SBC support BCD when decimalMode is enabled', () => {
  const dec = { decimalMode: true };
  let r = one('ADC #$28', ({ cpu }) => {
    cpu.a = 0x19;
    cpu.p |= FLAG.C;
  }, dec);
  assert.equal(r.cpu.a, 0x48);
  assert.equal(r.cpu.p & FLAG.C, 0);
  assert.equal(r.cpu.p & FLAG.Z, 0);

  r = one('ADC #$46', ({ cpu }) => {
    cpu.a = 0x58;
  }, dec);
  assert.equal(r.cpu.a, 0x04);
  assert.ok(r.cpu.p & FLAG.C);

  r = one('ADC #$01', ({ cpu }) => {
    cpu.a = 0x99;
  }, dec);
  assert.equal(r.cpu.a, 0x00);
  assert.ok(r.cpu.p & FLAG.C);
  // On NMOS 6502 the Z flag reflects the binary sum (0x9A), not the BCD result.
  assert.equal(r.cpu.p & FLAG.Z, 0);

  r = one('SBC #$12', ({ cpu }) => {
    cpu.a = 0x46;
    cpu.p |= FLAG.C;
  }, dec);
  assert.equal(r.cpu.a, 0x34);
  assert.ok(r.cpu.p & FLAG.C);

  r = one('SBC #$13', ({ cpu }) => {
    cpu.a = 0x40;
    cpu.p |= FLAG.C;
  }, dec);
  assert.equal(r.cpu.a, 0x27);
  assert.ok(r.cpu.p & FLAG.C);

  r = one('SBC #$01', ({ cpu }) => {
    cpu.a = 0x00;
    cpu.p |= FLAG.C;
  }, dec);
  assert.equal(r.cpu.a, 0x99);
  assert.equal(r.cpu.p & FLAG.C, 0);

  r = one('SBC #$02', ({ cpu }) => {
    cpu.a = 0x32; // borrow in: 32 - 02 - 1 = 29 (BCD 0x29)
  }, dec);
  assert.equal(r.cpu.a, 0x29);
  assert.ok(r.cpu.p & FLAG.C);
});

test('AND, ORA, EOR logic operations and flags', () => {
  let r = one('AND #$0F', ({ cpu }) => {
    cpu.a = 0xf3;
  });
  assert.equal(r.cpu.a, 0x03);
  r = one('AND #$F0', ({ cpu }) => {
    cpu.a = 0x0f;
  });
  assert.equal(r.cpu.a, 0x00);
  assert.ok(r.cpu.p & FLAG.Z);

  r = one('ORA #$80', ({ cpu }) => {
    cpu.a = 0x01;
  });
  assert.equal(r.cpu.a, 0x81);
  assert.ok(r.cpu.p & FLAG.N);

  r = one('EOR #$FF', ({ cpu }) => {
    cpu.a = 0xaa;
  });
  assert.equal(r.cpu.a, 0x55);
});

test('BIT copies operand bits 6/7 into V/N and sets Z from A & operand', () => {
  let r = one('BIT $10', ({ cpu, ram }) => {
    cpu.a = 0x0f;
    ram[0x10] = 0xc0;
  });
  assert.equal(r.cycles, 3);
  assert.ok(r.cpu.p & FLAG.Z, 'A & operand == 0');
  assert.ok(r.cpu.p & FLAG.V);
  assert.ok(r.cpu.p & FLAG.N);

  r = one('BIT $1000', ({ cpu, ram }) => {
    cpu.a = 0x01;
    ram[0x1000] = 0x01;
  });
  assert.equal(r.cycles, 4);
  assert.equal(r.cpu.p & FLAG.Z, 0);
  assert.equal(r.cpu.p & FLAG.V, 0);
  assert.equal(r.cpu.p & FLAG.N, 0);
});

test('CMP, CPX and CPY set carry and zero for equal, greater and less', () => {
  let r = one('CMP #$10', ({ cpu }) => {
    cpu.a = 0x10;
  });
  assert.ok(r.cpu.p & FLAG.Z);
  assert.ok(r.cpu.p & FLAG.C);

  r = one('CMP #$10', ({ cpu }) => {
    cpu.a = 0x20;
  });
  assert.equal(r.cpu.p & FLAG.Z, 0);
  assert.ok(r.cpu.p & FLAG.C);

  r = one('CMP #$10', ({ cpu }) => {
    cpu.a = 0x05;
  });
  assert.equal(r.cpu.p & FLAG.C, 0);
  assert.ok(r.cpu.p & FLAG.N, '0x05 - 0x10 = 0xF5');

  r = one('CPX #$20', ({ cpu }) => {
    cpu.x = 0x20;
  });
  assert.ok(r.cpu.p & FLAG.Z);
  assert.ok(r.cpu.p & FLAG.C);

  r = one('CPY #$20', ({ cpu }) => {
    cpu.y = 0x1f;
  });
  assert.equal(r.cpu.p & FLAG.C, 0);
  assert.equal(r.cpu.p & FLAG.Z, 0);
});

test('shifts and rotates on the accumulator', () => {
  let r = one('ASL A', ({ cpu }) => {
    cpu.a = 0x81;
  });
  assert.equal(r.cycles, 2);
  assert.equal(r.cpu.a, 0x02);
  assert.ok(r.cpu.p & FLAG.C);

  r = one('ASL A', ({ cpu }) => {
    cpu.a = 0x80;
  });
  assert.equal(r.cpu.a, 0x00);
  assert.ok(r.cpu.p & FLAG.C);
  assert.ok(r.cpu.p & FLAG.Z);

  r = one('LSR A', ({ cpu }) => {
    cpu.a = 0x01;
  });
  assert.equal(r.cpu.a, 0x00);
  assert.ok(r.cpu.p & FLAG.C);
  assert.ok(r.cpu.p & FLAG.Z);

  r = one('LSR A', ({ cpu }) => {
    cpu.a = 0x81;
  });
  assert.equal(r.cpu.a, 0x40);
  assert.ok(r.cpu.p & FLAG.C);

  r = one('ROL A', ({ cpu }) => {
    cpu.a = 0x80;
  });
  assert.equal(r.cpu.a, 0x00);
  assert.ok(r.cpu.p & FLAG.C);
  assert.ok(r.cpu.p & FLAG.Z);

  r = one('ROL A', ({ cpu }) => {
    cpu.a = 0x01;
    cpu.p |= FLAG.C;
  });
  assert.equal(r.cpu.a, 0x03);
  assert.equal(r.cpu.p & FLAG.C, 0);

  r = one('ROR A', ({ cpu }) => {
    cpu.a = 0x01;
  });
  assert.equal(r.cpu.a, 0x00);
  assert.ok(r.cpu.p & FLAG.C);
  assert.ok(r.cpu.p & FLAG.Z);

  r = one('ROR A', ({ cpu }) => {
    cpu.a = 0x02;
    cpu.p |= FLAG.C;
  });
  assert.equal(r.cpu.a, 0x81);
  assert.equal(r.cpu.p & FLAG.C, 0);
  assert.ok(r.cpu.p & FLAG.N);
});

test('memory read-modify-write instructions and cycle counts', () => {
  let r = one('ASL $10', ({ ram }) => {
    ram[0x10] = 0x40;
  });
  assert.equal(r.cycles, 5);
  assert.equal(r.ram[0x10], 0x80);

  r = one('INC $10', ({ ram }) => {
    ram[0x10] = 0xff;
  });
  assert.equal(r.cycles, 5);
  assert.equal(r.ram[0x10], 0x00);
  assert.ok(r.cpu.p & FLAG.Z);

  r = one('DEC $10', ({ ram }) => {
    ram[0x10] = 0x00;
  });
  assert.equal(r.cycles, 5);
  assert.equal(r.ram[0x10], 0xff);
  assert.ok(r.cpu.p & FLAG.N);

  r = one('INC $10,X', ({ cpu, ram }) => {
    cpu.x = 0x05;
    ram[0x15] = 0x10;
  });
  assert.equal(r.cycles, 6);
  assert.equal(r.ram[0x15], 0x11);

  r = one('ASL $1000,X', ({ cpu, ram }) => {
    cpu.x = 0x02;
    ram[0x1002] = 0x81;
  });
  assert.equal(r.cycles, 7);
  assert.equal(r.ram[0x1002], 0x02);
  assert.ok(r.cpu.p & FLAG.C);

  r = one('ROR $1000', ({ ram }) => {
    ram[0x1000] = 0x03;
    ram[0x01] = 0x00;
  });
  assert.equal(r.cycles, 6);
  assert.equal(r.ram[0x1000], 0x01);

  r = one('DEC $1000,X', ({ cpu, ram }) => {
    cpu.x = 0x01;
    ram[0x1001] = 0x00;
  });
  assert.equal(r.cycles, 7);
  assert.equal(r.ram[0x1001], 0xff);

  r = one('ROL $10,X', ({ cpu, ram }) => {
    cpu.x = 0x01;
    cpu.p |= FLAG.C;
    ram[0x11] = 0x40;
  });
  assert.equal(r.cycles, 6);
  assert.equal(r.ram[0x11], 0x81);

  r = one('LSR $1000', ({ ram }) => {
    ram[0x1000] = 0x02;
  });
  assert.equal(r.cycles, 6);
  assert.equal(r.ram[0x1000], 0x01);
});

test('transfers, increments and decrements', () => {
  let r = one('TAX', ({ cpu }) => {
    cpu.a = 0x80;
  });
  assert.equal(r.cpu.x, 0x80);
  assert.ok(r.cpu.p & FLAG.N);

  r = one('TXA', ({ cpu }) => {
    cpu.x = 0x00;
    cpu.a = 0x55;
  });
  assert.equal(r.cpu.a, 0x00);
  assert.ok(r.cpu.p & FLAG.Z);

  r = one('TAY', ({ cpu }) => {
    cpu.a = 0x7f;
  });
  assert.equal(r.cpu.y, 0x7f);

  r = one('TYA', ({ cpu }) => {
    cpu.y = 0xfe;
  });
  assert.equal(r.cpu.a, 0xfe);
  assert.ok(r.cpu.p & FLAG.N);

  r = one('TSX', ({ cpu }) => {
    cpu.sp = 0x80;
  });
  assert.equal(r.cpu.x, 0x80);
  assert.ok(r.cpu.p & FLAG.N);

  r = one('TXS', ({ cpu }) => {
    cpu.x = 0x02;
    cpu.p = FLAG.U;
  });
  assert.equal(r.cpu.sp, 0x02);
  assert.equal(r.cpu.p, FLAG.U, 'TXS does not change flags');

  r = one('INX', ({ cpu }) => {
    cpu.x = 0xff;
  });
  assert.equal(r.cpu.x, 0x00);
  assert.ok(r.cpu.p & FLAG.Z);

  r = one('DEX', ({ cpu }) => {
    cpu.x = 0x00;
  });
  assert.equal(r.cpu.x, 0xff);
  assert.ok(r.cpu.p & FLAG.N);

  r = one('INY', ({ cpu }) => {
    cpu.y = 0x01;
  });
  assert.equal(r.cpu.y, 0x02);

  r = one('DEY', ({ cpu }) => {
    cpu.y = 0x01;
  });
  assert.equal(r.cpu.y, 0x00);
  assert.ok(r.cpu.p & FLAG.Z);
});

test('flag instructions', () => {
  for (const [instr, mask, expected] of [
    ['CLC', FLAG.C, false],
    ['SEC', FLAG.C, true],
    ['CLI', FLAG.I, false],
    ['SEI', FLAG.I, true],
    ['CLV', FLAG.V, false],
    ['CLD', FLAG.D, false],
    ['SED', FLAG.D, true],
  ]) {
    const r = one(instr, ({ cpu }) => {
      cpu.p = (FLAG.U | (expected ? 0 : mask));
    });
    assert.equal(r.cycles, 2, instr);
    assert.equal((r.cpu.p & mask) !== 0, expected, instr);
  }
  const sev = one('SED');
  assert.ok(sev.cpu.p & FLAG.D);
  const clv = one('CLV', ({ cpu }) => {
    cpu.p |= FLAG.V;
  });
  assert.equal(clv.cpu.p & FLAG.V, 0);
});

test('stack operations: PHA, PHP, PLA, PLP and zero-page wrap', () => {
  const { cpu, ram, symbols } = assembleAndLoad(
    'reset:\n  LDA #$12\n  PHA\n  LDA #$34\n  PLA\n  SEC\n  PHP\n  CLC\n  PLP\n',
  );
  const cycles = stepN(cpu, 8);
  assert.deepEqual(cycles, [2, 3, 2, 4, 2, 3, 2, 4]);
  assert.equal(cpu.a, 0x12);
  assert.ok(cpu.p & FLAG.C, 'PLP restored carry');
  assert.equal(cpu.sp, 0xfd);
  // PHP pushes B (0x10) and U (0x20) set, with C set.
  assert.equal(ram[0x01fd], FLAG.B | FLAG.U | FLAG.I | FLAG.C);
  assert.equal(symbols.get('RESET'), 0x8000);

  // Stack pointer wrap: PHA from SP = 0x00 writes $0100, SP becomes 0xFF.
  const wrap = assembleAndLoad('reset:\n  PHA\n  PLA\n');
  wrap.cpu.sp = 0x00;
  wrap.cpu.a = 0x5a;
  assert.equal(wrap.cpu.step(), 3);
  assert.equal(wrap.ram[0x0100], 0x5a);
  assert.equal(wrap.cpu.sp, 0xff);
  wrap.cpu.a = 0;
  assert.equal(wrap.cpu.step(), 4);
  assert.equal(wrap.cpu.a, 0x5a);
  assert.equal(wrap.cpu.sp, 0x00);
});

test('PLP ignores the B flag and keeps U set', () => {
  const { cpu } = assembleAndLoad('reset:\n  LDA #$FF\n  PHA\n  PLP\n  LDA #$00\n  PHA\n  PLP\n');
  stepN(cpu, 6);
  assert.equal(cpu.p & FLAG.B, 0);
  assert.equal(cpu.p & FLAG.U, FLAG.U);
  assert.equal(cpu.p & (FLAG.C | FLAG.Z | FLAG.I | FLAG.D | FLAG.V | FLAG.N), 0);
});

test('branches: taken/not taken, backward loop and cycle penalties', () => {
  const { cpu, ram } = assembleAndLoad(
    'reset:\n' +
      '  LDX #$00\n' +
      '  LDA #$00\n' +
      'loop:\n' +
      '  CLC\n' +
      '  ADC #$01\n' +
      '  INX\n' +
      '  CPX #$03\n' +
      '  BNE loop\n' +
      '  STA $00\n' +
      '  LDA #$00\n' +
      '  BEQ taken\n' +
      '  LDA #$EE\n' +
      '  STA $01\n' +
      'taken:\n' +
      '  LDA #$7F\n' +
      '  BVS overflow\n' +
      '  LDA #$55\n' +
      '  BNE done\n' +
      '  LDA #$EE\n' +
      'overflow:\n' +
      '  LDA #$EE\n' +
      'done:\n' +
      '  STA $02\n' +
      '  NOP\n',
  );
  // 2 setup + 3 loop iterations (5 instructions each) + 8 more instructions.
  stepN(cpu, 26);
  assert.equal(cpu.x, 3);
  assert.equal(cpu.a, 0x55);
  assert.equal(ram[0x00], 0x03);
  assert.equal(ram[0x01], 0); // skipped LDA #$EE/STA $01
  assert.equal(ram[0x02], 0x55);

  // Precise branch cycle counts: not taken = 2, taken same page = 3, taken page cross = 4.
  const page = assembleAndLoad(
    'reset:\n' +
      '  LDA #$00\n' +
      '  BEQ forward\n' +
      '  NOP\n' +
      'forward:\n' +
      '  BNE forward\n' +
      '  LDA #$01\n' +
      '  BNE forward\n' +
      '  NOP\n',
  );
  const cycles = stepN(page.cpu, 5);
  assert.deepEqual(cycles, [2, 3, 2, 2, 3]);

  // Place the branch so that its target is on the next page.
  const crossProgram = assembleAndLoad(
    'reset:\n' + // $80F8
      '  LDA #$00\n' + // $80F8-$80F9
      '  BEQ target\n' + // $80FA-$80FB, next PC = $80FC
      '  NOP\n' + // $80FC
      '  NOP\n' + // $80FD
      '  NOP\n' + // $80FE
      '  NOP\n' + // $80FF
      'target:\n' + // $8100
      '  NOP\n',
    { origin: 0x80f8 },
  );
  assert.equal(crossProgram.symbols.get('TARGET'), 0x8100);
  assert.deepEqual(stepN(crossProgram.cpu, 2), [2, 4]);
});

test('JMP absolute and indirect, including the 6502 page-wrap bug', () => {
  let r = assembleAndLoad(
    'reset:\n  JMP target\n  LDA #$EE\n  STA $00\ntarget:\n  LDA #$05\n  STA $00\n',
  );
  assert.equal(r.cpu.step(), 3);
  assert.equal(r.cpu.pc, r.symbols.get('TARGET'));
  stepN(r.cpu, 2);
  assert.equal(r.ram[0x00], 0x05);

  const indirect = assembleAndLoad(
    'reset:\n  JMP ($0200)\n  LDA #$EE\n  STA $00\ntarget:\n  LDA #$07\n  STA $00\n',
  );
  const target = indirect.symbols.get('TARGET');
  indirect.ram[0x0200] = target & 0xff;
  indirect.ram[0x0201] = target >> 8;
  assert.equal(indirect.cpu.step(), 5);
  assert.equal(indirect.cpu.pc, target);
  stepN(indirect.cpu, 2);
  assert.equal(indirect.ram[0x00], 0x07);

  const bug = assembleAndLoad(
    'reset:\n  JMP ($02FF)\n  LDA #$EE\n  STA $00\ntarget:\n  LDA #$09\n  STA $00\n',
  );
  const bugTarget = bug.symbols.get('TARGET');
  bug.ram[0x02ff] = bugTarget & 0xff;
  bug.ram[0x0200] = bugTarget >> 8; // high byte fetched from $0200, not $0300
  bug.ram[0x0300] = 0x00;
  assert.equal(bug.cpu.step(), 5);
  assert.equal(bug.cpu.pc, bugTarget, 'indirect JMP wraps inside the page');
  stepN(bug.cpu, 2);
  assert.equal(bug.ram[0x00], 0x09);
});

test('JSR pushes return address - 1 and RTS returns; nested calls', () => {
  const { cpu, ram, symbols } = assembleAndLoad(
    'reset:\n' +
      '  JSR sub1\n' +
      '  LDA #$01\n' +
      '  STA $00\n' +
      '  NOP\n' +
      'sub1:\n' +
      '  JSR sub2\n' +
      '  LDA #$02\n' +
      '  STA $01\n' +
      '  RTS\n' +
      'sub2:\n' +
      '  LDA #$03\n' +
      '  STA $02\n' +
      '  RTS\n',
  );
  const reset = symbols.get('RESET');
  assert.equal(cpu.step(), 6);
  assert.equal(cpu.pc, symbols.get('SUB1'));
  assert.equal(cpu.sp, 0xfb);
  const pushed = ram[0x01fc] | (ram[0x01fd] << 8);
  assert.equal(pushed, reset + 2, 'JSR pushes address of last byte of JSR');
  assert.equal(ram[0x01fd], ((reset + 2) >> 8) & 0xff);
  assert.equal(ram[0x01fc], (reset + 2) & 0xff);

  assert.equal(cpu.step(), 6);
  assert.equal(cpu.pc, symbols.get('SUB2'));
  assert.equal(cpu.sp, 0xf9);

  assert.deepEqual(stepN(cpu, 2), [2, 3]);
  assert.equal(ram[0x02], 0x03);
  assert.equal(cpu.step(), 6); // RTS from sub2
  assert.equal(cpu.pc, symbols.get('SUB1') + 3, 'returns to instruction after JSR');
  assert.deepEqual(stepN(cpu, 2), [2, 3]);
  assert.equal(ram[0x01], 0x02);
  assert.equal(cpu.step(), 6); // RTS from sub1
  assert.equal(cpu.pc, reset + 3);
  assert.equal(cpu.sp, 0xfd);
  assert.deepEqual(stepN(cpu, 2), [2, 3]);
  assert.equal(ram[0x00], 0x01);
});

test('BRK pushes PC+2 with B set, jumps through $FFFE and RTI returns', () => {
  const { cpu, ram, symbols } = assembleAndLoad(
    'reset:\n' +
      '  BRK\n' +
      '  .byte $EA\n' +
      'after:\n' +
      '  LDA #$EE\n' +
      '  STA $00\n' +
      'irq:\n' +
      '  LDA #$99\n' +
      '  STA $01\n' +
      '  RTI\n',
    { irq: 'IRQ' },
  );
  const reset = symbols.get('RESET');
  const after = symbols.get('AFTER');
  assert.equal(after, reset + 2);
  assert.equal(cpu.step(), 7);
  assert.equal(cpu.pc, symbols.get('IRQ'));
  assert.equal(cpu.sp, 0xfa);
  assert.equal(ram[0x01fb], 0x34, 'pushed status has B, U and I set');
  assert.equal(ram[0x01fc] | (ram[0x01fd] << 8), after);
  assert.ok(cpu.p & FLAG.I);
  assert.deepEqual(stepN(cpu, 2), [2, 3]);
  assert.equal(ram[0x01], 0x99);
  assert.equal(cpu.step(), 6, 'RTI');
  assert.equal(cpu.pc, after);
  assert.equal(cpu.p & FLAG.B, 0);
  stepN(cpu, 2);
  assert.equal(ram[0x00], 0xee);
});

test('IRQ is level triggered and masked by the I flag', () => {
  const irqProgram =
    'reset:\n' +
    '  CLI\n' +
    '  NOP\n' +
    '  NOP\n' +
    'irq:\n' +
    '  LDA #$11\n' +
    '  STA $10\n' +
    '  RTI\n';
  const { cpu, ram, symbols } = assembleAndLoad(irqProgram, { irq: 'IRQ' });
  const reset = symbols.get('RESET');
  cpu.setIrq(true);
  assert.equal(cpu.step(), 2, 'CLI still executes while I is set');
  assert.equal(cpu.pc, reset + 1);
  // CLI delays the IRQ poll by one instruction: the first NOP still runs.
  assert.equal(cpu.step(), 2, 'NOP after CLI executes before the pending IRQ');
  assert.equal(cpu.pc, reset + 2);
  const irqCycles = cpu.step();
  assert.equal(irqCycles, 7, 'IRQ sequence takes 7 cycles');
  assert.equal(cpu.pc, symbols.get('IRQ'));
  assert.equal(cpu.sp, 0xfa);
  const pushedStatus = ram[0x01fb];
  assert.equal(pushedStatus & FLAG.B, 0, 'IRQ clears B in pushed status');
  assert.equal(pushedStatus & FLAG.U, FLAG.U);
  assert.equal(ram[0x01fc] | (ram[0x01fd] << 8), reset + 2);
  assert.ok(cpu.p & FLAG.I);
  cpu.clearIrq();
  stepN(cpu, 2);
  assert.equal(ram[0x10], 0x11);
  assert.equal(cpu.step(), 6);
  assert.equal(cpu.pc, reset + 2);
  assert.equal(cpu.step(), 2, 'remaining NOP after RTI');
  assert.equal(cpu.pc, reset + 3);
  assert.equal(cpu.p & FLAG.I, 0, 'RTI restored I = 0');

  const masked = assembleAndLoad('reset:\n  NOP\n  NOP\n', { irq: 'RESET' });
  masked.cpu.setIrq(true);
  stepN(masked.cpu, 2);
  assert.equal(masked.cpu.pc, masked.symbols.get('RESET') + 2, 'IRQ ignored while I is set');
  assert.ok(masked.cpu.irqLine);
});

test('NMI is non-maskable, uses $FFFA and has priority over IRQ', () => {
  const nmiProgram =
    'reset:\n' +
    '  CLI\n' +
    '  NOP\n' +
    '  NOP\n' +
    'nmi:\n' +
    '  LDA #$22\n' +
    '  STA $11\n' +
    '  RTI\n' +
    'irq:\n' +
    '  LDA #$33\n' +
    '  STA $12\n' +
    '  RTI\n';
  const { cpu, ram, symbols } = assembleAndLoad(nmiProgram, { nmi: 'NMI', irq: 'IRQ' });
  const reset = symbols.get('RESET');
  // NMI works even with I set (before CLI runs).
  cpu.nmi();
  assert.equal(cpu.step(), 7);
  assert.equal(cpu.pc, symbols.get('NMI'));
  const pushed = ram[0x01fb];
  assert.equal(pushed & FLAG.B, 0);
  assert.ok(pushed & FLAG.I);
  assert.equal(ram[0x01fc] | (ram[0x01fd] << 8), reset);
  stepN(cpu, 2);
  assert.equal(ram[0x11], 0x22);
  assert.equal(cpu.step(), 6);
  assert.equal(cpu.pc, reset);
  assert.ok(cpu.p & FLAG.I, 'I flag still set after RTI');

  // Priority: both NMI and IRQ pending -> NMI wins.
  const both = assembleAndLoad(nmiProgram, { nmi: 'NMI', irq: 'IRQ' });
  both.cpu.p &= ~FLAG.I;
  both.cpu.setIrq(true);
  both.cpu.nmi();
  assert.equal(both.cpu.step(), 7);
  assert.equal(both.cpu.pc, both.symbols.get('NMI'));
});

test('unofficial opcodes behave as 2-cycle NOPs', () => {
  const { cpu, ram, symbols } = assembleAndLoad('reset:\n  .byte $1A\n  LDA #$05\n  STA $00\n');
  const reset = symbols.get('RESET');
  assert.equal(cpu.step(), 2);
  assert.equal(cpu.pc, reset + 1);
  stepN(cpu, 2);
  assert.equal(ram[0x00], 0x05);
});

test('instruction cycle counts match the 6502 reference for common ops', () => {
  const checks = [
    ['LDA #$01', 2],
    ['LDA $10', 3, ({ ram }) => (ram[0x10] = 1)],
    ['LDA $10,X', 4, ({ cpu, ram }) => { cpu.x = 1; ram[0x11] = 1; }],
    ['LDA $1000', 4, ({ ram }) => (ram[0x1000] = 1)],
    ['STA $1000,X', 5, ({ cpu }) => (cpu.x = 1)],
    ['STA ($10),Y', 6, ({ cpu, ram }) => { cpu.y = 1; ram[0x10] = 0; ram[0x11] = 0x10; }],
    ['ASL $10', 5],
    ['ASL $1000,X', 7, ({ cpu }) => (cpu.x = 1)],
    ['INC $10', 5],
    ['BIT $1000', 4],
    ['JMP $9000', 3],
    ['JMP ($0200)', 5],
    ['JSR $9000', 6],
    ['NOP', 2],
    ['PHA', 3],
    ['PLA', 4],
    ['SEC', 2],
  ];
  for (const [source, expected, setup] of checks) {
    const r = one(source, setup ?? null);
    assert.equal(r.cycles, expected, source);
  }
  const rti = assembleAndLoad('reset:\n  RTI\n');
  rti.ram[0x01fe] = 0x80; // status
  rti.ram[0x01ff] = 0x00; // PC low
  rti.ram[0x0100] = 0x90; // PC high
  assert.equal(rti.cpu.step(), 6);
  assert.equal(rti.cpu.pc, 0x9000);
});

test('CPU save state/load state reproduces execution deterministically', () => {
  const fixture = assembleAndLoad(
    'reset:\n' +
      '  LDX #$00\n' +
      'loop:\n' +
      '  INX\n' +
      '  TXA\n' +
      '  STA $00,X\n' +
      '  ADC $20\n' +
      '  JMP loop\n',
  );
  fixture.ram[0x20] = 0x03;
  stepN(fixture.cpu, 20);
  const snapshot = fixture.cpu.saveState();
  stepN(fixture.cpu, 30);
  const after = fixture.cpu.saveState();
  const ramAfter = Array.from(fixture.ram);
  fixture.cpu.loadState(snapshot);
  stepN(fixture.cpu, 30);
  assert.deepEqual(fixture.cpu.saveState(), after);
  assert.deepEqual(Array.from(fixture.ram), ramAfter);
  assert.equal(fixture.cpu.instructions, 50);

  // CpuBase helpers are available on the shared base class.
  assert.equal(Cpu6502.pageCrossed(0x12ff, 0x1301), true);
  assert.equal(Cpu6502.pageCrossed(0x1200, 0x12ff), false);
  assert.equal(Cpu6502.signExtend8(0xfe), -2);
  assert.equal(fixture.cpu.cycles, after.cycles);
  assert.equal(createCpuFixture().cpu.name, '6502');
});
