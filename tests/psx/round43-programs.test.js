import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PsxSystem } from '../../systems/psx/System.js';
import { parseHex } from '../../systems/psx/tools/asm-mips.js';
import {
  ROUND43_TEST_SOURCES,
  ROUND43_OUT_DIR,
  ROUND43_LOG_BASE,
  buildRound43TestBinaries,
} from '../../systems/psx/tools/psx-gte-test-bins.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROGRAMS_DIR = join(HERE, 'programs');
const LOG_BASE = 0x8001f000;

const EXPECTED_LOG_SNAPSHOTS = {
  'gte-registers.hex': {
    vxy0: 0xbbbbaaaa,
    vz0_sign: 0xffffffff,
    sxy2_pushed: 0x00080009,
    ir1_irgb: 31 * 128,
    ir3_irgb: 2 * 128,
    h_sign: 0xffffabcd,
    flag_mask1: 0xfffff000,
  },
  'gte-cycles.hex': {
    rtps_cycles: 15,
    rtpt_cycles: 23,
    mvmva_cycles: 8,
    ncdt_cycles: 44,
    ncct_cycles: 39,
    sqr_cycles: 5,
    unknown_cycles: 1,
  },
  'gte-divide.hex': {
    cap_flag: 0,
    cap_sxy2: 199,
    overflow_flag: 0x80020000,
    negz_flag: 0x80060000,
    negz_sz3: 0,
  },
  'gte-rtps.hex': {
    proj_sxy2: 0x016100b0,
    proj_mac0: 0x2000,
    proj_flag: 0,
    tr_mac3: 33,
    clamp_flag: 0x8001e000,
    clamp_sxy2: 0xfc0003ff,
    quirk_ir3: 0x7fff,
  },
  'gte-rtpt.hex': {
    depth_mac0: 0x2000,
    depth_ir0: 2,
    depth_flag: 0,
    cycles: 23,
    sxy2_uniform: 0x00030003,
  },
  'gte-mvmva.hex': {
    identity_mac1: 7,
    identity_mac3: 9,
    cycles: 8,
    irvector_mac2: 32,
    bk_mac1: 8,
    flag: 0,
  },
  'gte-mvmva-invalid.hex': {
    garbage_mac1: 3,
    garbage_mac2: 1,
    cv2_flag: 0xc1000000,
    cv2_mac1: 0,
    partial_flag: 0xc9000000,
    partial_mac1: 0x7ffffff7,
  },
  'gte-nclip.hex': {
    area_positive: 100,
    area_negative: 0xffffff9c,
    overflow_pos_mac0: 0xfffe0001,
    overflow_pos_flag: 0x80010000,
    overflow_neg_mac0: 0x0001ffff,
    overflow_neg_flag: 0x80008000,
  },
  'gte-avsz.hex': {
    avg3_otz: 199,
    avg3_mac0: Math.trunc(0x1000 / 3) * 600,
    avg4_otz: 250,
    neg_flag: 0x80040000,
    overflow_mac0: 0xfffa0004,
    overflow_flag: 0x80050000,
  },
  'gte-op.hex': {
    mac1_simple: 0xfffffffd,
    mac2_simple: 6,
    mac2_shifted: 0xffffe000,
    sat_ir2: 0xffff8000,
    sat_flag: 0x80800000,
  },
  'gte-sqr.hex': {
    mac1_simple: 16,
    mac1_shifted: 0x1000,
    sat_flag: 0x81000000,
    cycles: 5,
  },
  'gte-gpf.hex': {
    rgb2_first: 0xb0ff8040,
    flag_first: 0x00080000,
    cycles: 5,
    rgb2_negative: 0x11000000,
    rgb1_shifted: 0xb0ff8040,
    flag_negative: 0x00380000,
  },
  'gte-gpl.hex': {
    mac1_simple: 102,
    mac1_overflow: 0x80000fff,
    ir1_overflow: 0xffff8000,
    rgb2_overflow: 0x77000000,
    flag_overflow: 0xc1200000,
  },
  'gte-dpcs.hex': {
    mac1_mid: 0x280,
    rgb2_mid: 0xab483828,
    flag_mid: 0,
    rgb2_source: 0x5a807060,
    rgb1_shifted: 0xab483828,
  },
  'gte-dpct.hex': {
    rgb0: 0xcd483828,
    rgb1: 0xcd605040,
    rgb2: 0xcd807060,
    ir3: 0x800,
  },
  'gte-dcpl.hex': {
    mac1: 0x220,
    rgb2: 0xab3c3022,
    flag: 0,
  },
  'gte-intpl.hex': {
    mac2: 0x680,
    rgb2: 0xab706840,
    flag: 0,
  },
  'gte-ncs.hex': {
    mac1: 0x400,
    rgb2: 0xab808040,
    cycles: 14,
    bk_mac1: 0x500,
    bk_rgb2: 0xabb0a050,
    half_mac1: 0x400,
    half_rgb2: 0xab404040,
  },
  'gte-nct.hex': {
    rgb0: 0xcd808040,
    rgb1: 0xcd804080,
    rgb2: 0xcd408080,
    ir3: 0x400,
    cycles: 30,
  },
  'gte-nccs.hex': {
    mac1: 0x100,
    rgb2: 0xab302810,
    cycles: 17,
    sat_mac1: 0x10ef,
    sat_rgb2: 0xabffffff,
    sat_flag: 0x00380000,
  },
  'gte-ncct.hex': {
    rgb0: 0xab302810,
    rgb1: 0xab301420,
    rgb2: 0xab182820,
    cycles: 39,
  },
  'gte-ncds.hex': {
    mac1_mid: 0x280,
    rgb2_mid: 0xab483c28,
    cycles: 19,
    rgb2_far: 0xab605040,
    far_flag: 0,
  },
  'gte-ncdt.hex': {
    rgb0: 0xab483c28,
    rgb1: 0xab483230,
    rgb2: 0xab3c3c30,
    cycles: 44,
  },
  'gte-cc.hex': {
    mac1: 0x100,
    rgb2: 0xab302810,
    cycles: 11,
    bk_mac1: 0x140,
    bk_rgb2: 0xab423214,
  },
  'gte-cdp.hex': {
    mac1_mid: 0x280,
    rgb2_mid: 0xab483c28,
    cycles: 13,
    rgb2_far: 0xab605040,
  },
  'gte-flags.hex': {
    partial_flag: 0xc9000000,
    partial_mac1: 0x7ffffff7,
    ncs_partial_flag: 0xc9200000,
    ncs_partial_mac1: 0xffff7001,
    ir1_sat: 0x7fff,
    ir1_sat_flag: 0x81000000,
    ir1_lm: 0,
    color_zero: 0x99000000,
    color_flag: 0x00380000,
    nclip_overflow_flag: 0x80008000,
  },
};

const EXPECTED_FILES = [
  'gte-registers.hex',
  'gte-cycles.hex',
  'gte-divide.hex',
  'gte-rtps.hex',
  'gte-rtpt.hex',
  'gte-mvmva.hex',
  'gte-mvmva-invalid.hex',
  'gte-nclip.hex',
  'gte-avsz.hex',
  'gte-op.hex',
  'gte-sqr.hex',
  'gte-gpf.hex',
  'gte-gpl.hex',
  'gte-dpcs.hex',
  'gte-dpct.hex',
  'gte-dcpl.hex',
  'gte-intpl.hex',
  'gte-ncs.hex',
  'gte-nct.hex',
  'gte-nccs.hex',
  'gte-ncct.hex',
  'gte-ncds.hex',
  'gte-ncdt.hex',
  'gte-cc.hex',
  'gte-cdp.hex',
  'gte-flags.hex',
];

function readLog(sys, offset) {
  return sys.bus.read32(LOG_BASE + offset) >>> 0;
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
  assert.ok(sys.isSelfJump(), `${file} reaches halt loop (steps=${steps})`);
  assert.equal(sys.cpu.lastException, null, `${file} no CPU exception`);
  assert.equal(readLog(sys, 4), 0x600d, `${file} marker 600Dh at log+4`);
  return { sys, bin, steps };
}

test('Round 43 GTE programs: 26 generated hex programs exist and match the generator byte-for-byte', () => {
  assert.deepEqual(Object.keys(ROUND43_TEST_SOURCES).sort(), [...EXPECTED_FILES].sort());
  const onDisk = readdirSync(PROGRAMS_DIR).filter((file) => file.startsWith('gte-') && file.endsWith('.hex')).sort();
  assert.deepEqual(onDisk, [...EXPECTED_FILES].sort());
  const built = buildRound43TestBinaries();
  for (const file of EXPECTED_FILES) {
    assert.equal(
      readFileSync(join(PROGRAMS_DIR, file), 'utf8'),
      built[file].hex,
      `${file} is in sync with psx-gte-test-bins.js`,
    );
    const spec = ROUND43_TEST_SOURCES[file];
    assert.ok(spec.checks >= 6 && spec.checks <= 32, `${file} has a bounded check count`);
    assert.equal(spec.passMask, spec.checks === 32 ? 0xffffffff : (2 ** spec.checks - 1) >>> 0);
    assert.equal(ROUND43_OUT_DIR, PROGRAMS_DIR);
    assert.equal(ROUND43_LOG_BASE, LOG_BASE);
  }
});

for (const file of EXPECTED_FILES) {
  test(`Round 43 GTE program ${file}: register/FLAG checks all pass and logged snapshots match`, () => {
    const spec = ROUND43_TEST_SOURCES[file];
    const { sys } = runProgram(file);
    assert.equal(readLog(sys, 0), spec.passMask, `${file} pass mask ${spec.passMask.toString(16)}`);
    // Independent snapshot table: guards against a program "passing" by checking nothing.
    const expectedSnapshots = EXPECTED_LOG_SNAPSHOTS[file];
    assert.ok(expectedSnapshots && Object.keys(expectedSnapshots).length >= 3, `${file} has independent log expectations`);
    for (const [key, expected] of Object.entries(expectedSnapshots)) {
      const log = spec.logs[key];
      assert.ok(log, `${file} logs ${key}`);
      assert.equal(readLog(sys, log.offset), expected >>> 0, `${file} ${key} log`);
    }
    // Also verify every log the program emits equals the generator's expected value.
    for (const [key, log] of Object.entries(spec.logs)) {
      assert.equal(readLog(sys, log.offset), log.value, `${file} generator log ${key}`);
    }
  });
}

test('Round 43 GTE programs: negative checks cover protected registers, overflow, saturation and divide-by-zero', () => {
  const reg = runProgram('gte-registers.hex').sys;
  const regSpec = ROUND43_TEST_SOURCES['gte-registers.hex'];
  // Check bits 8..9 and 13..15 in gte-registers are the protected-register checks.
  assert.equal(readLog(reg, 0), regSpec.passMask);
  assert.ok(readLog(reg, regSpec.logs.sxy2_pushed.offset) === 0x00080009);
  const flags = runProgram('gte-flags.hex').sys;
  const flagsSpec = ROUND43_TEST_SOURCES['gte-flags.hex'];
  assert.equal(readLog(flags, flagsSpec.logs.partial_flag.offset), 0xc9000000);
  assert.equal(readLog(flags, flagsSpec.logs.ir1_sat_flag.offset), 0x81000000);
  assert.equal(readLog(flags, flagsSpec.logs.color_flag.offset), 0x00380000);
  const divide = runProgram('gte-divide.hex').sys;
  const divideSpec = ROUND43_TEST_SOURCES['gte-divide.hex'];
  assert.equal(readLog(divide, divideSpec.logs.cap_flag.offset), 0);
  assert.equal(readLog(divide, divideSpec.logs.overflow_flag.offset), 0x80020000);
  assert.equal(readLog(divide, divideSpec.logs.negz_flag.offset), 0x80060000);
});
