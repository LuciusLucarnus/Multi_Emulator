import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { ROM_CATALOG, FRONTEND_ROM_CATALOG, FRONTEND_CD_IMAGE_CATALOG, catalogEntry, catalogSummary } from '../src/rom-catalog.js';
import {
  ROM_GROUPS,
  FILTER_LABEL_KEYS,
  GROUP_LABEL_KEYS,
  groupCounts,
  accuracyCounts,
  filterRomCatalog,
  filterCdImages,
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
const PSX_PROGRAMS_R41 = [
  'cdrom-commands.hex',
  'cdrom-read-mode1.hex',
  'cdrom-read-form2-whole.hex',
  'cdrom-error-paths.hex',
];
const PSX_PROGRAMS_R42 = [
  'spu-adsr.hex',
  'spu-loop.hex',
  'spu-noise.hex',
  'spu-pitch.hex',
  'spu-reverb.hex',
  'spu-transfer.hex',
  'spu-irq.hex',
];
const PSX_PROGRAMS_R43 = [
  'gte-avsz.hex', 'gte-cc.hex', 'gte-cdp.hex', 'gte-cycles.hex', 'gte-dcpl.hex', 'gte-divide.hex',
  'gte-dpcs.hex', 'gte-dpct.hex', 'gte-flags.hex', 'gte-gpf.hex', 'gte-gpl.hex', 'gte-intpl.hex',
  'gte-mvmva-invalid.hex', 'gte-mvmva.hex', 'gte-nccs.hex', 'gte-ncct.hex', 'gte-ncds.hex', 'gte-ncdt.hex',
  'gte-nclip.hex', 'gte-ncs.hex', 'gte-nct.hex', 'gte-op.hex', 'gte-registers.hex', 'gte-rtps.hex',
  'gte-rtpt.hex', 'gte-sqr.hex',
];
const PSX_PROGRAMS_R44 = [
  'tlb-registers.hex', 'tlb-probe.hex', 'tlb-random.hex', 'tlb-map-ram.hex', 'tlb-map-pair.hex', 'tlb-page-mask.hex',
  'tlb-context.hex', 'tlb-exception-refill.hex', 'tlb-exception-invalid.hex', 'tlb-exception-modified.hex',
  'tlb-exception-delay.hex', 'kseg-access.hex', 'memory-ram-mirror.hex', 'memory-scratchpad.hex',
  'memory-hw-register.hex', 'memory-bios.hex', 'memory-expansion.hex', 'memory-unmapped.hex',
  'cache-control.hex', 'cache-icache.hex', 'cache-isolate.hex', 'cache-tag-flush.hex', 'cache-dcache.hex',
  'cache-fill-sideeffect.hex',
];
const PSX_PROGRAMS_R45 = [
  '3d-flat.hex', '3d-flat-quad.hex', '3d-gouraud.hex', '3d-gouraud-quad.hex',
  '3d-textured.hex', '3d-textured-quad.hex', '3d-textured-gouraud.hex', '3d-textured-gouraud-quad.hex',
  '3d-mac-ir.hex', '3d-clip.hex', '3d-offscreen.hex', '3d-backface.hex', '3d-degenerate.hex',
  '3d-divide.hex', '3d-wrong-tpage.hex', '3d-order-ot.hex', '3d-cube.hex',
];
const PSX_PROGRAMS = [...PSX_PROGRAMS_R39, ...PSX_PROGRAMS_R40, ...PSX_PROGRAMS_R41, ...PSX_PROGRAMS_R42, ...PSX_PROGRAMS_R43, ...PSX_PROGRAMS_R44, ...PSX_PROGRAMS_R45];

test('round 32/33/34/35/36/37/38/39: 96 PSX test programs are catalog entries with DE/EN labels, keywords and summaries', () => {
  assert.deepEqual(ROM_GROUPS, ['nes', 'gb', 'sms', 'psx']);
  assert.equal(GROUP_LABEL_KEYS.psx, 'romPicker.groupPsx');
  assert.equal(FILTER_LABEL_KEYS.psx, 'romPicker.filterPsx');
  assert.deepEqual(groupCounts(ROM_CATALOG), { all: 315, nes: 113, gb: 83, sms: 23, psx: 96 });
  assert.deepEqual(accuracyCounts(ROM_CATALOG), { all: 315, exact: 265, partial: 48, undetermined: 2, approximate: 0 });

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
  for (const file of PSX_PROGRAMS_R41) {
    const entry = catalogEntry(file);
    assert.match(entry.keywords, /round 41/);
    assert.match(entry.keywords, /r41/);
    assert.match(entry.keywords, /image/);
    assert.match(entry.summary.de, /R41-Test-Image/);
    assert.match(entry.summary.en, /R41 test image/);
    assert.match(entry.summary.de, /das Frontend beim Start aus dem Picker lädt/);
    assert.match(entry.summary.en, /frontend loads at start from the picker/);
  }
  for (const file of PSX_PROGRAMS_R42) {
    const entry = catalogEntry(file);
    assert.match(entry.keywords, /round 42/);
    assert.match(entry.keywords, /r42/);
    assert.match(entry.keywords, /\bspu\b/);
    assert.match(entry.keywords, /audio/);
    assert.equal(entry.topic, 'spu', `${file} is grouped as Audio/SPU`);
    assert.match(entry.de, /^PSX · Audio\/SPU · /);
    assert.match(entry.en, /^PSX · Audio\/SPU · /);
    assert.doesNotMatch(entry.summary.de, /R41-Test-Image|keine CD-Images/);
    assert.doesNotMatch(entry.summary.en, /R41 test image|no CD images/);
  }

  for (const file of PSX_PROGRAMS_R43) {
    const entry = catalogEntry(file);
    assert.match(entry.keywords, /round 43/);
    assert.match(entry.keywords, /r43/);
    assert.match(entry.keywords, /\bgte\b/);
    assert.match(entry.keywords, /cop2/);
    assert.equal(entry.topic, 'gte', `${file} is grouped as Grafik/Vektorrechnung`);
    assert.match(entry.de, /^PSX · Grafik\/Vektorrechnung · /);
    assert.match(entry.en, /^PSX · Graphics\/Vector math · /);
    assert.doesNotMatch(entry.summary.de, /R41-Test-Image|keine CD-Images/);
    assert.doesNotMatch(entry.summary.en, /R41 test image|no CD images/);
  }

  const psx = filterRomCatalog(ROM_CATALOG, { filter: 'psx' });
  assert.equal(psx.matches, 96);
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
  // Round 45/39: the 3D programs also carry the gpu/dma2/clut keywords and match those searches.
  assert.deepEqual(psxFilesFor('dma'), [...['dma-block.hex', 'dma-linked-list.hex', 'spu-transfer.hex'], ...PSX_PROGRAMS_R45].sort());
  assert.equal(psxFilesFor('gpu').length, 26);
  // Token search: round 43 keyword + "39 cycles" summary of gte-ncct also matches "round 39";
  // round 45 keywords match "round" and 3d-offscreen.hex mentions 39 in its summary.
  assert.deepEqual(psxFilesFor('round 39'), [...psxFilesFor('r39'), '3d-offscreen.hex', 'gte-ncct.hex'].sort());
  assert.equal(psxFilesFor('round 39').length, 11);
  assert.equal(psxFilesFor('r39').length, 9);
  assert.deepEqual(psxFilesFor('clut'), ['3d-textured-quad.hex', '3d-textured.hex', '3d-wrong-tpage.hex', 'gpu-sprite-textured.hex']);
  assert.deepEqual(psxFilesFor('top-left'), ['gpu-tri-flat.hex']);
  assert.deepEqual(psxFilesFor('dither'), ['gpu-line.hex', 'gpu-tri-gouraud.hex']);
  assert.deepEqual(psxFilesFor('otc'), ['3d-order-ot.hex', 'dma-linked-list.hex']);
  assert.deepEqual(psxFilesFor('pbw'), ['gpu-fill.hex', 'gpu-mask.hex']);
  assert.deepEqual(psxFilesFor('linked list'), ['3d-order-ot.hex', 'dma-linked-list.hex']);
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
  assert.deepEqual(psxFilesFor('dma'), [...['dma-block.hex', 'dma-linked-list.hex', 'spu-transfer.hex'], ...PSX_PROGRAMS_R45].sort());
  assert.equal(psxFilesFor('gpu').length, 26);

  // Round 35 CD-ROM program search words (DE and EN).
  const r41Sorted = [...PSX_PROGRAMS_R41].sort();
  assert.deepEqual(psxFilesFor('r41'), r41Sorted);
  for (const file of PSX_PROGRAMS_R41) check('round 41', file);
  assert.deepEqual(psxFilesFor('cdrom'), r41Sorted);
  assert.deepEqual(psxFilesFor('cd-rom'), r41Sorted);
  check('cdrom-commands', 'cdrom-commands.hex');
  check('getid', 'cdrom-commands.hex');
  check('getparam', 'cdrom-commands.hex');
  check('test 20h', 'cdrom-commands.hex');
  check('cdrom-read-mode1', 'cdrom-read-mode1.hex');
  check('2048', 'cdrom-read-mode1.hex');
  check('cdrom-read-form2-whole', 'cdrom-read-form2-whole.hex');
  check('918h', 'cdrom-read-form2-whole.hex');
  check('924h', 'cdrom-read-form2-whole.hex');
  check('xa-filter', 'cdrom-read-form2-whole.hex');
  check('cdrom-error-paths', 'cdrom-error-paths.hex');
  check('int5', 'cdrom-error-paths.hex');
  check('cdda', 'cdrom-error-paths.hex');
  check('image-needed', 'cdrom-error-paths.hex');
  check('polycore-r41-cd.img', 'cdrom-error-paths.hex');
  assert.ok(!psxFilesFor('cdrom').includes('pad-query.hex'));

  // Round 36 SPU program search words (DE and EN).
  const r42Sorted = [...PSX_PROGRAMS_R42].sort();
  assert.deepEqual(psxFilesFor('r42'), r42Sorted);
  assert.deepEqual(psxFilesFor('round 42'), r42Sorted);
  assert.deepEqual(psxFilesFor('audio/spu'), r42Sorted);
  assert.deepEqual(psxFilesFor('spu-adsr'), ['spu-adsr.hex']);
  for (const file of PSX_PROGRAMS_R42) check('spu', file);
  check('adsr', 'spu-adsr.hex');
  check('key on', 'spu-adsr.hex');
  check('spu-loop', 'spu-loop.hex');
  check('end+mute', 'spu-loop.hex');
  check('endx', 'spu-loop.hex');
  check('spu-noise', 'spu-noise.hex');
  check('lfsr', 'spu-noise.hex');
  check('non0', 'spu-noise.hex');
  check('spu-pitch', 'spu-pitch.hex');
  check('pmon', 'spu-pitch.hex');
  check('spu-reverb', 'spu-reverb.hex');
  check('hall-preset', 'spu-reverb.hex');
  check('work-area', 'spu-reverb.hex');
  check('spu-transfer', 'spu-transfer.hex');
  check('manualwrite', 'spu-transfer.hex');
  check('overflow', 'spu-transfer.hex');
  check('spu-irq', 'spu-irq.hex');
  check('irq9', 'spu-irq.hex');
  check('irqa', 'spu-irq.hex');
  assert.ok(!psxFilesFor('r42').includes('cdrom-commands.hex'));
  assert.ok(!psxFilesFor('r41').some((file) => file.startsWith('spu-')));

  // Round 43/37 GTE program search words (DE and EN, topic Grafik/Vektorrechnung).
  const r43Sorted = [...PSX_PROGRAMS_R43].sort();
  assert.deepEqual(psxFilesFor('r43'), r43Sorted);
  assert.deepEqual(psxFilesFor('round 43'), r43Sorted);
  assert.deepEqual(psxFilesFor('grafik/vektorrechnung'), r43Sorted);
  assert.deepEqual(psxFilesFor('vector math'), r43Sorted);
  assert.deepEqual(psxFilesFor('cop2'), [...r43Sorted, ...PSX_PROGRAMS_R45].sort());
  for (const file of PSX_PROGRAMS_R43) check('round 43', file);
  check('gte-registers', 'gte-registers.hex');
  check('lzcr', 'gte-registers.hex');
  check('rtps', 'gte-rtps.hex');
  check('nclip', 'gte-nclip.hex');
  check('sqr', 'gte-sqr.hex');
  assert.ok(!psxFilesFor('r43').includes('spu-adsr.hex'));
  assert.ok(!psxFilesFor('r42').some((file) => file.startsWith('gte-')));

  // Round 44/38 TLB and cache program search words (DE and EN, topics tlb/cache).
  const r44Sorted = [...PSX_PROGRAMS_R44].sort();
  assert.deepEqual(psxFilesFor('r44'), r44Sorted);
  for (const file of r44Sorted) assert.ok(psxFilesFor('round 44').includes(file), `round 44 finds ${file}`);
  for (const file of PSX_PROGRAMS_R44) check('round 44', file);
  for (const file of PSX_PROGRAMS_R44.slice(0, 18)) {
    const entry = catalogEntry(file);
    assert.match(entry.de, /^PSX · TLB\/MMU · /, `${file} DE label`);
    assert.match(entry.en, /^PSX · TLB\/MMU · /, `${file} EN label`);
    assert.equal(entry.topic, 'tlb', `${file} topic tlb`);
  }
  for (const file of PSX_PROGRAMS_R44.slice(18)) {
    const entry = catalogEntry(file);
    assert.match(entry.de, /^PSX · Cache · /, `${file} DE label`);
    assert.match(entry.en, /^PSX · Cache · /, `${file} EN label`);
    assert.equal(entry.topic, 'cache', `${file} topic cache`);
  }
  assert.equal(psxFilesFor('tlb/plan').length, 0);
  assert.ok(psxFilesFor('tlb').length >= 18, 'tlb search finds the TLB programs');
  assert.ok(psxFilesFor('cache').length >= 6, 'cache search finds the cache programs');
  check('tlb-registers', 'tlb-registers.hex');
  check('entryhi', 'tlb-registers.hex');
  check('pagemask', 'tlb-page-mask.hex');
  check('scratchpad', 'memory-scratchpad.hex');
  check('icache', 'cache-icache.hex');
  check('bcc', 'cache-control.hex');
  check('tlb-map-pair', 'tlb-map-pair.hex');
  check('kseg-access', 'kseg-access.hex');
  check('cache-fill-sideeffect', 'cache-fill-sideeffect.hex');
  assert.ok(!psxFilesFor('r44').includes('gte-rtps.hex'));
  assert.ok(!psxFilesFor('r43').some((file) => PSX_PROGRAMS_R44.includes(file)));

  // Round 45/39 GTE->GPU 3D chain programs (topic 3d, labels 3D-Kette/3D pipeline).
  const r45Sorted = [...PSX_PROGRAMS_R45].sort();
  assert.deepEqual(psxFilesFor('r45'), r45Sorted);
  assert.deepEqual(psxFilesFor('round 45'), r45Sorted);
  assert.deepEqual(psxFilesFor('3d-kette'), r45Sorted);
  for (const file of PSX_PROGRAMS_R45) check('round 45', file);
  for (const file of PSX_PROGRAMS_R45) {
    const entry = catalogEntry(file);
    assert.match(entry.de, /^PSX · 3D-Kette · /, `${file} DE label`);
    assert.match(entry.en, /^PSX · 3D pipeline · /, `${file} EN label`);
    assert.equal(entry.topic, '3d', `${file} topic 3d`);
    assert.match(entry.keywords, /\b3d\b/);
    assert.match(entry.keywords, /nclip/);
    assert.ok(entry.summary.de.length > 20, `${file} DE summary`);
    assert.ok(entry.summary.en.length > 20, `${file} EN summary`);
    assert.notEqual(entry.summary.de, entry.summary.en);
  }
  check('cube', '3d-cube.hex');
  check('ordering table', '3d-order-ot.hex');
  check('backface', '3d-backface.hex');
  assert.ok(!psxFilesFor('r45').includes('gte-rtps.hex'));
  assert.ok(!psxFilesFor('r44').some((file) => PSX_PROGRAMS_R45.includes(file)));
});

test('round 32/33/34/35/36/37/38/39: PSX search terms return no false positives and the checker counts 315 = 315', () => {
  const exceptions = filterRomCatalog(ROM_CATALOG, { query: 'syscall' });
  assert.deepEqual(exceptions.groups.find((g) => g.id === 'psx')?.entries.map((e) => e.file), ['exceptions.hex']);
  const arith = filterRomCatalog(ROM_CATALOG, { query: 'arithmetic overflow' });
  assert.ok(arith.groups.find((g) => g.id === 'psx')?.entries.some((e) => e.file === 'exceptions.hex'));
  const alu = filterRomCatalog(ROM_CATALOG, { query: 'addu' });
  assert.deepEqual(alu.groups.find((g) => g.id === 'psx')?.entries.map((e) => e.file), ['alu.hex']);

  const result = checkRomCatalog();
  assert.equal(result.ok, true);
  assert.equal(result.files.length, 315);
  assert.equal(result.listed.length, 315);
  assert.deepEqual(result.counts, { nes: 113, gb: 83, sms: 23, psx: 96 });
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.extra, []);
  assert.deepEqual(result.duplicates, []);
  for (const file of PSX_FILES) assert.ok(result.files.includes(`psx/${file}`), `psx/${file} checked`);
  for (const file of PSX_PROGRAMS) assert.ok(result.files.includes(`psx/programs/${file}`), `psx/programs/${file} checked`);
  assert.equal(result.files.filter((file) => file.startsWith('psx/programs/gte-')).length, 26);
  const script = readFileSync(new URL('../../scripts/check-rom-catalog.mjs', import.meta.url), 'utf8');
  assert.ok(!script.includes('CORE_ONLY_PSX_PROGRAMS'), 'round-40 exception is removed from the frontend check');
  assert.ok(!script.includes('CORE_ONLY_CDROM_PROGRAMS'), 'round-41 core-only exception is removed from the frontend check');
  assert.ok(!script.includes('SPU_ONLY_TEST_PROGRAMS'), 'round-42 core-only exception is removed from the frontend check');
  assert.ok(!script.includes('PSX_GTE_PATHS'), 'round-43 GTE filter is removed from the frontend check');
  assert.ok(!script.includes('includeCoreGte'), 'core GTE supplement flag is removed');
  assert.ok(!script.includes('PSX_GTE_CATALOG'), 'GTE programs are checked through ROM_CATALOG directly');
  assert.ok(!script.includes('PSX_MMU_CACHE_CATALOG'), 'round-44 programs are checked through ROM_CATALOG directly');
  assert.ok(!script.includes('PSX_MMU_CACHE_PATHS'), 'round-44 supplement paths are removed');
  assert.ok(!script.includes('includeMmuCache'), 'round-44 supplement flag is removed');
  assert.ok(!script.includes('PSX_GTE_GPU_CATALOG'), 'round-45 programs are checked through ROM_CATALOG directly');
  assert.ok(!script.includes('GTE_GPU_FILE_PATTERN'), 'round-45 core-only filter is removed');
  assert.ok(!script.includes('includeGteGpu'), 'round-45 supplement flag is removed');
  assert.ok(!result.files.includes('x') && result.ok, 'all 91 programs are checked directly');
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
  assert.ok(build.includes("['tests/psx/images', 'tests/psx/images']"), 'build copies the raw CD test images for the picker (round 43)');
  assert.ok(build.includes("source !== 'tests/psx/images'"), 'build filter keeps the CD images folder');
});

test('round 32/33/34/35/36/37/38 i18n: PSX picker, notice, FPS hint and ROM-info keys exist in DE and EN as ℹ notes, never ⚠', () => {
  const keys = [
    'psx.notice',
    'psx.fpsHint',
    'romPicker.filterPsx',
    'romPicker.groupPsx',
    'romPicker.topicSpu',
    'romPicker.topicGte',
    'romPicker.topic3d',
    'romPicker.topicDebug',
    'save.loadedPsxMigrated',
    'romPicker.topicTlb',
    'romPicker.topicCache',
    'romInfo.psxFacts',
    'romInfo.psxTlbNote',
    'romInfo.psxCacheNote',
    'romInfo.psxGpuNote',
    'romInfo.psxGteNote',
    'romInfo.psx3dNote',
    'romInfo.psxSpuNote',
    'romInfo.psxCdromNote',
    'romInfo.psxTimerNote',
    'romInfo.psxLimits',
    'romInfo.psxNeedsImage',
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
    // GPU, DMA, timers, INTC, controller, CD-ROM and SPU now work and appear as present.
    assert.match(t(lang, 'psx.notice'), /GPU/, `${lang} notice names GPU as present`);
    assert.match(t(lang, 'psx.notice'), /DMA/, `${lang} notice names DMA as present`);
    assert.match(t(lang, 'psx.notice'), /Timer|timer/, `${lang} notice names timers as present`);
    assert.match(t(lang, 'psx.notice'), /INTC/, `${lang} notice names INTC as present`);
    assert.match(t(lang, 'psx.notice'), /Controller|controller/, `${lang} notice names controller as present`);
    assert.match(t(lang, 'psx.notice'), /CD-ROM/, `${lang} notice names CD-ROM as present`);
    assert.match(t(lang, 'psx.notice'), /SPU/, `${lang} notice names SPU as present`);
    assert.match(t(lang, 'psx.notice'), /R41\/R48\/R49/, `${lang} notice names the R41/R48/R49 test images`);
    assert.match(t(lang, 'psx.notice'), /lädt die Test-Images|loads the test images/, `${lang} notice says the frontend loads the test images`);
    assert.match(t(lang, 'psx.notice'), /SPU- und CD-ROM-Modellwerte sind Hinweise|SPU and CD-ROM model values are info notes/, `${lang} notice calls SPU/CD-ROM values info notes`);
    assert.match(t(lang, 'romPicker.topicSpu'), /^Audio\/SPU$/);
    assert.equal(t('de', 'romPicker.topicGte'), 'Grafik/Vektorrechnung');
    assert.equal(t('en', 'romPicker.topicGte'), 'Graphics/Vector math');
    assert.equal(t('de', 'romPicker.topic3d'), '3D-Kette');
    assert.equal(t('en', 'romPicker.topic3d'), '3D pipeline');
    assert.equal(t('de', 'romPicker.topicDebug'), 'Debug-Zähler');
    assert.equal(t('en', 'romPicker.topicDebug'), 'Debug counters');
    assert.match(t('de', 'save.loadedPsxMigrated', { slot: 1, from: 3, system: 'PSX' }), /v3.*v5/);
    assert.match(t('en', 'save.loadedPsxMigrated', { slot: 1, from: 3, system: 'PSX' }), /v3.*v5/);
    assert.equal(t('de', 'romPicker.topicTlb'), 'TLB/MMU');
    assert.equal(t('en', 'romPicker.topicTlb'), 'TLB/MMU');
    assert.equal(t('de', 'romPicker.topicCache'), 'Cache');
    assert.equal(t('en', 'romPicker.topicCache'), 'Cache');
    assert.ok(t(lang, 'psx.notice').includes('GTE'), `${lang} notice names GTE as present`);
    assert.match(t(lang, 'psx.notice'), /GTE→GPU/, `${lang} notice names the GTE→GPU chain`);
    assert.match(t(lang, 'psx.notice'), /3d-\*\.hex/, `${lang} notice names the 3D programs`);
    assert.match(t(lang, 'psx.notice'), /Testkamera H=128\/TRZ=128|test camera H=128\/TRZ=128/, `${lang} notice names the model camera`);
    assert.match(t(lang, 'psx.notice'), /15-min\(15,SZ3>>5\)/, `${lang} notice names the OT slot convention`);
    assert.match(t(lang, 'psx.notice'), /Hinweise, keine Hardware-Werte|info notes, not hardware values/, `${lang} notice calls the model values info notes`);
    assert.doesNotMatch(t(lang, 'romInfo.psxLimits'), /MMU\/TLB|Cache|cache/, `${lang} romInfo limits no longer list TLB/cache as missing`);
    assert.match(t(lang, 'romInfo.psxTlbNote'), /^(Hinweis zum TLB-Modell|TLB model note)/, `${lang} TLB note is an info note`);
    assert.match(t(lang, 'romInfo.psxTlbNote'), /echte PlayStation 1 hat keinen TLB|real PlayStation 1 has no TLB/, `${lang} TLB note says the real PS1 has no TLB`);
    assert.match(t(lang, 'romInfo.psxTlbNote'), /Modell, das alte Programme brauchen|model that old programs need/, `${lang} TLB note calls it a model for old programs`);
    assert.match(t(lang, 'romInfo.psxTlbNote'), /kein Fehler|not an error/);
    assert.doesNotMatch(t(lang, 'romInfo.psxTlbNote'), /⚠/);
    assert.match(t(lang, 'romInfo.psxCacheNote'), /^(Hinweis zum Cache-Modell|Cache model note)/, `${lang} cache note is an info note`);
    assert.match(t(lang, 'romInfo.psxCacheNote'), /256 I-Cache-Tags|256 I-cache tags/);
    assert.match(t(lang, 'romInfo.psxCacheNote'), /kein Fehler|not an error/);
    assert.doesNotMatch(t(lang, 'romInfo.psxCacheNote'), /⚠/);
    assert.doesNotMatch(t(lang, 'romInfo.psxLimits'), /\bGTE\b/, `${lang} romInfo limits no longer list GTE as missing`);
    assert.doesNotMatch(t(lang, 'romInfo.psxLimits'), /SPU/, `${lang} romInfo limits no longer list SPU as missing`);
    assert.match(t(lang, 'romInfo.psxGteNote'), /^(Hinweis zum GTE|GTE note)/, `${lang} GTE note is an info note`);
    for (const term of ['32 Daten- und 32 Steuerregister|32 data and 32 control registers', '22 Befehle|22 commands', 'FLAG', 'kein Fehler|not an error', 'GTE→GPU', 'Runde 45|round 45', '3d-\\*\\.hex', 'RTPT/RTPS', 'NCLIP', 'GP0', 'R39', 'readLzcr']) {
      assert.match(t(lang, 'romInfo.psxGteNote'), new RegExp(term), `${lang} GTE note names ${term}`);
    }
    assert.doesNotMatch(t(lang, 'romInfo.psxGteNote'), /⚠/);
    assert.match(t(lang, 'romInfo.psxGteNote'), /\bGTE\b/);
    assert.match(t(lang, 'romInfo.psx3dNote'), /^(Hinweis zu 3D-Modellwerten|3D model value note)/, `${lang} 3D note is an info note`);
    for (const term of ['H=128', 'TRZ=128', 'H/SZ3', 'FLAG\\.17', '15 - min\\(15, SZ3>>5\\)', 'Textur-/CLUT-Muster|texture/CLUT pattern', 'kein Fehler|not an error', 'keine Hardware-Werte|not hardware values']) {
      assert.match(t(lang, 'romInfo.psx3dNote'), new RegExp(term), `${lang} 3D note names ${term}`);
    }
    assert.doesNotMatch(t(lang, 'romInfo.psx3dNote'), /⚠/);
    assert.match(t(lang, 'romInfo.psxLimits'), /Spielstände v5|save states v5/, `${lang} limits name save-state v5`);
    assert.match(t(lang, 'romInfo.psxLimits'), /alle 15 Blöcke|all 15 blocks/, `${lang} limits name all 15 save-state blocks`);
    assert.match(t(lang, 'romInfo.psxLimits'), /GPU\/VRAM/, `${lang} limits name GPU/VRAM in the save state`);
    assert.match(t(lang, 'romInfo.psxLimits'), /OT-Inhalt|OT content/, `${lang} limits name the OT block`);
    assert.match(t(lang, 'romInfo.psxLimits'), /Debug-Werte|debug values/, `${lang} limits name debug values`);
    assert.match(t(lang, 'romInfo.psxLimits'), /Timer, INTC, Pads, SIO, CD-ROM|timers, INTC, pads, SIO, CD-ROM/, `${lang} limits list the R47 save-state blocks`);
    assert.match(t(lang, 'romInfo.psxLimits'), /v1–v4 werden migriert|v1–v4 are migrated/, `${lang} limits say v1-v4 states migrate`);
    assert.match(t(lang, 'romInfo.psxLimits'), /Rewind[- ]Ring|Rewind ring/i, `${lang} limits name the rewind ring`);
    assert.match(t(lang, 'romInfo.psxLimits'), /Standard 300 Frames|default 300 frames/, `${lang} limits name the default rewind length`);
    assert.match(t(lang, 'romInfo.psxLimits'), /bis 1800|up to 1800/, `${lang} limits name the maximum rewind length`);
    assert.match(t(lang, 'romInfo.psxLimits'), /Quelle cpu|source cpu/, `${lang} limits name the CPU OT source`);
    assert.match(t(lang, 'romInfo.psxLimits'), /Interrupt-Reihenfolge|interrupt order/);
    assert.match(t(lang, 'romInfo.psx3dNote'), /Quelle cpu|source cpu/, `${lang} 3D note names the CPU OT source`);
    assert.match(t(lang, 'romInfo.psxFacts'), /SPU \(24 ADPCM/, `${lang} facts list SPU`);
    assert.match(t(lang, 'romInfo.psxFacts'), /GTE \(COP2: 32/, `${lang} facts list GTE`);
    assert.match(t(lang, 'romInfo.psxSpuNote'), /^(Hinweis zum SPU-Modell|SPU model note)/, `${lang} SPU note is an info note`);
    for (const term of ['768 CPU', 'Gaussian-Interpolation|Gaussian interpolation', '512er-Tabelle|512-entry', '39-Tap-FIR|39-tap FIR', '20-Tap-Upsampler|20-tap upsampler', '10 Presets|10 presets', '32 CPU-Zyklen|32 CPU cycles', 'kein Fehler|not an error', 'DMA4|DMA4', 'Reverb-IRQs|reverb IRQs']) {
      assert.match(t(lang, 'romInfo.psxSpuNote'), new RegExp(term), `${lang} SPU note names ${term}`);
    }
    assert.doesNotMatch(t(lang, 'romInfo.psxSpuNote'), /⚠/);
    assert.match(t(lang, 'romInfo.psxFacts'), /TLB/);
    assert.match(t(lang, 'romInfo.psxFacts'), /Cache|cache/);
    assert.match(t(lang, 'psx.notice'), /Cache|cache/);
    assert.match(t(lang, 'romInfo.psxLimits'), /BIOS\/HLE/, `${lang} romInfo limits name BIOS/HLE`);
    assert.match(t(lang, 'psx.notice'), /BIOS\/HLE/);
    assert.match(t(lang, 'romInfo.psxLimits'), /R41\/R48\/R49/, `${lang} limits name the R41/R48/R49 CD programs`);
    assert.match(t(lang, 'romInfo.psxLimits'), /Blockversion 1|block version 1/, `${lang} limits name the save-state block version 1`);
    assert.match(t(lang, 'romInfo.psxLimits'), /^(Hinweis|Note) /, `${lang} romInfo limits are an ℹ note`);
    assert.doesNotMatch(t(lang, 'romInfo.psxLimits'), /keine Spielstände|no save states/, `${lang} limits no longer say there are no save states`);
    assert.match(t(lang, 'romInfo.psxFacts'), /GPU/, `${lang} facts list GPU`);
    assert.match(t(lang, 'romInfo.psxFacts'), /DMA/, `${lang} facts list DMA`);
    assert.match(t(lang, 'romInfo.psxFacts'), /Timer|timer/, `${lang} facts list timers`);
    assert.match(t(lang, 'romInfo.psxFacts'), /INTC/, `${lang} facts list INTC`);
    assert.match(t(lang, 'romInfo.psxFacts'), /Controller|controller|\bPad\b|digital pad/, `${lang} facts list controller/pad`);
    assert.match(t(lang, 'romInfo.psxFacts'), /SIO0/, `${lang} facts list SIO0`);
    assert.match(t(lang, 'romInfo.psxFacts'), /CD-ROM/, `${lang} facts list CD-ROM`);
    assert.match(t(lang, 'romInfo.psxFacts'), /HINTMSK|HINTSTS/, `${lang} facts list CD-ROM IRQ registers`);
    assert.match(t(lang, 'romInfo.psxGpuNote'), /GPU/, `${lang} GPU note names GPU`);
    assert.match(t(lang, 'romInfo.psxGpuNote'), /1 MiB VRAM/, `${lang} GPU note names VRAM`);
    assert.match(t(lang, 'romInfo.psxCdromNote'), /^(Hinweis zum CD-ROM-Modell|CD-ROM model note)/, `${lang} CD-ROM note is an info note`);
    for (const term of ['120/240/300/600', '99h,02h,01h,C3h', 'XA-ADPCM', 'CDDA', 'DMA3', 'EDC/ECC', 'Subchannel-Q|subchannel Q']) {
      assert.match(t(lang, 'romInfo.psxCdromNote'), new RegExp(term), `${lang} CD-ROM note names ${term}`);
    }
    assert.match(t(lang, 'romInfo.psxCdromNote'), /kein Fehler|not an error/, `${lang} CD-ROM values are not an error`);
    assert.doesNotMatch(t(lang, 'romInfo.psxCdromNote'), /⚠/);
    for (const image of ['polycore-r41-cd.img', 'polycore-r48-cd.img', 'polycore-r49-cd.img']) {
      assert.ok(t(lang, 'romInfo.psxNeedsImage').includes(image), `${lang} needs-image note names ${image}`);
    }
    assert.match(t(lang, 'romInfo.psxNeedsImage'), /lädt das passende Image beim Start aus dem Picker|loads the matching image at start from the picker/);
    assert.match(t(lang, 'romInfo.psxNeedsImage'), /vorab laden|preload it there/);
    assert.match(t(lang, 'romInfo.psxFacts'), /Kanäle 2 GPU, 3 CD-ROM, 4 SPU und 6 OTC|channels 2 GPU, 3 CD-ROM, 4 SPU and 6 OTC/);
    assert.match(t(lang, 'romInfo.psxFacts'), /8-Sektor-Ring|8-sector ring/);
    assert.match(t(lang, 'romInfo.psxFacts'), /Gauss-Resampling|Gaussian resampling/);
    assert.match(t(lang, 'romInfo.psxTimerNote'), /10\/8\/7\/5\/4/);
    assert.match(t(lang, 'romInfo.psxTimerNote'), /2154/);
    assert.match(t(lang, 'romInfo.psxTimerNote'), /100/);
    assert.match(t(lang, 'romInfo.psxTimerNote'), /\.$/);
    assert.equal((t(lang, 'romInfo.psxTimerNote').match(/[.!?](\s|$)/g) || []).length, 1, 'timer assumptions are one sentence');
    for (const key of ['romInfo.psxFacts', 'romInfo.psxGpuNote', 'romInfo.psxGteNote', 'romInfo.psxTlbNote', 'romInfo.psxCacheNote', 'romInfo.psxSpuNote', 'romInfo.psxCdromNote', 'romInfo.psxTimerNote', 'romInfo.psxLimits', 'romInfo.psxNeedsImage', 'romInfo.psxNotProgram']) {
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
  assert.ok(html.includes('Alle 421 Testprogramme'), 'picker fallback count is current');
});

test('round 41/42/43/44/45/46: frontend catalog lists 342 programs (112 PSX) with the five R46/R47 dbg-*, three R48 CD-audio, five R49 CD data path, three R50, ten R51 and one R52 SMS FM program, searches dbg/irq/cpuot/r47/cd/xa/cdda/dma4/r48/r49/r50/r51/r52 and the checker passes 342/342 (default 315/315, frontend without R51 331/331, without R52 341/341)', () => {
  assert.equal(ROM_CATALOG.length, 315);
  assert.equal(FRONTEND_ROM_CATALOG.length, 342);
  assert.deepEqual(groupCounts(FRONTEND_ROM_CATALOG), { all: 342, nes: 116, gb: 83, sms: 31, psx: 112 });
  assert.deepEqual(accuracyCounts(FRONTEND_ROM_CATALOG), { all: 342, exact: 292, partial: 48, undetermined: 2, approximate: 0 });
  const defaults = checkRomCatalog();
  assert.equal(defaults.ok, true, 'default check hides all later rounds and stays 315/315');
  assert.equal(defaults.files.length, 315);
  assert.equal(defaults.listed.length, 315);
  const withoutR51 = checkRomCatalog({ includeDebug: true, includeRound47Debug: true, includeRound48Audio: true, includeRound49: true, includeRound50: true });
  assert.equal(withoutR51.ok, true);
  assert.equal(withoutR51.files.length, 331);
  assert.equal(withoutR51.listed.length, 331);
  assert.deepEqual(withoutR51.counts, { nes: 113, gb: 83, sms: 23, psx: 112 });
  const withoutR52 = checkRomCatalog({ includeDebug: true, includeRound47Debug: true, includeRound48Audio: true, includeRound49: true, includeRound50: true, includeRound51: true });
  assert.equal(withoutR52.ok, true);
  assert.equal(withoutR52.files.length, 341);
  assert.equal(withoutR52.listed.length, 341);
  assert.deepEqual(withoutR52.counts, { nes: 116, gb: 83, sms: 30, psx: 112 });
  const result = checkRomCatalog({ includeDebug: true, includeRound47Debug: true, includeRound48Audio: true, includeRound49: true, includeRound50: true, includeRound51: true, includeRound52: true });
  assert.equal(result.ok, true, `missing=${result.missing} extra=${result.extra} duplicates=${result.duplicates}`);
  assert.equal(result.files.length, 342);
  assert.equal(result.listed.length, 342);
  assert.deepEqual(result.counts, { nes: 116, gb: 83, sms: 31, psx: 112 });
  assert.deepEqual(result.missing, []);
  assert.equal(result.files.filter((file) => file.startsWith('psx/programs/dbg-')).length, 5);
  assert.deepEqual(result.files.filter((file) => file.startsWith('psx/programs/dbg-')).sort(), [
    'psx/programs/dbg-clip.hex', 'psx/programs/dbg-cpuot.hex', 'psx/programs/dbg-irq.hex',
    'psx/programs/dbg-ot.hex', 'psx/programs/dbg-pixels.hex',
  ]);
  const psxFilesFor = (query) => filterRomCatalog(FRONTEND_ROM_CATALOG, { query }).groups.find((g) => g.id === 'psx')?.entries.map((e) => e.file) ?? [];
  const dbgFiles = ['dbg-pixels.hex', 'dbg-clip.hex', 'dbg-ot.hex'];
  for (const query of ['3D-Kette', 'dbg', 'r46']) {
    const hits = psxFilesFor(query);
    for (const file of dbgFiles) assert.ok(hits.includes(file), `${query} finds ${file}`);
  }
  assert.deepEqual(psxFilesFor('dbg').sort(), [...dbgFiles, 'dbg-irq.hex', 'dbg-cpuot.hex'].sort());
  assert.deepEqual(psxFilesFor('r46').sort(), dbgFiles.slice().sort());
  assert.deepEqual(psxFilesFor('r47').sort(), ['dbg-cpuot.hex', 'dbg-irq.hex']);
  assert.ok(psxFilesFor('irq').includes('dbg-irq.hex'));
  assert.deepEqual(psxFilesFor('cpuot'), ['dbg-cpuot.hex']);
  assert.equal(psxFilesFor('3D-Kette').length, 20);
  for (const file of [...dbgFiles, 'dbg-irq.hex', 'dbg-cpuot.hex']) {
    const entry = catalogEntry(file);
    assert.equal(entry.topic, 'debug');
    assert.match(entry.de, /^PSX · Debug · /);
    assert.match(entry.en, /^PSX · Debug · /);
    assert.ok(catalogSummary(file, 'de').length > 20 && catalogSummary(file, 'en').length > 20);
  }
  assert.match(catalogSummary('dbg-irq.hex', 'de'), /\[0, 1, 4, 5, 6\].*\[73h, 72h, 70h, 60h, 40h\].*2a589ae1/);
  assert.match(catalogSummary('dbg-irq.hex', 'en'), /order \[0, 1, 4, 5, 6\].*\[73h, 72h, 70h, 60h, 40h\].*2a589ae1/);
  assert.match(catalogSummary('dbg-cpuot.hex', 'de'), /14000h.*\[7, 11\].*500.*400.*0 DMA.*Quelle cpu.*518e2e05/);
  assert.match(catalogSummary('dbg-cpuot.hex', 'en'), /14000h.*\[7, 11\].*500.*400.*0 DMA.*source cpu.*518e2e05/);
  assert.equal(STRINGS.de['romPicker.topicDebug'], 'Debug-Zähler');
  assert.equal(STRINGS.en['romPicker.topicDebug'], 'Debug counters');
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes('PICKER_ROM_CATALOG'), 'the picker uses the full 421-entry picker catalog (342 checked-in + 79 generated R53/R54/R55 ROMs)');
});

test('round 42: frontend catalog adds the three R48 CD-audio/DMA4 programs (323 = 315 + 5 + 3, 104 PSX) with DE/EN labels, summaries, keywords and image note', () => {
  const r48 = ['cd-xa.hex', 'cd-cdda.hex', 'dma4.hex'];
  const topics = { 'cd-xa.hex': 'audio', 'cd-cdda.hex': 'audio', 'dma4.hex': 'dma' };
  for (const file of r48) {
    assert.ok(ROM_CATALOG.every((entry) => entry.file !== file), `${file} is not part of the 315 entry base list`);
    const entry = catalogEntry(file);
    assert.ok(entry, `${file} is in the frontend catalog`);
    assert.equal(entry.group, 'psx');
    assert.equal(entry.path, `psx/programs/${file}`);
    assert.equal(entry.topic, topics[file]);
    assert.equal(romAccuracy(entry), 'exact');
    assert.match(entry.de, /^PSX · CD-Audio · /);
    assert.match(entry.en, /^PSX · CD audio · /);
    for (const keyword of ['cd', 'xa', 'cdda', 'dma4', 'r48', 'image', 'image-needed']) {
      assert.ok(entry.keywords.split(' ').includes(keyword), `${file} keywords include ${keyword}`);
    }
    assert.ok(entry.keywords.includes('round 48'), `${file} keywords include round 48`);
    for (const lang of ['de', 'en']) {
      const summary = catalogSummary(file, lang);
      assert.ok(summary.length > 40, `${file} ${lang} summary present`);
      if (lang === 'de') {
        assert.match(summary, /Braucht das kern-eigene R48-Test-Image \(tests\/psx\/images\/polycore-r48-cd\.img\), das das Frontend beim Start aus dem Picker lädt\./);
      } else {
        assert.match(summary, /Needs the core-owned R48 test image \(tests\/psx\/images\/polycore-r48-cd\.img\), which the frontend loads at start from the picker\./);
      }
      assert.doesNotMatch(summary, /⚠/);
    }
    assert.match(entry.summary.de, /XA-ADPCM|CD-DA|DMA4/);
  }
  assert.match(catalogSummary('cd-xa.hex', 'de'), /XA-ADPCM.*Datei 1\/Kanal 1.*Setfilter.*Datei 1\/Kanal 2/);
  assert.match(catalogSummary('cd-cdda.hex', 'en'), /track-2 CD-DA from LBA16.*AVOL\/AVOLR 0080h/);
  assert.match(catalogSummary('dma4.hex', 'en'), /12 words in block mode.*8 words in burst mode.*INTC source 3/);
  const psxFilesFor = (query) => filterRomCatalog(FRONTEND_ROM_CATALOG, { query }).groups.find((g) => g.id === 'psx')?.entries.map((e) => e.file) ?? [];
  for (const query of ['r48', 'round 48']) {
    assert.deepEqual(psxFilesFor(query).filter((file) => r48.includes(file)).sort(), r48.slice().sort());
  }
  for (const query of ['cd', 'xa', 'cdda', 'dma4']) {
    const hits = psxFilesFor(query);
    for (const file of r48) assert.ok(hits.includes(file), `${query} finds ${file}`);
  }
  assert.deepEqual(psxFilesFor('r48').sort(), r48.slice().sort());
  const r49All = ['edcecc-error.hex', 'subchannel-q.hex', 'ring-overflow.hex', 'dma3.hex', 'dma4-timing.hex'];
  assert.deepEqual(psxFilesFor('dma4').sort(), [...r48, ...r49All].sort(), 'dma4 matches R48 and all R49 data path programs');
  assert.ok(psxFilesFor('cd-audio').includes('cd-cdda.hex'));
  assert.ok(psxFilesFor('cdaudio').length === 0 || psxFilesFor('cd-audio').length >= 3);
  assert.ok(STRINGS.de['romPicker.topicAudio'] && STRINGS.en['romPicker.topicAudio'], 'audio topic label exists in DE and EN');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('Alle 421 Testprogramme'), 'picker fallback count is 421');
  assert.ok(html.includes('Alle 421 Testprogramme (NES, Game Boy, SMS/GG, PSX), nach System gruppiert.'), 'fallback text names 421 programs');
});

test('round 43/44: frontend catalog adds the five R49 CD data path programs, the three R50 programs and the three CD test images (342 = 315 + 5 + 3 + 5 + 3 + 10 + 1, 112 PSX)', () => {
  const r49 = {
    'edcecc-error.hex': 'cd',
    'subchannel-q.hex': 'cd',
    'ring-overflow.hex': 'cd',
    'dma3.hex': 'dma',
    'dma4-timing.hex': 'dma',
  };
  assert.equal(ROM_CATALOG.length, 315);
  assert.equal(FRONTEND_ROM_CATALOG.length, 342);
  assert.deepEqual(groupCounts(FRONTEND_ROM_CATALOG), { all: 342, nes: 116, gb: 83, sms: 31, psx: 112 });
  assert.deepEqual(accuracyCounts(FRONTEND_ROM_CATALOG), { all: 342, exact: 292, partial: 48, undetermined: 2, approximate: 0 });

  // CD images are a separate section, not part of the ROM program count.
  assert.equal(FRONTEND_CD_IMAGE_CATALOG.length, 3);
  assert.deepEqual(FRONTEND_CD_IMAGE_CATALOG.map((entry) => [entry.file, entry.path, entry.round, entry.sectors, entry.byteLength]), [
    ['polycore-r41-cd.img', 'psx/images/polycore-r41-cd.img', 41, 90, 211680],
    ['polycore-r48-cd.img', 'psx/images/polycore-r48-cd.img', 48, 24, 56448],
    ['polycore-r49-cd.img', 'psx/images/polycore-r49-cd.img', 49, 24, 56448],
  ]);
  for (const entry of FRONTEND_CD_IMAGE_CATALOG) {
    assert.equal(entry.kind, 'cd-image');
    assert.equal(entry.topic, 'cdimage');
    assert.match(entry.de, /^PSX · CD-Image · R(41|48|49) Test-Image/);
    assert.match(entry.en, /^PSX · CD image · R(41|48|49) test image/);
    assert.ok(entry.keywords.split(' ').includes('cd'));
    assert.ok(entry.keywords.split(' ').includes('image'));
    assert.ok(entry.summary.de.length > 40 && entry.summary.en.length > 40);
    assert.notEqual(entry.summary.de, entry.summary.en);
    assert.doesNotMatch(JSON.stringify(entry), /⚠/);
    assert.equal(FRONTEND_ROM_CATALOG.some((e) => e.file === entry.file), false, 'CD images are not ROM programs');
    assert.equal(ROM_CATALOG.some((e) => e.file === entry.file), false, 'CD images are not in the base ROM catalog');
    assert.deepEqual(entry.programs.map((file) => catalogEntry(file)?.file), entry.programs, 'every program of the image is in the catalog');
  }
  assert.deepEqual(FRONTEND_CD_IMAGE_CATALOG[0].programs, ['cdrom-commands.hex', 'cdrom-read-mode1.hex', 'cdrom-read-form2-whole.hex', 'cdrom-error-paths.hex']);
  assert.deepEqual(FRONTEND_CD_IMAGE_CATALOG[1].programs, ['cd-xa.hex', 'cd-cdda.hex', 'dma4.hex']);
  assert.deepEqual(FRONTEND_CD_IMAGE_CATALOG[2].programs, [...Object.keys(r49), 'cd-shell-door.hex']);
  assert.match(FRONTEND_CD_IMAGE_CATALOG[0].summary.de, /90 Sektoren/);
  assert.match(FRONTEND_CD_IMAGE_CATALOG[1].summary.de, /24 Sektoren/);
  assert.match(FRONTEND_CD_IMAGE_CATALOG[2].summary.de, /EDC\/ECC-Fehler/);
  assert.match(FRONTEND_CD_IMAGE_CATALOG[2].summary.en, /EDC\/ECC error/);

  for (const [file, topic] of Object.entries(r49)) {
    assert.ok(ROM_CATALOG.every((entry) => entry.file !== file), `${file} is not part of the 315 entry base list`);
    const entry = catalogEntry(file);
    assert.ok(entry, `${file} is in the frontend catalog`);
    assert.equal(entry.group, 'psx');
    assert.equal(entry.path, `psx/programs/${file}`);
    assert.equal(entry.topic, topic);
    assert.equal(romAccuracy(entry), 'exact');
    assert.match(entry.de, /^PSX · CD-Datenpfad · /);
    assert.match(entry.en, /^PSX · CD data path · /);
    for (const keyword of ['cd', 'cdrom', 'r49', 'image', 'image-needed']) {
      assert.ok(entry.keywords.split(' ').includes(keyword), `${file} keywords include ${keyword}`);
    }
    assert.ok(entry.keywords.includes('round 49'), `${file} keywords include round 49`);
    assert.match(entry.summary.de, /R49-Test-Image \(tests\/psx\/images\/polycore-r49-cd\.img\), das das Frontend beim Start aus dem Picker lädt/);
    assert.match(entry.summary.en, /R49 test image \(tests\/psx\/images\/polycore-r49-cd\.img\), which the frontend loads at start from the picker/);
    assert.doesNotMatch(JSON.stringify(entry), /⚠/);
  }
  assert.match(catalogSummary('edcecc-error.hex', 'de'), /LBA0.*LBA5.*EDC und ECC ungültig/);
  assert.match(catalogSummary('subchannel-q.hex', 'en'), /LBA6.*GetlocP.*Q bytes 1\.\.8/);
  assert.match(catalogSummary('ring-overflow.hex', 'de'), /mehr als acht Sektoren unbestätigt.*Ring-Überlauf/);
  assert.match(catalogSummary('dma3.hex', 'en'), /DMA3 in block mode \(BS=256 x BA=2\).*BFRD/);
  assert.match(catalogSummary('dma4-timing.hex', 'de'), /Buskonflikt.*DMA4-Burst/);

  const psxFilesFor = (query) => filterRomCatalog(FRONTEND_ROM_CATALOG, { query }).groups.find((g) => g.id === 'psx')?.entries.map((e) => e.file) ?? [];
  for (const query of ['r49', 'round 49']) {
    assert.deepEqual(psxFilesFor(query).filter((file) => file !== 'cd-shell-door.hex').sort(), Object.keys(r49).sort(), `R49 search "${query}" finds the R49 programs`);
  }
  assert.ok(psxFilesFor('r49').includes('cd-shell-door.hex'), 'R49 image search also finds cd-shell-door.hex (its summary names the R49 test image)');
  for (const query of ['edc', 'ecc', 'error']) {
    assert.ok(psxFilesFor(query).includes('edcecc-error.hex'), `${query} finds edcecc-error.hex`);
  }
  assert.ok(psxFilesFor('subchannel').includes('subchannel-q.hex'));
  assert.ok(psxFilesFor('ring').includes('ring-overflow.hex'));
  assert.ok(psxFilesFor('dma3').includes('dma3.hex'));
  assert.ok(psxFilesFor('dma4-timing').includes('dma4-timing.hex'));
  assert.ok(psxFilesFor('dma4').includes('dma4-timing.hex'));
  assert.ok(psxFilesFor('image-needed').includes('edcecc-error.hex'));

  // Picker CD image filter: only PSX images, empty on other system filters, searchable by content words.
  assert.deepEqual(filterCdImages(FRONTEND_CD_IMAGE_CATALOG, { filter: 'psx' }).map((entry) => entry.file), ['polycore-r41-cd.img', 'polycore-r48-cd.img', 'polycore-r49-cd.img']);
  assert.deepEqual(filterCdImages(FRONTEND_CD_IMAGE_CATALOG, { filter: 'all' }).map((entry) => entry.file), ['polycore-r41-cd.img', 'polycore-r48-cd.img', 'polycore-r49-cd.img']);
  assert.deepEqual(filterCdImages(FRONTEND_CD_IMAGE_CATALOG, { filter: 'nes' }), []);
  assert.deepEqual(filterCdImages(FRONTEND_CD_IMAGE_CATALOG, { query: 'r41' }).map((entry) => entry.file), ['polycore-r41-cd.img']);
  assert.deepEqual(filterCdImages(FRONTEND_CD_IMAGE_CATALOG, { query: 'r48' }).map((entry) => entry.file), ['polycore-r48-cd.img']);
  for (const query of ['r49', 'edc', 'ecc', 'subchannel', 'ring', 'dma3']) {
    assert.deepEqual(filterCdImages(FRONTEND_CD_IMAGE_CATALOG, { query }).map((entry) => entry.file), ['polycore-r49-cd.img'], `CD image search "${query}" finds the R49 image`);
  }
  assert.deepEqual(filterCdImages(FRONTEND_CD_IMAGE_CATALOG, { query: 'dma4' }).map((entry) => entry.file), ['polycore-r48-cd.img', 'polycore-r49-cd.img'], 'dma4 finds both CD audio/DMA4 images');
  assert.deepEqual(filterCdImages(FRONTEND_CD_IMAGE_CATALOG, { query: 'no-such-image' }), []);

  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('id="psx-cd-image"'), 'PSX CD image status element present');
  assert.match(html, /id="psx-cd-image"[^>]*hidden/);
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  for (const term of ['FRONTEND_CD_IMAGE_CATALOG', 'catalogImageEntry', 'psxCdImageForProgram', 'filterCdImages', '_ensureCdImage', '_onCdImagePick', '_syncCdImageUi', 'dataset.image']) {
    assert.ok(app.includes(term), `app.js wires ${term}`);
  }
});

test('round 44: frontend catalog adds the three R50 programs with r50 markers, the R50 picker switch defaults on and cd-shell-door.hex names the R49 image', () => {
  const r50 = {
    'mdec-decode.hex': { topic: 'video', labelDe: /^PSX · MDEC · RLE\/IDCT\/YUV/, labelEn: /^PSX · MDEC · RLE\/IDCT\/YUV/, keyword: 'mdec' },
    'cd-shell-door.hex': { topic: 'cd', labelDe: /^PSX · CD · Shell\/Door/, labelEn: /^PSX · CD · shell\/door/, keyword: 'shell' },
    'memcard-roundtrip.hex': { topic: 'io', labelDe: /^PSX · Memory Card · JOY-Protokoll/, labelEn: /^PSX · Memory Card · JOY protocol/, keyword: 'memcard' },
  };
  assert.equal(ROM_CATALOG.length, 315);
  assert.equal(ROM_CATALOG.some((entry) => entry.r50 || entry.file in r50), false, 'the R50 programs are not in the 315 entry base catalog');
  assert.deepEqual(FRONTEND_ROM_CATALOG.filter((entry) => entry.r50).map((entry) => entry.file), Object.keys(r50));
  for (const [file, meta] of Object.entries(r50)) {
    const entry = catalogEntry(file);
    assert.ok(entry, `${file} is in the frontend catalog`);
    assert.equal(entry.r50, true, `${file} carries the r50 marker`);
    assert.equal(entry.group, 'psx');
    assert.equal(entry.path, `psx/programs/${file}`);
    assert.equal(entry.topic, meta.topic);
    assert.equal(romAccuracy(entry), 'exact');
    assert.match(entry.de, meta.labelDe);
    assert.match(entry.en, meta.labelEn);
    for (const keyword of ['psx', 'playstation', 'r50', meta.keyword]) {
      assert.ok(entry.keywords.split(' ').includes(keyword), `${file} keywords include ${keyword}`);
    }
    assert.equal(entry.keywords.split(' ').includes('image'), file === 'cd-shell-door.hex', `${file} image keyword only with an image note`);
    assert.ok(entry.keywords.includes('round 50'), `${file} keywords include round 50`);
    assert.ok(catalogSummary(file, 'de').length > 40 && catalogSummary(file, 'en').length > 40, `${file} has DE and EN summaries`);
    assert.doesNotMatch(JSON.stringify(entry), /⚠/);
    const needsImage = file === 'cd-shell-door.hex';
    assert.equal(entry.keywords.split(' ').includes('image-needed'), needsImage, `${file} image-needed keyword only where the CD path needs an image`);
    if (needsImage) {
      assert.match(catalogSummary(file, 'de'), /Braucht das kern-eigene R49-Test-Image \(tests\/psx\/images\/polycore-r49-cd\.img\), das das Frontend beim Start aus dem Picker lädt/);
      assert.match(catalogSummary(file, 'en'), /Needs the core-owned R49 test image \(tests\/psx\/images\/polycore-r49-cd\.img\), which the frontend loads at start from the picker/);
    } else {
      assert.doesNotMatch(catalogSummary(file, 'de') + catalogSummary(file, 'en'), /R49-Test-Image|R49 test image/);
    }
  }
  assert.match(catalogSummary('mdec-decode.hex', 'de'), /24-Bit-Farbmakroblock.*DMA0.*DMA1.*Fehlerbit 22/);
  assert.match(catalogSummary('memcard-roundtrip.hex', 'en'), /sector write at 0010h.*XOR checksum.*port 2 with no card/);

  // Search: r50 finds the three new programs; per-program keywords find their program.
  const psxFilesFor = (query, options = {}) => filterRomCatalog(FRONTEND_ROM_CATALOG, { query, ...options }).groups.find((g) => g.id === 'psx')?.entries.map((e) => e.file) ?? [];
  assert.deepEqual(psxFilesFor('r50').sort(), Object.keys(r50).sort());
  assert.deepEqual(psxFilesFor('round 50').filter((file) => catalogEntry(file).r50).sort(), Object.keys(r50).sort(), 'round 50 also matches older entries with round/50 text, the R50 entries are included');
  for (const [file, meta] of Object.entries(r50)) {
    assert.ok(psxFilesFor(meta.keyword).includes(file), `search "${meta.keyword}" finds ${file}`);
  }
  for (const query of ['door', 'shell', 'latch', 'seek', 'standby']) {
    assert.ok(psxFilesFor(query).includes('cd-shell-door.hex'), `${query} finds cd-shell-door.hex`);
  }
  for (const query of ['mdec', 'idct', 'rle', 'macroblock']) {
    assert.ok(psxFilesFor(query).includes('mdec-decode.hex'), `${query} finds mdec-decode.hex`);
  }
  for (const query of ['memcard', 'memory', 'joy', 'memcard-roundtrip']) {
    assert.ok(psxFilesFor(query).includes('memcard-roundtrip.hex'), `${query} finds memcard-roundtrip.hex`);
  }
  assert.ok(psxFilesFor('image-needed').includes('cd-shell-door.hex'));
  assert.equal(psxFilesFor('image-needed').includes('mdec-decode.hex'), false);
  assert.equal(psxFilesFor('image-needed').includes('memcard-roundtrip.hex'), false);

  // Picker switch "R50 programs": default on, off hides the three entries and adjusts all counts.
  const on = filterRomCatalog(FRONTEND_ROM_CATALOG);
  assert.equal(on.includeRound50, true, 'R50 programs are on by default');
  assert.equal(on.total, 342);
  assert.equal(on.matches, 342);
  assert.deepEqual(on.counts, { all: 342, nes: 116, gb: 83, sms: 31, psx: 112 });
  assert.deepEqual(on.accuracyCounts, { all: 342, exact: 292, partial: 48, undetermined: 2, approximate: 0 });
  const onFiles = on.groups.flatMap((g) => g.entries.map((e) => e.file));
  for (const file of Object.keys(r50)) assert.ok(onFiles.includes(file), `switch on lists ${file}`);
  const onR50 = filterRomCatalog(FRONTEND_ROM_CATALOG, { query: 'r50' });
  assert.equal(onR50.matches, 3, 'search r50 returns the three R50 programs');
  assert.equal(onR50.groups.find((g) => g.id === 'psx').total, 112);

  const off = filterRomCatalog(FRONTEND_ROM_CATALOG, { includeRound50: false });
  assert.equal(off.includeRound50, false);
  assert.equal(off.total, 339);
  assert.equal(off.matches, 339);
  assert.deepEqual(off.counts, { all: 339, nes: 116, gb: 83, sms: 31, psx: 109 });
  assert.deepEqual(off.accuracyCounts, { all: 339, exact: 289, partial: 48, undetermined: 2, approximate: 0 });
  const offFiles = off.groups.flatMap((g) => g.entries.map((e) => e.file));
  for (const file of Object.keys(r50)) assert.equal(offFiles.includes(file), false, `switch off hides ${file}`);
  assert.equal(offFiles.length, 339);
  assert.equal(filterRomCatalog(FRONTEND_ROM_CATALOG, { includeRound50: false, query: 'r50' }).matches, 0, 'switch off hides R50 search hits');
  assert.equal(filterRomCatalog(FRONTEND_ROM_CATALOG, { includeRound50: false, filter: 'psx' }).groups.find((g) => g.id === 'psx').total, 109);
  assert.equal(filterRomCatalog(FRONTEND_ROM_CATALOG, { includeRound50: false, filter: 'psx' }).matches, 109);

  // The R49 CD test image also lists cd-shell-door.hex as a consumer.
  assert.ok(FRONTEND_CD_IMAGE_CATALOG[2].programs.includes('cd-shell-door.hex'));
  assert.ok(filterCdImages(FRONTEND_CD_IMAGE_CATALOG, { query: 'shell' }).some((entry) => entry.file === 'polycore-r49-cd.img'), 'CD image search shell finds the R49 image');

  // UI wiring: visible switch (default on), DE/EN strings, app state and change listener.
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<input[^>]*type="checkbox"[^>]*id="rom-picker-r50"[^>]*checked/);
  assert.ok(html.includes('class="rom-picker-r50-row"'), 'R50 switch row present in the picker');
  assert.ok(html.includes('data-i18n="romPicker.r50Toggle"'));
  assert.ok(html.includes('data-i18n="romPicker.r50Hint"'));
  assert.ok(html.includes('data-i18n-title="romPicker.r50ToggleAria"'));
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  for (const term of ['romPickerR50', 'includeRound50', 'e.romPickerR50', 'result.counts']) {
    assert.ok(app.includes(term), `app.js wires ${term}`);
  }
  assert.match(app, /includeRound50: s\.pickerIncludeRound50 !== false/, 'R50 switch state is read from the saved settings (default on)');
  const settings = readFileSync(new URL('../src/settings.js', import.meta.url), 'utf8');
  assert.match(settings, /pickerIncludeRound50: true/, 'R50 switch default is on');
  for (const lang of ['de', 'en']) {
    for (const key of ['romPicker.r50Toggle', 'romPicker.r50Hint', 'romPicker.r50ToggleAria']) {
      assert.ok(STRINGS[lang][key] && STRINGS[lang][key].length > 5, `${lang} has ${key}`);
      assert.doesNotMatch(STRINGS[lang][key], /⚠/);
    }
  }
  assert.match(STRINGS.de['romPicker.r50Toggle'], /R50/);
  assert.match(STRINGS.en['romPicker.r50Toggle'], /R50/);
  assert.match(STRINGS.de['romInfo.psxFacts'], /DMA \(Kanäle 2 GPU, 3 CD-ROM, 4 SPU und 6 OTC\).*Runde 50.*MDEC/);
  assert.match(STRINGS.en['romInfo.psxFacts'], /DMA \(channels 2 GPU, 3 CD-ROM, 4 SPU and 6 OTC\).*MDEC since round 50/);
  assert.doesNotMatch(JSON.stringify([STRINGS.de, STRINGS.en]), /⚠/);
});
