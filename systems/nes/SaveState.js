/**
 * PolyCore – NES save-state format helpers.
 *
 * Every NES save state carries:
 * - `version`: the NES save-state format version (NES_SAVE_STATE_VERSION).
 *   Version 2 keeps all version-1 fields and appends a tagged extension block
 *   (`NES2`, block version 1, UTF-8 payload length, payload). Version-1 states
 *   (no block) still load; their version-2-only fields reset to defaults.
 *   Nes.deserializeState() rejects states with a missing or different version
 *   and malformed blocks before anything is restored.
 * - `romChecksum`: a 16-hex-digit checksum of the loaded cartridge (PRG ROM,
 *   CHR ROM and the identifying header fields). States from another ROM are
 *   rejected instead of being applied to the wrong cartridge.
 *
 * The same deterministic hasher also produces the per-frame state checksum
 * used by input recordings (see InputMovie.js). It hashes typed arrays by
 * their raw bytes, ordinary arrays in order, and object keys in sorted order,
 * so equal states always produce equal checksums.
 */
export const NES_SAVE_STATE_VERSION = 2;
export const NES_SAVE_STATE_LEGACY_VERSION = 1;
export const NES_SAVE_STATE_BLOCK_TAG = 'NES2';
export const NES_SAVE_STATE_BLOCK_VERSION = 1;
export const NES_ROM_CHECKSUM_PATTERN = /^[0-9a-f]{16}$/;
export const NES_CPU_BUS_TRACE_BITS = 4096;
export const NES_CPU_BUS_TRACE_HEX_LENGTH = 1024;

function utf8ByteLength(text) {
  if (typeof TextEncoder === 'function') return new TextEncoder().encode(text).length;
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

/** Pack the 4096-entry CPU read/write trace ring into 1024 hex digits. */
export function packNesBusTrace(ring) {
  const bytes = new Uint8Array(NES_CPU_BUS_TRACE_BITS / 8);
  const count = Math.min(ring?.length ?? 0, NES_CPU_BUS_TRACE_BITS);
  for (let i = 0; i < count; i++) {
    if (ring[i]) bytes[i >> 3] |= 1 << (i & 7);
  }
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

/** Unpack 1024 hex digits written by packNesBusTrace() into a fresh ring. */
export function unpackNesBusTrace(hex) {
  if (typeof hex !== 'string' || hex.length !== NES_CPU_BUS_TRACE_HEX_LENGTH ||
      !/^[0-9a-f]+$/.test(hex)) {
    throw new Error('Invalid NES2 save-state block: CPU bus trace must be 1024 lowercase hex digits');
  }
  const ring = new Uint8Array(NES_CPU_BUS_TRACE_BITS);
  for (let i = 0; i < NES_CPU_BUS_TRACE_BITS / 8; i++) {
    const byte = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    for (let bit = 0; bit < 8; bit++) ring[i * 8 + bit] = (byte >> bit) & 1;
  }
  return ring;
}

/**
 * Build the versioned NES2 extension block. `length` is the UTF-8 byte length
 * of the payload's JSON representation (same role as the length field in the
 * Game Boy GB22/GB23 block).
 */
export function createNesSaveStateBlock(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new TypeError('NES2 save-state payload must be an object');
  }
  const text = JSON.stringify(payload);
  return {
    tag: NES_SAVE_STATE_BLOCK_TAG,
    version: NES_SAVE_STATE_BLOCK_VERSION,
    length: utf8ByteLength(text),
    payload,
  };
}

/**
 * Validate a NES2 block and return its payload. Throws a descriptive error
 * for a missing block, unknown tag/version or a length that does not match
 * the payload; callers run this before mutating any emulator state.
 */
export function validateNesSaveStateBlock(block) {
  if (!block || typeof block !== 'object' || Array.isArray(block)) {
    throw new Error('NES save state version 2 is missing the NES2 extension block');
  }
  if (block.tag !== NES_SAVE_STATE_BLOCK_TAG) {
    throw new Error(
      `Invalid NES2 save-state block: unsupported tag ${JSON.stringify(block.tag)} (expected "${NES_SAVE_STATE_BLOCK_TAG}")`,
    );
  }
  if (block.version !== NES_SAVE_STATE_BLOCK_VERSION) {
    throw new Error(
      `Invalid NES2 save-state block: unsupported version ${String(block.version)} (expected ${NES_SAVE_STATE_BLOCK_VERSION})`,
    );
  }
  const payload = block.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid NES2 save-state block: payload must be an object');
  }
  if (!Number.isInteger(block.length) || block.length < 0) {
    throw new Error('Invalid NES2 save-state block: length must be a non-negative integer');
  }
  const actual = utf8ByteLength(JSON.stringify(payload));
  if (block.length !== actual) {
    throw new Error(
      `Invalid NES2 save-state block: payload length mismatch (block says ${block.length}, payload has ${actual})`,
    );
  }
  if (payload.cpu !== undefined) {
    if (!payload.cpu || typeof payload.cpu !== 'object' || Array.isArray(payload.cpu)) {
      throw new Error('Invalid NES2 save-state block: cpu payload must be an object');
    }
    if (payload.cpu.version !== undefined && payload.cpu.version !== 1 && payload.cpu.version !== 2) {
      throw new Error(
        `Invalid NES2 save-state block: unsupported CPU state version ${String(payload.cpu.version)}`,
      );
    }
    if (payload.cpu.cycleBase !== undefined) {
      if (!Number.isInteger(payload.cpu.cycleBase) || payload.cpu.cycleBase < 0) {
        throw new Error('Invalid NES2 save-state block: cpu.cycleBase must be a non-negative integer');
      }
    }
    if (payload.cpu.version === 2 && payload.cpu.cycleBase === undefined) {
      throw new Error('Invalid NES2 save-state block: CPU state version 2 requires cpu.cycleBase');
    }
    if (payload.cpu.busTraceBits !== undefined) {
      unpackNesBusTrace(payload.cpu.busTraceBits);
    }
  }
  for (const key of ['ppu', 'apu']) {
    if (payload[key] !== undefined && (!payload[key] || typeof payload[key] !== 'object' || Array.isArray(payload[key]))) {
      throw new Error(`Invalid NES2 save-state block: ${key} payload must be an object`);
    }
  }
  if (payload.apu?.sampleBuffer !== undefined && !Array.isArray(payload.apu.sampleBuffer)) {
    throw new Error('Invalid NES2 save-state block: apu.sampleBuffer must be an array');
  }
  if (payload.apu?.frameStatusReads !== undefined && !Array.isArray(payload.apu.frameStatusReads)) {
    throw new Error('Invalid NES2 save-state block: apu.frameStatusReads must be an array');
  }
  if (payload.mapper !== undefined) {
    if (!payload.mapper || typeof payload.mapper !== 'object' || Array.isArray(payload.mapper)) {
      throw new Error('Invalid NES2 save-state block: mapper payload must be an object');
    }
    if (payload.mapper.version !== 1 && payload.mapper.version !== 2 && payload.mapper.version !== 3) {
      throw new Error(
        `Invalid NES2 save-state block: unsupported mapper state version ${String(payload.mapper.version)} (expected 1, 2 or 3)`,
      );
    }
    if (!payload.mapper.state || typeof payload.mapper.state !== 'object' || Array.isArray(payload.mapper.state)) {
      throw new Error('Invalid NES2 save-state block: mapper.state must be an object');
    }
  }
  return payload;
}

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
  hasher.string('polycore-nes-state-v2');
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
