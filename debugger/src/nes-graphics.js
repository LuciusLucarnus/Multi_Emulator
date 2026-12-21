// Pure helpers for the NES graphics views in the debugger (OAM table,
// pattern-table pixel preview, palette swatches). No DOM access here so the
// logic runs under Node's test runner.

export const PATTERN_SIZE = 128; // 16 x 16 tiles of 8x8 pixels = one 4 KB bank
export const TILEMAP_WIDTH = 512; // 2 nametables x 32 tiles x 8 px
export const TILEMAP_HEIGHT = 240; // 30 visible tile rows x 8 px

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
 * Render a 2 KB nametable block (two 1 KB nametables side by side) as a
 * 512x240 RGBA tilemap. Each 1 KB nametable has 32x30 tile indices and a
 * 64-byte attribute table at +$3C0. Pixel value 0 (and the universal
 * backdrop colour of every background palette) uses palette[0].
 * nametables: 2048 bytes; pattern: 8192 bytes CHR; palette: 32 folded NES
 * colour indices; paletteRgb: 192 bytes master RGB; backgroundTable: 0x0000
 * or 0x1000.
 */
export function renderNametableTilemap(nametables, pattern, palette, paletteRgb, backgroundTable = 0) {
  const out = new Uint8ClampedArray(TILEMAP_WIDTH * TILEMAP_HEIGHT * 4);
  const patternBase = backgroundTable === 0x1000 ? 0x1000 : 0;
  const rgbAt = (nes) => {
    const color = (nes ?? 0) & 0x3f;
    return [paletteRgb[color * 3] ?? 0, paletteRgb[color * 3 + 1] ?? 0, paletteRgb[color * 3 + 2] ?? 0];
  };
  const backdrop = rgbAt(palette?.[0]);
  const colors = [];
  for (let p = 0; p < 4; p++) {
    colors.push([0, 1, 2, 3].map((c) => (c === 0 ? backdrop : rgbAt(palette?.[p * 4 + c]))));
  }
  for (let tileY = 0; tileY < 30; tileY++) {
    for (let tileX = 0; tileX < 64; tileX++) {
      const nt = tileX >> 5;
      const localX = tileX & 31;
      const ntBase = nt * 0x400;
      const tile = nametables[ntBase + tileY * 32 + localX] ?? 0;
      const attr = nametables[ntBase + 0x3c0 + ((tileY >> 2) << 3) + (localX >> 2)] ?? 0;
      const shift = ((tileY & 2) << 1) | (localX & 2);
      const paletteIndex = (attr >> shift) & 3;
      const tileBase = patternBase + tile * 16;
      for (let row = 0; row < 8; row++) {
        const low = pattern[tileBase + row] ?? 0;
        const high = pattern[tileBase + row + 8] ?? 0;
        const y = tileY * 8 + row;
        for (let col = 0; col < 8; col++) {
          const bit = 7 - col;
          const pixel = ((low >> bit) & 1) | (((high >> bit) & 1) << 1);
          const [r, g, b] = colors[paletteIndex][pixel];
          const offset = (y * TILEMAP_WIDTH + tileX * 8 + col) * 4;
          out[offset] = r;
          out[offset + 1] = g;
          out[offset + 2] = b;
          out[offset + 3] = 255;
        }
      }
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
