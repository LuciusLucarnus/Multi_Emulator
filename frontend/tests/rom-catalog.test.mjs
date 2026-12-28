import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { ROM_CATALOG, FRONTEND_ROM_CATALOG, PICKER_ROM_CATALOG, FRONTEND_CD_IMAGE_CATALOG, catalogEntry, catalogSummary } from '../src/rom-catalog.js';
import {
  ROM_GROUPS,
  ROM_FILTERS,
  ROM_ACCURACY,
  ROM_TOPICS,
  ROM_GROUP_BADGES,
  ACCURACY_LABEL_KEYS,
  TOPIC_LABEL_KEYS,
  normalizeSearch,
  searchTokens,
  groupCounts,
  accuracyCounts,
  romAccuracy,
  filterRomCatalog,
  filterCdImages,
} from '../src/rom-picker.js';
import {
  NES_MAPPER_TABLE,
  NES_MAPPER_BY_ID,
  APPROXIMATE_MAPPER_COUNT,
  UNDETERMINED_MAPPER_COUNT,
  mapperStatus,
  mapperText,
  pickMappers,
} from '../src/nes-mappers.js';
import { NES_MAPPER_NAMES, nesMapperName, inspectNesRom, formatNesRomInfo, mirroringText } from '../src/rom-info.js';
import { supportedMappers } from '../../systems/nes/index.js';
import { makeInesRom } from '../../tests/helpers/fixtures.js';
import { checkRomCatalog } from '../../scripts/check-rom-catalog.mjs';

const NEW_NES_MAPPER_ROMS = [
  'polycore-mapper15.nes', 'polycore-mapper37.nes', 'polycore-mapper42.nes', 'polycore-mapper47.nes',
  'polycore-mapper90.nes', 'polycore-mapper105.nes', 'polycore-mapper118.nes', 'polycore-mapper119.nes',
  'polycore-mapper180.nes', 'polycore-mapper185.nes', 'polycore-mapper206.nes',
  ...Array.from({ length: 16 }, (_, index) => `polycore-mapper${240 + index}.nes`),
];

test('round 36/37/38/39: catalog lists every ROM in tests/roms and the 96 PSX test programs (113 NES, 83 GB, 23 SMS/GG, 96 PSX)', () => {
  const result = checkRomCatalog();
  const explicit = checkRomCatalog({ catalog: ROM_CATALOG });
  assert.equal(explicit.ok, true);
  assert.equal(explicit.files.length, 315);
  assert.deepEqual(explicit.counts, { nes: 113, gb: 83, sms: 23, psx: 96 });
  assert.equal(result.ok, true, `missing=${result.missing} extra=${result.extra} duplicates=${result.duplicates}`);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.extra, []);
  assert.deepEqual(result.duplicates, []);
  assert.deepEqual(result.counts, { nes: 113, gb: 83, sms: 23, psx: 96 });
  assert.equal(result.files.length, 315);
  assert.equal(result.files.filter((file) => file.startsWith('psx/')).length, 96);
  assert.equal(result.files.filter((file) => file.startsWith('psx/programs/')).length, 91);
  assert.equal(result.files.filter((file) => file.startsWith('psx/programs/3d-')).length, 17);
  assert.equal(result.files.filter((file) => file.startsWith('psx/programs/gte-')).length, 26);
  assert.equal(ROM_CATALOG.length, 315);
  const counts = groupCounts(ROM_CATALOG);
  assert.deepEqual(counts, { all: 315, nes: 113, gb: 83, sms: 23, psx: 96 });
  // Every entry has both language texts and a path that matches its folder.
  for (const entry of ROM_CATALOG) {
    assert.ok(ROM_GROUPS.includes(entry.group), `${entry.file} has a known group`);
    assert.ok(entry.de && entry.en, `${entry.file} has DE and EN text`);
    if (entry.group === 'gb') assert.ok(entry.path.startsWith('gb/'), `${entry.file} path in gb/`);
    else if (entry.group === 'sms') assert.ok(entry.path.startsWith('sms/'), `${entry.file} path in sms/`);
    else if (entry.group === 'psx') assert.ok(entry.path.startsWith('psx/'), `${entry.file} path in psx/`);
    else assert.equal(entry.path, entry.file);
  }
  assert.equal(catalogEntry('polycore-mapper255.nes')?.group, 'nes');
  assert.equal(catalogEntry('nope.nes'), null);
});

test('round 22: the checker reports missing, extra and duplicate catalog entries', () => {
  const missingOne = checkRomCatalog({ catalog: ROM_CATALOG.slice(1) });
  assert.equal(missingOne.ok, false);
  assert.deepEqual(missingOne.missing, [ROM_CATALOG[0].path]);
  const extraOne = checkRomCatalog({
    catalog: [...ROM_CATALOG, { ...ROM_CATALOG[0], file: 'ghost.nes', path: 'ghost.nes' }],
  });
  assert.equal(extraOne.ok, false);
  assert.deepEqual(extraOne.extra, ['ghost.nes']);
  const duplicate = checkRomCatalog({ catalog: [...ROM_CATALOG, ROM_CATALOG[0]] });
  assert.equal(duplicate.ok, false);
  assert.deepEqual(duplicate.duplicates, [ROM_CATALOG[0].path]);
});

test('round 22: all 27 new NES mapper ROMs from round 28 are in the catalog', () => {
  assert.equal(NEW_NES_MAPPER_ROMS.length, 27);
  for (const file of NEW_NES_MAPPER_ROMS) {
    const entry = catalogEntry(file);
    assert.ok(entry, `${file} in catalog`);
    assert.equal(entry.group, 'nes');
    assert.ok(entry.de.includes('Mapper'), `${file} label names the mapper`);
  }
  for (const file of ['polycore-mapper15.nes', 'polycore-mapper255.nes', 'polycore-mapper240.nes', 'polycore-mapper90.nes']) {
    assert.ok(ROM_CATALOG.some((entry) => entry.file === file), `${file} listed`);
  }
});

test('round 22: search, system chips, group counts and empty state work on the catalog', () => {
  assert.deepEqual([...ROM_FILTERS], ['all', 'favorites', 'nes', 'gb', 'sms', 'psx']);
  assert.equal(normalizeSearch('  ÄÖÜ  '), 'aou');
  assert.deepEqual(searchTokens('  Mapper   255 '), ['mapper', '255']);

  const all = filterRomCatalog(ROM_CATALOG);
  assert.equal(all.matches, 315);
  assert.equal(all.total, 315);
  assert.deepEqual(all.groups.map((g) => [g.id, g.entries.length, g.total]), [['nes', 113, 113], ['gb', 83, 83], ['sms', 23, 23], ['psx', 96, 96]]);
  assert.equal(all.counts.all, 315);

  const exact = filterRomCatalog(ROM_CATALOG, { query: 'mapper115' });
  assert.equal(exact.matches, 1);
  assert.equal(exact.groups[0].entries[0].file, 'polycore-mapper115.nes');
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'mapper255' }).matches, 2);

  const gbMapper = filterRomCatalog(ROM_CATALOG, { filter: 'gb', query: 'mbc5' });
  assert.deepEqual(gbMapper.groups.map((g) => g.id), ['gb']);
  assert.equal(gbMapper.matches, 3);
  assert.ok(gbMapper.groups[0].entries.every((entry) => entry.group === 'gb'));

  const sms = filterRomCatalog(ROM_CATALOG, { filter: 'sms' });
  assert.equal(sms.matches, 23);
  assert.ok(sms.groups[0].entries.some((entry) => entry.file === 'polycore-gg-demo.gg'));
  assert.equal(filterRomCatalog(ROM_CATALOG, { filter: 'nes' }).matches, 113);
  assert.equal(filterRomCatalog(ROM_CATALOG, { filter: 'gb' }).matches, 83);

  // Search words work in German and English plus system aliases.
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'runde 22' }).matches, 7);
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'game gear' }).matches, 23);
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'gameboy' }).matches, 83);
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'round 27' }).matches, 2);
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'sprite 0' }).groups[0].entries.some((e) => e.file === 'polycore-sprite0.nes'), true);

  // Empty result keeps the structure so the UI can show its empty state and reset.
  const none = filterRomCatalog(ROM_CATALOG, { query: 'gibt es nicht' });
  assert.equal(none.matches, 0);
  assert.ok(none.groups.every((group) => group.entries.length === 0));
  assert.equal(none.counts.all, 315);
  const reset = filterRomCatalog(ROM_CATALOG, { query: '', filter: 'all' });
  assert.equal(reset.matches, 315);
});

test('round 31: the five round-31 ROMs are in the picker and searchable', () => {
  const files = [
    'polycore-savestate-midframe.nes',
    'polycore-savestate-dmc.nes',
    'polycore-savestate-irq.nes',
    'polycore-vrc7-fm.nes',
    'polycore-mapper247-banking.nes',
  ];
  for (const file of files) {
    assert.ok(ROM_CATALOG.some((entry) => entry.file === file), `${file} in catalog`);
    const hit = filterRomCatalog(ROM_CATALOG, { query: file.replace(/\.nes$/, '') });
    assert.ok(hit.groups[0].entries.some((entry) => entry.file === file), `${file} searchable`);
  }
  assert.ok(filterRomCatalog(ROM_CATALOG, { query: 'savestate midframe' }).groups[0].entries.some((e) => e.file === 'polycore-savestate-midframe.nes'));
  assert.ok(filterRomCatalog(ROM_CATALOG, { query: 'opll' }).groups[0].entries.some((e) => e.file === 'polycore-vrc7-fm.nes'));
  assert.equal(romAccuracy(catalogEntry('polycore-vrc7-fm.nes')), 'partial', 'mapper 85 is partial (real OPLL port)');
  assert.equal(romAccuracy(catalogEntry('polycore-mapper247-banking.nes')), 'undetermined');
  assert.equal(romAccuracy(catalogEntry('polycore-savestate-dmc.nes')), 'exact');
});

test('round 41/43/44/45/46: frontend catalog adds the five R46/R47 debug programs, the five R49 CD data path programs, the three R50 programs, the ten R51 SMS/GG/NES programs and the R52 SMS FM program (342 = 315 + 5 + 3 + 5 + 3 + 10 + 1, 112 PSX)', () => {
  assert.equal(ROM_CATALOG.length, 315);
  assert.equal(FRONTEND_ROM_CATALOG.length, 342);
  assert.deepEqual(groupCounts(FRONTEND_ROM_CATALOG), { all: 342, nes: 116, gb: 83, sms: 31, psx: 112 });
  assert.deepEqual(accuracyCounts(FRONTEND_ROM_CATALOG), { all: 342, exact: 292, partial: 48, undetermined: 2, approximate: 0 });
  for (const file of ['dbg-pixels.hex', 'dbg-clip.hex', 'dbg-ot.hex', 'dbg-irq.hex', 'dbg-cpuot.hex']) {
    const entry = catalogEntry(file);
    assert.ok(entry, `${file} is in the frontend catalog`);
    assert.equal(entry.group, 'psx');
    assert.equal(entry.path, `psx/programs/${file}`);
    assert.equal(entry.topic, 'debug');
    assert.equal(romAccuracy(entry), 'exact');
    assert.match(entry.de, /^PSX · Debug · /);
    assert.match(entry.en, /^PSX · Debug · /);
    assert.ok(catalogSummary(file, 'de').length > 20 && catalogSummary(file, 'en').length > 20);
  }
  assert.match(catalogSummary('dbg-pixels.hex', 'en'), /106 counted pixels/);
  assert.match(catalogSummary('dbg-clip.hex', 'en'), /2 clipped primitives, 1 backface, 155 pixels/);
  assert.match(catalogSummary('dbg-ot.hex', 'en'), /500 written pixels, 400 visible pixels, 2 DMA blocks, slots \[7, 11\]/);
  // Round 41: the two R47 programs carry golden values in DE/EN summaries and keywords.
  const irqDe = catalogSummary('dbg-irq.hex', 'de');
  const irqEn = catalogSummary('dbg-irq.hex', 'en');
  for (const text of [irqDe, irqEn]) {
    assert.match(text, /\[0, 1, 4, 5, 6\]/);
    assert.match(text, /\[73h, 72h, 70h, 60h, 40h\]/);
    assert.match(text, /2a589ae1/);
  }
  assert.match(irqDe, /Reihenfolge/);
  assert.match(irqEn, /order/);
  const cpuotDe = catalogSummary('dbg-cpuot.hex', 'de');
  const cpuotEn = catalogSummary('dbg-cpuot.hex', 'en');
  for (const text of [cpuotDe, cpuotEn]) {
    assert.match(text, /14000h/);
    assert.match(text, /\[7, 11\]/);
    assert.match(text, /500 (geschriebene \/|written \/)/);
    assert.match(text, /400 (sichtbare|visible)/);
    assert.match(text, /0 DMA/);
    assert.match(text, /(Quelle|source) cpu/);
    assert.match(text, /518e2e05/);
  }
  const filesFor = (query) => filterRomCatalog(FRONTEND_ROM_CATALOG, { query }).groups.flatMap((g) => g.entries.map((e) => e.file));
  for (const query of ['3D-Kette', 'dbg', 'r46', 'round 46', 'debug']) {
    const hits = filesFor(query);
    for (const file of ['dbg-pixels.hex', 'dbg-clip.hex', 'dbg-ot.hex']) {
      assert.ok(hits.includes(file), `${query} finds ${file}`);
    }
  }
  for (const [query, file] of [
    ['dbg-pixels', 'dbg-pixels.hex'], ['dbg-clip', 'dbg-clip.hex'],
    ['dbg-irq', 'dbg-irq.hex'], ['dbg-cpuot', 'dbg-cpuot.hex'], ['cpuot', 'dbg-cpuot.hex'],
  ]) {
    assert.deepEqual(filesFor(query), [file]);
  }
  assert.ok(filesFor('dbg-ot').includes('dbg-ot.hex'), 'dbg-ot finds dbg-ot.hex (together with dbg-cpuot.hex via dbg + ot tokens)');
  assert.deepEqual(filesFor('dbg').sort(), ['dbg-clip.hex', 'dbg-cpuot.hex', 'dbg-irq.hex', 'dbg-ot.hex', 'dbg-pixels.hex']);
  assert.deepEqual(filesFor('r46').sort(), ['dbg-clip.hex', 'dbg-ot.hex', 'dbg-pixels.hex']);
  assert.deepEqual(filesFor('r47').filter((file) => file.startsWith('dbg-')).sort(), ['dbg-cpuot.hex', 'dbg-irq.hex']);
  assert.deepEqual(filesFor('round 47').filter((file) => file.startsWith('dbg-')).sort(), ['dbg-cpuot.hex', 'dbg-irq.hex']);
  assert.ok(filesFor('irq').includes('dbg-irq.hex'));
  assert.ok(!filesFor('r47').includes('dbg-ot.hex'), 'R47 programs do not match r46/r47 by keyword prefix errors');
  assert.ok(filesFor('r47').every((file) => !file.startsWith('dbg-ot')));
  const chain = filesFor('3D-Kette');
  assert.equal(chain.length, 20, '17 3d-* programs plus the 3 R46 debug programs');
  assert.equal(chain.filter((file) => file.startsWith('3d-')).length, 17);
  assert.equal(chain.filter((file) => file.startsWith('dbg-')).length, 3);
});

test('round 25: round-31 ROMs carry topic groups and short summaries for the ROM info line', () => {
  const expected = [
    ['polycore-savestate-midframe.nes', 'savestate'],
    ['polycore-savestate-dmc.nes', 'savestate'],
    ['polycore-savestate-irq.nes', 'savestate'],
    ['polycore-vrc7-fm.nes', 'audio'],
    ['polycore-mapper247-banking.nes', 'mapper'],
  ];
  assert.deepEqual([...ROM_TOPICS], ['savestate', 'audio', 'spu', 'gte', '3d', 'debug', 'tlb', 'cache', 'mapper', 'mmc3', 'timing', 'mmc5', 'dma', 'cd', 'video', 'io', 'accuracy']);
  assert.deepEqual(TOPIC_LABEL_KEYS, {
    savestate: 'romPicker.topicSaveState',
    audio: 'romPicker.topicAudio',
    spu: 'romPicker.topicSpu',
    gte: 'romPicker.topicGte',
    '3d': 'romPicker.topic3d',
    debug: 'romPicker.topicDebug',
    tlb: 'romPicker.topicTlb',
    cache: 'romPicker.topicCache',
    mapper: 'romPicker.topicMapper',
    mmc3: 'romPicker.topicMmc3',
    timing: 'romPicker.topicTiming',
    mmc5: 'romPicker.topicMmc5',
    dma: 'romPicker.topicDma',
    cd: 'romPicker.topicCd',
    video: 'romPicker.topicVideo',
    io: 'romPicker.topicIo',
    accuracy: 'romPicker.topicAccuracy',
  });
  for (const file of ['spu-adsr.hex', 'spu-loop.hex', 'spu-noise.hex', 'spu-pitch.hex', 'spu-reverb.hex', 'spu-transfer.hex', 'spu-irq.hex']) {
    assert.equal(catalogEntry(file).topic, 'spu', `${file} grouped as Audio/SPU`);
  }
  for (const [file, topic] of expected) {
    const entry = catalogEntry(file);
    assert.equal(entry.topic, topic, `${file} has its topic group`);
    assert.ok(entry.summary?.de && entry.summary?.en, `${file} has DE/EN summary`);
    assert.ok(catalogSummary(file, 'de').length > 30, `${file} DE summary`);
    assert.ok(catalogSummary(file, 'en').length > 30, `${file} EN summary`);
    assert.equal(catalogSummary(file, 'fr'), catalogSummary(file, 'de'), 'unknown language falls back to DE');
    assert.notEqual(catalogSummary(file, 'en'), catalogSummary(file, 'de'));
  }
  assert.match(catalogEntry('polycore-savestate-dmc.nes').de, /^Save-State · /);
  assert.match(catalogEntry('polycore-savestate-dmc.nes').en, /^Save state · /);
  assert.match(catalogEntry('polycore-vrc7-fm.nes').de, /^Audio\/OPLL · /);
  assert.match(catalogEntry('polycore-mapper247-banking.nes').de, /^Mapper · 247 /);
  assert.match(catalogSummary('polycore-vrc7-fm.nes', 'de'), /OPLL/);
  assert.match(catalogSummary('polycore-vrc7-fm.nes', 'en'), /OPLL/);
  assert.match(catalogSummary('polycore-mapper247-banking.nes', 'en'), /nibble wrap/);
  assert.equal(catalogSummary('polycore-demo.nes', 'de'), '');
  assert.equal(catalogSummary('ghost.nes', 'en'), '');
  // Topic search words find exactly the grouped round-31 ROMs.
  const savestate = filterRomCatalog(ROM_CATALOG, { query: 'save-state' });
  assert.deepEqual(savestate.groups[0].entries.map((e) => e.file), [
    'polycore-savestate-midframe.nes', 'polycore-savestate-dmc.nes', 'polycore-savestate-irq.nes',
    'polycore-mmc5-savestate.nes',
  ]);
  assert.deepEqual(filterRomCatalog(ROM_CATALOG, { query: 'audio/opll' }).groups[0].entries.map((e) => e.file), ['polycore-vrc7-fm.nes']);
  assert.deepEqual(filterRomCatalog(ROM_CATALOG, { query: 'mapper247-banking' }).groups[0].entries.map((e) => e.file), ['polycore-mapper247-banking.nes']);
  assert.ok(filterRomCatalog(ROM_CATALOG, { query: 'nibble wrap' }).groups[0].entries.some((e) => e.file === 'polycore-mapper247-banking.nes'));
  // Group prefixes are in the picker labels and the topics match the accuracy buckets.
  assert.equal(romAccuracy(catalogEntry('polycore-savestate-midframe.nes')), 'exact');
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'vrc7-fm', accuracy: 'partial' }).matches, 1);
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'vrc7-fm', accuracy: 'approximate' }).matches, 0);
});

test('round 26: the seven round-32 ROMs are grouped, summarized and searchable', () => {
  const expected = [
    'polycore-mmc3-rev-a.nes',
    'polycore-mmc3-rev-b.nes',
    'polycore-mmc3-rev-c.nes',
    'polycore-mmc3-mcacc.nes',
    'polycore-timing-ntsc.nes',
    'polycore-timing-pal.nes',
    'polycore-timing-dendy.nes',
  ];
  for (const file of expected) {
    const entry = catalogEntry(file);
    assert.ok(entry, `${file} in catalog`);
    assert.equal(entry.group, 'nes');
    const mmc3 = file.includes('mmc3');
    assert.equal(entry.mapper, mmc3 ? 4 : 0, `${file} mapper id`);
    assert.equal(entry.topic, mmc3 ? 'mmc3' : 'timing', `${file} topic`);
    assert.ok(entry.summary?.de && entry.summary?.en, `${file} DE/EN summary`);
    assert.ok(catalogSummary(file, 'de').length > 30, `${file} DE summary`);
    assert.ok(catalogSummary(file, 'en').length > 30, `${file} EN summary`);
    assert.notEqual(catalogSummary(file, 'en'), catalogSummary(file, 'de'));
  }
  assert.match(catalogEntry('polycore-mmc3-rev-a.nes').de, /^MMC3-IRQ · Revision A/);
  assert.match(catalogEntry('polycore-mmc3-rev-a.nes').en, /^MMC3 IRQ · revision A/);
  assert.match(catalogEntry('polycore-mmc3-mcacc.nes').de, /^MMC3-IRQ · MC-ACC/);
  assert.match(catalogEntry('polycore-timing-dendy.nes').de, /^Timing · Dendy/);
  assert.match(catalogEntry('polycore-timing-ntsc.nes').en, /^Timing · NTSC/);
  assert.match(catalogSummary('polycore-timing-dendy.nes', 'de'), /Scanline 291/);
  assert.match(catalogSummary('polycore-mmc3-mcacc.nes', 'en'), /prescaler/);
  // Search finds the new ROMs by file name, topic words and summary text.
  assert.deepEqual(
    filterRomCatalog(ROM_CATALOG, { query: 'mmc3-rev' }).groups[0].entries.map((e) => e.file),
    ['polycore-mmc3-rev-a.nes', 'polycore-mmc3-rev-b.nes', 'polycore-mmc3-rev-c.nes'],
  );
  assert.deepEqual(
    filterRomCatalog(ROM_CATALOG, { query: 'fallflanken' }).groups[0].entries.map((e) => e.file),
    ['polycore-mmc3-mcacc.nes'],
  );
  assert.deepEqual(
    filterRomCatalog(ROM_CATALOG, { query: 'byte 12' }).groups[0].entries.map((e) => e.file),
    ['polycore-timing-ntsc.nes', 'polycore-timing-pal.nes', 'polycore-timing-dendy.nes'],
  );
  assert.deepEqual(
    filterRomCatalog(ROM_CATALOG, { query: 'scanline 291' }).groups[0].entries.map((e) => e.file),
    ['polycore-timing-dendy.nes'],
  );
  // Mapper 4 is partial, mapper 0 is exact; mapper 247 is not determinable.
  for (const file of expected.slice(0, 4)) assert.equal(romAccuracy(catalogEntry(file)), 'partial', `${file} partial`);
  for (const file of expected.slice(4)) assert.equal(romAccuracy(catalogEntry(file)), 'exact', `${file} exact`);
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'scanline 291', accuracy: 'exact' }).matches, 1);
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'mc-acc', accuracy: 'partial' }).matches, 4);
});

test('round 27: the seven round-33 MMC5 ROMs are grouped, summarized and searchable', () => {
  const expected = [
    'polycore-mmc5-memory.nes',
    'polycore-mmc5-nametables.nes',
    'polycore-mmc5-graphics.nes',
    'polycore-mmc5-audio.nes',
    'polycore-mmc5-irq.nes',
    'polycore-mmc5-multiplier.nes',
    'polycore-mmc5-savestate.nes',
  ];
  assert.ok(ROM_TOPICS.includes('mmc5'));
  assert.equal(TOPIC_LABEL_KEYS.mmc5, 'romPicker.topicMmc5');
  for (const file of expected) {
    const entry = catalogEntry(file);
    assert.ok(entry, `${file} in catalog`);
    assert.equal(entry.group, 'nes');
    assert.equal(entry.mapper, 5, `${file} mapper id`);
    assert.equal(entry.topic, 'mmc5', `${file} topic`);
    assert.match(entry.de, /^MMC5 · /);
    assert.match(entry.en, /^MMC5 · /);
    assert.ok(entry.summary?.de && entry.summary?.en, `${file} DE/EN summary`);
    assert.ok(catalogSummary(file, 'de').length > 30, `${file} DE summary`);
    assert.ok(catalogSummary(file, 'en').length > 30, `${file} EN summary`);
    assert.notEqual(catalogSummary(file, 'en'), catalogSummary(file, 'de'));
    assert.equal(romAccuracy(entry), 'partial', `${file} is partial (mapper 5)`);
  }
  assert.match(catalogSummary('polycore-mmc5-audio.nes', 'de'), /Pulse invertiert.*PCM 2× linear/);
  assert.match(catalogSummary('polycore-mmc5-audio.nes', 'en'), /pulses inverted.*PCM 2× linear/);
  assert.match(catalogSummary('polycore-mmc5-multiplier.nes', 'de'), /173×211/);
  assert.match(catalogSummary('polycore-mmc5-savestate.nes', 'en'), /MMC5 v1/);
  assert.match(catalogSummary('polycore-mmc5a.nes', 'de'), /Pin-Eingänge über setMmc5aPinInputs.*Board-Verdrahtung bleibt offen/);
  assert.match(catalogSummary('polycore-mmc5a.nes', 'en'), /pin inputs via setMmc5aPinInputs.*external board wiring remains open/);
  // Topic search finds the catalog MMC5 entries; all count as partial.
  const mmc5 = filterRomCatalog(ROM_CATALOG, { query: 'mmc5' });
  assert.equal(mmc5.matches, 13);
  const mmc5Files = mmc5.groups[0].entries.map((e) => e.file);
  for (const file of expected) assert.ok(mmc5Files.includes(file), `${file} found by mmc5 search`);
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'mmc5', accuracy: 'partial' }).matches, 13);
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'extended attributes' }).groups[0].entries.some((e) => e.file === 'polycore-mmc5-nametables.nes'), true);
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'pcm irq' }).groups[0].entries.some((e) => e.file === 'polycore-mmc5-audio.nes'), true);
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'mmc5-multiplier' }).matches, 1);
});

test('round 28: the two round-34 MMC5 ROMs are grouped, summarized and searchable', () => {
  const expected = ['polycore-mmc5-exram-arbitration.nes', 'polycore-mmc5-split.nes'];
  for (const file of expected) {
    const entry = catalogEntry(file);
    assert.ok(entry, `${file} in catalog`);
    assert.equal(entry.group, 'nes');
    assert.equal(entry.mapper, 5, `${file} mapper id`);
    assert.equal(entry.topic, 'mmc5', `${file} topic`);
    assert.match(entry.de, /^MMC5 · /);
    assert.match(entry.en, /^MMC5 · /);
    assert.ok(entry.summary?.de && entry.summary?.en, `${file} DE/EN summary`);
    assert.ok(catalogSummary(file, 'de').length > 30, `${file} DE summary`);
    assert.ok(catalogSummary(file, 'en').length > 30, `${file} EN summary`);
    assert.notEqual(catalogSummary(file, 'en'), catalogSummary(file, 'de'));
    assert.equal(romAccuracy(entry), 'partial', `${file} is partial (mapper 5)`);
  }
  assert.match(catalogEntry('polycore-mmc5-exram-arbitration.nes').de, /^MMC5 · ExRAM-Arbitration/);
  assert.match(catalogEntry('polycore-mmc5-exram-arbitration.nes').en, /^MMC5 · ExRAM arbitration/);
  assert.match(catalogEntry('polycore-mmc5-split.nes').de, /^MMC5 · Split-Fetch/);
  assert.match(catalogEntry('polycore-mmc5-split.nes').en, /^MMC5 · split fetch/);
  assert.match(catalogSummary('polycore-mmc5-exram-arbitration.nes', 'de'), /Modus 0\/1 \(CPU\) bzw\. Modus 2\/3 \(PPU\)/);
  assert.match(catalogSummary('polycore-mmc5-exram-arbitration.nes', 'en'), /same-dot conflict mode 0\/1 \(CPU\) or mode 2\/3 \(PPU\)/);
  assert.match(catalogSummary('polycore-mmc5-split.nes', 'de'), /x = 8·T − \(SCX & 7\)/);
  assert.match(catalogSummary('polycore-mmc5-split.nes', 'en'), /x = 8·T − \(SCX & 7\)/);
  // Shared MMC5 topic words plus the specific summary phrases find both ROMs.
  const mmc5 = filterRomCatalog(ROM_CATALOG, { query: 'mmc5' });
  assert.equal(mmc5.matches, 13);
  for (const file of expected) assert.ok(mmc5.groups[0].entries.some((e) => e.file === file), `${file} found by mmc5 search`);
  assert.ok(filterRomCatalog(ROM_CATALOG, { query: 'gleichtakt' }).groups[0].entries.some((e) => e.file === 'polycore-mmc5-exram-arbitration.nes'));
  assert.ok(filterRomCatalog(ROM_CATALOG, { query: 'fine-x' }).groups[0].entries.some((e) => e.file === 'polycore-mmc5-split.nes'));
  assert.deepEqual(filterRomCatalog(ROM_CATALOG, { query: 'grün oder rot' }).groups[0].entries.map((e) => e.file), ['polycore-mmc5-exram-arbitration.nes']);
  assert.deepEqual(filterRomCatalog(ROM_CATALOG, { query: 'zehn split-konfigurationen' }).groups[0].entries.map((e) => e.file), ['polycore-mmc5-split.nes']);
  // Topic words apply to all eleven entries with topic mmc5 (the two old MMC5 ROMs have no topic).
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'arbitration', accuracy: 'partial' }).matches, 11);
});

test('round 29: the 16 round-35 SMS/GG ROMs carry labels, summaries and search terms', () => {
  const files = [
    'polycore-r35-vdp-line-irq.sms', 'polycore-r35-vdp-flags.sms', 'polycore-r35-vdp-sprites.sms',
    'polycore-r35-vdp-scroll-lock.sms', 'polycore-r35-vdp-vram-latch.sms', 'polycore-r35-vdp-reg-timing.sms',
    'polycore-r35-gg-cram-latch.gg', 'polycore-r35-psg-tones.sms', 'polycore-r35-psg-noise.sms',
    'polycore-r35-gg-psg-stereo.gg', 'polycore-r35-io-controllers.sms', 'polycore-r35-io-region.sms',
    'polycore-r35-bios-start.sms', 'polycore-r35-gg-boot.gg', 'polycore-r35-sms-savestate.sms',
    'polycore-r35-gg-savestate.gg',
  ];
  assert.equal(files.length, 16);
  for (const file of files) {
    const entry = catalogEntry(file);
    assert.ok(entry, `${file} in catalog`);
    assert.equal(entry.group, 'sms', `${file} group SMS/GG`);
    assert.ok(entry.path.startsWith('sms/'), `${file} path in sms/`);
    assert.match(entry.de, /Runde 35/);
    assert.match(entry.en, /Round 35/);
    assert.ok(entry.de !== entry.en, `${file} has separate DE and EN labels`);
    assert.ok(entry.summary?.de && entry.summary?.en, `${file} has DE and EN summaries`);
    assert.ok(catalogSummary(file, 'de') && catalogSummary(file, 'en'));
    assert.equal(romAccuracy(entry), 'exact', `${file} counts as exact`);
  }
  for (const [query, file] of [
    ['316', 'polycore-r35-vdp-line-irq.sms'],
    ['overflow', 'polycore-r35-vdp-flags.sms'],
    ['priorität', 'polycore-r35-vdp-sprites.sms'],
    ['scroll-lock', 'polycore-r35-vdp-scroll-lock.sms'],
    ['read latch', 'polycore-r35-vdp-vram-latch.sms'],
    ['cram latch', 'polycore-r35-gg-cram-latch.gg'],
    ['teiler', 'polycore-r35-psg-tones.sms'],
    ['lfsr', 'polycore-r35-psg-noise.sms'],
    ['stereo', 'polycore-r35-gg-psg-stereo.gg'],
    ['controller', 'polycore-r35-io-controllers.sms'],
    ['export', 'polycore-r35-io-region.sms'],
    ['bios', 'polycore-r35-bios-start.sms'],
    ['gg boot', 'polycore-r35-gg-boot.gg'],
    ['sms35', 'polycore-r35-sms-savestate.sms'],
  ]) {
    const hits = filterRomCatalog(ROM_CATALOG, { query }).groups.flatMap((g) => g.entries.map((e) => e.file));
    if (query === 'gg boot') assert.ok(hits.includes(file), `${query} finds ${file}`);
    else assert.ok(hits.includes(file), `${query} finds ${file}`);
  }
  const sms = filterRomCatalog(ROM_CATALOG, { filter: 'sms' });
  assert.equal(sms.matches, 23);
  assert.equal(sms.groups[0].entries.filter((e) => e.file.startsWith('polycore-r35-')).length, 16);
});

test('round 30/31: the three round-36 NES ROMs carry labels, summaries, search terms and accuracy', () => {
  const expected = [
    ['polycore-mmc5-exram-subdot.nes', 'mmc5', 5, 'partial', 'r36', 'subdot'],
    ['polycore-cpu-interrupts.nes', undefined, 0, 'exact', 'r36', 'irq poll'],
    ['polycore-apu-4015.nes', undefined, 0, 'exact', 'r36', 'frame status'],
  ];
  for (const [file, topic, mapper, accuracy, keyword, summaryTerm] of expected) {
    const entry = catalogEntry(file);
    assert.ok(entry, `${file} in catalog`);
    assert.equal(entry.group, 'nes');
    assert.equal(entry.mapper, mapper, `${file} mapper`);
    assert.equal(entry.topic, topic, `${file} topic`);
    assert.equal(romAccuracy(entry), accuracy, `${file} accuracy`);
    assert.ok(entry.de && entry.en, `${file} DE/EN label`);
    assert.ok(entry.summary?.de && entry.summary?.en, `${file} DE/EN summary`);
    assert.notEqual(entry.summary.de, entry.summary.en);
    assert.match(entry.de, /^Runde 36\/37 · /);
    assert.match(entry.en, /^Round 36\/37 · /);
    const hit = filterRomCatalog(ROM_CATALOG, { query: file.replace(/\.nes$/, '') });
    assert.ok(hit.groups[0].entries.some((e) => e.file === file), `${file} searchable by name`);
    assert.ok(filterRomCatalog(ROM_CATALOG, { query: keyword }).groups[0].entries.some((e) => e.file === file), `${file} searchable by ${keyword}`);
    assert.ok(filterRomCatalog(ROM_CATALOG, { query: summaryTerm }).groups[0].entries.some((e) => e.file === file), `${file} searchable by ${summaryTerm}`);
    assert.ok(filterRomCatalog(ROM_CATALOG, { filter: 'nes' }).groups[0].entries.some((e) => e.file === file), `${file} in NES group`);
  }
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'r36' }).matches, 3);
  for (const file of ['polycore-mmc5-exram-subdot.nes', 'polycore-cpu-interrupts.nes', 'polycore-apu-4015.nes']) {
    assert.ok(filterRomCatalog(ROM_CATALOG, { query: 'r37' }).groups[0].entries.some((e) => e.file === file), `${file} searchable by r37`);
  }
  assert.ok(filterRomCatalog(ROM_CATALOG, { query: 'cyclebase' }).groups[0].entries.some((e) => e.file === 'polycore-cpu-interrupts.nes'));
  assert.ok(filterRomCatalog(ROM_CATALOG, { query: '29829' }).groups[0].entries.some((e) => e.file === 'polycore-apu-4015.nes'));
  assert.ok(filterRomCatalog(ROM_CATALOG, { query: 'fetch dot' }).groups[0].entries.some((e) => e.file === 'polycore-mmc5-exram-subdot.nes'));
  assert.equal(filterRomCatalog(ROM_CATALOG, { filter: 'nes' }).matches, 113);
  assert.equal(romAccuracy(catalogEntry('polycore-mmc5-exram-subdot.nes')), 'partial');
  assert.equal(romAccuracy(catalogEntry('polycore-cpu-interrupts.nes')), 'exact');
  assert.equal(romAccuracy(catalogEntry('polycore-apu-4015.nes')), 'exact');
});

test('round 24: the four round-30 ROMs are in the picker and searchable', () => {
  const files = [
    'polycore-mapper19-audio.nes',
    'polycore-fme7-512k.nes',
    'polycore-vrc7b.nes',
    'polycore-mmc5-scanline.nes',
  ];
  for (const file of files) {
    assert.ok(ROM_CATALOG.some((entry) => entry.file === file), `${file} in catalog`);
    const hit = filterRomCatalog(ROM_CATALOG, { query: file.replace(/\.nes$/, '') });
    assert.ok(hit.groups[0].entries.some((entry) => entry.file === file), `${file} searchable`);
  }
  assert.ok(filterRomCatalog(ROM_CATALOG, { query: 'pin22' }).groups[0].entries.some((e) => e.file === 'polycore-mapper19-audio.nes'));
  assert.ok(filterRomCatalog(ROM_CATALOG, { query: 'fme7 512' }).groups[0].entries.some((e) => e.file === 'polycore-fme7-512k.nes'));
  assert.ok(filterRomCatalog(ROM_CATALOG, { query: 'vrc7b' }).groups[0].entries.some((e) => e.file === 'polycore-vrc7b.nes'));
  assert.ok(filterRomCatalog(ROM_CATALOG, { query: 'mmc5 scanline' }).groups[0].entries.some((e) => e.file === 'polycore-mmc5-scanline.nes'));
});

test('round 24: accuracy chips classify ROMs by mapper status and combine with search and system chips', () => {
  assert.deepEqual([...ROM_ACCURACY], ['all', 'exact', 'partial', 'undetermined', 'approximate']);
  assert.deepEqual(ACCURACY_LABEL_KEYS, {
    all: 'romPicker.accuracyAll',
    exact: 'romPicker.accuracyExact',
    partial: 'romPicker.accuracyPartial',
    undetermined: 'romPicker.accuracyUndetermined',
    approximate: 'romPicker.accuracyApprox',
  });
  // Round 36/37/38/39: 315 ROMs; the MMC5 ROMs count as partial (mapper 5), the
  // two mapper-0 NES ROMs, the 16 SMS/GG ROMs, the 29 PSX test programs of
  // round 36, the 26 GTE programs of round 43 and the 24 TLB/Cache programs
  // of round 44 as exact, mapper 247 (2 ROMs) is undetermined and no ROM is
  // approximate.
  const counts = accuracyCounts(ROM_CATALOG);
  assert.deepEqual(counts, { all: 315, exact: 265, partial: 48, undetermined: 2, approximate: 0 });
  const all = filterRomCatalog(ROM_CATALOG);
  assert.equal(all.accuracy, 'all');
  assert.deepEqual(all.accuracyCounts, counts);

  const grob = filterRomCatalog(ROM_CATALOG, { accuracy: 'approximate' });
  assert.deepEqual(grob.groups.flatMap((g) => g.entries.map((e) => e.file)), []);
  assert.equal(grob.matches, 0);
  const undetermined = filterRomCatalog(ROM_CATALOG, { accuracy: 'undetermined' });
  assert.deepEqual(undetermined.groups.flatMap((g) => g.entries.map((e) => e.file)), [
    'polycore-mapper247.nes', 'polycore-mapper247-banking.nes',
  ]);
  assert.equal(undetermined.matches, 2);
  const partial = filterRomCatalog(ROM_CATALOG, { accuracy: 'partial' });
  assert.equal(partial.matches, 48);
  assert.ok(partial.groups.flatMap((g) => g.entries).some((e) => e.file === 'polycore-mmc5-scanline.nes'));
  for (const file of ['polycore-vrc7.nes', 'polycore-vrc7-fm.nes', 'polycore-vrc7b.nes']) {
    assert.equal(romAccuracy(catalogEntry(file)), 'partial', `${file} is partial`);
  }
  assert.equal(filterRomCatalog(ROM_CATALOG, { accuracy: 'exact' }).matches, 265);
  assert.equal(romAccuracy(catalogEntry('polycore-mmc5.nes')), 'partial');
  assert.equal(romAccuracy(catalogEntry('polycore-demo.nes')), 'exact');
  assert.equal(romAccuracy(catalogEntry('dmg_basic.gb')), 'exact');

  // Search + accuracy, system chip + accuracy, and the empty result.
  const vrc7grob = filterRomCatalog(ROM_CATALOG, { query: 'vrc7', accuracy: 'approximate' });
  assert.equal(vrc7grob.matches, 0);
  const vrc7partial = filterRomCatalog(ROM_CATALOG, { query: 'vrc7', accuracy: 'partial' });
  assert.deepEqual(vrc7partial.groups[0].entries.map((e) => e.file), ['polycore-vrc7.nes', 'polycore-vrc7-fm.nes', 'polycore-vrc7b.nes']);
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'vrc7', accuracy: 'exact' }).matches, 0);
  assert.equal(filterRomCatalog(ROM_CATALOG, { filter: 'nes', accuracy: 'approximate' }).matches, 0);
  assert.equal(filterRomCatalog(ROM_CATALOG, { filter: 'nes', accuracy: 'undetermined' }).matches, 2);
  assert.equal(filterRomCatalog(ROM_CATALOG, { filter: 'gb', accuracy: 'approximate' }).matches, 0);
  assert.equal(filterRomCatalog(ROM_CATALOG, { filter: 'gb', accuracy: 'partial' }).matches, 0);
  assert.equal(filterRomCatalog(ROM_CATALOG, { filter: 'nes', query: 'mmc5', accuracy: 'partial' }).matches, 13);
  assert.equal(filterRomCatalog(ROM_CATALOG, { accuracy: 'nope' }).matches, 315);
  assert.equal(filterRomCatalog(ROM_CATALOG, { accuracy: 'nope' }).accuracy, 'all');
});

test('round 24: favourite filter limits the list and combines with search and accuracy', () => {
  const favorites = ['polycore-vrc7b.nes', 'gb/dmg_basic.gb', 'sms/polycore-gg-demo.gg'];
  const fav = filterRomCatalog(ROM_CATALOG, { filter: 'favorites', favorites });
  assert.equal(fav.matches, 3);
  assert.equal(fav.favoriteCount, 3);
  assert.deepEqual(fav.groups.map((g) => [g.id, g.entries.length]), [['nes', 1], ['gb', 1], ['sms', 1], ['psx', 0]]);
  assert.equal(filterRomCatalog(ROM_CATALOG, { filter: 'favorites', favorites, query: 'vrc7' }).matches, 1);
  assert.equal(filterRomCatalog(ROM_CATALOG, { filter: 'favorites', favorites, accuracy: 'exact' }).matches, 2);
  assert.equal(filterRomCatalog(ROM_CATALOG, { filter: 'favorites', favorites, accuracy: 'partial' }).matches, 1);
  assert.equal(filterRomCatalog(ROM_CATALOG, { filter: 'favorites', favorites, accuracy: 'approximate' }).matches, 0);
  assert.equal(filterRomCatalog(ROM_CATALOG, { filter: 'favorites', favorites: ['ghost.nes'] }).matches, 0);
  assert.equal(filterRomCatalog(ROM_CATALOG, { filter: 'favorites', favorites: new Set(favorites) }).matches, 3);
  const none = filterRomCatalog(ROM_CATALOG, { filter: 'favorites', favorites: [] });
  assert.equal(none.matches, 0);
  assert.equal(none.favoriteCount, 0);
  assert.equal(none.counts.all, 315);
});

test('round 29: mapper table has all 73 README mapper IDs and flags the approximate ones', () => {
  const sup = supportedMappers();
  const tableIds = NES_MAPPER_TABLE.map((row) => row.id);
  assert.equal(NES_MAPPER_TABLE.length, 73);
  assert.equal(new Set(tableIds).size, 73);
  assert.deepEqual(tableIds, sup, 'mapper table IDs equal the supported NES mappers');

  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  const block = readme.slice(readme.indexOf('**Vollständige Mapper-Tabelle'));
  const tableStart = block.indexOf('| Mapper');
  assert.ok(tableStart >= 0, 'README mapper table present');
  const tableText = block.slice(tableStart, block.indexOf('\n\n', tableStart));
  // README rows may group several IDs in one cell (e.g. "| 16, 159 | Bandai FCG |").
  const mentioned = [...tableText.matchAll(/^\|\s*([\d,\s]+?)\s*\|/gm)]
    .flatMap((match) => match[1].split(',').map((part) => Number(part.trim())))
    .filter((id) => Number.isInteger(id));
  // One ID (158) is mentioned in two README rows; the unique set must be the 73 supported IDs.
  const readmeIds = [...new Set(mentioned)].sort((a, b) => a - b);
  assert.equal(readmeIds.length, 73);
  assert.deepEqual(readmeIds, [...sup].sort((a, b) => a - b));
  for (const id of tableIds) assert.ok(readmeIds.includes(id), `mapper ${id} in README table`);

  // Round 26: 0 approximate mappers like the core; mapper 247 is undetermined (fallback).
  const approxIds = NES_MAPPER_TABLE.filter((row) => row.approximate).map((row) => row.id);
  const undeterminedIds = NES_MAPPER_TABLE.filter((row) => row.undetermined).map((row) => row.id);
  assert.equal(APPROXIMATE_MAPPER_COUNT, 0);
  assert.deepEqual(approxIds, []);
  assert.equal(UNDETERMINED_MAPPER_COUNT, 1);
  assert.deepEqual(undeterminedIds, [247]);
  assert.equal(mapperStatus(NES_MAPPER_BY_ID[247]), 'undetermined');
  assert.match(mapperText(NES_MAPPER_BY_ID[247].limits, 'de'), /Nicht bestimmbar/);
  assert.match(mapperText(NES_MAPPER_BY_ID[247].limits, 'en'), /Not determinable/);
  assert.match(mapperText(NES_MAPPER_BY_ID[247].limits, 'en'), /FCEUX/);
  assert.match(mapperText(NES_MAPPER_BY_ID[247].limits, 'en'), /Mesen/);
  assert.match(mapperText(NES_MAPPER_BY_ID[247].limits, 'en'), /MAME/);
  assert.match(mapperText(NES_MAPPER_BY_ID[247].limits, 'en'), /no mapper 247 code/);
  const statusCounts = { full: 0, partial: 0, approximate: 0, undetermined: 0 };
  for (const row of NES_MAPPER_TABLE) statusCounts[mapperStatus(row)] += 1;
  assert.deepEqual(statusCounts, { full: 42, partial: 30, approximate: 0, undetermined: 1 });
  assert.equal(statusCounts.full + statusCounts.partial + statusCounts.undetermined, sup.length);
  assert.match(mapperText(NES_MAPPER_BY_ID[4].note, 'de'), /Revisionen A\/B\/C\/MC-ACC/);
  assert.match(mapperText(NES_MAPPER_BY_ID[4].note, 'en'), /revisions A\/B\/C\/MC-ACC/);
  assert.match(mapperText(NES_MAPPER_BY_ID[4].limits, 'en'), /three CPU M2-low samples/);
  assert.match(mapperText(NES_MAPPER_BY_ID[4].note, 'en'), /reload lockout/);
  assert.match(mapperText(NES_MAPPER_BY_ID[4].note, 'de'), /Reload-Lockout/);
  for (const id of [5, 19, 69, 85]) assert.equal(mapperStatus(NES_MAPPER_BY_ID[id]), 'partial');
  assert.match(mapperText(NES_MAPPER_BY_ID[5].limits, 'en'), /Scanline detection snoops/);
  assert.match(mapperText(NES_MAPPER_BY_ID[5].limits, 'en'), /Notes \(deliberate model limits, not errors\)/);
  assert.match(mapperText(NES_MAPPER_BY_ID[5].limits, 'en'), /digital audio \(both pulses inverted on the shared APU pulse LUT, PCM negative linear, 255 = -2× DMC full scale\)/);
  assert.match(mapperText(NES_MAPPER_BY_ID[5].limits, 'en'), /split boundary x = 8·T − \(SCX & 7\)/);
  assert.match(mapperText(NES_MAPPER_BY_ID[5].limits, 'en'), /ExRAM same-dot rule/);
  assert.match(mapperText(NES_MAPPER_BY_ID[5].limits, 'en'), /MMC5A !\(M2\) is only a strobe event \(cycle\/dot\), not a waveform/);
  assert.match(mapperText(NES_MAPPER_BY_ID[5].limits, 'en'), /external MMC5A board wiring is unknown/);
  assert.match(mapperText(NES_MAPPER_BY_ID[5].limits, 'en'), /MMC5A reset detection only via detectReset\(\)\/reset/);
  assert.match(mapperText(NES_MAPPER_BY_ID[5].limits, 'en'), /64 KiB superset/);
  assert.match(mapperText(NES_MAPPER_BY_ID[5].limits, 'de'), /Notizen \(bewusste Modellgrenzen, kein Fehler\)/);
  assert.match(mapperText(NES_MAPPER_BY_ID[5].limits, 'de'), /Audio digital \(beide Pulse invertiert mit gemeinsamer APU-Puls-LUT, PCM negativ linear, 255 = −2× DMC-Vollausschlag\)/);
  assert.match(mapperText(NES_MAPPER_BY_ID[5].limits, 'de'), /Split-Grenze x = 8·T − \(SCX & 7\)/);
  assert.match(mapperText(NES_MAPPER_BY_ID[5].limits, 'de'), /ExRAM-Regel im Gleichtakt/);
  assert.match(mapperText(NES_MAPPER_BY_ID[5].limits, 'de'), /MMC5A-!\(M2\) nur Strobe-Event \(Cycle\/Dot\), keine Wellenform/);
  assert.match(mapperText(NES_MAPPER_BY_ID[5].limits, 'de'), /externe MMC5A-Board-Verdrahtung unbekannt/);
  assert.match(mapperText(NES_MAPPER_BY_ID[5].limits, 'de'), /MMC5A-Reset-Erkennung nur über detectReset\(\)\/Reset/);
  assert.match(mapperText(NES_MAPPER_BY_ID[5].limits, 'de'), /64-KiB-Superset/);
  assert.match(mapperText(NES_MAPPER_BY_ID[5].note, 'en'), /MMC5A \(NES 2.0 submapper 1\)/);
  assert.match(mapperText(NES_MAPPER_BY_ID[19].limits, 'en'), /pin 22 input/);
  assert.match(mapperText(NES_MAPPER_BY_ID[69].limits, 'en'), /512 KiB FME-7 has no audio/);
  assert.match(mapperText(NES_MAPPER_BY_ID[85].limits, 'en'), /no resonator/);
  assert.match(mapperText(NES_MAPPER_BY_ID[85].limits, 'en'), /never clocked/);
  assert.match(mapperText(NES_MAPPER_BY_ID[85].note, 'en'), /OPLL port from emu2413/);
  assert.match(mapperText(NES_MAPPER_BY_ID[85].limits, 'de'), /keinen Resonator/);
  assert.equal(mapperStatus(NES_MAPPER_BY_ID[1]), 'partial');
  assert.equal(mapperStatus(NES_MAPPER_BY_ID[0]), 'full');
  // Round 23: align the remaining stale flags with the core and README.
  assert.equal(mapperStatus(NES_MAPPER_BY_ID[4]), 'partial');
  assert.match(mapperText(NES_MAPPER_BY_ID[4].limits, 'de'), /NES 2\.0/);
  assert.match(mapperText(NES_MAPPER_BY_ID[4].limits, 'en'), /PRG RAM protect/);
  assert.doesNotMatch(mapperText(NES_MAPPER_BY_ID[4].limits, 'en'), /is missing/);
  assert.equal(mapperStatus(NES_MAPPER_BY_ID[6]), 'partial');
  assert.equal(mapperStatus(NES_MAPPER_BY_ID[9]), 'full');
  assert.equal(mapperStatus(NES_MAPPER_BY_ID[11]), 'full');
  assert.equal(mapperStatus(NES_MAPPER_BY_ID[15]), 'partial');
  assert.equal(mapperStatus(NES_MAPPER_BY_ID[215]), 'partial');
  for (const row of NES_MAPPER_TABLE) {
    assert.ok(row.name, `mapper ${row.id} has a name`);
    assert.ok(mapperText(row.note, 'de') && mapperText(row.note, 'en'), `mapper ${row.id} has DE/EN notes`);
    assert.ok(mapperText(row.board, 'de') && mapperText(row.board, 'en'), `mapper ${row.id} has DE/EN board`);
  }

  assert.equal(pickMappers().matches, 73);
  const approxOnly = pickMappers({ approximateOnly: true });
  assert.equal(approxOnly.matches, 0);
  assert.deepEqual(approxOnly.entries.map((row) => row.id), []);
  assert.equal(approxOnly.approximateCount, 0);
  const undeterminedOnly = pickMappers({ undeterminedOnly: true });
  assert.equal(undeterminedOnly.matches, 1);
  assert.deepEqual(undeterminedOnly.entries.map((row) => row.id), [247]);
  assert.equal(undeterminedOnly.undeterminedCount, 1);
  assert.equal(pickMappers({ query: 'nicht bestimmbar' }).entries.some((row) => row.id === 247), true);
  assert.equal(pickMappers({ query: 'fallback' }).entries.some((row) => row.id === 247), true);
  assert.equal(pickMappers({ query: 'revision mc-acc' }).entries.some((row) => row.id === 4), true);
  assert.equal(pickMappers({ query: 'vrc7' }).matches, 1);
  assert.equal(pickMappers({ query: 'opll' }).matches, 1);
  const idSearch = pickMappers({ query: '115' });
  assert.ok(idSearch.entries.some((row) => row.id === 115));
  assert.equal(pickMappers({ query: 'zzzzz' }).matches, 0);
  assert.equal(mapperText({ de: 'Deutsch', en: 'English' }, 'de'), 'Deutsch');
  assert.equal(mapperText({ de: 'Deutsch', en: 'English' }, 'en'), 'English');
});

test('round 29: mapper names cover all 73 IDs and ROM info shows mirroring and approximate warning', () => {
  assert.equal(Object.keys(NES_MAPPER_NAMES).length, 73);
  assert.equal(NES_MAPPER_NAMES[85], 'VRC7');
  assert.equal(NES_MAPPER_NAMES[255], '110-in-1 (mapper 225 duplicate)');
  assert.equal(NES_MAPPER_NAMES[115], 'Kasheng SFC');
  assert.equal(NES_MAPPER_NAMES[248], 'Kasheng SFC (mapper 248 alias)');
  assert.equal(nesMapperName(69), 'Sunsoft FME-7');
  assert.equal(nesMapperName(999), 'Unknown mapper');
  assert.equal(mirroringText('vertical', 'en'), 'vertical');
  assert.equal(mirroringText('vertical', 'de'), 'vertikal');
  assert.equal(mirroringText('four', 'en'), 'four-screen');
  assert.equal(mirroringText('four', 'de'), 'Four-Screen');

  const base = { prg: new Uint8Array(16384), chr: new Uint8Array(8192) };
  const vertical = inspectNesRom(makeInesRom({ ...base, mirroring: 'vertical', mapper: 0 }));
  assert.equal(vertical.mirroring, 'vertical');
  assert.match(formatNesRomInfo(vertical, 'en'), /Mirroring: vertical/);
  assert.match(formatNesRomInfo(vertical, 'de'), /Spiegelung: vertikal/);

  const horizontal = inspectNesRom(makeInesRom({ ...base, mirroring: 'horizontal', mapper: 0 }));
  assert.equal(horizontal.mirroring, 'horizontal');
  assert.match(formatNesRomInfo(horizontal, 'en'), /Mirroring: horizontal/);
  assert.match(formatNesRomInfo(horizontal, 'de'), /Spiegelung: horizontal/);

  const four = inspectNesRom(makeInesRom({ ...base, fourScreen: true, mapper: 0 }));
  assert.equal(four.mirroring, 'four');
  assert.match(formatNesRomInfo(four, 'en'), /Mirroring: four-screen/);
  assert.match(formatNesRomInfo(four, 'de'), /Spiegelung: Four-Screen/);

  const vrc7 = inspectNesRom(makeInesRom({ ...base, mapper: 85 }));
  assert.match(formatNesRomInfo(vrc7, 'en'), /Mapper #85 · VRC7 · supported/);
  assert.doesNotMatch(formatNesRomInfo(vrc7, 'en'), /⚠ approximate/);
  assert.doesNotMatch(formatNesRomInfo(vrc7, 'de'), /⚠ grob nachgebildet/);
  const m247 = inspectNesRom(makeInesRom({ ...base, mapper: 247 }));
  assert.match(formatNesRomInfo(m247, 'en'), /⚠ not determinable \(fallback\)/);
  assert.match(formatNesRomInfo(m247, 'de'), /⚠ nicht bestimmbar \(Fallback\)/);
  assert.doesNotMatch(formatNesRomInfo(m247, 'en'), /⚠ approximate/);
  assert.doesNotMatch(formatNesRomInfo(m247, 'de'), /⚠ grob nachgebildet/);
  const nrom = inspectNesRom(makeInesRom({ ...base, mapper: 0 }));
  assert.doesNotMatch(formatNesRomInfo(nrom, 'en'), /approximate/);
  assert.doesNotMatch(formatNesRomInfo(nrom, 'de'), /grob nachgebildet/);
});

test('round 42: frontend catalog adds the three R48 CD-audio/DMA4 programs with DE/EN labels, summaries, keywords and image note', () => {
  const r48 = ['cd-xa.hex', 'cd-cdda.hex', 'dma4.hex'];
  assert.equal(FRONTEND_ROM_CATALOG.length, 342);
  const r48Entries = FRONTEND_ROM_CATALOG.filter((entry) => r48.includes(entry.file));
  assert.equal(r48Entries.length, 3);
  for (const entry of r48Entries) {
    assert.equal(entry.group, 'psx');
    assert.equal(romAccuracy(entry), 'exact');
    assert.match(entry.de, /^PSX · CD-Audio · /);
    assert.match(entry.en, /^PSX · CD audio · /);
    for (const keyword of ['cd', 'xa', 'cdda', 'dma4', 'r48']) {
      assert.ok(entry.keywords.split(' ').includes(keyword), `${entry.file} keywords include ${keyword}`);
    }
    assert.ok(entry.keywords.includes('round 48'), `${entry.file} keywords include round 48`);
    assert.match(catalogSummary(entry.file, 'de'), /R48-Test-Image \(tests\/psx\/images\/polycore-r48-cd\.img\)/);
    assert.match(catalogSummary(entry.file, 'en'), /R48 test image \(tests\/psx\/images\/polycore-r48-cd\.img\)/);
    assert.match(catalogSummary(entry.file, 'de'), /das das Frontend beim Start aus dem Picker lädt/);
    assert.match(catalogSummary(entry.file, 'en'), /which the frontend loads at start from the picker/);
    assert.doesNotMatch(entry.de + entry.en + entry.keywords + catalogSummary(entry.file, 'de') + catalogSummary(entry.file, 'en'), /⚠/);
  }
  const filesFor = (query) => filterRomCatalog(FRONTEND_ROM_CATALOG, { query }).groups.flatMap((g) => g.entries.map((e) => e.file));
  for (const query of ['cd', 'xa', 'cdda', 'dma4', 'r48']) {
    const hits = filesFor(query);
    for (const file of r48) assert.ok(hits.includes(file), `${query} finds ${file}`);
  }
  assert.deepEqual(filesFor('r48').sort(), r48.slice().sort());
  assert.equal(filesFor('dma4').length, 8, '3 R48 programs plus all 5 R49 data path programs share the dma4 keyword');
  assert.ok(filesFor('dma4').includes('dma4-timing.hex'), 'R49 dma4-timing matches dma4');
  assert.ok(filesFor('dma4').includes('dma3.hex'), 'R49 dma3 also carries the shared dma4 keyword');
  assert.equal(catalogEntry('cd-xa.hex').topic, 'audio');
  assert.equal(catalogEntry('cd-cdda.hex').topic, 'audio');
  assert.equal(catalogEntry('dma4.hex').topic, 'dma');
});

test('round 43: frontend catalog adds the five R49 CD data path programs and lists the three CD test images separately', () => {
  const r49 = ['edcecc-error.hex', 'subchannel-q.hex', 'ring-overflow.hex', 'dma3.hex', 'dma4-timing.hex'];
  const topics = { 'edcecc-error.hex': 'cd', 'subchannel-q.hex': 'cd', 'ring-overflow.hex': 'cd', 'dma3.hex': 'dma', 'dma4-timing.hex': 'dma' };
  assert.equal(FRONTEND_ROM_CATALOG.length, 342);
  const r49Entries = FRONTEND_ROM_CATALOG.filter((entry) => r49.includes(entry.file));
  assert.equal(r49Entries.length, 5);
  for (const file of r49) {
    assert.ok(ROM_CATALOG.every((entry) => entry.file !== file), `${file} is not in the 315 entry base list`);
    const entry = catalogEntry(file);
    assert.ok(entry, `${file} is in the frontend catalog`);
    assert.equal(entry.group, 'psx');
    assert.equal(entry.path, `psx/programs/${file}`);
    assert.equal(entry.topic, topics[file]);
    assert.equal(romAccuracy(entry), 'exact');
    assert.match(entry.de, /^PSX · CD-Datenpfad · /);
    assert.match(entry.en, /^PSX · CD data path · /);
    for (const keyword of ['cd', 'cdrom', 'r49', 'image', 'image-needed']) {
      assert.ok(entry.keywords.split(' ').includes(keyword), `${file} keywords include ${keyword}`);
    }
    assert.ok(entry.keywords.includes('round 49'), `${file} keywords include round 49`);
    assert.match(catalogSummary(file, 'de'), /R49-Test-Image \(tests\/psx\/images\/polycore-r49-cd\.img\), das das Frontend beim Start aus dem Picker lädt/);
    assert.match(catalogSummary(file, 'en'), /R49 test image \(tests\/psx\/images\/polycore-r49-cd\.img\), which the frontend loads at start from the picker/);
    assert.doesNotMatch(entry.de + entry.en + entry.keywords + catalogSummary(file, 'de') + catalogSummary(file, 'en'), /⚠/);
  }
  const filesFor = (query) => filterRomCatalog(FRONTEND_ROM_CATALOG, { query }).groups.flatMap((g) => g.entries.map((e) => e.file));
  assert.deepEqual(filesFor('r49').filter((file) => file !== 'cd-shell-door.hex').sort(), r49.slice().sort(), 'r49 finds the five R49 programs');
  assert.ok(filesFor('r49').includes('cd-shell-door.hex'), 'r49 also finds cd-shell-door.hex because its summary names the R49 test image');
  for (const query of ['round 49']) {
    const hits = filesFor(query);
    for (const file of r49) assert.ok(hits.includes(file), `${query} finds ${file}`);
  }
  for (const [query, file] of [
    ['edcecc-error', 'edcecc-error.hex'], ['subchannel-q', 'subchannel-q.hex'],
    ['ring-overflow', 'ring-overflow.hex'], ['dma3', 'dma3.hex'], ['dma4-timing', 'dma4-timing.hex'],
  ]) {
    assert.ok(filesFor(query).includes(file), `${query} finds ${file}`);
  }
  assert.ok(filesFor('edc').includes('edcecc-error.hex'));
  assert.ok(filesFor('ecc').includes('edcecc-error.hex'));
  assert.ok(filesFor('subchannel').includes('subchannel-q.hex'));
  assert.ok(filesFor('ring').includes('ring-overflow.hex'));
  assert.ok(filesFor('dma4').includes('dma4-timing.hex'));
  assert.ok(catalogSummary('ring-overflow.hex', 'en').includes('ring overrun'));

  // CD images are a separate catalog section: three raw test images, not ROM programs.
  assert.equal(FRONTEND_CD_IMAGE_CATALOG.length, 3);
  assert.deepEqual(FRONTEND_CD_IMAGE_CATALOG.map((entry) => entry.file), ['polycore-r41-cd.img', 'polycore-r48-cd.img', 'polycore-r49-cd.img']);
  for (const entry of FRONTEND_CD_IMAGE_CATALOG) {
    assert.equal(entry.kind, 'cd-image');
    assert.equal(entry.path, `psx/images/${entry.file}`);
    assert.match(entry.de, /^PSX · CD-Image · R(41|48|49) Test-Image/);
    assert.match(entry.en, /^PSX · CD image · R(41|48|49) test image/);
    assert.ok(entry.summary.de.length > 40 && entry.summary.en.length > 40);
    assert.notEqual(entry.summary.de, entry.summary.en);
    assert.ok(entry.keywords.includes('psx') && entry.keywords.includes('cd') && entry.keywords.includes('image'));
    assert.doesNotMatch(JSON.stringify(entry), /⚠/);
    assert.equal(FRONTEND_ROM_CATALOG.some((e) => e.file === entry.file), false);
    assert.equal(entry.byteLength, entry.sectors * 2352);
    const bytes = readFileSync(new URL(`../../tests/${entry.path}`, import.meta.url));
    assert.equal(bytes.length, entry.byteLength, `${entry.file} exists in tests/psx/images/ with the catalog size`);
  }
  assert.equal(FRONTEND_CD_IMAGE_CATALOG[2].sectors, 24);
  assert.deepEqual(FRONTEND_CD_IMAGE_CATALOG[2].programs, [...r49, 'cd-shell-door.hex']);
});

test('round 44: frontend catalog adds the three R50 programs (342 = 339 + 3 with R51/R52, 112 PSX) and the picker switch hides them when off', () => {
  const r50 = ['mdec-decode.hex', 'cd-shell-door.hex', 'memcard-roundtrip.hex'];
  assert.equal(ROM_CATALOG.length, 315);
  assert.equal(FRONTEND_ROM_CATALOG.length, 342);
  assert.deepEqual(FRONTEND_ROM_CATALOG.filter((entry) => entry.r50).map((entry) => entry.file), r50);
  assert.deepEqual(ROM_CATALOG.filter((entry) => entry.r50), [], 'the base catalog has no R50 marker');
  const topics = { 'mdec-decode.hex': 'video', 'cd-shell-door.hex': 'cd', 'memcard-roundtrip.hex': 'io' };
  for (const file of r50) {
    assert.ok(ROM_CATALOG.every((entry) => entry.file !== file), `${file} is not in the 315 entry base list`);
    const entry = catalogEntry(file);
    assert.ok(entry, `${file} is in the frontend catalog`);
    assert.equal(entry.r50, true);
    assert.equal(entry.group, 'psx');
    assert.equal(entry.path, `psx/programs/${file}`);
    assert.equal(entry.topic, topics[file]);
    assert.equal(romAccuracy(entry), 'exact');
    assert.match(entry.de, /^PSX · /);
    assert.match(entry.en, /^PSX · /);
    assert.ok(entry.keywords.split(' ').includes('r50'), `${file} keywords include r50`);
    assert.ok(entry.keywords.includes('round 50'), `${file} keywords include round 50`);
    assert.ok(catalogSummary(file, 'de').length > 40 && catalogSummary(file, 'en').length > 40);
    assert.doesNotMatch(entry.de + entry.en + entry.keywords + catalogSummary(file, 'de') + catalogSummary(file, 'en'), /⚠/);
  }
  assert.match(catalogSummary('cd-shell-door.hex', 'de'), /R49-Test-Image \(tests\/psx\/images\/polycore-r49-cd\.img\)/);
  assert.match(catalogSummary('cd-shell-door.hex', 'en'), /R49 test image \(tests\/psx\/images\/polycore-r49-cd\.img\)/);
  assert.ok(catalogEntry('cd-shell-door.hex').keywords.split(' ').includes('image-needed'));
  assert.equal(catalogEntry('mdec-decode.hex').keywords.split(' ').includes('image-needed'), false);
  assert.equal(catalogEntry('memcard-roundtrip.hex').keywords.split(' ').includes('image-needed'), false);

  const filesFor = (query, options = {}) => filterRomCatalog(FRONTEND_ROM_CATALOG, { query, ...options }).groups.flatMap((g) => g.entries.map((e) => e.file));
  assert.deepEqual(filesFor('r50').sort(), r50.slice().sort());
  assert.ok(filesFor('mdec').includes('mdec-decode.hex'));
  assert.ok(filesFor('memcard').includes('memcard-roundtrip.hex'));
  for (const query of ['shell', 'door', 'seek', 'standby', 'latch']) {
    assert.ok(filesFor(query).includes('cd-shell-door.hex'), `${query} finds cd-shell-door.hex`);
  }
  const on = filterRomCatalog(FRONTEND_ROM_CATALOG);
  assert.equal(on.includeRound50, true);
  assert.equal(on.total, 342);
  assert.deepEqual(on.counts, { all: 342, nes: 116, gb: 83, sms: 31, psx: 112 });
  const off = filterRomCatalog(FRONTEND_ROM_CATALOG, { includeRound50: false });
  assert.equal(off.includeRound50, false);
  assert.equal(off.total, 339);
  assert.equal(off.matches, 339);
  assert.deepEqual(off.counts, { all: 339, nes: 116, gb: 83, sms: 31, psx: 109 });
  assert.deepEqual(off.accuracyCounts, { all: 339, exact: 289, partial: 48, undetermined: 2, approximate: 0 });
  const offFiles = off.groups.flatMap((g) => g.entries.map((e) => e.file));
  for (const file of r50) assert.equal(offFiles.includes(file), false, `switch off hides ${file}`);
  assert.equal(filterRomCatalog(FRONTEND_ROM_CATALOG, { includeRound50: false, query: 'r50' }).matches, 0);
  assert.equal(filesFor('r50', { includeRound50: false }).length, 0);
  assert.equal(filesFor('r50', { filter: 'psx' }).length, 3);
  assert.equal(filterRomCatalog(FRONTEND_ROM_CATALOG, { includeRound50: false, filter: 'psx' }).matches, 109);
});

test('round 45: frontend catalog adds the seven R51 SMS/GG and three R51 NES programs (342 = 315 + 27) with topics, DE/EN labels, summaries and searches', () => {
  const smsFiles = [
    'polycore-r51-sms-graphics1.sms', 'polycore-r51-sms-text.sms', 'polycore-r51-sms-graphics2.sms',
    'polycore-r51-sms-multicolor.sms', 'polycore-r51-sms-tms-sprites.sms', 'polycore-r51-sms-scroll-blank.sms',
    'polycore-r51-gg-graphics2.gg',
  ];
  const nesFiles = ['polycore-r51-nes2-trainer.nes', 'polycore-r51-nes2-ram.nes', 'polycore-r51-nes2-pal.nes'];
  const r51 = [...smsFiles, ...nesFiles];
  assert.equal(ROM_CATALOG.length, 315);
  assert.equal(FRONTEND_ROM_CATALOG.length, 342);
  for (const file of r51) {
    assert.ok(ROM_CATALOG.every((entry) => entry.file !== file), `${file} is not in the 315 entry base list`);
    const entry = catalogEntry(file);
    assert.ok(entry, `${file} is in the frontend catalog`);
    assert.ok(entry.keywords.includes('round 51') && entry.keywords.split(' ').includes('r51'), `${file} keywords name round 51 / r51`);
    assert.ok(catalogSummary(file, 'de').length > 40 && catalogSummary(file, 'en').length > 40, `${file} has DE/EN summaries`);
    assert.notEqual(entry.summary.de, entry.summary.en);
    assert.doesNotMatch(entry.de + entry.en + entry.keywords + entry.summary.de + entry.summary.en, /⚠/);
  }
  for (const file of smsFiles) {
    const entry = catalogEntry(file);
    assert.equal(entry.group, 'sms', `${file} group`);
    assert.equal(entry.path, `sms/${file}`, `${file} path`);
    assert.equal(entry.topic, 'video', `${file} topic`);
    assert.equal(romAccuracy(entry), 'exact');
    assert.match(entry.de, /^SMS · Runde 51 · /);
    assert.match(entry.en, /^SMS · Round 51 · /);
    for (const keyword of ['sms', 'game gear', 'sega', 'tms9918']) assert.ok(entry.keywords.includes(keyword), `${file} keywords include ${keyword}`);
  }
  for (const file of nesFiles) {
    const entry = catalogEntry(file);
    assert.equal(entry.group, 'nes', `${file} group`);
    assert.equal(entry.path, file, `${file} path`);
    assert.equal(entry.topic, 'accuracy', `${file} topic`);
    assert.equal(romAccuracy(entry), 'exact');
    assert.match(entry.de, /^NES · Runde 51 · /);
    assert.match(entry.en, /^NES · Round 51 · /);
    for (const keyword of ['nes', 'famicom', 'nes 2.0']) assert.ok(entry.keywords.includes(keyword), `${file} keywords include ${keyword}`);
  }
  assert.match(catalogSummary('polycore-r51-sms-graphics1.sms', 'de'), /Graphics I: 32x24 Name-Table/);
  assert.match(catalogSummary('polycore-r51-sms-text.sms', 'en'), /Text mode: 40x24 characters/);
  assert.match(catalogSummary('polycore-r51-sms-scroll-blank.sms', 'en'), /blank frame with R1 bit 6 off/);
  assert.match(catalogSummary('polycore-r51-nes2-trainer.nes', 'en'), /trainer bytes/);
  assert.match(catalogSummary('polycore-r51-nes2-pal.nes', 'de'), /PAL-Timing \(50,007 fps\)/);
  const filesFor = (query, options = {}) => filterRomCatalog(FRONTEND_ROM_CATALOG, { query, ...options }).groups.flatMap((g) => g.entries.map((e) => e.file));
  assert.deepEqual(filesFor('r51').sort(), r51.slice().sort(), 'r51 finds the ten R51 programs');
  for (const file of r51) assert.ok(filesFor('round 51').includes(file), `round 51 finds ${file}`);
  assert.equal(filesFor('r51', { filter: 'sms' }).length, 7);
  assert.equal(filesFor('r51', { filter: 'nes' }).length, 3);
  assert.equal(filesFor('r51', { includeRound50: false }).length, 10, 'the R50 switch does not hide R51 programs');
  for (const [query, file] of [
    ['graphics1', 'polycore-r51-sms-graphics1.sms'],
    ['graphics2', 'polycore-r51-sms-graphics2.sms'],
    ['tms sprites', 'polycore-r51-sms-tms-sprites.sms'],
    ['scroll-blank', 'polycore-r51-sms-scroll-blank.sms'],
    ['gg-graphics2', 'polycore-r51-gg-graphics2.gg'],
    ['trainer', 'polycore-r51-nes2-trainer.nes'],
    ['nes 2.0', 'polycore-r51-nes2-ram.nes'],
    ['pal', 'polycore-r51-nes2-pal.nes'],
  ]) {
    assert.ok(filesFor(query).includes(file), `search "${query}" finds ${file}`);
  }
});


test('round 46: frontend catalog adds the R52 SMS FM program with audio topic, DE/EN texts and searches', () => {
  const file = 'polycore-r52-sms-fm.sms';
  assert.equal(FRONTEND_ROM_CATALOG.length, 342);
  const entry = catalogEntry(file);
  assert.ok(entry, `${file} is in the frontend catalog`);
  assert.ok(ROM_CATALOG.every((e) => e.file !== file), `${file} is not in the 315 entry base list`);
  assert.equal(entry.group, 'sms');
  assert.equal(entry.path, `sms/${file}`);
  assert.equal(entry.topic, 'audio');
  assert.equal(romAccuracy(entry), 'exact');
  assert.equal(entry.de, 'SMS · Runde 52 · YM2413-FM-Zusatzmodul');
  assert.equal(entry.en, 'SMS · Round 52 · YM2413 FM add-on');
  assert.ok(entry.keywords.includes('round 52') && entry.keywords.split(' ').includes('r52'));
  for (const word of ['sms', 'ym2413', 'opll', 'fm', 'fmEnabled', 'rhythm', 'sound']) {
    assert.ok(entry.keywords.split(' ').includes(word), `${file} keywords include ${word}`);
  }
  assert.ok(catalogSummary(file, 'de').length > 40 && catalogSummary(file, 'en').length > 40);
  assert.match(catalogSummary(file, 'de'), /YM2413\/OPLL.*neun FM-Kanäle.*Rhythmus-Modus/);
  assert.match(catalogSummary(file, 'en'), /FM add-on \(YM2413\/OPLL\): nine FM channels.*five rhythm voices/);
  assert.doesNotMatch(entry.de + entry.en + entry.keywords + catalogSummary(file, 'de') + catalogSummary(file, 'en'), /⚠/);
  const filesFor = (query, options = {}) => filterRomCatalog(FRONTEND_ROM_CATALOG, { query, ...options }).groups.flatMap((g) => g.entries.map((e) => e.file));
  for (const query of ['r52', 'round 52', 'ym2413', 'opll', 'rhythm', 'fmEnabled']) {
    assert.ok(filesFor(query).includes(file), `${query} finds ${file}`);
  }
  assert.ok(filesFor('r52', { filter: 'sms' }).includes(file));
  const smsGroup = filterRomCatalog(FRONTEND_ROM_CATALOG, { filter: 'sms' }).groups.find((g) => g.id === 'sms');
  assert.equal(smsGroup.total, 31);
  assert.ok(smsGroup.entries.some((e) => e.file === file));
});

test('round 47: picker searches name, topic and system, exposes topic chips data and counts X of 342', () => {
  const all = filterRomCatalog(FRONTEND_ROM_CATALOG);
  assert.equal(all.total, 342);
  assert.equal(all.matches, 342);
  assert.equal(all.topic, 'all');
  assert.equal(all.topicCounts.all, 342);
  assert.equal(all.topics.length, 17);
  assert.equal(all.topicCounts.mmc5, 11);
  assert.equal(all.topicCounts.gte, 26);
  assert.equal(all.topicCounts.audio, 4);
  assert.equal(all.topicCounts.dma, 3);
  assert.equal(all.topicCounts.cd, 4);
  assert.equal(all.topicCounts.video, 8);
  assert.equal(all.topicCounts.io, 1);
  assert.equal(all.topicCounts.accuracy, 3);

  // Topic filter alone and combined with system, accuracy, query and R50 switch.
  const mmc5 = filterRomCatalog(FRONTEND_ROM_CATALOG, { topic: 'mmc5' });
  assert.equal(mmc5.matches, 11);
  assert.ok(mmc5.groups.every((g) => g.entries.every((e) => e.topic === 'mmc5')));
  assert.equal(filterRomCatalog(FRONTEND_ROM_CATALOG, { topic: 'gte', filter: 'psx' }).matches, 26);
  assert.equal(filterRomCatalog(FRONTEND_ROM_CATALOG, { topic: 'gte', filter: 'nes' }).matches, 0);
  assert.equal(filterRomCatalog(FRONTEND_ROM_CATALOG, { topic: 'audio', filter: 'sms' }).matches, 1, 'only the R52 SMS FM program has topic audio on SMS');
  assert.equal(filterRomCatalog(FRONTEND_ROM_CATALOG, { topic: 'audio', accuracy: 'exact' }).matches, 3);
  assert.equal(filterRomCatalog(FRONTEND_ROM_CATALOG, { topic: 'mmc5', query: 'exram' }).matches, 11);
  assert.equal(filterRomCatalog(FRONTEND_ROM_CATALOG, { topic: 'mmc5', query: 'multiplier' }).matches >= 1, true);
  assert.equal(filterRomCatalog(FRONTEND_ROM_CATALOG, { topic: 'mmc5', includeRound50: false }).matches, 11);
  assert.equal(filterRomCatalog(FRONTEND_ROM_CATALOG, { topic: 'nope' }).topic, 'all', 'unknown topic falls back to all');
  assert.equal(filterRomCatalog(FRONTEND_ROM_CATALOG, { topic: 'nope' }).matches, 342);

  // A real search by display name, topic label/id and system words.
  const filesFor = (query, options = {}) => filterRomCatalog(FRONTEND_ROM_CATALOG, { query, ...options }).groups.flatMap((g) => g.entries.map((e) => e.file));
  assert.ok(filesFor('YM2413-FM-Zusatzmodul').includes('polycore-r52-sms-fm.sms'));
  assert.ok(filesFor('Save-State').includes('polycore-savestate-midframe.nes'));
  assert.ok(filesFor('Grafik/Vektorrechnung').includes('gte-flags.hex'));
  assert.ok(filesFor('MMC5').includes('polycore-mmc5.nes'));
  assert.ok(filesFor('Sega Master System').includes('polycore-sms-demo.sms'));
  assert.ok(filesFor('PlayStation').includes('alu.hex'));
  assert.ok(filesFor('Video/VDP').includes('polycore-r51-sms-graphics1.sms'));
  assert.ok(filesFor('Genauigkeit').length >= 3);
  assert.equal(filterRomCatalog(FRONTEND_ROM_CATALOG, { query: 'Sega Master System' }).matches, 31);
  assert.equal(filterRomCatalog(FRONTEND_ROM_CATALOG, { query: 'mmc5', topic: 'mmc5' }).matches >= 11, true);

  // Topic chips switch the CD image section off (images have no topic).
  assert.equal(filterCdImages(FRONTEND_CD_IMAGE_CATALOG, { topic: 'all' }).length, 3);
  assert.equal(filterCdImages(FRONTEND_CD_IMAGE_CATALOG, { topic: 'gte' }).length, 0);

  // UI wiring: toggle + popover, 44 px touch targets, status counter.
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const id of ['rom-picker-topic-bar', 'rom-picker-topic-toggle', 'rom-picker-topics']) {
    assert.ok(html.includes(`id="${id}"`), `picker ${id} present`);
  }
  assert.match(html, /id="rom-picker-topic-toggle"[^>]*aria-controls="rom-picker-topics"/);
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.rom-picker-topics \{[^}]*flex-wrap: wrap/);
  assert.doesNotMatch(css, /\.rom-picker-topics \{[^}]*overflow-x: auto/);
  assert.match(css, /\.rom-picker-chip,\s*\n\.mapper-filter-chip \{[^}]*min-height: 44px/);
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  for (const term of ['romPickerTopicToggle', 'romPickerTopics', 'data-topic', 'pickerTopic', 'pickerFilter', 'TOPIC_LABEL_KEYS']) {
    assert.ok(app.includes(term), `app.js wires ${term}`);
  }
  assert.match(app, /TOPIC_LABEL_KEYS,[^}]*\} from '\.\/rom-picker\.js'/s, 'app.js imports the topic label keys');
});


test('round 48: picker catalog adds the 79 generated R53/R54/R55 ROMs with readable names, badges, summaries, groups and search (421 total)', () => {
  assert.equal(FRONTEND_ROM_CATALOG.length, 342, 'checked-in frontend catalog stays at 342');
  assert.equal(PICKER_ROM_CATALOG.length, 421);
  const generated = PICKER_ROM_CATALOG.filter((entry) => entry.generated === true);
  assert.equal(generated.length, 79);
  assert.deepEqual(groupCounts(PICKER_ROM_CATALOG), { all: 421, nes: 190, gb: 83, sms: 36, psx: 112 });
  assert.deepEqual(accuracyCounts(PICKER_ROM_CATALOG), { all: 421, exact: 341, partial: 78, undetermined: 2, approximate: 0 });
  assert.deepEqual(ROM_GROUP_BADGES, { nes: 'NES', gb: 'GB/GBC', sms: 'SMS/GG', psx: 'PSX' });

  const mapperIds = generated
    .filter((entry) => entry.file.startsWith('polycore-r54-mapper-'))
    .map((entry) => entry.mapper)
    .sort((a, b) => a - b);
  assert.equal(mapperIds.length, 72);
  for (const id of mapperIds) {
    assert.ok(supportedMappers().includes(id), `mapper ${id} is implemented in the core`);
  }
  for (const id of [0, 1, 2, 3, 4, 5, 232, 255]) assert.ok(mapperIds.includes(id));

  const named = [
    'polycore-r53-sprite0.nes', 'polycore-r53-8x16.nes',
    'polycore-r54-sms-overflow-off.sms', 'polycore-r54-sms-nocollision-off.sms',
    'polycore-r54-sms-vint-off.sms', 'polycore-r54-gg-pal-clock.gg',
    'polycore-r55-sms-collision-limit.sms',
  ];
  for (const file of named) {
    assert.ok(FRONTEND_ROM_CATALOG.every((entry) => entry.file !== file), `${file} is not in the checked-in 342 list`);
    const entry = catalogEntry(file);
    assert.ok(entry, `${file} is in the picker catalog`);
    assert.equal(entry.generated, true);
    assert.equal(entry.path, `build/roms/${file}`);
    assert.ok(ROM_GROUPS.includes(entry.group));
    assert.ok(ROM_TOPICS.includes(entry.topic));
    assert.ok(entry.de.length > 20 && entry.en.length > 20, `${file} has readable DE/EN names`);
    assert.ok(entry.summary.de.length > 40 && entry.summary.en.length > 40, `${file} has DE/EN summaries`);
    assert.equal(catalogSummary(file, 'de'), entry.summary.de);
    assert.equal(catalogSummary(file, 'en'), entry.summary.en);
    assert.ok(['r53', 'r54', 'r55'].some((tag) => entry.keywords.split(' ').includes(tag)), `${file} keywords name the round`);
  }
  const overflow = catalogEntry('polycore-r54-sms-overflow-off.sms');
  assert.equal(overflow.group, 'sms');
  assert.equal(overflow.topic, 'video');
  assert.match(overflow.de, /^SMS · Runde 54 · Sprite-Overflow/);
  assert.match(overflow.summary.de, /Overflow-Flag \(Bit 6\)/);
  const ggPal = catalogEntry('polycore-r54-gg-pal-clock.gg');
  assert.equal(ggPal.group, 'sms');
  assert.equal(ggPal.topic, 'timing');
  assert.match(ggPal.de, /^Game Gear · Runde 54/);
  const collision = catalogEntry('polycore-r55-sms-collision-limit.sms');
  assert.equal(collision.topic, 'video');
  assert.match(collision.summary.de, /8-Sprite-Limit.*Kollisions-Bit 5/);
  const r53 = catalogEntry('polycore-r53-sprite0.nes');
  assert.equal(r53.group, 'nes');
  assert.equal(r53.topic, 'video');
  assert.match(r53.summary.de, /transparenter Sprite-Pixel/);
  const mmc3Stub = catalogEntry('polycore-r54-mapper-004.nes');
  assert.equal(mmc3Stub.mapper, 4);
  assert.match(mmc3Stub.de, /Mapper-Test #004 \(MMC3\)/);
  assert.match(mmc3Stub.summary.de, /Mapper 4 \(MMC3\)/);
  assert.match(mmc3Stub.keywords, /mmc3/);
  assert.match(catalogEntry('polycore-r54-mapper-000.nes').de, /Mapper-Test #000 \(NROM\)/);
  assert.equal(catalogEntry('polycore-r54-mapper-004.nes').generated, true);

  const filesFor = (query, options = {}) => filterRomCatalog(PICKER_ROM_CATALOG, { query, ...options })
    .groups.flatMap((group) => group.entries.map((entry) => entry.file));
  assert.equal(filesFor('r53').length, 2);
  assert.equal(filesFor('r54').length, 76, 'r54 finds 4 SMS/GG + 72 mapper smoke tests');
  assert.deepEqual(filesFor('r55'), ['polycore-r55-sms-collision-limit.sms']);
  for (const query of ['sprite overflow', 'overflow', 'sprite-overflow']) {
    assert.ok(filesFor(query).includes('polycore-r54-sms-overflow-off.sms'), `${query} finds the overflow ROM`);
  }
  for (const query of ['kollision', 'collision']) {
    assert.ok(filesFor(query).includes('polycore-r54-sms-nocollision-off.sms'), `${query} finds the collision ROM`);
    assert.ok(filesFor(query).includes('polycore-r55-sms-collision-limit.sms'), `${query} finds the R55 collision/limit ROM`);
  }
  assert.ok(filesFor('vint').includes('polycore-r54-sms-vint-off.sms'));
  assert.ok(filesFor('pal clock').includes('polycore-r54-gg-pal-clock.gg'));
  assert.ok(filesFor('a12-trace').includes('polycore-mmc3.nes'), 'A12 trace keyword finds the existing MMC3 ROM');
  assert.ok(filesFor('mmc3').includes('polycore-r54-mapper-004.nes'));
  assert.equal(filesFor('r54', { filter: 'sms' }).length, 4, 'sms group holds the four R54 SMS/GG ROMs');
  assert.equal(filesFor('r54', { filter: 'nes' }).length, 72, 'nes group holds the 72 R54 mapper ROMs');
  const grouped = filterRomCatalog(PICKER_ROM_CATALOG, { query: 'r54' });
  assert.deepEqual(grouped.groups.filter((group) => group.entries.length).map((group) => group.id), ['nes', 'sms']);
  assert.ok(grouped.groups.every((group) => ROM_GROUP_BADGES[group.id]));
  assert.equal(filterRomCatalog(PICKER_ROM_CATALOG, { query: 'r54', filter: 'sms', accuracy: 'exact' }).matches, 4);

  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  for (const term of ['PICKER_ROM_CATALOG', 'ROM_GROUP_BADGES', 'rom-option-badge', 'rom-option-desc', '../build/roms/']) {
    assert.ok(app.includes(term), `app.js uses ${term}`);
  }
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  for (const term of ['.rom-option-badge', '.rom-option-desc', '.rom-option-head']) {
    assert.ok(css.includes(term), `styles.css styles ${term}`);
  }
});
