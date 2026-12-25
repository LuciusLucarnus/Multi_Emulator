/**
 * PolyCore – base64 helpers for the PSX save-state blocks (VRAM, RAM pages).
 * Same byte order and whitespace-tolerant decoding as the SPU/cache blocks.
 */
const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_CHARS.length; i++) B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;

export function bytesToBase64(bytes) {
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;
    out += B64_CHARS[b0 >> 2];
    out += B64_CHARS[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < len ? B64_CHARS[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < len ? B64_CHARS[b2 & 63] : '=';
  }
  return out;
}

/** Decode base64 text into target (missing bytes become 0); returns bytes written. */
export function base64ToBytes(text, target) {
  const bytes = new Uint8Array(target.length);
  let outIndex = 0;
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 61) break; // '='
    const value = code < 128 ? B64_LOOKUP[code] : -1;
    if (value < 0) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (outIndex < bytes.length) bytes[outIndex++] = (buffer >> bits) & 0xff;
    }
  }
  target.set(bytes.subarray(0, outIndex));
  for (let i = outIndex; i < target.length; i++) target[i] = 0;
  return outIndex;
}

export function normalizeBase64(text) {
  return String(text).replace(/\s+/g, '');
}
