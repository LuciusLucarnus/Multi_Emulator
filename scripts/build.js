#!/usr/bin/env node
/**
 * PolyCore – simple static build.
 *
 * Copies the web frontend into `dist/` together with the shared modules
 * (`core/`, `systems/`, `debugger/`) so `dist/` can be served as a
 * self-contained static site (`npm run preview`).
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeRound53Roms } from './round53-roms.js';
import { writeRound54Roms } from './round54-roms.js';
import { writeRound54MapperRoms } from './round54-mapper-roms.js';
import { writeRound55Roms } from './round55-roms.js';
import { writeRound56Roms } from './round56-roms.js';

const PROJECT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIST_DIR = join(PROJECT_ROOT, 'dist');
const COPY_ENTRIES = [
  ['frontend', '.'],
  ['core', 'core'],
  ['systems', 'systems'],
  ['debugger', 'debugger'],
  ['tests/roms', 'tests/roms'],
  ['tests/psx/bins', 'tests/psx/bins'],
  ['tests/psx/programs', 'tests/psx/programs'],
  ['tests/psx/images', 'tests/psx/images'],
  ['build/roms', 'build/roms'],
];

function countFiles(dir) {
  let files = 0;
  let bytes = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = countFiles(full);
      files += sub.files;
      bytes += sub.bytes;
    } else if (entry.isFile()) {
      files++;
      bytes += statSync(full).size;
    }
  }
  return { files, bytes };
}

function main() {
  // Round 48/56: the picker lists the generated R53/R54/R55 test ROMs from
  // build/roms/; regenerate them so dist/build/roms/ is always complete.
  writeRound53Roms();
  writeRound54Roms();
  writeRound54MapperRoms();
  writeRound55Roms();
  writeRound56Roms();

  for (const [source] of COPY_ENTRIES) {
    if (!existsSync(join(PROJECT_ROOT, source))) {
      console.error(`Build failed: missing source directory '${source}'`);
      process.exit(1);
    }
  }

  rmSync(DIST_DIR, { recursive: true, force: true });
  mkdirSync(DIST_DIR, { recursive: true });

  for (const [source, target] of COPY_ENTRIES) {
    const from = join(PROJECT_ROOT, source);
    const to = target === '.' ? DIST_DIR : join(DIST_DIR, target);
    mkdirSync(to, { recursive: true });
    cpSync(from, to, {
      recursive: true,
      filter: (src) => {
        const name = relative(PROJECT_ROOT, src);
        const parts = name.split(/[\\/]/);
        // Keep hidden files, build output, VCS data and dependencies out of dist.
        if (parts.some((part) => part.startsWith('.') || part === 'node_modules' || (part === 'build' && source !== 'build/roms'))) return false;
        // Test suites are not part of the static site (and `node --test` would pick them up in dist/).
        if (parts.includes('tests') && source !== 'tests/roms' && source !== 'tests/psx/bins' && source !== 'tests/psx/programs' && source !== 'tests/psx/images') return false;
        return true;
      },
    });
    console.log(`  copied ${source}/ -> dist/${target === '.' ? '' : `${target}/`}`);
  }

  const summary = countFiles(DIST_DIR);
  console.log(`Build complete: ${summary.files} files, ${(summary.bytes / 1024).toFixed(1)} KiB in dist/`);
  console.log('Serve it with: npm run preview');
}

main();
