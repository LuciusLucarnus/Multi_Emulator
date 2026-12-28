import test from 'node:test';
import assert from 'node:assert/strict';

import {
  renderGbTilemap,
  renderGbPatterns,
  decodeGbOam,
  gbSpriteFlags,
  decodeLcdc,
  decodeStat,
  gbPaletteColors,
  gbSerialRows,
  gbAudioRows,
  gbPcmRows,
  gbPpuTimingRows,
  gbSystemRows,
  gbCameraPixels,
  rgb555ToRgb,
  gbTileDataOffset,
  gbMapBase,
  GB_TILEMAP_WIDTH,
  GB_PATTERN_SIZE,
  GB_VIEWPORT_COLOR,
  GB_VIEWPORT_SHADOW,
} from '../src/gb-graphics.js';

const DMG_COLORS = [
  [155, 188, 15], // shade 0: 0xFF9BBC0F
  [139, 172, 15], // shade 1: 0xFF8BAC0F
  [48, 98, 48], // shade 2:  0xFF306230
  [15, 56, 15], // shade 3:  0xFF0F380F
];

function pixel(data, x, y, width) {
  const o = (y * width + x) * 4;
  return [data[o], data[o + 1], data[o + 2], data[o + 3]];
}

function dmgGfx(patch = {}) {
  return {
    kind: 'gb',
    cgb: false,
    registers: {
      lcdc: 0x91,
      stat: 0x81,
      ly: 0,
      lyc: 0,
      scx: 0,
      scy: 0,
      wx: 0,
      wy: 0,
      bgp: 0xe4,
      obp0: 0xe4,
      obp1: 0xe4,
      vbk: 0,
      bcps: 0,
      ocps: 0,
      opri: 0,
      mode: 0,
      dot: 0,
      line: 0,
    },
    vram: new Uint8Array(0x4000),
    oam: new Uint8Array(160),
    bgCram: new Uint8Array(64).fill(0xff),
    objCram: new Uint8Array(64),
    dmgColors: DMG_COLORS,
    ...patch,
  };
}

function cgbGfx(patch = {}) {
  return dmgGfx({
    cgb: true,
    registers: { ...dmgGfx().registers, lcdc: 0x91, bgp: 0xfc, obp0: 0xff, obp1: 0xff },
    bgCram: new Uint8Array(64),
    objCram: new Uint8Array(64),
    ...patch,
  });
}

function fillTile(vram, base, low, high) {
  for (let row = 0; row < 8; row++) {
    vram[base + row * 2] = low;
    vram[base + row * 2 + 1] = high;
  }
}

test('rgb555ToRgb and gbPaletteColors handle DMG BGP/OBP mapping and CGB palette RAM', () => {
  assert.deepEqual(rgb555ToRgb(0x1f, 0x00), [255, 0, 0]);
  assert.deepEqual(rgb555ToRgb(0xe0, 0x03), [0, 255, 0]);
  assert.deepEqual(rgb555ToRgb(0x00, 0x7c), [0, 0, 255]);
  assert.deepEqual(rgb555ToRgb(0xff, 0x7f), [255, 255, 255]);

  const dmg = dmgGfx();
  assert.deepEqual(gbPaletteColors(dmg, 'bg', 0), DMG_COLORS, 'BGP $E4 is identity');
  dmg.registers.bgp = 0x1b; // 00 01 10 11: index 0 -> shade 3, 1 -> 2, 2 -> 1, 3 -> 0
  assert.deepEqual(gbPaletteColors(dmg, 'bg', 0), [DMG_COLORS[3], DMG_COLORS[2], DMG_COLORS[1], DMG_COLORS[0]]);
  dmg.registers.obp0 = 0xe4;
  dmg.registers.obp1 = 0x1b;
  assert.deepEqual(gbPaletteColors(dmg, 'obj', 0), DMG_COLORS);
  assert.deepEqual(gbPaletteColors(dmg, 'obj', 1)[0], DMG_COLORS[3]);

  const cgb = cgbGfx();
  // BG palette 0: colour 0 black, colour 1 red, colour 2 green, colour 3 blue.
  cgb.bgCram.set([0x00, 0x00, 0x1f, 0x00, 0xe0, 0x03, 0x00, 0x7c], 0);
  // OBJ palette 7: colour 0 white, colour 1 yellow.
  cgb.objCram.set([0xff, 0x7f, 0xe0, 0x03], 7 * 8);
  assert.deepEqual(gbPaletteColors(cgb, 'bg', 0), [[0, 0, 0], [255, 0, 0], [0, 255, 0], [0, 0, 255]]);
  assert.deepEqual(gbPaletteColors(cgb, 'obj', 7), [[255, 255, 255], [0, 255, 0], [0, 0, 0], [0, 0, 0]]);
  assert.deepEqual(gbPaletteColors(cgb, 'bg', 1), [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]]);
});

test('renderGbTilemap draws a DMG 32x32 map with BGP colours and scroll/window overlays', () => {
  const gfx = dmgGfx();
  const { vram } = gfx;
  fillTile(vram, 1 * 16, 0xff, 0x00); // tile 1: pixel 1 all rows
  fillTile(vram, 2 * 16, 0x00, 0xff); // tile 2: pixel 2 all rows
  fillTile(vram, 3 * 16, 0xff, 0xff); // tile 3: pixel 3 all rows
  vram[0x1800 + 0] = 1; // BG map tile (0,0)
  vram[0x1800 + 1] = 2; // BG map tile (1,0)
  vram[0x1800 + 32] = 3; // BG map tile (0,1)
  vram[0x1800 + 31 * 32 + 31] = 2; // bottom-right tile

  const out = renderGbTilemap(gfx, { overlay: false });
  assert.equal(out instanceof Uint8ClampedArray, true);
  assert.equal(out.length, GB_TILEMAP_WIDTH * GB_TILEMAP_WIDTH * 4);
  // tile 0 (map cell (2,0)) is empty -> pixel 0 -> BGP shade 0.
  assert.deepEqual(pixel(out, 16, 4, 256), [...DMG_COLORS[0], 255]);
  // tile 1 pixel 1 -> shade 1; tile 2 pixel 2 -> shade 2; tile 3 pixel 3 -> shade 3.
  assert.deepEqual(pixel(out, 0, 0, 256), [...DMG_COLORS[1], 255]);
  assert.deepEqual(pixel(out, 8, 0, 256), [...DMG_COLORS[2], 255]);
  assert.deepEqual(pixel(out, 0, 8, 256), [...DMG_COLORS[3], 255]);
  assert.deepEqual(pixel(out, 255, 255, 256), [...DMG_COLORS[2], 255]);
  for (let i = 3; i < out.length; i += 4) assert.equal(out[i], 255);

  // Window map select (LCDC.6) and BG map select (LCDC.3): $9C00 vs $9800.
  const split = dmgGfx();
  split.vram[1 * 16] = 0xff; // tile 1 pixel 1
  split.vram[2 * 16 + 1] = 0xff; // tile 2 pixel 2
  split.registers.lcdc = 0x20 | 0x08 | 0x10; // window on, BG map $9C00, window map $9800, tiles $8000
  split.vram[0x1800] = 1; // window map tile (0,0) = 1
  split.vram[0x1c00] = 2; // BG map tile (0,0) = 2
  split.registers.wx = 15; // window screen x = 8 -> mapLeft 0, width 152
  split.registers.wy = 20;
  const bgMap = renderGbTilemap(split, { map: 'bg', overlay: false });
  const winMap = renderGbTilemap(split, { map: 'win', overlay: false });
  assert.deepEqual(pixel(bgMap, 0, 0, 256), [...DMG_COLORS[2], 255], 'BG map is $9C00');
  assert.deepEqual(pixel(winMap, 0, 0, 256), [...DMG_COLORS[1], 255], 'window map is $9800');
  // Window overlay: map area x 0..151, y 20..143 (cyan border, black shadow).
  const winOverlay = renderGbTilemap(split, { map: 'win', overlay: true });
  assert.deepEqual(pixel(winOverlay, 0, 20, 256), [...GB_VIEWPORT_COLOR, 255]);
  assert.deepEqual(pixel(winOverlay, 2, 50, 256), [...GB_VIEWPORT_SHADOW, 255]);
  assert.deepEqual(pixel(winOverlay, 3, 50, 256), [...DMG_COLORS[0], 255]);
  assert.deepEqual(pixel(winOverlay, 151, 50, 256), [...GB_VIEWPORT_COLOR, 255]);
  assert.deepEqual(pixel(winOverlay, 152, 50, 256), [...DMG_COLORS[0], 255], 'outside the window area is not outlined');
  assert.deepEqual(pixel(winOverlay, 50, 143, 256), [...GB_VIEWPORT_COLOR, 255]);
  assert.deepEqual(pixel(winOverlay, 50, 0, 256), [...DMG_COLORS[0], 255]);
  // Window disabled -> no overlay on the window map.
  split.registers.lcdc &= ~0x20;
  assert.deepEqual(pixel(renderGbTilemap(split, { map: 'win', overlay: true }), 0, 20, 256), [...DMG_COLORS[0], 255]);

  // BG scroll viewport wraps around the 256x256 map: SCX=200 -> columns 200..255 and 0..103.
  gfx.registers.scx = 200;
  gfx.registers.scy = 10;
  const overlay = renderGbTilemap(gfx, { overlay: true });
  // (200, 50) is empty background tile 0 -> shade 0, overwritten by the left viewport border.
  assert.deepEqual(pixel(overlay, 200, 50, 256), [...GB_VIEWPORT_COLOR, 255]);
  assert.deepEqual(pixel(overlay, 202, 50, 256), [...GB_VIEWPORT_SHADOW, 255]);
  // Seam at the map edge is continuous inside the viewport (no border at x=0/255).
  assert.notDeepEqual(pixel(overlay, 0, 50, 256), [...GB_VIEWPORT_COLOR, 255]);
  assert.notDeepEqual(pixel(overlay, 255, 50, 256), [...GB_VIEWPORT_COLOR, 255]);
  // Right viewport edge: columns end at 103.
  assert.deepEqual(pixel(overlay, 101, 50, 256), [...GB_VIEWPORT_SHADOW, 255]);
  assert.deepEqual(pixel(overlay, 102, 50, 256), [...GB_VIEWPORT_COLOR, 255]);
  assert.deepEqual(pixel(overlay, 103, 50, 256), [...GB_VIEWPORT_COLOR, 255]);
  assert.notDeepEqual(pixel(overlay, 104, 50, 256), [...GB_VIEWPORT_COLOR, 255]);
  // Vertical viewport edges: rows 10..153.
  assert.deepEqual(pixel(overlay, 50, 10, 256), [...GB_VIEWPORT_COLOR, 255]);
  assert.deepEqual(pixel(overlay, 50, 12, 256), [...GB_VIEWPORT_SHADOW, 255]);
  assert.deepEqual(pixel(overlay, 50, 154, 256), [...DMG_COLORS[0], 255]);
});

test('renderGbTilemap applies $8800 signed tile addressing and CGB attributes, bank and flips', () => {
  // $8800 signed addressing: tile 0 -> $9000 (VRAM offset $1000),
  // tile $80 (-128) -> $8800 (VRAM offset $800), tile $FF (-1) -> offset $FF0.
  const signed = dmgGfx();
  signed.registers.lcdc = 0x81; // LCD on, BG on, bit4 = 0 -> $8800 tile data
  fillTile(signed.vram, 0x1000, 0xff, 0x00); // signed tile 0 -> pixel 1
  fillTile(signed.vram, 0x800, 0xff, 0xff); // signed tile $80 (-128) -> pixel 3
  signed.vram[0x1800] = 0x00; // map tile 0
  signed.vram[0x1800 + 1] = 0x80; // map tile $80 (-128)
  const signedOut = renderGbTilemap(signed, { overlay: false });
  assert.deepEqual(pixel(signedOut, 0, 0, 256), [...DMG_COLORS[1], 255]);
  assert.deepEqual(pixel(signedOut, 8, 0, 256), [...DMG_COLORS[3], 255]);
  assert.equal(gbTileDataOffset(0x81, 0x00), 0x1000);
  assert.equal(gbTileDataOffset(0x81, 0x80), 0x800);
  assert.equal(gbTileDataOffset(0x81, 0xff), 0xff0);
  assert.equal(gbTileDataOffset(0x91, 0xff), 0xff0);
  assert.equal(gbMapBase(0x91, 'bg'), 0x1800);
  assert.equal(gbMapBase(0x91, 'win'), 0x1800);
  assert.equal(gbMapBase(0x91 | 0x08 | 0x40, 'bg'), 0x1c00);
  assert.equal(gbMapBase(0x91 | 0x08 | 0x40, 'win'), 0x1c00);

  const gfx = cgbGfx();
  // BG palette 0: colour 0 black, colour 1 red.
  gfx.bgCram.set([0x00, 0x00, 0x1f, 0x00, 0x00, 0x00, 0x00, 0x00], 0);
  // BG palette 1: colour 1 green.
  gfx.bgCram.set([0x00, 0x00, 0xe0, 0x03, 0x00, 0x00, 0x00, 0x00], 8);
  // BG palette 2: colour 0 dark, colour 1 blue, colour 2 yellow, colour 3 white.
  gfx.bgCram.set([0x10, 0x00, 0x00, 0x7c, 0xff, 0x03, 0xff, 0x7f], 16);
  fillTile(gfx.vram, 1 * 16, 0xff, 0x00); // bank 0 tile 1: pixel 1 all rows
  gfx.vram[0x1800] = 1;
  gfx.vram[0x1800 + 1] = 1;
  // Attribute map in VRAM bank 1: cell (0,0)=0 (palette 0), cell (1,0)=1 (palette 1).
  gfx.vram[0x2000 + 0x1801] = 1;
  const cgbOut = renderGbTilemap(gfx, { overlay: false });
  assert.deepEqual(pixel(cgbOut, 0, 0, 256), [255, 0, 0, 255], 'palette 0 colour 1 = red');
  assert.deepEqual(pixel(cgbOut, 8, 0, 256), [0, 255, 0, 255], 'attribute palette 1 colour 1 = green');

  // Bank 1 tile 2 with H/V flip: original pixel (row 0, col 0)=1, (row 1, col 1)=2.
  const base = 0x2000 + 2 * 16;
  gfx.vram[base + 0] = 0x80; // low row 0, col 0 -> pixel 1
  gfx.vram[base + 1 * 2 + 1] = 0x40; // high row 1, bit 6 (col 1) -> pixel 2
  gfx.vram[0x1800 + 2] = 2;
  gfx.vram[0x2000 + 0x1802] = 2 | 0x08 | 0x20 | 0x40; // palette 2, bank 1, H+V flip
  const flipped = renderGbTilemap(gfx, { overlay: false });
  // Cell at tile col 2 starts at x=16. After flips: pixel1 -> (col 7,row 7), pixel2 -> (col 6,row 6).
  assert.deepEqual(pixel(flipped, 16 + 7, 7, 256), [0, 0, 255, 255], 'flipped pixel 1 is blue');
  assert.deepEqual(pixel(flipped, 16 + 6, 6, 256), [255, 255, 0, 255], 'flipped pixel 2 is yellow');
  assert.deepEqual(pixel(flipped, 16 + 0, 0, 256), [132, 0, 0, 255], 'palette 2 colour 0 (RGB555 0x0010)');
});

test('renderGbPatterns renders $8000 and $8800 tables as 128x128 tiles with palette colours', () => {
  const gfx = dmgGfx();
  fillTile(gfx.vram, 1 * 16, 0xff, 0x00); // $8000 tile 1: pixel 1
  fillTile(gfx.vram, 2 * 16, 0xff, 0xff); // $8000 tile 2: pixel 3
  fillTile(gfx.vram, 0x1000, 0x00, 0xff); // $8800 signed tile 0 ($9000): pixel 2
  fillTile(gfx.vram, 0x800, 0xff, 0xff); // $8800 signed tile -128 ($8800): pixel 3

  const table8000 = renderGbPatterns(gfx, { table: '8000' });
  assert.equal(table8000.length, GB_PATTERN_SIZE * GB_PATTERN_SIZE * 4);
  // Tile 0 is empty -> BGP colour 0; tile 1 at (8,0); tile 2 at (16,0).
  assert.deepEqual(pixel(table8000, 0, 0, 128), [...DMG_COLORS[0], 255]);
  assert.deepEqual(pixel(table8000, 8, 0, 128), [...DMG_COLORS[1], 255]);
  assert.deepEqual(pixel(table8000, 16, 0, 128), [...DMG_COLORS[3], 255]);
  // Tile $80 is at (0, 8*8) and reads VRAM $800 -> pixel 3.
  assert.deepEqual(pixel(table8000, 0, 64, 128), [...DMG_COLORS[3], 255]);
  for (let i = 3; i < table8000.length; i += 4) assert.equal(table8000[i], 255);

  const table8800 = renderGbPatterns(gfx, { table: '8800' });
  // Tile index 0 -> $9000 -> pixel 2 -> shade 2.
  assert.deepEqual(pixel(table8800, 0, 0, 128), [...DMG_COLORS[2], 255]);
  // Tile index 1 -> $9010 (empty) -> shade 0.
  assert.deepEqual(pixel(table8800, 8, 0, 128), [...DMG_COLORS[0], 255]);
  // Tile index $80 (-128) -> $8800 -> pixel 3.
  assert.deepEqual(pixel(table8800, 0, 64, 128), [...DMG_COLORS[3], 255]);

  // CGB pattern preview uses BG palette 0 from palette RAM.
  const cgb = cgbGfx();
  cgb.bgCram.set([0x00, 0x00, 0x1f, 0x00, 0xe0, 0x03, 0x00, 0x7c], 0);
  fillTile(cgb.vram, 1 * 16, 0xff, 0x00); // pixel 1 -> red
  fillTile(cgb.vram, 2 * 16, 0x00, 0xff); // pixel 2 -> green
  const cgbPatterns = renderGbPatterns(cgb, { table: '8000' });
  assert.deepEqual(pixel(cgbPatterns, 8, 0, 128), [255, 0, 0, 255]);
  assert.deepEqual(pixel(cgbPatterns, 16, 0, 128), [0, 255, 0, 255]);
});

test('decodeGbOam, gbSpriteFlags, decodeLcdc and decodeStat decode live register bits', () => {
  const oam = new Uint8Array(160);
  oam.set([32, 24, 2, 0x30], 0); // visible: Y=32 (top 16), X=24 (left 16), tile 2
  oam.set([0, 0, 0, 0], 4); // hidden: Y=0 -> top -16, 8x16 does not reach row 0
  oam.set([16, 160, 5, 0x80], 8); // priority, X=160 -> left 152, visible; Y=16 -> top 0
  const sprites = decodeGbOam(oam, 0x94, false); // LCDC.2 = 1 -> 8x16, LCDC.4 = 1
  assert.equal(sprites.length, 40);
  assert.deepEqual(sprites[0], {
    index: 0,
    y: 32,
    x: 24,
    tile: 2,
    attr: 0x30,
    palette: 1,
    bank: 0,
    flipH: true,
    flipV: false,
    priority: false,
    size: 16,
    visible: true,
  });
  assert.equal(sprites[1].visible, false);
  assert.equal(sprites[2].priority, true);
  assert.equal(sprites[2].visible, true);
  assert.equal(sprites[39].size, 16);
  assert.equal(sprites[39].visible, false);
  assert.equal(gbSpriteFlags(sprites[0], false), 'P1 H');
  assert.equal(gbSpriteFlags(sprites[2], false), 'P0 BG');

  // CGB: palette bits 0-2, bank bit 3, flip bits 5/6, priority bit 7.
  const cgbOam = new Uint8Array(160);
  cgbOam.set([32, 24, 9, 0x80 | 0x40 | 0x20 | 0x08 | 0x05], 0);
  const cgbSprites = decodeGbOam(cgbOam, 0x93, true);
  assert.equal(cgbSprites[0].palette, 5);
  assert.equal(cgbSprites[0].bank, 1);
  assert.equal(cgbSprites[0].flipH, true);
  assert.equal(cgbSprites[0].flipV, true);
  assert.equal(cgbSprites[0].priority, true);
  assert.equal(cgbSprites[0].size, 8);
  assert.equal(gbSpriteFlags(cgbSprites[0], true), 'P5 B1 H V BG');

  const lcdc = decodeLcdc(0x93); // LCD on, BG on, OBJ on, WIN off, tiles $8000, BG $9800
  assert.deepEqual(lcdc, {
    lcdOn: true,
    windowMap: 0x9800,
    windowEnable: false,
    tileData: 0x8000,
    bgMap: 0x9800,
    spriteHeight: 8,
    spritesOn: true,
    bgOn: true,
  });
  const lcdc2 = decodeLcdc(0xee); // 1110 1110: WIN on/map $9C00, tiles $8800, BG $9C00, OBJ 8x16, BG off
  assert.deepEqual(lcdc2, {
    lcdOn: true,
    windowMap: 0x9c00,
    windowEnable: true,
    tileData: 0x8800,
    bgMap: 0x9c00,
    spriteHeight: 16,
    spritesOn: true,
    bgOn: false,
  });

  assert.deepEqual(decodeStat(0x83), {
    mode: 3,
    lycEqual: false,
    hblankIrq: false,
    vblankIrq: false,
    oamIrq: false,
    lycIrq: false,
  });
  assert.deepEqual(decodeStat(0x9f), {
    mode: 3,
    lycEqual: true,
    hblankIrq: true,
    vblankIrq: true,
    oamIrq: false,
    lycIrq: false,
  });
  assert.deepEqual(decodeStat(0xec), {
    mode: 0,
    lycEqual: true,
    hblankIrq: true,
    vblankIrq: false,
    oamIrq: true,
    lycIrq: true,
  });
});

// ------------------------------------------------------------------ serial / audio rows

test('gbSerialRows formats SB, SC, running transfer and link state', () => {
  const active = gbSerialRows({
    sb: 0xa1,
    sc: 0xfe,
    scStored: 0x80,
    bitsLeft: 8,
    shiftOut: 0,
    timer: 0,
    transferring: true,
    internalClock: false,
    externalClock: true,
    linked: true,
  });
  assert.deepEqual(active.map((r) => r[0]), ['SB', 'SC', 'Transfer', 'Link']);
  assert.equal(active[0][1], '$A1');
  assert.equal(active[1][1], '$FE');
  assert.match(active[1][2], /bit 7 set/);
  assert.match(active[1][2], /external clock selected/);
  assert.equal(active[2][1], 'running');
  assert.match(active[2][2], /8 bits left/);
  assert.match(active[2][2], /shift out \$00/);
  assert.equal(active[3][1], 'linked');
  assert.match(active[3][2], /partner core coupled/);

  const idle = gbSerialRows({
    sb: 0x31,
    sc: 0x7e,
    scStored: 0,
    bitsLeft: 0,
    shiftOut: 0,
    timer: 0,
    transferring: false,
    internalClock: false,
    externalClock: false,
    linked: false,
  });
  assert.equal(idle[0][1], '$31');
  assert.equal(idle[1][1], '$7E');
  assert.match(idle[1][2], /bit 7 clear/);
  assert.match(idle[1][2], /normal 8192 Hz clock/);
  assert.equal(idle[2][1], 'idle');
  assert.equal(idle[3][1], 'not linked');
  assert.match(active[1][2], /normal 8192 Hz clock/);
  const fast = gbSerialRows({ sb: 1, sc: 0xfd, scStored: 0x82, bitsLeft: 4, shiftOut: 0, timer: 12, transferring: true, internalClock: true, externalClock: false, linked: false });
  assert.match(fast[1][2], /internal clock selected · CGB fast clock/);
  assert.match(fast[2][2], /4 bits left/);
  assert.deepEqual(gbSerialRows(null), [['Serial', '—', 'no serial state']]);
});

test('gbAudioRows formats NR52, active channels, NR50 and NR51', () => {
  const rows = gbAudioRows({ powered: true, nr52: 0xf2, nr50: 0x77, nr51: 0xff, channels: [false, true, false, false] });
  assert.deepEqual(rows.map((r) => r[0]), ['NR52', 'Channels', 'NR50', 'NR51']);
  assert.equal(rows[0][1], '$F2');
  assert.match(rows[0][2], /APU on/);
  assert.match(rows[0][2], /CH2 on/);
  assert.match(rows[0][2], /CH1 off/);
  assert.equal(rows[1][1], 'CH2');
  assert.match(rows[1][2], /CH2 active/);
  assert.equal(rows[2][1], '$77');
  assert.match(rows[2][2], /left 7 · right 7/);
  assert.equal(rows[3][1], '$FF');
  assert.match(rows[3][2], /CH1 L\+R · CH2 L\+R · CH3 L\+R · CH4 L\+R/);

  const wave = gbAudioRows({ powered: true, nr52: 0xf4, nr50: 0x77, nr51: 0x44, channels: [false, false, true, false] });
  assert.equal(wave[1][1], 'CH3');
  assert.match(wave[3][2], /CH1 off · CH2 off · CH3 L\+R · CH4 off/);

  const off = gbAudioRows({ powered: false, nr52: 0x70, nr50: 0, nr51: 0, channels: [false, false, false, false] });
  assert.equal(off[0][1], '$70');
  assert.match(off[0][2], /APU off/);
  assert.equal(off[1][1], '—');
  assert.match(off[1][2], /no channel active/);
  assert.deepEqual(gbAudioRows(null), [['Audio', '—', 'no APU state']]);
});

// ------------------------------------------------------------------ round 7: PPU pipeline / system rows

test('gbPpuTimingRows formats FIFO counts, fetcher step, mode 3 timing and LCD quirks', () => {
  const rows = gbPpuTimingRows({
    ppuTiming: {
      bgFifoCount: 16,
      objFifoCount: 2,
      bgFifoHead: 3,
      bgDiscard: 1,
      bgFetcherStep: 2,
      bgFetcherTimer: 1,
      fetchTile: 0x2a,
      fetchAttr: 0x08,
      fetchBank: 1,
      fetchOffset: 24,
      winFetchOffset: 8,
      pixelX: 40,
      firstPixelDot: 92,
      stallDots: 6,
      mode3Length: 180,
      windowStarted: true,
      windowLineCounted: false,
      spriteFetchCount: 3,
      lastSpriteFetchOam: 7,
      lineSpriteCount: 4,
      spritePendingValid: 1,
      lcdFirstFrame: false,
      lcdOffGlitch: false,
      lcdOffHeld: false,
      dmgGlitchFrame: false,
      dmgOffMidframe: false,
      lcdOffDots: 0,
    },
  });
  assert.deepEqual(rows.map((r) => r[0]), ['PPU FIFO', 'Fetcher', 'Mode 3', 'Quirks']);
  assert.equal(rows[0][1], '16 / 2');
  assert.match(rows[0][2], /BG FIFO 16\/16 \(head 3, discard 1\)/);
  assert.match(rows[0][2], /OBJ FIFO 2\/16/);
  assert.match(rows[0][2], /1 sprite\(s\) pending/);
  assert.equal(rows[1][1], 'step 2');
  assert.match(rows[1][2], /step 2 \(high\) · timer 1 dots · tile \$2A · attr \$08 · bank 1/);
  assert.match(rows[1][2], /window started \(pixel 8\)/);
  assert.equal(rows[2][1], '180 dots');
  assert.match(rows[2][2], /pixel x 40 · first dot 92 · stall 6 dots/);
  assert.match(rows[2][2], /4 sprite\(s\) this line · 3 fetched \(last OAM #7\)/);
  assert.equal(rows[3][1], 'none');
  assert.deepEqual(gbPpuTimingRows(null), [['PPU pipeline', '—', 'no PPU pipeline state']]);
});

test('gbSystemRows shows ROM info mapper/rumble, KEY1, boot ROM FF50 and DMA registers', () => {
  const active = gbSystemRows({
    cgb: true,
    colorCorrection: true,
    rom: {
      mapper: { id: 'mbc5', name: 'MBC5' },
      cartType: 0x1e,
      cgbFlag: 0x80,
      battery: true,
      rtc: false,
      rumble: true,
      romBanks: 512,
      ramSize: 128 * 1024,
      rumbleActive: true,
    },
    key1: { value: 0xfe, currentSpeed: true, prepare: false, cgb: true },
    boot: { mapped: true, cgbActive: false, ff50: 0x00 },
    dma: {
      oamSource: 0xc0,
      oamIndex: 16,
      oamRemaining: 144,
      oamDelay: 0,
      oamActive: true,
      hdmaSource: 0xc020,
      hdmaDest: 0x1920,
      hdmaBlocks: 3,
      hdmaActive: true,
      hdmaGdma: true,
      hdmaBusy: true,
      hdmaStartDelay: 0,
      hdmaBlockPos: 5,
      hdmaPause: 0,
      hdmaDotAccum: 3,
      hdma1: 0xc0,
      hdma2: 0x20,
      hdma3: 0x19,
      hdma4: 0x20,
      hdma5: 0x03,
    },
  });
  assert.deepEqual(active.map((r) => r[0]), ['Mapper', 'Save state', 'Speed', 'Color correction', 'Rumble', 'KEY1', 'Boot ROM', 'OAM DMA', 'HDMA1-2', 'HDMA3-4', 'HDMA5', 'GDMA']);
  assert.equal(active[0][1], 'MBC5');
  assert.match(active[0][2], /id mbc5 · cart \$1E · CGB flag \$80 · 512 ROM banks · 128 KiB RAM · battery/);
  assert.doesNotMatch(active[0][2], /RTC/);
  assert.equal(active[1][1], 'v5 · PGB1');
  assert.match(active[1][2], /format pgb5 · core blob version 5 · JSON envelope v5 · legacy v1–v4 blobs are converted on load/);
  assert.equal(active[2][1], 'Double Speed');
  assert.match(active[2][2], /CGB double-speed mode active \(CGB 2×\) · KEY1\.7 = 1/);
  assert.equal(active[3][1], 'on');
  assert.match(active[3][2], /GBC LCD color correction .* host option, standard off, not part of save states/);
  assert.equal(active[4][1], 'on');
  assert.match(active[4][2], /Rumble output · MBC5 \(RAM-bank bit 3\) · header rumble bit set · motor on/);
  assert.equal(active[5][1], '$FE');
  assert.match(active[5][2], /double speed \(KEY1\.7 = 1\) · prepare clear/);
  assert.equal(active[6][1], 'mapped');
  assert.match(active[6][2], /FF50 \$00 · DMG boot ROM visible/);
  assert.equal(active[7][1], 'running');
  assert.match(active[7][2], /FF46 source \$C000 · index 16\/160 · 144 bytes left/);
  assert.equal(active[8][1], '$C0 $20');
  assert.match(active[8][2], /source \$C020/);
  assert.equal(active[9][1], '$19 $20');
  assert.match(active[9][2], /dest \$1920/);
  assert.equal(active[10][1], '$03');
  assert.match(active[10][2], /GDMA active · 4 block\(s\) left/);
  assert.equal(active[11][1], 'active');
  assert.match(active[11][2], /block byte 5\/16/);

  const idle = gbSystemRows({
    cgb: false,
    rom: {
      mapper: { id: 'rom-only', name: 'ROM-only' },
      cartType: 0,
      cgbFlag: 0,
      battery: false,
      rtc: false,
      rumble: false,
      romBanks: 2,
      ramSize: 0,
      rumbleActive: false,
    },
    key1: { value: 0xff, currentSpeed: false, prepare: false, cgb: false },
    boot: { mapped: false, cgbActive: false, ff50: 0x01 },
    dma: {
      oamSource: 0,
      oamIndex: 0,
      oamRemaining: 0,
      oamDelay: 0,
      oamActive: false,
      hdmaSource: 0,
      hdmaDest: 0,
      hdmaBlocks: 0x7f,
      hdmaActive: false,
      hdmaGdma: false,
      hdmaBusy: false,
      hdmaStartDelay: 0,
      hdmaBlockPos: 0,
      hdmaPause: 0,
      hdmaDotAccum: 0,
      hdma1: 0,
      hdma2: 0,
      hdma3: 0,
      hdma4: 0,
      hdma5: 0xff,
    },
  });
  assert.equal(idle[1][1], 'v5 · PGB1');
  assert.equal(idle[2][1], 'Normal Speed');
  assert.match(idle[2][2], /DMG has no double-speed mode/);
  assert.equal(idle[3][1], 'off');
  assert.equal(idle[4][1], 'n/a');
  assert.match(idle[4][2], /Rumble output · header rumble bit clear · cartridge has no rumble motor/);
  assert.equal(idle[5][1], '$FF');
  assert.match(idle[5][2], /DMG: KEY1 reads \$FF/);
  assert.equal(idle[6][1], 'unmapped');
  assert.match(idle[6][2], /FF50 \$01 · boot ROM unmapped/);
  assert.equal(idle[7][1], 'idle');
  assert.equal(idle[10][1], '$FF');
  assert.match(idle[10][2], /inactive · bit 7 = 1 \(ready\)/);
  assert.equal(idle[11][1], 'idle');
  assert.deepEqual(gbSystemRows(null), [['System', '—', 'no state']]);
});

test('gbSystemRows shows round-8/9 fields: MBC1M, rumble output, SGB, IR, MBC7 and Camera', () => {
  const rows = gbSystemRows({
    rom: {
      mapper: { id: 'mbc1m', name: 'MBC1M' },
      cartType: 0x01,
      cgbFlag: 0x00,
      battery: false,
      rtc: false,
      rumble: false,
      romBanks: 64,
      ramSize: 8192,
      mbc1Multicart: true,
      rumbleActive: false,
    },
    key1: { value: 0xff, currentSpeed: false, prepare: false, cgb: false },
    sgb: {
      hardware: true,
      active: true,
      maskMode: 1,
      commandCount: 9,
      lastCommand: 0x17,
      sound: 0x44332211,
      palettes: [
        [0, 0x7c00, 0x7fff, 0x03e0],
        [0x001f, 0x03ff, 0x7fe0, 0],
        [0, 0x7fff, 0, 0],
        [0, 0x7fe0, 0, 0x03ff],
      ],
      attributes: (() => {
        const a = new Uint8Array(20 * 18);
        a[0] = 0;
        a[1] = 1;
        a[2] = 2;
        a[3] = 3;
        return a;
      })(),
    },
    ir: {
      ledOn: true,
      receivingLight: true,
      huc1: { mode: false, led: false, light: false },
      huc3: { mode: false, led: false, light: false },
    },
  });
  const byName = Object.fromEntries(rows.map((r) => [r[0], r]));
  assert.equal(rows[0][0], 'Mapper');
  assert.equal(rows[0][1], 'MBC1M');
  assert.match(rows[0][2], /id mbc1m · cart \$01 · CGB flag \$00 · 64 ROM banks · 8 KiB RAM · multicart \(MBC1M layout\)/);
  assert.equal(byName.SGB[1], 'active');
  assert.match(byName.SGB[2], /hardware on · 9 commands · last \$17 · sound \$44332211/);
  assert.equal(byName['SGB PAL'][1], '4 × 4 colours');
  assert.match(byName['SGB PAL'][2], /PAL set \(BGR555\) · P0 0000 7C00 7FFF 03E0 · P1 001F 03FF 7FE0 0000/);
  assert.equal(byName['SGB ATTR'][1], '20×18 · P0 357 P1 1 P2 1 P3 1');
  assert.match(byName['SGB ATTR'][2], /row 0: 01230000000000000000/);
  assert.equal(byName['SGB MASK_EN'][1], '1 · freeze');
  assert.equal(byName['IR port (FF56)'][1], 'sender on · receiver light');
  assert.match(byName['IR port (FF56)'][2], /sender = RP bit 0 \(LED\), receiver = latched incoming light/);
  assert.equal(byName['HuC1 IR'], undefined);
  assert.equal(byName['Camera'], undefined);
  assert.equal(byName['MBC7 sensor'], undefined);

  // MBC7 sensor/EEPROM + HuC1/HuC3 IR + Camera rows in one system snapshot.
  const eeprom = new Uint8Array(256);
  eeprom[10] = 0xfe;
  eeprom[11] = 0xca;
  const image = new Uint8Array(128 * 112);
  image[0] = 1;
  image[1] = 2;
  image[2] = 3;
  const regs = new Uint8Array(0x36);
  regs[0] = 0x03;
  regs[1] = 0x80;
  const full = gbSystemRows({
    rom: {
      mapper: { id: 'mbc7', name: 'MBC7' },
      cartType: 0x22,
      cgbFlag: 0x00,
      battery: true,
      rtc: false,
      rumble: true,
      romBanks: 16,
      ramSize: 0,
      mbc1Multicart: false,
      rumbleActive: true,
    },
    key1: { value: 0xff, currentSpeed: false, prepare: false, cgb: false },
    rumble: { active: true, mbc5: false, mbc7: true, header: true },
    ir: {
      ledOn: false,
      receivingLight: false,
      huc1: { mode: false, led: true, light: true },
      huc3: { mode: true, led: true, light: true },
    },
    mbc7: {
      present: true,
      latched: true,
      rumble: true,
      eepromEwen: true,
      eepromSize: 256,
      eeprom,
      accelX: 0x1234,
      accelY: 0xabcd,
    },
    camera: {
      present: true,
      regsSelected: false,
      busy: false,
      frameIndex: 3,
      remaining: 0,
      total: 32446,
      rejections: 2,
      lastRejected: 0x40,
      registers: regs,
      latched: regs,
      image,
      imageWidth: 128,
      imageHeight: 112,
    },
  });
  const fullByName = Object.fromEntries(full.map((r) => [r[0], r]));
  assert.equal(fullByName.Rumble[1], 'on');
  assert.match(fullByName.Rumble[2], /MBC7 \(0x4000 bit 3\) · header rumble bit set · motor on/);
  assert.equal(fullByName['HuC1 IR'][1], 'mode RAM · LED on · light yes');
  assert.equal(fullByName['HuC3 IR'][1], 'mode IR · LED on · light yes');
  assert.equal(fullByName['MBC7 sensor'][1], 'X $1234 · Y $ABCD');
  assert.match(fullByName['MBC7 sensor'][2], /neutral \$81D0\) · latched · latch on register 1 = \$AA, clear on \$55/);
  assert.equal(fullByName['MBC7 EEPROM'][1], '256 bytes · EWEN on');
  assert.match(fullByName['MBC7 EEPROM'][2], /93C56 128×16 bit \(256-byte view\) · 1 non-zero word: w5=\$CAFE/);
  assert.equal(fullByName.Camera[1], 'capture idle · 0/32446');
  assert.match(fullByName.Camera[2], /regs deselected \(SRAM\) · frame #3 · rejections 2 \(last \$40\)/);
  assert.equal(fullByName['Camera frame'][1], '#3');
  assert.match(fullByName['Camera frame'][2], /per-frame noise seed counter · next capture uses frame #3/);
  assert.equal(fullByName['Camera regs'][1], 'reg0 $03 · exp $0000');
  assert.match(fullByName['Camera regs'][2], /reg1 \$80 \(invert on\)/);
  assert.equal(fullByName['Camera mock image'][1], '128×112 · 4 levels');
  assert.match(fullByName['Camera mock image'][2], /histogram 0:14333 1:1 2:1 3:1/);

  // Level -> greyscale RGBA (0 lightest .. 3 darkest), remaining pixels level 0.
  const px = gbCameraPixels(image);
  assert.equal(px.length, 128 * 112 * 4);
  assert.deepEqual([...px.slice(0, 16)], [170, 170, 170, 255, 85, 85, 85, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
  assert.equal(px[4 * 14000], 255);
  assert.equal(px[4 * 14000 + 3], 255);
  assert.deepEqual([...gbCameraPixels(null).slice(0, 4)], [0, 0, 0, 0]);
});

test('gbSystemRows names MBC6, shows flash flags from word 10 bits 12-14 and the v5 save-state format', () => {
  const make = (mbc6) => Object.fromEntries(gbSystemRows({
    version: 5,
    format: 'pgb5',
    rom: {
      mapper: { id: 'mbc6', name: 'MBC6' },
      cartType: 0x20,
      cgbFlag: 0x00,
      battery: true,
      rtc: false,
      rumble: false,
      romBanks: 64,
      ramSize: 32768,
      rumbleActive: false,
    },
    mbc6,
  }).map((r) => [r[0], r]));
  const rows = make({ present: true, flashEnabled: true, flashWriteEnabled: true, sector0Protected: false, busy: true, remaining: 1234, timeout: true, mode: 2, pendingOp: 2, togglePhase: 1 });
  assert.equal(rows.Mapper[1], 'MBC6');
  assert.match(rows.Mapper[2], /id mbc6 · cart \$20 · CGB flag \$00 · 64 ROM banks · 32 KiB RAM/);
  assert.equal(rows['Save state'][1], 'v5 · PGB1');
  assert.match(rows['Save state'][2], /format pgb5 · core blob version 5 · JSON envelope v5/);
  assert.equal(rows['Speed'][1], 'Normal Speed');
  assert.equal(rows['Color correction'][1], 'off');
  assert.equal(rows['MBC6 flash'][1], 'flash on · write on · sector 0 unprotected');
  assert.match(rows['MBC6 flash'][2], /debug word \[10\] bits 12–14/);
  assert.equal(rows['MBC6 flash op'][1], 'busy · 1234 M-cycles left · timeout set');
  assert.match(rows['MBC6 flash op'][2], /mode status · pending op 2 \(0 none, 1 page, 2 sector, 3 chip, 4 hidden page, 5 hidden erase\) · DQ6\/DQ2 toggle phase 1/);
  const protectedRows = make({ present: true, flashEnabled: false, flashWriteEnabled: false, sector0Protected: true });
  assert.equal(protectedRows['MBC6 flash'][1], 'flash off · write off · sector 0 protected');
  const absent = make({ present: false, flashEnabled: false, flashWriteEnabled: false, sector0Protected: false });
  assert.equal(absent['MBC6 flash'], undefined);
});

test('gbSystemRows shows MBC3 RTC live/latched state and omits the row without an RTC', () => {
  const make = (rtc) => Object.fromEntries(gbSystemRows({
    rom: { mapper: { id: 'mbc3', name: 'MBC3' }, cartType: 0x10, battery: true, rtc: true, romBanks: 2, ramSize: 8192 },
    rtc,
  }).map((r) => [r[0], r]));
  const rows = make({
    present: true,
    registers: [5, 6, 7, 0x34, 0xc1],
    liveSeconds: 90061,
    halted: true,
    carry: true,
  });
  assert.equal(rows['MBC3 RTC'][1], 'live 90061s · day 308 · halted · carry');
  assert.match(rows['MBC3 RTC'][2], /latched S\/M\/H\/DL\/DH \$05 \$06 \$07 \$34 \$C1 · halt on · carry on/);
  const absent = make({ present: false, registers: [], liveSeconds: 0, halted: false, carry: false });
  assert.equal(absent['MBC3 RTC'], undefined);
});

test('gbSystemRows always reports SGB status: off row without SGB hardware, full rows with hardware', () => {
  const off = gbSystemRows({
    rom: { mapper: { id: 'rom-only', name: 'ROM-only' }, romBanks: 2, ramSize: 0 },
    sgb: { hardware: false, active: false, maskMode: 0, commandCount: 0, lastCommand: 0, sound: 0, palettes: [], attributes: [] },
  });
  assert.deepEqual(off.find((r) => r[0] === 'SGB'), [
    'SGB',
    'off',
    'hardware off · no SGB commands (adapter option sgb: true, DMG-based, requires a DMG boot ROM handshake)',
  ]);
  assert.equal(off.find((r) => r[0] === 'SGB PAL'), undefined);
  assert.equal(off.find((r) => r[0] === 'SGB ATTR'), undefined);
  assert.equal(off.find((r) => r[0] === 'SGB MASK_EN'), undefined);
  const noSgb = gbSystemRows({ rom: { mapper: { id: 'rom-only', name: 'ROM-only' }, romBanks: 2, ramSize: 0 } });
  assert.equal(noSgb.find((r) => r[0] === 'SGB'), undefined);
});

test('gbPcmRows and gbAudioRows report CGB PCM12/PCM34 taps, DMG $FF and the drained output level', () => {
  const cgbRows = gbPcmRows({ pcm12: 0xf0, pcm34: 0x5a }, true, { lastPeak: 0.5, lastRms: 0.25, pendingFrames: 3 });
  assert.deepEqual(cgbRows.map((r) => r[0]), ['PCM12', 'PCM34', 'Audio output']);
  assert.equal(cgbRows[0][1], '$F0');
  assert.match(cgbRows[0][2], /CH2 \$0F \/ CH1 \$00/);
  assert.equal(cgbRows[1][1], '$5A');
  assert.match(cgbRows[1][2], /CH4 \$05 \/ CH3 \$0A/);
  assert.equal(cgbRows[2][1], 'Peak 50% · RMS 25%');
  assert.match(cgbRows[2][2], /audible signal/);
  assert.match(cgbRows[2][2], /3 sample frame\(s\) queued/);

  const dmgRows = gbPcmRows(null, false, null);
  assert.equal(dmgRows.length, 1);
  assert.equal(dmgRows[0][0], 'PCM12/34');
  assert.equal(dmgRows[0][1], '$FF');
  assert.match(dmgRows[0][2], /DMG/);
  const silent = gbPcmRows({}, true, { lastPeak: 0, lastRms: 0, pendingFrames: 0 });
  assert.match(silent[2][2], /silent/);
  assert.match(silent[1][1], /\$FF/, 'missing taps fall back to $FF');

  const audio = {
    powered: true,
    nr52: 0x80,
    nr50: 0x77,
    nr51: 0xff,
    channels: [true, false, true, false],
  };
  const plain = gbAudioRows(audio);
  assert.deepEqual(plain.map((r) => r[0]), ['NR52', 'Channels', 'NR50', 'NR51'], 'legacy call shape stays unchanged');
  const extended = gbAudioRows(audio, { cgb: true, pcm: { pcm12: 0xf0, pcm34: 0x00 }, audioOutput: { lastPeak: 0.75, lastRms: 0.5, pendingFrames: 1 } });
  assert.deepEqual(extended.map((r) => r[0]), ['NR52', 'Channels', 'NR50', 'NR51', 'PCM12', 'PCM34', 'Audio output']);
  assert.equal(extended[6][1], 'Peak 75% · RMS 50%');
  const dmgExtended = gbAudioRows(audio, { cgb: false, pcm: null, audioOutput: { lastPeak: 0, lastRms: 0, pendingFrames: 0 } });
  assert.equal(dmgExtended.find((r) => r[0] === 'PCM12/34')[1], '$FF');
  assert.ok(dmgExtended.some((r) => r[0] === 'Audio output'));
});
