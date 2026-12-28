import test from 'node:test';
import assert from 'node:assert/strict';
import { NES_PALETTE_RGB, Ppu } from '../../systems/nes/Ppu.js';
import { PAL_TIMING, DENDY_TIMING } from '../../systems/nes/Timing.js';
import { createPpuFixture, paletteRgb, pixelAt, writeChrTile, writeVramViaPpu } from '../helpers/fixtures.js';

const BLACK = 0x0f;
const WHITE = 0x30;
const RED = 0x16;
const BLUE = 0x12;
const GREEN = 0x2a;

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
  assert.equal(ppu.scanline, 0);
  assert.equal(ppu.dot, 0);
}

function setSprite(ppu, index, y, tile, attr, x) {
  ppu.oam[index * 4] = y;
  ppu.oam[index * 4 + 1] = tile;
  ppu.oam[index * 4 + 2] = attr;
  ppu.oam[index * 4 + 3] = x;
}

test('Round 10 PPU pipeline: fetch cycle, shift/reload order and end-of-line prefetch', () => {
  const { ppu, chr, mapper } = createPpuFixture({ mirroring: 'vertical' });
  // Distinct tile bitplanes so the prefetched bytes can be identified.
  writeChrTile(chr, 1, new Array(8).fill(0xaa), new Array(8).fill(0x55));
  writeChrTile(chr, 2, new Array(8).fill(0xcc), new Array(8).fill(0x33));
  writeChrTile(chr, 3, new Array(8).fill(0xf0), new Array(8).fill(0x0f));
  writePalette(ppu, [BLACK, WHITE, RED, BLUE]);
  for (let x = 0; x < 32; x++) ppu.ppuBusWrite(0x2000 + x, (x % 3) + 1);
  for (let i = 0; i < 64; i++) ppu.ppuBusWrite(0x23c0 + i, 0);

  const reads = [];
  const ntReads = [];
  const baseRead = mapper.ppuRead;
  mapper.ppuRead = (address, context) => {
    reads.push({ address, context, dot: ppu.dot, scanline: ppu.scanline });
    return baseRead(address, context);
  };
  mapper.ppuReadNametable = (address, context) => {
    ntReads.push({ address, context, dot: ppu.dot, scanline: ppu.scanline });
    return ppu.vram[ppu.ntIndex(address)];
  };

  ppu.writeReg(0, 0x08); // sprite patterns at $1000, background at $0000, 8x8
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 0);
  ppu.writeReg(1, 0x1e);
  warmUp(ppu);

  // Prefetch during dots 321-336 of the pre-render line loaded tiles 1 and 2.
  assert.equal(ppu.bgShiftLow, (0xaa << 8) | 0xcc, 'low bitplane shifters hold prefetched tiles 1 and 2');
  assert.equal(ppu.bgShiftHigh, (0x55 << 8) | 0x33, 'high bitplane shifters hold prefetched tiles 1 and 2');
  assert.equal(ppu.fetchTileLow, 0xcc, 'dot 337 reload loaded the second prefetched low byte');
  assert.equal(ppu.fetchTileHigh, 0x33);

  reads.length = 0;
  ntReads.length = 0;
  ppu.stepDots(341); // process the complete scanline 0

  const bgReads = reads.filter((r) => r.address < 0x1000);
  const spriteReads = reads.filter((r) => r.address >= 0x1000);
  assert.equal(bgReads.length, 68, '32 visible tiles * 2 + 2 prefetched tiles * 2 pattern reads');
  assert.equal(spriteReads.length, 16, 'eight sprite slots fetch low and high pattern bytes');
  assert.deepEqual(
    bgReads.slice(0, 8).map((r) => r.dot),
    [5, 7, 13, 15, 21, 23, 29, 31],
    'background pattern fetches complete on dots 5/7 of every 8-dot fetch cycle',
  );
  assert.deepEqual(
    bgReads.slice(-4).map((r) => r.dot),
    [325, 327, 333, 335],
    'prefetch fetches tile 1 and tile 2 on dots 321-336',
  );
  assert.deepEqual(
    spriteReads.map((r) => r.dot),
    [261, 263, 269, 271, 277, 279, 285, 287, 293, 295, 301, 303, 309, 311, 317, 319],
    'sprite low/high pattern reads happen on dots +4 and +6 of each 8-dot slot',
  );
  // Pattern read contexts: background is non-sprite, sprite reads are sprite reads.
  assert.equal(bgReads.every((r) => r.context.sprite === false), true);
  assert.equal(spriteReads.every((r) => r.context.sprite === true), true);

  // Nametable dummy fetches at dots 337 and 339 (two reads of tile 3's NT byte).
  const dummy = ntReads.filter((r) => r.dot === 337 || r.dot === 339);
  assert.deepEqual(dummy.map((r) => r.dot), [337, 339]);
  assert.equal(dummy.every((r) => r.context.rendering === true && r.context.sprite === false), true);
  assert.equal(dummy[0].address, dummy[1].address, 'both dummy fetch the same nametable byte');

  // Shift registers shift constant 0 in the low plane and constant 1 in the high plane.
  ppu.bgShiftLow = 0;
  ppu.bgShiftHigh = 0;
  ppu.atShiftLow = 0;
  ppu.atShiftHigh = 0;
  for (let i = 0; i < 16; i++) ppu.shiftBackground();
  assert.equal(ppu.bgShiftLow, 0);
  assert.equal(ppu.bgShiftHigh, 0xffff);
  assert.equal(ppu.atShiftLow, 0);
  assert.equal(ppu.atShiftHigh, 0);
});

test('Round 10 PPU pipeline: dot 257 reload and prefetch produce exact pixels on the next scanline', () => {
  const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
  // Tile 1: leftmost pixel opaque colour 1 (0x80 low). Tile 2: rightmost pixel colour 2 (0x01 high).
  writeChrTile(chr, 1, [0x80, 0, 0, 0, 0, 0, 0, 0], new Array(8).fill(0));
  writeChrTile(chr, 2, new Array(8).fill(0), [0x01, 0, 0, 0, 0, 0, 0, 0]);
  writeChrTile(chr, 3, [0x80, 0, 0, 0, 0, 0, 0, 0], new Array(8).fill(0));
  writePalette(ppu, [BLACK, WHITE, RED, BLUE]);
  for (let col = 0; col < 32; col++) ppu.ppuBusWrite(0x2000 + col, (col % 3) + 1);
  for (let i = 0; i < 64; i++) ppu.ppuBusWrite(0x23c0 + i, 0);
  ppu.writeReg(0, 0x00);
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 0);
  ppu.writeReg(1, 0x0a);
  warmUp(ppu);

  // Line 0 starts at dot 0: the first two prefetched tiles are ready in the
  // shifter high/low bytes (tile 1 has low plane $80, tile 2 high plane $01).
  assert.equal(ppu.scanline, 0);
  assert.equal(ppu.dot, 0);
  assert.equal(ppu.bgShiftLow, 0x8000, 'tile 1 low plane in the high byte, tile 2 low plane in the low byte');
  assert.equal(ppu.bgShiftHigh, 0x0001, 'tile 2 high plane rightmost pixel ($01)');

  ppu.stepDots(1); // dot 0 idle
  ppu.stepDots(1); // dot 1 -> pixel x=0 of tile 1
  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), paletteRgb(NES_PALETTE_RGB, WHITE));
  ppu.stepDots(7); // dots 2..8 -> pixels x=1..7 (tile 1)
  for (let x = 1; x < 8; x++) {
    assert.deepEqual(pixelAt(ppu.framebuffer, x, 0), paletteRgb(NES_PALETTE_RGB, BLACK), `x=${x}`);
  }
  ppu.stepDots(1); // dot 9 -> pixel x=8 from tile 2 (first pixel transparent)
  assert.deepEqual(pixelAt(ppu.framebuffer, 8, 0), paletteRgb(NES_PALETTE_RGB, BLACK), 'tile 2 left pixel empty');
  ppu.stepDots(7); // dots 10..16 -> x=9..15; x=15 is tile 2 right pixel colour 2
  assert.deepEqual(pixelAt(ppu.framebuffer, 15, 0), paletteRgb(NES_PALETTE_RGB, RED), 'tile 2 right pixel colour 2');
  ppu.stepDots(1); // dot 17 -> x=16 tile 3 left pixel colour 1
  assert.deepEqual(pixelAt(ppu.framebuffer, 16, 0), paletteRgb(NES_PALETTE_RGB, WHITE), 'tile 3 left pixel colour 1');
});

test('Round 10 PPU sprite 0 hit: exact dot with priority, 8x16 flip and left clipping', () => {
  const scene = (attr, x, tileAttrMask = 0x1e) => {
    const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
    writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0xff)); // opaque BG colour 3
    // 8x16 sprite pair at table $0000: tile $10 top row has first two pixels transparent;
    // tile $11 bottom row is solid colour 2.
    writeChrTile(chr, 0x10, [0x3f, 0, 0, 0, 0, 0, 0, 0], new Array(8).fill(0));
    writeChrTile(chr, 0x11, new Array(8).fill(0), new Array(8).fill(0xff));
    writePalette(ppu, [BLACK, WHITE, RED, BLUE]);
    writeVramViaPpu(ppu, 0x3f10, [BLACK, RED, GREEN, BLUE]);
    ppu.writeReg(6, 0x00);
    ppu.writeReg(6, 0x00);
    fillNametable(ppu, 0x2000, 1);
    ppu.oam.fill(0xff);
    setSprite(ppu, 0, 9, 0x10, attr, x);
    ppu.writeReg(0, 0x20); // 8x16 mode
    ppu.writeReg(5, 0);
    ppu.writeReg(5, 0);
    ppu.writeReg(1, tileAttrMask);
    warmUp(ppu);
    ppu.stepDots(10 * 341);
    return ppu;
  };

  // Opaque sprite 0 pixels start at x=22 (dx=2); hit must occur on dot 23 after no hit at x=21.
  let ppu = scene(0x00, 20);
  assert.equal(ppu.status & 0x40, 0);
  ppu.stepDots(23); // dots 0..22 -> pixels x=0..21, no opaque overlap yet
  assert.equal(ppu.status & 0x40, 0, 'no hit before x=22');
  ppu.stepDots(1); // dot 23 -> pixel x=22 opaque sprite over opaque BG
  assert.ok(ppu.status & 0x40, 'hit set on the exact dot x+1 = 23');
  assert.deepEqual(pixelAt(ppu.framebuffer, 22, 10), paletteRgb(NES_PALETTE_RGB, RED));

  // Behind-background priority still hits.
  ppu = scene(0x20, 20); // behind BG
  ppu.stepDots(23);
  assert.equal(ppu.status & 0x40, 0, 'behind-BG sprite still transparent at x=21');
  ppu.stepDots(1);
  assert.ok(ppu.status & 0x40, 'behind-BG sprite 0 hits at x=22');

  // Vertical flip moves the solid bottom half to the top line: opaque at x=20 (dot 21).
  ppu = scene(0x80, 20);
  ppu.stepDots(20); // dots 0..19 -> x=0..18
  assert.equal(ppu.status & 0x40, 0, 'no hit before flipped sprite pixel');
  ppu.stepDots(1); // dot 20 -> x=19 left of sprite
  assert.equal(ppu.status & 0x40, 0);
  ppu.stepDots(1); // dot 21 -> x=20 opaque flipped pixel
  assert.ok(ppu.status & 0x40, 'flipped 8x16 sprite 0 hits at x=20 dot 21');

  // Left clip: only background left clipped (mask $1c) hides BG at x<8, so no hit until x=8.
  ppu = scene(0x00, 2, 0x1c);
  ppu.stepDots(9); // dots 0..8 -> pixels x=0..7
  assert.equal(ppu.status & 0x40, 0, 'no hit while background is clipped on the left');
  ppu.stepDots(1); // dot 9 -> x=8
  assert.ok(ppu.status & 0x40, 'first possible hit at x=8');

  // X=255 never sets the flag even though the opaque pixel is drawn
  // (horizontal flip moves the opaque pixel to dx=0).
  ppu = scene(0x40, 255);
  ppu.stepDots(257); // dot 256 -> pixel x=255
  assert.deepEqual(pixelAt(ppu.framebuffer, 255, 10), paletteRgb(NES_PALETTE_RGB, RED));
  assert.equal(ppu.status & 0x40, 0, 'no sprite 0 hit at x=255');
});

test('Round 10 PPU: post-overflow OAM realignment consumes 3 continuation bytes and saves state', () => {
  const { ppu } = createPpuFixture({ mirroring: 'vertical' });
  ppu.oam.fill(0xff);
  // Nine sprites on the next line; overflow triggers on the correct Y byte (m=0).
  for (let i = 0; i < 9; i++) setSprite(ppu, i, 49, 5, 0, 8 + i * 16);
  ppu.writeReg(0, 0x00);
  ppu.writeReg(1, 0x1e);
  warmUp(ppu);
  ppu.scanline = 49;
  ppu.dot = 65;
  ppu.secondary = [];
  ppu.evalIndex = 0;
  ppu.evalSlots = 0;
  ppu.evalM = 0;
  ppu.evalByte = 0;
  ppu.evalDone = false;
  ppu.evalOverflow = false;
  ppu.evalOverflowRemaining = 0;

  // Dots 65..127 fill the eight sprites: four 2-dot ticks (Y, tile, attr, X)
  // per in-range sprite. Dot 65..66 only copies Y into slot 0.
  ppu.stepDots(2); // dots 65..66
  assert.equal(ppu.secondary.length, 1, 'slot 0 allocated on the Y tick');
  assert.equal(ppu.evalByte, 1, 'tile/attr/X follow on later ticks');
  assert.equal(ppu.secondary[0].tile, 0);
  ppu.stepDots(6); // dots 67..72: tile, attr and X copied
  assert.equal(ppu.secondary.length, 1);
  assert.equal(ppu.secondary[0].tile, 5);
  assert.equal(ppu.secondary[0].x, 8);
  assert.equal(ppu.evalSlots, 1);
  ppu.stepDots(56); // dots 73..128: seven more complete sprites
  assert.equal(ppu.secondary.length, 8);
  assert.equal(ppu.evalIndex, 8);
  assert.equal(ppu.evalM, 0);
  assert.equal(ppu.evalByte, 0);
  assert.equal(ppu.status & 0x20, 0, 'eight sprites do not overflow');
  ppu.stepDots(2); // dots 129..130: Y of sprite 8 checked, in range -> overflow
  assert.ok(ppu.status & 0x20, 'overflow flag set on the ninth in-range Y at dot 129');
  assert.equal(ppu.evalOverflow, true);
  assert.equal(ppu.evalOverflowRemaining, 3);
  assert.equal(ppu.evalM, 1, 'pointer advanced past the triggering Y byte');
  assert.equal(ppu.evalIndex, 8);
  assert.equal(ppu.evalDone, false);

  // Save state in the middle of the post-overflow realignment.
  const state = ppu.saveState();
  assert.equal(state.evalOverflow, true);
  assert.equal(state.evalOverflowRemaining, 3);
  assert.equal(state.evalOamAddr, 8 * 4 + 1);
  const restored = new Ppu({ mapper: ppu.mapper, mirroring: 'vertical' });
  restored.loadState(state);
  assert.equal(restored.evalOverflow, true);
  assert.equal(restored.evalOverflowRemaining, 3);
  assert.equal(restored.evalIndex, 8);
  assert.equal(restored.evalM, 1);

  // Three continuation evaluation ticks consume tile/attr/X bytes and advance
  // to the Y lane of sprite 9 (evalIndex 9, evalM 0).
  ppu.stepDots(2); // dot 131 -> continuation 1
  assert.equal(ppu.evalOverflowRemaining, 2);
  assert.equal(ppu.evalM, 2);
  ppu.stepDots(2); // dot 133 -> continuation 2
  assert.equal(ppu.evalOverflowRemaining, 1);
  assert.equal(ppu.evalM, 3);
  ppu.stepDots(2); // dot 135 -> continuation 3, wraps m and advances n
  assert.equal(ppu.evalOverflowRemaining, 0);
  assert.equal(ppu.evalOverflow, false);
  assert.equal(ppu.evalDone, true);
  assert.equal(ppu.evalM, 0, 'realigned to the Y lane');
  assert.equal(ppu.evalIndex, 9);
  assert.equal(ppu.evalOamAddr, 9 * 4);
  assert.equal(ppu.secondary.length, 8);

  // The restored copy resumes at dot 83 and reaches the same realigned state.
  restored.stepDots(6); // dots 131..136: the three continuation ticks
  assert.equal(restored.evalDone, true);
  assert.equal(restored.evalOverflow, false);
  assert.equal(restored.evalM, 0);
  assert.equal(restored.evalIndex, 9);
  assert.equal(restored.evalOamAddr, 9 * 4);
});

test('Round 10 PPU: odd-frame skip is NTSC-only, rendering-gated and save-state safe', () => {
  // Reference frame length helper.
  const frameLength = (ppu) => {
    const f = ppu.frame;
    let dots = 0;
    while (ppu.frame === f) {
      ppu.tick();
      dots++;
    }
    return dots;
  };

  const { ppu } = createPpuFixture();
  ppu.stepDots(341 * 262); // frame 0 -> frame 1, oddFrame true, rendering off
  assert.equal(ppu.oddFrame, true);
  assert.equal(frameLength(ppu), 341 * 262, 'rendering disabled: odd frame not shortened');
  assert.equal(ppu.oddFrame, false);
  assert.equal(frameLength(ppu), 341 * 262, 'rendering disabled: next rendered-odd candidate not shortened');
  assert.equal(ppu.oddFrame, true);
  ppu.writeReg(1, 0x08); // background enabled on an odd frame
  assert.equal(ppu.oddFrame, true);
  assert.equal(frameLength(ppu), 341 * 262 - 1, 'odd rendered frame is one dot shorter');
  assert.equal(ppu.oddFrame, false);
  assert.equal(frameLength(ppu), 341 * 262, 'even rendered frame is full length');

  // Exact jump from pre-render (scanline 261) dot 339 to line 0 dot 0.
  ppu.scanline = 261;
  ppu.dot = 339;
  ppu.oddFrame = true;
  ppu.writeReg(1, 0x08);
  const frame = ppu.frame;
  ppu.tick(); // process dot 339 -> skips dot 340
  assert.equal(ppu.scanline, 0);
  assert.equal(ppu.dot, 0);
  assert.equal(ppu.frame, frame + 1);
  assert.equal(ppu.oddFrame, false);

  // Render toggle delay: disabling on dot 339 is too late (bits take effect
  // 4 dots later), so this odd frame still skips. Disabling at dot 335 and
  // letting the delay expire before dot 339 disables rendering in time.
  ppu.scanline = 261;
  ppu.dot = 339;
  ppu.oddFrame = true;
  ppu.writeReg(1, 0x00);
  const beforeLateSkip = ppu.frame;
  ppu.tick(); // dot 339 processed with old rendering bits -> skip to (0,0)
  assert.equal(ppu.scanline, 0);
  assert.equal(ppu.dot, 0);
  assert.equal(ppu.frame, beforeLateSkip + 1);
  assert.equal(ppu.oddFrame, false);

  ppu.scanline = 261;
  ppu.dot = 335;
  ppu.oddFrame = true;
  ppu.writeReg(1, 0x00);
  ppu.stepDots(6); // dots 335-340: delay expires at dot 338, no odd skip
  assert.equal(ppu.scanline, 0);
  assert.equal(ppu.dot, 0);
  assert.equal(ppu.oddFrame, false, 'no skip when rendering is off for dot 340');
  assert.equal(ppu.frame, beforeLateSkip + 2);

  // Save state keeps oddFrame.
  ppu.oddFrame = true;
  const snapshot = ppu.saveState();
  const fresh = new Ppu({ mapper: ppu.mapper, mirroring: ppu.mirroring });
  fresh.loadState(snapshot);
  assert.equal(fresh.oddFrame, true);

  // PAL and Dendy never use the odd-frame skip.
  for (const timing of [PAL_TIMING, DENDY_TIMING]) {
    const p = new Ppu({ mapper: ppu.mapper, mirroring: 'vertical', timing });
    p.oddFrame = true;
    p.scanline = timing.scanlinesPerFrame - 1;
    p.dot = 339;
    p.writeReg(1, 0x08);
    p.tick();
    assert.equal(p.scanline, timing.scanlinesPerFrame - 1);
    assert.equal(p.dot, 340, `${timing.name}: full 341 dots on pre-render line`);
    p.tick();
    assert.equal(p.scanline, 0);
    assert.equal(p.dot, 0);
    assert.equal(p.frame, 1);
    assert.equal(p.oddFrame, false);
  }
});

test('Round 10 PPU open bus: $2002, write-only registers, $2007 palette and rendering-time $2004', () => {
  const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
  writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0xff));
  writePalette(ppu, [BLACK, WHITE, RED, BLUE]);
  ppu.paletteWrite(0x3f01, RED); // palette RAM value $16 for open-bus/greyscale checks

  // Any write drives the PPU data-bus latch; reads of write-only registers
  // (and $2002's low five bits) return it without changing it.
  ppu.writeReg(5, 0x15);
  assert.equal(ppu.openBus, 0x15);
  for (const reg of [0, 1, 3, 5, 6]) {
    assert.equal(ppu.readReg(reg), 0x15, `$${0x2000 + reg} reads open bus`);
    assert.equal(ppu.openBus, 0x15, 'reading a write-only register does not change the latch');
  }
  ppu.status = 0xa0; // vblank + sprite overflow
  assert.equal(ppu.readReg(2), 0xa0 | 0x15);
  assert.equal(ppu.status & 0x80, 0, '$2002 read clears vblank');
  assert.equal(ppu.openBus, 0xa0 | 0x15, '$2002 read drives its result onto the latch');
  // Second read: low 5 bits come from the previous result's low bits.
  ppu.status = 0x60;
  assert.equal(ppu.readReg(2), 0x60 | (0x15 & 0x1f));
  ppu.peekReg(2);

  // OAMDATA read updates the latch with the OAM byte.
  ppu.oamAddr = 3;
  ppu.oam[3] = 0x9c;
  assert.equal(ppu.readReg(4), 0x9c);
  assert.equal(ppu.openBus, 0x9c);

  // Palette $2007 reads return the top two bits from open bus.
  ppu.writeReg(6, 0x3f);
  ppu.writeReg(6, 0x01);
  ppu.openBus = 0xc0;
  assert.equal(ppu.readReg(7), 0xc0 | RED, 'palette read returns open-bus top bits | palette value');
  assert.equal(ppu.openBus, 0xc0 | RED);
  // Greyscale applies before merging open bus top bits.
  ppu.writeReg(1, 0x01);
  ppu.writeReg(6, 0x3f);
  ppu.writeReg(6, 0x01);
  ppu.openBus = 0x80;
  assert.equal(ppu.readReg(7), 0x80 | (RED & 0x30));
  ppu.writeReg(1, 0x00);

  // Rendering-time $2004 reads expose the internal OAM bus.
  ppu.writeReg(6, 0);
  ppu.writeReg(6, 0);
  fillNametable(ppu, 0x2000, 1);
  ppu.writeReg(0, 0x00);
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 0);
  ppu.writeReg(1, 0x1e);
  warmUp(ppu); // frame 1, scanline 0 dot 0, rendering enabled
  ppu.stepDots(10); // dots 1..10, inside the secondary-OAM clear window
  ppu.dot = 10;
  assert.equal(ppu.readReg(4), 0xff, 'dots 1-64 expose the $FF secondary-OAM clear');
  // Dots 257-320 expose secondary-OAM bytes of the fetched sprite slot.
  ppu.oam.fill(0xff);
  setSprite(ppu, 0, 9, 1, 0, 20);
  ppu.secondary = [{ index: 0, y: 9, tile: 1, attr: 0, x: 20, row: 0 }];
  ppu.scanline = 10;
  ppu.dot = 257;
  assert.equal(ppu.readReg(4), 9, 'sprite fetch byte 0 is Y');
  assert.equal(ppu.peekReg(4), 9);
  ppu.dot = 258;
  assert.equal(ppu.readReg(4), 1, 'sprite fetch byte 1 is tile');
  ppu.dot = 259;
  assert.equal(ppu.readReg(4), 0, 'sprite fetch byte 2 is attribute');
  ppu.dot = 260;
  assert.equal(ppu.readReg(4), 20, 'sprite fetch byte 3 is X');
  ppu.dot = 261;
  assert.equal(ppu.readReg(4), 20, 'remaining sprite fetch dots read X again');
});

test('Round 10 PPU: grayscale masks palette reads/values and emphasis uses measured 0.84 attenuation', () => {
  const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
  writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0xff)); // colour 3 -> blue $12
  writePalette(ppu, [BLACK, WHITE, RED, BLUE]);
  fillNametable(ppu, 0x2000, 1);
  ppu.writeReg(0, 0x00);
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 0);

  // Greyscale is an AND $30 on the palette index, underlying RAM is preserved.
  ppu.writeReg(1, 0x01);
  ppu.paletteWrite(0x3f01, 0x35);
  assert.equal(ppu.paletteRead(0x3f01), 0x30);
  assert.equal(ppu.palette[1], 0x35, 'palette RAM keeps the unmasked value');
  ppu.writeReg(1, 0x00);
  assert.equal(ppu.paletteRead(0x3f01), 0x35);

  const blue = paletteRgb(NES_PALETTE_RGB, BLUE); // [66, 64, 255]
  const attenuate = (rgb, emphasis) => {
    let [r, g, b] = rgb;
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
    return [Math.trunc(r), Math.trunc(g), Math.trunc(b), 255];
  };

  for (let emphasis = 0; emphasis < 8; emphasis++) {
    ppu.writeReg(1, 0x0a | (emphasis << 5));
    ppu.renderScanline(0);
    assert.deepEqual(
      pixelAt(ppu.framebuffer, 0, 0),
      attenuate(blue, emphasis),
      `emphasis ${emphasis.toString(2)}`,
    );
  }
  // Explicit numbers for the four basic masks: non-emphasized channels * 0.84.
  ppu.writeReg(1, 0x2a);
  ppu.renderScanline(0);
  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), [66, 53, 214, 255], 'red emphasis darkens G/B by 0.84');
  ppu.writeReg(1, 0xea);
  ppu.renderScanline(0);
  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), attenuate(blue, 7), 'all three bits attenuate cumulatively');

  // Columns $xE/$xF are unaffected by emphasis; $0D/$1D are affected.
  ppu.writeReg(1, 0xea);
  assert.deepEqual(ppu.applyEmphasis(200, 150, 100, 0x1e), [200, 150, 100], '$1E column unaffected');
  assert.deepEqual(ppu.applyEmphasis(200, 150, 100, 0x1f), [200, 150, 100], '$1F column unaffected');
  assert.deepEqual(ppu.applyEmphasis(200, 150, 100, 0x1d), attenuate([200, 150, 100], 7).slice(0, 3), '$1D affected');
  assert.equal(ppu.applyEmphasis(255, 255, 255, 0x30).every((v) => v === Math.trunc(255 * 0.84 * 0.84)), true);

  // Greyscale + emphasis are independent: blue $12 -> grey $10, then red emphasis attenuates G/B.
  ppu.writeReg(1, 0x2b);
  ppu.renderScanline(0);
  const grey10 = paletteRgb(NES_PALETTE_RGB, 0x10);
  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), attenuate(grey10, 1), 'greyscale first, emphasis second');

  // PAL and Dendy swap PPUMASK bits 5 and 6 (red <-> green emphasis).
  const palPpu = new Ppu({ mapper: ppu.mapper, mirroring: 'vertical', timing: PAL_TIMING });
  palPpu.mask = 0x20; // NTSC red emphasis = PAL green emphasis
  assert.deepEqual(palPpu.applyEmphasis(66, 64, 255, BLUE), attenuate(blue, 2).slice(0, 3), 'PAL bit 5 is green emphasis');
  palPpu.mask = 0x40;
  assert.deepEqual(palPpu.applyEmphasis(66, 64, 255, BLUE), attenuate(blue, 1).slice(0, 3), 'PAL bit 6 is red emphasis');
});

test('Round 10 PPU: palette RAM mirroring for CPU $2007, rendering and save state', () => {
  const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
  writeChrTile(chr, 1, new Array(8).fill(0x00), new Array(8).fill(0x00)); // transparent tile 1
  // Sprite palette entry 0 ($3F10) mirrors backdrop $3F00.
  writeVramViaPpu(ppu, 0x3f10, [0x16]);
  assert.equal(ppu.paletteRead(0x3f00), 0x16);
  assert.equal(ppu.paletteRead(0x3f10), 0x16);
  // $3F14/$18/$1C mirror $3F04/$08/$0C in both directions.
  for (const [mirror, base] of [[0x3f14, 0x3f04], [0x3f18, 0x3f08], [0x3f1c, 0x3f0c]]) {
    ppu.writeReg(6, mirror >> 8);
    ppu.writeReg(6, mirror & 0xff);
    ppu.writeReg(7, 0x21);
    assert.equal(ppu.paletteRead(base), 0x21);
    ppu.writeReg(6, base >> 8);
    ppu.writeReg(6, base & 0xff);
    ppu.writeReg(7, 0x05);
    assert.equal(ppu.paletteRead(mirror), 0x05);
    assert.equal(ppu.paletteRead(base + 0x20), 0x05, 'palette repeats every 32 bytes through $3FFF');
  }
  // Non-transparent entries stay distinct.
  ppu.paletteWrite(0x3f01, 0x11);
  ppu.paletteWrite(0x3f11, 0x22);
  assert.notEqual(ppu.paletteRead(0x3f01), ppu.paletteRead(0x3f11));

  // Full $3F00-$3FFF mirroring on CPU reads/writes.
  ppu.writeReg(6, 0x3f);
  ppu.writeReg(6, 0x25); // $3F25 -> index $05
  ppu.writeReg(7, 0x2a);
  assert.equal(ppu.paletteRead(0x3f05), 0x2a);
  assert.equal(ppu.paletteRead(0x3f45), 0x2a, '$3F45 mirrors $3F05');
  ppu.writeReg(6, 0x3f);
  ppu.writeReg(6, 0x05);
  ppu.openBus = 0;
  assert.equal(ppu.readReg(7), 0x2a, 'immediate palette read at $3F05');
  ppu.writeReg(6, 0x3f);
  ppu.writeReg(6, 0x45);
  ppu.openBus = 0;
  assert.equal(ppu.readReg(7), 0x2a, 'immediate palette read at $3F45 mirror');

  // Rendering uses the mirrored backdrop written through $3F10.
  ppu.writeReg(6, 0x3f);
  ppu.writeReg(6, 0x10);
  ppu.writeReg(7, RED);
  ppu.writeReg(6, 0x00);
  ppu.writeReg(6, 0x00);
  ppu.ppuBusWrite(0x2000, 1);
  ppu.writeReg(0, 0x00);
  ppu.writeReg(5, 0);
  ppu.writeReg(5, 0);
  ppu.writeReg(1, 0x0a);
  warmUp(ppu);
  ppu.stepDots(257); // scanline 0, dots 0..256
  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 0), paletteRgb(NES_PALETTE_RGB, RED), 'backdrop shows $3F00/$3F10 mirror');
  ppu.stepDots(341);
  assert.deepEqual(pixelAt(ppu.framebuffer, 0, 1), paletteRgb(NES_PALETTE_RGB, RED), 'backdrop on line 1 too');

  // Save/load preserves palette contents and mirror behavior.
  ppu.paletteWrite(0x3f00, 0x2a);
  const state = ppu.saveState();
  const fresh = new Ppu({ mapper: ppu.mapper, mirroring: 'vertical' });
  fresh.loadState(state);
  assert.equal(fresh.paletteRead(0x3f00), 0x2a);
  assert.equal(fresh.paletteRead(0x3f10), 0x2a, 'mirror survives save state');
  assert.equal(fresh.paletteRead(0x3f20), 0x2a);
});

test('Round 10 PPU: old save states without eval realignment fields load with safe defaults', () => {
  const { ppu } = createPpuFixture();
  const state = ppu.saveState();
  delete state.evalOverflow;
  delete state.evalOverflowRemaining;
  delete state.evalOamAddr;
  const fresh = new Ppu({ mapper: ppu.mapper, mirroring: 'horizontal' });
  fresh.loadState(state);
  assert.equal(fresh.evalOverflow, false);
  assert.equal(fresh.evalOverflowRemaining, 0);
  assert.equal(typeof fresh.evalOamAddr, 'number');
});
