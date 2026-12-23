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

function hex2(value) {
  return (value & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

function hex4(value) {
  return (value & 0xffff).toString(16).toUpperCase().padStart(4, '0');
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
  return [
    ['Mapper', `${name} · #${idText}`, mapperDesc],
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
  const prgModes = ['32 KiB', '2×16 KiB', '16+8+8 KiB', '4×8 KiB'];
  const chrModes = ['8 KiB', '4 KiB', '2 KiB', '1 KiB'];
  const exramModes = ['extra nametable', 'extended attributes', 'CPU read/write', 'CPU read-only'];
  const prgRegs = Array.isArray(mmc5.prgRegs) ? mmc5.prgRegs : [];
  const prgRegText = prgRegs.map((value, i) => `$511${4 + i}=$${hex2(value)}`).join(' ');
  const slots = Array.isArray(mmc5.prgSlots) ? mmc5.prgSlots : [];
  const slotText = slots.map((slot) => `$${(slot.address || (0x8000 + slot.slot * 0x2000)).toString(16).toUpperCase()}:${slot.ram ? `RAM#${slot.ramBank}` : `ROM#${slot.romBank}`}`).join(' · ');
  const chrRegs = Array.isArray(mmc5.chrRegisters) ? mmc5.chrRegisters : [];
  const chrText = (list, start) => list.map((value, i) => `$512${(start + i).toString(16).toUpperCase()}=${value & 0x3ff}`).join(' ');
  const split = mmc5.split || {};
  const irq = mmc5.irq || {};
  const pcm = mmc5.pcm || {};
  const mult = mmc5.multiplier || {};
  return [
    ['Mapper', `${mmc5.variant || 'MMC5'} · PRG ${prgModes[mmc5.prgMode] ?? `mode ${mmc5.prgMode}`}`, `PRG mode ${mmc5.prgMode} (${prgModes[mmc5.prgMode] ?? '?'}) · CHR mode ${mmc5.chrMode} (${chrModes[mmc5.chrMode] ?? '?'}) · ExRAM mode ${mmc5.exramMode} (${exramModes[mmc5.exramMode] ?? '?'}) · ${mmc5.prgBanks} PRG banks / ${mmc5.chrBanks} CHR banks`],
    ['PRG regs', prgRegText || '—', 'MMC5 PRG bank registers $5114-$5117 (bit 7 = PRG-RAM select in modes 1-3)'],
    ['PRG slots', slotText || '—', `$8000-$FFFF mapping · PRG-RAM at $6000-$7FFF bank ${mmc5.wramBase ?? 0} · writable ${mmc5.prgRamWritable ? 'yes' : 'no'} ($5102=${mmc5.ramProtect1}, $5103=${mmc5.ramProtect2})`],
    ['CHR regs', chrText(chrRegs.slice(0, 8), 0) || '—', `$5120-$5127 (sprites/BG) · high bank bits $5130=${mmc5.chrHigh ?? 0} · last set ${mmc5.lastChrSet ? '8-11' : '0-7'}`],
    ['CHR regs 2', chrText(chrRegs.slice(8, 12), 8) || '—', '$5128-$512B (8×16 BG set) · 10-bit bank values, high bits from $5130'],
    ['Split', split.enabled ? (split.right ? 'right side' : 'left side') : 'off', `split ${split.enabled ? 'enabled' : 'disabled'} · threshold ${split.threshold ?? 0} tile column · scroll ${split.scroll ?? 0} · bank ${split.bank ?? 0} · PPU line ${split.scanline ?? 0} -> ExRAM row ${split.y ?? 0} · active on current line/column ${split.active ? 'yes' : 'no'}`],
    ['IRQ', irq.line ? 'asserted' : 'clear', `target scanline ${irq.target ?? 0} ($5203) · enabled ${irq.enabled ? 'yes' : 'no'} · pending ${irq.pending ? 'yes' : 'no'} · in frame ${irq.inFrame ? 'yes' : 'no'} · scanline counter ${irq.scanlineCounter ?? 0} · $5204=$${hex2(irq.status5204 ?? 0)} · PCM IRQ ${irq.pcmIrqEnabled ? 'enabled' : 'off'}${irq.pcmIrqTripped ? ' (tripped)' : ''}`],
    ['PCM / mult', `PCM $${hex2(pcm.value ?? 0)} · ${pcm.mode ? 'read mode' : 'write mode'}`, `$5011 DAC level ${pcm.level ?? 0}/255 · $5015 sound enable $${hex2(pcm.soundEnable ?? 0)} · multiplier ${mult.a ?? 0}×${mult.b ?? 0}=${mult.product ?? 0}`],
    ['Nametables', Array.isArray(mmc5.ntMap) ? mmc5.ntMap.map((v) => `$${(v & 0xff).toString(16).toUpperCase().padStart(2, '0')}`).join(' ') : '—', `$5105 nametable mapping (CIRAM/ExRAM/fill) · fill tile $${hex2(mmc5.fillTile ?? 0)} · fill attr $${hex2(mmc5.fillAttr ?? 0)}`],
  ];
}
