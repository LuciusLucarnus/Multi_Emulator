/**
 * PolyCore – PlayStation 1 GPU (v2-style, 1 MiB VRAM model).
 *
 * Sources for the implemented rules (PSX-SPX, https://psx-spx.consoledev.net/):
 * - GPU I/O ports, GP0/GP1 commands, VRAM transfers, wrapping, fill rounding:
 *   gpu/i-o-ports-dma-channels-commands-vram and gpu/memory-transfer-commands
 * - Polygon / line / rectangle command layouts, quad split and size limits:
 *   gpu/render-polygon-commands, gpu/render-line-commands,
 *   gpu/render-rectangle-commands, gpu/rendering-attributes
 * - GP0(E1h..E6h), texture pages, CLUT, texture window, mask bits:
 *   gpu/rendering-attributes
 * - Status register bits, ready bits, GP1(00h) reset value 14802000h:
 *   gpu/status-register, gpu/display-control-commands-gp1
 * - Dithering table, semi-transparency modes 0-3, modulation, clamping:
 *   gpu/misc and the GPU page "Semi-transparency" / "24bit RGB to 15bit RGB
 *   Dithering"
 * - Hardware test observations used as cross-checks: psx.wiki/tests/
 *   gpu-rasterization (top-left triangle rule, quad split, symmetric lines,
 *   fill masking/rounding, copy overlap) and psx.wiki/tests/dmatime.
 *
 * Fixed model choices (marked in code and listed in systems/psx/README.md):
 * - Coordinates are integer screen pixels. Vertices are signed 11-bit fields;
 *   drawing offset is signed 11-bit and the sum wraps to signed 11-bit
 *   (PSX-SPX "the result is truncated to signed 11bit range", confirmed by the
 *   psx.wiki wrap test).
 * - Polygon fill rule: top-left rule on integer pixel coordinates (left/top
 *   edges included, right/bottom edges excluded). This matches the psx.wiki
 *   triangle maps (0,0 10,0 0,10 draws 55 pixels, row 0 has 10 pixels) and
 *   the quad split order (vertices 1,2,3 then 2,3,4).
 * - Interpolation (Gouraud colours, UVs) uses linear per-pixel weights with
 *   floor truncation. PSX-SPX documents linear (affine) interpolation and the
 *   v2 modulation formula; the exact subpixel DDA rounding of the hardware is
 *   NOT modelled.
 * - Lines are rasterised with integer Bresenham after normalising the
 *   endpoints (x, then y) so both directions draw the same pixels and both
 *   endpoints are included (psx.wiki line test). Exact hardware stepping for
 *   every slope is an assumption; overlapping endpoints draw one pixel.
 * - Output is a fixed 320x240 RGB888 framebuffer. GP1(05h) display start and
 *   GP1(08h) horizontal resolution select the source columns; vertical is
 *   always 240 lines from display start Y. 24-bit display mode (LBS), 480-line
 *   interlace output, GP1(06h/07h) centering, VBlank timing and field parity
 *   (GPUSTAT.31) are not modelled.
 * - 15-bit to 8-bit expansion is bit replication: (c << 3) | (c >> 2).
 * - Semi-transparency and modulation are computed on 5-bit/8-bit channels;
 *   clamping follows PSX-SPX. Truncation of the mode-3 quarter term is a model
 *   choice where the source only gives B+F/4.
 * - No command FIFO backlog, no drawing timings, no texture/CLUT cache, no
 *   2 MB VRAM (TBY2 is stored in GPUSTAT.15 but Y stays 9-bit), no 24-bit VRAM
 *   display, no drawing-to-display-area clipping (GP0(E1h).10 is stored and
 *   reported in GPUSTAT.10 only). GPUSTAT ready bits reflect the command
 *   parser state (awaiting parameters / upload data / GPUREAD).
 */
import { sha256Hex } from './Sha256.js';
import { bytesToBase64, base64ToBytes, normalizeBase64 } from './Base64.js';
import {
  DOT_CLOCK_VIDEO_NUMERATOR,
  DOT_CLOCK_VIDEO_DENOMINATOR,
  DOT_CLOCK_DIVIDER_BY_WIDTH,
  DOT_CLOCK_DEFAULT_WIDTH,
  HBLANK_PERIOD_CPU_CYCLES,
} from './Timers.js';

export const GPU_VRAM_WIDTH = 1024;
export const GPU_VRAM_HEIGHT = 512;
export const GPU_VRAM_HALFWORDS = GPU_VRAM_WIDTH * GPU_VRAM_HEIGHT;
export const GPU_VRAM_BYTES = GPU_VRAM_HALFWORDS * 2;
export const GPU_FRAMEBUFFER_WIDTH = 320;
export const GPU_FRAMEBUFFER_HEIGHT = 240;
export const GPU_FRAMEBUFFER_BYTES = GPU_FRAMEBUFFER_WIDTH * GPU_FRAMEBUFFER_HEIGHT * 3;

/**
 * NTSC scanline/VBlank timing model (Round 47):
 * - 263 scanlines per frame, 2154 CPU cycles per scanline (the same model
 *   value as HBLANK_PERIOD_CPU_CYCLES in Timers.js).
 * - VBlank starts at scanline 240 and requests INTC source 0 (one pulse at
 *   each line 239 -> 240 transition, once per frame).
 * - Timer0 dotclock and Timer1 hblank ticks are derived from the same GPU
 *   tick; Timer2 stays on the CPU sysclk/sysclk8 prescaler.
 * GP1(06h/07h) display range registers do not move VBlank in this model.
 */
export const GPU_SCANLINES_NTSC = 263;
export const GPU_VBLANK_START_LINE = 240;
export const GPU_SCANLINE_CPU_CYCLES = HBLANK_PERIOD_CPU_CYCLES;
export const GPU_FRAME_CPU_CYCLES = GPU_SCANLINES_NTSC * GPU_SCANLINE_CPU_CYCLES;

/** Frame-hash and debug-counter contract (Round 46). */
export const GPU_FRAME_HASH_ALGORITHM = 'sha256';
export const GPU_DEBUG_COUNTERS = Object.freeze([
  'polygonsDrawn',
  'trianglesDrawn',
  'clippedPrimitives',
  'pixelsDrawn',
]);

/** Versioned GPU save-state block (Round 46). */
export const GPU_SAVE_STATE_SYSTEM = 'PSX';
export const GPU_SAVE_STATE_BLOCK = 'gpu';
export const GPU_SAVE_STATE_VERSION = 1;

/** GPUSTAT value after GP1(00h) reset (PSX-SPX: 14802000h on v2). */
export const GPU_RESET_STATUS = 0x14802000;

/** GPU version returned by GP1(10h), index 7 (v2 retail GPU). */
export const GPU_VERSION = 2;

export const GPU_STATUS = Object.freeze({
  TBX_MASK: 0x0000000f,
  TBY: 0x00000010,
  ABR_MASK: 0x00000060,
  TPF_MASK: 0x00000180,
  DTD: 0x00000200,
  DFE: 0x00000400,
  PBW: 0x00000800,
  PBC: 0x00001000,
  ODE2: 0x00002000,
  REV: 0x00004000,
  TBY2: 0x00008000,
  HDS2: 0x00010000,
  HDS_MASK: 0x00060000,
  VDS: 0x00080000,
  NPB: 0x00100000,
  LBS: 0x00200000,
  IRS: 0x00400000,
  DMSK: 0x00800000,
  IRQ: 0x01000000,
  DREQ: 0x02000000,
  IDLE: 0x04000000,
  RFFL: 0x08000000,
  WFEP: 0x10000000,
  DMD_MASK: 0x60000000,
  ODE: 0x80000000,
});

/**
 * Bits/features that exist in GPUSTAT or the command set but are deliberately
 * not modelled. Listed here so callers/tests can read them instead of guessing.
 */
export const GPU_NOT_MODELLED = Object.freeze([
  'GPUSTAT.14 REV (v1 screen flip; v2 has no effect)',
  'GPUSTAT.31 ODE (display scanline row parity)',
  'GPUSTAT.19 VDS 480-line vertical output (output stays 240 lines)',
  'GPUSTAT.21 LBS 24-bit display mode (output stays 15-bit RGB decoded to 24-bit)',
  'GPUSTAT.22 IRS field timing (only the interlace flag and toggleField model are kept)',
  'texture page color depth 3 (reserved; treated like 15-bit in sampleTexture)',
  'GP0(E1h).10 drawing-to-display-area clipping (bit is stored/reported only)',
  'GP0(E1h).11 TBY2 second VRAM megabyte (1 MiB VRAM model; bit is stored)',
  'GP1(09h)/GP1(20h) VRAM size switching',
  'GP0(C0h) VRAM-to-CPU readback timing (immediate read model, no FIFO)',
  'GP0(01h) texture cache / CLUT cache invalidation (no cache is modelled)',
  'command FIFO backlog, GPU busy/drawing cycles and exact ready-bit timing',
  'subpixel DDA/interpolation rounding of the real rasteriser',
  'exact video clock/PAL timing: the timing model uses NTSC 263 scanlines x 2154 CPU cycles with VBlank at line 240; GP1(06h/07h) display range registers do not move VBlank',
  'scanline-dependent framebuffer effects: the frame hash still renders the fixed 320x240 model framebuffer, VBlank only drives INTC source 0 and timer dot/hblank clocks',
]);

/** 4x4 dither offsets indexed by [y & 3][x & 3] (PSX-SPX GPU MISC). */
export const GPU_DITHER_TABLE = Object.freeze([
  Object.freeze([-4, 0, -3, 1]),
  Object.freeze([2, -2, 3, -1]),
  Object.freeze([-3, 1, -4, 0]),
  Object.freeze([3, -1, 2, -2]),
]);

export const GPU_SEMI_MODES = Object.freeze({
  AVERAGE: 0, // B/2 + F/2
  ADD: 1, // B + F
  SUBTRACT: 2, // B - F
  ADD_QUARTER: 3, // B + F/4
});

function emptyGpuCounters() {
  return { polygonsDrawn: 0, trianglesDrawn: 0, clippedPrimitives: 0, pixelsDrawn: 0 };
}

function toNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function vramToBytes(vram) {
  const bytes = new Uint8Array(GPU_VRAM_BYTES);
  for (let i = 0; i < GPU_VRAM_HALFWORDS; i++) {
    const value = vram[i];
    bytes[i * 2] = value & 0xff;
    bytes[i * 2 + 1] = (value >>> 8) & 0xff;
  }
  return bytes;
}

function bytesToVram(bytes) {
  const vram = new Uint16Array(GPU_VRAM_HALFWORDS);
  const count = Math.min(GPU_VRAM_HALFWORDS, bytes.length >> 1);
  for (let i = 0; i < count; i++) vram[i] = bytes[i * 2] | (bytes[i * 2 + 1] << 8);
  return vram;
}

function savePlainObject(value) {
  if (!value || typeof value !== 'object') return null;
  return JSON.parse(JSON.stringify(value));
}

function restorePlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return JSON.parse(JSON.stringify(value));
}

function savePending(pending) {
  if (!pending || typeof pending !== 'object') return null;
  return {
    type: pending.type,
    words: pending.words.map((word) => word >>> 0),
    needed: Number.isFinite(pending.needed) ? pending.needed : 'Infinity',
    config: pending.config ? { ...pending.config } : null,
  };
}

function restorePending(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.type !== 'string' || !Array.isArray(raw.words)) return null;
  const needed = raw.needed === 'Infinity' ? Infinity : toNumber(raw.needed, 0);
  return {
    type: raw.type,
    words: raw.words.map((word) => toNumber(word) >>> 0),
    needed: Number.isFinite(needed) ? needed : Infinity,
    config: raw.config && typeof raw.config === 'object' ? { ...raw.config } : {},
  };
}

const clamp8 = (v) => (v < 0 ? 0 : (v > 255 ? 255 : v));
const clamp5 = (v) => (v < 0 ? 0 : (v > 31 ? 31 : v));
const expand5 = (v) => ((v & 31) << 3) | ((v & 31) >> 2);

/** Signed 11-bit (vertex/offset fields). */
export function signExtend11(value) {
  const v = value & 0x7ff;
  return (v & 0x400) ? v - 0x800 : v;
}

/** 5-bit per channel 15-bit colour from 8:8:8 RGB (no dither, drop 3 LSBs). */
export function rgb888ToRgb555(r, g, b) {
  return ((r >> 3) & 31) | (((g >> 3) & 31) << 5) | (((b >> 3) & 31) << 10);
}

/** 15-bit colour channels. */
export function unpackRgb555(value) {
  return {
    r: value & 31,
    g: (value >> 5) & 31,
    b: (value >> 10) & 31,
  };
}

/** Dither an 8-bit channel to 5-bit using the 4x4 table (PSX-SPX GPU MISC). */
export function ditherChannel(value, x, y) {
  return clamp8(value + GPU_DITHER_TABLE[y & 3][x & 3]) >> 3;
}

/**
 * Semi-transparent blend of a 5-bit-per-channel front colour onto the back
 * colour. Modes: 0=(B+F)/2, 1=B+F, 2=B-F, 3=B+F/4 with clamping to 0..31.
 * PSX-SPX gives the formulas and clamping; per-channel 5-bit arithmetic and
 * the truncating F/4 term are the model choice used here.
 */
export function blendRgb555(front, back, mode) {
  const f = unpackRgb555(front);
  const b = unpackRgb555(back);
  let r;
  let g;
  let bl;
  switch (mode & 3) {
    case 0:
      r = (b.r + f.r) >> 1;
      g = (b.g + f.g) >> 1;
      bl = (b.b + f.b) >> 1;
      break;
    case 1:
      r = clamp5(b.r + f.r);
      g = clamp5(b.g + f.g);
      bl = clamp5(b.b + f.b);
      break;
    case 2:
      r = clamp5(b.r - f.r);
      g = clamp5(b.g - f.g);
      bl = clamp5(b.b - f.b);
      break;
    default:
      r = clamp5(b.r + (f.r >> 2));
      g = clamp5(b.g + (f.g >> 2));
      bl = clamp5(b.b + (f.b >> 2));
      break;
  }
  return r | (g << 5) | (bl << 10);
}

/** Masking/rounding of GP0(02h) fill parameters (PSX-SPX). */
export function decodeFillParams(xpos, ypos, xsiz, ysiz) {
  return {
    x: xpos & 0x3f0,
    y: ypos & 0x1ff,
    width: ((xsiz & 0x3ff) + 0x0f) & ~0x0f,
    height: ysiz & 0x1ff,
  };
}

/** Masking of the VRAM copy/blit start/size parameters (PSX-SPX). */
export function decodeCopyParams(xpos, ypos, xsiz, ysiz) {
  return {
    x: xpos & 0x3ff,
    y: ypos & 0x1ff,
    width: ((xsiz - 1) & 0x3ff) + 1,
    height: ((ysiz - 1) & 0x1ff) + 1,
  };
}

/** Vertex extraction: signed 11-bit X/Y fields, upper bits ignored. */
export function decodeVertex(word) {
  return {
    x: signExtend11(word & 0x7ff),
    y: signExtend11((word >>> 16) & 0x7ff),
  };
}

/** Quad split and size checks documented by PSX-SPX. */
export function triangleEdgesFit(a, b, c) {
  const edges = [[a, b], [b, c], [c, a]];
  for (const [p, q] of edges) {
    if (Math.abs(q.x - p.x) >= 1024 || Math.abs(q.y - p.y) >= 512) return false;
  }
  return true;
}

function applyTextureWindow(u, v, window) {
  const maskX = window & 0x1f;
  const maskY = (window >>> 5) & 0x1f;
  const offX = (window >>> 10) & 0x1f;
  const offY = (window >>> 15) & 0x1f;
  const uu = ((u & (~(maskX * 8) & 0xff)) | ((offX & maskX) * 8)) & 0xff;
  const vv = ((v & (~(maskY * 8) & 0xff)) | ((offY & maskY) * 8)) & 0xff;
  return [uu, vv];
}

function edgeFunction(a, b, px, py) {
  return (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x);
}

/** Top-left rule: left (ascending in screen Y) and top (horizontal, left to right) edges included. */
function isTopLeftEdge(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return dy < 0 || (dy === 0 && dx > 0);
}

export class Gpu {
  constructor() {
    this.vram = new Uint16Array(GPU_VRAM_HALFWORDS);
    this.framebuffer = new Uint8Array(GPU_FRAMEBUFFER_BYTES);
    /** Optional callback when GP1(04h) changes DMA direction (used by PsxDma). */
    this.onDmaDirectionChange = null;
    /** Optional callback for the GPU IRQ line (INTC source 1, GPUSTAT.24). */
    this.onIrqLine = null;
    /** Monotonic VRAM change counter used for rewind VRAM base64 sharing. */
    this.vramVersion = 0;
    this.unsupportedCommands = new Map();
    this.commandsExecuted = 0;
    this.counters = emptyGpuCounters();
    this.reset();
  }

  /** GP1(00h) reset: registers/attributes defined; VRAM and GP1(09h) stay. */
  reset() {
    this.drawMode = 0; // GP0(E1h) parameter bits
    this.textureWindow = 0; // GP0(E2h) 20-bit value
    this.drawAreaX1 = 0;
    this.drawAreaY1 = 0;
    this.drawAreaX2 = 0;
    this.drawAreaY2 = 0;
    this.drawOffsetX = 0;
    this.drawOffsetY = 0;
    this.maskSettings = 0; // bit0 PBW, bit1 PBC (GP0(E6h))
    this.displayDisabled = true; // GP1(03h): reset = display off (1)
    this.displayStartX = 0; // GP1(05h)
    this.displayStartY = 0;
    this.displayX1 = 0x200; // GP1(06h) reset values
    this.displayX2 = 0x200 + 256 * 10;
    this.displayY1 = 0x010; // GP1(07h) reset values
    this.displayY2 = 0x010 + 240;
    this.displayMode = 0; // GP1(08h)
    this.dmaDirection = 0; // GP1(04h)
    const wasIrq = !!this.irq;
    this.irq = false; // GPUSTAT.24 (GP0(1Fh)/GP1(02h))
    if (wasIrq && typeof this.onIrqLine === 'function') this.onIrqLine(false);
    // Scanline/dot timing model state (Round 47, saved in the GPU block).
    this.scanline = 0;
    this.lineCycle = 0;
    this.dotAccumulator = 0;
    this.timingWidth = DOT_CLOCK_DEFAULT_WIDTH;
    this.vblankCount = 0;
    this.frameCount = 0;
    this.interlaceField = true; // long field after reset (model toggle)
    this.gp0ReadLatch = 0;
    this.pending = null;
    this.cpuWrite = null;
    this.vramRead = null;
    this.noOpCommands = 0;
    this.unsupportedCommands.clear();
    return this;
  }

  /** Full power-on reset for missing v1-v3 save-state blocks: clears VRAM and counters. */
  resetPowerOn() {
    this.vram.fill(0);
    this.framebuffer.fill(0);
    this._bumpVram();
    this.commandsExecuted = 0;
    this.resetCounters();
    this.reset();
    return this;
  }

  _bumpVram() {
    this.vramVersion = (this.vramVersion + 1) >>> 0;
  }

  _setIrqFlag(value) {
    const next = !!value;
    const changed = this.irq !== next;
    this.irq = next;
    if (changed && typeof this.onIrqLine === 'function') this.onIrqLine(next);
  }

  /** Current scanline/dot timing state (debug/diagnostics). */
  getTiming() {
    return {
      scanline: this.scanline,
      lineCycle: this.lineCycle,
      dotAccumulator: this.dotAccumulator,
      timingWidth: this.timingWidth,
      vblankCount: this.vblankCount,
      frameCount: this.frameCount,
      scanlinesPerFrame: GPU_SCANLINES_NTSC,
      scanlineCycles: GPU_SCANLINE_CPU_CYCLES,
      vblankStartLine: GPU_VBLANK_START_LINE,
      frameCycles: GPU_FRAME_CPU_CYCLES,
      inVblank: this.scanline >= GPU_VBLANK_START_LINE,
    };
  }

  _horizontalWidth() {
    const mode = this.displayMode ?? 0;
    if ((mode & 0x40) !== 0) return 368;
    switch (mode & 0x03) {
      case 0: return 256;
      case 1: return 320;
      case 2: return 512;
      default: return 640;
    }
  }

  /**
   * Advance scanline/dot timing by CPU cycles. Returns the clock events for
   * the timers and the number of VBlank (line 240) pulses this tick crossed.
   * The first tick after a horizontal width change restarts the dot phase,
   * matching PsxTimers.setDotClockWidth().
   */
  tick(cpuCycles = 1) {
    const cycles = Math.max(0, Number(cpuCycles) || 0);
    if (cycles === 0) {
      return { dotTicks: 0, hblankTicks: 0, vblankPulses: 0, scanline: this.scanline };
    }
    const width = this._horizontalWidth();
    const divider = DOT_CLOCK_DIVIDER_BY_WIDTH[width] ?? DOT_CLOCK_DIVIDER_BY_WIDTH[DOT_CLOCK_DEFAULT_WIDTH];
    if (width !== this.timingWidth) {
      this.timingWidth = width;
      this.dotAccumulator = 0;
    }
    const dotDenominator = DOT_CLOCK_VIDEO_DENOMINATOR * divider;
    this.dotAccumulator += cycles * DOT_CLOCK_VIDEO_NUMERATOR;
    const dotTicks = Math.floor(this.dotAccumulator / dotDenominator);
    this.dotAccumulator %= dotDenominator;

    let remaining = cycles;
    let hblankTicks = 0;
    let vblankPulses = 0;
    while (remaining > 0) {
      const toLineEnd = GPU_SCANLINE_CPU_CYCLES - this.lineCycle;
      if (remaining < toLineEnd) {
        this.lineCycle += remaining;
        remaining = 0;
        break;
      }
      remaining -= toLineEnd;
      this.lineCycle = 0;
      hblankTicks += 1;
      this.scanline += 1;
      if (this.scanline >= GPU_SCANLINES_NTSC) {
        this.scanline = 0;
        this.frameCount += 1;
      }
      if (this.scanline === GPU_VBLANK_START_LINE) {
        vblankPulses += 1;
        this.vblankCount += 1;
      }
    }
    return { dotTicks, hblankTicks, vblankPulses, scanline: this.scanline, lineCycle: this.lineCycle };
  }

  resetCounters() {
    this.counters = emptyGpuCounters();
    return this;
  }

  getCounters() {
    return { ...this.counters };
  }

  /** Deterministic SHA-256 over the current 320x240 RGB888 framebuffer. */
  getFrameHash() {
    return sha256Hex(this.getFramebuffer());
  }

  noteUnsupported(name) {
    this.unsupportedCommands.set(name, (this.unsupportedCommands.get(name) ?? 0) + 1);
  }

  // ---- VRAM access ---------------------------------------------------------

  /** VRAM halfword index for a halfword coordinate (wraps 1024x512). */
  vramIndex(x, y) {
    return (((y & 0x1ff) << 10) | (x & 0x3ff)) >>> 0;
  }

  readVram(x, y) {
    return this.vram[this.vramIndex(x, y)];
  }

  writeVram(x, y, value) {
    this.vram[this.vramIndex(x, y)] = value & 0xffff;
    this._bumpVram();
  }

  /**
   * Write a rendering pixel: draw-area clip, mask check and mask-bit write.
   * sourceBit15 is the texture STP bit (0 for untextured commands); PBW forces 1.
   */
  plotPixel(x, y, rgb555, sourceBit15, config) {
    if (x < this.drawAreaX1 || x > this.drawAreaX2 || y < this.drawAreaY1 || y > this.drawAreaY2) return false;
    if (x < 0 || x > 1023 || y < 0 || y > 511) return false;
    const index = this.vramIndex(x, y);
    const old = this.vram[index];
    if ((config.pbc) && (old & 0x8000) !== 0) return false;
    let out = rgb555 & 0x7fff;
    if (config.pbw || sourceBit15) out |= 0x8000;
    this.vram[index] = out;
    this._bumpVram();
    this.counters.pixelsDrawn += 1;
    return true;
  }

  _blendIfNeeded(front555, back555, semi, abr) {
    return semi ? blendRgb555(front555, back555, abr) : front555;
  }

  // ---- bus/device interface ------------------------------------------------

  /** PsxBus device signature: offset 0 = GP0 (write), offset 4 = GP1 (write). */
  write32(offset, physicalOrValue, maybeValue) {
    const value = (maybeValue === undefined ? physicalOrValue : maybeValue) >>> 0;
    if ((offset & 4) === 0) this.writeGp0(value);
    else this.writeGp1(value);
  }

  /** PsxBus device signature: offset 0 = GPUREAD, offset 4 = GPUSTAT. */
  read32(offset) {
    if ((offset & 4) === 0) return this.readGpuread();
    return this.getStatus();
  }

  read16(offset) {
    return this.read32(offset) & 0xffff;
  }

  read8(offset) {
    return this.read32(offset) & 0xff;
  }

  write8() {
    this.noteUnsupported('8-bit GP0/GP1 port write');
  }

  write16() {
    this.noteUnsupported('16-bit GP0/GP1 port write');
  }

  // ---- GPUSTAT -------------------------------------------------------------

  getStatus() {
    let status = 0;
    status |= this.drawMode & 0x000007ff; // TBX/TBY/ABR/TPF/DTD/DFE
    if (this.maskSettings & 1) status |= GPU_STATUS.PBW;
    if (this.maskSettings & 2) status |= GPU_STATUS.PBC;
    // v2 GPU bit 13: 1 when interlace is off (reset GPUSTAT 14802000h), else
    // the toggled field model bit. Exact 262/263-line field timing is not modelled.
    if ((this.displayMode & 0x20) === 0 || this.interlaceField) status |= GPU_STATUS.ODE2;
    if (this.drawMode & 0x800) status |= GPU_STATUS.TBY2;
    if (this.displayMode & 0x40) status |= GPU_STATUS.HDS2;
    status |= ((this.displayMode & 0x3) << 17);
    if (this.displayMode & 0x04) status |= GPU_STATUS.VDS;
    if (this.displayMode & 0x08) status |= GPU_STATUS.NPB;
    if (this.displayMode & 0x10) status |= GPU_STATUS.LBS;
    if (this.displayMode & 0x20) status |= GPU_STATUS.IRS;
    if (this.displayDisabled) status |= GPU_STATUS.DMSK;
    if (this.irq) status |= GPU_STATUS.IRQ;
    const rffl = this.vramRead !== null;
    const idle = !this.pending && !this.cpuWrite && !this.vramRead;
    // WFEP: 0 while a multi-word command is still collecting parameters;
    // 1 while idle and while a CPU-to-VRAM upload waits for image data
    // (PSX-SPX: A0h waiting keeps bit 28 = 1, bit 26 = 0).
    const wfep = this.pending === null;
    switch (this.dmaDirection & 3) {
      case 1: // WFNF: write FIFO not full (immediate model: always ready)
        status |= GPU_STATUS.DREQ;
        break;
      case 2: // WFEP
        if (wfep) status |= GPU_STATUS.DREQ;
        break;
      case 3: // RFFL
        if (rffl) status |= GPU_STATUS.DREQ;
        break;
      default:
        break;
    }
    if (idle) status |= GPU_STATUS.IDLE;
    if (rffl) status |= GPU_STATUS.RFFL;
    if (wfep) status |= GPU_STATUS.WFEP;
    status |= ((this.dmaDirection & 3) << 29);
    // GPUSTAT.31 ODE (display row parity) is not modelled and stays 0.
    return status >>> 0;
  }

  /** Toggle the modelled interlace field bit (when GP1(08h).5 interlace is on). */
  toggleField() {
    this.interlaceField = !this.interlaceField;
    return this.interlaceField;
  }

  // ---- GP1 -----------------------------------------------------------------

  writeGp1(value) {
    const v = value >>> 0;
    const cmd = (v >>> 24) & 0xff;
    const param = v & 0xffffff;
    if (cmd === 0x00) {
      this.reset();
      if (typeof this.onDmaDirectionChange === 'function') this.onDmaDirectionChange(0);
      return;
    }
    if (cmd === 0x01) { // reset command buffer; ends uploads/readbacks
      this.pending = null;
      this.cpuWrite = null;
      this.vramRead = null;
      return;
    }
    if (cmd === 0x02) {
      this._setIrqFlag(false);
      return;
    }
    if (cmd === 0x03) {
      this.displayDisabled = (param & 1) !== 0;
      return;
    }
    if (cmd === 0x04) {
      const next = param & 3;
      this.dmaDirection = next;
      if (typeof this.onDmaDirectionChange === 'function') this.onDmaDirectionChange(next);
      return;
    }
    if (cmd === 0x05) {
      this.displayStartX = param & 0x3ff;
      this.displayStartY = (param >>> 10) & 0x1ff;
      return;
    }
    if (cmd === 0x06) {
      this.displayX1 = param & 0xfff;
      this.displayX2 = (param >>> 12) & 0xfff;
      return;
    }
    if (cmd === 0x07) {
      this.displayY1 = param & 0x3ff;
      this.displayY2 = (param >>> 10) & 0x3ff;
      return;
    }
    if (cmd === 0x08) {
      this.displayMode = param & 0xff;
      return;
    }
    if (cmd === 0x09 || cmd === 0x20) {
      this.noteUnsupported(`GP1(${cmd.toString(16).padStart(2, '0')}h) VRAM size switching`);
      return;
    }
    if ((cmd >= 0x10 && cmd <= 0x1f) || cmd === 0x50 || cmd === 0x90 || cmd === 0xd0) {
      this._latchGpuRegister(value & 0xf);
      return;
    }
    this.noteUnsupported(`GP1(${cmd.toString(16).padStart(2, '0')}h)`);
  }

  /** GP1(10h..1Fh): latch internal register for the next GPUREAD. */
  _latchGpuRegister(index) {
    const keep = this.gp0ReadLatch >>> 0;
    switch (index) {
      case 0x02:
        this.gp0ReadLatch = ((keep & 0xfff00000) | (this.textureWindow & 0xfffff)) >>> 0;
        break;
      case 0x03:
        this.gp0ReadLatch = ((keep & 0xfff00000)
          | ((this.drawAreaX1 & 0x3ff) | ((this.drawAreaY1 & 0x3ff) << 10))) >>> 0;
        break;
      case 0x04:
        this.gp0ReadLatch = ((keep & 0xfff00000)
          | ((this.drawAreaX2 & 0x3ff) | ((this.drawAreaY2 & 0x3ff) << 10))) >>> 0;
        break;
      case 0x05:
        this.gp0ReadLatch = ((keep & 0xc0000000)
          | ((this.drawOffsetX & 0x7ff) | ((this.drawOffsetY & 0x7ff) << 11))) >>> 0;
        break;
      case 0x07:
        this.gp0ReadLatch = GPU_VERSION;
        break;
      case 0x08:
        this.gp0ReadLatch = 0;
        break;
      default:
        // 00h, 01h, 06h, 09h..0Fh: old GP0.read value stays unchanged.
        break;
    }
  }

  readGpuread() {
    if (this.vramRead) {
      const read = this.vramRead;
      if (read.nextIndex >= read.words) {
        this.vramRead = null;
        return this.gp0ReadLatch >>> 0;
      }
      const wordIndex = read.nextIndex++;
      const lo = this._vramReadHalfword(read, wordIndex * 2);
      const hi = this._vramReadHalfword(read, wordIndex * 2 + 1);
      this.gp0ReadLatch = (lo | (hi << 16)) >>> 0;
      if (read.nextIndex >= read.words) this.vramRead = null;
      return this.gp0ReadLatch;
    }
    return this.gp0ReadLatch >>> 0;
  }

  _vramReadHalfword(read, pixelIndex) {
    if (pixelIndex < read.pixels) {
      const x = (read.x + (pixelIndex % read.width)) & 0x3ff;
      const y = (read.y + Math.floor(pixelIndex / read.width)) & 0x1ff;
      return this.readVram(x, y);
    }
    // Odd pixel count: the extra halfword follows the last pixel of the last
    // row at X+Xsiz (PSX-SPX VRAM-to-CPU blitting).
    const x = (read.x + read.width) & 0x3ff;
    const y = (read.y + read.height - 1) & 0x1ff;
    return this.readVram(x, y);
  }

  // ---- GP0 -----------------------------------------------------------------

  writeGp0(value) {
    const word = value >>> 0;
    if (this.cpuWrite) {
      this._cpuWriteWord(word);
      return;
    }
    if (this.pending) {
      this.pending.words.push(word);
      this._advancePending();
      return;
    }
    this._startGp0(word);
  }

  _startGp0(word) {
    const op = word >>> 29;
    const byte = (word >>> 24) & 0xff;
    // GP0(E1h..E6h) live in opcode group 7 (11x), not group 0.
    if (byte >= 0xe1 && byte <= 0xe6) {
      this._setEnvironment(byte, word & 0xffffff);
      return;
    }
    switch (op) {
      case 0: { // misc / transfer fill
        if (byte === 0x02) {
          this.pending = { type: 'fill', words: [word], needed: 3 };
          return;
        }
        if (byte === 0x1f) {
          this._setIrqFlag(true);
          this.commandsExecuted++;
          return;
        }
        if (byte === 0x01) { // clear texture cache (no cache modelled)
          this.commandsExecuted++;
          return;
        }
        if (byte === 0x03) { // unknown command: modelled as no-op
          this.noteUnsupported('GP0(03h) unknown command (modelled as NOP)');
          this.commandsExecuted++;
          return;
        }
        this.noOpCommands++;
        this.commandsExecuted++;
        return;
      }
      case 1: { // polygons
        const iip = (byte & 0x10) !== 0;
        const vtx = (byte & 0x08) !== 0;
        const tme = (byte & 0x04) !== 0;
        const abe = (byte & 0x02) !== 0;
        const tge = (byte & 0x01) !== 0;
        const vertices = vtx ? 4 : 3;
        const stride = 1 + (iip ? 1 : 0) + (tme ? 1 : 0);
        // Layout: [cmd+colour0] then per vertex [vertex][uv?], with an extra
        // colour word before vertices 2..N when Gouraud (iip) is set.
        this.pending = {
          type: 'poly',
          words: [word],
          needed: 1 + vertices * stride - (iip ? 1 : 0),
          config: { iip, vtx, tme, abe, tge },
        };
        return;
      }
      case 2: { // lines
        const iip = (byte & 0x10) !== 0;
        const pll = (byte & 0x08) !== 0;
        const abe = (byte & 0x02) !== 0;
        const config = { iip, pll, abe };
        if (pll) {
          this.pending = { type: 'polyline', words: [word], needed: Infinity, config };
        } else {
          // Flat line: [v1][v2] (3 words total); Gouraud line:
          // [v1][colour2][v2] (4 words total). Polyline uses 1 or 2 words per vertex.
          this.pending = {
            type: 'line',
            words: [word],
            needed: iip ? 4 : 3,
            config,
          };
        }
        return;
      }
      case 3: { // rectangles / sprites
        const siz = (byte >> 3) & 3;
        const tme = (byte & 0x04) !== 0;
        const abe = (byte & 0x02) !== 0;
        const tge = (byte & 0x01) !== 0;
        this.pending = {
          type: 'rect',
          words: [word],
          needed: 1 + 1 + (tme ? 1 : 0) + (siz === 0 ? 1 : 0),
          config: { siz, tme, abe, tge },
        };
        return;
      }
      case 4: { // VRAM-to-VRAM copy
        this.pending = { type: 'copy', words: [word], needed: 4 };
        return;
      }
      case 5: { // CPU-to-VRAM upload (header, then image data)
        this.pending = { type: 'upload', words: [word], needed: 3 };
        return;
      }
      case 6: { // VRAM-to-CPU readback (header, then GPUREAD data)
        this.pending = { type: 'read', words: [word], needed: 3 };
        return;
      }
      default: { // 7: E0h..FFh environment/misc handled above
        if (byte >= 0xe7 || byte === 0xe0) {
          this.noOpCommands++;
          this.commandsExecuted++;
        } else {
          this.noteUnsupported(`GP0(${byte.toString(16).padStart(2, '0')}h)`);
        }
      }
    }
  }

  _advancePending() {
    const pending = this.pending;
    if (!pending) return;
    if (pending.type === 'polyline') {
      const stride = pending.config.iip ? 2 : 1;
      const dataIndex = pending.words.length - 2; // index of the just-added word in the vertex stream
      if (dataIndex % stride === 0) {
        const word = pending.words[pending.words.length - 1];
        if ((word & 0xf000f000) === 0x50005000) {
          pending.words.pop();
          this.pending = null;
          this._executePolyline(pending.config, pending.words);
          this.commandsExecuted++;
          return;
        }
      }
      if (pending.words.length > 1 + stride * 65536 + 1) {
        this.noteUnsupported('GP0 polyline without termination code');
        this.pending = null;
      }
      return;
    }
    if (pending.words.length < pending.needed) return;
    this.pending = null;
    const words = pending.words;
    switch (pending.type) {
      case 'fill':
        this._executeFill(words);
        break;
      case 'poly':
        this._executePolygon(pending.config, words);
        break;
      case 'line':
        this._executeLine(pending.config, words);
        break;
      case 'rect':
        this._executeRect(pending.config, words);
        break;
      case 'copy':
        this._executeCopy(words);
        break;
      case 'upload':
        this._beginUpload(words);
        return; // no command counted yet; data words complete it
      case 'read':
        this._beginReadback(words);
        return;
      default:
        break;
    }
    this.commandsExecuted++;
  }

  // ---- GP0(E1h..E6h) -------------------------------------------------------

  _setEnvironment(command, param) {
    switch (command) {
      case 0xe1:
        this.drawMode = param & 0x00ffffff;
        break;
      case 0xe2:
        this.textureWindow = param & 0x000fffff;
        break;
      case 0xe3:
        this.drawAreaX1 = param & 0x3ff;
        this.drawAreaY1 = (param >>> 10) & 0x1ff;
        break;
      case 0xe4:
        this.drawAreaX2 = param & 0x3ff;
        this.drawAreaY2 = (param >>> 10) & 0x1ff;
        break;
      case 0xe5:
        this.drawOffsetX = signExtend11(param & 0x7ff);
        this.drawOffsetY = signExtend11((param >>> 11) & 0x7ff);
        break;
      case 0xe6:
        this.maskSettings = param & 0x3;
        break;
      default:
        break;
    }
    this.commandsExecuted++;
  }

  _vertexWithOffset(word) {
    const v = decodeVertex(word);
    // Sum wraps to signed 11-bit (PSX-SPX drawing offset note; psx.wiki wrap test).
    return {
      x: signExtend11((v.x + this.drawOffsetX) & 0x7ff),
      y: signExtend11((v.y + this.drawOffsetY) & 0x7ff),
    };
  }

  _maskConfig() {
    return {
      pbw: (this.maskSettings & 1) !== 0,
      pbc: (this.maskSettings & 2) !== 0,
    };
  }

  // ---- fill / copy / blit --------------------------------------------------

  _executeFill(words) {
    const color = words[0] & 0xffffff;
    const pos = words[1];
    const size = words[2];
    const params = decodeFillParams(pos & 0xffff, (pos >>> 16) & 0xffff, size & 0xffff, (size >>> 16) & 0xffff);
    if (params.width === 0 || params.height === 0) return;
    // Fill drops the low 3 bits of each 8-bit colour, sets mask bit 15 to 0,
    // ignores dither and ignores the GP0(E6h) mask settings (PSX-SPX filling).
    const r = color & 0xff;
    const g = (color >>> 8) & 0xff;
    const b = (color >>> 16) & 0xff;
    const fillValue = rgb888ToRgb555(r, g, b); // bit 15 is 0
    for (let dy = 0; dy < params.height; dy++) {
      const y = (params.y + dy) & 0x1ff;
      const row = y << 10;
      for (let dx = 0; dx < params.width; dx++) {
        const x = (params.x + dx) & 0x3ff;
        this.vram[row | x] = fillValue;
      }
    }
    this._bumpVram();
  }

  _executeCopy(words) {
    const src = decodeCopyParams(words[1] & 0xffff, (words[1] >>> 16) & 0xffff, words[3] & 0xffff, (words[3] >>> 16) & 0xffff);
    const dst = decodeCopyParams(words[2] & 0xffff, (words[2] >>> 16) & 0xffff, words[3] & 0xffff, (words[3] >>> 16) & 0xffff);
    const pbw = (this.maskSettings & 1) !== 0;
    const pbc = (this.maskSettings & 2) !== 0;
    // Rows top to bottom, each row left to right in 128-pixel pieces that are
    // read before written (PSX-SPX copy overlap behaviour).
    for (let ry = 0; ry < src.height; ry++) {
      const sy = (src.y + ry) & 0x1ff;
      const dy = (dst.y + ry) & 0x1ff;
      for (let startX = 0; startX < src.width; startX += 128) {
        const run = Math.min(128, src.width - startX);
        const buffer = new Uint16Array(run);
        for (let i = 0; i < run; i++) {
          buffer[i] = this.readVram((src.x + startX + i) & 0x3ff, sy);
        }
        for (let i = 0; i < run; i++) {
          const dx = (dst.x + startX + i) & 0x3ff;
          const index = this.vramIndex(dx, dy);
          if (pbc && (this.vram[index] & 0x8000) !== 0) continue;
          let value = buffer[i];
          if (pbw) value |= 0x8000;
          this.vram[index] = value & 0xffff;
        }
      }
    }
    this._bumpVram();
  }

  _beginUpload(words) {
    const dst = decodeCopyParams(words[1] & 0xffff, (words[1] >>> 16) & 0xffff, words[2] & 0xffff, (words[2] >>> 16) & 0xffff);
    const pixels = dst.width * dst.height;
    this.cpuWrite = {
      x: dst.x,
      y: dst.y,
      width: dst.width,
      height: dst.height,
      pixels,
      words: Math.ceil(pixels / 2),
      halfwordIndex: 0,
    };
  }

  _cpuWriteWord(word) {
    const cw = this.cpuWrite;
    if (cw.halfwordIndex < cw.pixels) {
      this._uploadHalfword(cw.halfwordIndex, word & 0xffff);
      cw.halfwordIndex++;
    }
    if (cw.halfwordIndex < cw.pixels) {
      this._uploadHalfword(cw.halfwordIndex, (word >>> 16) & 0xffff);
      cw.halfwordIndex++;
    }
    if (cw.halfwordIndex >= cw.pixels) {
      this.cpuWrite = null;
      this.commandsExecuted++;
    }
  }

  _uploadHalfword(pixelIndex, value) {
    const cw = this.cpuWrite;
    const x = (cw.x + (pixelIndex % cw.width)) & 0x3ff;
    const y = (cw.y + Math.floor(pixelIndex / cw.width)) & 0x1ff;
    const index = this.vramIndex(x, y);
    const pbw = (this.maskSettings & 1) !== 0;
    const pbc = (this.maskSettings & 2) !== 0;
    if (pbc && (this.vram[index] & 0x8000) !== 0) return;
    let out = value & 0xffff;
    if (pbw) out |= 0x8000;
    this.vram[index] = out;
    this._bumpVram();
  }

  _beginReadback(words) {
    const src = decodeCopyParams(words[1] & 0xffff, (words[1] >>> 16) & 0xffff, words[2] & 0xffff, (words[2] >>> 16) & 0xffff);
    const pixels = src.width * src.height;
    this.vramRead = {
      x: src.x,
      y: src.y,
      width: src.width,
      height: src.height,
      pixels,
      words: Math.ceil(pixels / 2),
      nextIndex: 0,
    };
  }

  // ---- texture sampling ----------------------------------------------------

  /**
   * Sample a texel at 8-bit u/v. Returns null for fully-transparent texels,
   * otherwise { color: 15-bit RGB (bits 0-14), stp: bit 15 }.
   * Sources: PSX-SPX VRAM texture bitmaps, CLUT, texture window, GP0(E1h)
   * pages (4-bit row = 64 halfwords, 8-bit = 128, 15-bit = 256).
   */
  sampleTexture(tpage, clut, u, v, textureWindow) {
    const [wu, wv] = applyTextureWindow(u & 0xff, v & 0xff, textureWindow);
    const tbx = (tpage & 0x0f) * 64;
    const tby = (tpage & 0x10) ? 256 : 0;
    const tpf = (tpage >>> 7) & 3;
    const clutX = (clut & 0x3f) * 16;
    const clutY = (clut >>> 6) & 0x1ff;
    if (tpf === 0) { // 4-bit CLUT texture
      const halfword = this.readVram(tbx + (wu >> 2), tby + wv);
      const index = (halfword >>> ((wu & 3) * 4)) & 0x0f;
      const entry = this.readVram(clutX + index, clutY);
      if (entry === 0) return null;
      return { color: entry & 0x7fff, stp: (entry & 0x8000) !== 0 };
    }
    if (tpf === 1) { // 8-bit CLUT texture
      const halfword = this.readVram(tbx + (wu >> 1), tby + wv);
      const index = (halfword >>> ((wu & 1) * 8)) & 0xff;
      const entry = this.readVram(clutX + index, clutY);
      if (entry === 0) return null;
      return { color: entry & 0x7fff, stp: (entry & 0x8000) !== 0 };
    }
    // 15-bit direct texture (TPF 2 and reserved 3 behave like 15-bit, PSX-SPX).
    const entry = this.readVram(tbx + wu, tby + wv);
    if (entry === 0) return null;
    return { color: entry & 0x7fff, stp: (entry & 0x8000) !== 0 };
  }

  /**
   * Modulated texture channel: (texel5 * vertexColour8) / 128, saturated to
   * 5 bits. PSX-SPX modulation formula; psx.wiki hardware test checks
   * min(31, t*c/128) with dither off. Dithering is applied on the 8-bit
   * intermediate (texel expanded by bit replication * colour / 128), which is
   * the documented v2 pipeline ("dither affects only polygons that use
   * gouraud shading or modulation").
   */
  _modulateRgb(texelColor, vr, vg, vb, dither, x, y) {
    const t = unpackRgb555(texelColor);
    const channels = [
      [t.r, vr],
      [t.g, vg],
      [t.b, vb],
    ];
    const out = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      const [t5, c8] = channels[i];
      if (dither) {
        const c = clamp8(Math.floor((expand5(t5) * c8) / 128));
        out[i] = ditherChannel(c, x, y);
      } else {
        // Exact formula checked by psx.wiki GPU modulation test with dither off:
        // min(31, t*c/128) with a 5-bit texel t and an 8-bit vertex colour c.
        out[i] = Math.min(31, Math.floor((t5 * c8) / 128));
      }
    }
    return out[0] | (out[1] << 5) | (out[2] << 10);
  }

  // ---- polygons ------------------------------------------------------------

  _executePolygon(config, words) {
    const vertices = [];
    let idx = 1;
    const flatColor = words[0] & 0xffffff;
    let clut = 0;
    let tpageAttr = 0;
    const count = config.vtx ? 4 : 3;
    // Word order (PSX-SPX): [cmd+colour0][v0][(uv0)][colour1][v1][(uv1)]...
    // Only vertices after the first have a separate colour word.
    for (let i = 0; i < count; i++) {
      let color = flatColor;
      if (config.iip && i > 0) color = words[idx++] & 0xffffff;
      const vertex = this._vertexWithOffset(words[idx++]);
      let u = 0;
      let v = 0;
      if (config.tme) {
        const uv = words[idx++];
        u = uv & 0xff;
        v = (uv >>> 8) & 0xff;
        if (i === 0) clut = (uv >>> 16) & 0xffff;
        else if (i === 1) tpageAttr = (uv >>> 16) & 0xffff;
      }
      vertices.push({ ...vertex, color, u, v });
    }
    // Textured polygons take TBX/TBY/ABR/TPF/TBY2 from the tpage attribute of
    // vertex 2 (bits 0-8 and 11); DTD/DFE stay from GP0(E1h).
    const effectiveMode = config.tme
      ? ((this.drawMode & 0x600) | (tpageAttr & 0x09ff))
      : (this.drawMode & 0x7ff);
    const context = {
      ...config,
      clut,
      effectiveMode,
      dtd: (this.drawMode & 0x200) !== 0,
      abr: (effectiveMode >>> 5) & 3,
      ...this._maskConfig(),
    };
    // Quads are two triangles: vertices 1,2,3 then 2,3,4, staged in that order.
    // counters: polygonsDrawn counts GP0 polygon commands that wrote >=1 pixel;
    // trianglesDrawn counts triangles (quad = 2) that wrote >=1 pixel.
    const startPixels = this.counters.pixelsDrawn;
    let pixelsBefore = startPixels;
    this._drawTriangle(vertices[0], vertices[1], vertices[2], context);
    if (this.counters.pixelsDrawn > pixelsBefore) this.counters.trianglesDrawn += 1;
    if (config.vtx) {
      pixelsBefore = this.counters.pixelsDrawn;
      this._drawTriangle(vertices[1], vertices[2], vertices[3], context);
      if (this.counters.pixelsDrawn > pixelsBefore) this.counters.trianglesDrawn += 1;
    }
    if (this.counters.pixelsDrawn > startPixels) this.counters.polygonsDrawn += 1;
  }

  _drawTriangle(a, b, c, context) {
    if (!triangleEdgesFit(a, b, c)) return;
    let v0 = a;
    let v1 = b;
    let v2 = c;
    let area = edgeFunction(v0, v1, v2.x, v2.y);
    if (area === 0) return;
    // clippedPrimitives: triangle bbox extends beyond draw area / VRAM bounds
    // (fully outside counts too; oversized edges and degenerate triangles do not).
    const clipX1 = Math.max(this.drawAreaX1, 0);
    const clipX2 = Math.min(this.drawAreaX2, 1023);
    const clipY1 = Math.max(this.drawAreaY1, 0);
    const clipY2 = Math.min(this.drawAreaY2, 511);
    if (Math.min(v0.x, v1.x, v2.x) < clipX1 || Math.max(v0.x, v1.x, v2.x) > clipX2
      || Math.min(v0.y, v1.y, v2.y) < clipY1 || Math.max(v0.y, v1.y, v2.y) > clipY2) {
      this.counters.clippedPrimitives += 1;
    }
    if (area < 0) {
      v1 = c;
      v2 = b;
      area = -area;
    }
    const minX = Math.max(this.drawAreaX1, Math.min(v0.x, v1.x, v2.x), 0);
    const maxX = Math.min(this.drawAreaX2, Math.max(v0.x, v1.x, v2.x), 1023);
    const minY = Math.max(this.drawAreaY1, Math.min(v0.y, v1.y, v2.y), 0);
    const maxY = Math.min(this.drawAreaY2, Math.max(v0.y, v1.y, v2.y), 511);
    if (minX > maxX || minY > maxY) return;
    const tl0 = isTopLeftEdge(v1, v2);
    const tl1 = isTopLeftEdge(v2, v0);
    const tl2 = isTopLeftEdge(v0, v1);
    const col = [v0, v1, v2].map((vtx) => ({
      r: vtx.color & 0xff,
      g: (vtx.color >>> 8) & 0xff,
      b: (vtx.color >>> 16) & 0xff,
      u: vtx.u,
      v: vtx.v,
    }));
    const dither = context.dtd && (context.iip || (context.tme && !context.tge));
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const e0 = edgeFunction(v1, v2, x, y); // weight of v0
        const e1 = edgeFunction(v2, v0, x, y); // weight of v1
        const e2 = edgeFunction(v0, v1, x, y); // weight of v2
        if (e0 < 0 || e1 < 0 || e2 < 0) continue;
        if (e0 === 0 && !tl0) continue;
        if (e1 === 0 && !tl1) continue;
        if (e2 === 0 && !tl2) continue;
        let r;
        let g;
        let bl;
        if (context.iip) {
          r = Math.floor((e0 * col[0].r + e1 * col[1].r + e2 * col[2].r) / area);
          g = Math.floor((e0 * col[0].g + e1 * col[1].g + e2 * col[2].g) / area);
          bl = Math.floor((e0 * col[0].b + e1 * col[1].b + e2 * col[2].b) / area);
        } else {
          r = col[0].r;
          g = col[0].g;
          bl = col[0].b;
        }
        let texture = null;
        if (context.tme) {
          const u = Math.floor((e0 * col[0].u + e1 * col[1].u + e2 * col[2].u) / area) & 0xff;
          const v = Math.floor((e0 * col[0].v + e1 * col[1].v + e2 * col[2].v) / area) & 0xff;
          texture = this.sampleTexture(context.effectiveMode, context.clut, u, v, this.textureWindow);
          if (!texture) continue; // 0000h texel is fully transparent
        }
        let front555;
        if (context.tme) {
          if (context.tge) {
            front555 = texture.color;
          } else {
            front555 = this._modulateRgb(texture.color, r, g, bl, dither, x, y);
          }
        } else if (dither) {
          front555 = ditherChannel(r, x, y) | (ditherChannel(g, x, y) << 5) | (ditherChannel(bl, x, y) << 10);
        } else {
          front555 = rgb888ToRgb555(r, g, bl);
        }
        const semi = context.abe && (!context.tme || texture.stp);
        if (semi) {
          const back = this.readVram(x, y) & 0x7fff;
          front555 = blendRgb555(front555, back, context.abr);
        }
        this.plotPixel(x, y, front555, context.tme ? texture.stp : false, context);
      }
    }
  }

  // ---- lines ---------------------------------------------------------------

  _executeLine(config, words) {
    const color0 = words[0] & 0xffffff;
    const iip = config.iip;
    const v0 = this._vertexWithOffset(words[1]);
    let color1 = color0;
    let v1;
    if (iip) {
      color1 = words[2] & 0xffffff;
      v1 = this._vertexWithOffset(words[3]);
    } else {
      v1 = this._vertexWithOffset(words[2]);
    }
    const context = {
      ...config,
      ...this._maskConfig(),
      dtt: (this.drawMode & 0x200) !== 0,
      abr: (this.drawMode >>> 5) & 3,
    };
    this._drawLine(v0, color0, v1, color1, context);
  }

  _executePolyline(config, words) {
    const iip = config.iip;
    const stride = iip ? 2 : 1;
    const flatColor = words[0] & 0xffffff;
    const vertices = [];
    let idx = 1;
    // First vertex uses the colour from the command word; each further vertex
    // is preceded by its own colour word in Gouraud mode: [v0][c1][v1][c2][v2].
    if (idx < words.length) {
      vertices.push({ ...this._vertexWithOffset(words[idx++]), color: flatColor });
    }
    while (idx + stride <= words.length) {
      let color = flatColor;
      if (iip) color = words[idx++] & 0xffffff;
      const vertex = this._vertexWithOffset(words[idx++]);
      vertices.push({ ...vertex, color });
    }
    if (vertices.length < 2) return;
    const context = {
      ...config,
      ...this._maskConfig(),
      dtt: (this.drawMode & 0x200) !== 0,
      abr: (this.drawMode >>> 5) & 3,
    };
    for (let i = 0; i + 1 < vertices.length; i++) {
      this._drawLine(vertices[i], vertices[i].color, vertices[i + 1], vertices[i + 1].color, context);
    }
  }

  _drawLine(a, colorA, b, colorB, context) {
    let p0 = { x: a.x, y: a.y };
    let p1 = { x: b.x, y: b.y };
    let c0 = colorA;
    let c1 = colorB;
    const dx = Math.abs(p1.x - p0.x);
    const dy = Math.abs(p1.y - p0.y);
    if (dx >= 1024 || dy >= 512) return;
    // clippedPrimitives: line segment bbox extends beyond draw area / VRAM.
    const clipX1 = Math.max(this.drawAreaX1, 0);
    const clipX2 = Math.min(this.drawAreaX2, 1023);
    const clipY1 = Math.max(this.drawAreaY1, 0);
    const clipY2 = Math.min(this.drawAreaY2, 511);
    if (Math.min(p0.x, p1.x) < clipX1 || Math.max(p0.x, p1.x) > clipX2
      || Math.min(p0.y, p1.y) < clipY1 || Math.max(p0.y, p1.y) > clipY2) {
      this.counters.clippedPrimitives += 1;
    }
    // Normalise endpoint order (x, then y) so the Bresenham tie-breaks draw the
    // same pixel set in either direction (psx.wiki line test), swapping the
    // per-endpoint Gouraud colours with their vertices.
    if (p0.x > p1.x || (p0.x === p1.x && p0.y > p1.y)) {
      const tmpP = p0;
      p0 = p1;
      p1 = tmpP;
      const tmpC = c0;
      c0 = c1;
      c1 = tmpC;
    }
    const steps = Math.max(dx, dy);
    const r0 = c0 & 0xff;
    const g0 = (c0 >>> 8) & 0xff;
    const b0 = (c0 >>> 16) & 0xff;
    const r1 = c1 & 0xff;
    const g1 = (c1 >>> 8) & 0xff;
    const b1 = (c1 >>> 16) & 0xff;
    const sx = p0.x < p1.x ? 1 : -1;
    const sy = p0.y < p1.y ? 1 : -1;
    let err = dx - dy;
    let x = p0.x;
    let y = p0.y;
    for (let step = 0; ; step++) {
      if (x >= this.drawAreaX1 && x <= this.drawAreaX2 && y >= this.drawAreaY1 && y <= this.drawAreaY2
        && x >= 0 && x <= 1023 && y >= 0 && y <= 511) {
        let r = r0;
        let g = g0;
        let bl = b0;
        if (context.iip && steps > 0) {
          // Linear interpolation along major-axis steps; exact hardware
          // fixed-point stepping is not modelled (see file header).
          r = Math.floor(r0 + ((r1 - r0) * step) / steps);
          g = Math.floor(g0 + ((g1 - g0) * step) / steps);
          bl = Math.floor(b0 + ((b1 - b0) * step) / steps);
        }
        const front = context.dtt
          ? ditherChannel(r, x, y) | (ditherChannel(g, x, y) << 5) | (ditherChannel(bl, x, y) << 10)
          : rgb888ToRgb555(r, g, bl);
        const index = this.vramIndex(x, y);
        const old = this.vram[index];
        if (!context.pbc || (old & 0x8000) === 0) {
          let out = front;
          if (context.abe) out = blendRgb555(out, old & 0x7fff, context.abr);
          if (context.pbw) out = (out & 0x7fff) | 0x8000;
          else out &= 0x7fff;
          this.vram[index] = out & 0xffff;
          this.counters.pixelsDrawn += 1;
        }
      }
      if (x === p1.x && y === p1.y) break;
      const e2 = err * 2;
      if (e2 > -dy) {
        err -= dy;
        x += sx;
      }
      if (e2 < dx) {
        err += dx;
        y += sy;
      }
    }
    this._bumpVram();
  }

  // ---- rectangles / sprites ------------------------------------------------

  _executeRect(config, words) {
    const color = words[0] & 0xffffff;
    const vertex = this._vertexWithOffset(words[1]);
    let idx = 2;
    let u = 0;
    let v = 0;
    let clut = 0;
    if (config.tme) {
      const uv = words[idx++];
      u = uv & 0xff;
      v = (uv >>> 8) & 0xff;
      clut = (uv >>> 16) & 0xffff;
    }
    let width = 1;
    let height = 1;
    if (config.siz === 0) {
      const size = words[idx++];
      width = size & 0x3ff;
      height = (size >>> 16) & 0x1ff;
      if (width === 0 || height === 0) return;
    } else if (config.siz === 2) {
      width = 8;
      height = 8;
    } else if (config.siz === 3) {
      width = 16;
      height = 16;
    }
    // clippedPrimitives: rectangle bbox extends beyond draw area / VRAM.
    const clipX1 = Math.max(this.drawAreaX1, 0);
    const clipX2 = Math.min(this.drawAreaX2, 1023);
    const clipY1 = Math.max(this.drawAreaY1, 0);
    const clipY2 = Math.min(this.drawAreaY2, 511);
    if (vertex.x < clipX1 || vertex.x + width - 1 > clipX2
      || vertex.y < clipY1 || vertex.y + height - 1 > clipY2) {
      this.counters.clippedPrimitives += 1;
    }
    const r8 = color & 0xff;
    const g8 = (color >>> 8) & 0xff;
    const b8 = (color >>> 16) & 0xff;
    const flat555 = rgb888ToRgb555(r8, g8, b8);
    const tpage = this.drawMode & 0x0fff; // TBX/TBY/ABR/TPF (+ stored TBY2)
    const abr = (this.drawMode >>> 5) & 3;
    // GP0(E1h) bits 12 and 13 are the rectangle-only X/Y flips (PSX-SPX
    // "Rectangle X-flip / Y-flip"); they are not part of the texture page.
    const flipX = (this.drawMode & 0x1000) !== 0;
    const flipY = (this.drawMode & 0x2000) !== 0;
    const mask = this._maskConfig();
    for (let py = 0; py < height; py++) {
      const sy = vertex.y + py;
      if (sy < this.drawAreaY1 || sy > this.drawAreaY2 || sy < 0 || sy > 511) continue;
      for (let px = 0; px < width; px++) {
        const sx = vertex.x + px;
        if (sx < this.drawAreaX1 || sx > this.drawAreaX2 || sx < 0 || sx > 1023) continue;
        let front555 = flat555;
        let stp = false;
        if (config.tme) {
          // Rectangles always use the GP0(E1h) texture page; X/Y flip applies
          // only to rectangles (PSX-SPX texture origin and X/Y flip).
          const su = (u + (flipX ? -px : px)) & 0xff;
          const sv = (v + (flipY ? -py : py)) & 0xff;
          const texel = this.sampleTexture(tpage, clut, su, sv, this.textureWindow);
          if (!texel) continue;
          stp = texel.stp;
          if (config.tge) {
            front555 = texel.color; // raw texture, palette/texel colour as stored
          } else {
            // Rectangles are never dithered (PSX-SPX GPU MISC).
            front555 = this._modulateRgb(texel.color, r8, g8, b8, false, sx, sy);
          }
        }
        const index = this.vramIndex(sx, sy);
        const old = this.vram[index];
        if (mask.pbc && (old & 0x8000) !== 0) continue;
        const semi = config.abe && (!config.tme || stp);
        if (semi) front555 = blendRgb555(front555, old & 0x7fff, abr);
        let out = front555 & 0x7fff;
        if (mask.pbw || (config.tme && stp)) out |= 0x8000;
        this.vram[index] = out;
        this.counters.pixelsDrawn += 1;
      }
    }
    this._bumpVram();
  }

  // ---- save state ----------------------------------------------------------

  /** Versioned GPU block: full 1024x512x16 VRAM, registers, timing, parser and counters. */
  saveState(options = {}) {
    const vramCache = options && options.vramCache;
    const vram = vramCache && vramCache.version === this.vramVersion && typeof vramCache.text === 'string'
      ? vramCache.text
      : bytesToBase64(vramToBytes(this.vram));
    return {
      system: GPU_SAVE_STATE_SYSTEM,
      block: GPU_SAVE_STATE_BLOCK,
      version: GPU_SAVE_STATE_VERSION,
      state: {
        vram,
        drawMode: this.drawMode >>> 0,
        textureWindow: this.textureWindow >>> 0,
        drawAreaX1: this.drawAreaX1 >>> 0,
        drawAreaY1: this.drawAreaY1 >>> 0,
        drawAreaX2: this.drawAreaX2 >>> 0,
        drawAreaY2: this.drawAreaY2 >>> 0,
        drawOffsetX: this.drawOffsetX,
        drawOffsetY: this.drawOffsetY,
        maskSettings: this.maskSettings >>> 0,
        displayDisabled: this.displayDisabled,
        displayStartX: this.displayStartX >>> 0,
        displayStartY: this.displayStartY >>> 0,
        displayX1: this.displayX1 >>> 0,
        displayX2: this.displayX2 >>> 0,
        displayY1: this.displayY1 >>> 0,
        displayY2: this.displayY2 >>> 0,
        displayMode: this.displayMode >>> 0,
        dmaDirection: this.dmaDirection & 3,
        irq: this.irq,
        scanline: this.scanline,
        lineCycle: this.lineCycle,
        dotAccumulator: this.dotAccumulator,
        timingWidth: this.timingWidth,
        vblankCount: this.vblankCount,
        frameCount: this.frameCount,
        interlaceField: this.interlaceField,
        gp0ReadLatch: this.gp0ReadLatch >>> 0,
        pending: savePending(this.pending),
        cpuWrite: savePlainObject(this.cpuWrite),
        vramRead: savePlainObject(this.vramRead),
        commandsExecuted: this.commandsExecuted,
        noOpCommands: this.noOpCommands,
        unsupportedCommands: [...this.unsupportedCommands.entries()].map(([name, count]) => [name, count]),
        counters: { ...this.counters },
      },
    };
  }

  loadState(block) {
    if (!block || typeof block !== 'object') return false;
    const blockName = typeof block.block === 'string' ? block.block.toLowerCase() : '';
    if (blockName && blockName !== GPU_SAVE_STATE_BLOCK && blockName !== 'psx_gpu' && blockName !== 'gpu') {
      throw new RangeError(`Unsupported PSX save-state block '${block.block}' for GPU`);
    }
    const version = Number(block.version ?? 0);
    if (version > GPU_SAVE_STATE_VERSION) {
      throw new RangeError(`Unsupported GPU save-state version ${version} (max ${GPU_SAVE_STATE_VERSION})`);
    }
    const state = block.state && typeof block.state === 'object' ? block.state : block;
    if (!state || typeof state !== 'object') return false;

    this.reset();
    this.vram.fill(0);
    const rawVram = state.vram;
    if (typeof rawVram === 'string') {
      const bytes = new Uint8Array(GPU_VRAM_BYTES);
      base64ToBytes(normalizeBase64(rawVram), bytes);
      this.vram.set(bytesToVram(bytes));
    } else if (Array.isArray(rawVram) || rawVram instanceof Uint16Array) {
      for (let i = 0; i < GPU_VRAM_HALFWORDS && i < rawVram.length; i++) {
        this.vram[i] = toNumber(rawVram[i]) & 0xffff;
      }
    }
    this.drawMode = toNumber(state.drawMode) & 0xffffff;
    this.textureWindow = toNumber(state.textureWindow) & 0xfffff;
    this.drawAreaX1 = toNumber(state.drawAreaX1) & 0x3ff;
    this.drawAreaY1 = toNumber(state.drawAreaY1) & 0x1ff;
    this.drawAreaX2 = toNumber(state.drawAreaX2) & 0x3ff;
    this.drawAreaY2 = toNumber(state.drawAreaY2) & 0x1ff;
    this.drawOffsetX = signExtend11(toNumber(state.drawOffsetX) & 0x7ff);
    this.drawOffsetY = signExtend11(toNumber(state.drawOffsetY) & 0x7ff);
    this.maskSettings = toNumber(state.maskSettings) & 3;
    this.displayDisabled = state.displayDisabled === undefined ? true : !!state.displayDisabled;
    this.displayStartX = toNumber(state.displayStartX) & 0x3ff;
    this.displayStartY = toNumber(state.displayStartY) & 0x1ff;
    this.displayX1 = toNumber(state.displayX1, 0x200) & 0xfff;
    this.displayX2 = toNumber(state.displayX2, 0x200 + 256 * 10) & 0xfff;
    this.displayY1 = toNumber(state.displayY1, 0x010) & 0x3ff;
    this.displayY2 = toNumber(state.displayY2, 0x010 + 240) & 0x3ff;
    this.displayMode = toNumber(state.displayMode) & 0xff;
    this.dmaDirection = toNumber(state.dmaDirection) & 3;
    this.irq = !!state.irq;
    // Round 47 timing fields are optional in v1 GPU blocks (older v4 saves).
    const scanline = Math.trunc(toNumber(state.scanline, 0));
    this.scanline = Math.max(0, Math.min(GPU_SCANLINES_NTSC - 1, scanline));
    const lineCycle = Math.trunc(toNumber(state.lineCycle, 0));
    this.lineCycle = Math.max(0, Math.min(GPU_SCANLINE_CPU_CYCLES - 1, lineCycle));
    this.dotAccumulator = Math.max(0, toNumber(state.dotAccumulator, 0));
    const timingWidth = Number(state.timingWidth);
    this.timingWidth = DOT_CLOCK_DIVIDER_BY_WIDTH[timingWidth] ? timingWidth : this._horizontalWidth();
    this.vblankCount = Math.max(0, Math.trunc(toNumber(state.vblankCount, 0)));
    this.frameCount = Math.max(0, Math.trunc(toNumber(state.frameCount, 0)));
    this.interlaceField = state.interlaceField === undefined ? true : !!state.interlaceField;
    this.gp0ReadLatch = toNumber(state.gp0ReadLatch) >>> 0;
    this.pending = restorePending(state.pending);
    this.cpuWrite = restorePlainObject(state.cpuWrite);
    this.vramRead = restorePlainObject(state.vramRead);
    this.commandsExecuted = Math.max(0, Math.trunc(toNumber(state.commandsExecuted)));
    this.noOpCommands = Math.max(0, Math.trunc(toNumber(state.noOpCommands)));
    this.unsupportedCommands.clear();
    if (Array.isArray(state.unsupportedCommands)) {
      for (const entry of state.unsupportedCommands) {
        if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
        const count = Math.max(0, Math.trunc(toNumber(entry[1])));
        if (count > 0) this.unsupportedCommands.set(entry[0], count);
      }
    }
    const counters = state.counters && typeof state.counters === 'object' ? state.counters : {};
    this.counters = {
      polygonsDrawn: Math.max(0, Math.trunc(toNumber(counters.polygonsDrawn))),
      trianglesDrawn: Math.max(0, Math.trunc(toNumber(counters.trianglesDrawn))),
      clippedPrimitives: Math.max(0, Math.trunc(toNumber(counters.clippedPrimitives))),
      pixelsDrawn: Math.max(0, Math.trunc(toNumber(counters.pixelsDrawn))),
    };
    this._bumpVram();
    if (this.irq && typeof this.onIrqLine === 'function') this.onIrqLine(true);
    return true;
  }

  // ---- display output ------------------------------------------------------

  /**
   * Build the 320x240 RGB888 framebuffer from VRAM. Fixed output model:
   * display start (GP1(05h)) is the source origin, horizontal resolution from
   * GP1(08h) selects how many source columns are stretched/decimated to 320
   * output columns, vertical is 240 lines. Display off (GP1(03h)) is black.
   */
  getFramebuffer() {
    const fb = this.framebuffer;
    if (this.displayDisabled) {
      fb.fill(0);
      return fb;
    }
    const widthRes = (this.displayMode & 0x40) ? 368 : [256, 320, 512, 640][this.displayMode & 3];
    for (let y = 0; y < GPU_FRAMEBUFFER_HEIGHT; y++) {
      const sy = (this.displayStartY + y) & 0x1ff;
      const rowBase = sy << 10;
      let out = y * GPU_FRAMEBUFFER_WIDTH * 3;
      for (let x = 0; x < GPU_FRAMEBUFFER_WIDTH; x++) {
        const sx = (this.displayStartX + Math.floor((x * widthRes) / GPU_FRAMEBUFFER_WIDTH)) & 0x3ff;
        const value = this.vram[rowBase | sx];
        fb[out++] = expand5(value & 31);
        fb[out++] = expand5((value >>> 5) & 31);
        fb[out++] = expand5((value >>> 10) & 31);
      }
    }
    return fb;
  }
}
