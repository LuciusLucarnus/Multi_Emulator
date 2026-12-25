import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PsxSystem } from '../../systems/psx/System.js';
import { GPU_FRAMEBUFFER_WIDTH, GPU_FRAMEBUFFER_HEIGHT } from '../../systems/psx/Gpu.js';
import { parseHex } from '../../systems/psx/tools/asm-mips.js';
import {
  ROUND45_TEST_SOURCES,
  ROUND45_OUT_DIR,
  ROUND45_LOG_BASE,
  ROUND45_CUBE_MARKER_ADDR,
  ROUND45_CUBE_KEPT_ADDR,
  ROUND45_ORDER_OT_ADDR,
  ROUND45_PACKET_A_ADDR,
  ROUND45_PACKET_B_ADDR,
  buildRound45TestBinaries,
} from '../../systems/psx/tools/psx-gte-gpu-test-bins.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROGRAMS_DIR = join(HERE, 'programs');
const LOG_BASE = 0x8001f000;
const BACKGROUND = '101010';

// Independent register/memory snapshots logged by each program at 8001F010h+.
const EXPECTED_LOG_SNAPSHOTS = {
  '3d-flat.hex': {
    sxy0: 0x500064, sxy1: 0x5000dc, sxy2: 0xb400a0,
    sz1: 0x80, sz2: 0x80, sz3: 0x80,
    mac0: 0x2000, mac1: 0, mac2: 0x3c, mac3: 0x80,
    ir0: 2, ir1: 0, ir2: 0x3c, ir3: 0x80, flag: 0,
  },
  '3d-flat-quad.hex': {
    sxy0: 0x46005a, sxy1: 0x4600e6, sxy2: 0xaa00e6, sxy3: 0xaa005a,
    sz0: 0x80, sz1: 0x80, sz2: 0x80, sz3: 0x80, flag: 0,
  },
  '3d-gouraud.hex': {
    sxy0: 0x500064, sxy1: 0x5000dc, sxy2: 0xb400a0,
    color0: 0x80d8c4, color1: 0x80d83c, color2: 0x803c00,
    mac1: 0, mac2: 0x3c, mac3: 0x80,
    ir1: 0, ir2: 0x3c, ir3: 0x80, mac0: 0x2000, ir0: 2, flag: 0,
  },
  '3d-gouraud-quad.hex': {
    sxy0: 0x46005a, sxy1: 0x4600e6, sxy2: 0xaa00e6, sxy3: 0xaa005a,
    color0: 0x80ceba, color1: 0x80ce46, color2: 0x803246, color3: 0x8032ba,
    mac1: 0xffffffba, mac2: 0x32, mac3: 0x80, flag: 0,
  },
  '3d-textured.hex': {
    sxy0: 0x500064, sxy1: 0x5000dc, sxy2: 0xb400a0,
    uv0: 0x02010000, uv1: 0x00000007, uv2: 0x00000703,
    sz3: 0x80, mac0: 0x2000, flag: 0,
  },
  '3d-textured-quad.hex': {
    a_sxy0: 0x1e0014, a_sxy1: 0x1e0078, a_sxy2: 0x820078, a_sxy3: 0x820014,
    b_sxy0: 0x3c0064, b_sxy1: 0x3c00c8, b_sxy2: 0xa000c8, b_sxy3: 0xa00064,
    flag: 0,
  },
  '3d-textured-gouraud.hex': {
    sxy0: 0x500064, sxy1: 0x5000dc, sxy2: 0xb400a0,
    color0: 0x80d8c4, color1: 0x80d83c, color2: 0x803c00,
    sz3: 0x80, mac0: 0x2000, flag: 0,
  },
  '3d-textured-gouraud-quad.hex': {
    sxy0: 0x46005a, sxy1: 0x4600e6, sxy2: 0xaa00e6, sxy3: 0xaa005a,
    color0: 0x80ceba, color1: 0x80ce46, color2: 0x803246, color3: 0x8032ba,
    flag: 0,
  },
  '3d-mac-ir.hex': {
    sxy0: 0xa000dc, sxy1: 0xa00064, sxy2: 0x5000a0, color: 0xc000,
    sz0: 0x80, sz1: 0x100, sz2: 0x200, sz3: 0x400,
    mac0: 0x2000, mac1: 0, mac2: 0xfffffec0, mac3: 0x400,
    ir0: 2, ir1: 0, ir2: 0xfffffec0, ir3: 0x400,
    dma_chcr: 0x201, dma_madr: 0x14010, flag: 0,
  },
  '3d-clip.hex': {
    sat_pos_sxy: 0x3ff03ff, sat_neg_sxy: 0xfc00fc00, sat_flag: 0x80006000,
    clip_sxy0: 0x28ff9c, clip_sxy1: 0x2801a4, clip_sxy2: 0x12c00a0,
    sz3: 0x80, flag: 0,
  },
  '3d-offscreen.hex': {
    sxy0: 0x320154, sxy1: 0x3201b8, sxy2: 0xb40186, sz3: 0x80, flag: 0,
  },
  '3d-backface.hex': {
    nclip_mac0: 0xffffd120, emitted: 0,
    sxy0: 0x500064, sxy1: 0xb400a0, sxy2: 0x5000dc,
    mac1: 0x3c, mac2: 0xffffffd8, mac3: 0x80, flag: 0,
  },
  '3d-degenerate.hex': {
    col_sxy0: 0x3c0050, col_sxy1: 0x7800a0, col_sxy2: 0xb400f0, col_mac0: 0,
    dup_sxy0: 0x640064, dup_sxy1: 0x640064, dup_sxy2: 0x6400c8, dup_mac0: 0,
    flag: 0,
  },
  '3d-divide.hex': {
    eq_sxy: 0x8c00c8, eq_flag: 0, eq_mac0: 0x2000,
    lt_sxy: 0xa000dc, lt_flag: 0, lt_mac0: 0x2000,
    over_sxy: 0x9f00ef, over_flag: 0x80020000, over_mac0: 0x2000,
    zero_sxy: 0x9f00ef, zero_flag: 0x80020000, zero_mac0: 0x2000,
    neg_sxy: 0x9f00ef, neg_flag: 0x80060000, neg_mac0: 0x2000,
    draw_sxy0: 0x5a0078, draw_sxy1: 0x5a00c8, draw_sxy2: 0x9600a0,
    draw_sz3: 0x80, flag: 0,
  },
  '3d-wrong-tpage.hex': {
    good_sxy0: 0x3c0014, good_sxy1: 0x3c0078, good_sxy2: 0xa00046,
    bad_sxy0: 0x3c00aa, bad_sxy1: 0x3c010e, bad_sxy2: 0xa000dc,
    tpage_good: 0x50007, flag: 0,
  },
  '3d-order-ot.hex': {
    a_sxy0: 0x46003c, a_sxy1: 0x4600dc, a_sxy2: 0xbe008c,
    sz_a: 0x80, slot_a: 0xb,
    b_sxy0: 0x320064, b_sxy1: 0x320104, b_sxy2: 0xaa00b4,
    sz_b: 0x100, slot_b: 0x7,
    dma_chcr: 0x401, dma_madr: 0xffffff, sz_b_log: 0x100, flag: 0,
  },
  '3d-cube.hex': {
    total_kept: 0x1c, frame_marker: 5, kept_frame4: 6, flag: 0,
  },
};

// SHA-256 over the 320x240 RGB888 framebuffer after halt. The three negative
// programs (offscreen, backface, degenerate) must leave the pure background.
const BACKGROUND_ONLY_HASH = '414001c65ead740502caa558cc7fff700b5d68f0423e0a8db41e5cb27207ebc9';
const GOLDEN_FB = {
  '3d-flat.hex': '083350dbb9f71d25f95ab93434e7f3debfc57e9e2857f5d12c2677aac0b74484',
  '3d-flat-quad.hex': '4547c6b5e0c667e5aee4dd9456177735f1fe6e6cea46cb8d095b5a96f2bf2e1c',
  '3d-gouraud.hex': '01a77b541b52ee15763aeddb630f5c6e578fea0c635f204e4e6deeba2794a0a7',
  '3d-gouraud-quad.hex': '41ad239a983f137e5b8875a2c806cd009647321b98ef65edf86b59cfd76b78c1',
  '3d-textured.hex': '28135c4c793e7ed948cb8c53aa739f3d83903d1db9a8563ea858275f3fca21ae',
  '3d-textured-quad.hex': 'eda7062316f06435cd242dd05e863d7b2fd0a6be5fcab48e5646bb2b3b79323f',
  '3d-textured-gouraud.hex': '97e0648f1dbb3f5a045f25f0af1324e6e803ce0f9c6a8a2ae4491f3a8ae1c7fb',
  '3d-textured-gouraud-quad.hex': 'd6dcf039dff3e50f8599b334d06263a0e927c666afb4f057009d3134075fbbe9',
  '3d-mac-ir.hex': 'fbcf34f4ad9f6cb7933d2afaeafb62c026c9dd73cbd3dd7aef69798a90825b53',
  '3d-clip.hex': '78d7406787c0916a1d964b230f17923e347766ed3893977e50f8ec5b6a4f4497',
  '3d-offscreen.hex': BACKGROUND_ONLY_HASH,
  '3d-backface.hex': BACKGROUND_ONLY_HASH,
  '3d-degenerate.hex': BACKGROUND_ONLY_HASH,
  '3d-divide.hex': 'c9af60037c8d58473faf5297de20b82696fcafa20b6a89d49091180eb9207c3d',
  '3d-wrong-tpage.hex': 'e20f0ed5f04c7330df4821ba792708f0cfd133395a607ece3a39dbf35b8954b9',
  '3d-order-ot.hex': 'eaff208fc11bd379d28469706dc7b14047934c20cfbf13cda294bb657c1d21f8',
  '3d-cube.hex': '002373d54a67a8904457296f8a605be6c879e89b0c0b649d655940bdbd7c4c71',
};

const CUBE_FRAME_HASHES = [
  '78bb02953cfea6666bdee5f70f0ecf9cd0ec05500b9f2f68fadfbacdc3215eae',
  '02f94ef80052f4b4bdd677d1b161f7a41db1a26a5ad676cbca9ed5138d65e242',
  'aa26d9ad0fe07e129b65ee6bc095bd22f50b164c1ebe08682404260255a4382a',
  '490f5d6b3d10e4986ab64149b974dfce1d77f3285093952b535078677f29107e',
  '002373d54a67a8904457296f8a605be6c879e89b0c0b649d655940bdbd7c4c71',
];
const CUBE_EXPECTED_KEPT = [4, 6, 6, 6, 6];
const CUBE_FRAME_NONBG = [8160, 8326, 8874, 8879, 8318];

const EXPECTED_FILES = [
  '3d-flat.hex',
  '3d-flat-quad.hex',
  '3d-gouraud.hex',
  '3d-gouraud-quad.hex',
  '3d-textured.hex',
  '3d-textured-quad.hex',
  '3d-textured-gouraud.hex',
  '3d-textured-gouraud-quad.hex',
  '3d-mac-ir.hex',
  '3d-clip.hex',
  '3d-offscreen.hex',
  '3d-backface.hex',
  '3d-degenerate.hex',
  '3d-divide.hex',
  '3d-wrong-tpage.hex',
  '3d-order-ot.hex',
  '3d-cube.hex',
];

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function readLog(sys, offset) {
  return sys.bus.read32(LOG_BASE + offset) >>> 0;
}

function pixel(fb, x, y) {
  const i = (y * GPU_FRAMEBUFFER_WIDTH + x) * 3;
  return fb.subarray(i, i + 3).toString('hex');
}

function countNonBackground(fb) {
  let count = 0;
  for (let i = 0; i < fb.length; i += 3) {
    if (fb[i] !== 0x10 || fb[i + 1] !== 0x10 || fb[i + 2] !== 0x10) count += 1;
  }
  return count;
}

function runProgram(file) {
  const hex = readFileSync(join(PROGRAMS_DIR, file), 'utf8');
  const bin = parseHex(hex);
  const sys = new PsxSystem();
  sys.bus.loadWords(bin.origin, bin.words);
  sys.cpu.pc = bin.origin;
  let steps = 0;
  const maxSteps = 200000;
  while (steps < maxSteps && !sys.isSelfJump()) {
    sys.step();
    steps += 1;
  }
  assert.ok(sys.isSelfJump(), `${file} reaches its halt loop (steps=${steps})`);
  assert.equal(sys.cpu.lastException, null, `${file} no CPU exception`);
  assert.equal(readLog(sys, 4), 0x600d, `${file} marker 600Dh at log+4`);
  assert.equal(sys.gpu.pending, null, `${file} no incomplete GP0 command`);
  assert.equal(sys.gpu.unsupportedCommands.size, 0, `${file} no unsupported GPU command`);
  assert.equal(sys.gpu.noOpCommands, 0, `${file} no stray no-op GP0 words`);
  assert.equal(sys.gpu.cpuWrite, null, `${file} upload finished`);
  assert.equal(sys.gpu.vramRead, null, `${file} no active VRAM readback`);
  assert.equal(sys.dma.stubTransfers, 0, `${file} no DMA stub hit`);
  assert.equal(sys.dma.busErrors, 0, `${file} no DMA bus error`);
  const framebuffer = Buffer.from(sys.gpu.getFramebuffer());
  assert.equal(framebuffer.length, GPU_FRAMEBUFFER_WIDTH * GPU_FRAMEBUFFER_HEIGHT * 3);
  return { sys, bin, steps, framebuffer };
}

test('Round 45 GTE->GPU programs: 17 generated 3d-*.hex programs exist and match the generator byte-for-byte', () => {
  assert.deepEqual(Object.keys(ROUND45_TEST_SOURCES).sort(), [...EXPECTED_FILES].sort());
  const onDisk = readdirSync(PROGRAMS_DIR).filter((file) => file.startsWith('3d-') && file.endsWith('.hex')).sort();
  assert.deepEqual(onDisk, [...EXPECTED_FILES].sort());
  const built = buildRound45TestBinaries();
  for (const file of EXPECTED_FILES) {
    assert.equal(
      readFileSync(join(PROGRAMS_DIR, file), 'utf8'),
      built[file].hex,
      `${file} is in sync with psx-gte-gpu-test-bins.js`,
    );
    const spec = ROUND45_TEST_SOURCES[file];
    assert.ok(spec.checks >= 4 && spec.checks <= 32, `${file} has a bounded check count`);
    assert.equal(spec.passMask, spec.checks === 32 ? 0xffffffff : (2 ** spec.checks - 1) >>> 0);
    assert.equal(ROUND45_OUT_DIR, PROGRAMS_DIR);
    assert.equal(ROUND45_LOG_BASE, LOG_BASE);
  }
  // Earlier rounds stay in place (26 GTE + 24 MMU/cache programs are owned by
  // their own test files).
  for (const old of ['gte-rtpt.hex', 'tlb-registers.hex', 'cache-isolate.hex', 'spu-adsr.hex', 'gpu-tri-flat.hex']) {
    assert.ok(readdirSync(PROGRAMS_DIR).includes(old), `${old} from an earlier round remains`);
  }
});

for (const file of EXPECTED_FILES) {
  test(`Round 45 GTE->GPU program ${file}: register/FLAG checks pass and logged snapshots match`, () => {
    const spec = ROUND45_TEST_SOURCES[file];
    const { sys } = runProgram(file);
    assert.equal(readLog(sys, 0), spec.passMask, `${file} pass mask ${spec.passMask.toString(16)}`);
    const expectedSnapshots = EXPECTED_LOG_SNAPSHOTS[file];
    assert.ok(expectedSnapshots && Object.keys(expectedSnapshots).length >= 3, `${file} has independent log expectations`);
    assert.deepEqual(Object.keys(spec.logs).sort(), Object.keys(expectedSnapshots).sort(), `${file} logs only the expected keys`);
    for (const [key, expected] of Object.entries(expectedSnapshots)) {
      const log = spec.logs[key];
      assert.ok(log, `${file} logs ${key}`);
      assert.equal(readLog(sys, log.offset), expected >>> 0, `${file} ${key} log`);
    }
  });
}

test('Round 45 GTE->GPU golden framebuffers: all 17 programs match the hashes and the 8 draw programs differ', () => {
  assert.deepEqual(Object.keys(GOLDEN_FB).sort(), [...EXPECTED_FILES].sort());
  const drawHashes = new Set();
  for (const file of EXPECTED_FILES) {
    const { sys, framebuffer } = runProgram(file);
    assert.equal(sha256(framebuffer), GOLDEN_FB[file], `${file} framebuffer golden hash`);
    if (file === '3d-cube.hex') {
      drawHashes.add(GOLDEN_FB[file]);
      continue;
    }
    if (file === '3d-offscreen.hex' || file === '3d-backface.hex' || file === '3d-degenerate.hex') {
      assert.equal(countNonBackground(framebuffer), 0, `${file} leaves only background pixels`);
      assert.equal(sha256(framebuffer), BACKGROUND_ONLY_HASH, `${file} background-only hash`);
    } else {
      assert.ok(countNonBackground(framebuffer) > 0, `${file} draws visible pixels`);
    }
    if (/^3d-(flat|flat-quad|gouraud|gouraud-quad|textured|textured-quad|textured-gouraud|textured-gouraud-quad)\.hex$/.test(file)) {
      drawHashes.add(GOLDEN_FB[file]);
    }
  }
  assert.equal(drawHashes.size, 9, 'eight draw programs plus the cube have distinct framebuffer hashes');
});

test('Round 45 GTE->GPU flat, Gouraud and textured polygons reach GP0 with projected vertices and visible colours', () => {
  let r = runProgram('3d-flat.hex');
  assert.equal(pixel(r.framebuffer, 160, 120), 'ff0000', 'flat triangle centre is red');
  assert.equal(pixel(r.framebuffer, 10, 10), BACKGROUND, 'flat triangle does not fill the screen');
  assert.equal(r.sys.gpu.commandsExecuted, 5, 'flat: 3 setup + fill + one GP0 triangle command');

  r = runProgram('3d-flat-quad.hex');
  assert.equal(pixel(r.framebuffer, 160, 120), '00ff00', 'flat quad centre is green');
  assert.equal(pixel(r.framebuffer, 60, 70), BACKGROUND, 'flat quad corner stays background');

  r = runProgram('3d-gouraud.hex');
  assert.equal(pixel(r.framebuffer, 160, 120), '4a9c84', 'Gouraud centre is interpolated');
  assert.equal(pixel(r.framebuffer, 140, 100), '7bbd84', 'Gouraud interior differs from centre');
  assert.equal(pixel(r.framebuffer, 100, 70), BACKGROUND, 'Gouraud corner stays background');

  r = runProgram('3d-gouraud-quad.hex');
  assert.equal(pixel(r.framebuffer, 160, 120), '848484', 'Gouraud quad centre');
  assert.equal(pixel(r.framebuffer, 120, 90), 'a5ad84', 'Gouraud quad sample near v0');
  assert.equal(pixel(r.framebuffer, 200, 150), '5a5284', 'Gouraud quad sample near v2');
  assert.equal(pixel(r.framebuffer, 100, 80), BACKGROUND, 'Gouraud quad outside vertex stays background');

  r = runProgram('3d-textured.hex');
  assert.equal(pixel(r.framebuffer, 160, 120), 'ffff00', 'textured triangle texel is yellow');
  assert.equal(pixel(r.framebuffer, 150, 90), '393939', 'textured triangle texel is grey');

  for (const file of ['3d-textured-quad.hex', '3d-textured-gouraud.hex', '3d-textured-gouraud-quad.hex']) {
    r = runProgram(file);
    assert.ok(countNonBackground(r.framebuffer) > 0, `${file} draws textured polygons`);
  }
});

test('Round 45 GTE->GPU clipping, clipping saturation and divide edge cases are defined', () => {
  let r = runProgram('3d-clip.hex');
  for (const [x, y] of [[10, 100], [160, 100], [160, 200], [300, 100], [5, 50], [315, 50]]) {
    assert.equal(pixel(r.framebuffer, x, y), '0000ff', `clipped triangle pixel (${x},${y}) is blue`);
  }
  for (const [x, y] of [[10, 10], [160, 10]]) {
    assert.equal(pixel(r.framebuffer, x, y), BACKGROUND, `pixel (${x},${y}) above the clipped top edge is background`);
  }
  assert.equal(r.sys.gte.readControlRegister(31) & 0x80006000, 0, 'clip triangle itself has FLAG clear');
  const clipSpec = ROUND45_TEST_SOURCES['3d-clip.hex'];
  assert.equal(readLog(r.sys, clipSpec.logs.sat_pos_sxy.offset), 0x03ff03ff, 'SX2/SY2 saturate positively to 11 bits');
  assert.equal(readLog(r.sys, clipSpec.logs.sat_neg_sxy.offset), 0xfc00fc00, 'SX2/SY2 saturate negatively to 11 bits');
  assert.equal(readLog(r.sys, clipSpec.logs.sat_flag.offset), 0x80006000, 'saturation sets FLAG bits 15/30/31');

  r = runProgram('3d-divide.hex');
  assert.equal(pixel(r.framebuffer, 140, 100), '00ff00', 'normal triangle after divide corners is drawn');
  assert.equal(pixel(r.framebuffer, 50, 50), BACKGROUND, 'outside divide triangle stays background');
  const divideSpec = ROUND45_TEST_SOURCES['3d-divide.hex'];
  const divLog = (key) => readLog(r.sys, divideSpec.logs[key].offset);
  assert.equal(divLog('eq_sxy'), 0x8c00c8, 'H == SZ3 projects normally');
  assert.equal(divLog('eq_flag'), 0, 'H == SZ3 has no overflow flag');
  assert.equal(divLog('lt_sxy'), 0xa000dc, 'H < SZ3 projects normally');
  assert.equal(divLog('lt_flag'), 0, 'H < SZ3 has no overflow flag');
  assert.equal(divLog('over_sxy'), 0x9f00ef, 'H >= 2*SZ3 saturates the quotient');
  assert.equal(divLog('over_flag'), 0x80020000, 'H >= 2*SZ3 sets divide overflow FLAG.17');
  assert.equal(divLog('zero_sxy'), 0x9f00ef, 'SZ3 == 0 saturates the quotient');
  assert.equal(divLog('zero_flag'), 0x80020000, 'SZ3 == 0 sets divide overflow FLAG.17');
  assert.equal(divLog('neg_sxy'), 0x9f00ef, 'negative SZ3 saturates the quotient');
  assert.equal(divLog('neg_flag'), 0x80060000, 'negative SZ3 sets SZ3 saturation FLAG.18 and divide FLAG.17');
});

test('Round 45 GTE->GPU negative checks: offscreen, backface, degenerate and wrong texture page stay defined', () => {
  // Offscreen: GTE projects SXY outside 0..319/0..239, the GPU still receives
  // the GP0 triangle command (baseline 4 setup/fill commands + 1) and clips all.
  let r = runProgram('3d-offscreen.hex');
  assert.equal(countNonBackground(r.framebuffer), 0, 'offscreen triangle draws nothing');
  assert.equal(r.sys.gpu.commandsExecuted, 5, 'offscreen: GP0 triangle command issued and clipped by GPU');

  // Backface: NCLIP negativ -> branch skips the GP0 writes; no triangle command.
  r = runProgram('3d-backface.hex');
  const backSpec = ROUND45_TEST_SOURCES['3d-backface.hex'];
  assert.equal(readLog(r.sys, backSpec.logs.nclip_mac0.offset), 0xffffd120, 'NCLIP returns -12000');
  assert.equal(readLog(r.sys, backSpec.logs.emitted.offset), 0, 'backface triangle was not emitted');
  assert.equal(r.sys.gpu.commandsExecuted, 4, 'backface: only setup/fill, no GP0 triangle command');
  assert.equal(countNonBackground(r.framebuffer), 0, 'backface draws nothing');

  // Degenerate: collinear and duplicate-vertex triangles reach GP0 (baseline 4
  // + 2 commands), but area == 0 rasterises no pixels.
  r = runProgram('3d-degenerate.hex');
  assert.equal(r.sys.gpu.commandsExecuted, 6, 'degenerate: both GP0 triangle commands were issued');
  assert.equal(countNonBackground(r.framebuffer), 0, 'degenerate triangles draw nothing');

  // Wrong texture page: the good triangle on page 0 is textured, the triangle
  // on page 5 samples empty VRAM and leaves only background.
  r = runProgram('3d-wrong-tpage.hex');
  assert.equal(pixel(r.framebuffer, 100, 75), 'ff00ff', 'good triangle samples magenta CLUT texel');
  assert.equal(pixel(r.framebuffer, 60, 100), 'ff00ff', 'good triangle lower texel stays textured');
  assert.equal(pixel(r.framebuffer, 220, 100), BACKGROUND, 'wrong-tpage triangle interior stays background');
  assert.equal(pixel(r.framebuffer, 170, 65), BACKGROUND, 'wrong-tpage triangle near v0 stays background');
});

test('Round 45 GTE->GPU ordering table + OTC + DMA2: larger SZ3 is later in the list and wins the overlap', () => {
  const { sys, framebuffer } = runProgram('3d-order-ot.hex');
  const otWord = (slot) => sys.bus.read32(ROUND45_ORDER_OT_ADDR + slot * 4) >>> 0;
  assert.equal(otWord(15), 0x00014038, 'OTC linked slot 15 to slot 14');
  assert.equal(otWord(11), 0x00014100, 'OT slot 11 points to packet A');
  assert.equal(otWord(7), 0x00014120, 'OT slot 7 points to packet B');
  assert.equal(otWord(0), 0x00ffffff, 'OTC terminates the list at slot 0');
  assert.deepEqual(
    [0, 4, 8, 12, 16].map((offset) => sys.bus.read32(ROUND45_PACKET_A_ADDR + offset) >>> 0),
    [0x04014028, 0x200000ff, 0x46003c, 0x4600dc, 0xbe008c],
    'packet A: list header with next slot 10, GP0 flat triangle red, SXY0/1/2',
  );
  assert.deepEqual(
    [0, 4, 8, 12, 16].map((offset) => sys.bus.read32(ROUND45_PACKET_B_ADDR + offset) >>> 0),
    [0x04014018, 0x2000ff00, 0x320064, 0x320104, 0xaa00b4],
    'packet B: list header with next slot 6, GP0 flat triangle green, SXY0/1/2',
  );
  // A has SZ3 128 (slot 11), B has SZ3 256 (slot 7). DMA2 walks the reverse
  // list from slot 15 down to slot 0, so A is drawn first and B later.
  assert.equal(pixel(framebuffer, 75, 90), 'ff0000', 'A-only pixel is red');
  assert.equal(pixel(framebuffer, 100, 100), 'ff0000', 'A-only lower pixel is red');
  assert.equal(pixel(framebuffer, 160, 120), '00ff00', 'overlap pixel is green: larger SZ3 drawn later');
  assert.equal(pixel(framebuffer, 140, 90), '00ff00', 'second overlap pixel is green');
  assert.equal(pixel(framebuffer, 240, 170), BACKGROUND, 'outside both triangles stays background');
});

test('Round 45 GTE->GPU rotating cube: 5 frames through RTPS/RTPT, NCLIP, GPU, one distinct hash per frame', () => {
  const hex = readFileSync(join(PROGRAMS_DIR, '3d-cube.hex'), 'utf8');
  const bin = parseHex(hex);
  const sys = new PsxSystem();
  sys.bus.loadWords(bin.origin, bin.words);
  sys.cpu.pc = bin.origin;
  const hashes = [];
  const nonbg = [];
  let lastMarker = 0;
  let steps = 0;
  while (steps < 200000 && !sys.isSelfJump()) {
    sys.step();
    steps += 1;
    const marker = sys.bus.read32(ROUND45_CUBE_MARKER_ADDR) >>> 0;
    if (marker !== lastMarker) {
      lastMarker = marker;
      const fb = Buffer.from(sys.gpu.getFramebuffer());
      hashes.push(sha256(fb));
      nonbg.push(countNonBackground(fb));
    }
  }
  assert.ok(sys.isSelfJump(), 'cube program reaches its halt loop');
  assert.equal(sys.cpu.lastException, null, 'cube no CPU exception');
  assert.equal(readLog(sys, 4), 0x600d, 'cube marker 600Dh');
  assert.equal(lastMarker, 5, 'cube wrote 5 frame markers');
  assert.deepEqual(hashes, CUBE_FRAME_HASHES, 'cube frame hashes match golden hashes');
  assert.equal(new Set(hashes).size, 5, 'every cube frame hash is distinct');
  assert.deepEqual(hashes.filter((hash) => hash === BACKGROUND_ONLY_HASH), [], 'no cube frame is blank');
  assert.deepEqual(nonbg, CUBE_FRAME_NONBG, 'each cube frame draws visible pixels');
  const kept = [0, 1, 2, 3, 4].map((i) => sys.bus.read32(ROUND45_CUBE_KEPT_ADDR + i * 4) >>> 0);
  assert.deepEqual(kept, CUBE_EXPECTED_KEPT, 'per-frame NCLIP kept counts');
  assert.equal(readLog(sys, 0), ROUND45_TEST_SOURCES['3d-cube.hex'].passMask, 'cube pass mask');
  assert.equal(kept.reduce((a, b) => a + b, 0), 28, '28 of 60 triangle candidates survive NCLIP');
  assert.equal(sys.dma.busErrors, 0, 'cube no DMA bus error');
  assert.equal(sys.gpu.unsupportedCommands.size, 0, 'cube no unsupported GPU command');
});

test('Round 45 GTE->GPU save state: Round 47 wraps it in version 5 blocks and older states migrate/load', () => {
  const { sys } = runProgram('3d-cube.hex');
  const saved = sys.saveState();
  assert.equal(saved.system, 'PSX');
  assert.equal(saved.version, 5, 'system save-state is version 5 with GPU/DMA/OT/RAM/debug/timer/INTC/pad/SIO/CD blocks');
  assert.deepEqual(Object.keys(saved.blocks).sort(), ['cache', 'cdrom', 'cpu', 'debug', 'dma', 'gpu', 'gte', 'intc', 'memory', 'ot', 'pads', 'sio', 'spu', 'timers', 'tlb']);
  assert.deepEqual(Object.keys(saved.blocks.gte).sort(), ['block', 'state', 'system', 'version']);
  assert.equal(saved.blocks.gte.version, 1);
  const restored = new PsxSystem();
  assert.equal(restored.loadState(saved), true);
  assert.deepEqual(restored.saveState(), saved, 'save/load round-trip is identical');
  const legacy = { system: 'PSX', version: 1, blocks: { cpu: saved.blocks.cpu, gte: saved.blocks.gte, spu: saved.blocks.spu } };
  const old = new PsxSystem();
  assert.equal(old.loadState(legacy), true, 'old v1 state without TLB/cache blocks still loads');
  assert.equal(old.gte.readControlRegister(31) & 0x80000000, 0, 'legacy load restored the GTE FLAG');
});
