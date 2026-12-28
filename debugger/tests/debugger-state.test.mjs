import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  DEBUGGER_STATE_KEY,
  DEBUGGER_TAB_OPTIONS,
  DEBUGGER_TAB_DEFAULTS,
  defaultDebuggerState,
  sanitizeDebuggerState,
  loadDebuggerState,
  saveDebuggerState,
  resetDebuggerState,
} from '../src/debugger-state.js';

function fakeStorage() {
  const map = new Map();
  return {
    map,
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(String(key), String(value)); },
    removeItem(key) { map.delete(key); },
  };
}

test('round 47: debugger state defaults cover every system tab list', () => {
  const state = defaultDebuggerState();
  assert.equal(state.version, 1);
  assert.deepEqual(state.tabs, {
    nes: 'nametable', gb: 'tilemap', sms: 'vram', psx: 'state',
  });
  assert.deepEqual({ ...DEBUGGER_TAB_DEFAULTS }, state.tabs);
  for (const system of ['nes', 'gb', 'sms', 'psx']) {
    assert.ok(DEBUGGER_TAB_OPTIONS[system].includes(state.tabs[system]), `${system} default is a valid tab`);
  }
  assert.equal(DEBUGGER_TAB_OPTIONS.nes.includes('apumixer'), true);
  assert.equal(DEBUGGER_TAB_OPTIONS.sms.includes('psg'), true);
  assert.equal(DEBUGGER_TAB_OPTIONS.psx.length, 18);
});

test('round 47: debugger tabs survive save and load; invalid data falls back to defaults', () => {
  const storage = fakeStorage();
  const saved = saveDebuggerState({
    version: 1,
    tabs: { nes: 'apumixer', gb: 'audio', sms: 'psg', psx: 'gte' },
  }, storage);
  assert.deepEqual(saved.tabs, { nes: 'apumixer', gb: 'audio', sms: 'psg', psx: 'gte' });
  assert.equal(storage.map.has(DEBUGGER_STATE_KEY), true);
  assert.deepEqual(loadDebuggerState(storage).tabs, { nes: 'apumixer', gb: 'audio', sms: 'psg', psx: 'gte' });

  // Only valid tab IDs are kept; unknown systems/tabs stay at their defaults.
  assert.deepEqual(sanitizeDebuggerState({
    tabs: { nes: 'nope', gb: 'audio', sms: 7, psx: 'cache', extra: 'x' },
  }).tabs, { nes: 'nametable', gb: 'audio', sms: 'vram', psx: 'cache' });
  assert.deepEqual(sanitizeDebuggerState(null).tabs, DEBUGGER_TAB_DEFAULTS);
  assert.deepEqual(sanitizeDebuggerState({ tabs: [] }).tabs, DEBUGGER_TAB_DEFAULTS);

  storage.setItem(DEBUGGER_STATE_KEY, '{broken');
  assert.deepEqual(loadDebuggerState(storage).tabs, DEBUGGER_TAB_DEFAULTS, 'corrupt JSON falls back');
  storage.setItem(DEBUGGER_STATE_KEY, JSON.stringify({ tabs: { nes: 'system', gb: 'system', sms: 'system', psx: 'system' } }));
  const loaded = loadDebuggerState(storage);
  assert.deepEqual(loaded.tabs, { nes: 'system', gb: 'system', sms: 'system', psx: 'system' });
});

test('round 47: reset removes the localStorage key and returns defaults', () => {
  const storage = fakeStorage();
  saveDebuggerState({ tabs: { nes: 'system', gb: 'lcd', sms: 'system', psx: 'system' } }, storage);
  const fresh = resetDebuggerState(storage);
  assert.deepEqual(fresh, defaultDebuggerState());
  assert.equal(storage.map.has(DEBUGGER_STATE_KEY), false);
  assert.deepEqual(loadDebuggerState(storage).tabs, DEBUGGER_TAB_DEFAULTS);

  // Missing/blocked storage must never throw.
  const blocked = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
    removeItem() { throw new Error('blocked'); },
  };
  assert.deepEqual(loadDebuggerState(blocked), defaultDebuggerState());
  assert.deepEqual(saveDebuggerState({ tabs: { nes: 'system' } }, blocked).tabs.nes, 'system');
  assert.deepEqual(resetDebuggerState(blocked), defaultDebuggerState());
});

test('round 47: debugger panel wires stored tabs and the reset-settings button', () => {
  const panel = readFileSync(new URL('../src/debugger-panel.js', import.meta.url), 'utf8');
  for (const term of ['loadDebuggerState', 'saveDebuggerState', 'resetDebuggerState', '_rememberTabs', 'resetSettings', 'data-dbg-reset-settings']) {
    assert.ok(panel.includes(term), `debugger panel uses ${term}`);
  }
  const css = readFileSync(new URL('../src/debugger.css', import.meta.url), 'utf8');
  assert.match(css, /\.dbg-iconbtn\[data-dbg-reset-settings\] \{[^}]*width: 44px;[^}]*height: 44px/);
  const app = readFileSync(new URL('../../frontend/src/app.js', import.meta.url), 'utf8');
  assert.match(app, /onResetSettings: \(\) => this\._handleDebuggerSettingsReset\(\)/);
  assert.match(app, /_handleDebuggerSettingsReset\(\) \{[^}]*smsFm: false/s);
  assert.ok(app.includes("'debugger.resetToast'"), 'reset toast key is shown');
});


test('round 48: debugger state accepts the NES timing tab and the panel wires the VDP/Timing views', () => {
  assert.ok(DEBUGGER_TAB_OPTIONS.nes.includes('timing'));
  assert.ok(DEBUGGER_TAB_OPTIONS.nes.includes('system'));
  const stored = sanitizeDebuggerState({ tabs: { nes: 'timing', sms: 'registers' } });
  assert.equal(stored.tabs.nes, 'timing');
  assert.equal(stored.tabs.sms, 'registers');
  const panel = readFileSync(new URL('../src/debugger-panel.js', import.meta.url), 'utf8');
  for (const term of [
    'data-dbg-gfx-tab="timing"', 'data-dbg-gfx-pane="timing"', 'data-dbg-nes-timing', 'data-dbg-nes-sprite0',
    'data-dbg-sms-vdp-named', 'data-dbg-sms-tab="registers" aria-selected="false">VDP<', 'smsVdpNamedRows', 'nesTimingRows', 'nesSprite0Rows',
  ]) {
    assert.ok(panel.includes(term), `panel includes ${term}`);
  }
  const css = readFileSync(new URL('../src/debugger.css', import.meta.url), 'utf8');
  assert.match(css, /\.dbg-tab \{[^}]*min-height: 32px/s);
  assert.match(css, /\.dbg-seg-btn \{[^}]*min-height: 32px/s);
  assert.match(css, /\.dbg-btn \{[^}]*height: 32px/s);
  assert.match(css, /\.dbg-iconbtn \{[^}]*width: 32px;[^}]*height: 32px/s);
  assert.match(css, /\.dbg-bp-toggle \{[^}]*width: 32px;[^}]*height: 32px/s);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /\.dbg button:focus-visible/);
});
