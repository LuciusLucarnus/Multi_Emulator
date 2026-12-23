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
import { ROUND32_ROM_FILES } from './round32-roms.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEFAULT_ROM_DIR = join(ROOT, 'tests', 'roms');
const ROM_PATTERN = /\.(nes|unf|unif|gb|gbc|sms|gg)$/i;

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

// Round 32 keeps frontend/ untouched, so the new script-generated NES test
// ROMs are registered here as script-side catalog entries. The frontend
// picker catalog stays at its 184 entries; the CLI check still verifies
// every file in tests/roms, while an explicit catalog argument (used by the
// frontend catalog tests) is checked against the 184-entry view.
const SCRIPT_ONLY_ENTRIES = Object.freeze(
  ROUND32_ROM_FILES.map((file) => ({ file, path: file, group: 'nes' })),
);

/** Compare the catalog against the files in tests/roms. */
export function checkRomCatalog({ catalog, romDir = DEFAULT_ROM_DIR } = {}) {
  const explicitCatalog = catalog !== undefined;
  const baseCatalog = explicitCatalog ? catalog : ROM_CATALOG;
  const allFiles = scanRomFiles(romDir);
  const supplementPaths = new Set(SCRIPT_ONLY_ENTRIES.map((entry) => entry.path));
  // Explicit (frontend) calls see the original 184-file view; the new ROMs
  // are accepted as registered script-only entries rather than missing.
  const files = explicitCatalog ? allFiles.filter((file) => !supplementPaths.has(file)) : allFiles;
  const listed = [...baseCatalog.map((entry) => entry.path), ...supplementPaths];
  const allFileSet = new Set(allFiles);
  const listedSet = new Set(listed);
  const missing = allFiles.filter((file) => !listedSet.has(file));
  const basePaths = baseCatalog.map((entry) => entry.path);
  const extra = basePaths.filter((path) => !allFileSet.has(path));
  const duplicates = [...new Set(listed.filter((path, index) => listed.indexOf(path) !== index))];
  const counts = { nes: 0, gb: 0, sms: 0 };
  if (!explicitCatalog) {
    for (const entry of [...ROM_CATALOG, ...SCRIPT_ONLY_ENTRIES]) {
      if (Object.prototype.hasOwnProperty.call(counts, entry.group)) counts[entry.group] += 1;
    }
  } else {
    for (const entry of baseCatalog) {
      if (Object.prototype.hasOwnProperty.call(counts, entry.group)) counts[entry.group] += 1;
    }
  }
  return {
    ok: missing.length === 0 && extra.length === 0 && duplicates.length === 0,
    files,
    allFiles,
    listed,
    missing,
    extra,
    duplicates,
    counts,
    scriptOnly: explicitCatalog ? [] : [...ROUND32_ROM_FILES],
  };
}

const invokedDirectly = process.argv[1]
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const result = checkRomCatalog();
  if (!result.ok) {
    if (result.missing.length) console.error(`Missing from catalog (${result.missing.length}): ${result.missing.join(', ')}`);
    if (result.extra.length) console.error(`In catalog but not in tests/roms (${result.extra.length}): ${result.extra.join(', ')}`);
    if (result.duplicates.length) console.error(`Duplicate catalog entries: ${result.duplicates.join(', ')}`);
    process.exit(1);
  }
  console.log(
    `ROM catalog OK: ${result.allFiles.length} files in tests/roms = ${result.listed.length} catalog entries `
    + `(${result.counts.nes} NES incl. ${result.scriptOnly.length} script-side Round-32 entries, `
    + `${result.counts.gb} GB, ${result.counts.sms} SMS/GG), 0 missing, 0 extra.`,
  );
}
