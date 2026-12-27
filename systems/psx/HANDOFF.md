# PolyCore PSX – Handoff (Runde 49)

Stand: Branch `main`, Basis `ce21f7b` + Runde 49. Geltungsbereich: nur
`systems/psx/`, `tests/psx/` (Tests, Programme, Image) und
`scripts/check-rom-catalog.mjs`; kein Frontend, kein Debugger, kein GB/NES.

## Was Runde 49 gebracht hat

- **CD-Datenpfad:** `CdErrorCorrection.js` (EDC Poly `0xD8018001`, ECC P/Q
  GF `0x11D`, Subchannel-Q 12 Byte mit CRC-16 `0x1021`), `CdImage.subchannelQ()`/
  `verifySector()`/`locPBytes()`, Fehlerflag `CDROM_STATUS.ERROR` (Bit0) und
  Zähler `edcErrors`, `eccErrors`, `sectorDataErrors`, `subchannelQCrcErrors`.
- **8-Sektor-Ring:** `CDROM_RING_SECTORS=8`, Read-Ahead im Hintergrund,
  Überlauf (`ringOverruns`, `ringSectorsSkipped`), Mode-/Filter-Flush
  (`ringFlushes`), BFRD-Zähler (`bfrdReloads`, `bfrdMidSectorWrites`),
  GetlocL nutzt den präsentierten Sektor (`lastSectorInfo` im Ring-Pfad).
- **XA/CDDA-Resampling:** 4-Tap-Gauss mit `SPU_GAUSSIAN_TABLE`, Phase
  `floor(frac*256)`, `>>15`, Clamp; Referenz in `psx-r48-cd-images.js`
  identisch. R48-Golden-Audio-Hashes neu gesetzt (siehe README R49).
- **DMA3:** CD-FIFO -> RAM, Burst/Block, wartet auf BFRD/DRQSTS
  (`waitingForCdrom`, `cdromResume`), Zähler `cdromWords/Blocks/Transfers`.
- **DMA4 getimt:** `DMA_SPU_WORD_CYCLES=4`, `DMA_SPU_BLOCK_OVERHEAD_CYCLES=16`,
  `DMA_SPU_CONFLICT_CYCLES=2`, `dma.tick()` in `System.step()`,
  Bus-Hook `Memory.onCpuBusAccess`, `spuCycles`, `spuBusConflicts`,
  Per-Slice-DICR-Flags über Kanal-Maskenbit; `Spu.pauseTransferMachine`
  verhindert doppeltes TSA-Fortschreiben bei DMA4-Lesung.
- **R49-Assets:** `tools/psx-r49-cd-images.js` + `tests/psx/images/
  polycore-r49-cd.img` (24 Sektoren, SHA-256 `93b7a8d9…129c5`),
  `tools/psx-round49-test-bins.js` + 5 Programme (`edcecc-error.hex`,
  `subchannel-q.hex`, `ring-overflow.hex`, `dma3.hex`, `dma4-timing.hex`),
  `tools/round49-catalog.js`, `tests/psx/round49-datapath.test.js`.

## Modellwerte in einem Blick

| Bereich | Wert |
|---|---|
| Sektorperiode | 600 CPU-Zyklen (2x 300) |
| Seek/Command/Second | 300 / 120 / 240 Zyklen |
| Ringgröße | 8 Sektoren |
| DMA4 Wort / Block / Konflikt | 4 / 16 / 2 Zyklen |
| Q-Größe / CRC | 12 Byte / CRC-16 `0x1021`, big-endian Byte 9/10, Byte11=0 |
| EDC / ECC | CRC-32 `0xD8018001` / RS GF(2^8) `0x11D` (P 86x24, Q 52x43) |

## Offen

- Kein BIOS/HLE, keine fremden/echten Spiele-CDs, kein ISO9660; Form 2 nur
  4-Byte-EDC-Prüfung (kein ECC).
- Kein rohes P-W-Subchannel; Q wird aus Track/LBA synthetisiert.
- DMA3 ohne Einzelzyklus-Timing; DMA4 ohne Chopping/CPU-Stall/Priorität/
  FIFO-Backpressure; DMA2/6 weiter synchron.
- XA-Emphasis, 8-Bit-XA und 25-Punkt-Zigzag bleiben Modellwerte.
- Save-State bleibt System v5/15 Blöcke/Blockversion 1; neue Felder optional.

## Checks

- `node --test tests/psx/*.test.js`
- `node --test` (Root)
- `npm run roms:check` (CLI 328/328, 109 PSX; Default bleibt 315/96)
- `node scripts/statecheck.js`
- `npm run compat -- tests/roms`
- `npm run build`
- Regenerieren: `node systems/psx/tools/psx-r49-cd-images.js`,
  `node systems/psx/tools/psx-round49-test-bins.js`,
  `node systems/psx/tools/psx-cd-images.js`,
  `node systems/psx/tools/psx-r48-cd-images.js`,
  `node systems/psx/tools/psx-round48-test-bins.js`
