// @ts-check
// Pure search/group/accuracy/favourite logic for the test ROM quick picker
// dialog. The catalog lives in rom-catalog.js; this module has no DOM access
// so node:test covers filtering, counts and the empty-result case.

import { NES_MAPPER_BY_ID, mapperStatus } from './nes-mappers.js';
import { STRINGS } from './i18n.js';

export const ROM_GROUPS = Object.freeze(['nes', 'gb', 'sms', 'psx']);
export const ROM_FILTERS = Object.freeze(['all', 'favorites', ...ROM_GROUPS]);
export const ROM_ACCURACY = Object.freeze(['all', 'exact', 'partial', 'undetermined', 'approximate']);

// Round 48: short system badge shown on every picker entry.
export const ROM_GROUP_BADGES = Object.freeze({
  nes: 'NES',
  gb: 'GB/GBC',
  sms: 'SMS/GG',
  psx: 'PSX',
});

export const GROUP_LABEL_KEYS = Object.freeze({
  nes: 'romPicker.groupNes',
  gb: 'romPicker.groupGb',
  sms: 'romPicker.groupSms',
  psx: 'romPicker.groupPsx',
});

export const FILTER_LABEL_KEYS = Object.freeze({
  all: 'romPicker.filterAll',
  favorites: 'romPicker.filterFavorites',
  nes: 'romPicker.filterNes',
  gb: 'romPicker.filterGb',
  sms: 'romPicker.filterSms',
  psx: 'romPicker.filterPsx',
});

export const ACCURACY_LABEL_KEYS = Object.freeze({
  all: 'romPicker.accuracyAll',
  exact: 'romPicker.accuracyExact',
  partial: 'romPicker.accuracyPartial',
  undetermined: 'romPicker.accuracyUndetermined',
  approximate: 'romPicker.accuracyApprox',
});

// Topic groups for the showcase ROMs (round 31: Save-State, Audio/OPLL, Mapper;
// round 32: MMC3 IRQ revisions, NES 2.0 timing; round 33: MMC5; round 34:
// MMC5 ExRAM arbitration and split fetch; round 36: PSX Audio/SPU programs;
// round 37: PSX GTE programs, Grafik/Vektorrechnung; round 38: PSX TLB/MMU
// and cache programs; round 39: PSX GTE->GPU 3D programs, topic 3d; round 40:
// PSX debug-counter programs (dbg-*.hex), topic debug).
export const ROM_TOPICS = Object.freeze(['savestate', 'audio', 'spu', 'gte', '3d', 'debug', 'tlb', 'cache', 'mapper', 'mmc3', 'timing', 'mmc5', 'dma', 'cd', 'video', 'io', 'accuracy']);
export const TOPIC_LABEL_KEYS = Object.freeze({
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

// Extra search words per group, so "gameboy", "gg", "sega" or "mapper" work.
const GROUP_TERMS = Object.freeze({
  nes: 'nes nintendo entertainment system famicom',
  gb: 'gb gbc game boy color gameboy',
  sms: 'sms gg sms/gg sega master system game gear',
  psx: 'psx ps1 playstation sony r3000a mips mips-i',
});

// Extra search words per topic, so "save-state", "opll" or "banking" find the topics.
const TOPIC_TERMS = Object.freeze({
  savestate: 'save-state save state savestate zustand schnappschuss',
  audio: 'audio opll fm vrc7 sound ton',
  spu: 'spu audio adpcm adsr reverb sample sound ton psx playstation',
  gte: 'gte cop2 geometry transformation engine grafik grafik/vektorrechnung vektorrechnung vektor vector math matrix projection projektion flag saturation sättigung overflow',
  '3d': '3d 3d-kette 3d pipeline gte gpu polygon dreieck triangle quad viereck nclip backface tiefe depth ordering table ot slot sz3 clip clipping offscreen textur texture gouraud flat cube würfel rotierend dma',
  debug: 'debug zähler zaehler counters counter dbg',
  tlb: 'tlb mmu memory management unit translation lookaside buffer address translation pagetable page table entryhi entrylo0 entrylo1 pagemask context badvaddr kseg kuseg asid vpn pfn',
  cache: 'cache icache d-cache i-cache bcc biu isc isolated isolation scratchpad tag tags cache fill',
  mapper: 'mapper banking board',
  mmc3: 'mmc3 irq revision rev a b c mc-acc prescaler a12 reload lockout scanline',
  timing: 'timing ntsc pal dendy byte 12 tv system region vblank nmi',
  mmc5: 'mmc5 exram extended attributes extended attribute fill nametable vertical split split-fetch fetch scroll fine-x prefetch multiplier pcm pulse snoop bank arbitration gleichtakt conflict same-dot',
  dma: 'dma transfer channel dma3 dma4 dma6',
  cd: 'cd cd-rom cdda xa disc disk laufwerk',
  video: 'video vdp mdec vram display bild',
  io: 'io input output ein ausgabe memory card memcard speicherkarte',
  accuracy: 'accuracy genauigkeit timing model modell',
});

/** Lowercase, strip diacritics and collapse whitespace for tolerant search. */
export function normalizeSearch(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function searchTokens(query) {
  return normalizeSearch(query).split(/\s+/).filter(Boolean);
}

/** Search haystack of one catalog entry (name, both texts, system, topic, topic labels, summary). */
export function romHaystack(entry) {
  const topicKey = TOPIC_LABEL_KEYS[entry.topic];
  const topicLabels = topicKey ? `${STRINGS.de[topicKey] || ''} ${STRINGS.en[topicKey] || ''}` : '';
  return normalizeSearch([
    entry.path,
    entry.file,
    entry.name || '',
    entry.de,
    entry.en,
    entry.group,
    GROUP_TERMS[entry.group] || '',
    entry.topic || '',
    TOPIC_TERMS[entry.topic] || '',
    topicLabels,
    entry.summary?.de || '',
    entry.summary?.en || '',
    entry.keywords || '',
  ].join(' '));
}

export function matchesRom(entry, tokens) {
  if (!tokens || !tokens.length) return true;
  const hay = romHaystack(entry);
  return tokens.every((token) => hay.includes(token));
}

/**
 * Round 43: filter the selectable CD test images (tests/psx/images/) by the
 * picker query. They belong to the PSX group and count as exact; the
 * favourites filter, other systems, non-exact accuracy chips and topic chips
 * show none.
 */
export function filterCdImages(images, { query = '', filter = 'all', accuracy = 'all', topic = 'all' } = {}) {
  const tokens = searchTokens(query);
  const activeFilter = ROM_FILTERS.includes(filter) ? filter : 'all';
  const activeAccuracy = ROM_ACCURACY.includes(accuracy) ? accuracy : 'all';
  const activeTopic = topic === 'all' || ROM_TOPICS.includes(topic) ? topic : 'all';
  if (activeFilter === 'favorites' || (activeFilter !== 'all' && activeFilter !== 'psx')) return [];
  if (activeAccuracy !== 'all' && activeAccuracy !== 'exact') return [];
  if (activeTopic !== 'all') return [];
  return (Array.isArray(images) ? images : []).filter((entry) => matchesRom(entry, tokens));
}

/** Exact / partial / undetermined / approximate accuracy of one catalog entry. */
export function romAccuracy(entry) {
  if (entry && entry.group === 'nes' && Number.isInteger(entry.mapper)) {
    const status = mapperStatus(NES_MAPPER_BY_ID[entry.mapper]);
    if (status === 'approximate') return 'approximate';
    if (status === 'undetermined') return 'undetermined';
    if (status === 'partial') return 'partial';
  }
  return 'exact';
}

/** Total number of ROMs per system plus the overall count. */
export function groupCounts(catalog) {
  const counts = { all: catalog.length, nes: 0, gb: 0, sms: 0, psx: 0 };
  for (const entry of catalog) {
    if (Object.prototype.hasOwnProperty.call(counts, entry.group)) counts[entry.group] += 1;
  }
  return counts;
}

/** Total number of ROMs per accuracy bucket plus the overall count. */
export function accuracyCounts(catalog) {
  const counts = { all: catalog.length, exact: 0, partial: 0, undetermined: 0, approximate: 0 };
  for (const entry of catalog) counts[romAccuracy(entry)] += 1;
  return counts;
}

/**
 * Filter the catalog by query, system/favourite chip, accuracy chip and the
 * favourite paths. Returns grouped matches and all chip counts; groups with no
 * matches are kept only when that group is the active system filter (the UI
 * then shows its empty state).
 */
export function filterRomCatalog(catalog, {
  query = '',
  filter = 'all',
  accuracy = 'all',
  topic = 'all',
  favorites = [],
  includeRound50 = true,
} = {}) {
  const tokens = searchTokens(query);
  const activeFilter = ROM_FILTERS.includes(filter) ? filter : 'all';
  const activeAccuracy = ROM_ACCURACY.includes(accuracy) ? accuracy : 'all';
  const activeTopic = topic === 'all' || ROM_TOPICS.includes(topic) ? topic : 'all';
  const includeR50 = includeRound50 !== false;
  // Round 44: the Round 50 core catalog is off by default; the frontend
  // switch "R50 programs" (default on) controls whether the `r50` entries are
  // part of the selectable list, counts and search.
  const source = includeR50 ? catalog : catalog.filter((entry) => !entry.r50);
  const favoriteSet = favorites instanceof Set ? favorites : new Set(Array.isArray(favorites) ? favorites : []);
  const counts = groupCounts(source);
  const accCounts = accuracyCounts(source);
  const topicCounts = { all: source.length };
  for (const id of ROM_TOPICS) topicCounts[id] = 0;
  for (const entry of source) {
    if (typeof entry.topic === 'string' && Object.prototype.hasOwnProperty.call(topicCounts, entry.topic)) {
      topicCounts[entry.topic] += 1;
    }
  }
  const topics = ROM_TOPICS.filter((id) => topicCounts[id] > 0);
  const favoriteCount = source.filter((entry) => favoriteSet.has(entry.path)).length;
  const groups = [];
  let matches = 0;
  for (const id of ROM_GROUPS) {
    if (activeFilter !== 'all' && activeFilter !== 'favorites' && activeFilter !== id) continue;
    const entries = source.filter((entry) => {
      if (entry.group !== id) return false;
      if (activeFilter === 'favorites' && !favoriteSet.has(entry.path)) return false;
      if (activeAccuracy !== 'all' && romAccuracy(entry) !== activeAccuracy) return false;
      if (activeTopic !== 'all' && entry.topic !== activeTopic) return false;
      return matchesRom(entry, tokens);
    });
    matches += entries.length;
    groups.push({ id, total: counts[id], entries });
  }
  return {
    query: String(query ?? '').trim(),
    tokens,
    filter: activeFilter,
    accuracy: activeAccuracy,
    topic: activeTopic,
    includeRound50: includeR50,
    total: source.length,
    matches,
    counts,
    accuracyCounts: accCounts,
    topicCounts,
    topics,
    favoriteCount,
    groups,
  };
}
