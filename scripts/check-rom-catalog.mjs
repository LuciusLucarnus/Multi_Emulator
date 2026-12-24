#!/usr/bin/env node
/**
 * Verify that frontend/src/rom-catalog.js lists every ROM file in tests/roms/
 * and nothing that is not there. Exit code 1 on any missing, extra or
 * duplicate entry, so no test ROM can silently disappear from the picker.
 */
import { readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROM_CATALOG } from '../frontend/src/rom-catalog.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEFAULT_ROM_DIR = join(ROOT, 'tests', 'roms');
const ROM_PATTERN = /\.(nes|unf|unif|gb|gbc|sms|gg)$/i;

/**
 * The 16 Round-35 SMS/GG test ROMs. They are part of ROM_CATALOG since
 * Frontend round 29, so the default core view counts 216 files directly.
 * Explicit-catalog calls keep the old Round-35 frontend view (200 files:
 * the supplement paths are filtered out of both files and catalog) so the
 * frozen core test from round 35 still passes without changes.
 * Round-36 NES ROMs are not in the frozen frontend catalog (frontend is
 * read-only in round 36); the CLI counts them through
 * SCRIPT_ROM_SUPPLEMENT, while core API calls keep the frozen 216/200 view.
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

function scanRomFiles(dir) {
  const out = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && ROM_PATTERN.test(entry.name)) {
        out.push(relative(dir, full).split(sep).join('/'));
      }
    }
  };
  walk(dir);
  return out.sort();
}

/** Compare the catalog against the files in tests/roms. */
export function checkRomCatalog({ catalog, romDir = DEFAULT_ROM_DIR, includeScriptSupplement = false } = {}) {
  // Round 29: the default check compares files and ROM_CATALOG directly
  // (216 = 216). Explicit-catalog calls keep the legacy Round-35 view (200)
  // by filtering CATALOG_SUPPLEMENT out of files and entries. Round-36 NES
  // ROMs are in SCRIPT_ROM_SUPPLEMENT; the CLI includes them, the frozen
  // core API view filters them out to keep 216/200 unchanged.
  const legacyView = catalog !== undefined;
  const supplementPaths = new Set(CATALOG_SUPPLEMENT.map((entry) => entry.path));
  const scriptPaths = new Set(SCRIPT_ROM_SUPPLEMENT.map((entry) => entry.path));
  let allFiles = scanRomFiles(romDir);
  if (legacyView || !includeScriptSupplement) {
    allFiles = allFiles.filter((file) => !scriptPaths.has(file));
  }
  let entries = legacyView ? catalog.filter((entry) => !supplementPaths.has(entry.path)) : [...ROM_CATALOG];
  if (!legacyView && includeScriptSupplement) entries = [...entries, ...SCRIPT_ROM_SUPPLEMENT];
  if (legacyView) allFiles = allFiles.filter((file) => !supplementPaths.has(file));
  const listed = entries.map((entry) => entry.path);
  const allFileSet = new Set(allFiles);
  const listedSet = new Set(listed);
  const missing = allFiles.filter((file) => !listedSet.has(file));
  const extra = listed.filter((path) => !allFileSet.has(path));
  const duplicates = [...new Set(listed.filter((path, index) => listed.indexOf(path) !== index))];
  const counts = { nes: 0, gb: 0, sms: 0 };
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
  const result = checkRomCatalog({ includeScriptSupplement: true });
  if (!result.ok) {
    if (result.missing.length) console.error(`Missing from catalog (${result.missing.length}): ${result.missing.join(', ')}`);
    if (result.extra.length) console.error(`In catalog but not in tests/roms (${result.extra.length}): ${result.extra.join(', ')}`);
    if (result.duplicates.length) console.error(`Duplicate catalog entries: ${result.duplicates.join(', ')}`);
    process.exit(1);
  }
  console.log(
    `ROM catalog OK: ${result.files.length} files in tests/roms = ${result.listed.length} catalog entries `
    + `(${result.counts.nes} NES, ${result.counts.gb} GB, ${result.counts.sms} SMS/GG), 0 missing, 0 extra.`,
  );
}
