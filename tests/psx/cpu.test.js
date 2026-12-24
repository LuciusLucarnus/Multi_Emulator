import test from 'node:test';
import assert from 'node:assert/strict';
import { PsxBus } from '../../systems/psx/Memory.js';
import { assembleMips } from '../../systems/psx/tools/asm-mips.js';
import {
  R3000A,
  R3000A_RESET_VECTOR,
  R3000A_GENERAL_VECTOR,
  R3000A_GENERAL_VECTOR_BEV,
  R3000A_RESET_STATUS,
  R3000A_PRID,
  R3000A_STATUS,
  R3000A_COP0,
  R3000A_EXCEPTION,
} from '../../systems/psx/R3000A.js';

const R = {
  zero: 0, v0: 2, v1: 3, a0: 4, a1: 5, a2: 6, a3: 7,
  t0: 8, t1: 9, t2: 10, t3: 11, t4: 12, t5: 13, t6: 14, t7: 15,
  s0: 16, s1: 17, s2: 18, s3: 19, s4: 20, s5: 21, s6: 22, s7: 23,
  t8: 24, t9: 25, k0: 26, k1: 27, gp: 28, sp: 29, fp: 30, ra: 31,
};

function makeCpu(source, options = {}) {
  const origin = (options.origin ?? 0x80010000) >>> 0;
  const bin = assembleMips(source, { origin });
  const bus = options.bus ?? new PsxBus();
  bus.loadWords(bin.origin, bin.words);
  const cpu = new R3000A(bus);
  const start = options.pc ?? (options.start ? bin.symbols[options.start] : (bin.symbols._start ?? bin.entry));
  cpu.pc = (start ?? origin) >>> 0;
  return { cpu, bus, bin };
}

function runTo(cpu, targetPc, maxSteps = 3000) {
  const target = targetPc >>> 0;
  let steps = 0;
  while ((cpu.pc >>> 0) !== target) {
    assert.ok(steps < maxSteps, `CPU did not reach 0x${target.toString(16)} (at 0x${(cpu.pc >>> 0).toString(16)})`);
    cpu.step();
    steps++;
  }
  return steps;
}

function trace(env, label = 'site') {
  const site = env.bin.symbols[label];
  assert.ok(site !== undefined, `label ${label} exists`);
  runTo(env.cpu, site);
  env.cpu.step();
  return site;
}

test('Round 38 PSX CPU: reset state, COP0 defaults and register file', () => {
  const cpu = new R3000A(new PsxBus());
  assert.equal(cpu.pc, R3000A_RESET_VECTOR);
  assert.equal(cpu.pc, 0xbfc00000);
  assert.equal(cpu.cop0[R3000A_COP0.STATUS], R3000A_RESET_STATUS);
  assert.equal(R3000A_RESET_STATUS, 0x00400000);
  assert.equal(R3000A_RESET_STATUS & R3000A_STATUS.BEV, R3000A_STATUS.BEV);
  assert.equal(cpu.exceptionVector(), R3000A_GENERAL_VECTOR_BEV);
  assert.equal(R3000A_GENERAL_VECTOR, 0x80000080);
  assert.equal(R3000A_GENERAL_VECTOR_BEV, 0xbfc00180);
  assert.equal(cpu.readCop0(R3000A_COP0.PRID), R3000A_PRID);
  cpu.writeCop0(R3000A_COP0.PRID, 0x1234);
  assert.equal(cpu.readCop0(R3000A_COP0.PRID), R3000A_PRID, 'PRId write is ignored');
  cpu.writeReg(0, 0xdeadbeef);
  assert.equal(cpu.regs[0], 0);
  assert.equal(cpu.readReg(0), 0);
  cpu.writeReg(5, -1);
  assert.equal(cpu.regs[5], 0xffffffff);
  cpu.hi = 0x1234;
  cpu.lo = 0x5678;
  cpu.reset();
  assert.equal(cpu.pc, R3000A_RESET_VECTOR);
  assert.equal(cpu.cycles, 0);
  assert.equal(cpu.instructions, 0);
  assert.equal(cpu.hi, 0);
  assert.equal(cpu.lo, 0);
  assert.ok(cpu.regs.every((value) => value === 0));
  assert.equal(cpu.cop0[R3000A_COP0.STATUS], R3000A_RESET_STATUS);
});

test('Round 38 PSX CPU: ADD/ADDI/SUB trap on signed overflow; ADDU/SUBU wrap', () => {
  const cases = [
    { name: 'add', source: 'li $t0, 0x7fffffff\nli $t1, 1\nsite:\n add $t2, $t0, $t1\n nop' },
    { name: 'addi', source: 'li $t0, 0x7fffffff\nsite:\n addi $t2, $t0, 1\n nop' },
    { name: 'sub', source: 'li $t0, 0x80000000\nli $t1, 1\nsite:\n sub $t2, $t0, $t1\n nop' },
  ];
  for (const entry of cases) {
    const env = makeCpu(entry.source);
    env.cpu.cop0[R3000A_COP0.STATUS] = 0;
    const site = trace(env, 'site');
    assert.equal(env.cpu.lastException.code, R3000A_EXCEPTION.OVERFLOW, entry.name);
    assert.equal(env.cpu.lastException.epc, site, entry.name);
    assert.equal(env.cpu.lastException.bd, false);
    assert.equal(env.cpu.lastException.bt, false);
    assert.equal(env.cpu.lastException.vector, R3000A_GENERAL_VECTOR);
    assert.equal(env.cpu.pc, R3000A_GENERAL_VECTOR);
    assert.equal(env.cpu.cop0[R3000A_COP0.EPC], site);
    assert.equal(env.cpu.cop0[R3000A_COP0.CAUSE] & 0x7c, R3000A_EXCEPTION.OVERFLOW << 2);
    assert.equal(env.cpu.regs[R.t2], 0, `${entry.name} must not write destination`);
    assert.equal(env.cpu.cop0[R3000A_COP0.STATUS], 0);
  }
  const wrap = makeCpu(`
_start:
  li $t0, 0x7fffffff
  li $t1, 1
  addu $t2, $t0, $t1
  li $t0, 0
  subu $t3, $t0, $t1
  addu $t4, $t0, $t0
_halt:
  j _halt
  nop
`);
  runTo(wrap.cpu, wrap.bin.symbols._halt);
  assert.equal(wrap.cpu.regs[R.t2], 0x80000000);
  assert.equal(wrap.cpu.regs[R.t3], 0xffffffff);
  assert.equal(wrap.cpu.regs[R.t4], 0);
  assert.equal(wrap.cpu.lastException, null);
});

test('Round 38 PSX CPU: alignment exceptions ADEL/ADES and BadVAddr', () => {
  const cases = [
    { name: 'lw', instr: 'lw $t1, 0($t0)', address: 0x80010402, code: R3000A_EXCEPTION.ADEL },
    { name: 'lh', instr: 'lh $t1, 0($t0)', address: 0x80010401, code: R3000A_EXCEPTION.ADEL },
    { name: 'lhu', instr: 'lhu $t1, 0($t0)', address: 0x80010403, code: R3000A_EXCEPTION.ADEL },
    { name: 'sw', instr: 'sw $t1, 0($t0)', address: 0x80010401, code: R3000A_EXCEPTION.ADES },
    { name: 'sh', instr: 'sh $t1, 0($t0)', address: 0x80010403, code: R3000A_EXCEPTION.ADES },
  ];
  for (const entry of cases) {
    const env = makeCpu(`
li $t0, ${entry.address}
site:
  ${entry.instr}
  nop
`);
    env.cpu.cop0[R3000A_COP0.STATUS] = 0;
    const site = trace(env, 'site');
    assert.equal(env.cpu.lastException.code, entry.code, entry.name);
    assert.equal(env.cpu.lastException.epc, site, entry.name);
    assert.equal(env.cpu.lastException.badVaddr, entry.address, entry.name);
    assert.equal(env.cpu.lastException.bd, false);
    assert.equal(env.cpu.pc, R3000A_GENERAL_VECTOR);
    assert.equal(env.cpu.cop0[R3000A_COP0.BADVADDR], entry.address);
    assert.equal(env.cpu.cop0[R3000A_COP0.CAUSE] & 0x7c, entry.code << 2);
    assert.equal(env.cpu.cop0[R3000A_COP0.EPC], site);
    assert.equal(env.bus.read32(0x80010400), 0, `${entry.name} must not modify memory`);
  }
  // Misaligned instruction fetch is AdEL with BadVAddr = fetch address.
  const fetch = makeCpu('nop');
  fetch.cpu.cop0[R3000A_COP0.STATUS] = 0;
  fetch.cpu.pc = 0x80010002;
  fetch.cpu.step();
  assert.equal(fetch.cpu.lastException.code, R3000A_EXCEPTION.ADEL);
  assert.equal(fetch.cpu.lastException.epc, 0x80010002);
  assert.equal(fetch.cpu.lastException.badVaddr, 0x80010002);
  assert.equal(fetch.cpu.cop0[R3000A_COP0.BADVADDR], 0x80010002);
  assert.equal(fetch.cpu.pc, R3000A_GENERAL_VECTOR);
});

test('Round 38 PSX CPU: SYSCALL, BREAK and reserved instruction exceptions', () => {
  const cases = [
    ['syscall', 'syscall', R3000A_EXCEPTION.SYSCALL],
    ['break', 'break', R3000A_EXCEPTION.BREAK],
    ['reserved', '.word 0xfc000000', R3000A_EXCEPTION.RESERVED_INSTRUCTION],
  ];
  for (const [name, instruction, code] of cases) {
    const env = makeCpu(`_start:\nsite:\n  ${instruction}\n  nop\n`);
    env.cpu.cop0[R3000A_COP0.STATUS] = 0;
    const site = trace(env, 'site');
    assert.equal(env.cpu.lastException.code, code, name);
    assert.equal(env.cpu.lastException.epc, site, name);
    assert.equal(env.cpu.lastException.bd, false);
    assert.equal(env.cpu.lastException.bt, false);
    assert.equal(env.cpu.pc, R3000A_GENERAL_VECTOR);
    assert.equal(env.cpu.cop0[R3000A_COP0.CAUSE] & 0x7c, code << 2);
    assert.equal(env.cpu.cop0[R3000A_COP0.EPC], site);
    assert.equal(env.cpu.cop0[R3000A_COP0.STATUS], 0);
  }
  // Reserved opcode 0x3f is also rejected, not just the COP0 path.
  const env = makeCpu('_start:\nsite:\n  .word 0xffffffff\n');
  env.cpu.cop0[R3000A_COP0.STATUS] = 0;
  trace(env, 'site');
  assert.equal(env.cpu.lastException.code, R3000A_EXCEPTION.RESERVED_INSTRUCTION);
});

test('Round 38 PSX CPU: exception in branch delay slot sets EPC, Cause.BD and Cause.BT', () => {
  const taken = makeCpu(`
_start:
branch_site:
  beq $zero, $zero, target
  syscall
target:
  nop
`);
  taken.cpu.cop0[R3000A_COP0.STATUS] = 0;
  runTo(taken.cpu, taken.bin.symbols.branch_site);
  taken.cpu.step(); // branch enters the delay slot
  assert.equal(taken.cpu.pc, taken.bin.symbols.branch_site + 4);
  assert.deepEqual(taken.cpu.pendingBranch, { taken: true, target: taken.bin.symbols.target });
  assert.equal(taken.cpu.lastException, null);
  taken.cpu.step(); // syscall in the delay slot
  assert.equal(taken.cpu.lastException.code, R3000A_EXCEPTION.SYSCALL);
  assert.equal(taken.cpu.lastException.epc, taken.bin.symbols.branch_site);
  assert.equal(taken.cpu.lastException.bd, true);
  assert.equal(taken.cpu.lastException.bt, true);
  assert.equal(taken.cpu.pc, R3000A_GENERAL_VECTOR);
  assert.equal(taken.cpu.pendingBranch, null);
  assert.equal(taken.cpu.cop0[R3000A_COP0.EPC], taken.bin.symbols.branch_site);
  assert.equal(taken.cpu.cop0[R3000A_COP0.CAUSE], 0xc0000020);

  const notTaken = makeCpu(`
_start:
branch_site:
  bne $zero, $zero, target
  syscall
target:
  nop
`);
  notTaken.cpu.cop0[R3000A_COP0.STATUS] = 0;
  runTo(notTaken.cpu, notTaken.bin.symbols.branch_site);
  notTaken.cpu.step();
  assert.deepEqual(notTaken.cpu.pendingBranch, { taken: false, target: notTaken.bin.symbols.target });
  notTaken.cpu.step();
  assert.equal(notTaken.cpu.lastException.epc, notTaken.bin.symbols.branch_site);
  assert.equal(notTaken.cpu.lastException.bd, true);
  assert.equal(notTaken.cpu.lastException.bt, false);
  assert.equal(notTaken.cpu.cop0[R3000A_COP0.CAUSE], 0x80000020);
});

test('Round 38 PSX CPU: Status push, Cause.IP preservation, RFE and BEV=1 vector', () => {
  const env = makeCpu(`
.org 0x80000000
_start:
  li $t0, 0x1000003f
  mtc0 $t0, $12
site:
  syscall
.org 0x80000080
  rfe
  nop
`, { origin: 0x80000000 });
  env.cpu.setInterruptLines(0xa5);
  const site = trace(env, 'site');
  assert.equal(env.cpu.pc, R3000A_GENERAL_VECTOR);
  assert.equal(env.cpu.cop0[R3000A_COP0.STATUS], 0x1000003c);
  assert.equal(env.cpu.cop0[R3000A_COP0.CAUSE], 0xa520, 'IP bits 8-15 survive, ExcCode=8');
  assert.equal(env.cpu.cop0[R3000A_COP0.EPC], site);
  env.cpu.step(); // RFE at the exception vector
  assert.equal(env.cpu.cop0[R3000A_COP0.STATUS], 0x1000003f);
  assert.equal(env.cpu.pc, 0x80000084);

  // Reset Status has BEV=1, so a SYSCALL in a bare memory image vectors to BFC00180.
  const bev = makeCpu('syscall');
  assert.equal(bev.cpu.cop0[R3000A_COP0.STATUS] & R3000A_STATUS.BEV, R3000A_STATUS.BEV);
  bev.cpu.step();
  assert.equal(bev.cpu.lastException.code, R3000A_EXCEPTION.SYSCALL);
  assert.equal(bev.cpu.lastException.vector, R3000A_GENERAL_VECTOR_BEV);
  assert.equal(bev.cpu.lastException.epc, 0x80010000);
  assert.equal(bev.cpu.pc, R3000A_GENERAL_VECTOR_BEV);
});

test('Round 38 PSX CPU: interrupts are gated by Status.IEc/IM and occur between instructions', () => {
  const env = makeCpu('nop');
  const origin = env.bin.origin;
  env.cpu.cop0[R3000A_COP0.STATUS] = 0x00000401; // IEc=1, IM2
  env.cpu.setInterruptLines(0x04); // IP2
  const cycles = env.cpu.step();
  assert.equal(cycles, 1);
  assert.equal(env.cpu.lastException.code, R3000A_EXCEPTION.INTERRUPT);
  assert.equal(env.cpu.lastException.epc, origin);
  assert.equal(env.cpu.lastException.bd, false);
  assert.equal(env.cpu.lastException.bt, false);
  assert.equal(env.cpu.lastException.vector, R3000A_GENERAL_VECTOR);
  assert.equal(env.cpu.pc, R3000A_GENERAL_VECTOR);
  assert.equal(env.cpu.cop0[R3000A_COP0.CAUSE], 0x00000400);
  assert.equal(env.cpu.cop0[R3000A_COP0.STATUS], 0x00000404);
  assert.equal(env.cpu.instructions, 0, 'interrupt was taken instead of fetching nop');
  assert.equal(env.cpu.cycles, 1);

  for (const [status, mask] of [[0x001, 0x04], [0x400, 0x04], [0x401, 0x00]]) {
    const masked = makeCpu('nop');
    masked.cpu.cop0[R3000A_COP0.STATUS] = status;
    masked.cpu.setInterruptLines(mask);
    masked.cpu.step();
    assert.equal(masked.cpu.lastException, null, `status=${status.toString(16)} mask=${mask}`);
    assert.equal(masked.cpu.pc, masked.bin.origin + 4);
    assert.equal(masked.cpu.instructions, 1);
  }

  // Interrupt while a taken branch is in its delay slot.
  const delayed = makeCpu(`
branch_site:
  beq $zero, $zero, target
  nop
target:
  nop
`);
  runTo(delayed.cpu, delayed.bin.symbols.branch_site);
  delayed.cpu.step(); // branch
  delayed.cpu.cop0[R3000A_COP0.STATUS] = 0x00000401;
  delayed.cpu.setInterruptLines(0x04);
  delayed.cpu.step(); // would be delay slot; interrupt wins
  assert.equal(delayed.cpu.lastException.code, R3000A_EXCEPTION.INTERRUPT);
  assert.equal(delayed.cpu.lastException.epc, delayed.bin.symbols.branch_site);
  assert.equal(delayed.cpu.lastException.bd, true);
  assert.equal(delayed.cpu.lastException.bt, true);
  assert.equal(delayed.cpu.cop0[R3000A_COP0.CAUSE], 0xc0000400);
  assert.equal(delayed.cpu.pc, R3000A_GENERAL_VECTOR);

  // Interrupt while a not-taken branch is in its delay slot: BD=1, BT=0.
  const delayedNotTaken = makeCpu(`
branch_site:
  bne $zero, $zero, target
  nop
target:
  nop
`);
  runTo(delayedNotTaken.cpu, delayedNotTaken.bin.symbols.branch_site);
  delayedNotTaken.cpu.step();
  delayedNotTaken.cpu.cop0[R3000A_COP0.STATUS] = 0x00000401;
  delayedNotTaken.cpu.setInterruptLines(0x04);
  delayedNotTaken.cpu.step();
  assert.equal(delayedNotTaken.cpu.lastException.epc, delayedNotTaken.bin.symbols.branch_site);
  assert.equal(delayedNotTaken.cpu.lastException.bd, true);
  assert.equal(delayedNotTaken.cpu.lastException.bt, false);
  assert.equal(delayedNotTaken.cpu.cop0[R3000A_COP0.CAUSE], 0x80000400);
});

test('Round 38 PSX CPU: MFC0 has load delay; MTC0 is immediate; PRId readable', () => {
  const env = makeCpu(`
_start:
  ori $t1, $zero, 0xdead
  mfc0 $t1, $14
  addu $t2, $t1, $zero
  addu $t3, $t1, $zero
  mfc0 $t4, $15
  nop
  mtc0 $t4, $14
  mfc0 $t5, $14
  nop
_halt:
  j _halt
  nop
`);
  env.cpu.writeCop0(R3000A_COP0.EPC, 0x11223344);
  runTo(env.cpu, env.bin.symbols._halt);
  assert.equal(env.cpu.regs[R.t2], 0xdead, 'instruction after MFC0 sees the old register value');
  assert.equal(env.cpu.regs[R.t3], 0x11223344, 'following instruction sees loaded EPC');
  assert.equal(env.cpu.regs[R.t1], 0x11223344);
  assert.equal(env.cpu.regs[R.t4], R3000A_PRID);
  assert.equal(env.cpu.regs[R.t5], R3000A_PRID, 'MTC0 EPC writes immediately for the next MFC0');
  assert.equal(env.cpu.cop0[R3000A_COP0.EPC], R3000A_PRID);
  assert.equal(env.cpu.lastException, null);
});

test('Round 38 PSX CPU: branch condition is evaluated before the delay slot; JAL link and return', () => {
  const env = makeCpu(`
_start:
  ori $t0, $zero, 1
  ori $t1, $zero, 1
branch_site:
  beq $t0, $t1, taken
  addiu $t0, $zero, 99
  li $t2, 0xbad
taken:
  li $t3, 0x1234
jal_site:
  jal function
  addiu $t4, $zero, 5
  j after
  nop
function:
  addiu $t5, $zero, 7
  jr $ra
  addiu $t6, $zero, 9
after:
  nop
_halt:
  j _halt
  nop
`);
  const { cpu, bin } = env;
  runTo(cpu, bin.symbols._halt);
  assert.equal(cpu.regs[R.t0], 99, 'delay slot ran, but the branch was already taken');
  assert.equal(cpu.regs[R.t2], 0, 'skipped fall-through instruction never ran');
  assert.equal(cpu.regs[R.t3], 0x1234);
  assert.equal(cpu.regs[R.t4], 5, 'JAL delay slot ran');
  assert.equal(cpu.regs[R.t5], 7);
  assert.equal(cpu.regs[R.t6], 9, 'JR delay slot ran');
  assert.equal(cpu.regs[R.ra], (bin.symbols.jal_site + 8) >>> 0);
  assert.equal(cpu.lastException, null);
});

test('Round 38 PSX CPU: load delay cancellation with a delay-slot write and duplicate loads', () => {
  const env = makeCpu(`
_start:
  li $s0, 0x80010400
  lw $t0, 0($s0)
  addiu $t0, $zero, 7
  addu $t1, $t0, $zero
  lw $t2, 0($s0)
  lw $t2, 4($s0)
  addu $t3, $t2, $zero
  addu $t4, $t2, $zero
_halt:
  j _halt
  nop
`);
  env.bus.write32(0x80010400, 0x12345678);
  env.bus.write32(0x80010404, 0x9abcdef0);
  runTo(env.cpu, env.bin.symbols._halt);
  assert.equal(env.cpu.regs[R.t0], 7, 'delay-slot write cancels the in-flight LW');
  assert.equal(env.cpu.regs[R.t1], 7);
  assert.equal(env.cpu.regs[R.t2], 0x9abcdef0, 'second load wins when both target the same register');
  assert.equal(env.cpu.regs[R.t3], 0, 'old register value is visible during the second load delay slot');
  assert.equal(env.cpu.regs[R.t4], 0x9abcdef0);
  assert.equal(env.cpu.lastException, null);
});

test('Round 38 PSX CPU: LWL/LWR unaligned loads for all four little-endian byte offsets', () => {
  const expected = [0x44332211, 0x55443322, 0x66554433, 0x77665544];
  for (let k = 0; k < 4; k++) {
    const env = makeCpu(`
_start:
  li $s0, 0x80010400
  lwl $t0, ${3 + k}($s0)
  lwr $t0, ${k}($s0)
  nop
  li $s1, 0x80010800
  sw $t0, 0($s1)
_halt:
  j _halt
  nop
`);
    env.bus.write32(0x80010400, 0x44332211);
    env.bus.write32(0x80010404, 0x88776655);
    runTo(env.cpu, env.bin.symbols._halt);
    assert.equal(env.cpu.regs[R.t0], expected[k], `LWL/LWR at byte offset ${k}`);
    assert.equal(env.bus.read32(0x80010800), expected[k]);
  }
});

test('Round 38 PSX CPU: SWL/SWR unaligned stores for all four offsets preserve surrounding bytes', () => {
  const valueBytes = [0x88, 0x77, 0x66, 0x55]; // little endian 0x55667788
  for (let k = 0; k < 4; k++) {
    const env = makeCpu(`
_start:
  li $s0, 0x80010420
  li $t0, 0x55667788
  swl $t0, ${3 + k}($s0)
  swr $t0, ${k}($s0)
_halt:
  j _halt
  nop
`);
    const base = 0x80010420;
    for (let word = 0; word < 4; word++) env.bus.write32(base + word * 4, 0xeeeeeeee);
    runTo(env.cpu, env.bin.symbols._halt);
    for (let byte = 0; byte < 16; byte++) {
      const expected = byte >= k && byte < k + 4 ? valueBytes[byte - k] : 0xee;
      assert.equal(env.bus.read8(base + byte), expected, `offset ${k}, byte ${byte}`);
    }
    assert.equal(env.cpu.lastException, null);
  }
});

test('Round 38 PSX CPU: saveState/loadState restores pending load delay, branch and architectural state', () => {
  const env = makeCpu(`
_start:
  li $s0, 0x80010400
load_site:
  lw $t0, 0($s0)
branch_site:
  beq $zero, $zero, target
  nop
target:
  addiu $t1, $t0, 1
  addu $t2, $t0, $t0
_halt:
  j _halt
  nop
`);
  const { cpu, bus, bin } = env;
  bus.write32(0x80010400, 0x41);
  runTo(cpu, bin.symbols.branch_site);
  assert.equal(cpu.loadDelay.reg, R.t0);
  assert.equal(cpu.loadDelay.value, 0x41);
  assert.equal(cpu.regs[R.t0], 0, 'load is still in flight at branch_site');
  cpu.hi = 0x11112222;
  cpu.lo = 0x33334444;
  cpu.cop0[R3000A_COP0.EPC] = 0x55556666;
  const savedLoad = cpu.saveState();
  assert.equal(savedLoad.loadDelay.reg, R.t0);
  assert.equal(savedLoad.loadDelay.value, 0x41);

  const restoredLoad = new R3000A(bus);
  restoredLoad.loadState(savedLoad);
  assert.equal(restoredLoad.pc, bin.symbols.branch_site);
  assert.equal(restoredLoad.hi, 0x11112222);
  assert.equal(restoredLoad.lo, 0x33334444);
  assert.equal(restoredLoad.cop0[R3000A_COP0.EPC], 0x55556666);
  assert.deepEqual(restoredLoad.loadDelay, { reg: R.t0, value: 0x41 });
  runTo(restoredLoad, bin.symbols._halt);
  assert.equal(restoredLoad.regs[R.t0], 0x41);
  assert.equal(restoredLoad.regs[R.t1], 0x42);
  assert.equal(restoredLoad.regs[R.t2], 0x82);

  // Snapshot in the branch delay slot (pendingBranch active, load committed).
  cpu.cop0[R3000A_COP0.CAUSE] = 0;
  cpu.step(); // execute branch
  assert.deepEqual(cpu.pendingBranch, { taken: true, target: bin.symbols.target });
  assert.equal(cpu.loadDelay.reg, 0);
  const savedBranch = cpu.saveState();
  assert.equal(savedBranch.pendingBranch.target, bin.symbols.target);
  runTo(cpu, bin.symbols._halt);
  const expectedFinalCycles = cpu.cycles;
  const expectedFinalInstructions = cpu.instructions;
  const restoredBranch = new R3000A(bus);
  restoredBranch.loadState(savedBranch);
  assert.equal(restoredBranch.pc, bin.symbols.branch_site + 4);
  runTo(restoredBranch, bin.symbols._halt);
  assert.equal(restoredBranch.regs[R.t0], 0x41);
  assert.equal(restoredBranch.regs[R.t1], 0x42);
  assert.equal(restoredBranch.regs[R.t2], 0x82);
  assert.equal(restoredBranch.cycles, expectedFinalCycles);
  assert.equal(restoredBranch.instructions, expectedFinalInstructions);
});
