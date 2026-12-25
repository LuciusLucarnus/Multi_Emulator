import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROM_CATALOG } from '../../frontend/src/rom-catalog.js';
import { ROM_TOPICS, TOPIC_LABEL_KEYS, filterRomCatalog, groupCounts, accuracyCounts } from '../../frontend/src/rom-picker.js';
import { STRINGS } from '../../frontend/src/i18n.js';
import { PSX_GTE_CATALOG } from '../../systems/psx/tools/gte-catalog.js';
import { ROUND43_TEST_SOURCES } from '../../systems/psx/tools/psx-gte-test-bins.js';
import { checkRomCatalog } from '../../scripts/check-rom-catalog.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('Round 43 GTE core catalog: 26 unique entries with DE/EN labels, keywords, summaries and topic gte', () => {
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

test('Round 37 frontend catalog: the 26 GTE programs are in ROM_CATALOG with topic gte and DE/EN texts', () => {
  const gte = ROM_CATALOG.filter((entry) => entry.topic === 'gte');
  assert.equal(gte.length, 26);
  assert.deepEqual(gte.map((entry) => entry.file).sort(), PSX_GTE_CATALOG.map((entry) => entry.file).sort());
  assert.equal(ROM_CATALOG.length, 298);
  assert.deepEqual(groupCounts(ROM_CATALOG), { all: 298, nes: 113, gb: 83, sms: 23, psx: 79 });
  assert.deepEqual(accuracyCounts(ROM_CATALOG), { all: 298, exact: 248, partial: 48, undetermined: 2, approximate: 0 });
  assert.ok(ROM_TOPICS.includes('gte'));
  assert.equal(TOPIC_LABEL_KEYS.gte, 'romPicker.topicGte');
  assert.equal(STRINGS.de['romPicker.topicGte'], 'Grafik/Vektorrechnung');
  assert.equal(STRINGS.en['romPicker.topicGte'], 'Graphics/Vector math');
  for (const entry of gte) {
    assert.equal(entry.group, 'psx');
    assert.equal(entry.path, `psx/programs/${entry.file}`);
    assert.ok(existsSync(join(ROOT, 'tests', entry.path)), `${entry.path} exists`);
    assert.match(entry.de, /^PSX · Grafik\/Vektorrechnung · /);
    assert.match(entry.en, /^PSX · Graphics\/Vector math · /);
    assert.match(entry.keywords, /\bgte\b/);
    assert.match(entry.keywords, /cop2/);
    assert.match(entry.keywords, /round 43/);
    assert.match(entry.keywords, /r43/);
    assert.ok(entry.summary?.de && entry.summary?.en, `${entry.file} has DE and EN summary`);
    assert.notEqual(entry.summary.de, entry.summary.en);
    assert.doesNotMatch(entry.summary.de, /R41-Test-Image|keine CD-Images/);
    assert.doesNotMatch(entry.summary.en, /R41 test image|no CD images/);
  }
  const sorted = gte.map((entry) => entry.file).sort();
  const psxFilesFor = (query) => (filterRomCatalog(ROM_CATALOG, { query }).groups.find((group) => group.id === 'psx')?.entries ?? [])
    .map((entry) => entry.file).sort();
  assert.deepEqual(psxFilesFor('r43'), sorted);
  assert.deepEqual(psxFilesFor('round 43'), sorted);
  assert.deepEqual(psxFilesFor('grafik/vektorrechnung'), sorted);
  assert.deepEqual(psxFilesFor('vector math'), sorted);
  assert.deepEqual(psxFilesFor('cop2'), sorted);
  assert.equal(filterRomCatalog(ROM_CATALOG, { filter: 'psx' }).matches, 79);
});

test('Round 45 catalog check: default frontend comparison stays 298 = 298 (79 PSX); CLI includes the 17 GTE->GPU programs and reports 315 = 315 (96 PSX)', () => {
  const base = checkRomCatalog();
  assert.equal(base.ok, true, JSON.stringify({ missing: base.missing, extra: base.extra, duplicates: base.duplicates }));
  assert.equal(base.files.length, 298);
  assert.equal(base.listed.length, 298);
  assert.deepEqual(base.counts, { nes: 113, gb: 83, sms: 23, psx: 79 });
  assert.deepEqual(base.missing, []);
  assert.deepEqual(base.extra, []);
  assert.deepEqual(base.duplicates, []);
  assert.equal(base.files.filter((file) => file.startsWith('psx/programs/gte-')).length, 26);
  for (const entry of PSX_GTE_CATALOG) assert.ok(base.files.includes(entry.path), `${entry.path} checked`);

  const cli = checkRomCatalog({ includeGteGpu: true });
  assert.equal(cli.ok, true, JSON.stringify({ missing: cli.missing, extra: cli.extra, duplicates: cli.duplicates }));
  assert.equal(cli.files.length, 315);
  assert.equal(cli.listed.length, 315);
  assert.deepEqual(cli.counts, { nes: 113, gb: 83, sms: 23, psx: 96 });
  assert.equal(cli.files.filter((file) => file.startsWith('psx/programs/3d-')).length, 17);

  const output = execFileSync(process.execPath, [join(ROOT, 'scripts', 'check-rom-catalog.mjs')], { encoding: 'utf8' });
  assert.match(output, /ROM catalog OK: 315 files in tests\/roms\/ \+ tests\/psx\/bins\/ \+ tests\/psx\/programs\/ = 315 catalog entries \(113 NES, 83 GB, 23 SMS\/GG, 96 PSX\), 0 missing, 0 extra\./);
  assert.doesNotMatch(output, /core GTE programs/);

  const script = readFileSync(join(ROOT, 'scripts', 'check-rom-catalog.mjs'), 'utf8');
  assert.ok(!script.includes('includeCoreGte'));
  assert.ok(!script.includes('PSX_GTE_PATHS'));
  assert.ok(script.includes('PSX_GTE_GPU_CATALOG'));
  assert.ok(script.includes('includeGteGpu'));
  assert.ok(!script.includes('includeCoreGte'));
});
