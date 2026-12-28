// @ts-check
// SM83 (Game Boy / Game Boy Color CPU) disassembler.
//
// Pure and dependency-free: every function reads instruction bytes through a
// `readByte(address)` callback, so the decoder can be unit tested with a plain
// array, used by the adapter on the live bus, and reused by tools. The opcode
// table is derived algorithmically from the regular x/y/z/p/q instruction
// encoding (see systems/gb/src/cpu.cpp), all 256 base opcodes and all 256 CB
// opcodes are covered. Undefined base opcodes decode as one-byte `DB $XX`.
//
// Text format follows the adapter convention: `LD A,$05`, `LD ($C000),A`,
// `LDH ($40),A`, `ADD A,B`, `JR NZ,$0150`, `CALL $1234`, `RST $10`,
// `RLC B`, `BIT 3,B`, `SET 7,A`. Relative jumps show the absolute target.

const R8 = ['B', 'C', 'D', 'E', 'H', 'L', '(HL)', 'A'];
const RP = ['BC', 'DE', 'HL', 'SP'];
const RP2 = ['BC', 'DE', 'HL', 'AF'];
const CC = ['NZ', 'Z', 'NC', 'C'];
const ALU = ['ADD A,', 'ADC A,', 'SUB ', 'SBC A,', 'AND ', 'XOR ', 'OR ', 'CP '];
const ROT = ['RLC', 'RRC', 'RL', 'RR', 'SLA', 'SRA', 'SWAP', 'SRL'];
const MEM = ['(BC)', '(DE)', '(HL+)', '(HL-)'];

const hex2 = (value) => '$' + (value & 0xff).toString(16).toUpperCase().padStart(2, '0');
const hex4 = (value) => '$' + (value & 0xffff).toString(16).toUpperCase().padStart(4, '0');
const signed = (value) => (value & 0x80 ? value - 0x100 : value);

// Build the base-opcode table once. Each entry is { length, text } where text
// is a string or a function (address, b1, b2) -> string; null = undefined.
const TABLE = new Array(256).fill(null);

function baseEntry(op) {
  const x = op >> 6;
  const y = (op >> 3) & 7;
  const z = op & 7;
  const p = y >> 1;
  const q = y & 1;

  if (x === 0) {
    switch (z) {
      case 0:
        if (y === 0) return { length: 1, text: 'NOP' };
        if (y === 1) return { length: 3, text: (_a, b1, b2) => `LD (${hex4(b1 | (b2 << 8))}),SP` };
        if (y === 2) return { length: 2, text: 'STOP' };
        if (y === 3) return { length: 2, text: (a, b1) => `JR ${hex4(a + 2 + signed(b1))}` };
        return { length: 2, text: (a, b1) => `JR ${CC[y - 4]},${hex4(a + 2 + signed(b1))}` };
      case 1:
        if (q === 0) return { length: 3, text: (_a, b1, b2) => `LD ${RP[p]},${hex4(b1 | (b2 << 8))}` };
        return { length: 1, text: `ADD HL,${RP[p]}` };
      case 2:
        if (q === 0) return { length: 1, text: `LD ${MEM[p]},A` };
        return { length: 1, text: `LD A,${MEM[p]}` };
      case 3:
        return { length: 1, text: `${q === 0 ? 'INC' : 'DEC'} ${RP[p]}` };
      case 4:
        return { length: 1, text: `INC ${R8[y]}` };
      case 5:
        return { length: 1, text: `DEC ${R8[y]}` };
      case 6:
        return { length: 2, text: (_a, b1) => `LD ${R8[y]},${hex2(b1)}` };
      default:
        return { length: 1, text: ['RLCA', 'RRCA', 'RLA', 'RRA', 'DAA', 'CPL', 'SCF', 'CCF'][y] };
    }
  }
  if (x === 1) {
    if (op === 0x76) return { length: 1, text: 'HALT' };
    return { length: 1, text: `LD ${R8[y]},${R8[z]}` };
  }
  if (x === 2) {
    return { length: 1, text: `${ALU[y]}${R8[z]}` };
  }
  // x === 3
  switch (z) {
    case 0:
      if (y <= 3) return { length: 1, text: `RET ${CC[y]}` };
      if (y === 4) return { length: 2, text: (_a, b1) => `LDH (${hex2(b1)}),A` };
      if (y === 5) return { length: 2, text: (_a, b1) => `ADD SP,${signed(b1)}` };
      if (y === 6) return { length: 2, text: (_a, b1) => `LDH A,(${hex2(b1)})` };
      return {
        length: 2,
        text: (_a, b1) => {
          const offset = signed(b1);
          return `LD HL,SP${offset < 0 ? '-' : '+'}${Math.abs(offset)}`;
        },
      };
    case 1:
      if (q === 0) return { length: 1, text: `POP ${RP2[p]}` };
      return { length: 1, text: ['RET', 'RETI', 'JP HL', 'LD SP,HL'][p] };
    case 2:
      if (y <= 3) return { length: 3, text: (a, b1, b2) => `JP ${CC[y]},${hex4(b1 | (b2 << 8))}` };
      if (y === 4) return { length: 1, text: 'LD ($FF00+C),A' };
      if (y === 5) return { length: 3, text: (_a, b1, b2) => `LD (${hex4(b1 | (b2 << 8))}),A` };
      if (y === 6) return { length: 1, text: 'LD A,($FF00+C)' };
      return { length: 3, text: (_a, b1, b2) => `LD A,(${hex4(b1 | (b2 << 8))})` };
    case 3:
      if (y === 0) return { length: 3, text: (_a, b1, b2) => `JP ${hex4(b1 | (b2 << 8))}` };
      if (y === 1) return { length: 2, text: '__CB__' }; // handled in disassembleSm83
      if (y === 6) return { length: 1, text: 'DI' };
      if (y === 7) return { length: 1, text: 'EI' };
      return null;
    case 4:
      if (y <= 3) return { length: 3, text: (a, b1, b2) => `CALL ${CC[y]},${hex4(b1 | (b2 << 8))}` };
      return null;
    case 5:
      if (q === 0) return { length: 1, text: `PUSH ${RP2[p]}` };
      if (p === 0) return { length: 3, text: (_a, b1, b2) => `CALL ${hex4(b1 | (b2 << 8))}` };
      return null;
    case 6:
      return { length: 2, text: (_a, b1) => `${ALU[y]}${hex2(b1)}` };
    default:
      return { length: 1, text: `RST ${hex2(y * 8)}` };
  }
}

for (let op = 0; op < 256; op++) TABLE[op] = baseEntry(op);

/**
 * Disassemble one SM83 instruction at `address`.
 * @param {(address: number) => number} readByte
 * @param {number} address
 * @returns {{ address: number, bytes: number[], length: number, text: string }}
 */
export function disassembleSm83(readByte, address) {
  const addr = address & 0xffff;
  const opcode = readByte(addr) & 0xff;

  if (opcode === 0xcb) {
    const cb = readByte((addr + 1) & 0xffff) & 0xff;
    const x = cb >> 6;
    const y = (cb >> 3) & 7;
    const z = cb & 7;
    let text;
    if (x === 0) text = `${ROT[y]} ${R8[z]}`;
    else if (x === 1) text = `BIT ${y},${R8[z]}`;
    else if (x === 2) text = `RES ${y},${R8[z]}`;
    else text = `SET ${y},${R8[z]}`;
    return { address: addr, bytes: [0xcb, cb], length: 2, text };
  }

  const entry = TABLE[opcode];
  if (!entry) {
    return { address: addr, bytes: [opcode], length: 1, text: `DB ${hex2(opcode)}` };
  }
  const b1 = entry.length > 1 ? readByte((addr + 1) & 0xffff) & 0xff : 0;
  const b2 = entry.length > 2 ? readByte((addr + 2) & 0xffff) & 0xff : 0;
  const text = typeof entry.text === 'function' ? entry.text(addr, b1, b2) : entry.text;
  const bytes = [opcode];
  if (entry.length > 1) bytes.push(b1);
  if (entry.length > 2) bytes.push(b2);
  return { address: addr, bytes, length: entry.length, text };
}

/**
 * Disassembly window around `pc`: scans back up to 24 bytes and never below
 * address 0 to find an instruction boundary, then returns up to `before`
 * instructions above PC, the instruction at PC, and `after` instructions after
 * it (same algorithm as the NES adapter's disassembleAround).
 */
export function disassembleAroundSm83(readByte, pc, before = 3, after = 9) {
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
      const line = disassembleSm83(readByte, addr);
      addr = (addr + line.length) & 0xffff;
      count += 1;
      if (addr === target) {
        landed = true;
        break;
      }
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
    const line = disassembleSm83(readByte, addr);
    out.push(line);
    addr = (addr + line.length) & 0xffff;
  }
  return out;
}
