import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BUTTONS,
  BUTTON_IDS,
  INPUT_BITS,
  DEFAULT_KEYMAP,
  DEFAULT_GAMEPAD_MAP,
  sanitizeKeyMap,
  sanitizePadMap,
  sanitizePadDeadzone,
  remapKey,
  remapPad,
  keyMaskFromCodes,
  padMaskFromSnapshot,
  keyLabel,
  padButtonLabel,
  InputManager,
} from '../src/input.js';

function fakeTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      listeners.set(type, (listeners.get(type) || []).filter((f) => f !== fn));
    },
    dispatch(type, event) {
      for (const fn of [...(listeners.get(type) || [])]) fn(event);
    },
    count(type) {
      return (listeners.get(type) || []).length;
    },
  };
}

function keyEvent(code, target = { tagName: 'BODY' }) {
  return {
    code,
    target,
    prevented: false,
    stopped: false,
    preventDefault() {
      this.prevented = true;
    },
    stopPropagation() {
      this.stopped = true;
    },
    stopImmediatePropagation() {
      this.stopped = true;
    },
  };
}

function padSnapshot(overrides = {}) {
  const buttons = new Array(16).fill(0);
  for (const [index, value] of Object.entries(overrides.buttons || {})) buttons[Number(index)] = value;
  return { buttons, axes: overrides.axes || [0, 0] };
}

// ------------------------------------------------------------------ constants

test('buttons and bit positions match the documented input mask', () => {
  assert.equal(BUTTONS.length, 12);
  assert.deepEqual(BUTTON_IDS, ['up', 'down', 'left', 'right', 'a', 'b', 'x', 'y', 'l', 'r', 'start', 'select']);
  const bits = BUTTONS.map((b) => b.bit);
  assert.deepEqual(bits, [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048]);
  assert.deepEqual(
    { ...INPUT_BITS },
    { UP: 1, DOWN: 2, LEFT: 4, RIGHT: 8, A: 16, B: 32, X: 64, Y: 128, L: 256, R: 512, START: 1024, SELECT: 2048 },
  );
  assert.equal(new Set(bits).size, 12);
});

test('default key and gamepad maps cover every button uniquely', () => {
  for (const id of BUTTON_IDS) {
    assert.equal(typeof DEFAULT_KEYMAP[id], 'string');
    assert.ok(DEFAULT_KEYMAP[id].length > 0);
    assert.ok(Number.isInteger(DEFAULT_GAMEPAD_MAP[id]));
  }
  assert.equal(new Set(Object.values(DEFAULT_KEYMAP)).size, BUTTON_IDS.length);
  assert.equal(new Set(Object.values(DEFAULT_GAMEPAD_MAP)).size, BUTTON_IDS.length);
  assert.equal(DEFAULT_KEYMAP.up, 'ArrowUp');
  assert.equal(DEFAULT_KEYMAP.a, 'KeyX');
  assert.equal(DEFAULT_KEYMAP.b, 'KeyZ');
  assert.equal(DEFAULT_GAMEPAD_MAP.a, 0);
  assert.equal(DEFAULT_GAMEPAD_MAP.start, 9);
  assert.equal(DEFAULT_GAMEPAD_MAP.select, 8);
});

// ------------------------------------------------------------------ pure mapping helpers

test('keyMaskFromCodes handles sets, arrays and ignores unknown/unbound keys', () => {
  assert.equal(keyMaskFromCodes(new Set(), DEFAULT_KEYMAP), 0);
  assert.equal(keyMaskFromCodes(new Set(['ArrowUp', 'KeyX']), DEFAULT_KEYMAP), INPUT_BITS.UP | INPUT_BITS.A);
  assert.equal(keyMaskFromCodes(['ArrowLeft', 'Enter'], DEFAULT_KEYMAP), INPUT_BITS.LEFT | INPUT_BITS.START);
  assert.equal(keyMaskFromCodes(['KeyQ', 'KeyW', 'ShiftRight', 'ArrowDown'], DEFAULT_KEYMAP),
    INPUT_BITS.L | INPUT_BITS.R | INPUT_BITS.SELECT | INPUT_BITS.DOWN);
  assert.equal(keyMaskFromCodes(new Set(['NotAKey', 'Tab']), DEFAULT_KEYMAP), 0);
  assert.equal(keyMaskFromCodes(new Set(['KeyX']), { ...DEFAULT_KEYMAP, a: null }), 0);
  assert.equal(keyMaskFromCodes(null, DEFAULT_KEYMAP), 0);
});

test('sanitizeKeyMap and sanitizePadMap merge defaults and drop invalid values', () => {
  const keys = sanitizeKeyMap({ a: 'KeyK', b: null, up: 42, down: '', left: 'x'.repeat(50) });
  assert.equal(keys.a, 'KeyK');
  assert.equal(keys.b, null); // explicit unbind survives
  assert.equal(keys.up, 'ArrowUp'); // invalid → fallback
  assert.equal(keys.down, 'ArrowDown');
  assert.equal(keys.left, 'ArrowLeft');
  assert.equal(keys.right, 'ArrowRight');
  assert.deepEqual(sanitizeKeyMap(null), { ...DEFAULT_KEYMAP });
  assert.deepEqual(sanitizeKeyMap(undefined, { ...DEFAULT_KEYMAP, a: 'KeyM' }).a, 'KeyM');

  const pads = sanitizePadMap({ a: 7, b: null, x: -1, y: 99, l: 1.5, r: '3' });
  assert.equal(pads.a, 7);
  assert.equal(pads.b, null);
  assert.equal(pads.x, 2); // fallback for X button
  assert.equal(pads.y, 3);
  assert.equal(pads.l, 4);
  assert.equal(pads.r, 5);
  assert.deepEqual(sanitizePadMap({}), { ...DEFAULT_GAMEPAD_MAP });
});

test('remapKey swaps bindings on conflict and unbinds with null', () => {
  const original = { ...DEFAULT_KEYMAP };
  const swapped = remapKey(DEFAULT_KEYMAP, 'a', 'KeyZ'); // B already uses KeyZ
  assert.equal(swapped.a, 'KeyZ');
  assert.equal(swapped.b, 'KeyX');
  assert.equal(DEFAULT_KEYMAP.a, 'KeyX'); // input map untouched
  assert.equal(DEFAULT_KEYMAP.b, 'KeyZ');
  assert.equal(swapped.up, original.up);

  const fresh = remapKey(DEFAULT_KEYMAP, 'a', 'KeyP');
  assert.equal(fresh.a, 'KeyP');
  assert.equal(fresh.b, 'KeyZ'); // no conflict, nothing else changes

  const withUnbound = { ...DEFAULT_KEYMAP, b: null };
  const moved = remapKey(withUnbound, 'b', 'KeyX');
  assert.equal(moved.b, 'KeyX');
  assert.equal(moved.a, null);

  const unbound = remapKey(DEFAULT_KEYMAP, 'start', null);
  assert.equal(unbound.start, null);
  assert.equal(unbound.select, 'ShiftRight');

  assert.deepEqual(remapKey(DEFAULT_KEYMAP, 'nope', 'KeyK'), { ...DEFAULT_KEYMAP });
});

test('remapPad swaps, unbinds and ignores unknown buttons', () => {
  const swapped = remapPad(DEFAULT_GAMEPAD_MAP, 'a', 9); // Start uses 9
  assert.equal(swapped.a, 9);
  assert.equal(swapped.start, 0);
  assert.equal(DEFAULT_GAMEPAD_MAP.a, 0);
  const unbound = remapPad(DEFAULT_GAMEPAD_MAP, 'r', null);
  assert.equal(unbound.r, null);
  assert.deepEqual(remapPad(DEFAULT_GAMEPAD_MAP, 'zzz', 4), { ...DEFAULT_GAMEPAD_MAP });
});

test('padMaskFromSnapshot reads buttons, triggers and analog stick direction', () => {
  assert.equal(padMaskFromSnapshot(null, DEFAULT_GAMEPAD_MAP), 0);
  assert.equal(padMaskFromSnapshot(padSnapshot(), DEFAULT_GAMEPAD_MAP), 0);
  assert.equal(padMaskFromSnapshot(padSnapshot({ buttons: { 0: 1 } }), DEFAULT_GAMEPAD_MAP), INPUT_BITS.A);
  assert.equal(padMaskFromSnapshot(padSnapshot({ buttons: { 0: 0.4 } }), DEFAULT_GAMEPAD_MAP), 0); // below threshold
  assert.equal(padMaskFromSnapshot(padSnapshot({ buttons: { 1: 1, 9: 1 } }), DEFAULT_GAMEPAD_MAP), INPUT_BITS.B | INPUT_BITS.START);
  assert.equal(padMaskFromSnapshot(padSnapshot({ buttons: { 12: 1, 15: 1 } }), DEFAULT_GAMEPAD_MAP), INPUT_BITS.UP | INPUT_BITS.RIGHT);
  assert.equal(padMaskFromSnapshot(padSnapshot({ axes: [-0.8, 0] }), DEFAULT_GAMEPAD_MAP), INPUT_BITS.LEFT);
  assert.equal(padMaskFromSnapshot(padSnapshot({ axes: [0.8, 0] }), DEFAULT_GAMEPAD_MAP), INPUT_BITS.RIGHT);
  assert.equal(padMaskFromSnapshot(padSnapshot({ axes: [0, -0.8] }), DEFAULT_GAMEPAD_MAP), INPUT_BITS.UP);
  assert.equal(padMaskFromSnapshot(padSnapshot({ axes: [0, 0.8] }), DEFAULT_GAMEPAD_MAP), INPUT_BITS.DOWN);
  assert.equal(padMaskFromSnapshot(padSnapshot({ axes: [0.3, -0.3] }), DEFAULT_GAMEPAD_MAP), 0); // inside deadzone
  assert.equal(padMaskFromSnapshot(padSnapshot({ buttons: { 2: 1 }, axes: [-1, 1] }), DEFAULT_GAMEPAD_MAP),
    INPUT_BITS.X | INPUT_BITS.LEFT | INPUT_BITS.DOWN);
  // Custom deadzone and custom map
  assert.equal(padMaskFromSnapshot(padSnapshot({ axes: [0.2, 0] }), DEFAULT_GAMEPAD_MAP, { deadzone: 0.1 }), INPUT_BITS.RIGHT);
  const custom = { ...DEFAULT_GAMEPAD_MAP, a: 5, r: null };
  assert.equal(padMaskFromSnapshot(padSnapshot({ buttons: { 5: 1 } }), custom), INPUT_BITS.A);
});

test('InputManager ORs the on-screen touch mask with keyboard and gamepad input', async () => {
  const target = fakeTarget();
  const manager = new InputManager({ target, getGamepads: () => [] });
  assert.equal(manager.getMask(), 0);
  manager.setTouchMask(INPUT_BITS.A | INPUT_BITS.LEFT);
  assert.equal(manager.getMask(), INPUT_BITS.A | INPUT_BITS.LEFT);
  target.dispatch('keydown', keyEvent('KeyX'));
  assert.equal(manager.getMask(), INPUT_BITS.A | INPUT_BITS.LEFT);
  target.dispatch('keydown', keyEvent('ArrowUp'));
  assert.equal(manager.getMask(), INPUT_BITS.A | INPUT_BITS.LEFT | INPUT_BITS.UP);
  manager.setTouchMask(INPUT_BITS.B);
  assert.equal(manager.getMask(), INPUT_BITS.A | INPUT_BITS.B | INPUT_BITS.UP, 'A stays from the keyboard, B comes from touch');
  manager.releaseAll();
  assert.equal(manager.getMask() & INPUT_BITS.B, 0, 'releaseAll clears touch bits');
  // Touch input is suppressed while a remap capture is active.
  manager.setTouchMask(INPUT_BITS.START);
  const pending = manager.captureKey('a');
  assert.equal(manager.getMask(), 0);
  manager.cancelCapture();
  assert.equal(await pending, null);
  manager.destroy();
});

test('keyLabel and padButtonLabel produce readable names', () => {
  assert.equal(keyLabel('KeyX'), 'X');
  assert.equal(keyLabel('KeyA'), 'A');
  assert.equal(keyLabel('Digit7'), '7');
  assert.equal(keyLabel('Numpad3'), 'Num 3');
  assert.equal(keyLabel('ArrowUp'), '↑');
  assert.equal(keyLabel('ArrowDown'), '↓');
  assert.equal(keyLabel('ArrowLeft'), '←');
  assert.equal(keyLabel('ArrowRight'), '→');
  assert.equal(keyLabel('ShiftRight'), 'R Shift');
  assert.equal(keyLabel('Enter'), 'Enter');
  assert.equal(keyLabel('Backquote'), '`');
  assert.equal(keyLabel('F10'), 'F10');
  assert.equal(keyLabel('IntlRo'), 'IntlRo');
  assert.equal(keyLabel(null), '—');

  assert.equal(padButtonLabel(0), 'A');
  assert.equal(padButtonLabel(1), 'B');
  assert.equal(padButtonLabel(4), 'LB');
  assert.equal(padButtonLabel(8), 'Back');
  assert.equal(padButtonLabel(9), 'Start');
  assert.equal(padButtonLabel(12), 'D-↑');
  assert.equal(padButtonLabel(15), 'D-→');
  assert.equal(padButtonLabel(19), 'Btn 19');
  assert.equal(padButtonLabel(null), '—');
});

// ------------------------------------------------------------------ InputManager

test('InputManager tracks keyboard state and ignores typing targets', () => {
  const target = fakeTarget();
  const manager = new InputManager({ target, getGamepads: () => [] });
  assert.equal(manager.getMask(), 0);

  target.dispatch('keydown', keyEvent('ArrowRight'));
  assert.equal(manager.getMask(), INPUT_BITS.RIGHT);
  target.dispatch('keydown', keyEvent('KeyX'));
  assert.equal(manager.getMask(), INPUT_BITS.RIGHT | INPUT_BITS.A);
  target.dispatch('keyup', keyEvent('KeyX'));
  assert.equal(manager.getMask(), INPUT_BITS.RIGHT);

  // Keys typed into inputs/selects/textareas are ignored.
  target.dispatch('keydown', keyEvent('ArrowLeft', { tagName: 'INPUT' }));
  target.dispatch('keydown', keyEvent('KeyZ', { tagName: 'TEXTAREA' }));
  target.dispatch('keydown', keyEvent('KeyZ', { tagName: 'SELECT' }));
  target.dispatch('keydown', keyEvent('KeyZ', { tagName: 'DIV', isContentEditable: true }));
  assert.equal(manager.getMask(), INPUT_BITS.RIGHT);

  // Mapped arrow keys prevent page scrolling.
  const arrow = keyEvent('ArrowUp');
  target.dispatch('keydown', arrow);
  assert.equal(arrow.prevented, true);
  assert.equal(manager.getMask(), INPUT_BITS.RIGHT | INPUT_BITS.UP);
  const unmapped = keyEvent('Tab');
  target.dispatch('keydown', unmapped);
  assert.equal(unmapped.prevented, false);

  // Blur releases everything.
  target.dispatch('blur', {});
  assert.equal(manager.getMask(), 0);

  manager.destroy();
  assert.equal(target.count('keydown'), 0);
  assert.equal(target.count('keyup'), 0);
});

test('InputManager polls the first connected gamepad', () => {
  const pads = [
    null,
    { connected: false, index: 1, id: 'Disconnected', buttons: [], axes: [] },
    {
      connected: true,
      index: 2,
      id: 'Test Pad',
      buttons: Array.from({ length: 16 }, (_, i) => (i === 0 ? { value: 1, pressed: true } : { value: 0, pressed: false })),
      axes: [0.9, 0],
    },
  ];
  const target = fakeTarget();
  const manager = new InputManager({ target, getGamepads: () => pads });
  const mask = manager.getMask();
  assert.equal(mask & INPUT_BITS.A, INPUT_BITS.A);
  assert.equal(mask & INPUT_BITS.RIGHT, INPUT_BITS.RIGHT);
  assert.equal(manager.pollGamepads().id, 'Test Pad');
  assert.equal(manager.pollGamepads().buttons[0], 1);

  pads.pop();
  assert.equal(manager.getMask(), 0);
  assert.equal(manager.pollGamepads(), null);
  manager.destroy();

  const throwing = new InputManager({ target: fakeTarget(), getGamepads: () => { throw new Error('blocked'); } });
  assert.equal(throwing.getMask(), 0);
  throwing.destroy();

  // No target and no gamepads: safe in non-browser environments.
  const headless = new InputManager({ target: null, getGamepads: () => [] });
  assert.equal(headless.getMask(), 0);
});

test('InputManager captureKey remaps, swaps, unbinds and cancels', async () => {
  const target = fakeTarget();
  let changes = 0;
  const manager = new InputManager({ target, getGamepads: () => [], onChange: () => { changes += 1; } });

  const pending = manager.captureKey('a');
  assert.equal(manager.capturing, true);
  assert.deepEqual(manager.captureInfo, { type: 'key', buttonId: 'a' });
  assert.equal(manager.getMask(), 0); // input is suppressed while capturing
  const ev = keyEvent('KeyK');
  target.dispatch('keydown', ev);
  assert.equal(ev.prevented, true);
  assert.equal(ev.stopped, true);
  assert.equal(await pending, 'KeyK');
  assert.equal(manager.capturing, false);
  assert.equal(manager.keyMap.a, 'KeyK');
  assert.equal(manager.keyMap.up, 'ArrowUp');
  assert.equal(changes, 1);

  // Conflict swaps: b uses KeyZ; bind b to KeyK (used by a) → b=KeyK, a=KeyZ.
  const swap = manager.captureKey('b');
  target.dispatch('keydown', keyEvent('KeyK'));
  assert.equal(await swap, 'KeyK');
  assert.equal(manager.keyMap.b, 'KeyK');
  assert.equal(manager.keyMap.a, 'KeyZ');
  assert.equal(changes, 2);

  // Escape cancels and leaves the map untouched.
  const snapshot = { ...manager.keyMap };
  const cancel = manager.captureKey('x');
  target.dispatch('keydown', keyEvent('Escape'));
  assert.equal(await cancel, null);
  assert.deepEqual(manager.keyMap, snapshot);
  assert.equal(changes, 2);

  // cancelCapture() resolves pending promises to null.
  const cancelled = manager.captureKey('y');
  manager.cancelCapture();
  assert.equal(await cancelled, null);
  assert.equal(manager.capturing, false);

  // setKeyMap sanitises and notifies
  manager.setKeyMap({ ...DEFAULT_KEYMAP, a: 'KeyN' });
  assert.equal(manager.keyMap.a, 'KeyN');
  assert.equal(changes, 3);
  manager.destroy();
});

test('InputManager capturePad binds the next newly pressed gamepad button', async () => {
  const frames = [];
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (fn) => {
    frames.push(fn);
    return frames.length;
  };
  globalThis.cancelAnimationFrame = () => {};
  const stepFrame = () => {
    const fn = frames.shift();
    if (fn) fn(performance.now());
  };

  try {
    let pad = { connected: true, index: 0, id: 'Pad', buttons: new Array(16).fill(0), axes: [0, 0] };
    let changes = 0;
    const manager = new InputManager({ target: fakeTarget(), getGamepads: () => [pad], onChange: () => { changes += 1; } });

    // Button 0 is already held when capture starts: it must be released first.
    pad.buttons[0] = 1;
    const pending = manager.capturePad('a');
    assert.equal(manager.capturing, true);
    stepFrame(); // polls, button 0 ignored
    pad.buttons[0] = 0;
    pad.buttons[5] = 1;
    stepFrame(); // button 5 newly pressed → binds
    assert.equal(await pending, 5);
    assert.equal(manager.keyMap === manager.padMap, false);
    assert.equal(manager.padMap.a, 5);
    assert.equal(manager.padMap.l, 4); // R uses 5; L keeps 4
    assert.equal(changes, 1);
    assert.equal(manager.capturing, false);

    // No gamepad yet: capture waits; Escape cancels.
    pad = null;
    const waiting = manager.capturePad('start');
    stepFrame();
    assert.equal(manager.capturing, true);
    manager.cancelCapture();
    assert.equal(await waiting, null);
    assert.equal(manager.padMap.start, 9);
    manager.destroy();
  } finally {
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancel;
  }
});

test('InputManager applies a configurable deadzone and lists every connected gamepad', () => {
  const buttons = new Array(16).fill(0);
  const pads = [
    { connected: true, index: 0, id: 'Pad One', buttons, axes: [0.3, 0] },
    null,
    { connected: false, index: 1, id: 'Gone', buttons, axes: [0, 0] },
    { connected: true, index: 2, id: 'Pad Two', buttons, axes: [0, 0.9] },
  ];
  const manager = new InputManager({ target: fakeTarget(), getGamepads: () => pads, deadzone: 0.45 });
  assert.equal(manager.getMask() & INPUT_BITS.RIGHT, 0); // 0.3 is inside the 0.45 deadzone
  assert.equal(manager.setDeadzone(0.2), true);
  assert.equal(manager.deadzone, 0.2);
  assert.equal(manager.getMask() & INPUT_BITS.RIGHT, INPUT_BITS.RIGHT);
  assert.equal(manager.setDeadzone(0.2), false);
  manager.setDeadzone(9);
  assert.equal(manager.deadzone, 0.8);
  assert.equal(sanitizePadDeadzone(0.05), 0.1);
  assert.equal(sanitizePadDeadzone('x'), 0.45);
  assert.equal(sanitizePadDeadzone(0.5), 0.5);

  const list = manager.listGamepads();
  assert.deepEqual(list.map((p) => p.id), ['Pad One', 'Pad Two']);
  assert.equal(list[1].index, 2);
  assert.equal(manager.pollGamepads().id, 'Pad One');
  manager.destroy();

  // setPadMap can stay silent for live per-system switches.
  let changes = 0;
  const silent = new InputManager({ target: fakeTarget(), getGamepads: () => [], onChange: () => { changes += 1; } });
  silent.setPadMap({ ...DEFAULT_GAMEPAD_MAP, a: 5 }, { notify: false });
  assert.equal(silent.padMap.a, 5);
  assert.equal(changes, 0);
  silent.setPadMap({ ...DEFAULT_GAMEPAD_MAP, a: 6 });
  assert.equal(changes, 1);
  silent.destroy();
});
