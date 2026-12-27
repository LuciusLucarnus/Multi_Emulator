#!/usr/bin/env node
/**
 * PolyCore NES headless benchmark.
 *
 * Boots every .nes file in a folder headless for a fixed number of frames and
 * reports milliseconds and frames per second per ROM plus the overall total.
 * It also times each individual frame and reports the 95th-percentile frame
 * time and the slowest individual frames, so frame spikes hidden by the
 * average are visible. Headless mode runs the full PPU/CPU/APU pipeline and
 * only skips writing RGB pixels to the framebuffer.
 *
 * Each ROM is measured twice (Round 53) and the better run is kept, so a
 * transient VM load spike does not look like a regression. The regression
 * threshold compares the best run against the stored reference values
 * (scripts/bench-reference.json) with a 5 % tolerance (override with
 * --threshold); a ROM fails when its best FPS falls below the allowed FPS.
 * Failures name the exact slower ROM and exit with code 1; usage errors exit
 * with code 2.
 *
 * Usage:
 *   npm run bench
 *   npm run bench -- [--frames N] [--runs N] [--roms <folder>] [--json]
 *   node scripts/bench.js [--frames N] [--runs N] [--roms <folder>] [--json]
 *                      [--reference <file>] [--threshold <percent>] [--no-reference]
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Nes, NesCartridge, parseInes } from '../systems/nes/index.js';

export const DEFAULT_BENCH_FRAMES = 300;
export const BENCH_SLOWEST_FRAMES = 3; // slowest frames kept per ROM
const BENCH_SLOWEST_REPORT = 5; // slowest frames listed across the whole run
const DEFAULT_ROM_DIR = resolve('tests/roms');
export const DEFAULT_BENCH_REFERENCE = resolve('scripts/bench-reference.json');
export const BENCH_REFERENCE_VERSION = 1;
export const BENCH_RUNS_PER_ROM = 2;
export const DEFAULT_REGRESSION_THRESHOLD_PERCENT = 5;

const HELP = `PolyCore NES headless benchmark

Usage:
  npm run bench -- [--frames N] [--roms <folder>] [--json]
  node scripts/bench.js [--frames N] [--roms <folder>] [--json]

Options:
  --frames N         Frames to run per ROM (default ${DEFAULT_BENCH_FRAMES})
  --runs N           Runs per ROM, best run is kept (default ${BENCH_RUNS_PER_ROM})
  --roms <folder>    Folder with .nes files (default tests/roms)
  --json             Print results as JSON
  --reference <file> Reference file for the regression check
                     (default scripts/bench-reference.json)
  --threshold <PCT>  Allowed slowdown in percent before a ROM fails (default ${DEFAULT_REGRESSION_THRESHOLD_PERCENT})
  --no-reference     Skip the regression check
  --help             Show this help

Exit codes:
  0  every ROM passed the regression check
  1  at least one ROM is slower than the allowed reference threshold
  2  usage error or invalid reference file
`;

function usageError(message) {
  const error = new Error(message);
  error.name = 'BenchUsageError';
  return error;
}

function parseFrames(value) {
  if (value === undefined || value === null) return DEFAULT_BENCH_FRAMES;
  const frames = Number(value);
  if (!Number.isInteger(frames) || frames < 1) {
    throw usageError(`--frames must be a positive integer (got ${value})`);
  }
  return frames;
}

function parseThresholdPercent(value) {
  if (value === undefined || value === null) return null;
  const percent = Number(value);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw usageError(`--threshold must be a number between 0 and 100 (got ${value})`);
  }
  return percent;
}

function parseRuns(value) {
  if (value === undefined || value === null) return BENCH_RUNS_PER_ROM;
  const runs = Number(value);
  if (!Number.isInteger(runs) || runs < 1) {
    throw usageError(`--runs must be a positive integer (got ${value})`);
  }
  return runs;
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function listRoms(folder) {
  if (!isDirectory(folder)) throw usageError(`ROM folder not found: ${folder}`);
  const files = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.nes'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
  if (files.length === 0) throw usageError(`No .nes files found in ${folder}`);
  return files;
}

/**
 * 95th-percentile value with nearest-rank selection (p in 0..1): the smallest
 * sample such that at least p of all samples are at or below it.
 */
export function percentile(values, p = 0.95) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil(p * sorted.length)));
  return sorted[rank - 1];
}

/** Summarize per-frame durations: 95th percentile and the slowest frames. */
export function summarizeFrameTimes(frameMs, slowestCount = BENCH_SLOWEST_FRAMES) {
  const p95Ms = percentile(frameMs, 0.95);
  const slowestFrames = frameMs
    .map((ms, index) => ({ frame: index + 1, ms }))
    .sort((a, b) => b.ms - a.ms || a.frame - b.frame)
    .slice(0, Math.max(0, slowestCount));
  return { p95Ms, slowestFrames };
}

/** Run one ROM headless for `frames` frames and collect per-frame timings. */
function measureRom(path, frames) {
  const bytes = new Uint8Array(readFileSync(path));
  const cartridge = new NesCartridge(parseInes(bytes));
  const start = performance.now();
  const system = new Nes(cartridge, { headless: true });
  const frameTimes = new Array(frames);
  for (let i = 0; i < frames; i++) {
    const frameStart = performance.now();
    system.runFrame();
    frameTimes[i] = performance.now() - frameStart;
  }
  const ms = performance.now() - start;
  const summary = summarizeFrameTimes(frameTimes);
  return {
    result: {
      ms,
      fps: frames / (ms / 1000),
      mapper: cartridge.mapperId,
      p95Ms: summary.p95Ms,
      slowestFrames: summary.slowestFrames,
    },
    frameTimes,
  };
}

/**
 * Run one ROM `runs` times headless and keep the best (fastest) run. Taking
 * the best of two runs filters transient host/VM load spikes while a real
 * regression stays slow in both runs; the per-run values are kept for JSON.
 */
function measureBestRom(path, frames, runs) {
  let best = null;
  const runResults = [];
  for (let run = 1; run <= runs; run++) {
    const measured = measureRom(path, frames);
    runResults.push({ run, ms: measured.result.ms, fps: measured.result.fps, p95Ms: measured.result.p95Ms });
    if (!best || measured.result.fps > best.result.fps) best = measured;
  }
  const bestRun = runResults.find((entry) => entry.fps === best.result.fps)?.run ?? 1;
  return {
    result: {
      ...best.result,
      runCount: runs,
      bestRun,
      runs: runResults,
    },
    frameTimes: best.frameTimes,
  };
}

/** Run one ROM headless for `frames` frames and return the best run's timing and pacing. */
export function benchmarkRom(path, frames, options = {}) {
  const runs = parseRuns(options.runs ?? BENCH_RUNS_PER_ROM);
  return measureBestRom(path, frames, runs).result;
}

export function runBenchmark(options = {}) {
  const frames = parseFrames(options.frames);
  const runs = parseRuns(options.runs ?? BENCH_RUNS_PER_ROM);
  const folder = resolve(options.roms ?? DEFAULT_ROM_DIR);
  const files = listRoms(folder);
  const results = [];
  const allFrameTimes = [];
  const allSlowestCandidates = [];
  let totalMs = 0;
  for (const file of files) {
    const { result, frameTimes } = measureBestRom(join(folder, file), frames, runs);
    totalMs += result.ms;
    results.push({ file, frames, ...result });
    for (let i = 0; i < frameTimes.length; i++) {
      allFrameTimes.push(frameTimes[i]);
      allSlowestCandidates.push({
        file,
        mapper: result.mapper,
        frame: i + 1,
        ms: frameTimes[i],
      });
    }
  }
  const totalFrames = frames * files.length;
  const slowestFrames = allSlowestCandidates
    .sort((a, b) => b.ms - a.ms || a.file.localeCompare(b.file) || a.frame - b.frame)
    .slice(0, BENCH_SLOWEST_REPORT);
  return {
    frames,
    runsPerRom: runs,
    roms: results,
    totalFrames,
    totalRuns: totalFrames * runs,
    totalMs,
    totalFps: totalFrames / (totalMs / 1000),
    p95Ms: percentile(allFrameTimes, 0.95),
    slowestFrames,
  };
}

/** Load and validate a benchmark reference file (stored Round 26 values). */
export function loadBenchReference(path = DEFAULT_BENCH_REFERENCE) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw usageError(`Reference file not found: ${path}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw usageError(`Reference file is not valid JSON: ${path}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw usageError(`Reference file must contain a JSON object: ${path}`);
  }
  if (data.version !== BENCH_REFERENCE_VERSION) {
    throw usageError(
      `Unsupported reference file version ${String(data.version)} (expected ${BENCH_REFERENCE_VERSION}): ${path}`,
    );
  }
  if (!Number.isInteger(data.frames) || data.frames < 1) {
    throw usageError(`Reference file needs a positive integer frames value: ${path}`);
  }
  if (!data.roms || typeof data.roms !== 'object' || Array.isArray(data.roms)) {
    throw usageError(`Reference file needs a roms object: ${path}`);
  }
  const roms = {};
  for (const [file, entry] of Object.entries(data.roms)) {
    const fps = Number(entry?.fps);
    if (!Number.isFinite(fps) || fps <= 0) {
      throw usageError(`Reference entry for ${file} needs a positive fps value`);
    }
    roms[file] = {
      ms: Number.isFinite(Number(entry?.ms)) ? Number(entry.ms) : null,
      fps,
      p95Ms: Number.isFinite(Number(entry?.p95Ms)) ? Number(entry.p95Ms) : null,
    };
  }
  if (Object.keys(roms).length === 0) {
    throw usageError(`Reference file has no ROM entries: ${path}`);
  }
  const thresholdPercent =
    Number.isFinite(data.thresholdPercent) && data.thresholdPercent >= 0 && data.thresholdPercent <= 100
      ? data.thresholdPercent
      : DEFAULT_REGRESSION_THRESHOLD_PERCENT;
  return {
    version: data.version,
    source: typeof data.source === 'string' ? data.source : 'unknown reference',
    frames: data.frames,
    thresholdPercent,
    roms,
  };
}

/**
 * Compare a benchmark report against stored reference FPS values. A ROM is a
 * regression when its measured FPS is below reference * (1 - threshold/100).
 * ROMs without a reference entry (for example newly added test ROMs) are
 * listed as unreferenced and do not fail the check.
 */
export function compareWithReference(report, reference, options = {}) {
  const override = parseThresholdPercent(options.threshold);
  const thresholdPercent = override ?? reference.thresholdPercent ?? DEFAULT_REGRESSION_THRESHOLD_PERCENT;
  const allowedFactor = 1 - thresholdPercent / 100;
  const regressions = [];
  const unreferenced = [];
  let passed = 0;
  for (const rom of report.roms) {
    const ref = reference.roms[rom.file];
    if (!ref) {
      unreferenced.push(rom.file);
      continue;
    }
    const allowedFps = ref.fps * allowedFactor;
    if (rom.fps < allowedFps) {
      regressions.push({
        file: rom.file,
        referenceFps: ref.fps,
        allowedFps,
        fps: rom.fps,
        ratio: rom.fps / ref.fps,
        percentSlower: (1 - rom.fps / ref.fps) * 100,
      });
    } else {
      passed += 1;
    }
  }
  const measured = new Set(report.roms.map((rom) => rom.file));
  const missing = Object.keys(reference.roms).filter((file) => !measured.has(file));
  return {
    ok: regressions.length === 0,
    thresholdPercent,
    referenceFrames: reference.frames,
    referenceSource: reference.source,
    checked: passed + regressions.length,
    passed,
    failed: regressions.length,
    regressions,
    unreferenced,
    missing,
  };
}

/** Human-readable regression summary appended to the benchmark report. */
export function formatRegressionReport(regression) {
  if (!regression) return '';
  const lines = [];
  lines.push(
    `Regression check (${regression.referenceSource}; threshold ${regression.thresholdPercent}%):`,
  );
  lines.push(
    `  ${regression.passed}/${regression.checked} referenced ROM(s) within threshold, ` +
      `${regression.failed} slower, ${regression.unreferenced.length} unreferenced`,
  );
  if (regression.failed > 0) {
    lines.push('REGRESSION: ROM(s) slower than the allowed reference threshold:');
    for (const entry of regression.regressions) {
      lines.push(
        `  ${entry.file}: ${entry.fps.toFixed(1)} FPS < ${entry.allowedFps.toFixed(1)} FPS allowed ` +
          `(reference ${entry.referenceFps.toFixed(1)} FPS, ${entry.percentSlower.toFixed(1)}% slower)`,
      );
    }
  }
  if (regression.unreferenced.length > 0) {
    lines.push(`  Unreferenced (no stored value): ${regression.unreferenced.join(', ')}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Format a benchmark report as the human-readable table and pacing summary. */
export function formatBenchReport(report) {
  const nameWidth = Math.max(4, ...report.roms.map((r) => r.file.length));
  const lines = [];
  lines.push(`PolyCore NES headless benchmark (${report.frames} frames per ROM)`);
  if (report.runsPerRom > 1) {
    lines.push(`Best of ${report.runsPerRom} runs per ROM (faster run kept; total ${report.totalRuns ?? report.totalFrames * report.runsPerRom} runs)`);
  }
  lines.push(
    `${'ROM'.padEnd(nameWidth)}  ${'M'.padStart(3)}  ${'ms'.padStart(9)}  ${'FPS'.padStart(9)}  ${'P95ms'.padStart(9)}`,
  );
  lines.push(`${'-'.repeat(nameWidth)}  ---  ---------  ---------  ---------`);
  for (const r of report.roms) {
    lines.push(
      `${r.file.padEnd(nameWidth)}  ${String(r.mapper).padStart(3)}  ${r.ms.toFixed(1).padStart(9)}  ${r.fps.toFixed(1).padStart(9)}  ${r.p95Ms.toFixed(1).padStart(9)}`,
    );
  }
  lines.push(`${'-'.repeat(nameWidth)}  ---  ---------  ---------  ---------`);
  lines.push(
    `TOTAL (${report.roms.length} ROMs, ${report.totalFrames} frames): ${report.totalMs.toFixed(1)} ms, ${report.totalFps.toFixed(1)} FPS`,
  );
  lines.push(
    `P95 frame time: ${report.p95Ms.toFixed(1)} ms (95% of all frames at or below)`,
  );
  lines.push('Slowest individual frames:');
  if (report.slowestFrames.length === 0) {
    lines.push('  (none)');
  } else {
    report.slowestFrames.forEach((entry, index) => {
      lines.push(
        `  ${index + 1}. ${entry.file} frame ${entry.frame} (M${entry.mapper}): ${entry.ms.toFixed(1)} ms`,
      );
    });
  }
  const base = `${lines.join('\n')}\n`;
  return report.regression ? `${base}${formatRegressionReport(report.regression)}` : base;
}

function main(argv) {
  const options = {};
  let json = false;
  let noReference = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      process.stdout.write(HELP);
      return 0;
    }
    if (arg === '--json') {
      json = true;
    } else if (arg === '--no-reference') {
      noReference = true;
    } else if (arg === '--frames') {
      options.frames = argv[++i];
    } else if (arg === '--runs') {
      options.runs = argv[++i];
    } else if (arg === '--roms') {
      options.roms = argv[++i];
    } else if (arg === '--reference') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) throw usageError('--reference needs a value');
      options.reference = value;
    } else if (arg === '--threshold') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) throw usageError('--threshold needs a value');
      options.threshold = value;
    } else if (arg.startsWith('--frames=')) {
      options.frames = arg.slice('--frames='.length);
    } else if (arg.startsWith('--runs=')) {
      options.runs = arg.slice('--runs='.length);
    } else if (arg.startsWith('--roms=')) {
      options.roms = arg.slice('--roms='.length);
    } else if (arg.startsWith('--reference=')) {
      options.reference = arg.slice('--reference='.length);
    } else if (arg.startsWith('--threshold=')) {
      options.threshold = arg.slice('--threshold='.length);
    } else {
      throw usageError(`Unknown argument: ${arg}`);
    }
  }
  const report = runBenchmark(options);
  let regression = null;
  if (!noReference) {
    const reference = loadBenchReference(options.reference ?? DEFAULT_BENCH_REFERENCE);
    regression = compareWithReference(report, reference, { threshold: options.threshold });
    report.regression = regression;
  }
  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(formatBenchReport(report));
  }
  if (regression && !regression.ok) {
    for (const entry of regression.regressions) {
      process.stderr.write(
        `bench: regression: ${entry.file} is slower than the reference threshold ` +
          `(${entry.fps.toFixed(1)} FPS < ${entry.allowedFps.toFixed(1)} FPS allowed, ` +
          `reference ${entry.referenceFps.toFixed(1)} FPS, threshold ${regression.thresholdPercent}%)\n`,
      );
    }
    return 1;
  }
  return 0;
}

const isEntry = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`bench: ${error.message}\n`);
    process.exitCode = error.name === 'BenchUsageError' ? 2 : 1;
  }
}
