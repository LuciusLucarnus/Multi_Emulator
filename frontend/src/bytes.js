// @ts-check
// Small, dependency-free byte helpers shared by the mock core, save states and tests.
// They work in browsers and in Node (no Buffer / btoa needed).

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_ALPHABET.length; i++) table[B64_ALPHABET.charCodeAt(i)] = i;
  return table;
})();

/** Encode bytes (Uint8Array) as standard base64. */
export function bytesToBase64(bytes) {
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    out += B64_ALPHABET[b0 >> 2];
    out += B64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    out += has1 ? B64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)] : '=';
    out += has2 ? B64_ALPHABET[b2 & 0x3f] : '=';
  }
  return out;
}

/** Decode standard base64 into a Uint8Array. Throws on malformed input. */
export function base64ToBytes(text) {
  if (typeof text !== 'string') throw new Error('Base64 input must be a string');
  const clean = text.replace(/\s+/g, '');
  if (clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) {
    throw new Error('Invalid base64 data');
  }
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((clean.length / 4) * 3 - pad);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = B64_LOOKUP[clean.charCodeAt(i)];
    const c1 = B64_LOOKUP[clean.charCodeAt(i + 1)];
    const ch2 = clean[i + 2];
    const ch3 = clean[i + 3];
    const c2 = ch2 === '=' ? 0 : B64_LOOKUP[ch2.charCodeAt(0)];
    const c3 = ch3 === '=' ? 0 : B64_LOOKUP[ch3.charCodeAt(0)];
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) throw new Error('Invalid base64 data');
    const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[p++] = (n >> 16) & 0xff;
    if (p < out.length) out[p++] = (n >> 8) & 0xff;
    if (p < out.length) out[p++] = n & 0xff;
  }
  return out;
}

/** 32-bit FNV-1a hash, returned as unsigned integer. */
export function fnv1a32(bytes) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Format an unsigned 32-bit hash as 8 hex digits. */
export function hashHex(hash) {
  return (hash >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

/** Copy a Uint8Array into a plain Array (JSON friendly, for small slices). */
export function toArray(bytes) {
  return Array.from(bytes);
}
