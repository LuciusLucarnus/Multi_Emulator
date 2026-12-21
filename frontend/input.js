/**
 * PolyCore frontend – keyboard and gamepad input.
 * Translates keys and the standard Gamepad mapping into a NES button bitmask.
 */
import { CONTROLLER_BUTTONS } from '../systems/nes/index.js';

export const KEY_BINDINGS = Object.freeze({
  ArrowUp: 'UP',
  ArrowDown: 'DOWN',
  ArrowLeft: 'LEFT',
  ArrowRight: 'RIGHT',
  KeyX: 'A',
  KeyZ: 'B',
  Enter: 'START',
  ShiftLeft: 'SELECT',
  ShiftRight: 'SELECT',
});

const BUTTON_BITS = CONTROLLER_BUTTONS;

export class InputManager {
  /**
   * @param {Window} [target]
   */
  constructor(target = window) {
    this.pressed = new Set();
    this.onPause = null;
    this.gamepadIndex = null;
    this.gamepadName = '';

    this.handleKeyDown = (event) => {
      if (event.repeat) {
        if (KEY_BINDINGS[event.code]) event.preventDefault?.();
        return;
      }
      const tag = event.target?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (event.code === 'KeyP') {
        if (this.onPause) this.onPause();
        return;
      }
      if (KEY_BINDINGS[event.code]) {
        this.pressed.add(event.code);
        event.preventDefault?.();
      }
    };
    this.handleKeyUp = (event) => {
      this.pressed.delete(event.code);
    };
    this.handleBlur = () => {
      this.pressed.clear();
    };

    target.addEventListener('keydown', this.handleKeyDown);
    target.addEventListener('keyup', this.handleKeyUp);
    target.addEventListener('blur', this.handleBlur);
  }

  /** Current NES button mask for controller port 0. */
  buttons() {
    let mask = 0;
    for (const code of this.pressed) {
      const name = KEY_BINDINGS[code];
      if (name) mask |= BUTTON_BITS[name];
    }
    mask |= this.readGamepad();
    return mask;
  }

  readGamepad() {
    let mask = 0;
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return mask;
    let pads;
    try {
      pads = navigator.getGamepads();
    } catch {
      return mask;
    }
    const pad = pads?.[this.gamepadIndex] ?? Array.from(pads ?? []).find((item) => item && item.connected);
    if (!pad) {
      this.gamepadIndex = null;
      this.gamepadName = '';
      return mask;
    }
    this.gamepadIndex = pad.index;
    this.gamepadName = pad.id || 'Gamepad';

    const pressed = (index) => {
      const button = pad.buttons?.[index];
      return !!button && (button.pressed || button.value > 0.5);
    };
    if (pressed(0)) mask |= BUTTON_BITS.A;
    if (pressed(1)) mask |= BUTTON_BITS.B;
    if (pressed(8)) mask |= BUTTON_BITS.SELECT;
    if (pressed(9)) mask |= BUTTON_BITS.START;
    if (pressed(12)) mask |= BUTTON_BITS.UP;
    if (pressed(13)) mask |= BUTTON_BITS.DOWN;
    if (pressed(14)) mask |= BUTTON_BITS.LEFT;
    if (pressed(15)) mask |= BUTTON_BITS.RIGHT;

    const axisX = pad.axes?.[0] ?? 0;
    const axisY = pad.axes?.[1] ?? 0;
    if (axisX < -0.5) mask |= BUTTON_BITS.LEFT;
    if (axisX > 0.5) mask |= BUTTON_BITS.RIGHT;
    if (axisY < -0.5) mask |= BUTTON_BITS.UP;
    if (axisY > 0.5) mask |= BUTTON_BITS.DOWN;
    return mask;
  }

  gamepadStatus() {
    // Refresh so the status is correct even before the first button read.
    this.readGamepad();
    return { connected: this.gamepadIndex !== null, name: this.gamepadName };
  }

  destroy() {
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleBlur);
  }
}
