// Round 51: catalog entries for the 3 NES 2.0 edge-case test ROMs in
// tests/roms/ (trainer, PRG-RAM/CHR-RAM sizes, PAL TV system). Same entry
// shape as the other core catalogs. Attached only by
// scripts/check-rom-catalog.mjs with includeRound51: true.
const summaryText = (de, en) => Object.freeze({ de, en });

const round51Rom = (file, de, en, keywords, summaryDe, summaryEn, topic = 'accuracy') => Object.freeze({
  file,
  path: file,
  group: 'nes',
  de: `NES · ${de}`,
  en: `NES · ${en}`,
  keywords: `nes famicom round 51 r51 nes 2.0 ${keywords}`,
  summary: summaryText(summaryDe, summaryEn),
  topic,
});

export const NES_ROUND51_CATALOG = Object.freeze([
  round51Rom(
    'polycore-r51-nes2-trainer.nes',
    'Runde 51 · NES 2.0 Trainer ($7000-$71FF)',
    'Round 51 · NES 2.0 trainer ($7000-$71FF)',
    'nes2 trainer 512 header prg ram 7000 marker load warning',
    'NES-2.0-Header mit Trainer-Flag: 512 Trainer-Bytes werden in PRG-RAM bei $7000-$71FF geladen, das Programm prüft Anfang, Mitte und Ende und schreibt Erfolgsmarker $55 nach $10 (Fehler $EE).',
    'NES 2.0 header with trainer flag: 512 trainer bytes are loaded into PRG-RAM at $7000-$71FF, the program checks start, middle and end and writes pass marker $55 to $10 (failure $EE).',
  ),
  round51Rom(
    'polycore-r51-nes2-ram.nes',
    'Runde 51 · NES 2.0 PRG-RAM 16 KiB + CHR-RAM 8 KiB',
    'Round 51 · NES 2.0 PRG-RAM 16 KiB + CHR-RAM 8 KiB',
    'nes2 prg ram chr ram shift count 16k 8k roundtrip ppu 2007 marker',
    'NES-2.0-Shift-Counts: 16 KiB PRG-RAM (Shift 8) und 8 KiB CHR-RAM (Shift 7), Roundtrip über $6000/$61FF/$7000/$7FFF und PPU-Datenport $2007; Erfolgsmarker $55 in $10 und $5A in $20.',
    'NES 2.0 shift counts: 16 KiB PRG-RAM (shift 8) and 8 KiB CHR-RAM (shift 7), round-trip through $6000/$61FF/$7000/$7FFF and the PPU data port $2007; pass markers $55 in $10 and $5A in $20.',
  ),
  round51Rom(
    'polycore-r51-nes2-pal.nes',
    'Runde 51 · NES 2.0 PAL-Region/Speed',
    'Round 51 · NES 2.0 PAL region/speed',
    'nes2 pal region tv system speed timing 50hz marker',
    'NES-2.0-Header mit TV-System PAL (Byte 12 = 1): wird als PAL geladen, PAL-Timing (50,007 fps) aktiv, Marker $01 in $20 und $55 in $10.',
    'NES 2.0 header with PAL TV system (byte 12 = 1): loaded as PAL, PAL timing (50.007 fps) active, markers $01 in $20 and $55 in $10.',
  ),
]);

export default NES_ROUND51_CATALOG;
