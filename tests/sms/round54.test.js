import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CPU_CLOCK_NTSC,
  CPU_CLOCK_PAL,
  GG_CPU_CLOCK,
  Vdp,
  createSmsSystem,
} from '../../systems/sms/index.js';
import {
  ROUND54_ROMS,
  ROUND54_ROM_FILES,
  writeRound54Roms,
} from '../../scripts/round54-roms.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BUILD_ROM_DIR = join(ROOT, 'build', 'roms');

function fnv1a(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function loadRom(file, options = {}) {
  return createSmsSystem(new Uint8Array(readFileSync(join(BUILD_ROM_DIR, file))), options);
}

function runFrames(sys, count) {
  for (let i = 0; i < count; i++) sys.runFrame();
  return sys;
}

function pixel(sys, x, y) {
  const i = (y * sys.width + x) * 4;
  return Array.from(sys.framebuffer.slice(i, i + 4));
}

const GOLDEN = {
  'polycore-r54-sms-overflow-off.sms': '74a9ee45',
  'polycore-r54-sms-nocollision-off.sms': '74a9ee45',
  'polycore-r54-sms-vint-off.sms': '74a9ee45',
  'polycore-r54-gg-pal-clock.gg': 'f3303e45',
};

test('Round 54 SMS/GG: test ROMs are generated deterministically into build/roms', () => {
  const written = writeRound54Roms();
  assert.equal(written.length, 4);
  assert.equal(ROUND54_ROM_FILES.length, 4);
  assert.deepEqual(ROUND54_ROM_FILES, Object.keys(GOLDEN));
  for (const [file, builder] of ROUND54_ROMS) {
    const built = builder();
    const onDisk = new Uint8Array(readFileSync(join(BUILD_ROM_DIR, file)));
    assert.equal(built.length, 0x8000, `${file} is a 32 KiB Sega ROM`);
    assert.deepEqual(built, onDisk, `${file} matches build/roms`);
  }
});

test('Round 54 SMS/GG: golden framebuffer hashes for all four R54 ROMs (frame 5, stable from frame 4)', () => {
  for (const [file, expected] of Object.entries(GOLDEN)) {
    const options = file.endsWith('.gg') ? { model: 'gg', region: 'pal' } : {};
    const sys = loadRom(file, options);
    const hashes = [];
    for (let i = 0; i < 5; i++) {
      sys.runFrame();
      hashes.push(fnv1a(sys.framebuffer));
    }
    assert.equal(hashes[4], expected, `${file} golden hash at frame 5 (${hashes.join(' ')})`);
    assert.equal(hashes[3], expected, `${file} is stable from frame 4`);
  }
});

test('Round 54 SMS: overflow flag is set and collision flag is not set while display is off', () => {
  // Overflow: nine sprites on a line, display off (R1 bit 6 = 0). The VINT
  // handler's status read must include bit 6, and the displayed result tile
  // (tile 2 = green) proves the captured byte on screen.
  const overflow = runFrames(loadRom('polycore-r54-sms-overflow-off.sms'), 5);
  const overflowStatus = overflow.read8(0xc000);
  assert.equal(overflowStatus & 0x40, 0x40, 'overflow flag set with display off');
  assert.equal(overflow.read8(0xc010), 1, 'frame IRQ handler ran');
  assert.deepEqual(pixel(overflow, 0, 0), [0, 255, 0, 255], 'result tile 2 visible');
  assert.deepEqual(pixel(overflow, 80, 0), [255, 0, 0, 255], 'background tile 1 visible');

  // Collision: two overlapping opaque sprites, display off. Status must not
  // contain bit 5; tile 2 (green) confirms the clear bit.
  const noCol = runFrames(loadRom('polycore-r54-sms-nocollision-off.sms'), 5);
  const noColStatus = noCol.read8(0xc000);
  assert.equal(noColStatus & 0x20, 0, 'collision flag stays clear with display off');
  assert.equal(noColStatus & 0x80, 0x80, 'VINT flag still set with display off');
  assert.deepEqual(pixel(noCol, 0, 0), [0, 255, 0, 255], 'no-collision result tile 2');
});

test('Round 54 SMS: VDP frame interrupt fires during display-off time (VINT flag + IRQ line)', () => {
  const sys = runFrames(loadRom('polycore-r54-sms-vint-off.sms'), 5);
  const status = sys.read8(0xc000);
  assert.equal(status & 0x80, 0x80, 'VINT flag set while display is off');
  assert.equal(sys.read8(0xc010), 1, 'frame IRQ was delivered while display is off');
  assert.deepEqual(pixel(sys, 0, 0), [0, 255, 0, 255], 'VINT result tile 2 visible');

  // Direct VDP check: framePending is raised on line activeLines independent
  // of R1 bit 6, and overflow works while collision is suppressed.
  const makeVdp = (displayOn) => {
    const v = new Vdp({ model: 'sms', region: 'ntsc' });
    v.regs[0] = 0x04;
    v.regs[1] = 0x20 | (displayOn ? 0x40 : 0x00);
    v.regs[2] = 0xff;
    v.regs[5] = 0xff;
    // Opaque tile 1 at pattern address $20 (colour 1 in all rows).
    for (let row = 0; row < 8; row++) v.vram[0x20 + row * 4] = 0xff;
    // Two overlapping opaque sprites on line 33.
    v.vram[0x3f00] = 0x20;
    v.vram[0x3f01] = 0x20;
    v.vram[0x3f02] = 0xd0;
    for (let i = 0; i < 2; i++) {
      v.vram[0x3f80 + i * 2] = 0x80;
      v.vram[0x3f81 + i * 2] = 1;
    }
    return v;
  };

  const off = makeVdp(false);
  off.stepMasterDots(342 * 33 + 1); // prepareLine(33) at dot 0 of line 33
  assert.equal(off.overflowFlag, false);
  // Add 8 more sprites and re-evaluate on the next frame line 33.
  for (let i = 2; i < 10; i++) {
    off.vram[0x3f00 + i] = 0x20;
    off.vram[0x3f81 + i * 2] = 1;
  }
  off.collisionFlag = false;
  off.overflowFlag = false;
  off.stepMasterDots(342 * 262); // one full frame
  assert.equal(off.overflowFlag, true, 'overflow set on line 33 with display off');
  assert.equal(off.collisionFlag, false, 'collision not set with display off');
  off.stepMasterDots(342 * (192 - (off.line === 0 ? 0 : off.line)) + 1);
  assert.equal(off.framePending, true, 'framePending set at line 192 with display off');
  assert.equal(off.irqPending(), true, 'frame IRQ asserted (R1 bit 5)');

  const on = makeVdp(true);
  on.stepMasterDots(342 * 34);
  assert.equal(on.collisionFlag, true, 'same overlapping sprites set collision when display is on');
});

test('Round 54 Game Gear: PAL mode keeps the fixed GG CPU clock and 313-line PAL frame', () => {
  assert.equal(CPU_CLOCK_NTSC, 3579545);
  assert.equal(CPU_CLOCK_PAL, 3546893);
  assert.equal(GG_CPU_CLOCK, 3579545);

  const ggPal = loadRom('polycore-r54-gg-pal-clock.gg', { model: 'gg', region: 'pal' });
  assert.equal(ggPal.model, 'gg');
  assert.equal(ggPal.region, 'pal');
  assert.equal(ggPal.cpuClock, GG_CPU_CLOCK, 'GG PAL uses 3.579545 MHz, not the SMS PAL clock');
  assert.equal(ggPal.vdp.linesPerFrame, 313);
  const frameDots = ggPal.vdp.dotsPerLine * ggPal.vdp.linesPerFrame;
  assert.equal(frameDots, 342 * 313);
  // CPU cycles per frame are fixed by the VDP dot ratio (2 CPU cycles = 3 dots).
  const frameCpuCycles = (frameDots * 2) / 3;
  assert.equal(frameCpuCycles, 71364);
  const ggPalFps = (ggPal.cpuClock * 1.5) / frameDots;
  assert.ok(Math.abs(ggPalFps - 50.162) < 0.01, `GG PAL effective fps ${ggPalFps}`);

  const smsPal = createSmsSystem(new Uint8Array(readFileSync(join(BUILD_ROM_DIR, 'polycore-r54-sms-vint-off.sms'))), { region: 'pal' });
  assert.equal(smsPal.cpuClock, CPU_CLOCK_PAL, 'SMS PAL keeps the 3.546893 MHz PAL clock');
  assert.equal(smsPal.vdp.linesPerFrame, 313);
  const smsPalFps = (smsPal.cpuClock * 1.5) / frameDots;
  assert.ok(Math.abs(smsPalFps - 49.700) < 0.01, `SMS PAL effective fps ${smsPalFps}`);
  assert.ok(ggPalFps > smsPalFps, 'GG PAL runs faster than SMS PAL with the fixed GG clock');

  // The ROM's visible marker proves GG port $00 bit 5 (PAL) and the 160x144
  // crop: green = PAL tile 2 in the cropped window.
  const pal = runFrames(ggPal, 5);
  assert.equal(pal.width, 160);
  assert.equal(pal.height, 144);
  assert.deepEqual(pixel(pal, 64 - 48, 32 - 24), [0, 255, 0, 255], 'GG PAL result tile 2 visible');
  assert.equal(fnv1a(pal.framebuffer), 'f3303e45');

  // The same ROM in NTSC mode reads port $00 bit 5 = 0 and shows tile 3
  // (blue on GG CRAM) with a different framebuffer hash.
  const ntsc = runFrames(loadRom('polycore-r54-gg-pal-clock.gg', { model: 'gg', region: 'ntsc' }), 5);
  assert.equal(ntsc.cpuClock, GG_CPU_CLOCK);
  assert.equal(ntsc.vdp.linesPerFrame, 262);
  assert.deepEqual(pixel(ntsc, 64 - 48, 32 - 24), [0, 0, 255, 255], 'GG NTSC result tile 3 visible');
  assert.equal(fnv1a(ntsc.framebuffer), '5c03cbc5');
});
