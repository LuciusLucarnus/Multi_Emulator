import test from 'node:test';
import assert from 'node:assert/strict';

import {
  decodeOam,
  renderPatternTable,
  renderNesScreen,
  nesTileAt,
  nesPhysicalBank,
  nesReadNametable,
  paletteSwatch,
  nesColorControl,
  nesColorBit,
  nesOutputRgb,
  nesOutputPalette,
  backgroundPaletteColors,
  APU_MIXER_CHANNELS,
  apuLevelPercent,
  apuMixerSummary,
  apuIrqRows,
  nesCycleCounters,
  mmc5ExramPage,
  mmc5SummaryRows,
  nesSystemRows,
  nesTimingRows,
  nesSprite0Rows,
  nesMapperKindLabel,
  nesMapperSupportCounts,
  nesMapperSupportSummary,
  nesMapperLookup,
  nesMapperLookupRows,
  PATTERN_SIZE,
  SCREEN_WIDTH,
  SCREEN_HEIGHT,
} from '../src/nes-graphics.js';
import { NES_PALETTE_RGB, Ppu } from '../../systems/nes/Ppu.js';
import { PAL_TIMING } from '../../systems/nes/Timing.js';

// Small deterministic RGB table: colour 0..3 -> four distinct greys.
const RGB = new Uint8Array(64 * 3);
RGB.set([10, 20, 30], 0 * 3);
RGB.set([40, 50, 60], 1 * 3);
RGB.set([70, 80, 90], 2 * 3);
RGB.set([100, 110, 120], 3 * 3);

function pixel(data, x, y, width = PATTERN_SIZE) {
  const o = (y * width + x) * 4;
  return [data[o], data[o + 1], data[o + 2], data[o + 3]];
}

function makeRgb2() {
  const rgb = new Uint8Array(64 * 3);
  for (let c = 0; c < 64; c++) rgb.set([c, c + 1, c + 2], c * 3);
  return rgb;
}

const rgbOf = (nes) => [nes, nes + 1, nes + 2, 255];

function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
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

test('nesPhysicalBank and nesReadNametable implement horizontal, vertical, four-screen and single-screen mirroring', () => {
  assert.deepEqual([0, 1, 2, 3].map((nt) => nesPhysicalBank('vertical', nt)), [0, 1, 0, 1]);
  assert.deepEqual([0, 1, 2, 3].map((nt) => nesPhysicalBank('horizontal', nt)), [0, 0, 1, 1]);
  assert.deepEqual([0, 1, 2, 3].map((nt) => nesPhysicalBank('four', nt)), [0, 1, 2, 3]);
  assert.deepEqual([0, 1, 2, 3].map((nt) => nesPhysicalBank('single', nt)), [0, 0, 0, 0]);
  assert.deepEqual([0, 1, 2, 3].map((nt) => nesPhysicalBank('single-low', nt)), [0, 0, 0, 0]);
  assert.deepEqual([0, 1, 2, 3].map((nt) => nesPhysicalBank('single-high', nt)), [1, 1, 1, 1]);

  const nametables = new Uint8Array(2048);
  nametables[0] = 0x10;
  nametables[0x400] = 0x11;
  const nametables2 = new Uint8Array(2048);
  nametables2[0] = 0x12;
  nametables2[0x400] = 0x13;
  const gfx = { nametables, nametables2, mirroring: 'vertical' };
  assert.equal(nesReadNametable(gfx, 0, 0), 0x10);
  assert.equal(nesReadNametable(gfx, 1, 0), 0x11);
  assert.equal(nesReadNametable(gfx, 2, 0), 0x10, 'NT2 mirrors NT0 vertically');
  assert.equal(nesReadNametable(gfx, 3, 0), 0x11);
  gfx.mirroring = 'horizontal';
  assert.equal(nesReadNametable(gfx, 0, 0), 0x10);
  assert.equal(nesReadNametable(gfx, 1, 0), 0x10, 'NT1 mirrors NT0 horizontally');
  assert.equal(nesReadNametable(gfx, 2, 0), 0x11);
  assert.equal(nesReadNametable(gfx, 3, 0), 0x11);
  gfx.mirroring = 'four';
  assert.equal(nesReadNametable(gfx, 0, 0), 0x10);
  assert.equal(nesReadNametable(gfx, 1, 0), 0x11);
  assert.equal(nesReadNametable(gfx, 2, 0), 0x12, 'four-screen bank 2 comes from nametables2');
  assert.equal(nesReadNametable(gfx, 3, 0), 0x13, 'four-screen bank 3 comes from nametables2');
  gfx.mirroring = 'single';
  assert.equal(nesReadNametable(gfx, 3, 0), 0x10);
  gfx.mirroring = 'single-high';
  assert.equal(nesReadNametable(gfx, 0, 0), 0x11);
  // Missing four-screen bank reads as 0 instead of crashing.
  assert.equal(nesReadNametable({ nametables, mirroring: 'four' }, 2, 0), 0);
});

test('renderNesScreen applies scroll, palette attributes, mirroring and the sprite overlay', () => {
  const rgb = makeRgb2();
  const pattern = new Uint8Array(0x2000);
  for (let r = 0; r < 8; r++) {
    pattern[1 * 16 + r] = 0xff; // tile 1: pixel 1 all rows
    pattern[2 * 16 + 8 + r] = 0xff; // tile 2: pixel 2 all rows
    pattern[3 * 16 + r] = 0xff;
    pattern[3 * 16 + 8 + r] = 0xff; // tile 3: pixel 3 all rows
    pattern[4 * 16 + 8 + r] = 0xff; // tile 4: pixel 2 all rows (sprite)
  }
  const nametables = new Uint8Array(2048);
  const nametables2 = new Uint8Array(2048);
  // NT0 ($2000): tile 1 at (0,0), tile 2 at (0,1), tile 3 at (1,0), tile 1 at (4,0).
  nametables[0] = 1;
  nametables[32] = 2;
  nametables[1] = 3;
  nametables[4] = 1;
  nametables[0x3c0] = 0b00_00_00_01; // rows 0-3, cols 0-3: palette 1
  nametables[0x3c1] = 0b00_00_00_10; // rows 0-3, cols 4-7: palette 2
  // NT1 ($2400): tile 2 at (0,0), palette 0.
  nametables[0x400] = 2;
  // NT2 ($2800, four-screen bank 2): tile 1 at (0,0), palette 3.
  nametables2[0] = 1;
  nametables2[0x3c0] = 0b00_00_00_11;
  // NT3 ($2C00, four-screen bank 3): tile 3 at (0,0), palette 0.
  nametables2[0x400] = 3;

  const palette = new Uint8Array(32);
  for (let i = 0; i < 32; i++) palette[i] = 10 + i * 2;
  palette[0] = 1; // backdrop -> rgbOf(1)
  palette[0x10] = 1; // sprite backdrop mirrors BG colour 0

  const gfx = {
    nametables,
    nametables2,
    pattern,
    palette,
    paletteRgb: rgb,
    oam: new Uint8Array(256).fill(0xf0),
    mirroring: 'four',
    backgroundTable: 0,
    spriteTable: 0,
    spriteHeight: 8,
    mask: 0x1e,
    scrollX: 4,
    scrollY: 2,
    scrollNtX: 0,
    scrollNtY: 0,
  };
  const out = renderNesScreen(gfx, { sprites: false });
  assert.equal(out.length, SCREEN_WIDTH * SCREEN_HEIGHT * 4);
  // screen (0,0): world (4,2) -> NT0 tile (0,0)=1, palette 1 -> colour index 5.
  assert.deepEqual(pixel(out, 0, 0, SCREEN_WIDTH), rgbOf(palette[5]));
  // screen (4,0): world x=8 -> tile col 1 = tile 3, palette 1 -> index 7.
  assert.deepEqual(pixel(out, 4, 0, SCREEN_WIDTH), rgbOf(palette[7]));
  // screen (0,6): world y=8 -> row 1 col 0 = tile 2, palette 1 -> index 6.
  assert.deepEqual(pixel(out, 0, 6, SCREEN_WIDTH), rgbOf(palette[6]));
  // screen (28,0): world x=32 -> col 4 = tile 1, attribute palette 2 -> index 9.
  assert.deepEqual(pixel(out, 28, 0, SCREEN_WIDTH), rgbOf(palette[9]));
  // Unwritten NT0 tile (row 25, col 25) is empty -> backdrop.
  assert.deepEqual(pixel(out, 200, 200, SCREEN_WIDTH), rgbOf(palette[0]));
  for (let i = 3; i < out.length; i += 4) assert.equal(out[i], 255);

  // Scroll across the nametable boundary with horizontal mirroring: NT1 maps to bank 0.
  const mirrored = renderNesScreen(
    { ...gfx, mirroring: 'horizontal', scrollX: 0, scrollY: 0, scrollNtX: 1, scrollNtY: 0 },
    { sprites: false },
  );
  // Logical NT1 tile (0,0)=2 reads bank 0 tile (0,0)=1 under horizontal mirroring.
  assert.deepEqual(pixel(mirrored, 0, 0, SCREEN_WIDTH), rgbOf(palette[5]));
  // With four-screen mirroring the same logical NT1 reads bank 1: tile 2, palette 0 -> index 2.
  const four = renderNesScreen(
    { ...gfx, mirroring: 'four', scrollX: 0, scrollY: 0, scrollNtX: 1, scrollNtY: 0 },
    { sprites: false },
  );
  assert.deepEqual(pixel(four, 0, 0, SCREEN_WIDTH), rgbOf(palette[2]));

  // Vertical scroll into NT2 (four-screen bank 2): tile 1, palette 3 -> index 13.
  const lower = renderNesScreen(
    { ...gfx, scrollX: 0, scrollY: 0, scrollNtX: 0, scrollNtY: 1 },
    { sprites: false },
  );
  assert.deepEqual(pixel(lower, 0, 0, SCREEN_WIDTH), rgbOf(palette[13]));
  // Into NT3 (bank 3): tile 3, palette 0 -> index 3.
  assert.deepEqual(
    pixel(renderNesScreen({ ...gfx, scrollX: 0, scrollY: 0, scrollNtX: 1, scrollNtY: 1 }, { sprites: false }), 0, 0, SCREEN_WIDTH),
    rgbOf(palette[3]),
  );

  // Sprite overlay: OAM Y=16 -> rows 17..24, X=20 -> columns 20..27.
  gfx.oam.set([16, 4, 0, 20], 0);
  // Put an opaque background tile under the sprite: screen (20,20) is world row 2, col 3 -> 0.
  // Use sprites off: backdrop; sprites on: sprite palette 0 pixel 2 -> colour index 0x12.
  assert.deepEqual(pixel(renderNesScreen(gfx, { sprites: false }), 20, 20, SCREEN_WIDTH), rgbOf(palette[0]));
  assert.deepEqual(pixel(renderNesScreen(gfx, { sprites: true }), 20, 20, SCREEN_WIDTH), rgbOf(palette[0x12]));
  // Sprite is not drawn outside its 8x8 box.
  assert.deepEqual(pixel(renderNesScreen(gfx, { sprites: true }), 28, 20, SCREEN_WIDTH), rgbOf(palette[0]));

  // Priority bit ($20): behind non-zero background pixels, visible on transparent ones.
  // OAM Y=0 -> sprite rows 1..8. X=0 covers columns 0..7, where NT0 tile (0,0) is opaque.
  gfx.oam.fill(0xf0);
  gfx.oam.set([0, 4, 0x20, 0], 0);
  const behindOpaque = renderNesScreen({ ...gfx, scrollX: 0, scrollY: 0 }, { sprites: true });
  // Screen (0,1): background tile 1 palette 1 pixel 1 -> index 5; the sprite stays behind it.
  assert.deepEqual(pixel(behindOpaque, 0, 1, SCREEN_WIDTH), rgbOf(palette[5]));
  // Move the behind-BG sprite to X=64 (columns 64..71, empty map tile -> backdrop).
  gfx.oam.set([0, 4, 0x20, 64], 0);
  const behindTransparent = renderNesScreen({ ...gfx, scrollX: 0, scrollY: 0 }, { sprites: true });
  assert.deepEqual(pixel(behindTransparent, 64, 1, SCREEN_WIDTH), rgbOf(palette[0x12]));
});

test('renderNesScreen matches the real PPU output for scroll, mirroring, sprites and masks', () => {
  const chr = new Uint8Array(0x2000);
  for (let i = 0; i < chr.length; i++) chr[i] = (i * 37 + (i >> 5) * 11 + 5) & 0xff;
  const mapper = { ppuRead: (address) => chr[address & 0x1fff], ppuWrite: () => {} };

  function snapshotFromPpu(ppu, region = 'ntsc') {
    return {
      region,
      nametables: ppu.vram.slice(0, 0x800),
      nametables2: ppu.vram.slice(0x800, 0x1000),
      pattern: Uint8Array.from({ length: 0x2000 }, (_, i) => ppu.ppuBusRead(i) & 0xff),
      oam: ppu.oam.slice(),
      palette: Uint8Array.from({ length: 32 }, (_, i) => ppu.palette[ppu.paletteIndex(0x3f00 + i)] & 0x3f),
      paletteRgb: NES_PALETTE_RGB,
      mirroring: ppu.mirroring,
      ctrl: ppu.ctrl,
      mask: ppu.mask,
      backgroundTable: ppu.ctrl & 0x10 ? 0x1000 : 0,
      spriteTable: ppu.ctrl & 0x08 ? 0x1000 : 0,
      spriteHeight: ppu.ctrl & 0x20 ? 16 : 8,
      scrollX: ((ppu.t & 0x1f) << 3) | (ppu.x & 7),
      scrollY: ((ppu.t >> 5) & 0x1f) << 3 | ((ppu.t >> 12) & 7),
      scrollNtX: (ppu.t >> 10) & 1,
      scrollNtY: (ppu.t >> 11) & 1,
    };
  }

  function runCase(options) {
    const ppu = new Ppu({ mapper, mirroring: options.mirroring, ...(options.timing ? { timing: options.timing } : {}) });
    // Four distinct nametable banks so mirroring and scroll crossing are visible.
    for (let i = 0; i < ppu.vram.length; i++) ppu.vram[i] = (i * 13 + (i >> 10) * 29 + 3) & 0xff;
    for (let i = 0; i < 32; i++) ppu.palette[i] = (i === 0 || i === 0x10) ? 0x0f : (0x01 + i * 5) & 0x3f;
    ppu.oam.fill(0xf0);
    ppu.oam.set([30, 3, 0x00, 20], 0); // visible, palette 0
    ppu.oam.set([30, 4, 0x41, 24], 4); // horizontal flip, palette 1
    ppu.oam.set([40, 5, 0x82, 100], 8); // vertical flip, palette 2
    ppu.oam.set([40, 6, 0x23, 104], 12); // behind BG, palette 3
    ppu.oam.set([60, 7, 0x00, 0], 16); // X=0 clipped at the left edge
    ppu.oam.set([60, 8, 0x40, 250], 20); // partially clipped at the right edge
    // Ten sprites on the same scanline: the PPU shows only the first eight.
    for (let i = 0; i < 10; i++) ppu.oam.set([80, 9 + i, i & 3, 10 + i * 6], 24 + i * 4);

    ppu.ctrl = options.ctrl;
    ppu.mask = options.mask;
    ppu.t = options.t;
    ppu.x = options.x;
    ppu.v = ppu.t;
    ppu.scanline = ppu.timing.scanlinesPerFrame - 1; // pre-render line
    ppu.dot = 0;
    ppu.oddFrame = false;
    ppu.status = 0;
    while (!(ppu.scanline === 240 && ppu.dot === 0)) ppu.tick();
    assert.equal(ppu.frame, 1, 'completed exactly one rendered frame');

    const rendered = renderNesScreen(snapshotFromPpu(ppu, options.region ?? 'ntsc'), { sprites: options.sprites !== false });
    assert.equal(rendered.length, ppu.framebuffer.length);
    for (let i = 0; i < rendered.length; i++) {
      if (rendered[i] !== ppu.framebuffer[i]) {
        const p = Math.floor(i / 4);
        assert.fail(`${options.name}: pixel (${p % SCREEN_WIDTH}, ${Math.floor(p / SCREEN_WIDTH)}) channel ${i % 4}: `
          + `rendered ${rendered[i]} vs PPU ${ppu.framebuffer[i]}`);
      }
    }
    return ppu;
  }

  // Scroll (coarse + fine + base nametable bits), vertical mirroring, 8x8 sprites.
  const t1 = 3 | (5 << 5) | (1 << 10) | (2 << 12);
  runCase({ name: 'vertical 8x8', mirroring: 'vertical', ctrl: 0x00, mask: 0x1e, t: t1, x: 5 });
  // Horizontal mirroring, near the bottom/right wrap, 8x16 sprites, pattern table 1 for both.
  const t2 = 31 | (29 << 5) | (1 << 11) | (6 << 12);
  runCase({ name: 'horizontal 8x16', mirroring: 'horizontal', ctrl: 0x38, mask: 0x1e, t: t2, x: 7 });
  // Four-screen mirroring, scroll in both axes plus base nametables, 8x8, left clipping off.
  const t3 = 17 | (12 << 5) | (1 << 10) | (1 << 11) | (4 << 12);
  runCase({ name: 'four-screen', mirroring: 'four', ctrl: 0x00, mask: 0x18, t: t3, x: 2 });
  // Single-screen mirroring, greyscale + left-column mask, PPU sprites off and overlay hidden.
  const t4 = 8 | (7 << 5) | (3 << 12);
  runCase({ name: 'single greyscale', mirroring: 'single', ctrl: 0x20, mask: 0x0b, t: t4, x: 1, sprites: false });
  // Greyscale applies to sprites too; left-column clipping on for BG and sprites.
  runCase({ name: 'single greyscale sprites', mirroring: 'single', ctrl: 0x20, mask: 0x1f, t: t4, x: 1 });
  // Colour control: greyscale + red emphasis (NTSC bits 5-7), blue emphasis,
  // and PAL where bits 5/6 are swapped. The debugger preview must match the PPU.
  runCase({ name: 'vertical greyscale+red emphasis', mirroring: 'vertical', ctrl: 0x00, mask: 0x3f, t: t1, x: 5 });
  runCase({ name: 'horizontal blue emphasis', mirroring: 'horizontal', ctrl: 0x38, mask: 0xb8, t: t2, x: 7 });
  runCase({ name: 'four-screen PAL green+blue emphasis', mirroring: 'four', ctrl: 0x00, mask: 0x78, t: t3, x: 2, region: 'pal', timing: PAL_TIMING });
  runCase({ name: 'single PAL red emphasis + greyscale', mirroring: 'single', ctrl: 0x20, mask: 0x69, t: t4, x: 1, region: 'pal', timing: PAL_TIMING });
});

test('nesColorControl decodes PPUMASK grayscale/emphasis bits and swaps red/green on PAL', () => {
  assert.equal(nesColorBit('gray', 'ntsc'), 0x01);
  assert.equal(nesColorBit('grayscale', 'ntsc'), 0x01);
  assert.equal(nesColorBit('red', 'ntsc'), 0x20);
  assert.equal(nesColorBit('green', 'ntsc'), 0x40);
  assert.equal(nesColorBit('blue', 'ntsc'), 0x80);
  assert.equal(nesColorBit('red', 'pal'), 0x40);
  assert.equal(nesColorBit('green', 'pal'), 0x20);
  assert.equal(nesColorBit('red', 'dendy'), 0x40);
  assert.equal(nesColorBit('green', 'dendy'), 0x20);
  assert.equal(nesColorBit('blue', 'pal'), 0x80);
  assert.equal(nesColorBit('nope', 'ntsc'), 0);

  const ntsc = nesColorControl(0x21, 'ntsc');
  assert.equal(ntsc.grayscale, true);
  assert.equal(ntsc.red, true);
  assert.equal(ntsc.green, false);
  assert.equal(ntsc.blue, false);
  assert.equal(ntsc.palSwap, false);
  const pal = nesColorControl(0x21, 'pal');
  assert.equal(pal.grayscale, true);
  assert.equal(pal.red, false, 'bit 5 is green on PAL');
  assert.equal(pal.green, true);
  assert.equal(pal.palSwap, true);
  const all = nesColorControl(0xe0, 'ntsc');
  assert.deepEqual([all.red, all.green, all.blue, all.grayscale], [true, true, true, false]);
});

test('nesOutputRgb and paletteSwatch match the core PPU grayscale and emphasis output', () => {
  const masks = [0, 0x01, 0x20, 0x40, 0x80, 0x60, 0xe0, 0x61, 0xe1];
  const colors = [0x00, 0x0f, 0x16, 0x21, 0x2a, 0x30, 0x3d, 0x3e, 0x3f];
  const mapper = { ppuRead: () => 0, ppuWrite: () => {} };
  for (const [region, timing] of [['ntsc', undefined], ['pal', PAL_TIMING]]) {
    const ppu = new Ppu({ mapper, mirroring: 'vertical', ...(timing ? { timing } : {}) });
    for (const mask of masks) {
      ppu.writeReg(1, mask & 0xe1); // rendering off: forced-blank backdrop uses colour 0
      for (const color of colors) {
        ppu.palette[0] = color;
        ppu.scanline = 0;
        ppu.dot = 0;
        ppu.stepDots(4);
        const actual = [ppu.framebuffer[0], ppu.framebuffer[1], ppu.framebuffer[2]];
        const expected = nesOutputRgb(NES_PALETTE_RGB, color, mask, region);
        assert.deepEqual(actual, expected, `region ${region} mask $${mask.toString(16)} colour $${color.toString(16)}`);
      }
    }
  }

  // $xE/$xF colour columns ignore emphasis; grayscale masks to $30 before emphasis.
  assert.deepEqual(nesOutputRgb(NES_PALETTE_RGB, 0x3e, 0xe0, 'ntsc'), [
    NES_PALETTE_RGB[0x3e * 3], NES_PALETTE_RGB[0x3e * 3 + 1], NES_PALETTE_RGB[0x3e * 3 + 2],
  ]);
  const grey = nesOutputRgb(NES_PALETTE_RGB, 0x2a, 0x01, 'ntsc');
  assert.deepEqual(grey, [NES_PALETTE_RGB[0x20 * 3], NES_PALETTE_RGB[0x20 * 3 + 1], NES_PALETTE_RGB[0x20 * 3 + 2]]);

  // `nesOutputPalette` applies the same transform per raw colour entry.
  const outputTable = nesOutputPalette(NES_PALETTE_RGB, 0x21, 'ntsc');
  assert.deepEqual([...outputTable.subarray(0x2a * 3, 0x2a * 3 + 3)], nesOutputRgb(NES_PALETTE_RGB, 0x2a, 0x21, 'ntsc'));

  // Palette swatches take optional { mask, region }; default stays raw.
  const palette = new Uint8Array(32);
  palette[0x11] = 0x2a;
  assert.deepEqual(paletteSwatch(palette, 0x11, NES_PALETTE_RGB), {
    nes: 0x2a,
    r: NES_PALETTE_RGB[0x2a * 3],
    g: NES_PALETTE_RGB[0x2a * 3 + 1],
    b: NES_PALETTE_RGB[0x2a * 3 + 2],
  });
  const greySwatch = paletteSwatch(palette, 0x11, NES_PALETTE_RGB, { mask: 0x01 });
  assert.equal(greySwatch.nes, 0x2a);
  assert.deepEqual([greySwatch.r, greySwatch.g, greySwatch.b], [
    NES_PALETTE_RGB[0x20 * 3], NES_PALETTE_RGB[0x20 * 3 + 1], NES_PALETTE_RGB[0x20 * 3 + 2],
  ]);
  const redSwatch = paletteSwatch(palette, 0x11, NES_PALETTE_RGB, { mask: 0x20 });
  assert.deepEqual([redSwatch.r, redSwatch.g, redSwatch.b], nesOutputRgb(NES_PALETTE_RGB, 0x2a, 0x20, 'ntsc'));
});

test('nesTileAt reports tile index, palette and attribute for scrolled/mirrored tiles', () => {
  const nametables = new Uint8Array(2048);
  const nametables2 = new Uint8Array(2048);
  // NT0 tile (row 2, col 3) at offset 2*32+3: tile $2A; attribute quadrant bottom-right (palette 2).
  nametables[2 * 32 + 3] = 0x2a;
  // Attribute byte for tiles cols 0-3, rows 0-3 is +$3C0; row 2, col 3 -> quadrant BR
  // (row & 2 = 2 -> shift 4, col & 2 = 2 -> shift 2; bits 6-7 = 2).
  nametables[0x3c0] = 0b10_00_00_00;
  // NT2 (four-screen bank 2) tile (0,0): tile $77, palette 1.
  nametables2[0] = 0x77;
  nametables2[0x3c0] = 0b00_00_00_01;

  const gfx = { nametables, nametables2, mirroring: 'vertical', scrollX: 0, scrollY: 0, scrollNtX: 0, scrollNtY: 0 };
  // Screen pixel (24, 16) with scroll 0 -> col 3, row 2.
  const hit = nesTileAt(gfx, 24, 16);
  assert.equal(hit.tile, 0x2a);
  assert.equal(hit.palette, 2);
  assert.equal(hit.attr, nametables[0x3c0]);
  assert.equal(hit.nametable, 0);
  assert.equal(hit.physicalBank, 0);
  assert.equal(hit.col, 3);
  assert.equal(hit.row, 2);

  // Scroll by (27, 19): screen (5, 1) hits world (32, 20) -> still col 3 but fine coordinates shifted.
  const scrolled = nesTileAt({ ...gfx, scrollX: 27, scrollY: 19 }, 5, 1);
  assert.equal(scrolled.worldX, 32);
  assert.equal(scrolled.worldY, 20);
  assert.equal(scrolled.col, 4); // col 4 is unmapped (0), so use screen pixel 4: world (31,20) -> col 3
  const scrolled2 = nesTileAt({ ...gfx, scrollX: 27, scrollY: 19 }, 4, 1);
  assert.equal(scrolled2.tile, 0x2a);
  assert.equal(scrolled2.palette, 2);
  assert.equal(scrolled2.fineX, 7);
  assert.equal(scrolled2.fineY, 4);

  // Wrapping across the horizontal nametable boundary: NT1 maps to NT0 under vertical mirroring.
  const wrapped = nesTileAt({ ...gfx, scrollX: 250, scrollNtX: 0 }, 10, 16);
  assert.equal(wrapped.worldX, 260);
  assert.equal(wrapped.nametable, 1);
  assert.equal(wrapped.col, 0);
  assert.equal(wrapped.physicalBank, 1);
  assert.equal(wrapped.tile, 0x00, 'NT1 (bank 1) tile (row 2, col 0) is empty');
  // Under horizontal mirroring NT1 mirrors bank 0 -> tile (row 2, col 0) is also empty; check col 3 hits $2A.
  const wrappedMirror = nesTileAt({ ...gfx, mirroring: 'horizontal', scrollX: 250 }, 10 + 24, 16);
  assert.equal(wrappedMirror.col, 3);
  assert.equal(wrappedMirror.tile, 0x2a);
  assert.equal(wrappedMirror.physicalBank, 0);

  // Four-screen mirroring + vertical scroll into NT2 (bank 2): tile $77, palette 1.
  const lower = nesTileAt({ ...gfx, mirroring: 'four', scrollNtY: 1 }, 0, 0);
  assert.equal(lower.nametable, 2);
  assert.equal(lower.physicalBank, 2);
  assert.equal(lower.tile, 0x77);
  assert.equal(lower.palette, 1);
});

test('backgroundPaletteColors and paletteSwatch follow the NES palette layout', () => {
  assert.deepEqual(backgroundPaletteColors([0x0f, 0x30, 0x56, 0x6a, 0x12]), [0x0f, 0x30, 0x16, 0x2a]);
  assert.deepEqual(backgroundPaletteColors([]), [0, 0, 0, 0]);

  const palette = new Uint8Array(32);
  palette[0x00] = 0x0f;
  palette[0x10] = 0x0f; // folded mirror of $3F10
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
  assert.equal(bytesEqual(RGB, RGB), true);
});

test('APU mixer helpers convert levels to bars and summarise history rows', () => {
  assert.deepEqual(APU_MIXER_CHANNELS.map((c) => c.id), ['pulse1', 'pulse2', 'triangle', 'noise', 'dmc', 'pcm', 'mix']);
  assert.equal(apuLevelPercent('pulse1', 0), 0);
  assert.equal(apuLevelPercent('pulse1', 15), 100);
  assert.equal(apuLevelPercent('pulse1', 0.5), 50);
  assert.equal(apuLevelPercent('dmc', 64), 50);
  assert.equal(apuLevelPercent('pcm', 0.25), 25);
  assert.equal(apuLevelPercent('mmc5', 128), 50, 'raw 0-255 levels use the pcm channel max');
  assert.equal(apuLevelPercent('mix', 1.25), 100, 'clamped to 100%');
  assert.equal(apuLevelPercent('pulse1', -2), 0);
  assert.equal(apuLevelPercent('pulse1', Number.NaN), 0);

  const empty = apuMixerSummary(null);
  assert.deepEqual(empty, { frames: 0, window: 60, rows: [] });
  const mixer = {
    window: 60,
    channels: ['pulse1', 'mix'],
    peaks: { pulse1: 1 },
    current: { pulse1: 0.5, mix: 0.6 },
    last: { pulse1: 0.25, mix: 0.4 },
    history: [
      { frame: 0, pulse1: 0.5, mix: 0.8 },
      { frame: 1, pulse1: 1, mix: 0.9 },
      { frame: 2, pulse1: -0.2, mix: 0.0 },
    ],
  };
  const summary = apuMixerSummary(mixer);
  assert.equal(summary.frames, 3);
  assert.equal(summary.window, 60);
  assert.deepEqual(summary.rows.map((r) => r.id), ['pulse1', 'mix']);
  const p1 = summary.rows[0];
  assert.equal(p1.label, 'Pulse 1');
  assert.deepEqual(p1.levels, [0.5, 1, 0]);
  assert.equal(p1.last, 0.25);
  assert.equal(p1.lastPct, 25);
  assert.equal(p1.peak, 1);
  assert.equal(p1.peakPct, 100);
  assert.equal(p1.current, 0.5);
  assert.equal(p1.currentPct, 50);
  const mix = summary.rows[1];
  assert.equal(mix.peak, 0.9, 'peak falls back to the history maximum');
  assert.equal(mix.peakPct, 90);
  assert.equal(mix.currentPct, 60);
});

test('apuIrqRows shows frameStatusReads, irqPollDelayed and frame IRQ state', () => {
  const absent = Object.fromEntries(apuIrqRows(null).map((row) => [row[0], row]));
  assert.equal(absent['Frame status reads'][1], 'not available');
  assert.match(absent['Frame status reads'][2], /frameStatusReads/);
  assert.equal(absent['IRQ poll delay'][1], 'not available');
  assert.match(absent['IRQ poll delay'][2], /irqPollDelayed/);
  assert.equal(absent['Frame IRQ'][1], 'not available');

  const live = Object.fromEntries(apuIrqRows({
    frameStatusReads: [
      { cycle: 29835, setAtRead: false },
      { cycle: 29836, setAtRead: true },
    ],
    irqPollDelayed: true,
    irqLine: false,
    frameIrq: true,
    frameIrqInhibit: false,
    frameMode5: false,
    frameStep: 3,
    dmcIrq: false,
  }).map((row) => [row[0], row]));
  assert.equal(live['Frame status reads'][1], '2 pending · cycle 29835 · set at read no · cycle 29836 · set at read yes');
  assert.match(live['Frame status reads'][2], /takes effect at its cycle/);
  assert.match(live['Frame status reads'][2], /max 64 events/);
  assert.match(live['Frame status reads'][2], /not an error/);
  assert.equal(live['IRQ poll delay'][1], 'delayed · next instruction runs before the IRQ');
  assert.match(live['IRQ poll delay'][2], /irqPollDelayed/);
  assert.match(live['IRQ poll delay'][2], /CPU IRQ line no · APU IRQ output asserted/);
  assert.equal(live['Frame IRQ'][1], 'flag yes · inhibit no · 4-step · step 3');
  assert.match(live['Frame IRQ'][2], /DMC IRQ no/);

  const quiet = Object.fromEntries(apuIrqRows({
    frameStatusReads: [],
    irqPollDelayed: false,
    irqLine: true,
    frameIrq: false,
    frameIrqInhibit: true,
    frameMode5: true,
    dmcIrq: true,
  }).map((row) => [row[0], row]));
  assert.equal(quiet['Frame status reads'][1], 'none');
  assert.equal(quiet['IRQ poll delay'][1], 'normal · IRQ polled after the instruction');
  assert.match(quiet['IRQ poll delay'][2], /APU IRQ output asserted/);
  assert.equal(quiet['Frame IRQ'][1], 'flag no · inhibit yes · 5-step · step not available');

  // Four pending reads keep the list short instead of growing the row.
  const many = Object.fromEntries(apuIrqRows({
    frameStatusReads: [1, 2, 3, 4].map((cycle) => ({ cycle, setAtRead: false })),
  }).map((row) => [row[0], row]));
  assert.match(many['Frame status reads'][1], /^4 pending · .* · \+1 more$/);
  assert.equal(many['IRQ poll delay'][1], 'not available');
});

test('round 47: apuIrqRows adds frame counter mode, pulse sweep/mute and DMC status', () => {
  const absent = Object.fromEntries(apuIrqRows(null).map((row) => [row[0], row]));
  assert.equal(absent['Frame counter mode'][1], 'not available');
  assert.equal(absent['Pulse 1 sweep'][1], 'not available');
  assert.equal(absent['Pulse 2 sweep'][1], 'not available');
  assert.equal(absent['DMC'][1], 'not available');
  assert.match(absent['DMC'][2], /dmaHaltCyclesRunning/);

  const live = Object.fromEntries(apuIrqRows({
    frameMode5: true,
    frameStep: 2,
    frameIrq: false,
    frameIrqInhibit: false,
    pulse1: { sweepTarget: 0x5a3, muted: false },
    pulse2: { sweepTarget: 0x801, muted: true },
    dmc: { length: 17, address: 0xc040, dmaHaltCyclesRunning: true, dmaPending: false },
    dmcIrq: true,
  }).map((row) => [row[0], row]));
  assert.equal(live['Frame counter mode'][1], '5-step');
  assert.match(live['Frame counter mode'][2], /frameMode5/);
  assert.match(live['Frame counter mode'][2], /step 2/);
  assert.equal(live['Pulse 1 sweep'][1], 'target $5A3 · not muted');
  assert.equal(live['Pulse 2 sweep'][1], 'target $801 · muted');
  assert.match(live['Pulse 1 sweep'][2], /sweepTarget\(\)/);
  assert.equal(live['DMC'][1], 'length 17 B · address $C040 · DMA halt cycles running');
  assert.match(live['DMC'][2], /dmaHaltCyclesRunning/);

  const idle = Object.fromEntries(apuIrqRows({
    frameMode5: false,
    pulse1: { sweepTarget: 0 },
    pulse2: { muted: false },
    dmc: { length: 1, address: 0x8000, dmaHaltCyclesRunning: false, dmaPending: true },
  }).map((row) => [row[0], row]));
  assert.equal(idle['Frame counter mode'][1], '4-step');
  assert.equal(idle['Pulse 1 sweep'][1], 'target $000 · mute not available');
  assert.equal(idle['Pulse 2 sweep'][1], 'target not available · not muted');
  assert.equal(idle['DMC'][1], 'length 1 B · address $8000 · DMA halt cycles idle · DMA pending');

  const partial = Object.fromEntries(apuIrqRows({ dmc: {}, pulse1: {} }).map((row) => [row[0], row]));
  assert.equal(partial['DMC'][1], 'not available');
  assert.equal(partial['Pulse 1 sweep'][1], 'not available');
  assert.equal(partial['Frame counter mode'][1], 'not available');
});

test('nesCycleCounters shows tick and absolute cycles and keeps missing fields null', () => {
  const live = nesCycleCounters({ ticks: 1234, cycleBase: 7, absoluteCycles: 1241 });
  assert.deepEqual(live.map((c) => [c.id, c.label, c.value]), [['ticks', 'Ticks', 1234], ['absolute', 'Absolute', 1241]]);
  assert.match(live[0].title, /cpu\.cycles/);
  assert.match(live[1].title, /cycleBase 7/);
  assert.match(live[1].title, /7-cycle synchronous reset/);
  const missing = nesCycleCounters({ ticks: 5 });
  assert.equal(missing[0].value, 5);
  assert.equal(missing[1].value, null, 'missing absolute cycles stay unavailable');
  assert.match(missing[1].title, /does not provide cycleBase/);
  assert.deepEqual(nesCycleCounters(null).map((c) => c.value), [null, null]);
});

test('nesSystemRows formats mapper name/number, cartridge sizes, mirroring and scroll', () => {
  const absent = nesSystemRows(null);
  assert.equal(absent[0][0], 'System');
  assert.equal(absent[0][1], '—');
  const rows = Object.fromEntries(nesSystemRows({
    mirroring: 'horizontal',
    ctrl: 0x90,
    mask: 0x1e,
    scrollX: 12,
    scrollY: 34,
    scrollNtX: 1,
    scrollNtY: 0,
    backgroundTable: 0x1000,
    spriteTable: 0x0000,
    spriteHeight: 8,
    oam: new Uint8Array(256),
    mapper: { id: 10, name: 'MMC4' },
    cartridge: {
      format: 'iNES', submapper: 0, mapperId: 10, mapperName: 'MMC4',
      prgRomSize: 65536, chrRomSize: 32768, prgRamSize: 8192, chrRamSize: 0,
      hasChrRam: false, battery: false, fourScreen: false,
    },
  }).map((row) => [row[0], row]));
  assert.equal(rows.Mapper[1], 'MMC4 · #10');
  assert.match(rows.Mapper[2], /iNES mapper 10/);
  assert.equal(rows.ROM[1], '64 KiB PRG · CHR ROM 32 KiB');
  assert.equal(rows['PRG RAM'][1], '8 KiB');
  assert.equal(rows.Mirroring[1], 'horizontal');
  assert.match(rows.Mirroring[2], /ctrl \$90/);
  assert.equal(rows.Scroll[1], 'X 12 · Y 34');
  assert.match(rows.Scroll[2], /Coarse nametable 1,0/);
  assert.equal(rows.Sprites[1], '8 px');

  const camerica = Object.fromEntries(nesSystemRows({
    mirroring: 'single-high',
    mapper: { id: 71, name: 'Camerica' },
    cartridge: {
      format: 'iNES', submapper: 1, mapperId: 71, mapperName: 'Camerica',
      prgRomSize: 131072, chrRomSize: 0, prgRamSize: 8192, chrRamSize: 8192,
      hasChrRam: true, battery: true, fourScreen: false,
    },
  }).map((row) => [row[0], row]));
  assert.equal(camerica.Mapper[1], 'Camerica · #71');
  assert.match(camerica.Mapper[2], /submapper 1/);
  assert.equal(camerica.ROM[1], '128 KiB PRG · CHR RAM 8 KiB');
  assert.match(camerica.ROM[2], /battery-backed PRG RAM/);
  assert.equal(camerica.Mirroring[1], 'single-screen high');
  assert.equal(camerica.Sprites[1], '8 px');

  // Round 26: the running MMC3 IRQ revision is shown next to the mapper info.
  const mmc3Rows = Object.fromEntries(nesSystemRows({
    mapper: { id: 4, name: 'MMC3A', irqRevision: 'A' },
    cartridge: {
      format: 'NES 2.0', submapper: 4, mapperId: 4, mapperName: 'MMC3A',
      prgRomSize: 131072, chrRomSize: 65536, prgRamSize: 0, chrRamSize: 0,
      hasChrRam: false, battery: false, fourScreen: false,
    },
  }).map((row) => [row[0], row]));
  assert.equal(rows['IRQ revision'], undefined, 'no revision row without a revision');
  assert.equal(mmc3Rows['IRQ revision'][1], 'A');
  assert.match(mmc3Rows['IRQ revision'][2], /old style/);
  assert.equal(mmc3Rows.Mapper[1], 'MMC3A · #4');
  const mcAccRows = Object.fromEntries(nesSystemRows({
    mapper: { id: 4, name: 'MC-ACC', irqRevision: 'MC-ACC' },
    cartridge: { format: 'NES 2.0', submapper: 3, mapperId: 4, mapperName: 'MC-ACC' },
  }).map((row) => [row[0], row]));
  assert.equal(mcAccRows['IRQ revision'][1], 'MC-ACC');
  assert.match(mcAccRows['IRQ revision'][2], /prescaler/);
});

test('round 47: nesSystemRows shows sprite-0 hit and the left-8-pixel mask', () => {
  const rows = Object.fromEntries(nesSystemRows({
    mask: 0x18,
    sprite0Hit: true,
    sprite0HitLine: 42,
    sprite0HitDot: 77,
  }).map((row) => [row[0], row]));
  assert.equal(rows['Sprite 0 hit'][1], 'set · line 42 · dot 77');
  assert.match(rows['Sprite 0 hit'][2], /\$2002 bit 6/);
  assert.equal(rows['Left 8 pixels'][1], 'BG hidden · sprites hidden');
  assert.match(rows['Left 8 pixels'][2], /PPUMASK bits 1 and 2/);
  assert.match(rows['Left 8 pixels'][2], /mask \$18/);

  const clear = Object.fromEntries(nesSystemRows({ mask: 0x1e, sprite0Hit: false }).map((row) => [row[0], row]));
  assert.equal(clear['Sprite 0 hit'][1], 'not set');
  assert.equal(clear['Left 8 pixels'][1], 'BG shown · sprites shown');

  const hitNoPos = Object.fromEntries(nesSystemRows({ sprite0Hit: true, left8Background: true }).map((row) => [row[0], row]));
  assert.equal(hitNoPos['Sprite 0 hit'][1], 'set · line not available · dot not available');
  assert.equal(hitNoPos['Left 8 pixels'][1], 'BG shown · sprites not available');

  const missing = Object.fromEntries(nesSystemRows({}).map((row) => [row[0], row]));
  assert.equal(missing['Sprite 0 hit'][1], 'not available');
  assert.equal(missing['Left 8 pixels'][1], 'not available');
});

test('mmc5ExramPage and mmc5SummaryRows format ExRAM, bank registers, split and IRQ', () => {
  const exram = new Uint8Array(1024);
  for (let i = 0; i < exram.length; i++) exram[i] = i & 0xff;
  const page0 = mmc5ExramPage(exram, 0);
  assert.equal(page0.pages, 4);
  assert.equal(page0.page, 0);
  assert.equal(page0.start, 0);
  assert.equal(page0.end, 256);
  assert.equal(page0.rows.length, 16);
  assert.equal(page0.rows[0].address, 0);
  assert.deepEqual(page0.rows[0].bytes, Array.from({ length: 16 }, (_, i) => i));
  assert.equal(page0.rows[15].address, 240);
  const page2 = mmc5ExramPage(exram, 2);
  assert.equal(page2.page, 2);
  assert.equal(page2.start, 512);
  assert.equal(page2.rows[0].bytes[0], 0);
  assert.equal(mmc5ExramPage(exram, 99).page, 3, 'page clamped to the last page');
  assert.equal(mmc5ExramPage(exram, -5).page, 0);
  assert.equal(mmc5ExramPage(new Uint8Array(20), 0).rows.length, 2);
  assert.equal(mmc5ExramPage(new Uint8Array(20), 0).rows[1].bytes.length, 4);
  assert.equal(mmc5ExramPage(null, 0).pages, 1);
  assert.deepEqual(mmc5ExramPage(null, 0).rows, []);

  const absent = mmc5SummaryRows(null);
  assert.equal(absent.length, 1);
  assert.equal(absent[0][0], 'MMC5');
  assert.equal(absent[0][1], 'not present');

  const mmc5 = {
    variant: 'MMC5', exram, prgMode: 2, chrMode: 3, exramMode: 1, prgBanks: 32, chrBanks: 16,
    prgRegs: [0, 1, 2, 0x84],
    prgSlots: [
      { slot: 0, address: 0x8000, ram: false, romBank: 0, ramBank: 0 },
      { slot: 1, address: 0xa000, ram: false, romBank: 1, ramBank: 0 },
      { slot: 2, address: 0xc000, ram: true, romBank: 0, ramBank: 2 },
      { slot: 3, address: 0xe000, ram: false, romBank: 3, ramBank: 0 },
    ],
    wramBase: 2, prgRamWritable: true, ramProtect1: 2, ramProtect2: 1,
    chrRegisters: Array.from({ length: 12 }, (_, i) => i + 1), chrHigh: 1, lastChrSet: true,
    split: { enabled: true, right: true, threshold: 20, scroll: 5, bank: 3, scanline: 100, y: 50, active: true },
    irq: { target: 120, enabled: true, pending: true, inFrame: true, scanlineCounter: 7, line: true, pcmIrqEnabled: true, pcmIrqTripped: false, status5204: 0xc0 },
    pcm: { value: 0x55, mode: 0, soundEnable: 0x03, level: 85 },
    multiplier: { a: 7, b: 9, product: 63 },
    exramArbitration: { cpuWins: 12, ppuWins: 5 },
    exramPendingWrites: [{ dot: 260, address: 0x3c0, value: 0x55, previous: 0x00, mode: 2 }],
    exramLastConflict: { dot: 260, address: 0x3c0, mode: 2, winner: 'ppu' },
    ntMap: [0x01, 0x02, 0x03, 0x00], fillTile: 0xab, fillAttr: 0xcd,
    isMmc5a: false,
    mmc5a: { portControl: 0xc0, portData: 0, timerValue: 0, timerRunning: false, timerIrqFlag: false },
  };
  const rows = Object.fromEntries(mmc5SummaryRows(mmc5).map((row) => [row[0], row]));
  assert.equal(rows.Mapper[1], 'MMC5 · 32 PRG banks / 16 CHR banks');
  assert.match(rows.Mapper[2], /ExRAM 1024 bytes/);
  assert.match(rows.Mapper[2], /no defaults are filled in/);
  assert.equal(rows['PRG mode'][1], '2 · 16+8+8 KiB');
  assert.match(rows['PRG mode'][2], /\$5100 bits 0-1/);
  assert.equal(rows['CHR mode'][1], '3 · 1 KiB');
  assert.match(rows['CHR mode'][2], /\$5101 bits 0-1/);
  assert.equal(rows['ExRAM mode'][1], '1 · extended attributes');
  assert.match(rows['PRG regs $5114-$5117'][1], /\$5114=\$00 \$5115=\$01 \$5116=\$02 \$5117=\$84/);
  assert.match(rows['PRG slots'][1], /\$8000:ROM#0/);
  assert.match(rows['PRG slots'][1], /\$C000:RAM#2/);
  assert.match(rows['PRG slots'][2], /PRG-RAM at \$6000-\$7FFF bank 2 · writable yes \(\$5102=2, \$5103=1\)/);
  assert.match(rows['CHR regs $5120-$5127'][1], /\$5120=1 /);
  assert.match(rows['CHR regs 2 $5128-$512B'][1], /\$5128=9 /);
  assert.equal(rows['Nametable $5105'][1], '$01 $02 $03 $00 · NT0=CIRAM 1 · NT1=ExRAM · NT2=Fill · NT3=CIRAM 0');
  assert.match(rows['Nametable $5105'][2], /3 = Fill mode/);
  assert.equal(rows['Fill tile/palette'][1], 'tile $AB · attr $CD (palette 1)');
  assert.equal(rows.Split[1], 'right side');
  assert.match(rows.Split[2], /threshold 20 tile column/);
  assert.match(rows.Split[2], /PPU line 100 -> ExRAM row 50/);
  assert.match(rows.Split[2], /active on current line\/column yes/);
  assert.match(rows.Split[2], /boundary x = 8\*T - \(SCX & 7\)/);
  assert.equal(rows['IRQ $5203/$5204'][1], 'target 120 ($5203) · pending yes · in frame yes ($5204)');
  assert.match(rows['IRQ $5203/$5204'][2], /IRQ asserted/);
  assert.match(rows['IRQ $5203/$5204'][2], /\$5204=\$C0 \(bit 7 = pending, bit 6 = in frame\)/);
  assert.match(rows['IRQ $5203/$5204'][2], /PCM IRQ enabled/);
  assert.equal(rows.Multiplier[1], '7 × 9 = 63 ($003F)');
  assert.match(rows.Multiplier[2], /result low \$3F high \$00/);
  assert.equal(rows.PCM[1], 'PCM $55 · write mode');
  assert.match(rows.PCM[2], /DAC level 85\/255/);
  assert.match(rows.PCM[2], /negative linear in the mixer, 255 = -2× DMC full scale/);
  assert.match(rows.PCM[2], /\$5015 sound enable \$03/);
  assert.equal(rows['ExRAM arbitration'][1], 'CPU 12 wins · PPU 5 wins · same-dot rule: mode 0/1 CPU, mode 2/3 PPU');
  assert.match(rows['ExRAM arbitration'][2], /dot 3\*W\+2/);
  assert.match(rows['ExRAM arbitration'][2], /Ppu\.totalDots/);
  assert.equal(rows['ExRAM pending writes'][1], '1 pending · dot 260 · $3C0 · $55 -> $00 · mode 2');
  assert.match(rows['ExRAM pending writes'][2], /max 32/);
  assert.equal(rows['Last ExRAM conflict'][1], 'dot 260 · addr $3C0 · mode 2 · winner ppu');
  assert.match(rows['Last ExRAM conflict'][2], /exramLastConflict/);
  assert.equal(rows['MMC5A pins'][1], 'CL3 in not available · SL3 in not available · $5207=$C0 · $5208=$00');
  assert.match(rows['MMC5A pins'][2], /External MMC5A board wiring is not modelled/);
  assert.match(rows['MMC5A pins'][2], /not an error/);
  assert.match(rows['MMC5A pins'][2], /plain MMC5 ignores the MMC5A registers/);
  assert.equal(rows['MMC5A strobes'][1], 'not available');
  assert.match(rows['MMC5A strobes'][2], /mmc5aCl3Strobes, mmc5aSl3Strobes, mmc5aLastStrobe/);
  assert.match(rows['MMC5A strobes'][2], /!\(M2\) low pulse is a strobe event/);
  assert.equal(rows['MMC5A 16-bit timer'][1], '$0000 · stopped · IRQ no');
  assert.match(rows['MMC5A 16-bit timer'][2], /mmc5aTimerValue, mmc5aTimerRunning, mmc5aTimerIrqFlag/);
  assert.match(rows['MMC5A 16-bit timer'][2], /detectReset\(\) stops the timer/);
  assert.equal(rows['MMC5A last reset detection'][1], 'not available');
  assert.match(rows['MMC5A last reset detection'][2], /no last-reset record/);
  assert.match(rows['MMC5A last reset detection'][2], /not an error/);
  assert.equal(rows['MMC5A timer after reset'][1], '$0000 · stopped · IRQ no · PCM trip no');
  assert.match(rows['MMC5A timer after reset'][2], /pcmIrqTripped/);
  assert.equal(rows['Audio polarity'][1], 'inverted pulses (shared APU pulse LUT) · PCM negative linear (255 = -2× DMC full scale)');
  assert.match(rows['Audio polarity'][2], /Documented and modelled/);
  assert.match(rows['Audio polarity'][2], /share the APU pulse LUT/);
  assert.match(rows['Audio polarity'][2], /MIXER_PCM_FULL_SWING/);
  assert.match(rows['Audio polarity'][2], /255 = -2× DMC full scale/);
  assert.match(rows['Audio polarity'][2], /analog pin-2 filter\/DAC network is not modelled/);
  assert.match(rows['Audio polarity'][2], /not an error/);

  // MMC5A shows live pins, strobe counters, last strobe and timer values.
  const mmc5aRows = Object.fromEntries(mmc5SummaryRows({
    ...mmc5,
    variant: 'MMC5A',
    isMmc5a: true,
    mmc5a: {
      portControl: 0xc0, portData: 0, pinInputCl3: 1, pinInputSl3: 0,
      cl3Strobes: 2, sl3Strobes: 1,
      lastStrobe: { pin: 'CL3', kind: 'read', address: 0x5800, cycle: 12, dot: 38 },
      lastReset: { cycle: 123456, reason: 'M2 gap' },
      timerValue: 0x1234, timerRunning: true, timerIrqFlag: false,
    },
  }).map((row) => [row[0], row]));
  assert.equal(mmc5aRows['MMC5A pins'][1], 'CL3 in 1 · SL3 in 0 · $5207=$C0 · $5208=$00');
  assert.equal(mmc5aRows['MMC5A strobes'][1], 'CL3 2 · SL3 1 · last CL3 read · $5800 · cycle 12 · dot 38');
  assert.equal(mmc5aRows['MMC5A 16-bit timer'][1], '$1234 · running · IRQ no');
  assert.equal(mmc5aRows['MMC5A last reset detection'][1], 'cycle 123456 · M2 gap');
  assert.equal(mmc5aRows['MMC5A timer after reset'][1], '$1234 · running · IRQ no · PCM trip no');
  assert.match(mmc5aRows.Mapper[1], /^MMC5A/);

  // A recorded reset detection and the post-reset timer state read live values.
  const resetRows = Object.fromEntries(mmc5SummaryRows({
    ...mmc5,
    mmc5a: {
      portControl: 0xc0, portData: 0, pinInputCl3: 0, pinInputSl3: 0,
      cl3Strobes: 0, sl3Strobes: 0, lastStrobe: null, lastReset: null,
      timerValue: 0, timerRunning: false, timerIrqFlag: false,
    },
  }).map((row) => [row[0], row]));
  assert.equal(resetRows['MMC5A last reset detection'][1], 'none yet');
  assert.equal(resetRows['MMC5A timer after reset'][1], '$0000 · stopped · IRQ no · PCM trip no');
  const numericReset = Object.fromEntries(mmc5SummaryRows({
    ...mmc5,
    mmc5a: { ...mmc5.mmc5a, lastReset: 42 },
  }).map((row) => [row[0], row]));
  assert.equal(numericReset['MMC5A last reset detection'][1], 'cycle 42');

  // Missing core values are shown as "not available" instead of invented zeros.
  const sparseRows = Object.fromEntries(mmc5SummaryRows({ variant: 'MMC5' }).map((row) => [row[0], row]));
  assert.equal(sparseRows.Mapper[1], 'MMC5');
  for (const name of [
    'PRG mode', 'CHR mode', 'ExRAM mode', 'PRG regs $5114-$5117', 'PRG slots',
    'CHR regs $5120-$5127', 'CHR regs 2 $5128-$512B', 'Nametable $5105',
    'Fill tile/palette', 'Split', 'IRQ $5203/$5204', 'Multiplier', 'PCM',
    'ExRAM arbitration', 'ExRAM pending writes', 'Last ExRAM conflict',
    'MMC5A pins', 'MMC5A strobes', 'MMC5A 16-bit timer',
    'MMC5A last reset detection', 'MMC5A timer after reset',
  ]) {
    assert.equal(sparseRows[name][1], 'not available', `${name} is not invented`);
  }
  assert.match(sparseRows['PRG slots'][2], /bank not available · writable not available/);
  assert.match(sparseRows['IRQ $5203/$5204'][2], /\$5204=\$not available/);
  assert.equal(sparseRows['Audio polarity'][1], 'inverted pulses (shared APU pulse LUT) · PCM negative linear (255 = -2× DMC full scale)');

  // Valid empty values are shown as "none" / "none yet", not as missing fields.
  const clearRows = Object.fromEntries(mmc5SummaryRows({
    ...mmc5,
    exramPendingWrites: [],
    exramLastConflict: null,
    mmc5a: { cl3Strobes: 0, sl3Strobes: 0, lastStrobe: null },
  }).map((row) => [row[0], row]));
  assert.equal(clearRows['ExRAM pending writes'][1], 'none');
  assert.equal(clearRows['Last ExRAM conflict'][1], 'none yet');
  assert.equal(clearRows['MMC5A strobes'][1], 'CL3 0 · SL3 0 · last none yet');
  assert.equal(clearRows['MMC5A 16-bit timer'][1], 'not available');
  assert.equal(clearRows['MMC5A last reset detection'][1], 'not available');
  assert.equal(clearRows['MMC5A timer after reset'][1], 'not available');
  assert.equal(clearRows['ExRAM arbitration'][1], 'CPU 12 wins · PPU 5 wins · same-dot rule: mode 0/1 CPU, mode 2/3 PPU');

  // Partial arbitration data shows "not available" only for the missing values.
  const partialRows = Object.fromEntries(mmc5SummaryRows({
    ...mmc5,
    exramArbitration: { cpuWins: 4 },
    exramPendingWrites: [{ dot: 12, address: 0x3c0 }],
    exramLastConflict: { dot: 12, winner: 'cpu' },
  }).map((row) => [row[0], row]));
  assert.match(partialRows['ExRAM arbitration'][1], /CPU 4 wins · PPU not available wins/);
  assert.equal(partialRows['ExRAM pending writes'][1], '1 pending · dot 12 · $3C0 · not available -> not available · mode not available');
  assert.equal(partialRows['Last ExRAM conflict'][1], 'dot 12 · addr not available · mode not available · winner cpu');

  const disabled = mmc5SummaryRows({ ...mmc5, split: { ...mmc5.split, enabled: false }, irq: { ...mmc5.irq, line: false } });
  const disabledRows = Object.fromEntries(disabled.map((row) => [row[0], row]));
  assert.equal(disabledRows.Split[1], 'off');
  assert.match(disabledRows['IRQ $5203/$5204'][2], /IRQ clear/);
});

test('round 45: mapper support rows and chosen-ID lookup cover implemented, fallback and unsupported', () => {
  const table = Array.from({ length: 256 }, (_, id) => ({
    id, supported: false, kind: 'unsupported', name: null,
    reason: `no implementation is registered for mapper ${id}; createMapper rejects this id`,
  }));
  table[0] = { id: 0, supported: true, kind: 'implemented', name: 'NROM', reason: 'implemented and registered mapper' };
  table[247] = {
    id: 247, supported: true, kind: 'fallback', name: 'Mapper247',
    reason: 'documented fallback: no public mapper 247 definition, uses the documented multicart fallback behaviour (not an exact implementation)',
  };
  const lookup = Array.from({ length: 0x1000 }, (_, id) => table[id] || {
    id, supported: false, kind: 'unsupported', name: null,
    reason: `no implementation is registered for mapper ${id}; createMapper rejects this id`,
  });
  const counts = { total: 256, implemented: 1, fallback: 1, unsupported: 254 };
  const gfx = {
    mirroring: 'horizontal',
    mapper: { id: 0, name: 'NROM', support: table[0], supportTable: table, supportLookup: lookup, supportCounts: counts },
    cartridge: { format: 'iNES', mapperId: 0, mapperName: 'NROM', prgRomSize: 32768, chrRomSize: 8192 },
  };
  assert.equal(nesMapperKindLabel('implemented'), 'implemented');
  assert.equal(nesMapperKindLabel('fallback'), 'documented fallback');
  assert.equal(nesMapperKindLabel('unsupported'), 'not supported');
  assert.equal(nesMapperKindLabel('other'), 'not available');
  assert.deepEqual(nesMapperSupportCounts(gfx.mapper), counts);
  assert.deepEqual(nesMapperSupportCounts({ supportTable: table }), counts);
  assert.equal(nesMapperSupportCounts({}), null);
  assert.equal(nesMapperSupportSummary(counts), '1 implemented · 1 documented fallback · 254 unsupported (0–255)');
  assert.equal(nesMapperSupportSummary(null), 'not available');

  const system = Object.fromEntries(nesSystemRows(gfx).map(([name, value, desc]) => [name, [name, value, desc]]));
  assert.equal(system['Mapper support'][1], 'implemented');
  assert.match(system['Mapper support'][2], /implemented and registered mapper · table 0–255: 1 implemented · 1 documented fallback · 254 unsupported/);
  const missingSupport = Object.fromEntries(nesSystemRows({ mapper: { id: 10, name: 'MMC4' } }).map(([name, value, desc]) => [name, [name, value, desc]]));
  assert.equal(missingSupport['Mapper support'][1], 'not available');
  assert.match(missingSupport['Mapper support'][2], /mapperSupportInfo is not available/);

  const implemented = nesMapperLookup(gfx, '0');
  assert.equal(implemented.kind, 'implemented');
  assert.equal(implemented.label, 'implemented');
  assert.equal(implemented.name, 'NROM');
  assert.equal(implemented.reason, 'implemented and registered mapper');
  const fallback = nesMapperLookup(gfx, 247);
  assert.equal(fallback.kind, 'fallback');
  assert.equal(fallback.label, 'documented fallback');
  assert.equal(fallback.name, 'Mapper247');
  assert.match(fallback.reason, /documented fallback: no public mapper 247 definition/);
  const unsupported = nesMapperLookup(gfx, '999');
  assert.equal(unsupported.kind, 'unsupported');
  assert.equal(unsupported.id, 999);
  assert.equal(unsupported.supported, false);
  assert.match(unsupported.reason, /no implementation is registered for mapper 999; createMapper rejects this id/);
  assert.equal(nesMapperLookup(gfx, '4095').kind, 'unsupported');
  assert.match(nesMapperLookup(gfx, '4095').reason, /mapper 4095/);
  const notInteger = nesMapperLookup(gfx, 'abc');
  assert.equal(notInteger.kind, 'invalid');
  assert.match(notInteger.reason, /is not an integer mapper ID/);
  assert.equal(nesMapperLookup(gfx, '').kind, 'invalid');
  assert.equal(nesMapperLookup(gfx, '4096').kind, 'invalid');
  assert.match(nesMapperLookup(gfx, '4096').reason, /out of range/);
  assert.equal(nesMapperLookup(null, '0').kind, 'unavailable');
  assert.match(nesMapperLookup(null, '0').reason, /mapperSupportTable is not available/);

  const implementedRows = nesMapperLookupRows(gfx, '0');
  assert.deepEqual(implementedRows.map((row) => row[0]), ['Selected mapper', 'Support status', 'Reason']);
  assert.equal(implementedRows[0][1], '#0 · NROM');
  assert.match(implementedRows[0][2], /chosen mapper ID 0 · loaded ROM mapper #0 NROM/);
  assert.equal(implementedRows[1][1], 'implemented');
  assert.match(implementedRows[1][2], /implemented: an exact mapper is registered/);
  assert.match(implementedRows[1][2], /table 0–255: 1 implemented · 1 documented fallback · 254 unsupported/);
  const fallbackRows = nesMapperLookupRows(gfx, 247);
  assert.equal(fallbackRows[1][1], 'documented fallback');
  assert.match(fallbackRows[1][2], /not an exact mapper/);
  const unsupportedRows = nesMapperLookupRows(gfx, 999);
  assert.equal(unsupportedRows[0][1], '#999');
  assert.equal(unsupportedRows[1][1], 'not supported');
  assert.match(unsupportedRows[1][2], /not supported: createMapper rejects this ID with the reason below/);
  assert.match(unsupportedRows[2][1], /no implementation is registered for mapper 999/);
  assert.match(unsupportedRows[2][2], /core mapperSupportInfo\(999\)/);
  const invalidRows = nesMapperLookupRows(gfx, 'x');
  assert.equal(invalidRows[1][1], 'invalid ID');
  // Table-only snapshot (no extended lookup): 0-255 works, larger IDs are unavailable.
  const tableOnly = { mapper: { id: 0, name: 'NROM', support: table[0], supportTable: table, supportCounts: counts } };
  assert.equal(nesMapperLookup(tableOnly, 247).kind, 'fallback');
  assert.equal(nesMapperLookup(tableOnly, 300).kind, 'unavailable');
  assert.match(nesMapperLookup(tableOnly, 300).reason, /no support entry for mapper 300/);
  assert.equal(nesMapperLookupRows(null, '0')[1][1], 'not available');
});


test('round 48: nesTimingRows and nesSprite0Rows show R55 timing points, VBlank start, DMC loops and MMC3 A12 state', () => {
  const timing = {
    region: 'ntsc', frame: 12, scanline: 80, dot: 103, status: 0x60,
    vblank: { scanline: 241, dot: 1, nmiDot: 2 },
    sprite0: {
      hit: true, flag: true, frame: 11, line: 80, dot: 103,
      history: [
        { frame: 10, line: 80, dot: 103 },
        { frame: 11, line: 80, dot: 103 },
      ],
    },
    overflow: { flag: true },
    spriteEval: {
      index: 8, slots: 8, byte: 0, done: false, started: true,
      overflowPending: true, overflowRemaining: 3, oamAddr: 33,
      secondaryCount: 8, firstIndex: 0, firstIsSprite0: true,
    },
    dmc: {
      loop: true, irqEnabled: true, irqFlag: false, sampleAddress: 0xa0, currentAddress: 0xe821,
      bytesRemaining: 17, sampleLength: 32, rateIndex: 15, dmaActive: false, dmaPending: false,
    },
    dmcEdges: { rises: 3, falls: 2, last: { kind: 'rise', frame: 11, line: 49, dot: 129 } },
    mmc3: {
      irqCounter: 5, irqLatch: 7, irqReload: false, irqEnabled: true, irqPending: false,
      irqRevision: 'B', a12LowCycles: 1, lastA12: 1, m2Observed: true,
    },
  };
  const rows = Object.fromEntries(nesTimingRows(timing).map((row) => [row[0], row]));
  assert.deepEqual(Object.keys(rows), ['PPU position', 'VBlank start', 'Sprite overflow', 'Sprite eval', 'Sprite-0 timing', 'DMC loops', 'MMC3 IRQ / A12']);
  assert.equal(rows['PPU position'][1], 'frame 12 · scanline 80 · dot 103');
  assert.match(rows['PPU position'][2], /status \$60/);
  assert.equal(rows['VBlank start'][1], 'scanline 241 · dot 1 (NTSC)');
  assert.match(rows['VBlank start'][2], /scanline 241 dot 1/);
  assert.match(rows['VBlank start'][2], /not an NES VBlank point/);
  assert.match(rows['VBlank start'][2], /316 dots is the SMS\/GG line-IRQ delay model/);
  assert.equal(rows['Sprite overflow'][1], 'set');
  assert.match(rows['Sprite overflow'][2], /over the dots of line y-1/);
  assert.match(rows['Sprite overflow'][2], /dot 129/);
  assert.match(rows['Sprite eval'][1], /index 8 · slots 8 · byte 0\/4 · done no · secondary 8\/8/);
  assert.match(rows['Sprite eval'][2], /dot 129/);
  assert.match(rows['Sprite eval'][2], /first slot index 0/);
  assert.match(rows['Sprite eval'][2], /first slot is sprite 0 yes/);
  assert.equal(rows['Sprite-0 timing'][1], 'frame 11 · scanline 80 · dot 103');
  assert.match(rows['Sprite-0 timing'][2], /x=255 never hits/);
  assert.match(rows['DMC loops'][1], /^loop on · IRQ enabled · IRQ flag clear$/);
  assert.match(rows['DMC loops'][2], /\$E800/);
  assert.match(rows['DMC loops'][2], /remaining 17 B/);
  assert.match(rows['DMC loops'][2], /R56 IRQ edges: 3 rise \/ 2 fall/);
  assert.match(rows['DMC loops'][2], /last edge rise frame 11 scanline 49 dot 129/);
  assert.match(rows['MMC3 IRQ / A12'][1], /counter 5 · latch 7 · enabled · pending clear/);
  assert.match(rows['MMC3 IRQ / A12'][2], /revision B/);
  assert.match(rows['MMC3 IRQ / A12'][2], /A12 low cycles 1/);

  const noHit = Object.fromEntries(nesTimingRows({
    frame: 3, scanline: 10, dot: 20, region: 'pal',
    vblank: { scanline: 241, dot: 1 },
    sprite0: { hit: false, frame: null, line: null, dot: null, history: [] },
    overflow: { flag: false },
    dmc: { loop: false, irqEnabled: false, irqFlag: false },
  }).map((row) => [row[0], row]));
  assert.equal(noHit['VBlank start'][1], 'scanline 241 · dot 1 (PAL)');
  assert.equal(noHit['Sprite-0 timing'][1], 'no hit in this frame');
  assert.equal(noHit['Sprite overflow'][1], 'clear');
  assert.equal(noHit['DMC loops'][1], 'loop off · IRQ disabled · IRQ flag clear');
  assert.equal(noHit['MMC3 IRQ / A12'], undefined, 'no MMC3 rows for non-MMC3 mappers');
  assert.deepEqual(nesTimingRows(null), [['Timing', '—', 'No NES timing snapshot available.']]);
  const missing = Object.fromEntries(nesTimingRows({ sprite0: {}, dmc: {} }).map((row) => [row[0], row]));
  assert.equal(missing['VBlank start'][1], 'not available');
  assert.equal(missing['Sprite-0 timing'][1], 'no hit in this frame');
  assert.equal(missing['DMC loops'][1], 'loop not available · IRQ not available · IRQ flag not available');

  const hits = nesSprite0Rows(timing.sprite0);
  assert.equal(hits.length, 2);
  assert.equal(hits[0][0], 'Hit 2 (latest)');
  assert.equal(hits[0][1], 'frame 11 · scanline 80 · dot 103');
  assert.equal(hits[1][0], 'Hit 1');
  assert.equal(hits[1][1], 'frame 10 · scanline 80 · dot 103');
  assert.deepEqual(nesSprite0Rows(null), [['Sprite-0 hits', '—', 'No sprite-0 snapshot available.']]);
  assert.deepEqual(nesSprite0Rows({ history: [] }), [['Sprite-0 hits', 'none', 'No sprite-0 hit recorded since reset or rewind.']]);

  const system = Object.fromEntries(nesSystemRows({
    mask: 0x1e, sprite0Hit: true, sprite0HitLine: 42, sprite0HitDot: 77, timing: { sprite0: { frame: 7 } },
  }).map((row) => [row[0], row]));
  assert.equal(system['Sprite 0 hit'][1], 'set · frame 7 · line 42 · dot 77');
});
