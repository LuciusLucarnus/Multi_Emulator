import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryBus, OPEN_BUS_DECAY_CYCLES } from '../../core/MemoryBus.js';
import {
  NES_PALETTE_RGB,
  PPU_OPEN_BUS_DECAY_DOTS,
  Ppu,
  RENDER_TOGGLE_DELAY_DOTS,
} from '../../systems/nes/Ppu.js';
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

function fillNametable(ppu, base, tile) {
  for (let i = 0; i < 960; i++) ppu.ppuBusWrite(base + i, tile);
  for (let i = 0; i < 64; i++) ppu.ppuBusWrite(base + 0x3c0 + i, 0);
}

function writePalette(ppu, bytes) {
  writeVramViaPpu(ppu, 0x3f00, bytes);
  ppu.writeReg(6, 0x00);
  ppu.writeReg(6, 0x00);
}

function settleRendering(ppu, bits = 0x1e) {
  ppu.writeReg(1, bits);
  ppu.stepDots(RENDER_TOGGLE_DELAY_DOTS);
}

/** Advance forward within the current frame to an exact scanline/dot. */
function advanceTo(ppu, scanline, dot) {
  const delta = scanline * 341 + dot - (ppu.scanline * 341 + ppu.dot);
  assert.ok(delta >= 0, 'target must not be in the past');
  ppu.stepDots(delta);
  assert.equal(ppu.scanline, scanline);
  assert.equal(ppu.dot, dot);
}

test('Round 11 PPU: rendering-toggle delay is dot-exact and save-state safe', () => {
  const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
  writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0xff));
  writePalette(ppu, [BLACK, WHITE, RED, BLUE]);
  fillNametable(ppu, 0x2000, 1);

  assert.equal(ppu.renderingEnabled(), false);
  ppu.writeReg(1, 0x0a);
  assert.equal(ppu.renderingEnabled(), false, 'bits 3/4 are not immediate');
  ppu.tick();
  ppu.tick();
  ppu.tick();
  assert.equal(ppu.renderingEnabled(), false, 'still disabled after 3 dots');
  ppu.tick();
  assert.equal(ppu.renderingEnabled(), true, 'enabled on the 4th dot');

  // Non-rendering PPUMASK bits (greyscale) are immediate.
  assert.equal(ppu.paletteRead(0x3f02), RED);
  ppu.writeReg(1, 0x0b);
  assert.equal(ppu.paletteRead(0x3f02), RED & 0x30, 'greyscale applies immediately');

  // Mid-scanline disable: 3 more rendered pixels, then the backdrop.
  ppu.writeReg(1, 0x0a);
  ppu.stepDots(RENDER_TOGGLE_DELAY_DOTS); // settle again
  advanceTo(ppu, 5, 20);
  ppu.writeReg(1, 0x00);
  ppu.stepDots(1); // x=19
  assert.deepEqual(pixelAt(ppu.framebuffer, 19, 5), paletteRgb(NES_PALETTE_RGB, BLUE));
  ppu.stepDots(2); // x=20,21
  assert.deepEqual(pixelAt(ppu.framebuffer, 21, 5), paletteRgb(NES_PALETTE_RGB, BLUE));
  ppu.stepDots(1); // x=22: delayed toggle applies on the 4th dot
  assert.deepEqual(pixelAt(ppu.framebuffer, 22, 5), paletteRgb(NES_PALETTE_RGB, BLACK));

  // Save/load in the middle of a pending toggle.
  ppu.writeReg(1, 0x18);
  ppu.stepDots(2);
  assert.equal(ppu.renderingEnabled(), false);
  assert.equal(ppu.renderToggleDelay, 2);
  const state = ppu.saveState();
  const fresh = new Ppu({ mapper: ppu.mapper, mirroring: ppu.mirroring });
  fresh.loadState(state);
  assert.equal(fresh.renderToggleDelay, 2);
  assert.equal(fresh.pendingRenderBits, 0x18);
  assert.equal(fresh.renderingEnabled(), false);
  fresh.tick();
  assert.equal(fresh.renderingEnabled(), false);
  fresh.tick();
  assert.equal(fresh.renderingEnabled(), true);
});

test('Round 11 PPU: OAMADDR refresh bug, evaluation start and 257-320 zeroing', () => {
  const { ppu } = createPpuFixture({ mirroring: 'vertical' });
  settleRendering(ppu);

  // Visible line sprite fetch slots force OAMADDR to 0.
  ppu.scanline = 10;
  ppu.dot = 256;
  ppu.oamAddr = 0x40;
  ppu.tick(); // dot 256 processed, dot 257 pending
  assert.equal(ppu.oamAddr, 0x40, 'still nonzero just before dot 257');
  ppu.tick(); // dot 257 processed
  assert.equal(ppu.oamAddr, 0, 'dot 257 resets OAMADDR');
  ppu.oamAddr = 0x7f;
  ppu.dot = 320;
  ppu.tick(); // dot 320 processed
  assert.equal(ppu.oamAddr, 0, 'dot 320 still resets OAMADDR');
  // Pre-render line also zeroes it.
  ppu.scanline = 261;
  ppu.dot = 257;
  ppu.oamAddr = 0x55;
  ppu.tick();
  assert.equal(ppu.oamAddr, 0, 'pre-render sprite fetch resets OAMADDR');

  // With rendering disabled OAMADDR is untouched.
  ppu.scanline = 10;
  ppu.dot = 257;
  ppu.writeReg(1, 0x00);
  ppu.stepDots(RENDER_TOGGLE_DELAY_DOTS);
  ppu.oamAddr = 0x40;
  ppu.stepDots(10);
  assert.equal(ppu.oamAddr, 0x40, 'rendering off keeps OAMADDR');

  // Refresh bug: at evaluation start, OAM[OAMADDR & $F8 .. +7] is copied to OAM[0..7].
  const bug = createPpuFixture({ mirroring: 'vertical' });
  settleRendering(bug.ppu);
  advanceTo(bug.ppu, 10, 64);
  for (let i = 0; i < 256; i++) bug.ppu.oam[i] = i;
  bug.ppu.oamAddr = 0x10;
  bug.ppu.tick(); // dot 64 -> dot 65 pending
  assert.deepEqual(Array.from(bug.ppu.oam.subarray(0, 8)), [0, 1, 2, 3, 4, 5, 6, 7]);
  bug.ppu.tick(); // dot 65: start evaluation + refresh copy
  assert.deepEqual(
    Array.from(bug.ppu.oam.subarray(0, 8)),
    [16, 17, 18, 19, 20, 21, 22, 23],
    '8-byte row at OAMADDR & $F8 copied over OAM[0..7]',
  );
  assert.deepEqual(Array.from(bug.ppu.oam.subarray(16, 24)), [16, 17, 18, 19, 20, 21, 22, 23]);
  assert.equal(bug.ppu.evalStartAddr, 0x10);
  assert.equal(bug.ppu.evalOffset, 0);
  assert.equal(bug.ppu.evalFirstSlotZero, true);
  assert.equal(bug.ppu.evalIndex, 5, 'evaluation started at sprite 4 and advanced one sprite');
});

test('Round 11 PPU: unaligned OAMADDR reinterprets bytes and saved evaluation state restores', () => {
  const { ppu } = createPpuFixture({ mirroring: 'vertical' });
  settleRendering(ppu);
  advanceTo(ppu, 10, 64);
  ppu.oam.fill(0xff);
  // Starting at byte $11: next line 11 accepts Y=9 at $11 followed by tile/attr/x at $12..$14.
  ppu.oam[0x11] = 9;
  ppu.oam[0x12] = 5;
  ppu.oam[0x13] = 2;
  ppu.oam[0x14] = 40;
  ppu.oamAddr = 0x11;
  ppu.tick();
  ppu.tick(); // dot 65
  assert.equal(ppu.evalOffset, 1);
  assert.equal(ppu.evalStartAddr, 0x11);
  assert.equal(ppu.evalFirstSlotZero, true);
  assert.equal(ppu.secondary.length, 1);
  assert.equal(ppu.secondary[0].y, 9, 'Y copied on the dot-65 tick');
  assert.equal(ppu.evalByte, 1, 'remaining bytes copy on the next three ticks');
  ppu.stepDots(6); // dots 66..71: tile, attr and X
  assert.deepEqual(
    { ...ppu.secondary[0] },
    { index: 0, y: 9, tile: 5, attr: 2, x: 40, row: 1 },
    'first sprite at unaligned OAMADDR is treated as sprite 0',
  );
  assert.equal(ppu.evalOamAddr, 0x14, 'last copied byte is X at $14');

  const state = ppu.saveState();
  const fresh = new Ppu({ mapper: ppu.mapper, mirroring: ppu.mirroring });
  fresh.loadState(state);
  assert.equal(fresh.evalStarted, true);
  assert.equal(fresh.evalOffset, 1);
  assert.equal(fresh.evalStartAddr, 0x11);
  assert.equal(fresh.evalFirstSlotZero, true);
  assert.deepEqual(Array.from(fresh.oam.subarray(0x10, 0x18)), Array.from(ppu.oam.subarray(0x10, 0x18)));
  assert.equal(fresh.secondary[0].index, 0);
});

test('Round 11 PPU: rendering-time OAMDATA writes are ignored with a glitchy OAMADDR bump', () => {
  const { ppu } = createPpuFixture();
  settleRendering(ppu);
  ppu.oamAddr = 0x21;
  ppu.oam[0x21] = 0xaa;
  ppu.scanline = 10;
  ppu.dot = 10;
  ppu.writeReg(4, 0x55);
  assert.equal(ppu.oam[0x21], 0xaa, 'write during rendering does not touch OAM');
  assert.equal(ppu.oamAddr, 0x25, 'low two bits kept, high six bits increment by one sprite');

  ppu.writeReg(1, 0x00);
  ppu.stepDots(RENDER_TOGGLE_DELAY_DOTS);
  ppu.oamAddr = 0x21;
  ppu.writeReg(4, 0x55);
  assert.equal(ppu.oam[0x21], 0x55, 'rendering off writes OAM normally');
  assert.equal(ppu.oamAddr, 0x22);
});

test('Round 11 open bus: CPU and PPU latches decay to 0 after ~600 ms and refresh on access', () => {
  // CPU bus (MemoryBus).
  const bus = new MemoryBus(0x100);
  bus.openBusValue = 0xab;
  bus.stepOpenBusDecay(OPEN_BUS_DECAY_CYCLES - 1);
  assert.equal(bus.openBusValue, 0xab, 'still valid just before the 600 ms window');
  bus.stepOpenBusDecay(1);
  assert.equal(bus.openBusValue, 0, 'decays to 0 after the window');
  bus.refreshOpenBus(0x34);
  assert.equal(bus.openBusValue, 0x34);
  bus.stepOpenBusDecay(OPEN_BUS_DECAY_CYCLES - 10);
  bus.write8(0x10, 0x5a); // unmapped write drives the bus and refreshes the latch
  assert.equal(bus.openBusValue, 0x5a);
  assert.equal(bus.openBusDecayCycles, 0);
  bus.stepOpenBusDecay(OPEN_BUS_DECAY_CYCLES - 1);
  assert.equal(bus.read8(0x20), 0x5a, 'open-bus read repeats the last value and refreshes');
  assert.equal(bus.openBusDecayCycles, 0);
  bus.stepOpenBusDecay(OPEN_BUS_DECAY_CYCLES);
  assert.equal(bus.openBusValue, 0);

  // PPU I/O bus.
  const { ppu } = createPpuFixture();
  ppu.writeReg(5, 0xab);
  assert.equal(ppu.openBus, 0xab);
  ppu.stepOpenBusDecay(PPU_OPEN_BUS_DECAY_DOTS - 1);
  assert.equal(ppu.openBus, 0xab);
  ppu.stepOpenBusDecay(1);
  assert.equal(ppu.openBus, 0);
  ppu.writeReg(5, 0xcd);
  ppu.stepDots(10);
  assert.equal(ppu.openBus, 0xcd);
  assert.equal(ppu.openBusDecay, 10, 'tick advances decay by one dot');
  // Write-only register read returns the latch and refreshes decay.
  assert.equal(ppu.readReg(0), 0xcd);
  assert.equal(ppu.openBusDecay, 0);
  // Save/load keeps the decay timer.
  ppu.stepDots(25);
  const state = ppu.saveState();
  const fresh = new Ppu({ mapper: ppu.mapper, mirroring: ppu.mirroring });
  fresh.loadState(state);
  assert.equal(fresh.openBus, 0xcd);
  assert.equal(fresh.openBusDecay, 25);
  fresh.stepOpenBusDecay(PPU_OPEN_BUS_DECAY_DOTS - 25);
  assert.equal(fresh.openBus, 0);
  // $2002 low bits read from the decayed latch (0) and then latch the result.
  fresh.status = 0x80;
  assert.equal(fresh.readReg(2), 0x80);
  assert.equal(fresh.openBus, 0x80);
  fresh.stepDots(PPU_OPEN_BUS_DECAY_DOTS);
  assert.equal(fresh.openBus, 0);
  assert.equal(fresh.readReg(0), 0);
});

test('Round 11 PPU conflicts: $2002 VBL race suppresses the flag and NMI', () => {
  // Read one PPU clock before VBL: flag stays clear, no NMI for this frame.
  const early = createPpuFixture().ppu;
  early.writeReg(0, 0x80);
  let earlyNmi = 0;
  early.onNmi = () => earlyNmi++;
  early.stepDots(241 * 341); // scanline 241 dot 0
  assert.equal(early.scanline, 241);
  assert.equal(early.dot, 0);
  assert.equal(early.readReg(2) & 0x80, 0, 'one dot before VBL reads clear');
  assert.equal(early.vblankSuppressed, true);
  early.stepDots(2); // process dots 0 and 1
  assert.equal(early.status & 0x80, 0, 'VBL flag was suppressed');
  assert.equal(earlyNmi, 0, 'NMI was suppressed');
  assert.equal(early.vblankSuppressed, false);
  // Next frame behaves normally again.
  early.stepDots(341 * 262 - 1);
  assert.equal(early.scanline, 241);
  assert.equal(early.dot, 1);
  early.tick(); // dot 1: edge pending until dot 2
  assert.equal(earlyNmi, 0);
  assert.equal(early.nmiCallbackPending, true);
  early.tick(); // dot 2: commits NMI normally
  assert.equal(earlyNmi, 1, 'next frame NMI fires normally');

  // Read on the VBL dot itself: reads set, clears the flag, suppresses NMI.
  const same = createPpuFixture().ppu;
  same.writeReg(0, 0x80);
  let sameNmi = 0;
  same.onNmi = () => sameNmi++;
  same.scanline = 241;
  same.dot = 1;
  const value = same.readReg(2);
  assert.equal(value & 0x80, 0x80, 'same-clock read sees VBL set');
  assert.equal(same.status & 0x80, 0, 'same-clock read clears VBL');
  assert.equal(same.vblEdgeConsumed, true);
  same.tick();
  assert.equal(same.status & 0x80, 0, 'VBL edge is not applied again');
  assert.equal(sameNmi, 0, 'same-clock read pulls NMI back before the CPU sees it');
});

test('Round 11 PPU conflicts: PPUADDR second write ANDs with simultaneous X/Y increments', () => {
  const { ppu } = createPpuFixture({ mirroring: 'vertical' });
  settleRendering(ppu);

  // Dot 256: coarse-X AND fine-Y increment both conflict.
  ppu.scanline = 10;
  ppu.dot = 256;
  ppu.v = 0;
  ppu.t = 0;
  ppu.w = 0;
  ppu.writeReg(6, 0x3f);
  ppu.writeReg(6, 0xff);
  assert.equal(ppu.t, 0x1001, 't takes AND of incremented old v and new t');
  assert.equal(ppu.v, 0x1001, 'v takes the same conflicted value');
  ppu.tick(); // dot 256: natural increments are skipped for conflicted components
  assert.equal(ppu.v, 0x1001);

  // Dot 16: coarse-X-only conflict.
  ppu.scanline = 10;
  ppu.dot = 16;
  ppu.v = 0;
  ppu.t = 0;
  ppu.w = 0;
  ppu.writeReg(6, 0x3f);
  ppu.writeReg(6, 0xff);
  assert.equal(ppu.t, 0x3be1, 'only coarse-X/nametable bits are ANDed on that dot');
  assert.equal(ppu.v, 0x3be1);
  ppu.tick(); // dot 16 natural coarse-X increment skipped
  assert.equal(ppu.v, 0x3be1);

  // Save state keeps short-lived conflict fields.
  ppu.scanline = 12;
  ppu.dot = 16;
  ppu.pendingT = undefined;
  ppu.v = 0;
  ppu.t = 0;
  ppu.w = 0;
  ppu.writeReg(6, 0x3f);
  ppu.writeReg(6, 0xff);
  const state = ppu.saveState();
  const fresh = new Ppu({ mapper: ppu.mapper, mirroring: ppu.mirroring });
  fresh.loadState(state);
  assert.equal(fresh.skipCoarseXIncrementDot, 16);
  assert.equal(fresh.v, 0x3be1);
  fresh.tick();
  assert.equal(fresh.v, 0x3be1);
});

test('Round 11 PPU conflicts: $2007 during rendering increments X+Y and conflicts on dot 257 / pre-render', () => {
  const { ppu } = createPpuFixture({ mirroring: 'vertical' });
  settleRendering(ppu);

  // Ordinary rendering dot: both coarse X and fine Y increment, ignoring ctrl bit 2.
  ppu.scanline = 10;
  ppu.dot = 20;
  ppu.ctrl = 0x04; // linear +32 would be 0x2020 if used
  ppu.v = 0x2000;
  ppu.writeReg(7, 0x55);
  assert.equal(ppu.v, 0x3001, 'coarse X=1 and fine Y=1 after $2007 during rendering');

  // Coinciding with the natural dot-16 coarse-X increment does not double-increment.
  ppu.scanline = 10;
  ppu.dot = 16;
  ppu.v = 0x2000;
  ppu.writeReg(7, 0x55);
  assert.equal(ppu.v, 0x3001);
  ppu.tick(); // dot 16 natural coarse-X increment skipped
  assert.equal(ppu.v, 0x3001);

  // Dot 257: horizontal reload from t ANDs with the $2007 coarse-X increment.
  ppu.scanline = 10;
  ppu.dot = 257;
  ppu.v = 0x0000;
  ppu.t = 0x3fff;
  ppu.readReg(7);
  assert.equal(ppu.t, 0x3be1, 't horizontal bits ANDed with incremented v');
  assert.equal(ppu.v, 0x1001);
  ppu.tick(); // dot 257 copyHorizontal uses conflicted t
  assert.equal(ppu.v, 0x1001);

  // Pre-render dots 280-304: vertical reload ANDs with the $2007 fine-Y increment.
  ppu.scanline = 261;
  ppu.dot = 280;
  ppu.v = 0x0000;
  ppu.t = 0x3fff;
  ppu.readReg(7);
  assert.equal(ppu.t, 0x141f, 't vertical bits ANDed while horizontal stays from t');
  assert.equal(ppu.v, 0x1001);
  ppu.tick(); // dot 280 copyVertical writes conflicted vertical bits
  assert.equal(ppu.v, 0x1001);
});

test('Round 11 PPU conflicts: early-write glitches at dot 257 and PPUSCROLL fine X', () => {
  const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
  writeChrTile(chr, 1, new Array(8).fill(0xaa), new Array(8).fill(0x55));
  writePalette(ppu, [BLACK, WHITE, RED, BLUE]);
  fillNametable(ppu, 0x2000, 1);
  settleRendering(ppu, 0x0a);

  // PPUCTRL write starting at dot 257 uses the old open bus for the nametable
  // copied into v on that dot, while t keeps the intended value.
  ppu.scanline = 10;
  ppu.dot = 257;
  ppu.t = 0;
  ppu.v = 0;
  ppu.openBus = 0x20; // open-bus low nametable bits = 0
  ppu.writeReg(0, 0x01); // intended nametable = right
  assert.equal(ppu.t & 0x0400, 0x0400, 't has the intended nametable');
  assert.equal(ppu.earlyNametableOverride, 0);
  ppu.tick(); // dot 257 copies horizontal from t, then applies open-bus override
  assert.equal(ppu.v & 0x0400, 0, 'v got the open-bus nametable for the next line');
  assert.equal(ppu.earlyNametableOverride, null);

  // PPUSCROLL first write mid-scanline uses open-bus low 3 bits for that one
  // dot of fine X, then the intended fine X applies from the next dot.
  const glitch = createPpuFixture({ mirroring: 'vertical' });
  writeChrTile(glitch.chr, 1, new Array(8).fill(0xaa), new Array(8).fill(0x55));
  writePalette(glitch.ppu, [BLACK, WHITE, RED, BLUE]);
  fillNametable(glitch.ppu, 0x2000, 1);
  settleRendering(glitch.ppu, 0x0a);
  advanceTo(glitch.ppu, 10, 25);
  glitch.ppu.openBus = 0x35; // low 3 bits = 5
  glitch.ppu.w = 0;
  glitch.ppu.writeReg(5, 0x00); // intended fine X = 0
  assert.deepEqual(glitch.ppu.fineXGlitch, { dot: 25, x: 5 });
  glitch.ppu.tick(); // dot 25 -> x=24 uses glitched fine X=5 (colour 2 = red)
  assert.deepEqual(pixelAt(glitch.ppu.framebuffer, 24, 10), paletteRgb(NES_PALETTE_RGB, RED));
  assert.equal(glitch.ppu.fineXGlitch, null);
  glitch.ppu.tick(); // dot 26 -> x=25 uses intended fine X=0 (colour 2)
  assert.deepEqual(pixelAt(glitch.ppu.framebuffer, 25, 10), paletteRgb(NES_PALETTE_RGB, RED));
});

test('Round 11 PPU: old save states load with safe rendering-toggle and decay defaults', () => {
  const { ppu } = createPpuFixture();
  ppu.mask = 0x1e;
  ppu.renderBits = 0x18;
  const state = ppu.saveState();
  delete state.renderBits;
  delete state.pendingRenderBits;
  delete state.renderToggleDelay;
  delete state.openBusDecay;
  delete state.evalStarted;
  delete state.evalStartAddr;
  delete state.evalOffset;
  delete state.evalFirstSlotZero;
  delete state.skipCoarseXIncrementDot;
  delete state.skipFineYIncrement;
  delete state.earlyNametableOverride;
  delete state.fineXGlitch;
  const fresh = new Ppu({ mapper: ppu.mapper, mirroring: 'horizontal' });
  fresh.loadState(state);
  assert.equal(fresh.renderBits, 0x18, 'legacy mask enables rendering immediately');
  assert.equal(fresh.renderToggleDelay, 0);
  assert.equal(fresh.openBusDecay, 0);
  assert.equal(fresh.evalStarted, false);
  assert.equal(fresh.evalOffset, 0);
  assert.equal(fresh.skipCoarseXIncrementDot, -1);
});
