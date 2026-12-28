import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vdp, createSmsSystem } from '../../systems/sms/index.js';
import {
  ROUND56_ROM_FILES,
  writeRound56Roms,
} from '../../scripts/round56-roms.js';
import {
  checkRomState,
  runStateCheckFolder,
} from '../../scripts/statecheck.js';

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

function pixel(sys, x, y) {
  const i = (y * sys.width + x) * 4;
  return Array.from(sys.framebuffer.slice(i, i + 4));
}

function makeMode4Vdp(options = {}) {
  const v = new Vdp(options);
  v.regs[0] = 0x04; // Mode 4
  v.regs[1] = 0x40; // display on
  v.regs[2] = 0xff; // name table $3800
  v.regs[5] = 0xff; // SAT $3F00
  v.regs[6] = 0xfb; // sprite pattern $0000
  v.regs[7] = 0x00; // backdrop colour 0
  v.regs[8] = 0x00;
  v.regs[9] = 0x00;
  v.syncMode();
  // Tile 1: solid colour 1.
  for (let row = 0; row < 8; row++) v.vram[32 + row * 4] = 0xff;
  // Empty SAT with terminator $D0 in every Y slot.
  v.vram.fill(0xd0, 0x3f00, 0x4000);
  return v;
}

function setSat(v, index, y, x, tile) {
  const base = 0x3f00;
  v.vram[base + index] = y;
  v.vram[base + 0x80 + index * 2] = x;
  v.vram[base + 0x81 + index * 2] = tile;
}

/* ------------------------------------------------------------------ */
/* SMS/GG collision pair ROM and direct VDP collision pair coverage    */
/* ------------------------------------------------------------------ */

test('Round 56 SMS: collision-pair ROM reports SAT pair 2/5, line 33, dot 84', () => {
  writeRound56Roms();
  const data = new Uint8Array(readFileSync(join(BUILD_ROM_DIR, 'polycore-r56-sms-collision-pair.sms')));
  const sys = createSmsSystem(data);
  let pair = null;
  let overflowAtPair = null;
  for (let frame = 0; frame < 5 && !pair; frame++) {
    for (let i = 0; i < 300000 && !pair; i++) {
      sys.step();
      if (sys.vdp.collisionPair) {
        pair = { ...sys.vdp.collisionPair };
        overflowAtPair = sys.vdp.overflowFlag;
      }
    }
    if (!pair) sys.runFrame();
  }
  assert.deepEqual(pair, { first: 2, second: 5, line: 33, dot: 84 });
  assert.equal(overflowAtPair, false, 'no sprite overflow in the collision ROM');
  while (sys.frames < 5) sys.runFrame();
  assert.equal(sys.read8(0xc000), 0xa0, 'VINT saw VBlank + collision, overflow clear');
  assert.deepEqual(pixel(sys, 0, 0), [0, 255, 0, 255], 'ROM shows result tile 2 (green)');
  assert.equal(
    fnv1a(sys.framebuffer),
    '74a9ee45',
    'R56 SMS collision-pair ROM frame 5 golden framebuffer',
  );
});

test('Round 56 SMS VDP: Mode 4 and TMS collisions record the first opaque SAT pair', () => {
  const v = makeMode4Vdp();
  setSat(v, 0, 80, 16, 1); // off-line spacer (keeps terminator scan alive)
  setSat(v, 1, 10, 20, 1); // visible line 11, x=20..27
  setSat(v, 2, 10, 24, 1); // visible line 11, x=24..31
  setSat(v, 3, 0xd0, 0, 0);
  v.renderLine(11);
  assert.equal(v.collisionFlag, true);
  assert.deepEqual(v.collisionPair, { first: 1, second: 2, line: 11, dot: 24 });
  assert.equal(v.readStatus() & 0x20, 0x20);
  assert.equal(v.collisionFlag, false, 'readStatus clears the collision flag');
  assert.equal(v.collisionPair, null, 'readStatus clears the collision pair');

  const tms = new Vdp();
  tms.regs[0] = 0x00;
  tms.regs[1] = 0x40; // display on, Graphics I
  tms.regs[2] = 0x0e;
  tms.regs[3] = 0x20;
  tms.regs[4] = 0x00;
  tms.regs[5] = 0x76; // SAT $3B00
  tms.regs[6] = 0x00;
  for (let row = 0; row < 8; row++) tms.vram[2 * 8 + row] = 0xff; // solid pattern 2
  // Entry 0: y=0 -> line 1, x=16; entry 1: y=0, x=18; entry 2 terminator.
  tms.vram.set([0, 16, 2, 1, 0, 18, 2, 1, 0xd0], 0x3b00);
  tms.renderLine(1);
  assert.equal(tms.collisionFlag, true);
  assert.deepEqual(tms.collisionPair, { first: 0, second: 1, line: 1, dot: 18 });
  tms.readStatus();
  assert.equal(tms.collisionFlag, false);
  assert.equal(tms.collisionPair, null);
});

/* ------------------------------------------------------------------ */
/* SMS/GG line IRQ delay: exactly 316 master dots                      */
/* ------------------------------------------------------------------ */

test('Round 56 SMS VDP: line IRQ delay is exactly 316 dots and survives save/load mid-countdown', () => {
  const v = new Vdp({ region: 'ntsc' });
  v.regs[0] = 0x14; // mode 4 + IE1
  v.regs[10] = 40;
  v.lineCounter = 40;
  v.readStatus();
  v.stepMasterDots(40 * 342); // line 40 dot 0
  assert.equal(v.line, 40);
  assert.equal(v.dot, 0);
  v.stepMasterDots(1); // process line 40 dot 0: start counter at 316, then 315
  assert.equal(v.dot, 1);
  assert.equal(v.lineIrqCountdown, 315);
  assert.equal(v.linePending, false);
  v.stepMasterDots(314); // process dots 1..314
  assert.equal(v.dot, 315);
  assert.equal(v.lineIrqCountdown, 1);
  assert.equal(v.linePending, false, '315 processed dots do not fire the line IRQ');
  assert.equal(v.irqPending(), false);

  const saved = v.saveState();
  assert.equal(saved.lineIrqCountdown, 1);
  const restored = new Vdp({ region: 'ntsc' });
  restored.loadState(JSON.parse(JSON.stringify(saved)));
  assert.equal(restored.lineIrqCountdown, 1);

  v.stepMasterDots(1); // dot 315 -> 316th dot, countdown reaches 0
  restored.stepMasterDots(1);
  for (const candidate of [v, restored]) {
    assert.equal(candidate.dot, 316);
    assert.equal(candidate.lineIrqCountdown, 0);
    assert.equal(candidate.linePending, true, 'line IRQ pending exactly after 316 dots');
    assert.equal(candidate.irqPending(), true);
  }
});

/* ------------------------------------------------------------------ */
/* Game Gear stereo ROM, save state and statecheck                     */
/* ------------------------------------------------------------------ */

test('Round 56 GG: stereo ROM sets port $06=$21, routes channels L/R and produces stereo audio', () => {
  writeRound56Roms();
  const data = new Uint8Array(readFileSync(join(BUILD_ROM_DIR, 'polycore-r56-gg-stereo.gg')));
  const sys = createSmsSystem(data, { model: 'gg' });
  for (let i = 0; i < 5; i++) sys.runFrame();
  assert.equal(sys.model, 'gg');
  assert.equal(sys.psg.stereo, 0x21, 'stereo register: channel 0 right, channel 1 left');
  assert.equal(sys.ioRead(0x06), 0x21, 'port $06 reads the stereo register back');
  assert.deepEqual(sys.psg.channelStereo(0), { left: false, right: true });
  assert.deepEqual(sys.psg.channelStereo(1), { left: true, right: false });
  assert.deepEqual(pixel(sys, 0, 0), [0, 255, 0, 255], 'ROM shows readback result tile 2');
  assert.equal(
    fnv1a(sys.framebuffer),
    'c8d6e445',
    'R56 GG stereo ROM frame 5 golden framebuffer',
  );

  sys.drainSamples(); // drop boot samples
  sys.runFrame();
  const samples = sys.drainSamples();
  assert.ok(samples.length > 1000 && samples.length % 2 === 0, 'stereo sample pairs');
  let l = 0;
  let r = 0;
  for (let i = 0; i < samples.length; i += 2) {
    l += samples[i] * samples[i];
    r += samples[i + 1] * samples[i + 1];
  }
  const half = samples.length / 2;
  const rmsL = Math.sqrt(l / half);
  const rmsR = Math.sqrt(r / half);
  assert.ok(rmsR > 0.1, `right channel active (${rmsR})`);
  assert.ok(rmsL > 0.05, `left channel active (${rmsL})`);
  assert.ok(rmsR > rmsL * 1.4, `right (channel 0 full) louder than left (channel 1 volume 4): ${rmsR} vs ${rmsL}`);

  const state = sys.saveState();
  assert.equal(state.psg.stereo, 0x21, 'stereo register is part of the save state');
  assert.ok('collisionPair' in state.vdp, 'collisionPair field exists in the VDP state');
  const restored = createSmsSystem(data, { model: 'gg' });
  restored.loadState(JSON.parse(JSON.stringify(state)));
  assert.equal(restored.psg.stereo, 0x21);
  assert.deepEqual(restored.psg.channelStereo(0), { left: false, right: true });
  assert.deepEqual(restored.psg.channelStereo(1), { left: true, right: false });
});

test('Round 56 SMS/GG save state: collision pair and stereo flags survive round-trip', () => {
  const v = makeMode4Vdp();
  setSat(v, 0, 80, 16, 1);
  setSat(v, 1, 10, 20, 1);
  setSat(v, 2, 10, 24, 1);
  setSat(v, 3, 0xd0, 0, 0);
  v.renderLine(11);
  assert.equal(v.collisionFlag, true);
  const saved = v.saveState();
  assert.deepEqual(saved.collisionPair, { first: 1, second: 2, line: 11, dot: 24 });
  assert.equal(saved.collisionFlag, true);

  const restored = new Vdp();
  restored.loadState(JSON.parse(JSON.stringify(saved)));
  assert.equal(restored.collisionFlag, true);
  assert.deepEqual(restored.collisionPair, { first: 1, second: 2, line: 11, dot: 24 });
  assert.equal(restored.readStatus() & 0x20, 0x20);
  assert.equal(restored.collisionFlag, false);
  assert.equal(restored.collisionPair, null);
});

test('Round 56 SMS/GG statecheck: new collision and stereo ROMs reload and replay byte-identically', () => {
  const written = writeRound56Roms();
  assert.equal(written.length, 5);
  assert.ok(ROUND56_ROM_FILES.includes('polycore-r56-sms-collision-pair.sms'));
  assert.ok(ROUND56_ROM_FILES.includes('polycore-r56-gg-stereo.gg'));

  const dir = mkdtempSync(join(tmpdir(), 'polycore-r56-sms-'));
  try {
    const files = [
      'polycore-r56-sms-collision-pair.sms',
      'polycore-r56-gg-stereo.gg',
    ];
    for (const file of files) copyFileSync(join(BUILD_ROM_DIR, file), join(dir, file));
    for (const file of files) {
      const result = checkRomState(join(dir, file), { frames: 5, movieFrames: 3 });
      assert.equal(result.result, 'OK', `${file}: ${result.errors.join('; ')}`);
      assert.equal(result.stateChecksum, result.reloadedChecksum);
    }
    const results = runStateCheckFolder(dir, {
      frames: 5,
      movieFrames: 3,
      extensions: ['.sms', '.gg'],
    });
    assert.equal(results.length, 2);
    for (const result of results) {
      assert.equal(result.result, 'OK', `${result.file}: ${result.errors.join('; ')}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
