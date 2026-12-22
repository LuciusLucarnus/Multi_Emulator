import test from 'node:test';
import assert from 'node:assert/strict';

import { estimateRewindBytes, formatByteSize, measureObjectBytes, perfSummary } from '../src/perf.js';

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
