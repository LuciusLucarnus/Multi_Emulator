#!/usr/bin/env node
/**
 * PolyCore Game Boy headless benchmark.
 *
 * Boots .gb/.gbc files headless for a fixed number of frames through the
 * checked-in WASM core and reports milliseconds and frames per second per ROM
 * plus the overall total. The core still runs CPU, PPU, APU and cartridge
 * logic; only host-side pixel conversion/presentation and audio handoff are
 * skipped (audio is discarded each frame).
 *
 * Usage:
 *   node systems/gb/tools/bench.mjs [--frames N] [--roms <file|folder>] [--compat] [--json]
 */
import { readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listRomEntries } from './compat.mjs';
import createGbCore from '../wasm/gb_core.mjs';

export const DEFAULT_BENCH_FRAMES = 300;
export const DEFAULT_ROM_PATH = resolve('tests/roms/gb');
// Compatibility folder scanned recursively (same folder/list as tools/compat.mjs).
export const DEFAULT_COMPAT_PATH = DEFAULT_ROM_PATH;

export class BenchUsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BenchUsageError';
    this.code = 'BENCH_USAGE';
  }
}

const HELP = `PolyCore Game Boy headless benchmark

Usage:
  node systems/gb/tools/bench.mjs [--frames N] [--roms <file|folder>] [--compat] [--json]

Options:
  --frames N        Frames to run per ROM (default ${DEFAULT_BENCH_FRAMES})
  --roms <path>     Single ROM file or folder with .gb/.gbc files (recursive; default tests/roms/gb)
  --compat          Run over the compatibility folder (tests/roms/gb, recursive)
  --json            Print results as JSON (includes slowest/fastest ROM)
  --help            Show this help
`;

function parseFrames(value) {
  if (value === undefined || value === null) return DEFAULT_BENCH_FRAMES;
  const frames = Number(value);
  if (!Number.isInteger(frames) || frames < 1) {
    throw new BenchUsageError(`--frames must be a positive integer (got ${value})`);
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

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function romExtension(name) {
  const m = /\.(gb|gbc)$/i.exec(name);
  return m ? m[1].toLowerCase() : null;
}

// Returns [{ path, file }] in the same recursive, case-insensitive order as
// tools/compat.mjs, so both tools cover exactly the same ROM set.
function listRoms(target) {
  const path = resolve(target);
  if (isFile(path)) {
    const ext = romExtension(basename(path));
    if (!ext) throw new BenchUsageError(`not a .gb/.gbc file: ${path}`);
    return [{ path, file: basename(path) }];
  }
  if (!isDirectory(path)) throw new BenchUsageError(`ROM path not found: ${path}`);
  try {
    return listRomEntries(path).map((entry) => ({ path: entry.path, file: entry.relativePath }));
  } catch (error) {
    if (error?.code === 'COMPAT_USAGE') throw new BenchUsageError(error.message);
    throw error;
  }
}

let corePromise = null;
function getCore() {
  if (!corePromise) corePromise = createGbCore();
  return corePromise;
}

/** Run one ROM headless for `frames` frames and return timing. */
export async function benchmarkRom(filePath, frames = DEFAULT_BENCH_FRAMES) {
  const count = parseFrames(frames);
  const bytes = readFileSync(filePath);
  const wasm = await getCore();
  const core = wasm._gb_create();
  if (!core) throw new Error('Cannot create Game Boy core');
  let buffer = 0;
  try {
    buffer = wasm._malloc(bytes.length);
    if (!buffer) throw new Error('Cannot allocate ROM buffer');
    wasm.HEAPU8.set(bytes, buffer);
    if (!wasm._gb_load_rom(core, buffer, bytes.length)) {
      const message = wasm.UTF8ToString(wasm._gb_last_error(core)) || 'ROM load failed';
      throw new Error(message);
    }
    const start = performance.now();
    let totalCycles = 0;
    for (let i = 0; i < count; i++) {
      totalCycles += wasm._gb_run_frame_raw(core);
      wasm._gb_clear_audio(core);
    }
    const ms = performance.now() - start;
    return {
      ms,
      fps: count / (ms / 1000),
      cycles: totalCycles,
    };
  } finally {
    if (buffer) wasm._free(buffer);
    wasm._gb_destroy(core);
  }
}

export function pickExtremes(roms) {
  if (roms.length === 0) return { slowest: null, fastest: null };
  let slowest = roms[0];
  let fastest = roms[0];
  for (const r of roms) {
    if (r.fps < slowest.fps) slowest = r;
    if (r.fps > fastest.fps) fastest = r;
  }
  return { slowest, fastest };
}

export async function runBenchmark(options = {}) {
  const frames = parseFrames(options.frames);
  const target = options.compat
    ? (options.roms ?? DEFAULT_COMPAT_PATH)
    : (options.roms ?? DEFAULT_ROM_PATH);
  const entries = listRoms(target);
  const results = [];
  let totalMs = 0;
  let totalCycles = 0;
  for (const entry of entries) {
    const result = await benchmarkRom(entry.path, frames);
    totalMs += result.ms;
    totalCycles += result.cycles;
    results.push({ file: entry.file, frames, ...result });
  }
  const totalFrames = frames * entries.length;
  const { slowest, fastest } = pickExtremes(results);
  return {
    frames,
    roms: results,
    slowest,
    fastest,
    totalFrames,
    totalMs,
    totalFps: totalFrames / (totalMs / 1000),
    totalCycles,
  };
}

export function formatBenchTable(report) {
  const nameWidth = Math.max(4, ...report.roms.map((r) => r.file.length));
  const lines = [
    `PolyCore Game Boy headless benchmark (${report.frames} frames per ROM)`,
    `${'ROM'.padEnd(nameWidth)}  ${'ms'.padStart(9)}  ${'FPS'.padStart(9)}`,
    `${'-'.repeat(nameWidth)}  ---------  ---------`,
  ];
  for (const r of report.roms) {
    lines.push(
      `${r.file.padEnd(nameWidth)}  ${r.ms.toFixed(1).padStart(9)}  ${r.fps.toFixed(1).padStart(9)}`,
    );
  }
  lines.push(`${'-'.repeat(nameWidth)}  ---------  ---------`);
  lines.push(
    `TOTAL (${report.roms.length} ROM(s), ${report.totalFrames} frames): ` +
      `${report.totalMs.toFixed(1)} ms, ${report.totalFps.toFixed(1)} FPS`,
  );
  const extremes = report.slowest && report.fastest
    ? { slowest: report.slowest, fastest: report.fastest }
    : pickExtremes(report.roms);
  if (extremes.slowest) {
    lines.push(`Slowest: ${extremes.slowest.file} (${extremes.slowest.fps.toFixed(1)} FPS)`);
    lines.push(`Fastest: ${extremes.fastest.file} (${extremes.fastest.fps.toFixed(1)} FPS)`);
  }
  return lines.join('\n');
}

function parseArgs(argv) {
  const options = {
    frames: DEFAULT_BENCH_FRAMES,
    roms: null,
    compat: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--compat') options.compat = true;
    else if (arg === '--frames') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) {
        throw new BenchUsageError('--frames needs a value');
      }
      options.frames = parseFrames(value);
    } else if (arg.startsWith('--frames=')) {
      options.frames = parseFrames(arg.slice('--frames='.length));
    } else if (arg === '--roms') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) {
        throw new BenchUsageError('--roms needs a value');
      }
      options.roms = value;
    } else if (arg.startsWith('--roms=')) {
      options.roms = arg.slice('--roms='.length);
    } else if (!arg.startsWith('-') && options.roms === null) {
      options.roms = arg;
    } else {
      throw new BenchUsageError(`unknown argument: ${arg}`);
    }
  }
  if (options.compat && options.roms !== null) {
    throw new BenchUsageError('use either --compat or --roms, not both');
  }
  return options;
}

export async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(`bench: ${error.message}`);
    return 2;
  }
  if (options.help) {
    console.log(HELP);
    return 0;
  }
  let report;
  try {
    report = await runBenchmark(options);
  } catch (error) {
    console.error(`bench: ${error.message}`);
    return error instanceof BenchUsageError ? 2 : 1;
  }
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatBenchTable(report));
  }
  return 0;
}

const entry = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : null;
const isDirectRun = entry === import.meta.url || process.argv[1] === fileURLToPath(import.meta.url);
if (isDirectRun) {
  process.exitCode = await main(process.argv.slice(2));
}
