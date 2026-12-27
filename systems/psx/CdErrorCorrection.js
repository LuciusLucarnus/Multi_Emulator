/**
 * PolyCore – PlayStation 1 CD-ROM EDC/ECC and subchannel-Q (Round 49).
 *
 * Sources:
 * - ECMA-130 Annex A / PSX-SPX "CDROM Disk Format":
 *   - Mode 1: sync(12), header(4), data(2048), EDC(4, bytes 0..2063),
 *     zero(8, bytes 2068..2075), ECC P(172, 2076..2247), ECC Q(104,
 *     2248..2351). Header bytes take part in ECC.
 *   - Mode 2 Form 1: sync(12), header(4), subheader+copy(8), data(2048),
 *     EDC(4, bytes 16..2071), ECC P(172, 2076..2247), ECC Q(104,
 *     2248..2351). Header bytes are treated as zero for ECC.
 *   - Mode 2 Form 2: sync(12), header(4), subheader+copy(8), data(2324),
 *     EDC(4, bytes 16..2347 at 2348..2351); no ECC.
 *   - EDC is CRC-32 with reflected polynomial 0xD8018001 (ECMA-130).
 *   - ECC is the Reed-Solomon P/Q code over GF(2^8) with polynomial 0x11D
 *     (86x24 P rows, 52x43 Q rows); implementation mirrors the canonical
 *     ECMA-130 eccedc algorithm (ecc_f_lut/ecc_b_lut, major/minor indexing).
 * - CD subchannel Q (ECMA-130 / libcdio): 12 bytes = control/ADR, TNO,
 *   index, relative MSF (3 BCD), absolute MSF (3 BCD), CRC-16 (2 bytes,
 *   big-endian) over the first 9 bytes; CRC-16 CCITT polynomial 0x1021,
 *   initial 0, final one's complement. The drive synthesises Q from the
 *   track/index position; GetlocP returns Q bytes 1..8 (TNO, index, rel,
 *   abs), GetlocL returns header+subheader for data sectors.
 *
 * All functions are pure and work on caller-supplied raw 2352-byte sectors.
 */

export const CD_RAW_SECTOR_SIZE = 2352;
export const CD_EDC_POLY = 0xd8018001;
export const CD_Q_CRC_POLY = 0x1021;
export const CD_SUBCHANNEL_Q_SIZE = 12;

const ECC_F_LUT = new Uint8Array(256);
const ECC_B_LUT = new Uint8Array(256);
const EDC_LUT = new Uint32Array(256);
const CRC16_LUT = new Uint16Array(256);

for (let i = 0; i < 256; i++) {
  const j = ((i << 1) ^ ((i & 0x80) !== 0 ? 0x11d : 0)) & 0xff;
  ECC_F_LUT[i] = j;
  ECC_B_LUT[i ^ j] = i;
  let edc = i;
  for (let bit = 0; bit < 8; bit++) {
    edc = (edc >>> 1) ^ ((edc & 1) !== 0 ? CD_EDC_POLY : 0);
  }
  EDC_LUT[i] = edc >>> 0;
  let crc = i << 8;
  for (let bit = 0; bit < 8; bit++) {
    crc = ((crc << 1) ^ ((crc & 0x8000) !== 0 ? CD_Q_CRC_POLY : 0)) & 0xffff;
  }
  CRC16_LUT[i] = crc;
}

/** CRC-32 EDC over a byte range (start defaults to 0, end defaults to length). */
export function computeEdc(bytes, start = 0, end = bytes.length) {
  let edc = 0;
  for (let i = start; i < end; i++) {
    edc = ((edc >>> 8) ^ EDC_LUT[(edc ^ bytes[i]) & 0xff]) >>> 0;
  }
  return edc >>> 0;
}

function readU32Le(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function writeU32Le(bytes, offset, value) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

/**
 * Compute one ECC parity block (P or Q) over the sector source range.
 * sourceByte(index) maps the 4 address bytes + data bytes (bytes 12..).
 */
function computeEccBlock(sector, zeroAddress, majorCount, minorCount, majorMult, minorInc) {
  const size = majorCount * minorCount;
  const out = new Uint8Array(majorCount * 2);
  const sourceByte = (index) => {
    if (index < 4) return zeroAddress ? 0 : (sector[12 + index] & 0xff);
    return sector[12 + index] & 0xff;
  };
  for (let major = 0; major < majorCount; major++) {
    let index = (major >> 1) * majorMult + (major & 1);
    let eccA = 0;
    let eccB = 0;
    for (let minor = 0; minor < minorCount; minor++) {
      const temp = sourceByte(index);
      eccA ^= temp;
      eccB ^= temp;
      eccA = ECC_F_LUT[eccA];
      index += minorInc;
      if (index >= size) index -= size;
    }
    eccA = ECC_B_LUT[ECC_F_LUT[eccA] ^ eccB];
    out[major] = eccA;
    out[major + majorCount] = eccA ^ eccB;
  }
  return out;
}

function eccMatches(sector, zeroAddress, majorCount, minorCount, majorMult, minorInc, offset) {
  const computed = computeEccBlock(sector, zeroAddress, majorCount, minorCount, majorMult, minorInc);
  for (let i = 0; i < computed.length; i++) {
    if ((sector[offset + i] & 0xff) !== computed[i]) return false;
  }
  return true;
}

/**
 * Generate EDC and ECC in place for a Mode 1 or Mode 2 Form 1 sector.
 * For Mode 2 Form 2 only the 4-byte EDC at 2348 is generated. Returns the
 * raw sector. Unknown modes are left untouched.
 */
export function generateSectorEdcEcc(sector) {
  const bytes = sector instanceof Uint8Array ? sector : Uint8Array.from(sector);
  if (bytes.length < CD_RAW_SECTOR_SIZE) throw new RangeError(`CD sector too short (${bytes.length} bytes)`);
  const mode = bytes[15];
  if (mode === 1) {
    const edc = computeEdc(bytes, 0, 0x810);
    writeU32Le(bytes, 0x810, edc);
    for (let i = 0x814; i < 0x81c; i++) bytes[i] = 0;
    const p = computeEccBlock(bytes, false, 86, 24, 2, 86);
    bytes.set(p, 0x81c);
    const q = computeEccBlock(bytes, false, 52, 43, 86, 88);
    bytes.set(q, 0x8c8);
    return bytes;
  }
  if (mode === 2) {
    const form2 = (bytes[18] & 0x20) !== 0;
    if (form2) {
      const edc = computeEdc(bytes, 16, 0x92c);
      writeU32Le(bytes, 0x92c, edc);
      return bytes;
    }
    const edc = computeEdc(bytes, 16, 0x818);
    writeU32Le(bytes, 0x818, edc);
    const p = computeEccBlock(bytes, true, 86, 24, 2, 86);
    bytes.set(p, 0x81c);
    const q = computeEccBlock(bytes, true, 52, 43, 86, 88);
    bytes.set(q, 0x8c8);
    return bytes;
  }
  return bytes;
}

/**
 * Verify EDC/ECC of a raw sector. Returns:
 * { mode, form, hasEdc, hasEcc, edcOk, eccOk, eccPOk, eccQOk,
 *   edcStored, edcComputed, dataError }
 * Mode 1 / Mode 2 Form 1: EDC and ECC P/Q. Mode 2 Form 2: EDC only (a stored
 * EDC of 0 is accepted as "no EDC" per ECMA-130 convention for non-XA Form 2).
 * Audio sectors (no valid sync/mode) return hasEdc/hasEcc false and are ok.
 */
export function verifySectorEdcEcc(sector) {
  const bytes = sector instanceof Uint8Array ? sector : Uint8Array.from(sector);
  if (bytes.length < CD_RAW_SECTOR_SIZE) throw new RangeError(`CD sector too short (${bytes.length} bytes)`);
  const mode = bytes[15];
  const result = {
    mode,
    form: 0,
    hasEdc: false,
    hasEcc: false,
    edcOk: true,
    eccOk: true,
    eccPOk: true,
    eccQOk: true,
    edcStored: 0,
    edcComputed: 0,
    dataError: false,
  };
  if (mode === 1) {
    result.form = 1;
    result.hasEdc = true;
    result.hasEcc = true;
    result.edcStored = readU32Le(bytes, 0x810);
    result.edcComputed = computeEdc(bytes, 0, 0x810);
    result.edcOk = result.edcStored === result.edcComputed;
    result.eccPOk = eccMatches(bytes, false, 86, 24, 2, 86, 0x81c);
    result.eccQOk = eccMatches(bytes, false, 52, 43, 86, 88, 0x8c8);
    result.eccOk = result.eccPOk && result.eccQOk;
    result.dataError = !result.edcOk || !result.eccOk;
    return result;
  }
  if (mode === 2) {
    const form2 = (bytes[18] & 0x20) !== 0;
    result.form = form2 ? 2 : 1;
    result.hasEdc = true;
    if (form2) {
      result.edcStored = readU32Le(bytes, 0x92c);
      result.edcComputed = computeEdc(bytes, 16, 0x92c);
      result.edcOk = result.edcStored === result.edcComputed || result.edcStored === 0;
      result.dataError = !result.edcOk;
      return result;
    }
    result.hasEcc = true;
    result.edcStored = readU32Le(bytes, 0x818);
    result.edcComputed = computeEdc(bytes, 16, 0x818);
    result.edcOk = result.edcStored === result.edcComputed;
    result.eccPOk = eccMatches(bytes, true, 86, 24, 2, 86, 0x81c);
    result.eccQOk = eccMatches(bytes, true, 52, 43, 86, 88, 0x8c8);
    result.eccOk = result.eccPOk && result.eccQOk;
    result.dataError = !result.edcOk || !result.eccOk;
    return result;
  }
  return result;
}

/** CRC-16 used for subchannel Q (first 9 bytes -> 16-bit value). */
export function subchannelQCrc(bytes) {
  let crc = 0;
  for (let i = 0; i < 9; i++) {
    crc = (((crc << 8) & 0xffff) ^ CRC16_LUT[((crc >>> 8) ^ (bytes[i] & 0xff)) & 0xff]) & 0xffff;
  }
  return (~crc) & 0xffff;
}

/**
 * Build the 12-byte subchannel Q for a position:
 *   [control/adr, TNO BCD, index BCD, rel mm:ss:ff BCD, abs mm:ss:ff BCD,
 *    CRC16 high, CRC16 low]
 * `control` defaults to 0x41 (data track, ADR 1) or 0x01 (audio track).
 */
export function buildSubchannelQ({
  controlAdr,
  trackNumberBcd,
  indexBcd = 0x01,
  relativeBcd,
  absoluteBcd,
}) {
  const q = new Uint8Array(CD_SUBCHANNEL_Q_SIZE);
  q[0] = controlAdr & 0xff;
  q[1] = trackNumberBcd & 0xff;
  q[2] = indexBcd & 0xff;
  q[3] = relativeBcd[0] & 0xff;
  q[4] = relativeBcd[1] & 0xff;
  q[5] = relativeBcd[2] & 0xff;
  q[6] = absoluteBcd[0] & 0xff;
  q[7] = absoluteBcd[1] & 0xff;
  q[8] = absoluteBcd[2] & 0xff;
  const crc = subchannelQCrc(q);
  q[9] = (crc >>> 8) & 0xff;
  q[10] = crc & 0xff;
  // Byte 11 is unused/reserved in the raw 12-byte Q transfer (0).
  q[11] = 0;
  return q;
}

/** Verify a 12-byte subchannel Q: CRC over bytes 0..8 matches bytes 9..10. */
export function verifySubchannelQ(q) {
  if (!q || q.length < 11) return false;
  const crc = subchannelQCrc(q);
  return ((q[9] & 0xff) === ((crc >>> 8) & 0xff)) && ((q[10] & 0xff) === (crc & 0xff));
}

/** GetlocP payload = Q bytes 1..8 (TNO, index, relative MSF, absolute MSF). */
export function subchannelLocPBytes(q) {
  return Uint8Array.from(q.subarray(1, 9));
}
