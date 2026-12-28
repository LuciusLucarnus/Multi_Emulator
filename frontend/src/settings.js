// @ts-check
// User settings persisted in localStorage (system, volume, mappings, ...).

import {
  DEFAULT_KEYMAP,
  DEFAULT_GAMEPAD_MAP,
  GAMEPAD_AXIS_DEADZONE,
  sanitizeKeyMap,
  sanitizePadMap,
  sanitizePadDeadzone,
} from './input.js';
import { DEFAULT_SYSTEM_ID, findSystem } from './systems.js';
import { SLOT_COUNT } from './save-states.js';
import { ROM_FILTERS, ROM_ACCURACY, ROM_TOPICS } from './rom-picker.js';

export const SETTINGS_KEY = 'polycore.v1.settings';
export const GAMEPAD_MAP_SYSTEM_IDS = Object.freeze(['nes', 'gb', 'sms']);

/** Per-system gamepad maps; missing entries inherit `fallback` (the old global padMap). */
/**
 * @param {any} raw
 * @param {any} [fallback]
 * @returns {any}
 */
export function sanitizePadMaps(raw, fallback = DEFAULT_GAMEPAD_MAP) {
  const base = sanitizePadMap(fallback, DEFAULT_GAMEPAD_MAP);
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  /** @type {any} */
  const out = {};
  for (const id of GAMEPAD_MAP_SYSTEM_IDS) out[id] = sanitizePadMap(src[id], base);
  return out;
}

export function defaultSettings() {
  return {
    version: 1,
    system: DEFAULT_SYSTEM_ID,
    volume: 0.7,
    muted: false,
    debuggerOpen: null, // null = auto (open on wide screens)
    slot: 0,
    // Console options (applied live, stored globally like the key maps).
    pal: false,
    sms1Quirks: false,
    smsFm: false, // round 46: SMS FM add-on (YM2413, fmEnabled) on ROM load; off by default
    lcdGhosting: false,
    ghostStrength: 0.25,
    threeDGlasses: false,
    lightgunEnabled: false,
    lightgunX: 120,
    lightgunY: 80,
    gbColorCorrection: false,
    sgb: true, // Super Game Boy mode for DMG Game Boy cores (round 16: works without a boot ROM)
    rewindSeconds: 5, // NES rewind history length in seconds (1..30)
    rewindReplay: false, // after rewinding, resume and replay the loaded input recording
    linkCableDelay: 0, // GB link cable clock-edge delay in T-cycles (host option)
    keyMap: { ...DEFAULT_KEYMAP },
    padMap: { ...DEFAULT_GAMEPAD_MAP }, // fallback for systems without their own map
    padMaps: {
      nes: { ...DEFAULT_GAMEPAD_MAP },
      gb: { ...DEFAULT_GAMEPAD_MAP },
      sms: { ...DEFAULT_GAMEPAD_MAP },
    },
    padDeadzone: GAMEPAD_AXIS_DEADZONE,
    perfOverlay: false, // live FPS / frame time / P95 / rewind memory overlay
    language: 'de', // UI language: 'de' (default) or 'en'
    rumbleEnabled: true, // Game Boy rumble -> controller / phone vibration
    lastRom: null, // last loaded user/test ROM for the start hint (no auto-start)
    favorites: [], // favourite test ROM paths from the picker (localStorage only)
    // Round 47: picker filter choices survive a reload (chosen systems/topics).
    pickerFilter: 'all',
    pickerAccuracy: 'all',
    pickerTopic: 'all',
    pickerIncludeRound50: true,
  };
}

/** Validate stored favourite ROM paths (strings, trimmed, unique, capped). */
export function sanitizeFavorites(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const value of raw) {
    if (typeof value !== 'string') continue;
    const path = value.trim().slice(0, 200);
    if (!path || out.includes(path)) continue;
    out.push(path);
    if (out.length >= 500) break;
  }
  return out;
}

/** Validate the stored "last played ROM" hint entry (null when invalid). */
export function sanitizeLastRom(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const kind = raw.kind === 'test' || raw.kind === 'file' ? raw.kind : null;
  if (!kind) return null;
  if (typeof raw.system !== 'string' || !findSystem(raw.system)) return null;
  const baseName = (value) => String(value ?? '').split(/[\\/]/).pop().trim();
  const name = baseName(raw.name).slice(0, 200);
  if (!name) return null;
  const out = { kind, system: raw.system, name };
  if (kind === 'test') {
    const file = baseName(raw.file).slice(0, 200);
    if (!file) return null;
    out.file = file;
  }
  return out;
}

/** Merge raw stored data with defaults and drop invalid values. */
export function sanitizeSettings(raw) {
  const base = defaultSettings();
  if (!raw || typeof raw !== 'object') return base;
  const out = { ...base };
  if (typeof raw.system === 'string' && findSystem(raw.system)) out.system = raw.system;
  if (typeof raw.volume === 'number' && Number.isFinite(raw.volume)) out.volume = Math.min(1, Math.max(0, raw.volume));
  if (typeof raw.muted === 'boolean') out.muted = raw.muted;
  if (raw.debuggerOpen === null || typeof raw.debuggerOpen === 'boolean') out.debuggerOpen = raw.debuggerOpen;
  if (Number.isInteger(raw.slot) && raw.slot >= 0 && raw.slot < SLOT_COUNT) out.slot = raw.slot;
  if (typeof raw.pal === 'boolean') out.pal = raw.pal;
  if (typeof raw.sms1Quirks === 'boolean') out.sms1Quirks = raw.sms1Quirks;
  if (typeof raw.smsFm === 'boolean') out.smsFm = raw.smsFm;
  if (typeof raw.lcdGhosting === 'boolean') out.lcdGhosting = raw.lcdGhosting;
  if (typeof raw.ghostStrength === 'number' && Number.isFinite(raw.ghostStrength)) {
    out.ghostStrength = Math.min(1, Math.max(0, raw.ghostStrength));
  }
  if (typeof raw.threeDGlasses === 'boolean') out.threeDGlasses = raw.threeDGlasses;
  if (typeof raw.lightgunEnabled === 'boolean') out.lightgunEnabled = raw.lightgunEnabled;
  if (Number.isInteger(raw.lightgunX) && raw.lightgunX >= 0 && raw.lightgunX <= 255) out.lightgunX = raw.lightgunX;
  if (Number.isInteger(raw.lightgunY) && raw.lightgunY >= 0 && raw.lightgunY <= 240) out.lightgunY = raw.lightgunY;
  if (typeof raw.gbColorCorrection === 'boolean') out.gbColorCorrection = raw.gbColorCorrection;
  if (typeof raw.sgb === 'boolean') out.sgb = raw.sgb;
  if (typeof raw.rewindSeconds === 'number' && Number.isFinite(raw.rewindSeconds)) {
    out.rewindSeconds = Math.max(1, Math.min(30, Math.round(raw.rewindSeconds)));
  }
  if (typeof raw.rewindReplay === 'boolean') out.rewindReplay = raw.rewindReplay;
  if (typeof raw.linkCableDelay === 'number' && Number.isFinite(raw.linkCableDelay)) {
    out.linkCableDelay = Math.max(0, Math.min(65535, Math.round(raw.linkCableDelay)));
  }
  out.keyMap = sanitizeKeyMap(raw.keyMap);
  out.padMap = sanitizePadMap(raw.padMap);
  out.padMaps = sanitizePadMaps(raw.padMaps, out.padMap);
  if (typeof raw.padDeadzone === 'number' && Number.isFinite(raw.padDeadzone)) {
    out.padDeadzone = sanitizePadDeadzone(raw.padDeadzone);
  }
  if (typeof raw.perfOverlay === 'boolean') out.perfOverlay = raw.perfOverlay;
  if (raw.language === 'de' || raw.language === 'en') out.language = raw.language;
  if (typeof raw.rumbleEnabled === 'boolean') out.rumbleEnabled = raw.rumbleEnabled;
  out.lastRom = sanitizeLastRom(raw.lastRom);
  out.favorites = sanitizeFavorites(raw.favorites);
  if (ROM_FILTERS.includes(raw.pickerFilter)) out.pickerFilter = raw.pickerFilter;
  if (ROM_ACCURACY.includes(raw.pickerAccuracy)) out.pickerAccuracy = raw.pickerAccuracy;
  if (raw.pickerTopic === 'all' || ROM_TOPICS.includes(raw.pickerTopic)) out.pickerTopic = raw.pickerTopic;
  if (typeof raw.pickerIncludeRound50 === 'boolean') out.pickerIncludeRound50 = raw.pickerIncludeRound50;
  return out;
}

export class SettingsStore {
  constructor(storage, key = SETTINGS_KEY) {
    this.storage = storage;
    this.key = key;
    this.current = this._load();
  }

  _load() {
    try {
      const raw = this.storage.getItem(this.key);
      return sanitizeSettings(raw ? JSON.parse(raw) : null);
    } catch {
      return defaultSettings();
    }
  }

  /** Snapshot copy (safe to mutate). */
  get() {
    return {
      ...this.current,
      keyMap: { ...this.current.keyMap },
      padMap: { ...this.current.padMap },
      padMaps: {
        nes: { ...this.current.padMaps.nes },
        gb: { ...this.current.padMaps.gb },
        sms: { ...this.current.padMaps.sms },
      },
      lastRom: this.current.lastRom ? { ...this.current.lastRom } : null,
      favorites: [...this.current.favorites],
    };
  }

  /** Merge a patch, validate and persist. Returns the new snapshot. */
  update(patch) {
    const merged = {
      ...this.current,
      ...patch,
      keyMap: patch && patch.keyMap ? patch.keyMap : this.current.keyMap,
      padMap: patch && patch.padMap ? patch.padMap : this.current.padMap,
      padMaps: patch && patch.padMaps ? patch.padMaps : this.current.padMaps,
    };
    this.current = sanitizeSettings(merged);
    this._persist();
    return this.get();
  }

  reset() {
    this.current = defaultSettings();
    this._persist();
    return this.get();
  }

  _persist() {
    try {
      this.storage.setItem(this.key, JSON.stringify(this.current));
    } catch {
      // Storage full or blocked: keep settings for this session only.
    }
  }
}
