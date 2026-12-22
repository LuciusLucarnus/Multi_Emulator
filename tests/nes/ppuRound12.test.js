import test from 'node:test';
import assert from 'node:assert/strict';
import { PAL_TIMING } from '../../systems/nes/Timing.js';
import {
  OAM_DECAY_DOTS,
  Ppu,
  RENDER_TOGGLE_DELAY_DOTS,
  oamDecayByte,
} from '../../systems/nes/Ppu.js';
import {
  createPpuFixture,
  writeChrTile,
  writeVramViaPpu,
} from '../helpers/fixtures.js';

const BLACK = 0x0f;
const WHITE = 0x30;
const RED = 0x16;
const BLUE = 0x12;

function writePalette(ppu, bytes) {
  writeVramViaPpu(ppu, 0x3f00, bytes);
  ppu.writeReg(6, 0x00);
  ppu.writeReg(6, 0x00);
}

function settleRendering(ppu, bits = 0x1e) {
  ppu.writeReg(1, bits);
  ppu.stepDots(RENDER_TOGGLE_DELAY_DOTS);
}

function advanceTo(ppu, scanline, dot) {
  const delta = scanline * 341 + dot - (ppu.scanline * 341 + ppu.dot);
  assert.ok(delta >= 0, 'target must not be in the past');
  ppu.stepDots(delta);
  assert.equal(ppu.scanline, scanline);
  assert.equal(ppu.dot, dot);
}

function fillNametable(ppu, base, tile) {
  for (let i = 0; i < 960; i++) ppu.ppuBusWrite(base + i, tile);
  for (let i = 0; i < 64; i++) ppu.ppuBusWrite(base + 0x3c0 + i, 0);
}

test('Round 12 PPU: $2006 second-write early open-bus sliver affects one fetch dot', () => {
  const { ppu, chr } = createPpuFixture({ mirroring: 'vertical' });
  writeChrTile(chr, 1, new Array(8).fill(0xff), new Array(8).fill(0));
  writeChrTile(chr, 2, new Array(8).fill(0), new Array(8).fill(0xff));
  writePalette(ppu, [BLACK, WHITE, RED, BLUE]);
  fillNametable(ppu, 0x2000, 0);
  ppu.ppuBusWrite(0x2000, 1); // nametable row 0, column 0
  ppu.ppuBusWrite(0x2020, 2); // nametable row 1, column 0 (open-bus low byte $20)
  settleRendering(ppu, 0x0a);

  advanceTo(ppu, 10, 9); // background nametable fetch phase (dot & 7 == 1)
  ppu.v = 0;
  ppu.t = 0;
  ppu.w = 0;
  ppu.writeReg(6, 0x20); // first write: open bus becomes $20
  ppu.writeReg(6, 0x00); // second write: intended v = $2000
  assert.equal(ppu.v, 0x2000);
  assert.deepEqual(ppu.ppuAddrGlitch, { dot: 9, scanline: 10, low: 0x20 });
  ppu.tick(); // dot 9 fetch sees v low byte $20 -> $2020 (tile 2), not $2000 (tile 1)
  assert.equal(ppu.fetchTileId, 2, 'glitched fetch reads the open-bus address for one dot');
  assert.equal(ppu.ppuAddrGlitch, null, 'sliver clears after the current dot');
  assert.equal(ppu.v, 0x2000, 'committed v remains the intended address');

  // Rendering disabled: no early-write fetch sliver is created.
  const idle = createPpuFixture().ppu;
  idle.scanline = 10;
  idle.dot = 9;
  idle.w = 0;
  idle.writeReg(6, 0x20);
  idle.writeReg(6, 0x00);
  assert.equal(idle.ppuAddrGlitch, null);
});

test('Round 12 PPU: dot-257/258 coarse-X glitch for $2005/$2006 first writes', () => {
  // $2005 first write at dot 257: v reload takes coarse X from open bus >> 3,
  // while t keeps the intended coarse X.
  const { ppu } = createPpuFixture({ mirroring: 'vertical' });
  settleRendering(ppu, 0x0a);
  advanceTo(ppu, 10, 257);
  ppu.t = 0;
  ppu.v = 0;
  ppu.w = 0;
  ppu.openBus = 0x20; // $20 >> 3 = coarse X 4
  ppu.writeReg(5, 0x18); // intended coarse X = 3, fine X = 0
  assert.equal(ppu.t & 0x1f, 3, 't keeps intended coarse X');
  assert.equal(ppu.earlyCoarseXOverride, 4);
  ppu.tick(); // dot 257 horizontal reload + override
  assert.equal(ppu.v & 0x1f, 4, 'v coarse X came from open bus');
  assert.equal(ppu.t & 0x1f, 3);
  assert.equal(ppu.earlyCoarseXOverride, null);

  // $2006 first write at dot 257: open-bus bits 2-3 set the nametable reload.
  const first = createPpuFixture({ mirroring: 'vertical' }).ppu;
  settleRendering(first, 0x0a);
  advanceTo(first, 10, 257);
  first.t = 0;
  first.v = 0;
  first.w = 0;
  first.openBus = 0x24; // ($24 >> 2) & 3 = 1 -> nametable 1
  first.writeReg(6, 0x20); // intended t high byte $20 -> nametable bits 0
  assert.equal(first.earlyNametableOverride, 0x0400);
  first.tick();
  assert.equal(first.v & 0x0c00, 0x0400, 'v nametable came from open bus');
  assert.equal(first.t & 0x0c00, 0x0000, 't keeps the intended nametable');

  // Second $2006 write and second $2005 write at dot 257 do not use the
  // coarse-X/nametable open-bus override (only vertical bits are written).
  const second = createPpuFixture({ mirroring: 'vertical' }).ppu;
  settleRendering(second, 0x0a);
  advanceTo(second, 10, 257);
  second.t = 0x2000;
  second.v = 0x2000;
  second.w = 1;
  second.openBus = 0x20;
  second.writeReg(6, 0x05); // second $2006 write: coarse X = 5
  assert.equal(second.earlyCoarseXOverride, null);
  assert.equal(second.earlyNametableOverride, null);
  second.tick();
  assert.equal(second.v & 0x1f, 5, 'second $2006 write keeps its intended coarse X');

  const scroll2 = createPpuFixture({ mirroring: 'vertical' }).ppu;
  settleRendering(scroll2, 0x0a);
  advanceTo(scroll2, 10, 257);
  scroll2.t = 0x2000 | 7;
  scroll2.v = 0x2000;
  scroll2.w = 1;
  scroll2.openBus = 0x20;
  scroll2.writeReg(5, 0x55); // second $2005 write: vertical bits only
  assert.equal(scroll2.earlyCoarseXOverride, null);
  scroll2.tick();
  assert.equal(scroll2.v & 0x1f, 7, 'second $2005 write leaves coarse X from t');
});

test('Round 12 PPU: $2003 OAMADDR write copies rows on 2C02G NTSC, not on PAL', () => {
  const { ppu } = createPpuFixture();
  for (let i = 0; i < 256; i++) ppu.oam[i] = i;
  ppu.oamAddr = 0x40; // source row 8
  ppu.openBus = 0x20; // open-bus row 4 (sprites 8/9)
  ppu.writeReg(3, 0x80); // destination row 16
  assert.deepEqual(
    Array.from(ppu.oam.subarray(0x20, 0x28)),
    [0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47],
    'old OAMADDR row copied over open-bus row',
  );
  assert.deepEqual(
    Array.from(ppu.oam.subarray(0x80, 0x88)),
    [0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47],
    'open-bus row then copied over the destination row',
  );
  assert.deepEqual(Array.from(ppu.oam.subarray(0x40, 0x48)), [0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47]);
  assert.equal(ppu.oamAddr, 0x80);
  assert.equal(ppu.oam[0x48], 0x48, 'neighbor rows untouched');

  // Rendering enabled: aligns on odd dot < 257, not on the following even dot.
  const active = createPpuFixture().ppu;
  settleRendering(active);
  for (let i = 0; i < 256; i++) active.oam[i] = i;
  active.scanline = 10;
  active.dot = 9;
  active.oamAddr = 0x08; // row 1
  active.openBus = 0x20; // row 4
  active.writeReg(3, 0x30); // row 6
  assert.equal(active.oam[0x20], 0x08, 'odd visible dot corrupts rows');
  assert.equal(active.oam[0x30], 0x08);
  for (let i = 0; i < 256; i++) active.oam[i] = i;
  active.oamAddr = 0x08;
  active.openBus = 0x20;
  active.dot = 10;
  active.writeReg(3, 0x30);
  assert.equal(active.oam[0x20], 0x20, 'even visible dot does not corrupt');
  assert.equal(active.oam[0x30], 0x30);

  // PAL 2C07 OAMADDR works correctly (no row corruption).
  const pal = createPpuFixture();
  pal.ppu.timing = PAL_TIMING;
  pal.ppu.reset();
  for (let i = 0; i < 256; i++) pal.ppu.oam[i] = i;
  pal.ppu.oamAddr = 0x40;
  pal.ppu.openBus = 0x20;
  pal.ppu.writeReg(3, 0x80);
  assert.equal(pal.ppu.oamAddr, 0x80);
  assert.equal(pal.ppu.oam[0x20], 0x20);
  assert.equal(pal.ppu.oam[0x80], 0x80);
});

test('Round 12 PPU: $2002 read on dot 2 suppresses a pending dot-1 NMI callback', () => {
  const { ppu } = createPpuFixture();
  let nmis = 0;
  ppu.onNmi = () => nmis++;
  ppu.writeReg(0, 0x80);
  advanceTo(ppu, 241, 0);
  ppu.tick(); // dot 0 -> at dot 1
  ppu.tick(); // dot 1 processed: VBL set, callback pending until dot 2
  assert.ok(ppu.status & 0x80);
  assert.equal(ppu.nmiLine, true);
  assert.equal(ppu.nmiCallbackPending, true);
  assert.equal(nmis, 0, 'dot 1 itself does not commit the JS callback');
  ppu.tick(); // dot 2 processed without a read: callback commits
  assert.equal(nmis, 1);
  assert.equal(ppu.nmiCallbackPending, false);
  assert.equal(ppu.nmiLine, true);

  // Read $2002 on dot 2 after dot 1 raised the NMI line: no callback reaches
  // the CPU, status still reports VBL set and clears it.
  const suppressed = createPpuFixture().ppu;
  let suppressedNmis = 0;
  suppressed.onNmi = () => suppressedNmis++;
  suppressed.writeReg(0, 0x80);
  advanceTo(suppressed, 241, 0);
  suppressed.tick(); // dot 0 -> dot 1 pending
  suppressed.tick(); // dot 1 -> at dot 2, pending
  assert.equal(suppressed.nmiCallbackPending, true);
  const value = suppressed.readReg(2);
  assert.equal(value & 0x80, 0x80, 'dot-2 read still sees VBL set');
  assert.equal(suppressed.status & 0x80, 0, 'dot-2 read clears VBL');
  assert.equal(suppressed.nmiLine, false);
  assert.equal(suppressed.nmiCallbackPending, false);
  assert.equal(suppressed.nmiSuppressed, true);
  suppressed.tick(); // dot 2 processed: suppressed, no callback
  assert.equal(suppressedNmis, 0, 'NMI callback was cancelled by the dot-2 read');
  // Next frame still receives a normal NMI.
  suppressed.stepDots(89342 - 2); // from scanline 241 dot 3 to next frame 241 dot 1
  assert.equal(suppressed.scanline, 241);
  assert.equal(suppressed.dot, 1);
  suppressed.tick(); // dot 1 pending
  suppressed.tick(); // dot 2 commit
  assert.equal(suppressedNmis, 1, 'NMI works again on the following frame');

  // Pending callback state survives save/load mid-window.
  const saved = createPpuFixture().ppu;
  saved.writeReg(0, 0x80);
  advanceTo(saved, 241, 0);
  saved.tick();
  saved.tick(); // dot 2 pending
  const state = saved.saveState();
  assert.equal(state.nmiCallbackPending, true);
  const fresh = new Ppu({ mapper: saved.mapper, mirroring: saved.mirroring });
  let freshNmis = 0;
  fresh.onNmi = () => freshNmis++;
  fresh.loadState(state);
  fresh.tick(); // process dot 2
  assert.equal(freshNmis, 1);
});

test('Round 12 PPU: OAM DRAM decay on NTSC, refresh while rendering, and save-state', () => {
  const { ppu } = createPpuFixture();
  ppu.oam.fill(0xff);
  ppu.oamAddr = 0; // row 0 is refreshed every dot, other rows decay
  // A normal NTSC vblank (20 scanlines) is shorter than the decay window.
  ppu.stepDots(20 * 341);
  assert.equal(ppu.oam[0x80], 0xff, 'OAM survives a normal NTSC vblank');
  ppu.stepDots(OAM_DECAY_DOTS - 20 * 341 - 1);
  assert.equal(ppu.oam[0x80], 0xff, 'no decay just before the retention limit');
  assert.equal(ppu.oamDecayTimers[0], 0, 'active OAMADDR row stays refreshed');
  ppu.stepDots(1);
  assert.equal(ppu.oam[0], 0xff, 'row selected by OAMADDR persists');
  assert.equal(ppu.oam[1], 0xff);
  for (let row = 1; row < 32; row++) {
    for (let i = 0; i < 8; i++) {
      const addr = row * 8 + i;
      assert.equal(ppu.oam[addr], oamDecayByte(addr), `row ${row} byte ${i} decayed`);
    }
  }
  // Writing a byte refreshes the whole 8-byte row timer and stores the value.
  ppu.oamAddr = 0x08;
  ppu.writeReg(4, 0x99);
  assert.equal(ppu.oam[0x08], 0x99);
  assert.equal(ppu.oamDecayTimers[1], 0);
  ppu.oamAddr = 0; // keep a different row as the always-refreshed OAMADDR row
  ppu.stepDots(100);
  assert.equal(ppu.oam[0x08], 0x99, 'freshly written row does not decay immediately');

  // Save/load keeps per-row decay timers.
  const state = ppu.saveState();
  assert.equal(state.oamDecayTimers[1], 100);
  const fresh = new Ppu({ mapper: ppu.mapper, mirroring: ppu.mirroring });
  fresh.loadState(state);
  assert.equal(fresh.oamDecayTimers[1], 100);
  assert.equal(fresh.oam[0x08], 0x99);

  // Rendering enabled refreshes all OAM rows every rendered scanline.
  const active = createPpuFixture().ppu;
  settleRendering(active);
  active.oam.fill(0xaa);
  active.oamAddr = 0;
  active.stepDots(OAM_DECAY_DOTS + 5000);
  assert.equal(active.oam[0x80], 0xaa, 'rendering keeps all rows fresh');
  assert.equal(active.oam[0x00], 0xaa);
});

test('Round 12 PPU: PAL forced refresh increments OAMADDR and prevents OAM decay', () => {
  const pal = createPpuFixture();
  pal.ppu.timing = PAL_TIMING;
  pal.ppu.reset();

  // Scanlines 265-310: increment on even dots 2..340, never dot 0.
  pal.ppu.scanline = 265;
  pal.ppu.dot = 0;
  pal.ppu.oamAddr = 5;
  pal.ppu.tick();
  assert.equal(pal.ppu.oamAddr, 5, 'dot 0 does not increment');
  pal.ppu.dot = 2;
  pal.ppu.tick();
  assert.equal(pal.ppu.oamAddr, 6, 'dot 2 increments');
  pal.ppu.tick(); // dot 3
  assert.equal(pal.ppu.oamAddr, 6, 'odd dots do not increment');
  pal.ppu.tick(); // dot 4
  assert.equal(pal.ppu.oamAddr, 7);
  pal.ppu.scanline = 311;
  pal.ppu.dot = 2;
  pal.ppu.tick();
  assert.equal(pal.ppu.oamAddr, 7, 'scanline 311 ends forced refresh');

  // A full 71-line PAL vblank survives despite exceeding the NTSC decay
  // window because scanlines 265-310 refresh every row.
  pal.ppu.reset();
  pal.ppu.timing = PAL_TIMING;
  pal.ppu.oam.fill(0xff);
  pal.ppu.oamAddr = 0;
  pal.ppu.scanline = 240;
  pal.ppu.dot = 0;
  pal.ppu.stepDots(71 * 341); // scanline 240 dot 0 -> 311 dot 0
  assert.equal(pal.ppu.scanline, 311);
  assert.equal(pal.ppu.oam[0x80], 0xff, 'PAL forced refresh prevents decay');
  assert.equal(pal.ppu.oam[0x01], 0xff);
  assert.ok(OAM_DECAY_DOTS < 71 * 341, 'vblank is longer than the NTSC decay window');

  // Forced refresh also blocks $2004 writes during scanlines 265-310.
  pal.ppu.scanline = 265;
  pal.ppu.dot = 10;
  pal.ppu.oamAddr = 0x10;
  pal.ppu.writeReg(4, 0x55);
  assert.equal(pal.ppu.oam[0x10], 0xff, '$2004 write ignored during PAL forced refresh');
});

test('Round 12 PPU: legacy save states load new fields with safe defaults', () => {
  const { ppu } = createPpuFixture();
  const state = ppu.saveState();
  delete state.nmiCallbackPending;
  delete state.oamDecayTimers;
  delete state.earlyCoarseXOverride;
  delete state.ppuAddrGlitch;
  const fresh = new Ppu({ mapper: ppu.mapper, mirroring: ppu.mirroring });
  fresh.loadState(state);
  assert.equal(fresh.nmiCallbackPending, false);
  assert.equal(fresh.earlyCoarseXOverride, null);
  assert.equal(fresh.ppuAddrGlitch, null);
  assert.equal(fresh.oamDecayTimers[0], 0);
  assert.equal(fresh.oamDecayTimers[31], 0);
});
