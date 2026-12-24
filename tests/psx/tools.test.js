import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assembleMips,
  parseHex,
  formatHex,
  parseRegister,
  evaluateExpression,
} from '../../systems/psx/tools/asm-mips.js';

test('Round 38 PSX assembler: .equ, .org, .word, labels, pseudo instructions and encoding', () => {
  const bin = assembleMips(`
.equ VALUE, 0x1234
_start:
  nop
  li $t0, VALUE
  la $t1, target
  b target
  nop
  .word VALUE, 0xdeadbeef
target:
  addiu $t2, $zero, -1
  rfe
`, { origin: 0x80010000, title: 'unit test' });
  assert.equal(bin.origin, 0x80010000);
  assert.equal(bin.symbols._start, 0x80010000);
  assert.equal(bin.symbols.target, 0x80010024);
  assert.equal(bin.entry, 0x80010000);
  assert.equal(bin.words.length, 11);
  assert.equal(bin.words[0], 0x00000000, 'nop');
  assert.equal(bin.words[1], 0x3c080000, 'lui $t0, 0');
  assert.equal(bin.words[2], 0x35081234, 'ori $t0, $t0, 0x1234');
  assert.equal(bin.words[3], 0x3c098001, 'la high half');
  assert.equal(bin.words[4], 0x35290024, 'la low half');
  assert.equal(bin.words[5], 0x10000003, 'b target: beq $zero,$zero,+3');
  assert.equal(bin.words[6], 0x00000000, 'delay slot nop');
  assert.equal(bin.words[7], 0x00001234);
  assert.equal(bin.words[8], 0xdeadbeef);
  assert.equal(bin.words[9], 0x240affff, 'addiu $t2, $zero, -1');
  assert.equal(bin.words[10], 0x42000010, 'rfe');
  assert.match(bin.hex, /^# unit test\n@80010000\n00000000\n/m);
  const parsed = parseHex(bin.hex);
  assert.equal(parsed.origin, bin.origin);
  assert.deepEqual(parsed.words, bin.words);
});

test('Round 38 PSX assembler: formatHex/parseHex and expression/register helpers', () => {
  const text = formatHex({ origin: 0x80000000, words: [0x08000010, 0x00000000] }, { title: 'x' });
  assert.equal(text, '# x\n@80000000\n08000010\n00000000\n');
  const parsed = parseHex('; comment\n@00001000\n12345678 deadbeef # tail\n\n');
  assert.deepEqual(parsed, { origin: 0x1000, words: [0x12345678, 0xdeadbeef] });
  assert.equal(formatHex(parsed), '@00001000\n12345678\ndeadbeef\n');
  assert.equal(parseHex('@0\nffffffff\n').words[0], 0xffffffff);
  assert.equal(parseRegister('$RA'), 31);
  assert.equal(parseRegister('$zero'), 0);
  assert.equal(parseRegister('$s8'), 30);
  assert.equal(parseRegister('$12'), 12);
  assert.equal(evaluateExpression('1 + 2 * 3 << 1', new Map()), 14);
  assert.equal(evaluateExpression('(1 | 2) & 7', new Map()), 3);
  const symbols = new Map([['foo', 0x1000]]);
  assert.equal(evaluateExpression('foo + 4', symbols), 0x1004);
});

test('Round 38 PSX assembler: rejects malformed source and hex', () => {
  assert.throws(() => assembleMips('bogus $t0'), /Unknown instruction/);
  assert.throws(() => assembleMips('add $t0, $t1'), /expects 3/);
  assert.throws(() => assembleMips('add $99, $t0, $t1'), /Unknown register/);
  assert.throws(() => assembleMips('x:\nx:\n nop'), /Duplicate label/);
  assert.throws(() => assembleMips('j missing'), /Unknown symbol/);
  assert.throws(() => assembleMips('.org 0x1\nnop', { origin: 0x80010000 }), /before origin/);
  assert.throws(() => assembleMips('lw $t0, 0x10000($zero)'), /out of range/);
  assert.throws(() => parseHex('@xyz\n00000000'), /Bad origin/);
  assert.throws(() => parseHex('@0\nzzzz'), /Bad hex word/);
  assert.throws(() => evaluateExpression('1 +', new Map()), /Unexpected end/);
});
