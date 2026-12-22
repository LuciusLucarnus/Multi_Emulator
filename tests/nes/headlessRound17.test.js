import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Nes, Ppu } from '../../systems/nes/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_PATH = join(ROOT, 'tests', 'roms', 'polycore-demo.nes');

function makeSystem(options = {}) {
  const bytes = new Uint8Array(readFileSync(ROM_PATH));
  return new Nes(new NesCartridge(parseInes(bytes)), options);
}

test('headless option is opt-in, passed to the PPU, and survives reset', () => {
  const normal = makeSystem();
  assert.equal(normal.headless, false);
  assert.equal(normal.ppu.headless, false);

  const headless = makeSystem({ headless: true });
  assert.equal(headless.headless, true);
  assert.equal(headless.ppu.headless, true);
  headless.reset();
  assert.equal(headless.ppu.headless, true);
  headless.ppu.reset();
  assert.equal(headless.ppu.headless, true);
});

test('headless boot runs frame timing and NMI exactly like normal emulation', () => {
  const normal = makeSystem();
  const headless = makeSystem({ headless: true });
  for (let i = 0; i < 5; i++) {
    normal.runFrame();
    headless.runFrame();
  }
  assert.equal(headless.frameCount, 5);
  assert.equal(headless.ppu.frame, 5);
  assert.deepEqual(Array.from(headless.ram.subarray(0, 4)), [50, 99, 3, 0]);
  assert.deepEqual(Array.from(headless.ram), Array.from(normal.ram), 'CPU RAM after 5 frames matches normal mode');
  assert.equal(headless.ppu.ctrl, normal.ppu.ctrl);
  assert.equal(headless.ppu.mask, normal.ppu.mask);
  assert.equal(headless.ppu.scanline, normal.ppu.scanline);
  assert.equal(headless.ppu.dot, normal.ppu.dot);
  assert.equal(headless.width, normal.width);
  assert.equal(headless.height, normal.height);
  assert.equal(headless.fps, normal.fps);
  assert.equal(headless.framebuffer, headless.ppu.framebuffer);
});

test('headless PPU leaves pixels black while still latching VBlank and NMI', () => {
  const ppu = new Ppu({ headless: true });
  let nmis = 0;
  ppu.onNmi = () => nmis++;
  ppu.writeReg(0, 0x80); // NMI enable
  // Process scanline 241 dot 1: VBlank flag set and NMI callback pending.
  ppu.scanline = 241;
  ppu.dot = 1;
  ppu.stepDots(1);
  assert.equal(ppu.dot, 2);
  assert.equal(ppu.status & 0x80, 0x80);
  assert.equal(nmis, 0, 'NMI callback is committed at dot 2');
  ppu.stepDots(1);
  assert.equal(ppu.dot, 3);
  assert.equal(nmis, 1);
  // Pre-render dot 1 clears VBlank and pulls NMI low.
  const preRender = ppu.timing.scanlinesPerFrame - 1;
  ppu.scanline = preRender;
  ppu.dot = 1;
  ppu.stepDots(1);
  assert.equal(ppu.status & 0xe0, 0);
  assert.equal(ppu.nmiLine, false);

  // Pixel output is skipped: framebuffer stays opaque black.
  const fb = ppu.framebuffer;
  let nonBlack = 0;
  for (let i = 0; i < fb.length; i += 4) {
    if (fb[i] !== 0 || fb[i + 1] !== 0 || fb[i + 2] !== 0) nonBlack++;
  }
  assert.equal(nonBlack, 0);

  // $2002 reads still clear the VBlank flag and call mapper.onPpuStatusRead.
  const mapper = { seen: null, onPpuStatusRead(value) { this.seen = value; } };
  const ppu2 = new Ppu({ headless: true, mapper });
  ppu2.scanline = 241;
  ppu2.dot = 1;
  ppu2.status = 0x80;
  const status = ppu2.readReg(2);
  assert.equal(status & 0x80, 0x80);
  assert.equal(ppu2.status & 0x80, 0);
  assert.equal(mapper.seen, status);
});

test('headless mode clocks mapper A12 IRQs (MMC3-clone test ROM completes)', () => {
  const bytes = new Uint8Array(readFileSync(join(ROOT, 'tests', 'roms', 'polycore-mapper6.nes')));
  const sys = new Nes(new NesCartridge(parseInes(bytes)), { headless: true });
  for (let i = 0; i < 30; i++) sys.runFrame();
  assert.equal(sys.ppu.frame, 30);
  assert.deepEqual(Array.from(sys.ram.subarray(0, 4)), [1, 1, 1, 1], 'PRG/CHR/IRQ markers set');
  assert.equal(sys.ram[4], 0x43);
  assert.equal(sys.mapper.irqLine, false, 'IRQ handler acknowledged the cartridge IRQ');
});

test('headless mode boots the demo for 30 frames with advancing NMI counter', () => {
  const sys = makeSystem({ headless: true });
  for (let i = 0; i < 30; i++) sys.runFrame();
  assert.equal(sys.frameCount, 30);
  assert.equal(sys.ppu.frame, 30);
  // Setup finishes during frame 2; the NMI counter then advances once per frame.
  assert.equal(sys.ram[2], 28, 'NMI handler counter advanced once per frame after setup');
});
