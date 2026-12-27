# PolyCore PSX – Handoff (Runde 50)

Stand: Branch `main`, Basis `716219b` + Runde 50. Geltungsbereich: nur
`systems/psx/`, `tests/psx/` (Tests, Programme, Image) und
`scripts/check-rom-catalog.mjs`; kein Frontend, kein Debugger, kein GB/NES.

## Was Runde 50 gebracht hat

- **MDEC (`Mdec.js`):** vollständiger Decoder (RLE mit `FE00h`-Restart/EOB,
  Zweipass-IDCT mit Standard-Scale-Tabelle, YUV->RGB, Ausgabe 4/8/24/15-Bit,
  mono/colour), Register `1F801820/24` (Befehle 1/2/3, Reset, Enable/DREQ,
  Status inkl. Tiefe/Busy/DREQ0/DREQ1/Blockzähler), Fehlerflag als Statusbit 22
  plus `errorFlag`/`lastError`/Zähler bei truncateten/überlaufenden Streams
  (kein Throw). DMA0/1 in `Dma.js` inkl. DREQ-Warten, DMA1-Raster-Reorder,
  Zählern `mdecIn*/mdecOut*`; Stub nur noch Kanal 5.
- **CD-Zugriffszeiten (`Cdrom.js`):** Shell-Öffnen/-Schließen über
  Modell-Hook `1F801060h` (Write 1=open, 2=close; Read Status Bits offen/Latch/
  Motor), Door-Bit 10h im Status, INT5 `status|01h,80h` bei offener Klappe
  (Getstat bleibt erlaubt und hält das Bit), Close-Latch bis zum nächsten
  Getstat, Spin-up/MotorOn 1200 Zyklen, Pause-ACK alter Status -> Complete
  240 Zyklen, Stop ACK/Complete, Befehl `07h` Standby/MotorOn mit Fehler 20h
  wenn Motor schon läuft, expliziter Seek `300 + min(4800, 32*Distanz)`
  (Setloc/ReadN-Implicit-Seek und Pause-Delay 240 unverändert für R48/R49-
  Goldens), 1x/2x-Sektorperiode 600/300, Zähler `shellOpens/Closes`,
  `seekCommands/seekDistanceTotal`, `pauseCommands`, `standbyCommands`,
  `doubleSpeedSwitches`.
- **Memory Card (`MemoryCard.js`, `Sio.js`):** 128 KiB (1024 Sektoren × 128
  Byte), Protokoll über JOY (Flag `81h`, Read `52h`, Write `57h`, GetID `53h`,
  Dummy-/Adressbytes, Echo beim Schreiben, XOR-Prüfsumme `addrHi^addrLo^Daten`,
  ACK1/ACK2, Endbytes `47h/4Eh/FFh`, ID-Bytes `5A 5D 5C 5D 04 00 00 80`,
  Flag-Bit 3 nach erfolgreichem Schreiben gelöscht). Session-Routing im SIO:
  erstes Byte `81h` -> Karte, sonst Pad; Port 1 Standardkarte, Port 2 leer ->
  `FFh` ohne `/ACK` und Zähler `cardMissing/cardResponses`.
- **R50-Assets:** `tools/psx-round50-test-bins.js` + 3 selbstprüfende Hex-
  Programme (`mdec-decode.hex` mit VRAM-Ausschnitt-Golden-Hash, `cd-shell-door.hex`,
  `memcard-roundtrip.hex`), `tools/round50-catalog.js`, Katalog-Flag
  `includeRound50` (Default aus, Frontend-kompatibel 315/318; CLI mit allen
  Flags 331 Dateien/112 PSX), Tests `tests/psx/round50-mdec.test.js`,
  `round50-cd-timing.test.js`, `round50-memcard.test.js`. R49-Goldens
  unverändert.
- **Save-State:** bleibt System v5 / 15 Blöcke / Blockversion 1. MDEC-Zustand
  in `dma.state.mdec` (+ `mdecResume`), Karten in `sio.state.cards`
  (+ `sessionDevice`, `cardMissing`, `cardResponses`); alte Stände ohne diese
  Felder laden mit Defaults (MDEC reset, leere Karte auf Port 1, Port 2 leer).

## Modellwerte in einem Blick

| Bereich | Wert |
|---|---|
| MDEC-Ausgabe | 4bpp 8, 8bpp 16, 24bpp 192, 15bpp 128 Wörter/Makroblock |
| MDEC-Fehler | Statusbit 22 + `errorFlag`/Zähler, kein Throw |
| CD-Shell | Öffnen/Schließen via `1F801060h`, Spin-up 1200 Zyklen |
| CD-Seek | `300 + min(4800, 32*Distanz)` Zyklen |
| CD-Geschwindigkeit | Sektorperiode 600 (1x) / 300 (2x) Zyklen |
| Memory Card | 128 KiB, 1024×128 Byte, XOR-Prüfsumme, GetID fest |

## Offen (Modellgrenzen)

- MDEC: keine 512-Zyklen/Block-Decodierzeit, kein 32-Wort-FIFO-Stall/33.-Wort-
  Verlust, kein Stale-FIFO-Müll (Modell emittiert bei truncated einen Block und
  setzt Fehlerflag), kein `fast_idct_core`, DMA0/1 synchron ohne Wort-Timing.
- CD: Shell/Door nur Host-Operation über Hook, keine echte Tray-/Sensorzeit;
  Timings bleiben Modellwerte (PSX-SPX-Messwerte viel größer); kein XA-
  Emphasis/8-Bit-XA; 1x/2x wirkt auf die Sektorperiode, nicht auf Audio-Resampling.
- Memory Card: kein Write-Protect-Tab, keine Schreibverschleiß-/Flash-Zeit,
  keine Verzeichnis-/Blocksemantik, kein Hot-Plug-Timing; GetID fest.
- Weiterhin kein BIOS/HLE, kein fremdes CD-Image, kein ISO9660; Save-State v5.

## Checks

- `node --test tests/psx/*.test.js` (340/340)
- `npm test` (Root, Alleinlauf)
- `npm run roms:check` (CLI 331/331, 112 PSX; Default 315/96, Frontend 318/99)
- `node scripts/statecheck.js`
- `npm run build`

## Regenerieren

- `node systems/psx/tools/psx-round50-test-bins.js`
- `node systems/psx/tools/psx-round49-test-bins.js`
- `node systems/psx/tools/psx-r49-cd-images.js`
- `node systems/psx/tools/psx-cd-images.js`
- `node systems/psx/tools/psx-r48-cd-images.js`
- `node systems/psx/tools/psx-round48-test-bins.js`
