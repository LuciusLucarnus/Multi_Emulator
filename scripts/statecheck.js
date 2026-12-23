#!/usr/bin/env node
/**
 * PolyCore NES save-state check.
 *
 * Boots every .nes test ROM in a folder (recursively), runs a fixed number of
 * frames, writes a save state, loads it into a fresh system with the same
 * ROM, compares the restored state, and then verifies that both systems stay
 * in lockstep for one more frame. Additionally every ROM runs a rewind plus
 * input-movie check: a short input recording is made while a rewind buffer
 * captures each frame, the system rewinds to the start, replays the recorded
 * inputs and must reproduce the original end state byte for byte. Prints a
 * short per-ROM report and a summary.
 *
 * Usage:
 *   node scripts/statecheck.js [folder] [--frames N] [--json] [--help]
 *
 * Exit codes:
 *   0  every ROM passed
 *   1  at least one ROM failed
 *   2  usage error, missing folder or no .nes files
 */
import { readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Nes, NesCartridge, hashNesState, parseInes } from '../systems/nes/index.js';
import { listRomEntries } from './compat.js';

export const DEFAULT_STATE_FRAMES = 60;
export const DEFAULT_REWIND_MOVIE_FRAMES = 4;
const DEFAULT_FOLDER = resolve('tests/roms');

const HELP = `PolyCore NES save-state check

Usage:
  node scripts/statecheck.js [folder] [--frames N] [--json] [--help]

Boots every .nes ROM in <folder> (default ${DEFAULT_FOLDER}) and its
subfolders for N frames (default ${DEFAULT_STATE_FRAMES}), writes a save state,
loads it into a fresh system with the same ROM and compares the restored
state. Then it runs one more frame on both systems and compares again.
Each ROM also records a short input movie (up to ${DEFAULT_REWIND_MOVIE_FRAMES} frames), rewinds to the
starting state and replays the movie; the final state must match byte for byte.

Options:
  --frames N   Frames to run before saving a state (default ${DEFAULT_STATE_FRAMES})
  --json       Print the per-ROM results as JSON
  --help       Show this help

Exit codes:
  0  every ROM passed
  1  at least one ROM failed
  2  usage error, missing folder or no .nes files
`;

export class StateCheckUsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StateCheckUsageError';
    this.code = 'STATECHECK_USAGE';
  }
}

/** Serialize a NES state to its UTF-8 JSON bytes for byte-exact comparison. */
export function serializeStateBytes(state) {
  const text = JSON.stringify(state);
  return new Uint8Array(Buffer.from(text === undefined ? '' : text, 'utf8'));
}

/** Index of the first differing byte, or -1 when both byte arrays match. */
export function firstStateDifference(a, b) {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    if (a[i] !== b[i]) return i;
  }
  return a.length === b.length ? -1 : length;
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

/** List all .nes files in a folder tree (hidden files/folders skipped). */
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
  const nesEntries = entries.filter((entry) => entry.relativePath.toLowerCase().endsWith('.nes'));
  if (nesEntries.length === 0) {
    throw new StateCheckUsageError(`no .nes ROM files found in: ${dir}`);
  }
  return nesEntries;
}

/**
 * Run the save/load/compare check for one ROM file. Never throws: all errors
 * are recorded in the result object.
 */
export function checkRomState(filePath, options = {}) {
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
    rewindChecksum: null,
    replayChecksum: null,
    errors: [],
    elapsedMs: 0,
  };
  const errors = result.errors;
  try {
    const bytes = new Uint8Array(readFileSync(filePath));
    const sys = new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false });
    for (let frame = 0; frame < frames; frame++) sys.runFrame();

    // Save through JSON so the check sees a plain, serializable state and can
    // compare the restored state byte-for-byte like the Game Boy check.
    const savedText = JSON.stringify(sys.serializeState());
    const saved = JSON.parse(savedText);
    const savedBytes = new Uint8Array(Buffer.from(savedText, 'utf8'));
    const savedChecksum = hashNesState(saved);
    result.stateChecksum = savedChecksum;

    // Load the saved state into a fresh system built from the same ROM.
    const restored = new Nes(new NesCartridge(parseInes(bytes)), { headless: true, rewind: false });
    restored.deserializeState(saved);
    const reloaded = restored.serializeState();
    const reloadedBytes = serializeStateBytes(reloaded);
    const reloadedChecksum = hashNesState(reloaded);
    result.reloadedChecksum = reloadedChecksum;
    const stateDiff = firstStateDifference(savedBytes, reloadedBytes);
    if (stateDiff !== -1) {
      errors.push(
        `restored state differs from the saved state (byte ${stateDiff}: saved ` +
          `${savedBytes[stateDiff] ?? 'EOF'}, restored ${reloadedBytes[stateDiff] ?? 'EOF'})`,
      );
    } else if (reloadedChecksum !== savedChecksum) {
      errors.push(
        `restored state checksum ${reloadedChecksum} does not match saved state ${savedChecksum}`,
      );
    } else if (!isDeepStrictEqual(reloaded, saved)) {
      errors.push('restored state differs from the saved state');
    }

    // Both systems must continue identically for one more frame.
    sys.runFrame();
    restored.runFrame();
    const originalNextState = sys.serializeState();
    const restoredNextState = restored.serializeState();
    const originalNextBytes = serializeStateBytes(originalNextState);
    const restoredNextBytes = serializeStateBytes(restoredNextState);
    const nextDiff = firstStateDifference(originalNextBytes, restoredNextBytes);
    const originalNext = hashNesState(originalNextState);
    const restoredNext = hashNesState(restoredNextState);
    result.continuedChecksum = restoredNext;
    if (nextDiff !== -1) {
      errors.push(
        `state after the next frame differs (byte ${nextDiff}: original ` +
          `${originalNextBytes[nextDiff] ?? 'EOF'}, restored ${restoredNextBytes[nextDiff] ?? 'EOF'})`,
      );
    } else if (originalNext !== restoredNext) {
      errors.push(
        `state after the next frame differs (original ${originalNext}, restored ${restoredNext})`,
      );
    }

    // Rewind plus input movie: record inputs while the rewind buffer captures
    // each frame, rewind to the start, replay the recording and require the
    // same final state bytes as the uninterrupted forward run.
    const requestedMovieFrames = Number.isInteger(options.movieFrames) && options.movieFrames >= 1
      ? options.movieFrames
      : DEFAULT_REWIND_MOVIE_FRAMES;
    const movieFrames = Math.min(frames, requestedMovieFrames);
    const movie = new Nes(new NesCartridge(parseInes(bytes)), {
      headless: true,
      rewind: { frames: movieFrames + 1 },
    });
    const initialBytes = serializeStateBytes(movie.serializeState());
    const recording = movie.startInputRecording();
    for (let frame = 0; frame < movieFrames; frame++) {
      const buttons = [
        (0x11 * (frame + 1)) & 0xff,
        (0x42 ^ (frame * 0x1d)) & 0xff,
        (0x81 >> (frame % 8)) & 0xff,
        (0xa5 ^ (frame * 0x33)) & 0xff,
      ];
      for (let port = 0; port < 4; port++) movie.controllers[port] = buttons[port];
      movie.runFrame();
    }
    movie.stopInputRecording();
    if (recording.frames.length !== movieFrames) {
      errors.push(`input movie recorded ${recording.frames.length} frame(s), expected ${movieFrames}`);
    }
    const forwardMovieState = movie.serializeState();
    const forwardMovieBytes = serializeStateBytes(forwardMovieState);

    const rewoundFrames = movie.rewindFrames(movieFrames);
    const rewoundState = movie.serializeState();
    result.rewindChecksum = hashNesState(rewoundState);
    const rewoundBytes = serializeStateBytes(rewoundState);
    const rewindDiff = firstStateDifference(initialBytes, rewoundBytes);
    if (rewoundFrames !== movieFrames) {
      errors.push(`rewind restored ${rewoundFrames} frame(s), expected ${movieFrames}`);
    } else if (rewindDiff !== -1) {
      errors.push(
        `rewound state differs from the starting state (byte ${rewindDiff}: ` +
          `start ${initialBytes[rewindDiff] ?? 'EOF'}, rewound ${rewoundBytes[rewindDiff] ?? 'EOF'})`,
      );
    }

    movie.replayInputRecording(recording);
    for (let frame = 0; frame < movieFrames; frame++) movie.runFrame();
    const replayInfo = movie.getInputReplayInfo();
    const replayedState = movie.serializeState();
    result.replayChecksum = hashNesState(replayedState);
    const replayedBytes = serializeStateBytes(replayedState);
    const replayDiff = firstStateDifference(forwardMovieBytes, replayedBytes);
    if (replayInfo.replayedFrames !== movieFrames || !replayInfo.completed) {
      errors.push(
        `input replay replayed ${replayInfo.replayedFrames}/${movieFrames} frames ` +
          `(completed: ${replayInfo.completed})`,
      );
    }
    if (replayInfo.mismatchCount > 0) {
      const first = replayInfo.firstMismatch;
      errors.push(
        `input replay checksum mismatch on ${replayInfo.mismatchCount} frame(s)` +
          (first ? ` (frame ${first.frame}: expected ${first.expected}, got ${first.actual})` : ''),
      );
    }
    if (replayDiff !== -1) {
      errors.push(
        `state after rewind + input replay differs (byte ${replayDiff}: forward ` +
          `${forwardMovieBytes[replayDiff] ?? 'EOF'}, replayed ${replayedBytes[replayDiff] ?? 'EOF'})`,
      );
    }

    if (errors.length === 0) result.result = 'OK';
  } catch (error) {
    errors.push(error?.message || String(error));
  }
  result.elapsedMs = Math.max(0, performance.now() - startedAt);
  return result;
}

/** Run the save-state check for every .nes ROM in a folder tree. */
export function runStateCheckFolder(folder, options = {}) {
  const frames = normalizedFrames(options.frames);
  const entries = listStateRomEntries(folder);
  return entries.map((entry) =>
    checkRomState(entry.path, { frames, relativePath: entry.relativePath }),
  );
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
  const headers = ['File', 'Result', 'State checksum', 'After +1 frame', 'Rewind+Movie', 'Errors'];
  const rows = results.map((result) => [
    result.file ?? '-',
    result.result ?? 'FAIL',
    result.stateChecksum ?? '-',
    result.continuedChecksum ?? '-',
    result.replayChecksum ?? '-',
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
  return options;
}

export function main(argv = process.argv.slice(2)) {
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
  const folder = options.folder ?? DEFAULT_FOLDER;
  let entries;
  try {
    entries = listStateRomEntries(folder);
  } catch (error) {
    console.error(`statecheck: ${error.message}`);
    return 2;
  }
  const results = runStateCheckFolder(folder, { frames: options.frames });
  if (options.json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    console.log(
      `Save-state check: ${resolve(folder)} (${entries.length} ROM(s), ${options.frames} frame(s) each)`,
    );
    console.log(formatStateCheckReport(results));
  }
  return results.every((result) => result.result === 'OK') ? 0 : 1;
}

const isEntry =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  process.exitCode = main(process.argv.slice(2));
}
