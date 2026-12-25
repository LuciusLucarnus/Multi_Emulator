#!/usr/bin/env node
/**
 * Minimal two-pass MIPS I assembler for PolyCore's own PSX test binaries.
 *
 * Output is a small hex format: an optional `@AAAAAAAA` origin line and one
 * 32-bit little-endian instruction word per line (8 hex digits). It supports
 * the MIPS I integer instructions used by the R3000A core, labels, `.org`,
 * `.word`, `.equ`, and a few pseudo instructions (`nop`, `move`, `li`, `la`,
 * `b`, `bal`). It is a test/build helper, not a general-purpose assembler.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const REGISTER_ALIASES = {
  zero: 0, at: 1, v0: 2, v1: 3,
  a0: 4, a1: 5, a2: 6, a3: 7,
  t0: 8, t1: 9, t2: 10, t3: 11, t4: 12, t5: 13, t6: 14, t7: 15,
  s0: 16, s1: 17, s2: 18, s3: 19, s4: 20, s5: 21, s6: 22, s7: 23,
  t8: 24, t9: 25, k0: 26, k1: 27, gp: 28, sp: 29, fp: 30, s8: 30, ra: 31,
};

export const REGISTER_NAMES = Object.freeze([
  '$zero', '$at', '$v0', '$v1', '$a0', '$a1', '$a2', '$a3',
  '$t0', '$t1', '$t2', '$t3', '$t4', '$t5', '$t6', '$t7',
  '$s0', '$s1', '$s2', '$s3', '$s4', '$s5', '$s6', '$s7',
  '$t8', '$t9', '$k0', '$k1', '$gp', '$sp', '$fp', '$ra',
]);

export function parseRegister(text, context = '') {
  const token = String(text).trim().toLowerCase();
  if (!/^\$[a-z0-9]+$/.test(token)) {
    throw new SyntaxError(`Expected register at ${context || 'operand'}: '${text}'`);
  }
  const name = token.slice(1);
  if (/^\d+$/.test(name)) {
    const number = Number(name);
    if (number >= 0 && number <= 31) return number;
  } else if (Object.prototype.hasOwnProperty.call(REGISTER_ALIASES, name)) {
    return REGISTER_ALIASES[name];
  }
  throw new SyntaxError(`Unknown register '${text}'${context ? ` at ${context}` : ''}`);
}

function formatRegister(index) {
  return REGISTER_NAMES[index] ?? `$${index}`;
}

function tokenizeExpression(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const two = text.slice(i, i + 2);
    if (two === '<<' || two === '>>') {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }
    if ('+-*/%|&^~()'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === '$' && /[0-9a-fA-F]/.test(text[i + 1] ?? '')) {
      let j = i + 1;
      while (j < text.length && /[0-9a-fA-F]/.test(text[j])) j++;
      tokens.push({ type: 'number', value: parseInt(text.slice(i + 1, j), 16) });
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i;
      if (text.slice(i, i + 2).toLowerCase() === '0x') {
        j += 2;
        const start = j;
        while (j < text.length && /[0-9a-fA-F]/.test(text[j])) j++;
        if (j === start) throw new SyntaxError(`Bad hex number in '${text}'`);
        tokens.push({ type: 'number', value: parseInt(text.slice(start, j), 16) });
      } else {
        while (j < text.length && /[0-9]/.test(text[j])) j++;
        tokens.push({ type: 'number', value: parseInt(text.slice(i, j), 10) });
      }
      i = j;
      continue;
    }
    if (/[A-Za-z_.]/.test(ch)) {
      let j = i + 1;
      while (j < text.length && /[A-Za-z0-9_.]/.test(text[j])) j++;
      tokens.push({ type: 'symbol', value: text.slice(i, j) });
      i = j;
      continue;
    }
    if (ch === "'" && text[i + 2] === "'") {
      tokens.push({ type: 'number', value: text.charCodeAt(i + 1) });
      i += 3;
      continue;
    }
    throw new SyntaxError(`Unexpected character '${ch}' in expression '${text}'`);
  }
  return tokens;
}

/** Small safe expression evaluator (numbers, symbols, + - * / shifts, | & ^ ~). */
export function evaluateExpression(text, symbols, strict = true) {
  const tokens = tokenizeExpression(String(text));
  let index = 0;
  const peek = () => tokens[index];
  const consume = (value = null) => {
    const token = tokens[index];
    if (value !== null && (!token || token.value !== value)) {
      throw new SyntaxError(`Expected '${value}' in expression '${text}'`);
    }
    index++;
    return token;
  };
  const primary = () => {
    const token = peek();
    if (!token) throw new SyntaxError(`Unexpected end of expression '${text}'`);
    if (token.type === 'number') {
      index++;
      return token.value;
    }
    if (token.type === 'symbol') {
      index++;
      if (symbols.has(token.value)) return symbols.get(token.value);
      if (strict) throw new SyntaxError(`Unknown symbol '${token.value}' in expression '${text}'`);
      return 0;
    }
    if (token.value === '(') {
      consume('(');
      const value = parseOr();
      consume(')');
      return value;
    }
    if (token.value === '+' || token.value === '-' || token.value === '~') {
      index++;
      const value = primary();
      if (token.value === '+') return value;
      if (token.value === '-') return -value;
      return ~value;
    }
    throw new SyntaxError(`Unexpected token '${token.value}' in expression '${text}'`);
  };
  const parseMul = () => {
    let value = primary();
    while (peek() && ['*', '/', '%'].includes(peek().value)) {
      const op = consume().value;
      const rhs = primary();
      if (op === '*') value *= rhs;
      else if (op === '/') value = Math.trunc(value / rhs);
      else value %= rhs;
    }
    return value;
  };
  const parseAdd = () => {
    let value = parseMul();
    while (peek() && ['+', '-'].includes(peek().value)) {
      const op = consume().value;
      const rhs = parseMul();
      value = op === '+' ? value + rhs : value - rhs;
    }
    return value;
  };
  const parseShift = () => {
    let value = parseAdd();
    while (peek() && ['<<', '>>'].includes(peek().value)) {
      const op = consume().value;
      const rhs = parseAdd();
      value = op === '<<' ? value << rhs : value >> rhs;
    }
    return value;
  };
  const parseAnd = () => {
    let value = parseShift();
    while (peek() && peek().value === '&') {
      consume();
      value &= parseShift();
    }
    return value;
  };
  const parseXor = () => {
    let value = parseAnd();
    while (peek() && peek().value === '^') {
      consume();
      value ^= parseAnd();
    }
    return value;
  };
  const parseOr = () => {
    let value = parseXor();
    while (peek() && peek().value === '|') {
      consume();
      value |= parseXor();
    }
    return value;
  };
  const result = parseOr();
  if (index !== tokens.length) {
    throw new SyntaxError(`Unexpected token '${tokens[index].value}' in expression '${text}'`);
  }
  return result;
}

function splitTopLevel(text, separator = ',') {
  const parts = [];
  let depth = 0;
  let current = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === separator && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim() !== '' || text.includes(separator)) parts.push(current.trim());
  return parts.map((part) => part.trim()).filter((part) => part !== '');
}

function encodeR(rs, rt, rd, sa, funct) {
  return (((0 << 26) | ((rs & 31) << 21) | ((rt & 31) << 16) | ((rd & 31) << 11) |
    ((sa & 31) << 6) | (funct & 0x3f)) >>> 0);
}

function encodeI(opcode, rs, rt, immediate) {
  return ((((opcode & 0x3f) << 26) | ((rs & 31) << 21) | ((rt & 31) << 16) |
    (immediate & 0xffff)) >>> 0);
}

function encodeJ(opcode, target) {
  if ((target & 3) !== 0) throw new RangeError(`Jump target 0x${(target >>> 0).toString(16)} is not word-aligned`);
  return ((((opcode & 0x3f) << 26) | ((target >>> 2) & 0x03ffffff)) >>> 0);
}

function checkImmediate(value, min, max, name, lineNo) {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`Immediate out of range for ${name} on line ${lineNo}: ${value}`);
  }
  return value;
}

const R_THREE = {
  add: 0x20, addu: 0x21, sub: 0x22, subu: 0x23,
  and: 0x24, or: 0x25, xor: 0x26, nor: 0x27,
  slt: 0x2a, sltu: 0x2b,
};
const R_SHIFT = { sll: 0x00, srl: 0x02, sra: 0x03 };
const R_SHIFTV = { sllv: 0x04, srlv: 0x06, srav: 0x07 };
const R_MULDIV = { mult: 0x18, multu: 0x19, div: 0x1a, divu: 0x1b };
const I_ALU = { addi: 0x08, addiu: 0x09, slti: 0x0a, sltiu: 0x0b, andi: 0x0c, ori: 0x0d, xori: 0x0e };
const I_LOAD = { lb: 0x20, lh: 0x21, lwl: 0x22, lw: 0x23, lbu: 0x24, lhu: 0x25, lwr: 0x26, lwc2: 0x32 };
const I_STORE = { sb: 0x28, sh: 0x29, swl: 0x2a, sw: 0x2b, swr: 0x2e, swc2: 0x3a };
const I_BRANCH = { beq: 0x04, bne: 0x05, blez: 0x06, bgtz: 0x07 };
const I_REGIMM = { bltz: 0x00, bgez: 0x01, bltzal: 0x10, bgezal: 0x11 };

function parseMemOperand(text, lineNo) {
  const match = text.match(/^(.*)\(([^()]+)\)\s*$/);
  if (!match) throw new SyntaxError(`Bad memory operand on line ${lineNo}: '${text}'`);
  const offsetText = match[1].trim();
  return {
    offsetText: offsetText === '' ? '0' : offsetText,
    base: parseRegister(match[2], `line ${lineNo}`),
  };
}

function encodeInstruction(mnemonic, operands, address, symbols, lineNo) {
  const name = mnemonic.toLowerCase();
  const requireOps = (count) => {
    if (operands.length !== count) {
      throw new SyntaxError(`'${name}' expects ${count} operands on line ${lineNo}`);
    }
  };
  const value = (expr, min, max, label) => checkImmediate(
    evaluateExpression(expr, symbols, true), min, max, label, lineNo,
  );
  const reg = (index) => parseRegister(operands[index], `line ${lineNo}`);

  if (name === 'nop') {
    requireOps(0);
    return [0];
  }
  if (name === 'move') {
    requireOps(2);
    return [encodeR(reg(1), 0, reg(0), 0, 0x21)];
  }
  if (name === 'li' || name === 'la') {
    requireOps(2);
    const rt = reg(0);
    const imm = evaluateExpression(operands[1], symbols, true) >>> 0;
    return [
      encodeI(0x0f, 0, rt, (imm >>> 16) & 0xffff),
      encodeI(0x0d, rt, rt, imm & 0xffff),
    ];
  }
  if (name === 'b' || name === 'bal') {
    requireOps(1);
    const target = evaluateExpression(operands[0], symbols, true) >>> 0;
    const offset = (target - ((address + 4) >>> 0)) >> 2;
    checkImmediate(offset, -32768, 32767, name, lineNo);
    if (name === 'b') return [encodeI(0x04, 0, 0, offset & 0xffff)];
    return [encodeI(0x01, 0, 0x11, offset & 0xffff)];
  }
  if (Object.prototype.hasOwnProperty.call(R_THREE, name)) {
    requireOps(3);
    return [encodeR(reg(1), reg(2), reg(0), 0, R_THREE[name])];
  }
  if (Object.prototype.hasOwnProperty.call(R_SHIFT, name)) {
    requireOps(3);
    const sa = value(operands[2], 0, 31, name);
    return [encodeR(0, reg(1), reg(0), sa, R_SHIFT[name])];
  }
  if (Object.prototype.hasOwnProperty.call(R_SHIFTV, name)) {
    requireOps(3);
    return [encodeR(reg(2), reg(1), reg(0), 0, R_SHIFTV[name])];
  }
  if (Object.prototype.hasOwnProperty.call(R_MULDIV, name)) {
    requireOps(2);
    return [encodeR(reg(0), reg(1), 0, 0, R_MULDIV[name])];
  }
  if (name === 'mfhi' || name === 'mflo') {
    requireOps(1);
    return [encodeR(0, 0, reg(0), 0, name === 'mfhi' ? 0x10 : 0x12)];
  }
  if (name === 'mthi' || name === 'mtlo') {
    requireOps(1);
    return [encodeR(reg(0), 0, 0, 0, name === 'mthi' ? 0x11 : 0x13)];
  }
  if (name === 'jr') {
    requireOps(1);
    return [encodeR(reg(0), 0, 0, 0, 0x08)];
  }
  if (name === 'jalr') {
    if (operands.length === 1) return [encodeR(reg(0), 0, 31, 0, 0x09)];
    requireOps(2);
    return [encodeR(reg(1), 0, reg(0), 0, 0x09)];
  }
  if (name === 'syscall' || name === 'break') {
    if (operands.length !== 0) throw new SyntaxError(`'${name}' takes no operands on line ${lineNo}`);
    return [encodeR(0, 0, 0, 0, name === 'syscall' ? 0x0c : 0x0d)];
  }
  if (name === 'lui') {
    requireOps(2);
    const imm = value(operands[1], 0, 0xffff, name);
    return [encodeI(0x0f, 0, reg(0), imm)];
  }
  if (Object.prototype.hasOwnProperty.call(I_ALU, name)) {
    requireOps(3);
    const rt = reg(0);
    const rs = reg(1);
    const isLogical = name === 'andi' || name === 'ori' || name === 'xori';
    const imm = isLogical
      ? value(operands[2], 0, 0xffff, name)
      : value(operands[2], -32768, 65535, name);
    return [encodeI(I_ALU[name], rs, rt, imm & 0xffff)];
  }
  if (Object.prototype.hasOwnProperty.call(I_LOAD, name)) {
    requireOps(2);
    const rt = reg(0);
    const { offsetText, base } = parseMemOperand(operands[1], lineNo);
    const offset = value(offsetText, -32768, 32767, name);
    return [encodeI(I_LOAD[name], base, rt, offset & 0xffff)];
  }
  if (Object.prototype.hasOwnProperty.call(I_STORE, name)) {
    requireOps(2);
    const rt = reg(0);
    const { offsetText, base } = parseMemOperand(operands[1], lineNo);
    const offset = value(offsetText, -32768, 32767, name);
    return [encodeI(I_STORE[name], base, rt, offset & 0xffff)];
  }
  if (Object.prototype.hasOwnProperty.call(I_BRANCH, name)) {
    const targetOperand = name === 'beq' || name === 'bne' ? 2 : 1;
    requireOps(targetOperand + 1);
    const rs = reg(0);
    const rt = name === 'beq' || name === 'bne' ? reg(1) : 0;
    const target = evaluateExpression(operands[targetOperand], symbols, true) >>> 0;
    const offset = (target - ((address + 4) >>> 0)) >> 2;
    if (((target - ((address + 4) >>> 0)) & 3) !== 0) {
      throw new RangeError(`Branch target not word-aligned on line ${lineNo}`);
    }
    checkImmediate(offset, -32768, 32767, name, lineNo);
    return [encodeI(I_BRANCH[name], rs, rt, offset & 0xffff)];
  }
  if (Object.prototype.hasOwnProperty.call(I_REGIMM, name)) {
    requireOps(2);
    const rs = reg(0);
    const target = evaluateExpression(operands[1], symbols, true) >>> 0;
    const offset = (target - ((address + 4) >>> 0)) >> 2;
    if (((target - ((address + 4) >>> 0)) & 3) !== 0) {
      throw new RangeError(`Branch target not word-aligned on line ${lineNo}`);
    }
    checkImmediate(offset, -32768, 32767, name, lineNo);
    return [encodeI(0x01, rs, I_REGIMM[name], offset & 0xffff)];
  }
  if (name === 'j' || name === 'jal') {
    requireOps(1);
    const target = evaluateExpression(operands[0], symbols, true) >>> 0;
    return [encodeJ(name === 'j' ? 0x02 : 0x03, target)];
  }
  if (name === 'mfc2' || name === 'cfc2' || name === 'mtc2' || name === 'ctc2') {
    requireOps(2);
    const rt = reg(0);
    const rd = reg(1);
    const rs = name === 'mfc2' ? 0x00 : name === 'cfc2' ? 0x02 : name === 'mtc2' ? 0x04 : 0x06;
    return [(((0x12 << 26) | (rs << 21) | (rt << 16) | (rd << 11)) >>> 0)];
  }
  if (name === 'cop2' || name === 'gte') {
    requireOps(1);
    const command = value(operands[0], 0, 0x01ffffff, name);
    return [((0x4a000000 | command) >>> 0)];
  }
  if (name === 'mfc0' || name === 'mtc0') {
    requireOps(2);
    const rt = reg(0);
    const cp0Text = operands[1].trim();
    let rd;
    if (cp0Text.startsWith('$')) {
      const nameLower = cp0Text.toLowerCase();
      const named = {
        $index: 0, $random: 1, $entrylo0: 2, $entrylo1: 3, $context: 4,
        $pagemask: 5, $badvaddr: 8, $entryhi: 10, $status: 12, $sr: 12,
        $cause: 13, $epc: 14, $prid: 15,
      };
      if (Object.prototype.hasOwnProperty.call(named, nameLower)) rd = named[nameLower];
      else rd = parseRegister(cp0Text, `line ${lineNo}`);
    } else {
      rd = value(cp0Text, 0, 31, name);
    }
    const rs = name === 'mfc0' ? 0x00 : 0x04;
    return [(((0x10 << 26) | (rs << 21) | (rt << 16) | (rd << 11)) >>> 0)];
  }
  if (name === 'rfe') {
    requireOps(0);
    return [0x42000010];
  }
  if (name === 'tlbr' || name === 'tlbwi' || name === 'tlbwr' || name === 'tlbp' || name === 'swc') {
    requireOps(0);
    const opcodes = { tlbr: 0x42000001, tlbwi: 0x42000002, tlbwr: 0x42000006, tlbp: 0x42000008, swc: 0x42000018 };
    return [opcodes[name] >>> 0];
  }
  throw new SyntaxError(`Unknown instruction '${mnemonic}' on line ${lineNo}`);
}

function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ';' || ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Assemble MIPS source into `{ origin, words, entry, symbols, hex }`.
 * `origin` is the load address of word 0; `.org` may move forward only.
 */
export function assembleMips(source, options = {}) {
  const origin = (options.origin ?? 0x80010000) >>> 0;
  const symbols = new Map();
  let pc = origin;
  let items = [];
  let firstInstruction = null;
  let order = 0;

  const lines = String(source).split(/\r?\n/);
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const lineNo = lineIndex + 1;
    let line = stripComment(lines[lineIndex]).trim();
    if (line === '') continue;

    // Labels can prefix an instruction or stand alone (multiple allowed).
    for (;;) {
      const labelMatch = line.match(/^([A-Za-z_.][A-Za-z0-9_.]*)\s*:\s*(.*)$/);
      if (!labelMatch) break;
      const label = labelMatch[1];
      if (symbols.has(label)) throw new SyntaxError(`Duplicate label '${label}' on line ${lineNo}`);
      symbols.set(label, pc >>> 0);
      line = labelMatch[2].trim();
      if (line === '') break;
    }
    if (line === '') continue;

    const match = line.match(/^(\.[A-Za-z]+|[A-Za-z][A-Za-z0-9]*)\s*(.*)$/);
    if (!match) throw new SyntaxError(`Cannot parse line ${lineNo}: '${line}'`);
    const head = match[1];
    const rest = match[2].trim();
    if (head.startsWith('.')) {
      const directive = head.toLowerCase();
      if (directive === '.org') {
        const target = evaluateExpression(rest, symbols, true) >>> 0;
        if (target < origin) throw new RangeError(`.org before origin on line ${lineNo}`);
        if ((target & 3) !== 0) throw new RangeError(`.org not word-aligned on line ${lineNo}`);
        if (target < pc) throw new RangeError(`.org moves backwards on line ${lineNo}`);
        pc = target;
        continue;
      }
      if (directive === '.equ') {
        const [name, expr] = splitTopLevel(rest, ',');
        if (!name || expr === undefined) throw new SyntaxError(`Malformed .equ on line ${lineNo}`);
        if (!/^[A-Za-z_.][A-Za-z0-9_.]*$/.test(name)) throw new SyntaxError(`Bad symbol '${name}'`);
        symbols.set(name, evaluateExpression(expr, symbols, true));
        continue;
      }
      if (directive === '.word') {
        const exprs = splitTopLevel(rest, ',');
        if (exprs.length === 0) throw new SyntaxError(`Empty .word on line ${lineNo}`);
        items.push({ kind: 'word', address: pc >>> 0, exprs, lineNo, order: order++ });
        pc = (pc + exprs.length * 4) >>> 0;
        continue;
      }
      throw new SyntaxError(`Unknown directive '${head}' on line ${lineNo}`);
    }

    const mnemonic = head.toLowerCase();
    const operands = rest === '' ? [] : splitTopLevel(rest, ',');
    const wordCount = (mnemonic === 'li' || mnemonic === 'la') ? 2 : 1;
    if (firstInstruction === null) firstInstruction = pc >>> 0;
    items.push({ kind: 'instr', address: pc >>> 0, mnemonic, operands, lineNo, order: order++ });
    pc = (pc + wordCount * 4) >>> 0;
  }

  let maxAddress = origin;
  for (const item of items) {
    const end = item.kind === 'word'
      ? item.address + item.exprs.length * 4
      : item.address + ((item.mnemonic === 'li' || item.mnemonic === 'la') ? 8 : 4);
    if (end > maxAddress) maxAddress = end;
  }
  const totalWords = Math.ceil((maxAddress - origin) / 4);
  const words = new Array(totalWords).fill(0);
  for (const item of items) {
    const offset = (item.address - origin) >>> 0;
    if ((offset & 3) !== 0) throw new RangeError(`Misaligned item on line ${item.lineNo}`);
    const wordIndex = offset / 4;
    if (item.kind === 'word') {
      item.exprs.forEach((expr, i) => {
        words[wordIndex + i] = evaluateExpression(expr, symbols, true) >>> 0;
      });
    } else {
      const encoded = encodeInstruction(item.mnemonic, item.operands, item.address, symbols, item.lineNo);
      encoded.forEach((word, i) => {
        words[wordIndex + i] = word >>> 0;
      });
    }
  }

  const entry = options.entry
    ? (symbols.get(options.entry) ?? evaluateExpression(options.entry, symbols, true)) >>> 0
    : (symbols.get('_start') ?? firstInstruction ?? origin) >>> 0;
  const symbolObject = {};
  for (const [name, value] of symbols.entries()) symbolObject[name] = value >>> 0;
  const binary = { origin: origin >>> 0, words, entry };
  binary.symbols = symbolObject;
  binary.hex = formatHex(binary, { title: options.title });
  return binary;
}

/** Serialize `{ origin, words }` into the PolyCore PSX hex text format. */
export function formatHex(binary, options = {}) {
  const lines = [];
  if (options.title) lines.push(`# ${options.title}`);
  lines.push(`@${(binary.origin >>> 0).toString(16).padStart(8, '0')}`);
  for (const word of binary.words) {
    lines.push((word >>> 0).toString(16).padStart(8, '0'));
  }
  return `${lines.join('\n')}\n`;
}

/** Parse the PolyCore PSX hex text format into `{ origin, words }`. */
export function parseHex(text) {
  let origin = null;
  const words = [];
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.replace(/[#;].*$/, '').trim();
    if (line === '') continue;
    for (const token of line.split(/\s+/)) {
      if (token.startsWith('@')) {
        const value = token.slice(1);
        if (!/^[0-9a-fA-F]{1,8}$/.test(value)) throw new SyntaxError(`Bad origin '${token}'`);
        origin = parseInt(value, 16) >>> 0;
        continue;
      }
      if (!/^[0-9a-fA-F]{1,8}$/.test(token)) throw new SyntaxError(`Bad hex word '${token}'`);
      words.push(parseInt(token, 16) >>> 0);
    }
  }
  return { origin: origin ?? 0, words };
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedDirectly) {
  const args = process.argv.slice(2);
  let origin = 0x80010000;
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--origin') {
      origin = Number(args[++i]) >>> 0;
    } else {
      positional.push(args[i]);
    }
  }
  if (positional.length < 1 || positional.length > 2) {
    console.error('Usage: asm-mips.js [--origin ADDRESS] <input.s> [output.hex]');
    process.exit(1);
  }
  const source = readFileSync(positional[0], 'utf8');
  const binary = assembleMips(source, { origin, title: positional[0] });
  if (positional[1]) writeFileSync(positional[1], binary.hex, 'utf8');
  else process.stdout.write(binary.hex);
}
