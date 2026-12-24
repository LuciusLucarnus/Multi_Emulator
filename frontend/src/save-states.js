// Save states in localStorage: four slots per system, each in its own key.
// Every slot is a JSON entry:
//   { version, systemId, slot, romName, romHash, createdAt, thumbnail, state }
// `state` is whatever core.saveState() returned (JSON-serialisable).

export const SLOT_COUNT = 4;
export const SAVE_PREFIX = 'polycore.v1.state';

/** Core save-state versions shown in the UI for each real-core system (NES v2 = NES2 block). */
export const SAVE_STATE_VERSIONS = Object.freeze({ nes: 2, gb: 5, gbc: 5, sms: 3, gg: 3 });

/** "Save states vN" for systems with a versioned blob, otherwise an empty string. */
export function saveStateVersionLabel(systemId) {
  const version = SAVE_STATE_VERSIONS[systemId];
  return version ? `Save states v${version}` : '';
}

/**
 * Version of one stored slot's state in the same numbering as
 * SAVE_STATE_VERSIONS: NES uses state.version (1 legacy v1, 2 current),
 * GB/GBC the envelope version (5) and SMS/GG the core blob version inside
 * state.core (3; the outer envelope stays v1). Returns
 * { version, latest, legacy } or null when the version cannot be read.
 */
export function saveStateSlotVersion(systemId, state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return null;
  const raw = systemId === 'sms' || systemId === 'gg'
    ? (state.core && typeof state.core === 'object' ? state.core.version : null)
    : state.version;
  if (!Number.isInteger(raw) || raw < 1) return null;
  const latest = SAVE_STATE_VERSIONS[systemId] ?? null;
  return { version: raw, latest, legacy: latest !== null && raw < latest };
}

/** True for a stored NES state in the legacy v1 format (no NES2 block). */
export function isLegacyNesState(systemId, state) {
  return systemId === 'nes' && !!state && typeof state === 'object' && state.version === 1;
}

/**
 * Mapper sub-blocks stored inside a state, e.g. the NES2 payload.mapper block
 * from round 33 (`{ name: 'MMC5', version: 1, state }`). Returns
 * `[{ name, version }]` (version null when missing) or [] for states without
 * a mapper block (NROM, legacy v1, other systems, malformed blocks).
 */
export function saveStateMapperBlocks(systemId, state) {
  if (systemId !== 'nes' || !state || typeof state !== 'object' || Array.isArray(state)) return [];
  const block = state.block;
  if (!block || typeof block !== 'object' || Array.isArray(block) || block.tag !== 'NES2') return [];
  const payload = block.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const mapper = payload.mapper;
  if (!mapper || typeof mapper !== 'object' || Array.isArray(mapper)) return [];
  const name = typeof mapper.name === 'string' && mapper.name.trim() ? mapper.name.trim() : 'Mapper';
  const version = Number.isInteger(mapper.version) ? mapper.version : null;
  return [{ name, version }];
}

export class SaveStateError extends Error {
  constructor(message, code = 'storage') {
    super(message);
    this.name = 'SaveStateError';
    this.code = code;
  }
}

export class SaveStateStore {
  constructor(storage, { prefix = SAVE_PREFIX, slotCount = SLOT_COUNT, now = () => Date.now() } = {}) {
    this.storage = storage;
    this.prefix = prefix;
    this.slotCount = slotCount;
    this.now = now;
  }

  key(systemId, slot) {
    return `${this.prefix}.${systemId}.${slot}`;
  }

  /**
   * Save state into a slot.
   * @param {string} systemId
   * @param {number} slot 0-based slot index
   * @param {{ romName?: string, romHash?: string, thumbnail?: string, state: object }} data
   */
  save(systemId, slot, data) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= this.slotCount) {
      throw new SaveStateError(`Invalid slot ${slot}`, 'slot');
    }
    if (!data || typeof data !== 'object' || data.state == null) {
      throw new SaveStateError('Missing save state payload', 'payload');
    }
    let existed = false;
    try {
      existed = this.storage.getItem(this.key(systemId, slot)) !== null;
    } catch {
      existed = false;
    }
    const entry = {
      version: 1,
      systemId,
      slot,
      romName: typeof data.romName === 'string' ? data.romName : 'Unknown ROM',
      romHash: typeof data.romHash === 'string' ? data.romHash : '',
      createdAt: this.now(),
      thumbnail: typeof data.thumbnail === 'string' ? data.thumbnail : '',
      state: data.state,
    };
    try {
      this.storage.setItem(this.key(systemId, slot), JSON.stringify(entry));
    } catch (error) {
      const quota = error && (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED' || error.code === 22 || error.code === 1014);
      throw new SaveStateError(quota ? 'Browser storage is full. Delete a save state and try again.' : 'Could not write save state to storage.', quota ? 'quota' : 'storage');
    }
    return { entry, overwritten: existed };
  }

  /** Load a slot. Returns the entry, or null when empty / unreadable. */
  load(systemId, slot) {
    let raw;
    try {
      raw = this.storage.getItem(this.key(systemId, slot));
    } catch {
      return null;
    }
    if (raw == null) return null;
    try {
      const entry = JSON.parse(raw);
      if (!entry || typeof entry !== 'object' || entry.state == null) return null;
      return entry;
    } catch {
      return null;
    }
  }

  /** Raw slot status for UI lists: { slot, entry, corrupt }. */
  inspect(systemId, slot) {
    let raw;
    try {
      raw = this.storage.getItem(this.key(systemId, slot));
    } catch {
      return { slot, entry: null, corrupt: false };
    }
    if (raw == null) return { slot, entry: null, corrupt: false };
    try {
      const entry = JSON.parse(raw);
      if (!entry || typeof entry !== 'object' || entry.state == null) return { slot, entry: null, corrupt: true };
      return { slot, entry, corrupt: false };
    } catch {
      return { slot, entry: null, corrupt: true };
    }
  }

  /** Inspect all slots of a system, in slot order. */
  list(systemId) {
    const out = [];
    for (let slot = 0; slot < this.slotCount; slot++) out.push(this.inspect(systemId, slot));
    return out;
  }

  count(systemId) {
    return this.list(systemId).filter((s) => s.entry).length;
  }

  delete(systemId, slot) {
    try {
      this.storage.removeItem(this.key(systemId, slot));
      return true;
    } catch {
      return false;
    }
  }
}
