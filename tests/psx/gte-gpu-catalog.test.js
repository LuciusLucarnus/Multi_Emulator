import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROM_CATALOG } from '../../frontend/src/rom-catalog.js';
import { PSX_GTE_GPU_CATALOG } from '../../systems/psx/tools/gte-gpu-catalog.js';
import { ROUND45_TEST_SOURCES } from '../../systems/psx/tools/psx-gte-gpu-test-bins.js';
import { checkRomCatalog } from '../../scripts/check-rom-catalog.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('Round 45 GTE->GPU core catalog: 17 unique entries with DE/EN labels, keywords, summaries and topic 3d', () => {
  assert.equal(PSX_GTE_GPU_CATALOG.length, 17);
  assert.deepEqual(
    PSX_GTE_GPU_CATALOG.map((entry) => entry.file).sort(),
    Object.keys(ROUND45_TEST_SOURCES).sort(),
  );
  const seen = new Set();
  for (const entry of PSX_GTE_GPU_CATALOG) {
    assert.equal(entry.group, 'psx');
    assert.equal(entry.path, `psx/programs/${entry.file}`);
    assert.ok(entry.file.startsWith('3d-') && entry.file.endsWith('.hex'), `${entry.file} file name`);
    assert.ok(!seen.has(entry.path), `${entry.path} unique`);
    seen.add(entry.path);
    assert.ok(existsSync(join(ROOT, 'tests', entry.path)), `${entry.path} exists`);
    assert.match(entry.de, /^PSX · 3D-Kette · /);
    assert.match(entry.en, /^PSX · 3D pipeline · /);
    assert.ok(entry.de.length > 20 && entry.en.length > 20);
    assert.ok(entry.keywords.startsWith('psx ps1 playstation gte gpu cop2 gp0 '));
    assert.match(entry.keywords, /round 45/);
    assert.match(entry.keywords, /r45/);
    assert.equal(typeof entry.summary?.de, 'string');
    assert.equal(typeof entry.summary?.en, 'string');
    assert.notEqual(entry.summary.de, entry.summary.en);
    assert.doesNotMatch(entry.summary.de, /R41-Test-Image|keine CD-Images/);
    assert.doesNotMatch(entry.summary.en, /R41 test image|no CD images/);
    assert.equal(entry.topic, '3d');
  }
});

test('Round 45/39 GTE->GPU catalog check: frontend catalog and CLI count 315 = 315 (96 PSX) with the 17 3D programs included directly', () => {
  // Round 39 adds the 17 Round-45 programs to ROM_CATALOG and the checker compares all 315 directly.
  assert.equal(ROM_CATALOG.length, 315);
  assert.equal(ROM_CATALOG.filter((entry) => entry.path.startsWith('psx/programs/3d-')).length, 17);
  for (const entry of PSX_GTE_GPU_CATALOG) {
    const listed = ROM_CATALOG.find((item) => item.path === entry.path);
    assert.ok(listed, `${entry.path} in ROM_CATALOG`);
    assert.equal(listed.topic, '3d');
    assert.equal(listed.de, entry.de);
    assert.equal(listed.en, entry.en);
    assert.deepEqual(listed.summary, entry.summary);
    assert.equal(listed.keywords, entry.keywords);
  }

  const full = checkRomCatalog();
  assert.equal(full.ok, true, JSON.stringify({ missing: full.missing, extra: full.extra, duplicates: full.duplicates }));
  assert.equal(full.files.length, 315);
  assert.equal(full.listed.length, 315);
  assert.deepEqual(full.counts, { nes: 113, gb: 83, sms: 23, psx: 96 });
  assert.equal(full.files.filter((file) => file.startsWith('psx/programs/3d-')).length, 17);
  for (const entry of PSX_GTE_GPU_CATALOG) {
    assert.ok(full.files.includes(entry.path), `${entry.path} checked`);
    assert.ok(full.listed.includes(entry.path), `${entry.path} listed`);
  }

  const output = execFileSync(process.execPath, [join(ROOT, 'scripts', 'check-rom-catalog.mjs')], { encoding: 'utf8' });
  assert.match(output, /ROM catalog OK: 315 files in tests\/roms\/ \+ tests\/psx\/bins\/ \+ tests\/psx\/programs\/ = 315 catalog entries \(113 NES, 83 GB, 23 SMS\/GG, 96 PSX\), 0 missing, 0 extra\./);

  const script = readFileSync(join(ROOT, 'scripts', 'check-rom-catalog.mjs'), 'utf8');
  assert.ok(!script.includes('PSX_GTE_GPU_CATALOG'), 'round-45 core catalog is no longer imported by the checker');
  assert.ok(!script.includes('includeGteGpu'), 'round-45 supplement flag is gone');
  assert.ok(!script.includes('GTE_GPU_FILE_PATTERN'), 'round-45 core-only filter is gone');
});
