import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { ROM_CATALOG, catalogEntry } from '../src/rom-catalog.js';
import {
  ROM_GROUPS,
  ROM_FILTERS,
  normalizeSearch,
  searchTokens,
  groupCounts,
  filterRomCatalog,
} from '../src/rom-picker.js';
import {
  NES_MAPPER_TABLE,
  NES_MAPPER_BY_ID,
  APPROXIMATE_MAPPER_COUNT,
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

test('round 30: catalog lists every ROM in tests/roms (89 NES, 81 GB, 7 SMS/GG)', () => {
  const result = checkRomCatalog({ catalog: ROM_CATALOG });
  assert.equal(result.ok, true, `missing=${result.missing} extra=${result.extra} duplicates=${result.duplicates}`);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.extra, []);
  assert.deepEqual(result.duplicates, []);
  assert.deepEqual(result.counts, { nes: 89, gb: 81, sms: 7 });
  assert.equal(result.files.length, 177);
  assert.equal(ROM_CATALOG.length, 177);
  const counts = groupCounts(ROM_CATALOG);
  assert.deepEqual(counts, { all: 177, nes: 89, gb: 81, sms: 7 });
  // Every entry has both language texts and a path that matches its folder.
  for (const entry of ROM_CATALOG) {
    assert.ok(ROM_GROUPS.includes(entry.group), `${entry.file} has a known group`);
    assert.ok(entry.de && entry.en, `${entry.file} has DE and EN text`);
    if (entry.group === 'gb') assert.ok(entry.path.startsWith('gb/'), `${entry.file} path in gb/`);
    else if (entry.group === 'sms') assert.ok(entry.path.startsWith('sms/'), `${entry.file} path in sms/`);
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
  assert.deepEqual([...ROM_FILTERS], ['all', 'nes', 'gb', 'sms']);
  assert.equal(normalizeSearch('  ÄÖÜ  '), 'aou');
  assert.deepEqual(searchTokens('  Mapper   255 '), ['mapper', '255']);

  const all = filterRomCatalog(ROM_CATALOG);
  assert.equal(all.matches, 177);
  assert.equal(all.total, 177);
  assert.deepEqual(all.groups.map((g) => [g.id, g.entries.length, g.total]), [['nes', 89, 89], ['gb', 81, 81], ['sms', 7, 7]]);
  assert.equal(all.counts.all, 177);

  const exact = filterRomCatalog(ROM_CATALOG, { query: 'mapper115' });
  assert.equal(exact.matches, 1);
  assert.equal(exact.groups[0].entries[0].file, 'polycore-mapper115.nes');
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'mapper255' }).matches, 2);

  const gbMapper = filterRomCatalog(ROM_CATALOG, { filter: 'gb', query: 'mbc5' });
  assert.deepEqual(gbMapper.groups.map((g) => g.id), ['gb']);
  assert.equal(gbMapper.matches, 3);
  assert.ok(gbMapper.groups[0].entries.every((entry) => entry.group === 'gb'));

  const sms = filterRomCatalog(ROM_CATALOG, { filter: 'sms' });
  assert.equal(sms.matches, 7);
  assert.ok(sms.groups[0].entries.some((entry) => entry.file === 'polycore-gg-demo.gg'));
  assert.equal(filterRomCatalog(ROM_CATALOG, { filter: 'nes' }).matches, 89);
  assert.equal(filterRomCatalog(ROM_CATALOG, { filter: 'gb' }).matches, 81);

  // Search words work in German and English plus system aliases.
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'runde 22' }).matches, 7);
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'game gear' }).matches, 7);
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'gameboy' }).matches, 81);
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'round 27' }).matches, 2);
  assert.equal(filterRomCatalog(ROM_CATALOG, { query: 'sprite 0' }).groups[0].entries.some((e) => e.file === 'polycore-sprite0.nes'), true);

  // Empty result keeps the structure so the UI can show its empty state and reset.
  const none = filterRomCatalog(ROM_CATALOG, { query: 'gibt es nicht' });
  assert.equal(none.matches, 0);
  assert.ok(none.groups.every((group) => group.entries.length === 0));
  assert.equal(none.counts.all, 177);
  const reset = filterRomCatalog(ROM_CATALOG, { query: '', filter: 'all' });
  assert.equal(reset.matches, 177);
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

  const approxIds = NES_MAPPER_TABLE.filter((row) => row.approximate).map((row) => row.id);
  assert.equal(APPROXIMATE_MAPPER_COUNT, 2);
  assert.deepEqual(approxIds, [85, 247]);
  for (const id of approxIds) assert.equal(mapperStatus(NES_MAPPER_BY_ID[id]), 'approximate');
  for (const id of [5, 19, 69]) assert.equal(mapperStatus(NES_MAPPER_BY_ID[id]), 'partial');
  assert.match(mapperText(NES_MAPPER_BY_ID[5].limits, 'en'), /Scanline detection snoops/);
  assert.match(mapperText(NES_MAPPER_BY_ID[19].limits, 'en'), /pin 22 input/);
  assert.match(mapperText(NES_MAPPER_BY_ID[69].limits, 'en'), /512 KiB FME-7 has no audio/);
  assert.match(mapperText(NES_MAPPER_BY_ID[85].limits, 'en'), /VRC7b .* is now silent/);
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
  assert.equal(approxOnly.matches, 2);
  assert.deepEqual(approxOnly.entries.map((row) => row.id), approxIds);
  assert.equal(approxOnly.approximateCount, 2);
  const vrc7 = pickMappers({ query: 'vrc7' });
  assert.ok(vrc7.entries.some((row) => row.id === 85));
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
  assert.match(formatNesRomInfo(vrc7, 'en'), /⚠ approximate/);
  assert.match(formatNesRomInfo(vrc7, 'de'), /⚠ grob nachgebildet/);
  const nrom = inspectNesRom(makeInesRom({ ...base, mapper: 0 }));
  assert.doesNotMatch(formatNesRomInfo(nrom, 'en'), /approximate/);
  assert.doesNotMatch(formatNesRomInfo(nrom, 'de'), /grob nachgebildet/);
});
