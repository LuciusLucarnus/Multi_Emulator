// @ts-check
// Round 48: picker entries for the test ROMs that the core generators write
// into build/roms/ (Round 53 NES PPU edge cases, Round 54 SMS/GG flag and
// mapper smoke-test ROMs, Round 55 SMS collision/limit ROM). They are NOT part
// of tests/roms/ or ROM_CATALOG / FRONTEND_ROM_CATALOG (342 entries), so
// roms:check and the core tests keep their 315/342 counts. The picker and ROM
// info use PICKER_ROM_CATALOG = FRONTEND_ROM_CATALOG + ROUND48_ROM_CATALOG.
import { supportedMappers, mapperSupportInfo } from '../../systems/nes/index.js';

const summaryText = (de, en) => Object.freeze({ de, en });

// Names for the mapper smoke-test ROMs (fallback: "Mapper <id>").
const MAPPER_NAMES = Object.freeze({
  0: 'NROM', 1: 'MMC1', 2: 'UxROM', 3: 'CNROM', 4: 'MMC3', 5: 'MMC5', 6: 'FFE',
  7: 'AxROM', 9: 'MMC2', 10: 'MMC4', 11: 'Color Dreams', 15: '100-in-1',
  16: 'Bandai FCG', 18: 'Jaleco SS88006', 19: 'Namco 163', 21: 'VRC4a',
  22: 'VRC2a', 23: 'VRC4', 24: 'VRC6a', 25: 'VRC2c/VRC4', 26: 'VRC6b',
  28: 'Action 53', 30: 'UNROM 512', 33: 'TC0190', 34: 'BNROM/NINA-001',
  48: 'TC0690', 64: 'RAMBO-1', 66: 'GxROM', 67: 'Sunsoft-3', 68: 'Sunsoft-4',
  69: 'FME-7', 71: 'Camerica', 75: 'VRC1', 78: 'Irem', 79: 'NINA-03/06',
  85: 'VRC7', 93: 'Sunsoft-2', 105: 'NES-EVENT', 111: 'GTROM/Cheapocabra',
  113: 'HES NTD-8', 115: 'Kasheng SFC', 118: 'TxSROM', 119: 'TQROM',
  180: 'inverted UxROM', 185: 'CNROM copy protection', 206: 'Namco 118 (DxROM)',
  210: 'Namco 175/340', 215: 'UNL-8237', 232: 'Codemasters Quattro',
  240: 'CnE multicart', 241: 'BxROM', 242: 'UNL-43272',
  243: 'Sachen SA-020A', 244: 'C&E Decathlon', 245: 'Waixing F003',
  246: 'C&E G0151-1', 248: 'Kasheng SFC', 249: 'Waixing T9552',
  250: 'Nitra multicart', 251: 'GA23C', 252: 'Waixing VRC4e (6/7)',
  253: 'Waixing VRC4e (4/5)', 254: 'BTL Pikachu Y2K', 255: '1-in-1',
});

const mapperName = (id) => MAPPER_NAMES[id] ?? `Mapper ${id}`;

function generatedEntry({ file, group, de, en, summary, keywords, topic, mapper = null }) {
  return Object.freeze({
    file,
    path: `build/roms/${file}`,
    group,
    de,
    en,
    keywords,
    summary: summaryText(summary[0], summary[1]),
    topic,
    mapper,
    generated: true,
  });
}

const ROUND53_CATALOG = Object.freeze([
  generatedEntry({
    file: 'polycore-r53-sprite0.nes',
    group: 'nes',
    de: 'Runde 53 · Sprite-0-Regeln über drei Frames',
    en: 'Round 53 · sprite-0 rules across three frames',
    summary: [
      'Drei Frames prüfen die Sprite-0-Regeln: transparenter Sprite-Pixel über undurchsichtigem Hintergrund trifft nicht, undurchsichtiges Sprite 0 bei X=64 trifft, bei X=255 nie; Ergebnis in $0300-$0302, $030F = $A5 bei Erfolg.',
      'Three frames check the sprite-0 rules: transparent sprite pixel over opaque background does not hit, opaque sprite 0 at X=64 hits, at X=255 never; result in $0300-$0302, $030F = $A5 on success.',
    ],
    keywords: 'nes famicom round 53 r53 sprite 0 sprite-0 hit treffer x=64 x=255 transparent drei frames ppu',
    topic: 'video',
  }),
  generatedEntry({
    file: 'polycore-r53-8x16.nes',
    group: 'nes',
    de: 'Runde 53 · 8×16-Sprites, V-Flip und $3F10-Spiegel',
    en: 'Round 53 · 8×16 sprites, V-flip and $3F10 mirror',
    summary: [
      '8×16-Sprite mit vertikalem Flip (das ganze 16-Pixel-Paar gespiegelt) und der Palette-Spiegel $3F10 → $3F00: schreibt $3F10 = $2A und liest $3F00 über $2007 nach $0300.',
      '8×16 sprite with vertical flip (the whole 16-pixel pair mirrored) and the palette mirror $3F10 → $3F00: writes $3F10 = $2A and reads $3F00 through $2007 into $0300.',
    ],
    keywords: 'nes famicom round 53 r53 8x16 sprite vertikal flip v-flip palette spiegel mirror 3f10 3f00 ppu',
    topic: 'video',
  }),
]);

const ROUND54_CATALOG = Object.freeze([
  generatedEntry({
    file: 'polycore-r54-sms-overflow-off.sms',
    group: 'sms',
    de: 'SMS · Runde 54 · Sprite-Overflow bei Display aus',
    en: 'SMS · Round 54 · sprite overflow with display off',
    summary: [
      'Display aus (R1 Bit 6 = 0), neun Sprites auf einer Scanline: Der VBlank-/Frame-IRQ feuert trotzdem, und der Status-Read im IRQ-Handler muss das Overflow-Flag (Bit 6) zeigen.',
      'Display off (R1 bit 6 = 0), nine sprites on one scanline: the VBlank/frame IRQ still fires and the status read in the IRQ handler must show the overflow flag (bit 6).',
    ],
    keywords: 'sms sega master system game gear tms9918 vdp round 54 r54 sprite overflow sprite-overflow display off display aus status r1 scanline',
    topic: 'video',
  }),
  generatedEntry({
    file: 'polycore-r54-sms-nocollision-off.sms',
    group: 'sms',
    de: 'SMS · Runde 54 · Keine Kollision bei Display aus',
    en: 'SMS · Round 54 · no collision with display off',
    summary: [
      'Display aus, zwei überlappende undurchsichtige Sprites auf einer Scanline: Der Status-Read im IRQ-Handler darf das Kollisions-Flag (Bit 5) nicht zeigen.',
      'Display off, two overlapping opaque sprites on one scanline: the status read in the IRQ handler must not show the collision flag (bit 5).',
    ],
    keywords: 'sms sega master system game gear tms9918 vdp round 54 r54 sprite collision kollision display off display aus status bit 5',
    topic: 'video',
  }),
  generatedEntry({
    file: 'polycore-r54-sms-vint-off.sms',
    group: 'sms',
    de: 'SMS · Runde 54 · VBlank-IRQ bei Display aus',
    en: 'SMS · Round 54 · VBlank IRQ with display off',
    summary: [
      'Display aus mit Frame-IRQ freigeschaltet (R1 = $20): Der Frame-IRQ wird trotzdem zugestellt, der Handler liest Status $80.',
      'Display off with the frame IRQ enabled (R1 = $20): the frame IRQ is still delivered and the handler reads status $80.',
    ],
    keywords: 'sms sega master system tms9918 vdp round 54 r54 vblank vint frame irq interrupt display off display aus status 80',
    topic: 'timing',
  }),
  generatedEntry({
    file: 'polycore-r54-gg-pal-clock.gg',
    group: 'sms',
    de: 'Game Gear · Runde 54 · PAL-Modus und CPU-Takt',
    en: 'Game Gear · Round 54 · PAL mode and CPU clock',
    summary: [
      'Game-Gear-PAL-ROM: liest Port $00 Bit 5 (PAL-Modus) und wählt danach eine sichtbare Kachel; der GG-CPU-Takt (3,579545 MHz, im PAL-Modus fest) und der 313-Zeilen-PAL-Frame sind im Kern gepinnt.',
      'Game Gear PAL ROM: reads port $00 bit 5 (PAL mode) and selects a visible tile accordingly; the GG CPU clock (3.579545 MHz, fixed in PAL mode) and the 313-line PAL frame are pinned in the core.',
    ],
    keywords: 'sms gg game gear sega round 54 r54 pal clock cpu takt port 00 313 lines region',
    topic: 'timing',
  }),
]);

function mapperEntries() {
  const ids = supportedMappers().filter((id) => mapperSupportInfo(id).kind === 'implemented');
  return ids.map((id) => {
    const file = `polycore-r54-mapper-${String(id).padStart(3, '0')}.nes`;
    const name = mapperName(id);
    const labelId = String(id).padStart(3, '0');
    return generatedEntry({
      file,
      group: 'nes',
      de: `NES · Runde 54 · Mapper-Test #${labelId} (${name})`,
      en: `NES · Round 54 · mapper smoke test #${labelId} (${name})`,
      summary: [
        `Kurzer iNES-Test für Mapper ${id} (${name}): 32 KiB PRG und 8 KiB CHR mit Reset-Schleife; prüft Header, Cartridge-Erzeugung und Mapper-Instanziierung.`,
        `Short iNES test for mapper ${id} (${name}): 32 KiB PRG and 8 KiB CHR with a reset loop; checks the header, cartridge creation and mapper instantiation.`,
      ],
      keywords: `nes famicom round 54 r54 mapper kurztest smoke test ines mapper-${id} ${name.toLowerCase()}`,
      topic: 'mapper',
      mapper: id,
    });
  });
}

const ROUND55_CATALOG = Object.freeze([
  generatedEntry({
    file: 'polycore-r55-sms-collision-limit.sms',
    group: 'sms',
    de: 'SMS · Runde 55 · Kollision und 8-Sprite-Limit',
    en: 'SMS · Round 55 · collision and 8-sprite limit',
    summary: [
      'Mode 4 mit Display an: Neun Sprites teilen sich eine Scanline (8-Sprite-Limit → Overflow-Bit 6), die ersten zwei überlappen (Kollisions-Bit 5); der VINT-Handler zeigt Kachel 2 nur, wenn beide Bits gesetzt sind.',
      'Mode 4 with display on: nine sprites share one scanline (8-sprite limit → overflow bit 6), the first two overlap (collision bit 5); the VINT handler shows tile 2 only when both bits are set.',
    ],
    keywords: 'sms sega master system tms9918 vdp round 55 r55 collision kollision sprite overflow limit 8 sprites scanline status bit 5 bit 6',
    topic: 'video',
  }),
]);

export const ROUND48_ROM_CATALOG = Object.freeze([
  ...ROUND53_CATALOG,
  ...ROUND54_CATALOG,
  ...mapperEntries(),
  ...ROUND55_CATALOG,
]);
