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
 * tests/psx/bins/ too. Round 33 adds the nine round-39 GPU/DMA programs,
 * round 34 adds the four round-40 timer/INTC/pad programs, round 35 adds the
 * four round-41 CD-ROM programs and frontend round 36 adds the seven round-42
 * SPU programs (spu-adsr.hex, spu-loop.hex, spu-noise.hex, spu-pitch.hex,
 * spu-reverb.hex, spu-transfer.hex, spu-irq.hex) from tests/psx/programs/, so
 * the check compares 248 files with 248 catalog entries (113 NES, 83 GB,
 * 23 SMS/GG, 29 PSX) with no exception. The R41 CD-ROM programs need the
 * core-owned test image and are listed in the catalog, but the frontend does
 * not run them; the R42 SPU programs run without an image (SPU audio goes to
 * the app mixer).
 *
 * Round 43 added 26 PSX GTE programs (tests/psx/programs/gte-*.hex); frontend
 * round 37 adds them to ROM_CATALOG (topic 'gte' = Grafik/Vektorrechnung), so
 * the check no longer filters or supplements anything: frontend filter and
 * CLI both compare 274 files with 274 catalog entries (113 NES, 83 GB,
 * 23 SMS/GG, 55 PSX) with no exception.
 *
 * Round 44 added 24 PSX TLB/MMU and cache programs (tlb-*, kseg-*, memory-*,
 * cache-*) in the core catalog; frontend round 38 adds them to ROM_CATALOG
 * (topics 'tlb' and 'cache'), so the check again filters and supplements
 * nothing: default check and CLI both compare 298 files with 298 catalog
 * entries (113 NES, 83 GB, 23 SMS/GG, 79 PSX).
 *
 * Round 45 adds 17 PSX GTE->GPU programs (tests/psx/programs/3d-*.hex) in the
 * core catalog systems/psx/tools/gte-gpu-catalog.js (topic '3d'). frontend/ is
 * untouched in Round 45, so the default checkRomCatalog() keeps comparing the
 * 298 frontend entries (3d-* files are filtered out), while the CLI uses
 * includeGteGpu:true and compares 315 files with 298 frontend entries + 17
 * Round-45 core entries = 315 (113 NES, 83 GB, 23 SMS/GG, 96 PSX).
 */
import { existsSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROM_CATALOG } from '../frontend/src/rom-catalog.js';
import { PSX_GTE_GPU_CATALOG } from '../systems/psx/tools/gte-gpu-catalog.js';

const GTE_GPU_FILE_PATTERN = /^psx\/programs\/3d-.*\.hex$/;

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
 * nine round-39 GPU/DMA programs, frontend round 34 the four round-40
 * timer/INTC/pad programs, frontend round 35 the four round-41 CD-ROM
 * programs and frontend round 36 the seven round-42 SPU programs from
 * tests/psx/programs/ (248 = 248, 29 PSX).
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
  includeGteGpu = false,
} = {}) {
  // Round 30: ROM_CATALOG now contains every test ROM (including the 16
  // Round-35 SMS/GG and the three Round-36 NES ROMs), so the check compares
  // files and catalog entries directly. Round 32: the PSX test programs in
  // tests/psx/bins/ are catalog entries too (path psx/<name>.hex). Round 33:
  // the round-39 GPU/DMA, round-40 timer/INTC/pad, round-41 CD-ROM, round-42
  // SPU and round-43 GTE programs in tests/psx/programs/ are listed as
  // psx/programs/<name>.hex, so the default check counts 274 files = 274
  // entries (113 NES, 83 GB, 23 SMS/GG, 55 PSX) with no exception. Frontend
  // round 38 adds the 24 round-44 TLB/Cache programs: 298 = 298 (79 PSX).
  // Round 45: the 17 3d-* GTE->GPU programs are in PSX_GTE_GPU_CATALOG and
  // only attached with includeGteGpu:true (CLI); the default stays 298/79
  // because frontend/ is unchanged in Round 45.
  let allPsxFiles = [
    ...scanRomFiles(psxDir, PSX_PATTERN).map((file) => `psx/${file}`),
    ...scanRomFiles(psxProgramsDir, PSX_PATTERN).map((file) => `psx/programs/${file}`),
  ];
  if (!includeGteGpu) allPsxFiles = allPsxFiles.filter((file) => !GTE_GPU_FILE_PATTERN.test(file));
  const allFiles = [...scanRomFiles(romDir), ...allPsxFiles].sort();
  const entries = includeGteGpu ? [...catalog, ...PSX_GTE_GPU_CATALOG] : catalog;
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
  };
}

const invokedDirectly = process.argv[1]
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const result = checkRomCatalog({ includeGteGpu: true });
  if (!result.ok) {
    if (result.missing.length) console.error(`Missing from catalog (${result.missing.length}): ${result.missing.join(', ')}`);
    if (result.extra.length) console.error(`In catalog but not in tests/roms, tests/psx/bins or tests/psx/programs (${result.extra.length}): ${result.extra.join(', ')}`);
    if (result.duplicates.length) console.error(`Duplicate catalog entries: ${result.duplicates.join(', ')}`);
    process.exit(1);
  }
  console.log(
    `ROM catalog OK: ${result.files.length} files in tests/roms/ + tests/psx/bins/ + tests/psx/programs/ = ${result.listed.length} catalog entries `
    + `(${result.counts.nes} NES, ${result.counts.gb} GB, ${result.counts.sms} SMS/GG, ${result.counts.psx} PSX), 0 missing, 0 extra.`,
  );
}
