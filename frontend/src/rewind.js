// @ts-check
// Pure helpers for the NES rewind UI: clamp the configured length and turn
// core getRewindInfo() data into the seconds shown in the status bar, play
// toolbar and rewind indicator, in English (default) or German. No DOM
// access, so node:test covers it.

import { formatNumber, normalizeLanguage } from './i18n.js';

export const DEFAULT_REWIND_SECONDS = 5;
export const MIN_REWIND_SECONDS = 1;
export const MAX_REWIND_SECONDS = 30;

export function sanitizeRewindSeconds(value, fallback = DEFAULT_REWIND_SECONDS) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_REWIND_SECONDS, Math.max(MIN_REWIND_SECONDS, Math.round(n)));
}

/**
 * Summary for the rewind UI from a core's getRewindInfo() result and fps.
 * `fixedFrames` (rewind: { frames }) wins over `capacity` for the configured
 * length; seconds come from frames / fps, so PAL (50 Hz) and NTSC (60 Hz)
 * displays both match what the core actually holds.
 */
export function rewindSummary(info, fps = 60, lang = 'en') {
  const de = normalizeLanguage(lang) === 'de';
  const rate = Number.isFinite(Number(fps)) && Number(fps) > 0 ? Number(fps) : 60;
  const hasInfo = !!info && typeof info === 'object';
  const fixedRaw = hasInfo ? Number(info.fixedFrames) : NaN;
  const fixedFrames = Number.isFinite(fixedRaw) && fixedRaw > 0 ? Math.floor(fixedRaw) : null;
  const capacityRaw = hasInfo ? Math.floor(Number(info.capacity) || 0) : 0;
  const supported = hasInfo && info.enabled !== false && (capacityRaw > 0 || fixedFrames !== null);
  if (!supported) {
    return {
      supported: false,
      canRewind: false,
      fps: rate,
      frames: 0,
      capacity: 0,
      fixedFrames: null,
      availableFrames: 0,
      availableSeconds: 0,
      lengthFrames: 0,
      lengthSeconds: 0,
      text: '—',
      title: de ? 'Zurückspulen ist für diesen Kern nicht verfügbar' : 'Rewind is not available for this core',
    };
  }
  const capacity = Math.max(1, capacityRaw || fixedFrames || 1);
  const lengthFrames = fixedFrames ?? capacity;
  const frames = Math.max(0, Math.min(lengthFrames, Math.floor(Number(info.frames) || 0)));
  const availableFrames = Math.max(0, frames - 1);
  const lengthSeconds = lengthFrames / rate;
  const reported = Number(info.seconds);
  const availableSeconds = Math.max(0, Math.min(
    lengthSeconds,
    Number.isFinite(reported) ? reported : availableFrames / rate,
  ));
  return {
    supported: true,
    canRewind: !!info.canRewind && availableFrames > 0,
    fps: rate,
    frames,
    capacity,
    fixedFrames,
    availableFrames,
    availableSeconds,
    lengthFrames,
    lengthSeconds,
    text: `${formatNumber(availableSeconds, 1, lang)} / ${formatNumber(lengthSeconds, 1, lang)} s`,
    title: de
      ? `Zurückspulen: ${formatNumber(availableSeconds, 1, 'de')} von ${formatNumber(lengthSeconds, 1, 'de')} s verfügbar `
        + `(${availableFrames} Frames zurückspulbar, Puffer ${lengthFrames} Frames bei ${formatNumber(rate, 2, 'de')} fps)`
      : `Rewind: ${availableSeconds.toFixed(1)} of ${lengthSeconds.toFixed(1)} s available `
        + `(${availableFrames} frames rewindable, buffer ${lengthFrames} frames at ${rate.toFixed(2)} fps)`,
  };
}
