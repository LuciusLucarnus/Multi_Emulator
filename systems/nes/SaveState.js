/**
 * PolyCore – NES save-state format helpers.
 *
 * Every NES save state carries:
 * - `version`: the NES save-state format version (NES_SAVE_STATE_VERSION).
 *   Nes.deserializeState() rejects states with a missing or different version.
 * - `romChecksum`: a 16-hex-digit checksum of the loaded cartridge (PRG ROM,
 *   CHR ROM and the identifying header fields). States from another ROM are
 *   rejected instead of being applied to the wrong cartridge.
 *
 * The same deterministic hasher also produces the per-frame state checksum
 * used by input recordings (see InputMovie.js). It hashes typed arrays by
 * their raw bytes, ordinary arrays in order, and object keys in sorted order,
 * so equal states always produce equal checksums.
 */
export const NES_SAVE_STATE_VERSION = 1;
export const NES_ROM_CHECKSUM_PATTERN = /^[0-9a-f]{16}$/;

class StateHasher {
  constructor() {
    this.h1 = 0x811c9dc5;
    this.h2 = 0x2f1b3c4d;
  }

  byte(value) {
    const v = value & 0xff;
    this.h1 = Math.imul(this.h1 ^ v, 0x01000193) >>> 0;
    this.h2 = Math.imul(this.h2 ^ v, 0x85ebca6b) >>> 0;
  }

  bytes(data) {
    for (let i = 0; i < data.length; i++) this.byte(data[i]);
  }

  uint32(value) {
    const v = value >>> 0;
    this.byte(v & 0xff);
    this.byte((v >>> 8) & 0xff);
    this.byte((v >>> 16) & 0xff);
    this.byte((v >>> 24) & 0xff);
  }

  string(text) {
    this.uint32(text.length);
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      this.byte(code & 0xff);
      this.byte((code >>> 8) & 0xff);
    }
  }

  hex() {
    return this.h1.toString(16).padStart(8, '0') + this.h2.toString(16).padStart(8, '0');
  }
}

const numberBuffer = new ArrayBuffer(8);
const numberView = new DataView(numberBuffer);
const numberBytes = new Uint8Array(numberBuffer);

function hashNumber(hasher, value) {
  numberView.setFloat64(0, value, true);
  hasher.bytes(numberBytes);
}

function hashValue(hasher, value, depth) {
  if (depth > 64) throw new Error('NES state is too deeply nested to hash');
  if (value === null) {
    hasher.byte(0);
    return;
  }
  switch (typeof value) {
    case 'undefined':
      hasher.byte(1);
      return;
    case 'boolean':
      hasher.byte(value ? 2 : 3);
      return;
    case 'number':
      hasher.byte(4);
      hashNumber(hasher, value);
      return;
    case 'string':
      hasher.byte(5);
      hasher.string(value);
      return;
    case 'bigint':
      hasher.byte(6);
      hasher.string(value.toString());
      return;
    case 'object':
      break;
    default:
      hasher.byte(9);
      return;
  }
  if (ArrayBuffer.isView(value)) {
    hasher.byte(7);
    hasher.uint32(value.byteLength);
    hasher.bytes(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    return;
  }
  if (value instanceof ArrayBuffer) {
    hasher.byte(10);
    hasher.uint32(value.byteLength);
    hasher.bytes(new Uint8Array(value));
    return;
  }
  if (Array.isArray(value)) {
    hasher.byte(8);
    hasher.uint32(value.length);
    for (let i = 0; i < value.length; i++) hashValue(hasher, value[i], depth + 1);
    return;
  }
  hasher.byte(11);
  const keys = Object.keys(value).sort();
  hasher.uint32(keys.length);
  for (const key of keys) {
    hasher.string(key);
    hashValue(hasher, value[key], depth + 1);
  }
}

/** Deterministic 16-hex-digit checksum of a serialized NES state. */
export function hashNesState(state) {
  const hasher = new StateHasher();
  hasher.string('polycore-nes-state-v1');
  hashValue(hasher, state, 0);
  return hasher.hex();
}

const romChecksums = new WeakMap();

/**
 * Deterministic 16-hex-digit ROM checksum (PRG ROM, CHR ROM and the
 * identifying cartridge header fields). Cached per cartridge object.
 */
export function computeRomChecksum(cartridge) {
  if (!cartridge || typeof cartridge !== 'object') {
    throw new TypeError('computeRomChecksum requires an NES cartridge');
  }
  const cached = romChecksums.get(cartridge);
  if (cached !== undefined) return cached;
  const hasher = new StateHasher();
  hasher.string('polycore-nes-rom-v1');
  hasher.uint32(cartridge.mapperId ?? 0);
  hasher.uint32(cartridge.submapper ?? 0);
  hasher.string(String(cartridge.mirroring ?? ''));
  hasher.string(String(cartridge.region ?? ''));
  hasher.byte(cartridge.battery ? 1 : 0);
  hasher.byte(cartridge.hasChrRam ? 1 : 0);
  const prg = cartridge.prgRom ?? new Uint8Array(0);
  const chr = cartridge.chrRom ?? new Uint8Array(0);
  hasher.uint32(prg.length);
  hasher.bytes(prg);
  hasher.uint32(chr.length);
  hasher.bytes(chr);
  const checksum = hasher.hex();
  romChecksums.set(cartridge, checksum);
  return checksum;
}
