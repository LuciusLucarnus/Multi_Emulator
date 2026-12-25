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
const PSX_PROGRAMS_R39 = [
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
const PSX_PROGRAMS_R40 = [
  'timer-compare-irq.hex',
  'timer-repeat-off.hex',
  'intc-ack.hex',
  'pad-query.hex',
];
const PSX_PROGRAMS = [...PSX_PROGRAMS_R39, ...PSX_PROGRAMS_R40];

test('round 32/33/34: 18 PSX test programs are catalog entries with DE/EN labels, keywords and summaries', () => {
  assert.deepEqual(ROM_GROUPS, ['nes', 'gb', 'sms', 'psx']);
  assert.equal(GROUP_LABEL_KEYS.psx, 'romPicker.groupPsx');
  assert.equal(FILTER_LABEL_KEYS.psx, 'romPicker.filterPsx');
  assert.deepEqual(groupCounts(ROM_CATALOG), { all: 237, nes: 113, gb: 83, sms: 23, psx: 18 });
  assert.deepEqual(accuracyCounts(ROM_CATALOG), { all: 237, exact: 187, partial: 48, undetermined: 2, approximate: 0 });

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

  for (const file of [...PSX_PROGRAMS_R39, ...PSX_PROGRAMS_R40]) {
    const entry = catalogEntry(file);
    assert.ok(entry, `${file} in catalog`);
    assert.equal(entry.group, 'psx');
    assert.equal(entry.path, `psx/programs/${file}`);
    assert.match(entry.de, /^PSX · /);
    assert.match(entry.en, /^PSX · /);
    assert.match(entry.keywords, /psx ps1 playstation/);
    assert.ok(entry.summary?.de && entry.summary?.en, `${file} has DE and EN summary`);
    assert.notEqual(entry.summary.de, entry.summary.en, `${file} has separate DE and EN summaries`);
    assert.equal(catalogSummary(file, 'de'), entry.summary.de);
    assert.equal(catalogSummary(file, 'en'), entry.summary.en);
    assert.equal(romAccuracy(entry), 'exact');
  }
  for (const file of PSX_PROGRAMS_R39) {
    const entry = catalogEntry(file);
    assert.match(entry.keywords, /round 39/);
    assert.match(entry.keywords, /r39/);
  }
  for (const file of PSX_PROGRAMS_R40) {
    const entry = catalogEntry(file);
    assert.match(entry.keywords, /round 40/);
    assert.match(entry.keywords, /r40/);
  }

  const psx = filterRomCatalog(ROM_CATALOG, { filter: 'psx' });
  assert.equal(psx.matches, 18);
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

  // Round 34 timer/INTC/pad program search words (DE and EN).
  assert.equal(psxFilesFor('r40').length, 4);
  for (const file of PSX_PROGRAMS_R40) check('round 40', file);
  check('timer-compare-irq', 'timer-compare-irq.hex');
  check('equf', 'timer-compare-irq.hex');
  check('zret', 'timer-compare-irq.hex');
  check('root counter', 'timer-compare-irq.hex');
  check('timer-repeat-off', 'timer-repeat-off.hex');
  check('one-shot', 'timer-repeat-off.hex');
  check('bleibt der timer still', 'timer-repeat-off.hex');
  check('stays silent', 'timer-repeat-off.hex');
  check('intc-ack', 'intc-ack.hex');
  check('write-1-no-change', 'intc-ack.hex');
  check('i_stat', 'intc-ack.hex');
  check('i_mask', 'intc-ack.hex');
  check('handler', 'intc-ack.hex');
  check('pad-query', 'pad-query.hex');
  check('digital pad', 'pad-query.hex');
  check('5a41', 'pad-query.hex');
  check('select-gate', 'pad-query.hex');
  check('select gate', 'pad-query.hex');
  assert.deepEqual(psxFilesFor('dma'), ['dma-block.hex', 'dma-linked-list.hex']);
  assert.equal(psxFilesFor('gpu').length, 9);
});

test('round 32/33/34: PSX search terms return no false positives and the checker counts 237 = 237', () => {
  const exceptions = filterRomCatalog(ROM_CATALOG, { query: 'syscall' });
  assert.deepEqual(exceptions.groups.find((g) => g.id === 'psx')?.entries.map((e) => e.file), ['exceptions.hex']);
  const arith = filterRomCatalog(ROM_CATALOG, { query: 'arithmetic overflow' });
  assert.ok(arith.groups.find((g) => g.id === 'psx')?.entries.some((e) => e.file === 'exceptions.hex'));
  const alu = filterRomCatalog(ROM_CATALOG, { query: 'addu' });
  assert.deepEqual(alu.groups.find((g) => g.id === 'psx')?.entries.map((e) => e.file), ['alu.hex']);

  const result = checkRomCatalog();
  assert.equal(result.ok, true);
  assert.equal(result.files.length, 237);
  assert.equal(result.listed.length, 237);
  assert.deepEqual(result.counts, { nes: 113, gb: 83, sms: 23, psx: 18 });
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.extra, []);
  assert.deepEqual(result.duplicates, []);
  for (const file of PSX_FILES) assert.ok(result.files.includes(`psx/${file}`), `psx/${file} checked`);
  for (const file of PSX_PROGRAMS) assert.ok(result.files.includes(`psx/programs/${file}`), `psx/programs/${file} checked`);
  const script = readFileSync(new URL('../../scripts/check-rom-catalog.mjs', import.meta.url), 'utf8');
  assert.ok(!script.includes('CORE_ONLY_PSX_PROGRAMS'), 'round-40 exception is removed from the frontend check');
  assert.ok(!result.files.includes('x') && result.ok, 'all 13 programs are checked directly');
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
    'romInfo.psxTimerNote',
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
    // GPU, DMA, timers, INTC and controller now work and appear as present.
    assert.match(t(lang, 'psx.notice'), /GPU/, `${lang} notice names GPU as present`);
    assert.match(t(lang, 'psx.notice'), /DMA/, `${lang} notice names DMA as present`);
    assert.match(t(lang, 'psx.notice'), /Timer|timer/, `${lang} notice names timers as present`);
    assert.match(t(lang, 'psx.notice'), /INTC/, `${lang} notice names INTC as present`);
    assert.match(t(lang, 'psx.notice'), /Controller|controller/, `${lang} notice names controller as present`);
    for (const term of ['CD', 'SPU', 'GTE', 'MMU/TLB']) {
      assert.ok(t(lang, 'romInfo.psxLimits').includes(term), `${lang} romInfo limits name ${term}`);
      assert.ok(t(lang, 'psx.notice').includes(term), `${lang} notice names ${term} as missing`);
    }
    assert.match(t(lang, 'romInfo.psxLimits'), /Cache|cache/);
    assert.match(t(lang, 'psx.notice'), /Cache|cache/);
    assert.match(t(lang, 'romInfo.psxLimits'), /BIOS/, `${lang} romInfo limits name BIOS`);
    assert.match(t(lang, 'psx.notice'), /BIOS/);
    assert.match(t(lang, 'romInfo.psxLimits'), /^(Hinweis|Note) /, `${lang} romInfo limits are an ℹ note`);
    assert.doesNotMatch(t(lang, 'romInfo.psxLimits'), /GPU|DMA|\bTimer\b|INTC|\bController\b/, `${lang} limits no longer list GPU/DMA/timer/INTC/controller as missing`);
    assert.match(t(lang, 'romInfo.psxFacts'), /GPU/, `${lang} facts list GPU`);
    assert.match(t(lang, 'romInfo.psxFacts'), /DMA/, `${lang} facts list DMA`);
    assert.match(t(lang, 'romInfo.psxFacts'), /Timer|timer/, `${lang} facts list timers`);
    assert.match(t(lang, 'romInfo.psxFacts'), /INTC/, `${lang} facts list INTC`);
    assert.match(t(lang, 'romInfo.psxFacts'), /Controller|controller|\bPad\b|digital pad/, `${lang} facts list controller/pad`);
    assert.match(t(lang, 'romInfo.psxFacts'), /SIO0/, `${lang} facts list SIO0`);
    assert.match(t(lang, 'romInfo.psxGpuNote'), /GPU/, `${lang} GPU note names GPU`);
    assert.match(t(lang, 'romInfo.psxGpuNote'), /1 MiB VRAM/, `${lang} GPU note names VRAM`);
    assert.match(t(lang, 'romInfo.psxTimerNote'), /11\/7/);
    assert.match(t(lang, 'romInfo.psxTimerNote'), /2154/);
    assert.match(t(lang, 'romInfo.psxTimerNote'), /100/);
    assert.match(t(lang, 'romInfo.psxTimerNote'), /\.$/);
    assert.equal((t(lang, 'romInfo.psxTimerNote').match(/[.!?](\s|$)/g) || []).length, 1, 'timer assumptions are one sentence');
    for (const key of ['romInfo.psxFacts', 'romInfo.psxGpuNote', 'romInfo.psxTimerNote', 'romInfo.psxLimits', 'romInfo.psxNotProgram']) {
      assert.doesNotMatch(t(lang, key), /⚠/);
    }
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
  assert.ok(html.includes('Alle 237 Testprogramme'), 'picker fallback count is current');
});
