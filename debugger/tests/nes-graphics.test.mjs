import test from 'node:test';
import assert from 'node:assert/strict';

import {
  decodeOam,
  renderPatternTable,
  renderNametableTilemap,
  paletteSwatch,
  backgroundPaletteColors,
  PATTERN_SIZE,
  TILEMAP_WIDTH,
  TILEMAP_HEIGHT,
} from '../src/nes-graphics.js';
import { NES_PALETTE_RGB } from '../../systems/nes/Ppu.js';

// Small deterministic RGB table: colour 0..3 -> four distinct greys.
const RGB = new Uint8Array(64 * 3);
RGB.set([10, 20, 30], 0 * 3);
RGB.set([40, 50, 60], 1 * 3);
RGB.set([70, 80, 90], 2 * 3);
RGB.set([100, 110, 120], 3 * 3);

function pixel(data, x, y) {
  const o = (y * PATTERN_SIZE + x) * 4;
  return [data[o], data[o + 1], data[o + 2], data[o + 3]];
}

test('decodeOam returns all 64 sprites with position, tile and decoded attributes', () => {
  const oam = new Uint8Array(256);
  oam.set([99, 0x2a, 0x00, 50], 0); // sprite 0: visible, no flips, palette 0
  oam.set([0xef, 0xff, 0xe1, 7], 4); // sprite 1: off-screen, flips, behind BG, palette 1
  oam.set([0x20, 0x10, 0x43, 0x40], 8); // sprite 2: H flip + palette 3
  const sprites = decodeOam(oam);
  assert.equal(sprites.length, 64);
  assert.deepEqual(sprites[0], {
    index: 0,
    x: 50,
    y: 99,
    tile: 0x2a,
    attr: 0,
    palette: 0,
    flipH: false,
    flipV: false,
    priority: false,
    visible: true,
  });
  assert.equal(sprites[1].visible, false);
  assert.equal(sprites[1].x, 7);
  assert.equal(sprites[1].y, 0xef);
  assert.equal(sprites[1].tile, 0xff);
  assert.equal(sprites[1].attr, 0xe1);
  assert.equal(sprites[1].palette, 1);
  assert.equal(sprites[1].flipH, true);
  assert.equal(sprites[1].flipV, true);
  assert.equal(sprites[1].priority, true);
  assert.equal(sprites[2].flipH, true);
  assert.equal(sprites[2].flipV, false);
  assert.equal(sprites[2].priority, false);
  assert.equal(sprites[2].palette, 3);
  assert.equal(sprites[2].visible, true);

  // Boundary: Y = $EE is the last visible row, $EF is off-screen.
  const edge = new Uint8Array(256);
  edge[0] = 0xee;
  edge[4] = 0xef;
  const rows = decodeOam(edge);
  assert.equal(rows[0].visible, true);
  assert.equal(rows[1].visible, false);
  // Entries that were never written decode as zeros and are on-screen by the Y rule.
  assert.equal(rows[2].x, 0);
  assert.equal(rows[63].index, 63);
});

test('renderPatternTable draws both 4 KB banks as 128x128 RGBA pixels', () => {
  const pattern = new Uint8Array(0x2000);
  // Bank 0, tile 1 ($0010): row 0 pixel 1, row 1 pixel 2, row 2 pixel 3, row 3 solid 3.
  pattern.set([0x80, 0x00, 0x80, 0xff], 16 + 0);
  pattern.set([0x00, 0x80, 0x80, 0xff], 16 + 8);
  // Bank 0, tile 0 stays empty (all pixel 0).
  // Bank 1, tile 0 ($1000): pixel colour 1 in the top-left corner.
  pattern.set([0x80], 0x1000);
  const colors = [0, 1, 2, 3];

  const bank0 = renderPatternTable(pattern, 0, colors, RGB);
  assert.equal(bank0 instanceof Uint8ClampedArray, true);
  assert.equal(bank0.length, PATTERN_SIZE * PATTERN_SIZE * 4);
  // Empty tile at (0,0) uses colour index 0.
  assert.deepEqual(pixel(bank0, 0, 0), [10, 20, 30, 255]);
  // Tile 1 starts at x=8, y=0 (16 tiles per row).
  assert.deepEqual(pixel(bank0, 8, 0), [40, 50, 60, 255], 'pixel value 1');
  assert.deepEqual(pixel(bank0, 9, 0), [10, 20, 30, 255], 'transparent pixel');
  assert.deepEqual(pixel(bank0, 8, 1), [70, 80, 90, 255], 'pixel value 2');
  assert.deepEqual(pixel(bank0, 8, 2), [100, 110, 120, 255], 'pixel value 3');
  assert.deepEqual(pixel(bank0, 15, 3), [100, 110, 120, 255], 'solid row end');
  // Bank 0 tile 0 is empty, bank 1 tile 0 has the marker pixel.
  assert.deepEqual(pixel(bank0, 0, 0), [10, 20, 30, 255]);

  const bank1 = renderPatternTable(pattern, 1, colors, RGB);
  assert.deepEqual(pixel(bank1, 0, 0), [40, 50, 60, 255]);
  assert.deepEqual(pixel(bank1, 1, 0), [10, 20, 30, 255]);
  assert.deepEqual(pixel(bank1, 8, 0), [10, 20, 30, 255], 'tile 1 of bank 1 is empty');
  // Every output pixel is opaque.
  for (let i = 3; i < bank1.length; i += 4) assert.equal(bank1[i], 255);

  // Colour indices are masked to 0..63; missing entries fall back to black.
  const masked = renderPatternTable(pattern, 0, [0x40], RGB);
  assert.deepEqual(pixel(masked, 8, 0), [10, 20, 30, 255], '0x40 & 0x3f = 0');
  const missing = renderPatternTable(pattern, 0, [], RGB);
  assert.deepEqual(pixel(missing, 8, 0), [10, 20, 30, 255], 'missing colour entries default to colour 0');
});

test('renderNametableTilemap draws two 1 KB nametables as a 512x240 RGBA tilemap', () => {
  assert.equal(TILEMAP_WIDTH, 512);
  assert.equal(TILEMAP_HEIGHT, 240);
  const RGB2 = new Uint8Array(64 * 3);
  for (let c = 0; c < 64; c++) RGB2.set([c, c + 1, c + 2], c * 3);
  const rgbOf = (nes) => [nes, nes + 1, nes + 2, 255];
  const at = (data, x, y) => {
    const o = (y * TILEMAP_WIDTH + x) * 4;
    return [data[o], data[o + 1], data[o + 2], data[o + 3]];
  };

  const pattern = new Uint8Array(0x2000);
  // Tile 1 row 0: col0 pixel 3, col1 pixel 2, rest 0.
  pattern[1 * 16] = 0x80;
  pattern[1 * 16 + 8] = 0xc0;
  // Tile 2 row 0: pixel 1 across all columns.
  pattern[2 * 16] = 0xff;
  // Tile 3 row 0: pixel 2 across all columns.
  pattern[3 * 16 + 8] = 0xff;

  const nametables = new Uint8Array(2048);
  nametables[0] = 1; // NT0 tile (0,0)
  nametables[4] = 3; // NT0 tile (4,0), attribute quadrant top-right (palette 1)
  nametables[4 * 32] = 3; // NT0 tile (0,4), bottom-left (palette 2)
  nametables[4 * 32 + 4] = 3; // NT0 tile (4,4), bottom-right (palette 3)
  nametables[0x400] = 2; // NT1 tile (0,0)
  // Attribute bytes: byte +0 covers tile x 0-3, byte +1 covers x 4-7;
  // each byte has four 2x2-tile quadrants (TL bits 0-1, TR 2-3, BL 4-5, BR 6-7).
  nametables[0x3c1] = 0b00_00_00_01; // tiles x4-7, y0-3: palette 1
  nametables[0x3c8] = 0b00_00_00_10; // tiles x0-3, y4-7: palette 2
  nametables[0x3c9] = 0b00_00_00_11; // tiles x4-7, y4-7: palette 3

  const palette = new Uint8Array(32);
  palette[0] = 11;
  palette[1] = 15;
  palette[2] = 12;
  palette[3] = 13;
  palette[6] = 26;
  palette[10] = 30;
  palette[14] = 34;

  const out = renderNametableTilemap(nametables, pattern, palette, RGB2, 0);
  assert.equal(out instanceof Uint8ClampedArray, true);
  assert.equal(out.length, TILEMAP_WIDTH * TILEMAP_HEIGHT * 4);
  assert.deepEqual(at(out, 0, 0), rgbOf(13), 'pixel 3 in palette 0');
  assert.deepEqual(at(out, 1, 0), rgbOf(12), 'pixel 2 in palette 0');
  assert.deepEqual(at(out, 2, 0), rgbOf(11), 'pixel 0 uses the backdrop');
  assert.deepEqual(at(out, 40, 0), rgbOf(11), 'pixel 0 uses the backdrop in palette 1 too');
  assert.deepEqual(at(out, 32, 0), rgbOf(26), 'top-right attribute selects palette 1');
  assert.deepEqual(at(out, 0, 32), rgbOf(30), 'bottom-left attribute selects palette 2');
  assert.deepEqual(at(out, 32, 32), rgbOf(34), 'bottom-right attribute selects palette 3');
  assert.deepEqual(at(out, 256, 0), rgbOf(15), 'second 1 KB nametable starts at x=256');
  assert.deepEqual(at(out, 511, 239), rgbOf(11), 'last pixel is rendered (30 tile rows)');
  for (let i = 3; i < out.length; i += 4) assert.equal(out[i], 255);

  // backgroundTable selects CHR bank 1.
  const patternBank1 = new Uint8Array(0x2000);
  patternBank1[0x1000 + 1 * 16] = 0xff; // bank 1 tile 1: pixel 1
  const bank1 = renderNametableTilemap(nametables, patternBank1, palette, RGB2, 0x1000);
  assert.deepEqual(at(bank1, 0, 0), rgbOf(15), 'bank 1 tile 1 pixel 1 in palette 0');
  assert.deepEqual(at(bank1, 256, 0), rgbOf(11), 'NT1 tile 2 is empty in bank 1');

  // Empty inputs still produce a complete opaque image using colour 0.
  const empty = renderNametableTilemap(new Uint8Array(2048), new Uint8Array(0), new Uint8Array(32), RGB2);
  assert.deepEqual(at(empty, 100, 100), rgbOf(0));
});

test('backgroundPaletteColors and paletteSwatch follow the NES palette layout', () => {
  assert.deepEqual(backgroundPaletteColors([0x0f, 0x30, 0x56, 0x6a, 0x12]), [0x0f, 0x30, 0x16, 0x2a]);
  assert.deepEqual(backgroundPaletteColors([]), [0, 0, 0, 0]);

  const palette = new Uint8Array(32);
  palette[0x00] = 0x0f;
  palette[0x10] = 0x0f; // folded mirror of $3F00
  palette[0x11] = 0x2a;
  palette[0x21] = 0x30;
  const swatch = paletteSwatch(palette, 0x11, NES_PALETTE_RGB);
  assert.equal(swatch.nes, 0x2a);
  assert.deepEqual([swatch.r, swatch.g, swatch.b], [
    NES_PALETTE_RGB[0x2a * 3],
    NES_PALETTE_RGB[0x2a * 3 + 1],
    NES_PALETTE_RGB[0x2a * 3 + 2],
  ]);
  assert.equal(paletteSwatch(palette, 0x31, NES_PALETTE_RGB).nes, 0x2a, 'index wraps at 32 entries ($31 -> $11)');
  assert.equal(paletteSwatch(new Uint8Array([0xff]), 0, NES_PALETTE_RGB).nes, 0x3f, 'masked to 6 bits');
});
