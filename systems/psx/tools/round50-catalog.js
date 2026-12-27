// Round 50: catalog entries for the 3 PSX video/timing/memory-card self-test
// programs in tests/psx/programs/ (mdec-decode.hex, cd-shell-door.hex,
// memcard-roundtrip.hex). Same entry shape as the other core catalogs.
// Attached only by scripts/check-rom-catalog.mjs with includeRound50: true;
// default check stays 315/96, frontend-compatible includeDebug stays 318/99,
// and the CLI with all flags compares 331/112.

const summaryText = (de, en) => Object.freeze({ de, en });

const round50Program = (file, de, en, keywords, summaryDe, summaryEn, topic = 'video') => Object.freeze({
  file,
  path: `psx/programs/${file}`,
  group: 'psx',
  de: `PSX · ${de}`,
  en: `PSX · ${en}`,
  keywords: `psx ps1 playstation round 50 r50 ${keywords}`,
  summary: summaryText(summaryDe, summaryEn),
  topic,
});

export const PSX_ROUND50_CATALOG = Object.freeze([
  round50Program(
    'mdec-decode.hex',
    'MDEC · RLE/IDCT/YUV, 4/8/24-Bit, DMA0/DMA1',
    'MDEC · RLE/IDCT/YUV, 4/8/24-bit, DMA0/DMA1',
    'mdec macroblock rle idct yuv 4bpp 8bpp 24bpp dma0 dma1 dma vram status error flag',
    'Lädt Scale- und Quant-Tabellen über MDEC(3)/(2), dekodiert einen 24-Bit-Farbmakroblock per DMA0 -> MDEC -> DMA1 (16x16-Raster-Umordnung) in den VRAM, dazu je einen 8-Bit- und 4-Bit-Monoblock über MDEC0-Lesezugriffe; ein abgeschnittener Stream muss das Modell-Fehlerbit 22 setzen. Golden-Hash über den 24x16-VRAM-Ausschnitt.',
    'Uploads scale and quant tables through MDEC(3)/(2), decodes a 24-bit colour macroblock via DMA0 -> MDEC -> DMA1 (16x16 raster reorder) into VRAM plus one 8-bit and one 4-bit monochrome block via MDEC0 reads; a truncated stream must set model error bit 22. Golden hash over the 24x16 VRAM excerpt.',
    'video',
  ),
  round50Program(
    'cd-shell-door.hex',
    'CD · Shell/Door, Pause/Standby, Seek',
    'CD · shell/door, pause/standby, seek',
    'cd cdrom shell door open close latch getstat pause standby motoron stop seek irq status',
    'Öffnet die Klappe über das Modell-Hook-Register 1F801060h und prüft Shell-Fehler-IRQ (INT5, 10h|01h, 80h), Getstat-Door-Bit bei offener Klappe, Fehler bei Befehlen mit offener Klappe, Schließ-Latch (10h einmal, danach 02h nach Modell-Spin-up), Pause-Übergang (22h -> 02h), MotorOn bei laufendem Motor (INT5 20h), Stop (02h -> 00h), Standby aus (INT3 00h -> INT2 02h) und einen SeekL mit distanzabhängiger Verzögerung.',
    'Opens the shell through model hook register 1F801060h and checks the door error IRQ (INT5, 10h|01h, 80h), Getstat door bit while open, command error with the shell open, close latch (10h once, then 02h after model spin-up), Pause transition (22h -> 02h), MotorOn while the motor runs (INT5 20h), Stop (02h -> 00h), Standby from off (INT3 00h -> INT2 02h) and a SeekL with distance-dependent delay.',
    'cd',
  ),
  round50Program(
    'memcard-roundtrip.hex',
    'Memory Card · JOY-Protokoll und Roundtrip',
    'Memory Card · JOY protocol and roundtrip',
    'memory card memcard joy sio flag read write checksum sector getid missing card',
    'Führt über den JOY-Byte-Protokollpfad auf Port 1 GetID (Flag 08h, Sony-ID), einen Sektor-Schreibvorgang 0010h mit 128-Byte-Muster und XOR-Prüfsumme (Flag wird 00h), liest den Sektor zurück und vergleicht Nutzdaten, Prüfsumme und Endbyte 47h; auf Port 2 ohne Karte antwortet 81h/52h mit FFh ohne /ACK.',
    'Runs GetID (flag 08h, Sony ID), a sector write at 0010h with a 128-byte pattern and XOR checksum (flag clears to 00h), reads the sector back and compares payload, checksum and end byte 47h over the JOY byte protocol on port 1; on port 2 with no card, 81h/52h return FFh with no /ACK.',
    'io',
  ),
]);

export default PSX_ROUND50_CATALOG;
