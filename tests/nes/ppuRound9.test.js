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
const GREEN = 0x2a;
const BLUE = 0x12;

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

function setSprite(ppu, index, y, tile, attr, x) {
  ppu.oam[index * 4] = y;
  ppu.oam[index * 4 + 1] = tile;
  ppu.oam[index * 4 + 2] = attr;
  ppu.oam[index * 4 + 3] = x;
}

test('PPU Round 9: sprite overflow follows the 2C02 diagonal OAM bug and realigns after setting', () => {
  // False negative: 8 sprites on line 50, sprite 8 off-line, sprite 9 on-line.
  // The buggy overflow scan reads sprite 9's tile byte instead of its Y byte.
  {
    const { ppu } = createPpuFixture({ mirroring: 'vertical' });
    ppu.oam.fill(0xff);
    for (let i = 0; i < 8; i++) setSprite(ppu, i, 49, 5, 0, 8 + i * 16);
    setSprite(ppu, 8, 0x80, 5, 0, 8 + 8 * 16); // off line
    setSprite(ppu, 9, 49, 5, 0, 8 + 9 * 16); // on line, but missed by the bug
    ppu.writeReg(0, 0x00);
    ppu.writeReg(1, 0x1e);
    warmUp(ppu);
    ppu.stepDots(49 * 341 + 60);
    assert.equal(ppu.status & 0x20, 0, 'evaluation starts at dot 65');
    ppu.stepDots(180); // past the full evaluation window
    assert.equal(ppu.secondary.length, 8);
    assert.equal(ppu.status & 0x20, 0, 'diagonal scan misses the 9th in-range sprite');
  }

  // False positive: 8 sprites on line 50; sprite 8 is off-line, but sprite 9's
  // tile byte is $31 (49), which is read as a Y coordinate on the diagonal.
  {
    const { ppu } = createPpuFixture({ mirroring: 'vertical' });
    ppu.oam.fill(0xff);
    for (let i = 0; i < 8; i++) setSprite(ppu, i, 49, 5, 0, 8 + i * 16);
    setSprite(ppu, 8, 0x80, 5, 0, 8 + 8 * 16); // off line
    setSprite(ppu, 9, 0x80, 49, 0, 8 + 9 * 16); // tile byte 49 reads as in-range Y
    ppu.writeReg(0, 0x00);
    ppu.writeReg(1, 0x1e);
    warmUp(ppu);
    ppu.stepDots(49 * 341 + 127); // through dot 126: 7 sprites complete
    assert.equal(ppu.status & 0x20, 0);
    ppu.stepDots(1); // dot 127: 8th sprite X copied, slot complete
    assert.equal(ppu.secondary.length, 8);
    ppu.stepDots(1); // dot 128 idle
    ppu.stepDots(1); // dot 129: sprite 8 Y misses (diagonal pointer n=9,m=1)
    assert.equal(ppu.status & 0x20, 0, 'first overflow check is the correct Y byte');
    ppu.stepDots(2); // dots 130..131: diagonal read of sprite 9 tile byte sets the flag
    assert.ok(ppu.status & 0x20, 'false-positive overflow via tile byte');
    assert.equal(ppu.evalDone, false, 'overflow scan consumes its three continuation bytes');
    assert.equal(ppu.evalOverflow, true, 'post-overflow realignment is active');
    assert.equal(ppu.evalOverflowRemaining, 3);
    ppu.stepDots(6); // three evaluation ticks consume the continuation bytes
    assert.equal(ppu.evalDone, true, 'overflow scan ends after realignment');
    assert.equal(ppu.evalM, 0, 'OAM byte pointer realigns to the Y lane');
    assert.equal(ppu.evalIndex, 10);
    assert.equal(ppu.evalOamAddr, 10 * 4);
    assert.equal(ppu.secondary.length, 8);
  }

  // renderScanline uses the same buggy scan: 9 in-range sprites still set it,
  // and the 9th sprite is hidden.
  {
    const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
    writeChrTile(chr, 5, new Array(8).fill(0xff), new Array(8).fill(0xff));
    writePalette(ppu, [BLACK, WHITE, RED, BLUE]);
    writeVramViaPpu(ppu, 0x3f10, [BLACK, WHITE, RED, BLUE]);
    ppu.writeReg(6, 0x00);
    ppu.writeReg(6, 0x00);
    ppu.oam.fill(0xff);
    for (let i = 0; i < 9; i++) setSprite(ppu, i, 9, 5, 0, 8 + i * 16);
    ppu.writeReg(1, 0x1e);
    ppu.renderScanline(10);
    assert.ok(ppu.status & 0x20, 'overflow set for nine in-range sprites');
    assert.deepEqual(pixelAt(ppu.framebuffer, 8, 10), paletteRgb(NES_PALETTE_RGB, BLUE));
    assert.deepEqual(pixelAt(ppu.framebuffer, 136, 10), paletteRgb(NES_PALETTE_RGB, BLACK));
  }
});

test('PPU Round 9: 8x16 sprites use the odd tile table, flip as a 16px pair and flip horizontally', () => {
  const scene = (tile, attr) => {
    const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
    // Table $1000 (odd 8x16 tile: bit 0 selects the table, index &= $FE):
    // tile $10 row 0 has one colour-1 pixel on the left; tile $11 row 7 is
    // solid colour 2.
    writeChrTile(chr, 0x110, [0x80, 0, 0, 0, 0, 0, 0, 0], new Array(8).fill(0));
    writeChrTile(chr, 0x111, new Array(8).fill(0), [0, 0, 0, 0, 0, 0, 0, 0xff]);
    writeVramViaPpu(ppu, 0x3f00, [BLACK, WHITE, RED, BLUE]);
    writeVramViaPpu(ppu, 0x3f10, [BLACK, RED, GREEN, BLUE]);
    ppu.writeReg(6, 0x00);
    ppu.writeReg(6, 0x00);
    ppu.oam.fill(0xff);
    setSprite(ppu, 0, 9, tile, attr, 20); // top line 10, rows 0..15 on lines 10..25
    ppu.writeReg(0, 0x20); // 8x16 sprites
    ppu.writeReg(5, 0);
    ppu.writeReg(5, 0);
    ppu.writeReg(1, 0x1e);
    warmUp(ppu);
    ppu.stepDots(26 * 341);
    return ppu;
  };

  // No flips: top half tile $10 row 0 at line 10, bottom tile $11 row 7 at line 25.
  let ppu = scene(0x11, 0x00);
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 10), paletteRgb(NES_PALETTE_RGB, RED), 'tile $10 row 0 left pixel');
  assert.deepEqual(pixelAt(ppu.framebuffer, 21, 10), paletteRgb(NES_PALETTE_RGB, BLACK), 'single pixel');
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 17), paletteRgb(NES_PALETTE_RGB, BLACK), 'tile $10 row 7 empty');
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 18), paletteRgb(NES_PALETTE_RGB, BLACK), 'tile $11 row 0 empty');
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 25), paletteRgb(NES_PALETTE_RGB, GREEN), 'tile $11 row 7 colour 2');
  assert.deepEqual(pixelAt(ppu.framebuffer, 27, 25), paletteRgb(NES_PALETTE_RGB, GREEN), 'tile $11 row 7 right pixel');

  // Vertical flip: the whole 16px pair is mirrored, so row 15 (tile $11 row 7)
  // appears at line 10 and row 0 (tile $10 row 0) at line 25.
  ppu = scene(0x11, 0x80);
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 10), paletteRgb(NES_PALETTE_RGB, GREEN), 'flipped pair top = tile $11 row 7');
  assert.deepEqual(pixelAt(ppu.framebuffer, 27, 10), paletteRgb(NES_PALETTE_RGB, GREEN));
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 17), paletteRgb(NES_PALETTE_RGB, BLACK), 'flipped pair row 7 empty');
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 18), paletteRgb(NES_PALETTE_RGB, BLACK), 'flipped pair row 8 empty');
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 25), paletteRgb(NES_PALETTE_RGB, RED), 'flipped pair bottom = tile $10 row 0');
  assert.deepEqual(pixelAt(ppu.framebuffer, 27, 25), paletteRgb(NES_PALETTE_RGB, BLACK), 'still one left pixel');

  // Horizontal flip moves the left pixel of tile $10 row 0 to the right edge.
  ppu = scene(0x11, 0x40);
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 10), paletteRgb(NES_PALETTE_RGB, BLACK), 'h-flip clears left edge');
  assert.deepEqual(pixelAt(ppu.framebuffer, 27, 10), paletteRgb(NES_PALETTE_RGB, RED), 'h-flip moves pixel to right edge');
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 25), paletteRgb(NES_PALETTE_RGB, GREEN), 'h-flip keeps solid bottom row');

  // Combined vertical + horizontal flip: bottom row 25 maps to row 0 and is
  // mirrored horizontally as well.
  ppu = scene(0x11, 0xc0);
  assert.deepEqual(pixelAt(ppu.framebuffer, 20, 25), paletteRgb(NES_PALETTE_RGB, BLACK));
  assert.deepEqual(pixelAt(ppu.framebuffer, 27, 25), paletteRgb(NES_PALETTE_RGB, RED));
});

test('PPU Round 9: sprite priority edge cases, sprite-0 x=255 and left clipping', () => {
  const setup = (bgTile) => {
    const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
    writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0xff)); // bg solid colour 3 (blue)
    writeChrTile(chr, 5, new Array(8).fill(0xff), new Array(8).fill(0x00)); // sprite colour 1 (red)
    writeChrTile(chr, 6, new Array(8).fill(0x00), new Array(8).fill(0xff)); // sprite colour 2 (green)
    writeVramViaPpu(ppu, 0x3f00, [BLACK, WHITE, RED, BLUE]);
    writeVramViaPpu(ppu, 0x3f10, [BLACK, RED, GREEN, BLUE]);
    ppu.writeReg(6, 0x00);
    ppu.writeReg(6, 0x00);
    if (bgTile !== null) fillNametable(ppu, 0x2000, bgTile);
    ppu.oam.fill(0xff);
    ppu.writeReg(0, 0x00);
    ppu.writeReg(1, 0x1e);
    return { ppu, chr };
  };

  // First opaque sprite wins even when it is behind opaque background; the
  // second (in-front) sprite must not show through.
  {
    const { ppu } = setup(1);
    setSprite(ppu, 0, 9, 5, 0x20, 40); // behind BG, red
    setSprite(ppu, 1, 9, 6, 0x00, 40); // in front, green
    ppu.renderScanline(10);
    assert.deepEqual(pixelAt(ppu.framebuffer, 40, 10), paletteRgb(NES_PALETTE_RGB, BLUE), 'behind-BG sprite hides later sprite');
    assert.ok(ppu.status & 0x40, 'sprite 0 still hits behind opaque background');
  }

  // Behind-BG first sprite is visible over transparent background and still
  // hides the later lower-priority sprite; no sprite-0 hit without opaque BG.
  {
    const { ppu } = setup(null);
    setSprite(ppu, 0, 9, 5, 0x20, 40);
    setSprite(ppu, 1, 9, 6, 0x00, 40);
    ppu.renderScanline(10);
    assert.deepEqual(pixelAt(ppu.framebuffer, 40, 10), paletteRgb(NES_PALETTE_RGB, RED), 'first opaque sprite wins over transparent BG');
    assert.deepEqual(pixelAt(ppu.framebuffer, 41, 10), paletteRgb(NES_PALETTE_RGB, RED), 'later sprite hidden');
    assert.equal(ppu.status & 0x40, 0, 'no sprite 0 hit on transparent background');
  }

  // Sprite 0 at X=255 renders its single pixel at x=255 but must not set the
  // sprite-0 hit flag at x=255 (2C02 erratum).
  {
    const { ppu } = setup(1);
    setSprite(ppu, 0, 9, 5, 0x00, 255);
    ppu.writeReg(1, 0x1e);
    warmUp(ppu);
    ppu.stepDots(10 * 341 + 257);
    assert.deepEqual(pixelAt(ppu.framebuffer, 255, 10), paletteRgb(NES_PALETTE_RGB, RED), 'sprite pixel at x=255');
    assert.equal(ppu.status & 0x40, 0, 'no sprite 0 hit at x=255');
  }

  // Mask with background-left enabled but sprite-left disabled: no hit for
  // x=2..7; the first unclipped overlap is at x=8.
  {
    const { ppu } = setup(1);
    setSprite(ppu, 0, 9, 5, 0x00, 2);
    ppu.writeReg(1, 0x1c); // BG + sprites, sprites left allowed, background left clipped
    warmUp(ppu);
    ppu.stepDots(10 * 341);
    ppu.stepDots(9); // process dots 0..8 -> pixels x=0..7
    assert.equal(ppu.status & 0x40, 0, 'no hit while background is clipped on the left');
    assert.deepEqual(pixelAt(ppu.framebuffer, 2, 10), paletteRgb(NES_PALETTE_RGB, RED), 'sprite still visible in left 8');
    ppu.stepDots(1); // dot 9 -> x=8, both layers unclipped and opaque
    assert.ok(ppu.status & 0x40, 'hit starts at x=8');
  }
});

test('PPU Round 9: mid-scanline fine-X, nametable/scroll and mask changes take effect on exact dots', () => {
  // Mid-scanline $2005 first write changes fine X immediately.
  {
    const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
    writeChrTile(chr, 3, new Array(8).fill(0x0f), new Array(8).fill(0x00)); // colour 1 on right 4 pixels
    writePalette(ppu, [BLACK, WHITE, RED, BLUE]);
    fillNametable(ppu, 0x2000, 3);
    ppu.writeReg(0, 0x00);
    ppu.writeReg(5, 0);
    ppu.writeReg(5, 0);
    ppu.writeReg(1, 0x0a);
    warmUp(ppu);
    ppu.stepDots(10 * 341 + 80); // processed x=0..78; next pixel is x=79
    assert.deepEqual(pixelAt(ppu.framebuffer, 78, 10), paletteRgb(NES_PALETTE_RGB, WHITE), 'before write at x=78');
    ppu.writeReg(5, 3); // fine X := 3 in the middle of the scanline
    ppu.stepDots(1); // dot 80 -> x=79: total 79+3=82 -> low 2 -> backdrop
    assert.deepEqual(pixelAt(ppu.framebuffer, 79, 10), paletteRgb(NES_PALETTE_RGB, BLACK), 'fine-X write applies at x=79');
    ppu.stepDots(2); // x=80 total 83 (backdrop), x=81 total 84 (right-half pixel)
    assert.deepEqual(pixelAt(ppu.framebuffer, 81, 10), paletteRgb(NES_PALETTE_RGB, WHITE), 'new fine X pattern at x=81');
  }

  // Mid-scanline PPUCTRL nametable change goes through t and is copied to v
  // at dot 257: rest of the current line stays on NT0, next line is NT1.
  {
    const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
    writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0xff)); // blue
    writeChrTile(chr, 2, new Array(8).fill(0xff), new Array(8).fill(0x00)); // white
    writePalette(ppu, [BLACK, WHITE, RED, BLUE]);
    fillNametable(ppu, 0x2000, 1);
    fillNametable(ppu, 0x2400, 2);
    ppu.writeReg(0, 0x00);
    ppu.writeReg(5, 0);
    ppu.writeReg(5, 0);
    ppu.writeReg(1, 0x0a);
    warmUp(ppu);
    ppu.stepDots(10 * 341 + 80);
    ppu.writeReg(0, 0x01); // select nametable 1 in t mid-scanline
    ppu.stepDots(341 - 80 + 257); // finish line 10, render line 11
    assert.deepEqual(pixelAt(ppu.framebuffer, 79, 10), paletteRgb(NES_PALETTE_RGB, BLUE), 'line 10 before write stays NT0');
    for (const x of [100, 200, 255]) {
      assert.deepEqual(pixelAt(ppu.framebuffer, x, 10), paletteRgb(NES_PALETTE_RGB, BLUE), `line 10 x=${x} stays NT0`);
    }
    assert.deepEqual(pixelAt(ppu.framebuffer, 0, 11), paletteRgb(NES_PALETTE_RGB, WHITE), 'line 11 starts on NT1');
    assert.deepEqual(pixelAt(ppu.framebuffer, 255, 11), paletteRgb(NES_PALETTE_RGB, WHITE));
  }

  // Mid-scanline mask layer changes: sprites off at dot 44, back on at dot 54.
  {
    const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
    writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0xff)); // blue BG
    writeChrTile(chr, 5, new Array(8).fill(0xff), new Array(8).fill(0x00)); // red sprite
    writeVramViaPpu(ppu, 0x3f00, [BLACK, WHITE, RED, BLUE]);
    writeVramViaPpu(ppu, 0x3f10, [BLACK, RED, RED, RED]);
    ppu.writeReg(6, 0x00);
    ppu.writeReg(6, 0x00);
    fillNametable(ppu, 0x2000, 1);
    ppu.oam.fill(0xff);
    setSprite(ppu, 0, 9, 5, 0, 40);
    setSprite(ppu, 1, 9, 5, 0, 60);
    ppu.writeReg(0, 0x00);
    ppu.writeReg(5, 0);
    ppu.writeReg(5, 0);
    ppu.writeReg(1, 0x1e);
    warmUp(ppu);
    ppu.stepDots(10 * 341 + 45); // processed x=0..43
    assert.deepEqual(pixelAt(ppu.framebuffer, 43, 10), paletteRgb(NES_PALETTE_RGB, RED), 'sprite visible before mask write');
    ppu.writeReg(1, 0x0e); // sprites off, background stays on
    ppu.stepDots(9); // dots 45..53 -> x=44..52
    // Rendering toggle bits have a 4-dot delay: dots 45-47 still show the sprite.
    assert.deepEqual(pixelAt(ppu.framebuffer, 44, 10), paletteRgb(NES_PALETTE_RGB, RED), 'sprite still visible during toggle delay');
    assert.deepEqual(pixelAt(ppu.framebuffer, 46, 10), paletteRgb(NES_PALETTE_RGB, RED), 'fourth delayed pixel boundary');
    assert.deepEqual(pixelAt(ppu.framebuffer, 47, 10), paletteRgb(NES_PALETTE_RGB, BLUE), 'sprites disabled after 4 dots');
    assert.deepEqual(pixelAt(ppu.framebuffer, 52, 10), paletteRgb(NES_PALETTE_RGB, BLUE));
    ppu.writeReg(1, 0x1e); // sprites back on at dot 54
    ppu.stepDots(9); // dots 54..62 -> x=53..61
    assert.deepEqual(pixelAt(ppu.framebuffer, 53, 10), paletteRgb(NES_PALETTE_RGB, BLUE), 'no sprite at x=53');
    assert.deepEqual(pixelAt(ppu.framebuffer, 59, 10), paletteRgb(NES_PALETTE_RGB, BLUE), 'no sprite at x=59');
    assert.deepEqual(pixelAt(ppu.framebuffer, 60, 10), paletteRgb(NES_PALETTE_RGB, RED), 'second sprite returns at x=60');
    assert.deepEqual(pixelAt(ppu.framebuffer, 43, 10), paletteRgb(NES_PALETTE_RGB, RED), 'earlier pixels untouched');
  }
});

test('PPU Round 9: emphasis bits tint RGB output and combine with greyscale', () => {
  const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
  writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0xff)); // palette 0 colour 3 = blue $12
  writePalette(ppu, [BLACK, WHITE, RED, BLUE]);
  fillNametable(ppu, 0x2000, 1);
  ppu.writeReg(0, 0x00);
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 0);

  const expected = (rgb, emphasis, colorIndex = BLUE) => {
    let [r, g, b] = rgb;
    if ((colorIndex & 0x0f) <= 0x0d) {
      if (emphasis & 1) {
        g *= 0.84;
        b *= 0.84;
      }
      if (emphasis & 2) {
        r *= 0.84;
        b *= 0.84;
      }
      if (emphasis & 4) {
        r *= 0.84;
        g *= 0.84;
      }
    }
    return [Math.trunc(r), Math.trunc(g), Math.trunc(b), 255];
  };

  const blue = paletteRgb(NES_PALETTE_RGB, BLUE);
  for (const [mask, emphasis] of [
    [0x0a, 0],
    [0x2a, 1],
    [0x4a, 2],
    [0x8a, 4],
    [0xea, 7],
  ]) {
    ppu.writeReg(1, mask);
    ppu.renderScanline(0);
    assert.deepEqual(
      pixelAt(ppu.framebuffer, 0, 0),
      expected(blue, emphasis),
      `emphasis mask $${mask.toString(16)}`,
    );
  }

  // Greyscale maps blue $12 to grey $10 first; red emphasis then tints it.
  const grey = paletteRgb(NES_PALETTE_RGB, 0x10);
  ppu.writeReg(1, 0x2b); // grayscale + red emphasis + BG
  ppu.renderScanline(0);
  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), expected(grey, 1, 0x10), 'greyscale and emphasis are independent');
});
