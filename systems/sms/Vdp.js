// Sega Master System / Game Gear VDP.
// Modes 0-3 (TMS9918-compatible) and Mode 4, 16 KiB VRAM, 32-colour CRAM
// (2 x 16 palettes; Game Gear stores 12-bit colours in 64 CRAM bytes).
// NTSC: 262 lines x 342 dots, 228 CPU cycles per line (1 CPU cycle = 1.5 dots).
// PAL: 313 lines x 342 dots.
// Mode 4: 192/224/240 active lines, 32x28/32x32 name table.
// Rendering is dot by dot (pixel x = dot 0..255); sprite evaluation happens
// once per line. Optional SMS1 quirks, VRAM stall and GG LCD ghosting.
// Status flags are latched until readStatus(): VBlank, sprite overflow and
// collision stay set until readStatus() clears them. The HBlank flag is
// internal. Mode bits: M1=R1.4, M2=R0.1, M3=R1.3, M4=R0.2.
// Line interrupt timing (documented in systems/sms/MODEL.md): the R10 counter
// reloads from R10 during every VBlank line, decrements at the start of each
// visible line, and on the line where it is 0 at start it underflows, reloads
// R10 and asserts the pending flag LINE_IRQ_DELAY_DOTS = 316 dots after dot 0
// (dot 316 of that line, near the end of the scanline). The flag latches until
// readStatus() clears it; the IRQ output is gated by R0 bit 4 (IE1).
// Status bits 6 (overflow) and 5 (collision) latch until readStatus() clears
// them. Overflow is set once the ninth sprite matching the current line is
// found; collision is set at the first visible dot where two opaque sprite
// pixels overlap (the lower-priority opaque sprite wins the colour).
// Mid-frame mode-bit changes corrupt/blank the rest of that line and take
// effect cleanly on the next line; name-table changes apply at the next tile.

export const LIGHTGUN_PULSE_DOTS = 214; // ~20 us at the 10.6875 MHz master clock
export const LINE_IRQ_DELAY_DOTS = 316;

const SMS_BIOS_PALETTE = [
  0x00, 0x3f, 0x3e, 0x3f, 0x30, 0x30, 0x38, 0x3f,
  0x37, 0x3f, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x03, 0x30, 0x0f, 0x07, 0x16, 0x3f, 0x02, 0x00,
  0x0f, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00
];

export class Vdp {
  constructor(options = {}) {
    this.model = options.model === 'gg' ? 'gg' : 'sms';
    this.gg = this.model === 'gg';
    this.pal = options.region === 'pal' ? 'pal' : 'ntsc';
    this.quirkSms1 = options.sms1Quirks === true || options.quirkSms1 === true;
    this.vramStall = options.vramStall !== false;
    this.stallCyclesPerAccess = options.stallCycles ?? 26;
    const ghostOpt = options.lcdGhosting;
    this.ghostStrength = ghostOpt === true ? (options.ghostStrength ?? 0.25)
      : (typeof ghostOpt === 'number' ? Math.max(0, Math.min(1, ghostOpt)) : 0);
    this.linesPerFrame = this.pal === 'pal' ? 313 : 262;
    this.dotsPerLine = 342;
    this.width = this.gg ? 160 : 256;
    this.activeLines = 192;
    this.height = 192;
    this.framebuffer = new Uint8ClampedArray(this.width * this.height * 4);
    this.ghostBuffer = this.ghostStrength > 0
      ? new Uint8ClampedArray(this.width * this.height * 4) : null;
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
    this.address = 0;
    this.code = 0;
    this.toggle = false;
    this.controlFirst = 0;
    this.readBuffer = 0;
    this.framePending = false;
    this.linePending = false;
    this.hblankPending = false;
    this.overflowFlag = false;
    this.collisionFlag = false;
    this.collisionPair = null;
    this.lastOverflowLine = -1;
    this.lineGlitch = false;
    this.lineMode = null;
    this.tileCache = new Array(1024);
    this.tileCacheLine = -1;
    this.lightgun = null;
    this.lightgunPulse = [0, 0];
    this.lineCounter = 0;
    this.lineIrqCountdown = 0;
    this.scrollYLatch = 0;
    this.scrollXLatch = 0;
    this.vCounterLatch = 0;
    this.hCounterLatch = 0;
    this.hCounterLatched = false;
    this.pendingStall = 0;
    this.ggCramLatch = 0;
    this.frame = 0;
    this.line = 0;
    this.dot = 0;
    this.dotAcc = 0;
    this.framesRendered = 0;
    this.lineSprites = [];
    this.lineOverflow = false;
    this.regs.fill(0);
    this.activeLines = 192;
    this.nametableHeight = 224;
    this.resizeFramebuffer(192);
    if (this.ghostBuffer) this.ghostBuffer.fill(0);
    this.syncMode();
  }

  // State left by a real Master System BIOS before it jumps to the cartridge.
  applySmsPostBiosState() {
    const r = [0x36, 0x80, 0xff, 0xff, 0xff, 0xff, 0xfb, 0x00, 0x00, 0x00, 0xff];
    this.regs.fill(0);
    for (let i = 0; i < r.length; i++) this.regs[i] = r[i];
    this.cram.fill(0);
    this.cram.set(SMS_BIOS_PALETTE);
    this.framePending = true;
    this.overflowFlag = true;
    this.collisionFlag = false;
    this.collisionPair = null;
    this.linePending = false;
    this.lineIrqCountdown = 0;
    this.hblankPending = false;
    this.code = 1;
    this.address = 0x3d6a;
    this.toggle = false;
    this.controlFirst = 0;
    this.readBuffer = 0;
    this.lineCounter = 0xff;
    this.scrollXLatch = 0;
    this.scrollYLatch = 0;
    this.lastOverflowLine = -1;
    this.lineGlitch = false;
    this.lineMode = null;
    this.line = 0;
    this.dot = 0;
    this.dotAcc = 0;
    this.syncMode();
  }

  // Game Gear power-on register state when no BIOS ROM is supplied.
  applyGgPowerOnState() {
    const r = [0x06, 0x80, 0xff, 0xff, 0xff, 0xff, 0xfb, 0xf0, 0x00, 0x00, 0xff];
    this.regs.fill(0);
    for (let i = 0; i < r.length; i++) this.regs[i] = r[i];
    this.framePending = false;
    this.overflowFlag = false;
    this.collisionFlag = false;
    this.collisionPair = null;
    this.linePending = false;
    this.lineIrqCountdown = 0;
    this.hblankPending = false;
    this.code = 0;
    this.address = 0;
    this.toggle = false;
    this.controlFirst = 0;
    this.readBuffer = 0;
    this.lineCounter = 0xff;
    this.scrollXLatch = 0;
    this.scrollYLatch = 0;
    this.lastOverflowLine = -1;
    this.lineGlitch = false;
    this.lineMode = null;
    this.syncMode();
  }

  resizeFramebuffer(lines) {
    const newHeight = this.gg ? 144 : lines;
    if (this.height === newHeight && this.framebuffer.length === this.width * newHeight * 4) return;
    const old = this.framebuffer;
    this.height = newHeight;
    const fb = new Uint8ClampedArray(this.width * newHeight * 4);
    if (old) fb.set(old.subarray(0, Math.min(old.length, fb.length)));
    this.framebuffer = fb;
    const gb = this.ghostBuffer;
    if (gb) {
      this.ghostBuffer = new Uint8ClampedArray(this.width * newHeight * 4);
      this.ghostBuffer.set(gb.subarray(0, Math.min(gb.length, this.ghostBuffer.length)));
    }
  }

  // Recompute mode-dependent geometry from VDP registers.
  syncMode() {
    const regs = this.regs;
    const useMode4 = (regs[0] & 0x04) !== 0;
    let lines = 192;
    if (useMode4 && (regs[0] & 0x02) && !this.quirkSms1) {
      if (regs[1] & 0x08) lines = 240;
      else if (regs[1] & 0x10) lines = 224;
    }
    this.activeLines = lines;
    this.nametableHeight = (useMode4 && lines !== 192) ? 256 : 224;
    this.resizeFramebuffer(lines);
  }

  // ---- timing ----
  liveMode() {
    const r0 = this.regs[0], r1 = this.regs[1];
    return {
      m4: (r0 & 0x04) !== 0,
      m3: (r1 & 0x08) !== 0,
      m2: (r0 & 0x02) !== 0,
      m1: (r1 & 0x10) !== 0,
      zoom: (r1 & 0x01) !== 0,
      tall: (r1 & 0x02) !== 0
    };
  }

  startLine() {
    this.syncMode();
    if (this.line === 0) {
      this.scrollYLatch = this.regs[9];
      this.tileCache = new Array(1024);
      this.tileCacheLine = -1;
    }
    if (this.line === this.activeLines) this.framePending = true;
    this.scrollXLatch = this.regs[8];
    this.lineGlitch = false;
    this.lineMode = this.liveMode();
    if (this.line <= this.activeLines) {
      if (this.lineCounter === 0) {
        this.lineIrqCountdown = LINE_IRQ_DELAY_DOTS;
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
      if (this.lineIrqCountdown > 0) {
        this.lineIrqCountdown--;
        if (this.lineIrqCountdown === 0) this.linePending = true;
      }
      if (this.lightgun && this.lightgun.enabled) {
        const lg = this.lightgun;
        if (this.line === lg.y && this.dot === lg.x) {
          this.latchCounters();
          this.lightgunPulse[(lg.player || 1) - 1] = LIGHTGUN_PULSE_DOTS;
        }
      }
      if (this.lightgunPulse[0] > 0) this.lightgunPulse[0]--;
      if (this.lightgunPulse[1] > 0) this.lightgunPulse[1]--;
      if (this.line < this.activeLines && this.dot < 256) {
        if (this.dot === 0) this.prepareLine(this.line);
        this.renderDot(this.line, this.dot);
      }
      this.dot++;
      if (this.dot === 256) this.hblankPending = true; // entering HBlank after dot 255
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

  // ---- VRAM stall ----
  isActiveDisplay() {
    return (this.regs[1] & 0x40) !== 0 && this.line < this.activeLines && this.dot < 256;
  }

  noteVramStall() {
    if (this.vramStall && this.isActiveDisplay()) {
      this.pendingStall += this.stallCyclesPerAccess;
    }
  }

  takeStall() {
    const s = this.pendingStall;
    this.pendingStall = 0;
    return s;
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
    this.code = code;
    this.address = (((value & 0x3f) << 8) | this.controlFirst) & 0x3fff;
    if (code === 2) {
      const reg = value & 0x0f;
      if (reg < 11) {
        const oldMode = (reg === 0 || reg === 1) ? (this.regs[reg] & (reg === 0 ? 0x0e : 0x1f)) : 0;
        this.regs[reg] = this.controlFirst;
        if (reg === 0 || reg === 1) {
          this.syncMode();
          const newMode = this.regs[reg] & (reg === 0 ? 0x0e : 0x1f);
          if (oldMode !== newMode && this.line < this.activeLines && this.dot > 0 && this.dot < 256 && this.isActiveDisplay()) {
            // Real VDP mode switches mid-line corrupt/blank the rest of the line.
            this.lineGlitch = true;
          }
        }
      }
      return;
    }
    if (code === 0) {
      this.readBuffer = this.vram[this.address];
      this.address = (this.address + 1) & 0x3fff;
    }
  }

  readStatus() {
    const v = (this.framePending ? 0x80 : 0) | (this.overflowFlag ? 0x40 : 0) | (this.collisionFlag ? 0x20 : 0);
    this.framePending = false;
    this.overflowFlag = false;
    this.collisionFlag = false;
    this.collisionPair = null;
    this.linePending = false;
    this.hblankPending = false;
    this.toggle = false;
    return v;
  }

  readData(fromCpu = false) {
    const v = this.readBuffer;
    if (fromCpu) this.noteVramStall();
    this.readBuffer = this.vram[this.address];
    this.address = (this.address + 1) & 0x3fff;
    this.toggle = false;
    return v;
  }

  writeData(value, fromCpu = false) {
    value &= 0xff;
    if (this.code === 3) {
      if (fromCpu) this.noteVramStall();
      if (this.gg) {
        if ((this.address & 1) === 0) {
          this.ggCramLatch = value;
        } else {
          const a = this.address & 0x3e;
          this.cram[a] = this.ggCramLatch & 0xff;
          this.cram[a | 1] = value;
        }
      } else {
        const a = this.address & 0x1f;
        this.cram[a] = value & 0x3f;
      }
      this.readBuffer = value;
      this.address = (this.address + 1) & 0x3fff;
    } else {
      if (fromCpu) this.noteVramStall();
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
    const mode224 = this.activeLines === 224;
    const mode240 = this.activeLines === 240;
    const limit = this.pal === 'pal'
      ? (mode240 ? 266 : (mode224 ? 258 : 242))
      : (mode240 ? 0xffff : (mode224 ? 234 : 218));
    if (l <= limit) return l & 0xff;
    return (l - this.linesPerFrame) & 0xff;
  }

  readVCounter() {
    if (this.hCounterLatched) return this.vCounterLatch;
    const v = this.vCounter();
    this.vCounterLatch = v;
    return v;
  }

  hCounterLive() {
    const raw = (this.dot >> 1) & 0xff;
    return raw > 0x93 ? (raw + 0x55) & 0xff : raw;
  }

  hCounter() {
    return this.hCounterLatched ? this.hCounterLatch : this.hCounterLive();
  }

  // TH pin transition latches both counters (H counter used by Light Phaser,
  // V counter latch kept as separate hardware-style latch register).
  latchCounters() {
    this.hCounterLatch = this.hCounterLive();
    this.vCounterLatch = this.vCounter();
    this.hCounterLatched = true;
  }

  latchHCounter() {
    this.latchCounters();
  }

  // Light gun: the beam at (x, y) triggers the photosensor, latches both
  // counters and pulses the player's TH line low for ~20 us. The beam position
  // is sampled again every frame.
  setLightgun(x, y, player = 1) {
    const px = Math.max(0, Math.min(255, Math.floor(Number(x) || 0)));
    const py = Math.max(0, Math.min(this.linesPerFrame - 1, Math.floor(Number(y) || 0)));
    this.lightgun = { x: px, y: py, player: player === 2 ? 2 : 1, enabled: true };
  }
  clearLightgun() {
    this.lightgun = null;
    this.lightgunPulse[0] = 0;
    this.lightgunPulse[1] = 0;
  }
  lightgunActive(player = 1) {
    return this.lightgunPulse[(player === 2 ? 2 : 1) - 1] > 0;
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

  plotPixel(y, x, cramIndex) {
    let dx, dy;
    if (this.gg) {
      if (y < 24 || y >= 168 || x < 48 || x >= 208) return;
      dx = x - 48; dy = y - 24;
    } else {
      if (y >= this.height) return;
      dx = x; dy = y;
    }
    let rgb = this.colorRGB(cramIndex);
    const i = (dy * this.width + dx) * 4;
    const fb = this.framebuffer;
    if (this.ghostStrength > 0 && this.ghostBuffer) {
      const gb = this.ghostBuffer;
      const k = this.ghostStrength;
      const r0 = (rgb >> 16) & 0xff, g0 = (rgb >> 8) & 0xff, b0 = rgb & 0xff;
      const r = Math.round(r0 * (1 - k) + gb[i] * k);
      const g = Math.round(g0 * (1 - k) + gb[i + 1] * k);
      const bl = Math.round(b0 * (1 - k) + gb[i + 2] * k);
      rgb = (r << 16) | (g << 8) | bl;
      gb[i] = r; gb[i + 1] = g; gb[i + 2] = bl; gb[i + 3] = 255;
    }
    fb[i] = (rgb >> 16) & 0xff;
    fb[i + 1] = (rgb >> 8) & 0xff;
    fb[i + 2] = rgb & 0xff;
    fb[i + 3] = 255;
  }

  // ---- per-line sprite evaluation ----
  prepareLine(y) {
    this.lineSprites = [];
    this.lineOverflow = false;
    this.tileCache = new Array(1024);
    this.tileCacheLine = y;
    if (y >= this.activeLines) return;
    const lm = this.lineMode || this.liveMode();
    if (lm.m4) {
      this.evalMode4Sprites(y);
    } else {
      const mode = lm.m3 ? 3 : lm.m2 ? 2 : lm.m1 ? 1 : 0;
      // Text mode (M1 only) has no sprites; Graphics I/II and Multicolor use
      // the same 32-entry SAT with 4 sprites per line (SMS Power Modes).
      if (mode !== 1) {
        this.lineSprites = this.evalTmsSprites(y, lm.tall, lm.zoom ? 2 : 1);
      }
    }
    if (this.lineOverflow) {
      this.overflowFlag = true;
      this.lastOverflowLine = y;
    }
  }

  evalMode4Sprites(y) {
    const vram = this.vram, regs = this.regs;
    const satBase = (regs[5] & 0x7e) << 7;
    const zoom = (regs[1] & 0x01) ? 2 : 1;
    const baseHeight = (regs[1] & 0x02) ? 16 : 8;
    const height = baseHeight * zoom;
    const ec = (regs[0] & 0x08) ? 8 : 0;
    const spritePatternBase = (regs[6] & 0x04) ? 0x2000 : 0;
    const terminator = this.activeLines === 192;
    const sprites = [];
    for (let i = 0; i < 64; i++) {
      const sy = vram[(satBase + i) & 0x3fff];
      if (terminator && sy === 0xd0) break;
      let row = y - (sy + 1);
      if (row < 0) row += this.linesPerFrame;
      if (row >= 0 && row < height) {
        if (sprites.length >= 8) { this.lineOverflow = true; break; }
        const xAttr = vram[(satBase + 0x80 + i * 2) & 0x3fff];
        const tileAttr = vram[(satBase + 0x81 + i * 2) & 0x3fff];
        const rowGen = row >> (zoom === 2 ? 1 : 0);
        let tile = tileAttr;
        let rowInTile = rowGen;
        if (baseHeight === 16) {
          tile = (tileAttr & 0xfe) + (rowGen >= 8 ? 1 : 0);
          rowInTile = rowGen & 7;
        }
        const addr = spritePatternBase + tile * 32 + rowInTile * 4;
        sprites.push({
          index: i,
          startX: xAttr - ec, addr, zoom,
          planes: [vram[addr & 0x3fff], vram[(addr + 1) & 0x3fff],
            vram[(addr + 2) & 0x3fff], vram[(addr + 3) & 0x3fff]]
        });
      }
    }
    this.lineSprites = sprites;
  }

  recordCollision(first, second, y, x) {
    if (!this.collisionFlag) {
      this.collisionPair = { first: first & 0xff, second: second & 0xff, line: y, dot: x };
    }
    this.collisionFlag = true;
  }

  sampleMode4Sprites(x, y = this.line) {
    const sprites = this.lineSprites;
    let colour = 0, found = false, firstIndex = 0;
    for (let s = 0; s < sprites.length; s++) {
      const sp = sprites[s];
      let hZoom = sp.zoom;
      if (this.quirkSms1 && hZoom === 2) {
        // SMS1 zoom bug: only the first (N-4) sprites on the line zoom horizontally.
        hZoom = s < sprites.length - 4 ? 2 : 1;
      }
      const dx = x - sp.startX;
      if (dx < 0 || dx >= 8 * hZoom) continue;
      const srcX = hZoom === 2 ? dx >> 1 : dx;
      const b = 7 - srcX;
      const col = ((sp.planes[0] >> b) & 1) | (((sp.planes[1] >> b) & 1) << 1) |
        (((sp.planes[2] >> b) & 1) << 2) | (((sp.planes[3] >> b) & 1) << 3);
      if (col !== 0) {
        if (found) this.recordCollision(firstIndex, sp.index ?? s, y, x);
        else { found = true; colour = col; firstIndex = sp.index ?? s; }
      }
    }
    return found ? colour : 0;
  }

  // ---- Mode 4 per-pixel ----
  mode4Pixel(y, x, backdrop) {
    const vram = this.vram, regs = this.regs;
    const reg0 = regs[0];
    if ((reg0 & 0x20) && x < 8) return backdrop;
    const sx = ((reg0 & 0x40) && y < 16) ? 0 : this.scrollXLatch;
    const sy = ((reg0 & 0x80) && x >= 192) ? 0 : this.scrollYLatch;
    const wx = (x + sx) & 0xff;
    const wy = (y + sy) % this.nametableHeight;
    const col = wx >> 3, row = wy >> 3;
    const fineX = wx & 7, fineY = wy & 7;
    // Name-table entries are fetched per 8-pixel tile. A mid-line R2 change
    // therefore affects the next tile, not the tile already being displayed.
    // The cache is keyed by the scrolled tile (row, col), not by screen x/8.
    if (this.tileCacheLine !== y) { this.tileCache = new Array(1024); this.tileCacheLine = y; }
    const cacheSlot = (row * 32 + col) & 1023;
    let t = this.tileCache[cacheSlot];
    if (!t) {
      const nameBase = (regs[2] & 0x0e) << 10;
      let ntAddr = (nameBase + ((row * 32 + col) * 2)) & 0x3fff;
      if (this.quirkSms1 && !(regs[2] & 0x01)) ntAddr &= ~0x400;
      const low = vram[ntAddr];
      const high = vram[(ntAddr + 1) & 0x3fff];
      t = { tileIndex: low | ((high & 1) << 8), hflip: high & 2, vflip: high & 4,
        cpt: (high >> 3) & 1, prio: (high & 0x10) !== 0 };
      this.tileCache[cacheSlot] = t;
    }
    const srcY = t.vflip ? 7 - fineY : fineY;
    const pAddr = (t.tileIndex * 32 + srcY * 4) & 0x3fff;
    const bit = t.hflip ? fineX : 7 - fineX;
    const bgColour = ((vram[pAddr] >> bit) & 1) |
      (((vram[(pAddr + 1) & 0x3fff] >> bit) & 1) << 1) |
      (((vram[(pAddr + 2) & 0x3fff] >> bit) & 1) << 2) |
      (((vram[(pAddr + 3) & 0x3fff] >> bit) & 1) << 3);

    let sprColour = 0;
    if (this.lineSprites.length) sprColour = this.sampleMode4Sprites(x, y);
    const sprOpaque = sprColour !== 0;

    if (bgColour !== 0) {
      if (sprOpaque && !t.prio) return 16 + sprColour;
      return (t.cpt ? 16 : 0) + bgColour;
    }
    if (sprOpaque) return 16 + sprColour;
    return backdrop;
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

  // TMS sprites: 32 sprites, 4 per line limit, 8x8 or 16x16, early clock and
  // the shared R1 zoom bit (SMS Power Modes / MesenCE SG sprite path).
  evalTmsSprites(y, size16, zoom = 1) {
    const vram = this.vram;
    const satBase = this.tmsBases().satBase;
    const sprites = [];
    const h = (size16 ? 16 : 8) * zoom;
    const yRow = zoom === 2 ? (row) => row >> 1 : (row) => row;
    for (let i = 0; i < 32; i++) {
      const base = (satBase + i * 4) & 0x3fff;
      const sy = vram[base];
      if (sy === 0xd0) break;
      const top = sy + 1;
      let row = y - top;
      if (row < 0) row += this.linesPerFrame;
      if (row >= 0 && row < h) {
        if (sprites.length >= 4) { this.lineOverflow = true; break; }
        const xAttr = vram[(base + 1) & 0x3fff];
        const pattern = vram[(base + 2) & 0x3fff];
        const attr = vram[(base + 3) & 0x3fff];
        sprites.push({
          index: i,
          startX: xAttr - ((attr & 0x80) ? 32 : 0),
          pattern, colour: attr & 0x0f, row: yRow(row), size16, zoom
        });
      }
    }
    return sprites;
  }

  tmsSpritePixel(sprites, x, size16, zoom = 1, y = this.line) {
    const vram = this.vram;
    const spb = this.tmsBases().spritePatternBase;
    let result = 0, found = false, firstIndex = 0;
    for (let s = 0; s < sprites.length; s++) {
      const sp = sprites[s];
      const hZoom = sp.zoom || zoom;
      const vZoom = sp.zoom || zoom;
      const dx = x - sp.startX;
      const width = (size16 ? 16 : 8) * hZoom;
      if (dx < 0 || dx >= width) continue;
      const srcX = hZoom === 2 ? dx >> 1 : dx;
      let pat = sp.pattern, row = sp.row;
      if (size16) {
        const basePat = sp.pattern & 0xfc;
        pat = basePat + (row >= 8 ? 2 : 0) + (srcX >= 8 ? 1 : 0);
        row &= 7;
      }
      row = vZoom === 2 ? row : row;
      const byte = vram[(spb + pat * 8 + row) & 0x3fff];
      const bit = (byte >> (7 - (srcX & 7))) & 1;
      if (bit && sp.colour !== 0) {
        if (found) this.recordCollision(firstIndex, sp.index ?? s, y, x);
        else { found = true; result = sp.colour; firstIndex = sp.index ?? s; }
      }
    }
    return result;
  }

  tmsPixel(mode, y, x, backdrop) {
    const vram = this.vram;
    if (mode === 0) {
      const { nameBase, colorBase, patternBase } = this.tmsBases();
      const row = y >> 3, fineY = y & 7, col = x >> 3;
      const name = vram[(nameBase + row * 32 + col) & 0x3fff];
      const p = vram[(patternBase + name * 8 + fineY) & 0x3fff];
      const ct = vram[(colorBase + (name >> 3)) & 0x3fff];
      const nib = ((p >> (7 - (x & 7))) & 1) ? (ct >> 4) & 0x0f : ct & 0x0f;
      let spr = 0;
      if (this.lineSprites.length) {
        spr = this.tmsSpritePixel(this.lineSprites, x, (this.regs[1] & 0x02) !== 0, (this.regs[1] & 0x01) ? 2 : 1, y);
      }
      if (spr !== 0) return 16 + spr;
      return nib === 0 ? backdrop : nib;
    }
    if (mode === 1) {
      if (x < 8 || x >= 248) return backdrop;
      const { nameBase, patternBase } = this.tmsBases();
      const fg = (this.regs[7] >> 4) & 0x0f;
      const row = y >> 3, fineY = y & 7;
      const rel = x - 8;
      const col = (rel / 6) | 0, px = rel % 6;
      const ch = vram[(nameBase + row * 40 + col) & 0x3fff];
      const p = vram[(patternBase + ch * 8 + fineY) & 0x3fff];
      // Text characters are 6x8: the two least significant pattern bits are
      // ignored (TMS9918A data manual; MesenCE LoadBgTilesSgTextMode).
      const bit = (p >> (7 - px)) & 1;
      return (bit && fg !== 0) ? fg : backdrop;
    }
    if (mode === 2) {
      const regs = this.regs;
      const nameBase = (regs[2] & 0x0e) << 10;
      const row = y >> 3, fineY = y & 7, group = row >> 3;
      const col = x >> 3;
      const name = vram[(nameBase + row * 32 + col) & 0x3fff];
      const p = vram[(patternBaseMode2(regs) + group * 0x800 + name * 8 + fineY) & 0x3fff];
      const ct = vram[(colorBaseMode2(regs) + group * 0x800 + name * 8 + fineY) & 0x3fff];
      const nib = ((p >> (7 - (x & 7))) & 1) ? (ct >> 4) & 0x0f : ct & 0x0f;
      let spr = 0;
      if (this.lineSprites.length) {
        spr = this.tmsSpritePixel(this.lineSprites, x, (regs[1] & 0x02) !== 0, (regs[1] & 0x01) ? 2 : 1, y);
      }
      if (spr !== 0) return 16 + spr;
      return nib === 0 ? backdrop : nib;
    }
    // mode 3: multicolor, 4x4 colour blocks (high nibble left, low nibble right)
    // plus sprites (4 per line, same SAT as the other TMS modes).
    const { nameBase, patternBase } = this.tmsBases();
    const row = y >> 3, blockRow = (y >> 2) & 7;
    const col = x >> 3;
    const name = vram[(nameBase + row * 32 + col) & 0x3fff];
    const p = vram[(patternBase + name * 8 + blockRow) & 0x3fff];
    const nib = (x & 4) ? (p & 0x0f) : ((p >> 4) & 0x0f);
    let spr = 0;
    if (this.lineSprites.length) {
      spr = this.tmsSpritePixel(this.lineSprites, x, (this.regs[1] & 0x02) !== 0, (this.regs[1] & 0x01) ? 2 : 1, y);
    }
    if (spr !== 0) return 16 + spr;
    return nib === 0 ? backdrop : nib;
  }

  pixelIndex(y, x, backdrop) {
    if (!(this.regs[1] & 0x40)) return backdrop;
    if (this.lineGlitch) return backdrop;
    const lm = this.lineMode || this.liveMode();
    if (lm.m4) return this.mode4Pixel(y, x, backdrop);
    const mode = lm.m3 ? 3 : lm.m2 ? 2 : lm.m1 ? 1 : 0;
    return this.tmsPixel(mode, y, x, backdrop);
  }

  renderDot(y, x) {
    // The VDP evaluates the full 256x192 active area; the Game Gear LCD crop
    // only clips the output in plotPixel(). Collision must also be detected
    // for overlapping sprites outside the visible 160x144 window.
    const backdrop = 16 + (this.regs[7] & 0x0f);
    const idx = this.pixelIndex(y, x, backdrop);
    this.lineColors[x] = this.colorRGB(idx);
    this.plotPixel(y, x, idx);
  }

  // Render one complete line immediately (used by tests and debugging).
  renderLine(y) {
    this.syncMode();
    this.scrollXLatch = this.regs[8];
    this.lineMode = null;
    this.lineGlitch = false;
    this.tileCache = new Array(1024);
    this.tileCacheLine = -1;
    this.prepareLine(y);
    const backdrop = 16 + (this.regs[7] & 0x0f);
    for (let x = 0; x < 256; x++) {
      const idx = this.pixelIndex(y, x, backdrop);
      this.lineColors[x] = this.colorRGB(idx);
      this.plotPixel(y, x, idx);
    }
  }

  // ---- save state ----
  saveState() {
    return {
      model: this.model, pal: this.pal, activeLines: this.activeLines,
      nametableHeight: this.nametableHeight,
      quirkSms1: this.quirkSms1, ghostStrength: this.ghostStrength,
      vramStall: this.vramStall, stallCyclesPerAccess: this.stallCyclesPerAccess,
      vram: Array.from(this.vram), cram: Array.from(this.cram), regs: Array.from(this.regs),
      framebuffer: Array.from(this.framebuffer),
      ghostBuffer: this.ghostBuffer ? Array.from(this.ghostBuffer) : null,
      address: this.address, code: this.code, toggle: this.toggle, controlFirst: this.controlFirst,
      readBuffer: this.readBuffer,
      framePending: this.framePending, linePending: this.linePending,
      hblankPending: this.hblankPending,
      overflowFlag: this.overflowFlag, collisionFlag: this.collisionFlag,
      collisionPair: this.collisionPair ? { ...this.collisionPair } : null,
      lastOverflowLine: this.lastOverflowLine,
      lineCounter: this.lineCounter, lineIrqCountdown: this.lineIrqCountdown,
      scrollYLatch: this.scrollYLatch, scrollXLatch: this.scrollXLatch,
      vCounterLatch: this.vCounterLatch, hCounterLatch: this.hCounterLatch,
      hCounterLatched: this.hCounterLatched, pendingStall: this.pendingStall,
      ggCramLatch: this.ggCramLatch,
      frame: this.frame, line: this.line, dot: this.dot, dotAcc: this.dotAcc,
      lineOverflow: this.lineOverflow, lineGlitch: this.lineGlitch,
      lineMode: this.lineMode ? { ...this.lineMode } : null,
      lightgun: this.lightgun ? { ...this.lightgun } : null,
      lightgunPulse: this.lightgunPulse.slice(),
      lineSprites: this.lineSprites.map((sp) => ({ ...sp, planes: sp.planes ? sp.planes.slice() : undefined }))
    };
  }

  loadState(s) {
    this.pal = s.pal;
    this.linesPerFrame = s.pal === 'pal' ? 313 : 262;
    this.activeLines = s.activeLines ?? 192;
    this.nametableHeight = s.nametableHeight ?? 224;
    this.quirkSms1 = !!s.quirkSms1;
    this.ghostStrength = s.ghostStrength ?? 0;
    this.vramStall = s.vramStall !== false;
    this.stallCyclesPerAccess = s.stallCyclesPerAccess ?? 26;
    this.vram.set(s.vram); this.cram.set(s.cram); this.regs.set(s.regs);
    this.height = this.gg ? 144 : this.activeLines;
    this.framebuffer = new Uint8ClampedArray(s.framebuffer);
    if (s.ghostBuffer) {
      this.ghostBuffer = new Uint8ClampedArray(s.ghostBuffer);
    } else {
      this.ghostBuffer = this.ghostStrength > 0
        ? new Uint8ClampedArray(this.width * this.height * 4) : null;
    }
    this.address = s.address; this.code = s.code; this.toggle = s.toggle; this.controlFirst = s.controlFirst;
    this.readBuffer = s.readBuffer;
    this.framePending = s.framePending; this.linePending = s.linePending;
    this.hblankPending = !!s.hblankPending;
    this.overflowFlag = s.overflowFlag; this.collisionFlag = s.collisionFlag;
    this.collisionPair = s.collisionPair ? { ...s.collisionPair } : null;
    this.lastOverflowLine = s.lastOverflowLine ?? -1;
    this.lineCounter = s.lineCounter;
    this.lineIrqCountdown = s.lineIrqCountdown ?? 0;
    this.scrollYLatch = s.scrollYLatch;
    this.scrollXLatch = s.scrollXLatch ?? 0;
    this.vCounterLatch = s.vCounterLatch ?? 0;
    this.hCounterLatch = s.hCounterLatch ?? 0;
    this.hCounterLatched = !!s.hCounterLatched;
    this.pendingStall = s.pendingStall ?? 0;
    this.ggCramLatch = s.ggCramLatch ?? 0;
    this.frame = s.frame; this.line = s.line; this.dot = s.dot; this.dotAcc = s.dotAcc;
    this.lineOverflow = !!s.lineOverflow;
    this.lineGlitch = !!s.lineGlitch;
    this.lineMode = s.lineMode ? { ...s.lineMode } : null;
    this.tileCache = new Array(1024);
    this.tileCacheLine = -1;
    this.lightgun = s.lightgun ? { ...s.lightgun } : null;
    this.lightgunPulse = s.lightgunPulse ? s.lightgunPulse.slice() : [0, 0];
    this.lineSprites = (s.lineSprites || []).map((sp) => ({ ...sp, planes: sp.planes ? sp.planes.slice() : undefined }));
  }
}

function patternBaseMode2(regs) {
  return (regs[4] & 0x04) ? 0x2000 : 0;
}
function colorBaseMode2(regs) {
  return (regs[3] & 0x80) ? 0x2000 : 0;
}

export default Vdp;
