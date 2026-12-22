#!/usr/bin/env node
/**
 * PolyCore NES headless benchmark.
 *
 * Boots every .nes file in a folder headless for a fixed number of frames and
 * reports milliseconds and frames per second per ROM plus the overall total.
 * Headless mode runs the full PPU/CPU/APU pipeline and only skips writing RGB
 * pixels to the framebuffer.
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

/** Run one ROM headless for `frames` frames and return timing. */
export function benchmarkRom(path, frames) {
  const bytes = new Uint8Array(readFileSync(path));
  const cartridge = new NesCartridge(parseInes(bytes));
  const start = performance.now();
  const system = new Nes(cartridge, { headless: true });
  for (let i = 0; i < frames; i++) system.runFrame();
  const ms = performance.now() - start;
  return {
    ms,
    fps: frames / (ms / 1000),
    mapper: cartridge.mapperId,
  };
}

export function runBenchmark(options = {}) {
  const frames = parseFrames(options.frames);
  const folder = resolve(options.roms ?? DEFAULT_ROM_DIR);
  const files = listRoms(folder);
  const results = [];
  let totalMs = 0;
  for (const file of files) {
    const result = benchmarkRom(join(folder, file), frames);
    totalMs += result.ms;
    results.push({ file, frames, ...result });
  }
  const totalFrames = frames * files.length;
  return {
    frames,
    roms: results,
    totalFrames,
    totalMs,
    totalFps: totalFrames / (totalMs / 1000),
  };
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
  const nameWidth = Math.max(4, ...report.roms.map((r) => r.file.length));
  process.stdout.write(`PolyCore NES headless benchmark (${report.frames} frames per ROM)\n`);
  process.stdout.write(`${'ROM'.padEnd(nameWidth)}  ${'M'.padStart(3)}  ${'ms'.padStart(9)}  ${'FPS'.padStart(9)}\n`);
  process.stdout.write(`${'-'.repeat(nameWidth)}  ---  ---------  ---------\n`);
  for (const r of report.roms) {
    process.stdout.write(
      `${r.file.padEnd(nameWidth)}  ${String(r.mapper).padStart(3)}  ${r.ms.toFixed(1).padStart(9)}  ${r.fps.toFixed(1).padStart(9)}\n`,
    );
  }
  process.stdout.write(`${'-'.repeat(nameWidth)}  ---  ---------  ---------\n`);
  process.stdout.write(
    `TOTAL (${report.roms.length} ROMs, ${report.totalFrames} frames): ${report.totalMs.toFixed(1)} ms, ${report.totalFps.toFixed(1)} FPS\n`,
  );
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
