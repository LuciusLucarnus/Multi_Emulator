import test from 'node:test';
import assert from 'node:assert/strict';

import { readFileSync } from 'node:fs';
import { ROM_CATALOG } from '../src/rom-catalog.js';
import {
  DEFAULT_LANGUAGE,
  LANGUAGES,
  STRINGS,
  formatNumber,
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

test('shortcut help rows list save, load, file save/load, rewind and pause in both languages', () => {
  const de = shortcutHelpRows('de');
  assert.deepEqual(de.map((row) => row.keys.join('+')), ['F5', 'F8', 'Shift+F5', 'Shift+F8', 'Backspace', 'P']);
  assert.deepEqual(de.map((row) => row.id), ['save', 'load', 'saveFile', 'loadFile', 'rewind', 'pause']);
  assert.equal(de[0].action, 'Zustand speichern');
  assert.equal(de[0].detail, 'in den aktiven Slot');
  assert.equal(de[1].action, 'Zustand laden');
  assert.equal(de[2].action, 'Zustand als Datei speichern');
  assert.equal(de[2].detail, 'JSON-Download mit Kern, ROM und Version');
  assert.equal(de[3].action, 'Zustand aus Datei laden');
  assert.equal(de[4].action, 'Zurückspulen');
  assert.equal(de[4].detail, 'gedrückt halten');
  assert.equal(de[5].action, 'Pause / Weiter');

  const en = shortcutHelpRows('en');
  assert.deepEqual(en.map((row) => row.keys.join('+')), ['F5', 'F8', 'Shift+F5', 'Shift+F8', 'Backspace', 'P']);
  assert.equal(en[0].action, 'Save state');
  assert.equal(en[1].action, 'Load state');
  assert.equal(en[2].action, 'Save state to file');
  assert.equal(en[3].action, 'Load state from file');
  assert.equal(en[4].action, 'Rewind');
  assert.equal(en[4].detail, 'hold');
  assert.equal(en[5].action, 'Pause / resume');
  assert.equal(shortcutHelpRows().length, 6); // default German
});

test('every German string has an English counterpart with the same placeholders', () => {
  const deKeys = Object.keys(STRINGS.de).sort();
  const enKeys = Object.keys(STRINGS.en).sort();
  assert.deepEqual(enKeys, deKeys);
  assert.ok(deKeys.length > 250);
  for (const key of deKeys) {
    assert.equal(typeof STRINGS.de[key], 'string', `DE ${key}`);
    assert.equal(typeof STRINGS.en[key], 'string', `EN ${key}`);
    assert.ok(STRINGS.de[key].length > 0, `DE ${key} empty`);
    assert.ok(STRINGS.en[key].length > 0, `EN ${key} empty`);
    const deVars = [...STRINGS.de[key].matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    const enVars = [...STRINGS.en[key].matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    assert.deepEqual(enVars, deVars, `placeholders of ${key}`);
  }
  // Spot checks for the areas moved over in round 20.
  assert.equal(t('de', 'controls.title'), 'Steuerung');
  assert.equal(t('en', 'controls.title'), 'Controls');
  assert.equal(t('de', 'recording.title'), 'Eingabeaufnahme');
  assert.equal(t('en', 'recording.title'), 'Input recording');
  assert.equal(t('de', 'link.title'), 'Link-Kabel');
  assert.equal(t('en', 'link.title'), 'Link cable');
  assert.equal(t('de', 'save.unsupported'), 'Dieser Kern unterstützt noch keine Spielstände.');
  assert.equal(t('en', 'save.unsupported'), 'This core does not support save states yet.');
  assert.equal(t('de', 'recording.error.nesOnly'), 'Eingabeaufnahme gibt es nur für den NES-Kern.');
  assert.equal(t('en', 'recording.error.nesOnly'), 'Input recording is only available for the NES core.');
  // Round 23: "Weiter mit ..." hint.
  assert.equal(t('de', 'resume.continue', { name: 'polycore-mapper115.nes' }), 'Weiter mit polycore-mapper115.nes');
  assert.equal(t('en', 'resume.continue', { name: 'polycore-mapper115.nes' }), 'Continue with polycore-mapper115.nes');
  assert.equal(t('de', 'resume.openLast', { name: 'game.gb' }), 'ROM erneut öffnen: game.gb');
  assert.equal(t('en', 'resume.openLast', { name: 'game.gb' }), 'Open ROM again: game.gb');
  assert.match(t('de', 'resume.aria', { name: 'game.gb', system: 'GB' }), /game\.gb \(GB\)/);
  assert.match(t('en', 'resume.fileTitle', { name: 'game.gb', system: 'GB' }), /game\.gb \(GB\)/);
});

test('round 23 UI: resume hint markup is present and localised', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const id of ['resume-hint', 'resume-hint-main', 'resume-hint-text', 'resume-hint-system', 'resume-hint-close']) {
    assert.ok(html.includes(`id="${id}"`), `${id} present`);
  }
  assert.ok(html.includes('id="resume-hint" hidden'), 'resume hint starts hidden (no auto-start)');
  assert.ok(html.includes('Alle 421 Testprogramme'), 'picker fallback count is current');
  for (const key of ['smsFm.on', 'smsFm.off']) {
    assert.ok(STRINGS.de[key] && STRINGS.en[key], `${key} exists in DE and EN`);
    assert.doesNotMatch(STRINGS.de[key] + STRINGS.en[key], /⚠/);
  }
  assert.match(STRINGS.de['smsFm.on'], /Modellwerte.*72 T-states pro Update.*kein Analognetz/);
  assert.match(STRINGS.en['smsFm.on'], /model values.*72 T-states per update.*no analog network/);
  for (const key of ['romPicker.topicDebug', 'save.loadedPsxMigrated', 'romInfo.psxLimits', 'romInfo.psx3dNote']) {
    assert.ok(STRINGS.de[key] && STRINGS.en[key], `${key} exists in DE and EN`);
    assert.doesNotMatch(STRINGS.de[key] + STRINGS.en[key], /⚠/);
  }
  assert.ok(html.includes('id="psx-notice"'), 'PSX notice element present');
  assert.ok(html.includes('Mapper-Tabelle (73 IDs)'), 'mapper table fallback count is current');
});

test('round 25 UI: save-state versions, NES v1 hint and picker topic keys exist in DE and EN', () => {
  for (const key of [
    'romPicker.topicSaveState',
    'romPicker.topicAudio',
    'romPicker.topicMapper',
    'shelf.slotVersion',
    'shelf.slotVersionOld',
    'save.loadedLegacy',
    'save.rejected.invalidNesBlock',
  ]) {
    assert.ok(STRINGS.de[key] && STRINGS.en[key], `${key} in both languages`);
  }
  assert.equal(t('de', 'romPicker.topicSaveState'), 'Save-State');
  assert.equal(t('en', 'romPicker.topicSaveState'), 'Save-State');
  assert.equal(t('de', 'romPicker.topicAudio'), 'Audio/OPLL');
  assert.equal(t('en', 'romPicker.topicAudio'), 'Audio/OPLL');
  assert.equal(t('de', 'romPicker.topicMapper'), 'Mapper');
  assert.equal(t('en', 'romPicker.topicMapper'), 'Mapper');
  assert.equal(t('de', 'shelf.slotVersion', { n: 2 }), 'v2');
  assert.equal(t('en', 'shelf.slotVersion', { n: 2 }), 'v2');
  assert.equal(t('de', 'shelf.slotVersionOld', { n: 1 }), 'v1 (alt)');
  assert.equal(t('en', 'shelf.slotVersionOld', { n: 1 }), 'v1 (old)');
  assert.equal(
    t('de', 'save.loadedLegacy', { slot: 1, system: 'NES' }),
    'Slot 1 geladen · älterer Stand, wird auf v2 umgeschrieben · NES',
  );
  assert.equal(
    t('en', 'save.loadedLegacy', { slot: 1, system: 'NES' }),
    'Loaded slot 1 · older state, rewriting to v2 · NES',
  );
  assert.match(t('de', 'save.rejected.invalidNesBlock'), /NES2-Block/);
  assert.match(t('en', 'save.rejected.invalidNesBlock'), /NES2 block/);
  // The shelf hint now names NES v2 like GB v5 and SMS/GG v3.
  assert.equal(
    t('de', 'shelf.hint', { version: 'Spielstände v2 · ', slot: 1 }),
    'Spielstände v2 · In diesem Browser gespeichert. F5 speichert in Slot 1, F8 lädt ihn.',
  );
});

test('round 26 UI: timing, MMC3 revision, undetermined mapper and new picker topics exist in DE and EN', () => {
  for (const key of [
    'romPicker.topicMmc3',
    'romPicker.topicTiming',
    'romPicker.accuracyUndetermined',
    'romInfo.timing',
    'romInfo.timingNtsc',
    'romInfo.timingPal',
    'romInfo.timingDendy',
    'romInfo.timingMulti',
    'romInfo.irqRevision',
    'romInfo.undeterminedMapper',
    'mapperTable.filterUndetermined',
    'mapperTable.badgeUndetermined',
  ]) {
    assert.ok(STRINGS.de[key] && STRINGS.en[key], `${key} in both languages`);
  }
  assert.equal(t('de', 'romPicker.topicMmc3'), 'MMC3-IRQ');
  assert.equal(t('en', 'romPicker.topicMmc3'), 'MMC3 IRQ');
  assert.equal(t('de', 'romPicker.topicTiming'), 'Timing');
  assert.equal(t('de', 'romPicker.accuracyUndetermined'), 'Nicht bestimmbar');
  assert.equal(t('en', 'romPicker.accuracyUndetermined'), 'Not determinable');
  assert.equal(t('de', 'romInfo.timing', { mode: 'Dendy' }), 'Timing: Dendy');
  assert.equal(t('en', 'romInfo.timing', { mode: 'Dendy' }), 'Timing: Dendy');
  assert.equal(t('de', 'romInfo.irqRevision', { rev: 'MC-ACC' }), 'MMC3-IRQ-Revision MC-ACC');
  assert.equal(t('en', 'romInfo.irqRevision', { rev: 'A' }), 'MMC3 IRQ revision A');
  assert.equal(t('de', 'romInfo.undeterminedMapper'), 'nicht bestimmbar (Fallback)');
  assert.equal(t('en', 'romInfo.undeterminedMapper'), 'not determinable (fallback)');
  assert.equal(t('de', 'mapperTable.badgeUndetermined'), 'Nicht bestimmbar (Fallback)');
  assert.equal(t('en', 'mapperTable.filterUndetermined'), 'Not determinable');
  const subtitle = t('de', 'mapperTable.subtitle', { count: 73, approx: 0, undetermined: 1 });
  assert.match(subtitle, /73 Mapper-IDs/);
  assert.match(subtitle, /Grob nachgebildet: 0/);
  assert.match(subtitle, /Nicht bestimmbar \(Fallback\): 1/);
  assert.match(t('en', 'mapperTable.subtitle', { count: 73, approx: 0, undetermined: 1 }), /Approximate: 0\. Not determinable \(fallback\): 1/);
  assert.equal(STRINGS.de['mapperTable.subtitleOne'], undefined, 'singular subtitle removed (always 0 approximate)');
});

test('round 27/28/30 UI: MMC5 topic, mapper block labels v1-v4, facts, limits and state details exist in DE and EN', () => {
  for (const key of [
    'romPicker.topicMmc5',
    'shelf.mapperBlock',
    'shelf.mapperBlockOld',
    'shelf.mapperUnsupported',
    'shelf.cpuBlock',
    'shelf.cpuBlockOld',
    'shelf.cpuUnsupported',
    'shelf.apuBlock',
    'shelf.apuBlockOld',
    'save.loadedCpuDefaults',
    'save.rejected.cpuVersionBoth',
    'save.rejected.cpuVersionOnly',
    'romInfo.mmc5Facts',
    'romInfo.mmc5Limits',
    'romInfo.nesNotes',
    'shelf.mapperMmc5Stats',
    'shelf.mapperMmc5StatsV3',
    'shelf.mmc5Conflict',
    'shelf.mmc5PendingItem',
    'shelf.mmc5StrobeItem',
    'shelf.mmc5None',
    'shelf.mmc5Na',
    'shelf.mmc5Yes',
    'shelf.mmc5No',
    'shelf.mmc5Running',
    'shelf.mmc5Stopped',
    'save.rejected.mapperVersionBoth',
    'save.rejected.mapperVersionOnly',
  ]) {
    assert.ok(STRINGS.de[key] && STRINGS.en[key], `${key} in both languages`);
  }
  assert.equal(t('de', 'shelf.mapperBlockOld', { name: 'MMC5', version: 2 }), 'Mapper MMC5 v2 (alt)');
  assert.equal(t('en', 'shelf.mapperBlockOld', { name: 'MMC5', version: 2 }), 'Mapper MMC5 v2 (old)');
  assert.match(t('de', 'shelf.mapperUnsupported', { name: 'MMC5', version: 4, latest: 3 }), /abgelehnt: MMC5 v4 wird nicht unterstützt/);
  assert.match(t('en', 'shelf.mapperUnsupported', { name: 'MMC5', version: 4, latest: 3 }), /rejected: MMC5 v4 is not supported/);
  assert.equal(t('de', 'shelf.cpuBlock', { n: 2 }), 'CPU v2');
  assert.equal(t('en', 'shelf.cpuBlock', { n: 2 }), 'CPU v2');
  assert.equal(t('de', 'shelf.cpuBlockOld', { n: 1 }), 'CPU v1 (alt · mit Default geladen)');
  assert.equal(t('en', 'shelf.cpuBlockOld', { n: 1 }), 'CPU v1 (old · loaded with defaults)');
  assert.match(t('de', 'shelf.cpuUnsupported', { version: 3, latest: 2 }), /abgelehnt: CPU v3 wird nicht unterstützt \(unterstützt v1–v2\)/);
  assert.match(t('en', 'shelf.cpuUnsupported', { version: 3, latest: 2 }), /rejected: CPU v3 is not supported \(supports v1–v2\)/);
  assert.equal(t('de', 'shelf.apuBlockOld', { n: 1 }), 'APU v1 (alt · mit Default geladen)');
  assert.equal(t('en', 'shelf.apuBlockOld', { n: 1 }), 'APU v1 (old · loaded with defaults)');
  assert.match(t('de', 'save.loadedCpuDefaults', { slot: 1, n: 1, system: 'NES' }), /alter CPU-Block \(v1\) mit Default geladen: cycleBase 0/);
  assert.match(t('en', 'save.loadedCpuDefaults', { slot: 1, n: 1, system: 'NES' }), /old CPU block \(v1\) loaded with defaults: cycleBase 0/);
  const v3Stats = t('de', 'shelf.mapperMmc5StatsV3', {
    version: 3, cpu: 5, ppu: 3, pending: '0', conflict: 'keiner', dots: 5678,
    portControl: '$C0', portData: '$00', pinCl3: 1, pinSl3: 0, cl3: 2, sl3: 1,
    lastStrobe: 'CL3 read @ $5800, Zyklus 9, Dot 29', timerValue: '$1234', timer: 'läuft', timerIrq: 'nein',
  });
  assert.match(v3Stats, /MMC5 v3: .*MMC5A \$5207=\$C0 \$5208=\$00.*Pins CL3\/SL3 1\/0.*Strobes CL3\/SL3 2\/1.*Timer \$1234 läuft.*Timer-IRQ nein/);
  assert.match(t('en', 'shelf.mapperMmc5StatsV3', { version: 3, cpu: 5, ppu: 3, pending: '0', conflict: 'none', dots: 5678, portControl: '$C0', portData: '$00', pinCl3: 1, pinSl3: 0, cl3: 2, sl3: 1, lastStrobe: 'none', timerValue: '$1234', timer: 'stopped', timerIrq: 'no' }), /MMC5 v3: .*timer IRQ no/);
  assert.match(t('de', 'save.rejected.mapperVersionBoth', { found: '4', expected: '1, 2 or 3' }), /Mapper-Block-Version: gefunden 4, erwartet 1, 2 or 3/);
  assert.equal(t('de', 'romPicker.topicMmc5'), 'MMC5');
  assert.equal(t('en', 'romPicker.topicMmc5'), 'MMC5');
  assert.equal(t('de', 'shelf.mapperBlock', { name: 'MMC5', version: 1 }), 'Mapper MMC5 v1');
  assert.equal(t('en', 'shelf.mapperBlock', { name: 'MMC5', version: 1 }), 'Mapper MMC5 v1');
  assert.equal(t('de', 'shelf.mapperMmc5Stats', {
    cpu: 5, ppu: 3, pending: '1', conflict: 'keiner', dots: 5678,
  }), 'MMC5 v2: ExRAM Siege CPU 5 / PPU 3 · Pending-Writes 1 · Letzter Konflikt keiner · PPU-Dots 5678');
  assert.match(t('en', 'shelf.mapperMmc5Stats', { cpu: 5, ppu: 3, pending: '0', conflict: 'none', dots: 5678 }), /MMC5 v2: ExRAM wins CPU 5 \/ PPU 3 · pending writes 0 · last conflict none · PPU dots 5678/);
  assert.match(t('de', 'romInfo.mmc5Facts'), /Audio digital \(beide Pulse invertiert mit gemeinsamer APU-Puls-LUT, PCM negativ linear, 255 = −2× DMC-Vollausschlag\)/);
  assert.match(t('de', 'romInfo.mmc5Facts'), /Split x = 8·T − \(SCX & 7\)/);
  assert.match(t('de', 'romInfo.mmc5Facts'), /ExRAM-Regel.*Modus 0\/1 CPU gewinnt, Modus 2\/3 PPU gewinnt/);
  assert.match(t('de', 'romInfo.mmc5Limits'), /analoges Audio-Netz an Pin 2 nicht modelliert.*ExRAM-Sub-Dot\/Same-Dot nur deterministisches Modell.*MMC5A-!\(M2\) nur Strobe-Event.*PRG-RAM als 64-KiB-Superset/);
  assert.match(t('en', 'romInfo.mmc5Facts'), /digital audio \(both pulses inverted on the shared APU pulse LUT, PCM negative linear, 255 = −2× DMC full scale\)/);
  assert.match(t('en', 'romInfo.mmc5Facts'), /split x = 8·T − \(SCX & 7\)/);
  assert.match(t('en', 'romInfo.mmc5Facts'), /ExRAM rule \(mode 0\/1 CPU wins, mode 2\/3 PPU wins\)/);
  assert.match(t('en', 'romInfo.mmc5Limits'), /analog audio network at pin 2 not modelled.*ExRAM sub-dot\/same-dot model only.*MMC5A !\(M2\) is a strobe event.*PRG RAM as 64 KiB superset/);
  assert.match(t('de', 'romInfo.nesNotes'), /ANE-Magic \$EE.*DMC-Schatten max\. 64 Events.*CPU-Reset synchron mit 7 Zyklen/);
  assert.match(t('en', 'romInfo.nesNotes'), /ANE magic \$EE.*DMC shadow max\. 64 events.*synchronous CPU reset with 7 cycles/);
  assert.doesNotMatch(t('de', 'romInfo.mmc5Facts'), /⚠/);
  assert.doesNotMatch(t('de', 'romInfo.mmc5Limits'), /⚠/);
  assert.doesNotMatch(t('en', 'romInfo.mmc5Limits'), /⚠/);
  assert.doesNotMatch(t('de', 'romInfo.nesNotes'), /⚠/);
  assert.doesNotMatch(t('en', 'romInfo.nesNotes'), /⚠/);
});

test('round 29 UI: SMS/GG facts, limits, SMS35 block details and fallback 216 exist in DE and EN', () => {
  for (const key of [
    'romInfo.smsFacts', 'romInfo.smsLimits',
    'shelf.sms35Block', 'shelf.sms35Stats', 'shelf.sms35Na', 'shelf.sms35Yes', 'shelf.sms35No',
  ]) {
    assert.ok(STRINGS.de[key] && STRINGS.en[key], `${key} in both languages`);
  }
  assert.match(t('de', 'romInfo.smsFacts'), /VDP-Zeilen-IRQ.*316-Dot-Verzögerung.*Sprite-Overflow.*Scroll-Locks R0\.6\/R0\.7.*VRAM-Read-Latch.*PSG-Tonteiler.*GG-Stereo/);
  assert.match(t('en', 'romInfo.smsFacts'), /VDP line IRQ.*316-dot delay.*sprite overflow\/collision latches.*scroll locks R0\.6\/R0\.7.*VRAM read latch.*PSG tone divider.*GG stereo/);
  assert.match(t('de', 'romInfo.smsLimits'), /316-Dot-Zeilen-IRQ ist ein Modellwert.*Post-BIOS-\/GG-Power-On-Register sind nachgebildet.*PSG-DAC und Tiefpass bleiben offen/);
  assert.match(t('en', 'romInfo.smsLimits'), /316-dot line IRQ is a model value.*post-BIOS\/GG power-on registers are modelled.*PSG DAC and low-pass remain open/);
  assert.doesNotMatch(t('de', 'romInfo.smsFacts'), /⚠/);
  assert.doesNotMatch(t('de', 'romInfo.smsLimits'), /⚠/);
  assert.doesNotMatch(t('en', 'romInfo.smsLimits'), /⚠/);
  assert.equal(t('de', 'shelf.sms35Block'), 'SMS35 v1');
  assert.equal(t('en', 'shelf.sms35Block'), 'SMS35 v1');
  assert.equal(t('de', 'shelf.sms35Na'), 'nicht verfügbar');
  assert.equal(t('en', 'shelf.sms35Na'), 'not available');
  assert.match(t('de', 'shelf.sms35Stats', {
    countdown: 123, cram: '$5A', noise: 1, volume: 7, region: 'jp', bios: 'nein',
    banks: '3/1/2', writes: 4, slots: 5, mapper: 6, detected: 'ja',
  }), /SMS35 v1: Zeilen-IRQ-Zähler 123 · GG-CRAM-Latch \$5A · Noise-Phase 1 · GG-Lautstärke 7 · Region jp · BIOS nein · BIOS-Bänke 3\/1\/2 · BIOS-Writes 4\/5\/6 · Write erkannt ja/);
  assert.match(t('en', 'shelf.sms35Stats', {
    countdown: 123, cram: '$5A', noise: 1, volume: 7, region: 'jp', bios: 'no',
    banks: '3/1/2', writes: 4, slots: 5, mapper: 6, detected: 'yes',
  }), /SMS35 v1: line IRQ counter 123 · GG CRAM latch \$5A · noise phase 1 · GG volume 7 · region jp · BIOS no · BIOS banks 3\/1\/2 · BIOS writes 4\/5\/6 · write detected yes/);
});

test('round 24 UI: accuracy chips, favourites markup and DE/EN texts are present', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('id="rom-picker-accuracy"'), 'accuracy chip group present');
  assert.ok(html.includes('data-i18n-aria-label="romPicker.accuracyLabel"'));
  for (const key of [
    'romPicker.accuracyLabel',
    'romPicker.accuracyAll',
    'romPicker.accuracyExact',
    'romPicker.accuracyPartial',
    'romPicker.accuracyUndetermined',
    'romPicker.accuracyApprox',
    'romPicker.filterFavorites',
    'romPicker.favoriteAdd',
    'romPicker.favoriteRemove',
  ]) {
    assert.ok(STRINGS.de[key] && STRINGS.en[key], `${key} in both languages`);
  }
  assert.equal(t('de', 'romPicker.accuracyAll'), 'Alle');
  assert.equal(t('de', 'romPicker.accuracyExact'), 'Exakt');
  assert.equal(t('de', 'romPicker.accuracyPartial'), 'Teilweise');
  assert.equal(t('de', 'romPicker.accuracyApprox'), 'Grob');
  assert.equal(t('en', 'romPicker.accuracyAll'), 'All');
  assert.equal(t('en', 'romPicker.accuracyExact'), 'Exact');
  assert.equal(t('en', 'romPicker.accuracyPartial'), 'Partial');
  assert.equal(t('en', 'romPicker.accuracyApprox'), 'Approximate');
  assert.equal(t('de', 'romPicker.filterFavorites'), 'Favoriten');
  assert.equal(t('en', 'romPicker.filterFavorites'), 'Favourites');
  assert.match(t('de', 'romPicker.favoriteAdd', { name: 'Test' }), /Test/);
  assert.match(t('en', 'romPicker.favoriteRemove', { name: 'Test' }), /Test/);
});

test('formatNumber uses a decimal comma for German and a point for English', () => {
  assert.equal(formatNumber(0.45, 2, 'de'), '0,45');
  assert.equal(formatNumber(0.45, 2, 'en'), '0.45');
  assert.equal(formatNumber(12, 1, 'de'), '12,0');
  assert.equal(formatNumber(12, 1, 'en'), '12.0');
  assert.equal(formatNumber('nope', 2, 'en'), '0.00');
  assert.equal(formatNumber(0.25), '0,25'); // default German
});

test('index.html marks the round 20 UI (dialogs, link cable, toasts) for the language switch', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const attrs = [...html.matchAll(/data-i18n(?:-title|-aria-label|-label)?="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(attrs.length > 100);
  for (const key of attrs) assert.ok(STRINGS.de[key], `missing DE catalogue key ${key}`);
  for (const id of [
    'controls-dialog', 'recording-dialog', 'link-panel', 'shelf-popover', 'help-dialog',
    'perf-overlay', 'opt-gb-sgb', 'opt-pad-deadzone', 'link-ring-size', 'recording-status',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `${id} present`);
  }
  // The link test ROM buttons get localized titles from the app loop.
  assert.ok((html.match(/data-link-test="[^"]+\.(gb|sms|gg)"/g) || []).length >= 20);
  assert.ok((html.match(/data-link-partner-test="[^"]+\.gb"/g) || []).length >= 3);
  assert.ok(html.includes('class="perf-row perf-row-fps"'));
  assert.ok(html.includes('class="perf-row perf-row-rewind"'));
});

test('round 21 UI: SMS/GG pad map, real-core drop text and round 27 test ROMs', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('data-pad-system="sms"'), 'SMS/GG pad-map button present');
  assert.ok(html.includes('data-i18n-title="controls.padSmsTitle"'));
  for (const rom of ['polycore-apu27.nes', 'polycore-input27.nes', 'polycore-gg-sound.gg', 'polycore-sms-psg-ramp.sms']) {
    assert.ok(ROM_CATALOG.some((entry) => entry.file === rom), `${rom} in the test ROM catalog`);
  }
  for (const key of ['romSelect.apu27', 'romSelect.input27', 'controls.padSmsTitle']) {
    assert.ok(STRINGS.de[key] && STRINGS.en[key], `${key} in both languages`);
  }
  assert.match(t('de', 'drop.body'), /sms-/);
  assert.match(t('de', 'drop.body'), /Game Gear/);
  assert.match(t('en', 'drop.body'), /\.sms/);
  assert.match(t('en', 'drop.body'), /Game Gear/);
  assert.match(t('de', 'controls.sub'), /SMS\/Game Gear/);
  assert.match(t('en', 'controls.sub'), /SMS\/Game Gear/);
  assert.match(t('de', 'topbar.demoTitle'), /SMS-/);
  assert.match(t('en', 'topbar.demoTitle'), /SMS/);
});
