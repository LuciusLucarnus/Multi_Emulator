// Tiny German/English text catalogue for the round-19 UI (save-state shelf,
// shortcut help, rumble switch, performance overlay labels). German is the
// default; the chosen language is stored in settings. DOM-free for node:test.

export const LANGUAGES = Object.freeze(['de', 'en']);
export const DEFAULT_LANGUAGE = 'de';

/** Clamp a stored language to 'de' or 'en' (fallback: German). */
export function normalizeLanguage(value, fallback = DEFAULT_LANGUAGE) {
  return value === 'de' || value === 'en' ? value : fallback;
}

const STRINGS = {
  de: {
    'shelf.button': 'Spielstände',
    'shelf.buttonTitle': 'Spielstände (F5 speichert in Slot {slot}, F8 lädt ihn)',
    'shelf.head': 'Spielstände',
    'shelf.versionPrefix': 'Spielstände',
    'shelf.hint': '{version}In diesem Browser gespeichert. F5 speichert in Slot {slot}, F8 lädt ihn.',
    'shelf.load': 'Laden',
    'shelf.save': 'Speichern',
    'shelf.overwrite': 'Überschreiben',
    'shelf.delete': 'Löschen',
    'shelf.emptyTitle': 'Leer',
    'shelf.emptyThumb': 'LEER',
    'shelf.noPreview': 'KEINE VORSCHAU',
    'shelf.errorThumb': 'FEHLER',
    'shelf.corruptTitle': 'Unlesbarer Spielstand',
    'shelf.corruptMeta': 'Dieser Slot enthält beschädigte Daten.',
    'shelf.noState': 'Noch kein Spielstand',
    'shelf.loadTitle': 'Slot {slot} laden',
    'shelf.saveTitle': 'In Slot {slot} speichern',
    'shelf.overwriteTitle': 'Slot {slot} mit dem aktuellen Zustand überschreiben',
    'shelf.deleteTitle': 'Slot {slot} löschen',
    'shelf.rejectedMeta': ' · abgelehnt: {error}',
    'shelf.incompatible': ' · inkompatibel – überschreiben oder löschen',
    'shelf.otherSystem': ' · anderes System',
    'shelf.alertTitle': 'Zustand abgelehnt',
    'shelf.alertDismiss': 'Hinweis schließen',
    'shelf.alertSlot': 'Slot {slot}: {reason}',

    'help.button': 'Hilfe',
    'help.triggerTitle': 'Tastenkürzel anzeigen (?)',
    'help.triggerAria': 'Hilfe zu Tastenkürzeln öffnen',
    'help.title': 'Tastenkürzel',
    'help.sub': 'Kurzbefehle für Spielen, Zustände und Pause. Sie gelten nicht, während du in ein Textfeld tippst oder ein Dialog offen ist.',
    'help.colKey': 'Taste',
    'help.colAction': 'Aktion',
    'help.save': 'Zustand speichern',
    'help.saveDetail': 'in den aktiven Slot',
    'help.load': 'Zustand laden',
    'help.loadDetail': 'aus dem aktiven Slot',
    'help.rewind': 'Zurückspulen',
    'help.rewindDetail': 'gedrückt halten',
    'help.pause': 'Pause / Weiter',
    'help.pauseDetail': 'umschalten',
    'help.slotNote': 'Aktiver Slot: {slot}',
    'help.openHint': '? öffnet und schließt diese Hilfe. Esc schließt sie ebenfalls.',
    'help.close': 'Schließen',
    'help.closeAria': 'Hilfe schließen',

    'language.group': 'Sprache',
    'language.de': 'Deutsch',
    'language.en': 'English',
    'language.toDe': 'Auf Deutsch umschalten',
    'language.toEn': 'Auf Englisch umschalten',

    'rumble.heading': 'Rumble',
    'rumble.option': 'Rumble (Vibration) einschalten',
    'rumble.hint': 'Der Game-Boy-Kern schaltet den Rumble-Motor. Unterstützte Controller vibrieren über die Gamepad-Vibration, auf dem Handy vibriert das Gerät kurz. Nur echte Motorwechsel lösen Feedback aus.',

    'perf.heading': 'Leistung',
    'perf.option': 'Leistungsanzeige einblenden (FPS, Frame-Zeit, P95, Rewind-Puffer)',
    'perf.hint': 'Zeigt FPS, die Rechenzeit pro Frame in Millisekunden, die 95-Prozent-Frame-Zeit (P95) für Ruckler und den Speicherbedarf des Rewind-Puffers live über dem Spielfeld – auch im Vollbild. Liegt die Frame-Zeit über dem Budget, erscheint ein Hinweis.',
    'perf.title': 'Leistung',
    'perf.fps': 'FPS',
    'perf.frame': 'Frame-Zeit',
    'perf.p95': 'Frame-Zeit P95',
    'perf.rewind': 'Rewind-Puffer',

    'controls.shortcuts': 'P Pause · Backspace Zurückspulen · . Schritt · F2 Reset · F10 Befehl · ` Debugger · M stumm · F5/F8 Speichern/Laden · ? Hilfe',
  },
  en: {
    'shelf.button': 'Save states',
    'shelf.buttonTitle': 'Save states (F5 saves to slot {slot}, F8 loads it)',
    'shelf.head': 'Save states',
    'shelf.versionPrefix': 'Save states',
    'shelf.hint': '{version}Stored in this browser. F5 saves to slot {slot}, F8 loads it.',
    'shelf.load': 'Load',
    'shelf.save': 'Save',
    'shelf.overwrite': 'Overwrite',
    'shelf.delete': 'Delete',
    'shelf.emptyTitle': 'Empty',
    'shelf.emptyThumb': 'EMPTY',
    'shelf.noPreview': 'NO PREVIEW',
    'shelf.errorThumb': 'ERROR',
    'shelf.corruptTitle': 'Unreadable save',
    'shelf.corruptMeta': 'This slot contains damaged data.',
    'shelf.noState': 'No save state yet',
    'shelf.loadTitle': 'Load slot {slot}',
    'shelf.saveTitle': 'Save to slot {slot}',
    'shelf.overwriteTitle': 'Overwrite slot {slot} with the current state',
    'shelf.deleteTitle': 'Delete slot {slot}',
    'shelf.rejectedMeta': ' · rejected: {error}',
    'shelf.incompatible': ' · incompatible — overwrite or delete',
    'shelf.otherSystem': ' · other system',
    'shelf.alertTitle': 'State rejected',
    'shelf.alertDismiss': 'Dismiss hint',
    'shelf.alertSlot': 'Slot {slot}: {reason}',

    'help.button': 'Help',
    'help.triggerTitle': 'Show keyboard shortcuts (?)',
    'help.triggerAria': 'Open keyboard shortcut help',
    'help.title': 'Keyboard shortcuts',
    'help.sub': 'Quick commands for play, save states and pause. They do not apply while you type in a text field or while a dialog is open.',
    'help.colKey': 'Key',
    'help.colAction': 'Action',
    'help.save': 'Save state',
    'help.saveDetail': 'to the active slot',
    'help.load': 'Load state',
    'help.loadDetail': 'from the active slot',
    'help.rewind': 'Rewind',
    'help.rewindDetail': 'hold',
    'help.pause': 'Pause / resume',
    'help.pauseDetail': 'toggle',
    'help.slotNote': 'Active slot: {slot}',
    'help.openHint': '? opens and closes this help. Esc also closes it.',
    'help.close': 'Close',
    'help.closeAria': 'Close help',

    'language.group': 'Language',
    'language.de': 'Deutsch',
    'language.en': 'English',
    'language.toDe': 'Switch to German',
    'language.toEn': 'Switch to English',

    'rumble.heading': 'Rumble',
    'rumble.option': 'Enable rumble (vibration)',
    'rumble.hint': 'The Game Boy core switches the rumble motor. Supported controllers vibrate through gamepad vibration; on a phone the device vibrates briefly. Only real motor changes trigger feedback.',

    'perf.heading': 'Performance',
    'perf.option': 'Show performance overlay (FPS, frame time, P95, rewind buffer)',
    'perf.hint': 'Shows FPS, core time per frame in milliseconds, the 95th-percentile frame time (P95) for stutters and the rewind buffer memory live over the screen – also in fullscreen. A hint appears when frame time exceeds the budget.',
    'perf.title': 'Performance',
    'perf.fps': 'FPS',
    'perf.frame': 'Frame time',
    'perf.p95': 'Frame time P95',
    'perf.rewind': 'Rewind buffer',

    'controls.shortcuts': 'P Pause · Backspace rewind · . Step · F2 Reset · F10 Step instr · ` Debugger · M Mute · F5/F8 Save/Load · ? Help',
  },
};

/** Translate `key` for `lang` with {name} placeholders; falls back to German, then the key. */
export function t(lang, key, vars = null) {
  const language = normalizeLanguage(lang);
  const table = STRINGS[language];
  let text = table && Object.prototype.hasOwnProperty.call(table, key)
    ? table[key]
    : STRINGS[DEFAULT_LANGUAGE][key];
  if (text === undefined) return String(key);
  if (vars && typeof vars === 'object') {
    text = text.replace(/\{(\w+)\}/g, (match, name) => (
      Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
    ));
  }
  return text;
}

/** Slot timestamp in the active language's date format (de-DE / en-US). */
export function formatSlotDate(createdAt, lang = DEFAULT_LANGUAGE) {
  const date = createdAt instanceof Date ? createdAt : new Date(createdAt);
  if (Number.isNaN(date.getTime())) return '';
  const locale = normalizeLanguage(lang) === 'en' ? 'en-US' : 'de-DE';
  try {
    return new Intl.DateTimeFormat(locale, {
      day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

/** Rows of the short shortcut help dialog: save, load, rewind and pause. */
export function shortcutHelpRows(lang = DEFAULT_LANGUAGE) {
  return [
    { id: 'save', keys: ['F5'], action: t(lang, 'help.save'), detail: t(lang, 'help.saveDetail') },
    { id: 'load', keys: ['F8'], action: t(lang, 'help.load'), detail: t(lang, 'help.loadDetail') },
    { id: 'rewind', keys: ['Backspace'], action: t(lang, 'help.rewind'), detail: t(lang, 'help.rewindDetail') },
    { id: 'pause', keys: ['P'], action: t(lang, 'help.pause'), detail: t(lang, 'help.pauseDetail') },
  ];
}
