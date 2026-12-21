import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Cpu6502,
  FLAG,
  OFFICIAL_OPCODE_COUNT,
  OPCODES,
  UNOFFICIAL_OPCODE_COUNT,
  UNOFFICIAL_OPCODE_NAMES,
} from '../../systems/nes/Cpu6502.js';
import { disassemble6502 } from '../../debugger/disassemble6502.js';
import { assembleAndLoad } from '../helpers/fixtures.js';

/** Assemble a program made of raw opcode bytes and execute one instruction. */
function raw(bytes, setup = null) {
  const hex = bytes.map((value) => `$${value.toString(16).padStart(2, '0')}`).join(', ');
  const fixture = assembleAndLoad(`reset:\n  .byte ${hex}\n`);
  if (setup) setup(fixture);
  const startPc = fixture.cpu.pc;
  const cycles = fixture.cpu.step();
  return { ...fixture, cycles, startPc };
}

test('opcode table: 151 official + 105 unofficial opcodes, all 256 assigned', () => {
  assert.equal(OFFICIAL_OPCODE_COUNT, 151);
  assert.equal(UNOFFICIAL_OPCODE_COUNT, 105);
  assert.equal(new Set(OPCODES.map((op) => op.opcode)).size, 256);
  for (const name of ['LAX', 'SAX', 'SLO', 'RLA', 'SRE', 'RRA', 'DCP', 'ISC', 'ANC', 'ALR', 'ARR', 'SBX', 'LAS', 'JAM']) {
    assert.ok(UNOFFICIAL_OPCODE_NAMES.includes(name), `${name} is implemented`);
  }
  // Only the six implied unofficial NOPs plus the documented multi-byte NOPs
  // share the NOP mnemonic; everything else has a real instruction name.
  const impliedNops = OPCODES.filter((op) => !op.official && op.name === 'NOP' && op.mode === 'imp');
  assert.deepEqual(
    impliedNops.map((op) => op.opcode).sort((a, b) => a - b),
    [0x1a, 0x3a, 0x5a, 0x7a, 0xda, 0xfa],
  );
  assert.equal(OPCODES[0x2b].name, 'ANC');
});

test('LAX loads A and X, sets N/Z and supports page-cross penalties', () => {
  let r = raw([0xa7, 0x10], ({ ram }) => (ram[0x10] = 0x80));
  assert.equal(r.cycles, 3);
  assert.equal(r.cpu.a, 0x80);
  assert.equal(r.cpu.x, 0x80);
  assert.ok(r.cpu.p & FLAG.N);

  r = raw([0xb3, 0x20], ({ cpu, ram }) => {
    cpu.y = 0x02;
    ram[0x20] = 0xfe;
    ram[0x21] = 0x20; // $20FE + 2 = $2100 (page cross)
    ram[0x2100] = 0x42;
  });
  assert.equal(r.cycles, 6);
  assert.equal(r.cpu.a, 0x42);
  assert.equal(r.cpu.x, 0x42);

  r = raw([0xab, 0x7f]); // LAX #$7F (unstable on real chips, common approximation)
  assert.equal(r.cycles, 2);
  assert.equal(r.cpu.a, 0x7f);
  assert.equal(r.cpu.x, 0x7f);
});

test('SAX stores A & X', () => {
  const r = raw([0x87, 0x10], ({ cpu }) => {
    cpu.a = 0x3c;
    cpu.x = 0x0f;
  });
  assert.equal(r.cycles, 3);
  assert.equal(r.ram[0x10], 0x0c);
  assert.equal(r.cpu.p & FLAG.Z, 0, 'SAX does not change flags');

  const abs = raw([0x8f, 0x00, 0x03], ({ cpu }) => {
    cpu.a = 0xff;
    cpu.x = 0x55;
  });
  assert.equal(abs.cycles, 4);
  assert.equal(abs.ram[0x0300], 0x55);
});

test('SLO, RLA, SRE and RRA combine an RMW operation with a read operation', () => {
  let r = raw([0x07, 0x10], ({ cpu, ram }) => {
    ram[0x10] = 0x81;
    cpu.a = 0x01;
  });
  assert.equal(r.cycles, 5);
  assert.equal(r.ram[0x10], 0x02);
  assert.equal(r.cpu.a, 0x03);
  assert.ok(r.cpu.p & FLAG.C);

  r = raw([0x27, 0x10], ({ cpu, ram }) => {
    ram[0x10] = 0x80;
    cpu.a = 0x0f;
    cpu.p |= FLAG.C;
  });
  assert.equal(r.cycles, 5);
  assert.equal(r.ram[0x10], 0x01);
  assert.equal(r.cpu.a, 0x01);
  assert.ok(r.cpu.p & FLAG.C);

  r = raw([0x47, 0x10], ({ cpu, ram }) => {
    ram[0x10] = 0x03;
    cpu.a = 0xff;
  });
  assert.equal(r.cycles, 5);
  assert.equal(r.ram[0x10], 0x01);
  assert.equal(r.cpu.a, 0xfe);
  assert.ok(r.cpu.p & FLAG.C);

  r = raw([0x67, 0x10], ({ cpu, ram }) => {
    ram[0x10] = 0x02;
    cpu.a = 0x10;
  });
  assert.equal(r.cycles, 5);
  assert.equal(r.ram[0x10], 0x01);
  assert.equal(r.cpu.a, 0x11, 'ADC adds the rotated value with the carry from ROR');
  assert.equal(r.cpu.p & FLAG.C, 0);

  r = raw([0x67, 0x10], ({ cpu, ram }) => {
    ram[0x10] = 0x03;
    cpu.a = 0x00;
    cpu.p |= FLAG.C;
  });
  assert.equal(r.cpu.a, 0x82, 'ROR gives $81 and carry 1, then ADC 0 + $81 + 1');
  assert.equal(r.cpu.p & FLAG.C, 0);
});

test('DCP decrements memory and compares, ISC increments memory and subtracts', () => {
  let r = raw([0xc7, 0x10], ({ cpu, ram }) => {
    ram[0x10] = 0x10;
    cpu.a = 0x0f;
  });
  assert.equal(r.cycles, 5);
  assert.equal(r.ram[0x10], 0x0f);
  assert.ok(r.cpu.p & FLAG.Z);
  assert.ok(r.cpu.p & FLAG.C);

  r = raw([0xe7, 0x10], ({ cpu, ram }) => {
    ram[0x10] = 0x05;
    cpu.a = 0x10;
    cpu.p |= FLAG.C;
  });
  assert.equal(r.cycles, 5);
  assert.equal(r.ram[0x10], 0x06);
  assert.equal(r.cpu.a, 0x0a);
  assert.ok(r.cpu.p & FLAG.C);

  // Indexed/indirect variants use the same combined logic.
  const indx = raw([0xe3, 0x20], ({ cpu, ram }) => {
    cpu.x = 0x04;
    ram[0x24] = 0x00;
    ram[0x25] = 0x03;
    ram[0x0300] = 0x00;
    cpu.a = 0x05;
    cpu.p |= FLAG.C;
  });
  assert.equal(indx.cycles, 8);
  assert.equal(indx.ram[0x0300], 0x01);
  assert.equal(indx.cpu.a, 0x04);
});

test('ANC, ALR, ARR and SBX immediate opcodes', () => {
  let r = raw([0x0b, 0x80], ({ cpu }) => (cpu.a = 0xf0));
  assert.equal(r.cycles, 2);
  assert.equal(r.cpu.a, 0x80);
  assert.ok(r.cpu.p & FLAG.C);
  assert.ok(r.cpu.p & FLAG.N);

  r = raw([0x2b, 0x40], ({ cpu }) => (cpu.a = 0x40));
  assert.equal(r.cpu.a, 0x40);
  assert.equal(r.cpu.p & FLAG.C, 0, 'carry reflects bit 7 of the AND result');

  r = raw([0x4b, 0x03], ({ cpu }) => (cpu.a = 0x03));
  assert.equal(r.cpu.a, 0x01);
  assert.ok(r.cpu.p & FLAG.C);
  assert.equal(r.cpu.p & FLAG.Z, 0);

  r = raw([0x6b, 0xaa], ({ cpu }) => {
    cpu.a = 0x7f;
    cpu.p |= FLAG.C;
  });
  assert.equal(r.cpu.a, 0x95);
  assert.equal(r.cpu.p & FLAG.C, 0);
  assert.equal(r.cpu.p & FLAG.V, 0);

  r = raw([0xcb, 0x10], ({ cpu }) => {
    cpu.a = 0x70;
    cpu.x = 0x30;
  });
  assert.equal(r.cycles, 2);
  assert.equal(r.cpu.x, 0x20, 'X = (A & X) - operand');
  assert.ok(r.cpu.p & FLAG.C);
  assert.equal(r.cpu.a, 0x70, 'A is not changed');
});

test('LAS, ANE, SHA, SHX, SHY, TAS and SBC $EB', () => {
  let r = raw([0xbb, 0x00, 0x30], ({ cpu, ram }) => {
    cpu.y = 0x00;
    cpu.sp = 0xf5;
    ram[0x3000] = 0x0f;
  });
  assert.equal(r.cycles, 4);
  assert.equal(r.cpu.a, 0x05);
  assert.equal(r.cpu.x, 0x05);
  assert.equal(r.cpu.sp, 0x05);

  r = raw([0x8b, 0xff], ({ cpu }) => (cpu.x = 0xff));
  assert.equal(r.cpu.a, 0xee, 'ANE uses the common $EE magic constant');

  r = raw([0x9f, 0xf0, 0x02], ({ cpu }) => {
    cpu.a = 0x0f;
    cpu.x = 0x0f;
    cpu.y = 0x00;
  });
  assert.equal(r.cycles, 5);
  assert.equal(r.ram[0x02f0], 0x03, 'SHA value is ANDed with high byte + 1');

  r = raw([0x9e, 0xf0, 0x02], ({ cpu }) => {
    cpu.x = 0x0f;
    cpu.y = 0x00;
  });
  assert.equal(r.ram[0x02f0], 0x03, 'SHX');

  r = raw([0x9c, 0xf0, 0x02], ({ cpu }) => {
    cpu.y = 0x0f;
    cpu.x = 0x00;
  });
  assert.equal(r.ram[0x02f0], 0x03, 'SHY');

  r = raw([0x9b, 0xf0, 0x02], ({ cpu }) => {
    cpu.a = 0x0f;
    cpu.x = 0x0f;
    cpu.y = 0x00;
  });
  assert.equal(r.cpu.sp, 0x0f, 'TAS copies A & X into SP');
  assert.equal(r.ram[0x02f0], 0x03);

  r = raw([0xeb, 0x30], ({ cpu }) => {
    cpu.a = 0x50;
    cpu.p |= FLAG.C;
  });
  assert.equal(r.cycles, 2);
  assert.equal(r.cpu.a, 0x20);
});

test('unofficial NOPs have the right lengths and cycles', () => {
  const cases = [
    [[0x1a], 2],
    [[0x3a], 2],
    [[0x80, 0x12], 2],
    [[0x82, 0x12], 2],
    [[0x89, 0x12], 2],
    [[0xc2, 0x12], 2],
    [[0xe2, 0x12], 2],
    [[0x04, 0x10], 3],
    [[0x44, 0x10], 3],
    [[0x64, 0x10], 3],
    [[0x14, 0x10], 4],
    [[0x34, 0x10], 4],
    [[0x54, 0x10], 4],
    [[0x74, 0x10], 4],
    [[0xd4, 0x10], 4],
    [[0xf4, 0x10], 4],
    [[0x0c, 0x00, 0x03], 4],
    [[0x1c, 0x00, 0x03], 4],
    [[0x1c, 0xf0, 0x02], 5], // abs,X page cross
  ];
  for (const [bytes, expectedCycles] of cases) {
    const r = raw(bytes, ({ cpu }) => {
      cpu.a = 0x11;
      cpu.x = 0x10;
      cpu.p = FLAG.U;
    });
    assert.equal(r.cycles, expectedCycles, bytes.map((b) => b.toString(16)).join(' '));
    assert.equal(r.cpu.pc, r.startPc + bytes.length);
    assert.equal(r.cpu.a, 0x11);
    assert.equal(r.cpu.p, FLAG.U);
  }
});

test('JAM halts the CPU until reset and disassembly names illegal opcodes', () => {
  const r = raw([0x02]);
  assert.equal(r.cycles, 2);
  assert.equal(r.cpu.halted, true);
  assert.equal(r.cpu.step(), 0, 'a halted CPU executes nothing');
  const saved = r.cpu.saveState();
  assert.equal(saved.halted, true);
  r.cpu.reset();
  assert.equal(r.cpu.halted, false);
  assert.equal(r.cpu.pc, r.symbols.get('RESET'));

  const text = (bytes, pc = 0x8000) => {
    const memory = new Uint8Array(0x10000);
    memory.set(bytes, pc);
    return disassemble6502((address) => memory[address], pc);
  };
  const lax = text([0xa7, 0x10]);
  assert.equal(lax.text, 'LAX $10');
  assert.equal(lax.length, 2);
  assert.equal(text([0x1a]).text, 'NOP');
  assert.equal(text([0x0c, 0x00, 0x03]).text, 'NOP $0300');
  assert.equal(text([0x02]).text, 'JAM');
  assert.equal(typeof Cpu6502, 'function');
});
