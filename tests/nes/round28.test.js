import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Nes,
  NesCartridge,
  parseInes,
  supportedMappers,
  isMapperSupported,
} from '../../systems/nes/index.js';
import {
  ROUND28_SMALL_ROMS,
  buildMapper15Rom,
  buildMapper42Rom,
  buildMapper180Rom,
  buildMapper185Rom,
  buildMapper206Rom,
  ROUND28_MMC3_ROMS,
  buildMapper37Rom,
  buildMapper47Rom,
  buildMapper118Rom,
  buildMapper119Rom,
  buildMapper245Rom,
  buildMapper249Rom,
  buildMapper250Rom,
  buildMapper251Rom,
  buildMapper254Rom,
  ROUND28_JY_ROMS,
  buildMapper90Rom,
  buildMapper105Rom,
  buildMapper242Rom,
  buildMapper246Rom,
  ROUND28_MULTICART_ROMS,
  buildMapper240Rom,
  buildMapper241Rom,
  buildMapper243Rom,
  buildMapper244Rom,
  buildMapper247Rom,
  buildMapper248Rom,
  buildMapper252Rom,
  buildMapper253Rom,
  buildMapper255Rom,
} from '../../scripts/make-test-rom.js';
import { bytesEqual } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');

const OLD_MAPPERS = [
  0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 16, 18, 19, 21, 22, 23, 24, 25, 26, 28, 30, 33, 34, 48, 64,
  66, 67, 68, 69, 71, 75, 78, 79, 85, 87, 89, 93, 111, 113, 158, 159, 210, 215, 232,
];

const NEW_MAPPERS = [
  15, 37, 42, 47, 90, 105, 118, 119, 180, 185, 206, 240, 241, 242, 243, 244, 245, 246, 247, 248,
  249, 250, 251, 252, 253, 254, 255,
];

const ALL_MAPPERS = [
  0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 15, 16, 18, 19, 21, 22, 23, 24, 25, 26, 28, 30, 33, 34, 37, 42,
  47, 48, 64, 66, 67, 68, 69, 71, 75, 78, 79, 85, 87, 89, 90, 93, 105, 111, 113, 115, 118, 119, 158,
  159, 180, 185, 206, 210, 215, 232, 240, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 251,
  252, 253, 254, 255,
];

const ROUND28_ROMS = [
  ...ROUND28_SMALL_ROMS,
  ...ROUND28_MMC3_ROMS,
  ...ROUND28_JY_ROMS,
  ...ROUND28_MULTICART_ROMS,
];

// Zero-page self-test markers written by each ROM: $5E magic, passing checks
// (01) and the final $D0 success marker.
const EXPECTED_MARKERS = {
  'polycore-mapper15.nes': [0x5e, 1, 1, 1, 1, 1, 1, 0xd0],
  'polycore-mapper37.nes': [0x5e, 1, 1, 1, 0xd0],
  'polycore-mapper42.nes': [0x5e, 1, 1, 1, 1, 1, 0xd0],
  'polycore-mapper47.nes': [0x5e, 1, 1, 1, 0xd0],
  'polycore-mapper90.nes': [0x5e, 1, 1, 1, 0xd0],
  'polycore-mapper105.nes': [0x5e, 1, 1, 1, 0xd0],
  'polycore-mapper118.nes': [0x5e, 1, 1, 1, 1, 0xd0],
  'polycore-mapper119.nes': [0x5e, 1, 1, 1, 1, 0xd0],
  'polycore-mapper180.nes': [0x5e, 1, 1, 1, 1, 1, 1, 1, 0xd0],
  'polycore-mapper185.nes': [0x5e, 1, 1, 1, 1, 0xd0],
  'polycore-mapper206.nes': [0x5e, 1, 1, 1, 1, 1, 1, 1, 0xd0],
  'polycore-mapper240.nes': [0x5e, 1, 1, 1, 0xd0],
  'polycore-mapper241.nes': [0x5e, 1, 1, 1, 0xd0],
  'polycore-mapper242.nes': [0x5e, 1, 1, 1, 0xd0],
  'polycore-mapper243.nes': [0x5e, 1, 1, 0xd0],
  'polycore-mapper244.nes': [0x5e, 1, 1, 0xd0],
  'polycore-mapper245.nes': [0x5e, 1, 1, 1, 1, 1, 0xd0],
  'polycore-mapper246.nes': [0x5e, 1, 1, 1, 0xd0],
  'polycore-mapper247.nes': [0x5e, 1, 1, 1, 0xd0],
  'polycore-mapper248.nes': [0x5e, 1, 1, 1, 1, 1, 0xd0],
  'polycore-mapper249.nes': [0x5e, 1, 1, 1, 1, 0xd0],
  'polycore-mapper250.nes': [0x5e, 1, 1, 1, 0xd0],
  'polycore-mapper251.nes': [0x5e, 1, 1, 1, 1, 1, 1, 0xd0],
  'polycore-mapper252.nes': [0x5e, 1, 1, 1, 1, 0xd0],
  'polycore-mapper253.nes': [0x5e, 1, 1, 1, 1, 0xd0],
  'polycore-mapper254.nes': [0x5e, 1, 1, 1, 1, 0xd0],
  'polycore-mapper255.nes': [0x5e, 1, 1, 0xd0],
};

function makeSystem(bytes) {
  return new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false });
}

test('Round 28/29 mapper registry covers 73 IDs and keeps all 45 earlier IDs', () => {
  assert.equal(OLD_MAPPERS.length, 45);
  assert.equal(NEW_MAPPERS.length, 27);
  assert.deepEqual(supportedMappers(), ALL_MAPPERS);
  assert.equal(supportedMappers().length, 73);
  for (const id of OLD_MAPPERS) assert.equal(isMapperSupported(id), true, `old mapper ${id}`);
  for (const id of NEW_MAPPERS) assert.equal(isMapperSupported(id), true, `new mapper ${id}`);
  assert.equal(isMapperSupported(8), false);
  assert.equal(isMapperSupported(12), false);
  assert.equal(isMapperSupported(115), true);
});

test('Round 28 test ROMs: 27 checked-in files match builders, headers and self-test markers', () => {
  assert.equal(ROUND28_ROMS.length, 27);
  assert.deepEqual(Object.keys(EXPECTED_MARKERS).sort(), ROUND28_ROMS.map(([name]) => name).sort());
  const builderByName = {
    'polycore-mapper15.nes': buildMapper15Rom,
    'polycore-mapper37.nes': buildMapper37Rom,
    'polycore-mapper42.nes': buildMapper42Rom,
    'polycore-mapper47.nes': buildMapper47Rom,
    'polycore-mapper90.nes': buildMapper90Rom,
    'polycore-mapper105.nes': buildMapper105Rom,
    'polycore-mapper118.nes': buildMapper118Rom,
    'polycore-mapper119.nes': buildMapper119Rom,
    'polycore-mapper180.nes': buildMapper180Rom,
    'polycore-mapper185.nes': buildMapper185Rom,
    'polycore-mapper206.nes': buildMapper206Rom,
    'polycore-mapper240.nes': buildMapper240Rom,
    'polycore-mapper241.nes': buildMapper241Rom,
    'polycore-mapper242.nes': buildMapper242Rom,
    'polycore-mapper243.nes': buildMapper243Rom,
    'polycore-mapper244.nes': buildMapper244Rom,
    'polycore-mapper245.nes': buildMapper245Rom,
    'polycore-mapper246.nes': buildMapper246Rom,
    'polycore-mapper247.nes': buildMapper247Rom,
    'polycore-mapper248.nes': buildMapper248Rom,
    'polycore-mapper249.nes': buildMapper249Rom,
    'polycore-mapper250.nes': buildMapper250Rom,
    'polycore-mapper251.nes': buildMapper251Rom,
    'polycore-mapper252.nes': buildMapper252Rom,
    'polycore-mapper253.nes': buildMapper253Rom,
    'polycore-mapper254.nes': buildMapper254Rom,
    'polycore-mapper255.nes': buildMapper255Rom,
  };
  for (const [name, build] of ROUND28_ROMS) {
    assert.equal(builderByName[name], build, `${name} is exported from make-test-rom.js`);
    const bytes = build();
    const path = join(ROM_DIR, name);
    assert.equal(existsSync(path), true, `${name} is checked in`);
    assert.equal(bytesEqual(readFileSync(path), bytes), true, `${name} matches its builder`);
    const parsed = parseInes(bytes);
    const fileMapper = Number(name.match(/^polycore-mapper(\d+)\.nes$/)[1]);
    assert.equal(parsed.mapper, fileMapper, `${name} header mapper`);
    const sys = makeSystem(bytes);
    assert.equal(sys.mapper.id, fileMapper, `${name} uses mapper ${fileMapper}`);
    let frames = 0;
    const expected = EXPECTED_MARKERS[name];
    while (frames < 10 && sys.ram[expected.length - 1] !== 0xd0) {
      sys.runFrame();
      frames += 1;
    }
    assert.ok(frames < 10, `${name} finishes within 10 frames`);
    assert.deepEqual(
      Array.from(sys.ram.subarray(0, expected.length)),
      expected,
      `${name} markers after ${frames} frame(s)`,
    );
  }
});

test('Round 28 test ROMs survive a save-state round trip and stay in lockstep', () => {
  for (const [name, build] of ROUND28_ROMS) {
    const bytes = build();
    const sys = makeSystem(bytes);
    sys.runFrame();
    sys.runFrame();
    const savedJson = JSON.stringify(sys.serializeState());
    const restored = makeSystem(bytes);
    restored.deserializeState(JSON.parse(savedJson));
    assert.equal(JSON.stringify(restored.serializeState()), savedJson, `${name} restored state is identical`);
    sys.runFrame();
    restored.runFrame();
    assert.equal(
      JSON.stringify(restored.serializeState()),
      JSON.stringify(sys.serializeState()),
      `${name} stays in lockstep after restore`,
    );
  }
});
