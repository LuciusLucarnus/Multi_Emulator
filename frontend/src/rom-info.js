// Small, side-effect-free iNES/NES 2.0 header summary for the frontend ROM
// info line. It parses only the header and payload sizes, so it also works
// for ROMs whose mapper is not supported yet (and therefore cannot start).
import { toUint8Array } from '../../core/Cartridge.js';
import { parseInes, isMapperSupported } from '../../systems/nes/index.js';

/** Display names for the mappers known to PolyCore. */
export const NES_MAPPER_NAMES = Object.freeze({
  0: 'NROM',
  1: 'MMC1',
  2: 'UxROM',
  3: 'CNROM',
  4: 'MMC3',
  5: 'MMC5',
  6: 'MMC3 clone',
  7: 'AxROM',
  9: 'MMC2',
  10: 'MMC4',
  11: 'Color Dreams',
  16: 'Bandai FCG',
  18: 'Jaleco SS88006',
  19: 'Namco 163',
  21: 'VRC4a/c',
  28: 'Action 53',
  30: 'UNROM 512',
  23: 'VRC4e/f',
  24: 'VRC6a',
  25: 'VRC4b/d',
  26: 'VRC6b',
  33: 'Taito TC0190',
  48: 'Taito TC0690',
  64: 'Tengen RAMBO-1',
  66: 'GxROM',
  67: 'Sunsoft-3',
  68: 'Sunsoft-4',
  69: 'Sunsoft FME-7',
  71: 'Camerica',
  85: 'VRC7',
  111: 'Cheapocabra',
  158: 'Tengen RAMBO-1',
  159: 'Bandai FCG',
  210: 'Namco 175/340',
  215: 'Sugar Softec UNL-8237',
  232: 'Codemasters Quattro',
});

/** Known NES 2.0 submappers (non-zero values) for the mapper list. */
export const NES_KNOWN_SUBMMAPPERS = Object.freeze({
  4: Object.freeze([0, 1, 2, 3, 4, 5]), // 1 = MMC6, 2 = MMC3C, 3 = MC-ACC, 4 = NEC MMC3, 5 = T9552
  5: Object.freeze([0, 1]), // submapper 1 = MMC5A
  11: Object.freeze([0, 1, 2]), // submapper 2 = Color Dreams conflicts
  16: Object.freeze([0, 4, 5]), // 4 = FCG-1/2, 5 = LZ93D50 + 24C02 EEPROM
  21: Object.freeze([0, 1, 2, 3, 4]),
  23: Object.freeze([0, 1, 2, 3]),
  25: Object.freeze([0, 1, 2, 3, 4]),
  30: Object.freeze([0, 1, 2, 3, 4]),
  210: Object.freeze([0, 1, 2]), // 1 = Namco 175, 2 = Namco 340
  215: Object.freeze([0, 1]), // 0 = UNL-8237, 1 = UNL-8237A
  232: Object.freeze([0, 1]), // 1 = Aladdin Deck Enhancer
});

const MAPPER_SUBNAMES = Object.freeze({
  4: Object.freeze({ 1: 'MMC6', 5: 'MMC3 + T9552' }),
  5: Object.freeze({ 1: 'MMC5A' }),
  21: Object.freeze({ 1: 'VRC4a', 2: 'VRC4c', 3: 'VRC2', 4: 'VRC2' }),
  23: Object.freeze({ 1: 'VRC4f', 2: 'VRC4e', 3: 'VRC2b' }),
  25: Object.freeze({ 1: 'VRC4b', 2: 'VRC4d', 3: 'VRC2c', 4: 'VRC2' }),
  210: Object.freeze({ 1: 'Namco 175', 2: 'Namco 340' }),
  215: Object.freeze({ 0: 'Sugar Softec UNL-8237', 1: 'Sugar Softec UNL-8237A' }),
  232: Object.freeze({ 1: 'Codemasters Quattro (Aladdin)' }),
});

/** Display name for a mapper ID (and optional NES 2.0 submapper). */
export function nesMapperName(mapperId, submapper = 0) {
  const variant = MAPPER_SUBNAMES[mapperId]?.[submapper];
  return variant ?? NES_MAPPER_NAMES[mapperId] ?? 'Unknown mapper';
}

/** Format a ROM size in the compact KiB/B notation used by the status line. */
export function formatNesRomSize(bytes) {
  const size = Number(bytes) || 0;
  if (size > 0 && size % 1024 === 0) return `${size / 1024} KiB`;
  return `${size} B`;
}

/**
 * Inspect an iNES/NES 2.0 image without creating a core.
 * Returns null for non-NES or malformed input.
 */
export function inspectNesRom(input) {
  let parsed;
  try {
    parsed = parseInes(toUint8Array(input));
  } catch {
    return null;
  }
  const mapperId = parsed.mapper;
  const submapper = parsed.submapper ?? 0;
  const mapperName = nesMapperName(mapperId, submapper);
  const supported = isMapperSupported(mapperId);
  const knownSubmappers = NES_KNOWN_SUBMMAPPERS[mapperId] ?? [0];
  const unknownSubmapper =
    parsed.format === 'NES 2.0' && submapper !== 0 && !knownSubmappers.includes(submapper);
  const warning = unknownSubmapper
    ? `Unknown NES 2.0 submapper ${submapper} (mapper ${mapperId})`
    : null;
  return {
    format: parsed.format,
    mapperId,
    mapperName,
    supported,
    submapper,
    prgSize: parsed.prgRomSize,
    chrSize: parsed.chrRomSize,
    hasChrRam: parsed.hasChrRam,
    chrRamSize: parsed.chrRamSize,
    mirroring: parsed.mirroring,
    battery: parsed.battery,
    unknownSubmapper,
    warning,
  };
}

/** One-line summary for the status bar / ROM info tooltip. */
export function formatNesRomInfo(info) {
  if (!info) return '';
  const parts = [
    `Mapper #${info.mapperId} · ${info.mapperName}`,
    info.supported ? 'supported' : 'not supported',
    `PRG ${formatNesRomSize(info.prgSize)}`,
    `CHR ${info.hasChrRam ? `${formatNesRomSize(info.chrRamSize)} RAM` : formatNesRomSize(info.chrSize)}`,
  ];
  if (info.format === 'NES 2.0' && info.submapper) parts.push(`submapper ${info.submapper}`);
  if (info.warning) parts.push(`⚠ ${info.warning}`);
  return parts.join(' · ');
}
