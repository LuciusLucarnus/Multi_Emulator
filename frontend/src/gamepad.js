// @ts-check
// Pure helpers for the gamepad UI: per-system pad maps, controller status /
// names, the live button/stick monitor with deadzone and action labels in
// German (default) or English. No DOM access, so node:test covers it.

import {
  BUTTONS,
  GAMEPAD_AXIS_DEADZONE,
  padButtonLabel,
  padMaskFromSnapshot,
  sanitizePadDeadzone,
  sanitizePadMap,
} from './input.js';
import { formatNumber, normalizeLanguage, t } from './i18n.js';

export const PAD_SYSTEM_KEYS = Object.freeze(['nes', 'gb', 'sms']);
export const PAD_SYSTEM_LABELS = Object.freeze({ nes: 'NES', gb: 'Game Boy', sms: 'SMS / Game Gear' });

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

/** Action label in the active language; SMS/GG keep their 1/2/Pause naming. */
export function actionLabel(id, fallback = '', lang = 'de') {
  const l = normalizeLanguage(lang);
  const key = `action.${id}`;
  const translated = t(l, key);
  if (translated !== key) return translated;
  if (l === 'en') return ACTION_LABELS_DE[id] || fallback || String(id ?? '');
  return ACTION_LABELS_DE[id] || fallback || String(id ?? '');
}

/** Stored gamepad-map key for a system id: NES -> nes, GB/GBC -> gb, SMS/GG -> sms, others -> null. */
export function padSystemKey(systemId) {
  if (systemId === 'nes') return 'nes';
  if (systemId === 'gb' || systemId === 'gbc') return 'gb';
  if (systemId === 'sms' || systemId === 'gg') return 'sms';
  return null;
}

/** Pad map that drives live input for `systemId` (per-system for NES, GB/GBC and SMS/GG). */
export function padMapForSystem(settings, systemId) {
  const key = padSystemKey(systemId);
  const maps = settings && typeof settings === 'object' ? settings.padMaps : null;
  if (key && maps && maps[key]) return sanitizePadMap(maps[key]);
  return sanitizePadMap(settings ? settings.padMap : null);
}

/** Action name in German (default) or English; SMS/GG keep their 1/2/Pause naming. */
export function systemActionLabel(systemId, button, lang = 'de') {
  const id = typeof button === 'string' ? button : button && button.id;
  const fallback = typeof button === 'object' && button ? button.label : '';
  if (systemId === 'sms' || systemId === 'gg') {
    if (id === 'a') return '1 (A)';
    if (id === 'b') return '2 (B)';
    if (id === 'start') return systemId === 'sms' ? 'Pause' : 'Start';
  }
  return actionLabel(id, fallback, lang);
}

/** Connection state + name line for the Controls dialog and status bar. */
export function gamepadStatus(pads, lang = 'de') {
  const l = normalizeLanguage(lang);
  const list = (Array.isArray(pads) ? pads : []).filter(Boolean);
  if (!list.length) {
    return {
      connected: false,
      count: 0,
      name: '',
      text: t(l, 'gamepad.none'),
    };
  }
  const active = list[0];
  const name = String(active.id || 'Controller');
  return {
    connected: true,
    count: list.length,
    name,
    text: list.length === 1
      ? t(l, 'gamepad.connectedOne', { name })
      : t(l, 'gamepad.connectedMany', { count: list.length, name }),
  };
}

/** One row per connected controller (the first one drives the game). */
export function gamepadListLines(pads, lang = 'de') {
  const l = normalizeLanguage(lang);
  return (Array.isArray(pads) ? pads : []).filter(Boolean).map((pad, i) => (
    t(l, 'gamepad.listItem', {
      n: i + 1,
      active: i === 0 ? t(l, 'gamepad.activeSuffix') : '',
      name: pad.id || 'Controller',
    })
  ));
}

/**
 * Live monitor for the active controller: which actions are pressed and what
 * the left stick does after the deadzone. Raw axis values stay visible so the
 * deadzone can be checked.
 */
export function gamepadMonitor(snapshot, padMap, { deadzone = GAMEPAD_AXIS_DEADZONE, lang = 'de' } = {}) {
  const l = normalizeLanguage(lang);
  const dz = sanitizePadDeadzone(deadzone);
  if (!snapshot) {
    return {
      connected: false,
      pressed: [],
      dirs: [],
      axes: [0, 0],
      deadzone: dz,
      active: false,
      text: t(l, 'gamepad.noneShort'),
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
    if (down) pressed.push(actionLabel(b.id, b.label, l));
  }
  const axes = Array.isArray(snapshot.axes) ? snapshot.axes : [];
  const ax = Number.isFinite(axes[0]) ? axes[0] : 0;
  const ay = Number.isFinite(axes[1]) ? axes[1] : 0;
  const dirs = [];
  if (ax < -dz) dirs.push(t(l, 'gamepad.dir.left'));
  if (ax > dz) dirs.push(t(l, 'gamepad.dir.right'));
  if (ay < -dz) dirs.push(t(l, 'gamepad.dir.up'));
  if (ay > dz) dirs.push(t(l, 'gamepad.dir.down'));
  const mask = padMaskFromSnapshot(snapshot, map, { deadzone: dz });
  const text = t(l, 'gamepad.monitor', {
    pressed: pressed.length ? pressed.join(', ') : '—',
    x: formatNumber(ax, 2, l),
    y: formatNumber(ay, 2, l),
    dz: formatNumber(dz, 2, l),
    dirs: dirs.length ? dirs.join('/') : t(l, 'gamepad.neutral'),
  });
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

/** Binding label for a pad button index in localized lists (falls back to padButtonLabel). */
export function padBindingLabel(index) {
  return padButtonLabel(index);
}
