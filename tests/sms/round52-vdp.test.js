import test from 'node:test';
import assert from 'node:assert/strict';
import { Vdp, LINE_IRQ_DELAY_DOTS } from '../../systems/sms/index.js';

function mode4Vdp(options = {}) {
  const v = new Vdp({ region: 'ntsc', ...options });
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
  v.regs[7] = 0x00;
  v.regs[8] = 0x00;
  v.regs[9] = 0x00;
  v.regs[10] = 0xff;
  v.lineCounter = 0xff;
  v.syncMode();
  return v;
}

function solidTile(v, tile, colour) {
  for (let row = 0; row < 8; row++) {
    for (let p = 0; p < 4; p++) {
      v.vram[tile * 32 + row * 4 + p] = ((colour >> p) & 1) ? 0xff : 0x00;
    }
  }
}

function putSprite(v, index, y, x, pattern) {
  const sat = 0x3f00;
  v.vram[(sat + index) & 0x3fff] = y & 0xff;
  v.vram[(sat + 0x80 + index * 2) & 0x3fff] = x & 0xff;
  v.vram[(sat + 0x81 + index * 2) & 0x3fff] = pattern & 0xff;
}

test('Round 52 VDP: overflow and collision flags match a line-by-line reference run', () => {
  const v = mode4Vdp();
  solidTile(v, 1, 1); // opaque
  // SAT: two overlapping opaque sprites on lines 51..58, nine opaque sprites
  // on lines 101..108 (9th dropped -> overflow), and opaque+transparent
  // sprites on lines 151..158 (no collision).
  const sat = 0x3f00;
  v.vram.fill(0, sat, sat + 256);
  putSprite(v, 0, 50, 20, 1);
  putSprite(v, 1, 50, 24, 1);
  for (let i = 0; i < 9; i++) putSprite(v, 2 + i, 100, 20 + i * 10, 1);
  putSprite(v, 11, 150, 40, 1); // opaque
  putSprite(v, 12, 150, 44, 0); // transparent tile 0
  v.vram[(sat + 13) & 0x3fff] = 0xd0;

  // Independent expected trace derived from the SMS VDP rules:
  // - collision: first line/pixel with two opaque sprites overlapping (51..58)
  // - overflow: first matching ninth sprite on a line (101..108)
  // - line 151 has opaque+transparent overlap only, so no collision/overflow.
  const refOverflow = [];
  const refCollision = [];
  for (let line = 0; line < 192; line++) {
    refCollision.push(line >= 51 && line <= 58);
    refOverflow.push(line >= 101 && line <= 108);
  }

  const actualOverflow = [];
  const actualCollision = [];
  v.readStatus();
  v.stepMasterDots(1); // line 0, dot 1: line 0 evaluation already happened
  for (let line = 0; line < 192; line++) {
    if (line > 0) v.stepMasterDots(1); // start this line (prepareLine + pixel 0)
    v.stepMasterDots(341); // dot 1..341, ends at the next line dot 0
    const status = v.readStatus(); // acknowledge like a line/frame handler
    actualOverflow.push((status & 0x40) !== 0);
    actualCollision.push((status & 0x20) !== 0);
  }
  assert.deepEqual(actualOverflow, refOverflow, 'overflow line trace');
  assert.deepEqual(actualCollision, refCollision, 'collision line trace');
  assert.equal(v.lineOverflow, false, 'line 191 has no overflow');
  assert.equal(v.lastOverflowLine, 108, 'last overflow line in this frame');

  // Latched flags survive lines without events until readStatus clears them.
  const latched = mode4Vdp();
  solidTile(latched, 1, 1);
  latched.vram.fill(0, sat, sat + 256);
  putSprite(latched, 0, 50, 20, 1);
  putSprite(latched, 1, 50, 24, 1);
  for (let i = 0; i < 9; i++) putSprite(latched, 2 + i, 100, 20 + i * 10, 1);
  latched.vram[(sat + 11) & 0x3fff] = 0xd0;
  latched.readStatus();
  latched.stepMasterDots(192 * 342);
  latched.stepMasterDots(342); // finish line 192, then line 0 of next frame starts
  const statusByte = latched.readStatus();
  assert.equal(statusByte & 0x60, 0x60, 'overflow and collision both latched until read');
  assert.equal(latched.readStatus() & 0x60, 0, 'readStatus clears both flags');
  assert.equal(latched.overflowFlag, false);
  assert.equal(latched.collisionFlag, false);
});

test('Round 52 VDP: line IRQ timing trace (R10=40) is dot 316 on lines 40/81/122/163 per frame', () => {
  const v = mode4Vdp();
  v.regs[0] = 0x14; // mode 4 + IE1
  v.regs[10] = 40;
  v.lineCounter = 40; // steady-state value after the previous VBlank
  v.readStatus();

  const events = [];
  const seenAtLine = new Set();
  let lastLinePending = false;
  for (let frame = 0; frame < 2; frame++) {
    while (v.frame === frame) {
      v.stepMasterDots(1);
      if (v.linePending && !lastLinePending) {
        events.push({ frame, line: v.line, dot: v.dot });
        seenAtLine.add(v.line);
        assert.equal(v.irqPending(), true, 'IRQ output is asserted while IE1=1');
      }
      lastLinePending = v.linePending;
      // Acknowledge each line IRQ so the next boundary is visible.
      if (v.linePending) {
        v.readStatus();
        lastLinePending = false;
      }
    }
  }
  // First event at line R10; every underflow reloads R10 and the next
  // underflow is R10+1 lines later (SMS Official Docs: period R10+1, first at
  // R10; e.g. R10=15 -> interrupts at V$0F, V$1F, ...).
  assert.deepEqual(events, [
    { frame: 0, line: 40, dot: LINE_IRQ_DELAY_DOTS },
    { frame: 0, line: 81, dot: LINE_IRQ_DELAY_DOTS },
    { frame: 0, line: 122, dot: LINE_IRQ_DELAY_DOTS },
    { frame: 0, line: 163, dot: LINE_IRQ_DELAY_DOTS },
    { frame: 1, line: 40, dot: LINE_IRQ_DELAY_DOTS },
    { frame: 1, line: 81, dot: LINE_IRQ_DELAY_DOTS },
    { frame: 1, line: 122, dot: LINE_IRQ_DELAY_DOTS },
    { frame: 1, line: 163, dot: LINE_IRQ_DELAY_DOTS },
  ]);
  assert.equal(LINE_IRQ_DELAY_DOTS, 316);

  // R10=0 underflows on line 0 at dot 316 of every frame.
  const zero = mode4Vdp();
  zero.regs[0] = 0x14;
  zero.regs[10] = 0;
  zero.lineCounter = 0;
  zero.readStatus();
  zero.stepMasterDots(LINE_IRQ_DELAY_DOTS - 1);
  assert.equal(zero.line, 0);
  assert.equal(zero.linePending, false);
  zero.stepMasterDots(1);
  assert.equal(zero.linePending, true);
  assert.equal(zero.irqPending(), true);
  // IE1 off keeps the pending flag latched but masks the IRQ line.
  zero.regs[0] = 0x04;
  assert.equal(zero.irqPending(), false);
  assert.equal(zero.linePending, true);
});
