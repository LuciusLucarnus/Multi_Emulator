// Round 51: catalog entries for the 7 SMS/GG TMS9918 mode and scroll/blank
// test ROMs in tests/roms/sms/. Same entry shape as the other core catalogs.
// Attached only by scripts/check-rom-catalog.mjs with includeRound51: true;
// the default check hides polycore-r51-* files and stays 315/315.
const summaryText = (de, en) => Object.freeze({ de, en });

const round51Rom = (file, de, en, keywords, summaryDe, summaryEn, topic = 'video') => Object.freeze({
  file,
  path: `sms/${file}`,
  group: 'sms',
  de: `SMS · ${de}`,
  en: `SMS · ${en}`,
  keywords: `sms game gear sega master system tms9918 round 51 r51 ${keywords}`,
  summary: summaryText(summaryDe, summaryEn),
  topic,
});

export const SMS_ROUND51_CATALOG = Object.freeze([
  round51Rom(
    'polycore-r51-sms-graphics1.sms',
    'Runde 51 · Graphics I (Mode 0)',
    'Round 51 · Graphics I (mode 0)',
    'graphics1 mode0 tms9918 pattern table name table color table sprites overflow early clock',
    'Graphics I: 32x24 Name-Table, Pattern-Table, Farbtabelle (64 Byte), 32 Sprites mit 4er-Zeilenlimit (5. Sprite wird verworfen), Early-Clock-Sprite; Golden-Hash über den Framebuffer nach Frame 3.',
    'Graphics I: 32x24 name table, pattern table, colour table (64 bytes), 32 sprites with the 4-per-line limit (5th sprite dropped), early-clock sprite; golden hash over the framebuffer after frame 3.',
  ),
  round51Rom(
    'polycore-r51-sms-text.sms',
    'Runde 51 · Text (Mode 1)',
    'Round 51 · Text (mode 1)',
    'text mode1 tms9918 40x24 6x8 border r7 foreground background',
    'Textmodus: 40x24 Zeichen à 6x8 Pixel (Bits 7..2 des Patterns), 8-Pixel-Ränder links/rechts, Vordergrund/Hintergrund aus R7 (Cram 3 und 16); Golden-Hash über den Framebuffer.',
    'Text mode: 40x24 characters at 6x8 pixels (pattern bits 7..2), 8-pixel borders left/right, foreground/background from R7 (CRAM 3 and 16); golden hash over the framebuffer.',
  ),
  round51Rom(
    'polycore-r51-sms-graphics2.sms',
    'Runde 51 · Graphics II (Mode 2)',
    'Round 51 · Graphics II (mode 2)',
    'graphics2 mode2 tms9918 three banks pattern color table per row name table sprites',
    'Graphics II: Name-Table, drei Pattern- und Farbbänke (je $800, Gruppe aus der Tile-Zeile), Farbe pro Zeile, Sprites; Golden-Hash über den Framebuffer.',
    'Graphics II: name table, three pattern and colour banks ($800 each, group from the tile row), per-row colour, sprites; golden hash over the framebuffer.',
  ),
  round51Rom(
    'polycore-r51-sms-multicolor.sms',
    'Runde 51 · Multicolor (Mode 3)',
    'Round 51 · Multicolor (mode 3)',
    'multicolor mode3 tms9918 4x4 blocks nibble pattern name table sprites',
    'Multicolor: 4x4-Farbblöcke aus den Nibbles der Pattern-Table, Name-Table, 4 Sprites pro Zeile (5. wird verworfen); Golden-Hash über den Framebuffer.',
    'Multicolor: 4x4 colour blocks from the pattern nibbles, name table, 4 sprites per line (5th dropped); golden hash over the framebuffer.',
  ),
  round51Rom(
    'polycore-r51-sms-tms-sprites.sms',
    'Runde 51 · TMS-Sprites 16x16 mit 2×-Zoom',
    'Round 51 · TMS sprites 16x16 with 2x zoom',
    'tms sprites 16x16 tall zoom early clock mode0 graphics1 line limit',
    'Graphics I mit 16x16-Sprites und 2×-Zoom (R1 Bit 1/0), Early-Clock links und 4er-Zeilenlimit; Golden-Hash über den Framebuffer.',
    'Graphics I with 16x16 sprites and 2x zoom (R1 bits 1/0), left early clock and the 4-per-line limit; golden hash over the framebuffer.',
  ),
  round51Rom(
    'polycore-r51-sms-scroll-blank.sms',
    'Runde 51 · Mode-4-Zeilenscroll, Spaltenscroll und Blank-Frame',
    'Round 51 · Mode 4 per-line scroll, vertical scroll and blank frame',
    'mode4 scroll r8 line irq r9 column screen blank r1 bit6 backdrop golden',
    'Mode 4: horizontales Scrollen pro Zeile über R8 im Line-IRQ, vertikales Scrollen über R9, Sprite-Priorität und ein Blank-Frame mit R1 Bit 6 aus; Golden-Hashes für Scrollbild und Blank-Frame.',
    'Mode 4: horizontal per-line scroll via R8 in the line IRQ, vertical scroll via R9, sprite priority and a blank frame with R1 bit 6 off; golden hashes for the scrolled image and the blank frame.',
  ),
  round51Rom(
    'polycore-r51-gg-graphics2.gg',
    'Runde 51 · Game Gear Graphics II',
    'Round 51 · Game Gear Graphics II',
    'gg game gear graphics2 mode2 tms9918 cram 12bit 160x144 crop',
    'Graphics II auf dem Game Gear: 12-Bit-GG-CRAM, 160x144-Ausschnitt des 256x192-Bildes, Sprites; Golden-Hash über den GG-Framebuffer.',
    'Graphics II on the Game Gear: 12-bit GG CRAM, 160x144 crop of the 256x192 image, sprites; golden hash over the GG framebuffer.',
  ),
]);

export default SMS_ROUND51_CATALOG;
