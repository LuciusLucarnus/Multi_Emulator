import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_ROM_PATH,
  DEFAULT_STATE_FRAMES,
  GB_STATE_MAGIC,
  GB_STATE_VERSION,
  StateCheckUsageError,
  checkRomState,
  fnv1a32,
  formatChecksum,
  formatStateCheckReport,
  inspectStateBlob,
  listStateRomEntries,
  runStateCheckFolder,
  summarizeStateCheck,
} from '../../systems/gb/tools/statecheck.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms', 'gb');
const SCRIPT = join(ROOT, 'systems', 'gb', 'tools', 'statecheck.mjs');

function makeTempDir(prefix = 'polycore-gb-statecheck-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeU32LE(bytes, offset, value) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

function makeStateBlob() {
  const body = Buffer.from('PolyCore GB state fixture');
  const blob = new Uint8Array(8 + body.length + 4);
  writeU32LE(blob, 0, GB_STATE_MAGIC);
  writeU32LE(blob, 4, GB_STATE_VERSION);
  blob.set(body, 8);
  writeU32LE(blob, blob.length - 4, fnv1a32(blob, blob.length - 4));
  return blob;
}

test('GB statecheck: constants, checksum helpers and report format', () => {
  assert.equal(DEFAULT_STATE_FRAMES, 60);
  assert.equal(DEFAULT_ROM_PATH, ROM_DIR);
  assert.equal(fnv1a32(new TextEncoder().encode('hello')), 0x4f9f2cab);
  assert.equal(formatChecksum(0x1234), '00001234');
  assert.equal(formatChecksum(0xdeadbeef), 'DEADBEEF');

  const blob = makeStateBlob();
  const inspected = inspectStateBlob(blob);
  assert.equal(inspected.ok, true);
  assert.equal(inspected.version, GB_STATE_VERSION);
  assert.equal(inspected.checksum, fnv1a32(blob, blob.length - 4));
  assert.equal(inspectStateBlob(blob.slice(0, 8)).ok, false);
  const badMagic = blob.slice();
  badMagic[0] ^= 0xff;
  assert.match(inspectStateBlob(badMagic).error, /not a PolyCore GB save-state/);
  const badVersion = blob.slice();
  writeU32LE(badVersion, 4, 99);
  assert.match(inspectStateBlob(badVersion).error, /unsupported save-state version 99/);
  const badChecksum = blob.slice();
  badChecksum[10] ^= 0x01;
  const badInfo = inspectStateBlob(badChecksum);
  assert.equal(badInfo.ok, false);
  assert.match(badInfo.error, /checksum mismatch/);

  const results = [
    {
      file: 'a.gb',
      result: 'OK',
      stateChecksum: '12345748',
      continuedChecksum: '9ABCDEF0',
      errors: [],
    },
    {
      file: 'sub/b.gbc',
      result: 'FAIL',
      stateChecksum: '00000001',
      continuedChecksum: null,
      errors: ['restored state differs', 'second error'],
    },
  ];
  const report = formatStateCheckReport(results);
  assert.match(report, /File\s*\|\s*Result\s*\|\s*State checksum\s*\|\s*After \+1 frame\s*\|\s*Errors/);
  assert.match(report, /a\.gb\s*\|\s*OK\s*\|\s*12345748\s*\|\s*9ABCDEF0\s*\|\s*-/);
  assert.match(report, /sub\/b\.gbc\s*\|\s*FAIL\s*\|\s*00000001\s*\|\s*-\s*\|\s*restored state differs; second error/);
  assert.match(report, /Summary: 2 ROM\(s\): 1 OK, 1 FAIL/);
  assert.deepEqual(summarizeStateCheck(results), { total: 2, ok: 1, fail: 1 });
  assert.deepEqual(summarizeStateCheck([]), { total: 0, ok: 0, fail: 0 });
});

test('GB statecheck: one ROM saves, reloads byte-identically and stays in sync for a frame', async () => {
  const result = await checkRomState(join(ROM_DIR, 'dmg_basic.gb'), {
    frames: 3,
    relativePath: 'dmg_basic.gb',
  });
  assert.equal(result.result, 'OK', result.errors.join('; '));
  assert.deepEqual(result.errors, []);
  assert.equal(result.file, 'dmg_basic.gb');
  assert.equal(result.frames, 3);
  assert.ok(result.stateSize > 1000, `state size ${result.stateSize}`);
  assert.match(result.stateChecksum, /^[0-9A-F]{8}$/);
  assert.equal(result.reloadedChecksum, result.stateChecksum);
  assert.match(result.continuedChecksum, /^[0-9A-F]{8}$/);
  assert.notEqual(result.continuedChecksum, result.stateChecksum);
  assert.ok(result.elapsedMs >= 0);

  const bad = await checkRomState(join(ROM_DIR, 'missing.gb'), { frames: 1 });
  assert.equal(bad.result, 'FAIL');
  assert.equal(bad.errors.length, 1);
  assert.match(bad.errors[0], /ENOENT|no such file/i);
});

test('GB statecheck: folder run covers all 83 ROMs and lists entries recursively', async () => {
  const entries = listStateRomEntries(ROM_DIR);
  const diskFiles = readdirSync(ROM_DIR).filter((name) => /\.(gb|gbc)$/i.test(name));
  assert.equal(entries.length, 83);
  assert.equal(diskFiles.length, 83);
  assert.throws(() => listStateRomEntries(join(ROM_DIR, 'missing')), StateCheckUsageError);

  const dir = makeTempDir();
  try {
    mkdirSync(join(dir, 'sub', 'nested'), { recursive: true });
    copyFileSync(join(ROM_DIR, 'dmg_basic.gb'), join(dir, 'Root.GB'));
    copyFileSync(join(ROM_DIR, 'dmg_basic.gb'), join(dir, 'sub', 'One.GbC'));
    copyFileSync(join(ROM_DIR, 'dmg_basic.gb'), join(dir, 'sub', 'nested', 'Two.gb'));
    writeFileSync(join(dir, 'notes.txt'), 'not a ROM');
    const listed = listStateRomEntries(dir);
    assert.deepEqual(
      listed.map((entry) => entry.relativePath),
      ['Root.GB', 'sub/nested/Two.gb', 'sub/One.GbC'],
    );
    const results = await runStateCheckFolder(dir, { frames: 2 });
    assert.deepEqual(results.map((result) => result.file), ['Root.GB', 'sub/nested/Two.gb', 'sub/One.GbC']);
    assert.ok(results.every((result) => result.result === 'OK'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // The full default 60-frame check is run by the CLI; here at least verify
  // the rumble cart, whose motor can still be on at very short frame counts.
  const rumble = await checkRomState(join(ROM_DIR, 'rumble_test.gb'), {
    frames: DEFAULT_STATE_FRAMES,
    relativePath: 'rumble_test.gb',
  });
  assert.equal(rumble.result, 'OK', rumble.errors.join('; '));
  assert.equal(rumble.reloadedChecksum, rumble.stateChecksum);
});

test('GB statecheck: covers MBC6 flash, camera sensor and MBC3 RTC save-states', async () => {
  const roms = [
    'mbc6_test.gb',
    'camera_scene_round24_test.gb',
    'mbc3_rtc_test.gb',
  ];
  for (const file of roms) {
    const result = await checkRomState(join(ROM_DIR, file), {
      frames: DEFAULT_STATE_FRAMES,
      relativePath: file,
    });
    assert.equal(result.result, 'OK', `${file}: ${result.errors.join('; ')}`);
    assert.deepEqual(result.errors, []);
    assert.equal(result.frames, DEFAULT_STATE_FRAMES);
    assert.ok(result.stateSize > 20000, `${file} state size ${result.stateSize}`);
    assert.equal(result.reloadedChecksum, result.stateChecksum);
    assert.match(result.continuedChecksum, /^[0-9A-F]{8}$/);
    assert.notEqual(result.continuedChecksum, result.stateChecksum);
  }
});

test('GB statecheck: CLI report, JSON, failures, usage errors and exit codes', async () => {
  const dir = makeTempDir();
  try {
    copyFileSync(join(ROM_DIR, 'dmg_basic.gb'), join(dir, 'good.gb'));
    writeFileSync(join(dir, 'bad.gb'), Buffer.from([0x00, 0x01, 0x02]));

    const good = spawnSync(process.execPath, [SCRIPT, dir, '--frames', '2'], {
      encoding: 'utf8',
    });
    assert.equal(good.status, 1);  // bad.gb fails, good.gb passes
    assert.match(good.stdout, /Save-state check:/);
    assert.match(good.stdout, /good\.gb\s*\|\s*OK\s*\|\s*[0-9A-F]{8}\s*\|\s*[0-9A-F]{8}\s*\|\s*-/);
    assert.match(good.stdout, /bad\.gb\s*\|\s*FAIL/);
    assert.match(good.stdout, /Summary: 2 ROM\(s\): 1 OK, 1 FAIL/);

    const onlyGoodDir = makeTempDir();
    try {
      copyFileSync(join(ROM_DIR, 'dmg_basic.gb'), join(onlyGoodDir, 'good.gb'));
      const pass = spawnSync(process.execPath, [SCRIPT, onlyGoodDir, '--frames', '10', '--json'], {
        encoding: 'utf8',
      });
      assert.equal(pass.status, 0, pass.stderr);
      const parsed = JSON.parse(pass.stdout);
      assert.equal(parsed.length, 1);
      assert.equal(parsed[0].result, 'OK');
      assert.equal(parsed[0].frames, 10);
      assert.equal(parsed[0].stateChecksum, parsed[0].reloadedChecksum);
      assert.match(parsed[0].continuedChecksum, /^[0-9A-F]{8}$/);
    } finally {
      rmSync(onlyGoodDir, { recursive: true, force: true });
    }

    const help = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /default 60/);
    assert.match(help.stdout, /--frames/);

    const empty = makeTempDir();
    try {
      writeFileSync(join(empty, 'empty.txt'), 'no roms');
      const missingRoms = spawnSync(process.execPath, [SCRIPT, empty], { encoding: 'utf8' });
      assert.equal(missingRoms.status, 2);
      assert.match(missingRoms.stderr, /no \.gb or \.gbc files/i);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
    const missingDir = spawnSync(process.execPath, [SCRIPT, join(dir, 'missing')], {
      encoding: 'utf8',
    });
    assert.equal(missingDir.status, 2);
    assert.match(missingDir.stderr, /does not exist/i);
    const badFrames = spawnSync(process.execPath, [SCRIPT, dir, '--frames', '0'], {
      encoding: 'utf8',
    });
    assert.equal(badFrames.status, 2);
    assert.match(badFrames.stderr, /positive integer/);
    const badOption = spawnSync(process.execPath, [SCRIPT, '--bogus'], { encoding: 'utf8' });
    assert.equal(badOption.status, 2);
    assert.match(badOption.stderr, /unknown option/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
