// @ts-check
// Pure helpers for the live performance overlay (round 18, extended in round
// 19 with the bench-style P95 frame time and a budget hint): FPS / frame-time /
// P95 / rewind-memory texts in German or English and a cached, budgeted
// estimate of the rewind buffer's memory footprint. No DOM access, so
// node:test covers it.

import { formatDeNumber } from './recording.js';

/** Approximate JS-heap bytes retained by one snapshot object. */
export function measureObjectBytes(root) {
  const seen = new WeakSet();
  const buffers = new Set();
  const bufferList = [];
  let bytes = 0;
  const visit = (value) => {
    if (value === null) {
      bytes += 4;
      return;
    }
    const type = typeof value;
    if (type === 'number') {
      bytes += 8;
      return;
    }
    if (type === 'string') {
      // JSON, base64 and checksums are Latin-1 in V8: one byte per character.
      bytes += 16 + value.length;
      return;
    }
    if (type === 'boolean' || type === 'undefined') {
      bytes += 4;
      return;
    }
    if (type !== 'object') return;
    if (seen.has(value)) return;
    seen.add(value);
    if (ArrayBuffer.isView(value)) {
      const buffer = value.buffer;
      if (buffer && !buffers.has(buffer)) {
        buffers.add(buffer);
        bufferList.push(buffer);
        bytes += buffer.byteLength;
      }
      bytes += 64;
      return;
    }
    if (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer) {
      if (!buffers.has(value)) {
        buffers.add(value);
        bufferList.push(value);
        bytes += value.byteLength;
      }
      return;
    }
    if (Array.isArray(value)) {
      bytes += 16;
      for (let i = 0; i < value.length; i++) visit(value[i]);
      return;
    }
    bytes += 16;
    for (const key of Object.keys(value)) {
      bytes += 8 + key.length * 2;
      visit(value[key]);
    }
  };
  visit(root);
  return { bytes, buffers: bufferList };
}

/**
 * Sum the estimated heap bytes of rewind snapshots. Per-entry sizes are cached
 * in `cache` (WeakMap) so only newly captured frames are measured; shared
 * ArrayBuffers are counted once. `budgetMs > 0` limits how much new work one
 * call does (the value fills up over the next calls); 0 measures everything.
 */
export function estimateRewindBytes(entries, cache = new WeakMap(), {
  budgetMs = 0,
  now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
} = {}) {
  if (!Array.isArray(entries) || entries.length === 0) return 0;
  const started = now();
  const seenBuffers = new Set();
  let bytes = 0;
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    let cached = cache.get(entry);
    if (!cached) {
      if (budgetMs > 0 && now() - started >= budgetMs) continue;
      cached = measureObjectBytes(entry);
      cache.set(entry, cached);
    }
    bytes += cached.bytes;
    for (const buffer of cached.buffers) {
      if (seenBuffers.has(buffer)) bytes -= buffer.byteLength;
      else seenBuffers.add(buffer);
    }
  }
  return Math.max(0, Math.round(bytes));
}

function formatNumber(value, digits, lang) {
  if (lang === 'en') return Number(value).toFixed(digits);
  return formatDeNumber(value, digits);
}

/** Byte size: B, KB or MB with a decimal comma (German) or point (English). */
export function formatByteSize(bytes, lang = 'de') {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${formatNumber(n / 1024, 1, lang)} KB`;
  return `${formatNumber(n / (1024 * 1024), 2, lang)} MB`;
}

/**
 * 95th-percentile value with nearest-rank selection (p in 0..1), the same
 * definition as scripts/bench.js: the smallest sample such that at least p of
 * all samples are at or below it. Non-finite samples are ignored.
 */
export function percentile(values, p = 0.95) {
  if (!Array.isArray(values)) return 0;
  const clean = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (clean.length === 0) return 0;
  const sorted = clean.slice().sort((a, b) => a - b);
  const q = Number.isFinite(Number(p)) ? Math.min(1, Math.max(0, Number(p))) : 0.95;
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil(q * sorted.length)));
  return sorted[rank - 1];
}

/**
 * Texts for the live performance overlay (FPS, average and P95 frame time,
 * rewind buffer) in German (default) or English, plus a hint when the frame
 * time is over the smooth-play budget (1000 / target FPS).
 */
export function perfSummary({
  fps = 0,
  frameMs = null,
  p95Ms = null,
  coreFps = null,
  lastFrameMs = null,
  targetFps = 60,
  running = false,
  rewindInfo = null,
  rewindBytes = null,
  lang = 'de',
} = {}) {
  const en = lang === 'en';
  const target = Number.isFinite(Number(targetFps)) && Number(targetFps) > 0 ? Number(targetFps) : 60;
  const current = Number.isFinite(Number(fps)) && Number(fps) > 0 ? Number(fps) : 0;
  const work = Number.isFinite(Number(frameMs)) && frameMs !== null && Number(frameMs) >= 0 ? Number(frameMs) : null;
  const p95 = Number.isFinite(Number(p95Ms)) && p95Ms !== null && Number(p95Ms) >= 0 ? Number(p95Ms) : null;
  // Round 49: FPS from the core frame counter and the duration of the last
  // core frame (runFrame wall time) shown next to the loop measurements.
  const cf = Number.isFinite(Number(coreFps)) && coreFps !== null && Number(coreFps) >= 0 ? Number(coreFps) : null;
  const lf = Number.isFinite(Number(lastFrameMs)) && lastFrameMs !== null && Number(lastFrameMs) >= 0 ? Number(lastFrameMs) : null;
  const budgetMs = 1000 / target;
  const info = rewindInfo && typeof rewindInfo === 'object' && rewindInfo.enabled !== false ? rewindInfo : null;
  const capacity = info ? Math.max(0, Math.floor(Number(info.capacity) || Number(info.fixedFrames) || 0)) : 0;
  const frames = info ? Math.max(0, Math.floor(Number(info.frames) || 0)) : 0;
  const rewindSupported = !!info && (capacity > 0 || Number.isFinite(Number(info.fixedFrames)));
  const bytes = Number.isFinite(Number(rewindBytes)) && rewindBytes !== null ? Math.max(0, Number(rewindBytes)) : null;
  let rewindText = '—';
  let rewindTitle = en ? 'Rewind is not available for this core.' : 'Rewind ist für diesen Kern nicht verfügbar.';
  if (rewindSupported) {
    const size = bytes != null ? formatByteSize(bytes, lang) : '—';
    rewindText = capacity > 0 ? `${size} · ${frames}/${capacity}` : size;
    rewindTitle = en
      ? `Estimated rewind buffer memory: ${frames} of ${capacity} frames`
        + (bytes != null ? ` (${formatByteSize(bytes, lang)})` : '')
      : `Geschätzter Speicherbedarf des Rewind-Puffers: ${frames} von ${capacity} Frames`
        + (bytes != null ? ` (${formatByteSize(bytes, lang)})` : '');
  }
  const overBudget = running && (
    (work != null && work > budgetMs) ||
    (p95 != null && p95 > budgetMs)
  );
  const slow = running && (
    (current > 0 && current < target * 0.9) ||
    (cf != null && cf > 0 && cf < target * 0.9) ||
    overBudget
  );
  const level = !running ? 'idle' : slow ? 'slow' : 'ok';
  const budget = formatNumber(budgetMs, 2, lang);
  const fpsText = formatNumber(current, 1, lang);
  return {
    lang,
    targetFps: target,
    budgetMs,
    fps: current,
    frameMs: work,
    p95Ms: p95,
    rewindSupported,
    rewindFrames: frames,
    rewindCapacity: capacity,
    rewindBytes: bytes,
    level,
    slow,
    overBudget,
    coreFps: cf,
    lastFrameMs: lf,
    fpsText,
    fpsTitle: en
      ? `Measured frames per second (target: ${formatNumber(target, 1, lang)})`
      : `Gemessene Bilder pro Sekunde (Ziel: ${formatNumber(target, 1, lang)})`,
    coreFpsText: running && cf != null ? formatNumber(cf, 1, lang) : '—',
    coreFpsTitle: en
      ? `Frames the core completed in the last 0.5 s (from the core frame counter; target: ${formatNumber(target, 1, lang)})`
      : `Frames, die der Kern in den letzten 0,5 s abgeschlossen hat `
        + `(aus dem Frame-Zähler des Kerns; Ziel: ${formatNumber(target, 1, lang)})`,
    lastFrameText: running && lf != null ? `${formatNumber(lf, 2, lang)} ms` : '—',
    lastFrameTitle: en
      ? `Duration of the last core frame (runFrame) in milliseconds (budget: ${budget} ms)`
      : `Dauer des letzten Kern-Frames (runFrame) in Millisekunden `
        + `(Budget: ${budget} ms)`,
    frameMsText: running && work != null ? `${formatNumber(work, 2, lang)} ms` : '—',
    frameMsTitle: en
      ? `Core time per frame, average over 0.5 s (budget at ${formatNumber(target, 1, lang)} Hz: ${budget} ms)`
      : `Rechenzeit des Kerns pro Frame, Mittel über 0,5 s `
        + `(Budget bei ${formatNumber(target, 1, lang)} Hz: ${budget} ms)`,
    p95Text: running && p95 != null ? `${formatNumber(p95, 2, lang)} ms` : '—',
    p95Title: en
      ? `95 % of frames took at most this long (budget at ${formatNumber(target, 1, lang)} Hz: ${budget} ms)`
      : `95 % der Frames waren höchstens so langsam `
        + `(Budget bei ${formatNumber(target, 1, lang)} Hz: ${budget} ms)`,
    rewindText,
    rewindTitle,
    budgetText: `${budget} ms`,
    budgetHint: overBudget
      ? (en ? `Over budget (${budget} ms)` : `Über Budget (${budget} ms)`)
      : '',
  };
}
