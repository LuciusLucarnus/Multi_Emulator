import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROM_CATALOG } from '../../frontend/src/rom-catalog.js';
import { PSX_GTE_CATALOG } from '../../systems/psx/tools/gte-catalog.js';
import { ROUND43_TEST_SOURCES } from '../../systems/psx/tools/psx-gte-test-bins.js';
import { checkRomCatalog } from '../../scripts/check-rom-catalog.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('Round 43 GTE catalog supplement: 26 unique entries with DE/EN labels, keywords, summaries and topic gte', () => {
  assert.equal(PSX_GTE_CATALOG.length, 26);
  assert.deepEqual(
    PSX_GTE_CATALOG.map((entry) => entry.file).sort(),
    Object.keys(ROUND43_TEST_SOURCES).sort(),
  );
  const seen = new Set();
  for (const entry of PSX_GTE_CATALOG) {
    assert.equal(entry.group, 'psx');
    assert.equal(entry.path, `psx/programs/${entry.file}`);
    assert.ok(!seen.has(entry.path), `${entry.path} unique`);
    seen.add(entry.path);
    assert.ok(existsSync(join(ROOT, 'tests', entry.path)), `${entry.path} exists`);
    assert.match(entry.de, /^PSX · GTE · /);
    assert.match(entry.en, /^PSX · GTE · /);
    assert.ok(entry.de.length > 20 && entry.en.length > 20);
    assert.ok(entry.keywords.startsWith('psx ps1 playstation gte cop2 geometry transformation engine '));
    assert.match(entry.keywords, /round 43/);
    assert.match(entry.keywords, /r43/);
    assert.equal(typeof entry.summary?.de, 'string');
    assert.equal(typeof entry.summary?.en, 'string');
    assert.notEqual(entry.summary.de, entry.summary.en);
    assert.equal(entry.topic, 'gte');
  }
});

test('Round 43 catalog check: default stays 248 (frontend), core CLI counts 274 = 274 with GTE supplement', () => {
  const base = checkRomCatalog();
  assert.equal(base.ok, true);
  assert.equal(base.files.length, 248);
  assert.equal(base.listed.length, 248);
  assert.deepEqual(base.counts, { nes: 113, gb: 83, sms: 23, psx: 29 });
  assert.ok(!base.files.some((file) => file.includes('/gte-')));

  const core = checkRomCatalog({
    catalog: [...ROM_CATALOG, ...PSX_GTE_CATALOG],
    includeCoreGte: true,
  });
  assert.equal(core.ok, true, JSON.stringify({ missing: core.missing, extra: core.extra, duplicates: core.duplicates }));
  assert.equal(core.files.length, 274);
  assert.equal(core.listed.length, 274);
  assert.deepEqual(core.counts, { nes: 113, gb: 83, sms: 23, psx: 55 });
  assert.deepEqual(core.missing, []);
  assert.deepEqual(core.extra, []);
  assert.deepEqual(core.duplicates, []);
  assert.equal(core.files.filter((file) => file.startsWith('psx/programs/gte-')).length, 26);

  const output = execFileSync(process.execPath, [join(ROOT, 'scripts', 'check-rom-catalog.mjs')], { encoding: 'utf8' });
  assert.match(output, /ROM catalog OK: 274 files .* 26 core GTE programs\) = 274 catalog entries \(113 NES, 83 GB, 23 SMS\/GG, 55 PSX\), 0 missing, 0 extra\./);
});
