import test from 'node:test';
import assert from 'node:assert/strict';

import {
  padSystemKey,
  padMapForSystem,
  systemActionLabel,
  gamepadStatus,
  gamepadListLines,
  gamepadMonitor,
} from '../src/gamepad.js';
import { DEFAULT_GAMEPAD_MAP, INPUT_BITS, BUTTONS, remapPad, padMaskFromSnapshot } from '../src/input.js';
import { defaultSettings, sanitizeSettings } from '../src/settings.js';

test('pad maps are stored per system for NES, Game Boy and SMS/Game Gear', () => {
  assert.equal(padSystemKey('nes'), 'nes');
  assert.equal(padSystemKey('gb'), 'gb');
  assert.equal(padSystemKey('gbc'), 'gb');
  assert.equal(padSystemKey('sms'), 'sms');
  assert.equal(padSystemKey('gg'), 'sms');
  assert.equal(padSystemKey('snes'), null);

  const settings = sanitizeSettings({
    padMap: { ...DEFAULT_GAMEPAD_MAP, a: 7 },
    padMaps: {
      nes: { ...DEFAULT_GAMEPAD_MAP, a: 2 },
      gb: { ...DEFAULT_GAMEPAD_MAP, b: 5 },
      sms: { ...DEFAULT_GAMEPAD_MAP, a: 3, b: 6 },
    },
  });
  assert.equal(padMapForSystem(settings, 'nes').a, 2);
  assert.equal(padMapForSystem(settings, 'gb').b, 5);
  assert.equal(padMapForSystem(settings, 'gbc').b, 5);
  assert.equal(padMapForSystem(settings, 'sms').a, 3);
  assert.equal(padMapForSystem(settings, 'gg').b, 6);
  assert.equal(padMapForSystem(settings, 'snes').a, 7); // fallback global map

  const defaults = defaultSettings();
  assert.deepEqual(defaults.padMaps.nes, { ...DEFAULT_GAMEPAD_MAP });
  assert.deepEqual(defaults.padMaps.gb, { ...DEFAULT_GAMEPAD_MAP });
  assert.deepEqual(defaults.padMaps.sms, { ...DEFAULT_GAMEPAD_MAP });
  // Default SMS/GG gamepad layout: A = button 1, B = button 2, Start = Pause/Start.
  assert.equal(defaults.padMaps.sms.a, 0);
  assert.equal(defaults.padMaps.sms.b, 1);
  assert.equal(defaults.padMaps.sms.start, 9);

  // Old settings with only a global padMap migrate all systems to it.
  const migrated = sanitizeSettings({ padMap: { ...DEFAULT_GAMEPAD_MAP, a: 4 } });
  assert.equal(migrated.padMaps.nes.a, 4);
  assert.equal(migrated.padMaps.gb.a, 4);
  assert.equal(migrated.padMaps.sms.a, 4);
  // Invalid per-system entries fall back to the global map.
  const partial = sanitizeSettings({ padMap: { ...DEFAULT_GAMEPAD_MAP, a: 6 }, padMaps: { gb: { b: null, x: 99 }, sms: { b: null } } });
  assert.equal(partial.padMaps.gb.b, null);
  assert.equal(partial.padMaps.gb.x, 2);
  assert.equal(partial.padMaps.gb.a, 6);
  assert.equal(partial.padMaps.sms.a, 6);
  assert.equal(partial.padMaps.sms.b, null);
  assert.equal(partial.padMaps.nes.a, 6);
});

test('German action labels keep the SMS/GG names', () => {
  assert.equal(systemActionLabel('nes', BUTTONS[0]), 'Oben');
  assert.equal(systemActionLabel('nes', BUTTONS[4]), 'A');
  assert.equal(systemActionLabel('gb', 'start'), 'Start');
  assert.equal(systemActionLabel('sms', 'a'), '1 (A)');
  assert.equal(systemActionLabel('sms', 'b'), '2 (B)');
  assert.equal(systemActionLabel('sms', 'start'), 'Pause');
  assert.equal(systemActionLabel('gg', 'start'), 'Start');
});

test('gamepad status shows the controller name and every connected pad', () => {
  const none = gamepadStatus([]);
  assert.equal(none.connected, false);
  assert.match(none.text, /Kein Controller verbunden/);
  assert.match(none.text, /Taste drücken/);
  assert.equal(gamepadStatus(null).connected, false);

  const one = gamepadStatus([{ id: 'Xbox Wireless Controller', index: 0 }]);
  assert.equal(one.connected, true);
  assert.equal(one.name, 'Xbox Wireless Controller');
  assert.equal(one.text, 'Verbunden: Xbox Wireless Controller');

  const two = gamepadStatus([{ id: 'Pad A', index: 0 }, { id: 'Pad B', index: 1 }]);
  assert.equal(two.count, 2);
  assert.match(two.text, /2 Controller verbunden · aktiv: Pad A/);
  assert.deepEqual(gamepadListLines([{ id: 'Pad A' }, { id: 'Pad B' }]), [
    'Controller 1 (aktiv): Pad A',
    'Controller 2: Pad B',
  ]);
  assert.deepEqual(gamepadListLines([]), []);
});

test('gamepad monitor shows pressed actions and stick values with deadzone', () => {
  const snap = { id: 'Pad', index: 0, buttons: new Array(16).fill(0), axes: [0.9, 0.2] };
  snap.buttons[0] = 1; // A
  snap.buttons[9] = 1; // Start
  const map = { ...DEFAULT_GAMEPAD_MAP };
  const monitor = gamepadMonitor(snap, map, { deadzone: 0.45 });
  assert.equal(monitor.connected, true);
  assert.deepEqual(monitor.pressed, ['A', 'Start']);
  assert.deepEqual(monitor.dirs, ['rechts']);
  assert.equal(monitor.active, true);
  assert.match(monitor.text, /Gedrückt: A, Start/);
  assert.match(monitor.text, /Stick: 0,90 \/ 0,20 \(Totzone 0,45\) · rechts/);

  // Inside the deadzone the stick stays neutral.
  const small = gamepadMonitor(
    { ...snap, buttons: new Array(16).fill(0), axes: [0.3, -0.3] },
    map,
    { deadzone: 0.45 },
  );
  assert.deepEqual(small.dirs, []);
  assert.equal(small.active, false);
  assert.match(small.text, /neutral/);

  // Per-system map changes which action a physical button triggers.
  const remappedButtons = new Array(16).fill(0);
  remappedButtons[2] = 1;
  const remapped = gamepadMonitor(
    { ...snap, buttons: remappedButtons, axes: [0, 0] },
    remapPad(DEFAULT_GAMEPAD_MAP, 'a', 2),
    { deadzone: 0.45 },
  );
  assert.deepEqual(remapped.pressed, ['A']);
  assert.equal(padMaskFromSnapshot(snap, map, { deadzone: 0.45 }) & INPUT_BITS.RIGHT, INPUT_BITS.RIGHT);
  assert.equal(gamepadMonitor(null, map).connected, false);
  assert.match(gamepadMonitor(null, map).text, /Kein Controller verbunden/);
});

test('gamepad labels, status and monitor switch to English with the language', () => {
  assert.equal(systemActionLabel('nes', BUTTONS[0], 'en'), 'Up');
  assert.equal(systemActionLabel('sms', 'a', 'en'), '1 (A)');
  assert.equal(systemActionLabel('sms', 'b', 'en'), '2 (B)');
  assert.equal(systemActionLabel('sms', 'start', 'en'), 'Pause');
  assert.equal(systemActionLabel('gg', 'start', 'en'), 'Start');
  assert.equal(systemActionLabel('gb', 'start', 'de'), 'Start');

  const none = gamepadStatus([], 'en');
  assert.equal(none.text, 'No controller connected. Connect a controller and press a button.');
  const two = gamepadStatus([{ id: 'Pad A', index: 0 }, { id: 'Pad B', index: 1 }], 'en');
  assert.equal(two.text, '2 controllers connected · active: Pad A');
  assert.deepEqual(gamepadListLines([{ id: 'Pad A' }, { id: 'Pad B' }], 'en'), [
    'Controller 1 (active): Pad A',
    'Controller 2: Pad B',
  ]);

  const snap = { id: 'Pad', index: 0, buttons: new Array(16).fill(0), axes: [0.9, 0.2] };
  snap.buttons[0] = 1;
  snap.buttons[9] = 1;
  const map = { ...DEFAULT_GAMEPAD_MAP };
  const monitor = gamepadMonitor(snap, map, { deadzone: 0.45, lang: 'en' });
  assert.deepEqual(monitor.dirs, ['right']);
  assert.match(monitor.text, /Pressed: A, Start/);
  assert.match(monitor.text, /Stick: 0.90 \/ 0.20 \(deadzone 0.45\) · right/);
  const neutral = gamepadMonitor({ ...snap, buttons: new Array(16).fill(0), axes: [0, 0] }, map, { lang: 'en' });
  assert.match(neutral.text, /neutral/);
});
