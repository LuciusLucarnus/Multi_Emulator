import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROM_CATALOG } from '../../frontend/src/rom-catalog.js';
import { PSX_MMU_CACHE_CATALOG } from '../../systems/psx/tools/mmu-cache-catalog.js';
import { ROUND44_TEST_SOURCES } from '../../systems/psx/tools/psx-mmu-cache-test-bins.js';
import { checkRomCatalog } from '../../scripts/check-rom-catalog.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('Round 44 MMU/cache core catalog: 24 unique entries with DE/EN labels, keywords, summaries and topics', () => {
  assert.equal(PSX_MMU_CACHE_CATALOG.length, 24);
  assert.deepEqual(
    PSX_MMU_CACHE_CATALOG.map((entry) => entry.file).sort(),
    Object.keys(ROUND44_TEST_SOURCES).sort(),
  );
  const seen = new Set();
  const topics = new Set();
  for (const entry of PSX_MMU_CACHE_CATALOG) {
    assert.equal(entry.group, 'psx');
    assert.equal(entry.path, `psx/programs/${entry.file}`);
    assert.ok(!seen.has(entry.path), `${entry.path} unique`);
    seen.add(entry.path);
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

test('Round 44/39 catalog check: frontend catalog counts 315 = 315 (96 PSX), R47 CLI 320 = 320 (101 PSX)', () => {
  const base = checkRomCatalog();
  assert.equal(base.ok, true, JSON.stringify({ missing: base.missing, extra: base.extra, duplicates: base.duplicates }));
  assert.equal(base.files.length, 315);
  assert.equal(base.listed.length, 315);
  assert.deepEqual(base.counts, { nes: 113, gb: 83, sms: 23, psx: 96 });
  assert.deepEqual(base.missing, []);
  assert.deepEqual(base.extra, []);
  assert.deepEqual(base.duplicates, []);
  assert.equal(base.files.filter((file) => file.startsWith('psx/programs/')).length, 91);
  for (const entry of PSX_MMU_CACHE_CATALOG) assert.ok(base.files.includes(entry.path), `${entry.path} checked`);
  assert.equal(ROM_CATALOG.length, 315);
  for (const entry of PSX_MMU_CACHE_CATALOG) {
    const listed = ROM_CATALOG.find((item) => item.path === entry.path);
    assert.ok(listed, `${entry.path} in ROM_CATALOG`);
    assert.equal(listed.topic, entry.topic === 'mmu' ? 'tlb' : 'cache');
    assert.match(listed.de, /^PSX · (TLB\/MMU|Cache) · /);
    assert.match(listed.en, /^PSX · (TLB\/MMU|Cache) · /);
    assert.deepEqual(listed.summary, entry.summary);
    assert.equal(listed.keywords, entry.keywords);
  }

  const output = execFileSync(process.execPath, [join(ROOT, 'scripts', 'check-rom-catalog.mjs')], { encoding: 'utf8' });
  assert.match(output, /ROM catalog OK: 320 files in tests\/roms\/ \+ tests\/psx\/bins\/ \+ tests\/psx\/programs\/ = 320 catalog entries \(113 NES, 83 GB, 23 SMS\/GG, 101 PSX\), 0 missing, 0 extra\./);

  const script = readFileSync(join(ROOT, 'scripts', 'check-rom-catalog.mjs'), 'utf8');
  assert.ok(!script.includes('CORE_ONLY_PSX_PROGRAMS'));
  assert.ok(!script.includes('CORE_ONLY_CDROM_PROGRAMS'));
  assert.ok(!script.includes('SPU_ONLY_TEST_PROGRAMS'));
  assert.ok(!script.includes('PSX_GTE_PATHS'));
  assert.ok(!script.includes('includeCoreGte'));
  assert.ok(!script.includes('PSX_GTE_GPU_CATALOG'));
  assert.ok(!script.includes('includeGteGpu'));
  assert.ok(!script.includes('PSX_GTE_CATALOG'));
  assert.ok(!script.includes('gte-catalog.js'));
  assert.ok(!script.includes('PSX_MMU_CACHE_CATALOG'));
  assert.ok(!script.includes('PSX_MMU_CACHE_PATHS'));
  assert.ok(!script.includes('includeMmuCache'));
});
