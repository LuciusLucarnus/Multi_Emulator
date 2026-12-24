#!/usr/bin/env node
/**
 * PolyCore compatibility runner.
 *
 * Loads every supported ROM file (.nes, .unf, .unif, .bin, .sms, .gg) in a
 * folder and its
 * subfolders, boots it headless for a fixed number of frames and reports a
 * table with file, mapper, result and recorded errors, plus a short summary
 * per folder.
 * This is a smoke test: it catches crashes, unsupported mappers, corrupt or
 * truncated headers, a CPU stuck in the reset-vector loop, halted CPUs and
 * IRQ lines that never stop asserting. It does not check gameplay or pixels.
 *
 * Usage:
 *   npm run compat -- <folder> [--frames N] [--jobs N] [--png <target>] [--json] [--stop-on-error]
 *   node scripts/compat.js <folder> [--frames N] [--jobs N] [--png <target>] [--json] [--stop-on-error]
 *
 * Exit codes:
 *   0  every ROM booted OK
 *   1  at least one ROM failed or used an unsupported mapper
 *   2  usage error, missing folder or folder without supported ROM files
 */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { availableParallelism, cpus } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { Nes, NesCartridge, parseInes } from '../systems/nes/index.js';
import { createSmsSystem } from '../systems/sms/index.js';
import { encodePngRgba } from './png.js';

export const DEFAULT_BOOT_FRAMES = 300;
/** File extensions accepted as NES ROM images (case-insensitive). */
export const ROM_EXTENSIONS = Object.freeze(['.nes', '.unf', '.unif', '.bin', '.sms', '.gg']);
export const IRQ_STUCK_FRAMES = 2;
export const RESET_LOOP_WINDOW = 16;

export class CompatUsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CompatUsageError';
    this.code = 'COMPAT_USAGE';
  }
}

const HELP = `PolyCore compatibility runner

Usage:
  npm run compat -- <folder> [--frames N] [--jobs N] [--png <target>] [--json] [--stop-on-error]
  node scripts/compat.js <folder> [--frames N] [--jobs N] [--png <target>] [--json] [--stop-on-error]

Boots every supported ROM file (.nes, .unf, .unif, .bin, .sms, .gg) in <folder>
and its subfolders
headless for N frames (default ${DEFAULT_BOOT_FRAMES}) and prints a table with file,
mapper, result and recorded errors, plus a short summary per folder.
Files are processed in sorted relative-path order (hidden files/folders skipped).

Options:
  --frames N          Number of frames to boot each ROM (default ${DEFAULT_BOOT_FRAMES})
  --jobs N            Number of parallel workers (default up to 4)
  --png <target>      Write the PNG of frame N (the final boot frame). With one ROM,
                      <target> is the file path (or an existing/trailing-slash
                      directory); with multiple ROMs, <target> is an output
                      directory and each ROM becomes <relative-path>.png.
  --json              Print the results table as JSON on stdout:
                      [{ "file", "mapper", "result", "errors" }, ...]
  --stop-on-error     Stop at the first FAIL/UNSUPPORTED ROM (sequential)
  --help              Show this help

Results:
  OK           ROM loaded and booted without detected problems
  FAIL         Crash, corrupt/truncated file, reset loop, halted CPU or stuck IRQ
  UNSUPPORTED  Valid header but mapper/format is not implemented

Exit codes:
  0  all ROMs OK
  1  at least one ROM FAIL or UNSUPPORTED
  2  usage error, missing folder or folder without supported ROM files
`;

function defaultConcurrency() {
  const count = typeof availableParallelism === 'function' ? availableParallelism() : cpus().length;
  return Math.max(1, Math.min(4, count || 1));
}

function normalizedFrames(value) {
  if (value === undefined || value === null) return DEFAULT_BOOT_FRAMES;
  const frames = Number(value);
  if (!Number.isInteger(frames) || frames < 1) {
    throw new CompatUsageError(`--frames must be a positive integer (got ${value})`);
  }
  return frames;
}

function normalizedConcurrency(value) {
  if (value === undefined || value === null) return defaultConcurrency();
  const jobs = Number(value);
  if (!Number.isInteger(jobs) || jobs < 1) {
    throw new CompatUsageError(`--jobs must be a positive integer (got ${value})`);
  }
  return jobs;
}

function normalizedPngTarget(value) {
  if (value === undefined || value === null) return null;
  const target = String(value);
  if (target.length === 0) throw new CompatUsageError('--png needs a non-empty target path');
  return target;
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function pathExists(path) {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

function romExtension(name) {
  const lower = String(name).toLowerCase();
  return ROM_EXTENSIONS.find((extension) => lower.endsWith(extension)) ?? null;
}

function pngRelativeName(entry) {
  const relative = typeof entry === 'string'
    ? basename(entry)
    : entry.relativePath ?? basename(entry.path ?? '');
  return `${String(relative).replace(/\.[^./\\]+$/, '')}.png`;
}

/**
 * Map a --png target to one output file per ROM. A single ROM may use an exact
 * file path; multiple ROMs (or an existing directory / trailing separator) use
 * <target>/<relative-path>.png, preserving subfolders for nested ROMs.
 * `files` accepts file paths or listRomEntries() objects.
 */
export function resolvePngPaths(files, target) {
  const raw = normalizedPngTarget(target);
  if (raw === null) return null;
  const resolvedTarget = resolve(raw);
  const trailingSeparator = /[\\/]$/.test(raw);
  const targetIsDirectory = trailingSeparator || isDirectory(resolvedTarget);
  if (files.length === 1 && !targetIsDirectory) {
    return [resolvedTarget];
  }
  if (pathExists(resolvedTarget) && !isDirectory(resolvedTarget)) {
    throw new CompatUsageError(`--png target for multiple ROMs must be a directory: ${resolvedTarget}`);
  }
  try {
    mkdirSync(resolvedTarget, { recursive: true });
  } catch (error) {
    throw new CompatUsageError(`Cannot create PNG directory ${resolvedTarget}: ${error.message}`);
  }
  return files.map((file) =>
    join(resolvedTarget, ...pngRelativeName(file).split('/').flatMap((part) => part.split(sep))),
  );
}

function hex16(value) {
  return `$${value.toString(16).toUpperCase().padStart(4, '0')}`;
}

function mapperLabel(parsed) {
  if (!parsed) return '-';
  if (parsed.format === 'NES 2.0') return `${parsed.mapper}.${parsed.submapper}`;
  return String(parsed.mapper);
}

/**
 * Read mapper/submapper fields from a valid 16-byte header even when the ROM
 * payload is truncated. Returns null when the header is not an iNES header.
 */
function peekHeaderInfo(bytes) {
  if (!bytes || bytes.length < 16) return null;
  if (bytes[0] !== 0x4e || bytes[1] !== 0x45 || bytes[2] !== 0x53 || bytes[3] !== 0x1a) return null;
  const flags6 = bytes[6];
  const flags7 = bytes[7];
  const nes2 = (flags7 & 0x0c) === 0x08;
  let mapper = (flags6 >> 4) | (flags7 & 0xf0);
  let submapper = 0;
  if (nes2) {
    mapper |= (bytes[8] & 0x0f) << 8;
    submapper = (bytes[8] >> 4) & 0x0f;
  }
  return {
    mapper,
    submapper,
    format: nes2 ? 'NES 2.0' : 'iNES',
  };
}

/**
 * Recursively list supported ROM files. Returns entries with the absolute
 * `path`, the `relativePath` from the given folder and the containing
 * `folder` (`.`, `sub` or `sub/nested`). Hidden files/folders and other
 * extensions are ignored; sorting is by relative path (case-insensitive).
 */
export function listRomEntries(folder, options = {}) {
  if (!folder) throw new CompatUsageError('missing ROM folder (use --help for usage)');
  const dir = resolve(folder);
  let info;
  try {
    info = statSync(dir);
  } catch {
    throw new CompatUsageError(`ROM folder does not exist: ${dir}`);
  }
  if (!info.isDirectory()) throw new CompatUsageError(`not a directory: ${dir}`);
  const extensions = Array.isArray(options.extensions) && options.extensions.length > 0
    ? options.extensions.map((extension) => String(extension).toLowerCase())
    : ROM_EXTENSIONS;
  const matchesExtension = (name) => {
    const lower = String(name).toLowerCase();
    return extensions.some((extension) => lower.endsWith(extension));
  };
  const entries = [];
  const walk = (current, relativeFolder) => {
    let children;
    try {
      children = readdirSync(current, { withFileTypes: true });
    } catch (error) {
      throw new CompatUsageError(`Cannot read ROM folder ${current}: ${error.message}`);
    }
    for (const child of children) {
      if (child.name.startsWith('.')) continue;
      if (child.isDirectory()) {
        walk(join(current, child.name), relativeFolder ? `${relativeFolder}/${child.name}` : child.name);
      } else if (child.isFile() && matchesExtension(child.name)) {
        entries.push({
          path: join(current, child.name),
          relativePath: relativeFolder ? `${relativeFolder}/${child.name}` : child.name,
          folder: relativeFolder || '.',
        });
      }
    }
  };
  walk(dir, '');
  entries.sort(
    (a, b) =>
      a.relativePath.toLowerCase().localeCompare(b.relativePath.toLowerCase()) ||
      a.relativePath.localeCompare(b.relativePath),
  );
  if (entries.length === 0) {
    throw new CompatUsageError(
      `no ROM files found in: ${dir} (supported extensions: ${extensions.join(', ')})`,
    );
  }
  return entries;
}

/** All supported ROM files in a folder tree (absolute paths). */
export function listRomFiles(folder, options = {}) {
  return listRomEntries(folder, options).map((entry) => entry.path);
}

function folderForRelativePath(file) {
  const normalized = String(file).replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  return slash <= 0 ? '.' : normalized.slice(0, slash);
}

/**
 * Run the compatibility checks for one ROM file. Never throws: load, parse,
 * mapper and boot errors are recorded in the returned result object.
 * The returned result records its wall-clock run time in `elapsedMs`.
 */
export function runCompatFile(filePath, options = {}) {
  const startedAt = performance.now();
  const result = runCompatFileInner(filePath, options);
  result.elapsedMs = Math.max(0, performance.now() - startedAt);
  return result;
}

function runCompatFileInner(filePath, options = {}) {
  const frames = normalizedFrames(options.frames);
  const pngPath = options.pngPath ? resolve(options.pngPath) : null;
  const file = options.relativePath ?? basename(filePath);
  const folder = options.folder ?? folderForRelativePath(file);
  const result = {
    file,
    path: filePath,
    folder,
    mapper: '-',
    mapperId: null,
    submapper: null,
    mapperName: null,
    format: null,
    result: 'FAIL',
    errors: [],
    framesRun: 0,
    resetVector: null,
  };
  const errors = result.errors;

  let bytes;
  try {
    bytes = new Uint8Array(readFileSync(filePath));
  } catch (error) {
    errors.push(`Cannot read ROM: ${error.message}`);
    return result;
  }

  const extension = romExtension(filePath) ?? romExtension(file);
  if (extension === '.sms' || extension === '.gg') {
    return runSmsCompat(result, bytes, extension, options);
  }

  if (bytes.length >= 4 && bytes[0] === 0x55 && bytes[1] === 0x4e && bytes[2] === 0x49 && bytes[3] === 0x46) {
    result.result = 'UNSUPPORTED';
    errors.push('UNIF ROM format is not supported (convert to iNES/NES 2.0)');
    return result;
  }

  let parsed;
  try {
    parsed = parseInes(bytes);
  } catch (error) {
    errors.push(error.message || String(error));
    const header = peekHeaderInfo(bytes);
    if (header) {
      result.mapperId = header.mapper;
      result.submapper = header.submapper;
      result.format = header.format;
      result.mapper = mapperLabel(header);
    }
    return result;
  }
  result.mapperId = parsed.mapper;
  result.submapper = parsed.submapper;
  result.format = parsed.format;
  result.mapper = mapperLabel(parsed);

  let sys;
  try {
    const cartridge = new NesCartridge(parsed);
    // PNG runs keep the headless audio/runner path but enable pixel output so
    // the final frame is a real rendered image.
    sys = new Nes(cartridge, { headless: true, renderPixels: Boolean(pngPath) });
  } catch (error) {
    const message = error?.message || String(error);
    if (/not supported|unsupported mapper/i.test(message)) {
      result.result = 'UNSUPPORTED';
      errors.push(message);
    } else {
      errors.push(`Mapper/system init failed: ${message}`);
    }
    return result;
  }
  result.mapperName = sys.mapper?.name ?? null;
  if (result.mapperName) result.mapper = `${result.mapper} (${result.mapperName})`;

  let resetVector = null;
  try {
    resetVector = sys.bus.read8(0xfffc) | (sys.bus.read8(0xfffd) << 8);
    result.resetVector = resetVector;
  } catch (error) {
    errors.push(`Cannot read reset vector: ${error?.message || String(error)}`);
    return result;
  }

  const resetInPrg = resetVector >= 0x8000;
  if (!resetInPrg) {
    errors.push(`reset vector ${hex16(resetVector)} is outside PRG ROM ($8000-$FFFF)`);
  }
  const resetLo = Math.max(0x8000, resetVector - RESET_LOOP_WINDOW);
  const resetHi = Math.min(0xffff, resetVector + RESET_LOOP_WINDOW);
  let leftResetWindow = false;
  let crashed = false;

  // Instrument the CPU instruction boundary to count actual IRQ handler entries
  // and see whether the IRQ source goes low again inside a frame. A masked,
  // permanently pending APU frame IRQ (CPU I flag set, no handler runs) is not
  // an IRQ loop; a handler that never acknowledges the line is.
  let irqEntries = 0;
  let irqSeenInFrame = false;
  let irqClearedInFrame = false;
  const originalCpuStep = sys.cpu.step;
  sys.cpu.step = function instrumentedStep() {
    if (this.irqLine) {
      irqSeenInFrame = true;
      if ((this.p & 0x04) === 0) irqEntries += 1;
    } else if (irqSeenInFrame) {
      irqClearedInFrame = true;
    }
    return originalCpuStep.call(this);
  };

  let stuckIrqFrames = 0;
  let maxStuckIrqFrames = 0;
  let stuckIrqEntries = 0;
  let maxStuckIrqEntries = 0;
  let unmaskedStuckIrq = false;
  let irqAtEnd = false;

  for (let frame = 0; frame < frames; frame++) {
    let pcBefore = 0;
    irqSeenInFrame = false;
    irqClearedInFrame = false;
    const entriesBeforeFrame = irqEntries;
    try {
      pcBefore = sys.cpu.pc & 0xffff;
      const ppuFrameBefore = sys.ppu.frame;
      const cpuInstructionsBefore = sys.cpu.instructions;
      sys.runFrame();
      result.framesRun = frame + 1;
      if (sys.cpu.halted) {
        errors.push(
          `CPU halted (JAM${sys.cpu.haltReason ? `: ${sys.cpu.haltReason}` : ''}) at ${hex16(sys.cpu.pc & 0xffff)} in frame ${frame + 1}`,
        );
        crashed = true;
        break;
      }
      if (sys.ppu.frame === ppuFrameBefore) {
        errors.push(
          `frame ${frame + 1} did not complete (PC ${hex16(sys.cpu.pc & 0xffff)}, ` +
            `${sys.cpu.instructions - cpuInstructionsBefore} CPU instructions)`,
        );
        crashed = true;
        break;
      }
      const pc = sys.cpu.pc & 0xffff;
      if (pc < resetLo || pc > resetHi) leftResetWindow = true;
    } catch (error) {
      errors.push(
        `Boot crash in frame ${frame + 1} at PC ${hex16(pcBefore)}: ${error?.message || String(error)}`,
      );
      crashed = true;
      break;
    }

    irqAtEnd = Boolean(sys.mapper?.irqLine || sys.apu?.irqLine);
    const irqStuckThisFrame = !irqClearedInFrame && (irqSeenInFrame || irqAtEnd);
    if (irqStuckThisFrame) {
      stuckIrqFrames += 1;
      stuckIrqEntries += irqEntries - entriesBeforeFrame;
      if (stuckIrqFrames > maxStuckIrqFrames) maxStuckIrqFrames = stuckIrqFrames;
      if (stuckIrqEntries > maxStuckIrqEntries) maxStuckIrqEntries = stuckIrqEntries;
      if (irqAtEnd && (sys.cpu.p & 0x04) === 0) unmaskedStuckIrq = true;
    } else {
      stuckIrqFrames = 0;
      stuckIrqEntries = 0;
    }
  }

  if (!crashed && resetInPrg && result.framesRun >= frames && !leftResetWindow) {
    errors.push(
      `endless loop at reset vector ${hex16(resetVector)} ` +
        `(PC stayed at ${hex16(sys.cpu.pc & 0xffff)} within ±${RESET_LOOP_WINDOW} bytes for ${frames} frame(s))`,
    );
  }
  if (
    maxStuckIrqFrames >= IRQ_STUCK_FRAMES &&
    (maxStuckIrqEntries >= 1 || unmaskedStuckIrq)
  ) {
    errors.push(
      `IRQ line stuck asserted for ${maxStuckIrqFrames} consecutive frame(s) ` +
        `with ${maxStuckIrqEntries} IRQ handler entr${maxStuckIrqEntries === 1 ? 'y' : 'ies'} ` +
        `(cartridge=${Boolean(sys.mapper?.irqLine)}, APU=${Boolean(sys.apu?.irqLine)})`,
    );
  }

  result.result = errors.length === 0 ? 'OK' : 'FAIL';

  if (result.result === 'OK' && pngPath) {
    try {
      const png = encodePngRgba(sys.width, sys.height, sys.ppu.framebuffer);
      mkdirSync(dirname(pngPath), { recursive: true });
      writeFileSync(pngPath, png);
      result.screenshot = pngPath;
    } catch (error) {
      errors.push(`Cannot write PNG ${pngPath}: ${error?.message || String(error)}`);
      result.result = 'FAIL';
    }
  }

  return result;
}

function runSmsCompat(result, bytes, extension, options = {}) {
  const frames = normalizedFrames(options.frames);
  const pngPath = options.pngPath ? resolve(options.pngPath) : null;
  const errors = result.errors;
  const model = extension === '.gg' ? 'gg' : 'sms';
  let sys;
  try {
    sys = createSmsSystem(bytes, { model });
  } catch (error) {
    errors.push(`SMS/GG init failed: ${error?.message || String(error)}`);
    return result;
  }
  const cartridge = sys.cartridge;
  const mapperName = cartridge?.mapper === 'codemasters' ? 'Codemasters' : 'Sega';
  result.mapperId = cartridge?.mapper === 'codemasters' ? 1 : 0;
  result.mapperName = model === 'gg' ? 'Game Gear' : 'Master System';
  result.format = result.mapperName;
  result.mapper = `${mapperName} (${result.mapperName})`;
  try {
    result.resetVector = sys.read8(0) | (sys.read8(1) << 8);
  } catch {
    result.resetVector = null;
  }

  let crashed = false;
  for (let frame = 0; frame < frames; frame++) {
    const pcBefore = sys.cpu.pc & 0xffff;
    const frameBefore = sys.vdp.frame;
    try {
      sys.runFrame();
      result.framesRun = frame + 1;
      if (sys.vdp.frame <= frameBefore) {
        errors.push(
          `frame ${frame + 1} did not complete (PC ${hex16(sys.cpu.pc & 0xffff)}, ` +
            `${sys.vdp.frame - frameBefore} VDP frame(s))`,
        );
        crashed = true;
        break;
      }
    } catch (error) {
      errors.push(
        `Boot crash in frame ${frame + 1} at PC ${hex16(pcBefore)}: ${error?.message || String(error)}`,
      );
      crashed = true;
      break;
    }
  }

  result.result = !crashed && errors.length === 0 ? 'OK' : 'FAIL';
  if (result.result === 'OK' && pngPath) {
    try {
      const png = encodePngRgba(sys.width, sys.height, sys.framebuffer);
      mkdirSync(dirname(pngPath), { recursive: true });
      writeFileSync(pngPath, png);
      result.screenshot = pngPath;
    } catch (error) {
      errors.push(`Cannot write PNG ${pngPath}: ${error?.message || String(error)}`);
      result.result = 'FAIL';
    }
  }
  return result;
}

function failedWorkerResult(filePath, message, relativePath, folder) {
  const file = relativePath ?? basename(filePath);
  return {
    file,
    path: filePath,
    folder: folder ?? folderForRelativePath(file),
    mapper: '-',
    mapperId: null,
    submapper: null,
    mapperName: null,
    format: null,
    result: 'FAIL',
    errors: [message],
    framesRun: 0,
    resetVector: null,
    elapsedMs: 0,
  };
}

function runFileInWorker(filePath, frames, pngPath, relativePath, folder) {
  return new Promise((resolvePromise) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolvePromise(result);
    };
    let worker;
    try {
      worker = new Worker(new URL(import.meta.url), {
        workerData: { __compatWorker: true, filePath, frames, pngPath, relativePath, folder },
        // Start with clean worker flags: inherited eval/stdin/test flags can be
        // rejected by Worker or break loading the script file URL.
        execArgv: [],
      });
    } catch (error) {
      finish(
        failedWorkerResult(filePath, `Cannot start compatibility worker: ${error?.message || error}`, relativePath, folder),
      );
      return;
    }
    worker.once('message', (result) => {
      finish(result);
      worker.terminate().catch(() => {});
    });
    worker.once('error', (error) => {
      finish(
        failedWorkerResult(filePath, `Compatibility worker crashed: ${error?.message || error}`, relativePath, folder),
      );
    });
    worker.once('exit', (code) => {
      if (!settled) {
        finish(
          failedWorkerResult(
            filePath,
            `Compatibility worker exited without a result (exit code ${code})`,
            relativePath,
            folder,
          ),
        );
      }
    });
  });
}

/**
 * Run the compatibility checks for all .nes files in a folder. Results keep
 * the sorted filename order. With concurrency > 1 each file runs in a worker
 * thread so slow emulation does not serialize the whole folder.
 */
export async function runCompatFolder(folder, options = {}) {
  const frames = normalizedFrames(options.frames);
  const stopOnError = options.stopOnError === true;
  const requestedConcurrency = normalizedConcurrency(options.concurrency ?? options.jobs);
  const concurrency = Math.min(stopOnError ? 1 : requestedConcurrency, 16);
  const entries = listRomEntries(folder, { extensions: options.extensions });
  if (entries.length === 0) return [];
  const pngTarget = options.png ?? options.pngPath ?? null;
  const pngPaths = pngTarget !== null ? resolvePngPaths(entries, pngTarget) : null;
  const fileOptions = (index) => ({
    frames,
    relativePath: entries[index].relativePath,
    folder: entries[index].folder,
    ...(pngPaths ? { pngPath: pngPaths[index] } : {}),
  });

  if (stopOnError) {
    const results = [];
    for (let index = 0; index < entries.length; index++) {
      const result = runCompatFile(entries[index].path, fileOptions(index));
      results.push(result);
      if (result.result !== 'OK') break;
    }
    return results;
  }

  if (concurrency <= 1 || entries.length === 1) {
    return entries.map((entry, index) => runCompatFile(entry.path, fileOptions(index)));
  }

  const results = new Array(entries.length);
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, entries.length);
  const workerLoop = async () => {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= entries.length) return;
      results[index] = await runFileInWorker(
        entries[index].path,
        frames,
        pngPaths ? pngPaths[index] : null,
        entries[index].relativePath,
        entries[index].folder,
      );
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => workerLoop()));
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

/**
 * Per-folder totals (folder '.', 'sub' or 'sub/nested'). When results carry
 * `elapsedMs`, each summary also records the summed run time and the slowest
 * and fastest ROM of that folder.
 */
export function summarizeCompatByFolder(results) {
  const folders = new Map();
  for (const result of results) {
    const folder = result.folder ?? folderForRelativePath(result.file ?? '');
    let summary = folders.get(folder);
    if (!summary) {
      summary = { folder, total: 0, ok: 0, fail: 0, unsupported: 0 };
      folders.set(folder, summary);
    }
    summary.total += 1;
    if (result.result === 'OK') summary.ok += 1;
    else if (result.result === 'UNSUPPORTED') summary.unsupported += 1;
    else summary.fail += 1;
    const elapsed = Number(result.elapsedMs);
    if (Number.isFinite(elapsed) && elapsed >= 0) {
      const file = result.file ?? '-';
      if (!Number.isFinite(summary.totalMs)) {
        summary.totalMs = elapsed;
        summary.slowest = { file, ms: elapsed };
        summary.fastest = { file, ms: elapsed };
      } else {
        summary.totalMs += elapsed;
        if (elapsed > summary.slowest.ms) summary.slowest = { file, ms: elapsed };
        if (elapsed < summary.fastest.ms) summary.fastest = { file, ms: elapsed };
      }
    }
  }
  return [...folders.values()].sort(
    (a, b) => a.folder.toLowerCase().localeCompare(b.folder.toLowerCase()) || a.folder.localeCompare(b.folder),
  );
}

/** Text block printed at the end of a compat run (empty for no results). */
export function formatCompatFolderSummary(results) {
  const summaries = summarizeCompatByFolder(results);
  if (summaries.length === 0) return '';
  const width = Math.max(6, ...summaries.map((summary) => summary.folder.length));
  const lines = ['Folder summary:'];
  for (const summary of summaries) {
    let line = `  ${summary.folder.padEnd(width)}  ${summary.total} ROM(s): ${summary.ok} OK, ${summary.fail} FAIL, ${summary.unsupported} UNSUPPORTED`;
    if (Number.isFinite(summary.totalMs)) {
      line +=
        `; ${(summary.totalMs / 1000).toFixed(1)} s total` +
        `; slowest ${summary.slowest.file} (${summary.slowest.ms.toFixed(1)} ms)` +
        `; fastest ${summary.fastest.file} (${summary.fastest.ms.toFixed(1)} ms)`;
    }
    lines.push(line);
  }
  return lines.join('\n');
}

export function formatCompatJson(results) {
  return JSON.stringify(
    results.map((result) => ({
      file: result.file ?? '-',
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
  return lines.join('\n');
}

function parseArgs(argv) {
  const options = {
    help: false,
    folder: null,
    frames: DEFAULT_BOOT_FRAMES,
    concurrency: defaultConcurrency(),
    png: null,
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
    } else if (arg === '--frames' || arg === '--jobs' || arg === '--concurrency' || arg === '--png') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) {
        throw new CompatUsageError(`${arg} needs a value`);
      }
      if (arg === '--frames') options.frames = normalizedFrames(value);
      else if (arg === '--png') options.png = normalizedPngTarget(value);
      else options.concurrency = normalizedConcurrency(value);
    } else if (arg.startsWith('--frames=')) {
      options.frames = normalizedFrames(arg.slice('--frames='.length));
    } else if (arg.startsWith('--jobs=') || arg.startsWith('--concurrency=')) {
      options.concurrency = normalizedConcurrency(arg.slice(arg.indexOf('=') + 1));
    } else if (arg.startsWith('--png=')) {
      options.png = normalizedPngTarget(arg.slice('--png='.length));
    } else if (arg.startsWith('-')) {
      throw new CompatUsageError(`unknown option: ${arg}`);
    } else if (options.folder === null) {
      options.folder = arg;
    } else {
      throw new CompatUsageError(`unexpected extra argument: ${arg}`);
    }
  }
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
  if (!options.folder) {
    console.error('compat: missing ROM folder');
    console.error('Use --help for usage.');
    return 2;
  }

  let entries;
  try {
    entries = listRomEntries(options.folder);
    if (options.png !== null) resolvePngPaths(entries, options.png);
  } catch (error) {
    console.error(`compat: ${error.message}`);
    return 2;
  }

  const jobs = options.stopOnError ? 1 : Math.min(options.concurrency, entries.length);
  if (!options.json) {
    console.log(
      `Compat boot: ${resolve(options.folder)} (${entries.length} ROM(s), ${options.frames} frame(s) each, ` +
        `jobs=${jobs})`,
    );
  }
  let results;
  try {
    results = await runCompatFolder(options.folder, {
      frames: options.frames,
      concurrency: options.concurrency,
      stopOnError: options.stopOnError,
      ...(options.png !== null ? { png: options.png } : {}),
    });
  } catch (error) {
    console.error(`compat: ${error?.message || String(error)}`);
    return 2;
  }
  if (options.json) {
    console.log(formatCompatJson(results));
  } else {
    console.log(formatCompatTable(results));
    for (const result of results) {
      if (result.screenshot) console.log(`PNG: ${result.screenshot}`);
    }
    const folderSummary = formatCompatFolderSummary(results);
    if (folderSummary) console.log(folderSummary);
  }
  return results.every((result) => result.result === 'OK') ? 0 : 1;
}

const isWorker = !isMainThread && workerData?.__compatWorker;
if (isWorker) {
  const result = runCompatFile(workerData.filePath, {
    frames: workerData.frames,
    pngPath: workerData.pngPath ?? undefined,
    relativePath: workerData.relativePath ?? undefined,
    folder: workerData.folder ?? undefined,
  });
  parentPort.postMessage(result);
} else {
  const entry = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : null;
  const isDirectRun = entry === import.meta.url || process.argv[1] === fileURLToPath(import.meta.url);
  if (isDirectRun) {
    const code = await main(process.argv.slice(2));
    process.exitCode = code;
  }
}
