// Minimal two-pass Z80 assembler used by scripts/make-sms-roms.js.
// Supports labels, .org, .equ, .db, .dw, .ds, expressions, and the
// documented Z80 instruction subset needed for the SMS/GG demo ROMs
// (core loads/ALU/jumps/calls/stack/I-O/interrupts plus CB bit ops).

function stripComment(line) {
  let inStr = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'") inStr = !inStr;
    else if (ch === ';' && !inStr) return line.slice(0, i);
  }
  return line;
}

function evalExpr(text, symbols) {
  const s = text.replace(/\s+/g, '');
  let pos = 0;
  function peek() { return s[pos]; }
  function parseExpr() { return parseShift(); }
  function parseShift() {
    let v = parseAdd();
    while (true) {
      if (s.startsWith('<<', pos)) { pos += 2; v = (v << parseAdd()) | 0; }
      else if (s.startsWith('>>', pos)) { pos += 2; v = v >> parseAdd(); }
      else return v;
    }
  }
  function parseAdd() {
    let v = parseMul();
    while (pos < s.length) {
      const c = s[pos];
      if (c === '+') { pos++; v += parseMul(); }
      else if (c === '-') { pos++; v -= parseMul(); }
      else return v;
    }
    return v;
  }
  function parseMul() {
    let v = parseUnary();
    while (pos < s.length) {
      const c = s[pos];
      if (c === '*') { pos++; v *= parseUnary(); }
      else if (c === '/') { pos++; v = Math.trunc(v / parseUnary()); }
      else if (c === '&') { pos++; v &= parseUnary(); }
      else if (c === '|') { pos++; v |= parseUnary(); }
      else if (c === '^') { pos++; v ^= parseUnary(); }
      else return v;
    }
    return v;
  }
  function parseUnary() {
    const c = s[pos];
    if (c === '-') { pos++; return -parseUnary(); }
    if (c === '+') { pos++; return parseUnary(); }
    if (c === '~') { pos++; return ~parseUnary(); }
    if (c === '<') { pos++; return parseUnary() & 0xff; }
    if (c === '>') { pos++; return (parseUnary() >> 8) & 0xff; }
    if (c === '(') {
      pos++;
      const v = parseExpr();
      if (s[pos] !== ')') throw new Error(`Missing ) in expression: ${text}`);
      pos++;
      return v;
    }
    return parseAtom();
  }
  function parseAtom() {
    if (pos >= s.length) throw new Error(`Unexpected end of expression: ${text}`);
    if (s[pos] === '$') {
      const m = /^\$([0-9a-fA-F]+)/.exec(s.slice(pos));
      if (!m) throw new Error(`Bad hex number in: ${text}`);
      pos += m[0].length;
      return parseInt(m[1], 16);
    }
    if (s.startsWith('0x', pos) || s.startsWith('0X', pos)) {
      const m = /^0[xX]([0-9a-fA-F]+)/.exec(s.slice(pos));
      pos += m[0].length;
      return parseInt(m[1], 16);
    }
    if (s[pos] === '%') {
      const m = /^%([01]+)/.exec(s.slice(pos));
      if (!m) throw new Error(`Bad binary number in: ${text}`);
      pos += m[0].length;
      return parseInt(m[1], 2);
    }
    if (s[pos] === "'") {
      const m = /^'([^']*)'/.exec(s.slice(pos));
      if (!m) throw new Error(`Bad character literal in: ${text}`);
      pos += m[0].length;
      return m[1].length === 1 ? m[1].charCodeAt(0) : 0;
    }
    let m = /^[0-9]+/.exec(s.slice(pos));
    if (m) { pos += m[0].length; return parseInt(m[0], 10); }
    m = /^[A-Za-z_.][A-Za-z0-9_.]*/.exec(s.slice(pos));
    if (m) {
      pos += m[0].length;
      const name = m[0].toUpperCase();
      if (Object.prototype.hasOwnProperty.call(symbols, name)) return symbols[name];
      throw new Error(`Unknown symbol: ${m[0]}`);
    }
    throw new Error(`Bad expression: ${text}`);
  }
  const v = parseExpr();
  if (pos !== s.length) throw new Error(`Unexpected trailing input in: ${text}`);
  return v;
}

function splitOps(str) {
  const out = [];
  let depth = 0, cur = '', inStr = false;
  for (const ch of str) {
    if (ch === "'") inStr = !inStr;
    if (!inStr) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      else if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    }
    cur += ch;
  }
  if (cur.trim() !== '') out.push(cur.trim());
  return out;
}

const REG8 = { B: 0, C: 1, D: 2, E: 3, H: 4, L: 5, '(HL)': 6, A: 7 };
const RP = { BC: 0, DE: 1, HL: 2, SP: 3 };
const RP2 = { BC: 0, DE: 1, IX: 2, IY: 2, SP: 3 };
const CC = { NZ: 0, Z: 1, NC: 2, C: 3, PO: 4, PE: 5, P: 6, M: 7 };
const ALU = { ADD: 0, ADC: 1, SUB: 2, SBC: 3, AND: 4, XOR: 5, OR: 6, CP: 7 };
const CB_ROT = { RLC: 0, RRC: 1, RL: 2, RR: 3, SLA: 4, SRA: 5, SLL: 6, SRL: 7 };
const CB_BIT = { BIT: 0x40, RES: 0x80, SET: 0xc0 };
const SIMPLE = {
  NOP: [0x00], HALT: [0x76], DI: [0xf3], EI: [0xfb], RET: [0xc9], RETI: [0xed, 0x4d], RETN: [0xed, 0x45],
  EXX: [0xd9], RLCA: [0x07], RRCA: [0x0f], RLA: [0x17], RRA: [0x1f], DAA: [0x27], CPL: [0x2f],
  SCF: [0x37], CCF: [0x3f], NEG: [0xed, 0x44], LDI: [0xed, 0xa0], LDIR: [0xed, 0xb0],
  LDD: [0xed, 0xa8], LDDR: [0xed, 0xb8], CPI: [0xed, 0xa1], CPIR: [0xed, 0xb1],
  CPD: [0xed, 0xa9], CPDR: [0xed, 0xb9], INI: [0xed, 0xa2], INIR: [0xed, 0xb2],
  IND: [0xed, 0xaa], INDR: [0xed, 0xba], OUTI: [0xed, 0xa3], OTIR: [0xed, 0xb3],
  OUTD: [0xed, 0xab], OTDR: [0xed, 0xbb], RLD: [0xed, 0x6f], RRD: [0xed, 0x67]
};
const RP_PUSH = { BC: 0xc5, DE: 0xd5, HL: 0xe5, AF: 0xf5, IX: [0xdd, 0xe5], IY: [0xfd, 0xe5] };
const RP_POP = { BC: 0xc1, DE: 0xd1, HL: 0xe1, AF: 0xf1, IX: [0xdd, 0xe1], IY: [0xfd, 0xe1] };

function isWrapped(str) {
  str = str.trim();
  if (!str.startsWith('(') || !str.endsWith(')')) return false;
  let depth = 0;
  for (let i = 0; i < str.length; i++) {
    if (str[i] === '(') depth++;
    else if (str[i] === ')') { depth--; if (depth === 0 && i < str.length - 1) return false; }
  }
  return depth === 0;
}

function parseIndexed(op) {
  op = op.trim();
  if (!isWrapped(op)) return null;
  const inner = op.slice(1, -1).trim();
  const m = /^(IX|IY)\s*([+-].*)?$/i.exec(inner);
  if (!m) return null;
  return { prefix: m[1].toUpperCase() === 'IX' ? 0xdd : 0xfd, disp: m[2] ? m[2] : '0', reg: m[1].toUpperCase() };
}

function parse(str) {
  let label = null;
  let rest = str.trim();
  const lm = /^([A-Za-z_.][A-Za-z0-9_.]*):\s*(.*)$/.exec(rest);
  if (lm) { label = lm[1].toUpperCase(); rest = lm[2].trim(); }
  if (!rest) return { label, mnemonic: null, args: '' };
  let mnemonic, args = '';
  const firstSpace = rest.search(/\s/);
  if (firstSpace === -1) mnemonic = rest; else { mnemonic = rest.slice(0, firstSpace); args = rest.slice(firstSpace + 1).trim(); }
  return { label, mnemonic: mnemonic.toUpperCase(), args };
}

export function assembleZ80(source, options = {}) {
  const lines = source.split(/\r?\n/).map((l) => stripComment(l).trim()).filter((l) => l.length > 0);
  const symbols = Object.assign({}, options.constants || {});
  const pass1Items = [];
  // Pass 1: collect symbols and statement sizes. We use a dummy emitter and record each line.
  let pc = options.origin || 0;
  const parsed = lines.map((line) => {
    const p = parse(line);
    let size = 0, dir = null;
    if (p.mnemonic === null) {
      if (p.label) symbols[p.label] = pc;
      return { ...p, pc, size: 0 };
    }
    const m = p.mnemonic;
    if (m.startsWith('.')) {
      dir = m;
      const ops = splitOps(p.args);
      if (m === '.ORG') {
        pc = evalExpr(ops[0], symbols);
      } else if (m === '.EQU') {
        const name = ops[0].toUpperCase();
        symbols[name] = evalExpr(ops[1], symbols);
        if (p.label) symbols[p.label] = symbols[name];
        return { ...p, pc, size: 0, dir, skip: true };
      } else if (m === '.DB' || m === '.BYTE') {
        for (const o of ops) {
          if (o.startsWith('"')) size += o.slice(1, -1).length;
          else size += 1;
        }
      } else if (m === '.DW' || m === '.WORD') {
        size = ops.length * 2;
      } else if (m === '.DS' || m === '.FILL') {
        size = evalExpr(ops[0], symbols);
      } else {
        throw new Error(`Unknown directive: ${m}`);
      }
    } else {
      if (p.label) {
        if (m === '.EQU') symbols[p.label] = evalExpr(p.args, symbols);
        else symbols[p.label] = pc;
      }
      size = instrSize(p.mnemonic, splitOps(p.args), symbols);
    }
    const item = { ...p, pc, size, dir };
    pc += size;
    return item;
  });

  // Pass 2: emit bytes.
  const mem = new Uint8Array(65536);
  let maxAddr = 0;
  let cur = 0;
  function emit(...bytes) {
    for (const b of bytes) {
      if (cur < 0 || cur > 0xffff) throw new Error(`Address out of range: ${cur}`);
      mem[cur++] = b & 0xff;
      if (cur > maxAddr) maxAddr = cur;
    }
  }
  function value(expr) { return evalExpr(expr, symbols) & 0xffff; }
  function rel(expr, nextPc) {
    const target = evalExpr(expr, symbols);
    const off = target - nextPc;
    if (off < -128 || off > 127) throw new Error(`Relative jump out of range: ${expr} (${off})`);
    return off & 0xff;
  }
  function imm8(expr) { return evalExpr(expr, symbols) & 0xff; }
  function imm16(expr) { const v = evalExpr(expr, symbols) & 0xffff; return [v & 0xff, v >> 8]; }

  for (const item of parsed) {
    cur = item.pc;
    if (item.skip) continue;
    if (item.mnemonic === null) {
      if (item.label) symbols[item.label] = item.pc;
      continue;
    }
    const m = item.mnemonic;
    if (m === '.ORG') { cur = value(item.args); continue; }
    if (m === '.EQU') continue;
    const ops = splitOps(item.args);
    if (m === '.DB' || m === '.BYTE') {
      for (const o of ops) {
        if (o.startsWith('"') && o.endsWith('"')) {
          for (const ch of o.slice(1, -1)) emit(ch.charCodeAt(0));
        } else emit(evalExpr(o, symbols));
      }
      continue;
    }
    if (m === '.DW' || m === '.WORD') {
      for (const o of ops) emit(...imm16(o));
      continue;
    }
    if (m === '.DS' || m === '.FILL') {
      const count = evalExpr(ops[0], symbols);
      const fill = ops[1] !== undefined ? evalExpr(ops[1], symbols) : 0;
      for (let i = 0; i < count; i++) emit(fill);
      continue;
    }
    emitInstr(m, ops, item.pc, emit, symbols, { value, rel, imm8, imm16 });
  }

  const origin = options.origin || 0;
  return {
    bytes: mem.slice(origin, maxAddr),
    origin,
    end: maxAddr,
    symbols
  };
}

// Returns instruction size in bytes (pass 1). Uses a tiny byte-counter emitter.
function instrSize(mnemonic, ops, symbols) {
  let n = 0;
  const emit = (...bytes) => { n += bytes.length; };
  const stubs = {
    value: (e) => 0, imm8: () => 0, imm16: () => [0, 0],
    rel: () => 0
  };
  emitInstr(mnemonic, ops, 0, emit, symbols, stubs, true);
  return n;
}

function emitInstr(m, ops, pc, emit, symbols, u, sizing = false) {
  const immVal = (expr) => sizing ? 0 : u.value(expr);
  const imm8 = (expr) => sizing ? 0 : u.imm8(expr);
  const imm16 = (expr) => sizing ? [0, 0] : u.imm16(expr);
  const relByte = (expr) => sizing ? 0 : u.rel(expr, pc + 2);
  const err = (msg) => { throw new Error(`Line at $${pc.toString(16).toUpperCase()}: ${msg}: ${m} ${ops.join(', ')}`); };

  if (Object.prototype.hasOwnProperty.call(SIMPLE, m)) {
    if (ops.length !== 0) err('expected no operands');
    emit(...SIMPLE[m]);
    return;
  }
  const reg8 = (o) => {
    const up = o.toUpperCase();
    if (Object.prototype.hasOwnProperty.call(REG8, up)) return REG8[up];
    return -1;
  };
  const cond = (o) => {
    const up = o.toUpperCase();
    return Object.prototype.hasOwnProperty.call(CC, up) ? CC[up] : -1;
  };

  if (m === 'LD') {
    if (ops.length !== 2) err('LD needs 2 operands');
    const [d, s] = ops;
    const du = d.toUpperCase(), su = s.toUpperCase();
    const di = parseIndexed(d), si = parseIndexed(s);
    const dr = reg8(d), sr = reg8(s);
    // Special register names
    if (du === 'I' && su === 'A') { emit(0xed, 0x47); return; }
    if (du === 'R' && su === 'A') { emit(0xed, 0x4f); return; }
    if (du === 'A' && su === 'I') { emit(0xed, 0x57); return; }
    if (du === 'A' && su === 'R') { emit(0xed, 0x5f); return; }
    // LD SP,HL/IX/IY
    if (du === 'SP' && su === 'HL') { emit(0xf9); return; }
    if (du === 'SP' && su === 'IX') { emit(0xdd, 0xf9); return; }
    if (du === 'SP' && su === 'IY') { emit(0xfd, 0xf9); return; }
    // LD A,(BC)/(DE)/(nn); LD (BC)/(DE)/(nn),A
    if (du === 'A' && su === '(BC)') { emit(0x0a); return; }
    if (du === 'A' && su === '(DE)') { emit(0x1a); return; }
    if (du === '(BC)' && su === 'A') { emit(0x02); return; }
    if (du === '(DE)' && su === 'A') { emit(0x12); return; }
    // (HL) with registers (must precede the (nn) forms, which parse expressions)
    if (dr !== -1 && sr !== -1 && !di && !si) {
      if (dr === 6 && sr === 6) err('LD (HL),(HL) is not valid');
      emit(0x40 | (dr << 3) | sr); return;
    }
    if (du === 'A' && isWrapped(s) && !si) { emit(0x3a, ...imm16(s.slice(1, -1))); return; }
    if (su === 'A' && isWrapped(d) && !di) { emit(0x32, ...imm16(d.slice(1, -1))); return; }
    // LD (nn),rp / LD rp,(nn)
    if (Object.prototype.hasOwnProperty.call(RP, du) || du === 'IX' || du === 'IY') {
      if (isWrapped(s)) {
        const inner = s.slice(1, -1);
        if (su !== '(HL)' && !si) {
          const addr = imm16(inner);
          if (du === 'HL') { emit(0x2a, ...addr); return; }
          if (du === 'IX') { emit(0xdd, 0x2a, ...addr); return; }
          if (du === 'IY') { emit(0xfd, 0x2a, ...addr); return; }
          const code = { BC: 0x4b, DE: 0x5b, SP: 0x7b }[du];
          if (code !== undefined) { emit(0xed, code, ...addr); return; }
        }
      }
      // LD rp,nn
      const nn = imm16(s);
      if (du === 'IX') { emit(0xdd, 0x21, ...nn); return; }
      if (du === 'IY') { emit(0xfd, 0x21, ...nn); return; }
      emit(0x01 | (RP[du] << 4), ...nn);
      return;
    }
    if (isWrapped(d) && !di) {
      const inner = d.slice(1, -1);
      const addr = imm16(inner);
      if (su === 'HL') { emit(0x22, ...addr); return; }
      if (su === 'IX') { emit(0xdd, 0x22, ...addr); return; }
      if (su === 'IY') { emit(0xfd, 0x22, ...addr); return; }
      if (su === 'BC' || su === 'DE' || su === 'SP') {
        emit(0xed, { BC: 0x43, DE: 0x53, SP: 0x73 }[su], ...addr); return;
      }
    }
    // Indexed memory destination: LD (IX+d),r/n
    if (di) {
      if (dr !== -1 && dr !== 6) { emit(di.prefix, 0x70 | dr, imm8(di.disp)); return; }
      if (su === 'H' || su === 'L' || su === 'A' || su === 'B' || su === 'C' || su === 'D' || su === 'E') {
        emit(di.prefix, 0x70 | REG8[su], imm8(di.disp)); return;
      }
      emit(di.prefix, 0x36, imm8(di.disp), imm8(s)); return;
    }
    // Indexed memory source: LD r,(IX+d)
    if (si) {
      if (dr === -1 || dr === 6) err('bad indexed LD');
      emit(si.prefix, 0x46 | (dr << 3), imm8(si.disp)); return;
    }
    // Register/memory to register/memory
    if (dr !== -1 && sr !== -1) {
      if (dr === 6 && sr === 6) err('LD (HL),(HL) is not valid');
      emit(0x40 | (dr << 3) | sr); return;
    }
    // LD r,n / LD (HL),n
    if (dr !== -1) {
      emit(0x06 | (dr << 3), imm8(s)); return;
    }
    err('unsupported LD form');
  }

  if (m === 'INC' || m === 'DEC') {
    if (ops.length !== 1) err('needs 1 operand');
    const o = ops[0], ou = o.toUpperCase();
    const isInc = m === 'INC';
    if (ou === 'IX') { emit(0xdd, isInc ? 0x23 : 0x2b); return; }
    if (ou === 'IY') { emit(0xfd, isInc ? 0x23 : 0x2b); return; }
    if (Object.prototype.hasOwnProperty.call(RP, ou)) { emit((isInc ? 0x03 : 0x0b) | (RP[ou] << 4)); return; }
    const idx = parseIndexed(o);
    if (idx) { emit(idx.prefix, isInc ? 0x34 : 0x35, imm8(idx.disp)); return; }
    const r = reg8(o);
    if (r !== -1) { emit((isInc ? 0x04 : 0x05) | (r << 3)); return; }
    err('bad operand');
  }

  if (Object.prototype.hasOwnProperty.call(ALU, m)) {
    // 16-bit accumulator forms come first (ADD IX,BC / ADD HL,DE / ADC HL,BC ...)
    if (m === 'ADD' && ops.length === 2) {
      const du = ops[0].toUpperCase();
      if (du === 'IX' || du === 'IY') {
        const rp = RP2[ops[1].toUpperCase()];
        if (rp === undefined) err('bad index operand');
        emit(du === 'IX' ? 0xdd : 0xfd, 0x09 | (rp << 4)); return;
      }
      if (du === 'HL') {
        const rp = RP[ops[1].toUpperCase()];
        if (rp === undefined) err('bad rp');
        emit(0x09 | (rp << 4)); return;
      }
    }
    if ((m === 'ADC' || m === 'SBC') && ops.length === 2 && ops[0].toUpperCase() === 'HL') {
      const rp = RP[ops[1].toUpperCase()];
      if (rp === undefined || rp === 3) err('bad rp');
      emit(0xed, (m === 'ADC' ? 0x4a : 0x42) | (rp << 4)); return;
    }
    let operand;
    if (ops.length === 2) {
      if (ops[0].toUpperCase() !== 'A') err('destination must be A');
      operand = ops[1];
    } else if (ops.length === 1) {
      operand = ops[0];
    } else err('bad operand count');
    const op = ALU[m];
    const idx = parseIndexed(operand);
    if (idx) { emit(idx.prefix, 0x86 | (op << 3), imm8(idx.disp)); return; }
    const r = reg8(operand);
    if (r !== -1) { emit(0x80 | (op << 3) | r); return; }
    emit(0xc6 | (op << 3), imm8(operand));
    return;
  }

  if (m === 'JP') {
    if (ops.length === 1) {
      const ou = ops[0].toUpperCase();
      if (ou === '(HL)') { emit(0xe9); return; }
      if (ou === '(IX)') { emit(0xdd, 0xe9); return; }
      if (ou === '(IY)') { emit(0xfd, 0xe9); return; }
      emit(0xc3, ...imm16(ops[0])); return;
    }
    if (ops.length === 2) {
      const c = cond(ops[0]);
      if (c < 0) err('bad condition');
      emit(0xc2 | (c << 3), ...imm16(ops[1])); return;
    }
    err('bad operands');
  }

  if (m === 'JR') {
    if (ops.length === 1) { emit(0x18, relByte(ops[0])); return; }
    if (ops.length === 2) {
      const c = cond(ops[0]);
      if (c < 0 || c > 3) err('JR condition must be NZ, Z, NC or C');
      emit(0x20 | (c << 3), relByte(ops[1])); return;
    }
    err('bad operands');
  }

  if (m === 'DJNZ') {
    if (ops.length !== 1) err('bad operands');
    emit(0x10, relByte(ops[0])); return;
  }

  if (m === 'CALL') {
    if (ops.length === 1) { emit(0xcd, ...imm16(ops[0])); return; }
    if (ops.length === 2) {
      const c = cond(ops[0]);
      if (c < 0) err('bad condition');
      emit(0xc4 | (c << 3), ...imm16(ops[1])); return;
    }
    err('bad operands');
  }

  if (m === 'RET') {
    if (ops.length === 0) { emit(0xc9); return; }
    if (ops.length === 1) {
      const c = cond(ops[0]);
      if (c < 0) err('bad condition');
      emit(0xc0 | (c << 3)); return;
    }
    err('bad operands');
  }

  if (m === 'RST') {
    if (ops.length !== 1) err('bad operands');
    const v = sizing ? 0 : evalExpr(ops[0], symbols);
    emit(0xc7 | (v & 0x38)); return;
  }

  if (m === 'PUSH' || m === 'POP') {
    if (ops.length !== 1) err('bad operands');
    const table = m === 'PUSH' ? RP_PUSH : RP_POP;
    const ou = ops[0].toUpperCase();
    if (!Object.prototype.hasOwnProperty.call(table, ou)) err('bad register pair');
    const code = table[ou];
    if (Array.isArray(code)) emit(...code); else emit(code);
    return;
  }

  if (m === 'EX') {
    if (ops.length !== 2) err('bad operands');
    const a = ops[0].toUpperCase(), b = ops[1].toUpperCase();
    if (a === 'DE' && b === 'HL') { emit(0xeb); return; }
    if (a === 'AF' && (b === "AF'" || b === 'AF')) { emit(0x08); return; }
    if (a === '(SP)') {
      if (b === 'HL') { emit(0xe3); return; }
      if (b === 'IX') { emit(0xdd, 0xe3); return; }
      if (b === 'IY') { emit(0xfd, 0xe3); return; }
    }
    err('bad operands');
  }

  if (m === 'IN') {
    if (ops.length !== 2) err('bad operands');
    const du = ops[0].toUpperCase(), su = ops[1].toUpperCase();
    if (du === 'A' && isWrapped(ops[1])) { emit(0xdb, imm8(ops[1].slice(1, -1))); return; }
    if (su === '(C)') {
      const r = reg8(ops[0]);
      if (r === -1 || r === 6) err('bad IN register');
      emit(0xed, 0x40 | (r << 3)); return;
    }
    err('bad operands');
  }

  if (m === 'OUT') {
    if (ops.length !== 2) err('bad operands');
    const du = ops[0].toUpperCase(), su = ops[1].toUpperCase();
    if (su === 'A' && isWrapped(ops[0])) { emit(0xd3, imm8(ops[0].slice(1, -1))); return; }
    if (du === '(C)') {
      const r = reg8(ops[1]);
      if (r === -1 || r === 6) err('bad OUT register');
      emit(0xed, 0x41 | (r << 3)); return;
    }
    err('bad operands');
  }

  if (m === 'IM') {
    if (ops.length !== 1) err('bad operands');
    const v = evalExpr(ops[0], symbols);
    if (v === 0) emit(0xed, 0x46);
    else if (v === 1) emit(0xed, 0x56);
    else if (v === 2) emit(0xed, 0x5e);
    else err('bad interrupt mode');
    return;
  }

  if (Object.prototype.hasOwnProperty.call(CB_ROT, m)) {
    if (ops.length !== 1) err('needs 1 operand');
    const base = CB_ROT[m] << 3;
    const idx = parseIndexed(ops[0]);
    if (idx) { emit(idx.prefix, 0xcb, imm8(idx.disp), base | 6); return; }
    const r = reg8(ops[0]);
    if (r === -1) err('bad operand');
    emit(0xcb, base | r); return;
  }

  if (Object.prototype.hasOwnProperty.call(CB_BIT, m)) {
    if (ops.length !== 2) err('needs bit and operand');
    const bit = evalExpr(ops[0], symbols);
    if (bit < 0 || bit > 7) err('bit out of range');
    const base = CB_BIT[m] | (bit << 3);
    const idx = parseIndexed(ops[1]);
    if (idx) { emit(idx.prefix, 0xcb, imm8(idx.disp), base | 6); return; }
    const r = reg8(ops[1]);
    if (r === -1) err('bad operand');
    emit(0xcb, base | r); return;
  }

  err('unknown instruction');
}

export default assembleZ80;
