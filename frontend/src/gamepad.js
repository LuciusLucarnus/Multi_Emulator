// Pure helpers for the gamepad UI (round 18): per-system pad maps, German
// status/controller names, the live button/stick monitor with deadzone and
// German action labels. No DOM access, so node:test covers it.

import {
  BUTTONS,
  GAMEPAD_AXIS_DEADZONE,
  padButtonLabel,
  padMaskFromSnapshot,
  sanitizePadDeadzone,
  sanitizePadMap,
} from './input.js';
import { formatDeNumber } from './recording.js';

export const PAD_SYSTEM_KEYS = Object.freeze(['nes', 'gb']);
export const PAD_SYSTEM_LABELS = Object.freeze({ nes: 'NES', gb: 'Game Boy' });

export const ACTION_LABELS_DE = Object.freeze({
  up: 'Oben',
  down: 'Unten',
  left: 'Links',
  right: 'Rechts',
  a: 'A',
  b: 'B',
  x: 'X',
  y: 'Y',
  l: 'L',
  r: 'R',
  start: 'Start',
  select: 'Select',
});

/** Stored gamepad-map key for a system id: NES -> nes, GB/GBC -> gb, others -> null. */
export function padSystemKey(systemId) {
  if (systemId === 'nes') return 'nes';
  if (systemId === 'gb' || systemId === 'gbc') return 'gb';
  return null;
}

/** Pad map that drives live input for `systemId` (per-system for NES and GB/GBC). */
export function padMapForSystem(settings, systemId) {
  const key = padSystemKey(systemId);
  const maps = settings && typeof settings === 'object' ? settings.padMaps : null;
  if (key && maps && maps[key]) return sanitizePadMap(maps[key]);
  return sanitizePadMap(settings ? settings.padMap : null);
}

/** German action name; SMS/GG keep their 1/2/Pause naming. */
export function systemActionLabel(systemId, button) {
  const id = typeof button === 'string' ? button : button && button.id;
  const fallback = typeof button === 'object' && button ? button.label : '';
  if (systemId === 'sms' || systemId === 'gg') {
    if (id === 'a') return '1 (A)';
    if (id === 'b') return '2 (B)';
    if (id === 'start') return systemId === 'sms' ? 'Pause' : 'Start';
  }
  return ACTION_LABELS_DE[id] || fallback || String(id ?? '');
}

/** Connection state + German name line for the Controls dialog and status bar. */
export function gamepadStatus(pads) {
  const list = (Array.isArray(pads) ? pads : []).filter(Boolean);
  if (!list.length) {
    return {
      connected: false,
      count: 0,
      name: '',
      text: 'Kein Controller verbunden. Controller anschließen und eine Taste drücken.',
    };
  }
  const active = list[0];
  const name = String(active.id || 'Controller');
  return {
    connected: true,
    count: list.length,
    name,
    text: list.length === 1
      ? `Verbunden: ${name}`
      : `${list.length} Controller verbunden · aktiv: ${name}`,
  };
}

/** One German row per connected controller (the first one drives the game). */
export function gamepadListLines(pads) {
  return (Array.isArray(pads) ? pads : []).filter(Boolean).map((pad, i) => (
    `Controller ${i + 1}${i === 0 ? ' (aktiv)' : ''}: ${pad.id || 'Controller'}`
  ));
}

/**
 * Live monitor for the active controller: which actions are pressed and what
 * the left stick does after the deadzone. Raw axis values stay visible so the
 * deadzone can be checked.
 */
export function gamepadMonitor(snapshot, padMap, { deadzone = GAMEPAD_AXIS_DEADZONE } = {}) {
  const dz = sanitizePadDeadzone(deadzone);
  if (!snapshot) {
    return {
      connected: false,
      pressed: [],
      dirs: [],
      axes: [0, 0],
      deadzone: dz,
      active: false,
      text: 'Kein Controller verbunden.',
    };
  }
  const map = sanitizePadMap(padMap);
  const buttons = Array.isArray(snapshot.buttons) ? snapshot.buttons : [];
  const pressed = [];
  for (const b of BUTTONS) {
    const idx = map[b.id];
    if (!Number.isInteger(idx)) continue;
    const value = buttons[idx];
    const down = typeof value === 'number' ? value > 0.5 : !!(value && value.pressed);
    if (down) pressed.push(ACTION_LABELS_DE[b.id] || b.id);
  }
  const axes = Array.isArray(snapshot.axes) ? snapshot.axes : [];
  const ax = Number.isFinite(axes[0]) ? axes[0] : 0;
  const ay = Number.isFinite(axes[1]) ? axes[1] : 0;
  const dirs = [];
  if (ax < -dz) dirs.push('links');
  if (ax > dz) dirs.push('rechts');
  if (ay < -dz) dirs.push('oben');
  if (ay > dz) dirs.push('unten');
  const mask = padMaskFromSnapshot(snapshot, map, { deadzone: dz });
  const text = `Gedrückt: ${pressed.length ? pressed.join(', ') : '—'}`
    + ` · Stick: ${formatDeNumber(ax, 2)} / ${formatDeNumber(ay, 2)}`
    + ` (Totzone ${formatDeNumber(dz, 2)}) · ${dirs.length ? dirs.join('/') : 'neutral'}`;
  return {
    connected: true,
    pressed,
    dirs,
    axes: [ax, ay],
    deadzone: dz,
    active: mask !== 0 || dirs.length > 0,
    text,
  };
}

/** Binding label for a pad button index in German lists (falls back to padButtonLabel). */
export function padBindingLabel(index) {
  return padButtonLabel(index);
}
