import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_LANGUAGE,
  LANGUAGES,
  formatSlotDate,
  normalizeLanguage,
  shortcutHelpRows,
  t,
} from '../src/i18n.js';

test('default language is German and stored values are clamped to de/en', () => {
  assert.equal(DEFAULT_LANGUAGE, 'de');
  assert.deepEqual([...LANGUAGES], ['de', 'en']);
  assert.equal(normalizeLanguage('en'), 'en');
  assert.equal(normalizeLanguage('de'), 'de');
  assert.equal(normalizeLanguage('fr'), 'de');
  assert.equal(normalizeLanguage(undefined), 'de');
  assert.equal(normalizeLanguage('fr', 'en'), 'en');
});

test('German and English texts cover the save-state shelf labels from round 18', () => {
  // Legacy English labels return when English is active.
  assert.equal(t('en', 'shelf.button'), 'Save states');
  assert.equal(t('en', 'shelf.head'), 'Save states');
  assert.equal(t('en', 'shelf.overwrite'), 'Overwrite');
  assert.equal(t('en', 'shelf.emptyTitle'), 'Empty');
  assert.equal(t('en', 'shelf.load'), 'Load');
  assert.equal(t('en', 'shelf.save'), 'Save');
  // German (default) translates them.
  assert.equal(t('de', 'shelf.button'), 'Spielstände');
  assert.equal(t('de', 'shelf.head'), 'Spielstände');
  assert.equal(t('de', 'shelf.overwrite'), 'Überschreiben');
  assert.equal(t('de', 'shelf.emptyTitle'), 'Leer');
  assert.equal(t('de', 'shelf.load'), 'Laden');
  assert.equal(t('de', 'shelf.save'), 'Speichern');
  assert.equal(t('de', 'shelf.emptyThumb'), 'LEER');
  assert.equal(t('en', 'shelf.emptyThumb'), 'EMPTY');

  // Placeholders are filled; unknown keys fall back safely.
  assert.equal(
    t('de', 'shelf.hint', { version: 'Spielstände v5 · ', slot: 2 }),
    'Spielstände v5 · In diesem Browser gespeichert. F5 speichert in Slot 2, F8 lädt ihn.',
  );
  assert.equal(
    t('en', 'shelf.buttonTitle', { slot: 3 }),
    'Save states (F5 saves to slot 3, F8 loads it)',
  );
  assert.equal(t('de', 'shelf.rejectedMeta', { error: 'kaputt' }), ' · abgelehnt: kaputt');
  assert.equal(t('en', 'shelf.rejectedMeta', { error: 'bad' }), ' · rejected: bad');
  assert.equal(t('de', 'missing.key'), 'missing.key');
  assert.equal(t('fr', 'shelf.overwrite'), 'Überschreiben');
});

test('slot dates use the active language date format', () => {
  const stamp = new Date(Date.UTC(2026, 11, 23, 14, 5)).getTime();
  const de = formatSlotDate(stamp, 'de');
  const en = formatSlotDate(stamp, 'en');
  assert.match(de, /Dez/);
  assert.doesNotMatch(de, /Dec/);
  assert.match(en, /Dec/);
  assert.doesNotMatch(en, /Dez/);
  assert.notEqual(de, en);
  assert.equal(formatSlotDate('not a date', 'de'), '');
  assert.equal(formatSlotDate(Number.NaN, 'en'), '');
  // Default is the German format.
  assert.equal(formatSlotDate(stamp), de);
});

test('shortcut help rows list save, load, rewind and pause in both languages', () => {
  const de = shortcutHelpRows('de');
  assert.deepEqual(de.map((row) => row.keys.join('+')), ['F5', 'F8', 'Backspace', 'P']);
  assert.deepEqual(de.map((row) => row.id), ['save', 'load', 'rewind', 'pause']);
  assert.equal(de[0].action, 'Zustand speichern');
  assert.equal(de[0].detail, 'in den aktiven Slot');
  assert.equal(de[1].action, 'Zustand laden');
  assert.equal(de[2].action, 'Zurückspulen');
  assert.equal(de[2].detail, 'gedrückt halten');
  assert.equal(de[3].action, 'Pause / Weiter');

  const en = shortcutHelpRows('en');
  assert.deepEqual(en.map((row) => row.keys.join('+')), ['F5', 'F8', 'Backspace', 'P']);
  assert.equal(en[0].action, 'Save state');
  assert.equal(en[1].action, 'Load state');
  assert.equal(en[2].action, 'Rewind');
  assert.equal(en[2].detail, 'hold');
  assert.equal(en[3].action, 'Pause / resume');
  assert.equal(shortcutHelpRows().length, 4); // default German
});
