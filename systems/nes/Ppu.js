/**
 * PolyCore – NES 2C02 PPU.
 *
 * Timing:
 * - 341 dots per scanline, 262 scanlines per NTSC frame (89342 dots).
 * - Scanlines 0-239 are visible, 241 is the vblank start (flag + NMI at
 *   dot 1), scanline 261 is the pre-render line (flags cleared at dot 1).
 * - Rendering is done per scanline at dot 0 using the loopy v/t/x scroll
 *   registers, which are updated at the same dots as on real hardware
 *   (coarse X at 8, coarse Y + fine Y at 256, horizontal copy at 257,
 *   vertical copy at 280-304 of the pre-render line). Mid-scanline register
 *   changes and the per-dot background fetch pipeline are not modelled.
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

// Minimal base64 helpers so the rendered framebuffer fits into save states
// (as a plain array of 245,760 bytes it would blow the browser storage quota).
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

export class Ppu {
  /**
   * @param {{mapper?: object, mirroring?: string, timing?: object}} [options]
   */
  constructor(options = {}) {
    this.mapper = options.mapper ?? null;
    this.mirroring = options.mirroring ?? 'horizontal';
    this.timing = options.timing ?? NTSC_TIMING;
    this.framebuffer = new Uint8Array(SCREEN_WIDTH * SCREEN_HEIGHT * 4);
    this.vram = new Uint8Array(0x1000); // 4 KiB nametable RAM
    this.palette = new Uint8Array(32);
    this.oam = new Uint8Array(256);
    /** @type {(() => void) | null} called on the rising edge of the NMI line */
    this.onNmi = null;
    this.reset();
  }

  reset() {
    this.ctrl = 0;
    this.mask = 0;
    this.status = 0;
    this.oamAddr = 0;
    this.v = 0; // current VRAM address (15 bits)
    this.t = 0; // temporary VRAM address (15 bits)
    this.x = 0; // fine X scroll (3 bits)
    this.w = 0; // write toggle for $2005/$2006
    this.readBuffer = 0;
    this.openBus = 0;
    this.nmiLine = false;
    this.scanline = 0;
    this.dot = 0;
    this.frame = 0;
    this.oddFrame = false;
  }

  setMapper(mapper) {
    this.mapper = mapper;
  }

  setMirroring(mirroring) {
    this.mirroring = mirroring;
  }

  renderingEnabled() {
    return (this.mask & 0x18) !== 0;
  }

  /** Map a nametable address ($2000-$3EFF) to an index in the 4 KiB VRAM. */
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
      default: // single-screen
        return offset;
    }
  }

  /** Palette RAM index with $3F10/$14/$18/$1C mirroring. */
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

  ppuBusRead(address) {
    address &= 0x3fff;
    if (address < 0x2000) return this.mapper ? this.mapper.ppuRead(address) : 0;
    if (address < 0x3f00) return this.vram[this.ntIndex(address)];
    return this.paletteRead(address);
  }

  ppuBusWrite(address, value) {
    address &= 0x3fff;
    if (address < 0x2000) {
      if (this.mapper) this.mapper.ppuWrite(address, value);
    } else if (address < 0x3f00) {
      this.vram[this.ntIndex(address)] = value & 0xff;
    } else {
      this.paletteWrite(address, value);
    }
  }

  updateNmi() {
    const line = (this.status & 0x80) !== 0 && (this.ctrl & 0x80) !== 0;
    if (line && !this.nmiLine) {
      this.nmiLine = true;
      if (this.onNmi) this.onNmi();
    } else if (!line) {
      this.nmiLine = false;
    }
  }

  /** CPU read from $2000-$2007 (already mirrored to 0-7). */
  readReg(reg) {
    reg &= 7;
    switch (reg) {
      case 2: {
        const result = (this.status & 0xe0) | (this.openBus & 0x1f);
        this.status &= ~0x80;
        this.w = 0;
        this.openBus = result;
        this.updateNmi();
        return result;
      }
      case 4: {
        const result = this.oam[this.oamAddr];
        this.openBus = result;
        return result;
      }
      case 7: {
        const address = this.v & 0x3fff;
        let value;
        if (address >= 0x3f00) {
          value = this.paletteRead(address);
          this.readBuffer = this.ppuBusRead(address - 0x1000);
        } else {
          value = this.readBuffer;
          this.readBuffer = this.ppuBusRead(address);
        }
        this.v = (this.v + ((this.ctrl & 0x04) ? 32 : 1)) & 0x7fff;
        this.openBus = value;
        return value;
      }
      default:
        // Write-only registers return open bus.
        return this.openBus;
    }
  }

  /** CPU write to $2000-$2007 (already mirrored to 0-7). */
  writeReg(reg, value) {
    value &= 0xff;
    reg &= 7;
    this.openBus = value;
    switch (reg) {
      case 0:
        this.ctrl = value;
        this.t = (this.t & ~0x0c00) | ((value & 0x03) << 10);
        this.updateNmi();
        break;
      case 1:
        this.mask = value;
        break;
      case 3:
        this.oamAddr = value;
        break;
      case 4:
        this.oam[this.oamAddr] = value;
        this.oamAddr = (this.oamAddr + 1) & 0xff;
        break;
      case 5:
        if (this.w === 0) {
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
          this.w = 1;
        } else {
          this.t = (this.t & 0x7f00) | value;
          this.v = this.t;
          this.w = 0;
        }
        break;
      case 7:
        this.ppuBusWrite(this.v & 0x3fff, value);
        this.v = (this.v + ((this.ctrl & 0x04) ? 32 : 1)) & 0x7fff;
        break;
      default:
        break;
    }
  }

  // --- Loopy scroll helpers -------------------------------------------------
  incrementCoarseX() {
    if ((this.v & 0x001f) === 31) {
      this.v &= ~0x001f;
      this.v ^= 0x0400;
    } else {
      this.v = (this.v + 1) & 0x7fff;
    }
  }

  incrementFineY() {
    if ((this.v & 0x7000) !== 0x7000) {
      this.v = (this.v + 0x1000) & 0x7fff;
    } else {
      this.v &= ~0x7000;
      this.incrementCoarseY();
    }
  }

  incrementCoarseY() {
    if ((this.v & 0x03e0) === 0x03e0) {
      this.v &= ~0x03e0;
      this.v ^= 0x0800;
    } else {
      this.v = (this.v + 0x0020) & 0x7fff;
    }
  }

  copyHorizontal() {
    this.v = (this.v & ~0x041f) | (this.t & 0x041f);
  }

  copyVertical() {
    this.v = (this.v & ~0x7be0) | (this.t & 0x7be0);
  }

  // --- Timing ---------------------------------------------------------------
  stepDots(count) {
    for (let i = 0; i < count; i++) this.tick();
  }

  tick() {
    const preRender = this.timing.scanlinesPerFrame - 1;
    if (this.scanline < 240 && this.dot === 0) {
      this.renderScanline(this.scanline);
    }

    if (this.scanline === 241 && this.dot === 1) {
      this.status |= 0x80;
      this.updateNmi();
    }

    if (this.scanline === preRender) {
      if (this.dot === 1) {
        this.status &= ~0xe0; // clear vblank, sprite 0 hit, sprite overflow
        this.updateNmi();
      }
      if (this.renderingEnabled()) {
        if (this.dot === 256) this.incrementFineY();
        if (this.dot === 257) this.copyHorizontal();
        if (this.dot >= 280 && this.dot <= 304) this.copyVertical();
      }
    } else if (this.scanline < 240 && this.renderingEnabled()) {
      if (this.dot === 8) this.incrementCoarseX();
      if (this.dot === 256) this.incrementFineY();
      if (this.dot === 257) this.copyHorizontal();
    }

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
      this.scanline === preRender &&
      this.dot === 340 &&
      this.oddFrame &&
      this.renderingEnabled()
    ) {
      // Odd frames with rendering enabled are one dot shorter.
      this.dot = 0;
      this.scanline = 0;
      this.oddFrame = !this.oddFrame;
      this.frame++;
    }
  }

  // --- Rendering ------------------------------------------------------------
  renderScanline(y) {
    const fb = this.framebuffer;
    const rowOffset = y * SCREEN_WIDTH * 4;
    const bgEnabled = (this.mask & 0x08) !== 0;
    const spEnabled = (this.mask & 0x10) !== 0;
    const showBgLeft = (this.mask & 0x02) !== 0;
    const showSpLeft = (this.mask & 0x04) !== 0;
    const greyscaleMask = (this.mask & 0x01) ? 0x30 : 0x3f;
    const palette = this.palette;
    const rgb = NES_PALETTE_RGB;

    if (!bgEnabled && !spEnabled) {
      let colorIndex = 0;
      if ((this.v & 0x3f00) === 0x3f00) {
        // "Background palette hack": v points into palette RAM.
        colorIndex = this.paletteIndex(this.v & 0x1f);
      }
      const color = palette[colorIndex] & greyscaleMask;
      const r = rgb[color * 3];
      const g = rgb[color * 3 + 1];
      const b = rgb[color * 3 + 2];
      for (let x = 0; x < SCREEN_WIDTH; x++) {
        const offset = rowOffset + x * 4;
        fb[offset] = r;
        fb[offset + 1] = g;
        fb[offset + 2] = b;
        fb[offset + 3] = 255;
      }
      return;
    }

    // Background tile fetch for this scanline using loopy v (and fine X).
    const bgPixel = new Uint8Array(SCREEN_WIDTH); // 0 = transparent
    const bgPal = new Uint8Array(SCREEN_WIDTH);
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

      const patternLow = new Uint8Array(33);
      const patternHigh = new Uint8Array(33);
      const attrPalette = new Uint8Array(33);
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

    // Sprite evaluation for this scanline (first 8 sprites in OAM order).
    const spriteHeight = (this.ctrl & 0x20) ? 16 : 8;
    const spPattern = (this.ctrl & 0x08) ? 0x1000 : 0;
    const activeSprites = [];
    if (spEnabled) {
      for (let i = 0; i < 64; i++) {
        const spriteY = this.oam[i * 4];
        let row = y - (spriteY + 1);
        if (row < 0 || row >= spriteHeight) continue;
        if (activeSprites.length === 8) {
          this.status |= 0x20;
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
        activeSprites.push({
          index: i,
          attr,
          sx,
          low: this.mapper ? this.mapper.ppuRead(address) : 0,
          high: this.mapper ? this.mapper.ppuRead(address + 8) : 0,
        });
      }
    }

    for (let x = 0; x < SCREEN_WIDTH; x++) {
      let colorIndex = 0;
      const opaqueBg = bgPixel[x] !== 0;
      if (opaqueBg) colorIndex = bgPal[x] * 4 + bgPixel[x];

      if (spEnabled && activeSprites.length > 0 && (x >= 8 || showSpLeft)) {
        for (let s = 0; s < activeSprites.length; s++) {
          const sprite = activeSprites[s];
          const dx = x - sprite.sx;
          if (dx < 0 || dx > 7) continue;
          const bit = (sprite.attr & 0x40) ? dx : 7 - dx;
          const pixel =
            ((sprite.low >> bit) & 1) | (((sprite.high >> bit) & 1) << 1);
          if (pixel === 0) continue;
          if (
            sprite.index === 0 &&
            opaqueBg &&
            x < 255 &&
            bgEnabled &&
            (x >= 8 || (showBgLeft && showSpLeft))
          ) {
            this.status |= 0x40; // sprite 0 hit
          }
          if (!(sprite.attr & 0x20) || !opaqueBg) {
            colorIndex = 0x10 + (sprite.attr & 3) * 4 + pixel;
          }
          break;
        }
      }

      const color = palette[colorIndex] & greyscaleMask;
      const offset = rowOffset + x * 4;
      fb[offset] = rgb[color * 3];
      fb[offset + 1] = rgb[color * 3 + 1];
      fb[offset + 2] = rgb[color * 3 + 2];
      fb[offset + 3] = 255;
    }
  }

  saveState() {
    return {
      ctrl: this.ctrl,
      mask: this.mask,
      status: this.status,
      oamAddr: this.oamAddr,
      v: this.v,
      t: this.t,
      x: this.x,
      w: this.w,
      readBuffer: this.readBuffer,
      openBus: this.openBus,
      nmiLine: this.nmiLine,
      scanline: this.scanline,
      dot: this.dot,
      frame: this.frame,
      oddFrame: this.oddFrame,
      vram: Array.from(this.vram),
      palette: Array.from(this.palette),
      oam: Array.from(this.oam),
      framebuffer: bytesToBase64(this.framebuffer),
    };
  }

  loadState(state) {
    this.ctrl = state.ctrl;
    this.mask = state.mask;
    this.status = state.status;
    this.oamAddr = state.oamAddr;
    this.v = state.v;
    this.t = state.t;
    this.x = state.x;
    this.w = state.w;
    this.readBuffer = state.readBuffer;
    this.openBus = state.openBus;
    this.nmiLine = state.nmiLine;
    this.scanline = state.scanline;
    this.dot = state.dot;
    this.frame = state.frame;
    this.oddFrame = state.oddFrame;
    if (state.vram) this.vram.set(state.vram);
    if (state.palette) this.palette.set(state.palette);
    if (state.oam) this.oam.set(state.oam);
    if (typeof state.framebuffer === 'string') {
      const fb = base64ToBytes(state.framebuffer);
      if (fb.length !== this.framebuffer.length) throw new Error('Invalid PPU framebuffer in save state');
      this.framebuffer.set(fb);
    } else if (state.framebuffer !== undefined) {
      throw new Error('Invalid PPU framebuffer in save state');
    }
  }
}
