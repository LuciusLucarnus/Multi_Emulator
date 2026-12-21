// Sega Master System / Game Gear VDP.
// Modes 0-3 (TMS9918-compatible) and Mode 4, 16 KiB VRAM, 32-colour CRAM
// (2 x 16 palettes; Game Gear stores 12-bit colours in 64 CRAM bytes).
// NTSC: 262 lines x 342 dots, 228 CPU cycles per line (1 CPU cycle = 1.5 dots).
// Rendered framebuffer: SMS 256x192, Game Gear 160x144 crop (x=48,y=24).

export class Vdp {
  constructor(options = {}) {
    this.model = options.model === 'gg' ? 'gg' : 'sms';
    this.gg = this.model === 'gg';
    this.pal = options.region === 'pal' ? 'pal' : 'ntsc';
    this.linesPerFrame = this.pal === 'pal' ? 313 : 262;
    this.dotsPerLine = 342;
    this.activeLines = 192;
    this.width = this.gg ? 160 : 256;
    this.height = this.gg ? 144 : 192;
    this.framebuffer = new Uint8ClampedArray(this.width * this.height * 4);
    this.lineColors = new Uint32Array(256);
    this.vram = new Uint8Array(16384);
    this.cram = new Uint8Array(64);
    this.regs = new Uint8Array(16);
    this.reset();
  }

  reset() {
    this.vram.fill(0);
    this.cram.fill(0);
    this.regs.fill(0);
    this.framebuffer.fill(0);
    this.address = 0;
    this.code = 0;
    this.toggle = false;
    this.controlFirst = 0;
    this.readBuffer = 0;
    this.framePending = false;
    this.linePending = false;
    this.overflowFlag = false;
    this.collisionFlag = false;
    this.lineCounter = 0;
    this.scrollYLatch = 0;
    this.frame = 0;
    this.line = 0;
    this.dot = 0;
    this.dotAcc = 0;
    this.framesRendered = 0;
  }

  // ---- timing ----
  startLine() {
    if (this.line === 0) this.scrollYLatch = this.regs[9];
    if (this.line === this.activeLines) this.framePending = true;
    if (this.line <= this.activeLines) {
      if (this.lineCounter === 0) {
        this.linePending = true;
        this.lineCounter = this.regs[10];
      } else {
        this.lineCounter--;
      }
    } else {
      this.lineCounter = this.regs[10];
    }
  }

  stepMasterDots(dots) {
    let remaining = dots;
    while (remaining-- > 0) {
      if (this.dot === 0) this.startLine();
      if (this.dot === 256 && this.line < this.activeLines) {
        this.renderLine(this.line);
      }
      this.dot++;
      if (this.dot >= this.dotsPerLine) {
        this.dot = 0;
        this.line++;
        if (this.line >= this.linesPerFrame) {
          this.line = 0;
          this.frame++;
          this.framesRendered++;
        }
      }
    }
  }

  // Advance by CPU T-states (2 CPU cycles = 3 master dots).
  stepCpuCycles(cycles) {
    const total = this.dotAcc + cycles * 3;
    const dots = total >> 1;
    this.dotAcc = total & 1;
    if (dots > 0) this.stepMasterDots(dots);
  }

  irqPending() {
    return !!((this.framePending && (this.regs[1] & 0x20)) ||
              (this.linePending && (this.regs[0] & 0x10)));
  }

  // ---- I/O ports ----
  writeControl(value) {
    value &= 0xff;
    if (!this.toggle) {
      this.controlFirst = value;
      this.toggle = true;
      return;
    }
    this.toggle = false;
    const code = (value >> 6) & 3;
    if (code === 2) {
      const reg = value & 0x0f;
      if (reg < 11) this.regs[reg] = this.controlFirst;
      return;
    }
    this.code = code;
    this.address = (((value & 0x3f) << 8) | this.controlFirst) & 0x3fff;
    if (code === 0) this.readBuffer = this.vram[this.address];
  }

  readStatus() {
    const v = (this.framePending ? 0x80 : 0) | (this.overflowFlag ? 0x40 : 0) | (this.collisionFlag ? 0x20 : 0);
    this.framePending = false;
    this.overflowFlag = false;
    this.collisionFlag = false;
    this.linePending = false;
    this.toggle = false;
    return v;
  }

  readData() {
    const v = this.readBuffer;
    this.address = (this.address + 1) & 0x3fff;
    this.readBuffer = this.vram[this.address];
    this.toggle = false;
    return v;
  }

  writeData(value) {
    value &= 0xff;
    if (this.code === 3) {
      const mask = this.gg ? 0x3f : 0x1f;
      const a = this.address & mask;
      this.cram[a] = this.gg ? value : (value & 0x3f);
      this.address = (this.address & ~mask) | ((a + 1) & mask);
    } else {
      const a = this.address & 0x3fff;
      this.vram[a] = value;
      this.readBuffer = value;
      this.address = (a + 1) & 0x3fff;
    }
    this.toggle = false;
  }

  // ---- counters ----
  vCounter() {
    const l = this.line;
    if (this.pal === 'pal') return l & 0xff;
    return l <= 0xda ? l : l - 6;
  }
  hCounter() {
    return (this.dot >> 1) & 0xff;
  }

  // ---- palette ----
  colorRGB(index) {
    index &= 31;
    if (this.gg) {
      const e = this.cram[(index * 2) & 63];
      const o = this.cram[(index * 2 + 1) & 63];
      const r = (e & 0x0f) * 17;
      const g = ((e >> 4) & 0x0f) * 17;
      const b = (o & 0x0f) * 17;
      return (r << 16) | (g << 8) | b;
    }
    const raw = this.cram[index] & 0x3f;
    const r = (raw & 3) * 85;
    const g = ((raw >> 2) & 3) * 85;
    const b = ((raw >> 4) & 3) * 85;
    return (r << 16) | (g << 8) | b;
  }

  writePixel(destX, destY, rgb) {
    const i = (destY * this.width + destX) * 4;
    const fb = this.framebuffer;
    fb[i] = (rgb >> 16) & 0xff;
    fb[i + 1] = (rgb >> 8) & 0xff;
    fb[i + 2] = rgb & 0xff;
    fb[i + 3] = 255;
  }

  renderLine(y) {
    const colors = this.lineColors;
    const displayOn = (this.regs[1] & 0x40) !== 0;
    const backdrop = 16 + (this.regs[7] & 0x0f);
    const m4 = (this.regs[0] & 0x04) !== 0;
    const m3 = (this.regs[0] & 0x02) !== 0;
    const m2 = (this.regs[1] & 0x08) !== 0;
    const m1 = (this.regs[1] & 0x10) !== 0;

    if (!displayOn) {
      const rgb = this.colorRGB(backdrop);
      colors.fill(rgb);
    } else if (m4) {
      this.renderMode4(y, colors, backdrop);
    } else {
      const mode = m3 ? 3 : m2 ? 2 : m1 ? 1 : 0;
      if (mode === 0) this.renderMode0(y, colors, backdrop);
      else if (mode === 1) this.renderMode1(y, colors, backdrop);
      else if (mode === 2) this.renderMode2(y, colors, backdrop);
      else this.renderMode3(y, colors, backdrop);
    }

    const fb = this.framebuffer;
    if (this.gg) {
      if (y < 24 || y >= 168) return;
      const destRow = y - 24;
      for (let x = 48; x < 208; x++) {
        const rgb = colors[x];
        const i = (destRow * 160 + (x - 48)) * 4;
        fb[i] = (rgb >> 16) & 0xff; fb[i + 1] = (rgb >> 8) & 0xff; fb[i + 2] = rgb & 0xff; fb[i + 3] = 255;
      }
    } else {
      for (let x = 0; x < 256; x++) {
        const rgb = colors[x];
        const i = (y * 256 + x) * 4;
        fb[i] = (rgb >> 16) & 0xff; fb[i + 1] = (rgb >> 8) & 0xff; fb[i + 2] = rgb & 0xff; fb[i + 3] = 255;
      }
    }
  }

  // ---- Mode 4 ----
  renderMode4(y, colors, backdrop) {
    const vram = this.vram, regs = this.regs;
    const satBase = (regs[5] & 0x7e) << 7;
    const nameBase = (regs[2] & 0x0e) << 10;
    const scrollX = regs[8];
    const scrollY = this.scrollYLatch;
    const reg0 = regs[0], reg1 = regs[1];
    const zoom = (reg1 & 0x01) ? 2 : 1;
    const baseHeight = (reg1 & 0x02) ? 16 : 8;
    const height = baseHeight * zoom;
    const hideLeft = (reg0 & 0x20) !== 0;
    const ec = (reg0 & 0x08) ? 8 : 0;
    const spritePatternBase = (regs[6] & 0x04) ? 0x2000 : 0;
    const backdropRgb = this.colorRGB(backdrop);

    // Sprite evaluation: 64 sprites, terminator Y=$D0, 8 per scanline, 9th sets overflow.
    const sprites = [];
    let overflow = false;
    for (let i = 0; i < 64; i++) {
      const sy = vram[(satBase + i) & 0x3fff];
      if (sy === 0xd0) break;
      const top = sy + 1;
      if (y >= top && y < top + height) {
        if (sprites.length >= 8) { overflow = true; break; }
        const xAttr = vram[(satBase + 0x80 + i * 2) & 0x3fff];
        const tileAttr = vram[(satBase + 0x81 + i * 2) & 0x3fff];
        const row = (y - top) / zoom | 0;
        let tile = tileAttr;
        let rowInTile = row;
        if (baseHeight === 16) {
          tile = (tileAttr & 0xfe) + (row >= 8 ? 1 : 0);
          rowInTile = row & 7;
        }
        const addr = spritePatternBase + tile * 32 + rowInTile * 4;
        sprites.push({
          startX: xAttr - ec, addr, zoom,
          planes: [vram[addr & 0x3fff], vram[(addr + 1) & 0x3fff], vram[(addr + 2) & 0x3fff], vram[(addr + 3) & 0x3fff]]
        });
      }
    }
    if (overflow) this.overflowFlag = true;

    let collision = false;
    for (let x = 0; x < 256; x++) {
      if (hideLeft && x < 8) { colors[x] = backdropRgb; continue; }

      // Background tile lookup
      const sx = ((reg0 & 0x40) && y < 16) ? 0 : scrollX;
      const sy = ((reg0 & 0x80) && x >= 192) ? 0 : scrollY;
      const wx = (x + sx) & 0xff;
      const wy = (y + sy) % 224;
      const col = wx >> 3, row = wy >> 3;
      const fineX = wx & 7, fineY = wy & 7;
      const ntAddr = (nameBase + ((row * 32 + col) * 2)) & 0x3fff;
      const low = vram[ntAddr];
      const high = vram[(ntAddr + 1) & 0x3fff];
      const tileIndex = low | ((high & 1) << 8);
      const hflip = high & 2, vflip = high & 4;
      const cpt = (high >> 3) & 1;
      const prio = (high & 0x10) !== 0;
      const srcY = vflip ? 7 - fineY : fineY;
      const pAddr = (tileIndex * 32 + srcY * 4) & 0x3fff;
      const bit = hflip ? fineX : 7 - fineX;
      let bgColour = ((vram[pAddr] >> bit) & 1) |
        (((vram[(pAddr + 1) & 0x3fff] >> bit) & 1) << 1) |
        (((vram[(pAddr + 2) & 0x3fff] >> bit) & 1) << 2) |
        (((vram[(pAddr + 3) & 0x3fff] >> bit) & 1) << 3);

      // Sprites at this pixel (first opaque wins, further opaque pixels collide).
      let sprColour = 0;
      let sprOpaque = false;
      for (let s = 0; s < sprites.length; s++) {
        const sp = sprites[s];
        const dx = x - sp.startX;
        if (dx < 0) continue;
        const srcX = sp.zoom === 2 ? dx >> 1 : dx;
        if (srcX > 7) continue;
        const b = 7 - srcX;
        const colr = ((sp.planes[0] >> b) & 1) |
          (((sp.planes[1] >> b) & 1) << 1) |
          (((sp.planes[2] >> b) & 1) << 2) |
          (((sp.planes[3] >> b) & 1) << 3);
        if (colr !== 0) {
          if (sprOpaque) collision = true;
          else { sprOpaque = true; sprColour = colr; }
        }
      }

      let cramIndex;
      if (bgColour !== 0) {
        if (sprOpaque && !prio) cramIndex = 16 + sprColour;
        else cramIndex = (cpt ? 16 : 0) + bgColour;
      } else if (sprOpaque) {
        cramIndex = 16 + sprColour;
      } else {
        cramIndex = backdrop;
      }
      colors[x] = this.colorRGB(cramIndex);
    }
    if (collision) this.collisionFlag = true;
  }

  // ---- TMS9918 modes 0-3 ----
  tmsBases() {
    const regs = this.regs;
    return {
      nameBase: (regs[2] & 0x0e) << 10,
      colorBase: ((regs[3] & 0xff) << 6) & 0x3fff,
      patternBase: (regs[4] & 0x07) << 11,
      satBase: (regs[5] & 0x7f) << 7,
      spritePatternBase: (regs[6] & 0x07) << 11
    };
  }

  // TMS sprites: 32 sprites, 4 per line limit, 8x8 or 16x16, early clock.
  evalTmsSprites(y, size16) {
    const vram = this.vram;
    const satBase = this.tmsBases().satBase;
    const sprites = [];
    let overflow = false;
    const h = size16 ? 16 : 8;
    for (let i = 0; i < 32; i++) {
      const base = (satBase + i * 4) & 0x3fff;
      const sy = vram[base];
      if (sy === 0xd0) break;
      const top = sy + 1;
      if (y >= top && y < top + h) {
        if (sprites.length >= 4) { overflow = true; break; }
        const xAttr = vram[(base + 1) & 0x3fff];
        const pattern = vram[(base + 2) & 0x3fff];
        const attr = vram[(base + 3) & 0x3fff];
        sprites.push({
          startX: xAttr - ((attr & 0x80) ? 32 : 0),
          pattern,
          colour: attr & 0x0f,
          row: y - top,
          size16
        });
      }
    }
    if (overflow) this.overflowFlag = true;
    return sprites;
  }

  tmsSpritePixel(sprites, x, size16) {
    const vram = this.vram;
    const spb = this.tmsBases().spritePatternBase;
    let result = 0, found = false;
    for (let s = 0; s < sprites.length; s++) {
      const sp = sprites[s];
      const dx = x - sp.startX;
      if (dx < 0 || dx >= (size16 ? 16 : 8)) continue;
      let pat = sp.pattern, row = sp.row;
      if (size16) {
        const basePat = sp.pattern & 0xfc;
        pat = basePat + (row >= 8 ? 2 : 0) + (dx >= 8 ? 1 : 0);
        row &= 7;
      }
      const byte = vram[(spb + pat * 8 + row) & 0x3fff];
      const bit = (byte >> (7 - (dx & 7))) & 1;
      if (bit && sp.colour !== 0) {
        if (found) this.collisionFlag = true;
        else { found = true; result = sp.colour; }
      }
    }
    return result;
  }

  renderMode0(y, colors, backdrop) {
    const vram = this.vram;
    const { nameBase, colorBase, patternBase } = this.tmsBases();
    const size16 = (this.regs[1] & 0x02) !== 0;
    const sprites = this.evalTmsSprites(y, size16);
    const backdropRgb = this.colorRGB(backdrop);
    const row = y >> 3, fineY = y & 7;
    for (let x = 0; x < 256; x++) {
      const col = x >> 3, name = vram[(nameBase + row * 32 + col) & 0x3fff];
      const p = vram[(patternBase + name * 8 + fineY) & 0x3fff];
      const ct = vram[(colorBase + (name >> 3)) & 0x3fff];
      const nib = (p >> (7 - (x & 7))) & 1 ? (ct >> 4) & 0x0f : ct & 0x0f;
      let cram;
      const spr = this.tmsSpritePixel(sprites, x, size16);
      if (spr !== 0) cram = 16 + spr;
      else if (nib === 0) cram = backdrop;
      else cram = nib;
      colors[x] = cram === backdrop ? backdropRgb : this.colorRGB(cram);
    }
    if (sprites.length > 4) this.overflowFlag = true;
  }

  renderMode1(y, colors, backdrop) {
    const vram = this.vram;
    const { nameBase, patternBase } = this.tmsBases();
    const backdropRgb = this.colorRGB(backdrop);
    const fg = (this.regs[7] >> 4) & 0x0f;
    const row = y >> 3, fineY = y & 7;
    for (let x = 0; x < 256; x++) {
      if (x < 8 || x >= 248) { colors[x] = backdropRgb; continue; }
      const rel = x - 8;
      const col = (rel / 6) | 0, px = rel % 6;
      const ch = vram[(nameBase + row * 40 + col) & 0x3fff];
      const p = vram[(patternBase + ch * 8 + fineY) & 0x3fff];
      const bit = (p >> (5 - px)) & 1;
      colors[x] = (bit && fg !== 0) ? this.colorRGB(fg) : backdropRgb;
    }
  }

  renderMode2(y, colors, backdrop) {
    const vram = this.vram;
    const regs = this.regs;
    const nameBase = (regs[2] & 0x0e) << 10;
    const patternBase = (regs[4] & 0x04) ? 0x2000 : 0;
    const colorBase = (regs[3] & 0x80) ? 0x2000 : 0;
    const size16 = (regs[1] & 0x02) !== 0;
    const sprites = this.evalTmsSprites(y, size16);
    const backdropRgb = this.colorRGB(backdrop);
    const row = y >> 3, fineY = y & 7, group = row >> 3;
    for (let x = 0; x < 256; x++) {
      const col = x >> 3, name = vram[(nameBase + row * 32 + col) & 0x3fff];
      const p = vram[(patternBase + group * 0x800 + name * 8 + fineY) & 0x3fff];
      const ct = vram[(colorBase + group * 0x800 + name * 8 + fineY) & 0x3fff];
      const nib = (p >> (7 - (x & 7))) & 1 ? (ct >> 4) & 0x0f : ct & 0x0f;
      let cram;
      const spr = this.tmsSpritePixel(sprites, x, size16);
      if (spr !== 0) cram = 16 + spr;
      else if (nib === 0) cram = backdrop;
      else cram = nib;
      colors[x] = cram === backdrop ? backdropRgb : this.colorRGB(cram);
    }
  }

  renderMode3(y, colors, backdrop) {
    const vram = this.vram;
    const { nameBase, patternBase } = this.tmsBases();
    const backdropRgb = this.colorRGB(backdrop);
    const row = y >> 3, blockRow = (y >> 2) & 1;
    for (let x = 0; x < 256; x++) {
      const col = x >> 3;
      const name = vram[(nameBase + row * 32 + col) & 0x3fff];
      const p = vram[(patternBase + name * 8 + blockRow) & 0x3fff];
      const nib = (x & 4) ? (p >> 4) & 0x0f : p & 0x0f;
      colors[x] = nib === 0 ? backdropRgb : this.colorRGB(nib);
    }
  }

  // ---- save state ----
  saveState() {
    return {
      model: this.model, pal: this.pal,
      vram: Array.from(this.vram), cram: Array.from(this.cram), regs: Array.from(this.regs),
      framebuffer: Array.from(this.framebuffer),
      address: this.address, code: this.code, toggle: this.toggle, controlFirst: this.controlFirst,
      readBuffer: this.readBuffer,
      framePending: this.framePending, linePending: this.linePending,
      overflowFlag: this.overflowFlag, collisionFlag: this.collisionFlag,
      lineCounter: this.lineCounter, scrollYLatch: this.scrollYLatch,
      frame: this.frame, line: this.line, dot: this.dot, dotAcc: this.dotAcc
    };
  }
  loadState(s) {
    this.pal = s.pal;
    this.linesPerFrame = s.pal === 'pal' ? 313 : 262;
    this.vram.set(s.vram); this.cram.set(s.cram); this.regs.set(s.regs);
    this.framebuffer.set(s.framebuffer);
    this.address = s.address; this.code = s.code; this.toggle = s.toggle; this.controlFirst = s.controlFirst;
    this.readBuffer = s.readBuffer;
    this.framePending = s.framePending; this.linePending = s.linePending;
    this.overflowFlag = s.overflowFlag; this.collisionFlag = s.collisionFlag;
    this.lineCounter = s.lineCounter; this.scrollYLatch = s.scrollYLatch;
    this.frame = s.frame; this.line = s.line; this.dot = s.dot; this.dotAcc = s.dotAcc;
  }
}

export default Vdp;
