import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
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
} from '../../scripts/compat.js';
import { decodePngRgba } from '../../scripts/png.js';
import { parseInes } from '../../systems/nes/InesParser.js';
import { Nes, NesCartridge } from '../../systems/nes/index.js';
import { assembleNesRom, makeInesRom } from '../helpers/fixtures.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM_DIR = join(ROOT, 'tests', 'roms');
const SCRIPT = join(ROOT, 'scripts', 'compat.js');
// The runner defaults to 300 frames. For the 116-ROM regression test we use a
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
  assert.deepEqual(
    JSON.parse(formatCompatJson([
      { file: 'a-good.nes', mapper: '0 (NROM)', result: 'OK', errors: [] },
      { file: 'b-bad.nes', mapper: '8', result: 'UNSUPPORTED', errors: ['NES mapper 8 is not supported yet'] },
    ])),
    [
      { file: 'a-good.nes', mapper: '0 (NROM)', result: 'OK', errors: [] },
      { file: 'b-bad.nes', mapper: '8', result: 'UNSUPPORTED', errors: ['NES mapper 8 is not supported yet'] },
    ],
  );
});

test('compat runner: all own test ROMs boot OK through the same runner', async () => {
  const expectedFiles = readdirSync(ROM_DIR)
    .filter((name) => /\.nes$/i.test(name))
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b));
  assert.equal(expectedFiles.length, 116, 'expected 116 own test ROMs');
  const listed = listRomFiles(ROM_DIR, { extensions: ['.nes'] }).map((path) => basename(path));
  assert.deepEqual(listed, expectedFiles);

  const start = performance.now();
  const results = await runCompatFolder(ROM_DIR, {
    frames: ALL_ROM_FRAMES,
    concurrency: 4,
    extensions: ['.nes'],
  });
  const elapsed = performance.now() - start;

  assert.equal(results.length, 116);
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
  assert.match(table, /116 ROM\(s\): 116 OK, 0 FAIL, 0 UNSUPPORTED/);
  assert.deepEqual(summarizeCompat(results), { total: 116, ok: 116, fail: 0, unsupported: 0 });
  const folderSummaries = summarizeCompatByFolder(results);
  assert.equal(folderSummaries.length, 1);
  assert.equal(folderSummaries[0].folder, '.');
  assert.equal(folderSummaries[0].total, 116);
  assert.equal(folderSummaries[0].ok, 116);
  assert.equal(folderSummaries[0].fail, 0);
  assert.equal(folderSummaries[0].unsupported, 0);
  assert.ok(folderSummaries[0].totalMs > 0, 'folder summary records the total run time');
  assert.ok(folderSummaries[0].slowest.ms >= folderSummaries[0].fastest.ms);
  assert.equal(typeof folderSummaries[0].slowest.file, 'string');
  assert.equal(typeof folderSummaries[0].fastest.file, 'string');
  for (const result of results) {
    assert.ok(Number.isFinite(result.elapsedMs) && result.elapsedMs > 0, `${result.file} elapsedMs`);
  }
  const folderSummary = formatCompatFolderSummary(results);
  assert.match(
    folderSummary,
    /\.\s+116 ROM\(s\): 116 OK, 0 FAIL, 0 UNSUPPORTED; \d+\.\d s total; slowest .+ \(\d+\.\d ms\); fastest .+ \(\d+\.\d ms\)/,
  );
  // Keep the worker test bounded; normally a few seconds on 4 cores.
  assert.ok(elapsed < 150000, `116-ROM compat run took ${elapsed.toFixed(0)} ms`);
  console.log(`compat runner: 116 ROMs x ${ALL_ROM_FRAMES} frames in ${elapsed.toFixed(0)} ms`);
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
    await assert.rejects(runCompatFolder(emptyDir, { frames: 1 }), /no ROM files found/i);
    await assert.rejects(runCompatFolder(noNesDir, { frames: 1 }), /no ROM files found/i);
    await assert.rejects(runCompatFolder(emptyDir, { frames: 1, concurrency: 1 }), /no ROM files found/i);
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
    assert.match(help.stdout, /--png/);
    assert.match(help.stdout, /--json/);
    assert.match(help.stdout, /--stop-on-error/);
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
    assert.match(empty.stderr, /no ROM files found/i);

    const usage = run([]);
    assert.equal(usage.status, 2);
    assert.match(usage.stderr, /missing ROM folder/i);

    const badFlag = run([goodDir, '--frames', '0']);
    assert.equal(badFlag.status, 2);
    assert.match(badFlag.stderr, /--frames must be a positive integer/i);

    const missingPng = run([goodDir, '--png']);
    assert.equal(missingPng.status, 2);
    assert.match(missingPng.stderr, /--png needs a value/i);

    const jsonOk = run([goodDir, '--frames', '4', '--json']);
    assert.equal(jsonOk.status, 0, jsonOk.stderr || jsonOk.stdout);
    assert.ok(!jsonOk.stdout.includes('Compat boot'), 'JSON stdout has no banner');
    const jsonRows = JSON.parse(jsonOk.stdout);
    assert.equal(jsonRows.length, 1);
    assert.deepEqual(Object.keys(jsonRows[0]).sort(), ['errors', 'file', 'mapper', 'result']);
    assert.equal(jsonRows[0].file, 'demo.nes');
    assert.equal(jsonRows[0].mapper, '0 (NROM)');
    assert.equal(jsonRows[0].result, 'OK');
    assert.deepEqual(jsonRows[0].errors, []);

    const jsonBad = run([badDir, '--frames', '4', '--json']);
    assert.equal(jsonBad.status, 1, jsonBad.stderr || jsonBad.stdout);
    const badRows = JSON.parse(jsonBad.stdout);
    assert.equal(badRows.length, 3);
    assert.deepEqual(badRows.map((row) => row.file), ['good.nes', 'truncated.nes', 'unsupported.nes']);
    assert.deepEqual(badRows.map((row) => row.result), ['OK', 'FAIL', 'UNSUPPORTED']);
    for (const row of badRows) {
      assert.deepEqual(Object.keys(row).sort(), ['errors', 'file', 'mapper', 'result']);
      assert.ok(Array.isArray(row.errors));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('compat runner: --png writes rendered PNGs for single and multi-ROM folders', async () => {
  const dir = makeTempDir();
  const singleDir = join(dir, 'single');
  const multiDir = join(dir, 'multi');
  const corruptDir = join(dir, 'corrupt');
  mkdirSync(singleDir);
  mkdirSync(multiDir);
  mkdirSync(corruptDir);
  const source = join(ROM_DIR, 'polycore-demo.nes');
  copyFileSync(source, join(singleDir, 'demo.nes'));
  copyFileSync(source, join(multiDir, 'a-demo.nes'));
  copyFileSync(source, join(multiDir, 'b-demo.nes'));
  writeRom(corruptDir, 'broken.nes', Buffer.from('NOTNES!!not-a-rom', 'ascii'));
  const frames = 5;
  const normal = new Nes(new NesCartridge(parseInes(new Uint8Array(readFileSync(source)))));
  for (let i = 0; i < frames; i++) normal.runFrame();
  const run = (args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
  try {
    const singlePng = join(dir, 'shots', 'demo-frame.png');
    const cli = run([singleDir, '--frames', String(frames), '--jobs', '1', '--png', singlePng]);
    assert.equal(cli.status, 0, cli.stderr || cli.stdout);
    assert.equal(existsSync(singlePng), true, 'CLI wrote the requested PNG file');
    assert.match(cli.stdout, /PNG:/);
    const decoded = decodePngRgba(readFileSync(singlePng));
    assert.equal(decoded.width, 256);
    assert.equal(decoded.height, 240);
    assert.equal(decoded.data.length, 256 * 240 * 4);
    assert.ok(
      decoded.data.equals(Buffer.from(normal.ppu.framebuffer)),
      'PNG frame matches a normally rendered frame',
    );

    const api = await runCompatFolder(singleDir, {
      frames,
      concurrency: 1,
      png: join(dir, 'shots', 'api-frame.png'),
    });
    assert.equal(api.length, 1);
    assert.equal(api[0].result, 'OK');
    assert.equal(api[0].screenshot, join(dir, 'shots', 'api-frame.png'));
    assert.equal(existsSync(api[0].screenshot), true);
    assert.ok(
      decodePngRgba(readFileSync(api[0].screenshot)).data.equals(Buffer.from(normal.ppu.framebuffer)),
      'runCompatFile PNG matches the normal framebuffer',
    );

    const outDir = join(dir, 'all-shots');
    const multi = await runCompatFolder(multiDir, { frames: 2, concurrency: 2, png: outDir });
    assert.equal(multi.length, 2);
    for (const result of multi) {
      assert.equal(result.result, 'OK', result.errors.join('; '));
      const expectedPath = join(outDir, result.file.replace(/\.nes$/i, '.png'));
      assert.equal(result.screenshot, expectedPath);
      assert.equal(existsSync(expectedPath), true, `${result.file} PNG exists`);
      const png = decodePngRgba(readFileSync(expectedPath));
      assert.equal(png.width, 256);
      assert.equal(png.height, 240);
    }

    const corruptOut = join(dir, 'corrupt-shots');
    const corruptResults = await runCompatFolder(corruptDir, {
      frames: 1,
      concurrency: 1,
      png: corruptOut,
    });
    assert.equal(corruptResults.length, 1);
    assert.equal(corruptResults[0].result, 'FAIL');
    assert.match(corruptResults[0].errors.join(' '), /Not an iNES ROM/i);
    assert.equal(corruptResults[0].screenshot, undefined);
    assert.equal(existsSync(join(corruptOut, 'broken.png')), false, 'failed ROM writes no PNG');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('compat runner: --stop-on-error stops after the first failing ROM in sorted order', async () => {
  const dir = makeTempDir();
  const goodSource = `reset:\n    SEI\n    LDA #$40\n    STA $4017\n${'    NOP\n'.repeat(40)}loop:\n    JMP loop\n`;
  writeRom(dir, 'a-good.nes', sourceRom(goodSource));
  writeRom(dir, 'b-bad.nes', makeInesRom({ mapper: 8 }));
  writeRom(dir, 'c-later-good.nes', sourceRom(goodSource));
  try {
    const stopped = await runCompatFolder(dir, {
      frames: 2,
      concurrency: 4,
      stopOnError: true,
    });
    assert.deepEqual(stopped.map((result) => result.file), ['a-good.nes', 'b-bad.nes']);
    assert.deepEqual(stopped.map((result) => result.result), ['OK', 'UNSUPPORTED']);

    const all = await runCompatFolder(dir, { frames: 2, concurrency: 2 });
    assert.deepEqual(all.map((result) => result.file), ['a-good.nes', 'b-bad.nes', 'c-later-good.nes']);
    assert.deepEqual(all.map((result) => result.result), ['OK', 'UNSUPPORTED', 'OK']);

    const cli = spawnSync(
      process.execPath,
      [SCRIPT, dir, '--frames', '2', '--stop-on-error', '--json'],
      { cwd: ROOT, encoding: 'utf8', timeout: 30000 },
    );
    assert.equal(cli.status, 1, cli.stderr || cli.stdout);
    const rows = JSON.parse(cli.stdout);
    assert.deepEqual(rows.map((row) => row.file), ['a-good.nes', 'b-bad.nes']);
    assert.deepEqual(rows.map((row) => row.result), ['OK', 'UNSUPPORTED']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('compat runner: example game screenshot matches the golden PNG at frame 12 and headless uses sprite-0', async () => {
  const dir = makeTempDir();
  const romCopy = join(dir, 'polycore-example.nes');
  copyFileSync(join(ROM_DIR, 'polycore-example.nes'), romCopy);
  const outPng = join(dir, 'example-frame12.png');
  const goldenPath = join(ROM_DIR, 'polycore-example-frame12.png');
  const run = (args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
  try {
    const cli = run([dir, '--frames', '12', '--png', outPng]);
    assert.equal(cli.status, 0, cli.stderr || cli.stdout);
    assert.match(cli.stdout, /polycore-example\.nes\s*\|\s*0 \(NROM\)\s*\|\s*OK\s*\|/);
    assert.match(cli.stdout, /1 ROM\(s\): 1 OK, 0 FAIL, 0 UNSUPPORTED/);
    const written = readFileSync(outPng);
    const golden = readFileSync(goldenPath);
    assert.equal(written.equals(golden), true, 'runner PNG bytes equal the checked-in golden image');
    const png = decodePngRgba(written);
    assert.equal(png.width, 256);
    assert.equal(png.height, 240);
    assert.equal(png.data.equals(decodePngRgba(golden).data), true, 'decoded pixels equal golden');

    // Headless boot must let the sprite-0 wait loop finish too (marker $10 =
    // hitCount), so the runner result is not just an OK from a stuck loop.
    const normal = new Nes(new NesCartridge(parseInes(readFileSync(romCopy))));
    const headless = new Nes(new NesCartridge(parseInes(readFileSync(romCopy))), { headless: true });
    for (let i = 0; i < 12; i++) {
      normal.runFrame();
      headless.runFrame();
    }
    assert.ok(normal.ram[0x10] > 0, 'normal run hit sprite-0');
    assert.equal(headless.ram[0x10], normal.ram[0x10], 'headless hitCount matches normal');
    assert.equal(headless.ram[0x11], normal.ram[0x11], 'headless frameCounter matches normal');
    assert.deepEqual(Array.from(headless.ram), Array.from(normal.ram), 'headless CPU RAM matches normal');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('compat runner: nested folders, mixed ROM extensions and per-folder summary', async () => {
  const dir = makeTempDir();
  const folderA = join(dir, 'a');
  const deep = join(folderA, 'deep');
  const folderB = join(dir, 'b');
  mkdirSync(deep, { recursive: true });
  mkdirSync(folderB, { recursive: true });
  const demo = readFileSync(join(ROM_DIR, 'polycore-demo.nes'));
  writeRom(dir, 'root.nes', demo);
  writeRom(folderA, 'game.nes', demo);
  writeRom(deep, 'mixed.NES', demo);
  writeRom(folderB, 'copy.unf', demo);
  writeFileSync(join(folderB, 'notes.txt'), 'not a ROM');
  mkdirSync(join(dir, '.hidden'));
  writeFileSync(join(dir, '.hidden', 'secret.nes'), demo);
  const run = (args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
  try {
    const entries = listRomEntries(dir);
    assert.deepEqual(
      entries.map((entry) => entry.relativePath),
      ['a/deep/mixed.NES', 'a/game.nes', 'b/copy.unf', 'root.nes'],
      'nested ROMs are found recursively and sorted by relative path',
    );
    assert.deepEqual(entries.map((entry) => entry.folder), ['a/deep', 'a', 'b', '.']);
    assert.deepEqual(listRomFiles(dir), entries.map((entry) => entry.path));
    assert.equal(listRomFiles(dir).length, 4, 'non-ROM files and hidden folders are ignored');

    const results = await runCompatFolder(dir, { frames: 2, concurrency: 2 });
    assert.deepEqual(results.map((result) => result.file), [
      'a/deep/mixed.NES',
      'a/game.nes',
      'b/copy.unf',
      'root.nes',
    ]);
    for (const result of results) {
      assert.equal(result.result, 'OK', `${result.file}: ${result.errors.join('; ')}`);
      assert.equal(result.errors.length, 0);
    }
    const nestedSummaries = summarizeCompatByFolder(results);
    assert.deepEqual(
      nestedSummaries.map((item) => ({
        folder: item.folder,
        total: item.total,
        ok: item.ok,
        fail: item.fail,
        unsupported: item.unsupported,
      })),
      [
        { folder: '.', total: 1, ok: 1, fail: 0, unsupported: 0 },
        { folder: 'a', total: 1, ok: 1, fail: 0, unsupported: 0 },
        { folder: 'a/deep', total: 1, ok: 1, fail: 0, unsupported: 0 },
        { folder: 'b', total: 1, ok: 1, fail: 0, unsupported: 0 },
      ],
    );
    for (const item of nestedSummaries) {
      assert.ok(item.totalMs > 0, `${item.folder} totalMs`);
      assert.ok(item.slowest.ms >= item.fastest.ms, `${item.folder} slowest/fastest`);
      assert.equal(typeof item.slowest.file, 'string');
      assert.equal(typeof item.fastest.file, 'string');
    }
    const summary = formatCompatFolderSummary(results);
    assert.match(summary, /^Folder summary:/);
    assert.match(summary, /a\s+1 ROM\(s\): 1 OK, 0 FAIL, 0 UNSUPPORTED; \d+\.\d s total; slowest /);
    assert.match(summary, /a\/deep\s+1 ROM\(s\): 1 OK, 0 FAIL, 0 UNSUPPORTED; \d+\.\d s total; slowest /);

    const cli = run([dir, '--frames', '2', '--jobs', '2']);
    assert.equal(cli.status, 0, cli.stderr || cli.stdout);
    assert.match(cli.stdout, /a\/deep\/mixed\.NES\s*\|[^\n]*\|\s*OK\s*\|/);
    assert.match(cli.stdout, /a\/game\.nes\s*\|[^\n]*\|\s*OK\s*\|/);
    assert.match(cli.stdout, /b\/copy\.unf\s*\|[^\n]*\|\s*OK\s*\|/);
    assert.match(cli.stdout, /4 ROM\(s\): 4 OK, 0 FAIL, 0 UNSUPPORTED/);
    assert.match(cli.stdout, /Folder summary:/);
    assert.match(cli.stdout, /  b\s+1 ROM\(s\): 1 OK, 0 FAIL, 0 UNSUPPORTED/);

    const jsonCli = run([dir, '--frames', '2', '--json', '--jobs', '2']);
    assert.equal(jsonCli.status, 0, jsonCli.stderr || jsonCli.stdout);
    assert.ok(!jsonCli.stdout.includes('Folder summary'), 'JSON output stays a pure flat array');
    const rows = JSON.parse(jsonCli.stdout);
    assert.deepEqual(rows.map((row) => row.file), [
      'a/deep/mixed.NES',
      'a/game.nes',
      'b/copy.unf',
      'root.nes',
    ]);
    for (const row of rows) {
      assert.deepEqual(Object.keys(row).sort(), ['errors', 'file', 'mapper', 'result']);
      assert.equal(row.result, 'OK');
    }

    // A real UNIF ROM in a mixed folder is reported as UNSUPPORTED, not a crash.
    const unifDir = join(dir, 'unif');
    mkdirSync(unifDir);
    writeFileSync(join(unifDir, 'other.unif'), Buffer.from('UNIF\x07\x00\x00\x00', 'binary'));
    const unifResults = await runCompatFolder(unifDir, { frames: 1, concurrency: 1 });
    assert.equal(unifResults.length, 1);
    assert.equal(unifResults[0].file, 'other.unif');
    assert.equal(unifResults[0].result, 'UNSUPPORTED');
    assert.match(unifResults[0].errors.join(' '), /UNIF ROM format is not supported/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
