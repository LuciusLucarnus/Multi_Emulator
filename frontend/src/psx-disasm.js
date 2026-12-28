// @ts-check
// Compact MIPS-I / R3000A disassembler for the PSX debugger views.
// Pure functions, no DOM and no Node imports. Unknown encodings render as
// `.word 0xXXXXXXXX` so the disassembly never invents an instruction.

export const MIPS_GPR_NAMES = Object.freeze([
  'zero', 'at', 'v0', 'v1', 'a0', 'a1', 'a2', 'a3',
  't0', 't1', 't2', 't3', 't4', 't5', 't6', 't7',
  's0', 's1', 's2', 's3', 's4', 's5', 's6', 's7',
  't8', 't9', 'k0', 'k1', 'gp', 'sp', 'fp', 'ra',
]);

export const MIPS_REGISTER_LABELS = Object.freeze(MIPS_GPR_NAMES.map((name) => `$${name}`));

const REG = MIPS_REGISTER_LABELS;
const reg = (index) => REG[index & 31];
const hex = (value, width) => (value >>> 0).toString(16).toUpperCase().padStart(width, '0');
const signed16 = (value) => ((value & 0xffff) << 16) >> 16;

const COP0_NAMES = Object.freeze({ 8: 'BadVAddr', 12: 'SR', 13: 'Cause', 14: 'EPC', 15: 'PRId' });
const cop0 = (index) => {
  const n = index & 31;
  return COP0_NAMES[n] ? `$${n} (${COP0_NAMES[n]})` : `$${n}`;
};

const LOADS = Object.freeze({ 0x20: 'lb', 0x21: 'lh', 0x22: 'lwl', 0x23: 'lw', 0x24: 'lbu', 0x25: 'lhu', 0x26: 'lwr' });
const STORES = Object.freeze({ 0x28: 'sb', 0x29: 'sh', 0x2a: 'swl', 0x2b: 'sw', 0x2e: 'swr' });

function branchTarget(pc, simm) {
  return (pc + 4 + (simm << 2)) >>> 0;
}

function jumpTarget(pc, word) {
  return ((((pc + 4) & 0xf0000000) | ((word & 0x03ffffff) << 2)) >>> 0);
}

function decodeSpecial(word) {
  if (word === 0) return 'nop';
  const rs = reg((word >>> 21) & 31);
  const rt = reg((word >>> 16) & 31);
  const rd = reg((word >>> 11) & 31);
  const sa = (word >>> 6) & 31;
  switch (word & 0x3f) {
    case 0x00: return `sll ${rd}, ${rt}, ${sa}`;
    case 0x02: return `srl ${rd}, ${rt}, ${sa}`;
    case 0x03: return `sra ${rd}, ${rt}, ${sa}`;
    case 0x04: return `sllv ${rd}, ${rt}, ${rs}`;
    case 0x06: return `srlv ${rd}, ${rt}, ${rs}`;
    case 0x07: return `srav ${rd}, ${rt}, ${rs}`;
    case 0x08: return `jr ${rs}`;
    case 0x09: return (((word >>> 11) & 31) === 31) ? `jalr ${rs}` : `jalr ${rd}, ${rs}`;
    case 0x0c: return 'syscall';
    case 0x0d: return 'break';
    case 0x10: return `mfhi ${rd}`;
    case 0x11: return `mthi ${rs}`;
    case 0x12: return `mflo ${rd}`;
    case 0x13: return `mtlo ${rs}`;
    case 0x18: return `mult ${rs}, ${rt}`;
    case 0x19: return `multu ${rs}, ${rt}`;
    case 0x1a: return `div ${rs}, ${rt}`;
    case 0x1b: return `divu ${rs}, ${rt}`;
    case 0x20: return `add ${rd}, ${rs}, ${rt}`;
    case 0x21: return `addu ${rd}, ${rs}, ${rt}`;
    case 0x22: return `sub ${rd}, ${rs}, ${rt}`;
    case 0x23: return `subu ${rd}, ${rs}, ${rt}`;
    case 0x24: return `and ${rd}, ${rs}, ${rt}`;
    case 0x25: return `or ${rd}, ${rs}, ${rt}`;
    case 0x26: return `xor ${rd}, ${rs}, ${rt}`;
    case 0x27: return `nor ${rd}, ${rs}, ${rt}`;
    case 0x2a: return `slt ${rd}, ${rs}, ${rt}`;
    case 0x2b: return `sltu ${rd}, ${rs}, ${rt}`;
    default: return null;
  }
}

/** Disassemble the 32-bit little-endian word at `address` (one MIPS-I instruction). */
export function disassembleMips(readWord, address) {
  const pc = address >>> 0;
  let word = 0;
  try {
    word = Number(readWord(pc)) >>> 0;
  } catch {
    word = 0;
  }
  const bytes = [word & 0xff, (word >>> 8) & 0xff, (word >>> 16) & 0xff, (word >>> 24) & 0xff];
  const line = (text) => ({ address: pc, bytes, length: 4, text });
  if ((pc & 3) !== 0) return line(`.word 0x${hex(word, 8)}`);

  const op = (word >>> 26) & 0x3f;
  const rsIndex = (word >>> 21) & 31;
  const rtIndex = (word >>> 16) & 31;
  const rs = reg(rsIndex);
  const rt = reg(rtIndex);
  const imm = word & 0xffff;
  const simm = signed16(imm);
  let text = null;

  switch (op) {
    case 0x00:
      text = decodeSpecial(word);
      break;
    case 0x01: {
      const target = `0x${hex(branchTarget(pc, simm), 8)}`;
      if (rtIndex === 0x00) text = `bltz ${rs}, ${target}`;
      else if (rtIndex === 0x01) text = `bgez ${rs}, ${target}`;
      else if (rtIndex === 0x10) text = `bltzal ${rs}, ${target}`;
      else if (rtIndex === 0x11) text = `bgezal ${rs}, ${target}`;
      break;
    }
    case 0x02:
      text = `j 0x${hex(jumpTarget(pc, word), 8)}`;
      break;
    case 0x03:
      text = `jal 0x${hex(jumpTarget(pc, word), 8)}`;
      break;
    case 0x04:
      text = `beq ${rs}, ${rt}, 0x${hex(branchTarget(pc, simm), 8)}`;
      break;
    case 0x05:
      text = `bne ${rs}, ${rt}, 0x${hex(branchTarget(pc, simm), 8)}`;
      break;
    case 0x06:
      text = `blez ${rs}, 0x${hex(branchTarget(pc, simm), 8)}`;
      break;
    case 0x07:
      text = `bgtz ${rs}, 0x${hex(branchTarget(pc, simm), 8)}`;
      break;
    case 0x08:
      text = `addi ${rt}, ${rs}, ${simm}`;
      break;
    case 0x09:
      text = `addiu ${rt}, ${rs}, ${simm}`;
      break;
    case 0x0a:
      text = `slti ${rt}, ${rs}, ${simm}`;
      break;
    case 0x0b:
      text = `sltiu ${rt}, ${rs}, ${simm}`;
      break;
    case 0x0c:
      text = `andi ${rt}, ${rs}, 0x${hex(imm, 4)}`;
      break;
    case 0x0d:
      text = `ori ${rt}, ${rs}, 0x${hex(imm, 4)}`;
      break;
    case 0x0e:
      text = `xori ${rt}, ${rs}, 0x${hex(imm, 4)}`;
      break;
    case 0x0f:
      text = `lui ${rt}, 0x${hex(imm, 4)}`;
      break;
    case 0x10: {
      const rdIndex = (word >>> 11) & 31;
      if (rsIndex === 0x00) text = `mfc0 ${rt}, ${cop0(rdIndex)}`;
      else if (rsIndex === 0x04) text = `mtc0 ${rt}, ${cop0(rdIndex)}`;
      else if (word === 0x42000010) text = 'rfe';
      break;
    }
    default:
      if (Object.prototype.hasOwnProperty.call(LOADS, op)) text = `${LOADS[op]} ${rt}, ${simm}(${rs})`;
      else if (Object.prototype.hasOwnProperty.call(STORES, op)) text = `${STORES[op]} ${rt}, ${simm}(${rs})`;
      break;
  }
  return line(text ?? `.word 0x${hex(word, 8)}`);
}

/** Disassemble `before` words above and `after` words below `pc` (4-byte aligned). */
export function disassembleAroundMips(readWord, pc, before = 3, after = 9) {
  const target = Number(pc) >>> 0;
  const b = Math.max(0, Math.min(16, Math.trunc(Number(before)) || 0));
  const a = Math.max(0, Math.min(64, Math.trunc(Number(after)) || 0));
  const aligned = target - (target & 3);
  const beforeBytes = Math.min(b * 4, aligned);
  const count = Math.floor(beforeBytes / 4) + 1 + a;
  let addr = (aligned - beforeBytes) >>> 0;
  const lines = [];
  for (let i = 0; i < count; i++) {
    lines.push(disassembleMips(readWord, addr));
    addr = (addr + 4) >>> 0;
  }
  return lines;
}
