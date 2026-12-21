/**
 * PolyCore – 6502 disassembler for the debugger.
 */
import { OPCODES } from '../systems/nes/Cpu6502.js';

const MODE_LENGTHS = {
  imp: 1,
  acc: 1,
  imm: 2,
  zp: 2,
  zpx: 2,
  zpy: 2,
  rel: 2,
  indx: 2,
  indy: 2,
  abs: 3,
  absx: 3,
  absy: 3,
  ind: 3,
};

export function instructionLength(opcode) {
  return MODE_LENGTHS[OPCODES[opcode & 0xff].mode] ?? 1;
}

const hex2 = (value) => value.toString(16).toUpperCase().padStart(2, '0');
const hex4 = (value) => value.toString(16).toUpperCase().padStart(4, '0');

/**
 * Disassemble one instruction.
 * @param {(address:number)=>number} read8
 * @param {number} pc
 */
export function disassemble6502(read8, pc) {
  const address = pc & 0xffff;
  const opcode = read8(address) & 0xff;
  const op = OPCODES[opcode];
  const length = instructionLength(opcode);
  const b1 = length > 1 ? read8((address + 1) & 0xffff) & 0xff : 0;
  const b2 = length > 2 ? read8((address + 2) & 0xffff) & 0xff : 0;
  const word = b1 | (b2 << 8);

  let operand = '';
  switch (op.mode) {
    case 'imp':
      operand = '';
      break;
    case 'acc':
      operand = 'A';
      break;
    case 'imm':
      operand = `#$${hex2(b1)}`;
      break;
    case 'zp':
      operand = `$${hex2(b1)}`;
      break;
    case 'zpx':
      operand = `$${hex2(b1)},X`;
      break;
    case 'zpy':
      operand = `$${hex2(b1)},Y`;
      break;
    case 'abs':
      operand = `$${hex4(word)}`;
      break;
    case 'absx':
      operand = `$${hex4(word)},X`;
      break;
    case 'absy':
      operand = `$${hex4(word)},Y`;
      break;
    case 'indx':
      operand = `($${hex2(b1)},X)`;
      break;
    case 'indy':
      operand = `($${hex2(b1)}),Y`;
      break;
    case 'ind':
      operand = `($${hex4(word)})`;
      break;
    case 'rel': {
      const offset = b1 & 0x80 ? b1 - 0x100 : b1;
      operand = `$${hex4((address + 2 + offset) & 0xffff)}`;
      break;
    }
    default:
      operand = '';
  }

  const bytes = [opcode];
  if (length > 1) bytes.push(b1);
  if (length > 2) bytes.push(b2);
  return {
    address,
    opcode,
    name: op.name,
    mode: op.mode,
    bytes,
    text: operand ? `${op.name} ${operand}` : op.name,
    length,
    next: (address + length) & 0xffff,
    official: op.official,
  };
}
