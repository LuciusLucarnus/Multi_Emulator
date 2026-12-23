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
 * Usage:
 *   npm run bench
 *   npm run bench -- [--frames N] [--roms <folder>] [--json]
 *   node scripts/bench.js [--frames N] [--roms <folder>] [--json]
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Nes, NesCartridge, parseInes } from '../systems/nes/index.js';

export const DEFAULT_BENCH_FRAMES = 300;
export const BENCH_SLOWEST_FRAMES = 3; // slowest frames kept per ROM
const BENCH_SLOWEST_REPORT = 5; // slowest frames listed across the whole run
const DEFAULT_ROM_DIR = resolve('tests/roms');

const HELP = `PolyCore NES headless benchmark

Usage:
  npm run bench -- [--frames N] [--roms <folder>] [--json]
  node scripts/bench.js [--frames N] [--roms <folder>] [--json]

Options:
  --frames N       Frames to run per ROM (default ${DEFAULT_BENCH_FRAMES})
  --roms <folder>  Folder with .nes files (default tests/roms)
  --json           Print results as JSON
  --help           Show this help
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

/** Run one ROM headless for `frames` frames and return timing and pacing. */
export function benchmarkRom(path, frames) {
  return measureRom(path, frames).result;
}

export function runBenchmark(options = {}) {
  const frames = parseFrames(options.frames);
  const folder = resolve(options.roms ?? DEFAULT_ROM_DIR);
  const files = listRoms(folder);
  const results = [];
  const allFrameTimes = [];
  const allSlowestCandidates = [];
  let totalMs = 0;
  for (const file of files) {
    const { result, frameTimes } = measureRom(join(folder, file), frames);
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
    roms: results,
    totalFrames,
    totalMs,
    totalFps: totalFrames / (totalMs / 1000),
    p95Ms: percentile(allFrameTimes, 0.95),
    slowestFrames,
  };
}

/** Format a benchmark report as the human-readable table and pacing summary. */
export function formatBenchReport(report) {
  const nameWidth = Math.max(4, ...report.roms.map((r) => r.file.length));
  const lines = [];
  lines.push(`PolyCore NES headless benchmark (${report.frames} frames per ROM)`);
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
  return `${lines.join('\n')}\n`;
}

function main(argv) {
  const options = {};
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      process.stdout.write(HELP);
      return 0;
    }
    if (arg === '--json') {
      json = true;
    } else if (arg === '--frames') {
      options.frames = argv[++i];
    } else if (arg === '--roms') {
      options.roms = argv[++i];
    } else if (arg.startsWith('--frames=')) {
      options.frames = arg.slice('--frames='.length);
    } else if (arg.startsWith('--roms=')) {
      options.roms = arg.slice('--roms='.length);
    } else {
      throw usageError(`Unknown argument: ${arg}`);
    }
  }
  const report = runBenchmark(options);
  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  }
  process.stdout.write(formatBenchReport(report));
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
