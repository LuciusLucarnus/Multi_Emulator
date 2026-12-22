/**
 * PolyCore – NES system public entry point.
 */
import { RomFormat } from '../../core/Cartridge.js';
import { parseInes, isInes, INES_HEADER_SIZE } from './InesParser.js';
import { NesCartridge } from './NesCartridge.js';
import { Nes, CONTROLLER_BUTTONS } from './Nes.js';
import {
  Cpu6502,
  OPCODES,
  FLAG,
  OFFICIAL_OPCODE_COUNT,
  UNOFFICIAL_OPCODE_COUNT,
  UNOFFICIAL_OPCODE_NAMES,
} from './Cpu6502.js';
import { Ppu, NES_PALETTE_RGB, EMPHASIS_ATTENUATION, SCREEN_WIDTH, SCREEN_HEIGHT } from './Ppu.js';
import {
  Apu,
  SweepUnit,
  DmcChannel,
  DMC_RATE_TABLE,
  FRAME_SEQUENCER_4_STEP,
  FRAME_SEQUENCER_4_STEP_PERIOD,
  FRAME_SEQUENCER_5_STEP,
  FRAME_SEQUENCER_5_STEP_PERIOD,
  PAL_FRAME_SEQUENCER_4_STEP_PERIOD,
  PAL_FRAME_SEQUENCER_5_STEP_PERIOD,
  mixChannels,
  linearMixChannels,
  mixExpansionAudio,
  MIXER_PULSE_TABLE,
  MIXER_TND_TABLE,
  MIXER_PCM_UNITS,
  MIXER_MAX_TND_INDEX,
} from './Apu.js';
import { Mapper, createMapper, registerMapper, supportedMappers, isMapperSupported } from './Mapper.js';
import { Mapper0 } from './Mapper0.js';
import { Mapper1 } from './Mapper1.js';
import { Mapper2 } from './Mapper2.js';
import { Mapper3 } from './Mapper3.js';
import { Mapper4 } from './Mapper4.js';
import { Mapper5 } from './Mapper5.js';
import { Mapper6 } from './Mapper6.js';
import { Mapper7 } from './Mapper7.js';
import { Mapper9 } from './Mapper9.js';
import { Mapper10 } from './Mapper10.js';
import { Mapper11 } from './Mapper11.js';
import { Mapper16, Mapper159, BandaiSerialEeprom, BANDAI_MIRRORING_MODES } from './Mapper16.js';
import {
  Mapper18,
  Mapper18Adpcm,
  defaultSs88006AdpcmRom,
  SS88006_PRG_MASK,
  SS88006_IRQ_MASKS,
  SS88006_ADPCM_CPU_CLOCK,
  SS88006_ADPCM_SAMPLE_RATE,
  SS88006_ADPCM_RESET_CYCLES,
  SS88006_ADPCM_START_INHIBIT_CYCLES,
  SS88006_ADPCM_SAMPLE_COUNT,
  SS88006_ADPCM_SAMPLE_BYTES,
  SS88006_ADPCM_STATE_TABLE,
  SS88006_ADPCM_STEP_TABLE,
} from './Mapper18.js';
import { Mapper19, NAMCO163_RAM_SIZE, NAMCO163_SAMPLE_PERIOD, NAMCO163_IRQ_MAX, NAMCO163_MIX_GAIN, NAMCO163_MIX_GAIN_DB } from './Mapper19.js';
import { Mapper21 } from './Mapper21.js';
import { Mapper22, VRC2A_CHR_SHIFT } from './Mapper22.js';
import { Mapper23 } from './Mapper23.js';
import { Mapper24 } from './Mapper24.js';
import { Mapper25 } from './Mapper25.js';
import { Mapper26 } from './Mapper26.js';
import { Mapper28, ACTION53_CHR_RAM_SIZE, ACTION53_MIRRORING, ACTION53_BANK_SIZE_MASKS } from './Mapper28.js';
import { Mapper30, UNROM512_CHR_RAM_SIZE, UNROM512_MAX_PRG_SIZE, UNROM512_FLASH_BANK_SIZE, UNROM512_FLASH_SECTOR_SIZE, UNROM512_FLASH_TIMING, UNROM512_FLASH_MODES } from './Mapper30.js';
import { Mapper33, TaitoBankingBase } from './Mapper33.js';
import {
  Mapper34,
  MAPPER34_PRG_BANK_SIZE,
  MAPPER34_NINA_CHR_BANK_SIZE,
  MAPPER34_MAX_PRG_SIZE,
  MAPPER34_MAX_CHR_SIZE,
} from './Mapper34.js';
import { Mapper48, TC0690_IRQ_DELAY_CYCLES } from './Mapper48.js';
import { Mapper64, RAMBO1_IRQ_DELAY, RAMBO1_PRESCALER_MASK } from './Mapper64.js';
import { Mapper66 } from './Mapper66.js';
import { Mapper67, SUNSOFT3_MIRRORING_MODES } from './Mapper67.js';
import { Mapper68, SUNSOFT4_MIRRORING_MODES, SUNSOFT4_MIRRORING_PAGES } from './Mapper68.js';
import {
  Mapper69,
  Sunsoft5bAudio,
  SUNSOFT5B_REGISTERS,
  SUNSOFT5B_DAC_LEVELS,
  SUNSOFT5B_DAC_STEPS,
  SUNSOFT5B_DAC_STEP_DB,
  SUNSOFT5B_HIGHPASS_HZ,
  SUNSOFT5B_OUTPUT_HIGHPASS_HZ,
  SUNSOFT5B_HIGHPASS_ALPHA,
  SUNSOFT5B_OUTPUT_HIGHPASS_ALPHA,
  SUNSOFT5B_AMPLIFIER_THRESHOLD,
  SUNSOFT5B_AMPLIFIER_RATIO,
  SUNSOFT5B_OUTPUT_SCALE,
} from './Mapper69.js';
import { Mapper71 } from './Mapper71.js';
import {
  Mapper75,
  VRC1_PRG_BANK_SIZE,
  VRC1_CHR_BANK_SIZE,
  VRC1_MAX_PRG_SIZE,
  VRC1_MAX_CHR_SIZE,
} from './Mapper75.js';
import {
  Mapper78,
  IREM78_PRG_BANK_SIZE,
  IREM78_CHR_BANK_SIZE,
  IREM78_MAX_PRG_SIZE,
  IREM78_MAX_CHR_SIZE,
} from './Mapper78.js';
import {
  Mapper79,
  MAPPER79_PRG_BANK_SIZE,
  MAPPER79_CHR_BANK_SIZE,
  MAPPER79_MAX_PRG_SIZE,
  MAPPER79_MAX_CHR_SIZE,
  MAPPER79_REGISTER_MASK,
  MAPPER79_REGISTER_VALUE,
} from './Mapper79.js';
import {
  Mapper85,
  Vrc7Audio,
  Vrc7Channel,
  VRC7_SELECT_DELAY_CYCLES,
  VRC7_DATA_DELAY_CYCLES,
} from './Mapper85.js';
import { Mapper111, CHEAPOCABRA_PPU_RAM_SIZE, CHEAPOCABRA_CHR_PAGE_SIZE, CHEAPOCABRA_NAMETABLE_BASE, CHEAPOCABRA_NAMETABLE_PAGE_SIZE } from './Mapper111.js';
import { Mapper210, NAMCO210_MIRRORING, NAMCO210_PRG_REGS, NAMCO210_CHR_REGS } from './Mapper210.js';
import { Mapper215, UNL8237_ADDR_LUTS, UNL8237_DATA_LUTS, SUGAR_SOFTEC_OUTER_RESET } from './Mapper215.js';
import { Mapper232, QUATTRO_PRG_PAGE_SIZE, QUATTRO_PRG_BLOCK_SIZE, QUATTRO_MAX_PRG_SIZE } from './Mapper232.js';
import { Vrc2Base, VRC_WIRINGS } from './Vrc2.js';
import { Vrc6, Vrc6Audio, Vrc6Pulse, Vrc6Saw, VRC6_PULSE_DUTY_STEPS, VRC6_SAW_STEPS } from './Vrc6.js';
import {
  NTSC_TIMING,
  PAL_TIMING,
  DENDY_TIMING,
  NTSC_FRAME_SEQUENCER,
  PAL_FRAME_SEQUENCER,
  frameSequencerForTiming,
  timingForRegion,
} from './Timing.js';
import { RewindBuffer, DEFAULT_REWIND_SECONDS } from './Rewind.js';
import { InputRecording, INPUT_RECORDING_VERSION, INPUT_CONTROLLER_PORTS, hashNesState } from './InputMovie.js';
import {
  NES_SAVE_STATE_VERSION,
  NES_ROM_CHECKSUM_PATTERN,
  computeRomChecksum,
} from './SaveState.js';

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
  UNOFFICIAL_OPCODE_COUNT,
  UNOFFICIAL_OPCODE_NAMES,
  Ppu,
  NES_PALETTE_RGB,
  EMPHASIS_ATTENUATION,
  SCREEN_WIDTH,
  SCREEN_HEIGHT,
  Apu,
  FRAME_SEQUENCER_4_STEP,
  FRAME_SEQUENCER_4_STEP_PERIOD,
  FRAME_SEQUENCER_5_STEP,
  FRAME_SEQUENCER_5_STEP_PERIOD,
  PAL_FRAME_SEQUENCER_4_STEP_PERIOD,
  PAL_FRAME_SEQUENCER_5_STEP_PERIOD,
  SweepUnit,
  DmcChannel,
  DMC_RATE_TABLE,
  mixChannels,
  linearMixChannels,
  mixExpansionAudio,
  MIXER_PULSE_TABLE,
  MIXER_TND_TABLE,
  MIXER_PCM_UNITS,
  MIXER_MAX_TND_INDEX,
  RewindBuffer,
  DEFAULT_REWIND_SECONDS,
  InputRecording,
  INPUT_RECORDING_VERSION,
  INPUT_CONTROLLER_PORTS,
  hashNesState,
  NES_SAVE_STATE_VERSION,
  NES_ROM_CHECKSUM_PATTERN,
  computeRomChecksum,
  Mapper,
  Mapper0,
  Mapper1,
  Mapper2,
  Mapper3,
  Mapper4,
  Mapper5,
  Mapper6,
  Mapper7,
  Mapper9,
  Mapper10,
  Mapper11,
  Mapper16,
  Mapper159,
  BandaiSerialEeprom,
  BANDAI_MIRRORING_MODES,
  Mapper18,
  Mapper18Adpcm,
  defaultSs88006AdpcmRom,
  SS88006_PRG_MASK,
  SS88006_IRQ_MASKS,
  SS88006_ADPCM_CPU_CLOCK,
  SS88006_ADPCM_SAMPLE_RATE,
  SS88006_ADPCM_RESET_CYCLES,
  SS88006_ADPCM_START_INHIBIT_CYCLES,
  SS88006_ADPCM_SAMPLE_COUNT,
  SS88006_ADPCM_SAMPLE_BYTES,
  SS88006_ADPCM_STATE_TABLE,
  SS88006_ADPCM_STEP_TABLE,
  Mapper19,
  Mapper21,
  Mapper22,
  VRC2A_CHR_SHIFT,
  Mapper23,
  Mapper24,
  Mapper25,
  Mapper26,
  Mapper28,
  ACTION53_CHR_RAM_SIZE,
  ACTION53_MIRRORING,
  ACTION53_BANK_SIZE_MASKS,
  Mapper30,
  UNROM512_CHR_RAM_SIZE,
  UNROM512_MAX_PRG_SIZE,
  UNROM512_FLASH_BANK_SIZE,
  UNROM512_FLASH_SECTOR_SIZE,
  UNROM512_FLASH_TIMING,
  UNROM512_FLASH_MODES,
  Mapper33,
  TaitoBankingBase,
  Mapper34,
  MAPPER34_PRG_BANK_SIZE,
  MAPPER34_NINA_CHR_BANK_SIZE,
  MAPPER34_MAX_PRG_SIZE,
  MAPPER34_MAX_CHR_SIZE,
  Mapper48,
  TC0690_IRQ_DELAY_CYCLES,
  Mapper64,
  RAMBO1_IRQ_DELAY,
  RAMBO1_PRESCALER_MASK,
  Mapper66,
  Mapper67,
  SUNSOFT3_MIRRORING_MODES,
  Mapper68,
  SUNSOFT4_MIRRORING_MODES,
  SUNSOFT4_MIRRORING_PAGES,
  Mapper69,
  Sunsoft5bAudio,
  SUNSOFT5B_REGISTERS,
  SUNSOFT5B_DAC_LEVELS,
  SUNSOFT5B_DAC_STEPS,
  SUNSOFT5B_DAC_STEP_DB,
  SUNSOFT5B_HIGHPASS_HZ,
  SUNSOFT5B_OUTPUT_HIGHPASS_HZ,
  SUNSOFT5B_HIGHPASS_ALPHA,
  SUNSOFT5B_OUTPUT_HIGHPASS_ALPHA,
  SUNSOFT5B_AMPLIFIER_THRESHOLD,
  SUNSOFT5B_AMPLIFIER_RATIO,
  SUNSOFT5B_OUTPUT_SCALE,
  Mapper71,
  Mapper75,
  VRC1_PRG_BANK_SIZE,
  VRC1_CHR_BANK_SIZE,
  VRC1_MAX_PRG_SIZE,
  VRC1_MAX_CHR_SIZE,
  Mapper78,
  IREM78_PRG_BANK_SIZE,
  IREM78_CHR_BANK_SIZE,
  IREM78_MAX_PRG_SIZE,
  IREM78_MAX_CHR_SIZE,
  Mapper79,
  MAPPER79_PRG_BANK_SIZE,
  MAPPER79_CHR_BANK_SIZE,
  MAPPER79_MAX_PRG_SIZE,
  MAPPER79_MAX_CHR_SIZE,
  MAPPER79_REGISTER_MASK,
  MAPPER79_REGISTER_VALUE,
  Mapper85,
  Vrc7Audio,
  Vrc7Channel,
  VRC7_SELECT_DELAY_CYCLES,
  VRC7_DATA_DELAY_CYCLES,
  Mapper111,
  CHEAPOCABRA_PPU_RAM_SIZE,
  CHEAPOCABRA_CHR_PAGE_SIZE,
  CHEAPOCABRA_NAMETABLE_BASE,
  CHEAPOCABRA_NAMETABLE_PAGE_SIZE,
  Mapper210,
  NAMCO210_MIRRORING,
  NAMCO210_PRG_REGS,
  NAMCO210_CHR_REGS,
  Mapper215,
  UNL8237_ADDR_LUTS,
  UNL8237_DATA_LUTS,
  SUGAR_SOFTEC_OUTER_RESET,
  Mapper232,
  QUATTRO_PRG_PAGE_SIZE,
  QUATTRO_PRG_BLOCK_SIZE,
  QUATTRO_MAX_PRG_SIZE,
  Vrc2Base,
  VRC_WIRINGS,
  Vrc6,
  Vrc6Audio,
  Vrc6Pulse,
  Vrc6Saw,
  VRC6_PULSE_DUTY_STEPS,
  VRC6_SAW_STEPS,
  NAMCO163_RAM_SIZE,
  NAMCO163_SAMPLE_PERIOD,
  NAMCO163_IRQ_MAX,
  NAMCO163_MIX_GAIN,
  NAMCO163_MIX_GAIN_DB,
  createMapper,
  registerMapper,
  supportedMappers,
  isMapperSupported,
  NTSC_TIMING,
  PAL_TIMING,
  DENDY_TIMING,
  NTSC_FRAME_SEQUENCER,
  PAL_FRAME_SEQUENCER,
  frameSequencerForTiming,
  timingForRegion,
};
