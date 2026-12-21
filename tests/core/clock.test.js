import test from 'node:test';
import assert from 'node:assert/strict';
import { Clock, Timer } from '../../core/Clock.js';

test('Timer fires at its period and carries the remainder', () => {
  let fired = 0;
  const timer = new Timer(10, () => fired++);
  assert.equal(timer.tick(4), 0);
  assert.equal(timer.tick(5), 0);
  assert.equal(fired, 0);
  assert.equal(timer.tick(1), 1);
  assert.equal(fired, 1);
  assert.equal(timer.tick(25), 2);
  assert.equal(fired, 3);
  assert.equal(timer.expirations, 3);
  assert.equal(timer.elapsed, 5);
});

test('Timer supports fractional periods', () => {
  let fired = 0;
  const timer = new Timer(1789773 / 44100, () => fired++);
  timer.tick(1789773);
  assert.ok(Math.abs(fired - 44100) <= 1, `one second of NTSC CPU cycles gives ~44.1 kHz samples (got ${fired})`);
});

test('disabled Timer does not fire and reset clears counters', () => {
  let fired = 0;
  const timer = new Timer(5, () => fired++);
  timer.enabled = false;
  timer.tick(100);
  assert.equal(fired, 0);
  timer.enabled = true;
  timer.tick(6);
  assert.equal(fired, 1);
  timer.reset();
  assert.equal(timer.elapsed, 0);
  assert.equal(timer.expirations, 0);
  assert.throws(() => new Timer(0), RangeError);
});

test('Clock drives multiple timers and reports seconds', () => {
  const clock = new Clock(1000);
  let fastFired = 0;
  let slowFired = 0;
  const fast = clock.addTimer(100, () => fastFired++);
  const slow = clock.addTimer(new Timer(250, () => slowFired++));
  assert.equal(clock.timers.has(fast), true);
  assert.equal(clock.timers.size, 2);
  clock.tick(1000);
  assert.equal(fastFired, 10);
  assert.equal(slowFired, 4);
  assert.equal(clock.cycles, 1000);
  assert.equal(clock.seconds, 1);
  clock.removeTimer(slow);
  clock.tick(500);
  assert.equal(fastFired, 15);
  assert.equal(slowFired, 4);
  clock.reset();
  assert.equal(clock.cycles, 0);
  assert.equal(fast.elapsed, 0);
});

test('Clock callbacks can add and remove timers safely', () => {
  const clock = new Clock(10);
  let innerFired = 0;
  const inner = new Timer(1, () => innerFired++);
  const outer = clock.addTimer(4, () => {
    if (!clock.timers.has(inner)) clock.addTimer(inner);
    else clock.removeTimer(inner);
  });
  assert.equal(clock.tick(2), 2);
  assert.ok(outer);
  assert.equal(clock.timers.has(inner), false, 'not added before the outer timer fires');
  clock.tick(2); // outer fires once -> adds inner
  assert.equal(clock.timers.has(inner), true, 'timer added during tick is registered');
  assert.equal(innerFired, 0, 'timer added during tick starts on the next tick');
  clock.tick(4); // outer fires once -> removes inner before it ticks
  assert.equal(clock.timers.has(inner), false, 'timer removed during tick is not ticked');
  assert.equal(innerFired, 0);
  clock.tick(4); // outer fires once -> adds inner again
  assert.equal(clock.timers.has(inner), true);
  clock.tick(1); // outer does not fire; inner ticks once
  assert.equal(innerFired, 1);
  assert.throws(() => clock.tick(-1), RangeError);
  assert.throws(() => new Clock(0), RangeError);
});
