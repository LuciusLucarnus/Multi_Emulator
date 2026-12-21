/**
 * Minimal two-pass 6502 assembler for PolyCore test ROMs.
 *
 * Supports the official instruction set (opcode table comes from Cpu6502.js),
 * labels, `.equ`, `.org`, `.byte`, `.word`. Expressions: $hex, 0x hex, %bin,
 * decimal, 'c' (char code), symbols, + - , <sym (low byte), >sym (high byte).
 *
 * This is a build helper for homebrew test ROMs, not a general assembler.
 */
import { OPCODES } from '../systems/nes/Cpu6502.js';

const OP_BY_NAME_MODE = new Map();
for (const op of OPCODES) {
  if (op.official) OP_BY_NAME_MODE.set(`${op.name}:${op.mode}`, op.opcode);
}

const BRANCH_RE = /^B(PL|MI|VC|VS|CC|CS|NE|EQ)$/;

function evaluate(expr, symbols, strict) {
  const s = expr.trim();
  if (s === '') throw new Error('Empty expression');
  let i = 0;
  let total = 0;
  let sign = 1;
  let sawTerm = false;

  const skipSpaces = () => {
    while (i < s.length && /\s/.test(s[i])) i++;
  };

  while (i < s.length) {
    skipSpaces();
    if (i >= s.length) break;
    const ch = s[i];
    if (ch === '+') {
      sign = 1;
      i++;
      continue;
    }
    if (ch === '-') {
      sign = -1;
      i++;
      continue;
    }
    let lowByte = false;
    let highByte = false;
    if (ch === '<') {
      lowByte = true;
      i++;
    } else if (ch === '>') {
      highByte = true;
      i++;
    }
    skipSpaces();
    if (i >= s.length) throw new Error(`Unexpected end of expression '${expr}'`);
    let value = null;
    if (s[i] === '$') {
      i++;
      const start = i;
      while (i < s.length && /[0-9a-fA-F]/.test(s[i])) i++;
      if (i === start) throw new Error(`Bad hex number in '${expr}'`);
      value = parseInt(s.slice(start, i), 16);
    } else if (s[i] === '%') {
      i++;
      const start = i;
      while (i < s.length && /[01]/.test(s[i])) i++;
      if (i === start) throw new Error(`Bad binary number in '${expr}'`);
      value = parseInt(s.slice(start, i), 2);
    } else if (s[i] === "'") {
      i++;
      value = s.charCodeAt(i);
      i++;
      if (s[i] === "'") i++;
    } else if (/[0-9]/.test(s[i])) {
      const start = i;
      while (i < s.length && /[0-9a-fA-FxX]/.test(s[i])) i++;
      const text = s.slice(start, i);
      value = /^0[xX]/.test(text) ? parseInt(text.slice(2), 16) : parseInt(text, 10);
      if (Number.isNaN(value)) throw new Error(`Bad number '${text}' in '${expr}'`);
    } else if (/[A-Za-z_]/.test(s[i])) {
      const start = i;
      while (i < s.length && /[A-Za-z0-9_]/.test(s[i])) i++;
      const name = s.slice(start, i).toUpperCase();
      if (symbols.has(name)) {
        value = symbols.get(name);
      } else if (strict) {
        throw new Error(`Unknown symbol '${name}'`);
      } else {
        return null;
      }
    } else {
      throw new Error(`Unexpected character '${s[i]}' in '${expr}'`);
    }
    if (lowByte) value &= 0xff;
    if (highByte) value = (value >> 8) & 0xff;
    total += sign * value;
    sign = 1;
    sawTerm = true;
  }
  if (!sawTerm) throw new Error(`Bad expression '${expr}'`);
  return total;
}

function encodeInstruction(name, operandText, pc, symbols, strict) {
  const operand = operandText.trim();
  const lookup = (mode) => OP_BY_NAME_MODE.get(`${name}:${mode}`);

  if (BRANCH_RE.test(name)) {
    const opcode = lookup('rel');
    if (opcode === undefined) throw new Error(`Unknown branch ${name}`);
    const target = evaluate(operand, symbols, strict);
    if (target === null) return [opcode, 0];
    const offset = target - (pc + 2);
    if (strict && (offset < -128 || offset > 127)) {
      throw new Error(`Branch ${name} out of range at $${pc.toString(16)} (offset ${offset})`);
    }
    return [opcode, offset & 0xff];
  }

  if (operand === '') {
    const opcode = lookup('imp');
    if (opcode === undefined) throw new Error(`'${name}' needs an operand`);
    return [opcode];
  }

  if (operand.toUpperCase() === 'A') {
    const opcode = lookup('acc');
    if (opcode !== undefined) return [opcode];
  }

  if (operand.startsWith('#')) {
    const opcode = lookup('imm');
    if (opcode === undefined) throw new Error(`'${name}' has no immediate mode`);
    const value = evaluate(operand.slice(1), symbols, strict);
    if (value === null) return [opcode, 0];
    if (strict && (value < -128 || value > 255)) {
      throw new Error(`Immediate value out of range at $${pc.toString(16)}: ${value}`);
    }
    return [opcode, value & 0xff];
  }

  let match;
  let expr;
  let index = null;
  if ((match = operand.match(/^\((.+),\s*[xX]\)$/))) {
    const opcode = lookup('indx');
    if (opcode === undefined) throw new Error(`'${name}' has no (zp,X) mode`);
    const value = evaluate(match[1], symbols, strict);
    if (value !== null && strict && (value < 0 || value > 0xff)) {
      throw new Error(`Zero-page pointer out of range: ${match[1]}`);
    }
    return [opcode, value === null ? 0 : value & 0xff];
  }
  if ((match = operand.match(/^\((.+)\),\s*[yY]$/))) {
    const opcode = lookup('indy');
    if (opcode === undefined) throw new Error(`'${name}' has no (zp),Y mode`);
    const value = evaluate(match[1], symbols, strict);
    if (value !== null && strict && (value < 0 || value > 0xff)) {
      throw new Error(`Zero-page pointer out of range: ${match[1]}`);
    }
    return [opcode, value === null ? 0 : value & 0xff];
  }
  if ((match = operand.match(/^\((.+)\)$/))) {
    const opcode = lookup('ind');
    if (opcode === undefined) throw new Error(`'${name}' has no indirect mode`);
    expr = match[1];
    const value = evaluate(expr, symbols, strict);
    if (value === null) return [opcode, 0, 0];
    return [opcode, value & 0xff, (value >> 8) & 0xff];
  }
  if ((match = operand.match(/^(.+),\s*[xX]$/))) {
    expr = match[1];
    index = 'x';
  } else if ((match = operand.match(/^(.+),\s*[yY]$/))) {
    expr = match[1];
    index = 'y';
  } else {
    expr = operand;
  }

  const value = evaluate(expr, symbols, strict);
  let mode;
  if (index === 'x') {
    if (value !== null && value >= 0 && value <= 0xff && lookup('zpx') !== undefined) mode = 'zpx';
    else if (lookup('absx') !== undefined) mode = 'absx';
    else if (lookup('zpx') !== undefined) mode = 'zpx';
    else throw new Error(`'${name}' has no X-indexed mode`);
  } else if (index === 'y') {
    if (value !== null && value >= 0 && value <= 0xff && lookup('zpy') !== undefined) mode = 'zpy';
    else if (lookup('absy') !== undefined) mode = 'absy';
    else if (lookup('zpy') !== undefined) mode = 'zpy';
    else throw new Error(`'${name}' has no Y-indexed mode`);
  } else if (value !== null && value >= 0 && value <= 0xff && lookup('zp') !== undefined) {
    mode = 'zp';
  } else if (lookup('abs') !== undefined) {
    mode = 'abs';
  } else if (lookup('zp') !== undefined) {
    mode = 'zp';
  } else {
    throw new Error(`'${name}' has no absolute or zero-page mode`);
  }

  const opcode = lookup(mode);
  if (opcode === undefined) throw new Error(`'${name}' has no ${mode} mode`);
  if (mode === 'zp' || mode === 'zpx' || mode === 'zpy') {
    if (value !== null && strict && (value < 0 || value > 0xff)) {
      throw new Error(`Zero-page address out of range at $${pc.toString(16)}: ${value}`);
    }
    return [opcode, value === null ? 0 : value & 0xff];
  }
  if (value === null) return [opcode, 0, 0];
  if (strict && (value < 0 || value > 0xffff)) {
    throw new Error(`Address out of range at $${pc.toString(16)}: ${value}`);
  }
  return [opcode, value & 0xff, (value >> 8) & 0xff];
}

function splitList(text) {
  const items = [];
  let current = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      inString = !inString;
      current += ch;
    } else if (ch === ',' && !inString) {
      items.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim() !== '') items.push(current.trim());
  return items;
}

/**
 * Assemble 6502 source code.
 * @param {string} source
 * @param {{origin?:number, fill?:number}} [options]
 * @returns {{image: Uint8Array, origin: number, end: number, symbols: Map<string, number>}}
 */
export function assemble6502(source, options = {}) {
  const origin = options.origin ?? 0x8000;
  const fill = options.fill ?? 0xff;
  const symbols = new Map();
  const lines = source.split(/\r?\n/);

  const parseLine = (raw, lineNo) => {
    let text = raw.replace(/;.*$/, '').trim();
    if (text === '') return null;
    let label = null;
    const labelMatch = text.match(/^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/);
    if (labelMatch) {
      label = labelMatch[1].toUpperCase();
      text = labelMatch[2].trim();
    }
    let statement = null;
    if (text !== '') {
      if (text.startsWith('.')) {
        const match = text.match(/^\.(equ|org|byte|word)\s*(.*)$/i);
        if (!match) throw new Error(`Line ${lineNo}: unknown directive '${text}'`);
        statement = { directive: match[1].toLowerCase(), args: match[2].trim(), lineNo };
      } else {
        const match = text.match(/^([A-Za-z]{3})(?:\s+(.*))?$/);
        if (!match) throw new Error(`Line ${lineNo}: cannot parse '${text}'`);
        statement = { name: match[1].toUpperCase(), operand: (match[2] ?? '').trim(), lineNo };
      }
    }
    return { label, statement, lineNo };
  };

  const runPass = (strict) => {
    let pc = origin;
    let minAddress = origin;
    let maxAddress = origin;
    const bytes = new Map();

    const emit = (value) => {
      if (strict) bytes.set(pc, value & 0xff);
      pc++;
      if (pc > maxAddress) maxAddress = pc;
    };

    for (let index = 0; index < lines.length; index++) {
      const lineNo = index + 1;
      const parsed = parseLine(lines[index], lineNo);
      if (!parsed) continue;

      if (parsed.label) {
        if (strict && symbols.get(parsed.label) !== pc) {
          // Symbols may be re-defined identically in pass 2; keep the pass-1 value.
          if (!symbols.has(parsed.label)) symbols.set(parsed.label, pc);
        }
        if (!symbols.has(parsed.label)) symbols.set(parsed.label, pc);
      }
      const st = parsed.statement;
      if (!st) continue;

      if (st.directive === 'equ') {
        const match = st.args.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*,?\s*(.+)$/);
        if (!match) throw new Error(`Line ${lineNo}: bad .equ`);
        const name = match[1].toUpperCase();
        const value = evaluate(match[2], symbols, strict);
        if (value !== null) {
          if (strict && symbols.has(name) && symbols.get(name) !== value) {
            throw new Error(`Line ${lineNo}: .equ ${name} changed between passes`);
          }
          symbols.set(name, value);
        } else if (strict) {
          throw new Error(`Line ${lineNo}: cannot evaluate .equ ${name}`);
        }
      } else if (st.directive === 'org') {
        const target = evaluate(st.args, symbols, false);
        if (target === null) throw new Error(`Line ${lineNo}: .org needs a constant address`);
        pc = target;
        if (pc < minAddress) minAddress = pc;
        if (pc > maxAddress) maxAddress = pc;
      } else if (st.directive === 'byte') {
        for (const item of splitList(st.args)) {
          if (item.startsWith('"') && item.endsWith('"')) {
            for (let i = 1; i < item.length - 1; i++) emit(item.charCodeAt(i));
          } else {
            const value = evaluate(item, symbols, strict);
            if (value === null) emit(0);
            else {
              if (strict && (value < -128 || value > 255)) {
                throw new Error(`Line ${lineNo}: .byte value out of range: ${item}`);
              }
              emit(value);
            }
          }
        }
      } else if (st.directive === 'word') {
        for (const item of splitList(st.args)) {
          const value = evaluate(item, symbols, strict);
          if (value === null) {
            emit(0);
            emit(0);
          } else {
            if (strict && (value < 0 || value > 0xffff)) {
              throw new Error(`Line ${lineNo}: .word value out of range: ${item}`);
            }
            emit(value & 0xff);
            emit((value >> 8) & 0xff);
          }
        }
      } else if (st.name) {
        let encoded;
        try {
          encoded = encodeInstruction(st.name, st.operand, pc, symbols, strict);
        } catch (error) {
          throw new Error(`Line ${lineNo}: ${error.message}`);
        }
        for (const byte of encoded) emit(byte);
      }
    }
    return { bytes, pc, minAddress, maxAddress };
  };

  runPass(false);
  const result = runPass(true);

  const start = Math.min(origin, result.minAddress);
  const image = new Uint8Array(Math.max(0, result.maxAddress - start));
  image.fill(fill & 0xff);
  for (const [address, value] of result.bytes) {
    image[address - start] = value;
  }
  return { image, origin: start, end: result.maxAddress, symbols };
}
