// @ts-check
// Software renderer for the Mock-8 reference core.
//
// Draws a pixel-crisp "test card" with a moving three-orbit emblem, a ship
// driven by the demo program through MMIO bytes, an input HUD, frame counter
// and a pixel-font header. Everything is drawn directly into the RGBA
// framebuffer with a 32-bit view, so the frontend can blit it with
// putImageData and no extra canvas work per frame.

import { FONT_5X7 } from './mock-font.js';
import { INPUT_BITS } from './input.js';

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04;
const R_SHIFT = LITTLE_ENDIAN ? 0 : 24;
const G_SHIFT = LITTLE_ENDIAN ? 8 : 16;
const B_SHIFT = LITTLE_ENDIAN ? 16 : 8;
const A_SHIFT = LITTLE_ENDIAN ? 24 : 0;
const ALPHA_MASK = (255 << A_SHIFT) >>> 0;

function pack(r, g, b, a = 255) {
  return ((((r & 255) << R_SHIFT) | ((g & 255) << G_SHIFT) | ((b & 255) << B_SHIFT) | ((a & 255) << A_SHIFT))) >>> 0;
}

function parseHex(hex) {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function toPacked(rgb) {
  return pack(rgb[0], rgb[1], rgb[2]);
}

function mixRgb(a, b, t) {
  return [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)];
}

const PALETTES = {
  nes: { bgTop: '#0d0b16', bgBottom: '#1b1026', accents: ['#ff4d3d', '#ffc857', '#4fc3f7'], text: '#f6efe2' },
  gb: { bgTop: '#0a170d', bgBottom: '#143019', accents: ['#9bbc0f', '#cfe86a', '#8bac0f'], text: '#e5f5c8' },
  gbc: { bgTop: '#0a170d', bgBottom: '#143019', accents: ['#9bbc0f', '#cfe86a', '#8bac0f'], text: '#e5f5c8' },
  sms: { bgTop: '#08101f', bgBottom: '#0f2140', accents: ['#2c7be5', '#ff4158', '#f4f7ff'], text: '#f4f7ff' },
  snes: { bgTop: '#110e1c', bgBottom: '#1c1530', accents: ['#e94f37', '#3f88c5', '#f6ae2d'], text: '#f3f1ea' },
  gba: { bgTop: '#150d24', bgBottom: '#241238', accents: ['#ff9e00', '#ff2e63', '#08d9d6'], text: '#f7f1ff' },
  ps1: { bgTop: '#111216', bgBottom: '#1e2028', accents: ['#e6e9f0', '#d63b3b', '#3b6fd6'], text: '#eef0f5' },
  md: { bgTop: '#100c12', bgBottom: '#1d141d', accents: ['#f03a47', '#4f7cff', '#f6f4f2'], text: '#f5f1f2' },
  n64: { bgTop: '#0a1810', bgBottom: '#112a1a', accents: ['#00a651', '#ffd100', '#e4002b'], text: '#f2f7ef' },
  saturn: { bgTop: '#111218', bgBottom: '#1d2130', accents: ['#9aa3b2', '#3f6fd8', '#e8e8f0'], text: '#eef0f6' },
  dc: { bgTop: '#1a120b', bgBottom: '#2b1c0f', accents: ['#ff6a00', '#ffb347', '#f5f0e6'], text: '#fff4e6' },
  ps2: { bgTop: '#0a0f1c', bgBottom: '#121c33', accents: ['#2f8bff', '#e60012', '#f0f2f5'], text: '#eef2f9' },
  gc: { bgTop: '#120f1a', bgBottom: '#1e1930', accents: ['#6a5acd', '#f2a541', '#e6e2f5'], text: '#f0edf8' },
  xbox: { bgTop: '#0b160d', bgBottom: '#132818', accents: ['#3ecf4a', '#f2f2f2', '#ffb900'], text: '#f1f7f1' },
  psp: { bgTop: '#101115', bgBottom: '#1b1d24', accents: ['#cfd3da', '#ff5a1f', '#4aa3ff'], text: '#f2f4f8' },
  nds: { bgTop: '#12141a', bgBottom: '#1f232e', accents: ['#d7d9de', '#ef4a3a', '#3f9fe6'], text: '#f1f2f5' },
  wii: { bgTop: '#0c141a', bgBottom: '#142633', accents: ['#7ad0f5', '#f2f7fa', '#b9e6ff'], text: '#f0f8fc' },
  ps3: { bgTop: '#0b0c0f', bgBottom: '#16181d', accents: ['#f2f2f2', '#3b82f6', '#e5484d'], text: '#f2f3f5' },
  x360: { bgTop: '#0c140e', bgBottom: '#16261a', accents: ['#8fd400', '#f2f2f2', '#c6e86b'], text: '#f1f8ec' },
};

const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

const HUD_ITEMS = [
  ['UP', INPUT_BITS.UP],
  ['DN', INPUT_BITS.DOWN],
  ['LT', INPUT_BITS.LEFT],
  ['RT', INPUT_BITS.RIGHT],
  ['A', INPUT_BITS.A],
  ['B', INPUT_BITS.B],
  ['X', INPUT_BITS.X],
  ['Y', INPUT_BITS.Y],
  ['L1', INPUT_BITS.L],
  ['R1', INPUT_BITS.R],
  ['SEL', INPUT_BITS.SELECT],
  ['STA', INPUT_BITS.START],
];

const SHIP = [
  '....#....',
  '....#....',
  '...###...',
  '...###...',
  '..##o##..',
  '..#ooo#..',
  '.##ooo##.',
  '##.###.##',
  '#..#.#..#',
];

const MMIO_PLAYER_X = 0xff10;
const MMIO_PLAYER_Y = 0xff11;
const MMIO_FX_TIMER = 0xff14;
const MMIO_PALETTE_PHASE = 0xff15;
const MMIO_SCANLINES = 0xff16;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class MockRenderer {
  constructor(system, seed = 0) {
    this.systemId = system.id;
    this.shortName = system.shortName || system.name || system.id;
    this.width = system.screen.width;
    this.height = system.screen.height;
    this.seed = seed >>> 0;
    this.fb = new Uint8ClampedArray(this.width * this.height * 4);
    this.buf = new Uint32Array(this.fb.buffer);

    const pal = PALETTES[system.id] || PALETTES.nes;
    this.rgb = {
      bgTop: parseHex(pal.bgTop),
      bgBottom: parseHex(pal.bgBottom),
      accents: pal.accents.map(parseHex),
      text: parseHex(pal.text),
    };
    this.colors = {
      text: toPacked(this.rgb.text),
      accent: this.rgb.accents.map(toPacked),
      bgTop: toPacked(this.rgb.bgTop),
      bgBottom: toPacked(this.rgb.bgBottom),
      panel: pack(8, 9, 13),
      inkDark: pack(12, 13, 17),
      dimText: toPacked(mixRgb(this.rgb.text, this.rgb.bgBottom, 0.48)),
      ring: toPacked(mixRgb(this.rgb.text, this.rgb.bgTop, 0.8)),
      starDim: toPacked(mixRgb(this.rgb.text, this.rgb.bgTop, 0.58)),
      starBright: toPacked(mixRgb(this.rgb.text, this.rgb.bgTop, 0.12)),
      hudIdleBar: toPacked(mixRgb(this.rgb.text, this.rgb.bgBottom, 0.74)),
    };

    const W = this.width;
    const H = this.height;
    this.u = Math.max(1, Math.round(H / 240));
    const u = this.u;
    this.margin = Math.max(4 * u, Math.round(Math.min(W, H) * 0.05));

    // Header
    const frameScale = W - 2 * this.margin >= 188 ? 2 * u : u;
    let subtitle = `MOCK-8 / ${this.shortName}`;
    if (this.measure(subtitle, u) > W - 2 * this.margin - 8) subtitle = 'MOCK-8';
    this.header = {
      title: 'POLYCORE',
      titleScale: 2 * u,
      titleX: this.margin,
      titleY: this.margin,
      subtitle,
      subtitleScale: u,
      subtitleY: this.margin + 16 * u,
      frameLabel: 'FRAME',
      frameLabelScale: u,
      frameLabelX: W - this.margin - this.measure('FRAME', u),
      frameLabelY: this.margin,
      frameScale,
      frameY: this.margin + 9 * u,
    };

    // Emblem geometry
    this.emblem = {
      cx: Math.round(W / 2),
      cy: Math.round(H * 0.45),
      rBase: Math.round(Math.min(W, H) * 0.235),
    };
    this.ringThickness = Math.max(1, Math.round(u * 0.75));
    this._buildBackground();
    this._buildStars();
    this._buildRings();
    this._buildHud();
    this._darkTable = new Uint8Array(256);
    for (let i = 0; i < 256; i++) this._darkTable[i] = Math.round(i * 0.76);
  }

  // --- text --------------------------------------------------------------
  measure(text, scale) {
    const t = String(text).toUpperCase();
    if (!t.length) return 0;
    return t.length * 6 * scale - scale;
  }

  drawText(text, x, y, scale, color) {
    let cx = Math.round(x);
    const cy = Math.round(y);
    for (const ch of String(text).toUpperCase()) {
      const rows = FONT_5X7[ch] || FONT_5X7['?'];
      for (let ry = 0; ry < 7; ry++) {
        const row = rows[ry];
        let runStart = -1;
        for (let rx = 0; rx <= 5; rx++) {
          const on = rx < 5 && row[rx] === '1';
          if (on && runStart < 0) runStart = rx;
          if (!on && runStart >= 0) {
            this.fillRect(cx + runStart * scale, cy + ry * scale, (rx - runStart) * scale, scale, color);
            runStart = -1;
          }
        }
      }
      cx += 6 * scale;
    }
  }

  // --- primitives ----------------------------------------------------------
  setPixel(x, y, color) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    this.buf[y * this.width + x] = color;
  }

  fillRect(x, y, w, h, color) {
    let x0 = Math.round(x);
    let y0 = Math.round(y);
    let x1 = x0 + Math.round(w);
    let y1 = y0 + Math.round(h);
    if (x1 <= 0 || y1 <= 0 || x0 >= this.width || y0 >= this.height) return;
    if (x0 < 0) x0 = 0;
    if (y0 < 0) y0 = 0;
    if (x1 > this.width) x1 = this.width;
    if (y1 > this.height) y1 = this.height;
    const len = x1 - x0;
    if (len <= 0) return;
    for (let yy = y0; yy < y1; yy++) {
      this.buf.fill(color, yy * this.width + x0, yy * this.width + x0 + len);
    }
  }

  strokeRect(x, y, w, h, thickness, color) {
    this.fillRect(x, y, w, thickness, color);
    this.fillRect(x, y + h - thickness, w, thickness, color);
    this.fillRect(x, y, thickness, h, color);
    this.fillRect(x + w - thickness, y, thickness, h, color);
  }

  _buildBackground() {
    const { width: W, height: H } = this;
    this.bg = new Uint32Array(W * H);
    const top = this.rgb.bgTop;
    const bottom = this.rgb.bgBottom;
    for (let y = 0; y < H; y++) {
      const t = H > 1 ? y / (H - 1) : 0;
      const base = [top[0] + (bottom[0] - top[0]) * t, top[1] + (bottom[1] - top[1]) * t, top[2] + (bottom[2] - top[2]) * t];
      for (let x = 0; x < W; x++) {
        const dither = ((BAYER4[y & 3][x & 3] + 0.5) / 16 - 0.5) * 13;
        const r = Math.max(0, Math.min(255, Math.round(base[0] + dither)));
        const g = Math.max(0, Math.min(255, Math.round(base[1] + dither)));
        const b = Math.max(0, Math.min(255, Math.round(base[2] + dither)));
        this.bg[y * W + x] = pack(r, g, b);
      }
    }
  }

  _buildStars() {
    const { width: W, height: H } = this;
    const u = this.u;
    const rand = mulberry32((this.seed ^ 0x9e3779b9) >>> 0);
    const count = Math.max(36, Math.min(360, Math.round((W * H) / 700)));
    this.stars = [];
    for (let i = 0; i < count; i++) {
      const bright = rand();
      this.stars.push({
        x: Math.floor(rand() * W),
        y: Math.floor(rand() * H),
        phase: rand() * 64,
        speed: 0.12 + rand() * 0.36,
        size: bright > 0.86 ? 2 * u : u,
        bright,
      });
    }
  }

  _buildRings() {
    const { cx, cy, rBase } = this.emblem;
    const th = this.ringThickness;
    const radii = [0.78, 1.0, 1.22].map((f) => Math.round(rBase * f));
    this.ringRadii = radii;
    this.ringPixels = radii.map((r) => {
      const set = new Set();
      const half = -(th >> 1);
      const steps = Math.max(48, Math.ceil((Math.PI * 2 * r) / Math.max(0.6, th * 0.55)));
      for (let i = 0; i < steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        const px = Math.round(cx + Math.cos(a) * r);
        const py = Math.round(cy + Math.sin(a) * r);
        for (let dy = 0; dy < th; dy++) {
          for (let dx = 0; dx < th; dx++) {
            const x = px + half + dx;
            const y = py + half + dy;
            if (x >= 0 && y >= 0 && x < this.width && y < this.height) set.add(y * this.width + x);
          }
        }
      }
      return Int32Array.from(set);
    });
  }

  _buildHud() {
    const { width: W, height: H } = this;
    const u = this.u;
    const gap = 3 * u;
    const chipH = 11 * u;
    const rowGap = 3 * u;
    const chips = HUD_ITEMS.map(([label, bit]) => ({ label, bit, w: this.measure(label, u) + 4 * u }));
    const single = chips.reduce((s, c) => s + c.w, 0) + gap * (chips.length - 1);
    const perRow = single <= W - 2 * this.margin ? chips.length : Math.ceil(chips.length / 2);
    const rows = [];
    for (let i = 0; i < chips.length; i += perRow) {
      const rowChips = chips.slice(i, i + perRow);
      const rowW = rowChips.reduce((s, c) => s + c.w, 0) + gap * (rowChips.length - 1);
      let x = Math.round((W - rowW) / 2);
      rows.push(rowChips.map((c) => {
        const item = { ...c, x };
        x += c.w + gap;
        return item;
      }));
    }
    const totalH = rows.length * chipH + (rows.length - 1) * rowGap;
    this.hud = { rows, chipH, rowGap, yStart: H - this.margin - totalH, totalH };
  }

  drawRing(cx, cy, r, thickness, color) {
    if (r <= 0) return;
    const steps = Math.max(24, Math.ceil((Math.PI * 2 * r) / Math.max(0.6, thickness * 0.55)));
    const half = -(thickness >> 1);
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const px = Math.round(cx + Math.cos(a) * r) + half;
      const py = Math.round(cy + Math.sin(a) * r) + half;
      this.fillRect(px, py, thickness, thickness, color);
    }
  }

  drawDiamond(cx, cy, r, color) {
    for (let dy = -r; dy <= r; dy++) {
      const half = r - Math.abs(dy);
      this.fillRect(cx - half, cy + dy, half * 2 + 1, 1, color);
    }
  }

  // --- frame ---------------------------------------------------------------
  /**
   * Render one frame.
   * @param {{ frames?: number, halted?: boolean, haltReason?: string|null, inputMask?: number, mem?: any }} [state]
   */
  render({ frames = 0, halted = false, haltReason = null, inputMask = 0, mem = null } = {}) {
    const W = this.width;
    const H = this.height;
    const u = this.u;
    const buf = this.buf;
    const colors = this.colors;
    const memory = mem || new Uint8Array(0x10000);

    // Background
    buf.set(this.bg);

    // Stars
    for (const s of this.stars) {
      const phase = (frames * s.speed + s.phase) % 64;
      if (phase < 42) this.fillRect(s.x, s.y, s.size, s.size, s.bright > 0.8 ? colors.starBright : colors.starDim);
    }

    // Emblem rings (precomputed pixels)
    for (const pixels of this.ringPixels) {
      for (let i = 0; i < pixels.length; i++) buf[pixels[i]] = colors.ring;
    }

    // Emblem orbits
    const phase = memory[MMIO_PALETTE_PHASE] & 1;
    const accents = phase ? [colors.accent[1], colors.accent[2], colors.accent[0]] : colors.accent;
    const speeds = [0.045, -0.032, 0.022];
    const offsets = [0.4, 2.5, 4.6];
    const dotOuter = Math.max(3, 3 * u);
    const dotInner = Math.max(1, u);
    const { cx, cy, rBase } = this.emblem;
    for (let i = 0; i < 3; i++) {
      const speed = phase ? -speeds[i] : speeds[i];
      const angle = frames * speed + offsets[i] + (phase ? 1.3 : 0);
      const px = Math.round(cx + Math.cos(angle) * rBase * [0.78, 1.0, 1.22][i]);
      const py = Math.round(cy + Math.sin(angle) * rBase * [0.78, 1.0, 1.22][i]);
      this.fillRect(px - (dotOuter >> 1), py - (dotOuter >> 1), dotOuter, dotOuter, accents[i]);
      const innerOff = dotInner >> 1;
      this.fillRect(px - innerOff, py - innerOff, dotInner, dotInner, colors.text);
    }
    // Center "core" diamond
    this.drawDiamond(cx, cy, 4 * u, accents[0]);
    this.drawDiamond(cx, cy, 2 * u, colors.bgTop);

    // Player position (normalised 0..255 -> framebuffer pixels)
    const nx = memory[MMIO_PLAYER_X];
    const ny = memory[MMIO_PLAYER_Y];
    const px = Math.round((nx / 255) * (W - 1));
    const py = Math.round((ny / 255) * (H - 1));

    // Shockwave rings
    const fx = memory[MMIO_FX_TIMER];
    if (fx > 0 && fx <= 12) {
      const progress = (12 - fx + 1) / 12;
      const baseR = Math.min(W, H) * (0.045 + progress * 0.16);
      const thick = Math.max(1, Math.round(1.5 * u));
      this.drawRing(px, py, Math.round(baseR), thick, accents[1]);
      this.drawRing(px, py, Math.round(baseR * 0.62), thick, accents[0]);
    }

    // Player ship
    const shipSize = SHIP.length * u;
    const shipX = px - Math.floor(shipSize / 2);
    const shipY = py - Math.floor(shipSize / 2);
    for (let row = 0; row < SHIP.length; row++) {
      const line = SHIP[row];
      for (let col = 0; col < line.length; col++) {
        const ch = line[col];
        if (ch === '.') continue;
        this.fillRect(shipX + col * u, shipY + row * u, u, u, ch === 'o' ? accents[0] : colors.text);
      }
    }

    // Header
    const h = this.header;
    this.drawText(h.title, h.titleX, h.titleY, h.titleScale, colors.text);
    this.drawText(h.subtitle, this.margin, h.subtitleY, h.subtitleScale, colors.dimText);
    this.drawText(h.frameLabel, h.frameLabelX, h.frameLabelY, h.frameLabelScale, colors.dimText);
    const frameDigits = String(frames % 100000).padStart(5, '0');
    const frameX = W - this.margin - this.measure(frameDigits, h.frameScale);
    this.drawText(frameDigits, frameX, h.frameY, h.frameScale, colors.text);

    // Input HUD
    const hud = this.hud;
    for (let r = 0; r < hud.rows.length; r++) {
      const y = hud.yStart + r * (hud.chipH + hud.rowGap);
      for (const chip of hud.rows[r]) {
        const pressed = (inputMask & Number(chip.bit)) !== 0;
        if (pressed) {
          this.fillRect(chip.x, y, chip.w, hud.chipH, accents[0]);
          this.drawText(chip.label, chip.x + 2 * u, y + 2 * u, u, colors.inkDark);
        } else {
          this.fillRect(chip.x, y + hud.chipH - u, chip.w, u, colors.hudIdleBar);
          this.drawText(chip.label, chip.x + 2 * u, y + 2 * u, u, colors.dimText);
        }
      }
    }

    // Scanline overlay (Select in the demo toggles MMIO 0xFF16 bit 0)
    if (memory[MMIO_SCANLINES] & 1) {
      const dark = this._darkTable;
      for (let y = 1; y < H; y += 2) {
        let i = y * W;
        const end = i + W;
        for (; i < end; i++) {
          const c = buf[i];
          buf[i] = (
            (c & ALPHA_MASK)
            | (dark[(c >> R_SHIFT) & 255] << R_SHIFT)
            | (dark[(c >> G_SHIFT) & 255] << G_SHIFT)
            | (dark[(c >> B_SHIFT) & 255] << B_SHIFT)
          ) >>> 0;
        }
      }
    }

    // Halted banner
    if (halted) {
      const line1 = haltReason === 'brk' ? 'BRK' : 'CPU HALTED';
      const line2 = 'PRESS RESET';
      const hs = W >= 220 ? 2 * u : u;
      const w1 = this.measure(line1, hs);
      const w2 = this.measure(line2, u);
      const boxW = Math.max(w1, w2) + 8 * u;
      const boxH = 7 * hs + 3 * u + 7 * u + 8 * u;
      const boxX = Math.round((W - boxW) / 2);
      let boxY = Math.round(H - this.margin - hud.totalH - 8 * u - boxH);
      if (boxY < this.margin) boxY = this.margin;
      const border = Math.max(1, Math.round(u * 0.75));
      this.fillRect(boxX, boxY, boxW, boxH, colors.panel);
      this.strokeRect(boxX, boxY, boxW, boxH, border, accents[0]);
      this.drawText(line1, boxX + Math.round((boxW - w1) / 2), boxY + 4 * u, hs, accents[0]);
      this.drawText(line2, boxX + Math.round((boxW - w2) / 2), boxY + 4 * u + 7 * hs + 3 * u, u, colors.dimText);
    }
  }
}
