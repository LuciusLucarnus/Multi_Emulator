// Pure helpers for the live performance overlay (round 18): German FPS /
// frame-time / rewind-memory texts and a cached, budgeted estimate of the
// rewind buffer's memory footprint. No DOM access, so node:test covers it.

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

/** German byte size: B, KB or MB with a decimal comma. */
export function formatByteSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${formatDeNumber(n / 1024, 1)} KB`;
  return `${formatDeNumber(n / (1024 * 1024), 2)} MB`;
}

/** German texts for the live performance overlay (FPS, frame time, rewind buffer). */
export function perfSummary({
  fps = 0,
  frameMs = null,
  targetFps = 60,
  running = false,
  rewindInfo = null,
  rewindBytes = null,
} = {}) {
  const target = Number.isFinite(Number(targetFps)) && Number(targetFps) > 0 ? Number(targetFps) : 60;
  const current = Number.isFinite(Number(fps)) && Number(fps) > 0 ? Number(fps) : 0;
  const work = Number.isFinite(Number(frameMs)) && Number(frameMs) >= 0 ? Number(frameMs) : null;
  const budgetMs = 1000 / target;
  const info = rewindInfo && typeof rewindInfo === 'object' && rewindInfo.enabled !== false ? rewindInfo : null;
  const capacity = info ? Math.max(0, Math.floor(Number(info.capacity) || Number(info.fixedFrames) || 0)) : 0;
  const frames = info ? Math.max(0, Math.floor(Number(info.frames) || 0)) : 0;
  const rewindSupported = !!info && (capacity > 0 || Number.isFinite(Number(info.fixedFrames)));
  const bytes = Number.isFinite(Number(rewindBytes)) && rewindBytes !== null ? Math.max(0, Number(rewindBytes)) : null;
  let rewindText = '—';
  let rewindTitle = 'Rewind ist für diesen Kern nicht verfügbar.';
  if (rewindSupported) {
    const size = bytes != null ? formatByteSize(bytes) : '—';
    rewindText = capacity > 0 ? `${size} · ${frames}/${capacity}` : size;
    rewindTitle = `Geschätzter Speicherbedarf des Rewind-Puffers: ${frames} von ${capacity} Frames`
      + (bytes != null ? ` (${formatByteSize(bytes)})` : '');
  }
  const slow = running && (
    (current > 0 && current < target * 0.9) ||
    (work != null && work > budgetMs)
  );
  const level = !running ? 'idle' : slow ? 'slow' : 'ok';
  return {
    targetFps: target,
    budgetMs,
    fps: current,
    frameMs: work,
    rewindSupported,
    rewindFrames: frames,
    rewindCapacity: capacity,
    rewindBytes: bytes,
    level,
    slow,
    fpsText: formatDeNumber(current, 1),
    fpsTitle: `Gemessene Bilder pro Sekunde (Ziel: ${formatDeNumber(target, 1)})`,
    frameMsText: running && work != null ? `${formatDeNumber(work, 2)} ms` : '—',
    frameMsTitle: `Rechenzeit des Kerns pro Frame, Mittel über 0,5 s `
      + `(Budget bei ${formatDeNumber(target, 1)} Hz: ${formatDeNumber(budgetMs, 2)} ms)`,
    rewindText,
    rewindTitle,
  };
}
