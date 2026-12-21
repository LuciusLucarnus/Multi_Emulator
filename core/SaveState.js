/**
 * PolyCore – save-state serialization interface.
 *
 * Save states are plain JSON-serializable snapshots produced by each
 * system (`system.serializeState()`). `serializeState()` wraps a snapshot
 * in a small binary envelope:
 *
 *   0..7   magic "PLYCSV1\0"
 *   8..11  format version (uint32 LE)
 *   12..15 payload length (uint32 LE)
 *   16..19 FNV-1a checksum of the payload (uint32 LE)
 *   20..   UTF-8 JSON payload
 */

const MAGIC = new Uint8Array([0x50, 0x4c, 0x59, 0x43, 0x53, 0x56, 0x31, 0x00]); // "PLYCSV1\0"
export const SAVE_STATE_VERSION = 1;
const HEADER_SIZE = 20;

/** FNV-1a 32-bit checksum. */
export function checksum32(bytes) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function writeU32(view, offset, value) {
  view.setUint32(offset, value >>> 0, true);
}

/** Serialize a plain snapshot object into the PolyCore save-state envelope. */
export function serializeState(state) {
  const json = new TextEncoder().encode(JSON.stringify(state ?? null));
  const out = new Uint8Array(HEADER_SIZE + json.length);
  out.set(MAGIC, 0);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  writeU32(view, 8, SAVE_STATE_VERSION);
  writeU32(view, 12, json.length);
  writeU32(view, 16, checksum32(json));
  out.set(json, HEADER_SIZE);
  return out;
}

/** Parse a save-state envelope and return the snapshot object. */
export function deserializeState(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data.length < HEADER_SIZE) throw new Error('Save state is truncated');
  for (let i = 0; i < MAGIC.length; i++) {
    if (data[i] !== MAGIC[i]) throw new Error('Not a PolyCore save state');
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const version = view.getUint32(8, true);
  if (version !== SAVE_STATE_VERSION) {
    throw new Error(`Unsupported save-state version ${version}`);
  }
  const length = view.getUint32(12, true);
  const expected = view.getUint32(16, true);
  if (data.length !== HEADER_SIZE + length) throw new Error('Save state has wrong length');
  const payload = data.subarray(HEADER_SIZE);
  if (checksum32(payload) !== expected) throw new Error('Save state checksum mismatch');
  try {
    return JSON.parse(new TextDecoder().decode(payload));
  } catch (error) {
    throw new Error(`Save state contains invalid JSON: ${error.message}`);
  }
}

/** Named, in-memory save-state slots. */
export class SaveStateSlots {
  constructor(names = ['slot1', 'slot2', 'slot3']) {
    this.names = [...names];
    /** @type {Map<string, Uint8Array>} */
    this.slots = new Map();
  }

  save(name, state) {
    if (!this.names.includes(name)) this.names.push(name);
    const bytes = state instanceof Uint8Array ? state : serializeState(state);
    this.slots.set(name, bytes);
    return bytes;
  }

  load(name) {
    const bytes = this.slots.get(name);
    if (!bytes) throw new Error(`Save-state slot '${name}' is empty`);
    return deserializeState(bytes);
  }

  getBytes(name) {
    return this.slots.get(name) ?? null;
  }

  setBytes(name, bytes) {
    if (!this.names.includes(name)) this.names.push(name);
    // Validate before storing.
    deserializeState(bytes);
    this.slots.set(name, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  }

  has(name) {
    return this.slots.has(name);
  }

  remove(name) {
    return this.slots.delete(name);
  }

  clear() {
    this.slots.clear();
  }

  list() {
    return this.names.map((name) => ({ name, used: this.slots.has(name), size: this.slots.get(name)?.length ?? 0 }));
  }
}
