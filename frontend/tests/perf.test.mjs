import test from 'node:test';
import assert from 'node:assert/strict';

import { estimateRewindBytes, formatByteSize, measureObjectBytes, percentile, perfSummary } from '../src/perf.js';

test('formatByteSize and perfSummary format live values in German', () => {
  assert.equal(formatByteSize(0), '0 B');
  assert.equal(formatByteSize(512), '512 B');
  assert.equal(formatByteSize(1536), '1,5 KB');
  assert.equal(formatByteSize(22.27 * 1024 * 1024), '22,27 MB');
  assert.equal(formatByteSize('x'), '0 B');

  const run = perfSummary({
    fps: 60.1,
    frameMs: 0.42,
    targetFps: 60.0988,
    running: true,
    rewindInfo: { enabled: true, capacity: 300, frames: 138 },
    rewindBytes: 9.5 * 1024 * 1024,
  });
  assert.equal(run.level, 'ok');
  assert.equal(run.fpsText, '60,1');
  assert.equal(run.frameMsText, '0,42 ms');
  assert.equal(run.rewindText, '9,50 MB · 138/300');
  assert.match(run.fpsTitle, /Ziel: 60,1/);
  assert.match(run.frameMsTitle, /Budget bei 60,1 Hz: 16,64 ms/);
  assert.match(run.rewindTitle, /138 von 300 Frames/);

  const slow = perfSummary({ fps: 42, frameMs: 22, targetFps: 60, running: true });
  assert.equal(slow.level, 'slow');
  assert.equal(slow.rewindText, '—');
  assert.match(slow.rewindTitle, /nicht verfügbar/);
  assert.equal(perfSummary({ fps: 60, frameMs: 20, targetFps: 60, running: true }).level, 'slow');

  const paused = perfSummary({
    fps: 0,
    frameMs: 0.4,
    targetFps: 60,
    running: false,
    rewindInfo: { enabled: true, capacity: 300, frames: 5 },
    rewindBytes: 4096,
  });
  assert.equal(paused.level, 'idle');
  assert.equal(paused.fpsText, '0,0');
  assert.equal(paused.frameMsText, '—');
  assert.equal(paused.rewindText, '4,0 KB · 5/300');
  assert.equal(perfSummary().fpsText, '0,0');
  assert.equal(perfSummary().p95Text, '—');
  assert.equal(perfSummary().overBudget, false);
  assert.equal(perfSummary().budgetHint, '');
});

test('round 19: percentile matches the bench nearest-rank P95 and ignores invalid samples', () => {
  assert.equal(percentile([]), 0);
  assert.equal(percentile(null), 0);
  assert.equal(percentile([5]), 5);
  const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(percentile(hundred, 0.95), 95);
  assert.equal(percentile(hundred, 0.5), 50);
  assert.equal(percentile([30, 10, 20], 1), 30);
  assert.equal(percentile([30, 10, 20], 0), 10);
  // 20 samples: ceil(0.95 * 20) = 19th sample, same as scripts/bench.js.
  assert.equal(percentile(Array.from({ length: 20 }, (_, i) => i + 1), 0.95), 19);
  assert.equal(percentile([Number.NaN, 4, 'x', Infinity, 8, 6], 0.95), 8);
  assert.ok(hundred.every((v) => v > 0), 'input array is not mutated');
});

test('round 19: perfSummary adds P95 frame time and the over-budget hint in both languages', () => {
  const ok = perfSummary({
    fps: 60,
    frameMs: 8,
    p95Ms: 12,
    targetFps: 60,
    running: true,
    rewindInfo: { enabled: true, capacity: 300, frames: 100 },
    rewindBytes: 9.5 * 1024 * 1024,
  });
  assert.equal(ok.level, 'ok');
  assert.equal(ok.overBudget, false);
  assert.equal(ok.frameMsText, '8,00 ms');
  assert.equal(ok.p95Text, '12,00 ms');
  assert.equal(ok.p95Ms, 12);
  assert.match(ok.p95Title, /95 % der Frames/);
  assert.match(ok.p95Title, /Budget bei 60,0 Hz: 16,67 ms/);
  assert.equal(ok.budgetText, '16,67 ms');
  assert.equal(ok.budgetHint, '');

  // Average looks fine, but the P95 shows stutters over the 16.67 ms budget.
  const stutter = perfSummary({ fps: 60, frameMs: 9, p95Ms: 21.5, targetFps: 60, running: true });
  assert.equal(stutter.overBudget, true);
  assert.equal(stutter.level, 'slow');
  assert.equal(stutter.slow, true);
  assert.equal(stutter.p95Text, '21,50 ms');
  assert.equal(stutter.budgetHint, 'Über Budget (16,67 ms)');

  // Average frame time alone over budget also triggers the hint (no P95 values yet).
  const avgOver = perfSummary({ fps: 60, frameMs: 20, p95Ms: null, targetFps: 60, running: true });
  assert.equal(avgOver.overBudget, true);
  assert.equal(avgOver.level, 'slow');
  assert.equal(avgOver.p95Text, '—');
  assert.equal(avgOver.budgetHint, 'Über Budget (16,67 ms)');

  // English texts use decimal points and English wording.
  const en = perfSummary({
    fps: 60,
    frameMs: 9,
    p95Ms: 21.5,
    targetFps: 60,
    running: true,
    rewindInfo: { enabled: true, capacity: 300, frames: 138 },
    rewindBytes: 9.5 * 1024 * 1024,
    lang: 'en',
  });
  assert.equal(en.level, 'slow');
  assert.equal(en.fpsText, '60.0');
  assert.equal(en.frameMsText, '9.00 ms');
  assert.equal(en.p95Text, '21.50 ms');
  assert.equal(en.budgetHint, 'Over budget (16.67 ms)');
  assert.equal(en.rewindText, '9.50 MB · 138/300');
  assert.match(en.frameMsTitle, /average over 0.5 s/);
  assert.match(en.p95Title, /95 % of frames/);
  assert.match(en.rewindTitle, /138 of 300 frames/);
  assert.equal(formatByteSize(1536, 'en'), '1.5 KB');
  assert.equal(formatByteSize(1536, 'de'), '1,5 KB');

  // Paused: no P95, no budget hint even with high stored samples.
  const paused = perfSummary({ fps: 0, frameMs: 25, p95Ms: 30, targetFps: 60, running: false });
  assert.equal(paused.level, 'idle');
  assert.equal(paused.overBudget, false);
  assert.equal(paused.p95Text, '—');
  assert.equal(paused.budgetHint, '');
  assert.equal(perfSummary({ fps: 60, p95Ms: 20, targetFps: 60, running: true }).level, 'slow');
  assert.equal(perfSummary({ fps: 60, frameMs: 8, p95Ms: 0, targetFps: 60, running: true }).level, 'ok');
});

test('measureObjectBytes counts strings, arrays and typed buffers once', () => {
  const shared = new Uint8Array(1024);
  const a = { x: 1, s: 'abc', arr: [1, 2, 3], buf: shared };
  const b = { a, buf: shared };
  const measured = measureObjectBytes(b);
  assert.ok(measured.bytes >= 1024);
  assert.equal(measured.buffers.length, 1);
  assert.equal(measured.buffers[0], shared.buffer);
  assert.equal(measureObjectBytes(null).bytes, 4);
  assert.equal(estimateRewindBytes(null), 0);
  assert.equal(estimateRewindBytes([]), 0);
});

test('estimateRewindBytes caches entries, dedupes shared buffers and respects the budget', () => {
  const shared = new Uint8Array(2048);
  const entries = [{ n: 1, buf: shared }, { n: 2, buf: shared }, { n: 3, text: 'x'.repeat(100) }];
  const cache = new WeakMap();
  const total = estimateRewindBytes(entries, cache);
  assert.ok(total > 2048);
  assert.ok(cache.has(entries[0]));
  const one = estimateRewindBytes([entries[0]], new WeakMap());
  assert.ok(one >= 2048);
  // Second call uses the cached sizes; a shared buffer is counted once.
  assert.equal(estimateRewindBytes(entries, cache), total);
  assert.ok(total < one * 3, 'shared 2 KiB buffer is counted once');

  entries.push({ n: 4, text: 'y' });
  const grown = estimateRewindBytes(entries, cache);
  assert.ok(grown > total);

  // A tight budget stops after the first new measurement when the clock jumps.
  let ticks = 0;
  const budgeted = estimateRewindBytes([{ n: 5 }], new WeakMap(), {
    budgetMs: 1,
    now: () => (ticks++ === 0 ? 0 : 5),
  });
  assert.equal(budgeted, 0);
  const unlimited = estimateRewindBytes([{ n: 5 }, { n: 6 }], new WeakMap(), { budgetMs: 0 });
  assert.ok(unlimited > 0);
});

test('round 49: perfSummary shows core FPS and last frame duration in both languages', () => {
  const de = perfSummary({
    fps: 60, frameMs: 4, p95Ms: 6, coreFps: 59.94, lastFrameMs: 2.345, targetFps: 60, running: true, lang: 'de',
  });
  assert.equal(de.coreFps, 59.94);
  assert.equal(de.coreFpsText, '59,9');
  assert.equal(de.lastFrameMs, 2.345);
  assert.equal(de.lastFrameText, '2,35 ms');
  assert.match(de.coreFpsTitle, /Frame-Zähler des Kerns/);
  assert.match(de.lastFrameTitle, /runFrame/);
  assert.equal(de.level, 'ok');
  const en = perfSummary({
    fps: 60, frameMs: 4, p95Ms: 6, coreFps: 30, lastFrameMs: 16.7, targetFps: 60, running: true, lang: 'en',
  });
  assert.equal(en.coreFpsText, '30.0');
  assert.equal(en.lastFrameText, '16.70 ms');
  assert.equal(en.level, 'slow', 'core FPS below 90 % of the target marks the overlay slow');
  const missing = perfSummary({ fps: 60, frameMs: 4, running: true });
  assert.equal(missing.coreFps, null);
  assert.equal(missing.coreFpsText, '—');
  assert.equal(missing.lastFrameText, '—');
  const idle = perfSummary({ fps: 0, coreFps: 59, lastFrameMs: 3, targetFps: 60, running: false });
  assert.equal(idle.coreFpsText, '—');
  assert.equal(idle.lastFrameText, '—');
  assert.equal(idle.coreFps, 59);
});
