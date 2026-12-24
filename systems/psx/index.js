/**
 * PolyCore – PlayStation 1 foundation entry point.
 *
 * This round only exports the R3000A CPU interpreter, the address-map/bus
 * stub and the MIPS hex test assembler. GPU, CD-ROM, SPU and timers are not
 * implemented yet; see systems/psx/README.md for the planned interfaces.
 */
export {
  R3000A,
  R3000A_RESET_VECTOR,
  R3000A_GENERAL_VECTOR,
  R3000A_GENERAL_VECTOR_BEV,
  R3000A_RESET_STATUS,
  R3000A_PRID,
  R3000A_STATUS,
  R3000A_CAUSE,
  R3000A_COP0,
  R3000A_EXCEPTION,
} from './R3000A.js';

export {
  PSX_RAM_SIZE,
  PSX_PHYSICAL_MASK,
  PSX_PHYSICAL_SPACE,
  PSX_REGION,
  PSX_REGION_RANGES,
  psxAddressRegion,
  PsxMemoryMap,
  PsxBus,
} from './Memory.js';

export {
  assembleMips,
  parseHex,
  formatHex,
  parseRegister,
  evaluateExpression,
  REGISTER_NAMES,
} from './tools/asm-mips.js';
