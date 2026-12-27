/**
 * PolyCore – iNES 1.0 and NES 2.0 header parser.
 *
 * Header layout (16 bytes):
 *   0-3   "NES" 0x1A
 *   4     PRG ROM size (16 KiB units; low byte in NES 2.0)
 *   5     CHR ROM size (8 KiB units; low byte in NES 2.0)
 *   6     bit0 mirroring (0 horizontal, 1 vertical), bit1 battery,
 *         bit2 trainer, bit3 four-screen, bits4-7 mapper bits 0-3
 *   7     bits0-1 console type, bits2-3 NES 2.0 identifier (2 = NES 2.0),
 *         bits4-7 mapper bits 4-7
 *   8     NES 2.0: bits0-3 mapper bits 8-11, bits4-7 submapper
 *   9     NES 2.0: bits0-3 PRG size MSB, bits4-7 CHR size MSB
 *   10    NES 2.0: PRG-RAM/NVRAM shift counts
 *   11    NES 2.0: CHR-RAM/NVRAM shift counts
 *   12    NES 2.0: TV system (0 NTSC, 1 PAL, 2 multi, 3 Dendy)
 *   13-15 NES 2.0: misc ROM count, expansion device
 */
import { toUint8Array } from '../../core/Cartridge.js';

export const INES_HEADER_SIZE = 16;
const MAGIC = [0x4e, 0x45, 0x53, 0x1a]; // "NES\x1A"

/** Quick check used by RomFormat.detect(). */
export function isInes(bytes) {
  if (!bytes || bytes.length < INES_HEADER_SIZE) return false;
  return bytes[0] === MAGIC[0] && bytes[1] === MAGIC[1] && bytes[2] === MAGIC[2] && bytes[3] === MAGIC[3];
}

const TV_SYSTEMS = ['ntsc', 'pal', 'multi', 'dendy'];

// No real NES cartridge comes close to this. The cap keeps absurd NES 2.0
// exponent-multiplier headers from turning into huge expected sizes or copies.
const MAX_ROM_SIZE = 256 * 1024 * 1024;

/** NES 2.0 ROM size field: 12-bit bank count or exponent-multiplier notation. */
function nes2RomSize(lsb, msbNibble, unit, kind) {
  let size;
  if (msbNibble === 0x0f) {
    const exponent = lsb >> 2;
    const multiplier = (lsb & 0x03) * 2 + 1;
    if (exponent > 30) {
      throw new Error(`NES 2.0 ${kind} ROM size is too large (exponent ${exponent})`);
    }
    size = 2 ** exponent * multiplier;
  } else {
    size = ((msbNibble << 8) | lsb) * unit;
  }
  if (!Number.isSafeInteger(size) || size > MAX_ROM_SIZE) {
    throw new Error(`NES 2.0 ${kind} ROM size is too large (${size} bytes)`);
  }
  return size;
}

/** NES 2.0 RAM size shift count: 64 * 2^shift, 0 means none. */
function nes2RamSize(shift) {
  if (!Number.isInteger(shift) || shift <= 0) return 0;
  return 64 * 2 ** Math.min(shift, 15);
}

/**
 * Parse an iNES or NES 2.0 image.
 * @param {Uint8Array|ArrayBuffer|number[]} input
 * @returns {object} parsed header and ROM data
 */
export function parseInes(input) {
  if (Array.isArray(input) && input.length > MAX_ROM_SIZE) {
    throw new Error(`ROM image is too large (${input.length} bytes)`);
  }
  let bytes;
  try {
    bytes = toUint8Array(input);
  } catch (error) {
    throw new TypeError(`Invalid iNES ROM input: ${error.message}`);
  }
  if (bytes.length < INES_HEADER_SIZE) {
    throw new Error(`ROM is too small for an iNES header (${bytes.length} bytes)`);
  }
  if (!isInes(bytes)) {
    throw new Error('Not an iNES ROM (missing "NES\\x1A" signature)');
  }

  const flags4 = bytes[4];
  const flags5 = bytes[5];
  const flags6 = bytes[6];
  const flags7 = bytes[7];
  const nes2 = (flags7 & 0x0c) === 0x08;

  const fourScreen = (flags6 & 0x08) !== 0;
  const trainer = (flags6 & 0x04) !== 0;
  const battery = (flags6 & 0x02) !== 0;
  const mirroring = fourScreen ? 'four' : (flags6 & 0x01) ? 'vertical' : 'horizontal';

  const mapperLow = (flags6 >> 4) | (flags7 & 0xf0);
  let mapper = mapperLow;
  let submapper = 0;
  let prgRomSize;
  let chrRomSize;
  let prgRamSize = 0;
  let chrRamSize = 0;
  let region = (bytes[9] & 0x01) ? 'pal' : 'ntsc';
  let format = 'iNES';
  let consoleType = flags7 & 0x03;
  const warnings = [];

  if (nes2) {
    format = 'NES 2.0';
    mapper = mapperLow | ((bytes[8] & 0x0f) << 8);
    submapper = (bytes[8] >> 4) & 0x0f;
    prgRomSize = nes2RomSize(flags4, bytes[9] & 0x0f, 16384, 'PRG');
    chrRomSize = nes2RomSize(flags5, (bytes[9] >> 4) & 0x0f, 8192, 'CHR');
    prgRamSize = nes2RamSize(bytes[10] & 0x0f) + nes2RamSize((bytes[10] >> 4) & 0x0f);
    chrRamSize = nes2RamSize(bytes[11] & 0x0f) + nes2RamSize((bytes[11] >> 4) & 0x0f);
    consoleType = flags7 & 0x03;
    // Byte 12 bits 2-7 are reserved and must be zero; an unknown encoding
    // falls back to NTSC. Code 2 ("multiple region") keeps its parsed name
    // and is mapped to NTSC by the console, like an unknown value.
    region = (bytes[12] & 0xfc) !== 0 ? 'ntsc' : (TV_SYSTEMS[bytes[12] & 0x03] ?? 'ntsc');
    if ((bytes[12] & 0xfc) !== 0) {
      warnings.push(`NES 2.0 byte 12 has reserved bits set (0x${bytes[12].toString(16)}); TV system falls back to NTSC`);
    } else if ((bytes[12] & 0x03) === 2) {
      warnings.push('NES 2.0 TV system is "multiple region"; loaded with NTSC timing');
    }
    if (consoleType === 3) {
      warnings.push(`NES 2.0 console type 3 (extended) is not modelled; loaded as a standard NES`);
    } else if (consoleType !== 0) {
      warnings.push(`NES 2.0 console type ${consoleType} (Vs. System/PlayChoice) is not modelled; loaded as a standard NES`);
    }
    if (prgRamSize > 0x10000) {
      warnings.push(`NES 2.0 PRG-RAM size ${prgRamSize} bytes exceeds the 65536-byte core cap; cartridge clamps it`);
    }
    if (chrRamSize > 0x20000) {
      warnings.push(`NES 2.0 CHR-RAM size ${chrRamSize} bytes exceeds the 131072-byte core cap; cartridge clamps it`);
    }
  } else {
    prgRomSize = flags4 * 16384;
    chrRomSize = flags5 * 8192;
    // Byte 7 bits 2-3 should be 00 for iNES 1.0. 01 and 11 are archaic
    // encodings that some old headers used; load them as plain iNES with a note.
    if ((flags7 & 0x0c) !== 0) {
      warnings.push(`iNES header uses archaic byte 7 bits 2-3 (0x${(flags7 & 0x0c).toString(16)}); loaded as iNES 1.0`);
    }
  }
  if (trainer) {
    warnings.push('Trainer present: 512 bytes are loaded into PRG-RAM at $7000-$71FF');
  }

  if (prgRomSize === 0) throw new Error(`${format} ROM has no PRG ROM`);
  if (!Number.isSafeInteger(prgRomSize) || !Number.isSafeInteger(chrRomSize)) {
    throw new Error(`${format} ROM size is too large`);
  }
  if (chrRomSize === 0 && chrRamSize === 0) chrRamSize = 8192; // CHR RAM board

  const trainerOffset = INES_HEADER_SIZE;
  const dataOffset = trainerOffset + (trainer ? 512 : 0);
  const expected = dataOffset + prgRomSize + chrRomSize;
  if (!Number.isSafeInteger(expected)) {
    throw new Error(`${format} ROM size is too large`);
  }
  if (bytes.length < expected) {
    throw new Error(`${format} ROM is truncated: expected ${expected} bytes, got ${bytes.length}`);
  }

  const prgRom = bytes.slice(dataOffset, dataOffset + prgRomSize);
  const chrRom = bytes.slice(dataOffset + prgRomSize, dataOffset + prgRomSize + chrRomSize);
  const trainerData = trainer ? bytes.slice(trainerOffset, trainerOffset + 512) : null;

  return {
    format,
    mapper,
    submapper,
    prgRom,
    chrRom,
    prgRomSize,
    chrRomSize,
    prgRamSize,
    chrRamSize,
    prgBanks: prgRomSize / 16384,
    chrBanks: chrRomSize / 8192,
    mirroring,
    battery,
    trainer,
    trainerData,
    fourScreen,
    region,
    consoleType,
    hasChrRam: chrRomSize === 0,
    warnings,
    rawHeader: Array.from(bytes.subarray(0, INES_HEADER_SIZE)),
  };
}
