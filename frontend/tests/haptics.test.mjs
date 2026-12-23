import test from 'node:test';
import assert from 'node:assert/strict';

import {
  RumbleController,
  RUMBLE_TIMING,
  isMobileVibrator,
  supportsGamepadRumble,
} from '../src/haptics.js';
import { InputManager } from '../src/input.js';

function fakePad({ reset = true } = {}) {
  const calls = [];
  const actuator = {
    playEffect(type, params) {
      calls.push({ type, params });
      return Promise.resolve('complete');
    },
  };
  if (reset) actuator.reset = () => { calls.push({ reset: true }); return Promise.resolve(); };
  return { pad: { id: 'Rumble Pad', connected: true, vibrationActuator: actuator }, calls };
}

test('gamepad and phone rumble capabilities are detected', () => {
  const { pad } = fakePad();
  assert.equal(supportsGamepadRumble(pad), true);
  assert.equal(supportsGamepadRumble({ id: 'plain' }), false);
  assert.equal(supportsGamepadRumble(null), false);

  assert.equal(isMobileVibrator({ vibrate() {}, maxTouchPoints: 5, userAgent: 'Desktop' }), true);
  assert.equal(isMobileVibrator({ vibrate() {}, maxTouchPoints: 0, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile' }), true);
  assert.equal(isMobileVibrator({ vibrate() {}, maxTouchPoints: 0, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130' }), false);
  assert.equal(isMobileVibrator({ maxTouchPoints: 5 }), false);
  assert.equal(isMobileVibrator(null), false);
});

test('RumbleController fires only on real core rumble transitions, not every frame', () => {
  const { pad, calls } = fakePad();
  const rumble = new RumbleController({ enabled: true, getPads: () => [pad], getNavigator: () => null });
  rumble.reset({ events: 0, active: false });

  // Long stretch without a motor change: no actuator calls at all.
  for (let i = 0; i < 60; i++) {
    const result = rumble.update({ events: 0, active: false });
    assert.equal(result.fired, false);
  }
  assert.equal(calls.length, 0);
  assert.equal(rumble.calls, 0);

  // Motor turns ON: one dual-rumble effect with the configured strength.
  const on = rumble.update({ events: 1, active: true });
  assert.deepEqual(on, { changed: true, fired: true, active: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, 'dual-rumble');
  assert.equal(calls[0].params.duration, RUMBLE_TIMING.durationMs);
  assert.equal(calls[0].params.strongMagnitude, RUMBLE_TIMING.strongMagnitude);
  assert.equal(calls[0].params.weakMagnitude, RUMBLE_TIMING.weakMagnitude);
  assert.equal(rumble.active, true);
  assert.equal(rumble.lastOutput, 'pad');

  // Motor stays ON for many frames: the event counter does not change, so no
  // further vibration calls are made (not one per frame).
  for (let i = 0; i < 60; i++) {
    const steady = rumble.update({ events: 1, active: true });
    assert.equal(steady.changed, false);
    assert.equal(steady.fired, false);
  }
  assert.equal(calls.length, 1);
  assert.equal(rumble.fires, 1);

  // Motor turns OFF: stop the actuator.
  const off = rumble.update({ events: 2, active: false });
  assert.equal(off.fired, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].reset, true);
  assert.equal(rumble.active, false);
  assert.equal(rumble.fires, 2);

  // A short ON/OFF pulse between two polls (events jump by two, ends OFF)
  // still produces a short pulse instead of being lost.
  const pulse = rumble.update({ events: 4, active: false });
  assert.equal(pulse.fired, true);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].type, 'dual-rumble');
  assert.equal(calls[2].params.duration, RUMBLE_TIMING.pulseMs);
  assert.equal(rumble.active, false);
});

test('RumbleController stops on disable, pause sync and resets the baseline', () => {
  const { pad, calls } = fakePad({ reset: false });
  const rumble = new RumbleController({ enabled: true, getPads: () => [pad], getNavigator: () => null });
  rumble.reset({ events: 0, active: false });
  rumble.update({ events: 1, active: true });
  assert.equal(rumble.active, true);
  assert.equal(calls.length, 1);

  // Disabling stops the motor at once; later transitions stay silent.
  rumble.setEnabled(false);
  assert.equal(rumble.active, false);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], {
    type: 'dual-rumble',
    params: { duration: 0, strongMagnitude: 0, weakMagnitude: 0, startDelay: 0 },
  });
  assert.equal(rumble.update({ events: 2, active: false }).fired, false);
  assert.equal(rumble.update({ events: 3, active: true }).fired, false);
  assert.equal(calls.length, 2);
  rumble.setEnabled(true);
  // Re-enabling does not replay the current state; only the next real change fires.
  assert.equal(rumble.update({ events: 3, active: true }).fired, false);
  assert.equal(calls.length, 2);
  assert.equal(rumble.update({ events: 4, active: false }).fired, true);
  assert.equal(calls.length, 3);

  // sync() adopts the core state while paused without any feedback.
  const before = calls.length;
  rumble.sync({ events: 9, active: true });
  assert.equal(calls.length, before);
  assert.equal(rumble.update({ events: 9, active: true }).fired, false);
  assert.equal(rumble.update({ events: 10, active: false }).fired, true);

  // reset() stops an active vibration and sets a fresh baseline.
  rumble.update({ events: 11, active: true });
  assert.equal(rumble.active, true);
  const activeCalls = calls.length;
  rumble.reset({ events: 0, active: false });
  assert.equal(rumble.active, false);
  assert.equal(calls.length, activeCalls + 1);
  assert.equal(rumble.update({ events: 0, active: false }).fired, false);
});

test('RumbleController sends a short phone vibration instead of gamepad effects', () => {
  const pulses = [];
  const nav = { maxTouchPoints: 5, userAgent: 'Mobile', vibrate: (ms) => { pulses.push(ms); return true; } };
  const rumble = new RumbleController({ enabled: true, getPads: () => [], getNavigator: () => nav });
  rumble.reset({ events: 0, active: false });
  rumble.update({ events: 1, active: true });
  rumble.update({ events: 1, active: true });
  rumble.update({ events: 2, active: false });
  assert.deepEqual(pulses, [RUMBLE_TIMING.pulseMs, 0]);
  assert.equal(rumble.lastOutput, 'mobile');
  assert.equal(rumble.calls, 2);

  // Desktop navigator.vibrate exists but is not used without touch/mobile UA.
  const desktopPulses = [];
  const desktopNav = { maxTouchPoints: 0, userAgent: 'Desktop Chrome', vibrate: (ms) => { desktopPulses.push(ms); } };
  const desktop = new RumbleController({ enabled: true, getPads: () => [], getNavigator: () => desktopNav });
  desktop.reset({ events: 0, active: false });
  desktop.update({ events: 1, active: true });
  assert.deepEqual(desktopPulses, []);
  assert.equal(desktop.calls, 0);
  assert.equal(desktop.lastOutput, 'none');

  // Controller and phone together report both outputs.
  const { pad, calls } = fakePad();
  const both = new RumbleController({ enabled: true, getPads: () => [pad], getNavigator: () => nav });
  both.reset({ events: 0, active: false });
  both.update({ events: 1, active: true });
  assert.equal(both.lastOutput, 'pad+mobile');
  assert.equal(calls.length, 1);
  assert.equal(both.calls, 2);
});

test('first update without a baseline and rejected actuators stay silent and safe', () => {
  const calls = [];
  const brokenPad = {
    vibrationActuator: {
      playEffect() {
        calls.push('play');
        throw new Error('blocked by user gesture rule');
      },
    },
  };
  const rumble = new RumbleController({ enabled: true, getPads: () => [brokenPad], getNavigator: () => null });
  // No reset(): the first snapshot is only a baseline.
  assert.equal(rumble.update({ events: 4, active: true }).fired, false);
  assert.equal(calls.length, 0);
  // A throwing actuator is swallowed; later pads still work.
  const { pad, calls: goodCalls } = fakePad();
  const multi = new RumbleController({ enabled: true, getPads: () => [brokenPad, pad], getNavigator: () => null });
  multi.reset({ events: 0, active: false });
  assert.doesNotThrow(() => multi.update({ events: 1, active: true }));
  assert.equal(calls.length, 1);
  assert.equal(goodCalls.length, 1);
});

test('InputManager.rawGamepads exposes the browser pads with their vibration actuator', () => {
  const { pad } = fakePad();
  const pads = [pad, null, { connected: false, index: 1, id: 'Gone' }];
  const manager = new InputManager({ target: { addEventListener() {}, removeEventListener() {} }, getGamepads: () => pads });
  const raw = manager.rawGamepads();
  assert.equal(raw.length, 1);
  assert.equal(raw[0], pad);
  assert.equal(typeof raw[0].vibrationActuator.playEffect, 'function');
  // Plain snapshots stay serialisable and do not leak the actuator.
  assert.equal('vibrationActuator' in manager.listGamepads()[0], false);
  const throwing = new InputManager({
    target: { addEventListener() {}, removeEventListener() {} },
    getGamepads: () => { throw new Error('security error'); },
  });
  assert.deepEqual(throwing.rawGamepads(), []);
  manager.destroy();
  throwing.destroy();
});
