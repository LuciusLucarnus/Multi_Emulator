import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_BENCH_FRAMES,
  formatBenchTable,
  runBenchmark,
} from '../../systems/gb/tools/bench.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROM = join(ROOT, 'tests', 'roms', 'gb', 'dmg_basic.gb');
const SCRIPT = join(ROOT, 'systems', 'gb', 'tools', 'bench.mjs');

test('GB benchmark: exports, table format and CLI help', () => {
  assert.equal(DEFAULT_BENCH_FRAMES, 300);
  const table = formatBenchTable({
    frames: 300,
    roms: [{ file: 'a.gb', frames: 300, ms: 1500, fps: 200, cycles: 123456 }],
    totalFrames: 300,
    totalMs: 1500,
    totalFps: 200,
    totalCycles: 123456,
  });
  assert.match(table, /PolyCore Game Boy headless benchmark \(300 frames per ROM\)/);
  assert.match(table, /a\.gb\s+1500\.0\s+200\.0/);
  assert.match(table, /TOTAL \(1 ROM\(s\), 300 frames\): 1500\.0 ms, 200\.0 FPS/);

  const help = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /default 300/);
  const bad = spawnSync(process.execPath, [SCRIPT, '--frames', '0'], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /positive integer/);
});

test('GB benchmark: headless run reports frames, cycles and positive FPS', async () => {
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
});
