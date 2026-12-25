// Round 46/47: catalog entries for the 5 PSX debug reference programs in
// tests/psx/programs/dbg-*.hex. Same shape as the other core catalogs
// ({ file, path, group, de, en, keywords, summary, topic }).
// PSX_DEBUG_CATALOG keeps the 3 Round-46 entries because frontend/src/
// rom-catalog.js imports it unchanged (FRONTEND_ROM_CATALOG stays 318/99).
// PSX_DEBUG_R47_CATALOG holds the 2 Round-47 programs; script CLI attaches
// both via checkRomCatalog({ includeDebug: true, includeRound47Debug: true })
// (320 files/101 PSX), while the default check stays 315 files/96 PSX.

const summaryText = (de, en) => Object.freeze({ de, en });

const debugProgram = (file, de, en, keywords, summaryDe, summaryEn) => Object.freeze({
  file,
  path: `psx/programs/${file}`,
  group: 'psx',
  de: `PSX · Debug · ${de}`,
  en: `PSX · Debug · ${en}`,
  keywords: `psx ps1 playstation debug counters zähler frame hash sha256 gpu ot dma gte nclip pixels pixel round 46 r46 ${keywords}`,
  summary: summaryText(summaryDe, summaryEn),
  topic: 'debug',
});

export const PSX_DEBUG_CATALOG = Object.freeze([
  debugProgram(
    'dbg-pixels.hex',
    'Pixel-Zähler: Dreieck, Quad, Linie, Rechteck',
    'pixel counters: triangle, quad, line, rectangle',
    'triangle dreieck quad line linie rect rechteck 55 16 20 15 106 polygons triangles',
    'Referenzszene mit bekannten Pixelzahlen: flaches Dreieck 55 px, Quad 16 px, Linie 20 px und Rechteck 15 px ergeben 2 Polygone, 3 Dreiecke und 106 gezählte Pixel.',
    'Reference scene with known pixel counts: flat triangle 55 px, quad 16 px, line 20 px and rectangle 15 px give 2 polygons, 3 triangles and 106 counted pixels.',
  ),
  debugProgram(
    'dbg-clip.hex',
    'Clipping-Zähler und NCLIP-Backface',
    'clipping counters and NCLIP backface',
    'clip clipping backface nclip offscreen degenerate rectangle 155 2 1',
    'NCLIP-Backface (MAC0 negativ), Dreieck innen (55 px), Offscreen-Dreieck, degeneriertes Dreieck und beschnittenes Rechteck (100 px): 2 geclippte Primitive, 1 Backface, 155 Pixel.',
    'NCLIP backface (negative MAC0), inside triangle (55 px), offscreen triangle, degenerate triangle and clipped rectangle (100 px): 2 clipped primitives, 1 backface, 155 pixels.',
  ),
  debugProgram(
    'dbg-ot.hex',
    'Ordering Table, OTC/DMA6 und DMA2-Blöcke',
    'ordering table, OTC/DMA6 and DMA2 blocks',
    'ot ordering table otc dma2 dma6 linked list slots 11 7 base 14000 500 400 2',
    'OTC/DMA6 baut eine 16-Slot-OT ab 80014000h; DMA2 zeichnet Rechtecke aus Slot 11 (400 px) und Slot 7 (100 px) überlappend: 500 geschriebene Pixel, 400 sichtbare Pixel, 2 DMA-Blöcke, Slots [7, 11].',
    'OTC/DMA6 builds a 16-slot OT at 80014000h; DMA2 draws overlapping rectangles from slot 11 (400 px) and slot 7 (100 px): 500 written pixels, 400 visible pixels, 2 DMA blocks, slots [7, 11].',
  ),
]);

export const PSX_DEBUG_R47_CATALOG = Object.freeze([
  debugProgram(
    'dbg-irq.hex',
    'Interrupt-Reihenfolge und Timer-Zählerstände',
    'interrupt order and timer counters',
    'irq interrupt vblank gpu irq1 timer dotclock hblank sysclk i_stat i_mask order priority round 47 r47 counters golden',
    'VBlank (Zeile 240), GPU-IRQ1, Timer0-Dotclock, Timer1-Hblank und Timer2-Sysclk/8 werden gleichzeitig pending; der Handler bestätigt pro Eintritt eine Quelle in Reihenfolge 0,1,4,5,6 und protokolliert Pending-Masken, I_STAT und Timer-Zählerstände.',
    'VBlank (line 240), GPU IRQ1, Timer0 dotclock, Timer1 hblank and Timer2 sysclk/8 become pending together; the handler acknowledges one source per entry in order 0,1,4,5,6 and logs pending masks, I_STAT and timer counters.',
  ),
  debugProgram(
    'dbg-cpuot.hex',
    'Ordering Table nur per CPU geschrieben (Quelle cpu)',
    'ordering table written only by CPU (source cpu)',
    'ot ordering table cpu slots 7 11 base 14000 16 500 400 traverse no dma source cpu round 47 r47',
    'CPU-Stores bauen die 16-Slot-OT ab 80014000h samt Kettenlinks und Paketzeigern in Slot 11/7; die CPU läuft die OT ab und sendet die Pakete an GP0: Quelle cpu, Slots [7, 11], 500 geschriebene, 400 sichtbare Pixel, 0 DMA-Blöcke.',
    'CPU stores build the 16-slot OT at 80014000h with chain links and packet pointers in slots 11/7; the CPU walks the OT and sends the packets to GP0: source cpu, slots [7, 11], 500 written / 400 visible pixels, 0 DMA blocks.',
  ),
]);

export default PSX_DEBUG_CATALOG;
