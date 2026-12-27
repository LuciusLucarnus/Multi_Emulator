import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { bytesToBase64, base64ToBytes, fnv1a32, hashHex } from '../src/bytes.js';
import { SYSTEMS, PHASES, SYSTEMS_BY_ID, DEFAULT_SYSTEM_ID, findSystem, allRomExtensions, detectSystemByFilename, resolveRomSystem } from '../src/systems.js';
import { defaultSettings, sanitizeSettings, sanitizeLastRom, sanitizeFavorites, SettingsStore } from '../src/settings.js';
import { DEFAULT_KEYMAP, DEFAULT_GAMEPAD_MAP } from '../src/input.js';
import { AudioEngine } from '../src/audio.js';
import { createMemoryStorage, getBrowserStorage } from '../src/storage.js';
import { aspectLabel, parLabel, displayAspect } from '../src/display.js';
import { coreIdForSystem, hasRealCore, CORE_FACTORIES, createCore } from '../src/core-registry.js';

// ------------------------------------------------------------------ bytes

test('base64 helpers round-trip arbitrary byte lengths', () => {
  for (const length of [0, 1, 2, 3, 4, 5, 31, 32, 100, 255, 1024]) {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i++) bytes[i] = (i * 37 + 11) & 0xff;
    const encoded = bytesToBase64(bytes);
    assert.equal(encoded, Buffer.from(bytes).toString('base64'), `length ${length}`);
    assert.deepEqual(base64ToBytes(encoded), bytes);
  }
  const all = new Uint8Array(256);
  for (let i = 0; i < 256; i++) all[i] = i;
  assert.deepEqual(base64ToBytes(bytesToBase64(all)), all);
  assert.deepEqual(base64ToBytes(' SGVs\nbG8= '), new TextEncoder().encode('Hello'));
});

test('base64 decoder rejects malformed input', () => {
  assert.throws(() => base64ToBytes(null), /string/);
  assert.throws(() => base64ToBytes(123), /string/);
  assert.throws(() => base64ToBytes('abc'), /Invalid base64/);
  assert.throws(() => base64ToBytes('ab!d'), /Invalid base64/);
  assert.throws(() => base64ToBytes('===='), /Invalid base64/);
});

test('fnv1a32 hashes deterministically and hashHex pads to 8 digits', () => {
  const enc = new TextEncoder();
  assert.equal(fnv1a32(enc.encode('hello')), 0x4f9f2cab);
  assert.equal(fnv1a32(new Uint8Array(0)), 0x811c9dc5);
  assert.notEqual(fnv1a32(enc.encode('hello')), fnv1a32(enc.encode('hellp')));
  assert.equal(hashHex(0x0a0b0c0d), '0A0B0C0D');
  assert.equal(hashHex(0x4f9f2cab), '4F9F2CAB');
  assert.equal(hashHex(1), '00000001');
});

// ------------------------------------------------------------------ systems

test('system catalogue is consistent', () => {
  assert.equal(SYSTEMS.length, 20);
  assert.equal(SYSTEMS_BY_ID.size, 20);
  assert.equal(DEFAULT_SYSTEM_ID, 'nes');
  const ids = new Set();
  const names = new Set();
  const phasesSeen = new Set();
  for (const s of SYSTEMS) {
    assert.equal(ids.has(s.id), false, `duplicate id ${s.id}`);
    ids.add(s.id);
    assert.equal(names.has(s.name), false);
    names.add(s.name);
    phasesSeen.add(s.phase);
    assert.ok(PHASES.some((p) => p.id === s.phase));
    assert.equal(SYSTEMS_BY_ID.get(s.id), s);
    assert.ok(s.shortName.length > 0 && s.shortName.length <= 8);
    assert.ok(Number.isInteger(s.screen.width) && s.screen.width > 0);
    assert.ok(Number.isInteger(s.screen.height) && s.screen.height > 0);
    const par = s.screen.pixelAspect;
    assert.ok(Array.isArray(par) && par.length === 2 && par[0] > 0 && par[1] > 0);
    assert.ok(s.fps > 50 && s.fps < 70);
    for (const ext of s.extensions) assert.match(ext, /^\.[a-z0-9]+$/);
    assert.match(parLabel(s.screen), /^\d+:\d+$/);
    assert.match(aspectLabel(s.screen), /^\d+:\d+$/);
    assert.ok(displayAspect(s.screen) > 1 && displayAspect(s.screen) < 2);
  }
  assert.deepEqual([...phasesSeen].sort(), [1, 2, 3, 4]);
  assert.deepEqual(PHASES.map((p) => p.id), [1, 2, 3, 4]);
  assert.equal(findSystem('nes').name, 'Nintendo Entertainment System');
  assert.equal(findSystem('gb').shortName, 'GB');
  assert.equal(findSystem('gb').name, 'Game Boy');
  assert.deepEqual(findSystem('gb').extensions, ['.gb']);
  assert.equal(findSystem('gbc').shortName, 'GBC');
  assert.equal(findSystem('gbc').name, 'Game Boy Color');
  assert.deepEqual(findSystem('gbc').extensions, ['.gbc']);
  assert.equal(findSystem('sms').shortName, 'SMS');
  assert.equal(findSystem('sms').name, 'Sega Master System');
  assert.deepEqual(findSystem('sms').extensions, ['.sms']);
  assert.equal(findSystem('sms').screen.width, 256);
  assert.equal(findSystem('sms').screen.height, 192);
  assert.equal(findSystem('gg').shortName, 'GG');
  assert.equal(findSystem('gg').name, 'Sega Game Gear');
  assert.deepEqual(findSystem('gg').extensions, ['.gg']);
  assert.equal(findSystem('gg').screen.width, 160);
  assert.equal(findSystem('gg').screen.height, 144);
  assert.equal(findSystem('does-not-exist'), undefined);
});

test('allRomExtensions lists every declared extension sorted and unique', () => {
  const exts = allRomExtensions();
  assert.equal(new Set(exts).size, exts.length);
  assert.deepEqual(exts, [...exts].sort());
  for (const expected of ['.nes', '.gb', '.gbc', '.gba', '.sfc', '.smc', '.z64', '.nds', '.xex']) {
    assert.ok(exts.includes(expected), `missing ${expected}`);
  }
});

test('resolveRomSystem upgrades CGB-flagged .gb images to GBC and leaves DMG or other systems alone', () => {
  const gb = findSystem('gb');
  const cgbRom = new Uint8Array(0x150);
  cgbRom[0x143] = 0x80;
  assert.equal(resolveRomSystem(gb, cgbRom).id, 'gbc');
  const onlyCgbRom = new Uint8Array(0x150);
  onlyCgbRom[0x143] = 0xc0; // CGB-only cartridge
  assert.equal(resolveRomSystem(gb, onlyCgbRom).id, 'gbc');
  const dmgRom = new Uint8Array(0x150);
  dmgRom[0x143] = 0x00;
  assert.equal(resolveRomSystem(gb, dmgRom).id, 'gb');
  assert.equal(resolveRomSystem(gb, new Uint8Array(0x100)).id, 'gb');
  assert.equal(resolveRomSystem(gb, null).id, 'gb');
  assert.equal(resolveRomSystem(findSystem('sms'), cgbRom).id, 'sms');
});

test('detectSystemByFilename maps unambiguous extensions and ignores ambiguous ones', () => {
  const cases = [
    ['Super Mario.nes', 'nes'],
    ['game.UNF', 'nes'],
    ['tetris.gb', 'gb'],
    ['link.gbc', 'gbc'],
    ['sonic.sms', 'sms'],
    ['pocket.gg', 'gg'],
    ['chrono.sfc', 'snes'],
    ['mario.smc', 'snes'],
    ['advance.gba', 'gba'],
    ['comix.md', 'md'],
    ['comix.gen', 'md'],
    ['comix.smd', 'md'],
    ['mario64.z64', 'n64'],
    ['mario64.v64', 'n64'],
    ['shenmue.gdi', 'dc'],
    ['crazy.cdi', 'dc'],
    ['metroid.gcm', 'gc'],
    ['halo.xiso', 'xbox'],
    ['lumines.cso', 'psp'],
    ['mario.nds', 'nds'],
    ['wii.wbfs', 'wii'],
    ['dlc.xex', 'x360'],
    ['final.psx', 'ps1'],
    ['final.pbp', null],
    ['game.bin', null],
    ['game.iso', null],
    ['game.cue', null],
    ['folder/game.', null],
    ['noextension', null],
    ['', null],
    [null, null],
    ['archive.nes.zip', null],
  ];
  for (const [name, expected] of cases) {
    assert.equal(detectSystemByFilename(name), expected, `for ${name}`);
  }
});

// ------------------------------------------------------------------ settings

test('defaultSettings and sanitizeSettings merge and validate values', () => {
  const base = defaultSettings();
  assert.equal(base.system, 'nes');
  assert.equal(base.sgb, true);
  assert.equal(base.volume, 0.7);
  assert.equal(base.muted, false);
  assert.equal(base.debuggerOpen, null);
  assert.equal(base.lastRom, null);
  assert.equal(base.slot, 0);
  assert.equal(base.pal, false);
  assert.equal(base.sms1Quirks, false);
  assert.equal(base.smsFm, false, 'SMS FM add-on is off by default');
  assert.equal(base.lcdGhosting, false);
  assert.equal(base.ghostStrength, 0.25);
  assert.equal(base.threeDGlasses, false);
  assert.equal(base.lightgunEnabled, false);
  assert.equal(base.lightgunX, 120);
  assert.equal(base.lightgunY, 80);
  assert.equal(base.gbColorCorrection, false);
  assert.equal(base.linkCableDelay, 0);
  assert.deepEqual(base.keyMap, { ...DEFAULT_KEYMAP });
  assert.deepEqual(base.padMap, { ...DEFAULT_GAMEPAD_MAP });
  // Mutating a returned object does not affect the next call.
  base.keyMap.a = 'KeyQ';
  base.slot = 3;
  assert.equal(defaultSettings().keyMap.a, 'KeyX');
  assert.equal(defaultSettings().slot, 0);

  assert.deepEqual(sanitizeSettings(null), defaultSettings());
  assert.deepEqual(sanitizeSettings('nope'), defaultSettings());
  assert.deepEqual(sanitizeSettings(42), defaultSettings());

  const clean = sanitizeSettings({
    system: 'gb',
    sgb: false,
    volume: 0.25,
    muted: true,
    debuggerOpen: true,
    slot: 2,
    pal: true,
    sms1Quirks: true,
    smsFm: true,
    lcdGhosting: true,
    ghostStrength: 0.4,
    threeDGlasses: true,
    lightgunEnabled: true,
    lightgunX: 200,
    lightgunY: 150,
    gbColorCorrection: true,
    linkCableDelay: 512,
    keyMap: { a: 'KeyK' },
    padMap: { a: 7 },
    unknownField: 'ignored',
  });
  assert.equal(clean.system, 'gb');
  assert.equal(clean.volume, 0.25);
  assert.equal(clean.muted, true);
  assert.equal(clean.debuggerOpen, true);
  assert.equal(clean.slot, 2);
  assert.equal(clean.pal, true);
  assert.equal(clean.sms1Quirks, true);
  assert.equal(clean.smsFm, true);
  assert.equal(clean.lcdGhosting, true);
  assert.equal(clean.ghostStrength, 0.4);
  assert.equal(clean.threeDGlasses, true);
  assert.equal(clean.lightgunEnabled, true);
  assert.equal(clean.lightgunX, 200);
  assert.equal(clean.lightgunY, 150);
  assert.equal(clean.gbColorCorrection, true);
  assert.equal(clean.sgb, false);
  assert.equal(clean.linkCableDelay, 512);
  assert.equal(clean.keyMap.a, 'KeyK');
  assert.equal(clean.keyMap.b, 'KeyZ');
  assert.equal(clean.padMap.a, 7);
  assert.equal(clean.padMap.b, 1);
  assert.equal('unknownField' in clean, false);

  const bad = sanitizeSettings({ system: 'sega32x', volume: 99, muted: 'yes', debuggerOpen: 'x', slot: 9, keyMap: 'x', padMap: [] });
  assert.equal(bad.system, 'nes');
  assert.equal(bad.volume, 1);
  assert.equal(bad.muted, false);
  assert.equal(bad.debuggerOpen, null);
  assert.equal(bad.slot, 0);
  assert.equal(bad.keyMap.a, 'KeyX');
  assert.equal(bad.padMap.a, 0);

  assert.equal(sanitizeSettings({ volume: -3 }).volume, 0);
  assert.equal(sanitizeSettings({ volume: Number.NaN }).volume, 0.7);
  assert.equal(sanitizeSettings({ slot: 4 }).slot, 0);
  assert.equal(sanitizeSettings({ slot: 3 }).slot, 3);
  assert.equal(sanitizeSettings({ system: '__proto__' }).system, 'nes');

  // Console options: wrong types fall back to defaults, numbers clamp/validate.
  const badOpts = sanitizeSettings({
    pal: 'yes', sms1Quirks: 1, smsFm: 'yes', lcdGhosting: 'x', ghostStrength: 2, threeDGlasses: 0,
    lightgunEnabled: 'x', lightgunX: 300, lightgunY: -5, gbColorCorrection: 'y',
  });
  assert.equal(badOpts.pal, false);
  assert.equal(badOpts.sms1Quirks, false);
  assert.equal(badOpts.smsFm, false);
  assert.equal(badOpts.lcdGhosting, false);
  assert.equal(sanitizeSettings({ smsFm: true }).smsFm, true);
  assert.equal(badOpts.ghostStrength, 1);
  assert.equal(badOpts.threeDGlasses, false);
  assert.equal(badOpts.lightgunEnabled, false);
  assert.equal(badOpts.lightgunX, 120);
  assert.equal(badOpts.lightgunY, 80);
  assert.equal(badOpts.gbColorCorrection, false);
  assert.equal(sanitizeSettings({ sgb: 'yes' }).sgb, true);
  assert.equal(sanitizeSettings({ sgb: false }).sgb, false);
  assert.equal(sanitizeSettings({ ghostStrength: -1 }).ghostStrength, 0);
  assert.equal(sanitizeSettings({ ghostStrength: Number.NaN }).ghostStrength, 0.25);
  // Link cable delay: 0..65535 T-cycles, wrong types fall back to 0.
  assert.equal(sanitizeSettings({ linkCableDelay: 64 }).linkCableDelay, 64);
  assert.equal(sanitizeSettings({ linkCableDelay: 100000 }).linkCableDelay, 65535);
  assert.equal(sanitizeSettings({ linkCableDelay: -5 }).linkCableDelay, 0);
  assert.equal(sanitizeSettings({ linkCableDelay: 'fast' }).linkCableDelay, 0);
  assert.equal(sanitizeSettings({ linkCableDelay: Number.NaN }).linkCableDelay, 0);
  assert.equal(sanitizeSettings({ linkCableDelay: 12.7 }).linkCableDelay, 13);
  // Round 47: picker filter choices (system/accuracy/topic/R50) persist in settings.
  const pickerDefaults = defaultSettings();
  assert.equal(pickerDefaults.pickerFilter, 'all');
  assert.equal(pickerDefaults.pickerAccuracy, 'all');
  assert.equal(pickerDefaults.pickerTopic, 'all');
  assert.equal(pickerDefaults.pickerIncludeRound50, true);
  const savedPicker = sanitizeSettings({
    pickerFilter: 'sms', pickerAccuracy: 'partial', pickerTopic: 'mmc5', pickerIncludeRound50: false,
  });
  assert.equal(savedPicker.pickerFilter, 'sms');
  assert.equal(savedPicker.pickerAccuracy, 'partial');
  assert.equal(savedPicker.pickerTopic, 'mmc5');
  assert.equal(savedPicker.pickerIncludeRound50, false);
  const badPicker = sanitizeSettings({ pickerFilter: 'nope', pickerAccuracy: 'x', pickerTopic: 'nope', pickerIncludeRound50: 'yes' });
  assert.equal(badPicker.pickerFilter, 'all');
  assert.equal(badPicker.pickerAccuracy, 'all');
  assert.equal(badPicker.pickerTopic, 'all');
  assert.equal(badPicker.pickerIncludeRound50, true);
  assert.equal(sanitizeSettings({ pickerTopic: 'gte' }).pickerTopic, 'gte');
});

test('round 23: last ROM entry is validated and survives a store round trip', () => {
  assert.equal(sanitizeLastRom(null), null);
  assert.equal(sanitizeLastRom('x'), null);
  assert.equal(sanitizeLastRom({ kind: 'test', system: 'nes' }), null);
  assert.equal(sanitizeLastRom({ kind: 'test', system: 'sega32x', name: 'a.nes', file: 'a.nes' }), null);
  assert.equal(sanitizeLastRom({ kind: 'demo', system: 'nes', name: 'a.nes' }), null);
  assert.equal(sanitizeLastRom({ kind: 'test', system: 'nes', name: 'a.nes' }), null);
  assert.deepEqual(sanitizeLastRom({ kind: 'test', system: 'nes', name: '../runs/a.nes', file: 'a.nes' }), {
    kind: 'test', system: 'nes', name: 'a.nes', file: 'a.nes',
  });
  assert.deepEqual(sanitizeLastRom({ kind: 'file', system: 'gbc', name: 'my.gbc', file: 'ignored.gbc' }), {
    kind: 'file', system: 'gbc', name: 'my.gbc',
  });
  assert.equal(sanitizeSettings({ lastRom: { kind: 'test', system: 'nes', name: 'x.nes', file: 'x.nes' } }).lastRom.file, 'x.nes');
  assert.equal(sanitizeSettings({ lastRom: { kind: 'nope' } }).lastRom, null);

  const storage = createMemoryStorage();
  const store = new SettingsStore(storage);
  const entry = { kind: 'test', system: 'nes', name: 'polycore-mapper115.nes', file: 'polycore-mapper115.nes' };
  store.update({ lastRom: entry });
  assert.deepEqual(new SettingsStore(storage).get().lastRom, entry);
  const snapshot = store.get();
  snapshot.lastRom.name = 'changed.nes';
  assert.equal(store.get().lastRom.name, 'polycore-mapper115.nes');
  assert.equal(store.reset().lastRom, null);
});

test('round 24: favourites are sanitized and survive a store round trip', () => {
  assert.deepEqual(sanitizeFavorites(null), []);
  assert.deepEqual(sanitizeFavorites('x'), []);
  assert.deepEqual(
    sanitizeFavorites([' a.nes ', 'a.nes', '', 7, 'b.nes', 'x'.repeat(300)]),
    ['a.nes', 'b.nes', 'x'.repeat(200)],
  );
  assert.deepEqual(defaultSettings().favorites, []);
  assert.deepEqual(sanitizeSettings({ favorites: ['a.nes', 'a.nes', 3] }).favorites, ['a.nes']);
  const storage = createMemoryStorage();
  const store = new SettingsStore(storage);
  store.update({ favorites: ['polycore-vrc7b.nes', 'gb/dmg_basic.gb'] });
  assert.deepEqual(new SettingsStore(storage).get().favorites, ['polycore-vrc7b.nes', 'gb/dmg_basic.gb']);
  const snapshot = store.get();
  snapshot.favorites.push('changed.nes');
  assert.deepEqual(store.get().favorites, ['polycore-vrc7b.nes', 'gb/dmg_basic.gb']);
  assert.deepEqual(store.reset().favorites, []);
});

test('SettingsStore persists updates, survives corrupt data and blocked storage', () => {
  const storage = createMemoryStorage();
  const store = new SettingsStore(storage);
  assert.deepEqual(store.get(), defaultSettings());

  const updated = store.update({ system: 'snes', volume: 0.4, slot: 2 });
  assert.equal(updated.system, 'snes');
  assert.equal(updated.volume, 0.4);
  assert.equal(updated.slot, 2);

  // A fresh store instance reads the persisted JSON.
  const again = new SettingsStore(storage);
  assert.equal(again.get().system, 'snes');
  assert.equal(again.get().volume, 0.4);
  assert.equal(again.get().slot, 2);

  // Updates merge key maps deeply through sanitizeSettings.
  const withKeys = store.update({ keyMap: { ...store.get().keyMap, a: 'KeyM' }, padMap: { ...store.get().padMap, b: 6 } });
  assert.equal(withKeys.keyMap.a, 'KeyM');
  assert.equal(withKeys.keyMap.x, 'KeyS'); // untouched entries kept
  assert.equal(withKeys.padMap.b, 6);

  // Snapshot copies are detached from the store.
  const snapshot = store.get();
  snapshot.keyMap.a = 'KeyQ';
  snapshot.padMap.b = 1;
  assert.equal(store.get().keyMap.a, 'KeyM');
  assert.equal(store.get().padMap.b, 6);

  // reset() restores defaults and persists them.
  const reset = store.reset();
  assert.equal(reset.system, 'nes');
  assert.equal(new SettingsStore(storage).get().system, 'nes');

  // Corrupt JSON falls back to defaults.
  storage.setItem('polycore.v1.settings', '{broken');
  assert.deepEqual(new SettingsStore(storage).get(), defaultSettings());

  // Blocked storage: reads throw, writes throw, but the store still works in memory.
  const blocked = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('blocked');
    },
  };
  const memoryStore = new SettingsStore(blocked);
  assert.equal(memoryStore.get().system, 'nes');
  assert.equal(memoryStore.update({ system: 'gba' }).system, 'gba');
  assert.equal(memoryStore.get().system, 'gba');

  // Custom key
  const custom = new SettingsStore(createMemoryStorage(), 'my-key');
  custom.update({ muted: true });
  assert.equal(custom.storage.getItem('my-key').includes('"muted":true'), true);
});

// ------------------------------------------------------------------ storage

test('memory storage behaves like localStorage and browser storage falls back cleanly', () => {
  const s = createMemoryStorage();
  assert.equal(s.length, 0);
  assert.equal(s.getItem('a'), null);
  s.setItem('a', 1);
  s.setItem('b', 'two');
  assert.equal(s.getItem('a'), '1');
  assert.equal(s.length, 2);
  assert.equal(s.key(0), 'a');
  assert.equal(s.key(5), null);
  s.removeItem('a');
  assert.equal(s.getItem('a'), null);
  s.clear();
  assert.equal(s.length, 0);

  const fallback = getBrowserStorage(); // Node has no window.localStorage
  fallback.setItem('x', 'y');
  assert.equal(fallback.getItem('x'), 'y');
});

// ------------------------------------------------------------------ audio engine

class FakeParam {
  constructor(value) {
    this.value = value;
    this.calls = [];
  }

  setTargetAtTime(value, time, constant) {
    this.value = value;
    this.calls.push([value, time, constant]);
  }
}

class FakeCtx {
  constructor({ resumeState = 'running' } = {}) {
    this.state = 'suspended';
    this.resumeState = resumeState;
    this.currentTime = 1;
    this.baseLatency = 0;
    this.outputLatency = 0;
    this.destination = { name: 'destination' };
    this.gains = [];
    this.sources = [];
    this.buffers = [];
  }

  createGain() {
    const ctx = this;
    const node = {
      gain: new FakeParam(1),
      connected: null,
      connect(dest) {
        this.connected = dest;
        return dest;
      },
    };
    this.gains.push(node);
    return node;
  }

  createBuffer(channels, length, sampleRate) {
    const channelData = Array.from({ length: channels }, () => new Float32Array(length));
    const buffer = {
      channels,
      length,
      sampleRate,
      data: channelData[0],
      channelData,
      copyToChannel(src, channel) {
        assert.ok(channel >= 0 && channel < channels, `channel ${channel} of ${channels}`);
        channelData[channel].set(src);
      },
      getChannelData(channel = 0) {
        return channelData[channel];
      },
    };
    this.buffers.push(buffer);
    return buffer;
  }

  createBufferSource() {
    const ctx = this;
    const source = {
      buffer: null,
      connected: null,
      startedAt: null,
      stopped: false,
      disconnected: false,
      onended: null,
      connect(dest) {
        this.connected = dest;
        return dest;
      },
      start(when) {
        this.startedAt = when;
      },
      stop() {
        this.stopped = true;
      },
      disconnect() {
        this.disconnected = true;
      },
    };
    this.sources.push(source);
    return source;
  }

  async resume() {
    this.state = this.resumeState;
  }
}

test('AudioEngine applies volume and mute through a gain node', async () => {
  let ctx = null;
  const engine = new AudioEngine({ volume: 0.5, muted: false, createContext: () => { ctx = new FakeCtx(); return ctx; } });
  assert.equal(engine.running, false);
  assert.equal(engine.gainValue, 0.5);
  assert.equal(engine.push(new Float32Array(8)), false); // no context yet

  assert.equal(await engine.unlock(), true);
  assert.equal(engine.running, true);
  assert.equal(ctx.gains.length, 1);
  assert.equal(ctx.gains[0].connected, ctx.destination);
  assert.equal(ctx.gains[0].gain.value, 0.5);
  assert.equal(engine.push(null), false);
  assert.equal(engine.push(new Float32Array(0)), false);

  assert.equal(engine.setVolume(0.25), 0.25);
  assert.equal(ctx.gains[0].gain.value, 0.25);
  assert.equal(engine.setVolume(2), 1);
  assert.equal(engine.setVolume(-1), 0);
  assert.equal(engine.setVolume(0.8), 0.8);

  assert.equal(engine.setMuted(true), true);
  assert.equal(ctx.gains[0].gain.value, 0);
  assert.equal(engine.gainValue, 0);
  assert.equal(engine.setMuted(false), false);
  assert.equal(ctx.gains[0].gain.value, 0.8);

  // A second unlock reuses the existing context.
  assert.equal(await engine.unlock(), true);
  assert.equal(ctx.gains.length, 1);
});

test('AudioEngine queues sample blocks in order and flushes on demand', async () => {
  let ctx = null;
  const engine = new AudioEngine({ volume: 1, muted: false, createContext: () => { ctx = new FakeCtx(); return ctx; } });
  await engine.unlock();
  ctx.currentTime = 1;

  const a = new Float32Array([0.1, 0.2, 0.3, 0.4]);
  const b = new Float32Array([-0.5, 0.5]);
  assert.equal(engine.push(a, 48000), true);
  assert.equal(ctx.sources.length, 1);
  assert.equal(ctx.sources[0].buffer.length, 4);
  assert.equal(ctx.sources[0].buffer.sampleRate, 48000);
  assert.deepEqual([...ctx.sources[0].buffer.data], [0.1, 0.2, 0.3, 0.4].map((v) => Math.fround(v)));
  assert.equal(ctx.sources[0].connected, ctx.gains[0]);
  // First block starts 60 ms in the future to build a small jitter buffer.
  assert.equal(ctx.sources[0].startedAt, 1.06);

  assert.equal(engine.push(b, 48000), true);
  assert.equal(ctx.sources.length, 2);
  assert.ok(Math.abs(ctx.sources[1].startedAt - (1.06 + 4 / 48000)) < 1e-9);

  // After a long stall the scheduler drops the backlog instead of drifting.
  ctx.currentTime = 5;
  assert.equal(engine.push(b, 48000), true);
  assert.equal(ctx.sources[2].startedAt, 5.06);

  engine.flush();
  assert.equal(ctx.sources.every((s) => s.stopped), true);
  engine.flush(); // idempotent
  engine.push(b, 48000);
  assert.equal(ctx.sources[3].startedAt, 5.06); // nextTime was reset by flush

  // onended removes the source from the active set.
  ctx.sources[3].onended?.();
  engine.flush();
  assert.equal(ctx.sources[3].disconnected, true);
});

test('AudioEngine.pushStereo schedules separate left and right channels', async () => {
  let ctx = null;
  const engine = new AudioEngine({ volume: 1, muted: false, createContext: () => { ctx = new FakeCtx(); return ctx; } });
  assert.equal(engine.pushStereo(new Float32Array([0.1]), new Float32Array([0.2])), false, 'no context yet');
  await engine.unlock();
  ctx.currentTime = 1;
  const left = new Float32Array([0.1, -0.2, 0.3]);
  const right = new Float32Array([0.4, 0.5, -0.6]);
  assert.equal(engine.pushStereo(left, right, 48000), true);
  assert.equal(ctx.sources.length, 1);
  const buffer = ctx.sources[0].buffer;
  assert.equal(buffer.channels, 2);
  assert.equal(buffer.length, 3);
  assert.equal(buffer.sampleRate, 48000);
  assert.deepEqual([...buffer.getChannelData(0)], [...left].map((v) => Math.fround(v)));
  assert.deepEqual([...buffer.getChannelData(1)], [...right].map((v) => Math.fround(v)));
  assert.equal(ctx.sources[0].startedAt, 1.06);
  // Invalid stereo blocks are rejected without scheduling a source.
  assert.equal(engine.pushStereo(left, new Float32Array(2), 48000), false);
  assert.equal(engine.pushStereo(null, right, 48000), false);
  assert.equal(engine.pushStereo(new Float32Array(0), new Float32Array(0), 48000), false);
  assert.equal(ctx.sources.length, 1);
});

test('AudioEngine compensates output latency and records Peak/RMS of each block', async () => {
  let ctx = null;
  const engine = new AudioEngine({ volume: 1, muted: false, createContext: () => { ctx = new FakeCtx(); return ctx; } });
  assert.equal(engine.outputLatency, 0);
  assert.equal(engine.leadTime, 0.06);
  assert.equal(engine.lastPeak, 0);
  assert.equal(engine.lastRms, 0);
  await engine.unlock();
  ctx.currentTime = 1;
  ctx.baseLatency = 0.02;
  ctx.outputLatency = 0.03;
  assert.ok(Math.abs(engine.outputLatency - 0.05) < 1e-9);
  assert.ok(Math.abs(engine.leadTime - 0.01) < 1e-9);

  const block = new Float32Array([0.5, -0.5, 0.25, 0]);
  assert.equal(engine.push(block, 48000), true);
  assert.ok(Math.abs(ctx.sources[0].startedAt - 1.01) < 1e-9, '60 ms lead minus 50 ms output latency');
  assert.ok(Math.abs(engine.lastPeak - 0.5) < 1e-9);
  assert.ok(Math.abs(engine.lastRms - 0.375) < 1e-6);

  // A second block scheduled in the same instant continues seamlessly.
  assert.equal(engine.push(new Float32Array([0.25, 0.25]), 48000), true);
  assert.ok(ctx.sources[1].startedAt > ctx.sources[0].startedAt);
  assert.ok(Math.abs(engine.lastPeak - 0.25) < 1e-9);

  // Stereo blocks analyse both channels and keep the same latency-compensated lead.
  ctx.currentTime = 2;
  assert.equal(engine.pushStereo(new Float32Array([0.2, -0.2]), new Float32Array([0.4, -0.4]), 48000), true);
  assert.ok(Math.abs(ctx.sources[2].startedAt - 2.01) < 1e-9);
  assert.ok(Math.abs(engine.lastPeak - 0.4) < 1e-6);
  assert.ok(Math.abs(engine.lastRms - Math.sqrt(0.1)) < 1e-6);

  // Very high reported latency never schedules in the past; a stall resets the queue.
  ctx.currentTime = 3;
  ctx.baseLatency = 0.4;
  ctx.outputLatency = 0.3;
  assert.equal(engine.outputLatency, 0.5, 'latency clamped to 500 ms');
  assert.equal(engine.leadTime, 0.01, 'lead never drops below 10 ms');
  assert.equal(engine.push(new Float32Array([0.1]), 48000), true);
  assert.ok(Math.abs(ctx.sources[3].startedAt - 3.01) < 1e-9);
  ctx.currentTime = 9;
  assert.equal(engine.push(new Float32Array([0.1]), 48000), true);
  assert.ok(Math.abs(ctx.sources[4].startedAt - 9.01) < 1e-9, 'stall drops the backlog and re-arms');

  // Flush clears both the queue and the displayed level.
  engine.flush();
  assert.equal(engine.lastPeak, 0);
  assert.equal(engine.lastRms, 0);

  // Blocks are analysed even before the context is unlocked (the meter shows
  // that the core produces signal while the browser still waits for a gesture).
  const locked = new AudioEngine({ createContext: () => null });
  assert.equal(locked.push(new Float32Array([0.75, 0.75])), false);
  assert.equal(locked.lastPeak, 0.75);
  assert.equal(locked.lastRms, 0.75);
  assert.equal(locked.push(null), false);
  assert.equal(locked.lastPeak, 0.75);
});

test('AudioEngine respects browser autoplay rules and missing AudioContext', async () => {
  const suspended = new FakeCtx({ resumeState: 'suspended' });
  const engine = new AudioEngine({ createContext: () => suspended });
  assert.equal(await engine.unlock(), false);
  assert.equal(engine.running, false);
  assert.equal(engine.push(new Float32Array([0.1])), false); // dropped while suspended

  const none = new AudioEngine({ createContext: () => null });
  assert.equal(await none.unlock(), false);
  assert.equal(none.push(new Float32Array([0.1])), false);

  const broken = new AudioEngine({ createContext: () => { throw new Error('no audio'); } });
  assert.equal(await broken.unlock(), false);
  assert.equal(broken.push(new Float32Array([0.1])), false);
});

// ------------------------------------------------------------------ core registry

test('core registry: NES, GB/GBC, SMS/GG use real cores, other systems fall back to Mock-8', async () => {
  assert.equal(coreIdForSystem('nes'), 'nes');
  assert.equal(coreIdForSystem('gb'), 'gb');
  assert.equal(coreIdForSystem('gbc'), 'gbc');
  assert.equal(coreIdForSystem('sms'), 'sms');
  assert.equal(coreIdForSystem('gg'), 'gg');
  assert.equal(coreIdForSystem('ps1'), 'ps1');
  assert.equal(coreIdForSystem('snes'), 'mock');
  assert.equal(coreIdForSystem('anything'), 'mock');
  assert.equal(hasRealCore('nes'), true);
  assert.equal(hasRealCore('gb'), true);
  assert.equal(hasRealCore('gbc'), true);
  assert.equal(hasRealCore('sms'), true);
  assert.equal(hasRealCore('gg'), true);
  assert.equal(hasRealCore('ps1'), true);
  assert.equal(hasRealCore('snes'), false);
  assert.equal(typeof CORE_FACTORIES.mock, 'function');
  assert.equal(typeof CORE_FACTORIES.nes, 'function');
  assert.equal(typeof CORE_FACTORIES.gb, 'function');
  assert.equal(typeof CORE_FACTORIES.gbc, 'function');
  assert.equal(typeof CORE_FACTORIES.sms, 'function');
  assert.equal(typeof CORE_FACTORIES.gg, 'function');
  assert.equal(typeof CORE_FACTORIES.ps1, 'function');

  // Real NES core through the registry (checked-in iNES demo ROM).
  const demo = new Uint8Array(readFileSync(new URL('../../tests/roms/polycore-demo.nes', import.meta.url)));
  const nesSystem = findSystem('nes');
  const nes = await createCore({ system: nesSystem, rom: demo });
  assert.equal(nes.coreInfo.mock, false);
  assert.equal(nes.coreInfo.name, 'NES');
  assert.deepEqual(nes.getScreenSize(), { width: 256, height: 240 });
  assert.equal(nes.system.id, 'nes');
  const result = nes.runFrame(0);
  assert.equal(result.stopped, 'frame');
  assert.ok(result.instructions > 0);

  // Invalid ROMs are rejected by the real core instead of running on Mock-8.
  await assert.rejects(() => createCore({ system: nesSystem, rom: new Uint8Array([0x00, 0x01, 0x02]) }), /Unknown ROM format/);
  await assert.rejects(() => createCore({ system: nesSystem }), /needs an iNES ROM/);

  // Explicit Mock-8 fallback (e.g. demo ROM unavailable) still works on NES.
  const fallback = await createCore({ system: nesSystem, rom: new Uint8Array([0x00]), coreId: 'mock', options: { audio: false } });
  assert.equal(fallback.coreInfo.mock, true);
  assert.equal(fallback.coreInfo.name, 'Mock-8');
  const forced = await createCore({ system: nesSystem, rom: new Uint8Array([0x00]), options: { core: 'mock', audio: false } });
  assert.equal(forced.coreInfo.mock, true);

  // Real GB/GBC cores through the registry (WASM core, DMG/CGB ROMs).
  const dmgRom = new Uint8Array(readFileSync(new URL('../../tests/roms/gb/dmg_basic.gb', import.meta.url)));
  const cgbRom = new Uint8Array(readFileSync(new URL('../../tests/roms/gb/cgb_basic.gb', import.meta.url)));
  const gb = await createCore({ system: findSystem('gb'), rom: dmgRom, options: { audio: false } });
  assert.equal(gb.coreInfo.mock, false);
  assert.equal(gb.coreInfo.name, 'Game Boy / Color');
  assert.deepEqual(gb.getScreenSize(), { width: 160, height: 144 });
  assert.equal(gb.system.id, 'gb');
  let snap = gb.getDebugSnapshot();
  assert.equal(snap.arch, 'sm83');
  assert.equal(snap.system, 'gb');
  assert.equal(snap.cgb, false);
  assert.equal(snap.header.cgbFlag, 0);
  assert.equal(gb.runFrame(0).stopped, 'frame');
  assert.equal(gb.saveState().system, 'gb');

  const gbc = await createCore({ system: findSystem('gbc'), rom: cgbRom, options: { audio: false } });
  assert.equal(gbc.coreInfo.mock, false);
  assert.equal(gbc.system.id, 'gbc');
  snap = gbc.getDebugSnapshot();
  assert.equal(snap.system, 'gbc');
  assert.equal(snap.cgb, true);
  assert.equal(snap.header.cgbFlag, 0x80);
  assert.equal(gbc.runFrame(0).stopped, 'frame');
  const gbcState = gbc.saveState();
  assert.equal(gbcState.system, 'gbc', 'GBC states are tagged gbc');

  // States tagged with the old generic 'gb' tag still load in a GBC adapter.
  gbc.loadState({ ...gbcState, system: 'gb' });
  assert.equal(gbc.getDebugSnapshot().cgb, true);

  // Invalid ROMs are rejected by the real GB core instead of running on Mock-8.
  await assert.rejects(() => createCore({ system: findSystem('gb'), rom: new Uint8Array([0]) }), /ROM|small|header|invalid/i);

  // Explicit Mock-8 fallback (e.g. demo ROM unavailable) still works on GB.
  const mockGb = await createCore({ system: findSystem('gb'), rom: new Uint8Array([0x00]), coreId: 'mock', options: { audio: false } });
  assert.equal(mockGb.coreInfo.mock, true);
  assert.equal(mockGb.coreInfo.name, 'Mock-8');
  assert.deepEqual(mockGb.getScreenSize(), { width: 160, height: 144 });
  assert.equal(mockGb.system.id, 'gb');

  // Systems without a real core use Mock-8 with the system's screen size.
  const snes = findSystem('snes');
  const mock = await createCore({ system: snes, rom: new Uint8Array([0x00]), options: { audio: false } });
  assert.equal(mock.coreInfo.name, 'Mock-8');
  assert.deepEqual(mock.getScreenSize(), { width: 256, height: 224 });
  assert.equal(mock.system.id, 'snes');
  const empty = await createCore({ system: snes, options: { audio: false } });
  assert.equal(empty.getDebugSnapshot().frames, 0);
  await assert.rejects(() => createCore({}), /system descriptor/);
});

test('round 18 settings: per-system pad maps, deadzone and performance switch', () => {
  const base = defaultSettings();
  assert.deepEqual(base.padMaps, {
    nes: { ...DEFAULT_GAMEPAD_MAP },
    gb: { ...DEFAULT_GAMEPAD_MAP },
    sms: { ...DEFAULT_GAMEPAD_MAP },
  });
  assert.equal(base.padDeadzone, 0.45);
  assert.equal(base.perfOverlay, false);

  const custom = sanitizeSettings({
    padMaps: { nes: { a: 3 }, gb: { a: 6, start: null }, sms: { b: 6 } },
    padDeadzone: 0.6,
    perfOverlay: true,
  });
  assert.equal(custom.padMaps.nes.a, 3);
  assert.equal(custom.padMaps.nes.b, 1);
  assert.equal(custom.padMaps.gb.a, 6);
  assert.equal(custom.padMaps.gb.start, null);
  assert.equal(custom.padMaps.gb.b, 1);
  assert.equal(custom.padMaps.sms.b, 6);
  assert.equal(custom.padMaps.sms.a, 0);
  assert.equal(custom.padDeadzone, 0.6);
  assert.equal(custom.perfOverlay, true);

  assert.equal(sanitizeSettings({ padDeadzone: 5 }).padDeadzone, 0.8);
  assert.equal(sanitizeSettings({ padDeadzone: 0 }).padDeadzone, 0.1);
  assert.equal(sanitizeSettings({ padDeadzone: 'wide' }).padDeadzone, 0.45);
  assert.equal(sanitizeSettings({ perfOverlay: 'yes' }).perfOverlay, false);

  const storage = createMemoryStorage();
  const store = new SettingsStore(storage);
  const snap = store.get();
  snap.padMaps.nes.a = 9;
  assert.equal(store.get().padMaps.nes.a, 0, 'padMaps snapshot is detached');
  const updated = store.update({
    padMaps: { ...store.get().padMaps, gb: { ...store.get().padMaps.gb, a: 7 } },
    padDeadzone: 0.3,
    perfOverlay: true,
  });
  assert.equal(updated.padMaps.gb.a, 7);
  assert.equal(updated.padMaps.nes.a, 0);
  assert.equal(updated.padDeadzone, 0.3);
  assert.equal(updated.perfOverlay, true);
  const reloaded = new SettingsStore(storage);
  assert.equal(reloaded.get().padMaps.gb.a, 7);
  assert.equal(reloaded.get().padDeadzone, 0.3);
  assert.equal(reloaded.get().perfOverlay, true);
  store.update({ padMap: { ...store.get().padMap, a: 5 } });
  assert.equal(new SettingsStore(storage).get().padMaps.gb.a, 7, 'global padMap update keeps per-system maps');
});

test('round 19 settings: language defaults to German and rumble is on by default', () => {
  const base = defaultSettings();
  assert.equal(base.language, 'de');
  assert.equal(base.rumbleEnabled, true);

  assert.equal(sanitizeSettings({ language: 'en' }).language, 'en');
  assert.equal(sanitizeSettings({ language: 'de' }).language, 'de');
  assert.equal(sanitizeSettings({ language: 'fr' }).language, 'de');
  assert.equal(sanitizeSettings({ language: 42 }).language, 'de');
  assert.equal(sanitizeSettings({ rumbleEnabled: false }).rumbleEnabled, false);
  assert.equal(sanitizeSettings({ rumbleEnabled: true }).rumbleEnabled, true);
  assert.equal(sanitizeSettings({ rumbleEnabled: 'off' }).rumbleEnabled, true);

  const storage = createMemoryStorage();
  const store = new SettingsStore(storage);
  const updated = store.update({ language: 'en', rumbleEnabled: false });
  assert.equal(updated.language, 'en');
  assert.equal(updated.rumbleEnabled, false);
  // The choice survives a reload (fresh store on the same storage).
  const reloaded = new SettingsStore(storage);
  assert.equal(reloaded.get().language, 'en');
  assert.equal(reloaded.get().rumbleEnabled, false);
  reloaded.update({ language: 'de', rumbleEnabled: true });
  assert.equal(new SettingsStore(storage).get().language, 'de');
  assert.equal(new SettingsStore(storage).get().rumbleEnabled, true);
});
