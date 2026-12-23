#!/usr/bin/env node
/**
 * PolyCore Game Boy compatibility runner.
 *
 * Loads every .gb/.gbc file in a folder and its subfolders (case-insensitive
 * extensions), boots it headless for a fixed number of frames through the
 * checked-in WASM core and reports a table with file, mapper, result and
 * recorded errors plus a summary per folder. This is a smoke test: it catches
 * corrupt/truncated files, unsupported cartridge types, CPUs locked by an
 * undefined opcode and ROMs stuck in the reset-vector area. It does not check
 * gameplay or pixels.
 *
 * Usage:
 *   node systems/gb/tools/compat.mjs [folder] [--frames N] [--json] [--stop-on-error]
 *
 * Exit codes:
 *   0  every ROM ran OK
 *   1  at least one ROM FAIL or UNSUPPORTED
 *   2  usage error, missing folder or folder without .gb/.gbc files
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import createGbCore from '../wasm/gb_core.mjs';

export const DEFAULT_BOOT_FRAMES = 300;
export const DEFAULT_ROM_PATH = resolve('tests/roms/gb');
export const RESET_WINDOW_LOW = 0x0100;
export const RESET_WINDOW_HIGH = 0x0110;

export class CompatUsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CompatUsageError';
    this.code = 'COMPAT_USAGE';
  }
}

const HELP = `PolyCore Game Boy compatibility runner

Usage:
  node systems/gb/tools/compat.mjs [folder] [--frames N] [--json] [--stop-on-error]

Boots every .gb/.gbc file in <folder> (default ${DEFAULT_ROM_PATH}) and its
subfolders (extensions are case-insensitive) headless for N frames (default
${DEFAULT_BOOT_FRAMES}) and prints a table with relative file path, mapper,
result and recorded errors, plus a short summary per folder. Files are
processed in sorted relative-path order.

Options:
  --frames N          Number of frames to run each ROM (default ${DEFAULT_BOOT_FRAMES})
  --json              Print the results as JSON on stdout:
                      [{ "file", "folder", "mapper", "result", "errors" }, ...]
  --stop-on-error     Stop at the first FAIL/UNSUPPORTED ROM
  --help              Show this help

Results:
  OK           ROM loaded and ran without detected problems
  FAIL         Load error, CPU locked by an undefined opcode or reset loop
  UNSUPPORTED  Valid cartridge header but mapper/cartridge type is not implemented

Exit codes:
  0  all ROMs OK
  1  at least one ROM FAIL or UNSUPPORTED
  2  usage error, missing folder or folder without .gb/.gbc files
`;

const MAPPER_BY_ID = new Map([
  [0, 'ROM-only'],
  [1, 'MBC1'],
  [2, 'MBC3'],
  [3, 'MBC5'],
  [4, 'MBC2'],
  [5, 'unsupported'],
  [6, 'MBC7'],
  [7, 'HuC1'],
  [8, 'HuC3'],
  [9, 'MMM01'],
  [10, 'TAMA5'],
  [11, 'Camera'],
  [12, 'MBC6'],
  [13, 'MBC30'],
]);

function normalizedFrames(value) {
  if (value === undefined || value === null) return DEFAULT_BOOT_FRAMES;
  const frames = Number(value);
  if (!Number.isInteger(frames) || frames < 1) {
    throw new CompatUsageError(`--frames must be a positive integer (got ${value})`);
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

export const ROM_EXTENSIONS = Object.freeze(['.gb', '.gbc']);

function hasRomExtension(name) {
  const lower = String(name).toLowerCase();
  return ROM_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

function toPosixPath(path) {
  return path.split(sep).join('/');
}

/** Recursively list ROM files with relative POSIX paths and folder labels. */
export function listRomEntries(folder) {
  if (!isDirectory(folder)) {
    throw new CompatUsageError(`ROM folder does not exist or is not a directory: ${folder}`);
  }
  const entries = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && hasRomExtension(entry.name)) {
        const relativePath = toPosixPath(relative(folder, full));
        const slash = relativePath.lastIndexOf('/');
        entries.push({
          path: full,
          relativePath,
          folder: slash < 0 ? '.' : relativePath.slice(0, slash),
        });
      }
    }
  };
  walk(folder);
  entries.sort((a, b) => {
    const an = a.relativePath.toLowerCase();
    const bn = b.relativePath.toLowerCase();
    return an.localeCompare(bn) || a.relativePath.localeCompare(b.relativePath);
  });
  if (entries.length === 0) {
    throw new CompatUsageError(`no .gb or .gbc files found in ${folder}`);
  }
  return entries;
}

export function listRomFiles(folder) {
  return listRomEntries(folder).map((entry) => entry.path);
}

function hex8(value) {
  return `0x${(value & 0xFF).toString(16).toUpperCase().padStart(2, '0')}`;
}

function mapperNameFromHeader(type) {
  switch (type) {
    case 0x00: case 0x08: case 0x09: return 'ROM-only';
    case 0x01: case 0x02: case 0x03: return 'MBC1';
    case 0x05: case 0x06: return 'MBC2';
    case 0x0F: case 0x10: case 0x11: case 0x12: case 0x13: return 'MBC3';
    case 0x19: case 0x1A: case 0x1B: case 0x1C: case 0x1D: case 0x1E: return 'MBC5';
    case 0x0B: case 0x0C: case 0x0D: return 'MMM01';
    case 0x20: return 'MBC6';
    case 0x22: return 'MBC7';
    case 0xFC: return 'Camera';
    case 0xFD: return 'TAMA5';
    case 0xFE: return 'HuC3';
    case 0xFF: return 'HuC1';
    default: return null;
  }
}

let corePromise = null;
function getCore() {
  if (!corePromise) corePromise = createGbCore();
  return corePromise;
}

/**
 * Run one ROM file. Never throws: read/load errors become a FAIL result, an
 * unsupported cartridge type becomes UNSUPPORTED.
 */
export async function runCompatFile(filePath, options = {}) {
  const frames = normalizedFrames(options.frames);
  const name = basename(filePath);
  const result = {
    file: name,
    mapper: '-',
    mapperId: null,
    result: 'FAIL',
    errors: [],
    framesRun: 0,
  };

  let bytes;
  try {
    bytes = readFileSync(filePath);
  } catch (error) {
    result.errors.push(`Cannot read ROM: ${error.message}`);
    return result;
  }
  if (bytes.length >= 0x148) {
    const headerType = bytes[0x147];
    const headerName = mapperNameFromHeader(headerType);
    result.mapper = headerName
      ? `${headerName} (${hex8(headerType)})`
      : `Unsupported (${hex8(headerType)})`;
  }

  const wasm = await getCore();
  const core = wasm._gb_create();
  if (!core) {
    result.errors.push('Cannot create Game Boy core');
    return result;
  }
  let buffer = 0;
  try {
    buffer = wasm._malloc(bytes.length);
    if (!buffer) {
      result.errors.push('Cannot allocate ROM buffer');
      return result;
    }
    wasm.HEAPU8.set(bytes, buffer);
    if (!wasm._gb_load_rom(core, buffer, bytes.length)) {
      const message = wasm.UTF8ToString(wasm._gb_last_error(core)) ||
        'ROM load failed';
      if (/^unsupported cartridge type/i.test(message)) {
        result.result = 'UNSUPPORTED';
      }
      result.errors.push(message);
      return result;
    }
    const refreshDebug = () => wasm._gb_debug_u32(core);
    const debug = () => new Uint32Array(wasm.HEAPU32.buffer, refreshDebug(), 12);
    const mapperId = debug()[5];
    result.mapperId = mapperId;
    const mapperName = MAPPER_BY_ID.get(mapperId);
    if (mapperName) result.mapper = mapperName;

    let resetLoop = true;
    for (let frame = 0; frame < frames; frame++) {
      const cycles = wasm._gb_run_frame_raw(core);
      wasm._gb_clear_audio(core);
      if (cycles <= 0) {
        result.errors.push(`frame ${frame + 1} made no progress`);
        break;
      }
      result.framesRun = frame + 1;
      const d = debug();
      const flags = d[3];
      const pc = (d[2] >>> 16) & 0xFFFF;
      if ((flags & 0x10) !== 0) {
        result.errors.push(`CPU locked (undefined opcode) at $${pc.toString(16).toUpperCase().padStart(4, '0')}`);
        break;
      }
      if (pc < RESET_WINDOW_LOW || pc >= RESET_WINDOW_HIGH) resetLoop = false;
      if (wasm._gb_instruction_count(core) === 0) {
        result.errors.push('CPU executed no instructions');
        break;
      }
    }
    if (result.errors.length === 0 && resetLoop && frames > 1) {
      result.errors.push('endless loop at reset vector ($0100 area)');
    }
    result.result = result.errors.length === 0 ? 'OK' : 'FAIL';
    return result;
  } finally {
    if (buffer) wasm._free(buffer);
    wasm._gb_destroy(core);
  }
}

export async function runCompatFolder(folder, options = {}) {
  const frames = normalizedFrames(options.frames);
  const entries = listRomEntries(folder);
  const results = [];
  for (const entry of entries) {
    const result = await runCompatFile(entry.path, { frames });
    result.file = entry.relativePath;
    result.folder = entry.folder;
    results.push(result);
    if (options.stopOnError === true && result.result !== 'OK') break;
  }
  return results;
}

export function summarizeCompat(results) {
  const summary = { total: results.length, ok: 0, fail: 0, unsupported: 0 };
  for (const result of results) {
    if (result.result === 'OK') summary.ok += 1;
    else if (result.result === 'UNSUPPORTED') summary.unsupported += 1;
    else summary.fail += 1;
  }
  return summary;
}

export function summarizeCompatByFolder(results) {
  const byFolder = new Map();
  for (const result of results) {
    const folder = typeof result.folder === 'string' && result.folder.length > 0
      ? result.folder
      : '.';
    let summary = byFolder.get(folder);
    if (!summary) {
      summary = { folder, total: 0, ok: 0, fail: 0, unsupported: 0 };
      byFolder.set(folder, summary);
    }
    summary.total += 1;
    if (result.result === 'OK') summary.ok += 1;
    else if (result.result === 'UNSUPPORTED') summary.unsupported += 1;
    else summary.fail += 1;
  }
  return [...byFolder.values()].sort((a, b) => a.folder.localeCompare(b.folder));
}

export function formatCompatFolderSummary(results) {
  return summarizeCompatByFolder(results)
    .map((summary) =>
      `${summary.folder}: ${summary.total} ROM(s): ${summary.ok} OK, ` +
      `${summary.fail} FAIL, ${summary.unsupported} UNSUPPORTED`)
    .join('\n');
}

export function formatCompatJson(results) {
  return JSON.stringify(
    results.map((result) => ({
      file: result.file ?? '-',
      folder: result.folder,
      mapper: result.mapper ?? '-',
      result: result.result ?? 'FAIL',
      errors: Array.isArray(result.errors) ? result.errors : [],
    })),
    null,
    2,
  );
}

export function formatCompatTable(results) {
  const headers = ['File', 'Mapper', 'Result', 'Errors'];
  const rows = results.map((result) => [
    result.file ?? '-',
    result.mapper ?? '-',
    result.result ?? 'FAIL',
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
  const summary = summarizeCompat(results);
  const lines = [line(headers), divider, ...rows.map(line)];
  lines.push(
    `${summary.total} ROM(s): ${summary.ok} OK, ${summary.fail} FAIL, ${summary.unsupported} UNSUPPORTED`,
  );
  const folders = summarizeCompatByFolder(results);
  if (folders.length > 0) {
    lines.push('', 'Per-folder summary:');
    for (const folder of folders) {
      lines.push(
        `  ${folder.folder}: ${folder.total} ROM(s): ${folder.ok} OK, ` +
        `${folder.fail} FAIL, ${folder.unsupported} UNSUPPORTED`,
      );
    }
  }
  return lines.join('\n');
}

function parseArgs(argv) {
  const options = {
    help: false,
    folder: null,
    frames: DEFAULT_BOOT_FRAMES,
    json: false,
    stopOnError: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--stop-on-error') {
      options.stopOnError = true;
    } else if (arg === '--frames') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) {
        throw new CompatUsageError('--frames needs a value');
      }
      options.frames = normalizedFrames(value);
    } else if (arg.startsWith('--frames=')) {
      options.frames = normalizedFrames(arg.slice('--frames='.length));
    } else if (arg.startsWith('-')) {
      throw new CompatUsageError(`unknown option: ${arg}`);
    } else if (options.folder === null) {
      options.folder = arg;
    } else {
      throw new CompatUsageError(`unexpected extra argument: ${arg}`);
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
    console.error(`compat: ${error.message}`);
    console.error('Use --help for usage.');
    return 2;
  }
  if (options.help) {
    console.log(HELP);
    return 0;
  }
  let files;
  try {
    files = listRomFiles(options.folder);
  } catch (error) {
    console.error(`compat: ${error.message}`);
    return 2;
  }
  if (!options.json) {
    console.log(
      `Compat boot: ${resolve(options.folder)} (${files.length} ROM(s) in folder and ` +
        `subfolders, ${options.frames} frame(s) each)`,
    );
  }
  let results;
  try {
    results = await runCompatFolder(options.folder, {
      frames: options.frames,
      stopOnError: options.stopOnError,
    });
  } catch (error) {
    console.error(`compat: ${error?.message || String(error)}`);
    return 2;
  }
  console.log(options.json ? formatCompatJson(results) : formatCompatTable(results));
  return results.every((result) => result.result === 'OK') ? 0 : 1;
}

const entry = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : null;
const isDirectRun = entry === import.meta.url || process.argv[1] === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const code = await main(process.argv.slice(2));
  process.exitCode = code;
}
