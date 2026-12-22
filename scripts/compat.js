#!/usr/bin/env node
/**
 * PolyCore compatibility runner.
 *
 * Loads every .nes file in a folder, boots it headless for a fixed number of
 * frames and reports a table with file, mapper, result and recorded errors.
 * This is a smoke test: it catches crashes, unsupported mappers, corrupt or
 * truncated headers, a CPU stuck in the reset-vector loop, halted CPUs and
 * IRQ lines that never stop asserting. It does not check gameplay or pixels.
 *
 * Usage:
 *   npm run compat -- <folder> [--frames N] [--jobs N]
 *   node scripts/compat.js <folder> [--frames N] [--jobs N]
 *
 * Exit codes:
 *   0  every ROM booted OK
 *   1  at least one ROM failed or used an unsupported mapper
 *   2  usage error, missing folder or folder without .nes files
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { availableParallelism, cpus } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { Nes, NesCartridge, parseInes } from '../systems/nes/index.js';

export const DEFAULT_BOOT_FRAMES = 300;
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
  npm run compat -- <folder> [--frames N] [--jobs N]
  node scripts/compat.js <folder> [--frames N] [--jobs N]

Boots every .nes file in <folder> headless for N frames (default ${DEFAULT_BOOT_FRAMES})
and prints a table with file, mapper, result and recorded errors.
Files are processed in sorted filename order.

Options:
  --frames N   Number of frames to boot each ROM (default ${DEFAULT_BOOT_FRAMES})
  --jobs N     Number of parallel workers (default up to 4)
  --help       Show this help

Results:
  OK           ROM loaded and booted without detected problems
  FAIL         Crash, corrupt/truncated file, reset loop, halted CPU or stuck IRQ
  UNSUPPORTED  Valid header but mapper is not implemented

Exit codes:
  0  all ROMs OK
  1  at least one ROM FAIL or UNSUPPORTED
  2  usage error, missing folder or folder without .nes files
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

export function listRomFiles(folder) {
  if (!folder) throw new CompatUsageError('missing ROM folder (use --help for usage)');
  const dir = resolve(folder);
  let info;
  try {
    info = statSync(dir);
  } catch {
    throw new CompatUsageError(`ROM folder does not exist: ${dir}`);
  }
  if (!info.isDirectory()) throw new CompatUsageError(`not a directory: ${dir}`);
  const files = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.nes$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b))
    .map((name) => join(dir, name));
  if (files.length === 0) throw new CompatUsageError(`no .nes files found in: ${dir}`);
  return files;
}

/**
 * Run the compatibility checks for one ROM file. Never throws: load, parse,
 * mapper and boot errors are recorded in the returned result object.
 */
export function runCompatFile(filePath, options = {}) {
  const frames = normalizedFrames(options.frames);
  const file = basename(filePath);
  const result = {
    file,
    path: filePath,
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
    sys = new Nes(cartridge, { headless: true });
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
  return result;
}

function failedWorkerResult(filePath, message) {
  return {
    file: basename(filePath),
    path: filePath,
    mapper: '-',
    mapperId: null,
    submapper: null,
    mapperName: null,
    format: null,
    result: 'FAIL',
    errors: [message],
    framesRun: 0,
    resetVector: null,
  };
}

function runFileInWorker(filePath, frames) {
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
        workerData: { __compatWorker: true, filePath, frames },
        // Start with clean worker flags: inherited eval/stdin/test flags can be
        // rejected by Worker or break loading the script file URL.
        execArgv: [],
      });
    } catch (error) {
      finish(failedWorkerResult(filePath, `Cannot start compatibility worker: ${error?.message || error}`));
      return;
    }
    worker.once('message', (result) => {
      finish(result);
      worker.terminate().catch(() => {});
    });
    worker.once('error', (error) => {
      finish(failedWorkerResult(filePath, `Compatibility worker crashed: ${error?.message || error}`));
    });
    worker.once('exit', (code) => {
      if (!settled) {
        finish(failedWorkerResult(filePath, `Compatibility worker exited without a result (exit code ${code})`));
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
  const concurrency = Math.min(normalizedConcurrency(options.concurrency ?? options.jobs), 16);
  const files = listRomFiles(folder);
  if (files.length === 0) return [];
  if (concurrency <= 1 || files.length === 1) {
    return files.map((file) => runCompatFile(file, { frames }));
  }

  const results = new Array(files.length);
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, files.length);
  const workerLoop = async () => {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= files.length) return;
      results[index] = await runFileInWorker(files[index], frames);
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
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--frames' || arg === '--jobs' || arg === '--concurrency') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) {
        throw new CompatUsageError(`${arg} needs a value`);
      }
      if (arg === '--frames') options.frames = normalizedFrames(value);
      else options.concurrency = normalizedConcurrency(value);
    } else if (arg.startsWith('--frames=')) {
      options.frames = normalizedFrames(arg.slice('--frames='.length));
    } else if (arg.startsWith('--jobs=') || arg.startsWith('--concurrency=')) {
      options.concurrency = normalizedConcurrency(arg.slice(arg.indexOf('=') + 1));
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

  let files;
  try {
    files = listRomFiles(options.folder);
  } catch (error) {
    console.error(`compat: ${error.message}`);
    return 2;
  }

  console.log(
    `Compat boot: ${resolve(options.folder)} (${files.length} ROM(s), ${options.frames} frame(s) each, ` +
      `jobs=${Math.min(options.concurrency, files.length)})`,
  );
  let results;
  try {
    results = await runCompatFolder(options.folder, {
      frames: options.frames,
      concurrency: options.concurrency,
    });
  } catch (error) {
    console.error(`compat: ${error?.message || String(error)}`);
    return 2;
  }
  console.log(formatCompatTable(results));
  return results.every((result) => result.result === 'OK') ? 0 : 1;
}

const isWorker = !isMainThread && workerData?.__compatWorker;
if (isWorker) {
  const result = runCompatFile(workerData.filePath, { frames: workerData.frames });
  parentPort.postMessage(result);
} else {
  const entry = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : null;
  const isDirectRun = entry === import.meta.url || process.argv[1] === fileURLToPath(import.meta.url);
  if (isDirectRun) {
    const code = await main(process.argv.slice(2));
    process.exitCode = code;
  }
}
