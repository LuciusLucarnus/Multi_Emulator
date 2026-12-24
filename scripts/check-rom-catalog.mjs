#!/usr/bin/env node
/**
 * Verify that frontend/src/rom-catalog.js lists every ROM file in tests/roms/,
 * every PSX foundation program in tests/psx/bins/ (path psx/<name>.hex) and
 * every round-39 GPU/DMA program in tests/psx/programs/ (path
 * psx/programs/<name>.hex), and nothing that is not there. Exit code 1 on any
 * missing, extra or duplicate entry, so no test ROM can silently disappear
 * from the picker.
 *
 * Round 32: the catalog counts the five PSX plain-text foundation programs in
 * tests/psx/bins/ too. Round 33 adds the nine round-39 GPU/DMA programs from
 * tests/psx/programs/, so the check compares 233 files with 233 catalog
 * entries (113 NES, 83 GB, 23 SMS/GG, 14 PSX).
 *
 * Round 40: the frontend stays unchanged, so the four new core-only PSX test
 * programs (timer-compare-irq, timer-repeat-off, intc-ack, pad-query) are
 * intentionally NOT frontend catalog entries. They are listed in
 * CORE_ONLY_PSX_PROGRAMS and excluded from the frontend comparison; the
 * round-40 core test checks them against the generator and golden hashes.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROM_CATALOG } from '../frontend/src/rom-catalog.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEFAULT_ROM_DIR = join(ROOT, 'tests', 'roms');
const DEFAULT_PSX_DIR = join(ROOT, 'tests', 'psx', 'bins');
const DEFAULT_PSX_PROGRAMS_DIR = join(ROOT, 'tests', 'psx', 'programs');
const ROM_PATTERN = /\.(nes|unf|unif|gb|gbc|sms|gg)$/i;
const PSX_PATTERN = /\.hex$/i;

/**
 * The 16 Round-35 SMS/GG test ROMs. They are part of ROM_CATALOG since
 * Frontend round 29; the export stays for the Round-35 core test.
 * Frontend round 30 also added the three Round-36 NES ROMs, so the default
 * check and the CLI compare the full catalog directly. Frontend round 32 adds
 * the five PSX test programs from tests/psx/bins/, frontend round 33 adds the
 * nine round-39 GPU/DMA programs from tests/psx/programs/ (233 = 233).
 */
export const CATALOG_SUPPLEMENT = Object.freeze([
  'polycore-r35-bios-start.sms',
  'polycore-r35-gg-boot.gg',
  'polycore-r35-gg-cram-latch.gg',
  'polycore-r35-gg-psg-stereo.gg',
  'polycore-r35-gg-savestate.gg',
  'polycore-r35-io-controllers.sms',
  'polycore-r35-io-region.sms',
  'polycore-r35-psg-noise.sms',
  'polycore-r35-psg-tones.sms',
  'polycore-r35-sms-savestate.sms',
  'polycore-r35-vdp-flags.sms',
  'polycore-r35-vdp-line-irq.sms',
  'polycore-r35-vdp-reg-timing.sms',
  'polycore-r35-vdp-scroll-lock.sms',
  'polycore-r35-vdp-sprites.sms',
  'polycore-r35-vdp-vram-latch.sms',
].map((file) => Object.freeze({ path: `sms/${file}`, group: 'sms' })));

export const CORE_ONLY_PSX_PROGRAMS = Object.freeze([
  'psx/programs/timer-compare-irq.hex',
  'psx/programs/timer-repeat-off.hex',
  'psx/programs/intc-ack.hex',
  'psx/programs/pad-query.hex',
]);

export const SCRIPT_ROM_SUPPLEMENT = Object.freeze([
  'polycore-mmc5-exram-subdot.nes',
  'polycore-cpu-interrupts.nes',
  'polycore-apu-4015.nes',
].map((file) => Object.freeze({ path: file, group: 'nes' })));

function scanRomFiles(dir, pattern = ROM_PATTERN) {
  const out = [];
  if (!existsSync(dir)) return out;
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && pattern.test(entry.name)) {
        out.push(relative(dir, full).split(sep).join('/'));
      }
    }
  };
  walk(dir);
  return out.sort();
}

/** Compare the catalog against the files in tests/roms, tests/psx/bins and tests/psx/programs. */
export function checkRomCatalog({
  catalog = ROM_CATALOG,
  romDir = DEFAULT_ROM_DIR,
  psxDir = DEFAULT_PSX_DIR,
  psxProgramsDir = DEFAULT_PSX_PROGRAMS_DIR,
} = {}) {
  // Round 30: ROM_CATALOG now contains every test ROM (including the 16
  // Round-35 SMS/GG and the three Round-36 NES ROMs), so the check compares
  // files and catalog entries directly. Round 32: the PSX test programs in
  // tests/psx/bins/ are catalog entries too (path psx/<name>.hex). Round 33:
  // the nine round-39 GPU/DMA programs in tests/psx/programs/ are listed as
  // psx/programs/<name>.hex, so the check counts 233 files = 233 entries
  // (113 NES, 83 GB, 23 SMS/GG, 14 PSX).
  const psxFiles = [
    ...scanRomFiles(psxDir, PSX_PATTERN).map((file) => `psx/${file}`),
    ...scanRomFiles(psxProgramsDir, PSX_PATTERN).map((file) => `psx/programs/${file}`),
  ];
  const coreOnlySet = new Set(CORE_ONLY_PSX_PROGRAMS);
  const scanned = [...scanRomFiles(romDir), ...psxFiles].sort();
  const ignoredCoreOnly = scanned.filter((file) => coreOnlySet.has(file));
  const allFiles = scanned.filter((file) => !coreOnlySet.has(file));
  const entries = catalog;
  const listed = entries.map((entry) => entry.path);
  const allFileSet = new Set(allFiles);
  const listedSet = new Set(listed);
  const missing = allFiles.filter((file) => !listedSet.has(file));
  const extra = listed.filter((path) => !allFileSet.has(path));
  const duplicates = [...new Set(listed.filter((path, index) => listed.indexOf(path) !== index))];
  const counts = { nes: 0, gb: 0, sms: 0, psx: 0 };
  for (const entry of entries) {
    if (Object.prototype.hasOwnProperty.call(counts, entry.group)) counts[entry.group] += 1;
  }
  return {
    ok: missing.length === 0 && extra.length === 0 && duplicates.length === 0,
    files: allFiles,
    listed,
    missing,
    extra,
    duplicates,
    counts,
    ignoredCoreOnly,
  };
}

const invokedDirectly = process.argv[1]
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const result = checkRomCatalog();
  if (!result.ok) {
    if (result.missing.length) console.error(`Missing from catalog (${result.missing.length}): ${result.missing.join(', ')}`);
    if (result.extra.length) console.error(`In catalog but not in tests/roms, tests/psx/bins or tests/psx/programs (${result.extra.length}): ${result.extra.join(', ')}`);
    if (result.duplicates.length) console.error(`Duplicate catalog entries: ${result.duplicates.join(', ')}`);
    process.exit(1);
  }
  console.log(
    `ROM catalog OK: ${result.files.length} files in tests/roms/ + tests/psx/bins/ + tests/psx/programs/ = ${result.listed.length} catalog entries `
    + `(${result.counts.nes} NES, ${result.counts.gb} GB, ${result.counts.sms} SMS/GG, ${result.counts.psx} PSX), 0 missing, 0 extra`
    + (result.ignoredCoreOnly.length
      ? `; ${result.ignoredCoreOnly.length} core-only round-40 PSX programs ignored (frontend unchanged).`
      : '.'),
  );
}
