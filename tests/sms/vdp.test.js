import test from 'node:test';
import assert from 'node:assert/strict';
import { Vdp, LINE_IRQ_DELAY_DOTS } from '../../systems/sms/Vdp.js';

const RED = 0xff0000, GREEN = 0x00ff00, BLUE = 0x0000ff, YELLOW = 0xffff00, MAGENTA = 0xff00ff, WHITE = 0xffffff;

function rgb(vdp, x, y) {
  const i = (y * vdp.width + x) * 4;
  const fb = vdp.framebuffer;
  return (fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2];
}

function setupMode4(vdp) {
  vdp.vram.fill(0);
  vdp.cram.fill(0);
  vdp.regs.fill(0);
  vdp.framePending = false;
  vdp.linePending = false;
  vdp.overflowFlag = false;
  vdp.collisionFlag = false;
  vdp.regs[0] = 0x04; // mode 4
  vdp.regs[1] = 0x40; // display on
  vdp.regs[2] = 0xff; // name table $3800
  vdp.regs[3] = 0xff;
  vdp.regs[4] = 0xff;
  vdp.regs[5] = 0xff; // SAT $3F00
  vdp.regs[6] = 0xfb; // sprite pattern base $0000
  vdp.regs[7] = 0x00; // backdrop = sprite palette entry 16
  vdp.regs[8] = 0x00;
  vdp.regs[9] = 0x00;
  vdp.regs[10] = 0xff;
  vdp.cram[0] = 0x00; // transparent/black
  vdp.cram[1] = 0x03; // red
  vdp.cram[2] = 0x0c; // green
  vdp.cram[3] = 0x30; // blue
  vdp.cram[4] = 0x3f; // white
  vdp.cram[16] = 0x30; // backdrop blue
  vdp.cram[17] = 0x0f; // sprite colour 1 yellow
  vdp.cram[18] = 0x33; // sprite colour 2 magenta
  vdp.cram[19] = 0x3f; // sprite colour 3 white
  vdp.scrollYLatch = 0;
}

function setTile(vdp, tile, rowPlanes) {
  for (let row = 0; row < 8; row++) {
    for (let p = 0; p < 4; p++) {
      vdp.vram[tile * 32 + row * 4 + p] = rowPlanes[row] ? rowPlanes[row][p] : 0;
    }
  }
}
function solidTile(vdp, tile, colour, base = 0) {
  for (let row = 0; row < 8; row++) {
    for (let p = 0; p < 4; p++) {
      vdp.vram[(base + tile * 32 + row * 4 + p) & 0x3fff] = (colour >> p) & 1 ? 0xff : 0x00;
    }
  }
}
function setName(vdp, col, row, tile, high = 0, base = 0x3800) {
  const a = base + (row * 32 + col) * 2;
  vdp.vram[a & 0x3fff] = tile & 0xff;
  vdp.vram[(a + 1) & 0x3fff] = high;
}
function setSat(vdp, i, y, x, tile) {
  vdp.vram[0x3f00 + i] = y;
  vdp.vram[0x3f80 + i * 2] = x;
  vdp.vram[0x3f81 + i * 2] = tile;
}

test('VDP: control port commands, VRAM read/write, latches and address wrap', () => {
  const vdp = new Vdp();
  // Register write: first byte value, second byte 1 0 0 0 rrrr
  vdp.writeControl(0x04); vdp.writeControl(0x80);
  assert.equal(vdp.regs[0], 0x04);
  // VRAM write at $0000 (code 1: 01 000000)
  vdp.writeControl(0x00); vdp.writeControl(0x40);
  vdp.writeData(0x11); vdp.writeData(0x22); vdp.writeData(0x33);
  assert.equal(vdp.vram[0], 0x11);
  assert.equal(vdp.vram[1], 0x22);
  assert.equal(vdp.vram[2], 0x33);
  // VRAM read command pre-fills buffer
  vdp.writeControl(0x00); vdp.writeControl(0x00);
  assert.equal(vdp.readData(), 0x11);
  assert.equal(vdp.readData(), 0x22);
  assert.equal(vdp.readData(), 0x33);
  // write to $BE also loads read buffer
  vdp.writeControl(0x10); vdp.writeControl(0x41);
  vdp.writeData(0x77);
  vdp.writeControl(0x10); vdp.writeControl(0x01);
  assert.equal(vdp.readData(), 0x77);
  // Address wraps at 14 bits
  vdp.writeControl(0xff); vdp.writeControl(0x7f); // $3FFF write
  vdp.writeData(0xaa); vdp.writeData(0xbb);
  assert.equal(vdp.vram[0x3fff], 0xaa);
  assert.equal(vdp.vram[0x0000], 0xbb);
  // Command latch cleared by status read
  vdp.writeControl(0x00); // half command
  vdp.readStatus();
  vdp.writeControl(0x60); vdp.writeControl(0x81); // R1 = $60
  assert.equal(vdp.regs[1], 0x60);
  // Command latch cleared by data port access
  vdp.writeControl(0x00);
  vdp.writeControl(0x00); // VRAM read addr 0
  vdp.writeControl(0x00); // half command for write
  vdp.readData(); // clears toggle
  vdp.writeControl(0x55); vdp.writeControl(0x82); // R2 = $55
  assert.equal(vdp.regs[2], 0x55);
  // Invalid register writes ignored
  vdp.writeControl(0x12); vdp.writeControl(0x8f);
  assert.equal(vdp.regs[15], 0);
});

test('VDP: CRAM writes SMS and Game Gear formats', () => {
  const vdp = new Vdp();
  vdp.writeControl(0x00); vdp.writeControl(0xc0); // CRAM write addr 0
  for (let i = 0; i < 32; i++) vdp.writeData(i);
  assert.equal(vdp.cram[0], 0);
  assert.equal(vdp.cram[31], 31);
  assert.equal(vdp.address & 0x1f, 0);
  // Palette decoding SMS %00BBGGRR
  vdp.cram[0] = 0x03; vdp.cram[1] = 0x0c; vdp.cram[2] = 0x30; vdp.cram[3] = 0x3f;
  assert.equal(vdp.colorRGB(0), RED);
  assert.equal(vdp.colorRGB(1), GREEN);
  assert.equal(vdp.colorRGB(2), BLUE);
  assert.equal(vdp.colorRGB(3), WHITE);

  const gg = new Vdp({ model: 'gg' });
  gg.writeControl(0x00); gg.writeControl(0xc0);
  gg.writeData(0x21); // even: G=2, R=1
  gg.writeData(0x03); // odd: B=3
  assert.equal(gg.cram[0], 0x21);
  assert.equal(gg.cram[1], 0x03);
  assert.equal(gg.colorRGB(0), (1 * 17 << 16) | (2 * 17 << 8) | (3 * 17));
  // wrap at 64 bytes
  for (let i = 2; i < 64; i++) gg.writeData(0);
  assert.equal(gg.address & 0x3f, 0);
  gg.writeData(0x0f); gg.writeData(0x00); // index 0 overwritten: R=15,G=0,B=0
  assert.equal(gg.colorRGB(0), 255 << 16);
});

test('VDP: timing, frame length, V/H counters and status', () => {
  const vdp = new Vdp();
  vdp.stepCpuCycles(228);
  assert.equal(vdp.line, 1);
  assert.equal(vdp.dot, 0);
  vdp.reset();
  vdp.stepCpuCycles(59736);
  assert.equal(vdp.frame, 1);
  assert.equal(vdp.line, 0);
  assert.equal(vdp.dot, 0);
  assert.equal(vdp.dotAcc, 0);

  vdp.reset();
  assert.equal(vdp.vCounter(), 0);
  vdp.stepMasterDots(100);
  assert.equal(vdp.dot, 100);
  assert.equal(vdp.hCounter(), 50);
  vdp.stepMasterDots(342 - 100 + (0xdb - 1) * 342);
  assert.equal(vdp.line, 0xdb);
  assert.equal(vdp.vCounter(), 0xd5);

  // Frame/VBlank flag and irq enable
  vdp.reset();
  vdp.writeControl(0x20); vdp.writeControl(0x81); // R1 = $20 (IE0, display off)
  vdp.stepMasterDots(192 * 342); // line 192 reached, startLine not yet called
  assert.equal(vdp.line, 192);
  assert.equal(vdp.framePending, false);
  vdp.stepMasterDots(1); // tick at line 192 dot 0 sets VBlank
  assert.equal(vdp.framePending, true);
  assert.equal(vdp.irqPending(), true);
  assert.equal(vdp.readStatus() & 0x80, 0x80);
  assert.equal(vdp.irqPending(), false);
  assert.equal(vdp.readStatus(), 0x00); // flag was already cleared by the first status read
  assert.equal(vdp.framePending, false);
});

test('VDP: status read clears overflow/collision and line pending', () => {
  const vdp = new Vdp();
  vdp.framePending = true;
  vdp.overflowFlag = true;
  vdp.collisionFlag = true;
  vdp.linePending = true;
  assert.equal(vdp.irqPending(), false);
  const s = vdp.readStatus();
  assert.equal(s & 0xe0, 0xe0);
  assert.equal(vdp.framePending, false);
  assert.equal(vdp.overflowFlag, false);
  assert.equal(vdp.collisionFlag, false);
  assert.equal(vdp.linePending, false);
  assert.equal(vdp.readStatus() & 0xe0, 0);
});

test('VDP: line interrupt counter reload and periodic IRQ', () => {
  const vdp = new Vdp();
  vdp.to = undefined;
  vdp.regs[0] = 0x10; // IE1
  vdp.regs[10] = 3;
  // Advance to start of vblank (line 193 dot 0); counter is reloaded during lines 193..261.
  vdp.stepMasterDots(193 * 342);
  assert.equal(vdp.line, 193);
  vdp.readStatus();
  // Advance to next frame line 0 dot 0: vblank reloaded counter with R10 = 3.
  vdp.stepMasterDots((262 - 193) * 342);
  assert.equal(vdp.line, 0);
  assert.equal(vdp.dot, 0);
  assert.equal(vdp.frame, 1);
  // Lines 0,1,2 decrement 3->2->1->0; line 3 underflows.
  vdp.stepMasterDots(3 * 342);
  assert.equal(vdp.line, 3);
  assert.equal(vdp.dot, 0);
  assert.equal(vdp.lineCounter, 0);
  assert.equal(vdp.linePending, false);
  vdp.stepMasterDots(1); // startLine(3): underflow + reload, IRQ delayed
  assert.equal(vdp.linePending, false);
  assert.equal(vdp.lineIrqCountdown, LINE_IRQ_DELAY_DOTS - 1);
  assert.equal(vdp.lineCounter, 3);
  assert.equal(vdp.irqPending(), false);
  vdp.stepMasterDots(LINE_IRQ_DELAY_DOTS - 1); // IRQ fires near the end of line 3
  assert.equal(vdp.dot, LINE_IRQ_DELAY_DOTS);
  assert.equal(vdp.linePending, true);
  assert.equal(vdp.irqPending(), true);
  vdp.readStatus();
  assert.equal(vdp.linePending, false);
  assert.equal(vdp.irqPending(), false);
  // Next underflow 4 lines later (line 7)
  vdp.stepMasterDots((342 - LINE_IRQ_DELAY_DOTS) + 3 * 342);
  assert.equal(vdp.line, 7);
  assert.equal(vdp.dot, 0);
  vdp.stepMasterDots(1); // startLine(7): underflow, delayed IRQ
  assert.equal(vdp.linePending, false);
  vdp.stepMasterDots(LINE_IRQ_DELAY_DOTS - 1);
  assert.equal(vdp.linePending, true);
  // Disabling IE1 suppresses IRQ even when pending
  vdp.regs[0] = 0x00;
  assert.equal(vdp.irqPending(), false);
});

test('VDP Mode 4: background tiles, attributes, flip, palette select, scroll', () => {
  const vdp = new Vdp();
  setupMode4(vdp);
  setTile(vdp, 1, Array.from({ length: 8 }, () => [0xff, 0, 0, 0])); // solid colour 1
  setTile(vdp, 2, Array.from({ length: 8 }, () => [0xaa, 0, 0, 0])); // alternating 1 / 0
  // tile 6: row 0 colour 1, rows 1..7 empty
  setTile(vdp, 6, Array.from({ length: 8 }, (_, r) => [r === 0 ? 0xff : 0, 0, 0, 0]));
  setName(vdp, 0, 0, 1); // red
  setName(vdp, 1, 0, 2); // alternating
  setName(vdp, 2, 0, 1, 0x08); // CPT=1 -> sprite palette entry 17 (yellow)
  setName(vdp, 3, 0, 2, 0x02); // H-flip
  setName(vdp, 4, 0, 6, 0x04); // V-flip

  vdp.renderLine(0);
  assert.equal(rgb(vdp, 0, 0), RED);
  assert.equal(rgb(vdp, 7, 0), RED);
  assert.equal(rgb(vdp, 8, 0), RED); // bit7 of $AA set
  assert.equal(rgb(vdp, 9, 0), BLUE); // backdrop
  assert.equal(rgb(vdp, 16, 0), YELLOW); // palette select
  assert.equal(rgb(vdp, 24, 0), BLUE); // H-flip: bit0 of $AA = 0
  assert.equal(rgb(vdp, 25, 0), RED);
  assert.equal(rgb(vdp, 26, 0), BLUE);
  assert.equal(rgb(vdp, 32, 0), BLUE); // V-flip on line 0 uses row 7 (empty)
  vdp.renderLine(7);
  assert.equal(rgb(vdp, 32, 7), RED); // row 0

  // Horizontal scroll + wrap
  vdp.regs[8] = 4;
  vdp.renderLine(0);
  assert.equal(rgb(vdp, 0, 0), RED); // col 0, fine 4
  assert.equal(rgb(vdp, 4, 0), RED); // col 1 fine 0 -> bit7=1
  assert.equal(rgb(vdp, 5, 0), BLUE); // col 1 fine 1 -> bit6=0
  vdp.regs[8] = 252;
  vdp.renderLine(0);
  assert.equal(rgb(vdp, 4, 0), RED); // world x 0

  // Vertical scroll is latched once per frame
  const v2 = new Vdp();
  setupMode4(v2);
  setTile(v2, 1, Array.from({ length: 8 }, () => [0xff, 0, 0, 0]));
  setName(v2, 0, 0, 1); // row 0 red, row 1 empty
  v2.regs[9] = 8;
  v2.stepMasterDots(1); // line 0 start latches scroll Y = 8
  assert.equal(v2.scrollYLatch, 8);
  v2.renderLine(0);
  assert.equal(rgb(v2, 0, 0), BLUE);
  v2.regs[9] = 0;
  v2.renderLine(0);
  assert.equal(rgb(v2, 0, 0), BLUE); // still latched
  v2.stepMasterDots(262 * 342 - 1); // to next frame line 0 dot 0
  v2.stepMasterDots(1); // startLine(0) latch new value 0
  assert.equal(v2.scrollYLatch, 0);
  v2.renderLine(0);
  assert.equal(rgb(v2, 0, 0), RED);

  // HScroll lock for rows 0-1, VScroll lock for columns 24-31
  const v3 = new Vdp();
  setupMode4(v3);
  setTile(v3, 1, Array.from({ length: 8 }, () => [0xff, 0, 0, 0]));
  setTile(v3, 2, Array.from({ length: 8 }, () => [0xaa, 0, 0, 0]));
  for (const row of [0, 2]) {
    setName(v3, 0, row, 1);
    setName(v3, 1, row, 2);
  }
  v3.regs[8] = 8;
  v3.regs[0] = 0x44; // M4 + HScroll lock
  v3.renderLine(0);
  assert.equal(rgb(v3, 1, 0), RED); // locked row: uses scrollX=0
  v3.renderLine(16);
  assert.equal(rgb(v3, 1, 16), BLUE); // row 2: scrollX=8 -> col1 fine1 = 0

  const v4 = new Vdp();
  setupMode4(v4);
  setTile(v4, 1, Array.from({ length: 8 }, () => [0xff, 0, 0, 0]));
  setName(v4, 24, 0, 1); // row 0 col 24 red, row 1 col 24 empty
  v4.regs[9] = 8;
  v4.scrollYLatch = 8;
  v4.regs[0] = 0x84; // M4 + VScroll lock
  v4.renderLine(0);
  assert.equal(rgb(v4, 192, 0), RED); // locked column uses scrollY=0
  v4.regs[0] = 0x04; // no lock
  v4.renderLine(0);
  assert.equal(rgb(v4, 192, 0), BLUE);
});

test('VDP Mode 4: sprites (Y+1, priority, left hide, terminator, 8x16, zoom, bit8)', () => {
  // Basic sprite, priority and backdrop
  let vdp = new Vdp();
  setupMode4(vdp);
  setTile(vdp, 1, Array.from({ length: 8 }, () => [0xff, 0, 0, 0]));
  solidTile(vdp, 3, 1);
  setName(vdp, 0, 0, 1); // BG red, priority 0
  setSat(vdp, 0, 0, 0, 3); // Y=0 -> top line 1, X=0, colour 1 yellow
  vdp.renderLine(0);
  assert.equal(rgb(vdp, 0, 0), RED); // sprite not visible yet (Y+1)
  vdp.renderLine(1);
  assert.equal(rgb(vdp, 0, 1), YELLOW);
  assert.equal(rgb(vdp, 7, 1), YELLOW);
  assert.equal(rgb(vdp, 8, 1), BLUE);
  // BG priority bit (entry high bit 4) hides sprite
  setName(vdp, 0, 0, 1, 0x10);
  vdp.renderLine(1);
  assert.equal(rgb(vdp, 0, 1), RED);
  // Leftmost 8 pixels hidden (reg0 bit5)
  vdp.regs[0] = 0x24;
  vdp.renderLine(0);
  assert.equal(rgb(vdp, 0, 0), BLUE);
  setName(vdp, 1, 0, 1, 0);
  vdp.renderLine(0);
  assert.equal(rgb(vdp, 8, 0), RED);

  // SAT terminator $D0 stops sprite list in 192-line mode
  vdp = new Vdp();
  setupMode4(vdp);
  solidTile(vdp, 3, 1);
  setSat(vdp, 0, 0xd0, 0, 3);
  setSat(vdp, 1, 20, 10, 3); // top line 21
  vdp.renderLine(21);
  assert.equal(rgb(vdp, 10, 21), BLUE);
  assert.equal(vdp.overflowFlag, false);

  // 8x8 sprite tile bit 8 via R6 bit 2 ($2000 pattern base)
  vdp = new Vdp();
  setupMode4(vdp);
  vdp.regs[6] = 0x04;
  solidTile(vdp, 3, 1, 0x2000);
  setSat(vdp, 0, 9, 10, 3);
  vdp.renderLine(10);
  assert.equal(rgb(vdp, 10, 10), YELLOW);
  assert.equal(rgb(vdp, 17, 10), YELLOW);
  assert.equal(rgb(vdp, 18, 10), BLUE);

  // 8x16 sprites ignore tile bit 0 (tiles 4 and 5)
  vdp = new Vdp();
  setupMode4(vdp);
  vdp.regs[1] = 0x42; // display on + 8x16
  solidTile(vdp, 4, 1);
  solidTile(vdp, 5, 2);
  setSat(vdp, 0, 9, 10, 5); // tile 5 -> even base 4 top, 5 bottom
  vdp.renderLine(10);
  assert.equal(rgb(vdp, 10, 10), YELLOW);
  vdp.renderLine(17);
  assert.equal(rgb(vdp, 10, 17), YELLOW);
  vdp.renderLine(18);
  assert.equal(rgb(vdp, 10, 18), MAGENTA);
  vdp.renderLine(26);
  assert.equal(rgb(vdp, 10, 26), BLUE);

  // 2x zoom: 16x16 pixels from one 8x8 sprite
  vdp = new Vdp();
  setupMode4(vdp);
  vdp.regs[1] = 0x41;
  solidTile(vdp, 3, 1);
  setSat(vdp, 0, 9, 10, 3);
  vdp.renderLine(10);
  assert.equal(rgb(vdp, 10, 10), YELLOW);
  assert.equal(rgb(vdp, 25, 10), YELLOW);
  assert.equal(rgb(vdp, 26, 10), BLUE);
  vdp.renderLine(25);
  assert.equal(rgb(vdp, 10, 25), YELLOW);
  vdp.renderLine(26);
  assert.equal(rgb(vdp, 10, 26), BLUE);
});

test('VDP Mode 4: 8-sprite limit, overflow flag, 64-sprite scan and collision', () => {
  let vdp = new Vdp();
  setupMode4(vdp);
  solidTile(vdp, 3, 1);
  for (let i = 0; i < 8; i++) setSat(vdp, i, 19, 10 + i * 10, 3);
  vdp.renderLine(20);
  assert.equal(rgb(vdp, 10, 20), YELLOW);
  assert.equal(rgb(vdp, 80, 20), YELLOW);
  assert.equal(vdp.overflowFlag, false);
  assert.equal(rgb(vdp, 90, 20), BLUE);

  setSat(vdp, 8, 19, 90, 3); // 9th sprite on the same line
  vdp.renderLine(20);
  assert.equal(vdp.overflowFlag, true);
  assert.equal(vdp.collisionFlag, false);
  assert.equal(rgb(vdp, 90, 20), BLUE); // 9th sprite is not drawn
  const s = vdp.readStatus();
  assert.equal(s & 0x40, 0x40);
  assert.equal(vdp.overflowFlag, false);

  // Sprite 64 total scan: sprites at index > 8 elsewhere still work
  vdp = new Vdp();
  setupMode4(vdp);
  solidTile(vdp, 3, 1);
  for (let i = 0; i < 63; i++) setSat(vdp, i, 0, 0, 0); // Y=0, not visible on line 100
  setSat(vdp, 63, 99, 100, 3); // top line 100
  vdp.renderLine(100);
  assert.equal(rgb(vdp, 100, 100), YELLOW);

  // Collision between two opaque sprite pixels
  vdp = new Vdp();
  setupMode4(vdp);
  solidTile(vdp, 3, 1);
  setSat(vdp, 0, 39, 20, 3);
  setSat(vdp, 1, 39, 22, 3);
  vdp.renderLine(40);
  assert.equal(vdp.collisionFlag, true);
  assert.equal(rgb(vdp, 20, 40), YELLOW);
  assert.equal(rgb(vdp, 30, 40), BLUE);
  let st = vdp.readStatus();
  assert.equal(st & 0x20, 0x20);
  // Sprites that do not overlap physically do not collide
  vdp = new Vdp();
  setupMode4(vdp);
  solidTile(vdp, 3, 1);
  setSat(vdp, 0, 39, 20, 3);
  setSat(vdp, 1, 39, 28, 3);
  vdp.renderLine(40);
  assert.equal(vdp.collisionFlag, false);
  // Transparent sprite pixels do not collide
  vdp = new Vdp();
  setupMode4(vdp);
  setTile(vdp, 4, Array.from({ length: 8 }, () => [0xf0, 0, 0, 0])); // only left 4 px opaque
  setSat(vdp, 0, 39, 20, 4);
  setSat(vdp, 1, 39, 22, 4);
  vdp.renderLine(40);
  assert.equal(vdp.collisionFlag, true); // pixels 22,23 overlap both opaque areas
  setSat(vdp, 1, 39, 24, 4); // first opaque 20..23, second 24..27 -> no overlap
  vdp.renderLine(40);
  vdp.collisionFlag = false;
  vdp.renderLine(40);
  assert.equal(vdp.collisionFlag, false);
});

test('VDP Mode 4: display blank and backdrop colour from R7', () => {
  const vdp = new Vdp();
  setupMode4(vdp);
  vdp.regs[1] = 0x00; // display off
  vdp.regs[7] = 0x01; // backdrop = CRAM[17] yellow
  vdp.renderLine(0);
  assert.equal(rgb(vdp, 0, 0), YELLOW);
  assert.equal(rgb(vdp, 255, 0), YELLOW);
});

test('VDP Modes 0-3 (TMS9918 modes) rendering', () => {
  // Mode 0: Graphics I
  let vdp = new Vdp();
  vdp.regs[0] = 0x00; vdp.regs[1] = 0x40; // display on, M1=M2=0 -> mode 0
  vdp.regs[2] = 0x0e; // name table $3800
  vdp.regs[3] = 0x20; // colour table $0800 (R3 << 6)
  vdp.regs[4] = 0x00; // pattern table $0000
  vdp.regs[5] = 0x76; // SAT $3B00
  vdp.regs[6] = 0x00; // sprite pattern $0000
  vdp.regs[7] = 0x00;
  vdp.cram[16] = 0x30; // backdrop blue
  vdp.cram[2] = 0x0c; // green
  vdp.cram[1] = 0x03; // red
  vdp.cram[21] = 0x0f; // sprite colour 5 yellow
  vdp.vram[0x3800] = 1; // name table tile 1 at col 0 row 0
  vdp.vram[0x0008] = 0x80; // tile 1 row 0: pixel 0 foreground
  vdp.vram[0x0800] = 0x20; // colour entry for tiles 0-7: fg=2 green, bg=0 transparent
  vdp.renderLine(0);
  assert.equal(rgb(vdp, 0, 0), GREEN);
  assert.equal(rgb(vdp, 1, 0), BLUE); // background nibble 0 -> backdrop
  // Sprite: Y=0 -> top line 1, X=16, pattern 3, colour 5 (no early clock)
  vdp.vram[0x3b00] = 0; // Y
  vdp.vram[0x3b01] = 16; // X
  vdp.vram[0x3b02] = 3; // pattern
  vdp.vram[0x3b03] = 5; // colour 5
  vdp.vram[3 * 8] = 0xff;
  vdp.renderLine(1);
  assert.equal(rgb(vdp, 16, 1), YELLOW);
  assert.equal(rgb(vdp, 23, 1), YELLOW);
  assert.equal(rgb(vdp, 24, 1), BLUE);

  // Mode 1: Text (40x24, 6x8 characters, 8px borders)
  vdp = new Vdp();
  vdp.regs[0] = 0x00; vdp.regs[1] = 0x50; // display on + M1 -> text
  vdp.regs[2] = 0x0e; vdp.regs[4] = 0x00;
  vdp.regs[7] = 0x30; // text colour 3 (yellow), backdrop 0
  vdp.cram[3] = 0x0f; vdp.cram[16] = 0x30;
  vdp.vram[0x3800] = 1; // char 1 at col 0 row 0
  vdp.vram[1 * 8] = 0xa0; // bits 7 and 5 -> pixels 0 and 2 of the 6x8 glyph
  vdp.renderLine(0);
  assert.equal(rgb(vdp, 0, 0), BLUE); // left border
  assert.equal(rgb(vdp, 8, 0), YELLOW); // bit 7
  assert.equal(rgb(vdp, 9, 0), BLUE);
  assert.equal(rgb(vdp, 10, 0), YELLOW); // bit 5
  assert.equal(rgb(vdp, 13, 0), BLUE);
  assert.equal(rgb(vdp, 248, 0), BLUE); // right border

  // Mode 2: Graphics II (M2 = R0 bit 1)
  vdp = new Vdp();
  vdp.regs[0] = 0x02; vdp.regs[1] = 0x40; // display on + M2 -> graphics II
  vdp.regs[2] = 0x0e; // name $3800
  vdp.regs[3] = 0x80; // colour table $2000
  vdp.regs[4] = 0x00; // pattern table $0000
  vdp.regs[5] = 0x76; // SAT $3B00
  vdp.regs[7] = 0x00;
  vdp.cram[16] = 0x30; vdp.cram[1] = 0x03; vdp.cram[2] = 0x0c;
  vdp.vram[0x3800] = 1; // row 0 col 0 tile 1
  vdp.vram[1 * 8] = 0x80; // pattern tile 1 row 0
  vdp.vram[0x2000 + 1 * 8] = 0x21; // fg=2 green, bg=1 red
  vdp.renderLine(0);
  assert.equal(rgb(vdp, 0, 0), GREEN);
  assert.equal(rgb(vdp, 1, 0), RED);
  // Row group 1 (y=64..): pattern at +$800, colour at +$800
  vdp.vram[0x3800 + 8 * 32] = 1; // row 8 col 0
  vdp.vram[0x0800 + 1 * 8] = 0x01; // only last pixel (bit 0)
  vdp.vram[0x2800 + 1 * 8] = 0x10; // fg=1 red, bg=0 transparent
  vdp.renderLine(64);
  assert.equal(rgb(vdp, 7, 64), RED);
  assert.equal(rgb(vdp, 6, 64), BLUE);

  // Mode 3: Multicolor (4x4 blocks; M3 = R1 bit 3, high nibble left)
  vdp = new Vdp();
  vdp.regs[0] = 0x00; vdp.regs[1] = 0x48; // display on + M3=1 -> mode 3
  vdp.regs[2] = 0x0e; vdp.regs[4] = 0x00; vdp.regs[7] = 0x00;
  vdp.cram[16] = 0x30; vdp.cram[1] = 0x03; vdp.cram[2] = 0x0c; vdp.cram[3] = 0x30 | 0x03;
  vdp.vram[0x3800] = 1; // name entry tile 1
  vdp.vram[1 * 8] = 0x12; // top block row: left=1 red, right=2 green
  vdp.vram[1 * 8 + 1] = 0x30; // bottom block row: left=3, right=0 transparent
  vdp.renderLine(0);
  assert.equal(rgb(vdp, 0, 0), RED);
  assert.equal(rgb(vdp, 3, 0), RED);
  assert.equal(rgb(vdp, 4, 0), GREEN);
  assert.equal(rgb(vdp, 7, 0), GREEN);
  vdp.renderLine(4);
  assert.equal(rgb(vdp, 0, 4), MAGENTA);
  assert.equal(rgb(vdp, 4, 4), BLUE);
});

test('VDP Game Gear: 160x144 crop from 256x192 active area', () => {
  const gg = new Vdp({ model: 'gg' });
  setupMode4(gg);
  // GG CRAM: even GGGGRRRR / odd 0000BBBB
  gg.cram.fill(0);
  // palette 1 = pure red (R=15,G=0,B=0): even 0x0F, odd 0x00
  gg.cram[2] = 0x0f; gg.cram[3] = 0x00;
  // sprite palette entry 17 (index 17 -> bytes 34,35) = pure green: even 0xF0, odd 0x00
  gg.cram[34] = 0xf0; gg.cram[35] = 0x00;
  solidTile(gg, 1, 1);
  // name entries covering all 32 columns of row 0.
  for (let c = 0; c < 32; c++) setName(gg, c, 3, 1);
  gg.renderLine(24);
  assert.equal(rgb(gg, 0, 0), 0xff0000);
  // game gear only renders lines 24..167; line 23 is not in the framebuffer
  gg.renderLine(23);
  assert.equal(rgb(gg, 0, 0), 0xff0000);
  // sprite at source (48,24) appears at (0,0); Y=23 -> top line 24
  setSat(gg, 0, 23, 48, 2); // tile 2 solid?
  solidTile(gg, 2, 1);
  gg.cram[2] = 0x0f; gg.cram[3] = 0x00;
  // sprite palette is CRAM index 16+1=17 -> green, but tile pixel colour 1
  gg.renderLine(24);
  assert.equal(rgb(gg, 0, 0), 0x00ff00);
  assert.equal(gg.framebuffer.length, 160 * 144 * 4);
  assert.equal(gg.width, 160);
  assert.equal(gg.height, 144);
});
