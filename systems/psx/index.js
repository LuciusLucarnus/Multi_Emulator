/**
 * PolyCore – PlayStation 1 foundation entry point.
 *
 * Round 38 added the R3000A CPU interpreter, the address-map/bus stub and the
 * MIPS hex test assembler. Round 39 added the GPU VRAM/command foundation and
 * the DMA controller (channels 2 GPU and 6 OTC). Round 40 adds the three root
 * counters/timers, the INTC (I_STAT/I_MASK -> Cause.IP2), controller ports
 * with the digital pad protocol, SIO0 registers and an SIO1 stub, plus the
 * PsxSystem wiring. Round 41 adds the CD-ROM controller (register map,
 * commands/FIFOs/IRQ2, sector pipeline from raw images) and the raw-image
 * reader with its synthetic test-image generator. Round 42 adds the SPU
 * (24 ADSR voices, Gaussian interpolation, ADPCM, noise, pitch modulation,
 * reverb presets, transfer FIFO, IRQ9 and stereo sample output). Round 43
 * adds the GTE/COP2 geometry engine (register file, all 22 commands, UNR
 * divide, FLAG/MAC/IR saturation, command cycle counts, versioned save state)
 * and attaches it to the R3000A CPU. MMU/TLB, cache, DMA channel 4 and BIOS
 * are still not implemented; see systems/psx/README.md.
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
  Gpu,
  GPU_VRAM_WIDTH,
  GPU_VRAM_HEIGHT,
  GPU_VRAM_HALFWORDS,
  GPU_VRAM_BYTES,
  GPU_FRAMEBUFFER_WIDTH,
  GPU_FRAMEBUFFER_HEIGHT,
  GPU_FRAMEBUFFER_BYTES,
  GPU_RESET_STATUS,
  GPU_VERSION,
  GPU_STATUS,
  GPU_NOT_MODELLED,
  GPU_DITHER_TABLE,
  GPU_SEMI_MODES,
  signExtend11,
  rgb888ToRgb555,
  unpackRgb555,
  ditherChannel,
  blendRgb555,
  decodeFillParams,
  decodeCopyParams,
  decodeVertex,
  triangleEdgesFit,
} from './Gpu.js';

export {
  PsxDma,
  Dma,
  PSX_DMA_BASE,
  PSX_DMA_DPCR,
  PSX_DMA_DICR,
  PSX_DMA_END,
  DMA_CHANNEL_COUNT,
  DMA_CHANNEL,
  DMA_CHANNEL_NAMES,
  DMA_IMPLEMENTED_CHANNELS,
  DMA_STUB_CHANNELS,
  DMA_DPCR_RESET,
  DMA_RAM_WINDOW,
  DMA_END_MARKER,
  DMA_CHCR,
  DMA_DICR,
} from './Dma.js';

export {
  PsxTimers,
  Timers,
  PSX_TIMERS_BASE,
  PSX_TIMERS_END,
  PSX_TIMER_COUNT,
  TIMER_IRQ_SOURCE,
  TIMER_REGISTER,
  TIMER_MODE,
  TIMER_CLOCK,
  TIMER_RESET_MODE,
  TIMER_PULSE_TICKS,
  TIMER_RESET_DWELL,
  TIMER_COUNTER_WRITE_DWELL,
  DOT_CLOCK_VIDEO_NUMERATOR,
  DOT_CLOCK_VIDEO_DENOMINATOR,
  DOT_CLOCK_DIVIDER_BY_WIDTH,
  DOT_CLOCK_DEFAULT_WIDTH,
  DOT_CLOCK_DIVIDER,
  HBLANK_PERIOD_CPU_CYCLES,
  TIMER_PULSE_MODEL_NOTE,
  TIMER_PRESCALER_DIV8,
  TIMER_NOT_MODELLED,
} from './Timers.js';

export {
  PsxCdImage,
  CdImage,
  PSX_CD_RAW_SECTOR_SIZE,
  PSX_CD_DATA_SIZE,
  PSX_CD_FORM2_DATA_SIZE,
  PSX_CD_WHOLE_SECTOR_SIZE,
  PSX_CD_FORM2_PAYLOAD_SIZE,
  PSX_CD_LEAD_IN_FRAMES,
  PSX_CD_FRAMES_PER_SECOND,
  PSX_CD_FRAMES_PER_MINUTE,
  PSX_CD_SYNC,
  PSX_CD_SUBMODE,
  isPackedBcd,
  bcdToBinary,
  binaryToBcd,
  lbaToMsf,
  msfToLba,
  bcdMsfToLba,
  msfToBcd,
  msfSecondsBcd,
} from './CdImage.js';

export {
  PsxCdrom,
  Cdrom,
  PSX_CDROM_BASE,
  PSX_CDROM_END,
  CDROM_COMMAND,
  CDROM_COMMAND_NAMES,
  CDROM_IRQ,
  CDROM_IRQ_NAMES,
  cdromIrqName,
  CDROM_STATUS,
  CDROM_MODE,
  CDROM_DEFAULT_MODE,
  CDROM_RESET_STATUS,
  CDROM_FIFO_SIZE,
  CDROM_RX_FIFO_SIZE,
  CDROM_COMMAND_DELAY_CYCLES,
  CDROM_SECOND_RESPONSE_DELAY_CYCLES,
  CDROM_SEEK_DELAY_CYCLES,
  CDROM_SECTOR_PERIOD_CYCLES,
  CDROM_TEST20_RESPONSE,
  CDROM_NOT_MODELLED,
} from './Cdrom.js';

export {
  PsxIntc,
  Intc,
  InterruptController,
  PSX_INTC_BASE,
  PSX_I_STAT,
  PSX_I_MASK,
  PSX_INTC_END,
  INTC_VALID_MASK,
  INTC_SOURCE,
  INTC_IRQ_LINE,
} from './Interrupt.js';

export {
  DigitalPad,
  Pads,
  PAD_PORT_COUNT,
  PAD_ADDRESS,
  PAD_READ_COMMAND,
  PAD_ID_DIGITAL_LOW,
  PAD_ID_DIGITAL_HIGH,
  PAD_ID_DIGITAL,
  PAD_HIZ_BYTE,
  PAD_BUTTON,
  PAD_NOT_MODELLED,
} from './Pads.js';

export {
  PsxSio,
  Sio,
  PSX_SIO_BASE,
  PSX_SIO_END,
  PSX_SIO0_BASE,
  PSX_SIO1_BASE,
  SIO_ACK_DELAY_CYCLES,
  SIO_ACK_PULSE_CYCLES,
  SIO_REGISTER,
  SIO_STATUS,
  SIO_CTRL,
  SIO_MODE_MASK,
  SIO_RX_FIFO_SIZE,
  SIO_NOT_MODELLED,
  SIO1_STUB_MESSAGE,
} from './Sio.js';

export {
  PsxSpu,
  Spu,
  SPU,
  PSX_SPU_BASE,
  PSX_SPU_END,
  SPU_RAM_SIZE,
  SPU_RAM_MASK,
  SPU_VOICE_COUNT,
  SPU_VOICE_REGISTER_COUNT,
  SPU_SAMPLE_RATE,
  SPU_CPU_CYCLES_PER_SAMPLE,
  SPU_TRANSFER_CYCLES_PER_HALFWORD,
  SPU_FIFO_HALFWORDS,
  SPU_REVERB_REGISTER_COUNT,
  SPU_ADPCM_BLOCK_BYTES,
  SPU_SAMPLES_PER_ADPCM_BLOCK,
  SPU_REVERB_SAMPLE_RATE,
  SPU_CAPTURE_BUFFER_BYTES,
  SPU_REGISTER,
  SPU_VOICE_REGISTER,
  SPU_CNT,
  SPU_STAT,
  SPU_TRANSFER_MODE,
  SPU_ADSR_PHASE,
  SPU_ADSR_PHASE_NAMES,
  SPU_ADPCM_FILTER_POS,
  SPU_ADPCM_FILTER_NEG,
  SPU_GAUSSIAN_TABLE,
  SPU_REVERB_FIR_COEFFICIENTS,
  SPU_REVERB_UPSAMPLE_COEFFICIENTS,
  SPU_REVERB_PRESETS,
  SPU_DEFAULT_REVERB_PRESET,
  SPU_MODEL_VALUES,
  SPU_NOT_MODELLED,
  SPU_SAVE_STATE_SYSTEM,
  SPU_SAVE_STATE_BLOCK,
  SPU_SAVE_STATE_VERSION,
} from './Spu.js';

export {
  PsxGte,
  Gte,
  GTE_DATA_REGISTER_COUNT,
  GTE_CONTROL_REGISTER_COUNT,
  GTE_SAVE_STATE_SYSTEM,
  GTE_SAVE_STATE_BLOCK,
  GTE_SAVE_STATE_VERSION,
  GTE_FLAG,
  GTE_FLAG_ERROR_MASK,
  GTE_FLAG_WRITE_MASK,
  GTE_COMMAND,
  GTE_COMMAND_CYCLES,
  GTE_UNR_TABLE,
  GTE_MODEL_VALUES,
} from './Gte.js';

export {
  PsxSystem,
  System,
  PSX_GPU_BASE,
  PSX_GPU_END,
  PSX_SPU_BASE as PSX_SYSTEM_SPU_BASE,
  PSX_SPU_END as PSX_SYSTEM_SPU_END,
} from './System.js';

export {
  assembleMips,
  parseHex,
  formatHex,
  parseRegister,
  evaluateExpression,
  REGISTER_NAMES,
} from './tools/asm-mips.js';
