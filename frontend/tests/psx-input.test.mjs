import test from 'node:test';
import assert from 'node:assert/strict';

import { INPUT_BITS, InputManager } from '../src/input.js';
import {
  PSX_KEYBOARD_PLAN,
  PSX_GAMEPAD_PLAN,
  isPsxInputCode,
  psxMaskFromKeys,
  psxMaskFromGamepad,
  psxMaskFromInput,
} from '../src/psx-input.js';
import { psxControllerPlanRows } from '../../debugger/src/psx-graphics.js';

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
  };
}

function keyEvent(code, target = { tagName: 'BODY' }) {
  const event = {
    code,
    target,
    defaultPrevented: false,
    preventDefault() { event.defaultPrevented = true; },
  };
  return event;
}

test('round 34 PSX input: keyboard plan maps arrows/WASD, Enter/Space and X/O/V/T to the PSX buttons', () => {
  assert.deepEqual(PSX_KEYBOARD_PLAN.up, ['ArrowUp', 'KeyW']);
  assert.deepEqual(PSX_KEYBOARD_PLAN.down, ['ArrowDown', 'KeyS']);
  assert.deepEqual(PSX_KEYBOARD_PLAN.left, ['ArrowLeft', 'KeyA']);
  assert.deepEqual(PSX_KEYBOARD_PLAN.right, ['ArrowRight', 'KeyD']);
  assert.deepEqual(PSX_KEYBOARD_PLAN.start, ['Enter', 'NumpadEnter']);
  assert.deepEqual(PSX_KEYBOARD_PLAN.select, ['Space']);
  assert.deepEqual(PSX_KEYBOARD_PLAN.cross, ['KeyX']);
  assert.deepEqual(PSX_KEYBOARD_PLAN.circle, ['KeyO']);
  assert.deepEqual(PSX_KEYBOARD_PLAN.square, ['KeyV']);
  assert.deepEqual(PSX_KEYBOARD_PLAN.triangle, ['KeyT']);

  // Arrows and WASD both reach the D-pad.
  for (const codes of [['ArrowUp'], ['KeyW']]) assert.equal(psxMaskFromKeys(codes), INPUT_BITS.UP, codes.join('+'));
  for (const codes of [['ArrowDown'], ['KeyS']]) assert.equal(psxMaskFromKeys(codes), INPUT_BITS.DOWN, codes.join('+'));
  for (const codes of [['ArrowLeft'], ['KeyA']]) assert.equal(psxMaskFromKeys(codes), INPUT_BITS.LEFT, codes.join('+'));
  for (const codes of [['ArrowRight'], ['KeyD']]) assert.equal(psxMaskFromKeys(codes), INPUT_BITS.RIGHT, codes.join('+'));
  assert.equal(psxMaskFromKeys(new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD'])),
    INPUT_BITS.UP | INPUT_BITS.LEFT | INPUT_BITS.DOWN | INPUT_BITS.RIGHT);

  // Enter / Space drive Start / Select; X/O/V/T drive the four face buttons.
  for (const code of ['Enter', 'NumpadEnter']) assert.equal(psxMaskFromKeys([code]), INPUT_BITS.START, code);
  assert.equal(psxMaskFromKeys(['Space']), INPUT_BITS.SELECT);
  assert.equal(psxMaskFromKeys(['KeyX']), INPUT_BITS.A, 'Cross uses the generic A bit');
  assert.equal(psxMaskFromKeys(['KeyO']), INPUT_BITS.B, 'Circle uses the generic B bit');
  assert.equal(psxMaskFromKeys(['KeyV']), INPUT_BITS.X, 'Square uses the generic X bit');
  assert.equal(psxMaskFromKeys(['KeyT']), INPUT_BITS.Y, 'Triangle uses the generic Y bit');

  const all = psxMaskFromKeys(['ArrowUp', 'KeyW', 'KeyO', 'KeyT', 'Enter', 'Space']);
  assert.equal(all, INPUT_BITS.UP | INPUT_BITS.B | INPUT_BITS.Y | INPUT_BITS.START | INPUT_BITS.SELECT);
  assert.equal(psxMaskFromKeys([]), 0);
  assert.equal(psxMaskFromKeys(null), 0);
  assert.equal(psxMaskFromKeys(['KeyP', 'KeyZ', 'Escape']), 0, 'unrelated keys do not reach the pad');

  for (const codes of Object.values(PSX_KEYBOARD_PLAN)) {
    for (const code of codes) assert.equal(isPsxInputCode(code), true, `${code} is a PSX input code`);
  }
  for (const code of ['KeyP', 'KeyZ', 'KeyM', 'Escape', 'F10', '', null]) {
    assert.equal(isPsxInputCode(code), false, `${code} is not a PSX input code`);
  }
});

test('round 34 PSX input: Gamepad API snapshot maps D-pad, left stick, A/B/X/Y and Back/Start', () => {
  assert.deepEqual(PSX_GAMEPAD_PLAN, { cross: 0, circle: 1, square: 2, triangle: 3, select: 8, start: 9, up: 12, down: 13, left: 14, right: 15 });
  const buttons = (pressed) => {
    const out = new Array(16).fill(0);
    for (const index of pressed) out[index] = 1;
    return out;
  };
  assert.equal(psxMaskFromGamepad(null), 0);
  assert.equal(psxMaskFromGamepad({}), 0);
  assert.equal(psxMaskFromGamepad({ buttons: buttons([0]) }), INPUT_BITS.A);
  assert.equal(psxMaskFromGamepad({ buttons: buttons([1]) }), INPUT_BITS.B);
  assert.equal(psxMaskFromGamepad({ buttons: buttons([2]) }), INPUT_BITS.X);
  assert.equal(psxMaskFromGamepad({ buttons: buttons([3]) }), INPUT_BITS.Y);
  assert.equal(psxMaskFromGamepad({ buttons: buttons([8]) }), INPUT_BITS.SELECT);
  assert.equal(psxMaskFromGamepad({ buttons: buttons([9]) }), INPUT_BITS.START);
  assert.equal(psxMaskFromGamepad({ buttons: buttons([12, 13, 14, 15]) }),
    INPUT_BITS.UP | INPUT_BITS.DOWN | INPUT_BITS.LEFT | INPUT_BITS.RIGHT);
  assert.equal(psxMaskFromGamepad({ buttons: buttons([4, 5, 6, 7, 10, 11]) }), 0, 'L/R/stick buttons are not mapped');
  // Browser objects may carry { pressed, value } rather than plain numbers.
  const objects = new Array(16).fill(null);
  objects[0] = { pressed: true, value: 1 };
  objects[9] = { pressed: true, value: 0.9 };
  assert.equal(psxMaskFromGamepad({ buttons: objects }), INPUT_BITS.A | INPUT_BITS.START);
  // Left stick with deadzone.
  assert.equal(psxMaskFromGamepad({ axes: [-0.8, 0] }), INPUT_BITS.LEFT);
  assert.equal(psxMaskFromGamepad({ axes: [0.8, 0] }), INPUT_BITS.RIGHT);
  assert.equal(psxMaskFromGamepad({ axes: [0, -0.8] }), INPUT_BITS.UP);
  assert.equal(psxMaskFromGamepad({ axes: [0, 0.8] }), INPUT_BITS.DOWN);
  assert.equal(psxMaskFromGamepad({ axes: [0.3, -0.3] }), 0, 'inside the default deadzone');
  assert.equal(psxMaskFromGamepad({ axes: [0.2, 0] }, { deadzone: 0.1 }), INPUT_BITS.RIGHT);
  assert.equal(psxMaskFromGamepad({ buttons: buttons([1]), axes: [-1, 1] }),
    INPUT_BITS.B | INPUT_BITS.LEFT | INPUT_BITS.DOWN);
});

test('round 34 PSX input: combined mask ORs keyboard, touch bits and gamepad input', () => {
  assert.equal(psxMaskFromInput(), 0);
  assert.equal(psxMaskFromInput({}), 0);
  const mask = psxMaskFromInput({
    codes: new Set(['KeyW', 'KeyX']),
    touchMask: INPUT_BITS.B | INPUT_BITS.SELECT,
    gamepad: { buttons: [0, 0, 1, 0], axes: [0, 0.9] },
  });
  assert.equal(mask, INPUT_BITS.UP | INPUT_BITS.A | INPUT_BITS.B | INPUT_BITS.SELECT | INPUT_BITS.X | INPUT_BITS.DOWN);
  assert.equal(psxMaskFromInput({ codes: ['Space'], deadzone: 0.1 }), INPUT_BITS.SELECT);
  assert.equal(psxMaskFromInput({ touchMask: 0x1fff }), 0xfff, 'touch mask stays within 12 bits');
});

test('round 34 PSX input: InputManager extra key check stops page scrolling for PSX codes only', () => {
  const target = fakeTarget();
  let psxMode = true;
  const manager = new InputManager({
    target,
    getGamepads: () => [],
    extraKeyCheck: (code) => psxMode && isPsxInputCode(code),
  });
  // Space is not in the generic NES/GB/SMS key map, but is mapped in PSX mode.
  const space = keyEvent('Space');
  target.dispatch('keydown', space);
  assert.equal(space.defaultPrevented, true, 'PSX Space is prevented from scrolling');
  assert.equal(manager.getMask() & INPUT_BITS.SELECT, 0, 'generic NES mask does not use Space');
  assert.equal(psxMaskFromKeys(manager.codesDown) & INPUT_BITS.SELECT, INPUT_BITS.SELECT);
  target.dispatch('keyup', space);
  const wasd = keyEvent('KeyD');
  target.dispatch('keydown', wasd);
  assert.equal(wasd.defaultPrevented, false, 'plain letters are not prevented');
  manager.releaseAll();
  psxMode = false;
  const genericSpace = keyEvent('Space');
  target.dispatch('keydown', genericSpace);
  assert.equal(genericSpace.defaultPrevented, false, 'Space stays unchanged outside PSX');
  manager.destroy();
});

test('round 34 PSX input: debugger binding plan in DE and EN matches the active keyboard and gamepad plan', () => {
  const de = psxControllerPlanRows('de').flat().join(' ');
  const en = psxControllerPlanRows('en').flat().join(' ');
  for (const term of ['Pfeiltasten oder WASD', 'Enter / Leertaste', 'X = Kreuz', 'O = Kreis', 'V = Viereck', 'T = Dreieck', 'Gamepad-API', 'Select (JOY_CTRL.1)']) {
    assert.ok(de.includes(term), `DE plan names ${term}`);
  }
  for (const term of ['Arrow keys or WASD', 'Enter / Space', 'X = Cross', 'O = Circle', 'V = Square', 'T = Triangle', 'Gamepad API', 'JOY_CTRL.1', 'Select gate']) {
    assert.ok(en.includes(term), `EN plan names ${term}`);
  }
  assert.match(en, /D-pad\/left stick · A\/B\/X\/Y = Cross\/Circle\/Square\/Triangle · Back\/Start = Select\/Start/);
  assert.match(de, /D-Pad\/linker Stick · A\/B\/X\/Y = Kreuz\/Kreis\/Viereck\/Dreieck · Back\/Start = Select\/Start/);
  assert.ok(en.includes('buttons 0–3 = A/B/X/Y, 8 = Back/Select, 9 = Start, 12–15 = D-pad'));
  assert.ok(de.includes('Buttons 0–3 = A/B/X/Y, 8 = Back/Select, 9 = Start, 12–15 = D-Pad'));
  // Every primary keyboard code from the plan has a visible key name in the debugger plan.
  for (const code of [PSX_KEYBOARD_PLAN.cross[0], PSX_KEYBOARD_PLAN.circle[0], PSX_KEYBOARD_PLAN.square[0], PSX_KEYBOARD_PLAN.triangle[0]]) {
    const letter = code.slice(3);
    assert.ok(en.includes(`${letter} = `), `EN plan shows ${letter}`);
  }
});
