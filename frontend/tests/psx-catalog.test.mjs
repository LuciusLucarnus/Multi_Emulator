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
const PSX_PROGRAMS = [
  'gpu-fill.hex',
  'gpu-line.hex',
  'gpu-rect.hex',
  'gpu-tri-flat.hex',
  'gpu-tri-gouraud.hex',
  'gpu-sprite-textured.hex',
  'gpu-mask.hex',
  'dma-block.hex',
  'dma-linked-list.hex',
];

test('round 32/33: 14 PSX test programs are catalog entries with DE/EN labels, keywords and summaries', () => {
  assert.deepEqual(ROM_GROUPS, ['nes', 'gb', 'sms', 'psx']);
  assert.equal(GROUP_LABEL_KEYS.psx, 'romPicker.groupPsx');
  assert.equal(FILTER_LABEL_KEYS.psx, 'romPicker.filterPsx');
  assert.deepEqual(groupCounts(ROM_CATALOG), { all: 233, nes: 113, gb: 83, sms: 23, psx: 14 });
  assert.deepEqual(accuracyCounts(ROM_CATALOG), { all: 233, exact: 183, partial: 48, undetermined: 2, approximate: 0 });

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

  for (const file of PSX_PROGRAMS) {
    const entry = catalogEntry(file);
    assert.ok(entry, `${file} in catalog`);
    assert.equal(entry.group, 'psx');
    assert.equal(entry.path, `psx/programs/${file}`);
    assert.match(entry.de, /^PSX · /);
    assert.match(entry.en, /^PSX · /);
    assert.match(entry.keywords, /psx ps1 playstation/);
    assert.match(entry.keywords, /round 39/);
    assert.match(entry.keywords, /r39/);
    assert.ok(entry.summary?.de && entry.summary?.en, `${file} has DE and EN summary`);
    assert.notEqual(entry.summary.de, entry.summary.en, `${file} has separate DE and EN summaries`);
    assert.equal(catalogSummary(file, 'de'), entry.summary.de);
    assert.equal(catalogSummary(file, 'en'), entry.summary.en);
    assert.equal(romAccuracy(entry), 'exact');
  }

  const psx = filterRomCatalog(ROM_CATALOG, { filter: 'psx' });
  assert.equal(psx.matches, 14);
  assert.deepEqual(psx.groups.map((g) => g.id), ['psx']);
  assert.deepEqual(psx.groups[0].entries.map((e) => e.file).sort(), [...PSX_FILES, ...PSX_PROGRAMS].sort());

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

  // Round 33 program search words (GPU/DMA, DE and EN).
  const psxFilesFor = (query) => (filterRomCatalog(ROM_CATALOG, { query }).groups.find((g) => g.id === 'psx')?.entries ?? [])
    .map((e) => e.file).sort();
  assert.deepEqual(psxFilesFor('dma'), ['dma-block.hex', 'dma-linked-list.hex']);
  assert.equal(psxFilesFor('gpu').length, 9);
  assert.equal(psxFilesFor('round 39').length, 9);
  assert.equal(psxFilesFor('r39').length, 9);
  assert.deepEqual(psxFilesFor('clut'), ['gpu-sprite-textured.hex']);
  assert.deepEqual(psxFilesFor('top-left'), ['gpu-tri-flat.hex']);
  assert.deepEqual(psxFilesFor('dither'), ['gpu-line.hex', 'gpu-tri-gouraud.hex']);
  assert.deepEqual(psxFilesFor('otc'), ['dma-linked-list.hex']);
  assert.deepEqual(psxFilesFor('pbw'), ['gpu-fill.hex', 'gpu-mask.hex']);
  assert.deepEqual(psxFilesFor('linked list'), ['dma-linked-list.hex']);
  check('fill-rect', 'gpu-fill.hex');
  check('ordering-table', 'dma-linked-list.hex');
});

test('round 32/33: PSX search terms return no false positives and the checker counts 233 = 233', () => {
  const exceptions = filterRomCatalog(ROM_CATALOG, { query: 'syscall' });
  assert.deepEqual(exceptions.groups.find((g) => g.id === 'psx')?.entries.map((e) => e.file), ['exceptions.hex']);
  const arith = filterRomCatalog(ROM_CATALOG, { query: 'arithmetic overflow' });
  assert.ok(arith.groups.find((g) => g.id === 'psx')?.entries.some((e) => e.file === 'exceptions.hex'));
  const alu = filterRomCatalog(ROM_CATALOG, { query: 'addu' });
  assert.deepEqual(alu.groups.find((g) => g.id === 'psx')?.entries.map((e) => e.file), ['alu.hex']);

  const result = checkRomCatalog();
  assert.equal(result.ok, true);
  assert.equal(result.files.length, 233);
  assert.equal(result.listed.length, 233);
  assert.deepEqual(result.counts, { nes: 113, gb: 83, sms: 23, psx: 14 });
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.extra, []);
  assert.deepEqual(result.duplicates, []);
  for (const file of PSX_FILES) assert.ok(result.files.includes(`psx/${file}`), `psx/${file} checked`);
  for (const file of PSX_PROGRAMS) assert.ok(result.files.includes(`psx/programs/${file}`), `psx/programs/${file} checked`);
});

test('round 33: catalog paths, picker routing, build copy and notice markup cover the program folder', () => {
  assert.equal(catalogEntry('gpu-fill.hex')?.path, 'psx/programs/gpu-fill.hex');
  assert.equal(catalogEntry('alu.hex')?.path, 'psx/alu.hex');
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes("entry.path.startsWith('psx/programs/')"), 'picker routes psx/programs/ entries to tests/psx/programs/');
  assert.ok(app.includes("isPsxProgram ? 'programs/' : 'bins/'"), 'picker chooses programs/ or bins/');
  const build = readFileSync(new URL('../../scripts/build.js', import.meta.url), 'utf8');
  assert.ok(build.includes("['tests/psx/programs', 'tests/psx/programs']"), 'build copies tests/psx/programs');
  assert.ok(build.includes("source !== 'tests/psx/programs'"), 'build filter keeps the programs folder');
});

test('round 32/33 i18n: PSX picker, notice, FPS hint and ROM-info keys exist in DE and EN as ℹ notes, never ⚠', () => {
  const keys = [
    'psx.notice',
    'psx.fpsHint',
    'romPicker.filterPsx',
    'romPicker.groupPsx',
    'romInfo.psxFacts',
    'romInfo.psxGpuNote',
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
    // GPU and DMA now work and appear as present, not in the missing list.
    assert.match(t(lang, 'psx.notice'), /GPU, DMA\)/, `${lang} notice names GPU and DMA as present`);
    for (const term of ['CD', 'SPU', 'INTC']) {
      assert.ok(t(lang, 'romInfo.psxLimits').includes(term), `${lang} romInfo limits name ${term}`);
    }
    for (const pattern of [/Timer|timer/, /Controller|controller/, /BIOS/]) {
      assert.match(t(lang, 'psx.notice'), pattern, `${lang} notice names ${pattern}`);
      assert.match(t(lang, 'romInfo.psxLimits'), pattern, `${lang} romInfo limits name ${pattern}`);
    }
    assert.match(t(lang, 'romInfo.psxLimits'), /^(Hinweis|Note) /, `${lang} romInfo limits are an ℹ note`);
    assert.doesNotMatch(t(lang, 'romInfo.psxLimits'), /GPU|DMA/, `${lang} limits no longer list GPU/DMA as missing`);
    assert.match(t(lang, 'romInfo.psxFacts'), /GPU/, `${lang} facts list GPU`);
    assert.match(t(lang, 'romInfo.psxFacts'), /DMA/, `${lang} facts list DMA`);
    assert.match(t(lang, 'romInfo.psxGpuNote'), /GPU/, `${lang} GPU note names GPU`);
    assert.match(t(lang, 'romInfo.psxGpuNote'), /1 MiB VRAM/, `${lang} GPU note names VRAM`);
    assert.doesNotMatch(t(lang, 'romInfo.psxFacts'), /⚠/);
    assert.doesNotMatch(t(lang, 'romInfo.psxGpuNote'), /⚠/);
    assert.doesNotMatch(t(lang, 'romInfo.psxLimits'), /⚠/);
    assert.doesNotMatch(t(lang, 'romInfo.psxNotProgram'), /⚠/);
    assert.match(t(lang, 'romInfo.psxNotProgram'), /BIOS/i);
    assert.match(t(lang, 'psx.fpsHint'), /\{fps\}/);
    assert.match(t(lang, 'psx.fpsHint'), /60 fps/);
  }
  assert.equal(t('de', 'romPicker.filterPsx'), 'PSX');
  assert.equal(t('en', 'romPicker.filterPsx'), 'PSX');
  assert.equal(t('de', 'romPicker.groupPsx'), 'PlayStation (PSX)');
  assert.equal(t('en', 'romPicker.groupPsx'), 'PlayStation (PSX)');

  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('id="psx-notice"'), 'PSX notice element present');
  assert.match(html, /id="psx-notice-text"[^>]*data-i18n="psx\.notice"/);
  assert.match(html, /id="psx-fps-hint"[^>]*hidden/);
  assert.ok(html.includes('Alle 233 Testprogramme'), 'picker fallback count is current');
});
