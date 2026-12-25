import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROM_CATALOG } from '../../frontend/src/rom-catalog.js';
import { PSX_MMU_CACHE_CATALOG } from '../../systems/psx/tools/mmu-cache-catalog.js';
import { ROUND44_TEST_SOURCES } from '../../systems/psx/tools/psx-mmu-cache-test-bins.js';
import { checkRomCatalog, PSX_MMU_CACHE_PATHS } from '../../scripts/check-rom-catalog.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('Round 44 MMU/cache core catalog: 24 unique entries with DE/EN labels, keywords, summaries and topics', () => {
  assert.equal(PSX_MMU_CACHE_CATALOG.length, 24);
  assert.deepEqual(
    PSX_MMU_CACHE_CATALOG.map((entry) => entry.file).sort(),
    Object.keys(ROUND44_TEST_SOURCES).sort(),
  );
  assert.equal(PSX_MMU_CACHE_PATHS.length, 24);
  const seen = new Set();
  const topics = new Set();
  for (const entry of PSX_MMU_CACHE_CATALOG) {
    assert.equal(entry.group, 'psx');
    assert.equal(entry.path, `psx/programs/${entry.file}`);
    assert.ok(!seen.has(entry.path), `${entry.path} unique`);
    seen.add(entry.path);
    assert.ok(PSX_MMU_CACHE_PATHS.includes(entry.path));
    assert.ok(existsSync(join(ROOT, 'tests', entry.path)), `${entry.path} exists`);
    assert.ok(entry.topic === 'mmu' || entry.topic === 'cache');
    topics.add(entry.topic);
    const label = entry.topic === 'cache' ? 'Cache' : 'MMU';
    assert.match(entry.de, new RegExp(`^PSX · ${label} · `));
    assert.match(entry.en, new RegExp(`^PSX · ${label} · `));
    assert.ok(entry.de.length > 20 && entry.en.length > 20);
    assert.ok(entry.keywords.startsWith('psx ps1 playstation '));
    assert.match(entry.keywords, /round 44/);
    assert.match(entry.keywords, /r44/);
    assert.equal(typeof entry.summary?.de, 'string');
    assert.equal(typeof entry.summary?.en, 'string');
    assert.notEqual(entry.summary.de, entry.summary.en);
  }
  assert.deepEqual([...topics].sort(), ['cache', 'mmu']);
  assert.equal(PSX_MMU_CACHE_CATALOG.filter((entry) => entry.topic === 'cache').length, 6);
  assert.equal(PSX_MMU_CACHE_CATALOG.filter((entry) => entry.topic === 'mmu').length, 18);
});

test('Round 44 catalog check: default frontend count stays 274, supplement check counts 298 = 298 and CLI reports 79 PSX', () => {
  const base = checkRomCatalog();
  assert.equal(base.ok, true, JSON.stringify({ missing: base.missing, extra: base.extra, duplicates: base.duplicates }));
  assert.equal(base.files.length, 274);
  assert.equal(base.listed.length, 274);
  assert.deepEqual(base.counts, { nes: 113, gb: 83, sms: 23, psx: 55 });
  for (const path of PSX_MMU_CACHE_PATHS) assert.ok(!base.files.includes(path), `${path} excluded by default`);

  const full = checkRomCatalog({
    catalog: [...ROM_CATALOG, ...PSX_MMU_CACHE_CATALOG],
    includeMmuCache: true,
  });
  assert.equal(full.ok, true, JSON.stringify({ missing: full.missing, extra: full.extra, duplicates: full.duplicates }));
  assert.equal(full.files.length, 298);
  assert.equal(full.listed.length, 298);
  assert.deepEqual(full.counts, { nes: 113, gb: 83, sms: 23, psx: 79 });
  assert.deepEqual(full.missing, []);
  assert.deepEqual(full.extra, []);
  assert.deepEqual(full.duplicates, []);
  assert.equal(full.files.filter((file) => file.startsWith('psx/programs/')).length, 74);
  for (const entry of PSX_MMU_CACHE_CATALOG) assert.ok(full.files.includes(entry.path), `${entry.path} checked`);

  const output = execFileSync(process.execPath, [join(ROOT, 'scripts', 'check-rom-catalog.mjs')], { encoding: 'utf8' });
  assert.match(output, /ROM catalog OK: 298 files in tests\/roms\/ \+ tests\/psx\/bins\/ \+ tests\/psx\/programs\/ = 298 catalog entries \(113 NES, 83 GB, 23 SMS\/GG, 79 PSX\), 0 missing, 0 extra\./);

  const script = readFileSync(join(ROOT, 'scripts', 'check-rom-catalog.mjs'), 'utf8');
  assert.ok(!script.includes('CORE_ONLY_PSX_PROGRAMS'));
  assert.ok(!script.includes('CORE_ONLY_CDROM_PROGRAMS'));
  assert.ok(!script.includes('SPU_ONLY_TEST_PROGRAMS'));
  assert.ok(!script.includes('PSX_GTE_PATHS'));
  assert.ok(!script.includes('includeCoreGte'));
  assert.ok(!script.includes('PSX_GTE_CATALOG'));
  assert.ok(!script.includes('gte-catalog.js'));
});
