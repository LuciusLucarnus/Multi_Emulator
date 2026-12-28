// @ts-check
// Pure formatting and address helpers for the debugger.
// Covered by debugger/tests/format.test.mjs (no DOM needed).

/** Uppercase hex of `value`, zero-padded to `digits`. */
export function hex(value, digits = 2) {
  const n = Number.isFinite(value) ? Math.floor(value) : 0;
  const s = (n < 0 ? 0 : n).toString(16).toUpperCase();
  return s.length >= digits ? s : s.padStart(digits, '0');
}

export const hex8 = (value) => hex(value, 2);
export const hex16 = (value) => hex(value, 4);

/** Number of hex digits needed for addresses in a memory of `memorySize` bytes. */
export function addressDigits(memorySize = 0x10000) {
  const size = Math.max(2, Math.floor(Number(memorySize) || 0x10000));
  const bits = Math.ceil(Math.log2(size));
  return Math.max(4, Math.ceil(bits / 4));
}

/** "A5 00 FF" for a byte array / typed array. */
export function formatBytes(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    if (i) out += ' ';
    out += hex(bytes[i], 2);
  }
  return out;
}

/**
 * Parse a hex address typed by the user. Accepts "1F40", "0x1F40", "$1F40"
 * (case-insensitive, spaces trimmed). Returns an integer in
 * [0, memorySize) or null when the text is invalid / out of range.
 */
export function parseAddress(input, { memorySize = 0x10000 } = {}) {
  if (typeof input !== 'string') return null;
  let text = input.trim().toLowerCase();
  if (!text) return null;
  if (text.startsWith('0x')) text = text.slice(2);
  else if (text.startsWith('$')) text = text.slice(1);
  if (!/^[0-9a-f]{1,8}$/.test(text)) return null;
  const value = parseInt(text, 16);
  if (!Number.isFinite(value) || value < 0 || value >= memorySize) return null;
  return value;
}

/** Printable ASCII character or "." for a byte value. */
export function asciiForByte(value) {
  const v = value & 0xff;
  return v >= 0x20 && v <= 0x7e ? String.fromCharCode(v) : '.';
}

/** Round down to the nearest multiple of `alignment`. */
export function alignDown(value, alignment = 16) {
  const a = Math.max(1, alignment);
  return Math.floor(Math.max(0, value) / a) * a;
}

/** Clamp a memory window base so a full page fits inside memory. */
export function clampMemoryBase(base, pageSize, memorySize, alignment = 16) {
  const maxBase = Math.max(0, alignDown(Math.max(0, memorySize - pageSize), alignment));
  return Math.min(alignDown(base, alignment), maxBase);
}

/**
 * Memory window base that puts PC roughly `beforeRows` rows below the top of
 * the window.
 */
export function recenterBase(pc, pageSize, memorySize, beforeRows = 3) {
  const alignedPc = alignDown(pc, 16);
  return clampMemoryBase(alignedPc - beforeRows * 16, pageSize, memorySize);
}

/**
 * Build hex-viewer rows from a window of bytes.
 * Returns [{ address, cells: [{ value, hex, address, isPc } | null], ascii }].
 */
export function buildHexRows(bytes, { baseAddress = 0, bytesPerRow = 16, pc = null } = {}) {
  const rows = [];
  for (let offset = 0; offset < bytes.length; offset += bytesPerRow) {
    const cells = [];
    let ascii = '';
    for (let i = 0; i < bytesPerRow; i++) {
      const idx = offset + i;
      if (idx >= bytes.length) {
        cells.push(null);
        continue;
      }
      const value = bytes[idx] & 0xff;
      const address = baseAddress + idx;
      cells.push({ value, hex: hex(value, 2), address, isPc: pc !== null && address === pc });
      ascii += asciiForByte(value);
    }
    rows.push({ address: baseAddress + offset, cells, ascii });
  }
  return rows;
}

/** Format an integer with thousands separators (locale independent). */
export function formatCount(value) {
  const n = Math.max(0, Math.floor(Number.isFinite(value) ? value : 0));
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
