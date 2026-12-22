import test from 'node:test';
import assert from 'node:assert/strict';
import { Ppu, NES_PALETTE_RGB } from '../../systems/nes/Ppu.js';
import { PAL_TIMING } from '../../systems/nes/Timing.js';
import { bytesEqual, createPpuFixture, paletteRgb, pixelAt, writeChrTile, writeVramViaPpu } from '../helpers/fixtures.js';

const BLACK = 0x0f;
const WHITE = 0x30;
const RED = 0x16;
const BLUE = 0x12;
const GREEN = 0x2a;
const YELLOW = 0x28;

function setupStandardPpu(options = {}) {
  const fixture = createPpuFixture(options);
  const { ppu, chr } = fixture;
  writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0xff)); // solid colour 3
  writeChrTile(chr, 2, new Array(8).fill(0xaa), new Array(8).fill(0x55)); // alternating colours 1/2
  writeChrTile(chr, 3, [0x80, 0x40, 0x20, 0x10, 0x08, 0x04, 0x02, 0x01], new Array(8).fill(0)); // diagonal colour 1
  writeChrTile(
    chr,
    4,
    [0x18, 0x3c, 0x7e, 0xff, 0xff, 0x7e, 0x3c, 0x18],
    [0x00, 0x18, 0x3c, 0x7e, 0x7e, 0x3c, 0x18, 0x00],
  );
  return fixture;
}

function writePalette(ppu, bytes) {
  writeVramViaPpu(ppu, 0x3f00, bytes);
  // Restore v to a neutral address after palette writes.
  ppu.writeReg(6, 0x00);
  ppu.writeReg(6, 0x00);
}

test('NTSC frame timing: 341x262 dots per frame, odd rendered frames one dot shorter', () => {
  const { ppu } = createPpuFixture();
  const frameDots = 341 * 262;
  assert.equal(frameDots, 89342);
  ppu.stepDots(frameDots);
  assert.equal(ppu.frame, 1);
  assert.equal(ppu.scanline, 0);
  assert.equal(ppu.dot, 0);
  assert.equal(ppu.oddFrame, true);

  // Rendering disabled: every frame is 89342 dots.
  ppu.stepDots(frameDots);
  assert.equal(ppu.frame, 2);
  assert.equal(ppu.oddFrame, false);

  // Enable background rendering: the next (odd) frame is one dot shorter.
  ppu.writeReg(1, 0x08);
  let dots = 0;
  while (ppu.frame === 2) {
    ppu.tick();
    dots++;
  }
  assert.equal(dots, frameDots, 'even frame with rendering enabled');
  assert.equal(ppu.oddFrame, true);
  dots = 0;
  while (ppu.frame === 3) {
    ppu.tick();
    dots++;
  }
  assert.equal(dots, frameDots - 1, 'odd frame with rendering enabled skips one dot');
  assert.equal(ppu.oddFrame, false);
});

test('PAL timing uses 312 scanlines and 341 dots per line', () => {
  const fixture = createPpuFixture();
  fixture.ppu.timing = PAL_TIMING;
  fixture.ppu.reset();
  fixture.ppu.stepDots(341 * 312);
  assert.equal(fixture.ppu.frame, 1);
  assert.equal(fixture.ppu.scanline, 0);
  assert.equal(fixture.ppu.dot, 0);
});

test('vblank flag is set at scanline 241 dot 1 and cleared at pre-render dot 1', () => {
  const { ppu } = createPpuFixture();
  assert.equal(ppu.status & 0x80, 0);
  ppu.stepDots(241 * 341 + 1);
  assert.equal(ppu.scanline, 241);
  assert.equal(ppu.dot, 1);
  assert.equal(ppu.status & 0x80, 0, 'not yet set before dot 1 is processed');
  ppu.tick();
  assert.ok(ppu.status & 0x80, 'vblank set at dot 1');
  assert.equal(ppu.scanline, 241);
  assert.equal(ppu.dot, 2);

  // Advance to scanline 261 dot 1.
  ppu.stepDots((261 - 241) * 341 - 1);
  assert.equal(ppu.scanline, 261);
  assert.equal(ppu.dot, 1);
  assert.ok(ppu.status & 0x80, 'vblank still set just before pre-render dot 1');
  ppu.tick();
  assert.equal(ppu.status & 0x80, 0, 'vblank cleared at pre-render dot 1');
});

test('NMI fires once per frame on the rising edge of vblank + NMI enable', () => {
  const { ppu } = createPpuFixture();
  let nmiCount = 0;
  ppu.onNmi = () => nmiCount++;
  ppu.writeReg(0, 0x80);
  ppu.stepDots(241 * 341 + 3);
  assert.equal(nmiCount, 1);
  ppu.stepDots(341 * 2);
  assert.equal(nmiCount, 1, 'NMI does not retrigger while vblank stays set');

  // Pre-render clears the line; next vblank triggers NMI again.
  ppu.stepDots(341 * 262);
  assert.equal(nmiCount, 2);

  // NMI disabled -> no callback.
  const quiet = createPpuFixture().ppu;
  let quietCount = 0;
  quiet.onNmi = () => quietCount++;
  quiet.stepDots(241 * 341 + 2);
  assert.equal(quietCount, 0);
  // Enabling NMI while vblank is already set triggers immediately.
  quiet.writeReg(0, 0x80);
  assert.equal(quietCount, 1);
  quiet.writeReg(0, 0x00);
  quiet.writeReg(0, 0x80);
  assert.equal(quietCount, 2, 'rising edge on re-enable');
});

test('$2002 read returns status, clears vblank/NMI and resets the write latch', () => {
  const { ppu } = createPpuFixture();
  let nmiCount = 0;
  ppu.onNmi = () => nmiCount++;
  ppu.writeReg(0, 0x80);
  ppu.writeReg(5, 0x15); // open bus low bits = 0x15
  ppu.stepDots(241 * 341 + 3);
  assert.equal(nmiCount, 1);
  const value = ppu.readReg(2);
  assert.equal(value, 0x80 | 0x15);
  assert.equal(ppu.status & 0x80, 0);
  assert.equal(ppu.nmiLine, false);
  assert.equal(ppu.w, 0);

  // w latch reset: a stray first $2006 write must not corrupt the address.
  ppu.writeReg(6, 0x21); // w = 1
  ppu.readReg(2); // w = 0
  ppu.writeReg(6, 0x20);
  ppu.writeReg(6, 0x05);
  assert.equal(ppu.v, 0x2005);
  // Reading $2002 when vblank is clear returns low open-bus bits only.
  ppu.openBus = 0x0a;
  assert.equal(ppu.readReg(2) & 0x80, 0);
  assert.equal(ppu.readReg(0), ppu.openBus, 'write-only register returns open bus');
});

test('$2007 reads are buffered, increments are 1 or 32, palette reads are immediate', () => {
  const { ppu } = createPpuFixture();
  ppu.writeReg(6, 0x20);
  ppu.writeReg(6, 0x00);
  ppu.writeReg(7, 0xaa);
  ppu.writeReg(7, 0xbb);
  assert.equal(ppu.v, 0x2002);

  ppu.writeReg(6, 0x20);
  ppu.writeReg(6, 0x00);
  assert.equal(ppu.readReg(7), 0x00, 'first read returns the old buffer');
  assert.equal(ppu.readReg(7), 0xaa);
  assert.equal(ppu.readReg(7), 0xbb);
  assert.equal(ppu.v, 0x2003);

  // Increment mode 32.
  ppu.writeReg(0, 0x04);
  ppu.writeReg(6, 0x20);
  ppu.writeReg(6, 0x10);
  ppu.writeReg(7, 0x11);
  ppu.writeReg(7, 0x22);
  assert.equal(ppu.vram[0x0010], 0x11);
  assert.equal(ppu.vram[0x0030], 0x22);

  // Palette reads return the palette byte immediately and refill the buffer
  // from the mirrored nametable address underneath.
  ppu.writeReg(6, 0x3f);
  ppu.writeReg(6, 0x01);
  ppu.writeReg(7, 0x16);
  ppu.writeReg(6, 0x3f);
  ppu.writeReg(6, 0x01);
  assert.equal(ppu.readReg(7), 0x16);
  assert.equal(ppu.readBuffer, ppu.vram[ppu.ntIndex(0x2f01)]);
  assert.equal(ppu.vram[ppu.ntIndex(0x2f01)], 0x00);
});

test('palette RAM mirrors $3F10/$14/$18/$1C to $3F00/$04/$08/$0C', () => {
  const { ppu } = createPpuFixture();
  ppu.paletteWrite(0x3f10, 0x0f);
  assert.equal(ppu.paletteRead(0x3f00), 0x0f);
  ppu.paletteWrite(0x3f04, 0x21);
  assert.equal(ppu.paletteRead(0x3f14), 0x21);
  ppu.paletteWrite(0x3f18, 0x12);
  assert.equal(ppu.paletteRead(0x3f08), 0x12);
  ppu.paletteWrite(0x3f1c, 0x30);
  assert.equal(ppu.paletteRead(0x3f0c), 0x30);
  // Non-mirrored entries stay separate.
  ppu.paletteWrite(0x3f01, 0x21);
  ppu.paletteWrite(0x3f11, 0x16);
  assert.equal(ppu.paletteRead(0x3f01), 0x21);
  assert.equal(ppu.paletteRead(0x3f11), 0x16);
  // Greyscale bit masks palette reads to $30.
  ppu.writeReg(1, 0x01);
  assert.equal(ppu.paletteRead(0x3f11), 0x10);
  ppu.paletteWrite(0x3f01, 0x35);
  assert.equal(ppu.paletteRead(0x3f01), 0x30);
});

test('$2005/$2006/$2000 loopy scroll register behaviour', () => {
  const { ppu } = createPpuFixture();
  ppu.writeReg(5, 0x7d); // fine X = 5, coarse X = 15
  assert.equal(ppu.w, 1);
  ppu.writeReg(5, 0x5e); // fine Y = 6, coarse Y = 11
  assert.equal(ppu.w, 0);
  assert.equal(ppu.x, 5);
  assert.equal(ppu.t, (6 << 12) | (11 << 5) | 15);
  ppu.writeReg(0, 0x02); // nametable 2
  assert.equal(ppu.t, (2 << 10) | (6 << 12) | (11 << 5) | 15);
  ppu.writeReg(6, 0x21);
  assert.equal(ppu.w, 1);
  ppu.writeReg(6, 0x23);
  assert.equal(ppu.w, 0);
  assert.equal(ppu.t, 0x2123);
  assert.equal(ppu.v, 0x2123);

  // During rendering, v is reloaded from t at the pre-render line.
  ppu.reset();
  ppu.writeReg(0, 0x01);
  ppu.writeReg(5, 0x20);
  ppu.writeReg(5, 0x10);
  ppu.writeReg(1, 0x08);
  const expectedT = (1 << 10) | (0 << 12) | (2 << 5) | 4;
  assert.equal(ppu.t, expectedT);
  ppu.stepDots(341 * 262);
  assert.equal(ppu.frame, 1);
  // Two tiles were prefetched during dots 321-336, so v coarse X is two
  // tiles ahead of t (the shift registers hold the two prefetched tiles).
  assert.equal(ppu.v, expectedT + 2);
});

test('nametable mirroring: horizontal, vertical and four-screen', () => {
  const check = (mirroring, pairs) => {
    const { ppu } = createPpuFixture({ mirroring });
    for (const [a, b] of pairs) {
      ppu.ppuBusWrite(a, (a >> 10) & 0xff);
      assert.equal(ppu.ppuBusRead(b), (a >> 10) & 0xff, `${mirroring}: $${a.toString(16)} -> $${b.toString(16)}`);
    }
  };
  check('horizontal', [
    [0x2000, 0x2400],
    [0x2800, 0x2c00],
  ]);
  check('vertical', [
    [0x2000, 0x2800],
    [0x2400, 0x2c00],
  ]);
  check('four', [
    [0x2000, 0x2000],
    [0x2400, 0x2400],
    [0x2800, 0x2800],
    [0x2c00, 0x2c00],
  ]);
  const { ppu } = createPpuFixture({ mirroring: 'horizontal' });
  ppu.ppuBusWrite(0x2000, 0x11);
  assert.equal(ppu.ppuBusRead(0x2800), 0x00, 'horizontal keeps rows separate');
  const vertical = createPpuFixture({ mirroring: 'vertical' }).ppu;
  vertical.ppuBusWrite(0x2000, 0x22);
  assert.equal(vertical.ppuBusRead(0x2800), 0x22);
  assert.equal(vertical.ppuBusRead(0x2400), 0x00);
  const four = createPpuFixture({ mirroring: 'four' }).ppu;
  four.ppuBusWrite(0x2000, 0x33);
  assert.equal(four.ppuBusRead(0x2400), 0x00);
  assert.equal(four.ppuBusRead(0x2800), 0x00);
});

test('background rendering: tiles, palette, attributes, clipping and greyscale', () => {
  const { ppu, chr } = setupStandardPpu();
  // Nametable: tile 1 (solid 3), tile 2 (1/2 alternating), tile 3 (diagonal 1).
  ppu.ppuBusWrite(0x2000, 1);
  ppu.ppuBusWrite(0x2001, 2);
  ppu.ppuBusWrite(0x2002, 3);
  writePalette(ppu, [BLACK, WHITE, RED, BLUE, BLACK, GREEN, YELLOW, WHITE]);
  ppu.writeReg(1, 0x0a); // background on, show left 8 pixels
  ppu.renderScanline(0);
  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), paletteRgb(NES_PALETTE_RGB, BLUE));
  assert.deepEqual(pixelAt(ppu.framebuffer, 8, 0), paletteRgb(NES_PALETTE_RGB, WHITE));
  assert.deepEqual(pixelAt(ppu.framebuffer, 9, 0), paletteRgb(NES_PALETTE_RGB, RED));
  assert.deepEqual(pixelAt(ppu.framebuffer, 16, 0), paletteRgb(NES_PALETTE_RGB, WHITE));
  assert.deepEqual(pixelAt(ppu.framebuffer, 17, 0), paletteRgb(NES_PALETTE_RGB, BLACK));
  assert.deepEqual(pixelAt(ppu.framebuffer, 24, 0), paletteRgb(NES_PALETTE_RGB, BLACK));

  // Left-edge clipping hides the first 8 pixels.
  ppu.writeReg(1, 0x08);
  ppu.renderScanline(0);
  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), paletteRgb(NES_PALETTE_RGB, BLACK));
  assert.deepEqual(pixelAt(ppu.framebuffer, 8, 0), paletteRgb(NES_PALETTE_RGB, WHITE));

  // Attribute table selects palette 1 for the top-left 2x2 tile quadrant.
  ppu.ppuBusWrite(0x23c0, 0x01);
  ppu.writeReg(1, 0x0a);
  ppu.renderScanline(0);
  assert.deepEqual(pixelAt(ppu.framebuffer, 8, 0), paletteRgb(NES_PALETTE_RGB, GREEN));
  assert.deepEqual(pixelAt(ppu.framebuffer, 9, 0), paletteRgb(NES_PALETTE_RGB, YELLOW));
  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), paletteRgb(NES_PALETTE_RGB, WHITE), 'palette 1 colour 3');
  ppu.ppuBusWrite(0x23c0, 0x00);

  // Fine X scroll by one pixel shifts tile 2 left by one pixel.
  ppu.writeReg(5, 0x01);
  ppu.writeReg(5, 0x00);
  ppu.writeReg(6, 0x20);
  ppu.writeReg(6, 0x00);
  ppu.renderScanline(0);
  assert.deepEqual(pixelAt(ppu.framebuffer, 7, 0), paletteRgb(NES_PALETTE_RGB, WHITE), 'tile 2 starts at x=7');
  assert.deepEqual(pixelAt(ppu.framebuffer, 8, 0), paletteRgb(NES_PALETTE_RGB, RED));
  ppu.writeReg(5, 0x00);
  ppu.writeReg(5, 0x00);
  ppu.writeReg(6, 0x20);
  ppu.writeReg(6, 0x00);

  // Greyscale masks palette output.
  ppu.writeReg(1, 0x0b);
  ppu.renderScanline(0);
  const grey = NES_PALETTE_RGB[(BLUE & 0x30) * 3];
  assert.equal(pixelAt(ppu.framebuffer, 0, 0)[0], grey);
  assert.equal(grey, 0xad);

  // Background pattern table select (ctrl bit 4).
  ppu.writeReg(1, 0x0a);
  ppu.writeReg(0, 0x10);
  ppu.renderScanline(0);
  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), paletteRgb(NES_PALETTE_RGB, BLACK), 'table 1 tile 1 is blank');
  writeChrTile(chr, 256 + 1, new Array(8).fill(0xff), new Array(8).fill(0xff));
  ppu.renderScanline(0);
  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), paletteRgb(NES_PALETTE_RGB, BLUE));
});

test('scanline rendering accounts for fine Y and tile rows', () => {
  const { ppu, chr } = setupStandardPpu();
  // Tile 5: only row 3 is colour 1 (bit 7).
  writeChrTile(chr, 5, [0, 0, 0, 0x80, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0]);
  ppu.ppuBusWrite(0x2000, 5);
  writePalette(ppu, [BLACK, WHITE, RED, BLUE]);
  // Set v = $2000, then scroll Y = 3 (fine Y = 3) in t; the pre-render line
  // copies the vertical bits of t into v.
  ppu.writeReg(6, 0x20);
  ppu.writeReg(6, 0x00);
  ppu.writeReg(5, 0x00);
  ppu.writeReg(5, 0x03);
  ppu.writeReg(0, 0x00);
  ppu.writeReg(1, 0x0a);
  ppu.stepDots(341 * 262);
  assert.equal(ppu.frame, 1);
  // Render scanline 0 through the dot pipeline (one pixel per dot 1-256).
  ppu.stepDots(240);
  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), paletteRgb(NES_PALETTE_RGB, WHITE), 'row 3 of tile 5 visible at fine Y 3');
});

test('sprites: rendering, flipping, priority, palettes, 8x16 mode and limits', () => {
  const { ppu, chr } = setupStandardPpu();
  writePalette(ppu, [
    BLACK, WHITE, RED, BLUE, // background palette 0
    BLACK, GREEN, YELLOW, WHITE, // background palette 1
    BLACK, WHITE, RED, BLUE,
    BLACK, WHITE, RED, BLUE,
    BLACK, RED, YELLOW, WHITE, // sprite palette 0: $3F11=RED $3F12=YELLOW $3F13=WHITE
    BLACK, GREEN, WHITE, RED, // sprite palette 1: $3F15=GREEN
  ]);
  // Sprite 0: ball tile 4 at Y=9 (top line 10), X=20, palette 0.
  const setSprite = (index, y, tile, attr, x) => {
    ppu.oam[index * 4] = y;
    ppu.oam[index * 4 + 1] = tile;
    ppu.oam[index * 4 + 2] = attr;
    ppu.oam[index * 4 + 3] = x;
  };
  setSprite(0, 9, 4, 0, 20);
  ppu.writeReg(1, 0x1e); // BG + sprites, no clipping
  ppu.renderScanline(10);
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 10), paletteRgb(NES_PALETTE_RGB, BLACK));
  assert.deepEqual(pixelAt(ppu.framebuffer, 23, 10), paletteRgb(NES_PALETTE_RGB, RED), 'ball row 0 pixel');
  assert.deepEqual(pixelAt(ppu.framebuffer, 24, 10), paletteRgb(NES_PALETTE_RGB, RED));
  ppu.renderScanline(14);
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 14), paletteRgb(NES_PALETTE_RGB, RED), 'ball edge is colour 1');
  assert.deepEqual(pixelAt(ppu.framebuffer, 21, 14), paletteRgb(NES_PALETTE_RGB, WHITE), 'centre is colour 3');

  // Sprite palette 1 from attribute bits 0-1.
  setSprite(0, 9, 4, 1, 20);
  ppu.renderScanline(10);
  assert.deepEqual(pixelAt(ppu.framebuffer, 23, 10), paletteRgb(NES_PALETTE_RGB, GREEN));

  // Horizontal flip with diagonal tile 3 (row 0 colour 1 at leftmost pixel).
  setSprite(0, 9, 3, 0x40, 20);
  ppu.renderScanline(10);
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 10), paletteRgb(NES_PALETTE_RGB, BLACK));
  assert.deepEqual(pixelAt(ppu.framebuffer, 27, 10), paletteRgb(NES_PALETTE_RGB, RED));
  // Vertical flip: row 7 (0x01) appears on the top line.
  setSprite(0, 9, 3, 0x80, 20);
  ppu.renderScanline(10);
  assert.deepEqual(pixelAt(ppu.framebuffer, 27, 10), paletteRgb(NES_PALETTE_RGB, RED));
  ppu.renderScanline(17);
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 17), paletteRgb(NES_PALETTE_RGB, RED), 'flipped row 0 at the bottom');
  assert.deepEqual(pixelAt(ppu.framebuffer, 27, 17), paletteRgb(NES_PALETTE_RGB, BLACK));

  // Behind-background priority and sprite-0 hit: solid BG tile in column 2 (x=16..23).
  ppu.ppuBusWrite(0x2002, 1);
  setSprite(0, 9, 4, 0, 20);
  ppu.status &= ~0x40;
  ppu.renderScanline(10);
  assert.deepEqual(pixelAt(ppu.framebuffer, 23, 10), paletteRgb(NES_PALETTE_RGB, RED), 'sprite in front');
  assert.ok(ppu.status & 0x40, 'sprite 0 hit');
  ppu.status &= ~0x40;
  setSprite(0, 9, 4, 0x20, 20); // behind BG
  ppu.renderScanline(10);
  assert.deepEqual(pixelAt(ppu.framebuffer, 23, 10), paletteRgb(NES_PALETTE_RGB, BLUE), 'BG covers sprite');
  assert.ok(ppu.status & 0x40, 'sprite 0 hit still happens behind BG');
  ppu.ppuBusWrite(0x2002, 0);

  // Sprite 0 does not hit when background is globally disabled.
  ppu.writeReg(1, 0x14); // sprites only
  ppu.status &= ~0x40;
  ppu.renderScanline(10);
  assert.equal(ppu.status & 0x40, 0);

  // Left-edge sprite clipping (mask bit 2 = 0). Ball row 0 pixels at X+3 and X+4.
  ppu.writeReg(1, 0x1a); // BG + sprites, BG left allowed, sprites clipped on left
  setSprite(0, 9, 4, 0, 2);
  ppu.renderScanline(10);
  assert.deepEqual(pixelAt(ppu.framebuffer, 5, 10), paletteRgb(NES_PALETTE_RGB, BLACK));
  ppu.writeReg(1, 0x1e);
  ppu.renderScanline(10);
  assert.deepEqual(pixelAt(ppu.framebuffer, 5, 10), paletteRgb(NES_PALETTE_RGB, RED));
  setSprite(0, 9, 4, 0, 20);

  // More than 8 sprites on one line: overflow flag, only first 8 drawn.
  ppu.oam.fill(0xff);
  for (let i = 0; i < 9; i++) setSprite(i, 9, 1, 0, 40 + i * 10);
  ppu.status &= ~0x20;
  ppu.renderScanline(10);
  assert.ok(ppu.status & 0x20, 'sprite overflow flag');
  assert.deepEqual(pixelAt(ppu.framebuffer, 40, 10), paletteRgb(NES_PALETTE_RGB, WHITE), 'tile 1 colour 3');
  assert.deepEqual(pixelAt(ppu.framebuffer, 120, 10), paletteRgb(NES_PALETTE_RGB, BLACK), '9th sprite hidden');
  ppu.oam.fill(0xff);
  ppu.status &= ~0x20;

  // 8x16 sprites: tile bit 0 selects pattern table $1000, tiles 4 and 5.
  writeChrTile(chr, 256 + 4, new Array(8).fill(0xff), new Array(8).fill(0x00)); // colour 1
  writeChrTile(chr, 256 + 5, new Array(8).fill(0x00), new Array(8).fill(0xff)); // colour 2
  ppu.writeReg(0, 0x20); // 8x16 sprite mode
  setSprite(0, 9, 0x05, 0, 20); // odd tile -> table $1000, top tile 4, bottom tile 5
  ppu.renderScanline(10);
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 10), paletteRgb(NES_PALETTE_RGB, RED));
  ppu.renderScanline(18);
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 18), paletteRgb(NES_PALETTE_RGB, YELLOW));
  ppu.renderScanline(19);
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 19), paletteRgb(NES_PALETTE_RGB, YELLOW), 'second tile covers rows 8-15');
  ppu.renderScanline(26);
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 26), paletteRgb(NES_PALETTE_RGB, BLACK), '16px tall sprite ends');
});

test('rendering disabled shows the backdrop colour or the palette-hack colour', () => {
  const { ppu } = setupStandardPpu();
  writePalette(ppu, [BLACK, WHITE, RED, BLUE]);
  ppu.writeReg(1, 0x00);
  ppu.renderScanline(0);
  assert.deepEqual(pixelAt(ppu.framebuffer, 100, 0), paletteRgb(NES_PALETTE_RGB, BLACK));

  // Point v into palette RAM ($3F01) while rendering is off.
  ppu.writeReg(6, 0x3f);
  ppu.writeReg(6, 0x01);
  ppu.renderScanline(0);
  assert.deepEqual(pixelAt(ppu.framebuffer, 100, 0), paletteRgb(NES_PALETTE_RGB, WHITE));
  ppu.writeReg(6, 0x00);
  ppu.writeReg(6, 0x00);
});

test('OAMDATA ($2004) reads/writes and OAMADDR wrapping', () => {
  const { ppu } = createPpuFixture();
  // Set OAMADDR directly; the 2C02G $2003 write row corruption is covered in
  // ppuRound12.test.js and would otherwise overwrite the bytes under test.
  ppu.oamAddr = 0xfe;
  ppu.writeReg(4, 0x11);
  ppu.writeReg(4, 0x22);
  ppu.writeReg(4, 0x33);
  assert.equal(ppu.oamAddr, 0x01);
  assert.equal(ppu.oam[0xfe], 0x11);
  assert.equal(ppu.oam[0xff], 0x22);
  assert.equal(ppu.oam[0x00], 0x33);
  ppu.oamAddr = 0xff;
  assert.equal(ppu.readReg(4), 0x22);
});

test('PPU save state/load state round-trips registers, RAM and timing', () => {
  const { ppu } = setupStandardPpu();
  ppu.writeReg(0, 0x80);
  ppu.writeReg(1, 0x1e);
  ppu.ppuBusWrite(0x2000, 1);
  ppu.ppuBusWrite(0x2010, 2);
  ppu.paletteWrite(0x3f00, 0x0f);
  ppu.paletteWrite(0x3f01, 0x30);
  ppu.oam.set([9, 4, 0, 20]);
  ppu.stepDots(5000);
  const snapshot = ppu.saveState();
  const before = JSON.stringify(ppu.saveState());
  const snapshotFrame = ppu.framebuffer.slice();
  const snapshotPos = { scanline: ppu.scanline, dot: ppu.dot, frame: ppu.frame, v: ppu.v, t: ppu.t, x: ppu.x };
  assert.equal(snapshot.framebuffer.format, 'nes-palette-rle-v1', 'framebuffer is stored as palette-index RLE');
  assert.equal(typeof snapshot.framebuffer.data, 'string');
  assert.ok(snapshot.framebuffer.data.length < 20000, 'compact framebuffer payload');
  ppu.stepDots(40000);
  ppu.renderScanline(0);
  const afterState = JSON.stringify(ppu.saveState());

  // Same CHR fixture as the source PPU so the scene renders identically.
  const restored = setupStandardPpu().ppu;
  restored.framebuffer.fill(0);
  restored.loadState(snapshot);
  assert.equal(JSON.stringify(restored.saveState()), before);
  assert.equal(bytesEqual(restored.framebuffer, snapshotFrame), true, 'framebuffer restored immediately');
  assert.equal(restored.scanline, snapshotPos.scanline);
  assert.equal(restored.dot, snapshotPos.dot);
  assert.equal(restored.frame, snapshotPos.frame);
  assert.equal(restored.v, snapshotPos.v);
  assert.equal(restored.t, snapshotPos.t);
  assert.equal(restored.x, snapshotPos.x);
  restored.stepDots(40000);
  restored.renderScanline(0);
  assert.equal(JSON.stringify(restored.saveState()), afterState);
  assert.equal(
    bytesEqual(restored.framebuffer.subarray(0, 256 * 4), ppu.framebuffer.subarray(0, 256 * 4)),
    true,
    'rendered scanline matches after restore',
  );
});

test('PPU loadState accepts compact RLE and legacy base64 framebuffers and rejects damaged ones', () => {
  const { ppu } = createPpuFixture();
  const snapshot = ppu.saveState();
  assert.equal(snapshot.framebuffer.format, 'nes-palette-rle-v1');
  const rle = (data) => ({ format: 'nes-palette-rle-v1', data: Buffer.from(data).toString('base64') });
  assert.throws(() => ppu.loadState({ ...snapshot, framebuffer: 'not base64!' }), /Invalid PPU framebuffer/);
  assert.throws(() => ppu.loadState({ ...snapshot, framebuffer: 'AAAA' }), /Invalid PPU framebuffer/);
  assert.throws(() => ppu.loadState({ ...snapshot, framebuffer: 42 }), /Invalid PPU framebuffer/);
  assert.throws(() => ppu.loadState({ ...snapshot, framebuffer: { format: 'other', data: snapshot.framebuffer.data } }), /Invalid PPU framebuffer/);
  assert.throws(() => ppu.loadState({ ...snapshot, framebuffer: { format: 'nes-palette-rle-v1' } }), /Invalid PPU framebuffer/);
  assert.throws(() => ppu.loadState({ ...snapshot, framebuffer: rle([0, 1]) }), /Invalid PPU framebuffer/, 'too few pixels');
  assert.throws(() => ppu.loadState({ ...snapshot, framebuffer: rle([64, 255]) }), /Invalid PPU framebuffer/, 'palette index out of range');
  assert.throws(() => ppu.loadState({ ...snapshot, framebuffer: rle([0, 0]) }), /Invalid PPU framebuffer/, 'zero-length run');

  // Legacy states stored 245,760 RGBA bytes as raw base64.
  const legacyPpu = createPpuFixture().ppu;
  for (let i = 0; i < legacyPpu.framebuffer.length; i += 4) {
    legacyPpu.framebuffer[i] = (i / 4) & 0xff;
    legacyPpu.framebuffer[i + 1] = 0x33;
    legacyPpu.framebuffer[i + 2] = 0x77;
    legacyPpu.framebuffer[i + 3] = 255;
  }
  const legacyBase64 = Buffer.from(legacyPpu.framebuffer).toString('base64');
  assert.equal(legacyBase64.length, 327680);
  const restoredLegacy = createPpuFixture().ppu;
  restoredLegacy.loadState({ ...snapshot, framebuffer: legacyBase64 });
  assert.equal(bytesEqual(restoredLegacy.framebuffer, legacyPpu.framebuffer), true, 'legacy base64 framebuffer loads');

  // Non-palette colours cannot be RLE-encoded and fall back to raw base64.
  const odd = createPpuFixture().ppu;
  odd.framebuffer.set([1, 2, 3, 255], 0);
  const oddState = odd.saveState();
  assert.equal(typeof oddState.framebuffer, 'string', 'non-palette pixel uses the legacy fallback');
  const restoredOdd = createPpuFixture().ppu;
  restoredOdd.loadState(oddState);
  assert.deepEqual([...restoredOdd.framebuffer.slice(0, 4)], [1, 2, 3, 255]);

  const { framebuffer: _omitted, ...legacy } = snapshot;
  assert.doesNotThrow(() => ppu.loadState(legacy), 'states without a framebuffer still load');
});
