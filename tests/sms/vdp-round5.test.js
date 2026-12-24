import test from 'node:test';
import assert from 'node:assert/strict';
import { Vdp, LIGHTGUN_PULSE_DOTS, LINE_IRQ_DELAY_DOTS } from '../../systems/sms/Vdp.js';
import { Sms } from '../../systems/sms/Sms.js';

function rgbAt(vdp, x, y) {
  const i = (y * vdp.width + x) * 4;
  const fb = vdp.framebuffer;
  return (fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2];
}

function solidTile(v, tile, colour) {
  for (let row = 0; row < 8; row++) {
    for (let p = 0; p < 4; p++) {
      v.vram[tile * 32 + row * 4 + p] = ((colour >> p) & 1) ? 0xff : 0x00;
    }
  }
}

function setName(v, col, row, tile, high = 0, base = 0x3800) {
  const a = base + (row * 32 + col) * 2;
  v.vram[a & 0x3fff] = tile & 0xff;
  v.vram[(a + 1) & 0x3fff] = high;
}

function mode4Vdp(options = {}) {
  const v = new Vdp(options);
  v.vram.fill(0);
  v.cram.fill(0);
  v.regs.fill(0);
  v.regs[0] = 0x04; // mode 4
  v.regs[1] = 0x40; // display on
  v.regs[2] = 0xff; // name table $3800
  v.regs[3] = 0xff;
  v.regs[4] = 0x00;
  v.regs[5] = 0xff; // SAT $3F00
  v.regs[6] = 0xfb; // sprite patterns $0000
  v.regs[7] = 0x00; // backdrop = colour 16
  v.regs[8] = 0;
  v.regs[9] = 0;
  v.regs[10] = 0xff;
  v.cram[1] = 0x03; // red
  v.cram[2] = 0x0c; // green
  v.cram[4] = 0x3f; // white
  v.cram[16] = 0x30; // blue backdrop
  v.cram[18] = 0x0c; // green backdrop when R7=2
  v.lineCounter = 0xff; // keep the line latch quiet unless a test sets it up
  v.syncMode();
  return v;
}

function writeReg(v, reg, value) {
  v.writeControl(value & 0xff);
  v.writeControl(0x80 | (reg & 0x0f));
}

test('VDP: status flags latch, overflow resets per frame and per line', () => {
  // Nine sprites on lines 51..58: overflow event on every line of the block.
  const v = mode4Vdp();
  solidTile(v, 1, 1);
  const sat = 0x3f00;
  for (let i = 0; i < 9; i++) {
    v.vram[sat + i] = 50; // sprite top line = 51
    v.vram[sat + 0x80 + i * 2] = 4 + i * 16;
    v.vram[sat + 0x81 + i * 2] = 1;
  }
  v.vram[sat + 9] = 0xd0;

  v.stepMasterDots(51 * 342 + 1); // line 51 (sprite top line), first visible dot
  assert.equal(v.line, 51);
  assert.equal(v.lineOverflow, true);
  assert.equal(v.overflowFlag, true);
  assert.equal(v.lastOverflowLine, 51);
  assert.ok(v.lineSprites.length === 8);

  // After the 8-line sprite block a line without overflow clears only the
  // per-line flag; the latched status stays set until readStatus().
  v.stepMasterDots(8 * 342); // line 59 dot 1
  assert.equal(v.line, 59);
  assert.equal(v.lineOverflow, false);
  assert.equal(v.overflowFlag, true);
  assert.equal(v.readStatus() & 0x40, 0x40);
  assert.equal(v.overflowFlag, false);
  assert.equal(v.readStatus() & 0x40, 0);

  // Next frame: the 9-sprite line sets the latch again.
  v.stepMasterDots((262 - 59 + 51) * 342); // next frame line 51 dot 1
  assert.equal(v.frame, 1);
  assert.equal(v.line, 51);
  assert.equal(v.overflowFlag, true);
  assert.equal(v.lineOverflow, true);
  assert.equal(v.lastOverflowLine, 51);

  // Do not read status: the latched overflow survives the frame wrap.
  v.stepMasterDots((262 - 51) * 342); // next frame line 0 dot 1
  assert.equal(v.frame, 2);
  assert.equal(v.line, 0);
  assert.equal(v.lineOverflow, false);
  assert.equal(v.overflowFlag, true);
  assert.equal(v.readStatus() & 0x40, 0x40);
  assert.equal(v.overflowFlag, false);
  assert.equal(v.readStatus() & 0x40, 0);
  v.stepMasterDots(51 * 342); // line 51 dot 1 of the new frame
  assert.equal(v.overflowFlag, true);
  assert.equal(v.lastOverflowLine, 51);
});

test('VDP: VBlank, HBlank, line and collision flags use latch semantics', () => {
  // VBlank latches at line 192 and stays set across the frame wrap until read.
  const v = mode4Vdp();
  v.stepMasterDots(192 * 342 + 1); // line 192 dot 1
  assert.equal(v.linePending, false);
  assert.equal(v.framePending, true);
  assert.equal(v.hblankPending, true); // set during line 191 at dot 256
  v.stepMasterDots(70 * 342); // next frame line 0 dot 1 (wrapped through VBlank)
  assert.equal(v.frame, 1);
  assert.equal(v.line, 0);
  assert.equal(v.framePending, true); // latch survives until read
  assert.equal(v.readStatus() & 0x80, 0x80);
  assert.equal(v.framePending, false);
  assert.equal(v.hblankPending, false);
  assert.equal(v.readStatus(), 0);

  // HBlank flag sets at dot 256 of every line and is cleared by a status read.
  const h = mode4Vdp();
  h.stepMasterDots(255);
  assert.equal(h.dot, 255);
  assert.equal(h.hblankPending, false);
  h.stepMasterDots(1); // dot 256
  assert.equal(h.hblankPending, true);
  assert.equal(h.readStatus(), 0);
  assert.equal(h.hblankPending, false);
  h.stepMasterDots(342); // next line dot 256
  assert.equal(h.hblankPending, true);

  // Line interrupt flag stays latched across lines until status is read.
  const l = mode4Vdp();
  l.regs[0] = 0x14; // mode 4 + IE1
  l.regs[10] = 5;
  l.lineCounter = 2;
  l.stepMasterDots(2 * 342); // line 2 dot 0: underflow + reload scheduled
  assert.equal(l.line, 2);
  l.stepMasterDots(1); // line 2 dot 0 processed: IRQ still pending after delay
  assert.equal(l.linePending, false);
  assert.equal(l.irqPending(), false);
  l.stepMasterDots(LINE_IRQ_DELAY_DOTS - 1); // IRQ fires near the end of line 2
  assert.equal(l.line, 2);
  assert.equal(l.linePending, true);
  assert.equal(l.irqPending(), true);
  l.stepMasterDots(342 - LINE_IRQ_DELAY_DOTS); // line 3: latch remains
  assert.equal(l.line, 3);
  assert.equal(l.linePending, true);
  l.readStatus();
  assert.equal(l.linePending, false);
  assert.equal(l.irqPending(), false);

  // Collision latches across lines and is cleared only by readStatus().
  const c = mode4Vdp();
  solidTile(c, 1, 1);
  const sat = 0x3f00;
  for (let i = 0; i < 2; i++) {
    c.vram[sat + i] = 59;
    c.vram[sat + 0x80 + i * 2] = 40 + i * 4; // overlapping 8x8 sprites
    c.vram[sat + 0x81 + i * 2] = 1;
  }
  c.vram[sat + 2] = 0xd0;
  c.stepMasterDots(60 * 342 + 60); // line 60, sprite pixels sampled
  assert.equal(c.collisionFlag, true);
  c.stepMasterDots(100 * 342); // many lines later, still latched
  assert.equal(c.collisionFlag, true);
  assert.equal(c.readStatus() & 0x20, 0x20);
  assert.equal(c.collisionFlag, false);
  assert.equal(c.readStatus() & 0x20, 0);

  // Combined events: one read returns all bits and clears them together.
  const all = mode4Vdp();
  all.collisionFlag = true;
  all.overflowFlag = true;
  all.framePending = true;
  all.linePending = true;
  all.hblankPending = true;
  assert.equal(all.readStatus(), 0xe0);
  assert.equal(all.readStatus(), 0);
  assert.equal(all.hblankPending, false);
});

test('VDP: mid-frame register changes apply per tile or glitch the line', () => {
  // R2 name-table change mid-line: current tile keeps old table, next tile uses new.
  const v = mode4Vdp();
  solidTile(v, 1, 1); // red
  solidTile(v, 2, 2); // green
  for (let col = 0; col < 32; col++) {
    setName(v, col, 0, 1, 0, 0x3800); // table A at $3800
    setName(v, col, 0, 2, 0, 0x2000); // table B at $2000
  }
  v.stepMasterDots(5); // line 0 dots 0..4 rendered (tile 0 cached)
  writeReg(v, 2, 0x08); // name table base -> $2000 while inside tile 0
  assert.equal(v.lineGlitch, false);
  v.stepMasterDots(251); // render the rest of line 0
  assert.equal(rgbAt(v, 0, 0), 0xff0000);
  assert.equal(rgbAt(v, 4, 0), 0xff0000); // still tile 0 from old table
  assert.equal(rgbAt(v, 7, 0), 0xff0000);
  assert.equal(rgbAt(v, 8, 0), 0x00ff00); // next 8-pixel tile fetched from new base
  assert.equal(rgbAt(v, 255, 0), 0x00ff00);
  assert.equal(v.lineGlitch, false);

  // Changing a mode bit mid-active-line blanks the rest of that line and the
  // new mode starts cleanly on the next line.
  const m = mode4Vdp();
  for (let col = 0; col < 32; col++) setName(m, col, 0, 1, 0, 0x3800); // mode4 red
  solidTile(m, 1, 1);
  m.regs[7] = 2; // mode4/backdrop colour 18 = green
  // TMS mode 0 data for the next line: name table $3800, pattern base 0, colour base $3FC0.
  m.vram[0x3800] = 1; // TMS name tile 1 at col 0
  for (let r = 0; r < 8; r++) m.vram[8 + r] = 0xff; // TMS pattern tile 1, all rows foreground
  m.vram[0x3fc0] = 0x40; // TMS colour: foreground colour 4 (white)
  m.stepMasterDots(100); // line 0, dots 0..99 rendered; dot 100 is next
  writeReg(m, 0, 0x00); // switch to TMS mode 0 in the middle of line 0
  assert.equal(m.lineGlitch, true);
  m.stepMasterDots(156); // render dots 100..255 of line 0
  assert.equal(rgbAt(m, 50, 0), 0xff0000); // before switch: mode4 tile
  assert.equal(rgbAt(m, 99, 0), 0xff0000);
  assert.equal(rgbAt(m, 100, 0), 0x00ff00); // glitch line: backdrop
  assert.equal(rgbAt(m, 200, 0), 0x00ff00);
  m.stepMasterDots(342); // next line (line 1) renders in TMS mode 0
  assert.equal(m.line, 1);
  assert.equal(m.lineGlitch, false);
  assert.equal(rgbAt(m, 0, 1), 0xffffff); // TMS foreground colour 4

  // A mode switch during HBlank does not glitch the next active line.
  const hb = mode4Vdp();
  for (let col = 0; col < 32; col++) setName(hb, col, 0, 1, 0, 0x3800);
  solidTile(hb, 1, 1);
  hb.regs[7] = 2;
  hb.vram[0x3800] = 1;
  for (let r = 0; r < 8; r++) hb.vram[8 + r] = 0xff;
  hb.vram[0x3fc0] = 0x40;
  hb.stepMasterDots(300); // HBlank of line 0
  writeReg(hb, 0, 0x00);
  assert.equal(hb.lineGlitch, false);
  hb.stepMasterDots(42); // finish line 0, wrap to line 1 start
  hb.stepMasterDots(1); // line 1, dot 0 rendered in TMS
  assert.equal(hb.line, 1);
  assert.equal(rgbAt(hb, 0, 1), 0xffffff);

  // Display enable changes mid-line take effect immediately without a glitch.
  const d = mode4Vdp();
  for (let col = 0; col < 32; col++) setName(d, col, 0, 1, 0, 0x3800);
  solidTile(d, 1, 1);
  d.regs[7] = 2; // backdrop green
  d.stepMasterDots(50); // pixels 0..49 red
  writeReg(d, 1, 0x00); // display off mid-line
  assert.equal(d.lineGlitch, false);
  d.stepMasterDots(50); // pixels 50..99 blanked to backdrop
  writeReg(d, 1, 0x40); // display on again mid-line
  assert.equal(d.lineGlitch, false);
  d.stepMasterDots(50); // pixels 100..149 red again
  assert.equal(rgbAt(d, 49, 0), 0xff0000);
  assert.equal(rgbAt(d, 50, 0), 0x00ff00);
  assert.equal(rgbAt(d, 99, 0), 0x00ff00);
  assert.equal(rgbAt(d, 100, 0), 0xff0000);
  assert.equal(rgbAt(d, 149, 0), 0xff0000);
});

test('VDP/SMS: light gun latches counters, pulses TH and supports two players', () => {
  const rom = new Uint8Array(0x8000);
  rom.fill(0x00);
  const sys = new Sms(rom);
  const v = sys.vdp;
  v.regs[0] = 0x04; v.regs[1] = 0x40; v.syncMode();

  sys.setLightgun(100, 60);
  assert.equal(sys.ioRead(0xdd) & 0x40, 0x40); // idle TH high
  v.stepMasterDots(60 * 342 + 101); // beam passes dot x=100 on line 60
  assert.equal(v.line, 60);
  assert.equal(v.hCounterLatched, true);
  assert.equal(v.vCounterLatch, 60);
  assert.equal(v.hCounterLatch, 50); // dot 100 / 2
  assert.equal(v.lightgunActive(1), true);
  assert.equal(v.lightgunPulse[0], LIGHTGUN_PULSE_DOTS - 1);
  assert.equal(sys.ioRead(0x7e), 60);
  assert.equal(sys.ioRead(0x7f), 50);
  assert.equal(sys.ioRead(0xdd) & 0x40, 0); // player 1 TH pulsed low
  assert.equal(sys.ioRead(0xdd) & 0x80, 0x80);

  // Pulse lasts ~20 us (214 master dots), then TH returns high.
  v.stepMasterDots(LIGHTGUN_PULSE_DOTS - 2);
  assert.equal(v.lightgunActive(1), true);
  v.stepMasterDots(1);
  assert.equal(v.lightgunActive(1), false);
  assert.equal(sys.ioRead(0xdd) & 0x40, 0x40);

  // Player 2 pulses the other TH line (port $DD bit 7).
  sys.setLightgun(120, 70, 2);
  const target = 70 * 342 + 121;
  const now = v.frame * v.linesPerFrame * 342 + v.line * 342 + v.dot;
  v.stepMasterDots(target - now);
  assert.equal(v.vCounterLatch, 70);
  assert.equal(v.hCounterLatch, 60); // dot 120 / 2
  assert.equal(v.lightgunActive(1), false);
  assert.equal(v.lightgunActive(2), true);
  assert.equal(sys.ioRead(0xdd) & 0x80, 0);
  assert.equal(sys.ioRead(0xdd) & 0x40, 0x40);

  // The beam triggers again on the next frame at the same coordinates.
  v.lightgunPulse[1] = 0;
  v.hCounterLatched = false;
  v.stepMasterDots(262 * 342); // next frame, same line/dot
  assert.equal(v.hCounterLatched, true);
  assert.equal(v.vCounterLatch, 70);
  assert.ok(v.lightgunActive(2));

  // clearLightgun stops further triggers.
  sys.clearLightgun();
  v.hCounterLatched = false;
  v.stepMasterDots(262 * 342); // full frame without a gun
  assert.equal(v.hCounterLatched, false);
  assert.equal(v.lightgunActive(1), false);
  assert.equal(v.lightgunActive(2), false);

  // Save/load keeps the light gun and its latches.
  sys.setLightgun(100, 60);
  const snap = JSON.parse(JSON.stringify(sys.saveState()));
  const sys2 = new Sms(rom);
  sys2.loadState(snap);
  assert.deepEqual(sys2.vdp.lightgun, sys.vdp.lightgun);
  assert.deepEqual(sys2.vdp.lightgunPulse, sys.vdp.lightgunPulse);
  assert.equal(sys2.vdp.vCounterLatch, sys.vdp.vCounterLatch);
  assert.equal(sys2.vdp.hCounterLatch, sys.vdp.hCounterLatch);
});

test('SMS: SegaScope 3-D glasses option latches $FFF8 bit 0 and mirrors into RAM', () => {
  const rom = new Uint8Array(0x8000);
  rom.fill(0x00);
  const sys = new Sms(rom, { threeDGlasses: true });
  assert.equal(sys.threeDGlasses, true);
  let info = sys.glasses3dInfo();
  assert.deepEqual(info, { connected: true, state: 0, leftOpen: false, rightOpen: true });

  sys.write8(0xfff8, 0x01); // bit 0 = 1: left shutter open, right closed
  info = sys.glasses3dInfo();
  assert.deepEqual(info, { connected: true, state: 1, leftOpen: true, rightOpen: false });
  assert.equal(sys.read8(0xdff8), 0x01); // RAM mirror
  assert.equal(sys.read8(0xfff8), 0x01);

  sys.write8(0xfff9, 0x02); // mirrors $FFF8-$FFFB, only bit 0 matters
  assert.equal(sys.glasses3dInfo().state, 0);
  assert.equal(sys.glasses3dInfo().rightOpen, true);
  sys.write8(0xfffa, 0xff);
  assert.equal(sys.glasses3dInfo().state, 1);
  sys.write8(0xfffb, 0x00);
  assert.equal(sys.glasses3dInfo().state, 0);

  // The adapter watches the bus even when RAM is disabled via port $3E.
  sys.ioWrite(0x3e, 0xab | 0x10);
  sys.write8(0xfff8, 0x01);
  assert.equal(sys.glasses3dInfo().state, 1);
  assert.equal(sys.read8(0xfff8), 0xff); // RAM disabled
  sys.ioWrite(0x3e, 0xab);

  // Save state keeps the option and shutter state.
  const snap = JSON.parse(JSON.stringify(sys.saveState()));
  const sys2 = new Sms(rom);
  sys2.loadState(snap);
  assert.equal(sys2.threeDGlasses, true);
  assert.equal(sys2.glasses3dState, 1);
  assert.equal(sys2.glasses3dInfo().leftOpen, true);

  // Without the option the adapter is absent and the shutter state stays idle.
  const plain = new Sms(rom);
  assert.equal(plain.threeDGlasses, false);
  plain.write8(0xfff8, 0x01);
  assert.equal(plain.glasses3dState, 0);
  assert.deepEqual(plain.glasses3dInfo(), { connected: false, state: 0, leftOpen: false, rightOpen: false });
  assert.equal(plain.read8(0xdff8), 0x01); // RAM still mirrors the write
  plain.set3DGlasses(true);
  plain.write8(0xfff8, 0x01);
  assert.equal(plain.glasses3dInfo().leftOpen, true);
});
