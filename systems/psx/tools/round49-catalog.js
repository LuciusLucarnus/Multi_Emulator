// Round 49: catalog entries for the 5 PSX CD data-path / DMA self-test
// programs in tests/psx/programs/ (edcecc-error.hex, subchannel-q.hex,
// ring-overflow.hex, dma3.hex, dma4-timing.hex). Same entry shape as the
// other core catalogs. Attached only by scripts/check-rom-catalog.mjs with
// includeRound49: true; default check stays 315/96, frontend-compatible
// includeDebug stays 318/99, and the CLI with all flags compares 328/109.

const summaryText = (de, en) => Object.freeze({ de, en });

const round49Program = (file, de, en, keywords, summaryDe, summaryEn, topic = 'cd') => Object.freeze({
  file,
  path: `psx/programs/${file}`,
  group: 'psx',
  de: `PSX · CD-Datenpfad · ${de}`,
  en: `PSX · CD data path · ${en}`,
  keywords: `psx ps1 playstation cd cdrom edc ecc subchannel q ring buffer dma dma3 dma4 timing round 49 r49 ${keywords}`,
  summary: summaryText(summaryDe, summaryEn),
  topic,
});

export const PSX_ROUND49_CATALOG = Object.freeze([
  round49Program(
    'edcecc-error.hex',
    'EDC/ECC-Prüfung mit Fehlerflag',
    'EDC/ECC check with error flag',
    'edc ecc error dataerror getlocl mode1 status bit0',
    'Liest LBA0 (gültiges EDC/ECC) und LBA5 (ein gekipptes Nutzbyte, EDC und ECC ungültig); prüft die DataReady-Statusbytes (Bit0 Error nur beim defekten Sektor) und die GetlocL-Header.',
    'Reads LBA0 (valid EDC/ECC) and LBA5 (one flipped payload byte, EDC and ECC invalid); checks the DataReady status bytes (bit0 error only on the corrupt sector) and the GetlocL headers.',
  ),
  round49Program(
    'subchannel-q.hex',
    'Subchannel-Q über GetlocP/GetlocL',
    'Subchannel Q through GetlocP/GetlocL',
    'subchannel q getlocp getlocl track index relative absolute msf crc',
    'Liest LBA6 (Mode 2 Form 1), holt GetlocP (Q-Bytes 1..8: Track, Index, relative und absolute MSF) und GetlocL (Header und Subheader) und vergleicht alle Bytes mit dem Image-Layout.',
    'Reads LBA6 (Mode 2 Form 1), fetches GetlocP (Q bytes 1..8: track, index, relative and absolute MSF) and GetlocL (header and subheader), and compares all bytes with the image layout.',
  ),
  round49Program(
    'ring-overflow.hex',
    '8-Sektor-Ring mit Überlauf',
    '8-sector ring with overrun',
    'ring buffer read ahead overrun skip bfrd dataready lba skip',
    'Startet ReadN ab LBA0, lässt DataReady für mehr als acht Sektoren unbestätigt (Ring-Überlauf) und prüft, dass der nächste präsentierte Sektor LBA1 überspringt (GetlocL-Frame > 1).',
    'Starts ReadN at LBA0, leaves DataReady unacknowledged for more than eight sectors (ring overrun) and checks that the next presented sector skips LBA1 (GetlocL frame > 1).',
  ),
  round49Program(
    'dma3.hex',
    'DMA-Kanal 3: CD-FIFO nach RAM',
    'DMA channel 3: CD FIFO to RAM',
    'dma3 channel 3 cdrom bfrd drqsts block burst checksum ram fifo wait',
    'Liest LBA0 (2048-Byte-Ansicht), startet DMA3 im Blockmodus (BS=256 x BA=2) vor BFRD (wartet auf die CD-FIFO), löst per BFRD aus und prüft CHCR/MADR/BCR/DICR sowie die 512-Wort-Prüfsumme der Kopie.',
    'Reads LBA0 (2048-byte view), starts DMA3 in block mode (BS=256 x BA=2) before BFRD (waits for the CD FIFO), triggers it with BFRD and checks CHCR/MADR/BCR/DICR plus the 512-word checksum of the copy.',
    'dma',
  ),
  round49Program(
    'dma4-timing.hex',
    'DMA-Kanal 4 mit Zyklen und Buskonflikt',
    'DMA channel 4 with cycles and bus conflict',
    'dma4 channel 4 spu timing cycles bus conflict request mode block burst chcr',
    'Startet DMA4 im Blockmodus (BS=4 x BA=2), prüft dass CHCR.24 unmittelbar nach dem Start noch gesetzt ist, löst durch einen RAM-Zugriff einen Buskonflikt aus, wartet auf das Ende und liest die 8 Wörter per DMA4-Burst zur Kontrolle zurück.',
    'Starts DMA4 in block mode (BS=4 x BA=2), checks that CHCR.24 is still set immediately after the start, causes a bus conflict with a RAM access, waits for completion and reads the 8 words back through a DMA4 burst for verification.',
    'dma',
  ),
]);

export default PSX_ROUND49_CATALOG;
