import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_REWIND_SECONDS,
  MIN_REWIND_SECONDS,
  MAX_REWIND_SECONDS,
  sanitizeRewindSeconds,
  rewindSummary,
} from '../src/rewind.js';
import { defaultSettings, sanitizeSettings, SettingsStore } from '../src/settings.js';
import { createMemoryStorage } from '../src/storage.js';

test('rewindSummary derives available and configured seconds from getRewindInfo()', () => {
  const secondsInfo = {
    enabled: true,
    capacity: 300,
    frames: 121,
    canRewind: true,
    seconds: 2,
    fixedFrames: null,
  };
  const mid = rewindSummary(secondsInfo, 60);
  assert.equal(mid.supported, true);
  assert.equal(mid.canRewind, true);
  assert.equal(mid.lengthFrames, 300);
  assert.equal(mid.availableFrames, 120);
  assert.equal(mid.lengthSeconds, 5);
  assert.equal(mid.availableSeconds, 2);
  assert.equal(mid.text, '2.0 / 5.0 s');

  // Buffer full: the newest snapshot is the current frame, so capacity - 1
  // frames are rewindable; the configured length still shows 5.0 s.
  const full = rewindSummary({ ...secondsInfo, frames: 300, seconds: 299 / 60 }, 60);
  assert.equal(full.text, '5.0 / 5.0 s');
  assert.equal(full.canRewind, true);

  // A fresh buffer has only the current frame and nothing to rewind yet.
  const fresh = rewindSummary({ ...secondsInfo, frames: 1, canRewind: false, seconds: 0 }, 60);
  assert.equal(fresh.text, '0.0 / 5.0 s');
  assert.equal(fresh.canRewind, false);

  // Configured length is 1 s (60 Hz): capacity 60, not a hardcoded 5 s.
  const oneSecond = rewindSummary({ enabled: true, capacity: 60, frames: 31, canRewind: true, seconds: 0.5, fixedFrames: null }, 60);
  assert.equal(oneSecond.text, '0.5 / 1.0 s');

  // rounded/corrupt seconds are clamped to the configured length.
  const clamped = rewindSummary({ enabled: true, capacity: 60, frames: 60, canRewind: true, seconds: 99, fixedFrames: null }, 60);
  assert.equal(clamped.availableSeconds, 1);
  assert.equal(clamped.text, '1.0 / 1.0 s');
});

test('rewindSummary honours fixedFrames and PAL/NTSC fps', () => {
  // rewind: { frames: 300 } keeps 300 entries on both regions: 5 s at 60 Hz,
  // 6 s at PAL 50 Hz. The display follows fixedFrames / fps.
  const ntsc = rewindSummary({ enabled: true, capacity: 300, frames: 61, canRewind: true, seconds: 1, fixedFrames: 300 }, 60);
  assert.equal(ntsc.fixedFrames, 300);
  assert.equal(ntsc.lengthFrames, 300);
  assert.equal(ntsc.lengthSeconds, 5);
  assert.equal(ntsc.text, '1.0 / 5.0 s');

  const pal = rewindSummary({ enabled: true, capacity: 300, frames: 151, canRewind: true, seconds: 3, fixedFrames: 300 }, 50);
  assert.equal(pal.fixedFrames, 300);
  assert.equal(pal.lengthSeconds, 6);
  assert.equal(pal.text, '3.0 / 6.0 s');

  // fixedFrames wins over capacity (precedence: frames > capacity > seconds).
  const fixed = rewindSummary({ enabled: true, capacity: 900, frames: 31, canRewind: true, seconds: 0.5, fixedFrames: 120 }, 60);
  assert.equal(fixed.lengthFrames, 120);
  assert.equal(fixed.lengthSeconds, 2);
  assert.equal(fixed.text, '0.5 / 2.0 s');

  // Disabled or missing info: no rewind UI data.
  for (const info of [null, undefined, {}, { enabled: false, capacity: 0, frames: 0, seconds: 0, fixedFrames: null }]) {
    const off = rewindSummary(info, 60);
    assert.equal(off.supported, false);
    assert.equal(off.canRewind, false);
    assert.equal(off.text, '—');
  }
  // Invalid fps falls back to 60 instead of dividing by zero.
  const badFps = rewindSummary({ enabled: true, capacity: 60, frames: 60, canRewind: true, seconds: 0.983, fixedFrames: null }, 0);
  assert.equal(badFps.fps, 60);
  assert.equal(badFps.lengthSeconds, 1);
});

test('rewindSeconds setting clamps, persists and resets to the 5 s default', () => {
  assert.equal(DEFAULT_REWIND_SECONDS, 5);
  assert.equal(MIN_REWIND_SECONDS, 1);
  assert.equal(MAX_REWIND_SECONDS, 30);
  assert.equal(defaultSettings().rewindSeconds, 5);
  assert.equal(sanitizeRewindSeconds('10'), 10);
  assert.equal(sanitizeRewindSeconds(2.4), 2);
  assert.equal(sanitizeRewindSeconds(0), 1);
  assert.equal(sanitizeRewindSeconds(-5), 1);
  assert.equal(sanitizeRewindSeconds(999), 30);
  assert.equal(sanitizeRewindSeconds('fast'), 5);
  assert.equal(sanitizeRewindSeconds(Number.NaN), 5);
  assert.equal(sanitizeRewindSeconds(undefined, 8), 8);

  assert.equal(sanitizeSettings({ rewindSeconds: 12 }).rewindSeconds, 12);
  assert.equal(sanitizeSettings({ rewindSeconds: 2.6 }).rewindSeconds, 3);
  assert.equal(sanitizeSettings({ rewindSeconds: 0 }).rewindSeconds, 1);
  assert.equal(sanitizeSettings({ rewindSeconds: 100 }).rewindSeconds, 30);
  assert.equal(sanitizeSettings({ rewindSeconds: 'long' }).rewindSeconds, 5);

  const storage = createMemoryStorage();
  const store = new SettingsStore(storage);
  assert.equal(store.update({ rewindSeconds: 10 }).rewindSeconds, 10);
  assert.equal(new SettingsStore(storage).current.rewindSeconds, 10);
  assert.equal(store.reset().rewindSeconds, 5);
});

test('rewindSummary uses German title and decimal comma when German is active', () => {
  const info = { enabled: true, capacity: 300, frames: 121, canRewind: true, seconds: 2, fixedFrames: null };
  const de = rewindSummary(info, 60, 'de');
  assert.equal(de.text, '2,0 / 5,0 s');
  assert.match(de.title, /^Zurückspulen: 2,0 von 5,0 s verfügbar/);
  assert.match(de.title, /120 Frames zurückspulbar/);
  const en = rewindSummary(info, 60, 'en');
  assert.equal(en.text, '2.0 / 5.0 s');
  assert.match(en.title, /^Rewind: 2\.0 of 5\.0 s available/);
  const off = rewindSummary(null, 60, 'de');
  assert.equal(off.text, '—');
  assert.equal(off.title, 'Zurückspulen ist für diesen Kern nicht verfügbar');
});
