import test from 'node:test';
import assert from 'node:assert/strict';

import {
  pixelAspect,
  displayAspect,
  parLabel,
  aspectLabel,
  computeDisplaySize,
  formatScale,
} from '../src/display.js';
import { findSystem } from '../src/systems.js';

const NES = findSystem('nes');
const GB = findSystem('gb');
const SMS = findSystem('sms');
const GG = findSystem('gg');
const SNES = findSystem('snes');
const GBA = findSystem('gba');
const MD = findSystem('md');
const PSP = findSystem('psp');
const PS2 = findSystem('ps2');
const PS3 = findSystem('ps3');

test('pixelAspect and displayAspect use the rational pixel aspect ratio', () => {
  assert.equal(pixelAspect(NES.screen), 8 / 7);
  assert.equal(pixelAspect(GB.screen), 1);
  assert.equal(pixelAspect({ width: 10, height: 10, pixelAspect: 1.5 }), 1.5);
  assert.equal(pixelAspect({ width: 10, height: 10 }), 1);
  assert.equal(displayAspect(NES.screen), (256 * 8) / (240 * 7));
  assert.equal(displayAspect(GB.screen), 160 / 144);
  assert.equal(displayAspect(GBA.screen), 1.5);
  assert.equal(displayAspect(PSP.screen), 480 / 272);
});

test('parLabel and aspectLabel produce exact reduced ratios', () => {
  assert.equal(parLabel(NES.screen), '8:7');
  assert.equal(parLabel(GB.screen), '1:1');
  assert.equal(parLabel(MD.screen), '14:15');
  assert.equal(parLabel({ width: 10, height: 10, pixelAspect: 1.25 }), '5:4');
  assert.equal(aspectLabel(NES.screen), '128:105');
  assert.equal(aspectLabel(GB.screen), '10:9');
  assert.equal(aspectLabel(SMS.screen), '4:3');
  assert.equal(aspectLabel(GG.screen), '10:9');
  assert.equal(aspectLabel(GBA.screen), '3:2');
  assert.equal(aspectLabel(SNES.screen), '64:49');
  assert.equal(aspectLabel(MD.screen), '4:3');
  assert.equal(aspectLabel(PSP.screen), '30:17');
  assert.equal(aspectLabel(PS2.screen), '4:3');
  assert.equal(aspectLabel(PS3.screen), '16:9');
});

test('computeDisplaySize picks whole-number vertical scale when it fits', () => {
  // NES 256x240, PAR 8:7 → DAR 1.219; in 800x600 the biggest integer scale is 2 (480px tall).
  const nes = computeDisplaySize(800, 600, 256, 240, 8 / 7);
  assert.deepEqual(nes, { width: 585, height: 480, scale: 2, integer: true });
  assert.ok(Math.abs(nes.width / nes.height - (256 * 8) / (240 * 7)) < 0.01);

  // Square pixels: Game Boy 160x144 in 800x600 → 4x = 640x576.
  const gb = computeDisplaySize(800, 600, 160, 144, 1);
  assert.deepEqual(gb, { width: 640, height: 576, scale: 4, integer: true });

  // Width-limited box: GBA 240x160 in 300x300 → 1x (240x160) fits, 2x (480x320) does not.
  const gba = computeDisplaySize(300, 300, 240, 160, 1);
  assert.deepEqual(gba, { width: 240, height: 160, scale: 1, integer: true });

  // 320x240 in 1000x700 → scale 2 (640x480).
  const ps1 = computeDisplaySize(1000, 700, 320, 240, 1);
  assert.deepEqual(ps1, { width: 640, height: 480, scale: 2, integer: true });
});

test('computeDisplaySize honours width limits on tall or narrow boxes', () => {
  // Wide box but short height: 16:9 1280x720 framebuffer in 800x300 → 0 integer scales fit vertically,
  // so it falls back to the largest fractional fit.
  const hd = computeDisplaySize(800, 300, 1280, 720, 1);
  assert.equal(hd.integer, false);
  assert.ok(hd.width <= 800 && hd.height <= 300);
  assert.ok(Math.abs(hd.width / hd.height - 16 / 9) < 0.03);
  assert.equal(hd.width, 533);
  assert.equal(hd.height, 300);

  // Narrow box for NES (aspect 1.219): 200x600 → fractional width fit.
  const narrow = computeDisplaySize(200, 600, 256, 240, 8 / 7);
  assert.equal(narrow.width, 200);
  assert.equal(narrow.height, 164);
  assert.equal(narrow.integer, false);
  assert.ok(Math.abs(narrow.width / narrow.height - 1.219) < 0.01);
});

test('computeDisplaySize never leaves the box and handles tiny/odd inputs', () => {
  const cases = [
    [1, 1, 256, 240, 8 / 7],
    [50, 40, 256, 240, 8 / 7],
    [120, 500, 320, 240, 1],
    [1920, 1080, 256, 240, 8 / 7],
    [0, 0, 256, 240, 1],
    [-5, 100, 256, 240, 1],
    [640, 480, 1280, 720, 1],
    [400, 400, 160, 144, 1],
  ];
  for (const [w, h, fw, fh, par] of cases) {
    const r = computeDisplaySize(w, h, fw, fh, par);
    assert.ok(r.width >= 1 && r.height >= 1, `size ${w}x${h}`);
    if (w >= 1 && h >= 1) {
      assert.ok(r.width <= Math.max(1, Math.floor(w)), `width ${r.width} <= ${w}`);
      assert.ok(r.height <= Math.max(1, Math.floor(h)), `height ${r.height} <= ${h}`);
    }
    const target = (fw * par) / fh;
    const actual = r.width / r.height;
    if (r.width > 20) assert.ok(Math.abs(actual - target) / target < 0.03, `aspect ${actual} vs ${target}`);
  }
  // 1920x1080 for NES: integer scale 4 (960px tall, 1170px wide) fits; 5 would be 1200px tall.
  const full = computeDisplaySize(1920, 1080, 256, 240, 8 / 7);
  assert.equal(full.height, 960);
  assert.equal(full.width, 1170);
  assert.equal(full.scale, 4);
});

test('formatScale prints integer and fractional scales', () => {
  assert.equal(formatScale({ scale: 3, integer: true }), '3×');
  assert.equal(formatScale({ scale: 0.837, integer: false }), '0.84×');
  assert.equal(formatScale(null), '–');
});
