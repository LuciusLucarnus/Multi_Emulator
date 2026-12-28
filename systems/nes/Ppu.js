/**
 * PolyCore – NES 2C02 PPU (dot-accurate background/sprite pipeline).
 *
 * Timing:
 * - 341 dots per scanline, 262 scanlines per NTSC frame (89342 dots).
 * - Scanlines 0-239 are visible. NTSC/PAL set the vblank flag + NMI at
 *   scanline 241 dot 1; Dendy delays them to scanline 291 dot 1 (51 idle
 *   post-render lines, 20 vblank lines). The pre-render line is the last
 *   scanline of the frame (flags cleared at dot 1).
 * - Odd frames with rendering enabled are one dot shorter.
 *
 * Per-dot pipeline (visible lines and the pre-render line, when rendering
 * is enabled):
 * - Background fetches run on dots 1-256 and 321-336: nametable byte at
 *   dot ≡ 1 (mod 8), attribute at 3, pattern low at 5, pattern high at 7,
 *   coarse X increment at dot ≡ 0 (mod 8). Two 16-bit pattern shift
 *   registers and two attribute shift registers are shifted every fetch
 *   dot and reloaded at dots 9, 17, ..., 249, 329 and 337. One pixel is
 *   emitted per dot on dots 1-256 using fine X for the sub-tile offset.
 * - Sprite evaluation runs on visible scanlines during dots 65-256. Each
 *   primary-OAM byte read takes two dots: an in-range sprite needs four
 *   ticks (Y, tile, attribute, X; 8 dots) to fill one secondary-OAM slot,
 *   an out-of-range Y takes one tick (2 dots). Up to eight sprites for the
 *   next scanline are copied; the ninth in-range Y sets sprite overflow
 *   mid-line (nine consecutive in-range sprites: dot 129). Secondary OAM is
 *   cleared during dots 1-64.
 * - Sprite pattern fetches run on dots 257-320 for the next scanline
 *   (8 slots, 8 dots each); pattern reads also happen for empty slots so
 *   MMC3's A12 scanline counter sees the same edges as on hardware.
 * - The sprite-0 hit flag is set at the exact dot where an opaque sprite 0
 *   pixel overlaps an opaque background pixel (x < 255 and both layers
 *   enabled at that x position). Only the first evaluated unit (secondary
 *   OAM slot 0) can be sprite 0; a sprite 0 found in a later slot never
 *   hits. Vblank/NMI and flag clears happen at the hardware dot (scanline
 *   241 dot 1, pre-render dot 1).
 * - Sprite overflow flagging models the 2C02 diagonal OAM scan bug: after
 *   eight in-range sprites, the next sprite's Y is checked correctly, then a
 *   miss advances both the sprite index and the byte-within-sprite index.
 *   Once the flag is set, the evaluator consumes the next three OAM bytes
 *   (wrapping m into n) and realigns the internal OAM byte pointer to the Y
 *   lane of the next sprite before ending the scan for that line.
 * - Colour emphasis (PPUMASK bits 5-7 = red/green/blue on NTSC, swapped on
 *   PAL/Dendy) uses the measured 2C02 attenuation: each active emphasis bit
 *   darkens the two non-emphasized RGB channels by 16 % (factor 0.84) per
 *   bit, and columns $xE/$xF are unaffected. Greyscale masking ($30) is
 *   applied first and emphasis is applied independently of it. Both effects
 *   also apply to the backdrop/forced-blank output when rendering is off
 *   (including the $3F00-$3FFF VRAM-address backdrop override).
 * - Background fetches continue when only sprites are enabled (and vice
 *   versa); pixel output masks disabled layers.
 *
 * The `renderScanline(y)` method is a standalone helper that draws one
 * complete scanline immediately from the current v/t/x/OAM state. It is
 * kept for tests and debugging; normal emulation uses the dot pipeline.
 */
import { NTSC_TIMING } from './Timing.js';

/** Standard 2C02 RGB palette (64 colours). */
export const NES_PALETTE_RGB = new Uint8Array([
  0x66, 0x66, 0x66, 0x00, 0x2a, 0x88, 0x14, 0x12, 0xa7, 0x3b, 0x00, 0xa4,
  0x5c, 0x00, 0x7e, 0x6e, 0x00, 0x40, 0x6c, 0x06, 0x00, 0x56, 0x1d, 0x00,
  0x33, 0x35, 0x00, 0x0b, 0x48, 0x00, 0x00, 0x52, 0x00, 0x00, 0x4f, 0x08,
  0x00, 0x40, 0x4d, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0xad, 0xad, 0xad, 0x15, 0x5f, 0xd9, 0x42, 0x40, 0xff, 0x75, 0x27, 0xfe,
  0xa0, 0x1a, 0xcc, 0xb7, 0x1e, 0x7b, 0xb5, 0x31, 0x20, 0x99, 0x4e, 0x00,
  0x6b, 0x6d, 0x00, 0x38, 0x87, 0x00, 0x0c, 0x93, 0x00, 0x00, 0x8f, 0x32,
  0x00, 0x7c, 0x8d, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0xff, 0xfe, 0xff, 0x64, 0xb0, 0xff, 0x92, 0x90, 0xff, 0xc6, 0x76, 0xff,
  0xf3, 0x6a, 0xff, 0xfe, 0x6e, 0xcc, 0xfe, 0x81, 0x70, 0xea, 0x9e, 0x22,
  0xbc, 0xbe, 0x00, 0x88, 0xd8, 0x00, 0x5c, 0xe4, 0x30, 0x45, 0xe0, 0x82,
  0x48, 0xcd, 0xde, 0x4f, 0x4f, 0x4f, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0xff, 0xfe, 0xff, 0xc0, 0xdf, 0xff, 0xd3, 0xd2, 0xff, 0xe8, 0xc8, 0xff,
  0xfb, 0xc2, 0xff, 0xfe, 0xc4, 0xea, 0xfe, 0xcc, 0xc5, 0xf7, 0xd8, 0xa5,
  0xe4, 0xe5, 0x94, 0xcf, 0xef, 0x96, 0xbd, 0xf4, 0xab, 0xb3, 0xf3, 0xcc,
  0xb5, 0xeb, 0xf2, 0xb8, 0xb8, 0xb8, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);

export const SCREEN_WIDTH = 256;
export const SCREEN_HEIGHT = 240;

/** PPUMASK rendering-enable bits take effect after this many PPU dots. */
export const RENDER_TOGGLE_DELAY_DOTS = 4;
/** PPU open-bus latch decay window: ~600 ms of PPU dots at 5.369318 MHz. */
export const PPU_OPEN_BUS_DECAY_MS = 600;
export const PPU_OPEN_BUS_DECAY_DOTS = Math.round((PPU_OPEN_BUS_DECAY_MS / 1000) * 5369318);

/**
 * OAM DRAM decay: a row that is not refreshed for about 3000 CPU cycles
 * (~1.676 ms, matching Mesen's conservative hardware estimate) loses its
 * contents. NTSC refreshes all rows on every rendered scanline; vblank alone
 * (20 scanlines, ~6820 dots) is shorter than this window, so OAM survives a
 * normal vblank. With rendering off only the row selected by OAMADDR is
 * refreshed every dot. PAL (2C07) additionally forces a refresh during
 * scanlines 265-310, incrementing OAMADDR every 2 dots (dots 2,4,...,340).
 * The deterministic decay pattern is the byte's own address (attribute lane
 * bit 2-4 masked as on hardware), matching Mesen's decay value model.
 */
export const OAM_DECAY_MS = 1.676;
export const OAM_DECAY_DOTS = Math.round((OAM_DECAY_MS / 1000) * 5369318);
export const PAL_OAM_REFRESH_FIRST_SCANLINE = 265;
export const PAL_OAM_REFRESH_LAST_SCANLINE = 310;

/** Deterministic byte value left in a decayed OAM cell at `address`. */
export function oamDecayByte(address) {
  const addr = address & 0xff;
  return (addr & 0x03) === 0x02 ? addr & 0xe3 : addr;
}

const EMPTY_CONTEXT = Object.freeze({
  rendering: false,
  sprite: false,
  attribute: false,
  scanline: 0,
  tileColumn: 0,
  dot: 0,
});

// Precomputed RGB output for all 8 emphasis combinations and 64 palette
// values (including greyscale-masked values). Avoids temporary arrays in the
// per-pixel output path while keeping applyEmphasis() unchanged for callers.
export const EMPHASIS_ATTENUATION = 0.84;
const EMPHASIS_RGB = (() => {
  const table = new Uint8Array(8 * 64 * 3);
  for (let emphasis = 0; emphasis < 8; emphasis++) {
    for (let color = 0; color < 64; color++) {
      let r = NES_PALETTE_RGB[color * 3];
      let g = NES_PALETTE_RGB[color * 3 + 1];
      let b = NES_PALETTE_RGB[color * 3 + 2];
      if ((color & 0x0f) <= 0x0d && emphasis !== 0) {
        let rr = r;
        let gg = g;
        let bb = b;
        if (emphasis & 1) {
          gg *= EMPHASIS_ATTENUATION;
          bb *= EMPHASIS_ATTENUATION;
        }
        if (emphasis & 2) {
          rr *= EMPHASIS_ATTENUATION;
          bb *= EMPHASIS_ATTENUATION;
        }
        if (emphasis & 4) {
          rr *= EMPHASIS_ATTENUATION;
          gg *= EMPHASIS_ATTENUATION;
        }
        r = Math.trunc(rr);
        g = Math.trunc(gg);
        b = Math.trunc(bb);
      }
      const offset = (emphasis * 64 + color) * 3;
      table[offset] = r;
      table[offset + 1] = g;
      table[offset + 2] = b;
    }
  }
  return table;
})();

// Framebuffer save-state helpers. New states store the framebuffer as NES
// palette indices with run-length encoding (a 2-byte pair per run, base64),
// old states used plain base64 of the 245,760 RGBA bytes and still load.
// Minimal base64 helpers (no dependencies).
const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_ALPHABET.length; i++) table[B64_ALPHABET.charCodeAt(i)] = i;
  return table;
})();

function bytesToBase64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    out += B64_ALPHABET[b0 >> 2];
    out += B64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    out += has1 ? B64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)] : '=';
    out += has2 ? B64_ALPHABET[b2 & 0x3f] : '=';
  }
  return out;
}

function base64ToBytes(text) {
  const clean = text.replace(/\s+/g, '');
  if (clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) {
    throw new Error('Invalid PPU framebuffer in save state');
  }
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((clean.length / 4) * 3 - pad);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = B64_LOOKUP[clean.charCodeAt(i)];
    const c1 = B64_LOOKUP[clean.charCodeAt(i + 1)];
    const ch2 = clean[i + 2];
    const ch3 = clean[i + 3];
    const c2 = ch2 === '=' ? 0 : B64_LOOKUP[ch2.charCodeAt(0)];
    const c3 = ch3 === '=' ? 0 : B64_LOOKUP[ch3.charCodeAt(0)];
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) throw new Error('Invalid PPU framebuffer in save state');
    const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[p++] = (n >> 16) & 0xff;
    if (p < out.length) out[p++] = (n >> 8) & 0xff;
    if (p < out.length) out[p++] = n & 0xff;
  }
  return out;
}

const FRAMEBUFFER_PIXELS = SCREEN_WIDTH * SCREEN_HEIGHT;
const FRAMEBUFFER_RLE_FORMAT = 'nes-palette-rle-v1';
const INVALID_FRAMEBUFFER = 'Invalid PPU framebuffer in save state';

let paletteRgbLookup = null;

function paletteIndexForRgb(r, g, b) {
  if (!paletteRgbLookup) {
    paletteRgbLookup = new Map();
    for (let i = 0; i < 64; i++) {
      const key = (NES_PALETTE_RGB[i * 3] << 16) | (NES_PALETTE_RGB[i * 3 + 1] << 8) | NES_PALETTE_RGB[i * 3 + 2];
      if (!paletteRgbLookup.has(key)) paletteRgbLookup.set(key, i);
    }
  }
  return paletteRgbLookup.get((r << 16) | (g << 8) | b);
}

/** Encode the framebuffer compactly; falls back to the legacy base64 form for non-palette pixels. */
function encodeFramebuffer(framebuffer) {
  const pixels = framebuffer.length / 4;
  const indices = new Uint8Array(pixels);
  for (let i = 0; i < pixels; i++) {
    const o = i * 4;
    if (framebuffer[o + 3] !== 255) return bytesToBase64(framebuffer);
    const index = paletteIndexForRgb(framebuffer[o], framebuffer[o + 1], framebuffer[o + 2]);
    if (index === undefined) return bytesToBase64(framebuffer);
    indices[i] = index;
  }
  const rle = new Uint8Array(pixels * 2); // worst case: every pixel is its own run
  let out = 0;
  let i = 0;
  while (i < pixels) {
    const value = indices[i];
    let run = 1;
    while (i + run < pixels && indices[i + run] === value && run < 255) run++;
    rle[out++] = value;
    rle[out++] = run;
    i += run;
  }
  return { format: FRAMEBUFFER_RLE_FORMAT, data: bytesToBase64(rle.subarray(0, out)) };
}

/** Restore a compact RLE or legacy base64 framebuffer into `framebuffer`. */
function decodeFramebuffer(value, framebuffer) {
  if (typeof value === 'string') {
    let bytes;
    try {
      bytes = base64ToBytes(value);
    } catch {
      throw new Error(INVALID_FRAMEBUFFER);
    }
    if (bytes.length !== framebuffer.length) throw new Error(INVALID_FRAMEBUFFER);
    framebuffer.set(bytes);
    return;
  }
  if (value && typeof value === 'object' && value.format === FRAMEBUFFER_RLE_FORMAT && typeof value.data === 'string') {
    let bytes;
    try {
      bytes = base64ToBytes(value.data);
    } catch {
      throw new Error(INVALID_FRAMEBUFFER);
    }
    if (bytes.length === 0 || bytes.length % 2 !== 0) throw new Error(INVALID_FRAMEBUFFER);
    const pixels = framebuffer.length / 4;
    let out = 0;
    for (let i = 0; i < bytes.length; i += 2) {
      const index = bytes[i];
      const run = bytes[i + 1];
      if (index > 63 || run === 0 || out + run > pixels) throw new Error(INVALID_FRAMEBUFFER);
      for (let j = 0; j < run; j++) {
        const o = out++ * 4;
        framebuffer[o] = NES_PALETTE_RGB[index * 3];
        framebuffer[o + 1] = NES_PALETTE_RGB[index * 3 + 1];
        framebuffer[o + 2] = NES_PALETTE_RGB[index * 3 + 2];
        framebuffer[o + 3] = 255;
      }
    }
    if (out !== pixels) throw new Error(INVALID_FRAMEBUFFER);
    return;
  }
  throw new Error(INVALID_FRAMEBUFFER);
}

export class Ppu {
  /**
   * @param {{mapper?: object, mirroring?: string, timing?: object, headless?: boolean, renderPixels?: boolean}} [options]
   */
  constructor(options = {}) {
    this.mapper = options.mapper ?? null;
    this.mirroring = options.mirroring ?? 'horizontal';
    this.timing = options.timing ?? NTSC_TIMING;
    // Headless compatibility mode runs the full PPU pipeline (background and
    // sprite fetches, sprite evaluation/overflow, sprite-0 hit, mapper PPU
    // reads, open-bus decay and OAM decay) and only skips writing RGB pixels
    // to the framebuffer. Set renderPixels=true in headless mode to render the
    // framebuffer too (used for screenshots). Default false keeps normal
    // emulation unchanged.
    this.headless = options.headless === true;
    this.renderPixels = options.renderPixels === true;
    this.framebuffer = new Uint8Array(SCREEN_WIDTH * SCREEN_HEIGHT * 4);
    for (let i = 3; i < this.framebuffer.length; i += 4) this.framebuffer[i] = 255; // opaque black
    this._framebufferEncoded = null;
    this.vram = new Uint8Array(0x1000); // 4 KiB nametable RAM
    this.palette = new Uint8Array(32);
    this.oam = new Uint8Array(256);
    /** @type {(() => void) | null} called on the rising edge of the NMI line */
    this.onNmi = null;
    // Reusable fetch contexts (no per-fetch object allocations).
    this.bgContext = { rendering: true, sprite: false, attribute: false, scanline: 0, tileColumn: 0, dot: 0 };
    this.spriteContext = { rendering: true, sprite: true, attribute: false, scanline: 0, tileColumn: 0, dot: 0 };
    this.spritePatternContext = { rendering: true, sprite: true, attribute: false, scanline: 0, tileColumn: 0, dot: 0 };
    this.busReadContext = { rendering: false, sprite: false, attribute: false, scanline: 0, tileColumn: 0, dot: 0 };
    // Flat sprite storage: secondary OAM and the eight fetched line slots.
    this._secIndex = new Uint8Array(8);
    this._secY = new Uint8Array(8);
    this._secTile = new Uint8Array(8);
    this._secAttr = new Uint8Array(8);
    this._secX = new Uint8Array(8);
    this._secRow = new Uint8Array(8);
    this._secCount = 0;
    this._lineIndex = new Uint8Array(8);
    this._lineX = new Uint8Array(8);
    this._lineAttr = new Uint8Array(8);
    this._lineLow = new Uint8Array(8);
    this._lineHigh = new Uint8Array(8);
    this._lineLowAddr = new Uint16Array(8);
    this._lineHighAddr = new Uint16Array(8);
    this._lineHasSprite0 = false;
    this.evalByte = 0;
    this._oamDecayDirty = false;
    // Batched OAM decay: stepDots() accumulates non-refreshing dots and
    // applies them once per call instead of walking all 32 rows every dot.
    this._oamDecayBatch = false;
    this._oamDecayPending = 0;
    this._oamDecayPendingRow = 0;
    this._oamDecaySaturatedRow = -1;
    // Reusable buffers for the immediate renderScanline() helper.
    this._renderBgPixel = new Uint8Array(SCREEN_WIDTH);
    this._renderBgPal = new Uint8Array(SCREEN_WIDTH);
    this._renderPatternLow = new Uint8Array(33);
    this._renderPatternHigh = new Uint8Array(33);
    this._renderAttrPalette = new Uint8Array(33);
    this._renderSpriteIndex = new Uint8Array(8);
    this._renderSpriteAttr = new Uint8Array(8);
    this._renderSpriteX = new Uint8Array(8);
    this._renderSpriteLow = new Uint8Array(8);
    this._renderSpriteHigh = new Uint8Array(8);
    this.reset();
  }

  /** Legacy object-array view of secondary OAM (tests/debugging/save states). */
  get secondary() {
    const count = this._secCount;
    const out = new Array(count);
    for (let i = 0; i < count; i++) {
      out[i] = {
        index: this._secIndex[i],
        y: this._secY[i],
        tile: this._secTile[i],
        attr: this._secAttr[i],
        x: this._secX[i],
        row: this._secRow[i],
      };
    }
    return out;
  }

  set secondary(value) {
    const count = Array.isArray(value) ? Math.min(value.length, 8) : 0;
    for (let i = 0; i < count; i++) {
      const sprite = value[i] ?? {};
      this._secIndex[i] = (sprite.index ?? 0) & 0xff;
      this._secY[i] = (sprite.y ?? 0) & 0xff;
      this._secTile[i] = (sprite.tile ?? 0) & 0xff;
      this._secAttr[i] = (sprite.attr ?? 0) & 0xff;
      this._secX[i] = (sprite.x ?? 0) & 0xff;
      this._secRow[i] = (sprite.row ?? 0) & 0xff;
    }
    this._secCount = count;
  }

  /** Legacy object-array view of the eight current-line sprite slots. */
  get lineSprites() {
    const out = new Array(8);
    for (let i = 0; i < 8; i++) {
      out[i] = {
        index: this._lineIndex[i],
        x: this._lineX[i],
        attr: this._lineAttr[i],
        low: this._lineLow[i],
        high: this._lineHigh[i],
        lowAddr: this._lineLowAddr[i],
        highAddr: this._lineHighAddr[i],
      };
    }
    return out;
  }

  set lineSprites(value) {
    let hasSprite0 = false;
    for (let i = 0; i < 8; i++) {
      const slot = Array.isArray(value) ? value[i] : null;
      const index = slot ? (slot.index ?? 0) & 0xff : 0xff;
      this._lineIndex[i] = index;
      this._lineX[i] = slot ? (slot.x ?? 0) & 0xff : 0;
      this._lineAttr[i] = slot ? (slot.attr ?? 0) & 0xff : 0;
      this._lineLow[i] = slot ? (slot.low ?? 0) & 0xff : 0;
      this._lineHigh[i] = slot ? (slot.high ?? 0) & 0xff : 0;
      this._lineLowAddr[i] = slot ? (slot.lowAddr ?? 0) & 0x1fff : 0;
      this._lineHighAddr[i] = slot ? (slot.highAddr ?? 0) & 0x1fff : 0;
      if (i === 0 && index === 0) hasSprite0 = true;
    }
    this._lineHasSprite0 = hasSprite0;
  }

  reset() {
    this.ctrl = 0;
    this.mask = 0;
    // Effective rendering bits (PPUMASK bits 3/4) are delayed by 4 dots.
    this.renderBits = 0;
    this.pendingRenderBits = 0;
    this.renderToggleDelay = 0;
    this.status = 0;
    // First sprite-0 hit of the frame as (scanline, x/dot), or null when the
    // hit flag is clear. Both fields are cleared with the flag at pre-render
    // dot 1 and saved/restored with the PPU state.
    this.sprite0HitLine = null;
    this.sprite0HitDot = null;
    this.oamAddr = 0;
    // OAM DRAM decay timers per 8-byte row (PPU dots since last refresh).
    this.oamDecayTimers = new Uint32Array(32);
    this.v = 0; // current VRAM address (15 bits)
    this.t = 0; // temporary VRAM address (15 bits)
    this.x = 0; // fine X scroll (3 bits)
    this.w = 0; // write toggle for $2005/$2006
    this.readBuffer = 0;
    this._openBus = 0;
    this._openBusDecay = 0;
    this.nmiLine = false;
    // $2002 reads around the VBL set dot suppress the flag/NMI for that frame.
    this.vblankSuppressed = false;
    this.nmiSuppressed = false;
    this.vblEdgeConsumed = false;
    // VBL NMI callback is committed when dot 2 is processed, so a $2002 read
    // on dot 2 can still pull the line back before the CPU sees the edge.
    this.nmiCallbackPending = false;
    this.scanline = 0;
    this.dot = 0;
    this.frame = 0;
    this.oddFrame = false;
    // Monotonic PPU dot timeline for mapper arbitration timestamps.
    this.totalDots = 0;

    // Background fetch pipeline.
    this.bgShiftLow = 0;
    this.bgShiftHigh = 0;
    this.atShiftLow = 0;
    this.atShiftHigh = 0;
    this.fetchTileId = 0;
    this.fetchAttrPal = 0;
    this.fetchTileLow = 0;
    this.fetchTileHigh = 0;

    // Sprite evaluation (secondary OAM for the next scanline) and fetch.
    this._secCount = 0;
    this.lineSprites = null;
    this._oamDecayDirty = false;
    this._oamDecayBatch = false;
    this._oamDecayPending = 0;
    this._oamDecayPendingRow = 0;
    this._oamDecaySaturatedRow = -1;
    this.evalIndex = 0;
    this.evalSlots = 0;
    this.evalM = 0;
    this.evalByte = 0;
    this.evalDone = true;
    // Post-overflow realignment state: after the overflow flag is set the
    // 2C02 consumes three continuation OAM bytes and realigns m to 0 (the Y
    // lane). evalOamAddr tracks the internal address used by rendering-time
    // $2004 reads.
    this.evalOverflow = false;
    this.evalOverflowRemaining = 0;
    this.evalOamAddr = 0;
    // OAMADDR at the start of evaluation (tick 65) and the refresh-bug copy.
    this.evalStarted = false;
    this.evalStartAddr = 0;
    this.evalOffset = 0;
    this.evalFirstSlotZero = false;
    // Short-lived register-conflict state (PPU-internal bus conflicts and
    // early-write open-bus glitches).
    this.skipCoarseXIncrementDot = -1;
    this.skipFineYIncrement = false;
    this.earlyNametableOverride = null;
    this.earlyCoarseXOverride = null;
    this.fineXGlitch = null;
    // $2006 second-write early open-bus sliver: v low byte for one fetch dot.
    this.ppuAddrGlitch = null;
  }

  /**
   * PPUMASK value. Direct assignments (debugger/tests/loadState) apply the
   * rendering bits immediately; register writes through writeReg() use the
   * 4-dot hardware toggle delay instead.
   */
  get mask() {
    return this._mask;
  }

  set mask(value) {
    this._mask = value & 0xff;
    this.renderBits = this._mask & 0x18;
    this.pendingRenderBits = this.renderBits;
    this.renderToggleDelay = 0;
  }

  /** Current PPU I/O open-bus value (decays to 0 after ~600 ms). */
  get openBus() {
    return this._openBus;
  }

  /** PPU dots elapsed since the open-bus latch was last refreshed. */
  get openBusDecay() {
    return this._openBusDecay;
  }

  /** Any PPU register read/write loads the latch and refreshes its decay. */
  set openBus(value) {
    this._openBus = value & 0xff;
    this._openBusDecay = 0;
  }

  /** Load a value onto the PPU I/O bus and restart the decay window. */
  refreshOpenBus(value) {
    this.openBus = value & 0xff;
  }

  /** Advance PPU open-bus decay by PPU dots (called once per tick). */
  stepOpenBusDecay(dots = 1) {
    const amount = Number(dots);
    if (!(amount > 0)) return;
    if (this._openBus === 0) {
      this._openBusDecay = 0;
      return;
    }
    this._openBusDecay += amount;
    if (this._openBusDecay >= PPU_OPEN_BUS_DECAY_DOTS) {
      this._openBus = 0;
      this._openBusDecay = 0;
    }
  }

  /** Scanline where VBlank/NMI starts (241 NTSC/PAL, 291 Dendy). */
  vblankScanline() {
    return this.timing && Number.isInteger(this.timing.vblankScanline)
      ? this.timing.vblankScanline
      : 241;
  }

  /** True on visible/pre-render lines while effective rendering is active. */
  isRenderingLine() {
    if (!this.renderingEnabled()) return false;
    return this.scanline < 240 || this.scanline === this.timing.scanlinesPerFrame - 1;
  }

  /** PAL 2C07 timing (forced OAM refresh, no OAMADDR write row corruption). */
  isPalTiming() {
    return !!this.timing && this.timing.name === 'pal';
  }

  /** PAL 2C07 forced OAM refresh runs on scanlines 265-310. */
  isPalOamRefreshActive() {
    return (
      this.isPalTiming() &&
      this.scanline >= PAL_OAM_REFRESH_FIRST_SCANLINE &&
      this.scanline <= PAL_OAM_REFRESH_LAST_SCANLINE
    );
  }

  /** Reset the DRAM decay timer for one 8-byte OAM row. */
  refreshOamRow(row) {
    if (this._oamDecayPending !== 0) this.flushOamDecay();
    this.oamDecayTimers[row & 31] = 0;
    this._oamDecaySaturatedRow = -1;
  }

  /** Apply the deterministic decay pattern to one OAM row. */
  decayOamRow(row) {
    const base = (row & 31) * 8;
    for (let i = 0; i < 8; i++) this.oam[base + i] = oamDecayByte(base + i);
  }

  /**
   * Advance OAM DRAM retention by one PPU dot. Rendered scanlines refresh all
   * rows; PAL forced-refresh scanlines also refresh all rows. Otherwise the
   * row selected by OAMADDR is accessed every dot and stays fresh while all
   * other rows decay once their timer reaches OAM_DECAY_DOTS.
   */
  stepOamDecay(palRefresh = false) {
    const timers = this.oamDecayTimers;
    if (((this.renderBits & 0x18) !== 0 && (this.scanline < 240 || this.scanline === this.timing.scanlinesPerFrame - 1)) || palRefresh) {
      if (this._oamDecayPending !== 0) this.flushOamDecay();
      if (this._oamDecayDirty) {
        timers.fill(0);
        this._oamDecayDirty = false;
        this._oamDecaySaturatedRow = -1;
      }
      return;
    }
    const activeRow = (this.oamAddr >> 3) & 31;
    // Fast path once every non-active row has fully decayed: each dot only
    // keeps the active row fresh, so no per-row loop is needed.
    if (this._oamDecaySaturatedRow === activeRow) {
      this._oamDecayDirty = true;
      return;
    }
    if (this._oamDecayBatch) {
      if (this._oamDecayPending === 0) {
        this._oamDecayPendingRow = activeRow;
      } else if (this._oamDecayPendingRow !== activeRow) {
        this.flushOamDecay();
        this._oamDecayPendingRow = activeRow;
      }
      this._oamDecayPending += 1;
      return;
    }
    this.advanceOamDecay(activeRow, 1);
  }

  /** Apply accumulated decay-active dots to all 32 row timers at once. */
  flushOamDecay() {
    const dots = this._oamDecayPending;
    if (dots === 0) return;
    this._oamDecayPending = 0;
    this.advanceOamDecay(this._oamDecayPendingRow, dots);
  }

  /**
   * Advance one or more decay-active dots with a constant active row. All
   * other rows age together; rows that reach OAM_DECAY_DOTS decay exactly at
   * the boundary dot and then stay saturated.
   */
  advanceOamDecay(activeRow, dots) {
    const timers = this.oamDecayTimers;
    if (this._oamDecaySaturatedRow === activeRow) {
      this._oamDecayDirty = true;
      return;
    }
    let allOthersFull = true;
    for (let row = 0; row < 32; row++) {
      if (row === activeRow) {
        timers[row] = 0;
        continue;
      }
      const timer = timers[row];
      if (timer < OAM_DECAY_DOTS) {
        const next = timer + dots;
        if (next >= OAM_DECAY_DOTS) {
          timers[row] = OAM_DECAY_DOTS;
          this.decayOamRow(row);
        } else {
          timers[row] = next;
          allOthersFull = false;
        }
      }
    }
    this._oamDecayDirty = true;
    this._oamDecaySaturatedRow = allOthersFull ? activeRow : -1;
  }

  /** Copy one 8-byte OAM row over another (2C02G OAMADDR corruption). */
  copyOamRow(sourceRow, destRow) {
    const src = (sourceRow & 31) * 8;
    const dst = (destRow & 31) * 8;
    if (src === dst) {
      this.refreshOamRow(destRow);
      return;
    }
    this.oam.copyWithin(dst, src, src + 8);
    this.refreshOamRow(sourceRow);
    this.refreshOamRow(destRow);
  }

  /** Worst-case NTSC 2C02G alignment condition for $2003 write row corruption. */
  shouldCorruptOamAddrWrite() {
    if (this.isPalTiming()) return false;
    if (!this.renderingEnabled()) return true;
    if (this.scanline >= 240) return true;
    return this.dot < 257 && (this.dot & 1) === 1;
  }

  /** v with the current-dot $2006 early-write sliver applied for fetches. */
  glitchVForDot(dot = this.dot) {
    const glitch = this.ppuAddrGlitch;
    if (!glitch || glitch.dot !== dot || glitch.scanline !== this.scanline) return this.v;
    return (this.v & ~0xff) | (glitch.low & 0xff);
  }

  /** Dots where the background fetch pipeline naturally increments coarse X. */
  isCoarseXIncrementDot(dot = this.dot) {
    return (dot >= 1 && dot <= 256 && (dot & 7) === 0) || dot === 328 || dot === 336;
  }

  setMapper(mapper) {
    this.mapper = mapper;
  }

  setMirroring(mirroring) {
    this.mirroring = mirroring;
  }

  renderingEnabled() {
    return (this.renderBits & 0x18) !== 0;
  }

  /**
   * Map a nametable address ($2000-$3EFF) to an index in the 4 KiB VRAM.
   * Nametable and attribute fetches always use this path; mappers 0-4 select
   * mirroring here (MMC1 control / MMC3 $A000 update it via onMirroring).
   * Approximation: four-screen uses the same 4 KiB array instead of separate
   * cartridge VRAM, and open-bus/CPU-cycle collisions are not modelled.
   */
  ntIndex(address) {
    const value = address & 0x0fff;
    const table = (value >> 10) & 3;
    const offset = value & 0x03ff;
    switch (this.mirroring) {
      case 'vertical':
        return ((table & 1) << 10) | offset;
      case 'horizontal':
        return (((table >> 1) & 1) << 10) | offset;
      case 'four':
        return (table << 10) | offset;
      case 'single-high':
        return 0x400 | offset;
      default: // single-screen (lower bank)
        return offset;
    }
  }

  /**
   * Palette RAM index with $3F10/$14/$18/$1C mirroring (NESdev "PPU palettes").
   * Sprite palette entry 0 ($3F10/$3F14/$3F18/$3F1C) is the same byte as the
   * background entry $3F00/$3F04/$3F08/$3F0C; CPU palette reads for sprites
   * therefore see the $3F00 backdrop value through this mirror. Sprite pixels
   * with colour 0 remain transparent and never select this entry.
   */
  paletteIndex(address) {
    let index = address & 0x1f;
    if ((index & 0x10) !== 0 && (index & 0x03) === 0) index &= 0x0f;
    return index;
  }

  paletteRead(address) {
    const value = this.palette[this.paletteIndex(address)];
    return (this.mask & 0x01) ? value & 0x30 : value & 0x3f;
  }

  paletteWrite(address, value) {
    this.palette[this.paletteIndex(address)] = value & 0x3f;
  }

  /**
   * Apply the 2C02 emphasis effect to one palette RGB value.
   *
   * Measured 2C02 behaviour (Mesen2/NESdev): each emphasis bit leaves its own
   * channel unchanged and multiplies the other two channels by 0.84 (floor),
   * cumulatively for multiple bits. Columns $xE/$xF are not attenuated. The
   * analogue tint is region-dependent: PAL and Dendy swap red and green
   * emphasis (PPUMASK bits 5 and 6). `colorIndex` is the 6-bit palette value
   * (after greyscale masking).
   */
  applyEmphasis(r, g, b, colorIndex = 0) {
    if ((colorIndex & 0x0f) > 0x0d) return [r, g, b];
    let emphasis = (this.mask >> 5) & 7;
    if (emphasis === 0) return [r, g, b];
    if (this.timing && this.timing.name && this.timing.name !== 'ntsc') {
      // Bit 5 emphasizes green and bit 6 red on PAL/Dendy.
      emphasis = ((emphasis & 1) << 1) | ((emphasis & 2) >> 1) | (emphasis & 4);
    }
    const attenuation = EMPHASIS_ATTENUATION;
    let rr = r;
    let gg = g;
    let bb = b;
    if (emphasis & 1) {
      // Emphasize red: darken green and blue.
      gg *= attenuation;
      bb *= attenuation;
    }
    if (emphasis & 2) {
      // Emphasize green: darken red and blue.
      rr *= attenuation;
      bb *= attenuation;
    }
    if (emphasis & 4) {
      // Emphasize blue: darken red and green.
      rr *= attenuation;
      gg *= attenuation;
    }
    return [Math.trunc(rr), Math.trunc(gg), Math.trunc(bb)];
  }

  /**
   * EMPHASIS_RGB table offset for palette index `colorIndex` (0..31) after
   * applying the immediate PPUMASK greyscale bit and the three emphasis bits
   * (with the PAL/Dendy red/green swap). Shared by the dot pipeline and the
   * standalone renderScanline() helper so forced-blank output matches too.
   */
  outputRgbOffset(colorIndex) {
    const color = this.palette[colorIndex] & ((this.mask & 0x01) ? 0x30 : 0x3f);
    let emphasis = (this.mask >> 5) & 7;
    if (emphasis !== 0 && this.timing && this.timing.name && this.timing.name !== 'ntsc') {
      emphasis = ((emphasis & 1) << 1) | ((emphasis & 2) >> 1) | (emphasis & 4);
    }
    return (emphasis * 64 + color) * 3;
  }

  /** Read a nametable/attribute byte, routing through mapper substitutions when present. */
  readNametable(address, context = EMPTY_CONTEXT) {
    let value;
    if (this.mapper && typeof this.mapper.ppuReadNametable === 'function') {
      value = this.mapper.ppuReadNametable(address, context) & 0xff;
    } else {
      value = this.vram[this.ntIndex(address)];
    }
    if (context && context.rendering && this.mapper && typeof this.mapper.onPpuNametableRead === 'function') {
      this.mapper.onPpuNametableRead(address & 0x3fff, context);
    }
    return value;
  }

  /** Write a nametable/attribute byte, routing through mapper mappings when present. */
  writeNametable(address, value, context = EMPTY_CONTEXT) {
    if (this.mapper && typeof this.mapper.ppuWriteNametable === 'function') {
      this.mapper.ppuWriteNametable(address, value, context);
      return;
    }
    this.vram[this.ntIndex(address)] = value & 0xff;
  }

  ppuBusRead(address) {
    address &= 0x3fff;
    if (address < 0x2000) {
      if (!this.mapper) return 0;
      const context = this.busReadContext;
      context.rendering = false;
      context.sprite = false;
      context.attribute = false;
      return this.mapper.ppuRead(address, context);
    }
    if (address < 0x3f00) {
      const context = this.busReadContext;
      context.rendering = false;
      context.sprite = false;
      context.attribute = (address & 0x03ff) >= 0x03c0;
      return this.readNametable(address, context);
    }
    return this.paletteRead(address);
  }

  ppuBusWrite(address, value) {
    address &= 0x3fff;
    if (address < 0x2000) {
      if (this.mapper) {
        const context = this.busReadContext;
        context.rendering = false;
        context.sprite = false;
        context.attribute = false;
        this.mapper.ppuWrite(address, value, context);
      }
    } else if (address < 0x3f00) {
      const context = this.busReadContext;
      context.rendering = false;
      context.sprite = false;
      context.attribute = false;
      this.writeNametable(address, value & 0xff, context);
    } else {
      this.paletteWrite(address, value);
    }
  }

  updateNmi() {
    const line = (this.status & 0x80) !== 0 && (this.ctrl & 0x80) !== 0;
    if (line && !this.nmiLine) {
      this.nmiLine = true;
      if (this.scanline === this.vblankScanline() && this.dot === 1) {
        // VBL edge at dot 1: keep the callback pending through dot 2 so a
        // $2002 read on dot 2 can still pull the line back before the CPU sees it.
        this.nmiCallbackPending = true;
      } else if (this.onNmi) {
        this.onNmi();
      }
    } else if (!line) {
      this.nmiLine = false;
      this.nmiCallbackPending = false;
    }
  }

  /** Value exposed by $2004 while rendering accesses internal OAM/secondary OAM. */
  peekOamDataBus() {
    if (!this.renderingEnabled()) return this.oam[this.oamAddr];
    const visible = this.scanline < 240;
    const pre = this.scanline === this.timing.scanlinesPerFrame - 1;
    if (!visible && !pre) return 0xff;
    const dot = this.dot;
    if (dot >= 1 && dot <= 64) return 0xff; // secondary-OAM clear reads $FF
    if (dot >= 65 && dot <= 256) {
      if (!visible) return 0xff;
      const secondaryFull = this.evalSlots >= 8;
      if (secondaryFull && ((dot - 65) & 1) === 0 && !this.evalOverflow && this.evalOverflowRemaining === 0) {
        return this._secCount > 0 ? this._secY[0] : 0xff;
      }
      if (((dot - 65) & 1) === 1) {
        // Odd dot: primary OAM byte read into the OAM latch.
        const index = (this.evalIndex * 4 + this.evalOffset + this.evalM) & 0xff;
        return this.oam[index];
      }
      return this._secCount > 0 ? this._secY[0] : 0xff;
    }
    if (dot >= 257 && dot <= 320) {
      const slotIndex = (dot - 257) >> 3;
      const phase = (dot - 257) & 7;
      if (slotIndex >= this._secCount) return 0xff;
      const byte = phase < 4 ? phase : 3;
      if (byte === 0) return this._secY[slotIndex];
      if (byte === 1) return this._secTile[slotIndex];
      if (byte === 2) return this._secAttr[slotIndex];
      return this._secX[slotIndex];
    }
    return this._secCount > 0 ? this._secY[0] : 0xff;
  }

  /** CPU read from $2000-$2007 (already mirrored to 0-7). */
  readReg(reg) {
    reg &= 7;
    switch (reg) {
      case 2: {
        // VBL race: a $2002 read one dot before VBL suppresses the flag;
        // a read on the VBL dot itself sees the flag, clears it, and pulls
        // NMI back before the CPU can see it (NESdev PPU frame timing).
        if (this.scanline === this.vblankScanline() && this.dot === 0) {
          this.vblankSuppressed = true;
        } else if (this.scanline === this.vblankScanline() && this.dot === 1) {
          this.status |= 0x80;
          this.nmiSuppressed = true;
          this.vblEdgeConsumed = true;
        } else if (this.scanline === this.vblankScanline() && this.dot === 2) {
          this.nmiSuppressed = true;
          this.nmiCallbackPending = false;
        }
        const result = (this.status & 0xe0) | (this.openBus & 0x1f);
        this.status &= ~0x80;
        this.w = 0;
        this.openBus = result;
        this.updateNmi();
        if (this.mapper && typeof this.mapper.onPpuStatusRead === 'function') this.mapper.onPpuStatusRead(result);
        return result;
      }
      case 4: {
        const result = this.peekOamDataBus();
        if (!this.renderingEnabled()) this.refreshOamRow(this.oamAddr >> 3);
        this.openBus = result;
        return result;
      }
      case 7: {
        const address = this.v & 0x3fff;
        let value;
        if (address >= 0x3f00) {
          // Palette reads return the 6-bit value immediately, with the top
          // two bits supplied by PPU open bus; the buffer is refilled from
          // the nametable shadow underneath ($2F00-$2FFF).
          value = ((this.openBus & 0xc0) | this.paletteRead(address)) & 0xff;
          this.readBuffer = this.ppuBusRead(address - 0x1000);
        } else {
          value = this.readBuffer;
          this.readBuffer = this.ppuBusRead(address);
        }
        this.incrementVAfterPpuData();
        this.openBus = value;
        return value;
      }
      default:
        // Write-only registers return open bus (value unchanged, decay refreshed).
        this.refreshOpenBus(this.openBus);
        return this.openBus;
    }
  }

  /**
   * Side-effect-free read of $2000-$2007: returns the value readReg() would
   * return right now without clearing flags/latches, touching openBus or
   * advancing the VRAM address (used by the debugger memory view).
   */
  peekReg(reg) {
    reg &= 7;
    switch (reg) {
      case 2:
        return (this.status & 0xe0) | (this.openBus & 0x1f);
      case 4:
        return this.peekOamDataBus();
      case 7: {
        const address = this.v & 0x3fff;
        return address >= 0x3f00
          ? ((this.openBus & 0xc0) | this.paletteRead(address)) & 0xff
          : this.readBuffer;
      }
      default:
        return this.openBus;
    }
  }

  /** CPU write to $2000-$2007 (already mirrored to 0-7). */
  writeReg(reg, value, address = 0x2000 | (reg & 7)) {
    value &= 0xff;
    reg &= 7;
    const previousOpenBus = this.openBus;
    this.openBus = value;
    switch (reg) {
      case 0:
        this.ctrl = value;
        this.t = (this.t & ~0x0c00) | ((value & 0x03) << 10);
        // Early-write glitch: a PPUCTRL write starting on dot 257 uses the
        // open-bus value for the nametable bits copied into v at dot 257.
        if (this.isRenderingLine() && this.dot === 257) {
          this.earlyNametableOverride = (previousOpenBus & 0x03) << 10;
        }
        this.updateNmi();
        break;
      case 1: {
        this._mask = value;
        const newRenderBits = value & 0x18;
        if (newRenderBits !== this.renderBits) {
          this.pendingRenderBits = newRenderBits;
          this.renderToggleDelay = RENDER_TOGGLE_DELAY_DOTS;
        } else if (this.pendingRenderBits !== newRenderBits) {
          this.pendingRenderBits = newRenderBits;
          this.renderToggleDelay = 0;
        }
        if (this.mapper && typeof this.mapper.onPpuMaskWrite === 'function') {
          this.mapper.onPpuMaskWrite(value, address & 0xffff);
        }
        break;
      }
      case 3:
        // 2C02G NTSC OAMADDR write row corruption (worst-case alignment):
        // copy the old OAMADDR row to the open-bus row, then that row to the
        // destination row selected by the written value.
        if (this.shouldCorruptOamAddrWrite()) {
          const sourceRow = (this.oamAddr >> 3) & 31;
          const openBusRow = ((previousOpenBus ?? 0) >> 3) & 31;
          const destRow = (value >> 3) & 31;
          this.copyOamRow(sourceRow, openBusRow);
          this.copyOamRow(openBusRow, destRow);
        }
        this.oamAddr = value;
        this.refreshOamRow(value >> 3);
        break;
      case 4:
        if (this.isPalOamRefreshActive()) {
          // PAL forced refresh: OAM cannot be written during scanlines 265-310.
          break;
        } else if (this.isRenderingLine()) {
          // OAMDATA writes during rendering do not change OAM and bump only
          // the sprite-index portion of OAMADDR (glitchy increment).
          this.oamAddr = ((this.oamAddr + 4) & 0xfc) | (this.oamAddr & 0x03);
        } else {
          this.oam[this.oamAddr & 0xff] = value;
          this.refreshOamRow(this.oamAddr >> 3);
          this.oamAddr = (this.oamAddr + 1) & 0xff;
        }
        break;
      case 5:
        if (this.w === 0) {
          // Early-write glitch: fine X briefly uses the open-bus low bits on
          // the current rendering pixel, then the intended value next dot.
          if (this.isRenderingLine() && this.scanline < 240 && this.dot >= 1 && this.dot <= 256) {
            this.fineXGlitch = { dot: this.dot, x: previousOpenBus & 7 };
          }
          // Dot 257/258 glitch: the horizontal reload captures the open-bus
          // coarse X ((address high byte) >> 3) instead of the intended t.
          if (this.isRenderingLine() && this.dot === 257) {
            this.earlyCoarseXOverride = (previousOpenBus >> 3) & 0x1f;
          }
          this.t = (this.t & ~0x001f) | (value >> 3);
          this.x = value & 0x07;
          this.w = 1;
        } else {
          this.t = (this.t & ~0x73e0) | ((value & 0x07) << 12) | ((value >> 3) << 5);
          this.w = 0;
        }
        break;
      case 6:
        if (this.w === 0) {
          this.t = (this.t & 0x00ff) | ((value & 0x3f) << 8);
          // Dot 257/258 glitch: first PPUADDR write updates the nametable
          // bits in t, so the reload captures open-bus bits 2-3 as N.
          if (this.isRenderingLine() && this.dot === 257) {
            this.earlyNametableOverride = ((previousOpenBus >> 2) & 0x03) << 10;
          }
          this.w = 1;
        } else {
          this.t = (this.t & 0x7f00) | value;
          const fetchDot =
            (this.dot >= 1 && this.dot <= 256) || (this.dot >= 321 && this.dot <= 336);
          const sliver =
            this.isRenderingLine() && fetchDot
              ? { dot: this.dot, scanline: this.scanline, low: previousOpenBus & 0xff }
              : null;
          this.applyTToVWrite();
          if (sliver) this.ppuAddrGlitch = sliver;
          this.w = 0;
        }
        break;
      case 7:
        this.ppuBusWrite(this.v & 0x3fff, value);
        this.incrementVAfterPpuData();
        break;
      default:
        break;
    }
  }

  // --- Loopy scroll helpers -------------------------------------------------
  incrementCoarseXValue(value) {
    if ((value & 0x001f) === 31) {
      value &= ~0x001f;
      value ^= 0x0400;
    } else {
      value = (value + 1) & 0x7fff;
    }
    return value;
  }

  incrementCoarseYValue(value) {
    const coarseY = (value >> 5) & 0x1f;
    if (coarseY === 29) {
      value = (value & ~0x03e0) ^ 0x0800;
    } else if (coarseY === 31) {
      value &= ~0x03e0;
    } else {
      value = (value & ~0x03e0) | (((coarseY + 1) & 0x1f) << 5);
    }
    return value;
  }

  incrementFineYValue(value) {
    if ((value & 0x7000) !== 0x7000) return (value + 0x1000) & 0x7fff;
    return this.incrementCoarseYValue(value & ~0x7000);
  }

  /**
   * Second PPUADDR write: copy t into v. When the write lands on a dot that
   * also increments coarse X or fine Y, both t and v take the bitwise AND of
   * the incremented old v and the new t for the affected components (2C02
   * PPU-internal bus conflict).
   */
  applyTToVWrite() {
    const oldV = this.v;
    this.v = this.t;
    if (!this.isRenderingLine()) return;
    const horizontalConflict = this.isCoarseXIncrementDot(this.dot);
    const verticalConflict = this.dot === 256;
    if (!horizontalConflict && !verticalConflict) return;
    let incremented = oldV;
    if (horizontalConflict) incremented = this.incrementCoarseXValue(incremented);
    if (verticalConflict) incremented = this.incrementFineYValue(incremented);
    if (horizontalConflict) {
      const mask = 0x041f;
      const value = (incremented & mask) & (this.t & mask);
      this.t = (this.t & ~mask) | value;
      this.v = (this.v & ~mask) | value;
      this.skipCoarseXIncrementDot = this.dot;
    }
    if (verticalConflict) {
      const mask = 0x7be0;
      const value = (incremented & mask) & (this.t & mask);
      this.t = (this.t & ~mask) | value;
      this.v = (this.v & ~mask) | value;
      this.skipFineYIncrement = true;
    }
  }

  /**
   * Advance v after a $2007 access. During rendering this triggers both a
   * coarse X increment and a fine Y increment; if it coincides with a normal
   * rendering increment or reload, the affected components AND with t.
   */
  incrementVAfterPpuData() {
    if (!this.isRenderingLine()) {
      this.v = (this.v + ((this.ctrl & 0x04) ? 32 : 1)) & 0x7fff;
      return;
    }
    const naturalX = this.isCoarseXIncrementDot(this.dot);
    const naturalY = this.dot === 256;
    let value = this.incrementCoarseXValue(this.v);
    value = this.incrementFineYValue(value);
    if (this.dot === 257) {
      const mask = 0x041f;
      const conflict = (value & mask) & (this.t & mask);
      this.t = (this.t & ~mask) | conflict;
      value = (value & ~mask) | conflict;
    }
    const pre = this.scanline === this.timing.scanlinesPerFrame - 1;
    if (pre && this.dot >= 280 && this.dot <= 304) {
      const mask = 0x7be0;
      const conflict = (value & mask) & (this.t & mask);
      this.t = (this.t & ~mask) | conflict;
      value = (value & ~mask) | conflict;
    }
    this.v = value & 0x7fff;
    if (naturalX) this.skipCoarseXIncrementDot = this.dot;
    if (naturalY) this.skipFineYIncrement = true;
  }

  incrementCoarseX() {
    this.v = this.incrementCoarseXValue(this.v);
  }

  incrementFineY() {
    this.v = this.incrementFineYValue(this.v);
  }

  incrementCoarseY() {
    const coarseY = (this.v >> 5) & 0x1f;
    if (coarseY === 29) {
      // Row 29 is the last tile row (240 lines); rows 30/31 hold the attribute
      // table. Wrap to row 0 and switch the vertical nametable.
      this.v = (this.v & ~0x03e0) ^ 0x0800;
    } else if (coarseY === 31) {
      // Defensive hardware case: out-of-bounds coarse Y 31 wraps to 0 without
      // switching the vertical nametable.
      this.v &= ~0x03e0;
    } else {
      this.v = (this.v & ~0x03e0) | (((coarseY + 1) & 0x1f) << 5);
    }
  }

  copyHorizontal() {
    this.v = (this.v & ~0x041f) | (this.t & 0x041f);
  }

  copyVertical() {
    this.v = (this.v & ~0x7be0) | (this.t & 0x7be0);
  }

  // --- Dot pipeline ---------------------------------------------------------
  stepDots(count) {
    if (count <= 0) return;
    const wasBatch = this._oamDecayBatch;
    this._oamDecayBatch = true;
    for (let i = 0; i < count; i++) this.tick();
    this._oamDecayBatch = wasBatch;
    if (!wasBatch) this.flushOamDecay();
  }

  /** Fetch context for a background nametable/attribute/pattern access. */
  backgroundFetchContext(dot, attribute = false) {
    const prefetch = dot >= 321;
    let scanline = this.scanline;
    if (prefetch) {
      scanline = this.scanline + 1;
      if (scanline >= 240) scanline = 0;
    }
    // The PPU fetches two tiles ahead: visible dots 1-8 fetch screen tile 2,
    // while the last two visible fetches (dots 241-256) fetch tiles 32/33.
    const tileColumn = prefetch ? (dot - 321) >> 3 : ((dot - 1) >> 3) + 2;
    const context = this.bgContext;
    context.rendering = true;
    context.sprite = false;
    context.attribute = attribute;
    context.scanline = scanline;
    context.tileColumn = tileColumn;
    context.dot = dot;
    return context;
  }

  tick() {
    if (this.dot === 0 && this.mapper && typeof this.mapper.onPpuScanline === 'function') {
      this.mapper.onPpuScanline(this.scanline);
    }
    if (this._openBus === 0) {
      this._openBusDecay = 0;
    } else {
      this._openBusDecay += 1;
      if (this._openBusDecay >= PPU_OPEN_BUS_DECAY_DOTS) {
        this._openBus = 0;
        this._openBusDecay = 0;
      }
    }
    if (this.renderToggleDelay > 0) {
      this.renderToggleDelay--;
      if (this.renderToggleDelay === 0) this.renderBits = this.pendingRenderBits;
    }
    const preRender = this.timing.scanlinesPerFrame - 1;
    const visible = this.scanline < 240;
    const pre = this.scanline === preRender;
    const rendering = (this.renderBits & 0x18) !== 0;

    // Commit a deferred VBL NMI callback on dot 2 unless a $2002 read on
    // dot 2 suppressed it (readReg clears nmiCallbackPending).
    if (this.scanline === this.vblankScanline() && this.dot === 2 && this.nmiCallbackPending) {
      this.nmiCallbackPending = false;
      if (
        (this.status & 0x80) !== 0 &&
        (this.ctrl & 0x80) !== 0 &&
        this.nmiLine &&
        !this.nmiSuppressed &&
        this.onNmi
      ) {
        this.onNmi();
      }
    }

    // PAL 2C07 forced OAM refresh increments OAMADDR on even dots 2..340 of
    // scanlines 265-310 (never dot 0). Rows touched by rendering or forced
    // refresh stay fresh; other rows decay after OAM_DECAY_DOTS.
    const timingName = this.timing && this.timing.name;
    const palRefresh = !!(
      timingName === 'pal' &&
      this.scanline >= PAL_OAM_REFRESH_FIRST_SCANLINE &&
      this.scanline <= PAL_OAM_REFRESH_LAST_SCANLINE
    );
    if (palRefresh && this.dot >= 2 && (this.dot & 1) === 0) {
      this.oamAddr = (this.oamAddr + 1) & 0xff;
    }
    this.stepOamDecay(palRefresh);

    // Status flags at their hardware dots (with $2002 VBL race suppression).
    if (this.scanline === this.vblankScanline() && this.dot === 1) {
      if (this.vblankSuppressed || this.vblEdgeConsumed) {
        this.status &= ~0x80;
      } else {
        this.status |= 0x80;
        if (!this.nmiSuppressed) this.updateNmi();
      }
      this.vblankSuppressed = false;
      this.nmiSuppressed = false;
      this.vblEdgeConsumed = false;
    }
    if (pre && this.dot === 1) {
      this.status &= ~0xe0; // clear vblank, sprite 0 hit, sprite overflow
      this.sprite0HitLine = null;
      this.sprite0HitDot = null;
      this.vblankSuppressed = false;
      this.nmiSuppressed = false;
      this.vblEdgeConsumed = false;
      this.updateNmi();
    }

    if (visible || pre) {
      if (rendering) {
        if (visible && this.dot >= 1 && this.dot <= 256) {
          if (this.headless && !this.renderPixels) this.checkSprite0Hit(this.dot - 1);
          else this.outputPixel(this.dot - 1);
        }
        if (
          this.dot >= 1 &&
          ((this.dot <= 256) || (this.dot >= 321 && this.dot <= 337))
        ) {
          this.backgroundTick(this.dot);
        }
        // Dots 337-340 perform two extra nametable fetches for tile 3 of
        // the next scanline (the same byte fetched at dot 1). They do not
        // change the latches, but mappers can observe them.
        if (this.dot === 337 || this.dot === 339) {
          this.readNametable(0x2000 | (this.v & 0x0fff), this.backgroundFetchContext(this.dot, false));
        }
        if (this.dot === 257) this.reloadBackgroundShifters();
        if (visible) {
          if (this.dot === 1) {
            this._secCount = 0;
            this.evalIndex = 0;
            this.evalSlots = 0;
            this.evalM = 0;
            this.evalByte = 0;
            this.evalDone = false;
            this.evalOverflow = false;
            this.evalOverflowRemaining = 0;
            this.evalOamAddr = 0;
            this.evalStarted = false;
            this.evalStartAddr = 0;
            this.evalOffset = 0;
            this.evalFirstSlotZero = false;
          }
          if (this.dot === 65 && !this.evalStarted) this.startSpriteEvaluation();
          if (this.dot >= 65 && this.dot <= 256 && (this.dot & 1) === 1) this.spriteEvaluateTick(this.dot);
        } else if (this.dot === 1) {
          // The pre-render line does not evaluate sprites, so scanline 0
          // never shows sprites (OAM Y+1 can only reach scanline 1).
          this._secCount = 0;
          this.evalSlots = 0;
          this.evalM = 0;
          this.evalByte = 0;
          this.evalIndex = 64;
          this.evalDone = true;
          this.evalOverflow = false;
          this.evalOverflowRemaining = 0;
          this.evalOamAddr = 0;
          this.evalStarted = false;
          this.evalStartAddr = 0;
          this.evalOffset = 0;
          this.evalFirstSlotZero = false;
        }

        if (this.dot === 256) {
          if (this.skipFineYIncrement) this.skipFineYIncrement = false;
          else this.incrementFineY();
        }
        if (this.dot === 257) {
          this.copyHorizontal();
          if (this.earlyNametableOverride !== null) {
            this.v = (this.v & ~0x0c00) | this.earlyNametableOverride;
            this.earlyNametableOverride = null;
          }
          if (this.earlyCoarseXOverride !== null) {
            this.v = (this.v & ~0x001f) | this.earlyCoarseXOverride;
            this.earlyCoarseXOverride = null;
          }
        }
        if (pre && this.dot >= 280 && this.dot <= 304) this.copyVertical();

        if (this.dot === 257) this.initSpriteLine();
        if (this.dot >= 257 && this.dot <= 320) {
          // OAMADDR is forced to 0 during each sprite tile fetch slot.
          this.oamAddr = 0;
          const spritePhase = (this.dot - 257) & 7;
          if (spritePhase === 0 || spritePhase === 1 || spritePhase === 3 || spritePhase === 4 || spritePhase === 6) {
            this.spriteFetchTick(this.dot);
          }
        }
      } else if (visible && this.dot >= 1 && this.dot <= 256) {
        // Rendering disabled: no sprite-0 hit is possible. Headless only needs
        // the palette hack when it actually renders pixels for a screenshot.
        if (!this.headless || this.renderPixels) this.outputPixel(this.dot - 1);
      }
    }

    if (this.fineXGlitch && this.fineXGlitch.dot === this.dot) this.fineXGlitch = null;
    if (
      this.ppuAddrGlitch &&
      this.ppuAddrGlitch.dot === this.dot &&
      this.ppuAddrGlitch.scanline === this.scanline
    ) {
      this.ppuAddrGlitch = null;
    }
    this.totalDots++;
    this.dot++;
    if (this.dot > 340) {
      this.dot = 0;
      this.scanline++;
      if (this.scanline >= this.timing.scanlinesPerFrame) {
        this.scanline = 0;
        this.oddFrame = !this.oddFrame;
        this.frame++;
      }
    } else if (
      pre &&
      this.dot === 340 &&
      this.oddFrame &&
      rendering &&
      (!this.timing.name || this.timing.name === 'ntsc')
    ) {
      // Odd frames with rendering enabled are one dot shorter on NTSC: the
      // PPU jumps from (339, pre-render) to (0, 0), dropping idle dot 340.
      // PAL and Dendy frames keep the full 341 dots.
      this.dot = 0;
      this.scanline = 0;
      this.oddFrame = !this.oddFrame;
      this.frame++;
    }
  }

  /** Background fetch, shift and reload step for one dot. */
  backgroundTick(dot) {
    const phase = dot & 7;
    const fetchRegion = dot >= 1 && dot <= 256;
    const prefetchRegion = dot >= 321 && dot <= 336;

    // Dot 337 reloads the second prefetched tile into the low shift byte; it
    // does not shift or fetch.
    if (dot === 337) {
      this.reloadBackgroundShifters();
      return;
    }

    // $2006 second-write early open-bus sliver: the current dot's background
    // fetch sees the open-bus low byte of v instead of the written address.
    const glitch = this.ppuAddrGlitch;
    const fetchV =
      glitch && glitch.dot === dot && glitch.scanline === this.scanline
        ? (this.v & ~0xff) | (glitch.low & 0xff)
        : this.v;
    const fineY = (fetchV >> 12) & 7;
    const bgPattern = (this.ctrl & 0x10) ? 0x1000 : 0;
    let context = null;
    if ((phase & 1) === 1) {
      const prefetch = dot >= 321;
      let ctxScanline = this.scanline;
      if (prefetch) {
        ctxScanline += 1;
        if (ctxScanline >= 240) ctxScanline = 0;
      }
      context = this.bgContext;
      context.rendering = true;
      context.sprite = false;
      context.attribute = phase === 3;
      context.scanline = ctxScanline;
      context.tileColumn = prefetch ? (dot - 321) >> 3 : ((dot - 1) >> 3) + 2;
      context.dot = dot;
    }

    if (phase === 1) {
      this.fetchTileId = this.readNametable(0x2000 | (fetchV & 0x0fff), context);
    } else if (phase === 3) {
      const attrAddress = 0x23c0 | (fetchV & 0x0c00) | ((fetchV >> 4) & 0x38) | ((fetchV >> 2) & 0x07);
      const attr = this.readNametable(attrAddress, context);
      const shift = ((fetchV >> 4) & 4) | (fetchV & 2);
      this.fetchAttrPal = (attr >> shift) & 3;
    } else if (phase === 5) {
      const address = bgPattern + this.fetchTileId * 16 + fineY;
      this.fetchTileLow = this.mapper ? this.mapper.ppuRead(address, context) & 0xff : 0;
    } else if (phase === 7) {
      const address = bgPattern + this.fetchTileId * 16 + fineY + 8;
      this.fetchTileHigh = this.mapper ? this.mapper.ppuRead(address, context) & 0xff : 0;
    } else if (phase === 0) {
      if (this.skipCoarseXIncrementDot === dot) this.skipCoarseXIncrementDot = -1;
      else this.incrementCoarseX();
    }

    if (phase === 1) {
      // Reload happens before the shift on these dots: the latches hold the
      // tile fetched during the previous eight dots.
      if (dot > 1) this.reloadBackgroundShifters();
    }

    this.bgShiftLow = (this.bgShiftLow << 1) & 0xffff;
    this.bgShiftHigh = ((this.bgShiftHigh << 1) | 1) & 0xffff;
    this.atShiftLow = (this.atShiftLow << 1) & 0xffff;
    this.atShiftHigh = (this.atShiftHigh << 1) & 0xffff;
  }

  reloadBackgroundShifters() {
    // Replace only the low byte; the high byte holds the tile that is
    // currently being shifted out.
    this.bgShiftLow = (this.bgShiftLow & 0xff00) | (this.fetchTileLow & 0xff);
    this.bgShiftHigh = (this.bgShiftHigh & 0xff00) | (this.fetchTileHigh & 0xff);
    const lowFill = this.fetchAttrPal & 1 ? 0xff : 0x00;
    const highFill = this.fetchAttrPal & 2 ? 0xff : 0x00;
    this.atShiftLow = (this.atShiftLow & 0xff00) | lowFill;
    this.atShiftHigh = (this.atShiftHigh & 0xff00) | highFill;
  }

  shiftBackground() {
    // The PPU shifts constant zero into the low pattern plane and constant
    // one into the high plane; normal 8-dot reloads overwrite these bits, but
    // rendering toggles can expose them (NESdev PPU rendering).
    this.bgShiftLow = (this.bgShiftLow << 1) & 0xffff;
    this.bgShiftHigh = ((this.bgShiftHigh << 1) | 1) & 0xffff;
    this.atShiftLow = (this.atShiftLow << 1) & 0xffff;
    this.atShiftHigh = (this.atShiftHigh << 1) & 0xffff;
  }

  /** True when an OAM Y byte is in range for the evaluated scanline. */
  spriteYInRange(y, nextY, spriteHeight) {
    const row = nextY - (y + 1);
    return row >= 0 && row < spriteHeight;
  }

  /** Internal evaluation OAM address for sprite index and byte lane. */
  evalOamAddress(index = this.evalIndex, m = this.evalM) {
    return (index * 4 + this.evalOffset + m) & 0xff;
  }

  /**
   * Start sprite evaluation at tick 65 using OAMADDR as the starting address.
   * On 2C02G/H a nonzero OAMADDR triggers the OAM refresh bug: the 8-byte row
   * at OAMADDR & $F8 is copied over OAM[0..7] before evaluation begins.
   */
  startSpriteEvaluation() {
    this.evalStarted = true;
    const startAddr = this.oamAddr & 0xff;
    this.evalStartAddr = startAddr;
    this.evalOffset = startAddr & 3;
    this.evalIndex = startAddr >> 2;
    this.evalOamAddr = startAddr;
    if (startAddr !== 0) {
      const source = startAddr & 0xf8;
      this.oam.copyWithin(0, source, source + 8);
      this.evalFirstSlotZero = true;
    } else {
      this.evalFirstSlotZero = false;
    }
  }

  /**
   * Evaluate one sprite/byte for the next scanline (called every two dots).
   * With fewer than eight sprites found, whole sprites are copied into
   * secondary OAM. Once eight are found, the overflow check follows the
   * hardware bug: misses advance both n and the byte index m, so tile,
   * attribute and X bytes are compared as Y values. The first in-range
   * value sets the overflow flag and aborts the rest of that scanline's
   * overflow scan (the hardware realignment after the flag is not modelled).
   */
  spriteEvaluateTick(dot) {
    if (this.evalDone) return;
    if (((dot - 65) & 1) !== 0) return;
    const spriteHeight = (this.ctrl & 0x20) ? 16 : 8;
    const nextY = this.scanline + 1;

    // Post-overflow realignment: after the overflow flag is set, the next
    // three evaluation ticks consume the remaining bytes of the offending
    // sprite (m increments with carry into n). The final step forces m back
    // to 0, i.e. the Y lane of the following OAM entry (NESdev sprite eval
    // step 3a).
    if (this.evalOverflow) {
      this.advanceEvalPointer();
      this.evalOverflowRemaining--;
      if (this.evalOverflowRemaining <= 0) {
        this.evalM = 0;
        this.evalOamAddr = this.evalOamAddress(this.evalIndex, 0);
        this.evalOverflow = false;
        this.evalDone = true;
      } else {
        this.evalOamAddr = this.evalOamAddress();
      }
      return;
    }

    // In-range sprite copy: one primary-OAM byte per tick (2 dots each).
    // Slot 0 is allocated when the Y byte matches, then tile/attr/X follow
    // on the next three ticks. Hardware writes secondary OAM on the even dot
    // after each odd-dot read.
    if (this.evalByte > 0) {
      const slot = this._secCount - 1;
      const baseAddr = (this.evalIndex * 4 + this.evalOffset) & 0xff;
      this.evalOamAddr = (baseAddr + this.evalByte) & 0xff;
      if (this.evalByte === 1) {
        this._secTile[slot] = this.oam[(baseAddr + 1) & 0xff];
        this.evalByte = 2;
      } else if (this.evalByte === 2) {
        this._secAttr[slot] = this.oam[(baseAddr + 2) & 0xff];
        this.evalByte = 3;
      } else {
        this._secX[slot] = this.oam[(baseAddr + 3) & 0xff];
        this.evalByte = 0;
        this.evalSlots++;
        this.evalIndex++;
        if (this.evalSlots === 8) this.evalM = 0;
        if (this.evalIndex >= 64) this.evalDone = true;
      }
      return;
    }

    if (this.evalSlots < 8) {
      if (this.evalIndex >= 64 || this.evalIndex * 4 + this.evalOffset + 3 > 0xff) {
        this.evalDone = true;
        return;
      }
      const index = this.evalIndex;
      const baseAddr = (index * 4 + this.evalOffset) & 0xff;
      const y = this.oam[baseAddr];
      const row = nextY - (y + 1);
      this.evalOamAddr = baseAddr;
      if (row >= 0 && row < spriteHeight) {
        const slot = this._secCount;
        const reportedIndex = this.evalFirstSlotZero && slot === 0 ? 0 : index;
        if (slot < 8) {
          this._secIndex[slot] = reportedIndex;
          this._secY[slot] = y;
          // Hardware starts copying the second byte on the next tick.
          this._secTile[slot] = 0;
          this._secAttr[slot] = 0;
          this._secX[slot] = 0;
          this._secRow[slot] = row;
          this._secCount = slot + 1;
          this.evalByte = 1;
          this.evalM = 0;
          return;
        }
      }
      this.evalIndex++;
      if (this.evalIndex >= 64) this.evalDone = true;
      return;
    }
    // Eight sprites found: overflow check with the diagonal OAM bug.
    const y = this.oam[this.evalOamAddress(this.evalIndex, this.evalM)];
    this.evalOamAddr = this.evalOamAddress();
    if (this.spriteYInRange(y, nextY, spriteHeight)) {
      this.status |= 0x20; // sprite overflow
      this.evalOverflow = true;
      this.evalOverflowRemaining = 3;
      this.advanceEvalPointer();
      this.evalOamAddr = this.evalOamAddress();
      return;
    }
    this.evalIndex = (this.evalIndex + 1) & 63;
    this.evalM = (this.evalM + 1) & 3;
    this.evalOamAddr = this.evalOamAddress();
    if (this.evalIndex === 0) this.evalDone = true;
  }

  /** Advance the evaluation OAM pointer to the next byte with n carry. */
  advanceEvalPointer() {
    this.evalM = (this.evalM + 1) & 3;
    if (this.evalM === 0) this.evalIndex = (this.evalIndex + 1) & 63;
  }

  /**
   * Full 2C02 sprite-overflow scan for a scanline (used by renderScanline and
   * tests). Returns true if the buggy overflow search would set bit 5.
   */
  spriteOverflowOnScanline(scanline) {
    const spriteHeight = (this.ctrl & 0x20) ? 16 : 8;
    let found = 0;
    let n = 0;
    let m = 0;
    while (n < 64) {
      if (found < 8) {
        const y = this.oam[n * 4];
        if (this.spriteYInRange(y, scanline, spriteHeight)) {
          found++;
          if (found === 8) m = 0;
        }
        n++;
      } else {
        const y = this.oam[(n * 4 + m) & 0xff];
        if (this.spriteYInRange(y, scanline, spriteHeight)) return true;
        n = (n + 1) & 63;
        m = (m + 1) & 3;
        if (n === 0) break;
      }
    }
    return false;
  }

  /** Prepare the eight sprite slots for the next scanline. */
  initSpriteLine() {
    const spPattern = (this.ctrl & 0x08) ? 0x1000 : 0;
    const lowAddr = spPattern + 0x0ff0;
    const highAddr = spPattern + 0x0ff8;
    const lineIndex = this._lineIndex;
    const lineX = this._lineX;
    const lineAttr = this._lineAttr;
    const lineLow = this._lineLow;
    const lineHigh = this._lineHigh;
    const lineLowAddr = this._lineLowAddr;
    const lineHighAddr = this._lineHighAddr;
    for (let i = 0; i < 8; i++) {
      // Empty slots still read the pattern table so A12 toggles for MMC3.
      lineIndex[i] = 0xff;
      lineX[i] = 0;
      lineAttr[i] = 0;
      lineLow[i] = 0;
      lineHigh[i] = 0;
      lineLowAddr[i] = lowAddr;
      lineHighAddr[i] = highAddr;
    }
    this._lineHasSprite0 = false;
  }

  /** Fetch sprite pattern bytes during dots 257-320. */
  spriteFetchTick(dot) {
    const slotIndex = (dot - 257) >> 3;
    const phase = (dot - 257) & 7;
    if (slotIndex < 0 || slotIndex > 7) return;
    const lineIndex = this._lineIndex;
    const lineX = this._lineX;
    const lineAttr = this._lineAttr;
    const lineLow = this._lineLow;
    const lineHigh = this._lineHigh;
    const lineLowAddr = this._lineLowAddr;
    const lineHighAddr = this._lineHighAddr;
    if (phase === 0) {
      if (slotIndex >= this._secCount) return;
      const secAttr = this._secAttr[slotIndex];
      const secTile = this._secTile[slotIndex];
      const spriteHeight = (this.ctrl & 0x20) ? 16 : 8;
      let row = this._secRow[slotIndex];
      if (secAttr & 0x80) row = spriteHeight - 1 - row;
      let address;
      if (spriteHeight === 8) {
        const spPattern = (this.ctrl & 0x08) ? 0x1000 : 0;
        address = spPattern + secTile * 16 + row;
      } else {
        const table = (secTile & 1) ? 0x1000 : 0;
        let tileIndex = secTile & 0xfe;
        if (row >= 8) {
          tileIndex += 1;
          row -= 8;
        }
        address = table + tileIndex * 16 + row;
      }
      const index = this._secIndex[slotIndex];
      lineIndex[slotIndex] = index;
      lineX[slotIndex] = this._secX[slotIndex];
      lineAttr[slotIndex] = secAttr;
      lineLowAddr[slotIndex] = address & 0x1fff;
      lineHighAddr[slotIndex] = (address + 8) & 0x1fff;
      if (slotIndex === 0 && index === 0) this._lineHasSprite0 = true;
    } else if (phase === 1 || phase === 3) {
      // Garbage nametable fetches for each sprite slot (MMC5 counts the
      // three consecutive nametable reads on the pre-render line).
      const nextY = this.scanline + 1;
      const context = this.spriteContext;
      context.rendering = true;
      context.sprite = true;
      context.attribute = false;
      context.scanline = nextY % 240;
      context.tileColumn = 0;
      context.dot = dot;
      this.readNametable(0x2000 | (this.v & 0x0fff), context);
    } else if (phase === 4) {
      // Low pattern plane is read on dot 261+8n, high plane on dot 263+8n.
      lineLow[slotIndex] = this.mapper
        ? this.mapper.ppuRead(lineLowAddr[slotIndex], this.spritePatternContext) & 0xff
        : 0;
    } else if (phase === 6) {
      lineHigh[slotIndex] = this.mapper
        ? this.mapper.ppuRead(lineHighAddr[slotIndex], this.spritePatternContext) & 0xff
        : 0;
    }
  }

  /** Latch the sprite-0 hit flag and the first hit position of the frame. */
  recordSprite0Hit(line, dot) {
    if (this.sprite0HitLine === null) {
      this.sprite0HitLine = line;
      this.sprite0HitDot = dot;
    }
    this.status |= 0x40; // sprite 0 hit
  }

  /**
   * Evaluate one visible pixel (x = 0..255) from the current pipeline state.
   * Returns the palette index and applies the sprite-0 hit side effect, but
   * does not write the framebuffer. Both normal rendering and the headless
   * path share this so sprite-0 timing is identical in both modes.
   */
  evaluatePixel(x) {
    let colorIndex = 0;

    if (!this.renderingEnabled()) {
      if ((this.v & 0x3f00) === 0x3f00) {
        // "Background palette hack": v points into palette RAM.
        colorIndex = this.paletteIndex(this.v & 0x1f);
      }
      return colorIndex;
    }

    const bgEnabled = (this.renderBits & 0x08) !== 0;
    const spEnabled = (this.renderBits & 0x10) !== 0;
    const showBgLeft = (this.mask & 0x02) !== 0;
    const showSpLeft = (this.mask & 0x04) !== 0;
    const fineX =
      this.fineXGlitch && this.fineXGlitch.dot === this.dot ? this.fineXGlitch.x : this.x;
    let bgPixel = 0;
    let bgPal = 0;
    if (bgEnabled && (x >= 8 || showBgLeft)) {
      const bit = 15 - (fineX & 7);
      const pixel =
        ((this.bgShiftLow >> bit) & 1) | (((this.bgShiftHigh >> bit) & 1) << 1);
      if (pixel !== 0) {
        bgPixel = pixel;
        bgPal =
          ((this.atShiftLow >> bit) & 1) | (((this.atShiftHigh >> bit) & 1) << 1);
        colorIndex = bgPal * 4 + bgPixel;
      }
    }

    if (spEnabled && (x >= 8 || showSpLeft)) {
      const lineIndex = this._lineIndex;
      const lineX = this._lineX;
      const lineAttr = this._lineAttr;
      const lineLow = this._lineLow;
      const lineHigh = this._lineHigh;
      let sprite0Opaque = false;
      let colorFound = false;
      for (let s = 0; s < 8; s++) {
        const index = lineIndex[s];
        if (index === 0xff) continue;
        const dx = x - lineX[s];
        if (dx < 0 || dx > 7) continue;
        const attr = lineAttr[s];
        const bit = (attr & 0x40) ? dx : 7 - dx;
        const pixel = ((lineLow[s] >> bit) & 1) | (((lineHigh[s] >> bit) & 1) << 1);
        if (pixel === 0) continue;
        if (s === 0 && index === 0) sprite0Opaque = true;
        if (!colorFound) {
          if (!(attr & 0x20) || bgPixel === 0) {
            colorIndex = 0x10 + (attr & 3) * 4 + pixel;
          }
          colorFound = true;
        }
      }
              // Sprite-0 hit rules (NESdev "PPU_OAM" / "PPU rendering"): only
        // opaque sprite pixel 0 over an opaque background pixel counts, the
        // left 8 pixels obey both mask bits, and x=255 never sets the flag.
        // The flag stays latched until $2002 is read or pre-render dot 1.
        if (
          sprite0Opaque &&
          bgPixel !== 0 &&
          x < 255 &&
          bgEnabled &&
          (x >= 8 || (showBgLeft && showSpLeft))
        ) {
          this.recordSprite0Hit(this.scanline, x);
        }
    }

    return colorIndex;
  }

  /**
   * Fast headless sprite-0 hit check for one visible pixel. Headless mode
   * without pixel output only needs the sprite-0 hit side effect, not the
   * final palette index, so it skips background palette and sprite colour
   * selection while keeping the hit timing identical.
   */
  checkSprite0Hit(x) {
    if (!this._lineHasSprite0) return;
    const renderBits = this.renderBits;
    if ((renderBits & 0x08) === 0 || (renderBits & 0x10) === 0) return;
    if (x >= 255) return;
    const mask = this.mask;
    if (x < 8 && ((mask & 0x02) === 0 || (mask & 0x04) === 0)) return;
    const lineIndex = this._lineIndex;
    const lineX = this._lineX;
    const lineAttr = this._lineAttr;
    const lineLow = this._lineLow;
    const lineHigh = this._lineHigh;
    let sprite0Opaque = false;
    for (let s = 0; s < 1; s++) {
      if (lineIndex[s] !== 0) continue;
      const dx = x - lineX[s];
      if (dx < 0 || dx > 7) continue;
      const attr = lineAttr[s];
      const bit = (attr & 0x40) ? dx : 7 - dx;
      const pixel = ((lineLow[s] >> bit) & 1) | (((lineHigh[s] >> bit) & 1) << 1);
      if (pixel !== 0) {
        sprite0Opaque = true;
        break;
      }
    }
    if (!sprite0Opaque) return;
    const fineX =
      this.fineXGlitch && this.fineXGlitch.dot === this.dot ? this.fineXGlitch.x : this.x;
    const bit = 15 - (fineX & 7);
    const bgPixel =
      ((this.bgShiftLow >> bit) & 1) | (((this.bgShiftHigh >> bit) & 1) << 1);
    if (bgPixel !== 0) this.recordSprite0Hit(this.scanline, x);
  }

  /** Emit one visible pixel (x = 0..255) from the current pipeline state. */
  outputPixel(x) {
    const colorIndex = this.evaluatePixel(x);
    this._framebufferEncoded = null;
    const fb = this.framebuffer;
    const rowOffset = this.scanline * SCREEN_WIDTH * 4 + x * 4;
    const offset = this.outputRgbOffset(colorIndex);
    fb[rowOffset] = EMPHASIS_RGB[offset];
    fb[rowOffset + 1] = EMPHASIS_RGB[offset + 1];
    fb[rowOffset + 2] = EMPHASIS_RGB[offset + 2];
    fb[rowOffset + 3] = 255;
  }

  // --- Immediate scanline helper (tests/debugging) --------------------------
  /**
   * Draw one complete scanline from the current v/t/x/OAM state. This is a
   * convenience helper that does not advance the dot pipeline or the loopy
   * registers; normal emulation renders through tick().
   */
  renderScanline(y) {
    const fb = this.framebuffer;
    this._framebufferEncoded = null;
    const rowOffset = y * SCREEN_WIDTH * 4;
    const bgEnabled = (this.mask & 0x08) !== 0;
    const spEnabled = (this.mask & 0x10) !== 0;
    const showBgLeft = (this.mask & 0x02) !== 0;
    const showSpLeft = (this.mask & 0x04) !== 0;
    if (!bgEnabled && !spEnabled) {
      let colorIndex = 0;
      if ((this.v & 0x3f00) === 0x3f00) {
        colorIndex = this.paletteIndex(this.v & 0x1f);
      }
      const base = this.outputRgbOffset(colorIndex);
      const r = EMPHASIS_RGB[base];
      const g = EMPHASIS_RGB[base + 1];
      const b = EMPHASIS_RGB[base + 2];
      for (let x = 0; x < SCREEN_WIDTH; x++) {
        const offset = rowOffset + x * 4;
        fb[offset] = r;
        fb[offset + 1] = g;
        fb[offset + 2] = b;
        fb[offset + 3] = 255;
      }
      return;
    }

    const bgPixel = this._renderBgPixel;
    const bgPal = this._renderBgPal;
    bgPixel.fill(0);
    bgPal.fill(0);
    if (bgEnabled) {
      const fineX = this.x & 7;
      const coarseX0 = this.v & 0x1f;
      const coarseY = (this.v >> 5) & 0x1f;
      const fineY = (this.v >> 12) & 7;
      const baseNtX = (this.v >> 10) & 1;
      const baseNtY = (this.v >> 11) & 1;
      const bgPattern = (this.ctrl & 0x10) ? 0x1000 : 0;

      let row = coarseY;
      let ntY = baseNtY;
      if (row >= 30) {
        row -= 30;
        ntY ^= 1;
      }

      const patternLow = this._renderPatternLow;
      const patternHigh = this._renderPatternHigh;
      const attrPalette = this._renderAttrPalette;
      for (let i = 0; i < 33; i++) {
        let col = coarseX0 + i;
        let ntX = baseNtX;
        if (col >= 32) {
          col -= 32;
          ntX ^= 1;
        }
        const nt = (ntY << 1) | ntX;
        const tile = this.vram[this.ntIndex((nt << 10) | (row << 5) | col)];
        const attr = this.vram[this.ntIndex((nt << 10) | 0x3c0 | ((row >> 2) << 3) | (col >> 2))];
        const shift = ((row & 2) << 1) | (col & 2);
        attrPalette[i] = (attr >> shift) & 3;
        const address = bgPattern + tile * 16 + fineY;
        patternLow[i] = this.mapper ? this.mapper.ppuRead(address) : 0;
        patternHigh[i] = this.mapper ? this.mapper.ppuRead(address + 8) : 0;
      }

      for (let x = 0; x < SCREEN_WIDTH; x++) {
        if (x < 8 && !showBgLeft) continue;
        const total = x + fineX;
        const tileIndex = total >> 3;
        const bit = 7 - (total & 7);
        const pixel =
          ((patternLow[tileIndex] >> bit) & 1) | (((patternHigh[tileIndex] >> bit) & 1) << 1);
        if (pixel !== 0) {
          bgPixel[x] = pixel;
          bgPal[x] = attrPalette[tileIndex];
        }
      }
    }

    const spriteHeight = (this.ctrl & 0x20) ? 16 : 8;
    const spPattern = (this.ctrl & 0x08) ? 0x1000 : 0;
    const spriteIndex = this._renderSpriteIndex;
    const spriteAttr = this._renderSpriteAttr;
    const spriteX = this._renderSpriteX;
    const spriteLow = this._renderSpriteLow;
    const spriteHigh = this._renderSpriteHigh;
    let activeCount = 0;
    if (spEnabled) {
      for (let i = 0; i < 64; i++) {
        const spriteY = this.oam[i * 4];
        let row = y - (spriteY + 1);
        if (row < 0 || row >= spriteHeight) continue;
        if (activeCount === 8) {
          // Overflow flag is set by the buggy full OAM scan below.
          break;
        }
        const tile = this.oam[i * 4 + 1];
        const attr = this.oam[i * 4 + 2];
        const sx = this.oam[i * 4 + 3];
        if (attr & 0x80) row = spriteHeight - 1 - row;
        let address;
        if (spriteHeight === 8) {
          address = spPattern + tile * 16 + row;
        } else {
          let tileIndex = tile & 0xfe;
          const table = (tile & 1) ? 0x1000 : 0x0000;
          if (row >= 8) {
            tileIndex += 1;
            row -= 8;
          }
          address = table + tileIndex * 16 + row;
        }
        spriteIndex[activeCount] = i;
        spriteAttr[activeCount] = attr;
        spriteX[activeCount] = sx;
        spriteLow[activeCount] = this.mapper ? this.mapper.ppuRead(address) : 0;
        spriteHigh[activeCount] = this.mapper ? this.mapper.ppuRead(address + 8) : 0;
        activeCount++;
      }
    }
    if ((bgEnabled || spEnabled) && this.spriteOverflowOnScanline(y)) this.status |= 0x20;

    for (let x = 0; x < SCREEN_WIDTH; x++) {
      let colorIndex = 0;
      const opaqueBg = bgPixel[x] !== 0;
      if (opaqueBg) colorIndex = bgPal[x] * 4 + bgPixel[x];

      if (spEnabled && activeCount > 0 && (x >= 8 || showSpLeft)) {
        let sprite0Opaque = false;
        let colorFound = false;
        for (let s = 0; s < activeCount; s++) {
          const dx = x - spriteX[s];
          if (dx < 0 || dx > 7) continue;
          const attr = spriteAttr[s];
          const bit = (attr & 0x40) ? dx : 7 - dx;
          const pixel = ((spriteLow[s] >> bit) & 1) | (((spriteHigh[s] >> bit) & 1) << 1);
          if (pixel === 0) continue;
          if (s === 0 && spriteIndex[s] === 0) sprite0Opaque = true;
          if (!colorFound) {
            if (!(attr & 0x20) || !opaqueBg) {
              colorIndex = 0x10 + (attr & 3) * 4 + pixel;
            }
            colorFound = true;
          }
        }
        if (
          sprite0Opaque &&
          opaqueBg &&
          x < 255 &&
          bgEnabled &&
          (x >= 8 || (showBgLeft && showSpLeft))
        ) {
          this.recordSprite0Hit(y, x);
        }
      }

      const offset = rowOffset + x * 4;
      const rgbOffset = this.outputRgbOffset(colorIndex);
      fb[offset] = EMPHASIS_RGB[rgbOffset];
      fb[offset + 1] = EMPHASIS_RGB[rgbOffset + 1];
      fb[offset + 2] = EMPHASIS_RGB[rgbOffset + 2];
      fb[offset + 3] = 255;
    }
  }

  saveState() {
    return {
      ctrl: this.ctrl,
      mask: this.mask,
      renderBits: this.renderBits,
      pendingRenderBits: this.pendingRenderBits,
      renderToggleDelay: this.renderToggleDelay,
      status: this.status,
      sprite0HitLine: this.sprite0HitLine,
      sprite0HitDot: this.sprite0HitDot,
      oamAddr: this.oamAddr,
      v: this.v,
      t: this.t,
      x: this.x,
      w: this.w,
      readBuffer: this.readBuffer,
      openBus: this.openBus,
      openBusDecay: this._openBusDecay,
      nmiLine: this.nmiLine,
      vblankSuppressed: this.vblankSuppressed,
      nmiSuppressed: this.nmiSuppressed,
      vblEdgeConsumed: this.vblEdgeConsumed,
      nmiCallbackPending: this.nmiCallbackPending,
      scanline: this.scanline,
      dot: this.dot,
      frame: this.frame,
      oddFrame: this.oddFrame,
      bgShiftLow: this.bgShiftLow,
      bgShiftHigh: this.bgShiftHigh,
      atShiftLow: this.atShiftLow,
      atShiftHigh: this.atShiftHigh,
      fetchTileId: this.fetchTileId,
      fetchAttrPal: this.fetchAttrPal,
      fetchTileLow: this.fetchTileLow,
      fetchTileHigh: this.fetchTileHigh,
      secondary: this.secondary,
      lineSprites: this.lineSprites,
      evalIndex: this.evalIndex,
      evalSlots: this.evalSlots,
      evalM: this.evalM,
      evalByte: this.evalByte,
      evalDone: this.evalDone,
      evalOverflow: this.evalOverflow,
      evalOverflowRemaining: this.evalOverflowRemaining,
      evalOamAddr: this.evalOamAddr,
      evalStarted: this.evalStarted,
      evalStartAddr: this.evalStartAddr,
      evalOffset: this.evalOffset,
      evalFirstSlotZero: this.evalFirstSlotZero,
      skipCoarseXIncrementDot: this.skipCoarseXIncrementDot,
      skipFineYIncrement: this.skipFineYIncrement,
      earlyNametableOverride: this.earlyNametableOverride,
      earlyCoarseXOverride: this.earlyCoarseXOverride,
      fineXGlitch: this.fineXGlitch,
      ppuAddrGlitch: this.ppuAddrGlitch,
      oamDecayTimers: Array.from(this.oamDecayTimers),
      vram: Array.from(this.vram),
      palette: Array.from(this.palette),
      oam: Array.from(this.oam),
      framebuffer: this._framebufferEncoded ?? (this._framebufferEncoded = encodeFramebuffer(this.framebuffer)),
    };
  }

  loadState(state) {
    this.ctrl = state.ctrl;
    this._mask = state.mask & 0xff;
    this.renderBits = state.renderBits ?? (this._mask & 0x18);
    this.pendingRenderBits = state.pendingRenderBits ?? this.renderBits;
    this.renderToggleDelay = state.renderToggleDelay ?? 0;
    this.status = state.status;
    this.sprite0HitLine = state.sprite0HitLine ?? null;
    this.sprite0HitDot = state.sprite0HitDot ?? null;
    this.oamAddr = state.oamAddr;
    this.v = state.v;
    this.t = state.t;
    this.x = state.x;
    this.w = state.w;
    this.readBuffer = state.readBuffer;
    this._openBus = (state.openBus ?? 0) & 0xff;
    this._openBusDecay = state.openBusDecay ?? 0;
    this.nmiLine = state.nmiLine;
    this.vblankSuppressed = state.vblankSuppressed ?? false;
    this.nmiSuppressed = state.nmiSuppressed ?? false;
    this.vblEdgeConsumed = state.vblEdgeConsumed ?? false;
    this.nmiCallbackPending = state.nmiCallbackPending ?? false;
    this.scanline = state.scanline;
    this.dot = state.dot;
    this.frame = state.frame;
    this.oddFrame = state.oddFrame;
    this.bgShiftLow = state.bgShiftLow ?? 0;
    this.bgShiftHigh = state.bgShiftHigh ?? 0;
    this.atShiftLow = state.atShiftLow ?? 0;
    this.atShiftHigh = state.atShiftHigh ?? 0;
    this.fetchTileId = state.fetchTileId ?? 0;
    this.fetchAttrPal = state.fetchAttrPal ?? 0;
    this.fetchTileLow = state.fetchTileLow ?? 0;
    this.fetchTileHigh = state.fetchTileHigh ?? 0;
    this.secondary = Array.isArray(state.secondary) ? state.secondary : null;
    this.lineSprites = Array.isArray(state.lineSprites) ? state.lineSprites : null;
    this.evalIndex = state.evalIndex ?? 64;
    this.evalSlots = state.evalSlots ?? 0;
    this.evalM = state.evalM ?? 0;
    this.evalByte = state.evalByte ?? 0;
    this.evalDone = state.evalDone ?? true;
    this.evalOverflow = state.evalOverflow ?? false;
    this.evalOverflowRemaining = state.evalOverflowRemaining ?? 0;
    this.evalStarted = state.evalStarted ?? false;
    this.evalStartAddr = state.evalStartAddr ?? 0;
    this.evalOffset = state.evalOffset ?? (this.evalStartAddr & 3);
    this.evalFirstSlotZero = state.evalFirstSlotZero ?? false;
    this.evalOamAddr =
      state.evalOamAddr ?? ((this.evalIndex * 4 + this.evalOffset + this.evalM) & 0xff);
    this.skipCoarseXIncrementDot = state.skipCoarseXIncrementDot ?? -1;
    this.skipFineYIncrement = state.skipFineYIncrement ?? false;
    this.earlyNametableOverride = state.earlyNametableOverride ?? null;
    this.earlyCoarseXOverride = state.earlyCoarseXOverride ?? null;
    this.fineXGlitch = state.fineXGlitch ?? null;
    this.ppuAddrGlitch = state.ppuAddrGlitch ?? null;
    this._oamDecayBatch = false;
    this._oamDecayPending = 0;
    this._oamDecayPendingRow = 0;
    this._oamDecaySaturatedRow = -1;
    this.oamDecayTimers.fill(0);
    if (Array.isArray(state.oamDecayTimers)) {
      for (let i = 0; i < 32 && i < state.oamDecayTimers.length; i++) {
        this.oamDecayTimers[i] = Math.max(0, Math.min(OAM_DECAY_DOTS, Number(state.oamDecayTimers[i]) || 0));
      }
    }
    this._oamDecayDirty = true;
    if (state.vram) this.vram.set(state.vram);
    if (state.palette) this.palette.set(state.palette);
    if (state.oam) this.oam.set(state.oam);
    if (state.framebuffer !== undefined) decodeFramebuffer(state.framebuffer, this.framebuffer);
    this._framebufferEncoded = null;
  }

  /** Save-state version 2 extras: OAM decay cache flags and sprite-0 latch. */
  saveStateV2() {
    return {
      oamDecayDirty: this._oamDecayDirty,
      oamDecaySaturatedRow: this._oamDecaySaturatedRow,
      oamDecayBatch: this._oamDecayBatch,
      oamDecayPending: this._oamDecayPending,
      oamDecayPendingRow: this._oamDecayPendingRow,
      lineHasSprite0: this._lineHasSprite0,
      totalDots: this.totalDots,
    };
  }

  /** Restore version 2 extras; null (legacy v1 state) resets caches only. */
  loadStateV2(state) {
    if (!state) {
      this.totalDots = 0;
      this._oamDecayDirty = true;
      this._oamDecaySaturatedRow = -1;
      this._oamDecayBatch = false;
      this._oamDecayPending = 0;
      this._oamDecayPendingRow = 0;
      let hasSprite0 = false;
      hasSprite0 = this._lineIndex[0] === 0;
      this._lineHasSprite0 = hasSprite0;
      return;
    }
    this._oamDecayDirty = state.oamDecayDirty !== false;
    this._oamDecaySaturatedRow = Number.isFinite(state.oamDecaySaturatedRow)
      ? Math.max(-1, Math.min(31, Math.trunc(state.oamDecaySaturatedRow)))
      : -1;
    this._oamDecayBatch = !!state.oamDecayBatch;
    this._oamDecayPending = Number.isFinite(state.oamDecayPending)
      ? Math.max(0, Math.trunc(state.oamDecayPending))
      : 0;
    this._oamDecayPendingRow = Number.isFinite(state.oamDecayPendingRow)
      ? Math.max(0, Math.min(31, Math.trunc(state.oamDecayPendingRow)))
      : 0;
    if (typeof state.lineHasSprite0 === 'boolean') {
      this._lineHasSprite0 = state.lineHasSprite0;
    }
    this.totalDots = Number.isFinite(state.totalDots)
      ? Math.max(0, Math.trunc(state.totalDots))
      : 0;
  }
}
