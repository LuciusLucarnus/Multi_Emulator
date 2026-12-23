// Pure search/group logic for the test ROM quick picker dialog. The catalog
// lives in rom-catalog.js; this module has no DOM access so node:test covers
// filtering, counts and the empty-result case.

export const ROM_GROUPS = Object.freeze(['nes', 'gb', 'sms']);
export const ROM_FILTERS = Object.freeze(['all', ...ROM_GROUPS]);

export const GROUP_LABEL_KEYS = Object.freeze({
  nes: 'romPicker.groupNes',
  gb: 'romPicker.groupGb',
  sms: 'romPicker.groupSms',
});

export const FILTER_LABEL_KEYS = Object.freeze({
  all: 'romPicker.filterAll',
  nes: 'romPicker.filterNes',
  gb: 'romPicker.filterGb',
  sms: 'romPicker.filterSms',
});

// Extra search words per group, so "gameboy", "gg", "sega" or "mapper" work.
const GROUP_TERMS = Object.freeze({
  nes: 'nes nintendo entertainment system famicom',
  gb: 'gb gbc game boy color gameboy',
  sms: 'sms gg sms/gg sega master system game gear',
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

/** Search haystack of one catalog entry (file, both texts, group words). */
export function romHaystack(entry) {
  return normalizeSearch([
    entry.path,
    entry.file,
    entry.de,
    entry.en,
    entry.group,
    GROUP_TERMS[entry.group] || '',
  ].join(' '));
}

export function matchesRom(entry, tokens) {
  if (!tokens || !tokens.length) return true;
  const hay = romHaystack(entry);
  return tokens.every((token) => hay.includes(token));
}

/** Total number of ROMs per system plus the overall count. */
export function groupCounts(catalog) {
  const counts = { all: catalog.length, nes: 0, gb: 0, sms: 0 };
  for (const entry of catalog) {
    if (Object.prototype.hasOwnProperty.call(counts, entry.group)) counts[entry.group] += 1;
  }
  return counts;
}

/**
 * Filter the catalog by query and system chip. Returns grouped matches and the
 * visible hit count; groups with no matches are kept only when that group is
 * the active filter (the UI then shows its empty state).
 */
export function filterRomCatalog(catalog, { query = '', filter = 'all' } = {}) {
  const tokens = searchTokens(query);
  const activeFilter = ROM_FILTERS.includes(filter) ? filter : 'all';
  const counts = groupCounts(catalog);
  const groups = [];
  let matches = 0;
  for (const id of ROM_GROUPS) {
    if (activeFilter !== 'all' && activeFilter !== id) continue;
    const entries = catalog.filter((entry) => entry.group === id && matchesRom(entry, tokens));
    matches += entries.length;
    groups.push({ id, total: counts[id], entries });
  }
  return {
    query: String(query ?? '').trim(),
    tokens,
    filter: activeFilter,
    total: catalog.length,
    matches,
    counts,
    groups,
  };
}
