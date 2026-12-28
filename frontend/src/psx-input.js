// @ts-check
// PlayStation 1 input mapping for the frontend.
//
// Keyboard and the browser Gamepad API share the generic 12-bit input mask
// from input.js, which psx-adapter.js turns into the active-low DigitalPad
// button mask. The mapping is fixed for PSX (not part of the NES/GB/SMS pad
// settings) and documented in the debugger Controller tab:
//   - D-pad: Arrow keys or WASD
//   - Start / Select: Enter (or Num Enter) / Space
//   - face buttons: X = Cross, O = Circle, V = Square, T = Triangle
//   - standard Gamepad API: D-pad/stick, A/B/X/Y, Back/Start
// Input state is only a pad register; the core exchanges bytes exclusively
// while SIO0 JOY_CTRL.1 (Select) is active and ignores DR writes otherwise.

import { INPUT_BITS, GAMEPAD_AXIS_DEADZONE, sanitizePadDeadzone } from './input.js';

/** Keyboard codes per PSX action (layout-independent KeyboardEvent.code). */
export const PSX_KEYBOARD_PLAN = Object.freeze({
  up: Object.freeze(['ArrowUp', 'KeyW']),
  down: Object.freeze(['ArrowDown', 'KeyS']),
  left: Object.freeze(['ArrowLeft', 'KeyA']),
  right: Object.freeze(['ArrowRight', 'KeyD']),
  cross: Object.freeze(['KeyX']),
  circle: Object.freeze(['KeyO']),
  square: Object.freeze(['KeyV']),
  triangle: Object.freeze(['KeyT']),
  start: Object.freeze(['Enter', 'NumpadEnter']),
  select: Object.freeze(['Space']),
});

/** Standard Gamepad API button indexes used by the PSX digital pad. */
export const PSX_GAMEPAD_PLAN = Object.freeze({
  cross: 0,
  circle: 1,
  square: 2,
  triangle: 3,
  select: 8,
  start: 9,
  up: 12,
  down: 13,
  left: 14,
  right: 15,
});

const ACTION_INPUT_BIT = Object.freeze({
  up: INPUT_BITS.UP,
  down: INPUT_BITS.DOWN,
  left: INPUT_BITS.LEFT,
  right: INPUT_BITS.RIGHT,
  cross: INPUT_BITS.A,
  circle: INPUT_BITS.B,
  square: INPUT_BITS.X,
  triangle: INPUT_BITS.Y,
  start: INPUT_BITS.START,
  select: INPUT_BITS.SELECT,
});

const KEY_TO_INPUT = (() => {
  const map = new Map();
  for (const [action, codes] of Object.entries(PSX_KEYBOARD_PLAN)) {
    const bit = ACTION_INPUT_BIT[action];
    for (const code of codes) map.set(code, bit);
  }
  return map;
})();

function hasCode(codes, code) {
  if (!codes || !code) return false;
  if (typeof codes.has === 'function' && !Array.isArray(codes)) return codes.has(code);
  if (Array.isArray(codes)) return codes.includes(code);
  return false;
}

/** True when `code` is one of the PSX keyboard bindings (used to stop scrolling). */
export function isPsxInputCode(code) {
  return typeof code === 'string' && KEY_TO_INPUT.has(code);
}

/** Generic 12-bit input mask from held KeyboardEvent.code values. */
export function psxMaskFromKeys(codes) {
  let mask = 0;
  for (const [code, bit] of KEY_TO_INPUT) {
    if (hasCode(codes, code)) mask |= bit;
  }
  return mask;
}

function pressedValue(value) {
  if (typeof value === 'number') return value > 0.5;
  return !!(value && value.pressed);
}

/** Generic 12-bit input mask from one Gamepad API snapshot (buttons + left stick). */
export function psxMaskFromGamepad(snapshot, { deadzone = GAMEPAD_AXIS_DEADZONE } = {}) {
  if (!snapshot || typeof snapshot !== 'object') return 0;
  const dz = sanitizePadDeadzone(deadzone, GAMEPAD_AXIS_DEADZONE);
  const buttons = Array.isArray(snapshot.buttons) ? snapshot.buttons : [];
  let mask = 0;
  for (const [action, index] of Object.entries(PSX_GAMEPAD_PLAN)) {
    if (pressedValue(buttons[index])) mask |= ACTION_INPUT_BIT[action];
  }
  const axes = Array.isArray(snapshot.axes) ? snapshot.axes : [];
  const ax = Number.isFinite(axes[0]) ? axes[0] : 0;
  const ay = Number.isFinite(axes[1]) ? axes[1] : 0;
  if (ax < -dz) mask |= INPUT_BITS.LEFT;
  if (ax > dz) mask |= INPUT_BITS.RIGHT;
  if (ay < -dz) mask |= INPUT_BITS.UP;
  if (ay > dz) mask |= INPUT_BITS.DOWN;
  return mask;
}

/**
 * Generic frame input mask for PSX from keyboard, on-screen touch bits and
 * the first Gamepad API snapshot. Touch A/B map to Cross/Circle via the
 * adapter's generic-to-pad translation.
 */
export function psxMaskFromInput({
  codes = null,
  touchMask = 0,
  gamepad = null,
  deadzone = GAMEPAD_AXIS_DEADZONE,
} = {}) {
  const touch = Number.isFinite(Number(touchMask)) ? (Number(touchMask) & 0xfff) : 0;
  return (psxMaskFromKeys(codes) | touch | psxMaskFromGamepad(gamepad, { deadzone })) >>> 0;
}
