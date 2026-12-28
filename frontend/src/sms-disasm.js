// @ts-check
// Compact Z80 disassembler for the SMS/Game Gear debugger.
// Covers the documented main opcode table plus CB, ED, DD/FD and DDCB/FDCB
// forms used by common code. Unknown ED/DD/FD bytes decode as DB $xx.

const R8 = ['B', 'C', 'D', 'E', 'H', 'L', '(HL)', 'A'];
const RP = ['BC', 'DE', 'HL', 'SP'];
const RP2 = ['BC', 'DE', 'HL', 'AF'];
const CC = ['NZ', 'Z', 'NC', 'C', 'PO', 'PE', 'P', 'M'];
const ALU = ['ADD A,', 'ADC A,', 'SUB ', 'SBC A,', 'AND ', 'XOR ', 'OR ', 'CP '];
const ROT = ['RLC', 'RRC', 'RL', 'RR', 'SLA', 'SRA', 'SLL', 'SRL'];
const SIMPLE7 = ['RLCA', 'RRCA', 'RLA', 'RRA', 'DAA', 'CPL', 'SCF', 'CCF'];
const BLOCK = {
  0xa0: 'LDI', 0xa8: 'LDD', 0xb0: 'LDIR', 0xb8: 'LDDR',
  0xa1: 'CPI', 0xa9: 'CPD', 0xb1: 'CPIR', 0xb9: 'CPDR',
  0xa2: 'INI', 0xaa: 'IND', 0xb2: 'INIR', 0xba: 'INDR',
  0xa3: 'OUTI', 0xab: 'OUTD', 0xb3: 'OTIR', 0xbb: 'OTDR',
};

const hex2 = (value) => (value & 0xff).toString(16).toUpperCase().padStart(2, '0');
const hex4 = (value) => (value & 0xffff).toString(16).toUpperCase().padStart(4, '0');
const signed8 = (value) => (value & 0x80 ? value - 0x100 : value);
const imm16 = (b) => hex4((b[1] ?? 0) | ((b[2] ?? 0) << 8));
const rel = (addr, b) => hex4((addr + 2 + signed8(b[1] ?? 0)) & 0xffff);

function baseEntry(op) {
  if (op === 0xcb || op === 0xed || op === 0xdd || op === 0xfd) return null;
  const x = op >> 6;
  const y = (op >> 3) & 7;
  const z = op & 7;
  const p = y >> 1;
  const q = y & 1;
  if (x === 0) {
    switch (z) {
      case 0:
        if (y === 0) return { length: 1, fmt: () => 'NOP' };
        if (y === 1) return { length: 1, fmt: () => "EX AF,AF'" };
        if (y === 2) return { length: 2, fmt: (a, b) => `DJNZ $${rel(a, b)}` };
        if (y === 3) return { length: 2, fmt: (a, b) => `JR $${rel(a, b)}` };
        return { length: 2, fmt: (a, b) => `JR ${CC[y - 4]},$${rel(a, b)}` };
      case 1:
        if (q === 0) return { length: 3, fmt: (_a, b) => `LD ${RP[p]},$${imm16(b)}` };
        return { length: 1, fmt: () => `ADD HL,${RP[p]}` };
      case 2:
        if (q === 0) {
          if (p === 0) return { length: 1, fmt: () => 'LD (BC),A' };
          if (p === 1) return { length: 1, fmt: () => 'LD (DE),A' };
          if (p === 2) return { length: 3, fmt: (_a, b) => `LD ($${imm16(b)}),HL` };
          return { length: 3, fmt: (_a, b) => `LD ($${imm16(b)}),A` };
        }
        if (p === 0) return { length: 1, fmt: () => 'LD A,(BC)' };
        if (p === 1) return { length: 1, fmt: () => 'LD A,(DE)' };
        if (p === 2) return { length: 3, fmt: (_a, b) => `LD HL,($${imm16(b)})` };
        return { length: 3, fmt: (_a, b) => `LD A,($${imm16(b)})` };
      case 3:
        return { length: 1, fmt: () => `${q === 0 ? 'INC' : 'DEC'} ${RP[p]}` };
      case 4:
        return { length: 1, fmt: () => `INC ${R8[y]}` };
      case 5:
        return { length: 1, fmt: () => `DEC ${R8[y]}` };
      case 6:
        return { length: 2, fmt: (_a, b) => `LD ${R8[y]},$${hex2(b[1] ?? 0)}` };
      default:
        return { length: 1, fmt: () => SIMPLE7[y] };
    }
  }
  if (x === 1) {
    if (op === 0x76) return { length: 1, fmt: () => 'HALT' };
    return { length: 1, fmt: () => `LD ${R8[y]},${R8[z]}` };
  }
  if (x === 2) {
    return { length: 1, fmt: () => `${ALU[y]}${R8[z]}` };
  }
  switch (z) {
    case 0:
      return { length: 1, fmt: () => `RET ${CC[y]}` };
    case 1:
      if (q === 0) return { length: 1, fmt: () => `POP ${RP2[p]}` };
      if (p === 0) return { length: 1, fmt: () => 'RET' };
      if (p === 1) return { length: 1, fmt: () => 'EXX' };
      if (p === 2) return { length: 1, fmt: () => 'JP (HL)' };
      return { length: 1, fmt: () => 'LD SP,HL' };
    case 2:
      return { length: 3, fmt: (_a, b) => `JP ${CC[y]},$${imm16(b)}` };
    case 3:
      switch (y) {
        case 0: return { length: 3, fmt: (_a, b) => `JP $${imm16(b)}` };
        case 2: return { length: 2, fmt: (_a, b) => `OUT ($${hex2(b[1] ?? 0)}),A` };
        case 3: return { length: 2, fmt: (_a, b) => `IN A,($${hex2(b[1] ?? 0)})` };
        case 4: return { length: 1, fmt: () => 'EX (SP),HL' };
        case 5: return { length: 1, fmt: () => 'EX DE,HL' };
        case 6: return { length: 1, fmt: () => 'DI' };
        case 7: return { length: 1, fmt: () => 'EI' };
        default: return null;
      }
    case 4:
      return { length: 3, fmt: (_a, b) => `CALL ${CC[y]},$${imm16(b)}` };
    case 5:
      if (q === 0) return { length: 1, fmt: () => `PUSH ${RP2[p]}` };
      if (p === 0) return { length: 3, fmt: (_a, b) => `CALL $${imm16(b)}` };
      return null;
    case 6:
      return { length: 2, fmt: (_a, b) => `${ALU[y]}$${hex2(b[1] ?? 0)}` };
    default:
      return { length: 1, fmt: () => `RST $${hex2(y * 8)}` };
  }
}

function readBytes(readByte, addr, count) {
  const out = [];
  for (let i = 0; i < count; i++) out.push(readByte((addr + i) & 0xffff) & 0xff);
  return out;
}

function decodeCB(readByte, addr) {
  const b = readBytes(readByte, addr, 2);
  const cb = b[1];
  const x = cb >> 6;
  const y = (cb >> 3) & 7;
  const z = cb & 7;
  let text;
  if (x === 0) text = `${ROT[y]} ${R8[z]}`;
  else if (x === 1) text = `BIT ${y},${R8[z]}`;
  else if (x === 2) text = `RES ${y},${R8[z]}`;
  else text = `SET ${y},${R8[z]}`;
  return { address: addr & 0xffff, bytes: b, length: 2, text };
}

function decodeED(readByte, addr) {
  const b = readBytes(readByte, addr, 2);
  const op = b[1];
  const x = op >> 6;
  const y = (op >> 3) & 7;
  const z = op & 7;
  const p = y >> 1;
  const q = y & 1;
  let text = null;
  let length = 2;
  if (BLOCK[op]) {
    text = BLOCK[op];
  } else if (x === 1) {
    if (z === 0) text = `IN ${R8[y] === '(HL)' ? '(C)' : R8[y]},(C)`;
    else if (z === 1) text = `OUT (C),${y === 6 ? '0' : R8[y]}`;
    else if (z === 2) text = `${q === 1 ? 'ADC' : 'SBC'} HL,${RP[p]}`;
    else if (z === 3) {
      const nb = readBytes(readByte, (addr + 2) & 0xffff, 2);
      const word = hex4(nb[0] | (nb[1] << 8));
      length = 4;
      text = q === 0 ? `LD ($${word}),${RP[p]}` : `LD ${RP[p]},($${word})`;
    } else if (z === 4) text = 'NEG';
    else if (z === 5) text = op === 0x4d ? 'RETI' : 'RETN';
    else if (z === 6) text = `IM ${[0, 0, 1, 2, 0, 0, 1, 2][y]}`;
    else if (y === 0) text = 'LD I,A';
    else if (y === 1) text = 'LD R,A';
    else if (y === 2) text = 'LD A,I';
    else if (y === 3) text = 'LD A,R';
    else if (y === 4) text = 'RRD';
    else if (y === 5) text = 'RLD';
  }
  if (!text) {
    return { address: addr & 0xffff, bytes: b, length: 2, text: `DB $ED $${hex2(op)}` };
  }
  if (length === 4) b.push(...readBytes(readByte, (addr + 2) & 0xffff, 2));
  return { address: addr & 0xffff, bytes: b, length, text };
}

function decodeIndexCB(readByte, addr, prefix, ix) {
  const b = readBytes(readByte, addr, 4);
  const d = signed8(b[2]);
  const disp = `${d < 0 ? '-' : '+'}$${hex2(Math.abs(d))}`;
  const mem = `(${ix}${disp})`;
  const cb = b[3];
  const x = cb >> 6;
  const y = (cb >> 3) & 7;
  let text;
  if (x === 0) text = `${ROT[y]} ${mem}`;
  else if (x === 1) text = `BIT ${y},${mem}`;
  else if (x === 2) text = `RES ${y},${mem}`;
  else text = `SET ${y},${mem}`;
  return { address: addr & 0xffff, bytes: b, length: 4, text };
}

function decodeIndexed(readByte, addr, prefix, ix) {
  const op = readByte((addr + 1) & 0xffff) & 0xff;
  if (op === 0xcb) return decodeIndexCB(readByte, addr, prefix, ix);
  if (op === 0xed || op === 0xdd || op === 0xfd) {
    return { address: addr & 0xffff, bytes: [prefix], length: 1, text: `DB $${hex2(prefix)}` };
  }
  const raw = readBytes(readByte, (addr + 1) & 0xffff, 3);
  const disp = signed8(raw[1] ?? 0);
  const dispText = `${disp < 0 ? '-' : '+'}$${hex2(Math.abs(disp))}`;
  const mem = `(${ix}${dispText})`;
  const reg = (i) => (i === 4 ? `${ix}H` : i === 5 ? `${ix}L` : R8[i]);
  const y = (op >> 3) & 7;
  const z = op & 7;
  const x = op >> 6;
  let text = null;
  let extra = 0; // operand bytes after prefix+opcode
  switch (op) {
    case 0x09: case 0x19: case 0x29: case 0x39: {
      const rp = ['BC', 'DE', ix, 'SP'][(op >> 4) & 3];
      text = `ADD ${ix},${rp}`;
      break;
    }
    case 0x21: {
      extra = 2;
      text = `LD ${ix},$${hex4((raw[1] ?? 0) | ((raw[2] ?? 0) << 8))}`;
      break;
    }
    case 0x22: {
      extra = 2;
      text = `LD ($${hex4((raw[1] ?? 0) | ((raw[2] ?? 0) << 8))}),${ix}`;
      break;
    }
    case 0x2a: {
      extra = 2;
      text = `LD ${ix},($${hex4((raw[1] ?? 0) | ((raw[2] ?? 0) << 8))})`;
      break;
    }
    case 0x23: text = `INC ${ix}`; break;
    case 0x2b: text = `DEC ${ix}`; break;
    case 0x34: extra = 1; text = `INC ${mem}`; break;
    case 0x35: extra = 1; text = `DEC ${mem}`; break;
    case 0x36: extra = 2; text = `LD ${mem},$${hex2(raw[2] ?? 0)}`; break;
    case 0x76: text = 'HALT'; break;
    case 0xe1: text = `POP ${ix}`; break;
    case 0xe5: text = `PUSH ${ix}`; break;
    case 0xe9: text = `JP (${ix})`; break;
    case 0xe3: text = `EX (SP),${ix}`; break;
    case 0xf9: text = `LD SP,${ix}`; break;
    default:
      if (x === 1) {
        if (z === 6) { extra = 1; text = `LD ${R8[y]},${mem}`; }
        else if (y === 6) { extra = 1; text = `LD ${mem},${R8[z]}`; }
        else text = `LD ${reg(y)},${reg(z)}`;
      } else if (x === 2) {
        if (z === 6) { extra = 1; text = `${ALU[y]}${mem}`; }
        else text = `${ALU[y]}${reg(z)}`;
      }
  }
  if (text) {
    const length = 2 + extra;
    const bytes = [prefix, op, ...raw.slice(1, 1 + extra)];
    return { address: addr & 0xffff, bytes, length, text };
  }
  const entry = baseEntry(op);
  if (!entry) {
    return { address: addr & 0xffff, bytes: [prefix, op], length: 2, text: `DB $${hex2(prefix)} $${hex2(op)}` };
  }
  const operands = readBytes(readByte, (addr + 2) & 0xffff, entry.length - 1);
  const bytes = [prefix, op, ...operands];
  const baseAddr = addr + 1;
  const baseText = entry.fmt(baseAddr, [op, ...operands]).replace(/\bHL\b/g, ix);
  return { address: addr & 0xffff, bytes, length: entry.length + 1, text: baseText };
}

/**
 * Disassemble one Z80 instruction at `address`.
 * @param {(address: number) => number} readByte
 * @param {number} address
 * @returns {{ address: number, bytes: number[], length: number, text: string }}
 */
export function disassembleZ80(readByte, address) {
  const addr = address & 0xffff;
  const opcode = readByte(addr) & 0xff;
  if (opcode === 0xcb) return decodeCB(readByte, addr);
  if (opcode === 0xed) return decodeED(readByte, addr);
  if (opcode === 0xdd) return decodeIndexed(readByte, addr, opcode, 'IX');
  if (opcode === 0xfd) return decodeIndexed(readByte, addr, opcode, 'IY');
  const entry = baseEntry(opcode);
  if (!entry) {
    return { address: addr, bytes: [opcode], length: 1, text: `DB $${hex2(opcode)}` };
  }
  const bytes = readBytes(readByte, addr, entry.length);
  return { address: addr, bytes, length: entry.length, text: entry.fmt(addr, bytes) };
}

/**
 * Disassembly window around `pc` (same scan-back rule as the NES/GB adapters).
 */
export function disassembleAroundZ80(readByte, pc, before = 3, after = 9) {
  const target = pc & 0xffff;
  const wantBefore = Math.max(0, Math.min(8, before | 0));
  const wantAfter = Math.max(0, Math.min(32, after | 0));
  let start = target;
  let beforeCount = 0;
  let best = 0;
  for (let delta = Math.min(24, target); delta >= 1; delta--) {
    const candidate = target - delta;
    let addr = candidate;
    let count = 0;
    let landed = false;
    for (let guard = 0; guard <= wantBefore; guard++) {
      const line = disassembleZ80(readByte, addr);
      addr = (addr + line.length) & 0xffff;
      count += 1;
      if (addr === target) { landed = true; break; }
      if (addr > target) break;
    }
    if (landed && count <= wantBefore && count > best) {
      best = count;
      start = candidate;
      beforeCount = count;
    }
  }
  const out = [];
  let addr = start;
  const total = beforeCount + 1 + wantAfter;
  for (let i = 0; i < total; i++) {
    const line = disassembleZ80(readByte, addr);
    out.push(line);
    addr = (addr + line.length) & 0xffff;
  }
  return out;
}
