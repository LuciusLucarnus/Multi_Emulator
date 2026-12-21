/**
 * PolyCore – NES system public entry point.
 */
import { RomFormat } from '../../core/Cartridge.js';
import { parseInes, isInes, INES_HEADER_SIZE } from './InesParser.js';
import { NesCartridge } from './NesCartridge.js';
import { Nes, CONTROLLER_BUTTONS } from './Nes.js';
import { Cpu6502, OPCODES, FLAG, OFFICIAL_OPCODE_COUNT } from './Cpu6502.js';
import { Ppu, NES_PALETTE_RGB, SCREEN_WIDTH, SCREEN_HEIGHT } from './Ppu.js';
import { Apu } from './Apu.js';
import { Mapper, createMapper, registerMapper, supportedMappers, isMapperSupported } from './Mapper.js';
import { Mapper0 } from './Mapper0.js';
import { NTSC_TIMING, PAL_TIMING, DENDY_TIMING, timingForRegion } from './Timing.js';

/**
 * Register the iNES/NES 2.0 format with a RomLoader.
 * @param {import('../../core/Cartridge.js').RomLoader} loader
 */
export function registerNesRomFormat(loader) {
  return loader.register(
    new RomFormat({
      id: 'ines',
      name: 'iNES / NES 2.0',
      extensions: ['.nes'],
      detect: isInes,
      load: (bytes, options) => new NesCartridge(parseInes(bytes), options),
    }),
  );
}

/** Create a ready-to-run NES system from a cartridge. */
export function createNesSystem(cartridge, options = {}) {
  return new Nes(cartridge, options);
}

export {
  parseInes,
  isInes,
  INES_HEADER_SIZE,
  Nes,
  NesCartridge,
  CONTROLLER_BUTTONS,
  Cpu6502,
  OPCODES,
  FLAG,
  OFFICIAL_OPCODE_COUNT,
  Ppu,
  NES_PALETTE_RGB,
  SCREEN_WIDTH,
  SCREEN_HEIGHT,
  Apu,
  Mapper,
  Mapper0,
  createMapper,
  registerMapper,
  supportedMappers,
  isMapperSupported,
  NTSC_TIMING,
  PAL_TIMING,
  DENDY_TIMING,
  timingForRegion,
};
