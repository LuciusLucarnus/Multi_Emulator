// @ts-check
// Pure helpers for the NES graphics views in the debugger (OAM table,
// pattern-table pixel preview, palette swatches, rendered 256x240 screen with
// scroll, mirroring and optional sprite overlay). No DOM access here so the
// logic runs under Node's test runner.

export const PATTERN_SIZE = 128; // 16 x 16 tiles of 8x8 pixels = one 4 KB bank
export const SCREEN_WIDTH = 256;
export const SCREEN_HEIGHT = 240;
export const TILEMAP_WIDTH = SCREEN_WIDTH;
export const TILEMAP_HEIGHT = SCREEN_HEIGHT;

// Measured 2C02 emphasis attenuation used by the NES core (Ppu.js).
export const NES_EMPHASIS_ATTENUATION = 0.84;

function isPalRegion(region) {
  return region === 'pal' || region === 'dendy';
}

/**
 * Decode the PPUMASK colour control bits: bit 0 = grayscale, bits 5-7 =
 * red/green/blue emphasis (bits 5 and 6 swap on PAL/Dendy).
 */
export function nesColorControl(mask = 0, region = 'ntsc') {
  const value = Number(mask) & 0xff;
  const swap = isPalRegion(region);
  const bit = (kind) => nesColorBit(kind, swap ? 'pal' : 'ntsc');
  return {
    mask: value,
    region: swap ? 'pal' : 'ntsc',
    palSwap: swap,
    grayscale: (value & 0x01) !== 0,
    red: (value & bit('red')) !== 0,
    green: (value & bit('green')) !== 0,
    blue: (value & bit('blue')) !== 0,
  };
}

/** PPUMASK bit for one colour-control switch ('gray'/'grayscale', 'red', 'green', 'blue'). */
export function nesColorBit(kind, region = 'ntsc') {
  const swap = isPalRegion(region);
  if (kind === 'gray' || kind === 'grayscale' || kind === 'greyscale') return 0x01;
  if (kind === 'red') return swap ? 0x40 : 0x20;
  if (kind === 'green') return swap ? 0x20 : 0x40;
  if (kind === 'blue') return 0x80;
  return 0;
}

/**
 * Output RGB for one NES colour index (0-63) after the PPUMASK grayscale mask
 * and emphasis attenuation, matching the core's EMPHASIS_RGB table: grayscale
 * masks to $30 first; each active emphasis bit darkens the other two channels
 * by 16 % (0.84); columns $xE/$xF are unaffected; PAL/Dendy swaps red/green.
 */
export function nesOutputRgb(paletteRgb, color, mask = 0, region = 'ntsc') {
  const raw = (Number(color) || 0) & 0x3f;
  const value = Number(mask) & 0xff;
  const lookup = ((value & 0x01) ? raw & 0x30 : raw) & 0x3f;
  let r = paletteRgb[lookup * 3] ?? 0;
  let g = paletteRgb[lookup * 3 + 1] ?? 0;
  let b = paletteRgb[lookup * 3 + 2] ?? 0;
  let emphasis = (value >> 5) & 7;
  if (emphasis !== 0 && (lookup & 0x0f) <= 0x0d) {
    if (isPalRegion(region)) emphasis = ((emphasis & 1) << 1) | ((emphasis & 2) >> 1) | (emphasis & 4);
    let rr = r;
    let gg = g;
    let bb = b;
    if (emphasis & 1) {
      gg *= NES_EMPHASIS_ATTENUATION;
      bb *= NES_EMPHASIS_ATTENUATION;
    }
    if (emphasis & 2) {
      rr *= NES_EMPHASIS_ATTENUATION;
      bb *= NES_EMPHASIS_ATTENUATION;
    }
    if (emphasis & 4) {
      rr *= NES_EMPHASIS_ATTENUATION;
      gg *= NES_EMPHASIS_ATTENUATION;
    }
    r = Math.trunc(rr);
    g = Math.trunc(gg);
    b = Math.trunc(bb);
  }
  return [r, g, b];
}

/** 64-entry RGB output table with grayscale/emphasis applied (for previews). */
export function nesOutputPalette(paletteRgb, mask = 0, region = 'ntsc') {
  const out = new Uint8Array(64 * 3);
  for (let color = 0; color < 64; color++) {
    const [r, g, b] = nesOutputRgb(paletteRgb, color, mask, region);
    out[color * 3] = r;
    out[color * 3 + 1] = g;
    out[color * 3 + 2] = b;
  }
  return out;
}

/** Decode the 256-byte OAM page into 64 sprite entries. */
export function decodeOam(oam) {
  const sprites = [];
  for (let i = 0; i < 64; i++) {
    const base = i * 4;
    const y = oam[base] & 0xff;
    const tile = oam[base + 1] & 0xff;
    const attr = oam[base + 2] & 0xff;
    const x = oam[base + 3] & 0xff;
    sprites.push({
      index: i,
      x,
      y,
      tile,
      attr,
      palette: attr & 3,
      flipH: (attr & 0x40) !== 0, // horizontal flip
      flipV: (attr & 0x80) !== 0, // vertical flip
      priority: (attr & 0x20) !== 0, // behind background
      visible: y < 0xef, // Y is top - 1; $EF-$FF is off-screen
    });
  }
  return sprites;
}

/**
 * Render one 4 KB pattern bank (256 tiles) as 128x128 RGBA pixels.
 * colorIndices: 4 NES colour indices (0-63) for pixel values 0..3.
 * paletteRgb: 64 * 3 RGB master palette entries.
 */
export function renderPatternTable(pattern, bank, colorIndices, paletteRgb) {
  const width = PATTERN_SIZE;
  const height = PATTERN_SIZE;
  const out = new Uint8ClampedArray(width * height * 4);
  const base = bank ? 0x1000 : 0;
  const rgb = [0, 1, 2, 3].map((i) => {
    const color = (colorIndices[i] ?? 0) & 0x3f;
    return [paletteRgb[color * 3] ?? 0, paletteRgb[color * 3 + 1] ?? 0, paletteRgb[color * 3 + 2] ?? 0];
  });
  for (let tile = 0; tile < 256; tile++) {
    const tileX = (tile % 16) * 8;
    const tileY = Math.floor(tile / 16) * 8;
    const tileBase = base + tile * 16;
    for (let row = 0; row < 8; row++) {
      const low = pattern[tileBase + row] ?? 0;
      const high = pattern[tileBase + row + 8] ?? 0;
      for (let col = 0; col < 8; col++) {
        const bit = 7 - col;
        const pixel = ((low >> bit) & 1) | (((high >> bit) & 1) << 1);
        const [r, g, b] = rgb[pixel];
        const offset = ((tileY + row) * width + tileX + col) * 4;
        out[offset] = r;
        out[offset + 1] = g;
        out[offset + 2] = b;
        out[offset + 3] = 255;
      }
    }
  }
  return out;
}

/**
 * Physical 1 KB VRAM bank (0..3) backing logical nametable `nt` ($2000, $2400,
 * $2800, $2C00) for an NES mirroring mode. Bank 0/1 live in `nametables`
 * (vram $000-$7FF), bank 2/3 are the four-screen bank in `nametables2`
 * (vram $800-$FFF).
 */
export function nesPhysicalBank(mirroring, nt) {
  const table = nt & 3;
  switch (mirroring) {
    case 'vertical':
      return table & 1;
    case 'four':
      return table;
    case 'single-high':
      return 1;
    case 'single':
    case 'single-low':
      return 0;
    case 'horizontal':
    default:
      return (table >> 1) & 1;
  }
}

/** Read one byte (offset 0..$3FF) from logical nametable `nt` with mirroring. */
export function nesReadNametable(gfx, nt, offset) {
  const bank = nesPhysicalBank(gfx.mirroring, nt);
  const off = offset & 0x3ff;
  if (bank >= 2) return gfx.nametables2 ? gfx.nametables2[(bank - 2) * 0x400 + off] ?? 0 : 0;
  return gfx.nametables[bank * 0x400 + off] ?? 0;
}

/**
 * Vertical tile position for a visible scanline. Coarse Y wraps from row 29
 * (240 lines) to row 0 and toggles the vertical nametable bit; rows 30/31 are
 * attribute data and are only reached when Y 240..255 is written explicitly
 * (then coarse Y wraps 31->0 without toggling the nametable).
 */
function nesVerticalTile(scrollY, baseNtY, screenY) {
  if (scrollY < 240) {
    let y = scrollY + screenY;
    let ntY = baseNtY;
    if (y >= 240) {
      y -= 240;
      ntY ^= 1;
    }
    return { ntY, row: y >> 3, fineY: y & 7, localY: y };
  }
  const y = scrollY + screenY;
  const row = (y >> 3) & 31;
  const fineY = y & 7;
  return { ntY: baseNtY, row, fineY, localY: (row << 3) | fineY };
}

/**
 * Decode one background tile on the 256x240 screen at (screenX, screenY):
 * world position after scroll, logical nametable, tile index, palette and raw
 * attribute byte. Uses the same scroll and mirroring rules as renderNesScreen.
 */
export function nesTileAt(gfx, screenX, screenY) {
  const x = Math.max(0, Math.min(SCREEN_WIDTH - 1, Math.floor(screenX)));
  const y = Math.max(0, Math.min(SCREEN_HEIGHT - 1, Math.floor(screenY)));
  const scrollX = gfx.scrollX ?? 0;
  const scrollY = gfx.scrollY ?? 0;
  const baseNtY = gfx.scrollNtY ?? 0;
  const worldX = (((gfx.scrollNtX ?? 0) * 256 + scrollX + x) % 512 + 512) % 512;
  const worldY = (((baseNtY * 256 + scrollY + y) % 512) + 512) % 512;
  const ntX = worldX >= 256 ? 1 : 0;
  const localX = worldX - ntX * 256;
  const col = localX >> 3;
  const { ntY, row, fineY, localY } = nesVerticalTile(scrollY, baseNtY, y);
  const nametable = (ntY << 1) | ntX;
  const tile = nesReadNametable(gfx, nametable, row * 32 + col);
  const attr = nesReadNametable(gfx, nametable, 0x3c0 + ((row >> 2) << 3) + (col >> 2));
  const shift = ((row & 2) << 1) | (col & 2);
  return {
    x,
    y,
    worldX,
    worldY,
    nametable,
    physicalBank: nesPhysicalBank(gfx.mirroring, nametable),
    col,
    row,
    localX,
    localY,
    fineX: localX & 7,
    fineY: localY & 7,
    tile,
    attr,
    palette: (attr >> shift) & 3,
    shift,
  };
}

/**
 * Render the 256x240 NES PPU output from a graphics snapshot: background with
 * scroll (t/x), mirroring, palette RAM and, unless `sprites: false`, the OAM
 * sprite overlay (8 per scanline, flips, priority, 8x16, left clipping,
 * greyscale and the greyscale/left-column bits of PPUMASK).
 */
export function renderNesScreen(gfx, { sprites = true } = {}) {
  const out = new Uint8ClampedArray(SCREEN_WIDTH * SCREEN_HEIGHT * 4);
  const pattern = gfx.pattern ?? new Uint8Array(0);
  const oam = gfx.oam ?? new Uint8Array(256);
  const palette = gfx.palette ?? new Uint8Array(32);
  const paletteRgb = gfx.paletteRgb ?? new Uint8Array(192);
  const mask = gfx.mask ?? 0x1e;
  const region = gfx.region ?? 'ntsc';
  const bgEnabled = (mask & 0x08) !== 0;
  const spritesEnabled = sprites && (mask & 0x10) !== 0;
  const showBgLeft = (mask & 0x02) !== 0;
  const showSpLeft = (mask & 0x04) !== 0;
  const bgPattern = gfx.backgroundTable === 0x1000 ? 0x1000 : 0;
  const spPattern = gfx.spriteTable === 0x1000 ? 0x1000 : 0;
  const spriteHeight = gfx.spriteHeight === 16 ? 16 : 8;
  const outputPalette = nesOutputPalette(paletteRgb, mask, region);

  const colors = [];
  for (let ci = 0; ci < 32; ci++) {
    const color = (palette[ci] ?? 0) & 0x3f;
    colors.push([outputPalette[color * 3], outputPalette[color * 3 + 1], outputPalette[color * 3 + 2]]);
  }

  const scrollX = gfx.scrollX ?? 0;
  const scrollY = gfx.scrollY ?? 0;
  const baseX = (gfx.scrollNtX ?? 0) * 256 + scrollX;
  const baseNtY = gfx.scrollNtY ?? 0;

  // Per-column horizontal scroll mapping (constant for every scanline).
  const colNtX = new Uint8Array(SCREEN_WIDTH);
  const col = new Uint8Array(SCREEN_WIDTH);
  const fineX = new Uint8Array(SCREEN_WIDTH);
  for (let x = 0; x < SCREEN_WIDTH; x++) {
    const worldX = ((baseX + x) % 512 + 512) % 512;
    colNtX[x] = worldX >= 256 ? 1 : 0;
    const localX = worldX - colNtX[x] * 256;
    col[x] = localX >> 3;
    fineX[x] = localX & 7;
  }

  for (let y = 0; y < SCREEN_HEIGHT; y++) {
    const { ntY, row, fineY } = nesVerticalTile(scrollY, baseNtY, y);
    const attrRow = (row >> 2) << 3;

    // Sprite evaluation for this scanline: first 8 sprites in OAM range.
    const lineSprites = [];
    if (spritesEnabled) {
      for (let i = 0; i < 64; i++) {
        const spriteY = oam[i * 4] ?? 0;
        let sRow = y - (spriteY + 1);
        if (sRow < 0 || sRow >= spriteHeight) continue;
        if (lineSprites.length === 8) break;
        const tile = oam[i * 4 + 1] ?? 0;
        const attr = oam[i * 4 + 2] ?? 0;
        const sx = oam[i * 4 + 3] ?? 0;
        if (attr & 0x80) sRow = spriteHeight - 1 - sRow;
        let address;
        if (spriteHeight === 8) {
          address = spPattern + tile * 16 + sRow;
        } else {
          const table = tile & 1 ? 0x1000 : 0;
          let tileIndex = tile & 0xfe;
          let r = sRow;
          if (r >= 8) {
            tileIndex += 1;
            r -= 8;
          }
          address = table + tileIndex * 16 + r;
        }
        lineSprites.push({
          attr,
          sx,
          low: pattern[address] ?? 0,
          high: pattern[address + 8] ?? 0,
        });
      }
    }

    for (let x = 0; x < SCREEN_WIDTH; x++) {
      let colorIndex = 0;
      let bgPixel = 0;
      if (bgEnabled && (x >= 8 || showBgLeft)) {
        const nt = (ntY << 1) | colNtX[x];
        const tile = nesReadNametable(gfx, nt, row * 32 + col[x]);
        const attr = nesReadNametable(gfx, nt, 0x3c0 + attrRow + (col[x] >> 2));
        const shift = ((row & 2) << 1) | (col[x] & 2);
        const bgPal = (attr >> shift) & 3;
        const tileBase = bgPattern + tile * 16;
        const low = pattern[tileBase + fineY] ?? 0;
        const high = pattern[tileBase + fineY + 8] ?? 0;
        const bit = 7 - fineX[x];
        const pixel = ((low >> bit) & 1) | (((high >> bit) & 1) << 1);
        if (pixel !== 0) {
          bgPixel = pixel;
          colorIndex = bgPal * 4 + pixel;
        }
      }

      if (spritesEnabled && (x >= 8 || showSpLeft)) {
        for (let s = 0; s < lineSprites.length; s++) {
          const sprite = lineSprites[s];
          const dx = x - sprite.sx;
          if (dx < 0 || dx > 7) continue;
          const bit = sprite.attr & 0x40 ? dx : 7 - dx;
          const pixel = ((sprite.low >> bit) & 1) | (((sprite.high >> bit) & 1) << 1);
          if (pixel === 0) continue;
          if (!(sprite.attr & 0x20) || bgPixel === 0) {
            colorIndex = 0x10 + (sprite.attr & 3) * 4 + pixel;
          }
          break; // first opaque sprite pixel wins, even when it is behind BG
        }
      }

      const [r, g, b] = colors[colorIndex];
      const offset = (y * SCREEN_WIDTH + x) * 4;
      out[offset] = r;
      out[offset + 1] = g;
      out[offset + 2] = b;
      out[offset + 3] = 255;
    }
  }
  return out;
}

/** RGB triple and NES colour index of one folded palette entry (0-31), with optional PPUMASK colour control. */
export function paletteSwatch(palette, index, paletteRgb, { mask = 0, region = 'ntsc' } = {}) {
  const nes = (palette[index & 31] ?? 0) & 0x3f;
  const [r, g, b] = nesOutputRgb(paletteRgb, nes, mask, region);
  return { nes, r, g, b };
}

/** Pattern table preview colours: background palette 0 (entries 0..3). */
export function backgroundPaletteColors(palette) {
  return [0, 1, 2, 3].map((i) => (palette[i] ?? 0) & 0x3f);
}

/** APU mixer channels shown in the debugger's APU Mixer tab. */
export const APU_MIXER_CHANNELS = [
  { id: 'pulse1', label: 'Pulse 1', max: 15 },
  { id: 'pulse2', label: 'Pulse 2', max: 15 },
  { id: 'triangle', label: 'Triangle', max: 15 },
  { id: 'noise', label: 'Noise', max: 15 },
  { id: 'dmc', label: 'DMC', max: 127 },
  { id: 'pcm', label: 'MMC5 PCM', max: 255 },
  { id: 'mix', label: 'Mix', max: 1 },
];

/** Convert a channel level (raw channel units or normalised 0..1) to a 0-100 % bar. */
export function apuLevelPercent(channelId, value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  let normalized = numeric;
  if (numeric > 1) {
    const id = channelId === 'mmc5' ? 'pcm' : channelId;
    const meta = APU_MIXER_CHANNELS.find((channel) => channel.id === id);
    normalized = numeric / (meta ? meta.max : 1);
  }
  return Math.max(0, Math.min(100, Math.round(normalized * 100)));
}

/** Turn gfx.apuMixer into per-channel frame bars (last frames, oldest -> newest). */
export function apuMixerSummary(mixer) {
  if (!mixer || typeof mixer !== 'object') {
    return { frames: 0, window: 60, rows: [] };
  }
  const history = Array.isArray(mixer.history) ? mixer.history : [];
  const channelIds = Array.isArray(mixer.channels) && mixer.channels.length
    ? mixer.channels
    : APU_MIXER_CHANNELS.map((channel) => channel.id);
  const peaks = mixer.peaks || {};
  const lastEntry = mixer.last || (history.length ? history[history.length - 1] : null) || {};
  const current = mixer.current || lastEntry || {};
  const rows = APU_MIXER_CHANNELS.filter((channel) => channelIds.includes(channel.id)).map((channel) => {
    const levels = history.map((entry) => {
      const value = Number(entry && entry[channel.id]);
      return Number.isFinite(value) ? Math.max(0, value) : 0;
    });
    const last = Number.isFinite(Number(lastEntry[channel.id])) ? Number(lastEntry[channel.id]) : (levels.length ? levels[levels.length - 1] : 0);
    const peakRaw = Number(peaks[channel.id]);
    const peak = Number.isFinite(peakRaw) && peakRaw > 0 ? peakRaw : (levels.length ? Math.max(...levels) : 0);
    const cur = Number.isFinite(Number(current[channel.id])) ? Number(current[channel.id]) : last;
    return {
      id: channel.id,
      label: channel.label,
      levels,
      last,
      peak,
      current: cur,
      lastPct: apuLevelPercent(channel.id, last),
      peakPct: apuLevelPercent(channel.id, peak),
      currentPct: apuLevelPercent(channel.id, cur),
    };
  });
  return { frames: history.length, window: Number(mixer.window) || 60, rows };
}

/**
 * CPU cycle counters for 6502 snapshots (Round 31): the zero-based tick
 * counter (cpu.cycles) and the absolute timeline (cycleBase + cycles, first
 * opcode at absolute cycle 7). Missing fields stay null so the panel shows
 * "not available" instead of an invented value.
 */
export function nesCycleCounters(snap) {
  const s = snap && typeof snap === 'object' ? snap : {};
  const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const ticks = num(s.ticks);
  const absolute = num(s.absoluteCycles);
  const base = num(s.cycleBase);
  return [
    {
      id: 'ticks',
      label: 'Ticks',
      value: ticks,
      title: 'CPU tick counter (cpu.cycles), zero-based since reset; the first opcode starts at tick 0',
    },
    {
      id: 'absolute',
      label: 'Absolute',
      value: absolute,
      title: base === null
        ? 'Absolute CPU cycles (cpu.absoluteCycles = cycleBase + cycles); the snapshot does not provide cycleBase'
        : `Absolute CPU cycles (cpu.absoluteCycles = cycleBase ${base} + cycles); includes the 7-cycle synchronous reset sequence`,
    },
  ];
}

/** Rows for the APU status: frame counter mode/IRQ, pulse sweep/mute, DMC,
 *  frame-IRQ reads and CPU IRQ-poll delay (Round 36 + Round 47). */
export function apuIrqRows(mixer) {
  const NA = 'not available';
  if (!mixer || typeof mixer !== 'object') {
    return [
      ['Frame counter mode', NA, 'APU frame counter mode (frameMode5): the core snapshot does not provide this field.'],
      ['Frame IRQ', NA, 'APU frame sequencer flag, inhibit and mode (frameIrq, frameIrqInhibit, frameMode5).'],
      ['Pulse 1 sweep', NA, 'Pulse 1 sweep target and mute flag (pulse1.sweepTarget, pulse1.muted): the core snapshot does not provide this field.'],
      ['Pulse 2 sweep', NA, 'Pulse 2 sweep target and mute flag (pulse2.sweepTarget, pulse2.muted): the core snapshot does not provide this field.'],
      ['DMC', NA, 'DMC remaining length, current address and DMA halt cycles (dmc.length, dmc.address, dmc.dmaHaltCyclesRunning): the core snapshot does not provide this field.'],
      ['Frame status reads', NA, `Pending $4015 frame-IRQ status reads (frameStatusReads): the core snapshot does not provide this field.`],
      ['IRQ poll delay', NA, `CPU IRQ-poll delay (irqPollDelayed): the core snapshot does not provide this field.`],
    ];
  }
  const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const bool = (value) => (typeof value === 'boolean' ? value : null);
  const yesNo = (value) => (value === null ? NA : value ? 'yes' : 'no');
  const hex3 = (value) => `$${value.toString(16).toUpperCase().padStart(3, '0')}`;
  const hex4 = (value) => `$${(value & 0xffff).toString(16).toUpperCase().padStart(4, '0')}`;
  const hasReads = Array.isArray(mixer.frameStatusReads);
  let readsValue = NA;
  if (hasReads) {
    const reads = mixer.frameStatusReads
      .filter((read) => read && typeof read === 'object' && Number.isFinite(read.cycle))
      .map((read) => ({ cycle: Math.floor(read.cycle), setAtRead: !!read.setAtRead }));
    if (reads.length === 0) readsValue = 'none';
    else {
      const items = reads.slice(0, 3).map((read) => `cycle ${read.cycle} · set at read ${read.setAtRead ? 'yes' : 'no'}`);
      readsValue = `${reads.length} pending · ${items.join(' · ')}${reads.length > 3 ? ` · +${reads.length - 3} more` : ''}`;
    }
  }
  const pollDelayed = bool(mixer.irqPollDelayed);
  const pollValue = pollDelayed === null
    ? NA
    : pollDelayed
      ? 'delayed · next instruction runs before the IRQ'
      : 'normal · IRQ polled after the instruction';
  const irqLine = bool(mixer.irqLine);
  const frameIrq = bool(mixer.frameIrq);
  const frameInhibit = bool(mixer.frameIrqInhibit);
  const frameMode5 = bool(mixer.frameMode5);
  const frameStep = num(mixer.frameStep);
  const dmcIrq = bool(mixer.dmcIrq);
  const frameValue = frameIrq === null && frameInhibit === null && frameMode5 === null && frameStep === null
    ? NA
    : `flag ${yesNo(frameIrq)} · inhibit ${yesNo(frameInhibit)} · ${frameMode5 === null ? `mode ${NA}` : frameMode5 ? '5-step' : '4-step'} · step ${frameStep ?? NA}`;
  const frameMode = frameMode5 === null ? NA : frameMode5 ? '5-step' : '4-step';
  const frameModeDesc = frameMode5 === null
    ? 'APU frame counter mode (frameMode5) is not available from the core snapshot.'
    : `APU frame counter from the live core: $4017 bit 7 (frameMode5) selects the ${frameMode} sequencer · step ${frameStep ?? NA} · the 5-step mode raises no frame IRQ; the 4-step mode raises it at tick 29829`;
  const pulseRow = (channel, label) => {
    const pulse = mixer[channel];
    const fallback = `${label} sweep target and mute flag (${channel}.sweepTarget, ${channel}.muted): the core snapshot does not provide this field.`;
    if (!pulse || typeof pulse !== 'object') return [label, NA, fallback];
    const target = num(pulse.sweepTarget);
    const muted = bool(pulse.muted);
    if (target === null && muted === null) return [label, NA, fallback];
    const value = `target ${target === null ? NA : hex3(target)} · ${muted === null ? `mute ${NA}` : muted ? 'muted' : 'not muted'}`;
    return [
      label,
      value,
      `Pulse sweep target from ${channel}.sweepTarget() (current timer period shifted by the sweep shift/negate; pulse 1 uses one's-complement bias) · muted = the sweep unit silences the channel (period < 8 or target > $7FF) · target is a timer period, not a mix level`,
    ];
  };
  const dmc = mixer.dmc && typeof mixer.dmc === 'object' ? mixer.dmc : null;
  let dmcValue = NA;
  if (dmc) {
    const length = num(dmc.length);
    const address = num(dmc.address);
    const haltRunning = bool(dmc.dmaHaltCyclesRunning) ?? bool(dmc.dmaActive);
    const pending = bool(dmc.dmaPending);
    if (length !== null || address !== null || haltRunning !== null || pending === true) {
      const parts = [];
      parts.push(length === null ? `length ${NA}` : `length ${length} B`);
      parts.push(address === null ? `address ${NA}` : `address ${hex4(address)}`);
      parts.push(haltRunning === null ? `DMA halt ${NA}` : haltRunning ? 'DMA halt cycles running' : 'DMA halt cycles idle');
      if (pending === true) parts.push('DMA pending');
      dmcValue = parts.join(' · ');
    }
  }
  const dmcDesc = dmc
    ? `DMC channel from the live core: remaining bytes (length), current sample address and whether the CPU halt cycles of a DMC DMA are running (dmaHaltCyclesRunning) · DMC IRQ ${yesNo(dmcIrq)}`
    : `DMC remaining length, current address and DMA halt cycles (dmc.length, dmc.address, dmc.dmaHaltCyclesRunning): the core snapshot does not provide this field.`;
  return [
    ['Frame counter mode', frameMode, frameModeDesc],
    ['Frame IRQ', frameValue, `APU frame sequencer from the live core: frameIrq flag, frameIrqInhibit, 4-step/5-step mode and step index · DMC IRQ ${yesNo(dmcIrq)}`],
    pulseRow('pulse1', 'Pulse 1 sweep'),
    pulseRow('pulse2', 'Pulse 2 sweep'),
    ['DMC', dmcValue, dmcDesc],
    ['Frame status reads', readsValue, `Pending $4015 frame-IRQ status reads (frameStatusReads): each read takes effect at its cycle and clears the frame IRQ only when setAtRead is false. All status bits resolve at the read cycle via length clocks, the read-only DMC shadow (max 64 events) and the frame-IRQ window; this is a projection, not a full register-write replay (model note, not an error).`],
    ['IRQ poll delay', pollValue, `CPU IRQ-poll delay (irqPollDelayed): CLI, SEI and PLP delay the next IRQ poll by one instruction · CPU IRQ line ${yesNo(irqLine)} · APU IRQ output ${frameIrq === null && dmcIrq === null ? NA : (frameIrq && frameInhibit !== true) || dmcIrq ? 'asserted' : 'clear'}`],
  ];
}

function hex2(value) {
  return (value & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

function hex4(value) {
  return (value & 0xffff).toString(16).toUpperCase().padStart(4, '0');
}

// Round 45: mapper support labels and lookup helpers (mapperSupportInfo /
// mapperSupportTable answers come from the snapshot; no core import here).
const NES_MAPPER_KIND_LABELS = Object.freeze({
  implemented: 'implemented',
  fallback: 'documented fallback',
  unsupported: 'not supported',
});

/** Human label for mapperSupportInfo().kind, or "not available". */
export function nesMapperKindLabel(kind) {
  return NES_MAPPER_KIND_LABELS[kind] ?? 'not available';
}

/** Counts of implemented / fallback / unsupported entries, from snapshot fields or the 0-255 table. */
export function nesMapperSupportCounts(mapper) {
  const counts = mapper && mapper.supportCounts;
  if (counts && Number.isFinite(counts.total) && Number.isFinite(counts.implemented)
    && Number.isFinite(counts.fallback) && Number.isFinite(counts.unsupported)) {
    return { total: counts.total, implemented: counts.implemented, fallback: counts.fallback, unsupported: counts.unsupported };
  }
  const table = mapper && Array.isArray(mapper.supportTable) ? mapper.supportTable : null;
  if (!table) return null;
  const out = { total: table.length, implemented: 0, fallback: 0, unsupported: 0 };
  for (const entry of table) {
    if (entry && entry.kind === 'implemented') out.implemented += 1;
    else if (entry && entry.kind === 'fallback') out.fallback += 1;
    else out.unsupported += 1;
  }
  return out;
}

/** One-line summary of the 0-255 mapper support counts. */
export function nesMapperSupportSummary(counts) {
  if (!counts) return 'not available';
  return `${counts.implemented} implemented · ${counts.fallback} documented fallback · ${counts.unsupported} unsupported (0–255)`;
}

/**
 * Answer for a chosen mapper ID (0-4095): implemented, documented fallback,
 * not supported or invalid, with the core reason. Uses supportLookup (0-4095),
 * supportTable (0-255) or the loaded ROM's own support info.
 */
export function nesMapperLookup(gfx, requestedId) {
  const mapper = gfx && gfx.mapper && typeof gfx.mapper === 'object' ? gfx.mapper : null;
  const counts = nesMapperSupportCounts(mapper);
  const loadedId = mapper && Number.isInteger(mapper.id) ? mapper.id : null;
  const loadedName = mapper && typeof mapper.name === 'string' && mapper.name ? mapper.name : null;
  const lookup = mapper && Array.isArray(mapper.supportLookup) ? mapper.supportLookup : null;
  const table = mapper && Array.isArray(mapper.supportTable) ? mapper.supportTable : null;
  const support = mapper && mapper.support && typeof mapper.support === 'object' ? mapper.support : null;
  const available = !!(lookup || table || support);
  const base = {
    counts,
    countsText: nesMapperSupportSummary(counts),
    loadedId,
    loadedName,
    lookupAvailable: available,
  };
  const raw = requestedId === null || requestedId === undefined ? '' : String(requestedId).trim();
  if (raw === '') {
    return { ...base, id: null, kind: 'invalid', label: 'invalid ID', supported: null, name: null, reason: 'enter an integer mapper ID from 0 to 4095' };
  }
  const id = Number(raw);
  if (!Number.isInteger(id)) {
    return { ...base, id: null, kind: 'invalid', label: 'invalid ID', supported: null, name: null, reason: `"${raw}" is not an integer mapper ID; enter a number from 0 to 4095` };
  }
  if (id < 0 || id > 0xfff) {
    return { ...base, id, kind: 'invalid', label: 'invalid ID', supported: null, name: null, reason: `mapper ID ${id} is out of range; valid IDs are 0–255 (iNES) and up to 4095 (NES 2.0)` };
  }
  let entry = null;
  if (lookup && id < lookup.length) entry = lookup[id];
  if (!entry && table && id < table.length) entry = table[id];
  if (!entry && support && support.id === id) entry = support;
  if (!entry) {
    return {
      ...base,
      id,
      kind: 'unavailable',
      label: 'not available',
      supported: null,
      name: null,
      reason: available
        ? `the snapshot has no support entry for mapper ${id} (loaded ROM mapper ${loadedId ?? '?'})`
        : 'mapperSupportTable is not available from the snapshot',
    };
  }
  return {
    ...base,
    id,
    kind: entry.kind,
    label: nesMapperKindLabel(entry.kind),
    supported: !!entry.supported,
    name: typeof entry.name === 'string' && entry.name ? entry.name : null,
    reason: typeof entry.reason === 'string' && entry.reason ? entry.reason : 'no reason recorded',
  };
}

/** Rows for the chosen-ID lookup: [name, value, description]. */
export function nesMapperLookupRows(gfx, requestedId) {
  const result = nesMapperLookup(gfx, requestedId);
  const loaded = result.loadedId === null
    ? 'none'
    : `#${result.loadedId}${result.loadedName ? ` ${result.loadedName}` : ''}`;
  const tableText = result.counts ? result.countsText : 'not available';
  if (result.kind === 'invalid') {
    const shown = String(requestedId ?? '').trim() || '—';
    return [
      ['Selected mapper', result.id === null ? shown : `#${result.id}`, `invalid input · ${result.reason}`],
      ['Support status', 'invalid ID', `loaded ROM mapper ${loaded} · table 0–255: ${tableText}`],
    ];
  }
  if (result.kind === 'unavailable') {
    return [
      ['Selected mapper', `#${result.id}`, `chosen mapper ID ${result.id} · loaded ROM mapper ${loaded}`],
      ['Support status', 'not available', `${result.reason} · table 0–255: ${tableText}`],
    ];
  }
  const statusDesc = result.kind === 'implemented'
    ? 'implemented: an exact mapper is registered for this ID and createMapper returns it'
    : result.kind === 'fallback'
      ? 'documented fallback: createMapper accepts this ID, but the implementation is a documented fallback, not an exact mapper'
      : 'not supported: createMapper rejects this ID with the reason below';
  return [
    ['Selected mapper', `#${result.id}${result.name ? ` · ${result.name}` : ''}`, `chosen mapper ID ${result.id} · loaded ROM mapper ${loaded}`],
    ['Support status', result.label, `${statusDesc} · table 0–255: ${tableText}`],
    ['Reason', result.reason, result.kind === 'unsupported'
      ? `core mapperSupportInfo(${result.id}) · createMapper rejects mapper ${result.id}`
      : `core mapperSupportInfo(${result.id})`],
  ];
}

/**
 * Round 48: rows for the NES Timing tab from the adapter timing snapshot:
 * PPU position, VBlank start, R55 sprite overflow, sprite-0 timing, DMC
 * loop/IRQ state and MMC3 IRQ/A12 filter state. Values are live core fields
 * (missing fields read "not available").
 */
export function nesTimingRows(timing) {
  const NA = 'not available';
  if (!timing || typeof timing !== 'object') {
    return [['Timing', '—', 'No NES timing snapshot available.']];
  }
  const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const bool = (value) => (typeof value === 'boolean' ? value : null);
  const hex4 = (value) => `$${(value & 0xffff).toString(16).toUpperCase().padStart(4, '0')}`;
  const yesNo = (value) => (value === null ? NA : value ? 'yes' : 'no');
  const onOff = (value) => (value === null ? NA : value ? 'on' : 'off');
  const frame = num(timing.frame);
  const scanline = num(timing.scanline);
  const dot = num(timing.dot);
  const region = typeof timing.region === 'string' && timing.region ? timing.region.toUpperCase() : NA;
  const vblank = timing.vblank && typeof timing.vblank === 'object' ? timing.vblank : {};
  const vbScan = num(vblank.scanline);
  const vblankValue = vbScan === null
    ? NA
    : `scanline ${vbScan} · dot ${num(vblank.dot) ?? 1} (${region})`;
  const overflow = timing.overflow && typeof timing.overflow === 'object' ? timing.overflow : {};
  const overflowFlag = bool(overflow.flag);
  const s0 = timing.sprite0 && typeof timing.sprite0 === 'object' ? timing.sprite0 : null;
  let s0Value = NA;
  let s0Desc = 'Sprite-0 hit fields (frame, scanline, dot) are not available from the core snapshot.';
  if (s0) {
    const line = num(s0.line);
    const hitDot = num(s0.dot);
    const hitFrame = num(s0.frame);
    if (s0.hit && line !== null) {
      s0Value = `frame ${hitFrame ?? NA} · scanline ${line} · dot ${hitDot ?? NA}`;
    } else if (s0.hit) {
      s0Value = `flag set · frame ${hitFrame ?? NA} · scanline ${NA} · dot ${NA}`;
    } else {
      s0Value = hitFrame === null ? 'no hit in this frame' : `no hit in frame ${hitFrame}`;
    }
    s0Desc = 'First sprite-0 hit of the frame from the core ($2002 bit 6; ppu.sprite0HitLine/Dot), with the frame number stored by the adapter when it first saw the hit. R55/R56 rules: a transparent sprite pixel over an opaque background pixel does not hit, sprite pixel x=255 never hits, only the first evaluated unit (secondary slot 0 with OAM index 0) can hit, and only the first hit per frame is latched until pre-render dot 1. Last hits are listed below.';
  }
  const dmc = timing.dmc && typeof timing.dmc === 'object' ? timing.dmc : null;
  let dmcValue = NA;
  let dmcDesc = 'DMC loop and IRQ state (dmc.loop, dmc.irqEnabled, dmc.irqFlag) is not available from the core snapshot.';
  if (dmc) {
    const sampleAddress = num(dmc.sampleAddress);
    const currentAddress = num(dmc.currentAddress);
    const bytesRemaining = num(dmc.bytesRemaining);
    const rateIndex = num(dmc.rateIndex);
    dmcValue = `loop ${onOff(bool(dmc.loop))} · IRQ ${bool(dmc.irqEnabled) === null ? NA : bool(dmc.irqEnabled) ? 'enabled' : 'disabled'} · IRQ flag ${bool(dmc.irqFlag) === null ? NA : bool(dmc.irqFlag) ? 'set' : 'clear'}`;
    dmcDesc = `DMC $4010 bit 6 loop = ${onOff(bool(dmc.loop))}, bit 7 IRQ enable = ${yesNo(bool(dmc.irqEnabled))}, IRQ flag = ${yesNo(bool(dmc.irqFlag))} · sample start ${sampleAddress === null ? NA : `$C000 + (${sampleAddress} << 6) = ${hex4(0xc000 + ((sampleAddress & 0xff) << 6))}`} · current address ${currentAddress === null ? NA : hex4(currentAddress)} · remaining ${bytesRemaining === null ? NA : `${bytesRemaining} B`} · length ${num(dmc.sampleLength) === null ? NA : `${num(dmc.sampleLength)}`} · rate index ${rateIndex ?? NA} · DMA active ${yesNo(bool(dmc.dmaActive))} · DMA pending ${yesNo(bool(dmc.dmaPending))} · R56 edges: a looping sample reloads its start address at the end without setting the IRQ flag; a non-looping sample raises the IRQ flag on the last fetch when enabled; writing $4010 bit 7=0 or any $4015 write clears the DMC flag, a $4015 read does not; the frame and DMC flags are ORed onto the IRQ line and clear independently.`;
    const edges = timing.dmcEdges && typeof timing.dmcEdges === 'object' ? timing.dmcEdges : null;
    if (edges) {
      const last = edges.last && typeof edges.last === 'object' ? edges.last : null;
      const lastText = last && typeof last.kind === 'string'
        ? ` · last edge ${last.kind === 'fall' ? 'fall' : 'rise'} frame ${num(last.frame) ?? NA} scanline ${num(last.line) ?? NA} dot ${num(last.dot) ?? NA}`
        : '';
      dmcDesc += ` · R56 IRQ edges: ${num(edges.rises) ?? NA} rise / ${num(edges.falls) ?? NA} fall${lastText}`;
    }
  }
  const se = timing.spriteEval && typeof timing.spriteEval === 'object' ? timing.spriteEval : null;
  let seValue = NA;
  let seDesc = 'Sprite evaluation fields (evalIndex, evalSlots, evalByte, evalDone, evalOverflow, secondary count) are not available from the core snapshot.';
  if (se) {
    seValue = `index ${num(se.index) ?? NA} · slots ${num(se.slots) ?? NA} · byte ${num(se.byte) ?? NA}/4 · done ${yesNo(bool(se.done))} · secondary ${num(se.secondaryCount) ?? NA}/8`;
    seDesc = `R56 dot-exact sprite evaluation from the live PPU: each in-range sprite copies Y, tile, attr and X on four 2-dot ticks (evalByte 0..3) across the visible dots; evalSlots counts completed secondary slots; the 9th in-range Y sets overflow at dot 129 and consumes three continuation bytes · overflow pending ${yesNo(bool(se.overflowPending))} (remaining ${num(se.overflowRemaining) ?? NA}) · eval OAM address ${num(se.oamAddr) ?? NA} · first slot index ${num(se.firstIndex) ?? NA} · first slot is sprite 0 ${yesNo(bool(se.firstIsSprite0))} · started ${yesNo(bool(se.started))}`;
  }
  const mmc3 = timing.mmc3 && typeof timing.mmc3 === 'object' ? timing.mmc3 : null;
  const rows = [
    ['PPU position', `frame ${frame ?? NA} · scanline ${scanline ?? NA} · dot ${dot ?? NA}`,
      `Live PPU counters from the core (ppu.frame, ppu.scanline, ppu.dot) · region ${region} · $2002 status $${(Number.isFinite(timing.status) ? timing.status & 0xff : 0).toString(16).toUpperCase().padStart(2, '0')}`],
    ['VBlank start', vblankValue,
      'NES $2002 VBlank flag sets at scanline 241 dot 1 (NTSC and PAL; Dendy: scanline 291 dot 1) and the NMI callback commits at dot 2. Note: "dot 316" is not an NES VBlank point — 316 dots is the SMS/GG line-IRQ delay model (LINE_IRQ_DELAY_DOTS = 316), shown in the SMS VDP and Line IRQ views.'],
    ['Sprite overflow', overflowFlag === null ? NA : overflowFlag ? 'set' : 'clear',
      overflowFlag === null
        ? 'PPU $2002 bit 5 (sprite overflow) is not available from the core snapshot.'
        : `PPU $2002 bit 5 (sprite overflow) ${overflowFlag ? 'set' : 'clear'} · R56: sprites for visible line y are evaluated over the dots of line y-1; each in-range sprite needs four 2-dot ticks (Y, tile, attr, X = 8 dots) and the 9th in-range Y sets overflow at dot 129 of that previous line, before any sprite-0 hit on line y · latched until $2002 read or pre-render dot 1`],
    ['Sprite eval', seValue, seDesc],
    ['Sprite-0 timing', s0Value, s0Desc],
    ['DMC loops', dmcValue, dmcDesc],
  ];
  if (mmc3) {
    const rev = typeof mmc3.irqRevision === 'string' && mmc3.irqRevision ? mmc3.irqRevision : NA;
    rows.push([
      'MMC3 IRQ / A12',
      `counter ${num(mmc3.irqCounter) ?? NA} · latch ${num(mmc3.irqLatch) ?? NA} · ${mmc3.irqEnabled ? 'enabled' : 'disabled'} · pending ${mmc3.irqPending ? 'set' : 'clear'}`,
      `MMC3 (revision ${rev}) scanline counter and A12 filter from the live mapper: reload pending ${yesNo(bool(mmc3.irqReload))} · A12 low cycles ${num(mmc3.a12LowCycles) ?? NA} (a falling→rising edge clocks the counter only after ≥3 low cycles; short pulses are filtered) · last A12 ${mmc3.lastA12 ? 'high' : 'low'} · M2 observed ${yesNo(bool(mmc3.m2Observed))} · R55 pins the A12/latch golden trace`,
    ]);
  }
  return rows;
}

/** Rows for the last sprite-0 hits (newest first): [label, position, note]. */
export function nesSprite0Rows(sprite0) {
  const NA = 'not available';
  if (!sprite0 || typeof sprite0 !== 'object') {
    return [['Sprite-0 hits', '—', 'No sprite-0 snapshot available.']];
  }
  const history = Array.isArray(sprite0.history) ? sprite0.history.filter((hit) => hit && typeof hit === 'object') : [];
  if (!history.length) {
    return [['Sprite-0 hits', 'none', 'No sprite-0 hit recorded since reset or rewind.']];
  }
  const total = history.length;
  return history.slice().reverse().map((hit, index) => {
    const frame = Number.isFinite(hit.frame) ? hit.frame : null;
    const line = Number.isFinite(hit.line) ? hit.line : null;
    const dot = Number.isFinite(hit.dot) ? hit.dot : null;
    return [
      index === 0 ? `Hit ${total} (latest)` : `Hit ${total - index}`,
      `frame ${frame ?? NA} · scanline ${line ?? NA} · dot ${dot ?? NA}`,
      index === 0
        ? 'Most recent sprite-0 hit recorded by the adapter (first hit per frame from the core)'
        : 'Earlier sprite-0 hit (last 8 hits are kept)',
    ];
  });
}

/** Rows for the debugger's NES System tab: [name, value, description]. */
export function nesSystemRows(gfx) {
  if (!gfx) return [['System', '—', 'No NES graphics snapshot available.']];
  const mapper = gfx.mapper || {};
  const cart = gfx.cartridge || {};
  const id = Number.isFinite(mapper.id) ? mapper.id : (Number.isFinite(cart.mapperId) ? cart.mapperId : null);
  const name = mapper.name || cart.mapperName || (id === null ? 'Unknown' : `Mapper ${id}`);
  const idText = id === null ? '?' : String(id);
  const format = cart.format || 'iNES';
  const submapper = Number.isFinite(cart.submapper) ? cart.submapper : 0;
  const prgSize = Number.isFinite(cart.prgRomSize) ? cart.prgRomSize : 0;
  const chrSize = Number.isFinite(cart.chrRomSize) ? cart.chrRomSize : 0;
  const prgRamSize = Number.isFinite(cart.prgRamSize) ? cart.prgRamSize : 0;
  const chrRamSize = Number.isFinite(cart.chrRamSize) ? cart.chrRamSize : 0;
  const hasChrRam = cart.hasChrRam ?? chrSize === 0;
  const kib = (bytes) => `${Math.round(bytes / 1024)} KiB`;
  let mirroring = gfx.mirroring || 'unknown';
  switch (mirroring) {
    case 'single-high': mirroring = 'single-screen high'; break;
    case 'single':
    case 'single-low': mirroring = 'single-screen'; break;
    case 'four': mirroring = 'four-screen'; break;
    default: break;
  }
  const chrText = hasChrRam ? `CHR RAM ${kib(chrRamSize)}` : `CHR ROM ${kib(chrSize)}`;
  const mapperDesc = `iNES mapper ${idText}${submapper ? ` · submapper ${submapper}` : ''} · ${format}${cart.fourScreen ? ' · four-screen header' : ''}`;
  const irqRevision = typeof mapper.irqRevision === 'string' && mapper.irqRevision ? mapper.irqRevision : null;
  const support = mapper.support && typeof mapper.support === 'object' ? mapper.support : null;
  const supportCounts = nesMapperSupportCounts(mapper);
  const supportRow = support
    ? [
      'Mapper support',
      nesMapperKindLabel(support.kind),
      `${typeof support.reason === 'string' && support.reason ? support.reason : 'no reason recorded'} · table 0–255: ${nesMapperSupportSummary(supportCounts)}`,
    ]
    : ['Mapper support', 'not available', 'mapperSupportInfo is not available from the snapshot'];
  // Round 47: sprite-0 hit flag ($2002 bit 6) and the left-8-pixel PPUMASK
  // mask (bits 1 and 2). The core does not record the hit scanline/dot, so a
  // set hit says "not available" there instead of inventing a position.
  const sprite0Hit = typeof gfx.sprite0Hit === 'boolean' ? gfx.sprite0Hit : null;
  const sprite0Line = Number.isFinite(gfx.sprite0HitLine) ? gfx.sprite0HitLine : null;
  const sprite0Dot = Number.isFinite(gfx.sprite0HitDot) ? gfx.sprite0HitDot : null;
  // Round 48: the adapter timing snapshot adds the frame of the current hit.
  const timingS0 = gfx.timing && gfx.timing.sprite0 && typeof gfx.timing.sprite0 === 'object' ? gfx.timing.sprite0 : null;
  const sprite0Frame = timingS0 && Number.isFinite(timingS0.frame) ? timingS0.frame : null;
  let sprite0Value = 'not available';
  if (sprite0Hit === false) sprite0Value = 'not set';
  else if (sprite0Hit === true) {
    sprite0Value = `set · ${sprite0Frame === null ? '' : `frame ${sprite0Frame} · `}line ${sprite0Line === null ? 'not available' : sprite0Line} · dot ${sprite0Dot === null ? 'not available' : sprite0Dot}`;
  }
  const leftBg = typeof gfx.left8Background === 'boolean'
    ? gfx.left8Background
    : (Number.isFinite(gfx.mask) ? (gfx.mask & 0x02) !== 0 : null);
  const leftSprites = typeof gfx.left8Sprites === 'boolean'
    ? gfx.left8Sprites
    : (Number.isFinite(gfx.mask) ? (gfx.mask & 0x04) !== 0 : null);
  const leftValue = leftBg === null && leftSprites === null
    ? 'not available'
    : `${leftBg === null ? 'BG not available' : leftBg ? 'BG shown' : 'BG hidden'} · ${leftSprites === null ? 'sprites not available' : leftSprites ? 'sprites shown' : 'sprites hidden'}`;
  return [
    ['Mapper', `${name} · #${idText}`, mapperDesc],
    supportRow,
    ...(irqRevision ? [[
      'IRQ revision',
      irqRevision,
      `IRQ revision ${irqRevision} of the running MMC3 (NES 2.0 submapper) · A = old style (NEC MMC3A), B = Sharp new style, C = hard-wired mirroring, MC-ACC = A12 falling-edge prescaler`,
    ]] : []),
    ['ROM', `${kib(prgSize)} PRG · ${chrText}`, `${format} cartridge${cart.battery ? ' · battery-backed PRG RAM' : ''}`],
    ['PRG RAM', kib(prgRamSize), `Cartridge work RAM at $6000-$7FFF (${prgRamSize} bytes)`],
    ['Mirroring', mirroring, `Nametable arrangement at $2000-$2FFF · PPU ctrl $${hex2(gfx.ctrl ?? 0)} · mask $${hex2(gfx.mask ?? 0)}`],
    ['Scroll', `X ${gfx.scrollX ?? 0} · Y ${gfx.scrollY ?? 0}`, `Coarse nametable ${gfx.scrollNtX ?? 0},${gfx.scrollNtY ?? 0} · background table $${hex4(gfx.backgroundTable ?? 0)} · sprite table $${hex4(gfx.spriteTable ?? 0)}`],
    ['Sprites', `${gfx.spriteHeight ?? 8} px`, `${gfx.spriteHeight === 16 ? '8×16' : '8×8'} sprites · OAM ${gfx.oam ? gfx.oam.length : 0} bytes`],
    ['Sprite 0 hit', sprite0Value, `PPU $2002 bit 6 (sprite 0 hit flag) from the live core · latched until $2002 is read or pre-render dot 1 · hit frame/line/dot are copied only when the core provides them, otherwise "not available" · full hit history in the Timing tab`],
    ['Left 8 pixels', leftValue, `PPUMASK bits 1 and 2 ($02 background, $04 sprites): hidden = the leftmost 8 pixels are masked · mask $${hex2(gfx.mask ?? 0)}`],
  ];
}

/** Format one 256-byte ExRAM page as 16 hex rows ({address, bytes[16]}). */
export function mmc5ExramPage(exram, page = 0) {
  const data = exram || new Uint8Array(0);
  const pages = Math.max(1, Math.ceil(data.length / 256));
  const current = Math.max(0, Math.min(pages - 1, Math.floor(Number(page)) || 0));
  const start = current * 256;
  const end = Math.min(data.length, start + 256);
  const rows = [];
  for (let base = start; base < end; base += 16) {
    const bytes = [];
    for (let i = 0; i < 16 && base + i < end; i++) bytes.push(data[base + i] & 0xff);
    rows.push({ address: base, bytes });
  }
  return { page: current, pages, start, end, rows };
}

/** Rows for the debugger's MMC5 tab: [name, value, description]. */
export function mmc5SummaryRows(mmc5) {
  if (!mmc5) return [['MMC5', 'not present', 'No MMC5 cartridge loaded (current mapper has no ExRAM/MMC5 registers).']];
  const NA = 'not available';
  const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const bool = (value) => (typeof value === 'boolean' ? value : null);
  const hex = (value, width = 2) => (value === null ? NA : value.toString(16).toUpperCase().padStart(width, '0'));
  const yesNo = (value) => (value === null ? NA : value ? 'yes' : 'no');
  const prgModes = ['32 KiB', '2×16 KiB', '16+8+8 KiB', '4×8 KiB'];
  const chrModes = ['8 KiB', '4 KiB', '2 KiB', '1 KiB'];
  const exramModes = ['extra nametable', 'extended attributes', 'CPU read/write', 'CPU read-only'];
  const ntSources = ['CIRAM 0', 'CIRAM 1', 'ExRAM', 'Fill'];
  const variant = typeof mmc5.variant === 'string' && mmc5.variant ? mmc5.variant : NA;
  const prgMode = num(mmc5.prgMode);
  const chrMode = num(mmc5.chrMode);
  const exramMode = num(mmc5.exramMode);
  const prgBanks = num(mmc5.prgBanks);
  const chrBanks = num(mmc5.chrBanks);
  const modeText = (value, names) => (value === null ? NA : `${value} · ${names[value] ?? 'unknown'}`);
  const bankText = prgBanks === null && chrBanks === null
    ? ''
    : ` · ${prgBanks === null ? `PRG ${NA}` : `${prgBanks} PRG banks`} / ${chrBanks === null ? `CHR ${NA}` : `${chrBanks} CHR banks`}`;
  const prgRegs = Array.isArray(mmc5.prgRegs) && mmc5.prgRegs.length === 4 ? mmc5.prgRegs : null;
  const prgRegText = prgRegs ? prgRegs.map((value, i) => `$511${4 + i}=$${hex(num(value))}`).join(' ') : NA;
  const slots = Array.isArray(mmc5.prgSlots) ? mmc5.prgSlots : [];
  const slotText = slots.length
    ? slots.map((slot) => `$${(slot.address || (0x8000 + slot.slot * 0x2000)).toString(16).toUpperCase()}:${slot.ram ? `RAM#${slot.ramBank ?? NA}` : `ROM#${slot.romBank ?? NA}`}`).join(' · ')
    : NA;
  const wramBase = num(mmc5.wramBase);
  const writable = bool(mmc5.prgRamWritable);
  const ramProtect1 = num(mmc5.ramProtect1);
  const ramProtect2 = num(mmc5.ramProtect2);
  const chrRegs = Array.isArray(mmc5.chrRegisters) ? mmc5.chrRegisters : [];
  const chrText = (list, start) => list.map((value, i) => `$512${(start + i).toString(16).toUpperCase()}=${num(value) ?? NA}`).join(' ');
  const chrText8 = chrRegs.length >= 8 ? chrText(chrRegs.slice(0, 8), 0) : NA;
  const chrText12 = chrRegs.length >= 12 ? chrText(chrRegs.slice(8, 12), 8) : NA;
  const chrHigh = num(mmc5.chrHigh);
  const lastChrSet = bool(mmc5.lastChrSet);
  const exramSize = Array.isArray(mmc5.exram) || ArrayBuffer.isView(mmc5.exram) ? mmc5.exram.length : null;
  const ntRaw = Array.isArray(mmc5.ntMap) && mmc5.ntMap.length === 4 ? mmc5.ntMap.map((value) => num(value)) : null;
  const ntText = ntRaw
    ? `${ntRaw.map((value) => `$${hex(value)}`).join(' ')} · ${ntRaw.map((value, i) => `NT${i}=${value === null ? NA : (ntSources[value] ?? 'unknown')}`).join(' · ')}`
    : NA;
  const fillTile = num(mmc5.fillTile);
  const fillAttr = num(mmc5.fillAttr);
  const fillText = fillTile === null && fillAttr === null
    ? NA
    : `tile ${fillTile !== null ? `$${hex(fillTile)}` : NA} · attr ${fillAttr !== null ? `$${hex(fillAttr)} (palette ${fillAttr & 3})` : NA}`;
  const split = mmc5.split && typeof mmc5.split === 'object' ? mmc5.split : {};
  const splitEnabled = bool(split.enabled);
  const splitRight = bool(split.right);
  const splitValue = splitEnabled === null ? NA : splitEnabled ? (splitRight === null ? NA : (splitRight ? 'right side' : 'left side')) : 'off';
  const irq = mmc5.irq && typeof mmc5.irq === 'object' ? mmc5.irq : {};
  const irqTarget = num(irq.target);
  const irqEnabled = bool(irq.enabled);
  const irqPending = bool(irq.pending);
  const irqInFrame = bool(irq.inFrame);
  const irqCounter = num(irq.scanlineCounter);
  const irqLine = bool(irq.line);
  const status5204 = num(irq.status5204);
  const pcmIrqEnabled = bool(irq.pcmIrqEnabled);
  const pcmIrqTripped = bool(irq.pcmIrqTripped);
  const irqValue = irqTarget === null && irqPending === null && irqInFrame === null
    ? NA
    : `target ${irqTarget ?? NA} ($5203) · pending ${yesNo(irqPending)} · in frame ${yesNo(irqInFrame)} ($5204)`;
  const pcm = mmc5.pcm && typeof mmc5.pcm === 'object' ? mmc5.pcm : {};
  const pcmValue = num(pcm.value);
  const pcmMode = num(pcm.mode);
  const pcmLevel = num(pcm.level);
  const pcmSoundEnable = num(pcm.soundEnable);
  const pcmText = pcmValue === null && pcmMode === null
    ? NA
    : `PCM ${pcmValue !== null ? `$${hex(pcmValue)}` : NA} · ${pcmMode === null ? NA : pcmMode ? 'read mode' : 'write mode'}`;
  const mult = mmc5.multiplier && typeof mmc5.multiplier === 'object' ? mmc5.multiplier : {};
  const multA = num(mult.a);
  const multB = num(mult.b);
  const multProduct = num(mult.product);
  const multText = multA === null && multB === null && multProduct === null
    ? NA
    : `${multA ?? NA} × ${multB ?? NA} = ${multProduct ?? NA}${multProduct !== null ? ` ($${hex(multProduct, 4)})` : ''}`;
  const arbRaw = mmc5.exramArbitration && typeof mmc5.exramArbitration === 'object' && !Array.isArray(mmc5.exramArbitration)
    ? mmc5.exramArbitration
    : null;
  const cpuWins = arbRaw ? num(arbRaw.cpuWins) : null;
  const ppuWins = arbRaw ? num(arbRaw.ppuWins) : null;
  const arbValue = cpuWins === null && ppuWins === null
    ? NA
    : `CPU ${cpuWins ?? NA} wins · PPU ${ppuWins ?? NA} wins · same-dot rule: mode 0/1 CPU, mode 2/3 PPU`;
  const hasPending = Array.isArray(mmc5.exramPendingWrites);
  const pendingList = hasPending ? mmc5.exramPendingWrites : [];
  const pendingWriteText = (write) => {
    const w = write && typeof write === 'object' ? write : {};
    const dot = num(w.dot);
    const address = num(w.address);
    const value = num(w.value);
    const previous = num(w.previous);
    const mode = num(w.mode);
    return `dot ${dot ?? NA} · ${address !== null ? `$${hex(address, 3)}` : NA} · ${value !== null ? `$${hex(value)}` : NA} -> ${previous !== null ? `$${hex(previous)}` : NA} · mode ${mode ?? NA}`;
  };
  const pendingValue = !hasPending
    ? NA
    : pendingList.length === 0
      ? 'none'
      : `${pendingList.length} pending · ${pendingList.slice(0, 3).map(pendingWriteText).join(' · ')}${pendingList.length > 3 ? ` · +${pendingList.length - 3} more` : ''}`;
  const hasLastConflict = Object.prototype.hasOwnProperty.call(mmc5, 'exramLastConflict');
  const lastConflictRaw = mmc5.exramLastConflict;
  let lastConflictValue = NA;
  if (hasLastConflict) {
    if (lastConflictRaw === null) lastConflictValue = 'none yet';
    else if (lastConflictRaw && typeof lastConflictRaw === 'object' && !Array.isArray(lastConflictRaw)) {
      const dot = num(lastConflictRaw.dot);
      const address = num(lastConflictRaw.address);
      const mode = num(lastConflictRaw.mode);
      const winner = typeof lastConflictRaw.winner === 'string' && lastConflictRaw.winner ? lastConflictRaw.winner : null;
      if (dot !== null || address !== null || mode !== null || winner !== null) {
        lastConflictValue = `dot ${dot ?? NA} · addr ${address !== null ? `$${hex(address, 3)}` : NA} · mode ${mode ?? NA} · winner ${winner ?? NA}`;
      }
    }
  }
  const isMmc5a = bool(mmc5.isMmc5a);
  const mmc5a = mmc5.mmc5a && typeof mmc5.mmc5a === 'object' ? mmc5.mmc5a : {};
  const portControl = num(mmc5a.portControl);
  const portData = num(mmc5a.portData);
  const pinCl3 = num(mmc5a.pinInputCl3);
  const pinSl3 = num(mmc5a.pinInputSl3);
  const cl3Strobes = num(mmc5a.cl3Strobes);
  const sl3Strobes = num(mmc5a.sl3Strobes);
  const timerValueRaw = num(mmc5a.timerValue);
  const timerRunning = bool(mmc5a.timerRunning);
  const timerIrqFlag = bool(mmc5a.timerIrqFlag);
  const hexOrNa = (value, width = 2) => (value === null ? NA : `$${hex(value, width)}`);
  const pinsValue = portControl === null && portData === null && pinCl3 === null && pinSl3 === null
    ? NA
    : `CL3 in ${pinCl3 ?? NA} · SL3 in ${pinSl3 ?? NA} · $5207=${hexOrNa(portControl)} · $5208=${hexOrNa(portData)}`;
  const hasLastStrobe = Object.prototype.hasOwnProperty.call(mmc5a, 'lastStrobe');
  let lastStrobeValue = NA;
  if (hasLastStrobe) {
    const raw = mmc5a.lastStrobe;
    if (raw === null) lastStrobeValue = 'none yet';
    else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const pin = typeof raw.pin === 'string' && raw.pin ? raw.pin : NA;
      const kind = typeof raw.kind === 'string' && raw.kind ? raw.kind : NA;
      const address = num(raw.address);
      const cycle = num(raw.cycle);
      const dot = num(raw.dot);
      lastStrobeValue = `${pin} ${kind} · ${hexOrNa(address, 4)} · cycle ${cycle ?? NA} · dot ${dot ?? NA}`;
    }
  }
  const strobesValue = cl3Strobes === null && sl3Strobes === null && !hasLastStrobe
    ? NA
    : `CL3 ${cl3Strobes ?? NA} · SL3 ${sl3Strobes ?? NA} · last ${lastStrobeValue}`;
  const timerValue = timerValueRaw === null && timerRunning === null && timerIrqFlag === null
    ? NA
    : `${hexOrNa(timerValueRaw, 4)} · ${timerRunning === null ? `state ${NA}` : timerRunning ? 'running' : 'stopped'} · IRQ ${yesNo(timerIrqFlag)}`;
  // Round 31: last reset detection (only shown when a backend records it) and
  // the live timer state after reset detection (value/state/IRQ/PCM trip).
  const hasLastReset = Object.prototype.hasOwnProperty.call(mmc5a, 'lastReset');
  let lastResetValue = NA;
  if (hasLastReset) {
    const raw = mmc5a.lastReset;
    if (raw === null) lastResetValue = 'none yet';
    else if (typeof raw === 'number' && Number.isFinite(raw)) lastResetValue = `cycle ${Math.trunc(raw)}`;
    else if (typeof raw === 'string' && raw) lastResetValue = raw;
    else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const cycle = num(raw.cycle);
      const reason = typeof raw.reason === 'string' && raw.reason ? raw.reason : null;
      const parts = [];
      if (cycle !== null) parts.push(`cycle ${Math.trunc(cycle)}`);
      if (reason) parts.push(reason);
      if (parts.length) lastResetValue = parts.join(' · ');
    }
  }
  const timerKnown = timerValueRaw !== null || timerRunning !== null || timerIrqFlag !== null;
  const resetTimerValue = !timerKnown
    ? NA
    : `${hexOrNa(timerValueRaw, 4)} · ${timerRunning === null ? `state ${NA}` : timerRunning ? 'running' : 'stopped'} · IRQ ${yesNo(timerIrqFlag)} · PCM trip ${yesNo(pcmIrqTripped)}`;
  const mmc5aNote = isMmc5a === false ? ' · plain MMC5 ignores the MMC5A registers' : '';
  return [
    ['Mapper', `${variant}${bankText}`, `MMC5 mapper state from the live core · ExRAM ${exramSize !== null ? `${exramSize} bytes` : NA}. Rows show "${NA}" when the core does not provide a value; no defaults are filled in.`],
    ['PRG mode', modeText(prgMode, prgModes), `$5100 bits 0-1: 0 = 32 KiB, 1 = 2×16 KiB, 2 = 16+8+8 KiB, 3 = 4×8 KiB · bank registers $5114-$5117`],
    ['CHR mode', modeText(chrMode, chrModes), `$5101 bits 0-1: 0 = 8 KiB, 1 = 4 KiB, 2 = 2 KiB, 3 = 1 KiB · bank registers $5120-$512B, high bits $5130`],
    ['ExRAM mode', modeText(exramMode, exramModes), `$5104: 0 = extra nametable, 1 = extended attributes, 2 = CPU read/write, 3 = CPU read-only · ExRAM 1 KiB at $5C00-$5FFF`],
    ['PRG regs $5114-$5117', prgRegText, 'MMC5 PRG bank registers $5114-$5117 (bit 7 = PRG-RAM select in modes 1-3) · $5113 selects PRG-RAM at $6000-$7FFF'],
    ['PRG slots', slotText, `$8000-$FFFF mapping · PRG-RAM at $6000-$7FFF bank ${wramBase ?? NA} · writable ${yesNo(writable)} ($5102=${ramProtect1 ?? NA}, $5103=${ramProtect2 ?? NA})`],
    ['CHR regs $5120-$5127', chrText8, `$5120-$5127 (sprites/BG) · high bank bits $5130=${chrHigh ?? NA} · last set ${lastChrSet === null ? NA : lastChrSet ? '8-11' : '0-7'}`],
    ['CHR regs 2 $5128-$512B', chrText12, '$5128-$512B (8×16 BG set) · 10-bit bank values, high bits from $5130'],
    ['Nametable $5105', ntText, '$5105 bit pairs per nametable page: 0 = CIRAM 0, 1 = CIRAM 1, 2 = ExRAM, 3 = Fill mode'],
    ['Fill tile/palette', fillText, '$5106 fill tile · $5107 fill palette (2 bits, replicated across all four attribute quadrants)'],
    ['Split', splitValue, `split ${splitEnabled === null ? NA : splitEnabled ? 'enabled' : 'disabled'} · threshold ${num(split.threshold) ?? NA} tile column · scroll ${num(split.scroll) ?? NA} · bank ${num(split.bank) ?? NA} · PPU line ${num(split.scanline) ?? NA} -> ExRAM row ${num(split.y) ?? NA} · active on current line/column ${yesNo(bool(split.active))} · boundary x = 8*T - (SCX & 7): left x < boundary, right x >= boundary`],
    ['IRQ $5203/$5204', irqValue, `IRQ ${irqLine === null ? NA : irqLine ? 'asserted' : 'clear'} · enabled ${yesNo(irqEnabled)} · scanline counter ${irqCounter ?? NA} · $5204=$${status5204 !== null ? hex(status5204) : NA} (bit 7 = pending, bit 6 = in frame) · PCM IRQ ${pcmIrqEnabled === null ? NA : pcmIrqEnabled ? 'enabled' : 'off'}${pcmIrqTripped === true ? ' (tripped)' : pcmIrqTripped === null ? ` (${NA})` : ''}`],
    ['Multiplier', multText, `8×8→16 multiplier via $5205/$5206 (read low byte at $5205, high byte at $5206)${multProduct !== null ? ` · result low $${hex(multProduct & 0xff)} high $${hex((multProduct >> 8) & 0xff)}` : ''}`],
    ['PCM', pcmText, `$5011 DAC level ${pcmLevel !== null ? `${pcmLevel}/255` : NA} (raw digital code; negative linear in the mixer, 255 = -2× DMC full scale) · $5015 sound enable ${pcmSoundEnable !== null ? `$${hex(pcmSoundEnable)}` : NA}`],
    ['ExRAM arbitration', arbValue, 'Same-dot CPU/PPU arbitration model (round 34): a CPU ExRAM write is stamped at dot 3*W+2 and compared with Ppu.totalDots; on a same-dot conflict mode 0/1 lets the CPU win and mode 2/3 lets the PPU win. Counters: cpuWins/ppuWins; rows show "not available" when the core does not provide the fields.'],
    ['ExRAM pending writes', pendingValue, 'Pending CPU ExRAM writes (exramPendingWrites, max 32): dot, ExRAM address, value, previous value and mode. Non-colliding writes are dropped when the PPU dot passes their timestamp.'],
    ['Last ExRAM conflict', lastConflictValue, 'Last same-dot conflict (exramLastConflict): PPU dot, ExRAM address, mode and winner (cpu/ppu); "none yet" until the first conflict.'],
    ['MMC5A pins', pinsValue, `Live $5207 port control (CL3/SL3 direction and function bits) and $5208 pin data; pin inputs come from setMmc5aPinInputs, default 0 when unconnected. External MMC5A board wiring is not modelled (note, not an error)${mmc5aNote}. Rows show "${NA}" when the core does not provide a value.`],
    ['MMC5A strobes', strobesValue, 'Live function-mode strobe counters: a $5800-$5BFF read pulses CL3, a write pulses SL3 while $5207 bit 0/1 enables the function; last strobe keeps pin, kind, address, cycle and dot (mmc5aCl3Strobes, mmc5aSl3Strobes, mmc5aLastStrobe). The !(M2) low pulse is a strobe event in CPU cycles/dots, not an analog waveform (note, not an error).'],
    ['MMC5A 16-bit timer', timerValue, 'Live $5209/$520A 16-bit down-counter clocked once per CPU cycle, independent of the $5204 scanline IRQ; reads running/stopped and the timer IRQ flag (mmc5aTimerValue, mmc5aTimerRunning, mmc5aTimerIrqFlag). detectReset() stops the timer and clears the IRQ flag and $5010 PCM trip on an M2 gap >= ~11.2 µs or AVcc loss; reset() uses it (model note, not an error).'],
    ['MMC5A last reset detection', lastResetValue, `Last MMC5A reset detection (M2 gap >= ~11.2 µs or AVcc loss): stops the $5209/$520A timer and clears the timer IRQ flag and the $5010 PCM IRQ trip. detectReset() is a public hook and reset() applies it; the running core generates no abnormal M2 gap or AVcc loss and exposes no last-reset record, so this row reads "${NA}" unless the snapshot carries mmc5a.lastReset (model note, not an error).`],
    ['MMC5A timer after reset', resetTimerValue, `Live timer state expected after reset detection (mmc5aTimerValue, mmc5aTimerRunning, mmc5aTimerIrqFlag, pcmIrqTripped): $0000, stopped, timer IRQ clear and the PCM IRQ trip cleared. Rows show "${NA}" for fields the core does not provide (model note, not an error).`],
    ['Audio polarity', 'inverted pulses (shared APU pulse LUT) · PCM negative linear (255 = -2× DMC full scale)', 'Documented and modelled (round 34/37): both MMC5 pulses share the APU pulse LUT at equal weight and enter the mixer inverted (-MIXER_PULSE_TABLE[p1+p2]); PCM is negative linear with twice the full DMC swing (-(pcm/255) * MIXER_PCM_FULL_SWING, 255 = -2× DMC full scale, 128 is about one DMC full scale). The analog pin-2 filter/DAC network is not modelled (deliberate note, not an error); no analog values are shown.'],
  ];
}
