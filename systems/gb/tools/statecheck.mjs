#!/usr/bin/env node
/**
 * PolyCore Game Boy save-state check.
 *
 * Boots every .gb/.gbc ROM in a folder (recursively), runs a fixed number of
 * frames, writes a save state, loads it into a fresh core with the same ROM,
 * compares the restored state, and then runs one more frame on both cores to
 * check that they stay identical. Prints a short per-ROM report and a summary.
 *
 * Usage:
 *   node systems/gb/tools/statecheck.mjs [folder] [--frames N] [--json] [--help]
 *
 * Exit codes:
 *   0  every ROM passed
 *   1  at least one ROM failed
 *   2  usage error, missing folder or no .gb/.gbc files
 */
import { readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listRomEntries } from './compat.mjs';
import createGbCore from '../wasm/gb_core.mjs';

export const DEFAULT_STATE_FRAMES = 60;
export const GB_STATE_VERSION = 5;
export const GB_STATE_MAGIC = 0x31424750;  // "PGB1"
export const DEFAULT_ROM_PATH = resolve('tests/roms/gb');

const HELP = `PolyCore Game Boy save-state check

Usage:
  node systems/gb/tools/statecheck.mjs [folder] [--frames N] [--json] [--help]

Boots every .gb/.gbc ROM in <folder> (default ${DEFAULT_ROM_PATH}) and its
subfolders for N frames (default ${DEFAULT_STATE_FRAMES}), writes a save state,
loads it into a fresh core with the same ROM and compares the restored state.
Then it runs one more frame on both cores and compares them again.

Options:
  --frames N   Frames to run before saving a state (default ${DEFAULT_STATE_FRAMES})
  --json       Print the per-ROM results as JSON
  --help       Show this help

Exit codes:
  0  every ROM passed
  1  at least one ROM failed
  2  usage error, missing folder or no .gb/.gbc files
`;

export class StateCheckUsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StateCheckUsageError';
    this.code = 'STATECHECK_USAGE';
  }
}

function normalizedFrames(value) {
  if (value === undefined || value === null) return DEFAULT_STATE_FRAMES;
  const frames = Number(value);
  if (!Number.isInteger(frames) || frames < 1) {
    throw new StateCheckUsageError(`--frames must be a positive integer (got ${value})`);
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

/** FNV-1a 32-bit hash over the first `length` bytes of `bytes`. */
export function fnv1a32(bytes, length = bytes.length) {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

export function formatChecksum(value) {
  return (value >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

function readU32LE(bytes, offset) {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

/**
 * Validate a raw PGB1 state blob: header magic/version and the trailing
 * FNV-1a checksum over everything before the final 4 bytes.
 */
export function inspectStateBlob(blob) {
  if (!blob || blob.length < 24) {
    return { ok: false, error: 'save-state is too small' };
  }
  const magic = readU32LE(blob, 0);
  if (magic !== GB_STATE_MAGIC) {
    return { ok: false, error: `not a PolyCore GB save-state (magic 0x${formatChecksum(magic)})` };
  }
  const version = readU32LE(blob, 4);
  if (version !== GB_STATE_VERSION) {
    return { ok: false, error: `unsupported save-state version ${version} (expected ${GB_STATE_VERSION})` };
  }
  const stored = readU32LE(blob, blob.length - 4);
  const computed = fnv1a32(blob, blob.length - 4);
  if (stored !== computed) {
    return {
      ok: false,
      version,
      storedChecksum: stored,
      computedChecksum: computed,
      error: `save-state checksum mismatch (stored ${formatChecksum(stored)}, computed ${formatChecksum(computed)})`,
    };
  }
  return { ok: true, version, checksum: stored, computedChecksum: computed };
}

function firstDifference(a, b) {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    if (a[i] !== b[i]) return i;
  }
  return a.length === b.length ? -1 : length;
}

/** List all .gb/.gbc files in a folder tree (same order as tools/compat.mjs). */
export function listStateRomEntries(folder) {
  if (!folder) throw new StateCheckUsageError('missing ROM folder');
  const dir = resolve(folder);
  if (!isDirectory(dir)) throw new StateCheckUsageError(`ROM folder does not exist: ${dir}`);
  let entries;
  try {
    entries = listRomEntries(dir);
  } catch (error) {
    if (error?.code === 'COMPAT_USAGE') throw new StateCheckUsageError(error.message);
    throw error;
  }
  if (entries.length === 0) {
    throw new StateCheckUsageError(`no .gb or .gbc files found in: ${dir}`);
  }
  return entries;
}

let corePromise = null;
let fixedTimeCallback = null;
function getCore() {
  if (!corePromise) corePromise = createGbCore();
  return corePromise;
}

// Freeze the host clock so time-based cartridges (TAMA5/HuC3 RTC) serialize
// identically when the saved state is loaded into a fresh core later.
function installFixedTimeSource(wasm, core) {
  if (!fixedTimeCallback) fixedTimeCallback = wasm.addFunction(() => 0x60000000, 'ii');
  wasm._gb_set_time_source(core, 0, fixedTimeCallback);
}

function loadRomIntoCore(wasm, bytes) {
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
  } catch (error) {
    if (buffer) wasm._free(buffer);
    wasm._gb_destroy(core);
    throw error;
  }
  if (buffer) wasm._free(buffer);
  installFixedTimeSource(wasm, core);
  return core;
}

function saveCoreState(wasm, core) {
  const size = wasm._gb_save_state(core, 0, 0) >>> 0;
  if (!size) throw new Error('core could not create a save state');
  const ptr = wasm._malloc(size) >>> 0;
  if (!ptr) throw new Error('out of memory while saving state');
  try {
    const written = wasm._gb_save_state(core, ptr, size) >>> 0;
    if (written !== size) throw new Error(`save state returned ${written} bytes, expected ${size}`);
    return Uint8Array.from(wasm.HEAPU8.subarray(ptr, ptr + size));
  } finally {
    wasm._free(ptr);
  }
}

function loadCoreState(wasm, core, blob) {
  const ptr = wasm._malloc(blob.length) >>> 0;
  if (!ptr) return { ok: false, error: 'out of memory while loading state' };
  try {
    wasm.HEAPU8.set(blob, ptr);
    if (!wasm._gb_load_state(core, ptr, blob.length)) {
      return { ok: false, error: wasm.UTF8ToString(wasm._gb_last_error(core)) || 'load state failed' };
    }
    return { ok: true, error: '' };
  } finally {
    wasm._free(ptr);
  }
}

/**
 * Run the save/load/compare check for one ROM file. Never throws: all errors
 * are recorded in the result object.
 */
export async function checkRomState(filePath, options = {}) {
  const startedAt = performance.now();
  const frames = normalizedFrames(options.frames);
  const relativePath = options.relativePath ?? basename(filePath);
  const result = {
    file: relativePath,
    path: filePath,
    frames,
    result: 'FAIL',
    stateChecksum: null,
    reloadedChecksum: null,
    continuedChecksum: null,
    stateSize: 0,
    errors: [],
    elapsedMs: 0,
  };
  const errors = result.errors;
  let original = null;
  let fresh = null;
  let wasm = null;
  try {
    const bytes = new Uint8Array(readFileSync(filePath));
    wasm = await getCore();
    original = loadRomIntoCore(wasm, bytes);
    fresh = loadRomIntoCore(wasm, bytes);

    for (let frame = 0; frame < frames; frame++) {
      wasm._gb_run_frame_raw(original);
      wasm._gb_clear_audio(original);
    }
    const saved = saveCoreState(wasm, original);
    result.stateSize = saved.length;
    const savedInfo = inspectStateBlob(saved);
    if (!savedInfo.ok) {
      result.stateChecksum = savedInfo.storedChecksum !== undefined
        ? formatChecksum(savedInfo.storedChecksum)
        : null;
      throw new Error(`saved state is invalid: ${savedInfo.error}`);
    }
    result.stateChecksum = formatChecksum(savedInfo.checksum);

    // Load the saved state into the fresh core built from the same ROM.
    const loaded = loadCoreState(wasm, fresh, saved);
    if (!loaded.ok) throw new Error(`load state failed: ${loaded.error}`);
    const reloaded = saveCoreState(wasm, fresh);
    const reloadedInfo = inspectStateBlob(reloaded);
    if (!reloadedInfo.ok) {
      result.reloadedChecksum = null;
      throw new Error(`restored state is invalid: ${reloadedInfo.error}`);
    }
    result.reloadedChecksum = formatChecksum(reloadedInfo.checksum);
    const diff = firstDifference(saved, reloaded);
    if (diff !== -1) {
      errors.push(
        `restored state differs from the saved state (byte ${diff}: ` +
          `saved ${saved[diff] ?? 'EOF'}, restored ${reloaded[diff] ?? 'EOF'})`,
      );
    }

    // Both cores must continue identically for one more frame.
    wasm._gb_run_frame_raw(original);
    wasm._gb_clear_audio(original);
    wasm._gb_run_frame_raw(fresh);
    wasm._gb_clear_audio(fresh);
    const originalNext = saveCoreState(wasm, original);
    const restoredNext = saveCoreState(wasm, fresh);
    const originalNextInfo = inspectStateBlob(originalNext);
    const restoredNextInfo = inspectStateBlob(restoredNext);
    result.continuedChecksum = restoredNextInfo.ok
      ? formatChecksum(restoredNextInfo.checksum)
      : null;
    if (!restoredNextInfo.ok) {
      errors.push(`state after the next frame is invalid: ${restoredNextInfo.error}`);
    } else if (!originalNextInfo.ok) {
      errors.push(`original state after the next frame is invalid: ${originalNextInfo.error}`);
    }
    const nextDiff = firstDifference(originalNext, restoredNext);
    if (nextDiff !== -1) {
      errors.push(
        `state after the next frame differs (original ${formatChecksum(originalNextInfo.checksum ?? 0)}, ` +
          `restored ${formatChecksum(restoredNextInfo.checksum ?? 0)}, byte ${nextDiff})`,
      );
    }

    if (errors.length === 0) result.result = 'OK';
  } catch (error) {
    errors.push(error?.message || String(error));
  } finally {
    if (wasm) {
      if (original) wasm._gb_destroy(original);
      if (fresh) wasm._gb_destroy(fresh);
    }
  }
  result.elapsedMs = Math.max(0, performance.now() - startedAt);
  return result;
}

/** Run the save-state check for every .gb/.gbc ROM in a folder tree. */
export async function runStateCheckFolder(folder, options = {}) {
  const frames = normalizedFrames(options.frames);
  const entries = listStateRomEntries(folder);
  const results = [];
  for (const entry of entries) {
    results.push(
      await checkRomState(entry.path, { frames, relativePath: entry.relativePath }),
    );
  }
  return results;
}

export function summarizeStateCheck(results) {
  const summary = { total: results.length, ok: 0, fail: 0 };
  for (const result of results) {
    if (result.result === 'OK') summary.ok += 1;
    else summary.fail += 1;
  }
  return summary;
}

/** Short text report: one table row per ROM plus the summary line. */
export function formatStateCheckReport(results) {
  const headers = ['File', 'Result', 'State checksum', 'After +1 frame', 'Errors'];
  const rows = results.map((result) => [
    result.file ?? '-',
    result.result ?? 'FAIL',
    result.stateChecksum ?? '-',
    result.continuedChecksum ?? '-',
    result.errors && result.errors.length > 0 ? result.errors.join('; ') : '-',
  ]);
  const widths = headers.map((header, column) =>
    Math.max(header.length, ...rows.map((row) => String(row[column]).length)),
  );
  const line = (cells) =>
    cells
      .map((cell, column) => String(cell).padEnd(widths[column]))
      .join(' | ')
      .trimEnd();
  const divider = widths.map((width) => '-'.repeat(width)).join('-+-');
  const summary = summarizeStateCheck(results);
  return [
    line(headers),
    divider,
    ...rows.map(line),
    `Summary: ${summary.total} ROM(s): ${summary.ok} OK, ${summary.fail} FAIL`,
  ].join('\n');
}

function parseArgs(argv) {
  const options = { help: false, folder: null, frames: DEFAULT_STATE_FRAMES, json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--frames') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) {
        throw new StateCheckUsageError('--frames needs a value');
      }
      options.frames = normalizedFrames(value);
    } else if (arg.startsWith('--frames=')) {
      options.frames = normalizedFrames(arg.slice('--frames='.length));
    } else if (arg.startsWith('-')) {
      throw new StateCheckUsageError(`unknown option: ${arg}`);
    } else if (options.folder === null) {
      options.folder = arg;
    } else {
      throw new StateCheckUsageError(`unexpected extra argument: ${arg}`);
    }
  }
  if (options.folder === null) options.folder = DEFAULT_ROM_PATH;
  return options;
}

export async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(`statecheck: ${error.message}`);
    console.error('Use --help for usage.');
    return 2;
  }
  if (options.help) {
    console.log(HELP);
    return 0;
  }
  let entries;
  try {
    entries = listStateRomEntries(options.folder);
  } catch (error) {
    console.error(`statecheck: ${error.message}`);
    return 2;
  }
  let results;
  try {
    results = await runStateCheckFolder(options.folder, { frames: options.frames });
  } catch (error) {
    console.error(`statecheck: ${error?.message || String(error)}`);
    return 2;
  }
  if (options.json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    console.log(
      `Save-state check: ${resolve(options.folder)} (${entries.length} ROM(s), ` +
        `${options.frames} frame(s) each)`,
    );
    console.log(formatStateCheckReport(results));
  }
  return results.every((result) => result.result === 'OK') ? 0 : 1;
}

const isEntry =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
// pathToFileURL is exported by Node but unused; keep the entry check path-based
// so the script works on Windows and POSIX hosts alike.
if (isEntry) {
  process.exitCode = await main(process.argv.slice(2));
}
