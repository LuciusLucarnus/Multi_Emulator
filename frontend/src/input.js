// @ts-check
// Input handling: buttons, default mappings, pure mapping helpers and the
// browser InputManager (keyboard + Gamepad API + remap capture).
//
// Button bits are shared with cores: see core-interface.md.

export const INPUT_BITS = Object.freeze({
  UP: 1 << 0,
  DOWN: 1 << 1,
  LEFT: 1 << 2,
  RIGHT: 1 << 3,
  A: 1 << 4,
  B: 1 << 5,
  X: 1 << 6,
  Y: 1 << 7,
  L: 1 << 8,
  R: 1 << 9,
  START: 1 << 10,
  SELECT: 1 << 11,
});

export const BUTTONS = Object.freeze([
  { id: 'up', label: 'Up', bit: INPUT_BITS.UP },
  { id: 'down', label: 'Down', bit: INPUT_BITS.DOWN },
  { id: 'left', label: 'Left', bit: INPUT_BITS.LEFT },
  { id: 'right', label: 'Right', bit: INPUT_BITS.RIGHT },
  { id: 'a', label: 'A', bit: INPUT_BITS.A },
  { id: 'b', label: 'B', bit: INPUT_BITS.B },
  { id: 'x', label: 'X', bit: INPUT_BITS.X },
  { id: 'y', label: 'Y', bit: INPUT_BITS.Y },
  { id: 'l', label: 'L', bit: INPUT_BITS.L },
  { id: 'r', label: 'R', bit: INPUT_BITS.R },
  { id: 'start', label: 'Start', bit: INPUT_BITS.START },
  { id: 'select', label: 'Select', bit: INPUT_BITS.SELECT },
]);

export const BUTTON_IDS = Object.freeze(BUTTONS.map((b) => b.id));

// Physical key codes (KeyboardEvent.code), layout independent.
export const DEFAULT_KEYMAP = Object.freeze({
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  a: 'KeyX',
  b: 'KeyZ',
  x: 'KeyS',
  y: 'KeyA',
  l: 'KeyQ',
  r: 'KeyW',
  start: 'Enter',
  select: 'ShiftRight',
});

// Standard Gamepad API mapping (buttons 0..15, + axes for the d-pad).
export const DEFAULT_GAMEPAD_MAP = Object.freeze({
  up: 12,
  down: 13,
  left: 14,
  right: 15,
  a: 0,
  b: 1,
  x: 2,
  y: 3,
  l: 4,
  r: 5,
  start: 9,
  select: 8,
});

export const GAMEPAD_AXIS_DEADZONE = 0.45;
export const GAMEPAD_DEADZONE_MIN = 0.1;
export const GAMEPAD_DEADZONE_MAX = 0.8;

/** Clamp a left-stick deadzone to 0.10–0.80 (stored in settings). */
export function sanitizePadDeadzone(value, fallback = GAMEPAD_AXIS_DEADZONE) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(GAMEPAD_DEADZONE_MAX, Math.max(GAMEPAD_DEADZONE_MIN, n)) * 100) / 100;
}

export function isButtonId(id) {
  return BUTTON_IDS.includes(id);
}

/** Normalise a stored keymap: every button gets a key code string or null.
 * @param {any} raw
 * @param {any} [fallback]
 * @returns {any} */
export function sanitizeKeyMap(raw, fallback = DEFAULT_KEYMAP) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const id of BUTTON_IDS) {
    const v = raw && typeof raw === 'object' ? raw[id] : undefined;
    if (v === null) out[id] = null;
    else if (typeof v === 'string' && v.length > 0 && v.length <= 40) out[id] = v;
    else out[id] = fallback[id] ?? null;
  }
  return out;
}

/** Normalise a stored gamepad map: every button gets an index 0..31 or null.
 * @param {any} raw
 * @param {any} [fallback]
 * @returns {any} */
export function sanitizePadMap(raw, fallback = DEFAULT_GAMEPAD_MAP) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const id of BUTTON_IDS) {
    const v = raw && typeof raw === 'object' ? raw[id] : undefined;
    if (v === null) out[id] = null;
    else if (Number.isInteger(v) && v >= 0 && v <= 31) out[id] = v;
    else out[id] = fallback[id] ?? null;
  }
  return out;
}

/**
 * Bind `code` to `buttonId`. If another button already uses that code the two
 * buttons swap bindings. A null code unbinds the button.
 */
export function remapKey(map, buttonId, code) {
  const out = { ...map };
  if (!isButtonId(buttonId)) return out;
  const previous = out[buttonId] ?? null;
  if (code != null) {
    for (const id of BUTTON_IDS) {
      if (id !== buttonId && out[id] === code) out[id] = previous;
    }
  }
  out[buttonId] = code ?? null;
  return out;
}

/** Same as remapKey, for gamepad button indices. */
export function remapPad(map, buttonId, index) {
  const out = { ...map };
  if (!isButtonId(buttonId)) return out;
  const previous = out[buttonId] ?? null;
  if (index != null) {
    for (const id of BUTTON_IDS) {
      if (id !== buttonId && out[id] === index) out[id] = previous;
    }
  }
  out[buttonId] = index ?? null;
  return out;
}

function hasCode(codes, code) {
  if (!codes || !code) return false;
  if (typeof codes.has === 'function' && !Array.isArray(codes)) return codes.has(code);
  return codes.includes(code);
}

/** Bitmask of buttons whose mapped key code is currently held. */
export function keyMaskFromCodes(codes, keyMap) {
  let mask = 0;
  for (const b of BUTTONS) {
    const code = keyMap[b.id];
    if (code && hasCode(codes, code)) mask |= b.bit;
  }
  return mask;
}

/**
 * Bitmask from a plain gamepad snapshot:
 * { buttons: number[] (0..1 values), axes?: number[] }.
 * Also adds the left analog stick as a d-pad.
 */
export function padMaskFromSnapshot(snapshot, padMap, { deadzone = GAMEPAD_AXIS_DEADZONE } = {}) {
  if (!snapshot) return 0;
  let mask = 0;
  const buttons = snapshot.buttons || [];
  for (const b of BUTTONS) {
    const idx = padMap[b.id];
    if (Number.isInteger(idx) && idx >= 0) {
      const value = buttons[idx];
      const pressed = typeof value === 'number' ? value > 0.5 : Boolean(value && value.pressed);
      if (pressed) mask |= b.bit;
    }
  }
  const [ax = 0, ay = 0] = snapshot.axes || [];
  if (ax < -deadzone) mask |= INPUT_BITS.LEFT;
  if (ax > deadzone) mask |= INPUT_BITS.RIGHT;
  if (ay < -deadzone) mask |= INPUT_BITS.UP;
  if (ay > deadzone) mask |= INPUT_BITS.DOWN;
  return mask;
}

const KEY_LABELS = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Enter: 'Enter',
  NumpadEnter: 'Num Enter',
  Escape: 'Esc',
  Space: 'Space',
  Backspace: 'Backspace',
  Tab: 'Tab',
  ShiftLeft: 'L Shift',
  ShiftRight: 'R Shift',
  ControlLeft: 'L Ctrl',
  ControlRight: 'R Ctrl',
  AltLeft: 'L Alt',
  AltRight: 'R Alt',
  MetaLeft: 'L Meta',
  MetaRight: 'R Meta',
  CapsLock: 'Caps',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Insert: 'Insert',
  Delete: 'Delete',
  Home: 'Home',
  End: 'End',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
};

/** Pretty label for a KeyboardEvent.code. */
export function keyLabel(code) {
  if (!code) return '—';
  if (KEY_LABELS[code]) return KEY_LABELS[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return `Num ${code.slice(6)}`;
  if (/^F([1-9]|1[0-2])$/.test(code)) return code;
  return code;
}

const PAD_LABELS = [
  'A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'L3', 'R3',
  'D-↑', 'D-↓', 'D-←', 'D-→',
];

/** Pretty label for a gamepad button index. */
export function padButtonLabel(index) {
  if (index == null) return '—';
  return PAD_LABELS[index] ?? `Btn ${index}`;
}

function isTypingTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable === true;
}

/**
 * Browser input manager. Tracks held keys, polls the first connected gamepad
 * and handles remap capture. Pure mapping logic lives in the functions above.
 */
export class InputManager {
  constructor({ keyMap = DEFAULT_KEYMAP, padMap = DEFAULT_GAMEPAD_MAP, deadzone = GAMEPAD_AXIS_DEADZONE, onChange = null, target = null, getGamepads = null, extraKeyCheck = null } = {}) {
    this.keyMap = sanitizeKeyMap(keyMap);
    this.extraKeyCheck = typeof extraKeyCheck === 'function' ? extraKeyCheck : null;
    this.padMap = sanitizePadMap(padMap);
    this.deadzone = sanitizePadDeadzone(deadzone);
    this.onChange = onChange;
    this.codesDown = new Set();
    this.touchMask = 0;
    this._capture = null;
    this._target = target || (typeof window !== 'undefined' ? window : null);
    this._getGamepads = getGamepads || (() => {
      if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return [];
      try {
        return navigator.getGamepads();
      } catch {
        return [];
      }
    });
    this._onKeyDown = (event) => this._handleKeyDown(event);
    this._onKeyUp = (event) => this.codesDown.delete(event.code);
    this._onBlur = () => this.codesDown.clear();
    if (this._target) {
      this._target.addEventListener('keydown', this._onKeyDown, true);
      this._target.addEventListener('keyup', this._onKeyUp, true);
      this._target.addEventListener('blur', this._onBlur);
    }
  }

  get capturing() {
    return this._capture !== null;
  }

  get captureInfo() {
    return this._capture ? { type: this._capture.type, buttonId: this._capture.buttonId } : null;
  }

  destroy() {
    this.cancelCapture();
    if (this._target) {
      this._target.removeEventListener('keydown', this._onKeyDown, true);
      this._target.removeEventListener('keyup', this._onKeyUp, true);
      this._target.removeEventListener('blur', this._onBlur);
    }
  }

  setKeyMap(map) {
    this.keyMap = sanitizeKeyMap(map);
    this.onChange?.();
  }

  setPadMap(map, { notify = true } = {}) {
    this.padMap = sanitizePadMap(map);
    if (notify) this.onChange?.();
  }

  /** Change the left-stick deadzone; returns true when the value changed. */
  setDeadzone(value) {
    const next = sanitizePadDeadzone(value, this.deadzone);
    if (next === this.deadzone) return false;
    this.deadzone = next;
    return true;
  }

  isMappedCode(code) {
    return BUTTON_IDS.some((id) => this.keyMap[id] === code);
  }

  /** Optional extra key filter (e.g. PSX keys) so those keys stop page scrolling. */
  setExtraKeyCheck(check) {
    this.extraKeyCheck = typeof check === 'function' ? check : null;
  }

  releaseAll() {
    this.codesDown.clear();
    this.touchMask = 0;
  }

  /** On-screen touch buttons OR their button bits into getMask(). */
  setTouchMask(mask) {
    this.touchMask = Number(mask) & 0xfff;
  }

  _handleKeyDown(event) {
    if (this._capture) {
      if (this._capture.type === 'key') {
        event.preventDefault();
        event.stopPropagation();
        const code = event.code === 'Escape' ? null : event.code;
        this._finishKeyCapture(code);
        return;
      }
      // Gamepad capture: let Escape cancel, do not leak keys to the game.
      if (event.code === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.cancelCapture();
      } else if (!isTypingTarget(event.target)) {
        event.stopPropagation();
      }
      return;
    }
    if (isTypingTarget(event.target)) return;
    this.codesDown.add(event.code);
    const extraMapped = typeof this.extraKeyCheck === 'function' && !!this.extraKeyCheck(event.code);
    if (this.isMappedCode(event.code) || extraMapped) {
      // Stop arrow keys from scrolling the page while playing.
      if (event.code.startsWith('Arrow') || event.code === 'Space') event.preventDefault();
    }
  }

  _finishKeyCapture(code) {
    const cap = this._capture;
    this._capture = null;
    if (!cap) return;
    if (code) {
      this.keyMap = remapKey(this.keyMap, cap.buttonId, code);
      this.onChange?.();
    }
    cap.resolve(code ?? null);
  }

  /** Wait for the next key press. Resolves to a key code, or null on cancel. */
  captureKey(buttonId) {
    this.cancelCapture();
    return new Promise((resolve) => {
      this.codesDown.clear();
      this._capture = { type: 'key', buttonId, resolve };
    });
  }

  /** Wait for the next gamepad button press. Resolves to an index, or null. */
  capturePad(buttonId) {
    this.cancelCapture();
    return new Promise((resolve) => {
      this.codesDown.clear();
      const cap = { type: 'pad', buttonId, resolve, raf: 0, ignored: new Set() };
      // Ignore buttons that are already held when the capture starts.
      const initial = this.pollGamepads();
      if (initial) initial.buttons.forEach((v, i) => { if (v > 0.5) cap.ignored.add(i); });
      this._capture = cap;
      const step = () => {
        if (this._capture !== cap) return;
        const snap = this.pollGamepads();
        if (snap) {
          let pressed = -1;
          for (let i = 0; i < snap.buttons.length; i++) {
            if (snap.buttons[i] > 0.5 && !cap.ignored.has(i)) {
              pressed = i;
              break;
            }
          }
          if (pressed >= 0) {
            this._capture = null;
            this.padMap = remapPad(this.padMap, cap.buttonId, pressed);
            this.onChange?.();
            resolve(pressed);
            return;
          }
        }
        cap.raf = requestAnimationFrame(step);
      };
      cap.raf = requestAnimationFrame(step);
    });
  }

  /** Cancel an active capture. The pending promise resolves to null. */
  cancelCapture() {
    const cap = this._capture;
    if (!cap) return;
    this._capture = null;
    if (cap.type === 'pad' && cap.raf) cancelAnimationFrame(cap.raf);
    cap.resolve(null);
  }

  /** Raw browser Gamepad objects (with vibrationActuator etc.), connected only. */
  rawGamepads() {
    let pads;
    try {
      pads = this._getGamepads() || [];
    } catch {
      return [];
    }
    const out = [];
    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i];
      if (pad && pad.connected !== false) out.push(pad);
    }
    return out;
  }

  /** All connected gamepads as plain snapshots (browser order), empty when none. */
  listGamepads() {
    let pads;
    try {
      pads = this._getGamepads() || [];
    } catch {
      pads = [];
    }
    const out = [];
    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i];
      if (!pad || pad.connected === false) continue;
      const buttons = Array.from(pad.buttons || [], (b) => (
        typeof b === 'number' ? b : b && typeof b.value === 'number' ? b.value : b && b.pressed ? 1 : 0
      ));
      const axes = Array.from(pad.axes || [], (v) => (typeof v === 'number' ? v : 0));
      out.push({ id: pad.id || 'Gamepad', index: Number.isInteger(pad.index) ? pad.index : i, buttons, axes });
    }
    return out;
  }

  /** First connected gamepad as a plain snapshot, or null. */
  pollGamepads() {
    return this.listGamepads()[0] || null;
  }

  /** Current input bitmask from keyboard and the first connected gamepad. */
  getMask() {
    if (this.capturing) return 0;
    let mask = keyMaskFromCodes(this.codesDown, this.keyMap) | this.touchMask;
    const snap = this.pollGamepads();
    if (snap) mask |= padMaskFromSnapshot(snap, this.padMap, { deadzone: this.deadzone });
    return mask;
  }
}
