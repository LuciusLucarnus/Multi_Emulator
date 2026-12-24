import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { ROM_CATALOG, catalogEntry, catalogSummary } from '../src/rom-catalog.js';
import {
  ROM_GROUPS,
  FILTER_LABEL_KEYS,
  GROUP_LABEL_KEYS,
  groupCounts,
  accuracyCounts,
  filterRomCatalog,
  romAccuracy,
} from '../src/rom-picker.js';
import { STRINGS, t } from '../src/i18n.js';
import { checkRomCatalog } from '../../scripts/check-rom-catalog.mjs';

const PSX_FILES = ['alu.hex', 'branches.hex', 'loaddelay.hex', 'muldiv.hex', 'exceptions.hex'];

test('round 32: five PSX test programs are catalog entries with DE/EN labels, keywords and summaries', () => {
  assert.deepEqual(ROM_GROUPS, ['nes', 'gb', 'sms', 'psx']);
  assert.equal(GROUP_LABEL_KEYS.psx, 'romPicker.groupPsx');
  assert.equal(FILTER_LABEL_KEYS.psx, 'romPicker.filterPsx');
  assert.deepEqual(groupCounts(ROM_CATALOG), { all: 224, nes: 113, gb: 83, sms: 23, psx: 5 });
  assert.deepEqual(accuracyCounts(ROM_CATALOG), { all: 224, exact: 174, partial: 48, undetermined: 2, approximate: 0 });

  for (const file of PSX_FILES) {
    const entry = catalogEntry(file);
    assert.ok(entry, `${file} in catalog`);
    assert.equal(entry.group, 'psx');
    assert.equal(entry.path, `psx/${file}`);
    assert.match(entry.de, /^PSX · /);
    assert.match(entry.en, /^PSX · /);
    assert.match(entry.keywords, /psx/);
    assert.match(entry.keywords, /r3000a/);
    assert.match(entry.keywords, /round 38/);
    assert.ok(entry.summary?.de && entry.summary?.en, `${file} has DE and EN summary`);
    assert.notEqual(entry.summary.de, entry.summary.en, `${file} has separate DE and EN summaries`);
    assert.equal(catalogSummary(file, 'de'), entry.summary.de);
    assert.equal(catalogSummary(file, 'en'), entry.summary.en);
    assert.equal(romAccuracy(entry), 'exact');
  }

  const psx = filterRomCatalog(ROM_CATALOG, { filter: 'psx' });
  assert.equal(psx.matches, 5);
  assert.deepEqual(psx.groups.map((g) => g.id), ['psx']);
  assert.deepEqual(psx.groups[0].entries.map((e) => e.file).sort(), [...PSX_FILES].sort());

  // Search terms: file name, system aliases, topic keywords and summary words in DE and EN.
  for (const query of ['alu', 'playstation', 'ps1', 'r3000a', 'mips', 'round 38', 'r38']) {
    const hits = filterRomCatalog(ROM_CATALOG, { query });
    assert.ok(hits.groups.find((g) => g.id === 'psx')?.entries.length >= 1, `query "${query}" finds PSX entries`);
  }
  const check = (query, file) => {
    const hits = filterRomCatalog(ROM_CATALOG, { query });
    const group = hits.groups.find((g) => g.id === 'psx');
    assert.ok(group && group.entries.some((e) => e.file === file), `query "${query}" finds ${file}`);
  };
  check('delay slot', 'loaddelay.hex');
  check('load delay slot', 'loaddelay.hex');
  check('load-abbruch', 'loaddelay.hex');
  check('branch delay slots', 'branches.hex');
  check('multu', 'muldiv.hex');
  check('division durch null', 'muldiv.hex');
  check('syscall', 'exceptions.hex');
});

test('round 32: PSX search terms return no false positives and the checker counts 224 = 224', () => {
  const exceptions = filterRomCatalog(ROM_CATALOG, { query: 'syscall' });
  assert.deepEqual(exceptions.groups.find((g) => g.id === 'psx')?.entries.map((e) => e.file), ['exceptions.hex']);
  const arith = filterRomCatalog(ROM_CATALOG, { query: 'arithmetic overflow' });
  assert.ok(arith.groups.find((g) => g.id === 'psx')?.entries.some((e) => e.file === 'exceptions.hex'));
  const alu = filterRomCatalog(ROM_CATALOG, { query: 'addu' });
  assert.deepEqual(alu.groups.find((g) => g.id === 'psx')?.entries.map((e) => e.file), ['alu.hex']);

  const result = checkRomCatalog();
  assert.equal(result.ok, true);
  assert.equal(result.files.length, 224);
  assert.equal(result.listed.length, 224);
  assert.deepEqual(result.counts, { nes: 113, gb: 83, sms: 23, psx: 5 });
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.extra, []);
  assert.deepEqual(result.duplicates, []);
  for (const file of PSX_FILES) assert.ok(result.files.includes(`psx/${file}`), `psx/${file} checked`);
});

test('round 32 i18n: PSX picker, notice and ROM-info keys exist in DE and EN as ℹ notes, never ⚠', () => {
  const keys = [
    'psx.notice',
    'romPicker.filterPsx',
    'romPicker.groupPsx',
    'romInfo.psxFacts',
    'romInfo.psxLimits',
    'romInfo.psxNotProgram',
  ];
  for (const key of keys) {
    assert.ok(STRINGS.de[key], `${key} in DE`);
    assert.ok(STRINGS.en[key], `${key} in EN`);
  }
  assert.doesNotMatch(t('de', 'psx.notice'), /⚠/);
  assert.doesNotMatch(t('en', 'psx.notice'), /⚠/);
  assert.match(t('de', 'psx.notice'), /^ℹ /);
  assert.match(t('en', 'psx.notice'), /^ℹ /);
  for (const lang of ['de', 'en']) {
    for (const term of ['GPU', 'CD', 'SPU', 'DMA', 'INTC']) {
      assert.ok(t(lang, 'psx.notice').includes(term), `${lang} notice names ${term}`);
      assert.ok(t(lang, 'romInfo.psxLimits').includes(term), `${lang} romInfo limits name ${term}`);
    }
    assert.match(t(lang, 'psx.notice'), /Timer|timer/, `${lang} notice names the timer`);
    assert.match(t(lang, 'romInfo.psxLimits'), /Timer|timer/, `${lang} romInfo limits name the timer`);
    assert.doesNotMatch(t(lang, 'romInfo.psxFacts'), /⚠/);
    assert.doesNotMatch(t(lang, 'romInfo.psxLimits'), /⚠/);
    assert.doesNotMatch(t(lang, 'romInfo.psxNotProgram'), /⚠/);
    assert.match(t(lang, 'romInfo.psxNotProgram'), /BIOS/i);
    assert.match(t(lang, 'romInfo.psxLimits'), /Hinweis|Note/);
  }
  assert.equal(t('de', 'romPicker.filterPsx'), 'PSX');
  assert.equal(t('en', 'romPicker.filterPsx'), 'PSX');
  assert.equal(t('de', 'romPicker.groupPsx'), 'PlayStation (PSX)');
  assert.equal(t('en', 'romPicker.groupPsx'), 'PlayStation (PSX)');

  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('id="psx-notice"'), 'PSX notice element present');
  assert.match(html, /id="psx-notice"[^>]*data-i18n="psx\.notice"[^>]*hidden/);
  assert.ok(html.includes('Alle 224 Testprogramme'), 'picker fallback count is current');
});
