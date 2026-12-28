import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vdp, createSmsSystem } from '../../systems/sms/index.js';
import {
  ROUND55_ROM_FILES,
  ROUND55_ROMS,
  writeRound55Roms,
} from '../../scripts/round55-roms.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BUILD_ROM_DIR = join(ROOT, 'build', 'roms');
const SMS_ROM_DIR = join(ROOT, 'tests', 'roms', 'sms');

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
  // Name table: tile 1 everywhere.
  for (let i = 0; i < 32 * 28; i++) {
    v.vram[0x3800 + i * 2] = 1;
    v.vram[0x3800 + i * 2 + 1] = 0;
  }
  // Empty SAT: terminator $D0 in every Y slot.
  v.vram.fill(0xd0, 0x3f00, 0x4000);
  // SMS CRAM colour 1 = red.
  v.cram[1] = 0x03;
  return v;
}

function setSat(v, index, y, x, tile) {
  const base = 0x3f00;
  v.vram[base + index] = y;
  v.vram[base + 0x80 + index * 2] = x;
  v.vram[base + 0x81 + index * 2] = tile;
}

test('Round 55 SMS: collision and sprite-limit test ROM matches its golden hash', () => {
  const written = writeRound55Roms();
  assert.equal(written.length, 1);
  assert.equal(ROUND55_ROM_FILES.length, 1);
  assert.deepEqual(ROUND55_ROM_FILES, ['polycore-r55-sms-collision-limit.sms']);
  for (const [file, builder] of ROUND55_ROMS) {
    const built = builder();
    const onDisk = new Uint8Array(readFileSync(join(BUILD_ROM_DIR, file)));
    assert.equal(built.length, 0x8000);
    assert.deepEqual(built, onDisk, `${file} matches build/roms`);
  }

  const sys = createSmsSystem(new Uint8Array(readFileSync(join(BUILD_ROM_DIR, ROUND55_ROM_FILES[0]))));
  const hashes = [];
  for (let i = 0; i < 5; i++) {
    sys.runFrame();
    hashes.push(fnv1a(sys.framebuffer));
  }
  assert.equal(hashes[4], '74a9ee45', `golden hash at frame 5 (${hashes.join(' ')})`);
  assert.equal(hashes[3], '74a9ee45', 'stable from frame 4');
  assert.equal(sys.read8(0xc010), 1, 'VINT handler ran');
  const status = sys.read8(0xc000);
  assert.equal(status & 0x40, 0x40, 'overflow bit set by 9 sprites on line 33');
  assert.equal(status & 0x20, 0x20, 'collision bit set by overlapping opaque sprites');
  assert.equal(status & 0x80, 0x80, 'VBlank flag set');
  assert.deepEqual(pixel(sys, 0, 0), [0, 255, 0, 255], 'result tile 2 (green) visible');
});

test('Round 55 SMS VDP: scanline overlap sets overflow at line start and collision at first overlap dot', () => {
  const v = makeMode4Vdp();
  // Eight sprites per line: no overflow. The first two overlap at x=80 on line 33.
  const xs = [80, 80, 16, 32, 48, 64, 96, 112];
  for (let i = 0; i < xs.length; i++) setSat(v, i, 32, xs[i], 1);
  v.stepMasterDots(342 * 33); // pointer at line 33 dot 0
  assert.equal(v.line, 33);
  assert.equal(v.dot, 0);
  assert.equal(v.overflowFlag, false);
  assert.equal(v.collisionFlag, false);
  v.stepMasterDots(1); // dot 0: prepareLine(33) runs, pixel x=0 is not overlapped yet
  assert.equal(v.lineOverflow, false, 'eight sprites do not overflow');
  assert.equal(v.lineSprites.length, 8);
  assert.equal(v.collisionFlag, false, 'no collision before x=80');
  v.stepMasterDots(79); // process dots 1..79 -> pixels x=1..79
  assert.equal(v.collisionFlag, false, 'no collision at x<80');
  v.stepMasterDots(1); // dot 80 -> pixel x=80: first overlapping opaque pixel
  assert.equal(v.collisionFlag, true, 'collision sets at the first overlapping dot');
  assert.equal(v.lineOverflow, false);

  // A ninth sprite on the same line sets overflow already at line start and
  // only keeps the first eight drawn.
  const nine = makeMode4Vdp();
  for (let i = 0; i < xs.length; i++) setSat(nine, i, 32, xs[i], 1);
  setSat(nine, 8, 32, 200, 1);
  nine.stepMasterDots(342 * 33);
  assert.equal(nine.overflowFlag, false);
  nine.stepMasterDots(1);
  assert.equal(nine.lineOverflow, true, 'overflow latches when the 9th sprite is found');
  assert.equal(nine.overflowFlag, true, 'overflow flag set at the start of line 33');
  assert.equal(nine.lineSprites.length, 8, '9th sprite dropped');
  assert.equal(nine.collisionFlag, false);
});

test('Round 55 Game Gear: crop origin 48,24 clips output but VDP collision covers the full active area', () => {
  // Two overlapping opaque sprites outside the 160x144 window (source x=0,
  // y=33): the VDP still evaluates the full 256x192 active area.
  for (const [label, y, x] of [['left of crop', 32, 0], ['above crop', 8, 80]]) {
    const v = makeMode4Vdp({ model: 'gg' });
    setSat(v, 0, y, x, 1);
    setSat(v, 1, y, x, 1);
    v.stepMasterDots(342 * (y + 1)); // pointer at line y+1 dot 0
    v.framebuffer.fill(0);
    assert.equal(v.collisionFlag, false, `${label}: no collision before pixels are sampled`);
    v.stepMasterDots(x + 1); // through the first overlapping pixel (dot x)
    assert.equal(v.collisionFlag, true, `${label}: collision detected outside the GG crop`);
    assert.equal(v.framebuffer.every((byte) => byte === 0), true, `${label}: framebuffer stays cropped`);

    // renderLine uses the same path and keeps the same collision result.
    const direct = makeMode4Vdp({ model: 'gg' });
    setSat(direct, 0, y, x, 1);
    setSat(direct, 1, y, x, 1);
    direct.renderLine(y + 1);
    assert.equal(direct.collisionFlag, true, `${label}: renderLine detects collision outside crop`);
  }

  // Crop window: source x=48..207 -> framebuffer x=0..159,
  // source y=24..167 -> framebuffer y=0..143.
  const v = makeMode4Vdp({ model: 'gg' });
  const colorFor = (index) => v.colorRGB(index);
  const setPlane = (tile, colorIndex) => {
    for (let row = 0; row < 8; row++) {
      for (let plane = 0; plane < 4; plane++) {
        v.vram[tile * 32 + row * 4 + plane] = ((colorIndex >> plane) & 1) ? 0xff : 0;
      }
    }
  };
  setPlane(2, 1);
  setPlane(3, 2);
  setPlane(4, 3);
  setPlane(5, 4);
  // Distinct GG CRAM colours for indices 1..4 (2 bytes per colour).
  v.cram[2] = 0x0f; v.cram[3] = 0x00; // colour 1: red
  v.cram[4] = 0xf0; v.cram[5] = 0x00; // colour 2: green
  v.cram[6] = 0x00; v.cram[7] = 0x0f; // colour 3: blue
  v.cram[8] = 0xff; v.cram[9] = 0x00; // colour 4: yellow
  const put = (row, col, tile) => {
    const i = 0x3800 + (row * 32 + col) * 2;
    v.vram[i] = tile;
    v.vram[i + 1] = 0;
  };
  // Default: tile 2 everywhere.
  for (let row = 0; row < 28; row++) {
    for (let col = 0; col < 32; col++) put(row, col, 2);
  }
  // Horizontal marks on row 5 (source y 40..47): x 48..55 tile3,
  // x 200..207 tile4, x >= 208 tile5.
  put(5, 6, 3);
  put(5, 25, 4);
  put(5, 26, 5);
  // Vertical bands: row 2 (16..23) tile2, row 3 (24..31) tile3,
  // row 20 (160..167) tile4, row 21 (168..175) tile5.
  for (let col = 0; col < 32; col++) {
    put(2, col, 2);
    put(3, col, 3);
    put(20, col, 4);
    put(21, col, 5);
  }
  const fb = v.framebuffer;
  v.renderLine(23); // above crop: no framebuffer write
  assert.equal(fb.every((byte) => byte === 0), true, 'line 23 is outside the GG crop');
  v.renderLine(24); // source y=24 -> dest row 0, row 3 tile3 everywhere
  assert.deepEqual(pixel({ framebuffer: fb, width: 160 }, 0, 0), [...rgbBytes(colorFor(2)), 255], 'source x=48,y=24 maps to dest 0,0');
  assert.deepEqual(pixel({ framebuffer: fb, width: 160 }, 159, 0), [...rgbBytes(colorFor(2)), 255], 'source x=207 maps to dest x=159');
  v.renderLine(40); // source row 5: horizontal marks, dest row 16
  assert.deepEqual(pixel({ framebuffer: fb, width: 160 }, 0, 16), [...rgbBytes(colorFor(2)), 255], 'source x=48 is tile3/colour 2');
  assert.deepEqual(pixel({ framebuffer: fb, width: 160 }, 7, 16), [...rgbBytes(colorFor(2)), 255], 'source x=55 maps to dest x=7');
  assert.deepEqual(pixel({ framebuffer: fb, width: 160 }, 152, 16), [...rgbBytes(colorFor(3)), 255], 'source x=200 maps to dest x=152');
  assert.deepEqual(pixel({ framebuffer: fb, width: 160 }, 159, 16), [...rgbBytes(colorFor(3)), 255], 'source x=207 maps to dest x=159');
  v.renderLine(167); // source y=167 -> dest row 143, row 20 tile4 colour 3
  assert.deepEqual(pixel({ framebuffer: fb, width: 160 }, 0, 143), [...rgbBytes(colorFor(3)), 255], 'source y=167 maps to dest y=143');
  const beforeOut = fb.slice(143 * 160 * 4, 144 * 160 * 4);
  v.renderLine(168); // below crop: no write
  assert.deepEqual(fb.slice(143 * 160 * 4, 144 * 160 * 4), beforeOut, 'source y=168 is outside the GG crop');
});

function rgbBytes(rgb) {
  return [(rgb >> 16) & 0xff, (rgb >> 8) & 0xff, rgb & 0xff];
}

test('Round 55 Game Gear: existing GG graphics2 golden hash is unchanged by crop/collision evaluation', () => {
  const sys = createSmsSystem(new Uint8Array(readFileSync(join(SMS_ROM_DIR, 'polycore-r51-gg-graphics2.gg'))));
  assert.equal(sys.width, 160);
  assert.equal(sys.height, 144);
  const hashes = [];
  for (let i = 0; i < 5; i++) {
    sys.runFrame();
    hashes.push(fnv1a(sys.framebuffer));
  }
  assert.equal(hashes[4], '1bdd6291', `existing GG golden hash (${hashes.join(' ')})`);
  assert.equal(hashes[3], '1bdd6291', 'stable from frame 4');
});
