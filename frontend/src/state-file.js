// @ts-check
// Save-state files (round 49): portable JSON download and upload around the
// core's own save state. The envelope names the core, the ROM, the file
// version and the core state version; the state itself is passed to
// core.loadState() unchanged. DOM-free, so node:test covers it.

import { saveStateSlotVersion } from './save-states.js';
import { t, normalizeLanguage } from './i18n.js';

export const STATE_FILE_FORMAT = 'polycore-save-state-file';
export const STATE_FILE_VERSION = 1;

const CORES = Object.freeze({
  nes: { core: 'nes', coreName: 'NES' },
  sms: { core: 'sms', coreName: 'SMS/GG' },
  gg: { core: 'sms', coreName: 'SMS/GG' },
  gb: { core: 'gb', coreName: 'Game Boy' },
  gbc: { core: 'gb', coreName: 'Game Boy' },
  ps1: { core: 'ps1', coreName: 'PlayStation' },
  mock: { core: 'mock', coreName: 'Mock-8' },
});

const MODEL_NAMES = Object.freeze({ sms: 'Master System', gg: 'Game Gear' });

/** Core id and display name for a frontend system id. */
export function stateFileCoreForSystem(systemId) {
  return CORES[systemId] || CORES.mock;
}

const isPlain = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * Build the JSON envelope for a save-state file.
 * @param {{ systemId?: string, romName?: string, romHash?: string, state?: any, createdAt?: number }} data
 */
export function buildStateFile({ systemId = 'mock', romName = '', romHash = '', state, createdAt = Date.now() } = {}) {
  const info = stateFileCoreForSystem(systemId);
  const version = saveStateSlotVersion(systemId, state);
  const stamp = Number.isFinite(createdAt) ? createdAt : Date.now();
  return {
    format: STATE_FILE_FORMAT,
    version: STATE_FILE_VERSION,
    core: info.core,
    coreName: info.coreName,
    system: systemId,
    coreVersion: version ? version.version : null,
    romName: typeof romName === 'string' && romName ? romName : 'Unknown ROM',
    romHash: typeof romHash === 'string' ? romHash : '',
    createdAt: stamp,
    state,
  };
}

/** Download name: `polycore-state-<system>-<rom>-<YYYY-MM-DD>.json`. */
export function stateFileDownloadName({ systemId = 'state', romName = 'state', createdAt = Date.now() } = {}) {
  const base = String(romName || '')
    .replace(/\.[^.]+$/, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '') || 'rom';
  const sys = String(systemId || 'state').replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'state';
  const date = new Date(createdAt);
  const day = Number.isNaN(date.getTime()) ? 'state' : date.toISOString().slice(0, 10);
  return `polycore-state-${sys}-${base}-${day}.json`;
}

const fail = (code, params = {}) => ({ ok: false, code, params });

/**
 * Validate a parsed save-state file against an optional active system.
 * @param {any} raw
 * @param {{ systemId?: string|null }} [options]
 */
export function validateStateFile(raw, { systemId = null } = {}) {
  if (!isPlain(raw)) return fail('format');
  if (raw.format !== STATE_FILE_FORMAT) return fail('format');
  if (raw.version !== STATE_FILE_VERSION) {
    return fail('version', { found: String(raw.version ?? '—'), expected: STATE_FILE_VERSION });
  }
  if (!isPlain(raw.state) || Object.keys(raw.state).length === 0) return fail('state');
  const core = typeof raw.core === 'string' ? raw.core : '';
  const coreName = typeof raw.coreName === 'string' && raw.coreName ? raw.coreName : (core || 'unknown');
  if (systemId) {
    const active = stateFileCoreForSystem(systemId);
    if (core !== active.core) {
      return fail('core', {
        fileCore: coreName,
        fileCoreId: core || 'unknown',
        activeCore: active.coreName,
        activeCoreId: active.core,
      });
    }
    if ((systemId === 'sms' || systemId === 'gg') && typeof raw.system === 'string' && raw.system && raw.system !== systemId) {
      return fail('model', {
        fileSystem: MODEL_NAMES[raw.system] || raw.system,
        activeSystem: MODEL_NAMES[systemId] || systemId,
      });
    }
  }
  return {
    ok: true,
    file: {
      format: STATE_FILE_FORMAT,
      version: STATE_FILE_VERSION,
      core,
      coreName,
      system: typeof raw.system === 'string' ? raw.system : '',
      coreVersion: Number.isInteger(raw.coreVersion) ? raw.coreVersion : null,
      romName: typeof raw.romName === 'string' && raw.romName ? raw.romName : 'Unknown ROM',
      romHash: typeof raw.romHash === 'string' ? raw.romHash : '',
      createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : 0,
      state: raw.state,
    },
  };
}

/**
 * Parse JSON text and validate the envelope.
 * @param {string} text
 * @param {{ systemId?: string|null }} [options]
 */
export function parseStateFile(text, { systemId = null } = {}) {
  if (typeof text !== 'string' || !text.trim()) return fail('empty');
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return fail('json', { detail: error instanceof Error ? error.message : String(error) });
  }
  return validateStateFile(raw, { systemId });
}

/** German/English text for a rejected file (parse or envelope validation). */
export function stateFileErrorText(result, lang = 'de') {
  if (!result || result.ok !== false) return '';
  const l = normalizeLanguage(lang);
  const params = result.params && typeof result.params === 'object' ? result.params : {};
  const key = `stateFile.error.${result.code}`;
  const text = t(l, key, params);
  return text === key ? t(l, 'stateFile.error.format', params) : text;
}

/** Short text for a loaded file: `polycore-demo.nes · NES · v2`. */
export function stateFileLabel(file) {
  if (!file || typeof file !== 'object') return '';
  const version = Number.isInteger(file.coreVersion) ? `v${file.coreVersion}` : 'v—';
  return `${file.romName || 'Unknown ROM'} · ${file.coreName || file.core || '—'} · ${version}`;
}
