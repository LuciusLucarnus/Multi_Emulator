import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createSmsSystem, parseSmsRom, SMS_BUTTONS } from '../../systems/sms/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SMS_PATH = join(ROOT, 'tests/roms/sms/polycore-sms-demo.sms');
const GG_PATH = join(ROOT, 'tests/roms/sms/polycore-gg-demo.gg');

const RED = 0xff0000, BLUE = 0x0000ff, WHITE = 0xffffff, YELLOW = 0xffff00, MAGENTA = 0xff00ff;

function pixelAt(sys, x, y) {
  const i = (y * sys.width + x) * 4;
  const fb = sys.framebuffer;
  return (fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2];
}

function runFrames(sys, n) {
  for (let i = 0; i < n; i++) sys.runFrame();
}

function countColors(sys) {
  const counts = new Map();
  const fb = sys.framebuffer;
  for (let i = 0; i < fb.length; i += 4) {
    const c = (fb[i] << 16) | (fb[i + 1] << 8) | fb[i + 2];
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  return counts;
}

test('demo ROMs: generated files exist with valid Sega headers and checksums', () => {
  for (const [file, model, regionCode] of [[SMS_PATH, 'sms', 4], [GG_PATH, 'gg', 6]]) {
    const data = readFileSync(file);
    assert.equal(data.length, 0x8000, `${file} size`);
    assert.equal(data.subarray(0x7ff0, 0x7ff8).toString('latin1'), 'TMR SEGA');
    assert.equal(data[0x7fff] >> 4, regionCode);
    assert.equal(data[0x7fff] & 0x0f, 0x0c); // 32 KiB
    let sum = 0;
    for (let i = 0; i < 0x7ff0; i++) sum = (sum + data[i]) & 0xffff;
    const headerSum = data[0x7ffa] | (data[0x7ffb] << 8);
    assert.equal(headerSum, sum, `${file} checksum`);
    const cart = parseSmsRom(data);
    assert.equal(cart.model, model);
    assert.equal(cart.header.productCode, 1234);
    assert.equal(cart.header.version, 0);
    assert.equal(cart.header.checksum, sum);
    // Vector area: reset jumps into ROM, IRQ/NMI handlers are JP instructions.
    assert.equal(data[0], 0xc3);
    assert.equal(data[0x38], 0xc3);
    assert.equal(data[0x66], 0xc3);
  }
});

for (const cfg of [
  { name: 'SMS', file: SMS_PATH, model: 'sms', width: 256, height: 192, ox: 0, oy: 0, gg: false },
  { name: 'Game Gear', file: GG_PATH, model: 'gg', width: 160, height: 144, ox: 48, oy: 24, gg: true }
]) {
  test(`${cfg.name} demo ROM: init, rendering, scrolling, sprites, movement, sound, pause/start`, () => {
    const data = readFileSync(cfg.file);
    const sys = createSmsSystem(data);
    assert.equal(sys.model, cfg.model);
    assert.equal(sys.width, cfg.width);
    assert.equal(sys.height, cfg.height);

    runFrames(sys, 7);
    sys.drainSamples(); // drop boot-time samples (before stereo setup finished)
    // Initialization finished, main loop halted waiting for VBlank, display on.
    assert.equal(sys.cpu.halted, true, 'main loop should wait in HALT');
    assert.equal(sys.vdp.regs[1] & 0x40, 0x40, 'display enabled');
    assert.equal(sys.vdp.regs[0] & 0x04, 0x04, 'mode 4');
    assert.equal(sys.vdp.regs[2], 0xff);
    assert.equal(sys.vdp.regs[5], 0xff);
    assert.equal(sys.vdp.scrollYLatch, 0);
    const vram = sys.vdp.vram;
    // Pattern, name table, CRAM and SAT were loaded through the VDP ports.
    assert.equal(vram[0], 0);
    assert.equal(vram[0x20], 0xff); // tile 1 plane 0 solid
    assert.equal(vram[0x60], 0xff); // tile 3 row 0 plane 0
    assert.equal(vram[0x3800], 1); assert.equal(vram[0x3802], 2); // alternating name table
    assert.equal(vram[0x3f00], 99);
    assert.equal(vram[0x3f01], 119);
    assert.equal(vram[0x3f02], 0xd0); // SAT terminator
    assert.equal(vram[0x3f80], 100); // sprite 0 X
    assert.equal(vram[0x3f81], 3); // sprite 0 tile
    assert.equal(vram[0x3f82], 60 + 2 * sys.read8(0xc002)); // sprite 1 auto-moves +2 per frame
    assert.equal(vram[0x3f83], 3);
    // Palette: CRAM bg red/white/blue and sprite yellow/magenta/white.
    assert.equal(sys.vdp.colorRGB(1), BLUE);
    assert.equal(sys.vdp.colorRGB(2), RED);
    assert.equal(sys.vdp.colorRGB(4), WHITE);
    assert.equal(sys.vdp.colorRGB(17), YELLOW);
    assert.equal(sys.vdp.colorRGB(18), MAGENTA);
    assert.equal(sys.vdp.colorRGB(19), WHITE);

    // Scrolling: R8 increases every frame (mod 256) and the framebuffer changes.
    const scrollBefore = sys.vdp.regs[8];
    const snapshot = sys.framebuffer.slice();
    sys.runFrame();
    assert.equal(sys.vdp.regs[8], (scrollBefore + 1) & 0xff);
    let changed = false;
    for (let i = 0; i < snapshot.length; i++) if (snapshot[i] !== sys.framebuffer[i]) { changed = true; break; }
    assert.equal(changed, true, 'scrolling must change the picture');

    // Colors present in the rendered frame: background tiles and both sprites.
    const colors = countColors(sys);
    assert.ok(colors.get(BLUE) > 1000, 'blue tile visible');
    assert.ok(colors.get(RED) > 1000, 'red checker visible');
    assert.ok(colors.get(WHITE) > 1000, 'white checker/border visible');
    assert.ok(colors.get(YELLOW) > 10, 'sprite body visible');
    assert.ok(colors.get(MAGENTA) > 10, 'sprite core visible');

    // Sprite 0 is at source (100, 99): top scanline = Y+1 = 100, X = 100.
    const sx = sys.vdp.vram[0x3f80] - cfg.ox;
    const sy = sys.vdp.vram[0x3f00] + 1 - cfg.oy;
    assert.equal(pixelAt(sys, sx, sy), WHITE); // top-left border pixel
    assert.equal(pixelAt(sys, sx + 2, sy + 2), MAGENTA); // inner 4x4 core
    assert.equal(pixelAt(sys, sx + 1, sy + 1), YELLOW); // body between border and core

    // Movement via controller port $DC: Right + Down for 2 frames.
    const pxStart = sys.read8(0xc000);
    const pyStart = sys.read8(0xc001);
    const satXStart = vram[0x3f80];
    const satYStart = vram[0x3f00];
    sys.setButtons(0, SMS_BUTTONS.RIGHT | SMS_BUTTONS.DOWN);
    runFrames(sys, 2);
    sys.setButtons(0, 0);
    assert.equal(sys.read8(0xc000), (pxStart + 2) & 0xff);
    assert.equal(sys.read8(0xc001), (pyStart + 2) & 0xff);
    // IRQ handler copied the updated coordinates into the SAT (one frame lag).
    assert.equal(vram[0x3f80], (satXStart + 1) & 0xff);
    assert.equal(vram[0x3f00], (satYStart + 1) & 0xff);
    // Two frames without input: the SAT and the visible picture both settle
    // on the final player position (102, 100 -> top scanline 101).
    runFrames(sys, 2);
    assert.equal(vram[0x3f80], (satXStart + 2) & 0xff);
    assert.equal(vram[0x3f00], (satYStart + 2) & 0xff);
    const mx = vram[0x3f80] - cfg.ox, my = vram[0x3f00] + 1 - cfg.oy;
    assert.equal(pixelAt(sys, mx, my), WHITE);
    assert.equal(pixelAt(sys, mx + 2, my + 2), MAGENTA);

    // Sound: PSG registers programmed, VBlank IRQ varies tone low nibble each frame.
    assert.deepEqual(sys.psg.volume, [0, 2, 15, 15]);
    assert.equal(sys.psg.tone[0] & 0x3f0, 0x1f0);
    assert.equal(sys.psg.tone[1], 0x1a3);
    assert.equal(sys.psg.tone[0] & 0x00f, sys.read8(0xc002) & 0x00f);
    const frameA = sys.read8(0xc002);
    const toneA = sys.psg.tone[0] & 0x00f;
    sys.runFrame();
    assert.equal(sys.read8(0xc002), (frameA + 1) & 0xff);
    assert.equal(sys.psg.tone[0] & 0x00f, (toneA + 1) & 0x0f);
    const samples = sys.drainSamples();
    let maxL = 0, maxR = 0, peak = 0;
    if (cfg.gg) {
      assert.equal(samples.length % 2, 0);
      for (let i = 0; i < samples.length; i += 2) {
        maxL = Math.max(maxL, Math.abs(samples[i]));
        maxR = Math.max(maxR, Math.abs(samples[i + 1]));
      }
      // GG demo stereo $21: right = channel 0 (volume 0), left = channel 1 (volume 2).
      assert.equal(sys.psg.stereo, 0x21);
      assert.equal(sys.ioRead(0x06), 0x21);
      assert.ok(maxL > 0.05, `left peak ${maxL}`);
      assert.ok(maxR > 0.1, `right peak ${maxR}`);
      assert.ok(maxR > maxL, 'channel 0 is louder than channel 1');
    } else {
      for (const v of samples) peak = Math.max(peak, Math.abs(v));
      assert.ok(samples.length > 700);
      assert.ok(peak > 0.1, `audio peak ${peak}`);
    }

    // Pause (SMS) / Start (GG) NMI and Start-Pause register.
    const pausesBefore = sys.read8(0xc004);
    if (cfg.gg) {
      assert.equal(sys.ioRead(0x00) & 0x80, 0x80); // Start released
      sys.setStart(true);
      assert.equal(sys.ioRead(0x00), 0x40); // Start pressed (active low)
      sys.runFrame();
      assert.equal(sys.read8(0xc004), pausesBefore + 1);
      sys.setStart(false);
      assert.equal(sys.ioRead(0x00) & 0x80, 0x80);
    } else {
      sys.setPause(true);
      sys.runFrame();
      assert.equal(sys.read8(0xc004), pausesBefore + 1);
      sys.setPause(false);
    }
    // Demo continues to run after NMI.
    const frameBefore = sys.read8(0xc002);
    sys.runFrame();
    assert.equal(sys.read8(0xc002), (frameBefore + 1) & 0xff);
    assert.equal(sys.cpu.halted, true);

    // Save-state round-trip on the running demo produces identical future state.
    const state0 = sys.saveState();
    runFrames(sys, 2);
    const stateA = sys.saveState();
    sys.loadState(JSON.parse(JSON.stringify(state0)));
    runFrames(sys, 2);
    const stateB = sys.saveState();
    assert.deepEqual(stateB, stateA);
  });
}

test('demo ROMs: SMS demo can be forced into Game Gear mode with model option', () => {
  const data = readFileSync(SMS_PATH);
  const sys = createSmsSystem(data, { model: 'gg' });
  assert.equal(sys.model, 'gg');
  assert.equal(sys.width, 160);
  assert.equal(sys.height, 144);
  runFrames(sys, 7);
  // Same ROM, cropped viewport: VDP/SAT state matches the SMS demo.
  assert.equal(sys.cpu.halted, true);
  assert.equal(sys.vdp.vram[0x3f80], 100);
  assert.equal(sys.vdp.vram[0x3f01], 119);
  // GG CRAM decode of the SMS palette bytes still renders a non-empty picture.
  const colors = countColors(sys);
  assert.ok(colors.size >= 3, 'forced GG mode should render tiles and sprites');
  // Without a GG stereo write in this ROM, PSG stays mono (both sides on).
  assert.equal(sys.psg.stereo, 0xff);
});
