import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PsxBus } from '../../systems/psx/Memory.js';
import { R3000A } from '../../systems/psx/R3000A.js';
import { parseHex } from '../../systems/psx/tools/asm-mips.js';
import { buildTestBinaries, writeTestBinaries } from '../../systems/psx/tools/psx-test-bins.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN_DIR = join(HERE, 'bins');

function runBinary(name, options = {}) {
  const bin = buildTestBinaries()[name];
  assert.ok(bin, `binary ${name} exists in builder`);
  const bus = new PsxBus();
  bus.loadWords(bin.origin, bin.words);
  if (options.setup) options.setup(bus);
  const cpu = new R3000A(bus);
  cpu.pc = (options.pc ?? bin.entry) >>> 0;
  let steps = 0;
  const maxSteps = options.maxSteps ?? 5000;
  while ((cpu.pc >>> 0) !== (bin.symbols._halt >>> 0)) {
    assert.ok(steps < maxSteps, `${name} did not reach _halt in ${maxSteps} steps`);
    cpu.step();
    steps++;
  }
  return { bin, bus, cpu, steps };
}

function readWords(bus, base, count) {
  const words = [];
  for (let i = 0; i < count; i++) words.push(bus.read32((base + i * 4) >>> 0) >>> 0);
  return words;
}

test('Round 38 PSX: generated .hex test binaries exist and roundtrip through parseHex', () => {
  const built = buildTestBinaries();
  assert.deepEqual(Object.keys(built).sort(), [
    'alu.hex', 'branches.hex', 'exceptions.hex', 'loaddelay.hex', 'muldiv.hex',
  ]);
  for (const [name, binary] of Object.entries(built)) {
    const path = join(BIN_DIR, name);
    assert.ok(existsSync(path), `${name} exists on disk`);
    const text = readFileSync(path, 'utf8');
    assert.equal(text, binary.hex, `${name} matches the generator output`);
    const parsed = parseHex(text);
    assert.equal(parsed.origin, binary.origin);
    assert.deepEqual(parsed.words, binary.words);
    assert.ok(text.includes('@' + binary.origin.toString(16).padStart(8, '0')));
  }
});

test('Round 38 PSX builder can rewrite binaries deterministically into a temp folder', () => {
  const result = writeTestBinaries();
  assert.equal(result.written.length, 5);
  for (const entry of result.written) {
    assert.ok(entry.bytes > 100);
    assert.equal(readFileSync(entry.path, 'utf8'), result.built[entry.filename].hex);
  }
});

test('Round 38 PSX binary alu.hex: ALU, shifts, logical and SLT results', () => {
  const { bus, cpu, steps } = runBinary('alu.hex');
  const expected = [
    0xffffffff, 0x00001234, 0x00012340, 0x0000000f,
    0xffffffff, 0x80000000, 0x80000005, 0x00000001,
    0x00000000, 0x00000001, 0xffffedcb, 0xffffffff,
    0xffffedcc, 0x00001234, 0x08000000, 0xf8000000,
    0x00012340, 0x00002468,
  ];
  assert.deepEqual(readWords(bus, 0x80010800, expected.length), expected);
  assert.equal(bus.read32(0x80010900), 0x600d);
  assert.equal(cpu.cycles, steps);
  assert.equal(cpu.instructions, steps);
  assert.equal(cpu.lastException, null);
});

test('Round 38 PSX binary branches.hex: delay slots, link registers, J/JAL/JR/JALR/BAL', () => {
  const { bus, cpu } = runBinary('branches.hex');
  assert.equal(cpu.regs[10], 0x7fff, '$t2 sums every executed delay slot exactly once');
  assert.equal(bus.read32(0x80010800), 0x00007fff);
  assert.equal(bus.read32(0x80010804), 0x600d);
  assert.equal(cpu.lastException, null);
});

test('Round 38 PSX binary loaddelay.hex: load delay, cancel, LWL/LWR merge, unaligned and byte/half access', () => {
  const { bus, cpu } = runBinary('loaddelay.hex');
  const expected = [
    0x80ff7f01, // t1 saw old $t0 before the LW result landed
    0x44332211, // t2 saw the loaded word
    0x88776655, // t3 loaded value
    0x88776655, // t4 read t3 after it landed
    0x00000000, // t5 loaded the old t3 stored in the LW delay slot
    0x00000077, // t6 write in delay slot cancelled the load
    0x00000000, // s1 saw old t7 before the second load landed
    0x88776655, // s2 saw the second load (first cancelled)
    0x55443322, // t8 LWL/LWR unaligned little-endian word at base+1
    0x55bbccdd, // t9 LWL merged with in-flight load 0xAABBCCDD
    0x00000001, // lb
    0x000000ff, // lbu
    0xffffffff, // lb sign extended
    0xffff80ff, // lh sign extended
    0x000080ff, // lhu
    0xbeefab11, // sb/sh result
    0x55667788, // swl/swr then lwl/lwr
    0x66778800, // memory word base+0x40 after unaligned store
    0x00000055, // memory word base+0x44 after unaligned store
    0x00000000, // memory base+0x20 (old t3 stored in delay slot)
    0x0000600d, // done marker
  ];
  assert.deepEqual(readWords(bus, 0x80010500, expected.length), expected);
  assert.equal(cpu.lastException, null);
});

test('Round 38 PSX binary muldiv.hex: MULT/MULTU/DIV/DIVU, HI/LO and error cases', () => {
  const { bus, cpu } = runBinary('muldiv.hex');
  const expected = [
    0xffffffff, 0xffffffeb, // -7 * 3
    0x00000001, 0xfffffffe, // 0xFFFFFFFF * 2 unsigned
    0xffffffff, 0x00000000, // 0x80000000 * 2 signed
    0xffffffff, 0xfffffffd, // -10 / 3
    0x0000000f, 0x0fffffff, // 0xFFFFFFFF / 0x10 unsigned
    0x00000005, 0xffffffff, // positive / 0 signed
    0xfffffffe, 0x00000001, // negative / 0 signed
    0x00000000, 0x80000000, // 0x80000000 / -1 signed
    0x00000005, 0xffffffff, // unsigned / 0
    0x12345678, 0x9abcdef0, // mthi/mtlo -> mfhi/mflo
    0x0000600d,
  ];
  assert.deepEqual(readWords(bus, 0x80010600, expected.length), expected);
  assert.equal(cpu.lastException, null);
});

test('Round 38 PSX binary exceptions.hex: handler log, EPC/Cause/BD/BT and resume', () => {
  const { bin, bus, cpu } = runBinary('exceptions.hex');
  const base = 0x80000200;
  assert.equal(bus.read32(base + 0x08), 6, 'six exceptions logged');
  assert.equal(bus.read32(base + 0x0c), 0x600d, 'main continued after every handler return');
  assert.equal(bus.read32(base + 0x10), 0x1234);
  const expected = [
    [0x00000020, bin.symbols.syscall_site],
    [0x00000024, bin.symbols.break_site],
    [0x00000030, bin.symbols.add_site],
    [0x00000028, bin.symbols.reserved_site],
    [0xc0000020, bin.symbols.delay_branch_site],
    [0x80000020, bin.symbols.not_taken_branch_site],
  ];
  for (let i = 0; i < expected.length; i++) {
    const entry = base + 0x40 + i * 8;
    assert.equal(bus.read32(entry), expected[i][0], `entry ${i} Cause`);
    assert.equal(bus.read32(entry + 4), expected[i][1], `entry ${i} EPC`);
  }
  assert.equal(bus.read32(base + 0x40 + 6 * 8), 0);
  assert.equal(bus.read32(base + 0x40 + 6 * 8 + 4), 0);
  assert.equal(cpu.lastException.code, 8);
  assert.equal(cpu.lastException.epc, bin.symbols.not_taken_branch_site);
  assert.equal(cpu.lastException.bd, true);
  assert.equal(cpu.lastException.bt, false);
  assert.equal(cpu.cop0[12] & 0x00400000, 0, 'main cleared BEV before exceptions');
});
