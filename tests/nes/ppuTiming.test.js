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

function setupPpu() {
  const fixture = createPpuFixture({ mirroring: 'vertical' });
  const { ppu, chr } = fixture;
  writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0xff)); // solid 3
  writeChrTile(chr, 2, new Array(8).fill(0xff), new Array(8).fill(0x00)); // solid 1
  writeChrTile(chr, 3, new Array(8).fill(0x00), new Array(8).fill(0xff)); // solid 2
  // Tile 4: only row 5 is colour 1 (for scroll Y checks).
  writeChrTile(chr, 4, [0, 0, 0, 0, 0, 0x80, 0, 0], new Array(8).fill(0));
  writePalette(ppu, [BLACK, WHITE, RED, BLUE]);
  return fixture;
}

function writePalette(ppu, bytes) {
  writeVramViaPpu(ppu, 0x3f00, bytes);
  ppu.writeReg(6, 0x00);
  ppu.writeReg(6, 0x00);
}

/** Fill a nametable (32x30 tiles) with one tile id via the PPU bus. */
function fillNametable(ppu, base, tile) {
  for (let i = 0; i < 960; i++) ppu.ppuBusWrite(base + i, tile);
  for (let i = 0; i < 64; i++) ppu.ppuBusWrite(base + 0x3c0 + i, 0);
}

/** Advance to scanline 0 dot 0 of frame 1 (frame 0 warms up the pipeline). */
function warmUp(ppu) {
  ppu.stepDots(341 * 262);
  assert.equal(ppu.frame, 1);
  assert.equal(ppu.scanline, 0);
  assert.equal(ppu.dot, 0);
}

test('dot pipeline: background pixels and scrolling (fine X, coarse X wrap, fine Y)', () => {
  const { ppu } = setupPpu();
  // NT0: columns 0-15 tile 1 (blue), columns 16-31 tile 2 (white).
  for (let row = 0; row < 30; row++) {
    for (let col = 0; col < 32; col++) ppu.ppuBusWrite(0x2000 + row * 32 + col, col < 16 ? 1 : 2);
  }
  // NT1: all tile 3 (red).
  fillNametable(ppu, 0x2400, 3);

  // No scroll: x=0 is blue, x=127 is blue (last pixel of col 15), x=128 white.
  ppu.writeReg(0, 0x00);
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 0);
  ppu.writeReg(1, 0x0a);
  warmUp(ppu);
  ppu.stepDots(10 * 341 + 257);
  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 10), paletteRgb(NES_PALETTE_RGB, BLUE));
  assert.deepEqual(pixelAt(ppu.framebuffer, 127, 10), paletteRgb(NES_PALETTE_RGB, BLUE));
  assert.deepEqual(pixelAt(ppu.framebuffer, 128, 10), paletteRgb(NES_PALETTE_RGB, WHITE));
  assert.deepEqual(pixelAt(ppu.framebuffer, 255, 10), paletteRgb(NES_PALETTE_RGB, WHITE));

  // Scroll X = 252 (coarse X = 31, fine X = 4): 4 pixels of col 31 (white),
  // then the nametable wraps horizontally into NT1 (red).
  ppu.writeReg(0, 0x00);
  ppu.writeReg(5, 252);
  ppu.writeReg(5, 0);
  ppu.stepDots(341); // settle scroll for the next frame
  // Wait for the next frame so the pre-render line copies t into v.
  const targetFrame = ppu.frame + 1;
  while (ppu.frame < targetFrame) ppu.tick();
  // frame boundary:
  ppu.stepDots(3 * 341 + 257);
  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 3), paletteRgb(NES_PALETTE_RGB, WHITE), 'fine X offset in col 31');
  assert.deepEqual(pixelAt(ppu.framebuffer, 3, 3), paletteRgb(NES_PALETTE_RGB, WHITE));
  assert.deepEqual(pixelAt(ppu.framebuffer, 4, 3), paletteRgb(NES_PALETTE_RGB, RED), 'wraps into NT1');
  assert.deepEqual(pixelAt(ppu.framebuffer, 255, 3), paletteRgb(NES_PALETTE_RGB, RED));

  // Scroll Y = 5: row 0 of tile 4 shows row 5 (colour 1 = white) at x=0.
  fillNametable(ppu, 0x2000, 0);
  fillNametable(ppu, 0x2400, 0);
  ppu.ppuBusWrite(0x2000, 4);
  ppu.writeReg(0, 0x00);
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 5);
  ppu.writeReg(1, 0x0a);
  const frameAfter = ppu.frame + 2;
  while (ppu.frame < frameAfter) ppu.tick();
  ppu.stepDots(257);
  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), paletteRgb(NES_PALETTE_RGB, WHITE), 'fine Y = 5');
  assert.deepEqual(pixelAt(ppu.framebuffer, 8, 0), paletteRgb(NES_PALETTE_RGB, BLACK), 'blank tile');
});

test('mid-scanline mask disable takes effect after the 4-dot rendering toggle delay', () => {
  const { ppu } = setupPpu();
  fillNametable(ppu, 0x2000, 1); // solid blue background
  ppu.writeReg(0, 0x00);
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 0);
  ppu.writeReg(1, 0x0a);
  warmUp(ppu);

  // Advance to scanline 5 dot 80. Dots 1..79 have rendered pixels x=0..78.
  ppu.stepDots(5 * 341 + 80);
  assert.equal(ppu.scanline, 5);
  assert.equal(ppu.dot, 80);
  assert.deepEqual(pixelAt(ppu.framebuffer, 78, 5), paletteRgb(NES_PALETTE_RGB, BLUE), 'rendered before the change');

  ppu.writeReg(1, 0x00); // rendering off in the middle of the scanline
  ppu.stepDots(1); // dot 80 -> pixel x=79: still rendered (delay)
  assert.deepEqual(pixelAt(ppu.framebuffer, 79, 5), paletteRgb(NES_PALETTE_RGB, BLUE), 'delay keeps rendering active');
  ppu.stepDots(2); // dots 81-82 -> x=80,81 still rendered
  assert.deepEqual(pixelAt(ppu.framebuffer, 81, 5), paletteRgb(NES_PALETTE_RGB, BLUE), 'third delayed pixel still rendered');
  ppu.stepDots(1); // dot 83 -> x=82: toggle applies after 4 dots
  assert.deepEqual(pixelAt(ppu.framebuffer, 82, 5), paletteRgb(NES_PALETTE_RGB, BLACK), 'first pixel after the 4-dot toggle delay');
  ppu.stepDots(300);
  assert.deepEqual(pixelAt(ppu.framebuffer, 100, 5), paletteRgb(NES_PALETTE_RGB, BLACK));
  assert.deepEqual(pixelAt(ppu.framebuffer, 78, 5), paletteRgb(NES_PALETTE_RGB, BLUE), 'earlier pixels are untouched');
});

test('mid-scanline $2006 write changes the nametable used for following fetches', () => {
  const { ppu } = setupPpu();
  fillNametable(ppu, 0x2000, 1); // NT0: solid blue
  fillNametable(ppu, 0x2400, 2); // NT1: solid white
  ppu.writeReg(0, 0x00);
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 0);
  ppu.writeReg(1, 0x0a);
  warmUp(ppu);

  // Scanline 5 dot 17 (not a coarse-X increment dot, which would AND-conflict):
  // switch v to nametable 1 mid-scanline.
  ppu.stepDots(5 * 341 + 17);
  ppu.writeReg(6, 0x24);
  ppu.writeReg(6, 0x00);
  ppu.stepDots(341); // finish scanline 5 (and into line 6)
  ppu.stepDots(256); // finish scanline 6

  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 5), paletteRgb(NES_PALETTE_RGB, BLUE), 'start of line 5 is still NT0');
  // The fetch pipeline is a couple of tiles ahead, so the switch appears
  // within the next few tiles of the same scanline.
  let firstWhite = -1;
  for (let x = 0; x < 256; x++) {
    const rgb = pixelAt(ppu.framebuffer, x, 5);
    if (rgb[0] === 255) {
      firstWhite = x;
      break;
    }
  }
  assert.ok(firstWhite >= 8 && firstWhite <= 48, `switch appears mid-scanline (x=${firstWhite})`);
  for (let x = firstWhite; x < 256; x++) {
    assert.deepEqual(pixelAt(ppu.framebuffer, x, 5), paletteRgb(NES_PALETTE_RGB, WHITE), `x=${x}`);
  }
  // After copyHorizontal at dot 257, scanline 6 uses nametable 1 from x=0.
  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 6), paletteRgb(NES_PALETTE_RGB, WHITE));
});

test('sprite 0 hit is set on the exact overlapping dot, not earlier or later', () => {
  const { ppu, chr } = setupPpu();
  writePalette(ppu, [
    BLACK, WHITE, RED, BLUE,
    BLACK, WHITE, RED, BLUE,
    BLACK, WHITE, RED, BLUE,
    BLACK, WHITE, RED, BLUE,
    BLACK, RED, RED, RED, // sprite palette 0: colour 1..3 = red
  ]);
  writeChrTile(chr, 5, new Array(8).fill(0xff), new Array(8).fill(0x00)); // solid colour 1
  fillNametable(ppu, 0x2000, 1); // opaque background everywhere
  // Sprite 0: tile 5 at Y=19 (top line 20), X=100, palette 0.
  ppu.oam.fill(0xff);
  ppu.oam.set([19, 5, 0, 100]);
  ppu.writeReg(0, 0x00);
  ppu.writeReg(1, 0x1e); // BG + sprites, no clipping
  warmUp(ppu);

  // Go to scanline 20 dot 0. Hit flag was cleared on the pre-render line.
  ppu.stepDots(20 * 341);
  assert.equal(ppu.scanline, 20);
  assert.equal(ppu.dot, 0);
  assert.equal(ppu.status & 0x40, 0, 'no hit before line 20');
  ppu.stepDots(100); // processed dots 0..99 -> pixels x=0..98
  assert.equal(ppu.status & 0x40, 0, 'no hit at x=98');
  ppu.stepDots(1); // dot 100 -> pixel x=99 (left of the sprite)
  assert.equal(ppu.status & 0x40, 0, 'no hit at x=99');
  assert.deepEqual(pixelAt(ppu.framebuffer, 99, 20), paletteRgb(NES_PALETTE_RGB, BLUE), 'background at x=99');
  ppu.stepDots(1); // dot 101 -> pixel x=100 (sprite 0 overlaps opaque BG)
  assert.ok(ppu.status & 0x40, 'hit flag set at dot 101 / x=100');
  assert.deepEqual(pixelAt(ppu.framebuffer, 100, 20), paletteRgb(NES_PALETTE_RGB, RED), 'sprite pixel drawn');
  ppu.stepDots(20);
  assert.ok(ppu.status & 0x40, 'hit flag stays set');

  // Left-edge clipping: sprite 0 at X=2 spans pixels x=2..9. With mask
  // $1A (sprites clipped for x < 8) the overlap can only hit at x=8.
  ppu.oam.set([19, 5, 0, 2]);
  ppu.writeReg(1, 0x1a);
  const clippedFrame = ppu.frame + 1;
  while (ppu.frame < clippedFrame) ppu.tick();
  ppu.stepDots(20 * 341 + 9); // processed dots 0..8 -> pixels x=0..7
  assert.equal(ppu.scanline, 20);
  assert.equal(ppu.status & 0x40, 0, 'clipped pixels x=2..7 do not trigger a hit');
  ppu.stepDots(1); // dot 9 -> pixel x=8 (first unclipped sprite pixel)
  assert.ok(ppu.status & 0x40, 'hit at x=8 with sprite-left clipping enabled');

  // With left clipping disabled, the same sprite hits at x=2 (dot 3).
  ppu.writeReg(1, 0x1e);
  const visibleFrame = ppu.frame + 1;
  while (ppu.frame < visibleFrame) ppu.tick();
  ppu.stepDots(20 * 341 + 3); // processed dots 0..2 -> pixel x=2
  assert.equal(ppu.status & 0x40, 0, 'no hit before x=2');
  ppu.stepDots(1); // dot 3 -> pixel x=2? (dot 3 renders x=2; already processed above)
  assert.equal(ppu.scanline, 20);
  assert.ok(ppu.status & 0x40, 'sprite 0 at X=2 hits at dot 3');
});

test('sprite evaluation: 8-sprite limit, overflow flag timing and hidden 9th sprite', () => {
  const { ppu, chr } = setupPpu();
  writePalette(ppu, [BLACK, WHITE, RED, BLUE, BLACK, WHITE, RED, BLUE, BLACK, WHITE, RED, BLUE, BLACK, WHITE, RED, BLUE, BLACK, WHITE, WHITE, WHITE]);
  writeChrTile(chr, 5, new Array(8).fill(0xff), new Array(8).fill(0xff)); // solid colour 3
  fillNametable(ppu, 0x2000, 0); // blank background (backdrop black)
  // Nine sprites on the same line (top line 50), X spaced 16 pixels apart.
  ppu.oam.fill(0xff);
  for (let i = 0; i < 9; i++) {
    ppu.oam.set([49, 5, 0, 8 + i * 16], i * 4);
  }
  ppu.writeReg(0, 0x00);
  ppu.writeReg(1, 0x1e);
  warmUp(ppu);

  // On scanline 49 the PPU evaluates sprites for scanline 50.
  ppu.stepDots(49 * 341 + 60);
  assert.equal(ppu.scanline, 49);
  assert.equal(ppu.status & 0x20, 0, 'evaluation has not started at dot 60');
  ppu.stepDots(70); // dots 60..129: 8 sprites copied (dots 65..127), 9th found at dot 129
  assert.ok(ppu.status & 0x20, 'overflow flag set mid-line during sprite evaluation');
  assert.equal(ppu.secondary.length, 8);

  // Let scanline 50 render, then check the framebuffer row.
  ppu.stepDots(341);
  ppu.stepDots(341);
  for (let i = 0; i < 8; i++) {
    assert.deepEqual(
      pixelAt(ppu.framebuffer, 8 + i * 16, 50),
      paletteRgb(NES_PALETTE_RGB, WHITE),
      `sprite ${i} visible`,
    );
  }
  assert.deepEqual(
    pixelAt(ppu.framebuffer, 8 + 8 * 16, 50),
    paletteRgb(NES_PALETTE_RGB, BLACK),
    '9th sprite is not drawn',
  );

  // Overflow flag is cleared again on the pre-render line dot 1.
  const nextFrame = ppu.frame + 1;
  while (ppu.frame < nextFrame) ppu.tick();
  assert.equal(ppu.status & 0x20, 0, 'cleared at pre-render dot 1');
});

test('scanline 0 never shows sprites; a sprite with OAM Y=0 appears on scanline 1', () => {
  const { ppu, chr } = setupPpu();
  writeChrTile(chr, 5, new Array(8).fill(0xff), new Array(8).fill(0xff));
  writeVramViaPpu(ppu, 0x3f10, [BLACK, WHITE, WHITE, WHITE]); // sprite palette 0
  ppu.writeReg(6, 0x00);
  ppu.writeReg(6, 0x00);
  fillNametable(ppu, 0x2000, 0);
  ppu.oam.fill(0xff);
  ppu.oam.set([0, 5, 0, 30]); // Y=0 -> top line 1
  ppu.writeReg(0, 0x00);
  ppu.writeReg(1, 0x1e);
  warmUp(ppu);
  ppu.stepDots(257 + 341 + 257);
  assert.deepEqual(pixelAt(ppu.framebuffer, 30, 0), paletteRgb(NES_PALETTE_RGB, BLACK), 'no sprites on scanline 0');
  assert.deepEqual(pixelAt(ppu.framebuffer, 30, 1), paletteRgb(NES_PALETTE_RGB, WHITE), 'sprite visible on line 1');
  assert.deepEqual(pixelAt(ppu.framebuffer, 30, 8), paletteRgb(NES_PALETTE_RGB, WHITE), '8x8 sprite row 7');
  assert.deepEqual(pixelAt(ppu.framebuffer, 30, 9), paletteRgb(NES_PALETTE_RGB, BLACK), 'sprite ends after 8 lines');
});

test('NMI edge occurs at scanline 241 dot 1 and the callback commits on dot 2', () => {
  const { ppu } = createPpuFixture();
  let nmiCount = 0;
  ppu.onNmi = () => nmiCount++;
  ppu.writeReg(0, 0x80);
  ppu.stepDots(241 * 341); // scanline 241 dot 0
  assert.equal(ppu.scanline, 241);
  assert.equal(ppu.dot, 0);
  assert.equal(nmiCount, 0);
  ppu.stepDots(1); // process dot 0 -> now at dot 1, still not processed
  assert.equal(ppu.dot, 1);
  assert.equal(nmiCount, 0);
  ppu.tick(); // processes dot 1: vblank set, NMI line low, callback pending through dot 2
  assert.equal(nmiCount, 0, 'dot-2 $2002 read must still be able to suppress the callback');
  assert.equal(ppu.nmiLine, true);
  assert.equal(ppu.nmiCallbackPending, true);
  assert.ok(ppu.status & 0x80);
  ppu.tick(); // processes dot 2: commits the callback
  assert.equal(nmiCount, 1);
});

test('rendering disabled: backlog colour and palette hack work per pixel in the dot pipeline', () => {
  const { ppu } = setupPpu();
  fillNametable(ppu, 0x2000, 1); // would be blue if rendering were on
  ppu.writeReg(0, 0x00);
  ppu.writeReg(1, 0x00);
  warmUp(ppu);
  ppu.stepDots(257);
  assert.deepEqual(pixelAt(ppu.framebuffer, 100, 0), paletteRgb(NES_PALETTE_RGB, BLACK));
  // Point v into palette RAM: every pixel uses the palette-hack colour (white).
  ppu.writeReg(6, 0x3f);
  ppu.writeReg(6, 0x01);
  ppu.stepDots(341 + 257);
  assert.deepEqual(pixelAt(ppu.framebuffer, 100, 1), paletteRgb(NES_PALETTE_RGB, WHITE));
  ppu.writeReg(6, 0x00);
  ppu.writeReg(6, 0x00);
});
