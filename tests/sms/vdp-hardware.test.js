import test from 'node:test';
import assert from 'node:assert/strict';
import { Vdp, LINE_IRQ_DELAY_DOTS } from '../../systems/sms/Vdp.js';
import { Sms } from '../../systems/sms/Sms.js';

function rgbAt(fb, width, x, y) {
  const i = (y * width + x) * 4;
  return (fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2];
}

function mode4Vdp(options = {}) {
  const v = new Vdp(options);
  v.regs[0] = 0x04;
  v.regs[1] = 0x40;
  v.regs[2] = 0xff;
  v.regs[5] = 0xff;
  v.regs[6] = 0xfb;
  v.regs[7] = 0;
  v.syncMode();
  return v;
}

function setupSpriteLine(v, count, y = 50, x0 = 10, dx = 20) {
  // Tile 1 solid plane 0 (colour 1).
  for (let row = 0; row < 8; row++) v.vram[32 + row * 4] = 0xff;
  v.cram[17] = 0x30; // blue (sprite palette index 17)
  const sat = 0x3f00;
  for (let i = 0; i < 64; i++) v.vram[sat + i] = 0;
  for (let i = 0; i < count; i++) {
    v.vram[sat + i] = y;
    v.vram[sat + 0x80 + i * 2] = x0 + i * dx;
    v.vram[sat + 0x81 + i * 2] = 1;
  }
  v.vram[sat + count] = 0xd0;
}

test('VDP: rendering is dot-granular (mid-line palette/backdrop change)', () => {
  const v = mode4Vdp();
  v.regs[7] = 1; // backdrop index 17
  v.cram[17] = 0x03; // red
  v.stepMasterDots(64);
  v.cram[17] = 0x0c; // green, written in the middle of line 0
  v.stepMasterDots(64);
  assert.equal(rgbAt(v.framebuffer, v.width, 0, 0), 0xff0000);
  assert.equal(rgbAt(v.framebuffer, v.width, 63, 0), 0xff0000);
  assert.equal(rgbAt(v.framebuffer, v.width, 64, 0), 0x00ff00);
  assert.equal(rgbAt(v.framebuffer, v.width, 127, 0), 0x00ff00);
  // R7 backdrop register change also takes effect at the exact dot.
  v.regs[7] = 0;
  v.stepMasterDots(1);
  assert.equal(rgbAt(v.framebuffer, v.width, 128, 0), 0x000000);
});

test('VDP: per-line sprite limit (8 drawn, 9th sets overflow, transparent counts)', () => {
  const v = mode4Vdp();
  setupSpriteLine(v, 9);
  v.renderLine(51);
  assert.equal(v.lineSprites.length, 8);
  assert.equal(v.lineOverflow, true);
  assert.equal(v.overflowFlag, true);
  assert.equal(v.readStatus() & 0x40, 0x40);
  assert.equal(v.overflowFlag, false);
  // First 8 sprites visible, 9th dropped even though X/Y match.
  for (let i = 0; i < 8; i++) {
    assert.equal(rgbAt(v.framebuffer, v.width, 10 + i * 20 + 3, 51), 0x0000ff,
      `sprite ${i}`);
  }
  assert.equal(rgbAt(v.framebuffer, v.width, 10 + 8 * 20 + 3, 51), 0x000000);

  // Another line with only one sprite does not overflow.
  setupSpriteLine(v, 1, 120);
  v.renderLine(121);
  assert.equal(v.lineSprites.length, 1);
  assert.equal(v.lineOverflow, false);
  assert.equal(v.overflowFlag, false);
  assert.equal(v.readStatus() & 0x40, 0);

  // Overflow counts sprites even when their pixels are all transparent.
  const t = mode4Vdp();
  const sat = 0x3f00;
  for (let i = 0; i < 9; i++) {
    t.vram[sat + i] = 50; // Y matches line 51
    t.vram[sat + 0x80 + i * 2] = 20 * i;
    t.vram[sat + 0x81 + i * 2] = 0; // tile 0 = transparent
  }
  t.vram[sat + 9] = 0xd0;
  t.renderLine(51);
  assert.equal(t.lineSprites.length, 8);
  assert.equal(t.overflowFlag, true);
  assert.equal(t.readStatus() & 0x40, 0x40);
  // The 9th sprite must not be considered at all.
  assert.equal(t.lineSprites.some((sp) => sp.startX === 160), false);
});

test('VDP: TMS modes have a 4-sprite-per-line limit with overflow', () => {
  const v = new Vdp();
  v.regs[0] = 0x00;
  v.regs[1] = 0x40;
  v.regs[5] = 0x7e; // SAT $3F00 in TMS mode
  v.syncMode();
  v.vram[0x3f00] = 0; // terminate default zeros; fill below
  for (let i = 0; i < 5; i++) {
    const base = 0x3f00 + i * 4;
    v.vram[base] = 50;
    v.vram[base + 1] = 10 + i * 20;
    v.vram[base + 2] = 1;
    v.vram[base + 3] = 1; // colour 1
  }
  v.vram[0x3f00 + 5 * 4] = 0xd0;
  for (let row = 0; row < 8; row++) v.vram[8 + row] = 0xff; // pattern tile 1
  v.cram[17] = 0x30; // TMS sprite colour 1 -> sprite palette index 17 (blue)
  v.renderLine(51);
  assert.equal(v.lineSprites.length, 4);
  assert.equal(v.overflowFlag, true);
  assert.equal(rgbAt(v.framebuffer, v.width, 10 + 3 * 20, 51), 0x0000ff);
  assert.equal(rgbAt(v.framebuffer, v.width, 10 + 4 * 20, 51), 0x000000);
});

test('VDP: VRAM stall during active display only, configurable/disableable', () => {
  const v = mode4Vdp();
  v.line = 10; v.dot = 10; v.address = 0x100; v.code = 0;
  v.writeData(0x12, true);
  assert.equal(v.pendingStall, 26);
  assert.equal(v.takeStall(), 26);
  assert.equal(v.takeStall(), 0);
  v.readData(true);
  assert.equal(v.pendingStall, 26);
  v.takeStall();

  // VBlank: no stall.
  v.line = 200; v.dot = 10;
  v.writeData(0x13, true);
  assert.equal(v.pendingStall, 0);
  // Display off: no stall.
  v.line = 10; v.regs[1] = 0x00;
  v.writeData(0x14, true);
  assert.equal(v.pendingStall, 0);
  // Horizontal blank (dot >= 256): no stall.
  v.regs[1] = 0x40; v.dot = 300;
  v.writeData(0x15, true);
  assert.equal(v.pendingStall, 0);
  // Direct test calls without fromCpu flag never stall.
  v.dot = 10;
  v.writeData(0x16);
  assert.equal(v.pendingStall, 0);

  const disabled = mode4Vdp({ vramStall: false });
  disabled.line = 10; disabled.dot = 10;
  disabled.writeData(0x12, true);
  assert.equal(disabled.pendingStall, 0);

  const custom = mode4Vdp({ stallCycles: 10 });
  custom.line = 10; custom.dot = 10;
  custom.readData(true);
  assert.equal(custom.pendingStall, 10);
  const noDisplay = mode4Vdp();
  noDisplay.line = 10; noDisplay.dot = 10; noDisplay.regs[1] = 0;
  noDisplay.writeData(1, true);
  assert.equal(noDisplay.pendingStall, 0);
});

test('SMS: VDP CPU accesses apply stall cycles to CPU, VDP and PSG timing', () => {
  const rom = new Uint8Array(0x8000);
  rom.fill(0x00);
  rom[0] = 0x00; // NOP
  const sys = new Sms(rom);
  sys.vdp.regs[0] = 0x04; sys.vdp.regs[1] = 0x40; sys.vdp.regs[2] = 0xff;
  sys.vdp.regs[5] = 0xff; sys.vdp.regs[6] = 0xfb;
  sys.vdp.syncMode();
  sys.vdp.line = 10; sys.vdp.dot = 10; sys.vdp.address = 0; sys.vdp.code = 0;
  sys.cpu.pc = 0;
  sys.ioWrite(0xbe, 0x55); // CPU-style VDP data write during active display
  assert.equal(sys.vdp.pendingStall, 26);
  const cpu0 = sys.cpu.cycles;
  const psg0 = sys.psg.tStates;
  const ret = sys.step();
  assert.equal(ret, 30); // NOP 4 + VRAM stall 26
  assert.equal(sys.cpu.cycles, cpu0 + 30);
  assert.equal(sys.vdp.line, 10);
  assert.equal(sys.vdp.dot, 55); // 30 T-states = 45 master dots
  assert.equal(sys.psg.tStates, psg0 + 30);
  assert.equal(sys.vdp.pendingStall, 0);

  // In VBlank the same access advances only the 4 NOP cycles.
  sys.vdp.line = 200; sys.vdp.dot = 10;
  sys.ioWrite(0xbe, 0x66);
  const cpu1 = sys.cpu.cycles;
  const psg1 = sys.psg.tStates;
  const ret2 = sys.step();
  assert.equal(ret2, 4);
  assert.equal(sys.cpu.cycles, cpu1 + 4);
  assert.equal(sys.psg.tStates, psg1 + 4);
  assert.equal(sys.vdp.dot, 16); // 4 T-states = 6 master dots
});

test('VDP: line interrupt fires exactly at the counter boundary', () => {
  const v = mode4Vdp();
  v.regs[0] = 0x14; // mode 4 + IE1
  v.regs[10] = 5;
  v.lineCounter = 5; // as reloaded during the previous VBlank
  v.readStatus();
  // Lines 0..4 decrement 5 -> 0 with no interrupt.
  v.stepMasterDots(5 * 342);
  assert.equal(v.line, 5);
  assert.equal(v.lineCounter, 0);
  assert.equal(v.linePending, false);
  assert.equal(v.irqPending(), false);
  v.stepMasterDots(1); // start of line 5: underflow + reload, IRQ is delayed
  assert.equal(v.linePending, false);
  assert.equal(v.lineIrqCountdown, LINE_IRQ_DELAY_DOTS - 1);
  assert.equal(v.lineCounter, 5);
  assert.equal(v.irqPending(), false);
  v.stepMasterDots(LINE_IRQ_DELAY_DOTS - 1); // IRQ fires LINE_IRQ_DELAY_DOTS dots into the line
  assert.equal(v.dot, LINE_IRQ_DELAY_DOTS);
  assert.equal(v.linePending, true);
  assert.equal(v.irqPending(), true);
  v.readStatus();
  assert.equal(v.linePending, false);
  assert.equal(v.irqPending(), false);
  v.stepMasterDots(342 - LINE_IRQ_DELAY_DOTS); // rest of line 5
  assert.equal(v.line, 6);
  assert.equal(v.linePending, false);

  // Line 6 start decremented 5->4. Writing R10 while active does not change
  // the current count until the next underflow.
  v.stepMasterDots(1); // start of line 6: 5->4
  assert.equal(v.line, 6);
  assert.equal(v.lineCounter, 4);
  v.regs[10] = 20;
  v.stepMasterDots(4 * 342); // start lines 7,8,9,10 -> counter 3,2,1,0
  assert.equal(v.line, 10);
  assert.equal(v.lineCounter, 0);
  assert.equal(v.linePending, false);
  v.stepMasterDots(341); // rest of line 10, reaches line 11 dot 0
  assert.equal(v.line, 11);
  assert.equal(v.linePending, false);
  v.stepMasterDots(1); // line 11 start underflow -> reloads new R10=20, delayed IRQ
  assert.equal(v.linePending, false);
  assert.equal(v.lineCounter, 20);
  v.stepMasterDots(LINE_IRQ_DELAY_DOTS - 1);
  assert.equal(v.linePending, true);
});

test('VDP: PAL and 224/240-line modes are real geometry options', () => {
  // PAL frame length.
  const pal = new Vdp({ region: 'pal' });
  assert.equal(pal.linesPerFrame, 313);
  assert.equal(pal.activeLines, 192);
  assert.equal(pal.height, 192);

  // Extended modes require R0 bit 1 and R1 bit 4 (224) / bit 3 (240).
  const v224 = new Vdp();
  v224.regs[0] = 0x06;
  v224.regs[1] = 0x50; // display + 224
  v224.syncMode();
  assert.equal(v224.activeLines, 224);
  assert.equal(v224.height, 224);
  assert.equal(v224.framebuffer.length, 256 * 224 * 4);
  const v240 = new Vdp();
  v240.regs[0] = 0x06;
  v240.regs[1] = 0x48; // display + 240
  v240.syncMode();
  assert.equal(v240.activeLines, 240);
  assert.equal(v240.height, 240);
  assert.equal(v240.framebuffer.length, 256 * 240 * 4);

  // VBlank/frame IRQ happens at the active line count.
  const irq = new Vdp();
  irq.regs[0] = 0x06;
  irq.regs[1] = 0x70; // display + frame IRQ + 224
  irq.syncMode();
  irq.stepMasterDots(224 * 342);
  assert.equal(irq.line, 224);
  assert.equal(irq.framePending, false);
  irq.stepMasterDots(1);
  assert.equal(irq.framePending, true);
  assert.equal(irq.irqPending(), true);
  const irq240 = new Vdp();
  irq240.regs[0] = 0x06;
  irq240.regs[1] = 0x68; // display + frame IRQ + 240
  irq240.syncMode();
  irq240.stepMasterDots(240 * 342 + 1);
  assert.equal(irq240.line, 240);
  assert.equal(irq240.framePending, true);

  // Sprite Y=$D0 terminator only applies in 192-line mode.
  const ext = mode4Vdp();
  ext.regs[0] = 0x06;
  ext.regs[1] = 0x50;
  ext.syncMode();
  for (let row = 0; row < 8; row++) ext.vram[32 + row * 4] = 0xff;
  ext.cram[17] = 0x30;
  // Y=$D0 is not a terminator in 224-line mode: it is a normal sprite at
  // line 209, and entries after it are still evaluated.
  ext.vram[0x3f00] = 0xd0; // top at line 209
  ext.vram[0x3f80] = 20; ext.vram[0x3f81] = 1;
  ext.vram[0x3f01] = 50; // normal sprite on line 51, after the $D0 entry
  ext.vram[0x3f82] = 100; ext.vram[0x3f83] = 1;
  ext.renderLine(209);
  assert.equal(ext.lineSprites.length, 1);
  assert.equal(rgbAt(ext.framebuffer, ext.width, 23, 209), 0x0000ff);
  ext.renderLine(51);
  assert.equal(ext.lineSprites.length, 1);
  assert.equal(rgbAt(ext.framebuffer, ext.width, 103, 51), 0x0000ff);

  // VCounter tables for NTSC/PAL x 192/224/240.
  const cases = [
    [new Vdp(), [[218, 0xda], [219, 0xd5], [261, 0xff]]],
    [new Vdp(), [[0, 0], [191, 0xbf]]],
    [pal, [[242, 0xf2], [243, 0xba], [312, 0xff]]]
  ];
  for (const [vdp, pairs] of cases) {
    for (const [line, expected] of pairs) {
      vdp.line = line;
      assert.equal(vdp.vCounter(), expected, `line ${line}`);
    }
  }
  const m224 = new Vdp();
  m224.regs[0] = 0x06; m224.regs[1] = 0x50; m224.syncMode();
  for (const [line, expected] of [[234, 0xea], [235, 0xe5], [261, 0xff]]) {
    m224.line = line; assert.equal(m224.vCounter(), expected, `NTSC224 line ${line}`);
  }
  const m240 = new Vdp();
  m240.regs[0] = 0x06; m240.regs[1] = 0x48; m240.syncMode();
  for (const [line, expected] of [[255, 0xff], [256, 0x00], [261, 0x05]]) {
    m240.line = line; assert.equal(m240.vCounter(), expected, `NTSC240 line ${line}`);
  }
  const p224 = new Vdp({ region: 'pal' });
  p224.regs[0] = 0x06; p224.regs[1] = 0x50; p224.syncMode();
  for (const [line, expected] of [[258, 0x02], [259, 0xca], [312, 0xff]]) {
    p224.line = line; assert.equal(p224.vCounter(), expected, `PAL224 line ${line}`);
  }
  const p240 = new Vdp({ region: 'pal' });
  p240.regs[0] = 0x06; p240.regs[1] = 0x48; p240.syncMode();
  for (const [line, expected] of [[266, 0x0a], [267, 0xd2], [312, 0xff]]) {
    p240.line = line; assert.equal(p240.vCounter(), expected, `PAL240 line ${line}`);
  }

  // H counter skips $94-$E8 (raw > $93 adds $55).
  const h = new Vdp();
  h.dot = 0x93 * 2; assert.equal(h.hCounterLive(), 0x93);
  h.dot = 0x94 * 2; assert.equal(h.hCounterLive(), 0xe9);
  h.dot = 0xff * 2; assert.equal(h.hCounterLive(), 0x54);
});

test('SMS: 224/240 modes resize Sms.height/framebuffer; GG stays cropped', () => {
  const rom = new Uint8Array(0x8000);
  const sys = new Sms(rom);
  const setReg = (reg, val) => { sys.ioWrite(0xbf, val); sys.ioWrite(0xbf, 0x80 | reg); };
  setReg(0, 0x06);
  setReg(1, 0x50);
  assert.equal(sys.height, 224);
  assert.equal(sys.vdp.activeLines, 224);
  assert.equal(sys.framebuffer.length, 256 * 224 * 4);
  setReg(1, 0x48);
  assert.equal(sys.height, 240);
  assert.equal(sys.framebuffer.length, 256 * 240 * 4);

  const gg = new Sms(rom, { model: 'gg' });
  const setGg = (reg, val) => { gg.ioWrite(0xbf, val); gg.ioWrite(0xbf, 0x80 | reg); };
  setGg(0, 0x06);
  setGg(1, 0x50);
  assert.equal(gg.vdp.activeLines, 224);
  assert.equal(gg.height, 144);
  assert.equal(gg.framebuffer.length, 160 * 144 * 4);

  const pal = new Sms(rom, { region: 'pal' });
  assert.equal(pal.vdp.linesPerFrame, 313);
  assert.equal(pal.region, 'pal');
});

test('VDP: TH edge latches H/V counters and freezes port $7E/$7F reads', () => {
  const rom = new Uint8Array(0x8000);
  const sys = new Sms(rom);
  sys.vdp.regs[0] = 0x04; sys.vdp.regs[1] = 0x40; sys.vdp.regs[2] = 0xff;
  sys.vdp.syncMode();
  sys.vdp.line = 50; sys.vdp.dot = 40;
  assert.equal(sys.ioRead(0x7e), 50); // live V counter also updates latch
  assert.equal(sys.vdp.vCounterLatch, 50);
  assert.equal(sys.vdp.hCounterLatched, false);
  assert.equal(sys.ioRead(0x7f), 0x14); // live H counter (dot 40 -> raw 20)

  sys.ioWrite(0x3f, 0x00); // TH A/B outputs low: no rising edge
  assert.equal(sys.vdp.hCounterLatched, false);
  sys.vdp.stepMasterDots(100); // line 50, dot 140
  sys.ioWrite(0x3f, 0x02); // bit 1 input high -> TH A low-to-high, latches
  const latchedH = sys.vdp.hCounterLive();
  assert.equal(latchedH, 0x46); // dot 140 -> raw 70
  assert.equal(sys.vdp.hCounterLatch, latchedH);
  assert.equal(sys.vdp.vCounterLatch, 50);
  assert.equal(sys.vdp.hCounterLatched, true);

  sys.vdp.stepMasterDots(342); // move well into line 51
  assert.equal(sys.vdp.line, 51);
  assert.equal(sys.ioRead(0x7e), 50); // latched V, not live 51
  assert.equal(sys.ioRead(0x7f), latchedH); // latched H, frozen

  sys.ioWrite(0x3f, 0x00); // TH outputs low again
  sys.vdp.stepMasterDots(50); // line 51, dot 190
  sys.ioWrite(0x3f, 0x08); // TH B input rises -> new latch
  assert.equal(sys.vdp.vCounterLatch, 51);
  assert.equal(sys.vdp.hCounterLatch, 0x5f); // dot 190 -> raw 95
  assert.equal(sys.ioRead(0x7e), 51);
  assert.equal(sys.ioRead(0x7f), 0x5f);

  // save/load keeps the latched counters.
  sys.vdp.stepMasterDots(1000);
  const snap = JSON.parse(JSON.stringify(sys.vdp.saveState()));
  const v2 = new Vdp();
  v2.loadState(snap);
  assert.equal(v2.hCounterLatched, true);
  assert.equal(v2.hCounterLatch, 0x5f);
  assert.equal(v2.vCounterLatch, 51);
  assert.equal(v2.readVCounter(), 51);
});

test('VDP: SMS1 quirks option (nametable mask, zoom bug, no extended modes)', () => {
  // Nametable bit 10 forced clear when R2 bit 0 = 0.
  function nameMaskVdp(sms1) {
    const v = mode4Vdp({ sms1Quirks: sms1 });
    v.regs[2] = 0x00; // name table $0000, bit 0 = 0 (SMS1 masks bit 10)
    v.regs[7] = 0;
    // Tile 1: colour 1 (red); tile 2: colour 2 (green).
    for (let row = 0; row < 8; row++) {
      v.vram[32 + row * 4] = 0xff; // tile 1 plane 0
      v.vram[64 + row * 4 + 1] = 0xff; // tile 2 plane 1
    }
    v.cram[1] = 0x03; // red
    v.cram[2] = 0x0c; // green
    // Name table entry row 16 col 0 at $0400 = tile 2.
    v.vram[0x0400] = 2; v.vram[0x0401] = 0;
    // Name table entry at $0000 = tile 1 (masked address on SMS1).
    v.vram[0x0000] = 1; v.vram[0x0001] = 0;
    return v;
  }
  let n = nameMaskVdp(false);
  n.renderLine(128);
  assert.equal(rgbAt(n.framebuffer, n.width, 0, 128), 0x00ff00);
  let q = nameMaskVdp(true);
  q.renderLine(128);
  assert.equal(rgbAt(q.framebuffer, q.width, 0, 128), 0xff0000);

  // Zoom bug: with N sprites on a line, only the first N-4 get horizontal
  // zoom; the rest zoom vertically only. SMS2/GG zoom all.
  function zoomVdp(sms1, count) {
    const v = mode4Vdp({ sms1Quirks: sms1 });
    v.regs[1] = 0x41; // display + zoom
    for (let row = 0; row < 8; row++) v.vram[32 + row * 4] = 0x80; // left column colour 1
    v.cram[17] = 0x30; // blue
    const sat = 0x3f00;
    for (let i = 0; i < count; i++) {
      v.vram[sat + i] = 50;
      v.vram[sat + 0x80 + i * 2] = 0;
      v.vram[sat + 0x81 + i * 2] = 1;
    }
    v.vram[sat + count] = 0xd0;
    return v;
  }
  n = zoomVdp(false, 8);
  n.renderLine(51);
  assert.equal(n.lineSprites.length, 8);
  // Normal zoom: each sprite's left column is doubled horizontally.
  // With all sprites stacked at X=0, the first opaque pixel is from sprite 0.
  assert.equal(rgbAt(n.framebuffer, n.width, 0, 51), 0x0000ff);
  assert.equal(rgbAt(n.framebuffer, n.width, 1, 51), 0x0000ff);
  assert.equal(rgbAt(n.framebuffer, n.width, 2, 51), 0x000000);
  n.renderLine(65);
  assert.equal(rgbAt(n.framebuffer, n.width, 0, 65), 0x0000ff); // vertical zoom row 7*2+1
  assert.equal(rgbAt(n.framebuffer, n.width, 1, 65), 0x0000ff);

  // SMS1 with 8 sprites: first 4 horizontally zoomed, last 4 vertical only.
  // Use separated X positions to observe the last four directly.
  function zoomSeparated(sms1) {
    const v = mode4Vdp({ sms1Quirks: sms1 });
    v.regs[1] = 0x41;
    for (let row = 0; row < 8; row++) v.vram[32 + row * 4] = 0x80;
    v.cram[17] = 0x30;
    for (let i = 0; i < 8; i++) {
      v.vram[0x3f00 + i] = 50;
      v.vram[0x3f80 + i * 2] = i * 20;
      v.vram[0x3f81 + i * 2] = 1;
    }
    v.vram[0x3f08] = 0xd0;
    return v;
  }
  n = zoomSeparated(false);
  n.renderLine(51);
  q = zoomSeparated(true);
  q.renderLine(51);
  for (let i = 0; i < 4; i++) {
    const x = i * 20;
    assert.equal(rgbAt(n.framebuffer, n.width, x + 1, 51), 0x0000ff, `normal sprite ${i}`);
    assert.equal(rgbAt(q.framebuffer, q.width, x + 1, 51), 0x0000ff, `quirk sprite ${i}`);
  }
  for (let i = 4; i < 8; i++) {
    const x = i * 20;
    assert.equal(rgbAt(n.framebuffer, n.width, x + 1, 51), 0x0000ff, `normal sprite ${i}`);
    assert.equal(rgbAt(q.framebuffer, q.width, x + 1, 51), 0x000000, `quirk sprite ${i} not h-zoomed`);
    assert.equal(rgbAt(q.framebuffer, q.width, x, 51), 0x0000ff, `quirk sprite ${i} 1px wide`);
  }
  q.renderLine(65);
  for (let i = 4; i < 8; i++) {
    const x = i * 20;
    assert.equal(rgbAt(q.framebuffer, q.width, x, 65), 0x0000ff, `quirk sprite ${i} still v-zoomed`);
  }

  // Fewer than 5 sprites: SMS1 zooms none horizontally (N-4 <= 0).
  q = zoomSeparated(true);
  // Reduce to 2 sprites by turning entries 2..7 into the 192-line terminator.
  for (let i = 2; i < 8; i++) q.vram[0x3f00 + i] = 0xd0;
  q.renderLine(51);
  assert.equal(q.lineSprites.length, 2);
  assert.equal(rgbAt(q.framebuffer, q.width, 0, 51), 0x0000ff);
  assert.equal(rgbAt(q.framebuffer, q.width, 1, 51), 0x000000);

  // Extended modes are unavailable with SMS1 quirks enabled.
  const quirks224 = new Vdp({ sms1Quirks: true });
  quirks224.regs[0] = 0x06;
  quirks224.regs[1] = 0x50;
  quirks224.syncMode();
  assert.equal(quirks224.activeLines, 192);
  assert.equal(quirks224.height, 192);
  quirks224.regs[1] = 0x48;
  quirks224.syncMode();
  assert.equal(quirks224.activeLines, 192);
});

test('VDP: mid-line save state keeps evaluated sprites and line buffers', () => {
  const v = mode4Vdp();
  setupSpriteLine(v, 2, 50);
  v.stepMasterDots(51 * 342 + 40); // line 51, dot 40: line sprites prepared
  assert.equal(v.line, 51);
  assert.equal(v.lineSprites.length, 2);
  const snap = JSON.parse(JSON.stringify(v.saveState()));
  const v2 = new Vdp();
  v2.loadState(snap);
  assert.equal(v2.line, 51);
  assert.equal(v2.dot, 40);
  assert.equal(v2.lineSprites.length, 2);
  assert.deepEqual(v2.lineSprites[0].planes, v.lineSprites[0].planes);
  const before = Array.from(v.framebuffer);
  v.stepMasterDots(60);
  v2.stepMasterDots(60);
  assert.deepEqual(Array.from(v2.framebuffer), Array.from(v.framebuffer));
  assert.ok(before.length === v.framebuffer.length);
});
