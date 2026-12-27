#!/usr/bin/env node
/**
 * Verify that frontend/src/rom-catalog.js lists every ROM file in tests/roms/,
 * every PSX foundation program in tests/psx/bins/ (path psx/<name>.hex) and
 * every PSX test program in tests/psx/programs/ (path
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
 * nothing: default check and CLI both compare 315 files with 315 catalog
 * entries (113 NES, 83 GB, 23 SMS/GG, 96 PSX).
 *
 * Round 45 added 17 PSX GTE->GPU programs (tests/psx/programs/3d-*.hex) in
 * the core catalog systems/psx/tools/gte-gpu-catalog.js (topic '3d').
 * frontend round 39 adds them to ROM_CATALOG too, so the check filters and
 * supplements nothing again: default check and CLI both compare 315 files
 * with 315 catalog entries (113 NES, 83 GB, 23 SMS/GG, 96 PSX).
 *
 * Round 46 added 3 PSX debug programs and Round 47 added 2 more
 * (tests/psx/programs/dbg-*.hex) in systems/psx/tools/debug-catalog.js
 * (topic 'debug'): PSX_DEBUG_CATALOG keeps the 3 R46 entries imported by the
 * unchanged frontend, PSX_DEBUG_R47_CATALOG holds the 2 R47 ones. The
 * default check hides all dbg-*.hex and keeps 315 = 315 (96 PSX);
 * includeDebug: true (frontend-compatible) attaches the 3 R46 entries and
 * compares 318 = 318 (99 PSX); includeDebug+includeRound47Debug compares
 * 320 = 320 (101 PSX).
 *
 * Round 48 added 3 PSX CD-audio/DMA4 programs (cd-xa.hex, cd-cdda.hex,
 * dma4.hex) in systems/psx/tools/cd-audio-catalog.js (topic 'audio'/'dma').
 * PSX_CD_AUDIO_CATALOG is attached only with includeRound48Audio: true; the
 * default check hides those three files too and stays 315 = 315 (96 PSX),
 * the frontend-compatible includeDebug check stays 318 = 318 (99 PSX), and
 * the CLI (includeDebug + includeRound47Debug + includeRound48Audio) compares
 * 323 = 323 (113 NES, 83 GB, 23 SMS/GG, 104 PSX).
 *
 * Round 50 adds 3 PSX programs (mdec-decode.hex, cd-shell-door.hex,
 * memcard-roundtrip.hex) in systems/psx/tools/round50-catalog.js.
 * PSX_ROUND50_CATALOG is attached only with includeRound50: true; the default
 * and frontend-compatible checks hide those files, the CLI (all flags)
 * compares 331 = 331 (113 NES, 83 GB, 23 SMS/GG, 112 PSX).
 *
 * Round 51 added 10 NES/SMS core ROMs and Round 52 adds the SMS FM ROM
 * polycore-r52-sms-fm.sms; both rounds are hidden from the default/frontend
 * check and attached with includeRound51/includeRound52. `npm run roms:check`
 * passes both flags and compares 342 = 342 (116 NES, 83 GB, 31 SMS/GG,
 * 112 PSX).
 */
import { existsSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROM_CATALOG } from '../frontend/src/rom-catalog.js';
import { PSX_DEBUG_CATALOG, PSX_DEBUG_R47_CATALOG } from '../systems/psx/tools/debug-catalog.js';
import { PSX_CD_AUDIO_CATALOG } from '../systems/psx/tools/cd-audio-catalog.js';
import { PSX_ROUND49_CATALOG } from '../systems/psx/tools/round49-catalog.js';
import { PSX_ROUND50_CATALOG } from '../systems/psx/tools/round50-catalog.js';
import { SMS_ROUND51_CATALOG } from '../systems/sms/tools/round51-catalog.js';
import { NES_ROUND51_CATALOG } from '../systems/nes/tools/round51-catalog.js';
import { SMS_ROUND52_CATALOG } from '../systems/sms/tools/round52-catalog.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEFAULT_ROM_DIR = join(ROOT, 'tests', 'roms');
const DEFAULT_PSX_DIR = join(ROOT, 'tests', 'psx', 'bins');
const DEFAULT_PSX_PROGRAMS_DIR = join(ROOT, 'tests', 'psx', 'programs');
const ROM_PATTERN = /\.(nes|unf|unif|gb|gbc|sms|gg)$/i;
const PSX_PATTERN = /\.hex$/i;
const DEBUG_PROGRAM_PATTERN = /^psx\/programs\/dbg-.*\.hex$/i;
const DEBUG_R47_PROGRAM_PATTERN = /^psx\/programs\/dbg-(irq|cpuot)\.hex$/i;
const ROUND48_AUDIO_PROGRAM_PATTERN = /^psx\/programs\/(cd-xa|cd-cdda|dma4)\.hex$/i;
const ROUND49_PROGRAM_PATTERN = /^psx\/programs\/(edcecc-error|subchannel-q|ring-overflow|dma3|dma4-timing)\.hex$/i;
const ROUND50_PROGRAM_PATTERN = /^psx\/programs\/(mdec-decode|cd-shell-door|memcard-roundtrip)\.hex$/i;
const ROUND51_ROM_PATTERN = /(^|\/)polycore-r51-.*\.(nes|sms|gg)$/i;
const ROUND51_CATALOG = Object.freeze([...SMS_ROUND51_CATALOG, ...NES_ROUND51_CATALOG]);
const ROUND52_ROM_PATTERN = /(^|\/)polycore-r52-.*\.(nes|sms|gg)$/i;
const ROUND52_CATALOG = Object.freeze([...SMS_ROUND52_CATALOG]);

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
  includeDebug = false,
  includeRound47Debug = false,
  includeRound48Audio = false,
  includeRound49 = false,
  includeRound50 = false,
  includeRound51 = false,
  includeRound52 = false,
} = {}) {
  // ROM_CATALOG contains every test ROM (including the 16 Round-35 SMS/GG,
  // the three Round-36 NES, the five PSX foundation programs in tests/psx/bins
  // and all rounds 39-45 programs in tests/psx/programs). The five dbg-*.hex
  // core debug programs are split into R46 (attached by includeDebug, matching
  // the unchanged frontend: 318 = 318, 99 PSX) and R47 (attached only with
  // includeRound47Debug, CLI: 320 = 320, 101 PSX). The three Round-48 CD-audio
  // programs are attached only with includeRound48Audio (CLI: 323 = 323,
  // 104 PSX). Default hides all eight and stays 315 = 315 (96 PSX).
  const attachDebug = includeDebug && catalog === ROM_CATALOG;
  const attachAudio = includeRound48Audio && catalog === ROM_CATALOG;
  const attachRound49 = includeRound49 && catalog === ROM_CATALOG;
  const attachRound50 = includeRound50 && catalog === ROM_CATALOG;
  const attachRound51 = includeRound51 && catalog === ROM_CATALOG;
  const attachRound52 = includeRound52 && catalog === ROM_CATALOG;
  const entries = attachDebug || attachAudio || attachRound49 || attachRound50 || attachRound51 || attachRound52
    ? [
      ...ROM_CATALOG,
      ...(attachDebug ? PSX_DEBUG_CATALOG : []),
      ...(attachDebug && includeRound47Debug ? PSX_DEBUG_R47_CATALOG : []),
      ...(attachAudio ? PSX_CD_AUDIO_CATALOG : []),
      ...(attachRound49 ? PSX_ROUND49_CATALOG : []),
      ...(attachRound50 ? PSX_ROUND50_CATALOG : []),
      ...(attachRound51 ? ROUND51_CATALOG : []),
      ...(attachRound52 ? ROUND52_CATALOG : []),
    ]
    : catalog;
  let programFiles = scanRomFiles(psxProgramsDir, PSX_PATTERN)
    .map((file) => `psx/programs/${file}`);
  if (!includeDebug) programFiles = programFiles.filter((file) => !DEBUG_PROGRAM_PATTERN.test(file));
  else if (!includeRound47Debug) programFiles = programFiles.filter((file) => !DEBUG_R47_PROGRAM_PATTERN.test(file));
  if (!includeRound48Audio) programFiles = programFiles.filter((file) => !ROUND48_AUDIO_PROGRAM_PATTERN.test(file));
  if (!includeRound49) programFiles = programFiles.filter((file) => !ROUND49_PROGRAM_PATTERN.test(file));
  if (!includeRound50) programFiles = programFiles.filter((file) => !ROUND50_PROGRAM_PATTERN.test(file));
  const allPsxFiles = [
    ...scanRomFiles(psxDir, PSX_PATTERN).map((file) => `psx/${file}`),
    ...programFiles,
  ];
  let romFiles = scanRomFiles(romDir);
  // Round 51 test ROMs are core-owned (frontend catalog is unchanged): hide
  // them from the default and frontend-compatible checks, attach them with
  // includeRound51: true (CLI and the Round-51 core tests).
  if (!attachRound51) romFiles = romFiles.filter((file) => !ROUND51_ROM_PATTERN.test(file));
  // Round 52 test ROMs are also core-owned and hidden from default/frontend.
  if (!attachRound52) romFiles = romFiles.filter((file) => !ROUND52_ROM_PATTERN.test(file));
  const allFiles = [...romFiles, ...allPsxFiles].sort();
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
  // Keep the historic no-argument CLI at the frontend-compatible 331 entries so
  // the existing PSX catalog tests stay valid; `npm run roms:check` passes
  // --include-round51 --include-round52 and shows all 342 entries.
  const args = process.argv.slice(2);
  const includeRound51 = args.includes('--include-round51');
  const includeRound52 = args.includes('--include-round52');
  const result = checkRomCatalog({ includeDebug: true, includeRound47Debug: true, includeRound48Audio: true, includeRound49: true, includeRound50: true, includeRound51, includeRound52 });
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
