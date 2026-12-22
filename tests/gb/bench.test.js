import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_BENCH_FRAMES,
  DEFAULT_COMPAT_PATH,
  formatBenchTable,
  pickExtremes,
  runBenchmark,
} from '../../systems/gb/tools/bench.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM = join(ROOT, 'tests', 'roms', 'gb', 'dmg_basic.gb');
const ROM_DIR = join(ROOT, 'tests', 'roms', 'gb');
const SCRIPT = join(ROOT, 'systems', 'gb', 'tools', 'bench.mjs');

test('GB benchmark: exports, table format and CLI help', () => {
  assert.equal(DEFAULT_BENCH_FRAMES, 300);
  assert.equal(DEFAULT_COMPAT_PATH, ROM_DIR);
  const entries = [
    { file: 'a.gb', frames: 300, ms: 1500, fps: 200, cycles: 123456 },
    { file: 'b.gb', frames: 300, ms: 500, fps: 600, cycles: 123456 },
    { file: 'c.gb', frames: 300, ms: 1000, fps: 300, cycles: 123456 },
  ];
  const extremes = pickExtremes(entries);
  assert.equal(extremes.slowest.file, 'a.gb');
  assert.equal(extremes.fastest.file, 'b.gb');
  const table = formatBenchTable({
    frames: 300,
    roms: entries,
    slowest: extremes.slowest,
    fastest: extremes.fastest,
    totalFrames: 900,
    totalMs: 3000,
    totalFps: 300,
    totalCycles: 370368,
  });
  assert.match(table, /PolyCore Game Boy headless benchmark \(300 frames per ROM\)/);
  assert.match(table, /a\.gb\s+1500\.0\s+200\.0/);
  assert.match(table, /TOTAL \(3 ROM\(s\), 900 frames\): 3000\.0 ms, 300\.0 FPS/);
  assert.match(table, /Slowest: a\.gb \(200\.0 FPS\)/);
  assert.match(table, /Fastest: b\.gb \(600\.0 FPS\)/);
  // The table derives the extremes when a report only carries the ROM rows.
  const fallback = formatBenchTable({
    frames: 300,
    roms: entries,
    totalFrames: 900,
    totalMs: 3000,
    totalFps: 300,
    totalCycles: 370368,
  });
  assert.match(fallback, /Slowest: a\.gb/);
  assert.match(fallback, /Fastest: b\.gb/);

  const help = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /default 300/);
  assert.match(help.stdout, /--compat/);
  const bad = spawnSync(process.execPath, [SCRIPT, '--frames', '0'], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /positive integer/);
  const conflict = spawnSync(process.execPath, [SCRIPT, '--compat', '--roms', ROM_DIR], {
    encoding: 'utf8',
  });
  assert.equal(conflict.status, 2);
  assert.match(conflict.stderr, /either --compat or --roms/);
});

test('GB benchmark: headless run reports frames, cycles, positive FPS and extremes', async () => {
  const report = await runBenchmark({ roms: ROM, frames: 2 });
  assert.equal(report.frames, 2);
  assert.equal(report.roms.length, 1);
  assert.equal(report.roms[0].file, 'dmg_basic.gb');
  assert.equal(report.roms[0].frames, 2);
  assert.ok(report.roms[0].cycles > 100000, `cycles ${report.roms[0].cycles}`);
  assert.ok(report.roms[0].ms > 0);
  assert.ok(report.roms[0].fps > 0);
  assert.equal(report.totalFrames, 2);
  assert.equal(report.totalCycles, report.roms[0].cycles);
  assert.equal(report.slowest.file, 'dmg_basic.gb');
  assert.equal(report.fastest.file, 'dmg_basic.gb');
  const table = formatBenchTable(report);
  assert.match(table, /Slowest: dmg_basic\.gb/);
  assert.match(table, /Fastest: dmg_basic\.gb/);
});

test('GB benchmark: --compat covers the recursive compatibility folder and names extremes', async () => {
  const expectedCount = readdirSync(ROM_DIR).filter((name) => /\.(gb|gbc)$/i.test(name)).length;
  const report = await runBenchmark({ compat: true, frames: 1 });
  assert.equal(report.roms.length, expectedCount);
  assert.equal(report.roms.length, 58);
  assert.deepEqual(report.roms.map((r) => r.file), [...report.roms.map((r) => r.file)].sort(
    (a, b) => a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b),
  ));
  const min = report.roms.reduce((a, b) => (b.fps < a.fps ? b : a));
  const max = report.roms.reduce((a, b) => (b.fps > a.fps ? b : a));
  assert.equal(report.slowest.fps, min.fps);
  assert.equal(report.fastest.fps, max.fps);

  const cli = spawnSync(process.execPath, [SCRIPT, '--compat', '--frames', '1', '--json'], {
    encoding: 'utf8',
  });
  assert.equal(cli.status, 0, cli.stderr);
  const parsed = JSON.parse(cli.stdout);
  assert.equal(parsed.roms.length, expectedCount);
  assert.ok(parsed.slowest && typeof parsed.slowest.file === 'string');
  assert.ok(parsed.fastest && typeof parsed.fastest.file === 'string');
  assert.ok(parsed.roms.some((r) => r.file === 'cgb_attr_test.gb'));
  assert.ok(parsed.roms.some((r) => r.file === 'cgb_priority_test.gb'));
});
