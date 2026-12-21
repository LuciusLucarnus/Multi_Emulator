import test from 'node:test';
import assert from 'node:assert/strict';

import { disassembleSm83, disassembleAroundSm83 } from '../src/gb-disasm.js';

const hex = (bytes) => bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');

function decodeAt(bytes, address = 0x100) {
  return disassembleSm83((a) => bytes[a - address] ?? 0xff, address);
}

function decodeBytesAt(address, bytes) {
  return disassembleSm83((a) => bytes[(a - address) & 0xffff] ?? 0xff, address);
}

function decodeAll(bytes, start = 0) {
  const read = (a) => bytes[a] ?? 0xff;
  const out = [];
  let pc = start;
  while (pc < start + bytes.length) {
    const line = disassembleSm83(read, pc);
    assert.equal(line.address, pc);
    assert.equal(line.length, line.bytes.length);
    assert.equal(line.bytes[0], read(pc));
    assert.ok(line.length >= 1 && line.length <= 3);
    out.push(line.text);
    pc += line.length;
  }
  return out;
}

test('disassembleSm83 decodes representative base opcodes of every group', () => {
  const cases = [
    [[0x00], 'NOP'],
    [[0x01, 0x34, 0x12], 'LD BC,$1234'],
    [[0x08, 0x00, 0xc0], 'LD ($C000),SP'],
    [[0x10, 0x00], 'STOP'],
    [[0x18, 0xfe], 'JR $0100'],
    [[0x20, 0x02], 'JR NZ,$0104'],
    [[0x28, 0x02], 'JR Z,$0104'],
    [[0x30, 0x02], 'JR NC,$0104'],
    [[0x38, 0x02], 'JR C,$0104'],
    [[0x31, 0xfe, 0xff], 'LD SP,$FFFE'],
    [[0x09], 'ADD HL,BC'],
    [[0x19], 'ADD HL,DE'],
    [[0x29], 'ADD HL,HL'],
    [[0x39], 'ADD HL,SP'],
    [[0x02], 'LD (BC),A'],
    [[0x12], 'LD (DE),A'],
    [[0x22], 'LD (HL+),A'],
    [[0x32], 'LD (HL-),A'],
    [[0x0a], 'LD A,(BC)'],
    [[0x1a], 'LD A,(DE)'],
    [[0x2a], 'LD A,(HL+)'],
    [[0x3a], 'LD A,(HL-)'],
    [[0x03], 'INC BC'],
    [[0x13], 'INC DE'],
    [[0x23], 'INC HL'],
    [[0x33], 'INC SP'],
    [[0x0b], 'DEC BC'],
    [[0x1b], 'DEC DE'],
    [[0x2b], 'DEC HL'],
    [[0x3b], 'DEC SP'],
    [[0x04], 'INC B'],
    [[0x34], 'INC (HL)'],
    [[0x3c], 'INC A'],
    [[0x05], 'DEC B'],
    [[0x35], 'DEC (HL)'],
    [[0x3d], 'DEC A'],
    [[0x06, 0x42], 'LD B,$42'],
    [[0x36, 0x99], 'LD (HL),$99'],
    [[0x3e, 0x05], 'LD A,$05'],
    [[0x07], 'RLCA'],
    [[0x0f], 'RRCA'],
    [[0x17], 'RLA'],
    [[0x1f], 'RRA'],
    [[0x27], 'DAA'],
    [[0x2f], 'CPL'],
    [[0x37], 'SCF'],
    [[0x3f], 'CCF'],
    [[0x76], 'HALT'],
    [[0x40], 'LD B,B'],
    [[0x41], 'LD B,C'],
    [[0x77], 'LD (HL),A'],
    [[0x7e], 'LD A,(HL)'],
    [[0x7f], 'LD A,A'],
    [[0x80], 'ADD A,B'],
    [[0x86], 'ADD A,(HL)'],
    [[0x88], 'ADC A,B'],
    [[0x90], 'SUB B'],
    [[0x96], 'SUB (HL)'],
    [[0x98], 'SBC A,B'],
    [[0xa0], 'AND B'],
    [[0xa8], 'XOR B'],
    [[0xb0], 'OR B'],
    [[0xb8], 'CP B'],
    [[0xbe], 'CP (HL)'],
    [[0xc6, 0x12], 'ADD A,$12'],
    [[0xce, 0x12], 'ADC A,$12'],
    [[0xd6, 0x12], 'SUB $12'],
    [[0xde, 0x12], 'SBC A,$12'],
    [[0xe6, 0x12], 'AND $12'],
    [[0xee, 0x12], 'XOR $12'],
    [[0xf6, 0x12], 'OR $12'],
    [[0xfe, 0x12], 'CP $12'],
    [[0xc0], 'RET NZ'],
    [[0xc8], 'RET Z'],
    [[0xd0], 'RET NC'],
    [[0xd8], 'RET C'],
    [[0xc9], 'RET'],
    [[0xd9], 'RETI'],
    [[0xe0, 0x40], 'LDH ($40),A'],
    [[0xf0, 0x80], 'LDH A,($80)'],
    [[0xe8, 0xf8], 'ADD SP,-8'],
    [[0xe8, 0x08], 'ADD SP,8'],
    [[0xf8, 0xf0], 'LD HL,SP-16'],
    [[0xf8, 0x10], 'LD HL,SP+16'],
    [[0xf9], 'LD SP,HL'],
    [[0xe9], 'JP HL'],
    [[0xc1], 'POP BC'],
    [[0xd1], 'POP DE'],
    [[0xe1], 'POP HL'],
    [[0xf1], 'POP AF'],
    [[0xc5], 'PUSH BC'],
    [[0xd5], 'PUSH DE'],
    [[0xe5], 'PUSH HL'],
    [[0xf5], 'PUSH AF'],
    [[0xc2, 0x34, 0x12], 'JP NZ,$1234'],
    [[0xca, 0x34, 0x12], 'JP Z,$1234'],
    [[0xd2, 0x34, 0x12], 'JP NC,$1234'],
    [[0xda, 0x34, 0x12], 'JP C,$1234'],
    [[0xc3, 0x34, 0x12], 'JP $1234'],
    [[0xc4, 0x34, 0x12], 'CALL NZ,$1234'],
    [[0xcc, 0x34, 0x12], 'CALL Z,$1234'],
    [[0xd4, 0x34, 0x12], 'CALL NC,$1234'],
    [[0xdc, 0x34, 0x12], 'CALL C,$1234'],
    [[0xcd, 0x34, 0x12], 'CALL $1234'],
    [[0xe2], 'LD ($FF00+C),A'],
    [[0xf2], 'LD A,($FF00+C)'],
    [[0xea, 0x00, 0xc0], 'LD ($C000),A'],
    [[0xfa, 0x00, 0xc0], 'LD A,($C000)'],
    [[0xc7], 'RST $00'],
    [[0xcf], 'RST $08'],
    [[0xd7], 'RST $10'],
    [[0xef], 'RST $28'],
    [[0xff], 'RST $38'],
    [[0xf3], 'DI'],
    [[0xfb], 'EI'],
  ];
  for (const [bytes, expected] of cases) {
    const line = decodeAt(bytes);
    const label = `bytes [${hex(bytes)}]`;
    assert.equal(line.text, expected, label);
    assert.equal(line.length, bytes.length, label);
    assert.deepEqual(line.bytes, bytes, label);
    assert.equal(line.address, 0x100, label);
  }
});

test('disassembleSm83 decodes all 256 CB-prefixed opcodes', () => {
  const cases = [
    [0x00, 'RLC B'],
    [0x01, 'RLC C'],
    [0x06, 'RLC (HL)'],
    [0x0f, 'RRC A'],
    [0x0e, 'RRC (HL)'],
    [0x17, 'RL A'],
    [0x1f, 'RR A'],
    [0x20, 'SLA B'],
    [0x28, 'SRA B'],
    [0x30, 'SWAP B'],
    [0x38, 'SRL B'],
    [0x40, 'BIT 0,B'],
    [0x46, 'BIT 0,(HL)'],
    [0x7c, 'BIT 7,H'],
    [0x80, 'RES 0,B'],
    [0x8e, 'RES 1,(HL)'],
    [0xbe, 'RES 7,(HL)'],
    [0xc0, 'SET 0,B'],
    [0xfe, 'SET 7,(HL)'],
    [0xff, 'SET 7,A'],
  ];
  for (const [cb, expected] of cases) {
    const line = decodeAt([0xcb, cb], 0x200);
    assert.equal(line.text, expected, `CB ${hex([cb])}`);
    assert.equal(line.length, 2);
    assert.deepEqual(line.bytes, [0xcb, cb]);
  }
  for (let cb = 0; cb < 256; cb++) {
    const line = decodeAt([0xcb, cb], 0x400);
    assert.equal(line.length, 2);
    assert.deepEqual(line.bytes, [0xcb, cb]);
    assert.equal(line.text, disassembleSm83((a) => [0xcb, cb][a] ?? 0, 0).text);
    assert.match(line.text, /^(RLC|RRC|RL|RR|SLA|SRA|SWAP|SRL|BIT|RES|SET) /);
  }
});

test('disassembleSm83 marks undefined opcodes as one-byte DB and wraps at 0xFFFF', () => {
  const illegal = [0xd3, 0xdb, 0xdd, 0xe3, 0xe4, 0xeb, 0xec, 0xed, 0xf4, 0xfc, 0xfd];
  for (const op of illegal) {
    const line = decodeAt([op], 0x150);
    assert.equal(line.text, `DB $${op.toString(16).toUpperCase()}`);
    assert.equal(line.length, 1);
    assert.deepEqual(line.bytes, [op]);
    assert.equal(line.address, 0x150);
  }
  // The real opcode table has no undefined entry among the defined groups.
  assert.ok(!decodeAll(new Uint8Array(256).fill(0x00)).some((text) => text.startsWith('DB ')));

  // Operand bytes read from the wrapped address space.
  const read = (a) => (a === 0xffff ? 0xc3 : a === 0x0000 ? 0x34 : 0x12);
  const jp = disassembleSm83(read, 0xffff);
  assert.equal(jp.address, 0xffff);
  assert.equal(jp.text, 'JP $1234');
  assert.deepEqual(jp.bytes, [0xc3, 0x34, 0x12]);
  const cb = disassembleSm83((a) => (a === 0xffff ? 0xcb : 0x07), 0xffff);
  assert.equal(cb.text, 'RLC A');
  assert.deepEqual(cb.bytes, [0xcb, 0x07]);
});

test('disassembleSm83 computes relative jump targets for forward and backward branches', () => {
  // JR at $0150 with +5 -> $0157; JR NZ at $0152 with -7 -> $014D; JR at $0000 with -2 -> $0000.
  assert.equal(decodeBytesAt(0x0150, [0x18, 0x05]).text, 'JR $0157');
  assert.equal(decodeBytesAt(0x0152, [0x20, 0xf9]).text, 'JR NZ,$014D');
  assert.equal(decodeBytesAt(0x0000, [0x18, 0xfe]).text, 'JR $0000');
  assert.equal(decodeBytesAt(0x0ff0, [0x18, 0x7f]).text, 'JR $1071');
  assert.equal(decodeBytesAt(0x0000, [0x38, 0x80]).text, 'JR C,$FF82');
});

test('decodeAll walks mixed code without losing alignment', () => {
  const bytes = [
    0x00, // NOP
    0x3e, 0x05, // LD A,$05
    0xea, 0x00, 0xc0, // LD ($C000),A
    0x22, // LD (HL+),A
    0x2a, // LD A,(HL+)
    0x18, 0xfe, // JR $000D
    0x20, 0x02, // JR NZ,$0013
    0xcd, 0x34, 0x12, // CALL $1234
    0xc9, // RET
    0xd3, // DB $D3
    0xf3, // DI
    0x76, // HALT
    0xcb, 0x7c, // BIT 7,H
    0xcb, 0x46, // BIT 0,(HL)
  ];
  assert.deepEqual(decodeAll(bytes), [
    'NOP',
    'LD A,$05',
    'LD ($C000),A',
    'LD (HL+),A',
    'LD A,(HL+)',
    'JR $0008',
    'JR NZ,$000E',
    'CALL $1234',
    'RET',
    'DB $D3',
    'DI',
    'HALT',
    'BIT 7,H',
    'BIT 0,(HL)',
  ]);
});

test('disassembleAroundSm83 returns a window above and after PC', () => {
  // Code at $0150: LD A,$05 / LD ($C000),A / JR $0155 / NOP / NOP / ...
  const bytes = [0x3e, 0x05, 0xea, 0x00, 0xc0, 0x18, 0xfe, 0x00, 0x00, 0x00];
  const mem = new Uint8Array(0x10000).fill(0x00); // NOP sled before and after
  mem.set(bytes, 0x0150);
  const read = (a) => mem[a & 0xffff];

  const lines = disassembleAroundSm83(read, 0x0152, 2, 2);
  assert.equal(lines[0].address, 0x014f);
  assert.deepEqual(
    lines.map((l) => `${l.address.toString(16)}:${l.text}`),
    ['14f:NOP', '150:LD A,$05', '152:LD ($C000),A', '155:JR $0155', '157:NOP'],
  );
  assert.ok(lines.every((l) => l.length === l.bytes.length && l.address >= 0));
  for (let i = 1; i < lines.length; i++) {
    assert.equal(lines[i].address, lines[i - 1].address + lines[i - 1].length);
  }

  // before = 0 starts exactly at PC.
  const fromPc = disassembleAroundSm83(read, 0x0152, 0, 2);
  assert.equal(fromPc[0].address, 0x0152);
  assert.equal(fromPc[0].text, 'LD ($C000),A');
  assert.equal(fromPc[1].address, 0x0155);
  assert.equal(fromPc[2].address, 0x0157);
  assert.equal(fromPc.length, 3);

  // Default arguments: 3 before, 9 after. The scan starts far away and keeps
  // the earliest of the equally long decodings (3 instructions from $0150).
  const defaults = disassembleAroundSm83(read, 0x0157, undefined, undefined);
  assert.equal(defaults.length, 3 + 1 + 9);
  assert.ok(defaults.some((l) => l.address === 0x0157 && l.text === 'NOP'));
  assert.equal(defaults[0].address, 0x0150);
  assert.equal(defaults[0].text, 'LD A,$05');
});

test('disassembleAroundSm83 scans back up to 24 bytes and picks the best boundary', () => {
  const mem = new Uint8Array(0x10000).fill(0xff);
  // $0100: JP $0200 (3 bytes), $0103: LD A,$42 (2), $0105: NOP (1)
  mem.set([0xc3, 0x00, 0x02, 0x3e, 0x42, 0x00], 0x0100);
  const read = (a) => mem[a & 0xffff];

  // Both $0100 (JP + LD A) and $0102 (LD (BC),A + LD A) land on $0105
  // with at most two instructions; the scan starts far away and keeps the
  // earliest start among equally long decodings.
  const lines = disassembleAroundSm83(read, 0x0105, 2, 0);
  assert.deepEqual(
    lines.map((l) => `${l.address.toString(16)}:${l.text}`),
    ['100:JP $0200', '103:LD A,$42', '105:NOP'],
  );

  // 24-byte scan limit: eight 3-byte LD (a16),A instructions fill exactly 24
  // bytes before the target; the window starts 24 bytes below PC.
  const spaced = new Uint8Array(0x10000).fill(0x00);
  for (let i = 1; i <= 8; i++) spaced.set([0xea, 0x00, 0xc0], 0x0300 - 3 * i);
  const spacedRead = (a) => spaced[a & 0xffff];
  const window = disassembleAroundSm83(spacedRead, 0x0300, 8, 0);
  assert.equal(window[0].address, 0x0300 - 24);
  assert.equal(window.length, 8 + 1);
  assert.deepEqual(
    window.map((l) => l.text),
    [...Array(8).fill('LD ($C000),A'), 'NOP'],
  );
});

test('disassembleAroundSm83 never wraps below address 0 and clamps before/after', () => {
  const mem = new Uint8Array(0x10000).fill(0x00); // all NOPs
  const read = (a) => mem[a & 0xffff];

  const atZero = disassembleAroundSm83(read, 0x0000, 5, 3);
  assert.equal(atZero[0].address, 0);
  assert.equal(atZero.length, 1 + 3);

  const nearZero = disassembleAroundSm83(read, 0x0002, 8, 1);
  assert.equal(nearZero[0].address, 0);
  assert.deepEqual(nearZero.slice(0, 4).map((l) => l.address), [0, 1, 2, 3]);

  // before is clamped to 8, after to 32.
  const clamped = disassembleAroundSm83(read, 0x0400, 100, 100);
  assert.equal(clamped.length, 8 + 1 + 32);
  assert.equal(clamped[0].address, 0x0400 - 8);
  assert.equal(clamped[clamped.length - 1].address, 0x0400 + 32);
});
