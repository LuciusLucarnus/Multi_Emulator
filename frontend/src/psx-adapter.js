// @ts-check
// Real PlayStation 1 adapter for the core in systems/psx/.
//
// The PSX core is pure JavaScript (no WASM build exists or is needed), so this
// adapter talks directly to the R3000A CPU, the PsxBus RAM stub, the GPU
// (`Gpu.js`) and the DMA controller (`Dma.js`). It imports those modules
// directly instead of `systems/psx/index.js`, because the core entry point
// also re-exports the Node-only assembler CLI (`tools/asm-mips.js` imports
// `node:fs`), which a browser cannot load.
//
// Round 33 wires GPU and DMA: GP0/GP1 live at 0x1F801810/0x1F801814 and DMA at
// 0x1F801080-0x1F8010FF. Each frame shows the real 320x240 RGB888 image from
// `Gpu.getFramebuffer()` (black while display is off); the debugger reads the
// live 1024x512 halfword VRAM, GPUSTAT, the last GP0/GP1 commands and the DMA
// channels/DICR. The adapter wraps `gpu.writeGp0`/`gpu.writeGp1` only to keep
// that small command history (port address, raw word, decoded name).
//
// Round 34 uses `PsxSystem` so every CPU step also ticks the three root
// counters/timers and SIO0, delivers timer/INTC/DMA/pad IRQs and drives the
// CPU Cause.IP2 line. The DigitalPad on port 1 receives the frame input mask
// (arrow keys/WASD, Enter/Space, X/O/V/T and the Gamepad API via psx-input.js).
// The pad button register is always readable; SIO0 transfers bytes only while
// the program keeps JOY_CTRL.1 (Select) active and ignores DR writes otherwise.
//
// Round 35 uses the Round 41 CD-ROM controller inside `PsxSystem`
// (`machine.cdrom`): the debugger reads the index/HSTS register, HINTMSK and
// HINTSTS IRQ flags, the parameter, result and data FIFOs, the last accepted
// commands (small adapter log of COMMAND writes, names from the core), the
// current sector header/subheader and the controller counters straight from
// the core. No BIOS data is loaded. Programs that build the CD-ROM register
// window (1F801800h-1F801803h) or use DMA channel 4 need a raw CD test image
// from `tests/psx/images/` (R41: 90 sectors, R48/R49: 24 sectors) and are
// rejected with a clear error naming the images when none is supplied.
//
// Loaded programs are plain-text test programs only: PolyCore hex format
// (`@Origin` plus 8-digit hex words, `#`/`;` comments) as produced by
// `systems/psx/tools/psx-test-bins.js` into `tests/psx/bins/*.hex` and
// `tests/psx/programs/*.hex`. BIOS dumps, PS-X EXE and ELF binaries are
// rejected with a clear error; raw 2352-byte CD test images load separately via
// `image`, `loadROM(rom, { image })` or `setCdImage(image)`.
//
// Round 36 uses the Round 42 SPU inside `PsxSystem` (`machine.spu`): the
// debugger reads control/status, transfer address/FIFO, main volume, the 32
// reverb registers with preset, IRQ address/flags, KON/KOFF/PMON/NON/EON/ENDX,
// the noise LFSR and all 24 voices (phase, ENVX level, current volume, pitch,
// start/repeat address, loop flags, ENDX) straight from the core. The core's
// stereo sample callback (`spu.setSamplesCallback`) feeds `drainAudioStereo()`,
// so the app audio mixer plays the PSX output with the shared volume and mute
// controls; silent frames are reported as silent, not as success. GTE,
// MMU/TLB, cache and BIOS/HLE still do not exist in the core and no save
// states are implemented. Those limits plus the SPU and CD-ROM model values
// are shown as info notes in the UI.
//
// Round 37 uses the Round 43 GTE (COP2) inside `PsxSystem` (`machine.gte`):
// the debugger reads all 32 data registers and 32 control registers via
// readDataRegister/readControlRegister, FLAG (control register 31), LZCR via
// readLzcr() (data register 31 reads the last command cycle count in this
// core), the last command word/opcode and its cycle count, the command and
// unknown-command counters and whether the loaded program contains COP2
// instructions. GTE test programs (gte-*.hex) use only COP2 and run without a
// CD image or BIOS. Round 39 adds the GTE→GPU 3D chain (3d-*.hex, Round 45
// core programs): the adapter observes NCLIP results and GP0 polygon writes
// to show the chain per frame; see the Round 39 note below.
//
// Round 38 uses the Round 44 TLB and cache inside `PsxSystem` (`machine.tlb`,
// `machine.cache`): the debugger reads all 64 TLB entries (EntryHi/Lo0/Lo1/
// PageMask, VPN, ASID, PFN, V/D/G flags, page size), the COP0 registers Index,
// Random, EntryHi, EntryLo0, EntryLo1, Context, BadVAddr and EPC, the I-cache
// tags (256 lines with address and valid bits), BCC, IsC/CM and the cache
// counters straight from the core. The CPU access methods are wrapped (without
// touching the core) to remember the last CPU address, access kind and width;
// the snapshot maps it virtual -> physical -> region (RAM, scratchpad, I/O,
// BIOS, expansion, unmapped) through the same TLB/segment rules. The core does
// not track a last-used TLB entry, so `tlb.lastUsedIndex` stays null (the UI
// says "not available" instead of inventing one). Model limits are now
// `BIOS/HLE`; the TLB is an honest model because the real PS1 has no TLB.
//
// Round 39 uses the Round 45 GTE->GPU programs (3d-*.hex) with the existing
// core and adds NO core fields: the adapter wraps the GTE instance's
// executeCommand method (same pattern as the CPU/GPU wrappers) to count NCLIP
// results (MAC0 positive, zero, negative = discarded backface) and to record
// the last projected SZ3 after RTPS/RTPT, and it extends the GP0 write wrapper
// to log the last 10 GP0 polygon commands with vertex count and texture flag
// (observed at the GP0 port, including DMA2 writes). Counters are kept per
// emulator frame (history of the last 8 frames) and reset on reset(). The
// depth slot uses the Round 45 model convention 15 - min(15, SZ3 >> 5); the
// observed GP0 counters stay separate from the core counters.
//
// Round 40 uses the Round 46 core debug values (no core changes): runFrame()
// opens and closes core frames with PsxSystem.beginFrame()/endFrame() and
// getDebugSnapshot() adds `gpu3d.coreDebug` with the live SHA-256 frame hash
// (320x240 RGB888, 230400 bytes), the per-frame GPU/GTE/DMA counters
// (polygonsDrawn, trianglesDrawn, backfacesRejected, clippedPrimitives,
// pixelsDrawn, dmaBlocks), cumulative totals, the last completed frame, the
// OT tracker (base, slotCount, usedSlots, source) and an adapter-collected
// history of the last 8 completed frames. Fields the core does not provide
// stay null ("not available" in the UI), nothing is invented. The adapter
// added saveState()/loadState() with the core's save-state v4 (CPU, TLB,
// cache, GTE, SPU, GPU/VRAM, DMA, OT, 2 MiB RAM, debug); Round 41 extends this
// to v5 with 15 blocks. Loading a v1-v4 state migrates it and the snapshot
// reports `saveState.migrated` plus `migratedFrom` so the UI can show the hint.
//
// Round 41 uses the Round 47 core values: save-state v5 with 15 blocks
// (timers, intc, pads, sio, cdrom added; v1-v4 states load migrated), the INTC
// service order/pending sources/next IRQ plus the optional dbg-irq program log,
// the CPU-written OT tracker (source 'cpu') and the rewind ring buffer
// (default 300 frames, up to 1800; rewind, single-frame step and forward
// through the stored ring entries). Messages/patches missing in a snapshot
// stay null ("not available" in the UI), nothing is invented.
//
// Round 42 uses the Round 48 core values: CD audio (XA-ADPCM/CD-DA decode,
// audio queue, XA channel/coding, Mute/Demute, CD volume AVOL/AVOLR with
// 0x0080 = 100 %, ATV matrix) and DMA channel 4 (RAM <-> SPU RAM). The cdrom
// snapshot gains the live audio/queue/XA/CD-DA/mute/ATV fields, the spu
// snapshot the CD volume/mixing fields and the dma snapshot the DMA4 counters
// and waiting state; the debugger shows them in the existing CD-ROM tab (no
// new tab). The three Round 48 programs (cd-xa.hex, cd-cdda.hex, dma4.hex)
// need the core-owned R48 test image and are rejected like the R41 CD-ROM
// programs at round 42 (the detector also covers the KSEG1 alias 0xBF801800
// and DMA channel 4 registers); since round 43 the frontend loads the images
// and runs those programs.
//
// Round 43 uses the Round 49 CD data path: the frontend loads raw 2352-byte
// test images from tests/psx/images/ (R41 90 sectors, R48/R49 24 sectors) via
// the ROM picker or automatically for a CD program; `loadROM(rom, { image })`
// and `setCdImage(image)` pass them to `machine.cdrom.loadImage`. The R41,
// R48 and R49 programs (12 hex files) now run through the frontend adapter
// and their self-check log (pass word 1, marker 600Dh in RAM at 8001F000h)
// plus framebuffer color match the core golden values. The cdrom snapshot
// adds the 8-sector ring state (fill, LBAs, overruns/skips/flushes), BFRD /
// DRQSTS, EDC/ECC/Q-CRC error counters and the synthesised subchannel Q
// (track, index, relative/absolute MSF, CRC status) of the presented sector;
// the dma snapshot adds waitingForCdrom, cdromResume and the DMA3/DMA4
// counters (cdromWords/Blocks/Transfers, spuWords/Blocks/Transfers/Cycles/
// BusConflicts). Save-state info reports block version 1 for the 14 versioned
// blocks (CPU block has no version field).
//
// Round 44 uses the Round 50 core values: the three Round 50 programs
// (mdec-decode.hex, cd-shell-door.hex, memcard-roundtrip.hex) run through the
// frontend adapter; the R49 image now also serves cd-shell-door.hex, while
// mdec-decode.hex and memcard-roundtrip.hex need no image. The snapshots add
// `mdec` (status bits Busy/DREQ0/DREQ1/depth/sign/bit15/error, remaining
// words, last error, command counters, quant/scale tables, 24x16 VRAM
// excerpt at (0,0)), `memoryCard` (128 KiB card, used sectors with checksums
// and bytes, flag, last command, missing card on port 2, counters) and the
// CD shell/door, spin-up, seek distance and 1x/2x fields straight from the
// core. The debugger adds MDEC and Memory Card tabs and extends the CD-ROM
// tab; nothing is invented.

import {
  PsxBus,
  PSX_RAM_SIZE,
  PSX_PHYSICAL_MASK,
  PSX_REGION,
  PSX_REGION_RANGES,
  psxAddressRegion,
} from '../../systems/psx/Memory.js';
import {
  tlbEntryLoValid,
  tlbEntryLoDirty,
  tlbEntryLoGlobal,
  tlbEntryLoNonCacheable,
  tlbPageSizeForMask,
  PSX_TLB_SAVE_STATE_VERSION,
} from '../../systems/psx/Tlb.js';
import { PSX_CACHE_SAVE_STATE_VERSION } from '../../systems/psx/Cache.js';
import {
  Gpu,
  GPU_VRAM_WIDTH,
  GPU_VRAM_HEIGHT,
  GPU_FRAMEBUFFER_WIDTH,
  GPU_FRAMEBUFFER_HEIGHT,
  GPU_SAVE_STATE_VERSION,
} from '../../systems/psx/Gpu.js';
import { PsxDma, DMA_CHANNEL_COUNT, DMA_CHANNEL_NAMES, DMA_SAVE_STATE_VERSION } from '../../systems/psx/Dma.js';
import {
  PsxSystem,
  PSX_SAVE_STATE_VERSION,
  PSX_SAVE_STATE_BLOCKS,
  PSX_MEMORY_SAVE_STATE_VERSION,
  PSX_OT_SAVE_STATE_VERSION,
  PSX_DEBUG_SAVE_STATE_VERSION,
} from '../../systems/psx/System.js';
import { INTC_PRIORITY_ORDER, INTC_SAVE_STATE_VERSION } from '../../systems/psx/Interrupt.js';
import { TIMER_SAVE_STATE_VERSION } from '../../systems/psx/Timers.js';
import { GTE_SAVE_STATE_VERSION } from '../../systems/psx/Gte.js';
import {
  PSX_REWIND_DEFAULT_FRAMES,
  PSX_REWIND_MAX_FRAMES,
  PSX_REWIND_MIN_FRAMES,
  PSX_REWIND_FPS,
} from '../../systems/psx/Rewind.js';
import {
  CDROM_RING_SECTORS,
  CDROM_SAVE_STATE_VERSION,
  cdromIrqName,
  CDROM_SPINUP_CYCLES,
  CDROM_SHELL_CLOSE_CYCLES,
  CDROM_SEEK_DELAY_CYCLES,
  CDROM_SEEK_DISTANCE_CYCLES,
  CDROM_SEEK_MAX_DISTANCE_CYCLES,
  CDROM_SECTOR_PERIOD_CYCLES,
} from '../../systems/psx/Cdrom.js';
import { MDEC_STATUS } from '../../systems/psx/Mdec.js';
import {
  MEMORY_CARD_SIZE,
  MEMORY_CARD_SECTOR_SIZE,
  MEMORY_CARD_SECTOR_COUNT,
  MEMORY_CARD_FLAG_NEW,
  MEMORY_CARD_READ,
  MEMORY_CARD_WRITE,
  MEMORY_CARD_GET_ID,
} from '../../systems/psx/MemoryCard.js';
import {
  CD_AUDIO_QUEUE_MAX_FRAMES,
  CDDA_SECTOR_FRAMES,
  decodeXaCodingInfo,
} from '../../systems/psx/CdAudio.js';
import { PAD_BUTTON, PAD_SAVE_STATE_VERSION } from '../../systems/psx/Pads.js';
import { SIO_CTRL, SIO_REGISTER, SIO_RX_FIFO_SIZE, SIO_SAVE_STATE_VERSION } from '../../systems/psx/Sio.js';
import {
  SPU_ADSR_PHASE_NAMES,
  SPU_CPU_CYCLES_PER_SAMPLE,
  SPU_FIFO_HALFWORDS,
  SPU_REVERB_REGISTER_COUNT,
  SPU_SAMPLE_RATE,
  SPU_VOICE_COUNT,
  SPU_SAVE_STATE_VERSION,
} from '../../systems/psx/Spu.js';
import { INPUT_BITS } from './input.js';
import { fnv1a32, hashHex } from './bytes.js';
import { disassembleMips, disassembleAroundMips, MIPS_GPR_NAMES } from './psx-disasm.js';
import { PSX_GP0_PORT, PSX_GP1_PORT, psxGp0CommandName, psxGp1CommandName } from './psx-gpu-log.js';

/** Virtual address space the debugger can show: KUSEG + KSEG0 + KSEG1. */
export const PSX_ADAPTER_MEMORY_SIZE = 0xc0000000;
export const PSX_CPU_CLOCK = 33868800;
/** R3000A cycles per 59.94 Hz video frame (model budget; one instruction = one cycle). */
export const PSX_CYCLES_PER_FRAME = Math.floor(PSX_CPU_CLOCK / 59.94);
export const PSX_FRAME_WIDTH = 320;
export const PSX_FRAME_HEIGHT = 240;
export const PSX_HEX_FORMAT = 'PolyCore PSX hex';
/** GPU I/O ports (physical): GP0/GPUREAD at +0, GP1/GPUSTAT at +4. */
export const PSX_GPU_PORT = PSX_GP0_PORT;
export const PSX_GPU_STATUS_PORT = PSX_GP1_PORT;
/** DMA register window (physical) as mapped on the bus. */
export const PSX_DMA_BASE_ADDRESS = 0x1f801080;
export const PSX_DMA_END_ADDRESS = 0x1f8010ff;
/** Number of remembered GP0 and GP1 commands for the debugger list. */
export const PSX_GPU_COMMAND_LOG_LIMIT = 10;
/** Number of remembered accepted CD-ROM commands for the debugger list. */
export const PSX_CDROM_COMMAND_LOG_LIMIT = 10;
/** Round 39: number of remembered GP0 polygon commands for the 3D chain view. */
export const PSX_3D_POLYGON_LOG_LIMIT = 10;
/** Round 39: number of kept per-frame 3D chain histories. */
export const PSX_3D_FRAME_HISTORY_LIMIT = 8;
/** Round 44: VRAM excerpt with the debuggable MDEC picture (24x16 at 0,0). */
export const PSX_MDEC_VRAM_REGION = Object.freeze({ x: 0, y: 0, width: 24, height: 16, halfwords: 384 });
/** Round 44: memory-card JOY command byte names (PSX-SPX). */
export const PSX_CARD_COMMAND_NAMES = Object.freeze({
  [MEMORY_CARD_READ]: 'read',
  [MEMORY_CARD_WRITE]: 'write',
  [MEMORY_CARD_GET_ID]: 'get-id',
});

function createCardTrafficPort() {
  return {
    sessionBytes: 0,
    lastCommand: null,
    lastCommandByte: null,
    lastSent: null,
    lastResponse: null,
    lastAck: null,
    lastDevice: null,
    exchanges: 0,
  };
}

function createMemoryCardTraffic() {
  return {
    lastPort: null,
    lastCommand: null,
    lastCommandByte: null,
    ports: [createCardTrafficPort(), createCardTrafficPort()],
  };
}

/** Versioned save-state blocks and their core versions (Round 43; block version 1). */
export const PSX_SAVE_STATE_BLOCK_VERSIONS = Object.freeze({
  cpu: null, // raw R3000A register block without a version field
  tlb: PSX_TLB_SAVE_STATE_VERSION,
  cache: PSX_CACHE_SAVE_STATE_VERSION,
  gte: GTE_SAVE_STATE_VERSION,
  spu: SPU_SAVE_STATE_VERSION,
  gpu: GPU_SAVE_STATE_VERSION,
  dma: DMA_SAVE_STATE_VERSION,
  ot: PSX_OT_SAVE_STATE_VERSION,
  memory: PSX_MEMORY_SAVE_STATE_VERSION,
  debug: PSX_DEBUG_SAVE_STATE_VERSION,
  timers: TIMER_SAVE_STATE_VERSION,
  intc: INTC_SAVE_STATE_VERSION,
  pads: PAD_SAVE_STATE_VERSION,
  sio: SIO_SAVE_STATE_VERSION,
  cdrom: CDROM_SAVE_STATE_VERSION,
});

/** Current save-state block version: 1 for every versioned block. */
export const PSX_SAVE_STATE_BLOCK_VERSION = 1;

/**
 * Core-owned CD test images (Round 43). Raw 2352-byte sectors from
 * tests/psx/images/; tracks/region/discType match the core tools, kept here
 * because the core tool modules import node:fs and cannot load in a browser.
 */
export const PSX_CD_IMAGE_CATALOG = Object.freeze([
  Object.freeze({
    file: 'polycore-r41-cd.img',
    path: 'psx/images/polycore-r41-cd.img',
    round: 41,
    sectors: 90,
    byteLength: 90 * 2352,
    tracks: Object.freeze([
      Object.freeze({ number: 1, type: 'data', startLba: 0 }),
      Object.freeze({ number: 2, type: 'audio', startLba: 75 }),
    ]),
    region: 'SCEE',
    discType: 'mode2',
    programs: Object.freeze([
      'cdrom-commands.hex', 'cdrom-read-mode1.hex',
      'cdrom-read-form2-whole.hex', 'cdrom-error-paths.hex',
    ]),
  }),
  Object.freeze({
    file: 'polycore-r48-cd.img',
    path: 'psx/images/polycore-r48-cd.img',
    round: 48,
    sectors: 24,
    byteLength: 24 * 2352,
    tracks: Object.freeze([
      Object.freeze({ number: 1, type: 'data', startLba: 0 }),
      Object.freeze({ number: 2, type: 'audio', startLba: 16 }),
    ]),
    region: 'SCEE',
    discType: 'mode2',
    programs: Object.freeze(['cd-xa.hex', 'cd-cdda.hex', 'dma4.hex']),
  }),
  Object.freeze({
    file: 'polycore-r49-cd.img',
    path: 'psx/images/polycore-r49-cd.img',
    round: 49,
    sectors: 24,
    byteLength: 24 * 2352,
    tracks: Object.freeze([
      Object.freeze({ number: 1, type: 'data', startLba: 0 }),
      Object.freeze({ number: 2, type: 'audio', startLba: 16 }),
    ]),
    region: 'SCEE',
    discType: 'mode2',
    programs: Object.freeze([
      'edcecc-error.hex', 'subchannel-q.hex', 'ring-overflow.hex',
      'dma3.hex', 'dma4-timing.hex', 'cd-shell-door.hex',
    ]),
  }),
]);

/** Catalog entry for a test image file name (or null). */
export function psxCdImageInfo(file) {
  const name = String(file ?? '');
  return PSX_CD_IMAGE_CATALOG.find((entry) => entry.file === name) ?? null;
}

/** Test image a CD program needs (by file name), or null for plain programs. */
export function psxCdImageForProgram(file) {
  const name = String(file ?? '');
  for (const image of PSX_CD_IMAGE_CATALOG) {
    if (image.programs.includes(name)) return image;
  }
  return null;
}

/** Normalise `{ file, bytes, tracks?, region?, discType? }` (or raw bytes + catalog file). */
export function normalizePsxCdImage(input) {
  if (!input) return null;
  const file = typeof input.file === 'string' && input.file ? input.file : (typeof input.name === 'string' ? input.name : '');
  const meta = psxCdImageInfo(file) ?? psxCdImageInfo(input.name ?? '') ?? null;
  const raw = input.bytes ?? input.data ?? input;
  let bytes;
  try {
    bytes = toBytes(raw).slice();
  } catch {
    throw new Error('CD image must be raw 2352-byte sectors (Uint8Array, Buffer or ArrayBuffer)');
  }
  if (!bytes.length || bytes.length % 2352 !== 0) {
    throw new Error(`CD image size ${bytes.length} B is not a multiple of 2352-byte sectors`);
  }
  const tracks = Array.isArray(input.tracks) ? input.tracks : (meta ? meta.tracks : null);
  return Object.freeze({
    file: meta ? meta.file : (file || 'image.img'),
    name: typeof input.name === 'string' && input.name ? input.name : (meta ? meta.file : (file || 'image.img')),
    bytes,
    sectors: bytes.length / 2352,
    options: Object.freeze({
      tracks: tracks ? tracks.map((track) => ({ ...track })) : undefined,
      region: input.region ?? meta?.region ?? 'SCEE',
      discType: input.discType ?? meta?.discType ?? 'mode2',
    }),
    meta,
  });
}

/**
 * Round 45 model convention: SZ3 -> ordering-table slot, Slot = 15 - min(15,
 * SZ3 >> 5). It is a model value from systems/psx/README.md (larger SZ3 draws
 * later), not hardware behaviour. Returns null for non-numeric input.
 */
export function psxOtSlot(sz3) {
  if (typeof sz3 !== 'number' || !Number.isFinite(sz3)) return null;
  const value = Math.max(0, Math.min(0xffff, Math.trunc(sz3)));
  return 15 - Math.min(15, value >> 5);
}

/** Empty per-frame 3D chain counters (Round 39). Null = core exports no value. */
function emptyGpu3dFrame(frame = 1) {
  return {
    frame,
    polygonsSent: 0,
    trianglesSent: 0,
    texturedPolygons: 0,
    gouraudPolygons: 0,
    semiTransparentPolygons: 0,
    nclipCalls: 0,
    nclipKept: 0,
    nclipDegenerate: 0,
    nclipDiscarded: 0,
    lastNclipMac0: null,
    lastProjectedSz3: null,
    lastProjectedSlot: null,
    gpuClippedTriangles: null,
    frameHash: null,
  };
}

function createGpu3dState() {
  return {
    frames: [],
    coreFrames: [],
    polygons: [],
    sequence: 0,
    current: emptyGpu3dFrame(1),
  };
}

/** Round 40: finite non-negative integer or null (null = core exports no value). */
function debugCount(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.trunc(number)) : null;
}

/** Round 40: six core debug counters or null per missing value. */
function normalizeDebugCounters(source) {
  if (!source || typeof source !== 'object') return null;
  return {
    polygonsDrawn: debugCount(source.polygonsDrawn),
    trianglesDrawn: debugCount(source.trianglesDrawn),
    backfacesRejected: debugCount(source.backfacesRejected),
    clippedPrimitives: debugCount(source.clippedPrimitives),
    pixelsDrawn: debugCount(source.pixelsDrawn),
    dmaBlocks: debugCount(source.dmaBlocks),
  };
}

/** Round 40: OT tracker copy ({ base, slotCount, usedSlots, source }) or null when absent. */
function normalizeOrderingTable(ot) {
  if (!ot || typeof ot !== 'object') return null;
  const baseNumber = Number(ot.base);
  const base = ot.base === null || ot.base === undefined || !Number.isFinite(baseNumber)
    ? null
    : (Math.trunc(baseNumber) & 0xffffff);
  const slotCount = debugCount(ot.slotCount);
  const usedSlots = Array.isArray(ot.usedSlots)
    ? ot.usedSlots.map((slot) => Number(slot)).filter((slot) => Number.isInteger(slot) && slot >= 0).sort((a, b) => a - b)
    : [];
  const source = typeof ot.source === 'string' && ot.source ? ot.source : null;
  return { base, slotCount, usedSlots, source };
}

/** Round 40: one completed frame record ({ frame, frameHash, counters, orderingTable }) or null. */
function normalizeFrameRecord(record) {
  if (!record || typeof record !== 'object') return null;
  return {
    frame: debugCount(record.frame),
    frameHash: typeof record.frameHash === 'string' && record.frameHash ? record.frameHash : null,
    counters: normalizeDebugCounters(record.counters),
    orderingTable: normalizeOrderingTable(record.orderingTable),
  };
}

const MAX_PROGRAM_BYTES = PSX_RAM_SIZE;
const BINARY_SCAN = 64 * 1024;
/** Generic frame input bits -> PSX DigitalPad active-low button bits. */
const PSX_PAD_INPUT_MAP = Object.freeze([
  [INPUT_BITS.UP, PAD_BUTTON.UP],
  [INPUT_BITS.DOWN, PAD_BUTTON.DOWN],
  [INPUT_BITS.LEFT, PAD_BUTTON.LEFT],
  [INPUT_BITS.RIGHT, PAD_BUTTON.RIGHT],
  [INPUT_BITS.A, PAD_BUTTON.CROSS],
  [INPUT_BITS.B, PAD_BUTTON.CIRCLE],
  [INPUT_BITS.X, PAD_BUTTON.SQUARE],
  [INPUT_BITS.Y, PAD_BUTTON.TRIANGLE],
  [INPUT_BITS.START, PAD_BUTTON.START],
  [INPUT_BITS.SELECT, PAD_BUTTON.SELECT],
]);
const PSX_PAD_BUTTON_NAMES = Object.freeze([
  ['Select', PAD_BUTTON.SELECT], ['L3', PAD_BUTTON.L3], ['R3', PAD_BUTTON.R3], ['Start', PAD_BUTTON.START],
  ['Up', PAD_BUTTON.UP], ['Right', PAD_BUTTON.RIGHT], ['Down', PAD_BUTTON.DOWN], ['Left', PAD_BUTTON.LEFT],
  ['L2', PAD_BUTTON.L2], ['R2', PAD_BUTTON.R2], ['L1', PAD_BUTTON.L1], ['R1', PAD_BUTTON.R1],
  ['Triangle', PAD_BUTTON.TRIANGLE], ['Circle', PAD_BUTTON.CIRCLE], ['Cross', PAD_BUTTON.CROSS], ['Square', PAD_BUTTON.SQUARE],
]);
const PSX_INTC_SOURCE_NAMES = Object.freeze([
  'VBLANK', 'GPU', 'CDROM', 'DMA', 'TIMER0', 'TIMER1', 'TIMER2', 'PAD', 'SIO', 'SPU', 'PIO',
]);

const hex8 = (value) => (value >>> 0).toString(16).toUpperCase().padStart(8, '0');

function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (Array.isArray(input)) return Uint8Array.from(input);
  throw new TypeError('PSX test program must be a Uint8Array or ArrayBuffer');
}

function asciiAt(bytes, offset, length) {
  if (offset < 0 || offset + length > bytes.length) return null;
  let text = '';
  for (let i = 0; i < length; i++) text += String.fromCharCode(bytes[offset + i]);
  return text;
}

function containsAscii(bytes, needle, limit = bytes.length) {
  const end = Math.min(bytes.length, limit);
  const first = needle.charCodeAt(0);
  for (let i = 0; i <= end - needle.length; i++) {
    if (bytes[i] !== first) continue;
    let match = true;
    for (let j = 1; j < needle.length; j++) {
      if (bytes[i + j] !== needle.charCodeAt(j)) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

/**
 * True when program words build the CD-ROM register window 1F801800h-1F801803h
 * (`LUI 1F80h`, or its KSEG1 alias `BF80h`, followed within four instructions
 * by `ORI`/`ADDIU 1800h-1803h` on the same register) or compute a base that
 * reaches the window through tracked LUI/ADDIU/ORI values and a load/store
 * (Round 44: the R50 program cd-shell-door.hex builds `BF801000h + 800h` and
 * then uses offsets 0..3). The KSEG1 alias is used by the R48/R50 programs.
 * The frontend loads the core-owned test images, so such programs need one;
 * the check is conservative and only looks at the instruction words.
 */
export function psxProgramUsesCdrom(words) {
  if (!words || typeof words.length !== 'number') return false;
  const LOAD_OPS = new Set([0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26]);
  const STORE_OPS = new Set([0x28, 0x29, 0x2a, 0x2b, 0x2e]);
  const regs = new Array(32).fill(-1);
  const inWindow = (address) => {
    const value = address >>> 0;
    const high = value >>> 16;
    if (high !== 0x1f80 && high !== 0xbf80) return false;
    const low = value & 0xffff;
    return low >= 0x1800 && low <= 0x1803;
  };
  const signExtend = (imm) => ((imm & 0x8000) !== 0 ? imm - 0x10000 : imm);
  for (let i = 0; i < words.length; i++) {
    const word = Number(words[i]) >>> 0;
    const op = word >>> 26;
    const rs = (word >>> 21) & 0x1f;
    const rt = (word >>> 16) & 0x1f;
    const imm = word & 0xffff;
    if (op === 0x0f) {
      regs[rt] = (imm << 16) >>> 0;
      if (imm === 0x1f80 || imm === 0xbf80) {
        for (let j = 1; j <= 4 && i + j < words.length; j++) {
          const next = Number(words[i + j]) >>> 0;
          const nextOp = next >>> 26;
          if ((nextOp === 0x0d || nextOp === 0x09) && ((next >>> 21) & 0x1f) === rt
            && (next & 0xffff) >= 0x1800 && (next & 0xffff) <= 0x1803) {
            return true;
          }
        }
      }
      continue;
    }
    if (op === 0x09 || op === 0x0d) {
      const base = rs === 0 ? 0 : regs[rs];
      if (base >= 0) {
        const value = op === 0x09 ? base + signExtend(imm) : base + imm;
        regs[rt] = value >>> 0;
        if (inWindow(value)) return true;
      } else {
        regs[rt] = -1;
      }
      continue;
    }
    if (LOAD_OPS.has(op) || STORE_OPS.has(op)) {
      const base = rs === 0 ? 0 : regs[rs];
      if (base >= 0 && inWindow(base + signExtend(imm))) return true;
      if (LOAD_OPS.has(op)) regs[rt] = -1;
      continue;
    }
    if (op === 0x00) {
      const rd = (word >>> 11) & 0x1f;
      if (rd !== 0) regs[rd] = -1;
      continue;
    }
    if (op === 0x08 || op === 0x0a || op === 0x0b || op === 0x0c || op === 0x0e) {
      regs[rt] = -1;
    }
  }
  return false;
}

/**
 * True when program words access DMA channel 4 registers (MADR4/BCR4/CHCR4
 * at 1F8010C0h-1F8010CFh or DICR at 1F8010F4h) through the DMA register
 * window 1F801080h (or KSEG1 alias BF801080h). The R48 program dma4.hex
 * builds the DMA base once and then writes 0x40/0x44/0x48(reg), so the check
 * remembers registers loaded with the DMA window and looks for channel 4
 * offsets in later loads/stores. Conservative: only instruction words.
 */
export function psxProgramUsesDma4(words) {
  if (!words || typeof words.length !== 'number') return false;
  const LOAD_STORE = new Set([0x20, 0x21, 0x23, 0x24, 0x25, 0x28, 0x29, 0x2b]);
  const dmaBases = new Set();
  for (let i = 0; i < words.length; i++) {
    const word = Number(words[i]) >>> 0;
    const op = word >>> 26;
    if (op === 0x0f) {
      const imm = word & 0xffff;
      const rt = (word >>> 16) & 0x1f;
      if (imm === 0x1f80 || imm === 0xbf80) {
        const next = i + 1 < words.length ? (Number(words[i + 1]) >>> 0) : 0;
        const nextOp = next >>> 26;
        const nextRs = (next >>> 21) & 0x1f;
        const nextRt = (next >>> 16) & 0x1f;
        const nextImm = next & 0xffff;
        if ((nextOp === 0x0d || nextOp === 0x09) && nextRs === rt && nextRt === rt) {
          if (nextImm >= 0x1080 && nextImm <= 0x10ff) dmaBases.add(rt);
          else if (nextImm >= 0x10c0 && nextImm <= 0x10cf) return true;
        } else if (LOAD_STORE.has(nextOp) && nextRs === rt && nextImm >= 0x10c0 && nextImm <= 0x10cf) {
          return true;
        }
      }
    }
    if (LOAD_STORE.has(op)) {
      const rs = (word >>> 21) & 0x1f;
      const imm = word & 0xffff;
      if (dmaBases.has(rs) && imm >= 0x40 && imm <= 0x4f) return true;
    }
  }
  return false;
}

/**
 * True when program words contain any COP2 instruction (MFC2/CFC2/MTC2/CTC2
 * or a COP2 command word, primary opcode 0x12) or LWC2/SWC2 (0x32/0x3A).
 * The 26 R43 GTE test programs use these instructions; a plain PSX program
 * without COP2 instructions leaves the GTE registers at their power-on zero.
 */
export function psxProgramUsesGte(words) {
  if (!words || typeof words.length !== 'number') return false;
  for (let i = 0; i < words.length; i++) {
    const op = (Number(words[i]) >>> 26) & 0x3f;
    if (op === 0x12 || op === 0x32 || op === 0x3a) return true;
  }
  return false;
}

/**
 * True when program words contain a COP0 TLB instruction: TLBR (rs=10h,
 * funct 1), TLBWI (2), TLBWR (6) or TLBP (8). Plain programs leave all 64 TLB
 * entries at zero; the R44 TLB/MMU programs exercise these instructions.
 */
export function psxProgramUsesTlb(words) {
  if (!words || typeof words.length !== 'number') return false;
  for (let i = 0; i < words.length; i++) {
    const word = Number(words[i]) >>> 0;
    if ((word >>> 26) !== 0x10) continue;
    if (((word >>> 21) & 0x1f) !== 0x10) continue;
    const funct = word & 0x3f;
    if (funct === 1 || funct === 2 || funct === 6 || funct === 8) return true;
  }
  return false;
}

/**
 * True when program words touch the CPU-internal Cache-Control window
 * (FFFE0000h-FFFE01FFh, BCC at FFFE0130h): a LUI with immediate FFFEh or a
 * SwC instruction (primary opcode 1Fh, accepted as a no-op by the core).
 * The R44 cache programs (cache-*.hex) use these to isolate/tag/flush.
 */
export function psxProgramUsesCache(words) {
  if (!words || typeof words.length !== 'number') return false;
  for (let i = 0; i < words.length; i++) {
    const word = Number(words[i]) >>> 0;
    const op = (word >>> 26) & 0x3f;
    if (op === 0x0f && (word & 0xffff) === 0xfffe) return true;
    if (op === 0x1f) return true;
  }
  return false;
}

/** Same token rules as systems/psx/tools/asm-mips.js parseHex, but without Node imports. */
function parseHexText(text) {
  let origin = null;
  const words = [];
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.replace(/[#;].*$/, '').trim();
    if (line === '') continue;
    for (const token of line.split(/\s+/)) {
      if (token.startsWith('@')) {
        const value = token.slice(1);
        if (!/^[0-9a-fA-F]{1,8}$/.test(value)) throw new SyntaxError(`Bad origin '${token}'`);
        origin = parseInt(value, 16) >>> 0;
        continue;
      }
      if (!/^[0-9a-fA-F]{1,8}$/.test(token)) throw new SyntaxError(`Bad hex word '${token}'`);
      words.push(parseInt(token, 16) >>> 0);
    }
  }
  return { origin, words };
}

/**
 * Parse and validate a PSX test program (plain-text PolyCore hex format).
 * Returns { ok: true, origin, words, wordCount, size, physical } or
 * { ok: false, code, error } with a clear English error message.
 */
export function parsePsxTestProgram(input) {
  let bytes;
  try {
    bytes = toBytes(input);
  } catch (error) {
    return { ok: false, code: 'type', error: error.message };
  }
  if (bytes.length === 0) {
    return { ok: false, code: 'empty', error: 'PSX test program is empty' };
  }
  if (asciiAt(bytes, 0, 8) === 'PS-X EXE') {
    return {
      ok: false,
      code: 'exe',
      error: 'Unsupported PSX file: PS-X EXE executables are not supported (only plain-text test programs in PolyCore hex format)',
    };
  }
  if (bytes.length >= 4 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) {
    return {
      ok: false,
      code: 'elf',
      error: 'Unsupported PSX file: ELF executables are not supported (only plain-text test programs in PolyCore hex format)',
    };
  }
  if (containsAscii(bytes, 'Sony Computer Entertainment', BINARY_SCAN)
    || containsAscii(bytes, 'Sony Interactive Entertainment', BINARY_SCAN)) {
    return {
      ok: false,
      code: 'bios',
      error: 'Unsupported PSX file: BIOS dumps are not supported; the core has no BIOS and loads plain-text test programs only',
    };
  }
  if (bytes.length > 0x8001 + 5 && asciiAt(bytes, 0x8001, 5) === 'CD001') {
    return {
      ok: false,
      code: 'cd',
      error: 'Unsupported PSX file: CD-ROM images are not supported as programs (select raw test images from tests/psx/images/ in the ROM picker); load a plain-text test program in PolyCore hex format',
    };
  }

  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0 || (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) || b === 0x7f) {
      return {
        ok: false,
        code: 'binary',
        error: 'Unsupported PSX file: binary data is not supported; load a plain-text test program in PolyCore hex format (@origin + 8-digit hex words)',
      };
    }
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return {
      ok: false,
      code: 'binary',
      error: 'Unsupported PSX file: not UTF-8 text; load a plain-text test program in PolyCore hex format (@origin + 8-digit hex words)',
    };
  }

  if (!/@[0-9a-fA-F]{1,8}(?![0-9a-fA-F])/.test(text)) {
    return {
      ok: false,
      code: 'origin',
      error: 'Invalid PSX test program: missing @origin line (PolyCore hex format: @80010000 followed by 8-digit hex words)',
    };
  }
  let parsed;
  try {
    parsed = parseHexText(text);
  } catch (error) {
    return { ok: false, code: 'format', error: `Invalid PSX test program: ${error.message}` };
  }
  if (parsed.origin === null) {
    return {
      ok: false,
      code: 'origin',
      error: 'Invalid PSX test program: missing @origin line (PolyCore hex format: @80010000 followed by 8-digit hex words)',
    };
  }
  if (parsed.words.length === 0) {
    return { ok: false, code: 'format', error: 'Invalid PSX test program: no instruction words after @origin' };
  }
  const origin = parsed.origin >>> 0;
  if ((origin & 3) !== 0) {
    return {
      ok: false,
      code: 'origin',
      error: `Invalid PSX test program: origin 0x${hex8(origin)} is not word-aligned (MIPS instructions are 4 bytes)`,
    };
  }
  if (psxAddressRegion(origin).name === PSX_REGION.KSEG2) {
    return {
      ok: false,
      code: 'origin',
      error: `Invalid PSX test program: origin 0x${hex8(origin)} lies in KSEG2; the CPU reaches KSEG2 only through the TLB model (the program origin must be in KUSEG, KSEG0 or KSEG1)`,
    };
  }
  const words = parsed.words;
  const size = words.length * 4;
  if (size > MAX_PROGRAM_BYTES) {
    return {
      ok: false,
      code: 'range',
      error: `Invalid PSX test program: ${size} bytes do not fit in the 2 MiB main RAM`,
    };
  }
  const physical = origin & PSX_PHYSICAL_MASK;
  if (physical + size > PSX_RAM_SIZE) {
    return {
      ok: false,
      code: 'range',
      error: `Invalid PSX test program: ${size} bytes at 0x${hex8(origin)} exceed the 2 MiB main RAM (physical 0x${hex8(physical)} + ${size})`,
    };
  }
  return {
    ok: true,
    origin,
    words: words.slice(),
    wordCount: words.length,
    size,
    physical,
    usesCdrom: psxProgramUsesCdrom(words),
    usesDma4: psxProgramUsesDma4(words),
    usesGte: psxProgramUsesGte(words),
    usesTlb: psxProgramUsesTlb(words),
    usesCache: psxProgramUsesCache(words),
  };
}

function emptyAudio() {
  return new Float32Array(0);
}

function emptyStereoAudio() {
  return { left: new Float32Array(0), right: new Float32Array(0), mono: false };
}

export class PsxAdapter {
  static coreInfo = Object.freeze({
    id: 'psx',
    name: 'PlayStation R3000A',
    mock: false,
    capabilities: Object.freeze({
      debugger: true,
      graphics: true,
      audio: true,
      saveStates: true,
      breakpoints: true,
      disassembleAround: true,
      stepInstruction: true,
      inputs: true,
      rewind: true,
    }),
  });

  constructor({ system, rom = null, sampleRate = 44100, audio = true, image = null } = /** @type {any} */ ({})) {
    if (!system || typeof system !== 'object') throw new Error('PsxAdapter needs a system descriptor');
    this.coreInfo = PsxAdapter.coreInfo;
    this.system = system;
    /** Selected raw CD test image ({ file, bytes, options, sectors, meta }); survives reset(). */
    this.cdImage = image ? normalizePsxCdImage(image) : null;
    this.cdImageError = null;
    this.audio = audio !== false;
    this.sampleRate = Number.isFinite(sampleRate) ? sampleRate : 44100;
    this.breakpoints = new Set();
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this.frames = 0;
    this.halted = false;
    this.bus = null;
    this.cpu = null;
    this.gpu = null;
    this.dma = null;
    this.machine = null;
    this.timers = null;
    this.intc = null;
    this.pads = null;
    this.sio = null;
    this.gpuCommandLog = { gp0: [], gp1: [] };
    this.cdrom = null;
    this.cdromCommandLog = [];
    this.spu = null;
    this.gte = null;
    this.tlb = null;
    this.cache = null;
    this.gpu3d = createGpu3dState();
    this.coreFrameOpen = false;
    this.saveStateInfo = this._initialSaveStateInfo();
    this.lastCpuAccess = null;
    this.spuChunks = [];
    this.spuQueuedFrames = 0;
    this.spuAudioStats = { drainedFrames: 0, droppedFrames: 0, lastPeak: 0, lastRms: 0 };
    this.memoryCardTraffic = createMemoryCardTraffic();
    this.program = null;
    this.romBytes = new Uint8Array(0);
    this.romHash = '';
    this.width = system.screen?.width || PSX_FRAME_WIDTH;
    this.height = system.screen?.height || PSX_FRAME_HEIGHT;
    // RGBA copy of the GPU core's 320x240 RGB888 output (no placeholder pixels:
    // the GPU starts with display off, which is a black frame).
    this.framebuffer = new Uint8ClampedArray(this.width * this.height * 4);
    if (!rom) {
      throw new Error('PSX core needs a plain-text PSX test program (.psx/.bin in PolyCore hex format, e.g. tests/psx/bins/alu.hex)');
    }
    this.loadROM(rom);
  }

  get fps() {
    return Number.isFinite(this.system?.fps) ? this.system.fps : 59.94;
  }

  // --- ROM / reset ---------------------------------------------------------

  _initialSaveStateInfo() {
    return {
      supported: true,
      version: PSX_SAVE_STATE_VERSION,
      format: 'PSX save state',
      blocks: [...PSX_SAVE_STATE_BLOCKS],
      blockVersion: PSX_SAVE_STATE_BLOCK_VERSION,
      blockVersions: { ...PSX_SAVE_STATE_BLOCK_VERSIONS },
      migrated: false,
      migratedFrom: null,
      legacy: false,
    };
  }

  /** Select a raw CD test image (e.g. from tests/psx/images/) and load it into a running core. */
  setCdImage(image) {
    const normalized = normalizePsxCdImage(image);
    if (!normalized) {
      this.clearCdImage();
      return null;
    }
    this.cdImage = normalized;
    this.cdImageError = null;
    if (this.cdrom && typeof this.cdrom.loadImage === 'function') {
      this.cdrom.loadImage(normalized.bytes, normalized.options);
    }
    return this.cdImageInfo();
  }

  /** Remove the selected CD image (eject from the running core, if any). */
  clearCdImage() {
    this.cdImage = null;
    if (this.cdrom && typeof this.cdrom.ejectImage === 'function') this.cdrom.ejectImage();
    return null;
  }

  /** Live CD image info straight from the core (and the selected image descriptor). */
  cdImageInfo() {
    const image = this.cdrom && this.cdrom.image ? this.cdrom.image : null;
    const selected = this.cdImage;
    const tracks = image && Array.isArray(image.tracks)
      ? image.tracks.map((track) => ({ number: track.number, type: track.type, startLba: track.startLba }))
      : (selected?.options?.tracks ? selected.options.tracks.map((track) => ({ ...track })) : null);
    return {
      loaded: !!image,
      file: selected ? selected.file : null,
      name: selected ? selected.name : null,
      round: selected?.meta?.round ?? null,
      sectorCount: image && Number.isFinite(image.sectorCount) ? image.sectorCount : (selected ? selected.sectors : null),
      byteLength: image && image.bytes && Number.isFinite(image.bytes.length) ? image.bytes.length : (selected ? selected.bytes.length : null),
      tracks,
      region: image?.region ? String(image.region).trim() : (selected?.options?.region ?? null),
      discType: image?.discType ?? selected?.options?.discType ?? null,
    };
  }

  loadROM(rom, { image = null } = {}) {
    if (image) this.cdImage = normalizePsxCdImage(image);
    const parsed = parsePsxTestProgram(rom);
    if (!parsed.ok) throw new Error(parsed.error);
    if ((parsed.usesCdrom || parsed.usesDma4) && !this.cdImage) {
      throw new Error('Unsupported PSX test program without a CD-ROM image: it reads the CD-ROM controller (0x1F801800-0x1F801803) or DMA channel 4 and needs a CD-ROM image (the core-owned test images tests/psx/images/polycore-r41-cd.img, polycore-r48-cd.img and polycore-r49-cd.img). Select the CD image in the ROM picker or start the program from the picker; the frontend loads only raw test images from tests/psx/images/ (no BIOS data).');
    }
    const bytes = toBytes(rom);
    this.romBytes = bytes.slice();
    this.romHash = hashHex(fnv1a32(this.romBytes));
    this.program = Object.freeze({
      format: PSX_HEX_FORMAT,
      origin: parsed.origin,
      entry: parsed.origin,
      physical: parsed.physical,
      wordCount: parsed.wordCount,
      size: parsed.size,
      romSize: this.romBytes.length,
      romHash: this.romHash,
      words: Object.freeze(parsed.words.slice()),
      usesGte: parsed.usesGte === true,
      usesTlb: parsed.usesTlb === true,
      usesCache: parsed.usesCache === true,
      usesCdrom: parsed.usesCdrom === true,
      usesDma4: parsed.usesDma4 === true,
      needsCdImage: parsed.usesCdrom === true || parsed.usesDma4 === true,
    });
    this.breakpoints = new Set();
    this._buildMachine();
    return this.program;
  }

  reset() {
    if (!this.program) return;
    this._buildMachine();
  }

  _buildMachine() {
    const bus = new PsxBus();
    bus.loadWords(this.program.origin, this.program.words);
    const gpu = new Gpu();
    const dma = new PsxDma({ bus, gpu });
    const machine = new PsxSystem({ bus, gpu, dma });
    if (this.cdImage) {
      try {
        machine.cdrom.loadImage(this.cdImage.bytes, this.cdImage.options);
        this.cdImageError = null;
      } catch (error) {
        this.cdImageError = String(error?.message ?? error);
        throw error;
      }
    }
    this.gpuCommandLog = { gp0: [], gp1: [] };
    this.gpu3d = createGpu3dState();
    this.coreFrameOpen = false;
    this.saveStateInfo = {
      ...this._initialSaveStateInfo(),
      supported: typeof machine.saveState === 'function',
    };
    this._attachGpuCommandLog(gpu);
    this.cdromCommandLog = [];
    this._attachCdromCommandLog(machine.cdrom);
    this._attachMemoryCardTraffic(machine.sio);
    this._attachGte3dLog(machine.gte);
    this.spu = machine.spu;
    this.gte = machine.gte;
    this.tlb = machine.tlb;
    this.cache = machine.cache;
    this.lastCpuAccess = null;
    this.spuChunks = [];
    this.spuQueuedFrames = 0;
    this.spuAudioStats = { drainedFrames: 0, droppedFrames: 0, lastPeak: 0, lastRms: 0 };
    if (this.spu && typeof this.spu.setSamplesCallback === 'function') {
      this.spu.setSamplesCallback((samples) => this._onSpuSamples(samples));
    }
    const cpu = machine.cpu;
    cpu.reset();
    cpu.pc = this.program.entry >>> 0;
    this._instrumentCpu(cpu);
    const pad = typeof machine.pads.get === 'function' ? machine.pads.get(0) : null;
    if (pad && typeof pad.setButtons === 'function') pad.setButtons(0xffff);
    this.machine = machine;
    this.bus = bus;
    this.gpu = gpu;
    this.dma = dma;
    this.cpu = cpu;
    this.cdrom = machine.cdrom;
    this.timers = machine.timers;
    this.intc = machine.intc;
    this.pads = machine.pads;
    this.sio = machine.sio;
    this.frames = 0;
    this.halted = false;
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this._syncFramebuffer();
  }

  destroy() {
    this.bus = null;
    this.cpu = null;
    this.gpu = null;
    this.dma = null;
    this.machine = null;
    this.cdrom = null;
    this.cdromCommandLog = [];
    this.spu = null;
    this.gte = null;
    this.tlb = null;
    this.cache = null;
    this.gpu3d = null;
    this.coreFrameOpen = false;
    this.lastCpuAccess = null;
    this.spuChunks = [];
    this.spuQueuedFrames = 0;
    this.timers = null;
    this.intc = null;
    this.pads = null;
    this.sio = null;
  }

  /**
   * Remember the last CPU memory address, access kind and width without
   * changing the core: the adapter wraps the CPU's own fetch/read/write
   * methods on the instance (the core has no last-address field).
   */
  _instrumentCpu(cpu) {
    if (!cpu) return;
    const wrap = (name, access, width) => {
      if (typeof cpu[name] !== 'function') return;
      const original = cpu[name].bind(cpu);
      cpu[name] = (address, ...rest) => {
        this.lastCpuAccess = { address: Number(address) >>> 0, access, width };
        return original(address, ...rest);
      };
    };
    wrap('fetchInstructionWord', 'fetch', 4);
    wrap('readMem8', 'load', 1);
    wrap('readMem16', 'load', 2);
    wrap('readMem32', 'load', 4);
    wrap('writeMem8', 'store', 1);
    wrap('writeMem16', 'store', 2);
    wrap('writeMem32', 'store', 4);
  }

  // --- GPU / DMA wiring ----------------------------------------------------

  /**
   * Record the last GP0/GP1 commands without changing the core. Parameter
   * words and upload data are skipped; a word is a command when the GPU is
   * neither collecting parameters (`pending`) nor receiving upload data
   * (`cpuWrite`). DMA writes to GP0 go through the same wrapper.
   */
  _attachGpuCommandLog(gpu) {
    const writeGp0 = gpu.writeGp0.bind(gpu);
    gpu.writeGp0 = (value) => {
      const word = value >>> 0;
      const isCommand = !gpu.pending && !gpu.cpuWrite;
      const result = writeGp0(word);
      if (isCommand) {
        this._logGpuCommand('gp0', word);
        // Round 39: opcode group 1 is the polygon range 20h-3Fh.
        if ((word >>> 29) === 1) this._recordGpuPolygon(word);
      }
      return result;
    };
    const writeGp1 = gpu.writeGp1.bind(gpu);
    gpu.writeGp1 = (value) => {
      const word = value >>> 0;
      const result = writeGp1(word);
      this._logGpuCommand('gp1', word);
      return result;
    };
  }

  _logGpuCommand(port, word) {
    const isGp1 = port === 'gp1';
    const list = isGp1 ? this.gpuCommandLog.gp1 : this.gpuCommandLog.gp0;
    list.push({
      port: isGp1 ? 'GP1' : 'GP0',
      address: isGp1 ? PSX_GP1_PORT : PSX_GP0_PORT,
      word: word >>> 0,
      name: isGp1 ? psxGp1CommandName(word) : psxGp0CommandName(word),
    });
    if (list.length > PSX_GPU_COMMAND_LOG_LIMIT) list.shift();
  }

  /**
   * Round 39: observe GTE commands on the instance without changing the core.
   * NCLIP (opcode 0x06) results go into the per-frame counters (MAC0 negative
   * = backface discarded, zero = degenerate, positive = kept); RTPS/RTPT
   * (0x01/0x30) record the last projected SZ3 and its model OT slot.
   */
  _attachGte3dLog(gte) {
    if (!gte || typeof gte.executeCommand !== 'function') return;
    const original = gte.executeCommand.bind(gte);
    gte.executeCommand = (command) => {
      const word = Number(command) & 0x01ffffff;
      const opcode = word & 0x3f;
      const result = original(word);
      const state = this.gpu3d;
      if (!state) return result;
      if (opcode === 0x06 && typeof gte.readDataRegister === 'function') {
        const mac0 = gte.readDataRegister(24) >>> 0; // data register 24 = MAC0
        const signed = mac0 | 0;
        const cur = state.current;
        cur.nclipCalls += 1;
        cur.lastNclipMac0 = mac0;
        if (signed < 0) cur.nclipDiscarded += 1;
        else if (signed === 0) cur.nclipDegenerate += 1;
        else cur.nclipKept += 1;
      } else if ((opcode === 0x01 || opcode === 0x30) && typeof gte.readDataRegister === 'function') {
        const sz3 = gte.readDataRegister(19) & 0xffff;
        const cur = state.current;
        cur.lastProjectedSz3 = sz3;
        cur.lastProjectedSlot = psxOtSlot(sz3);
      }
      return result;
    };
  }

  /** Round 39: log one GP0 polygon command (20h-3Fh) with vertex and texture flags. */
  _recordGpuPolygon(word) {
    const state = this.gpu3d;
    if (!state) return;
    const w = word >>> 0;
    const opcode = (w >>> 24) & 0xff;
    const gouraud = (opcode & 0x10) !== 0;
    const quad = (opcode & 0x08) !== 0;
    const textured = (opcode & 0x04) !== 0;
    const semiTransparent = (opcode & 0x02) !== 0;
    const rawTexture = (opcode & 0x01) !== 0;
    const vertices = quad ? 4 : 3;
    const triangles = quad ? 2 : 1;
    const cur = state.current;
    state.sequence += 1;
    state.polygons.push({
      sequence: state.sequence,
      frame: cur.frame,
      word: w,
      opcode,
      name: psxGp0CommandName(w),
      vertices,
      triangles,
      textured,
      gouraud,
      semiTransparent,
      rawTexture,
    });
    if (state.polygons.length > PSX_3D_POLYGON_LOG_LIMIT) state.polygons.shift();
    cur.polygonsSent += 1;
    cur.trianglesSent += triangles;
    if (textured) cur.texturedPolygons += 1;
    if (gouraud) cur.gouraudPolygons += 1;
    if (semiTransparent) cur.semiTransparentPolygons += 1;
  }

  /** Round 39: start a new emulator frame in the 3D history (only frames with activity are kept). */
  _beginGpu3dFrame() {
    const state = this.gpu3d;
    if (!state) return;
    const cur = state.current;
    const active = cur.polygonsSent > 0 || cur.nclipCalls > 0
      || cur.lastProjectedSz3 !== null;
    if (active) {
      state.frames.push(cur);
      if (state.frames.length > PSX_3D_FRAME_HISTORY_LIMIT) state.frames.shift();
    }
    state.current = emptyGpu3dFrame(this.frames + 1);
  }

  /** Record accepted CD-ROM command writes (name and params from the core). */
  _attachCdromCommandLog(cdrom) {
    if (!cdrom || typeof cdrom._writeCommand !== 'function') return;
    const writeCommand = cdrom._writeCommand.bind(cdrom);
    cdrom._writeCommand = (value) => {
      const result = writeCommand(value);
      const last = cdrom.lastCommand;
      if (last && typeof last === 'object') {
        this.cdromCommandLog.push({
          command: last.command & 0xff,
          name: last.name || 'Unknown',
          params: Array.isArray(last.params) ? last.params.map((byte) => byte & 0xff) : [],
        });
        if (this.cdromCommandLog.length > PSX_CDROM_COMMAND_LOG_LIMIT) this.cdromCommandLog.shift();
      }
      return result;
    };
  }

  /** Copy the GPU core's current 320x240 RGB888 frame into the RGBA framebuffer. */
  _syncFramebuffer() {
    const fb = this.framebuffer;
    if (!this.gpu) {
      fb.fill(0);
      for (let i = 3; i < fb.length; i += 4) fb[i] = 255;
      return fb;
    }
    const rgb = this.gpu.getFramebuffer();
    const pixels = Math.min(
      this.width * this.height,
      GPU_FRAMEBUFFER_WIDTH * GPU_FRAMEBUFFER_HEIGHT,
      Math.floor(rgb.length / 3),
    );
    for (let i = 0, src = 0, dst = 0; i < pixels; i++, src += 3, dst += 4) {
      fb[dst] = rgb[src];
      fb[dst + 1] = rgb[src + 1];
      fb[dst + 2] = rgb[src + 2];
      fb[dst + 3] = 255;
    }
    return fb;
  }

  // --- video / audio -------------------------------------------------------

  getScreenSize() {
    return { width: this.width, height: this.height };
  }

  getFramebuffer() {
    return this.framebuffer;
  }

  /** Collect one stereo block (interleaved Int16 L,R) from the core SPU callback. */
  _onSpuSamples(samples) {
    if (!this.audio || !samples || samples.length < 2) return;
    this.spuChunks.push(samples);
    this.spuQueuedFrames += samples.length >> 1;
    const limit = SPU_SAMPLE_RATE * 2; // keep at most two seconds if nobody drains
    while (this.spuQueuedFrames > limit && this.spuChunks.length > 1) {
      const dropped = this.spuChunks.shift();
      const frames = dropped.length >> 1;
      this.spuQueuedFrames -= frames;
      this.spuAudioStats.droppedFrames += frames;
    }
  }

  /** Flush the core SPU, take the callback chunks and clear the core export queue. */
  _takeSpuChunks() {
    const spu = this.spu;
    if (spu && typeof spu.flushSamples === 'function') spu.flushSamples();
    if (spu && typeof spu.drainSamples === 'function') spu.drainSamples();
    const chunks = this.spuChunks;
    const frames = this.spuQueuedFrames;
    this.spuChunks = [];
    this.spuQueuedFrames = 0;
    return { chunks, frames };
  }

  /** Raw PSX stereo samples as interleaved Float32 L,R pairs (-1..1). */
  drainAudio() {
    const stereo = this.drainAudioStereo();
    const out = new Float32Array(stereo.left.length * 2);
    for (let i = 0; i < stereo.left.length; i++) {
      out[i * 2] = stereo.left[i];
      out[i * 2 + 1] = stereo.right[i];
    }
    return out;
  }

  /** PSX SPU output split into separate left/right Float32 channels for the mixer. */
  drainAudioStereo() {
    const { chunks, frames } = this._takeSpuChunks();
    if (!this.audio || frames === 0) {
      this.spuAudioStats.lastPeak = 0;
      this.spuAudioStats.lastRms = 0;
      return emptyStereoAudio();
    }
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    let offset = 0;
    let peak = 0;
    let sumSq = 0;
    for (const chunk of chunks) {
      for (let i = 0; i + 1 < chunk.length; i += 2) {
        const l = chunk[i] / 32768;
        const r = chunk[i + 1] / 32768;
        left[offset] = l;
        right[offset] = r;
        offset += 1;
        const al = Math.abs(l);
        const ar = Math.abs(r);
        if (al > peak) peak = al;
        if (ar > peak) peak = ar;
        sumSq += l * l + r * r;
      }
    }
    const count = offset * 2;
    this.spuAudioStats.drainedFrames += offset;
    this.spuAudioStats.lastPeak = Math.min(1, peak);
    this.spuAudioStats.lastRms = count > 0 ? Math.min(1, Math.sqrt(sumSq / count)) : 0;
    return { left, right, mono: false };
  }

  getAudioSampleRate() {
    return SPU_SAMPLE_RATE;
  }

  // --- execution -----------------------------------------------------------

  isHalted() {
    if (this.halted) return true;
    return !!this.cpu && this._isHaltLoop(this.cpu.pc >>> 0);
  }

  /**
   * True when `pc` holds a branch/jump back to itself: the test binaries end
   * in `_halt: j _halt` (with a nop delay slot), the PSX equivalent of the
   * NES JAM loop. Registers and RAM stay readable; reset restarts the program.
   */
  _isHaltLoop(pc) {
    if (!this.cpu || !this.bus || (pc & 3) !== 0) return false;
    const instr = this._readWord(pc) >>> 0;
    const op = (instr >>> 26) & 0x3f;
    if (op === 0x02 || op === 0x03) {
      const target = ((((pc + 4) & 0xf0000000) | ((instr & 0x03ffffff) << 2)) >>> 0);
      return target === pc;
    }
    if ((op >= 0x01 && op <= 0x07)) {
      if (op === 0x01) {
        const rt = (instr >>> 16) & 0x1f;
        if (rt !== 0x00 && rt !== 0x01 && rt !== 0x10 && rt !== 0x11) return false;
      }
      const simm = ((instr & 0xffff) << 16) >> 16;
      const target = (pc + 4 + (simm << 2)) >>> 0;
      return target === pc;
    }
    return false;
  }

  /** Apply the host input mask to the DigitalPad on port 1 (active-low buttons). */
  _applyPadInput(inputMask) {
    this.inputMask = Number.isFinite(inputMask) ? (inputMask >>> 0) : 0;
    const pad = this.pads && typeof this.pads.get === 'function' ? this.pads.get(0) : null;
    if (!pad || typeof pad.setButtons !== 'function') return;
    let pressed = 0;
    for (const [inputBit, padBit] of PSX_PAD_INPUT_MAP) {
      if ((this.inputMask & inputBit) !== 0) pressed |= padBit;
    }
    pad.setButtons((~pressed) & 0xffff);
  }

  runFrame(inputMask = 0) {
    if (!this.cpu) throw new Error('PSX core is not initialized');
    this._applyPadInput(inputMask);
    if (this.halted || this._isHaltLoop(this.cpu.pc >>> 0)) {
      this.halted = true;
      this.frames += 1;
      this._syncFramebuffer();
      return { stopped: 'halt', frames: this.frames, cycles: 0, instructions: 0, ticks: this.cpu.cycles };
    }
    this._beginGpu3dFrame();
    this._coreBeginFrame();
    let cycles = 0;
    let instructions = 0;
    for (let i = 0; i < PSX_CYCLES_PER_FRAME; i++) {
      const pc = this.cpu.pc >>> 0;
      if (this.breakpoints.has(pc) && pc !== this.ignoreBreakpoint) {
        this.ignoreBreakpoint = -1;
        this._syncFramebuffer();
        return { stopped: 'breakpoint', breakpoint: pc, frames: this.frames, cycles, instructions, ticks: this.cpu.cycles };
      }
      if (this._isHaltLoop(pc)) {
        this.halted = true;
        this._coreEndFrame();
        this.frames += 1;
        this._syncFramebuffer();
        return { stopped: 'halt', frames: this.frames, cycles, instructions, ticks: this.cpu.cycles };
      }
      const elapsed = this.machine.step();
      cycles += elapsed;
      instructions += 1;
    }
    this.ignoreBreakpoint = -1;
    this._coreEndFrame();
    this.frames += 1;
    this._syncFramebuffer();
    return { stopped: 'frame', frames: this.frames, cycles, instructions, ticks: this.cpu.cycles };
  }

  /** Round 40: open a core frame boundary once (breakpoint pauses keep the frame open). */
  _coreBeginFrame() {
    if (this.coreFrameOpen) return;
    const machine = this.machine;
    if (!machine || typeof machine.beginFrame !== 'function') return;
    try {
      machine.beginFrame();
      this.coreFrameOpen = true;
    } catch {
      this.coreFrameOpen = false;
    }
  }

  /** Round 40: close the core frame, keep the completed record in the history. */
  _coreEndFrame() {
    const machine = this.machine;
    if (!machine || typeof machine.endFrame !== 'function') return null;
    let record = null;
    try {
      record = machine.endFrame();
    } catch {
      record = null;
    }
    this.coreFrameOpen = false;
    if (record && typeof record === 'object' && this.gpu3d) {
      this.gpu3d.coreFrames.push(record);
      if (this.gpu3d.coreFrames.length > PSX_3D_FRAME_HISTORY_LIMIT) this.gpu3d.coreFrames.shift();
    }
    return record;
  }

  // --- save states (Round 40, v5 in Round 41) ----------------------------------

  /** Core save-state v5: 15 blocks (CPU, TLB, cache, GTE, SPU, GPU/VRAM, DMA, OT, RAM, debug, timers, INTC, pads, SIO, CD-ROM). */
  saveState() {
    const machine = this.machine;
    if (!machine || typeof machine.saveState !== 'function') {
      throw new Error('PSX core does not provide save states');
    }
    const state = machine.saveState();
    if (state && typeof state === 'object') {
      const blocks = state.blocks && typeof state.blocks === 'object' ? Object.keys(state.blocks) : [...PSX_SAVE_STATE_BLOCKS];
      this.saveStateInfo = {
        supported: true,
        version: Number.isInteger(state.version) ? state.version : PSX_SAVE_STATE_VERSION,
        format: 'PSX save state',
        blocks,
        blockVersion: PSX_SAVE_STATE_BLOCK_VERSION,
        blockVersions: { ...PSX_SAVE_STATE_BLOCK_VERSIONS },
        migrated: this.saveStateInfo ? this.saveStateInfo.migrated === true : false,
        migratedFrom: this.saveStateInfo ? this.saveStateInfo.migratedFrom ?? null : null,
        legacy: this.saveStateInfo ? this.saveStateInfo.legacy === true : false,
      };
    }
    return state;
  }

  /**
   * Load a PSX save state. Version 5 restores all 15 blocks; v1-v4 states and
   * raw legacy CPU snapshots load and are migrated (missing GPU/VRAM, DMA, OT,
   * RAM, debug, timer, INTC, pad, SIO and CD-ROM blocks use power-on defaults).
   * The next save writes v5.
   */
  loadState(state) {
    const machine = this.machine;
    if (!machine || typeof machine.loadState !== 'function') {
      throw new Error('PSX core does not provide save states');
    }
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
      throw new Error('Not a PlayStation save state');
    }
    if (state.system !== undefined && String(state.system).toUpperCase() !== 'PSX') {
      throw new Error('Not a PlayStation save state');
    }
    const rawVersion = Number(state.version);
    const version = Number.isFinite(rawVersion) ? Math.trunc(rawVersion) : null;
    const blocks = state.blocks && typeof state.blocks === 'object' ? state.blocks : null;
    const hasR46Blocks = !!(blocks && ['gpu', 'dma', 'ot', 'memory', 'debug']
      .every((key) => blocks[key] && typeof blocks[key] === 'object'));
    const hasR47Blocks = !!(blocks && ['timers', 'intc', 'pads', 'sio', 'cdrom']
      .every((key) => blocks[key] && typeof blocks[key] === 'object'));
    if (machine.loadState(state) === false) throw new Error('Invalid PlayStation save state');
    const migrated = version !== PSX_SAVE_STATE_VERSION || !hasR46Blocks || !hasR47Blocks;
    this.saveStateInfo = {
      supported: true,
      version: PSX_SAVE_STATE_VERSION,
      format: 'PSX save state',
      blocks: [...PSX_SAVE_STATE_BLOCKS],
      blockVersion: PSX_SAVE_STATE_BLOCK_VERSION,
      blockVersions: { ...PSX_SAVE_STATE_BLOCK_VERSIONS },
      migrated,
      migratedFrom: migrated ? version : null,
      legacy: migrated && version === null,
    };
    // The core restored GPU/DMA/debug values; drop stale adapter observations and
    // seed the completed-frame history from the restored core last frame.
    this.gpu3d = createGpu3dState();
    this.coreFrameOpen = false;
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this._applyPadInput(0);
    this.halted = this._isHaltLoop(this.cpu.pc >>> 0);
    const core = this._coreDebugSnapshot();
    if (core) {
      if (core.lastFrame) this.gpu3d.coreFrames.push(core.lastFrame);
      if (core.frame !== null) this.frames = core.frame;
    }
    this._syncFramebuffer();
    return true;
  }

  // --- rewind ring buffer (Round 41) ---------------------------------------

  /** Re-sync adapter state after a rewind/forward ring restore. */
  _afterRewindRestore() {
    const core = this._coreDebugSnapshot();
    if (this.gpu3d) {
      this.gpu3d.coreFrames = [];
      if (core && core.lastFrame) this.gpu3d.coreFrames.push(core.lastFrame);
    }
    this.coreFrameOpen = false;
    this.ignoreBreakpoint = -1;
    this.inputMask = 0;
    this._applyPadInput(0);
    if (this.cpu) this.halted = this._isHaltLoop(this.cpu.pc >>> 0);
    if (core && core.frame !== null) this.frames = core.frame;
    this.spuChunks = [];
    this.spuQueuedFrames = 0;
    this._syncFramebuffer();
  }

  /**
   * Rewind ring state: core getRewindInfo() plus ring cursor/position,
   * forward availability and memory estimate. Supports single-frame steps
   * when the core offers rewindFrames(n) (Round 47 core: yes).
   */
  getRewindInfo() {
    const machine = this.machine;
    const base = {
      enabled: false,
      capacity: 0,
      frames: 0,
      canRewind: false,
      canForward: false,
      seconds: 0,
      fixedFrames: null,
      cursor: -1,
      position: 0,
      entries: 0,
      rewindable: 0,
      forwardable: 0,
      memoryBytes: 0,
      fps: PSX_REWIND_FPS,
      defaultFrames: PSX_REWIND_DEFAULT_FRAMES,
      maxFrames: PSX_REWIND_MAX_FRAMES,
      minFrames: PSX_REWIND_MIN_FRAMES,
      supportsSingleStep: false,
    };
    if (!machine || typeof machine.getRewindInfo !== 'function') return base;
    let info;
    try {
      info = machine.getRewindInfo();
    } catch {
      return base;
    }
    const ring = machine.rewind;
    const entries = ring && Array.isArray(ring.entries)
      ? ring.entries.length
      : Math.max(0, Math.trunc(Number(info && info.frames) || 0));
    let cursor = -1;
    if (ring && Number.isInteger(ring.cursor)) cursor = ring.cursor;
    else if (entries > 0) cursor = entries - 1;
    const enabled = !!info && info.enabled !== false;
    const canRewind = enabled && !!info.canRewind && cursor > 0;
    const canForward = enabled && cursor >= 0 && cursor < entries - 1;
    const fixed = Number(info && info.fixedFrames);
    const seconds = Number(info && info.seconds);
    return {
      ...base,
      enabled,
      capacity: Math.max(0, Math.trunc(Number(info && info.capacity) || 0)),
      frames: entries,
      canRewind,
      canForward,
      seconds: Number.isFinite(seconds) ? seconds : 0,
      fixedFrames: Number.isFinite(fixed) ? Math.trunc(fixed) : null,
      cursor,
      position: cursor >= 0 ? cursor + 1 : 0,
      entries,
      rewindable: Math.max(0, cursor),
      forwardable: Math.max(0, entries - 1 - cursor),
      memoryBytes: this.getRewindMemoryBytes(),
      supportsSingleStep: enabled && typeof machine.rewindFrames === 'function',
    };
  }

  /** Estimated bytes of all stored rewind snapshots (shared strings counted once). */
  getRewindMemoryBytes() {
    const machine = this.machine;
    if (!machine || typeof machine.getRewindMemoryBytes !== 'function') return 0;
    try {
      return Math.max(0, Math.trunc(Number(machine.getRewindMemoryBytes()) || 0));
    } catch {
      return 0;
    }
  }

  /**
   * Set the rewind ring length live (1..1800 frames, default 300). Accepts a
   * number, { frames } or { capacity }. Returns true when the ring changed.
   */
  setRewindOptions(value) {
    const machine = this.machine;
    if (!machine || typeof machine.setRewindOptions !== 'function') return false;
    const raw = value && typeof value === 'object' ? value.frames ?? value.capacity : value;
    const frames = Number(raw);
    if (!Number.isFinite(frames)) return false;
    const clamped = Math.max(PSX_REWIND_MIN_FRAMES, Math.min(PSX_REWIND_MAX_FRAMES, Math.floor(frames)));
    const changed = machine.setRewindOptions({ frames: clamped });
    this._syncFramebuffer();
    return changed === true;
  }

  /** Step back up to `frames` captured ring frames; returns frames rewound. */
  rewindFrames(frames = 1) {
    const machine = this.machine;
    if (!machine || typeof machine.rewindFrames !== 'function') return 0;
    const moved = machine.rewindFrames(frames);
    if (moved > 0) this._afterRewindRestore();
    return moved;
  }

  /**
   * Step forward through stored ring entries (the future kept after a rewind)
   * by restoring them through the core's rewind load path. Returns frames moved.
   */
  forwardFrames(frames = 1) {
    const machine = this.machine;
    const ring = machine ? machine.rewind : null;
    if (!machine || !ring || !Array.isArray(ring.entries)) return 0;
    const requested = Math.max(0, Math.floor(Number(frames) || 0));
    const entries = ring.entries.length;
    const cursor = Number.isInteger(ring.cursor) ? ring.cursor : -1;
    if (requested === 0 || cursor < 0 || !ring.entries[cursor] || cursor >= entries - 1) return 0;
    const target = Math.min(entries - 1, cursor + requested);
    const actual = target - cursor;
    ring.restoring = true;
    let loaded;
    try {
      const state = ring.entries[target].state;
      loaded = typeof machine._loadRewindState === 'function'
        ? machine._loadRewindState(state)
        : machine.loadState(state);
    } catch {
      loaded = false;
    } finally {
      ring.restoring = false;
    }
    if (loaded === false) return 0;
    ring.cursor = target;
    if (machine.gpu) ring.entries[target].vramVersion = machine.gpu.vramVersion >>> 0;
    if (machine.spu) ring.entries[target].spuRamVersion = machine.spu.ramVersion >>> 0;
    this._afterRewindRestore();
    return actual;
  }

  stepInstruction() {
    if (!this.cpu) throw new Error('PSX core is not initialized');
    const pc0 = this.cpu.pc >>> 0;
    if (this.halted || this._isHaltLoop(pc0)) {
      this.halted = true;
      const line = disassembleMips((a) => this._readWord(a), pc0);
      return {
        executed: false,
        halted: true,
        brk: false,
        brkAddress: null,
        pc: pc0,
        cycles: 0,
        ticks: this.cpu.cycles,
        text: line.text,
      };
    }
    const cycles = this.machine.step();
    this.ignoreBreakpoint = -1;
    this._syncFramebuffer();
    const pc = this.cpu.pc >>> 0;
    if (this._isHaltLoop(pc)) this.halted = true;
    const line = disassembleMips((a) => this._readWord(a), pc);
    return {
      executed: true,
      halted: this.halted,
      brk: false,
      brkAddress: null,
      pc,
      cycles,
      ticks: this.cpu.cycles,
      text: line.text,
    };
  }

  // --- breakpoints ---------------------------------------------------------

  setBreakpoints(addresses) {
    const next = new Set();
    for (const address of addresses || []) {
      const value = Number(address);
      if (Number.isInteger(value) && value >= 0 && value <= 0xffffffff) next.add(value >>> 0);
    }
    this.breakpoints = next;
  }

  // --- debugger / memory ---------------------------------------------------

  getMemorySize() {
    return PSX_ADAPTER_MEMORY_SIZE;
  }

  /** Side-effect-free byte read: KUSEG/KSEG0/KSEG1 alias 2 MiB RAM, KSEG2 reads 0. */
  _readByte(address) {
    const a = address >>> 0;
    if (a >= PSX_ADAPTER_MEMORY_SIZE) return 0;
    const physical = a & PSX_PHYSICAL_MASK;
    if (physical >= PSX_RAM_SIZE) return 0;
    return (this.bus ? this.bus.ram[physical] : 0) & 0xff;
  }

  readMemory(address, length) {
    let base = Number(address);
    if (!Number.isFinite(base)) base = 0;
    base = Math.trunc(base) >>> 0;
    const requested = Math.trunc(Number(length));
    const size = Number.isFinite(requested) ? Math.max(0, Math.min(0x10000, requested)) : 0;
    const out = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
      const a = (base + i) >>> 0;
      if (base + i >= PSX_ADAPTER_MEMORY_SIZE) break;
      out[i] = this._readByte(a);
    }
    return out;
  }

  _readWord(address) {
    const a = address >>> 0;
    return (this._readByte(a) | (this._readByte((a + 1) >>> 0) << 8)
      | (this._readByte((a + 2) >>> 0) << 16) | (this._readByte((a + 3) >>> 0) << 24)) >>> 0;
  }

  disassemble(address, count = 8) {
    let pc = Number(address) >>> 0;
    const n = Math.max(1, Math.min(256, Math.trunc(Number(count)) || 1));
    const lines = [];
    for (let i = 0; i < n; i++) {
      lines.push(disassembleMips((a) => this._readWord(a), pc));
      pc = (pc + 4) >>> 0;
    }
    return lines;
  }

  disassembleAround(pc, before = 3, after = 9) {
    return disassembleAroundMips((a) => this._readWord(a), pc, before, after);
  }

  _cop0Snapshot() {
    const cop0 = this.cpu.cop0;
    return {
      sr: cop0[12] >>> 0,
      cause: cop0[13] >>> 0,
      epc: cop0[14] >>> 0,
      badvaddr: cop0[8] >>> 0,
    };
  }

  _executionSnapshot() {
    const cpu = this.cpu;
    const halted = this.isHalted();
    const branch = cpu.pendingBranch;
    const load = cpu.loadDelay && cpu.loadDelay.reg !== 0
      ? { reg: cpu.loadDelay.reg & 31, name: MIPS_GPR_NAMES[cpu.loadDelay.reg & 31] ?? null, value: cpu.loadDelay.value >>> 0 }
      : null;
    const pendingLoad = cpu.loadDelayNext && cpu.loadDelayNext.reg !== 0
      ? { reg: cpu.loadDelayNext.reg & 31, name: MIPS_GPR_NAMES[cpu.loadDelayNext.reg & 31] ?? null, value: cpu.loadDelayNext.value >>> 0 }
      : null;
    const ex = cpu.lastException;
    return {
      halted,
      endLoop: this.halted,
      inDelaySlot: branch !== null,
      pendingBranch: branch ? { taken: !!branch.taken, target: branch.target >>> 0 } : null,
      loadDelay: load,
      loadDelayNext: pendingLoad,
      lastException: ex
        ? {
          code: ex.code,
          epc: ex.epc >>> 0,
          bd: !!ex.bd,
          bt: !!ex.bt,
          vector: ex.vector >>> 0,
          badVaddr: ex.badVaddr === null || ex.badVaddr === undefined ? null : (ex.badVaddr >>> 0),
          instruction: ex.instruction === null || ex.instruction === undefined ? null : (ex.instruction >>> 0),
        }
        : null,
      cycles: cpu.cycles,
      instructions: cpu.instructions,
      frames: this.frames,
    };
  }

  _memorySnapshot() {
    /** @type {any[]} */
    const regions = ['KUSEG', 'KSEG0', 'KSEG1'].map((name) => ({
      name,
      start: PSX_REGION_RANGES[name].start,
      end: PSX_REGION_RANGES[name].end,
      cached: name !== 'KSEG1',
      mapped: true,
      physicalBase: 0,
      mirrorSize: PSX_RAM_SIZE,
      physicalMask: PSX_PHYSICAL_MASK,
    }));
    regions.push({
      name: 'KSEG2',
      start: PSX_REGION_RANGES.KSEG2.start,
      end: PSX_REGION_RANGES.KSEG2.end,
      cached: true,
      mapped: true,
      tlb: true,
      physicalBase: null,
      mirrorSize: 0,
      physicalMask: PSX_PHYSICAL_MASK,
    });
    return {
      ramSize: PSX_RAM_SIZE,
      physicalMask: PSX_PHYSICAL_MASK,
      tlb: true,
      regions,
    };
  }

  /**
   * TLB state straight from the core: 64 entries with decoded VPN, ASID, PFN,
   * V/D/G flags and page size, plus the COP0 register row and counters. The
   * core offers no last-used entry, so lastUsedIndex stays null unless the
   * core exposes such a field.
   */
  _tlbSnapshot() {
    const tlb = this.tlb;
    if (!tlb) return null;
    const cpu = this.cpu;
    const readReg = (index) => {
      if (cpu && typeof cpu.readCop0 === 'function') return cpu.readCop0(index) >>> 0;
      if (cpu && cpu.cop0) return cpu.cop0[index] >>> 0;
      return 0;
    };
    const entries = Array.from({ length: 64 }, (_, index) => {
      const raw = typeof tlb.readEntry === 'function' ? tlb.readEntry(index) : (tlb.entries?.[index] ?? {});
      const entryHi = raw.entryHi >>> 0;
      const entryLo0 = raw.entryLo0 >>> 0;
      const entryLo1 = raw.entryLo1 >>> 0;
      const pageMask = raw.pageMask >>> 0;
      const pageSize = tlbPageSizeForMask(pageMask);
      const singlePage = pageMask === 0 && (entryHi & 0x1000) !== 0;
      const vpnMask = singlePage ? 0xfffff000 : (~((pageSize * 2) - 1)) >>> 0;
      const pfnMask = (~(pageSize - 1)) >>> 0;
      const pfn0 = (entryLo0 & 0xfffff000 & pfnMask) >>> 0;
      const pfn1 = (entryLo1 & 0xfffff000 & pfnMask) >>> 0;
      const v0 = tlbEntryLoValid(entryLo0);
      const d0 = tlbEntryLoDirty(entryLo0);
      const g0 = tlbEntryLoGlobal(entryLo0);
      const v1 = tlbEntryLoValid(entryLo1);
      const d1 = tlbEntryLoDirty(entryLo1);
      const g1 = tlbEntryLoGlobal(entryLo1);
      return {
        index,
        entryHi,
        entryLo0,
        entryLo1,
        pageMask,
        vpn: (entryHi & vpnMask) >>> 0,
        asid: entryHi & 0xff,
        pfn0,
        pfn1,
        pfn: singlePage ? pfn0 : (pfn0 === pfn1 ? pfn0 : null),
        valid: singlePage ? v0 : (v0 || v1),
        dirty: singlePage ? d0 : (d0 || d1),
        global: singlePage ? g0 : (g0 || g1),
        v0, d0, g0, v1, d1, g1,
        nonCacheable0: tlbEntryLoNonCacheable(entryLo0),
        nonCacheable1: tlbEntryLoNonCacheable(entryLo1),
        pageSize,
        totalSize: singlePage ? pageSize : pageSize * 2,
        singlePage,
      };
    });
    const lastUsedIndex = Number.isInteger(tlb.lastUsedIndex)
      && tlb.lastUsedIndex >= 0 && tlb.lastUsedIndex < 64
      ? tlb.lastUsedIndex
      : null;
    return {
      present: true,
      entryCount: 64,
      entries,
      registers: {
        index: readReg(0),
        random: readReg(1),
        entryHi: readReg(10),
        entryLo0: readReg(2),
        entryLo1: readReg(3),
        context: readReg(4),
        badVAddr: readReg(8),
        epc: readReg(14),
        pageMask: readReg(5),
      },
      random: Number.isInteger(tlb.random) ? tlb.random : ((readReg(1) >>> 8) & 0x3f),
      randomRaw: readReg(1),
      counters: {
        translations: Number.isFinite(tlb.translations) ? tlb.translations : 0,
        faults: Number.isFinite(tlb.faults) ? tlb.faults : 0,
        probes: Number.isFinite(tlb.probes) ? tlb.probes : 0,
      },
      lastUsedIndex,
      programUsesTlb: this.program ? this.program.usesTlb === true : null,
    };
  }

  /**
   * Decode the remembered CPU address through the same segment/TLB/cache and
   * bus classification rules as the CPU, without changing any core counters.
   */
  _lastCpuMapping() {
    const access = this.lastCpuAccess;
    if (!access) return null;
    const address = access.address >>> 0;
    const region = psxAddressRegion(address);
    const cpu = this.cpu;
    const cache = this.cache;
    const tlb = this.tlb;
    const status = cpu && cpu.cop0 ? (cpu.cop0[12] >>> 0) : 0;
    const isCacheControl = address >= 0xfffe0000 && address <= 0xfffe01ff;
    const base = {
      address,
      access: access.access,
      width: access.width,
      region: region.name,
      cached: true,
      mapped: false,
      physical: null,
      translatedBy: null,
      tlbEntryIndex: null,
      pageSize: null,
      nonCacheable: false,
      regionKey: 'unmapped',
      device: null,
      fault: null,
    };
    if (isCacheControl) {
      return { ...base, regionKey: 'cache-control', translatedBy: 'internal' };
    }
    if (cache && ((status & 0x00010000) !== 0)) {
      return { ...base, translatedBy: 'isolated', regionKey: 'isolated' };
    }
    let physical = null;
    if (region.name === PSX_REGION.KSEG0 || region.name === PSX_REGION.KSEG1
      || (region.name === PSX_REGION.KUSEG && cpu && cpu.legacyKusegDirect)) {
      physical = address & PSX_PHYSICAL_MASK;
    } else if (tlb && typeof tlb.translate === 'function') {
      const asid = cpu && cpu.cop0 ? (cpu.cop0[10] & 0xff) : 0;
      const result = tlb.translate(address, access.access, asid, false);
      if (!result || !result.ok) {
        return {
          ...base,
          translatedBy: 'tlb',
          fault: result && result.fault ? result.fault : 'refill',
        };
      }
      physical = result.physical >>> 0;
      const allowScratchpad = !!(cache && cache.scratchpadEnabled);
      const classified = this._classifyPhysical(physical, access.width, allowScratchpad);
      return {
        ...base,
        cached: true,
        mapped: true,
        physical,
        translatedBy: 'tlb',
        tlbEntryIndex: result.entryIndex,
        pageSize: result.pageSize,
        nonCacheable: !!result.nonCacheable,
        ...classified,
      };
    } else {
      return { ...base, translatedBy: 'tlb', fault: 'refill' };
    }
    const allowScratchpad = region.name !== PSX_REGION.KSEG1 && !!(cache && cache.scratchpadEnabled);
    const classified = this._classifyPhysical(physical, access.width, allowScratchpad);
    return {
      ...base,
      cached: region.name !== PSX_REGION.KSEG1,
      mapped: true,
      physical,
      translatedBy: 'direct',
      ...classified,
    };
  }

  /** Classify a physical address into the required region keys without side effects. */
  _classifyPhysical(physical, width, allowScratchpad) {
    const bus = this.bus;
    const value = bus && typeof bus._classifyPhysical === 'function'
      ? bus._classifyPhysical(physical >>> 0, width, allowScratchpad)
      : { type: 'unmapped' };
    const result = { regionKey: 'unmapped', device: null };
    if (value.type === 'ram') result.regionKey = 'ram';
    else if (value.type === 'scratchpad') result.regionKey = 'scratchpad';
    else if (value.type === 'device') {
      result.regionKey = 'io';
      result.device = value.region && value.region.name ? value.region.name : null;
    } else if (value.type === 'bios') result.regionKey = 'bios';
    else if (value.type === 'expansion') result.regionKey = value.regionName || 'expansion1';
    return result;
  }

  /**
   * Cache state straight from the core: BCC decode, IsC/CM, 256 I-cache tags
   * with address and valid bits, counters and the last CPU address mapping.
   */
  _cacheSnapshot() {
    const cache = this.cache;
    if (!cache) return null;
    const control = typeof cache.readControl === 'function' ? cache.readControl() >>> 0 : (cache.control >>> 0);
    const status = this.cpu && this.cpu.cop0 ? (this.cpu.cop0[12] >>> 0) : 0;
    const tags = Array.from({ length: 256 }, (_, index) => {
      const raw = cache.iTags && cache.iTags[index] !== undefined ? cache.iTags[index] >>> 0 : 0;
      const validBits = raw & 0x0f;
      return {
        index,
        raw,
        address: raw & 0xfffff000,
        validBits,
        validWords: [0, 1, 2, 3].map((word) => (validBits & (1 << word)) !== 0),
      };
    });
    const iCacheValidLines = tags.filter((tag) => tag.validBits !== 0).length;
    return {
      present: true,
      programUsesCache: this.program ? this.program.usesCache === true : null,
      control,
      bcc: control,
      bits: {
        lock: (control & 0x00000001) !== 0,
        inv: (control & 0x00000002) !== 0,
        tag: (control & 0x00000004) !== 0,
        ram: (control & 0x00000008) !== 0,
        dblksz: (control >>> 4) & 3,
        ds: (control & 0x00000080) !== 0,
        iblksz: (control >>> 8) & 3,
        is0: (control & 0x00000400) !== 0,
        is1: (control & 0x00000800) !== 0,
        rdpri: (control & 0x00002000) !== 0,
        nopad: (control & 0x00004000) !== 0,
        bgnt: (control & 0x00008000) !== 0,
        ldsch: (control & 0x00010000) !== 0,
      },
      instructionCacheEnabled: !!cache.instructionCacheEnabled,
      scratchpadEnabled: !!cache.scratchpadEnabled,
      dcacheModeEnabled: !!cache.dcacheModeEnabled,
      tagMode: !!cache.tagMode,
      isolatedInstructionDataMode: !!cache.isolatedInstructionDataMode,
      status,
      statusIsC: (status & 0x00010000) !== 0,
      statusCM: (status & 0x00080000) !== 0,
      isolatedMode: typeof cache.isolatedMode === 'function' ? cache.isolatedMode() : 'd-cache',
      iCacheTags: tags,
      iCacheValidLines,
      stats: cache.stats && typeof cache.stats === 'object' ? { ...cache.stats } : null,
      lastCpuMapping: this._lastCpuMapping(),
    };
  }

  _programSnapshot() {
    const p = this.program;
    return {
      format: p.format,
      origin: p.origin,
      entry: p.entry,
      physical: p.physical,
      wordCount: p.wordCount,
      size: p.size,
      romSize: p.romSize,
      romHash: p.romHash,
    };
  }

  /** Three root counters/timers straight from the core (flags read without clearing). */
  _timersSnapshot() {
    const timers = this.timers;
    if (!timers) return null;
    const intc = this.intc;
    const channels = timers.timers.map((t, index) => {
      const modeBits = t.modeBits & 0x3ff;
      const mode = (modeBits
        | (t.intfN ? 0x400 : 0)
        | (t.equf ? 0x800 : 0)
        | (t.ovff ? 0x1000 : 0)) >>> 0;
      const irqBit = 1 << (4 + index);
      return {
        index,
        counter: t.counter & 0xffff,
        target: t.target & 0xffff,
        mode,
        modeBits,
        intf: !!t.intfN,
        equf: !!t.equf,
        ovff: !!t.ovff,
        clock: typeof timers._clockKind === 'function' ? timers._clockKind(index) : null,
        irqRequest: !t.intfN,
        irqActive: intc ? (intc.iStat & irqBit) !== 0 : false,
        irqEnabled: intc ? (intc.iMask & irqBit) !== 0 : false,
        irqEvents: t.irqEvents,
        targetEvents: t.targetEvents,
        overflowEvents: t.overflowEvents,
      };
    });
    return {
      channels,
      irqLine: intc ? !!intc.irqLine : false,
      ignored8BitWrites: timers.ignored8BitWrites,
      lastMessage: timers.lastMessage || '',
    };
  }

  /**
   * Round 47 dbg-irq program log at 0x8001F000 (pass word 1, marker 600Dh):
   * handler entry count, source order and pending I_STAT masks. Returns null
   * when the RAM does not hold this log (all other programs).
   */
  _irqProgramLog() {
    if (!this.cpu || !this.bus) return null;
    try {
      const base = 0x8001f000;
      if ((this._readWord(base) >>> 0) !== 1) return null;
      if ((this._readWord(base + 4) >>> 0) !== 0x600d) return null;
      const count = this._readWord(base + 0x1c) >>> 0;
      if (count < 1 || count > 9) return null;
      const order = [];
      const pendingMasks = [];
      for (let index = 0; index < count; index++) {
        const source = this._readWord(base + 0x20 + index * 4) >>> 0;
        const mask = this._readWord(base + 0x40 + index * 4) >>> 0;
        if (source > 10 || mask > 0x7ff) return null;
        order.push(source);
        pendingMasks.push(mask);
      }
      return { order, pendingMasks };
    } catch {
      return null;
    }
  }

  /**
   * INTC I_STAT/I_MASK, CPU IRQ line, last accepted exception and the Round 47
   * service order, pending sources and next IRQ (dbg-irq log when present).
   */
  _interruptsSnapshot() {
    const intc = this.intc;
    if (!intc) return null;
    const iStat = intc.iStat >>> 0;
    const iMask = intc.iMask >>> 0;
    const sources = PSX_INTC_SOURCE_NAMES.map((name, bit) => ({
      bit,
      name,
      status: (iStat & (1 << bit)) !== 0,
      mask: (iMask & (1 << bit)) !== 0,
      active: ((iStat & iMask) & (1 << bit)) !== 0,
    }));
    const priorityOrder = Array.isArray(INTC_PRIORITY_ORDER)
      ? INTC_PRIORITY_ORDER.filter((bit) => Number.isInteger(bit) && bit >= 0 && bit <= 10)
      : null;
    const pendingMasked = typeof intc.getPendingSources === 'function'
      ? intc.getPendingSources(true).filter((bit) => Number.isInteger(bit) && bit >= 0 && bit <= 10)
      : (priorityOrder ? priorityOrder.filter((bit) => ((iStat & iMask) & (1 << bit)) !== 0) : null);
    const pendingUnmasked = typeof intc.getPendingSources === 'function'
      ? intc.getPendingSources(false).filter((bit) => Number.isInteger(bit) && bit >= 0 && bit <= 10)
      : (priorityOrder ? priorityOrder.filter((bit) => (iStat & (1 << bit)) !== 0) : null);
    let nextSource = null;
    if (typeof intc.getHighestPriorityPending === 'function') {
      const highest = intc.getHighestPriorityPending(true);
      if (Number.isInteger(highest)) nextSource = highest;
    } else if (pendingMasked && pendingMasked.length > 0) {
      nextSource = pendingMasked[0];
    }
    const ex = this.cpu && this.cpu.lastException ? this.cpu.lastException : null;
    return {
      iStat,
      iMask,
      priorityOrder,
      pendingMasked,
      pendingUnmasked,
      nextSource,
      nextSourceName: nextSource === null ? null : (PSX_INTC_SOURCE_NAMES[nextSource] ?? null),
      programLog: this._irqProgramLog(),
      irqLine: !!intc.irqLine,
      irqEdges: intc.irqEdges,
      causeIp2: this.cpu ? (this.cpu.cop0[13] & 0x400) !== 0 : null,
      cpuIec: this.cpu ? (this.cpu.cop0[12] & 1) !== 0 : null,
      cpuIm2: this.cpu ? (this.cpu.cop0[12] & 0x400) !== 0 : null,
      sources,
      lastException: ex
        ? {
          code: ex.code,
          epc: ex.epc >>> 0,
          bd: !!ex.bd,
          bt: !!ex.bt,
          vector: ex.vector >>> 0,
          badVaddr: ex.badVaddr === null || ex.badVaddr === undefined ? null : (ex.badVaddr >>> 0),
          instruction: ex.instruction === null || ex.instruction === undefined ? null : (ex.instruction >>> 0),
        }
        : null,
    };
  }

  /** SIO0 controller registers, RX FIFO, Select state and the DigitalPad buttons. */
  _controllerSnapshot() {
    const sio = this.sio;
    if (!sio) return null;
    const ctrl = sio.ctrl & 0xffff;
    const select = (ctrl & SIO_CTRL.SELECT) !== 0;
    const port = (ctrl & SIO_CTRL.PORT_SELECT) !== 0 ? 1 : 0;
    const pad = this.pads && typeof this.pads.get === 'function' ? this.pads.get(port) : null;
    const stat = typeof sio.read16 === 'function' ? (sio.read16(SIO_REGISTER.SR) & 0xffff) : null;
    const buttons = pad ? pad.buttons & 0xffff : null;
    const pressedMask = buttons === null ? null : (~buttons) & 0xffff;
    const pressedButtons = [];
    if (pressedMask !== null) {
      for (const [name, bit] of PSX_PAD_BUTTON_NAMES) {
        if ((pressedMask & Number(bit)) !== 0) pressedButtons.push(name);
      }
    }
    const rxFifo = Array.isArray(sio.rxFifo) ? sio.rxFifo.map((byte) => byte & 0xff) : [];
    const exchange = sio.lastExchange;
    return {
      mode: sio.mode & 0x013f,
      baud: sio.baud & 0xffff,
      ctrl,
      stat,
      select,
      port,
      txEnable: (ctrl & SIO_CTRL.TX_ENABLE) !== 0,
      rxEnable: (ctrl & SIO_CTRL.RX_ENABLE) !== 0,
      ackIrqEnable: (ctrl & SIO_CTRL.ACK_IRQ_ENABLE) !== 0,
      dsr: stat === null ? null : (stat & 0x80) !== 0,
      irqFlag: !!sio.irqFlag,
      rxFifo,
      rxFifoCapacity: SIO_RX_FIFO_SIZE,
      pending: sio.pending ? {
        byte: sio.pending.byte & 0xff,
        remaining: sio.pending.remaining,
        port: sio.pending.port,
      } : null,
      transfers: sio.transfers,
      ignoredTransfers: sio.ignoredTransfers,
      acks: sio.acks,
      bytesWritten: sio.bytesWritten,
      lastExchange: exchange ? {
        sent: exchange.sent & 0xff,
        port: exchange.port,
        response: exchange.response & 0xff,
        ack: !!exchange.ack,
        addressed: !!exchange.addressed,
      } : null,
      lastMessage: sio.lastMessage || '',
      pad: pad ? {
        present: true,
        id: 0x5a41,
        buttons,
        pressedMask,
        pressedButtons,
        state: pad.state,
        selected: !!pad.selected,
        addressed: !!pad.addressed,
        sessions: pad.sessions,
      } : {
        present: false,
        id: null,
        buttons: null,
        pressedMask: null,
        pressedButtons: [],
        state: null,
        selected: false,
        addressed: false,
        sessions: 0,
      },
      inputMask: this.inputMask >>> 0,
      stubAccesses: sio.stubAccesses ?? null,
    };
  }

  /**
   * Round 44: watch the SIO0 byte stream (same instance wrapper pattern as the
   * CPU/GPU logs) to remember the last memory-card command per port, because
   * the core clears `card.command` when a session ends.
   */
  _attachMemoryCardTraffic(sio) {
    this.memoryCardTraffic = createMemoryCardTraffic();
    if (!sio || typeof sio._completeTransfer !== 'function') return;
    const traffic = this.memoryCardTraffic;
    const original = sio._completeTransfer.bind(sio);
    sio._completeTransfer = () => {
      const pending = sio.pending ? {
        byte: sio.pending.byte & 0xff,
        port: sio.pending.port === 1 ? 1 : 0,
      } : null;
      const beforeSession = sio.sessionDevice ?? null;
      const result = original();
      if (!pending) return result;
      const state = traffic.ports[pending.port];
      if (sio.sessionDevice === 'card') {
        if (beforeSession !== 'card') {
          state.sessionBytes = 1;
        } else {
          state.sessionBytes += 1;
          if (state.sessionBytes === 2) {
            const byte = pending.byte & 0xff;
            state.lastCommand = PSX_CARD_COMMAND_NAMES[byte] ?? 'unknown';
            state.lastCommandByte = byte;
            traffic.lastPort = pending.port;
            traffic.lastCommand = state.lastCommand;
            traffic.lastCommandByte = byte;
          }
        }
      }
      const exchange = sio.lastExchange;
      if (exchange && (exchange.device === 'card' || exchange.device === 'card-missing')) {
        state.lastSent = exchange.sent & 0xff;
        state.lastResponse = exchange.response & 0xff;
        state.lastAck = !!exchange.ack;
        state.lastDevice = exchange.device;
        state.exchanges += 1;
      }
      return result;
    };
  }

  /** Round 44: MDEC status bits, error, counters, tables and VRAM excerpt metadata. */
  _mdecSnapshot() {
    const mdec = this.machine?.mdec ?? null;
    if (!mdec) return null;
    const status = typeof mdec.read32 === 'function'
      ? (mdec.read32(4) >>> 0)
      : (typeof mdec._readStatus === 'function' ? (mdec._readStatus() >>> 0) : null);
    const bit = (mask) => (status === null ? null : (status & mask) !== 0);
    const depthBits = status === null ? null : (status & MDEC_STATUS.DEPTH_MASK) >>> MDEC_STATUS.DEPTH_SHIFT;
    const counters = mdec.counters && typeof mdec.counters === 'object' ? { ...mdec.counters } : null;
    const counter = (name) => (counters && Number.isFinite(counters[name]) ? counters[name] : null);
    const listOf = (value) => (value && typeof value.length === 'number'
      ? Array.from(value, (entry) => Number(entry) | 0) : null);
    return {
      present: true,
      status,
      busy: bit(MDEC_STATUS.BUSY),
      dreqIn: bit(MDEC_STATUS.DREQ_IN),
      dreqOut: bit(MDEC_STATUS.DREQ_OUT),
      inFull: bit(MDEC_STATUS.IN_FULL),
      outEmpty: bit(MDEC_STATUS.OUT_EMPTY),
      depthBits,
      depth: depthBits === null ? null : (['4bpp', '8bpp', '24bpp', '15bpp'][depthBits] ?? null),
      signed: bit(MDEC_STATUS.SIGNED),
      bit15: bit(MDEC_STATUS.BIT15),
      errorFlag: bit(MDEC_STATUS.ERROR),
      currentBlock: status === null ? null : (status & MDEC_STATUS.BLOCK_MASK) >>> MDEC_STATUS.BLOCK_SHIFT,
      remainingWords: status === null ? null : status & MDEC_STATUS.REMAINING_MASK,
      coreBusy: !!mdec.busy,
      coreErrorFlag: !!mdec.errorFlag,
      lastError: typeof mdec.lastError === 'string' && mdec.lastError ? mdec.lastError : null,
      command: Number.isFinite(mdec.command) ? mdec.command : null,
      outputWords: listOf(mdec.outputWords)?.length ?? null,
      paramWords: listOf(mdec.paramWords)?.length ?? null,
      enableIn: mdec.enableIn === undefined ? null : !!mdec.enableIn,
      enableOut: mdec.enableOut === undefined ? null : !!mdec.enableOut,
      qtY: listOf(mdec.qtY),
      qtUV: listOf(mdec.qtUV),
      scale: listOf(mdec.scale),
      counters,
      decodeCommands: counter('decodeCommands'),
      quantCommands: counter('quantCommands'),
      scaleCommands: counter('scaleCommands'),
      resets: counter('resets'),
      decodeErrors: counter('decodeErrors'),
      truncatedStreams: counter('truncatedStreams'),
      runPast63Errors: counter('runPast63Errors'),
      wordsIn: counter('wordsIn'),
      wordsOut: counter('wordsOut'),
      blocksDecoded: counter('blocksDecoded'),
      macroblocksDecoded: counter('macroblocksDecoded'),
      vramRegion: { ...PSX_MDEC_VRAM_REGION },
    };
  }

  /** Round 44: memory-card content, checksums, last command and missing card. */
  _memoryCardSnapshot() {
    const sio = this.sio;
    if (!sio) return null;
    const cards = Array.isArray(sio.cards) ? sio.cards : [];
    const ports = [0, 1].map((index) => {
      const card = cards[index] ?? null;
      if (!card) return null;
      const data = card.data && typeof card.data.length === 'number' ? card.data : null;
      const usedSectors = [];
      let usedBytes = 0;
      let nonZeroBytes = 0;
      if (data && data.length > 0) {
        const sectorCount = Math.min(MEMORY_CARD_SECTOR_COUNT, Math.floor(data.length / MEMORY_CARD_SECTOR_SIZE));
        for (let sector = 0; sector < sectorCount; sector++) {
          const offset = sector * MEMORY_CARD_SECTOR_SIZE;
          let nonZero = 0;
          for (let i = 0; i < MEMORY_CARD_SECTOR_SIZE; i++) {
            if ((data[offset + i] & 0xff) !== 0) nonZero++;
          }
          if (nonZero === 0) continue;
          usedSectors.push({
            index: sector,
            hex: sector.toString(16).padStart(4, '0'),
            nonZeroBytes: nonZero,
            checksum: typeof card.sectorChecksum === 'function' ? (card.sectorChecksum(sector) & 0xff) : null,
            bytes: Array.from(data.subarray(offset, offset + MEMORY_CARD_SECTOR_SIZE), (byte) => byte & 0xff),
          });
          usedBytes += MEMORY_CARD_SECTOR_SIZE;
          nonZeroBytes += nonZero;
        }
      }
      const size = data ? data.length : null;
      return {
        present: true,
        port: index + 1,
        size,
        sectorSize: MEMORY_CARD_SECTOR_SIZE,
        sectorCount: MEMORY_CARD_SECTOR_COUNT,
        flag: card.flag === undefined ? null : (card.flag & 0xff),
        newCard: card.flag === undefined ? null : (card.flag & MEMORY_CARD_FLAG_NEW) !== 0,
        command: card.command ?? null,
        state: Number.isFinite(card.state) ? card.state : null,
        address: Number.isFinite(card.address) ? card.address : null,
        counters: card.counters && typeof card.counters === 'object' ? { ...card.counters } : null,
        usedSectors,
        usedSectorCount: usedSectors.length,
        usedBytes,
        nonZeroBytes,
        freeBytes: size === null ? null : Math.max(0, size - usedBytes),
        totalSectorBytes: MEMORY_CARD_SECTOR_COUNT * MEMORY_CARD_SECTOR_SIZE,
      };
    });
    const traffic = this.memoryCardTraffic ?? createMemoryCardTraffic();
    const exchange = sio.lastExchange;
    return {
      supported: true,
      size: MEMORY_CARD_SIZE,
      sectorSize: MEMORY_CARD_SECTOR_SIZE,
      sectorCount: MEMORY_CARD_SECTOR_COUNT,
      ports,
      port1: ports[0],
      port2: ports[1],
      port2Present: !!ports[1],
      cardMissing: Number.isFinite(sio.cardMissing) ? sio.cardMissing : null,
      cardResponses: Number.isFinite(sio.cardResponses) ? sio.cardResponses : null,
      sessionDevice: sio.sessionDevice ?? null,
      lastExchange: exchange ? {
        sent: exchange.sent & 0xff,
        port: exchange.port,
        response: exchange.response & 0xff,
        ack: !!exchange.ack,
        addressed: !!exchange.addressed,
        device: exchange.device ?? null,
      } : null,
      lastCommand: traffic.lastCommand === null ? null : {
        port: (traffic.lastPort ?? 0) + 1,
        name: traffic.lastCommand,
        byte: traffic.lastCommandByte & 0xff,
      },
      traffic: {
        lastPort: traffic.lastPort === null ? null : traffic.lastPort + 1,
        ports: traffic.ports.map((state, index) => ({
          port: index + 1,
          sessionBytes: state.sessionBytes,
          lastCommand: state.lastCommand,
          lastCommandByte: state.lastCommandByte,
          lastSent: state.lastSent,
          lastResponse: state.lastResponse,
          lastAck: state.lastAck,
          lastDevice: state.lastDevice,
          exchanges: state.exchanges,
        })),
      },
    };
  }

  /** CD-ROM controller state straight from the core; no disc image is loaded. */
  _cdromSnapshot() {
    const cdrom = this.cdrom;
    if (!cdrom) return null;
    const bytesOf = (value) => {
      if (!value || typeof value.length !== 'number') return null;
      return Array.from(value, (byte) => Number(byte) & 0xff);
    };
    const hsts = typeof cdrom._hsts === 'function' ? (cdrom._hsts() & 0xff) : null;
    const resultFifo = bytesOf(cdrom.resultFifo) ?? [];
    const paramFifo = bytesOf(cdrom.paramFifo) ?? [];
    const data = cdrom.dataActive && cdrom.dataActive.bytes ? cdrom.dataActive : null;
    let dataFifo = null;
    if (data) {
      const size = data.bytes.length;
      const position = Math.max(0, Math.min(size, Number(data.pos) | 0));
      dataFifo = {
        size,
        position,
        viewName: data.meta?.viewName ?? null,
        sectorLba: Number.isFinite(data.meta?.lba) ? data.meta.lba : null,
        nextBytes: Array.from(data.bytes.subarray(position, position + 16), (byte) => byte & 0xff),
      };
    }
    const pending = cdrom.pendingDataSector && cdrom.pendingDataSector.bytes ? {
      size: cdrom.pendingDataSector.bytes.length,
      sectorLba: Number.isFinite(cdrom.pendingDataSector.meta?.lba) ? cdrom.pendingDataSector.meta.lba : null,
      viewName: cdrom.pendingDataSector.meta?.viewName ?? null,
    } : null;
    const rawSector = cdrom.lastSectorInfo && typeof cdrom.lastSectorInfo === 'object'
      ? cdrom.lastSectorInfo
      : (cdrom.lastSectorData && cdrom.lastSectorData.meta ? cdrom.lastSectorData.meta : null);
    let sector = null;
    if (rawSector) {
      sector = {
        kind: rawSector.kind || 'data',
        lba: Number.isFinite(rawSector.lba) ? rawSector.lba : null,
        trackNumber: Number.isFinite(rawSector.trackNumber) ? rawSector.trackNumber : null,
        mode: Number.isFinite(rawSector.mode) ? rawSector.mode : null,
        form: Number.isFinite(rawSector.form) ? rawSector.form : null,
        file: Number.isFinite(rawSector.file) ? rawSector.file : null,
        channel: Number.isFinite(rawSector.channel) ? rawSector.channel : null,
        submode: Number.isFinite(rawSector.submode) ? rawSector.submode : null,
        codingInfo: Number.isFinite(rawSector.codingInfo) ? rawSector.codingInfo : null,
        header: bytesOf(rawSector.header),
        headerBcd: rawSector.headerBcd ? { ...rawSector.headerBcd } : null,
        headerMsf: rawSector.headerMsf ? { ...rawSector.headerMsf } : null,
        subheader: bytesOf(rawSector.subheader),
        viewName: typeof rawSector.viewName === 'string' ? rawSector.viewName : null,
        size: Number.isFinite(rawSector.size) ? rawSector.size : null,
        idError: typeof rawSector.idError === 'boolean' ? rawSector.idError : null,
        edcOk: typeof rawSector.edcOk === 'boolean' ? rawSector.edcOk : null,
        eccOk: typeof rawSector.eccOk === 'boolean' ? rawSector.eccOk : null,
        dataError: typeof rawSector.dataError === 'boolean'
          ? rawSector.dataError
          : (rawSector.edcOk === false || rawSector.eccOk === false ? true : (rawSector.edcOk === true && rawSector.eccOk === true ? false : null)),
        subchannelCrcOk: typeof rawSector.subchannelCrcOk === 'boolean' ? rawSector.subchannelCrcOk : null,
      };
    }
    // Round 43: Round 49 data path straight from the core: 8-sector ring,
    // BFRD/DRQSTS, EDC/ECC/Q-CRC errors and the synthesised subchannel Q of
    // the presented sector (track, index, relative/absolute MSF, CRC status).
    const ringEntries = Array.isArray(cdrom.sectorRing) ? cdrom.sectorRing : null;
    const ringCounters = cdrom.counters && typeof cdrom.counters === 'object' ? cdrom.counters : null;
    const ring = ringEntries ? {
      capacity: CDROM_RING_SECTORS,
      length: ringEntries.length,
      free: Math.max(0, CDROM_RING_SECTORS - ringEntries.length),
      lbas: ringEntries.map((entry) => (Number.isFinite(entry?.lba) ? entry.lba : null)),
      nextReadLba: Number.isFinite(cdrom.ringReadLba) ? cdrom.ringReadLba : null,
      pendingLba: Number.isFinite(cdrom.pendingDataSector?.meta?.lba) ? cdrom.pendingDataSector.meta.lba : null,
      exhausted: !!cdrom.ringExhausted,
      overruns: Number.isFinite(ringCounters?.ringOverruns) ? ringCounters.ringOverruns : null,
      sectorsSkipped: Number.isFinite(ringCounters?.ringSectorsSkipped) ? ringCounters.ringSectorsSkipped : null,
      flushes: Number.isFinite(ringCounters?.ringFlushes) ? ringCounters.ringFlushes : null,
      sectorsBuffered: Number.isFinite(ringCounters?.ringSectorsBuffered) ? ringCounters.ringSectorsBuffered : null,
      overrun: (ringCounters?.ringOverruns ?? 0) > 0,
    } : null;
    const drqsts = hsts !== null ? (hsts & 0x40) !== 0 : null;
    const dataFifoPosition = data ? Math.max(0, Math.min(data.bytes.length, Number(data.pos) | 0)) : null;
    const dataRequest = {
      drqsts,
      dataActive: !!data,
      pos: dataFifoPosition,
      size: data ? data.bytes.length : null,
      remainingBytes: data && dataFifoPosition !== null ? Math.max(0, data.bytes.length - dataFifoPosition) : null,
      lba: data && Number.isFinite(data.meta?.lba) ? data.meta.lba : null,
      bfrdReloads: Number.isFinite(ringCounters?.bfrdReloads) ? ringCounters.bfrdReloads : null,
      bfrdMidSectorWrites: Number.isFinite(ringCounters?.bfrdMidSectorWrites) ? ringCounters.bfrdMidSectorWrites : null,
      pendingData: !!cdrom.pendingDataSector,
    };
    let subchannelQ = null;
    const qLba = rawSector && Number.isFinite(rawSector.lba) ? rawSector.lba : null;
    if (qLba !== null && cdrom.image && typeof cdrom.image.subchannelQ === 'function') {
      try {
        const q = cdrom.image.subchannelQ(qLba);
        if (q) {
          const loc = typeof cdrom.image.locPBytes === 'function' ? cdrom.image.locPBytes(qLba) : null;
          subchannelQ = {
            lba: qLba,
            track: Number.isFinite(q.track) ? q.track : null,
            index: Number.isFinite(q.index) ? q.index : null,
            controlAdr: q.bytes && q.bytes.length ? q.bytes[0] & 0xff : null,
            bytes: q.bytes ? Array.from(q.bytes, (byte) => byte & 0xff) : null,
            crcOk: !!q.crcOk,
            relativeBcd: loc && Array.isArray(loc.relativeBcd) ? loc.relativeBcd.slice(0, 3) : null,
            absoluteBcd: loc && Array.isArray(loc.absoluteBcd) ? loc.absoluteBcd.slice(0, 3) : null,
            locP: loc && Array.isArray(loc.bytes) ? loc.bytes.slice(0, 8) : null,
          };
        }
      } catch {
        subchannelQ = null;
      }
    }
    const lastEdcOk = rawSector && typeof rawSector.edcOk === 'boolean' ? rawSector.edcOk : null;
    const lastEccOk = rawSector && typeof rawSector.eccOk === 'boolean' ? rawSector.eccOk : null;
    const lastDataError = rawSector
      ? (typeof rawSector.dataError === 'boolean'
        ? rawSector.dataError
        : (lastEdcOk === false || lastEccOk === false ? true : (lastEdcOk === true && lastEccOk === true ? false : null)))
      : null;
    const lastSectorCheck = rawSector ? {
      lba: qLba,
      edcOk: lastEdcOk,
      eccOk: lastEccOk,
      dataError: lastDataError,
      subchannelCrcOk: typeof rawSector.subchannelCrcOk === 'boolean' ? rawSector.subchannelCrcOk : (subchannelQ ? subchannelQ.crcOk : null),
    } : null;
    const mapEvent = (event) => ({
      type: event.type & 0x07,
      name: event.name || cdromIrqName(event.type),
      bytes: Array.isArray(event.bytes) ? event.bytes.map((byte) => byte & 0xff) : [],
      stage: event.stage ?? null,
      command: event.command ?? null,
      sectorLba: Number.isFinite(event.sectorLba) ? event.sectorLba : null,
    });
    const delayed = Array.isArray(cdrom.delayedResponses)
      ? cdrom.delayedResponses.map((event) => ({
        at: Math.trunc(event.at),
        type: event.type & 0x07,
        name: cdromIrqName(event.type),
        kind: event.meta?.kind ?? null,
      }))
      : [];
    const status = (cdrom.motorOn ? 0x02 : 0) | (cdrom.shellOpen ? 0x10 : 0)
      | (cdrom.reading ? 0x20 : 0) | (cdrom.seeking ? 0x40 : 0);
    // Round 42: Round 48 CD audio fields straight from the core (XA/CD-DA).
    const audioQueue = Array.isArray(cdrom.audioQueue) ? cdrom.audioQueue : null;
    const audioHead = Number.isFinite(cdrom.audioQueueHead) ? Math.max(0, Math.trunc(cdrom.audioQueueHead)) : 0;
    const audioQueueFrames = audioQueue ? Math.max(0, Math.floor((audioQueue.length - audioHead) / 2)) : null;
    const audioKind = cdrom.audioKind === 'cdda' || cdrom.audioKind === 'xa' ? cdrom.audioKind : null;
    const xaCodingInfo = Number.isFinite(cdrom.xaCodingInfo) ? (cdrom.xaCodingInfo & 0xff) : null;
    let xaCoding = null;
    if (xaCodingInfo !== null) {
      const decoded = decodeXaCodingInfo(xaCodingInfo);
      xaCoding = {
        codingInfo: decoded.codingInfo,
        stereo: decoded.stereo,
        mono: decoded.mono,
        sampleRate: decoded.sampleRate,
        bitDepth: decoded.bitDepth,
        emphasis: decoded.emphasis,
        reservedMode: decoded.reservedMode,
        reservedBitDepth: decoded.reservedBitDepth,
        reservedBit7: decoded.reservedBit7,
      };
    }
    const xaState = cdrom.xaDecodeState && typeof cdrom.xaDecodeState === 'object' ? cdrom.xaDecodeState : null;
    // Round 44: Round 50 CD shell/door, spin-up, seek distance and 1x/2x mode.
    const cdCycles = Number.isFinite(cdrom.cycles) ? cdrom.cycles : null;
    const spinUpPending = !!cdrom.spinUpPending;
    const spinUpAt = Number.isFinite(cdrom.spinUpAt) ? cdrom.spinUpAt : null;
    const spinUpRemaining = spinUpPending && cdCycles !== null && spinUpAt !== null
      ? Math.max(0, spinUpAt - cdCycles) : null;
    const shellStatus = typeof cdrom.shellStatus === 'function' ? (cdrom.shellStatus() & 0x07) : null;
    const sectorPeriod = typeof cdrom._sectorPeriod === 'function' ? cdrom._sectorPeriod() : null;
    const cdCounters = cdrom.counters && typeof cdrom.counters === 'object' ? { ...cdrom.counters } : null;
    const cdCounter = (name) => (cdCounters && Number.isFinite(cdCounters[name]) ? cdCounters[name] : null);
    return {
      imageLoaded: !!cdrom.image,
      index: cdrom.index & 0x03,
      hsts,
      irqMask: cdrom.irqMask & 0x1f,
      irqType: cdrom.irqType & 0x07,
      irqName: cdromIrqName(cdrom.irqType),
      irqLine: !!cdrom.irqLine,
      delayedResponses: delayed,
      lastEvent: cdrom.lastEvent && typeof cdrom.lastEvent === 'object' ? mapEvent(cdrom.lastEvent) : null,
      responseHistory: Array.isArray(cdrom.responseHistory)
        ? cdrom.responseHistory.slice(-8).map(mapEvent)
        : [],
      paramFifo,
      paramFifoCapacity: 16,
      resultFifo,
      resultReadPos: Number.isFinite(cdrom.resultReadPos) ? cdrom.resultReadPos : null,
      dataFifo,
      pendingData: pending,
      ring,
      dataRequest,
      drqsts,
      subchannelQ,
      lastSectorCheck,
      ringSectors: CDROM_RING_SECTORS,
      commands: this.cdromCommandLog.map((entry) => ({ ...entry, params: [...entry.params] })),
      lastCommand: cdrom.lastCommand && typeof cdrom.lastCommand === 'object' ? {
        command: cdrom.lastCommand.command & 0xff,
        name: cdrom.lastCommand.name || 'Unknown',
        params: Array.isArray(cdrom.lastCommand.params)
          ? cdrom.lastCommand.params.map((byte) => byte & 0xff) : [],
      } : null,
      sector,
      status,
      motorOn: !!cdrom.motorOn,
      shellOpen: !!cdrom.shellOpen,
      shellLatch: !!cdrom.shellLatch,
      shellStatus,
      spinUpPending,
      spinUpAt: spinUpPending ? spinUpAt : null,
      spinUpRemaining,
      lastSeekDistance: Number.isFinite(cdrom.lastSeekDistance) ? cdrom.lastSeekDistance : null,
      seekingActive: !!(cdrom.seeking && typeof cdrom.seeking === 'object'),
      doubleSpeed: (cdrom.mode & 0x80) !== 0,
      sectorPeriod,
      cycles: cdCycles,
      shellOpens: cdCounter('shellOpens'),
      shellCloses: cdCounter('shellCloses'),
      seekCommands: cdCounter('seekCommands'),
      seekDistanceTotal: cdCounter('seekDistanceTotal'),
      pauseCommands: cdCounter('pauseCommands'),
      standbyCommands: cdCounter('standbyCommands'),
      doubleSpeedSwitches: cdCounter('doubleSpeedSwitches'),
      modelTimings: {
        spinUpCycles: CDROM_SPINUP_CYCLES,
        shellCloseCycles: CDROM_SHELL_CLOSE_CYCLES,
        seekDelayCycles: CDROM_SEEK_DELAY_CYCLES,
        seekDistanceCycles: CDROM_SEEK_DISTANCE_CYCLES,
        seekMaxDistanceCycles: CDROM_SEEK_MAX_DISTANCE_CYCLES,
        sectorPeriodCycles: CDROM_SECTOR_PERIOD_CYCLES,
      },
      reading: !!cdrom.reading,
      readingAudio: !!cdrom.readingAudio,
      cddaPlayback: !!cdrom.cddaPlayback,
      paused: !!cdrom.paused,
      seeking: cdrom.seeking && typeof cdrom.seeking === 'object' ? {
        logical: !!cdrom.seeking.logical,
        targetLba: Number.isFinite(cdrom.seeking.targetLba) ? cdrom.seeking.targetLba : null,
        errorCode: Number.isFinite(cdrom.seeking.errorCode) ? cdrom.seeking.errorCode : null,
      } : null,
      mode: cdrom.mode & 0xff,
      audioMuted: !!cdrom.audioMuted,
      xaAdpcmMuted: !!cdrom.xaAdpcmMuted,
      adpctl: (cdrom.adpctl ?? 0) & 0xff,
      atv: Array.isArray(cdrom.atv) && cdrom.atv.length >= 4
        ? cdrom.atv.slice(0, 4).map((byte) => byte & 0xff) : null,
      audioVolumeApplied: !!cdrom.audioVolumeApplied,
      audioActive: !!cdrom.audioActive,
      audioKind,
      audioQueueFrames,
      audioQueueCapacityFrames: CD_AUDIO_QUEUE_MAX_FRAMES,
      audioFramesProduced: Number.isFinite(cdrom.audioFramesProduced) ? cdrom.audioFramesProduced : null,
      audioFramesConsumed: Number.isFinite(cdrom.audioFramesConsumed) ? cdrom.audioFramesConsumed : null,
      audioFramesDropped: Number.isFinite(cdrom.audioFramesDropped) ? cdrom.audioFramesDropped : null,
      cddaLoadedLba: Number.isFinite(cdrom.cddaLoadedLba) ? cdrom.cddaLoadedLba : null,
      cddaNextLba: Number.isFinite(cdrom.cddaNextLba) ? cdrom.cddaNextLba : null,
      cddaFramePos: Number.isFinite(cdrom.cddaFramePos) ? cdrom.cddaFramePos : null,
      cddaSectorFrames: CDDA_SECTOR_FRAMES,
      xaFile: Number.isFinite(cdrom.xaFile) ? (cdrom.xaFile & 0xff) : null,
      xaChannel: Number.isFinite(cdrom.xaChannel) ? (cdrom.xaChannel & 0xff) : null,
      xaCodingInfo,
      xaCoding,
      xaDecodeState: xaState ? {
        old: Array.isArray(xaState.old) ? xaState.old.slice(0, 2).map((value) => Number(value) | 0) : null,
        older: Array.isArray(xaState.older) ? xaState.older.slice(0, 2).map((value) => Number(value) | 0) : null,
      } : null,
      filterFile: cdrom.filterFile & 0xff,
      filterChannel: cdrom.filterChannel & 0xff,
      setlocLba: Number.isFinite(cdrom.setlocLba) ? cdrom.setlocLba : null,
      positionLba: Number.isFinite(cdrom.positionLba) ? cdrom.positionLba : null,
      lastDeliveredLba: Number.isFinite(cdrom.lastDeliveredLba) ? cdrom.lastDeliveredLba : null,
      lastMessage: typeof cdrom.lastMessage === 'string' ? cdrom.lastMessage : '',
      counters: cdrom.counters && typeof cdrom.counters === 'object' ? { ...cdrom.counters } : null,
    };
  }

  /** GTE state straight from the core: 32 data + 32 control registers, FLAG, LZCR, last command and cycles. */
  _gteSnapshot() {
    const gte = this.gte;
    if (!gte) return null;
    const u32 = (value) => (typeof value === 'number' && Number.isFinite(value) ? (value >>> 0) : null);
    const readData = typeof gte.readDataRegister === 'function' ? (index) => u32(gte.readDataRegister(index)) : null;
    const readControl = typeof gte.readControlRegister === 'function' ? (index) => u32(gte.readControlRegister(index)) : null;
    const dataRegisters = readData ? Array.from({ length: 32 }, (_, index) => readData(index)) : null;
    const controlRegisters = readControl ? Array.from({ length: 32 }, (_, index) => readControl(index)) : null;
    const flag = controlRegisters ? controlRegisters[31] : u32(gte.flag);
    const lzcr = typeof gte.readLzcr === 'function' ? u32(gte.readLzcr()) : null;
    const lastCycles = typeof gte.getCommandCyclesLast === 'function'
      ? u32(gte.getCommandCyclesLast())
      : u32(gte.lastCycles);
    const lastCommandWord = u32(gte.lastCommand);
    const lastCommandOpcode = Number.isFinite(gte.lastCommandOpcode) ? (gte.lastCommandOpcode & 0x3f) : null;
    const commands = Number.isFinite(gte.commands) ? gte.commands : null;
    const unknownCommands = Number.isFinite(gte.unknownCommands) ? gte.unknownCommands : null;
    return {
      present: true,
      dataRegisterCount: 32,
      controlRegisterCount: 32,
      dataRegisters,
      controlRegisters,
      flag,
      lzcr,
      lastCycles,
      commands,
      unknownCommands,
      lastCommandWord,
      lastCommandOpcode,
      programUsesGte: this.program ? this.program.usesGte === true : null,
    };
  }

  /** SPU state straight from the core: registers, reverb, IRQ, noise LFSR, 24 voices and audio output. */
  _spuSnapshot() {
    const spu = this.spu;
    if (!spu) return null;
    const u16 = (value) => (typeof value === 'number' && Number.isFinite(value) ? (value & 0xffff) : null);
    const u32 = (value) => (typeof value === 'number' && Number.isFinite(value) ? (value >>> 0) : null);
    const control = u16(spu.spuCnt);
    const stat = typeof spu._computeSpuStat === 'function' ? (spu._computeSpuStat() & 0xffff) : null;
    const mode = control === null ? null : (control >> 4) & 3;
    const reverbRegisters = Array.isArray(spu.reverbRegisters)
      ? spu.reverbRegisters.map((value) => value & 0xffff)
      : null;
    const sweepLevel = (sweep) => (sweep && typeof sweep === 'object' && Number.isFinite(sweep.currentLevel)
      ? (sweep.currentLevel & 0xffff) : null);
    const voiceList = Array.isArray(spu.voices) ? spu.voices : null;
    const endxRegister = u32(spu.endxRegister);
    const voices = voiceList ? voiceList.map((voice, index) => {
      const v = voice && typeof voice === 'object' ? voice : {};
      const regs = Array.isArray(v.regs) ? v.regs.map((value) => value & 0xffff) : null;
      const reg = (slot) => (regs ? regs[slot] : null);
      const phase = Number.isInteger(v.adsrPhase) ? v.adsrPhase : null;
      const ssa = reg(3);
      const lsax = reg(7);
      return {
        index,
        phase,
        phaseName: phase !== null ? (SPU_ADSR_PHASE_NAMES[phase] ?? null) : null,
        active: phase !== null ? phase !== 0 : null,
        adsrLevel: reg(6),
        adsr1: reg(4),
        adsr2: reg(5),
        volumeLeft: reg(0),
        volumeRight: reg(1),
        currentLeft: sweepLevel(v.leftVolume),
        currentRight: sweepLevel(v.rightVolume),
        pitch: reg(2),
        startSlot: ssa,
        repeatSlot: lsax,
        startAddress: ssa === null ? null : ((ssa * 8) & 0x7ffff),
        repeatAddress: lsax === null ? null : ((lsax * 8) & 0x7ffff),
        currentAddress: Number.isFinite(v.currentAddress) ? ((v.currentAddress * 8) & 0x7ffff) : null,
        blockFlags: Number.isFinite(v.blockFlags) ? (v.blockFlags & 0xff) : null,
        ignoreLoopAddress: typeof v.ignoreLoopAddress === 'boolean' ? v.ignoreLoopAddress : null,
        endx: endxRegister === null ? null : ((endxRegister >>> index) & 1) !== 0,
        keyOnDelay: Number.isFinite(v.keyOnDelay) ? v.keyOnDelay : null,
        hasSamples: typeof v.hasSamples === 'boolean' ? v.hasSamples : null,
      };
    }) : null;
    const fifo = Array.isArray(spu.fifo) ? spu.fifo.map((value) => value & 0xffff) : null;
    const preset = typeof spu.getReverbPresetName === 'function' ? spu.getReverbPresetName() : null;
    const audio = {
      enabled: !!this.audio,
      sampleRate: SPU_SAMPLE_RATE,
      channels: 2,
      stereo: true,
      generatedFrames: Number.isFinite(spu.generatedFrames) ? spu.generatedFrames : null,
      pendingFrames: Array.isArray(spu._pendingOutput) ? Math.floor(spu._pendingOutput.length / 2) : null,
      queuedFrames: this.spuQueuedFrames,
      droppedOutputSamples: Number.isFinite(spu.droppedOutputSamples) ? spu.droppedOutputSamples : null,
      droppedFrames: this.spuAudioStats.droppedFrames,
      drainedFrames: this.spuAudioStats.drainedFrames,
      lastPeak: this.spuAudioStats.lastPeak,
      lastRms: this.spuAudioStats.lastRms,
    };
    return {
      voiceCount: SPU_VOICE_COUNT,
      sampleRate: SPU_SAMPLE_RATE,
      cyclesPerSample: SPU_CPU_CYCLES_PER_SAMPLE,
      control,
      status: stat,
      enabled: control === null ? null : (control & 0x8000) !== 0,
      unmuted: control === null ? null : (control & 0x4000) !== 0,
      cdAudioEnable: control === null ? null : (control & 0x0001) !== 0,
      externalAudioEnable: control === null ? null : (control & 0x0002) !== 0,
      cdAudioReverb: control === null ? null : (control & 0x0004) !== 0,
      reverbMasterEnable: control === null ? null : (control & 0x0080) !== 0,
      irq9Enable: control === null ? null : (control & 0x0040) !== 0,
      transferMode: mode,
      transferModeName: mode === null ? null : ['Stopped', 'ManualWrite', 'DMAwrite', 'DMAread'][mode],
      transferAddressReg: u16(spu.transferAddressReg),
      transferAddress: Number.isFinite(spu.transferAddress) ? (spu.transferAddress & 0x7ffff) : null,
      transferControl: u16(spu.transferControl),
      transferFifo: fifo,
      transferFifoCapacity: SPU_FIFO_HALFWORDS,
      transferBusy: stat === null ? null : (stat & 0x0400) !== 0,
      dmaRequest: stat === null ? null : (stat & 0x0080) !== 0,
      dmaReadRequest: stat === null ? null : (stat & 0x0100) !== 0,
      dmaWriteRequest: stat === null ? null : (stat & 0x0200) !== 0,
      secondHalfCapture: stat === null ? null : (stat & 0x0800) !== 0,
      fifoOverflowCount: Number.isFinite(spu.fifoOverflowCount) ? spu.fifoOverflowCount : null,
      ignoredDataWrites: Number.isFinite(spu.ignoredDataWrites) ? spu.ignoredDataWrites : null,
      ignoredRegisterWrites: Number.isFinite(spu.ignoredRegisterWrites) ? spu.ignoredRegisterWrites : null,
      ignored8BitWrites: Number.isFinite(spu.ignored8BitWrites) ? spu.ignored8BitWrites : null,
      mainVolumeRegisters: Array.isArray(spu.mainVolumeRegisters)
        ? spu.mainVolumeRegisters.map((value) => value & 0xffff) : null,
      mainVolumes: Array.isArray(spu.mainVolumes) ? spu.mainVolumes.map(sweepLevel) : null,
      reverbOutVolumes: Array.isArray(spu.reverbOutVolumes)
        ? spu.reverbOutVolumes.map((value) => value & 0xffff) : null,
      cdAudioVolumes: Array.isArray(spu.cdAudioVolumes)
        ? spu.cdAudioVolumes.map((value) => value & 0xffff) : null,
      externalVolumes: Array.isArray(spu.externalVolumes)
        ? spu.externalVolumes.map((value) => value & 0xffff) : null,
      cdAudioFramesSupplied: Number.isFinite(spu.cdAudioFramesSupplied) ? spu.cdAudioFramesSupplied : null,
      cdAudioFramesMixed: Number.isFinite(spu.cdAudioFramesMixed) ? spu.cdAudioFramesMixed : null,
      captureBufferPosition: Number.isFinite(spu.captureBufferPosition) ? (spu.captureBufferPosition & 0x3ff) : null,
      reverbPreset: preset,
      reverbMBase: u16(spu.reverbMBase),
      reverbBaseByteAddress: Number.isFinite(spu.reverbBaseByteAddress) ? (spu.reverbBaseByteAddress & 0x7ffff) : null,
      reverbWorkAreaSize: Number.isFinite(spu.reverbWorkAreaSize) ? spu.reverbWorkAreaSize : null,
      reverbRegisters,
      reverbRegisterCount: SPU_REVERB_REGISTER_COUNT,
      irqAddress: u16(spu.irqAddress),
      irqByteAddress: Number.isFinite(spu.irqAddress) ? ((spu.irqAddress * 8) & 0x7ffff) : null,
      irq9Flag: typeof spu.irq9Flag === 'boolean' ? spu.irq9Flag : null,
      irqLine: typeof spu.irqLine === 'boolean' ? spu.irqLine : null,
      irqTriggerable: typeof spu._irqTriggerable === 'function' ? !!spu._irqTriggerable() : null,
      keyOnRegister: u32(spu.keyOnRegister),
      keyOffRegister: u32(spu.keyOffRegister),
      keyOnPending: u32(spu.keyOnPending),
      keyOffPending: u32(spu.keyOffPending),
      pitchModulationRegister: u32(spu.pitchModulationRegister),
      noiseModeRegister: u32(spu.noiseModeRegister),
      reverbOnRegister: u32(spu.reverbOnRegister),
      endxRegister: endxRegister === null ? null : (endxRegister & 0xffffff),
      noiseLevel: u16(spu.noiseLevel),
      noiseTimer: Number.isFinite(spu.noiseTimer) ? spu.noiseTimer : null,
      noiseStep: control === null ? null : 4 + ((control >> 8) & 3),
      noiseShift: control === null ? null : (control >> 10) & 0x0f,
      voices,
      audio,
    };
  }

  /** GPU state straight from the core: GPUSTAT, registers, live VRAM, last commands. */
  _gpuSnapshot() {
    const gpu = this.gpu;
    if (!gpu) return null;
    const unsupported = [];
    if (gpu.unsupportedCommands && typeof gpu.unsupportedCommands.forEach === 'function') {
      gpu.unsupportedCommands.forEach((count, name) => unsupported.push({ name, count }));
    }
    return {
      status: gpu.getStatus() >>> 0,
      commandsExecuted: gpu.commandsExecuted,
      noOpCommands: gpu.noOpCommands,
      unsupportedCommands: unsupported,
      dmaDirection: gpu.dmaDirection & 3,
      displayDisabled: !!gpu.displayDisabled,
      displayStartX: gpu.displayStartX,
      displayStartY: gpu.displayStartY,
      displayX1: gpu.displayX1,
      displayX2: gpu.displayX2,
      displayY1: gpu.displayY1,
      displayY2: gpu.displayY2,
      displayMode: gpu.displayMode,
      interlaceField: !!gpu.interlaceField,
      drawMode: gpu.drawMode,
      textureWindow: gpu.textureWindow,
      drawAreaX1: gpu.drawAreaX1,
      drawAreaY1: gpu.drawAreaY1,
      drawAreaX2: gpu.drawAreaX2,
      drawAreaY2: gpu.drawAreaY2,
      drawOffsetX: gpu.drawOffsetX,
      drawOffsetY: gpu.drawOffsetY,
      maskSettings: gpu.maskSettings,
      irq: !!gpu.irq,
      pending: gpu.pending ? gpu.pending.type : null,
      uploading: !!gpu.cpuWrite,
      readingBack: !!gpu.vramRead,
      vramWidth: GPU_VRAM_WIDTH,
      vramHeight: GPU_VRAM_HEIGHT,
      vram: gpu.vram,
      commandLog: {
        gp0: this.gpuCommandLog.gp0.map((entry) => ({ ...entry })),
        gp1: this.gpuCommandLog.gp1.map((entry) => ({ ...entry })),
      },
    };
  }

  /**
   * Round 39: 3D chain snapshot. Per-frame counters observed by the adapter
   * (GP0 polygons/triangles sent, NCLIP kept/degenerate/discarded, last
   * projected SZ3 and model OT slot), the last 10 GP0 polygon commands and
   * the live SZ3 register with its slot. The core exports no clip/draw
   * counters, OT pointer or frame hash, so those fields stay null.
   */
  _gpu3dSnapshot() {
    const state = this.gpu3d;
    if (!state) return null;
    const gte = this.gte;
    let live = null;
    let liveSlot = null;
    if (gte && Number.isFinite(gte.commands) && gte.commands > 0
      && typeof gte.readDataRegister === 'function') {
      live = gte.readDataRegister(19) & 0xffff;
      liveSlot = psxOtSlot(live);
    }
    const clone = (frame) => ({ ...frame });
    const current = clone(state.current);
    return {
      present: true,
      frame: this.frames,
      programUsesGte: this.program ? this.program.usesGte === true : null,
      current,
      frames: state.frames.map(clone),
      polygons: state.polygons.map((entry) => ({ ...entry })),
      polygonLogLimit: PSX_3D_POLYGON_LOG_LIMIT,
      frameHistoryLimit: PSX_3D_FRAME_HISTORY_LIMIT,
      sz3: {
        live,
        liveSlot,
        lastProjected: current.lastProjectedSz3,
        lastProjectedSlot: current.lastProjectedSlot,
      },
      coreDebug: this._coreDebugSnapshot(),
    };
  }

  /**
   * Round 40: real Round 46 core values (frame hash, per-frame GPU/GTE/DMA
   * counters, totals, last frame, OT tracker, history of completed frames).
   * Returns null when the core provides no getDebugSnapshot(); individual
   * missing values stay null ("not available" in the UI).
   */
  _coreDebugSnapshot() {
    const machine = this.machine;
    if (!machine || typeof machine.getDebugSnapshot !== 'function') return null;
    let snap;
    try {
      snap = machine.getDebugSnapshot();
    } catch {
      return null;
    }
    if (!snap || typeof snap !== 'object') return null;
    const hashInfo = snap.frameHashInfo && typeof snap.frameHashInfo === 'object'
      ? {
        algorithm: typeof snap.frameHashInfo.algorithm === 'string' ? snap.frameHashInfo.algorithm : null,
        width: debugCount(snap.frameHashInfo.width),
        height: debugCount(snap.frameHashInfo.height),
        bytes: debugCount(snap.frameHashInfo.bytes),
      }
      : null;
    const history = this.gpu3d && Array.isArray(this.gpu3d.coreFrames)
      ? this.gpu3d.coreFrames.map(normalizeFrameRecord).filter(Boolean)
      : [];
    return {
      available: true,
      frame: debugCount(snap.frame),
      open: this.coreFrameOpen === true,
      frameHash: typeof snap.frameHash === 'string' && snap.frameHash ? snap.frameHash : null,
      frameHashInfo: hashInfo,
      counters: normalizeDebugCounters(snap.counters),
      total: normalizeDebugCounters(snap.total),
      lastFrame: normalizeFrameRecord(snap.lastFrame),
      orderingTable: normalizeOrderingTable(snap.orderingTable),
      liveOrderingTable: normalizeOrderingTable(snap.liveOrderingTable),
      frames: history,
      historyLimit: PSX_3D_FRAME_HISTORY_LIMIT,
    };
  }

  /** Round 41: rewind ring snapshot for the UI (null when no machine exists). */
  _rewindSnapshot() {
    if (!this.machine) return null;
    const info = this.getRewindInfo();
    return { available: info.enabled || info.capacity > 0 || info.frames > 0, ...info };
  }

  /** Round 41/43: save-state metadata for the UI (version v5, 15 blocks, block version 1, migration hint). */
  _saveStateSnapshot() {
    const info = this.saveStateInfo;
    const supported = !!(this.machine && typeof this.machine.saveState === 'function' && info && info.supported !== false);
    if (!supported) {
      return {
        supported: false,
        version: null,
        format: null,
        blocks: [],
        blockVersion: null,
        blockVersions: null,
        migrated: false,
        migratedFrom: null,
        legacy: false,
      };
    }
    return {
      supported: true,
      version: Number.isInteger(info.version) ? info.version : PSX_SAVE_STATE_VERSION,
      format: info.format || 'PSX save state',
      blocks: Array.isArray(info.blocks) ? info.blocks.slice() : [...PSX_SAVE_STATE_BLOCKS],
      blockVersion: PSX_SAVE_STATE_BLOCK_VERSION,
      blockVersions: { ...PSX_SAVE_STATE_BLOCK_VERSIONS },
      migrated: info.migrated === true,
      migratedFrom: info.migratedFrom === null || info.migratedFrom === undefined ? null : info.migratedFrom,
      legacy: info.legacy === true,
    };
  }

  /** DMA controller state straight from the core: registers, channels, DICR. */
  _dmaSnapshot() {
    const dma = this.dma;
    if (!dma) return null;
    const channels = [];
    for (let index = 0; index < DMA_CHANNEL_COUNT; index++) {
      const madr = dma.madr[index] >>> 0;
      const bcr = dma.bcr[index] >>> 0;
      const chcr = dma.chcr[index] >>> 0;
      const sync = (chcr >>> 9) & 3;
      const start = (chcr & 0x01000000) !== 0;
      const trigger = (chcr & 0x10000000) !== 0;
      const directionBit = chcr & 1;
      const dpcrEnabled = ((dma.dpcr >>> (index * 4 + 3)) & 1) !== 0;
      const blockSize = (bcr & 0xffff) || 0x10000;
      const blocksRaw = (bcr >>> 16) & 0xffff;
      // Block/burst modes count BS x BA words; BA=0 means 0x10000 while a
      // transfer is active and 0 remaining after the core cleared START.
      // Linked lists have no word count in CHCR/BCR (DC lives in the header).
      const remainingWords = sync === 2 ? null : blockSize * (start ? (blocksRaw || 0x10000) : blocksRaw);
      channels.push({
        index,
        name: DMA_CHANNEL_NAMES[index] || `ch${index}`,
        madr,
        bcr,
        chcr,
        dpcrEnabled,
        start,
        trigger,
        directionBit,
        direction: directionBit ? 'from-ram' : 'to-ram',
        sync,
        syncName: ['burst', 'block', 'linked list', 'reserved'][sync],
        remainingWords,
        remainingBytes: remainingWords === null ? null : remainingWords * 4,
        dicrMask: (dma.dicr & (1 << (16 + index))) !== 0,
        dicrFlag: (dma.dicr & (1 << (24 + index))) !== 0,
      });
    }
    return {
      dpcr: dma.dpcr >>> 0,
      dicr: dma.dicr >>> 0,
      irqLine: !!dma.irqLine,
      irq3Pulses: Number.isFinite(dma.irq3Pulses) ? dma.irq3Pulses : null,
      waitingForGpu: !!dma.waitingForGpu,
      waitingForSpu: !!dma.waitingForSpu,
      waitingForCdrom: !!dma.waitingForCdrom,
      cdromResume: dma.cdromResume && typeof dma.cdromResume === 'object' ? {
        sync: Number.isFinite(dma.cdromResume.sync) ? dma.cdromResume.sync : null,
        address: Number.isFinite(dma.cdromResume.address) ? dma.cdromResume.address >>> 0 : null,
        wordsDone: Number.isFinite(dma.cdromResume.wordsDone) ? dma.cdromResume.wordsDone : null,
        wordCount: Number.isFinite(dma.cdromResume.wordCount) ? dma.cdromResume.wordCount : null,
        blockSize: Number.isFinite(dma.cdromResume.blockSize) ? dma.cdromResume.blockSize : null,
        blockCount: Number.isFinite(dma.cdromResume.blockCount) ? dma.cdromResume.blockCount : null,
        block: Number.isFinite(dma.cdromResume.block) ? dma.cdromResume.block : null,
        wordsDoneInBlock: Number.isFinite(dma.cdromResume.wordInBlock) ? dma.cdromResume.wordInBlock : null,
      } : null,
      counters: dma.counters && typeof dma.counters === 'object' ? { ...dma.counters } : null,
      busErrors: dma.busErrors,
      stubTransfers: dma.stubTransfers,
      lastMessage: dma.lastMessage || '',
      channels,
    };
  }

  getDebugSnapshot() {
    if (!this.cpu) return null;
    const registers = {};
    for (let i = 0; i < 32; i++) registers[MIPS_GPR_NAMES[i]] = this.cpu.regs[i] >>> 0;
    registers.PC = this.cpu.pc >>> 0;
    registers.HI = this.cpu.hi >>> 0;
    registers.LO = this.cpu.lo >>> 0;
    const cop0 = this._cop0Snapshot();
    const execution = this._executionSnapshot();
    const memory = this._memorySnapshot();
    const program = this._programSnapshot();
    const region = psxAddressRegion(this.cpu.pc);
    return {
      core: 'psx',
      coreName: 'PSX R3000A',
      arch: 'mips',
      system: this.system?.id || 'ps1',
      registers,
      flags: {},
      pairs: {},
      frames: this.frames,
      ticks: this.cpu.cycles,
      instructions: this.cpu.instructions,
      // No cycleBase in the PSX core: the debugger shows the absolute counter
      // as "not available" instead of inventing a value.
      cycleBase: null,
      absoluteCycles: null,
      halted: execution.halted,
      haltReason: execution.halted ? 'halt' : null,
      inputMask: this.inputMask,
      romSize: program.romSize,
      romHash: program.romHash,
      memorySize: PSX_ADAPTER_MEMORY_SIZE,
      region: region.name,
      cop0,
      execution,
      program,
      memory,
      gpu: this._gpuSnapshot(),
      gpu3d: this._gpu3dSnapshot(),
      dma: this._dmaSnapshot(),
      cdrom: this._cdromSnapshot(),
      gte: this._gteSnapshot(),
      tlb: this._tlbSnapshot(),
      cache: this._cacheSnapshot(),
      spu: this._spuSnapshot(),
      timers: this._timersSnapshot(),
      interrupts: this._interruptsSnapshot(),
      controller: this._controllerSnapshot(),
      mdec: this._mdecSnapshot(),
      memoryCard: this._memoryCardSnapshot(),
      saveState: this._saveStateSnapshot(),
      cdImage: this.cdImageInfo(),
      rewind: this._rewindSnapshot(),
    };
  }

  getGraphicsSnapshot() {
    const snap = this.getDebugSnapshot();
    if (!snap) return null;
    return {
      ...snap,
      kind: 'psx',
      model: 'psx',
      rom: {
        format: snap.program.format,
        size: snap.program.romSize,
        hash: snap.program.romHash,
      },
      audio: {
        supported: true,
        sampleRate: SPU_SAMPLE_RATE,
        channels: 2,
        stereo: true,
        source: 'PsxSpu stereo samples callback',
      },
      audioOutput: snap.spu ? { ...snap.spu.audio } : null,
      saveState: this._saveStateSnapshot(),
      controller: { ...snap.controller, supported: true, interface: 'sio0', padModel: 'DigitalPad 5A41' },
      inputs: { supported: true, keyboard: true, gamepad: true },
      modelLimits: Object.freeze(['BIOS/HLE']),
    };
  }
}
