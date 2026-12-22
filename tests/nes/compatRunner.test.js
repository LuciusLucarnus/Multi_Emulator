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
  formatCompatTable,
  listRomFiles,
  runCompatFile,
  runCompatFolder,
  summarizeCompat,
} from '../../scripts/compat.js';
import { parseInes } from '../../systems/nes/InesParser.js';
import { assembleNesRom, makeInesRom } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');
const SCRIPT = join(ROOT, 'scripts', 'compat.js');
// The runner defaults to 300 frames. For the 37-ROM regression test we use a
// shorter boot so `npm test` stays fast; all own ROMs finish their self-tests
// within 8 frames, and the reset-loop/IRQ checks still run for every frame.
const ALL_ROM_FRAMES = 30;

function makeTempDir(prefix = 'polycore-compat-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeRom(dir, name, bytes) {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
}

function sourceRom(source, options = {}) {
  return assembleNesRom(source, options).rom;
}

test('compat runner: default is 300 frames and table has required columns', () => {
  assert.equal(DEFAULT_BOOT_FRAMES, 300);
  const table = formatCompatTable([
    { file: 'a-good.nes', mapper: '0 (NROM)', result: 'OK', errors: [] },
    { file: 'b-bad.nes', mapper: '8', result: 'UNSUPPORTED', errors: ['NES mapper 8 is not supported yet'] },
  ]);
  assert.match(table, /File\s*\|\s*Mapper\s*\|\s*Result\s*\|\s*Errors/);
  assert.match(table, /a-good\.nes\s*\|\s*0 \(NROM\)\s*\|\s*OK\s*\|\s*-/);
  assert.match(table, /b-bad\.nes\s*\|\s*8\s*\|\s*UNSUPPORTED\s*\|\s*NES mapper 8 is not supported yet/);
  assert.match(table, /2 ROM\(s\): 1 OK, 0 FAIL, 1 UNSUPPORTED/);
});

test('compat runner: all own test ROMs boot OK through the same runner', async () => {
  const expectedFiles = readdirSync(ROM_DIR)
    .filter((name) => /\.nes$/i.test(name))
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b));
  assert.equal(expectedFiles.length, 37, 'expected 37 own test ROMs');
  const listed = listRomFiles(ROM_DIR).map((path) => basename(path));
  assert.deepEqual(listed, expectedFiles);

  const start = performance.now();
  const results = await runCompatFolder(ROM_DIR, {
    frames: ALL_ROM_FRAMES,
    concurrency: 4,
  });
  const elapsed = performance.now() - start;

  assert.equal(results.length, 37);
  assert.deepEqual(results.map((result) => result.file), expectedFiles);
  for (const result of results) {
    const parsed = parseInes(new Uint8Array(readFileSync(join(ROM_DIR, result.file))));
    assert.equal(result.result, 'OK', `${result.file}: ${result.errors.join('; ')}`);
    assert.deepEqual(result.errors, [], `${result.file} errors`);
    assert.equal(result.framesRun, ALL_ROM_FRAMES, `${result.file} frames`);
    assert.equal(result.mapperId, parsed.mapper, `${result.file} mapper id`);
    assert.equal(result.submapper, parsed.submapper, `${result.file} submapper`);
    assert.equal(result.format, parsed.format, `${result.file} format`);
    const expectedLabel = parsed.format === 'NES 2.0'
      ? `${parsed.mapper}.${parsed.submapper}`
      : String(parsed.mapper);
    assert.ok(
      result.mapper === expectedLabel || result.mapper.startsWith(`${expectedLabel} (`),
      `${result.file} mapper label ${result.mapper}`,
    );
    assert.ok(result.mapperName, `${result.file} mapper name`);
  }

  const byName = Object.fromEntries(results.map((result) => [result.file, result]));
  assert.equal(byName['polycore-namco175.nes'].mapperId, 210);
  assert.equal(byName['polycore-namco175.nes'].submapper, 1);
  assert.match(byName['polycore-namco175.nes'].mapper, /^210\.1 \(Namco 175\)$/);
  assert.equal(byName['polycore-unrom512.nes'].mapperId, 30);
  assert.match(byName['polycore-unrom512.nes'].mapper, /^30 \(UNROM 512\)$/);

  const table = formatCompatTable(results);
  assert.match(table, /File\s*\|\s*Mapper\s*\|\s*Result\s*\|\s*Errors/);
  for (const result of results) {
    assert.ok(table.includes(result.file), `table lists ${result.file}`);
  }
  assert.match(table, /37 ROM\(s\): 37 OK, 0 FAIL, 0 UNSUPPORTED/);
  assert.deepEqual(summarizeCompat(results), { total: 37, ok: 37, fail: 0, unsupported: 0 });
  // Keep the worker test bounded; normally a few seconds on 4 cores.
  assert.ok(elapsed < 60000, `37-ROM compat run took ${elapsed.toFixed(0)} ms`);
  console.log(`compat runner: 37 ROMs x ${ALL_ROM_FRAMES} frames in ${elapsed.toFixed(0)} ms`);
});

test('compat runner: corrupt, unsupported, truncated, reset-loop, IRQ-storm and halted ROMs fail cleanly', async () => {
  const dir = makeTempDir();
  try {
    writeRom(dir, 'a-unsupported.nes', makeInesRom({ mapper: 8 }));
    writeRom(dir, 'b-corrupt-header.nes', Buffer.from('NOTNES!!not-a-rom', 'ascii'));
    writeRom(dir, 'c-too-small.nes', Uint8Array.from([0x4e, 0x45, 0x53, 0x1a]));
    const truncated = makeInesRom({
      mapper: 0,
      prg: new Uint8Array(16384),
      chr: new Uint8Array(8192),
    }).slice(0, 16 + 100);
    writeRom(dir, 'd-truncated.nes', truncated);
    writeRom(
      dir,
      'e-reset-loop.nes',
      sourceRom('reset:\n    JMP reset\n'),
    );
    writeRom(
      dir,
      'f-irq-storm.nes',
      sourceRom(
        `reset:
    SEI
    LDA #$00
    STA $4017
    CLI
loop:
    JMP loop
irq:
    RTI
`,
        { irq: 'irq' },
      ),
    );
    writeRom(dir, 'g-halted.nes', sourceRom('reset:\n    .byte $02\n'));
    writeRom(
      dir,
      'h-good.nes',
      sourceRom(
        `reset:
    SEI
    LDA #$40
    STA $4017
${'    NOP\n'.repeat(40)}loop:
    JMP loop
`,
      ),
    );

    const frames = 4;
    const results = await runCompatFolder(dir, { frames, concurrency: 2 });
    assert.equal(results.length, 8);
    assert.deepEqual(
      results.map((result) => result.file),
      [
        'a-unsupported.nes',
        'b-corrupt-header.nes',
        'c-too-small.nes',
        'd-truncated.nes',
        'e-reset-loop.nes',
        'f-irq-storm.nes',
        'g-halted.nes',
        'h-good.nes',
      ],
    );
    const byName = Object.fromEntries(results.map((result) => [result.file, result]));

    assert.equal(byName['a-unsupported.nes'].result, 'UNSUPPORTED');
    assert.equal(byName['a-unsupported.nes'].mapperId, 8);
    assert.equal(byName['a-unsupported.nes'].mapper, '8');
    assert.match(byName['a-unsupported.nes'].errors.join(' '), /NES mapper 8 is not supported/i);
    assert.equal(byName['a-unsupported.nes'].framesRun, 0);

    assert.equal(byName['b-corrupt-header.nes'].result, 'FAIL');
    assert.equal(byName['b-corrupt-header.nes'].mapper, '-');
    assert.match(byName['b-corrupt-header.nes'].errors.join(' '), /Not an iNES ROM/i);

    assert.equal(byName['c-too-small.nes'].result, 'FAIL');
    assert.match(byName['c-too-small.nes'].errors.join(' '), /too small for an iNES header/i);

    assert.equal(byName['d-truncated.nes'].result, 'FAIL');
    assert.equal(byName['d-truncated.nes'].mapperId, 0);
    assert.match(byName['d-truncated.nes'].errors.join(' '), /truncated: expected \d+ bytes, got 116/i);

    assert.equal(byName['e-reset-loop.nes'].result, 'FAIL');
    assert.equal(byName['e-reset-loop.nes'].framesRun, frames);
    assert.match(byName['e-reset-loop.nes'].errors.join(' '), /endless loop at reset vector \$8000/i);

    assert.equal(byName['f-irq-storm.nes'].result, 'FAIL');
    assert.equal(byName['f-irq-storm.nes'].framesRun, frames);
    assert.match(byName['f-irq-storm.nes'].errors.join(' '), /IRQ line stuck asserted/i);
    assert.match(byName['f-irq-storm.nes'].errors.join(' '), /IRQ handler entr/i);

    assert.equal(byName['g-halted.nes'].result, 'FAIL');
    assert.match(byName['g-halted.nes'].errors.join(' '), /CPU halted \(JAM: halt\) at \$8000/i);

    assert.equal(byName['h-good.nes'].result, 'OK', byName['h-good.nes'].errors.join('; '));
    assert.equal(byName['h-good.nes'].framesRun, frames);
    assert.equal(byName['h-good.nes'].errors.length, 0);

    const table = formatCompatTable(results);
    for (const result of results) assert.ok(table.includes(result.file));
    assert.match(table, /8 ROM\(s\): 1 OK, 6 FAIL, 1 UNSUPPORTED/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('compat runner: missing, empty and no-extension folders give clear errors; single-file helper never throws', async () => {
  const dir = makeTempDir();
  const emptyDir = join(dir, 'empty');
  const noNesDir = join(dir, 'no-nes');
  mkdirSync(emptyDir);
  mkdirSync(noNesDir);
  writeFileSync(join(noNesDir, 'readme.txt'), 'not a ROM');
  try {
    await assert.rejects(
      runCompatFolder(join(dir, 'missing'), { frames: 1 }),
      /ROM folder does not exist/i,
    );
    await assert.rejects(runCompatFolder(emptyDir, { frames: 1 }), /no \.nes files found/i);
    await assert.rejects(runCompatFolder(noNesDir, { frames: 1 }), /no \.nes files found/i);
    await assert.rejects(runCompatFolder(emptyDir, { frames: 1, concurrency: 1 }), /no \.nes files found/i);
    const missingFile = runCompatFile(join(dir, 'missing.nes'), { frames: 1 });
    assert.equal(missingFile.result, 'FAIL');
    assert.match(missingFile.errors.join(' '), /Cannot read ROM/i);
    assert.throws(
      () => runCompatFile(join(ROM_DIR, 'polycore-demo.nes'), { frames: 0 }),
      /--frames must be a positive integer/i,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('compat runner CLI: table, exit codes and flags work via npm script target', () => {
  const dir = makeTempDir();
  const goodDir = join(dir, 'good');
  const badDir = join(dir, 'bad');
  const emptyDir = join(dir, 'empty');
  mkdirSync(goodDir);
  mkdirSync(badDir);
  mkdirSync(emptyDir);
  copyFileSync(join(ROM_DIR, 'polycore-demo.nes'), join(goodDir, 'demo.nes'));
  writeRom(badDir, 'good.nes', sourceRom(
    `reset:
    SEI
    LDA #$40
    STA $4017
${'    NOP\n'.repeat(40)}loop:
    JMP loop
`,
  ));
  writeRom(badDir, 'unsupported.nes', makeInesRom({ mapper: 8 }));
  writeRom(badDir, 'truncated.nes', makeInesRom({ mapper: 0 }).slice(0, 40));
  const run = (args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
  try {
    const help = run(['--help']);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /Usage:/);
    assert.match(help.stdout, /Exit codes:/);

    const ok = run([goodDir, '--frames', '4', '--jobs', '1']);
    assert.equal(ok.status, 0, ok.stderr || ok.stdout);
    assert.match(ok.stdout, /File\s*\|\s*Mapper\s*\|\s*Result\s*\|\s*Errors/);
    assert.match(ok.stdout, /demo\.nes\s*\|\s*0 \(NROM\)\s*\|\s*OK\s*\|\s*-/);
    assert.match(ok.stdout, /1 ROM\(s\): 1 OK, 0 FAIL, 0 UNSUPPORTED/);

    const bad = run([badDir, '--frames', '4', '--jobs', '2']);
    assert.equal(bad.status, 1, bad.stderr || bad.stdout);
    assert.match(bad.stdout, /good\.nes\s*\|[^\n]*\|\s*OK\s*\|/);
    assert.match(bad.stdout, /unsupported\.nes\s*\|\s*8\s*\|\s*UNSUPPORTED\s*\|/);
    assert.match(bad.stdout, /truncated\.nes\s*\|\s*0\s*\|\s*FAIL\s*\|/);
    assert.match(bad.stdout, /3 ROM\(s\): 1 OK, 1 FAIL, 1 UNSUPPORTED/);

    const missing = run([join(dir, 'does-not-exist'), '--frames', '2']);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /ROM folder does not exist/i);

    const empty = run([emptyDir, '--frames', '2']);
    assert.equal(empty.status, 2);
    assert.match(empty.stderr, /no \.nes files found/i);

    const usage = run([]);
    assert.equal(usage.status, 2);
    assert.match(usage.stderr, /missing ROM folder/i);

    const badFlag = run([goodDir, '--frames', '0']);
    assert.equal(badFlag.status, 2);
    assert.match(badFlag.stderr, /--frames must be a positive integer/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
