import test from 'node:test';
import assert from 'node:assert/strict';
import { NES_PALETTE_RGB } from '../../systems/nes/Ppu.js';
import {
  createPpuFixture,
  paletteRgb,
  pixelAt,
  writeChrTile,
  writeVramViaPpu,
} from '../helpers/fixtures.js';

const BLACK = 0x0f;
const WHITE = 0x30;
const RED = 0x16;
const BLUE = 0x12;

function rgb(index) {
  return paletteRgb(NES_PALETTE_RGB, index);
}

function writePalette(ppu, bytes) {
  writeVramViaPpu(ppu, 0x3f00, bytes);
  ppu.writeReg(6, 0x00);
  ppu.writeReg(6, 0x00);
}

function fillNametable(ppu, base, tile) {
  for (let i = 0; i < 960; i++) ppu.ppuBusWrite(base + i, tile);
  for (let i = 0; i < 64; i++) ppu.ppuBusWrite(base + 0x3c0 + i, 0);
}

function warmUp(ppu) {
  ppu.stepDots(341 * 262);
  assert.equal(ppu.frame, 1);
  assert.equal(ppu.scanline, 0);
  assert.equal(ppu.dot, 0);
}

test('coarse Y wraps after 29 rows, toggles the vertical nametable and keeps fine Y separate', () => {
  const { ppu } = createPpuFixture();

  // coarseY = 29 is the last tile row. It wraps to 0 and toggles bit 11 while
  // preserving fine Y, fine X, coarse X and the horizontal nametable bit.
  ppu.v = (6 << 12) | (1 << 10) | (29 << 5) | 31;
  ppu.x = 5;
  ppu.incrementCoarseY();
  assert.equal((ppu.v >> 5) & 0x1f, 0, 'coarse Y wraps 29 -> 0');
  assert.equal((ppu.v >> 11) & 1, 1, 'vertical nametable toggled');
  assert.equal((ppu.v >> 12) & 7, 6, 'fine Y untouched');
  assert.equal((ppu.v >> 10) & 1, 1, 'horizontal nametable untouched');
  assert.equal(ppu.v & 0x1f, 31, 'coarse X untouched');
  assert.equal(ppu.x, 5, 'fine X register untouched');

  // Rows 30/31 are the attribute table; direct increment maps 30 -> 31 and
  // 31 -> 0 without toggling the nametable.
  ppu.v = (2 << 12) | (1 << 11) | (30 << 5) | 7;
  ppu.incrementCoarseY();
  assert.equal((ppu.v >> 5) & 0x1f, 31);
  assert.equal((ppu.v >> 11) & 1, 1);
  assert.equal((ppu.v >> 12) & 7, 2);
  ppu.incrementCoarseY();
  assert.equal((ppu.v >> 5) & 0x1f, 0, '31 -> 0 wraps');
  assert.equal((ppu.v >> 11) & 1, 1, '31 -> 0 does not toggle the nametable');
  assert.equal((ppu.v >> 12) & 7, 2);
  assert.equal(ppu.v & 0x1f, 7);

  // Fine Y increments on its own; only its overflow after row 7 increments
  // coarse Y.
  ppu.v = (6 << 12) | (1 << 10) | (29 << 5) | 31;
  ppu.incrementFineY();
  assert.equal((ppu.v >> 12) & 7, 7, 'fine Y 6 -> 7');
  assert.equal((ppu.v >> 5) & 0x1f, 29, 'coarse Y stays 29');
  assert.equal((ppu.v >> 11) & 1, 0, 'nametable not switched yet');
  ppu.incrementFineY();
  assert.equal((ppu.v >> 12) & 7, 0, 'fine Y wraps 7 -> 0');
  assert.equal((ppu.v >> 5) & 0x1f, 0, 'coarse Y wraps 29 -> 0');
  assert.equal((ppu.v >> 11) & 1, 1, 'nametable switched on fine Y overflow');
  assert.equal((ppu.v >> 10) & 1, 1);
  assert.equal(ppu.v & 0x1f, 31);

  // Out-of-bounds coarse Y 31: fine Y overflow wraps to row 0 without toggle.
  ppu.v = (7 << 12) | (1 << 11) | (31 << 5);
  ppu.incrementFineY();
  assert.equal(ppu.v, 1 << 11);
});

test('coarse X wraps after 32 columns (256 pixels) and keeps fine Y and the nametable', () => {
  const { ppu } = createPpuFixture();
  ppu.v = (5 << 12) | (1 << 11) | (17 << 5) | 31;
  ppu.incrementCoarseX();
  assert.equal(ppu.v & 0x1f, 0, 'coarse X wraps 31 -> 0');
  assert.equal((ppu.v >> 10) & 1, 1, 'horizontal nametable toggled');
  assert.equal((ppu.v >> 11) & 1, 1, 'vertical nametable untouched');
  assert.equal((ppu.v >> 5) & 0x1f, 17, 'coarse Y untouched');
  assert.equal((ppu.v >> 12) & 7, 5, 'fine Y untouched');

  ppu.v = (0 << 12) | (30 << 5) | 31;
  ppu.incrementCoarseX();
  assert.equal(ppu.v & 0x1f, 0);
  ppu.v = 30;
  ppu.incrementCoarseX();
  assert.equal(ppu.v & 0x1f, 31, '30 -> 31 stays in the same nametable');
});

test('dot pipeline: vertical scroll crosses the 240-line boundary into NT2 row 0, not attribute rows', () => {
  const { ppu, chr } = createPpuFixture({ mirroring: 'horizontal' });
  writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0xff)); // solid colour 3 (blue)
  writeChrTile(chr, 2, new Array(8).fill(0xff), new Array(8).fill(0x00)); // solid colour 1 (white)
  writeChrTile(chr, 3, new Array(8).fill(0x00), new Array(8).fill(0xff)); // solid colour 2 (red)
  // Tile 4: only row 7 is colour 3 (blue); it marks the fine-Y row.
  writeChrTile(chr, 4, [0, 0, 0, 0, 0, 0, 0, 0xff], [0, 0, 0, 0, 0, 0, 0, 0xff]);
  const palette = [];
  for (let i = 0; i < 8; i++) palette.push(BLACK, WHITE, RED, BLUE);
  writePalette(ppu, palette);

  // NT0: row 29 is tile 4, everything else blank. Attribute bytes are $03
  // (tile 3 = red) so a fetch into rows 30/31 would show red attribute rows.
  fillNametable(ppu, 0x2000, 0);
  for (let col = 0; col < 32; col++) ppu.ppuBusWrite(0x2000 + 29 * 32 + col, 4);
  for (let i = 0; i < 64; i++) ppu.ppuBusWrite(0x23c0 + i, 0x03);
  // NT2: row 0 is tile 2 (white), the rest blank, attributes also $03.
  fillNametable(ppu, 0x2800, 0);
  for (let col = 0; col < 32; col++) ppu.ppuBusWrite(0x2800 + col, 2);
  for (let i = 0; i < 64; i++) ppu.ppuBusWrite(0x2bc0 + i, 0x03);

  ppu.writeReg(0, 0x00);
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 239); // fine Y = 7, coarse Y = 29
  ppu.writeReg(1, 0x0a); // background on, show left 8 pixels
  warmUp(ppu);

  assert.equal((ppu.v >> 12) & 7, 7);
  assert.equal((ppu.v >> 5) & 0x1f, 29);
  assert.equal((ppu.v >> 11) & 1, 0);

  ppu.stepDots(257); // render scanline 0; dot 256 increments Y
  assert.deepEqual(pixelAt(ppu.framebuffer, 8, 0), rgb(BLUE), 'scanline 0 is row 7 of NT0 row 29');
  assert.equal((ppu.v >> 12) & 7, 0, 'fine Y wrapped to 0');
  assert.equal((ppu.v >> 5) & 0x1f, 0, 'coarse Y wrapped after row 29');
  assert.equal((ppu.v >> 11) & 1, 1, 'vertical nametable switched to NT2');

  ppu.stepDots(341); // render scanline 1
  assert.deepEqual(
    pixelAt(ppu.framebuffer, 8, 1),
    rgb(WHITE),
    'scanline 1 is row 0 of NT2 (not an attribute row)',
  );
  assert.notDeepEqual(pixelAt(ppu.framebuffer, 8, 1), rgb(RED), 'no attribute byte rendered as tile');

  ppu.stepDots(8 * 341); // lines 1..8 are NT2 row 0; line 9 starts blank row 1
  for (let y = 1; y <= 8; y++) {
    assert.deepEqual(pixelAt(ppu.framebuffer, 8, y), rgb(WHITE), `NT2 row 0 line ${y}`);
  }
  assert.deepEqual(pixelAt(ppu.framebuffer, 8, 9), rgb(BLACK), 'NT2 row 1 is blank');
});

test('dot pipeline: coarse X crosses column 31 into NT1 with fine X preserved', () => {
  const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
  writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0xff)); // solid colour 3 (blue)
  writeChrTile(chr, 2, new Array(8).fill(0xff), new Array(8).fill(0x00)); // solid colour 1 (white)
  writePalette(ppu, [BLACK, WHITE, RED, BLUE]);
  fillNametable(ppu, 0x2000, 0);
  fillNametable(ppu, 0x2400, 0);
  for (let row = 0; row < 30; row++) ppu.ppuBusWrite(0x2000 + row * 32 + 31, 1);
  for (let row = 0; row < 30; row++) ppu.ppuBusWrite(0x2400 + row * 32 + 0, 2);

  ppu.writeReg(0, 0x00);
  ppu.writeReg(5, 253); // coarse X = 31, fine X = 5
  ppu.writeReg(5, 0);
  ppu.writeReg(1, 0x0a);
  warmUp(ppu);

  // Prefetch already advanced two tiles: col 31 -> wrapped to NT1 col 0 -> col 1.
  assert.equal(ppu.v & 0x1f, 1);
  assert.equal((ppu.v >> 10) & 1, 1, 'prefetch crossed into NT1');

  ppu.stepDots(257); // render scanline 0
  // Scroll X = 253: world columns 31 then 0 of NT1. NT0 column 31 covers
  // pixels x=0..2 (3 pixels after fine X=5), NT1 column 0 covers x=3..10.
  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), rgb(BLUE), 'fine X offset in NT0 column 31');
  assert.deepEqual(pixelAt(ppu.framebuffer, 2, 0), rgb(BLUE), 'last pixel before 256-pixel boundary');
  assert.deepEqual(pixelAt(ppu.framebuffer, 3, 0), rgb(WHITE), 'first pixel of NT1 column 0');
  assert.deepEqual(pixelAt(ppu.framebuffer, 10, 0), rgb(WHITE), 'last pixel of NT1 column 0');
  assert.deepEqual(pixelAt(ppu.framebuffer, 11, 0), rgb(BLACK), 'NT1 column 1 is blank');

  ppu.stepDots(341); // render scanline 1 with the same horizontal scroll
  assert.deepEqual(pixelAt(ppu.framebuffer, 2, 1), rgb(BLUE));
  assert.deepEqual(pixelAt(ppu.framebuffer, 3, 1), rgb(WHITE));
});
