// @ts-check
// Small, side-effect-free iNES/NES 2.0 header summary for the frontend ROM
// info line. It parses only the header and payload sizes, so it also works
// for ROMs whose mapper is not supported yet (and therefore cannot start).
import { toUint8Array } from '../../core/Cartridge.js';
import { parseInes, isMapperSupported } from '../../systems/nes/index.js';
import { parseSmsRom } from '../../systems/sms/index.js';
import { parsePsxTestProgram, psxCdImageForProgram } from './psx-adapter.js';
import { normalizeLanguage, t } from './i18n.js';
import { NES_MAPPER_BY_ID, NES_MAPPER_TABLE } from './nes-mappers.js';

/** Display names for all 73 mappers known to PolyCore (from the mapper table). */
export const NES_MAPPER_NAMES = Object.freeze(
  Object.fromEntries(NES_MAPPER_TABLE.map((row) => [row.id, row.name])),
);

/** Known NES 2.0 submappers (non-zero values) for the mapper list. */
export const NES_KNOWN_SUBMMAPPERS = Object.freeze({
  4: Object.freeze([0, 1, 2, 3, 4, 5]), // 1 = MMC6, 2 = MMC3C, 3 = MC-ACC, 4 = NEC MMC3, 5 = T9552
  5: Object.freeze([0, 1]), // submapper 1 = MMC5A
  11: Object.freeze([0, 1, 2]), // submapper 2 = Color Dreams conflicts
  16: Object.freeze([0, 4, 5]), // 4 = FCG-1/2, 5 = LZ93D50 + 24C02 EEPROM
  19: Object.freeze([0, 1, 2, 3, 4, 5]), // 1/2 no sound, 3-5 +11..19.5 dB mix
  21: Object.freeze([0, 1, 2, 3, 4]),
  23: Object.freeze([0, 1, 2, 3, 4]),
  25: Object.freeze([0, 1, 2, 3, 4]),
  30: Object.freeze([0, 1, 2, 3, 4]),
  85: Object.freeze([0, 1, 2]), // 1 = VRC7b (no resonator), 2 = VRC7a
  210: Object.freeze([0, 1, 2]), // 1 = Namco 175, 2 = Namco 340
  215: Object.freeze([0, 1]), // 0 = UNL-8237, 1 = UNL-8237A
  232: Object.freeze([0, 1]), // 1 = Aladdin Deck Enhancer
});

/** MMC3 IRQ revision selected by the NES 2.0 submapper (unknown falls back to B). */
export const MMC3_IRQ_REVISIONS = Object.freeze({ 0: 'B', 1: 'B', 2: 'C', 3: 'MC-ACC', 4: 'A', 5: 'B' });

/** IRQ revision of mapper 4 for a NES 2.0 submapper (0/1/2/3/4/5 -> B/B/C/MC-ACC/A/B). */
export function mmc3IrqRevision(submapper = 0) {
  return MMC3_IRQ_REVISIONS[submapper] ?? 'B';
}

const MAPPER_SUBNAMES = Object.freeze({
  4: Object.freeze({ 1: 'MMC6', 2: 'MMC3C', 3: 'MC-ACC', 4: 'MMC3A', 5: 'MMC3 + T9552' }),
  5: Object.freeze({ 1: 'MMC5A' }),
  21: Object.freeze({ 1: 'VRC4a', 2: 'VRC4c', 3: 'VRC2', 4: 'VRC2' }),
  23: Object.freeze({ 1: 'VRC4f', 2: 'VRC4e', 3: 'VRC2b' }),
  25: Object.freeze({ 1: 'VRC4b', 2: 'VRC4d', 3: 'VRC2c', 4: 'VRC2' }),
  85: Object.freeze({ 1: 'VRC7b', 2: 'VRC7a' }),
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
  const isNes2 = parsed.format === 'NES 2.0';
  return {
    format: parsed.format,
    mapperId,
    mapperName,
    supported,
    submapper,
    timing: isNes2 ? parsed.region : null,
    timingByte: isNes2 ? (parsed.rawHeader?.[12] ?? 0) : null,
    irqRevision: isNes2 && mapperId === 4 ? mmc3IrqRevision(submapper) : null,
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

/** Localize the known English inspection warnings for German. */
function localizeWarning(warning, lang) {
  if (!warning || normalizeLanguage(lang) === 'en') return warning;
  if (/^No TMR SEGA header$/i.test(warning)) return t('de', 'romInfo.warnNoSegaHeader');
  const cart = /^Unknown cartridge type 0x([0-9a-f]+)$/i.exec(warning);
  if (cart) return t('de', 'romInfo.warnUnknownCart', { code: cart[1].toUpperCase() });
  const sub = /^Unknown NES 2\.0 submapper (\d+) \(mapper (\d+)\)$/i.exec(warning);
  if (sub) return t('de', 'romInfo.warnUnknownSubmapper', { n: sub[1], mapper: sub[2] });
  return warning;
}

/** One-line summary for the status bar / ROM info tooltip. */
export function formatNesRomInfo(info, lang = 'en') {
  if (!info) return '';
  const l = normalizeLanguage(lang);
  const mapperName = l === 'de' && info.mapperName === 'Unknown mapper' ? 'Unbekannter Mapper' : info.mapperName;
  const parts = [
    `Mapper #${info.mapperId} · ${mapperName}`,
    t(l, info.supported ? 'romInfo.supported' : 'romInfo.notSupported'),
  ];
  // NES 2.0 header facts first, so the new timing and MMC3 revision stay
  // visible in the narrow status line before sizes and mirroring.
  if (info.format === 'NES 2.0' && (info.submapper || info.mapperId === 4)) parts.push(t(l, 'romInfo.submapper', { n: info.submapper }));
  if (info.irqRevision) parts.push(t(l, 'romInfo.irqRevision', { rev: info.irqRevision }));
  if (info.timing) parts.push(t(l, 'romInfo.timing', { mode: timingText(info.timing, l) }));
  parts.push(
    t(l, 'romInfo.mirroring', { mode: mirroringText(info.mirroring, l) }),
    `PRG ${formatNesRomSize(info.prgSize)}`,
    `CHR ${info.hasChrRam ? `${formatNesRomSize(info.chrRamSize)} RAM` : formatNesRomSize(info.chrSize)}`,
  );
  if (NES_MAPPER_BY_ID[info.mapperId]?.approximate) parts.push(`⚠ ${t(l, 'romInfo.approximateMapper')}`);
  else if (NES_MAPPER_BY_ID[info.mapperId]?.undetermined) parts.push(`⚠ ${t(l, 'romInfo.undeterminedMapper')}`);
  // Round 28/31: documented MMC5 parts and model limits as info hints (never warnings).
  if (info.mapperId === 5 && info.supported) {
    parts.push(`ℹ ${t(l, 'romInfo.mmc5Facts')}`);
    parts.push(`ℹ ${t(l, 'romInfo.mmc5Limits')}`);
  }
  // Round 31: core-wide model notes for supported NES ROMs (notes, not errors).
  if (info.supported) parts.push(`ℹ ${t(l, 'romInfo.nesNotes')}`);
  if (info.warning) parts.push(`⚠ ${localizeWarning(info.warning, l)}`);
  return parts.join(' · ');
}

/** Localized NES 2.0 byte-12 timing label ('ntsc', 'pal', 'multi' or 'dendy'). */
export function timingText(timing, lang = 'en') {
  const l = normalizeLanguage(lang);
  const mode = String(timing ?? '').toLowerCase();
  if (mode === 'pal') return t(l, 'romInfo.timingPal');
  if (mode === 'dendy') return t(l, 'romInfo.timingDendy');
  if (mode === 'multi') return t(l, 'romInfo.timingMulti');
  if (mode === 'ntsc') return t(l, 'romInfo.timingNtsc');
  return '—';
}

/** Localized mirroring label for iNES headers ('vertical', 'horizontal', 'four'). */
export function mirroringText(mirroring, lang = 'en') {
  const l = normalizeLanguage(lang);
  const mode = String(mirroring ?? '').toLowerCase();
  if (mode === 'vertical') return t(l, 'romInfo.mirroringVertical');
  if (mode === 'horizontal') return t(l, 'romInfo.mirroringHorizontal');
  if (mode === 'four' || mode === 'four-screen') return t(l, 'romInfo.mirroringFour');
  if (mode === 'single' || mode === 'single-high') return t(l, 'romInfo.mirroringSingle');
  return t(l, 'romInfo.mirroringUnknown');
}

// Game Boy cartridge type -> PolyCore mapper id/name (same ids as the GB
// core's gb_debug_u32()[5]). Ads with unknown types report mapper #5.
const GB_CART_TYPES = Object.freeze({
  0x00: { id: 0, name: 'ROM-only' },
  0x01: { id: 1, name: 'MBC1' },
  0x02: { id: 1, name: 'MBC1' },
  0x03: { id: 1, name: 'MBC1' },
  0x05: { id: 4, name: 'MBC2' },
  0x06: { id: 4, name: 'MBC2' },
  0x08: { id: 0, name: 'ROM-only' },
  0x09: { id: 0, name: 'ROM-only' },
  0x0b: { id: 9, name: 'MMM01' },
  0x0c: { id: 9, name: 'MMM01' },
  0x0d: { id: 9, name: 'MMM01' },
  0x0f: { id: 2, name: 'MBC3' },
  0x10: { id: 2, name: 'MBC3' },
  0x11: { id: 2, name: 'MBC3' },
  0x12: { id: 2, name: 'MBC3' },
  0x13: { id: 2, name: 'MBC3' },
  0x19: { id: 3, name: 'MBC5' },
  0x1a: { id: 3, name: 'MBC5' },
  0x1b: { id: 3, name: 'MBC5' },
  0x1c: { id: 3, name: 'MBC5' },
  0x1d: { id: 3, name: 'MBC5' },
  0x1e: { id: 3, name: 'MBC5' },
  0x20: { id: 12, name: 'MBC6' },
  0x22: { id: 6, name: 'MBC7' },
  0xfc: { id: 11, name: 'Game Boy Camera' },
  0xfd: { id: 10, name: 'TAMA5' },
  0xfe: { id: 8, name: 'HuC3' },
  0xff: { id: 7, name: 'HuC1' },
});

const GB_ROM_SIZE_CODES = Object.freeze({
  0x00: 32 * 1024,
  0x01: 64 * 1024,
  0x02: 128 * 1024,
  0x03: 256 * 1024,
  0x04: 512 * 1024,
  0x05: 1024 * 1024,
  0x06: 2 * 1024 * 1024,
  0x07: 4 * 1024 * 1024,
  0x08: 8 * 1024 * 1024,
  0x52: 72 * 16 * 1024,
  0x53: 80 * 16 * 1024,
  0x54: 96 * 16 * 1024,
});

const GB_RAM_SIZES = Object.freeze([0, 2048, 8192, 32768, 131072, 65536]);

/**
 * Inspect a Game Boy / Game Boy Color image from its 0x150-byte header.
 * Works without the Nintendo logo (homebrew and PolyCore test ROMs omit it).
 * Returns null for files too small to carry a GB header.
 */
export function inspectGbRom(input) {
  const bytes = toUint8Array(input);
  if (bytes.length < 0x150) return null;
  const cartType = bytes[0x147];
  const entry = GB_CART_TYPES[cartType];
  const mapperId = entry ? entry.id : 5;
  const mapperName = entry ? entry.name : 'Unsupported';
  const supported = !!entry;
  const romSizeCode = bytes[0x148];
  const prgSize = GB_ROM_SIZE_CODES[romSizeCode] ?? bytes.length;
  const ramSize = GB_RAM_SIZES[bytes[0x149]] ?? 0;
  const cgbFlag = bytes[0x143];
  const cgb = (cgbFlag & 0x80) !== 0;
  let title = '';
  for (let i = 0x134; i < 0x144; i++) {
    const c = bytes[i];
    if (c === 0) break;
    if (c >= 0x20 && c < 0x7f) title += String.fromCharCode(c);
  }
  const warning = entry ? null : `Unknown cartridge type 0x${cartType.toString(16).padStart(2, '0').toUpperCase()}`;
  return {
    system: 'gb',
    format: 'GB',
    mapperId,
    mapperName,
    supported,
    cartType,
    title,
    cgb,
    sgb: bytes[0x146] === 0x03 && !cgb,
    prgSize,
    chrSize: 0,
    hasChrRam: false,
    ramSize,
    warning,
  };
}

/** One-line summary for Game Boy / Game Boy Color ROMs. */
export function formatGbRomInfo(info, lang = 'en') {
  if (!info) return '';
  const l = normalizeLanguage(lang);
  const parts = [
    `Mapper #${info.mapperId} · ${info.mapperName}`,
    t(l, info.supported ? 'romInfo.supported' : 'romInfo.notSupported'),
    `PRG ${formatNesRomSize(info.prgSize)}`,
    'CHR —',
    `RAM ${formatNesRomSize(info.ramSize)}`,
  ];
  if (Number.isInteger(info.cartType)) parts.push(`type 0x${info.cartType.toString(16).padStart(2, '0').toUpperCase()}`);
  if (info.warning) parts.push(`⚠ ${localizeWarning(info.warning, l)}`);
  return parts.join(' · ');
}

/** Inspect a Master System / Game Gear image without starting a core. */
export function inspectSmsRom(input, systemId = 'sms') {
  const bytes = toUint8Array(input);
  if (!bytes.length) return null;
  const cart = parseSmsRom(bytes, { model: systemId === 'gg' ? 'gg' : 'sms' });
  const sega = cart.mapper === 'sega';
  return {
    system: 'sms',
    format: systemId === 'gg' ? 'GG' : 'SMS',
    mapperId: sega ? 0 : 1,
    mapperName: sega ? 'Sega mapper' : 'Codemasters',
    supported: true,
    title: cart.header ? cart.header.title : '',
    header: !!cart.header,
    prgSize: bytes.length,
    chrSize: 0,
    hasChrRam: false,
    ramSize: cart.battery ? 8192 : 0,
    warning: cart.header ? null : 'No TMR SEGA header',
  };
}

/** One-line summary for SMS / Game Gear ROMs. */
export function formatSmsRomInfo(info, lang = 'en') {
  if (!info) return '';
  const l = normalizeLanguage(lang);
  const parts = [
    `Mapper #${info.mapperId} · ${info.mapperName}`,
    t(l, info.supported ? 'romInfo.supported' : 'romInfo.notSupported'),
    `PRG ${formatNesRomSize(info.prgSize)}`,
    'CHR —',
  ];
  if (info.ramSize) parts.push(`RAM ${formatNesRomSize(info.ramSize)}`);
  // Round 29: documented SMS/GG core values and the three model limits as
  // info hints (never warnings); the debugger shows the live values with
  // "not available" when the core does not supply them.
  if (info.supported) {
    parts.push(`ℹ ${t(l, 'romInfo.smsFacts')}`);
    parts.push(`ℹ ${t(l, 'romInfo.smsLimits')}`);
  }
  if (info.warning) parts.push(`⚠ ${localizeWarning(info.warning, l)}`);
  return parts.join(' · ');
}

const hex8 = (value) => (value >>> 0).toString(16).toUpperCase().padStart(8, '0');

/**
 * Inspect a PSX file without creating a core (Round 32). Only plain-text
 * PolyCore hex test programs (@origin + 8-digit hex words) are supported;
 * anything else comes back with supported: false and a warning.
 */
export function inspectPsxRom(input) {
  const parsed = parsePsxTestProgram(input);
  if (parsed.ok) {
    // Round 35/42/43/44: CD-ROM and CD-audio/DMA4 test programs (R41/R48/R49
    // and R50 cd-shell-door.hex) need a CD test image; R50 MDEC and memory
    // card programs need none. The frontend loads the matching image from
    // tests/psx/images/ when the program starts from the picker (or uses the
    // image selected there).
    return {
      system: 'psx',
      supported: true,
      format: 'PolyCore PSX hex',
      origin: parsed.origin,
      entry: parsed.origin,
      physical: parsed.physical,
      wordCount: parsed.wordCount,
      size: parsed.size,
      needsImage: parsed.usesCdrom === true || parsed.usesDma4 === true,
      usesCdrom: parsed.usesCdrom === true,
      usesDma4: parsed.usesDma4 === true,
      warning: null,
    };
  }
  return {
    system: 'psx',
    supported: false,
    format: null,
    origin: null,
    entry: null,
    physical: null,
    wordCount: null,
    size: null,
    code: parsed.code,
    warning: parsed.error,
  };
}

/** One-line summary for PSX test programs plus the ℹ model limits (never warnings). */
export function formatPsxRomInfo(info, lang = 'en', name = '') {
  if (!info) return '';
  const l = normalizeLanguage(lang);
  if (!info.supported) {
    const parts = ['PSX', t(l, 'romInfo.notSupported'), `ℹ ${t(l, 'romInfo.psxNotProgram')}`];
    if (info.warning) parts.push(`⚠ ${info.warning}`);
    return parts.join(' · ');
  }
  const parts = [
    'PSX · R3000A (MIPS-I)',
    t(l, 'romInfo.supported'),
    `@${hex8(info.origin)}`,
    `${info.wordCount} words`,
    formatNesRomSize(info.size),
  ];
  if (info.needsImage) {
    const image = psxCdImageForProgram(name);
    parts.push(`ℹ ${t(l, 'romInfo.psxNeedsImage')}${image ? ` (${image.file})` : ''}`);
  }
  parts.push(
    `ℹ ${t(l, 'romInfo.psxFacts')}`,
    `ℹ ${t(l, 'romInfo.psxGteNote')}`,
    ...(/^3d-.*\.hex$/i.test(String(name || '')) ? [`ℹ ${t(l, 'romInfo.psx3dNote')}`] : []),
    `ℹ ${t(l, 'romInfo.psxTlbNote')}`,
    `ℹ ${t(l, 'romInfo.psxCacheNote')}`,
    `ℹ ${t(l, 'romInfo.psxGpuNote')}`,
    `ℹ ${t(l, 'romInfo.psxSpuNote')}`,
    `ℹ ${t(l, 'romInfo.psxCdromNote')}`,
    `ℹ ${t(l, 'romInfo.psxTimerNote')}`,
    `ℹ ${t(l, 'romInfo.psxLimits')}`,
  );
  return parts.join(' · ');
}

/** Inspect a ROM for any supported system (null for systems without a parser). */
export function inspectRom(systemId, input) {
  if (systemId === 'nes') return inspectNesRom(input);
  if (systemId === 'gb' || systemId === 'gbc') return inspectGbRom(input);
  if (systemId === 'sms' || systemId === 'gg') return inspectSmsRom(input, systemId);
  if (systemId === 'ps1') return inspectPsxRom(input);
  return null;
}

/** Format any ROM info object for the #rom-info status line. */
export function formatRomInfo(info, lang = 'en', name = '') {
  if (!info) return '';
  if (info.system === 'gb') return formatGbRomInfo(info, lang);
  if (info.system === 'sms') return formatSmsRomInfo(info, lang);
  if (info.system === 'psx') return formatPsxRomInfo(info, lang, name);
  return formatNesRomInfo(info, lang);
}
