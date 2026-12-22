// Pure helpers for the NES graphics views in the debugger (OAM table,
// pattern-table pixel preview, palette swatches, rendered 256x240 screen with
// scroll, mirroring and optional sprite overlay). No DOM access here so the
// logic runs under Node's test runner.

export const PATTERN_SIZE = 128; // 16 x 16 tiles of 8x8 pixels = one 4 KB bank
export const SCREEN_WIDTH = 256;
export const SCREEN_HEIGHT = 240;
export const TILEMAP_WIDTH = SCREEN_WIDTH;
export const TILEMAP_HEIGHT = SCREEN_HEIGHT;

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
  const bgEnabled = (mask & 0x08) !== 0;
  const spritesEnabled = sprites && (mask & 0x10) !== 0;
  const showBgLeft = (mask & 0x02) !== 0;
  const showSpLeft = (mask & 0x04) !== 0;
  const greyMask = (mask & 0x01) ? 0x30 : 0x3f;
  const bgPattern = gfx.backgroundTable === 0x1000 ? 0x1000 : 0;
  const spPattern = gfx.spriteTable === 0x1000 ? 0x1000 : 0;
  const spriteHeight = gfx.spriteHeight === 16 ? 16 : 8;

  const colors = [];
  for (let ci = 0; ci < 32; ci++) {
    const color = ((palette[ci] ?? 0) & 0x3f) & greyMask;
    colors.push([paletteRgb[color * 3] ?? 0, paletteRgb[color * 3 + 1] ?? 0, paletteRgb[color * 3 + 2] ?? 0]);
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

/** RGB triple and NES colour index of one folded palette entry (0-31). */
export function paletteSwatch(palette, index, paletteRgb) {
  const nes = (palette[index & 31] ?? 0) & 0x3f;
  return {
    nes,
    r: paletteRgb[nes * 3] ?? 0,
    g: paletteRgb[nes * 3 + 1] ?? 0,
    b: paletteRgb[nes * 3 + 2] ?? 0,
  };
}

/** Pattern table preview colours: background palette 0 (entries 0..3). */
export function backgroundPaletteColors(palette) {
  return [0, 1, 2, 3].map((i) => (palette[i] ?? 0) & 0x3f);
}
