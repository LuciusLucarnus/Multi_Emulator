import test from 'node:test';
import assert from 'node:assert/strict';
import { FLAG, OPCODES } from '../../systems/nes/Cpu6502.js';
import { createCpuFixture } from '../helpers/fixtures.js';

// Complete reference cycle table (NESdev 6502 instruction reference), row =
// high opcode nibble, column = low nibble. Entries are base cycles before
// page-cross/branch penalties; 151 official + 105 unofficial opcodes.
const BASE_CYCLES = [
  [7, 6, 2, 8, 3, 3, 5, 5, 3, 2, 2, 2, 4, 4, 6, 7],
  [2, 5, 2, 8, 4, 4, 6, 6, 2, 4, 2, 7, 4, 4, 7, 7],
  [6, 6, 2, 8, 3, 3, 5, 5, 4, 2, 2, 2, 4, 4, 6, 7],
  [2, 5, 2, 8, 4, 4, 6, 6, 2, 4, 2, 7, 4, 4, 7, 7],
  [6, 6, 2, 8, 3, 3, 5, 5, 3, 2, 2, 2, 3, 4, 6, 7],
  [2, 5, 2, 8, 4, 4, 6, 6, 2, 4, 2, 7, 4, 4, 7, 7],
  [6, 6, 2, 8, 3, 3, 5, 5, 4, 2, 2, 2, 5, 4, 6, 7],
  [2, 5, 2, 8, 4, 4, 6, 6, 2, 4, 2, 7, 4, 4, 7, 7],
  [2, 6, 2, 6, 3, 3, 3, 3, 2, 2, 2, 2, 4, 4, 4, 4],
  [2, 6, 2, 6, 4, 4, 4, 4, 2, 5, 2, 5, 5, 5, 5, 5],
  [2, 6, 2, 6, 3, 3, 3, 3, 2, 2, 2, 2, 4, 4, 4, 4],
  [2, 5, 2, 5, 4, 4, 4, 4, 2, 4, 2, 4, 4, 4, 4, 4],
  [2, 6, 2, 8, 3, 3, 5, 5, 2, 2, 2, 2, 4, 4, 6, 7],
  [2, 5, 2, 8, 4, 4, 6, 6, 2, 4, 2, 7, 4, 4, 7, 7],
  [2, 6, 2, 8, 3, 3, 5, 5, 2, 2, 2, 2, 4, 4, 6, 7],
  [2, 5, 2, 8, 4, 4, 6, 6, 2, 4, 2, 7, 4, 4, 7, 7],
];

// Opcodes that add one cycle on a page crossing (indexed/indirect reads).
const PAGE_CROSS = new Set([
  0x11, 0x19, 0x1d, 0x1c,
  0x31, 0x39, 0x3d, 0x3c,
  0x51, 0x59, 0x5d, 0x5c,
  0x71, 0x79, 0x7d, 0x7c,
  0xb1, 0xb3, 0xb9, 0xbb, 0xbc, 0xbd, 0xbe, 0xbf,
  0xd1, 0xd9, 0xdd,
  0xf1, 0xf9, 0xfd,
  0xdc, 0xfc,
]);

function expectedCycles(opcode) {
  return BASE_CYCLES[opcode >> 4][opcode & 0x0f];
}

function setupOpcode(opcode) {
  const { cpu, ram } = createCpuFixture();
  const op = OPCODES[opcode];
  const cross = PAGE_CROSS.has(opcode);
  ram[0x8000] = opcode;
  cpu.a = 0x12;
  cpu.x = 0x02;
  cpu.y = 0x02;
  cpu.sp = 0xfd;
  cpu.pc = 0x8000;
  cpu.p = FLAG.U | FLAG.I;

  switch (op.mode) {
    case 'imp':
    case 'acc':
      break;
    case 'imm':
      ram[0x8001] = 0x7a;
      break;
    case 'zp':
      ram[0x8001] = 0x10;
      ram[0x10] = 0x21;
      break;
    case 'zpx':
      ram[0x8001] = 0xf0;
      cpu.x = 0x20;
      ram[0x10] = 0x22;
      break;
    case 'zpy':
      ram[0x8001] = 0xf0;
      cpu.y = 0x20;
      ram[0x10] = 0x23;
      break;
    case 'abs':
      ram[0x8001] = 0x00;
      ram[0x8002] = 0x04;
      ram[0x0400] = 0x24;
      break;
    case 'absx':
      ram[0x8001] = cross ? 0xf0 : 0x10;
      ram[0x8002] = 0x04;
      cpu.x = cross ? 0x20 : 0x03;
      ram[cross ? 0x0510 : 0x0413] = 0x25;
      break;
    case 'absy':
      ram[0x8001] = cross ? 0xf0 : 0x10;
      ram[0x8002] = 0x04;
      cpu.y = cross ? 0x20 : 0x03;
      ram[cross ? 0x0510 : 0x0413] = 0x26;
      break;
    case 'indx':
      ram[0x8001] = 0x10;
      cpu.x = 0x02;
      ram[0x12] = 0x00;
      ram[0x13] = 0x04;
      ram[0x0400] = 0x27;
      break;
    case 'indy':
      ram[0x8001] = 0x10;
      ram[0x10] = cross ? 0xf0 : 0x10;
      ram[0x11] = 0x04;
      cpu.y = cross ? 0x20 : 0x03;
      ram[cross ? 0x0510 : 0x0413] = 0x28;
      break;
    case 'rel':
      ram[0x8001] = 0x02;
      // Make every branch not taken so the base 2-cycle count is measured.
      switch (op.name) {
        case 'BPL':
          cpu.p |= FLAG.N;
          break;
        case 'BMI':
          break;
        case 'BVC':
          cpu.p |= FLAG.V;
          break;
        case 'BVS':
          break;
        case 'BCC':
          cpu.p |= FLAG.C;
          break;
        case 'BCS':
          break;
        case 'BNE':
          cpu.p |= FLAG.Z;
          break;
        case 'BEQ':
          break;
        default:
          throw new Error(`unexpected branch ${op.name}`);
      }
      break;
    case 'ind':
      ram[0x8001] = 0xff;
      ram[0x8002] = 0x02;
      ram[0x02ff] = 0x00;
      ram[0x0200] = 0x04;
      break;
    default:
      throw new Error(`unhandled mode ${op.mode}`);
  }
  return { cpu, ram, op, cross };
}

test('all 256 opcodes: complete base cycle table and page-cross penalties', () => {
  assert.equal(OPCODES.length, 256);
  for (let opcode = 0; opcode < 256; opcode++) {
    const op = OPCODES[opcode];
    const expected = expectedCycles(opcode);
    const crossExpected = PAGE_CROSS.has(opcode);
    const label = `opcode $${opcode.toString(16).padStart(2, '0')} ${op.name}/${op.mode}`;
    assert.equal(op.cycles, expected, `${label} table cycles`);
    assert.equal(op.pageCross, crossExpected, `${label} page-cross flag`);
    const { cpu, op: runOp } = setupOpcode(opcode);
    const cycles = cpu.step();
    assert.equal(
      cycles,
      expected + (crossExpected ? 1 : 0),
      `${label} executed cycles${crossExpected ? ' (page cross)' : ''}`,
    );
    assert.equal(typeof runOp.name, 'string');
  }
});

test('all branch opcodes: taken and page-cross dummy-read cycles', () => {
  const branches = [
    ['BPL', FLAG.N, false], ['BMI', FLAG.N, true],
    ['BVC', FLAG.V, false], ['BVS', FLAG.V, true],
    ['BCC', FLAG.C, false], ['BCS', FLAG.C, true],
    ['BNE', FLAG.Z, false], ['BEQ', FLAG.Z, true],
  ];
  for (const [name, flag, takenWhenSet] of branches) {
    const op = OPCODES.find((entry) => entry.name === name);
    // Taken without page cross: 3 cycles.
    {
      const { cpu, ram } = createCpuFixture();
      ram[0x8000] = op.opcode;
      ram[0x8001] = 0x02;
      cpu.pc = 0x8000;
      cpu.p = FLAG.U | (takenWhenSet ? flag : 0);
      assert.equal(cpu.step(), 3, `${name} taken`);
      assert.equal(cpu.pc, 0x8004, `${name} target`);
    }
    // Taken with page cross: 4 cycles.
    {
      const { cpu, ram } = createCpuFixture();
      ram[0x80f0] = op.opcode;
      ram[0x80f1] = 0x20;
      cpu.pc = 0x80f0;
      cpu.p = FLAG.U | (takenWhenSet ? flag : 0);
      assert.equal(cpu.step(), 4, `${name} taken page cross`);
      assert.equal(cpu.pc, 0x8112, `${name} page-cross target`);
    }
  }
});

function spyFixture(bytes, pc = 0x8000, setup = null) {
  const { cpu, ram } = createCpuFixture();
  ram.set(bytes, pc);
  cpu.pc = pc;
  cpu.sp = 0xfd;
  cpu.p = FLAG.U | FLAG.I;
  if (setup) setup(cpu, ram);
  const log = [];
  const read = cpu.read8;
  const write = cpu.write8;
  cpu.read8 = function spyRead(address) {
    const value = read.call(this, address & 0xffff);
    log.push(`R:${(address & 0xffff).toString(16).padStart(4, '0')}`);
    return value;
  };
  cpu.write8 = function spyWrite(address, value) {
    log.push(`W:${(address & 0xffff).toString(16).padStart(4, '0')}=${(value & 0xff).toString(16).padStart(2, '0')}`);
    write.call(this, address & 0xffff, value);
  };
  const cycles = cpu.step();
  return { cpu, ram, log, cycles };
}

test('CPU dummy reads and writes: implied, indexed, indirect, page-cross, JSR, BRK and interrupts', () => {
  // Implied NOP: second cycle is a dummy read at PC (not incremented).
  {
    const r = spyFixture([0xea]);
    assert.equal(r.cycles, 2);
    assert.deepEqual(r.log, ['R:8000', 'R:8001']);
    assert.equal(r.cpu.pc, 0x8001);
  }
  // Immediate LDA reads the operand, no dummy read.
  {
    const r = spyFixture([0xa9, 0x42]);
    assert.deepEqual(r.log, ['R:8000', 'R:8001']);
    assert.equal(r.cpu.a, 0x42);
  }
  // Zero-page,X: dummy read of the unindexed address before the effective read.
  {
    const r = spyFixture([0xb5, 0x10], 0x8000, (cpu, ram) => {
      cpu.x = 0x02;
      ram[0x10] = 0x11;
      ram[0x12] = 0x22;
    });
    assert.equal(r.cycles, 4);
    assert.deepEqual(r.log, ['R:8000', 'R:8001', 'R:0010', 'R:0012']);
    assert.equal(r.cpu.a, 0x22);
  }
  // Absolute,X read with page cross: wrong-page dummy read then corrected read.
  {
    const r = spyFixture([0xbd, 0xf0, 0x04], 0x8000, (cpu, ram) => {
      cpu.x = 0x20;
      ram[0x0410] = 0xaa;
      ram[0x0510] = 0x55;
    });
    assert.equal(r.cycles, 5);
    assert.deepEqual(r.log, ['R:8000', 'R:8001', 'R:8002', 'R:0410', 'R:0510']);
    assert.equal(r.cpu.a, 0x55);
  }
  // Absolute,X write: always a dummy read of the uncorrected address, then write.
  {
    const r = spyFixture([0x9d, 0xf0, 0x04], 0x8000, (cpu) => {
      cpu.a = 0x42;
      cpu.x = 0x20;
    });
    assert.equal(r.cycles, 5);
    assert.deepEqual(r.log, ['R:8000', 'R:8001', 'R:8002', 'R:0410', 'W:0510=42']);
  }
  // (zp),Y read with page cross.
  {
    const r = spyFixture([0xb1, 0x10], 0x8000, (cpu, ram) => {
      cpu.y = 0x20;
      ram[0x10] = 0xf0;
      ram[0x11] = 0x04;
      ram[0x0410] = 0xbb;
      ram[0x0510] = 0x66;
    });
    assert.equal(r.cycles, 6);
    assert.deepEqual(r.log, ['R:8000', 'R:8001', 'R:0010', 'R:0011', 'R:0410', 'R:0510']);
    assert.equal(r.cpu.a, 0x66);
  }
  // (zp),Y write: dummy read at wrong address, then write at effective address.
  {
    const r = spyFixture([0x91, 0x10], 0x8000, (cpu, ram) => {
      cpu.a = 0x7e;
      cpu.y = 0x20;
      ram[0x10] = 0xf0;
      ram[0x11] = 0x04;
    });
    assert.equal(r.cycles, 6);
    assert.deepEqual(r.log, ['R:8000', 'R:8001', 'R:0010', 'R:0011', 'R:0410', 'W:0510=7e']);
  }
  // (zp,X): dummy read at the base pointer before X is added.
  {
    const r = spyFixture([0xa1, 0x10], 0x8000, (cpu, ram) => {
      cpu.x = 0x02;
      ram[0x10] = 0xde;
      ram[0x12] = 0x00;
      ram[0x13] = 0x04;
      ram[0x0400] = 0x77;
    });
    assert.equal(r.cycles, 6);
    assert.deepEqual(r.log, ['R:8000', 'R:8001', 'R:0010', 'R:0012', 'R:0013', 'R:0400']);
    assert.equal(r.cpu.a, 0x77);
  }
  // RMW zero page: read, dummy write of the old value, write of the new value.
  {
    const r = spyFixture([0x06, 0x10], 0x8000, (cpu, ram) => {
      ram[0x10] = 0x81;
    });
    assert.equal(r.cycles, 5);
    assert.deepEqual(r.log, ['R:8000', 'R:8001', 'R:0010', 'W:0010=81', 'W:0010=02']);
  }
  // RMW absolute,X: wrong-page dummy read, corrected read, old write, new write.
  {
    const r = spyFixture([0x1e, 0xf0, 0x04], 0x8000, (cpu, ram) => {
      cpu.x = 0x20;
      ram[0x0410] = 0xee;
      ram[0x0510] = 0x81;
    });
    assert.equal(r.cycles, 7);
    assert.deepEqual(r.log, [
      'R:8000', 'R:8001', 'R:8002', 'R:0410', 'R:0510', 'W:0510=81', 'W:0510=02',
    ]);
  }
  // JSR: ADL, dummy stack read, push PCH, push PCL, ADH.
  {
    const r = spyFixture([0x20, 0x00, 0x04]);
    assert.equal(r.cycles, 6);
    assert.deepEqual(r.log, ['R:8000', 'R:8001', 'R:01fd', 'W:01fd=80', 'W:01fc=02', 'R:8002']);
    assert.equal(r.cpu.pc, 0x0400);
  }
  // Branch taken with page cross: dummy read at next byte and wrong page.
  {
    const r = spyFixture([0xd0, 0x20], 0x80f0, (cpu) => {
      cpu.p = FLAG.U; // Z=0 -> BNE taken
    });
    assert.equal(r.cycles, 4);
    assert.deepEqual(r.log, ['R:80f0', 'R:80f1', 'R:80f2', 'R:8012']);
    assert.equal(r.cpu.pc, 0x8112);
  }
  // Branch not taken: no dummy reads beyond the operand.
  {
    const r = spyFixture([0xd0, 0x20], 0x8000, (cpu) => {
      cpu.p = FLAG.U | FLAG.Z;
    });
    assert.equal(r.cycles, 2);
    assert.deepEqual(r.log, ['R:8000', 'R:8001']);
  }
  // BRK: opcode, padding read, three pushes, vector low/high.
  {
    const r = spyFixture([0x00, 0xea], 0x8000, (_cpu, ram) => {
      ram[0xfffe] = 0x00;
      ram[0xffff] = 0x90;
    });
    assert.equal(r.cycles, 7);
    assert.equal(r.log.length, 7);
    assert.deepEqual(r.log.slice(0, 3), ['R:8000', 'R:8001', 'W:01fd=80']);
    assert.deepEqual(r.log.slice(3, 5), ['W:01fc=02', 'W:01fb=34']);
    assert.deepEqual(r.log.slice(5), ['R:fffe', 'R:ffff']);
    assert.equal(r.cpu.pc, 0x9000);
  }
  // IRQ and NMI: two dummy reads at PC, three pushes, vector low/high.
  for (const [kind, vector, setup] of [
    ['irq', ['R:fffe', 'R:ffff'], (cpu) => { cpu.setIrq(true); }],
    ['nmi', ['R:fffa', 'R:fffb'], (cpu) => { cpu.nmi(); }],
  ]) {
    const { cpu, ram } = createCpuFixture();
    cpu.pc = 0x8000;
    cpu.sp = 0xfd;
    cpu.p = FLAG.U;
    ram[0xfffe] = 0x00; ram[0xffff] = 0x90;
    ram[0xfffa] = 0x00; ram[0xfffb] = 0xa0;
    setup(cpu);
    const log = [];
    const read = cpu.read8;
    const write = cpu.write8;
    cpu.read8 = function spyRead(address) {
      const value = read.call(this, address & 0xffff);
      log.push(`R:${(address & 0xffff).toString(16).padStart(4, '0')}`);
      return value;
    };
    cpu.write8 = function spyWrite(address, value) {
      log.push(`W:${(address & 0xffff).toString(16).padStart(4, '0')}=${(value & 0xff).toString(16).padStart(2, '0')}`);
      write.call(this, address & 0xffff, value);
    };
    assert.equal(cpu.step(), 7, `${kind} cycles`);
    assert.equal(log.length, 7, `${kind} bus cycles`);
    assert.deepEqual(log.slice(0, 2), ['R:8000', 'R:8000'], `${kind} dummy reads`);
    assert.deepEqual(log.slice(2, 5), ['W:01fd=80', 'W:01fc=00', 'W:01fb=20'], `${kind} pushes`);
    assert.deepEqual(log.slice(5), vector, `${kind} vector`);
  }
});
