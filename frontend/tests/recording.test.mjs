import test from 'node:test';
import assert from 'node:assert/strict';

import { formatDeNumber, recordingSummary, replaySummary, describeSaveStateError } from '../src/recording.js';
import { defaultSettings, sanitizeSettings, SettingsStore } from '../src/settings.js';
import { createMemoryStorage } from '../src/storage.js';

test('recordingSummary shows frame count and seconds in German number format', () => {
  const rec = {
    version: 1,
    system: 'nes',
    startFrame: 12,
    frames: Array.from({ length: 120 }, (_, i) => ({ frame: 12 + i, buttons: [0, 0, 0, 0], checksum: 'a'.repeat(16) })),
  };
  const summary = recordingSummary(rec, 60);
  assert.equal(summary.supported, true);
  assert.equal(summary.frames, 120);
  assert.equal(summary.startFrame, 12);
  assert.equal(summary.endFrame, 131);
  assert.equal(summary.seconds, 2);
  assert.equal(summary.text, '120 Frames · 2,00 s');

  // Live recording before the first frame and PAL timing.
  const empty = recordingSummary({ startFrame: 4, frames: [] }, 50);
  assert.equal(empty.frames, 0);
  assert.equal(empty.text, '0 Frames · 0,00 s');
  const pal = recordingSummary({ startFrame: 0, frames: Array.from({ length: 50 }, (_, i) => ({ frame: i })) }, 50);
  assert.equal(pal.text, '50 Frames · 1,00 s');
  assert.equal(recordingSummary(null).supported, false);
  assert.equal(recordingSummary(null).text, 'Noch keine Aufnahme.');
  assert.equal(formatDeNumber(0.25, 2), '0,25');
});

test('replaySummary reports identical runs, the first mismatching frame and stopped replays', () => {
  assert.equal(replaySummary(null).state, 'idle');
  assert.equal(replaySummary({ active: false, completed: false, totalFrames: 0, replayedFrames: 0 }).state, 'idle');

  const running = replaySummary({
    active: true,
    completed: false,
    ok: true,
    replayStartFrame: 0,
    replayEndFrame: 119,
    totalFrames: 120,
    replayedFrames: 45,
    mismatchCount: 0,
    firstMismatch: null,
    verify: true,
  });
  assert.equal(running.state, 'running');
  assert.equal(running.text, 'Wiedergabe läuft · 45 / 120 Frames');
  assert.equal(running.short, 'Wiedergabe 45/120');
  assert.match(running.detail, /Frames 0–119/);

  const ok = replaySummary({
    active: false,
    completed: true,
    ok: true,
    replayStartFrame: 3,
    replayEndFrame: 122,
    totalFrames: 120,
    replayedFrames: 120,
    mismatchCount: 0,
    firstMismatch: null,
    verify: true,
  });
  assert.equal(ok.state, 'ok');
  assert.equal(ok.text, 'Lauf identisch · 120 Frames ab Frame 3 verglichen');
  assert.equal(ok.short, 'Lauf identisch');
  assert.match(ok.detail, /stimmen mit der Aufnahme überein/);

  const mismatch = replaySummary({
    active: false,
    completed: true,
    ok: false,
    replayStartFrame: 0,
    replayEndFrame: 119,
    totalFrames: 120,
    replayedFrames: 120,
    mismatches: [{ frame: 42, expected: '0123456789abcdef', actual: 'fedcba9876543210' }],
    mismatchCount: 3,
    firstMismatch: { frame: 42, expected: '0123456789abcdef', actual: 'fedcba9876543210' },
    verify: true,
  });
  assert.equal(mismatch.state, 'mismatch');
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.firstFrame, 42);
  assert.equal(mismatch.text, 'Abweichung ab Frame 42 · 3 von 120 Frames');
  assert.equal(mismatch.short, 'Abweichung Frame 42');
  assert.match(mismatch.detail, /Erwartet 0123456789abcdef, erhalten fedcba9876543210/);
  assert.match(mismatch.detail, /3 von 120 Frames weichen ab/);

  const mismatchDuring = replaySummary({
    active: true,
    completed: false,
    ok: false,
    replayStartFrame: 0,
    replayEndFrame: 119,
    totalFrames: 120,
    replayedFrames: 50,
    mismatchCount: 1,
    firstMismatch: { frame: 42, expected: '0123456789abcdef', actual: 'fedcba9876543210' },
    verify: true,
  });
  assert.equal(mismatchDuring.state, 'mismatch');
  assert.equal(mismatchDuring.text, 'Abweichung ab Frame 42 · 50 / 120 Frames');
  assert.match(mismatchDuring.detail, /Wiedergabe läuft noch/);

  const stopped = replaySummary({
    active: false,
    completed: false,
    ok: true,
    replayStartFrame: 10,
    replayEndFrame: 109,
    totalFrames: 100,
    replayedFrames: 20,
    mismatchCount: 0,
    firstMismatch: null,
    verify: true,
  });
  assert.equal(stopped.state, 'stopped');
  assert.equal(stopped.text, 'Wiedergabe gestoppt · 20 / 100 Frames');

  const stoppedWithMismatch = replaySummary({
    active: false,
    completed: false,
    ok: false,
    totalFrames: 100,
    replayedFrames: 30,
    mismatchCount: 1,
    firstMismatch: { frame: 12, expected: '0123456789abcdef', actual: 'fedcba9876543210' },
    verify: true,
  });
  assert.equal(stoppedWithMismatch.state, 'mismatch');
  assert.equal(stoppedWithMismatch.firstFrame, 12);
  assert.match(stoppedWithMismatch.text, /Abweichung ab Frame 12 · Wiedergabe gestoppt/);

  const unverified = replaySummary({
    active: false,
    completed: true,
    ok: true,
    replayStartFrame: 0,
    replayEndFrame: 9,
    totalFrames: 10,
    replayedFrames: 10,
    mismatchCount: 0,
    firstMismatch: null,
    verify: false,
  });
  assert.equal(unverified.state, 'ok');
  assert.match(unverified.text, /ohne Prüfsummenvergleich/);
});

test('describeSaveStateError explains version and foreign-ROM rejections and keeps the core message', () => {
  const version = describeSaveStateError('Unsupported NES save state version 2 (expected 1)');
  assert.match(version.reason, /Falsche Version: gefunden 2, erwartet 1/);
  assert.equal(version.coreMessage, 'Unsupported NES save state version 2 (expected 1)');
  assert.match(version.text, /Meldung des Kerns: Unsupported NES save state version 2 \(expected 1\)/);

  const missing = describeSaveStateError('Unsupported NES save state version (missing) (expected 1)');
  assert.match(missing.reason, /gefunden \(missing\), erwartet 1/);

  const foreign = describeSaveStateError(
    'NES save state belongs to a different ROM (state checksum 0000000000000000, current ROM checksum aaaaaaaaaaaaaaaa)',
  );
  assert.match(foreign.reason, /anderen ROM/);
  assert.match(foreign.coreMessage, /different ROM/);

  const checksum = describeSaveStateError('NES save state is missing the ROM checksum (expected aaaaaaaaaaaaaaaa)');
  assert.match(checksum.reason, /ROM-Prüfsumme fehlt/);

  const other = describeSaveStateError('Not an NES save state');
  assert.match(other.reason, /kein Zustand dieses Systems/);
  assert.match(describeSaveStateError('').reason, /abgelehnt/);

  // Round 25: NES save-state v2 errors (version 3, broken NES2 block).
  const future = describeSaveStateError('Unsupported NES save state version 3 (expected 2)');
  assert.equal(future.reason, 'Falsche Version: gefunden 3, erwartet 2.');
  assert.match(future.text, /Meldung des Kerns: Unsupported NES save state version 3 \(expected 2\)/);
  const brokenBlock = describeSaveStateError('Invalid NES2 save-state block: payload length mismatch (block says 1, payload has 2)');
  assert.equal(brokenBlock.reason, 'Der NES2-Block des Zustands ist ungültig oder beschädigt.');
  assert.match(brokenBlock.coreMessage, /payload length mismatch/);
  const missingBlock = describeSaveStateError('NES save state version 2 is missing the NES2 extension block');
  assert.match(missingBlock.reason, /abgelehnt/);
  assert.match(missingBlock.text, /missing the NES2 extension block/);
  const invalidTag = describeSaveStateError('Invalid NES2 save-state block: unsupported tag "XYZ" (expected "NES2")');
  assert.equal(invalidTag.reason, 'Der NES2-Block des Zustands ist ungültig oder beschädigt.');
  const futureMapper = describeSaveStateError('Invalid NES2 save-state block: unsupported mapper state version 4 (expected 1, 2 or 3)');
  assert.equal(futureMapper.reason, 'Nicht unterstützte Mapper-Block-Version: gefunden 4, erwartet 1, 2 or 3.');
  assert.match(futureMapper.coreMessage, /mapper state version 4/);
  assert.match(describeSaveStateError('Invalid NES2 save-state block: unsupported mapper state version 4 (expected 1, 2 or 3)', 'en').reason, /Unsupported mapper block version: found 4, expected 1, 2 or 3/);
  assert.match(describeSaveStateError('Invalid NES2 save-state block: unsupported MMC5 mapper state version 4').reason, /Nicht unterstützte Mapper-Block-Version: gefunden 4\./);
  const futureCpu = describeSaveStateError('Invalid NES2 save-state block: unsupported CPU state version 3');
  assert.equal(futureCpu.reason, 'Nicht unterstützte CPU-Block-Version: gefunden 3.');
  assert.match(futureCpu.coreMessage, /CPU state version 3/);
  assert.match(describeSaveStateError('Invalid NES2 save-state block: unsupported CPU state version 3', 'en').reason, /Unsupported CPU block version: found 3\./);
});

test('rewindReplay setting defaults to off, persists true and resets with defaults', () => {
  const defaults = defaultSettings();
  assert.equal(defaults.rewindReplay, false);
  assert.equal(sanitizeSettings({ rewindReplay: true }).rewindReplay, true);
  assert.equal(sanitizeSettings({ rewindReplay: 'yes' }).rewindReplay, false);

  const storage = createMemoryStorage();
  const store = new SettingsStore(storage);
  assert.equal(store.get().rewindReplay, false);
  store.update({ rewindReplay: true });
  assert.equal(store.get().rewindReplay, true);
  const reloaded = new SettingsStore(storage);
  assert.equal(reloaded.get().rewindReplay, true);
  reloaded.reset();
  assert.equal(reloaded.get().rewindReplay, false);
});

test('describeSaveStateError explains Game Boy rejections with the same banner wording', () => {
  const version = describeSaveStateError('Unsupported Game Boy save state version: 99 (expected 5)');
  assert.equal(version.reason, 'Falsche Version: gefunden 99, erwartet 5.');
  assert.equal(version.coreMessage, 'Unsupported Game Boy save state version: 99 (expected 5)');

  const coreVersion = describeSaveStateError('unsupported save-state version 99 (expected 5)');
  assert.equal(coreVersion.reason, 'Falsche Version: gefunden 99, erwartet 5.');
  assert.match(coreVersion.text, /Meldung des Kerns: unsupported save-state version 99 \(expected 5\)/);

  const bare = describeSaveStateError('Unsupported Game Boy save state version: 6');
  assert.equal(bare.reason, 'Falsche Version: gefunden 6.');

  const foreign = describeSaveStateError(
    'save-state belongs to a different ROM (state checksum deadbeef, current ROM checksum 12345678)',
  );
  assert.equal(foreign.reason, 'Der Zustand gehört zu einem anderen ROM.');
  assert.match(foreign.coreMessage, /different ROM/);

  const shape = describeSaveStateError('save-state does not match the loaded cartridge');
  assert.match(shape.reason, /anderen ROM oder einer anderen Cartridge/);

  const checksum = describeSaveStateError('save-state checksum mismatch');
  assert.match(checksum.reason, /Prüfsumme des Zustands stimmt nicht/);
  assert.equal(describeSaveStateError('not a PolyCore GB save-state').reason, 'Die Datei ist kein Zustand dieses Systems.');
  assert.equal(describeSaveStateError('save-state is too small').reason, 'Der Zustand ist unvollständig.');
  assert.equal(describeSaveStateError('Game Boy save state has invalid data').reason, 'Die Daten des Zustands sind ungültig oder beschädigt.');
});

test('recording, replay and save-state errors render in English when English is active', () => {
  const rec = {
    version: 1,
    system: 'nes',
    startFrame: 12,
    frames: Array.from({ length: 120 }, (_, i) => ({ frame: 12 + i, buttons: [0, 0, 0, 0], checksum: 'a'.repeat(16) })),
  };
  assert.equal(recordingSummary(rec, 60, 'en').text, '120 frames · 2.00 s');
  assert.equal(recordingSummary({ startFrame: 4, frames: [] }, 60, 'en').text, '0 frames · 0.00 s');
  assert.equal(recordingSummary(null, 60, 'en').text, 'No recording yet.');
  assert.equal(recordingSummary(null, 60, 'de').text, 'Noch keine Aufnahme.');

  const running = replaySummary({
    active: true, completed: false, ok: true,
    replayStartFrame: 0, replayEndFrame: 119, totalFrames: 120, replayedFrames: 45,
    mismatchCount: 0, firstMismatch: null, verify: true,
  }, 'en');
  assert.equal(running.text, 'Playback running · 45 / 120 frames');
  assert.equal(running.short, 'Playback 45/120');

  const mismatch = replaySummary({
    active: false, completed: true, ok: false,
    replayStartFrame: 0, replayEndFrame: 119, totalFrames: 120, replayedFrames: 120,
    mismatchCount: 3,
    firstMismatch: { frame: 42, expected: '0123456789abcdef', actual: 'fedcba9876543210' },
    verify: true,
  }, 'en');
  assert.equal(mismatch.text, 'Mismatch from frame 42 · 3 of 120 frames');
  assert.equal(mismatch.short, 'Mismatch frame 42');
  assert.match(mismatch.detail, /Expected 0123456789abcdef, got fedcba9876543210/);
  assert.match(mismatch.detail, /3 of 120 frames differ/);

  const ok = replaySummary({
    active: false, completed: true, ok: true,
    replayStartFrame: 3, replayEndFrame: 122, totalFrames: 120, replayedFrames: 120,
    mismatchCount: 0, firstMismatch: null, verify: true,
  }, 'en');
  assert.equal(ok.text, 'Run identical · 120 frames compared from frame 3');
  assert.equal(ok.short, 'Run identical');
  assert.equal(ok.detail, 'All frame checksums match the recording.');

  const enVersion = describeSaveStateError('Unsupported NES save state version 2 (expected 1)', 'en');
  assert.match(enVersion.reason, /Wrong version: found 2, expected 1/);
  assert.match(enVersion.text, /Core message: Unsupported NES save state version 2/);
  assert.match(describeSaveStateError('NES save state belongs to a different ROM', 'en').reason, /different ROM/);
  assert.match(describeSaveStateError('', 'en').reason, /rejected/);
});
