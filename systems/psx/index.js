/**
 * PolyCore – PlayStation 1 foundation entry point.
 *
 * Round 38 added the R3000A CPU interpreter, the address-map/bus stub and the
 * MIPS hex test assembler. Round 39 adds the GPU VRAM/command foundation and
 * the DMA controller (channels 2 GPU and 6 OTC). CD-ROM, SPU, timers, INTC,
 * GTE and MDEC are still not implemented; see systems/psx/README.md.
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
  assembleMips,
  parseHex,
  formatHex,
  parseRegister,
  evaluateExpression,
  REGISTER_NAMES,
} from './tools/asm-mips.js';
