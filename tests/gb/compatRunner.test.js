import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_BOOT_FRAMES,
  formatCompatFolderSummary,
  formatCompatJson,
  formatCompatTable,
  listRomEntries,
  listRomFiles,
  runCompatFile,
  runCompatFolder,
  summarizeCompat,
  summarizeCompatByFolder,
} from '../../systems/gb/tools/compat.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms', 'gb');
const SCRIPT = join(ROOT, 'systems', 'gb', 'tools', 'compat.mjs');

function makeTempDir(prefix = 'polycore-gb-compat-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeGbRom({ type = 0x00, entry = null, code = null } = {}) {
  const bytes = Buffer.alloc(32 * 1024, 0xff);
  bytes.set([0x00, 0xc3, 0x50, 0x01], 0x100);  // NOP; JP 0x0150
  if (entry) bytes.set(entry, 0x100);
  const title = Buffer.from('COMPATTEST', 'ascii');
  bytes.set(title, 0x134);
  bytes[0x147] = type;
  bytes[0x148] = 0x00;
  bytes[0x149] = 0x00;
  bytes[0x14a] = 0x01;
  bytes[0x14b] = 0x33;
  let sum = 0;
  for (let a = 0x134; a <= 0x14c; a++) sum = (sum - bytes[a] - 1) & 0xff;
  bytes[0x14d] = sum;
  if (code) code(bytes);
  return bytes;
}

test('GB compat runner: default is 300 frames and table/JSON have required columns', () => {
  assert.equal(DEFAULT_BOOT_FRAMES, 300);
  const results = [
    { file: 'a-good.gb', mapper: 'MBC6', result: 'OK', errors: [] },
    {
      file: 'b-unsupported.gb',
      mapper: 'Unsupported (0x99)',
      result: 'UNSUPPORTED',
      errors: ['unsupported cartridge type 0x99'],
    },
  ];
  const table = formatCompatTable(results);
  assert.match(table, /File\s*\|\s*Mapper\s*\|\s*Result\s*\|\s*Errors/);
  assert.match(table, /a-good\.gb\s*\|\s*MBC6\s*\|\s*OK\s*\|\s*-/);
  assert.match(table, /b-unsupported\.gb\s*\|\s*Unsupported \(0x99\)\s*\|\s*UNSUPPORTED/);
  assert.match(table, /2 ROM\(s\): 1 OK, 0 FAIL, 1 UNSUPPORTED/);
  assert.deepEqual(JSON.parse(formatCompatJson(results)), results);
  assert.deepEqual(summarizeCompat(results), { total: 2, ok: 1, fail: 0, unsupported: 1 });
});

test('GB compat runner: all own test ROMs run 300 frames OK', async () => {
  const expectedFiles = readdirSync(ROM_DIR)
    .filter((name) => /\.(gb|gbc)$/i.test(name))
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b));
  assert.equal(expectedFiles.length, 83, 'expected 83 own test ROMs');
  const listed = listRomFiles(ROM_DIR).map((path) => basename(path));
  assert.deepEqual(listed, expectedFiles);

  const start = performance.now();
  const results = await runCompatFolder(ROM_DIR);  // default 300 frames
  const elapsed = performance.now() - start;
  assert.equal(results.length, 83);
  assert.deepEqual(results.map((result) => result.file), expectedFiles);
  for (const result of results) {
    assert.equal(result.result, 'OK', `${result.file}: ${result.errors.join('; ')}`);
    assert.deepEqual(result.errors, [], `${result.file} errors`);
    assert.equal(result.framesRun, 300, `${result.file} frames`);
    assert.notEqual(result.mapper, 'Unsupported', `${result.file} mapper`);
    assert.ok(result.mapperId !== null && result.mapperId !== 5, `${result.file} mapper id`);
    assert.ok(result.mapper.startsWith('MBC') || result.mapper.length > 0);
  }
  const byName = Object.fromEntries(results.map((result) => [result.file, result]));
  assert.equal(byName['mbc6_test.gb'].mapper, 'MBC6');
  assert.equal(byName['mbc7_edge_test.gb'].mapper, 'MBC7');
  assert.equal(byName['mmm01_test.gb'].mapper, 'MMM01');
  assert.equal(byName['mmm01_lock_test.gb'].mapper, 'MMM01');
  assert.equal(byName['huc1_test.gb'].mapper, 'HuC1');
  assert.equal(byName['tama5_test.gb'].mapper, 'TAMA5');
  assert.deepEqual(summarizeCompat(results), { total: 83, ok: 83, fail: 0, unsupported: 0 });
  const table = formatCompatTable(results);
  assert.match(table, /83 ROM\(s\): 83 OK, 0 FAIL, 0 UNSUPPORTED/);
  // Standalone this run takes ~115 s, but `node --test` executes test files in
  // parallel, so on a 4-core host the wall time under the full root suite is
  // ~250 s. Keep a generous ceiling that still catches real performance
  // regressions.
  assert.ok(elapsed < 360000, `83-ROM compat run took ${elapsed.toFixed(0)} ms`);
  console.log(`GB compat runner: 83 ROMs x 300 frames in ${elapsed.toFixed(0)} ms`);
});

test('GB compat runner: recursive folders, mixed-case extensions and per-folder summary', async () => {
  const dir = makeTempDir();
  try {
    mkdirSync(join(dir, 'sub', 'nested'), { recursive: true });
    copyFileSync(join(ROM_DIR, 'dmg_basic.gb'), join(dir, 'Root.GB'));
    copyFileSync(join(ROM_DIR, 'dmg_basic.gb'), join(dir, 'sub', 'One.GbC'));
    copyFileSync(join(ROM_DIR, 'dmg_basic.gb'), join(dir, 'sub', 'nested', 'Two.gb'));
    writeFileSync(join(dir, 'ignore.txt'), 'not a ROM');
    writeFileSync(join(dir, 'sub', 'notes.gb.txt'), 'not a ROM either');

    const entries = listRomEntries(dir);
    const expectedNames = ['Root.GB', 'sub/nested/Two.gb', 'sub/One.GbC'];
    assert.deepEqual(entries.map((entry) => entry.relativePath), expectedNames);
    assert.deepEqual(entries.map((entry) => entry.folder), ['.', 'sub/nested', 'sub']);
    assert.deepEqual(listRomFiles(dir), entries.map((entry) => entry.path));

    const results = await runCompatFolder(dir, { frames: 2 });
    assert.deepEqual(
      results.map((result) => [result.file, result.folder]),
      [['Root.GB', '.'], ['sub/nested/Two.gb', 'sub/nested'], ['sub/One.GbC', 'sub']],
    );
    for (const result of results) {
      assert.equal(result.result, 'OK', `${result.file}: ${result.errors.join('; ')}`);
      assert.equal(result.framesRun, 2);
    }
    assert.deepEqual(summarizeCompat(results), { total: 3, ok: 3, fail: 0, unsupported: 0 });
    assert.deepEqual(summarizeCompatByFolder(results), [
      { folder: '.', total: 1, ok: 1, fail: 0, unsupported: 0 },
      { folder: 'sub', total: 1, ok: 1, fail: 0, unsupported: 0 },
      { folder: 'sub/nested', total: 1, ok: 1, fail: 0, unsupported: 0 },
    ]);
    const summary = formatCompatFolderSummary(results);
    assert.match(summary, /\.: 1 ROM\(s\): 1 OK, 0 FAIL, 0 UNSUPPORTED/);
    assert.match(summary, /sub: 1 ROM\(s\): 1 OK, 0 FAIL, 0 UNSUPPORTED/);
    assert.match(summary, /sub\/nested: 1 ROM\(s\): 1 OK, 0 FAIL, 0 UNSUPPORTED/);
    const table = formatCompatTable(results);
    assert.match(table, /Per-folder summary:/);
    assert.match(table, /\.: 1 ROM\(s\): 1 OK, 0 FAIL, 0 UNSUPPORTED/);
    assert.match(table, /sub\/nested: 1 ROM\(s\): 1 OK, 0 FAIL, 0 UNSUPPORTED/);
    assert.deepEqual(
      JSON.parse(formatCompatJson(results)).map((entry) => entry.folder),
      ['.', 'sub/nested', 'sub'],
    );

    const cli = spawnSync(process.execPath, [SCRIPT, dir, '--frames', '1', '--json'], {
      encoding: 'utf8',
    });
    assert.equal(cli.status, 0, cli.stderr);
    const parsed = JSON.parse(cli.stdout);
    assert.deepEqual(parsed.map((entry) => entry.file), expectedNames);
    assert.deepEqual(parsed.map((entry) => entry.folder), ['.', 'sub/nested', 'sub']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('GB compat runner: failures, unsupported mappers, usage errors and CLI exit codes', async () => {
  const dir = makeTempDir();
  try {
    copyFileSync(join(ROM_DIR, 'dmg_basic.gb'), join(dir, 'a-good.gb'));
    writeFileSync(join(dir, 'b-unsupported.gb'), makeGbRom({ type: 0x99 }));
    writeFileSync(join(dir, 'c-too-small.gb'), Buffer.from([0x00, 0x01, 0x02]));
    writeFileSync(
      join(dir, 'd-locked.gb'),
      makeGbRom({ code: (b) => { b[0x150] = 0xd3; } }),  // undefined opcode -> CPU lock
    );
    writeFileSync(
      join(dir, 'e-reset-loop.gb'),
      makeGbRom({ entry: [0xc3, 0x00, 0x01] }),  // JP 0x0100
    );
    const files = readdirSync(dir).sort();
    assert.deepEqual(files, [
      'a-good.gb',
      'b-unsupported.gb',
      'c-too-small.gb',
      'd-locked.gb',
      'e-reset-loop.gb',
    ]);

    const results = await runCompatFolder(dir, { frames: 4 });
    const byName = Object.fromEntries(results.map((result) => [result.file, result]));
    assert.equal(byName['a-good.gb'].result, 'OK');
    assert.equal(byName['a-good.gb'].framesRun, 4);
    assert.equal(byName['b-unsupported.gb'].result, 'UNSUPPORTED');
    assert.match(byName['b-unsupported.gb'].errors.join(' '), /unsupported cartridge type 0x99/i);
    assert.equal(byName['b-unsupported.gb'].framesRun, 0);
    assert.equal(byName['c-too-small.gb'].result, 'FAIL');
    assert.match(byName['c-too-small.gb'].errors.join(' '), /too small/i);
    assert.equal(byName['d-locked.gb'].result, 'FAIL');
    assert.match(byName['d-locked.gb'].errors.join(' '), /CPU locked \(undefined opcode\)/i);
    assert.equal(byName['e-reset-loop.gb'].result, 'FAIL');
    assert.match(byName['e-reset-loop.gb'].errors.join(' '), /reset vector/i);

    const stopped = await runCompatFolder(dir, { frames: 4, stopOnError: true });
    assert.deepEqual(stopped.map((r) => r.file), ['a-good.gb', 'b-unsupported.gb']);

    assert.throws(() => listRomFiles(join(dir, 'missing')), /does not exist/i);
    const emptyDir = makeTempDir();
    try {
      writeFileSync(join(emptyDir, 'readme.txt'), 'no roms');
      assert.throws(() => listRomFiles(emptyDir), /no \.gb or \.gbc files/i);
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }

    const help = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /default 300/);
    // Without a folder argument the runner scans tests/roms/gb by default.
    const defaultRun = spawnSync(
      process.execPath,
      [SCRIPT, '--frames', '1', '--json'],
      { encoding: 'utf8' },
    );
    assert.equal(defaultRun.status, 0, defaultRun.stderr);
    assert.equal(JSON.parse(defaultRun.stdout).length, 83);
    const missing = spawnSync(
      process.execPath,
      [SCRIPT, join(dir, 'missing'), '--frames', '1'],
      { encoding: 'utf8' },
    );
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /does not exist/i);
    const cli = spawnSync(
      process.execPath,
      [SCRIPT, dir, '--frames', '2', '--json'],
      { encoding: 'utf8' },
    );
    assert.equal(cli.status, 1);
    const parsed = JSON.parse(cli.stdout);
    assert.equal(parsed.length, 5);
    assert.equal(parsed.find((entry) => entry.file === 'a-good.gb').result, 'OK');
    assert.equal(parsed.find((entry) => entry.file === 'b-unsupported.gb').result, 'UNSUPPORTED');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
