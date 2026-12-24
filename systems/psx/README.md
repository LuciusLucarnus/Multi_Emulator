# PolyCore – PlayStation 1 (`systems/psx/`)

Dieser Ordner ist der Grundstein für die PlayStation-1-Unterstützung. Runde 38
legte CPU, Speicherkarte/Bus-Stub und den eigenen Test-Binär-Bau an; Runde 39
erweitert den Kern um GPU (`Gpu.js`) und DMA (`Dma.js`). Es gibt **kein BIOS,
kein CD-Image, keine fremden Dateien** und keine fremden Texturen.

## Was bereits gebaut und getestet ist

### R3000A-CPU (`R3000A.js`)

- 32 Register (`$zero` fest 0), `HI`/`LO`, `PC`, COP0-Register 8/12/13/14/15.
- MIPS-I-Ganzzahlbefehle: ALU, logische Operationen, Schieben, Sprünge,
  bedingte/unbedingte Branches inkl. `REGIMM`-Aliase, `J`/`JAL`/`JR`/`JALR`,
  `LUI`, Byte/Halbwort/Wort-Loads und -Stores, unaligned `LWL`/`LWR`/
  `SWL`/`SWR`, `MULT`/`MULTU`/`DIV`/`DIVU`, `MFHI`/`MFLO`/`MTHI`/`MTLO`.
- **Branch-Delay-Slot:** Die Instruktion nach einem Branch/Jump läuft vor dem
  Ziel. Der Pending-Branch-Zustand liefert außerdem `Cause.BD`, `Cause.BT` und
  `EPC` (Branch-Adresse) für Exceptions im Delay-Slot.
- **Load-Delay-Slot** nach R3000A-Regeln: Die Folgeinstruktion liest noch den
  alten Registerwert; ein Schreibzugriff auf das Zielregister im Delay-Slot
  cancelt den Load; zwei Loads auf dasselbe Register behalten nur den zweiten;
  `LWL`/`LWR` lesen einen in-flight-Load desselben Registers und mergen ihn.
  `MFC0` hat ebenfalls ein Load-Delay.
- **Exceptions:** `Syscall`, `Break`, `Reserved Instruction`, `Overflow`
  (`ADD`/`ADDI`/`SUB`), `AdEL`/`AdES`, Interrupt (auf Anfrage über
  `setInterruptLines()`), Vektor `$80000080` bei `BEV=0` und `$BFC00180` bei
  `BEV=1`, Reset-Vektor `$BFC00000`. Status-Mode-Bits werden bei Exception
  geschoben, `RFE` schiebt sie zurück.
- **COP0-Grundlagen:** `MFC0`, `MTC0`, `RFE`; Status/Cause/EPC/BadVAddr werden
  gespeichert, `PRId` gelesen. Status-Schreibmasken und TLB sind noch nicht
  modelliert.
- `saveState()`/`loadState()` als leichter Snapshot-Helfer für spätere
  Save-States (noch nicht an das versionierte Save-State-System angeschlossen).

Bewusste Modellgrenzen: keine GTE/COP2, kein Instruction-/Data-Cache, keine
Write-Queue, keine TLB/MMU (KSEG2 ist unmapped), keine Pipeline-/HI-LO-Busy-
Stalls und keine Cycle-Genauigkeit pro Befehl (jede Instruktion kostet in
diesem Grundstein 1 Zyklus). Die Quellen für die CPU-Regeln sind PSX-SPX
(Nocash), PSX Notes (unaligned load/store, load cancelling), jsgroth
(PS1 CPU/load delay) und DuckStation/MAME/PCSX-Redux als Vergleichsimplementierungen.

### Speicherkarte und Bus-Stub (`Memory.js`)

- Virtuelle Adressen: KUSEG (`0x00000000-0x7FFFFFFF`), KSEG0
  (`0x80000000-0x9FFFFFFF`), KSEG1 (`0xA0000000-0xBFFFFFFF`) und KSEG2
  (`0xC0000000-0xFFFFFFFF`).
- KUSEG/KSEG0/KSEG1 werden im Stub direkt auf den 29-Bit-Physikraum
  (`address & 0x1FFFFFFF`) abgebildet; KSEG2 ist ohne TLB unmapped.
- `PsxBus`: 2 MiB Haupt-RAM (little-endian), `read8/16/32`, `write8/16/32`,
  Zähler für unmapped Zugriffe und ein `mapRegion(start, end, device, name)`-
  Hook. Geräte können typisierte Methoden (`read32/write32` usw.) oder einen
  8-Bit-Fallback (`read`/`write`) anbieten; fehlende typisierte Methoden werden
  aus Bytes zusammengesetzt. Es ist **noch kein** PSX-Gerät eingetragen.
- Unmapped Reads liefern 0, Unmapped Writes werden verworfen.

### GPU (`Gpu.js`, Runde 39)

- 1 MiB VRAM als 1024×512-Halbwort-Raster, 15-Bit-RGB555 + Mask-Bit 15, 4×4-
  Dither-Tabelle, Ausgabe als 320×240-RGB888-Framebuffer. GP0: NOP/Clear-Cache,
  Fill Rect (`02h`), Polygone (`20h`–`3Fh`, Dreieck/Quad, flach/Gouraud, mit
  und ohne Textur, Semi-Transparenz), Linien und Polylinien (`40h`–`5Fh`),
  Rechtecke/Sprites (`60h`–`7Fh`, Größencodes, Textur, X/Y-Flip), VRAM-Copy
  (`80h`–`9Fh`), CPU→VRAM-Upload (`A0h`–`BFh`), VRAM→CPU-Readback (`C0h`–`DFh`),
  Environment `E1h`–`E6h` (Draw-Mode, Texturfenster, Draw-Area, Draw-Offset,
  Masken-Bits). GP1: `00h` Reset, `01h`/`02h`/`03h` Display-/Interrupt-/Display-
  Enable, `04h` DMA-Richtung, `05h` Display-Start, `06h`/`07h` horizontale/
  vertikale Display-Range, `08h` Display-Mode, `09h` Textur-Disable, `10h`
  GPU-Info, `20h` VRAM-Größe (nur lesend/Status). GPUSTAT `14802000h` nach
  Reset, Statusbits inkl. Ready/DMA-Request/Feld/Interlaced, siehe unten.
- Quellen und Annahmen: Quellenkommentare in `Gpu.js`; die Liste der belegten
  Regeln, Annahmen und nicht modellierten Teile steht im Runde-39-Abschnitt.

### DMA (`Dma.js`, Runde 39)

- Alle sieben Kanäle mit MADR/BCR/CHCR (`0x1F801080`–`0x1F8010FF`), DPCR
  (`0x1F8010F0`, Reset `07654321h`) und DICR (`0x1F8010F4`) inkl. Masken-,
  Flag-, Bus-Error- und Master-Bit. **Kanal 2 (GPU):** Block-Modus (BS×BA) und
  Linked-List-Modus mit `DC<<24|NPTR`-Köpfen, `00FFFFFFh`-Ende und Busfehler
  bei ungültigen Enden; **Kanal 6 (OTC):** baut die Rückwärtsliste mit
  `(Adresse-4)` und letztem Wort `00FFFFFFh`. Kanäle 0/1/3/4/5 sowie
  GPU→RAM, SyncMode 0/3 sind Stubs mit klarer Meldung in `lastMessage` und
  `stubMessages`; Details und Annahmen im Runde-39-Abschnitt.

### Eigener Hex-Assembler und Test-Binaries (`tools/`)

- `tools/asm-mips.js`: Zwei-Pass-MIPS-I-Assembler für die hier genutzten
  Befehle, Labels, `.org`, `.word`, `.equ` und Pseudo-Befehle (`nop`, `move`,
  `li`, `la`, `b`, `bal`). Ausgabe: `@Origin` plus 8-stellige Hex-Wörter,
  `#`/`;`-Kommentare. `assembleMips`, `parseHex`, `formatHex`.
- `tools/psx-test-bins.js` erzeugt `tests/psx/bins/*.hex` vollständig aus
  eigenem Quelltext: `alu.hex`, `branches.hex`, `loaddelay.hex`, `muldiv.hex`
  und `exceptions.hex` (Handler bei `0x80000080`, Main bei `0x80000100`,
  Log bei `0x80000200`). Zusätzlich erzeugt es die neun Runde-39-Programme in
  `tests/psx/programs/*.hex` (eigener, synthetischer Hex-/Kommandoinhalt, keine
  fremden Texturen/Spiele).
- Tests unter `tests/psx/` prüfen CPU-Befehle, Delay-Slots, Exceptions,
  Speicherkarte/Bus-Stub, die Binaries selbst sowie GPU, DMA und die neun
  Runde-39-Programme.

## Noch nicht gebaut

CD-ROM, SPU, Timer, Interrupt-Controller (INTC), Controller/Serial, BIOS-HLE,
TLB/MMU, GTE, Cache, CD-Image-Unterstützung und ein vollständiger
PSX-Save-State fehlen. GPU und DMA sind als Grundstein vorhanden, aber nicht
zyklusgenau und ohne FIFO-/Bus-Timing (siehe Runde 39). Nichts darüber hinaus
ist in dieser Runde implementiert oder zugesagt.

## Plan für die nächsten Runden

Die Geräte sollen über den vorhandenen `PsxBus.mapRegion()`-Hook und klare
Schnittstellen angebunden werden, ohne den CPU-Kern zu ändern.

### Timer (nächster kleiner Schritt)

- Drei 16-Bit-Timer mit Ziel-/Vergleichsmodus, Reset-on-Target, IRQ und
  `/8`-Prescaler an den physikalischen Adressen `0x1F801100`–`0x1F80112F`.
- Schnittstelle: `read32(offset)`, `write32(offset, value)`, `tick(cycles)`;
  CPU/System ruft `tick` mit den verbrauchten CPU-Zyklen auf. IRQ-Leitung in
  den geplanten INTC/`Cause.IP`-Pfad.
- Benötigte CPU-Ergänzungen: exakte Zykluskosten pro Befehl (Loads/Stores,
  Branches, Mult/Div) statt 1 Zyklus Fundament.

### Interrupt-Controller und Bus

- INTC (`0x1F801070`/`0x1F801074`) mit I_STAT/I_MASK, Verdrahtung auf
  `R3000A.setInterruptLines()` (IP2 für Geräte, IP0 für VBlank/Timer).
- Getrennte Bus-Geräte für RAM, Scratchpad (`0x1F800000`, 1 KiB), BIOS-ROM
  (nur falls später eine freie HLE- oder lizenzierte Quelle genutzt wird),
  Speicherkarten-SIO und das `0x1F80xxxx`-I/O-Fenster.

### GPU (Ausbau nach Runde 39)

- FIFO-Backlog, exakte GPUSTAT-Ready-/Busy-Zeiten, VBlank-/Feldtiming und
  Interrupt-Anbindung an den INTC, 24-Bit-Display und 2-MiB-VRAM-Modus.
- Exakte Subpixel-/DDA-Rundung der Hardware-Rasterisierung statt des aktuellen
  Integer-/Floor-Modells.

### CD-ROM

- Zuerst nur das Register-/FIFO-Modell (`0x1F801800`–`0x1F801803`) mit
  Kommando-/Antwort-FIFOs, Statusbits und IRQ; Disc-Image-Leser später separat.
- Kein BIOS und kein fremdes Image im Repository; Tests nur mit eigenen,
  synthetischen Sektor-/FIFO-Testdaten.

### SPU

- Registermodell für 24 ADPCM-Stimmen, Haupt- und Reverb-Lautstärken,
  RAM-Transfer (`0x1F801C00`–`0x1F801DFF`), später Sample-Takt und Mischung.
- Zuerst Register-/RAM-Verhalten testen, danach ADPCM-Dekodierung und Ton.

### Reihenfolge und Abhängigkeiten

1. Timer + INTC + exakte Zykluskosten (Voraussetzung für spätere Geräte-IRQs).
2. Scratchpad und I/O-Fenster im Bus.
3. GPU/DMA an Bus, INTC und Timing anbinden (Runde 39 setzt die Register-,
   VRAM- und Kommandosemantik voraus).
4. CD-ROM-Register/FIFO.
5. SPU-Register/RAM, danach Ton.

## Runde 39: GPU und DMA

Basis auf `main`: `75ab591` (Game-Boy-Runde 33); NES und Game Boy blieben
unverändert. Neu sind `systems/psx/Gpu.js`, `systems/psx/Dma.js`, die neun
eigenen Hex-Programme unter `tests/psx/programs/` (Generator in
`tools/psx-test-bins.js`) und die Tests `tests/psx/gpu.test.js`,
`tests/psx/dma.test.js`, `tests/psx/round39-programs.test.js`. Kein BIOS, kein
CD-Image, keine fremden Texturen oder Spieldaten.

### Quellen

- PSX-SPX (Nocash, <https://psx-spx.consoledev.net/>): `gpu/i-o-ports-dma-
  channels-commands-vram`, `gpu/memory-transfer-commands`, `gpu/render-
  polygon-commands`, `gpu/render-line-commands`, `gpu/render-rectangle-
  commands`, `gpu/rendering-attributes`, `gpu/status-register`, `gpu/display-
  control-commands-gp1`, `gpu/misc`, `dmachannels`.
- Hardware-Gegenproben: <https://psx.wiki/tests/gpu-rasterization> (Top-Left-
  Dreiecksregel, Quad-Split, symmetrische Linien, Fill-Rundung/-Maskierung,
  Copy-Überlappung) und <https://psx.wiki/tests/dmatime> (CHCR-/DICR-Readback,
  Enden `FFFFFEh`/`800000h`/`FFFFFFh`, OTC-Ergebnisse).
- Alle Regelkommentare mit Quellen stehen direkt in `Gpu.js` und `Dma.js`;
  `GPU_NOT_MODELLED` exportiert die bewusst nicht modellierten Punkte.

### Belegt umsetzt (mit Quellenkommentar im Code)

- **GPU-Daten:** 1 MiB VRAM = 1024×512 Halbwörter; 15-Bit-RGB555 plus
  Mask-Bit 15; 4×4-Dither-Tabelle; Halbwort-Adressierung in VRAM, Byte-Adressen
  an GP0/GP1 (`0x1F801810`/`0x1F801814`), Upload-Format mit niedrigem Halbwort
  zuerst und Verwerfen des Padding-Halbs bei ungerader Pixelzahl; Copy-/Blit-
  Masken (`x & 3FFh`, Breite/Höhe `((n-1) & 3FFh/1FFh)+1`); VRAM-Wrap.
- **Fill Rect (`02h`):** X `& 3F0h` (16-Pixel-Ausrichtung), Y `& 1FFh`, Breite
  auf Vielfaches von 16 aufrunden, Höhe `& 1FFh`, untere 3 Farbbits
  verworfen, Bit 15 gelöscht, kein Dither, ignoriert Draw-Area, Draw-Offset,
  Masken-Bits und PBC (schreibt auch auf maskierte Ziele).
- **Polygone (`20h`–`3Fh`):** Dreieck/Quad, flach/Gouraud, mit/ohne Textur,
  Semi-Transparenz; Vertex- und Draw-Offset-Felder als signed 11 Bit mit
  Wrap; Top-Left-Füllregel (linke/obere Kante inklusive, rechte/untere
  exklusive); Quad-Split in `[v0,v1,v2]` und `[v1,v2,v3]`; Kantenlimit
  `|dx| >= 1024` oder `|dy| >= 512`; flache/Gouraud-Farben, Textur-Page/CLUT,
  4-/8-/15-Bit-Texel, Transparenz `0000h`, Texturfenster, X/Y-Flip.
- **Linien (`40h`–`5Fh`):** flach/Gouraud, Polylinien mit Terminator
  `50005000h`, Endpunkte inklusive, beide Richtungen gleiche Pixel (Bresenham
  nach Normalisierung), Dither nur bei gesetztem DTD.
- **Rechtecke/Sprites (`60h`–`7Fh`):** Größencodes (8×8, 16×16, 1×1, 16×16
  variabel), Textur, Clipping an Draw-Area, Draw-Offset, Dither-Regeln.
- **Texte & Farben:** Textur-Page (4/8/15 Bit), CLUT-Auswahl (X/Y, 9-Bit-Y),
  Nibble-/Byte-Reihenfolge, Semi-Transparenz-Modi 0/1/2/3 (Mittelwert,
  Addition, Subtraktion, `B+F/4`) auf 5-Bit-Kanälen mit Clamping, STP-Gating
  für semi-transparente Texturen, PBW/PBC-Maskenbit-Regeln beim Schreiben und
  Lesen.
- **GP1/Status:** `00h` Reset (GPUSTAT `14802000h`), `01h`/`02h`/`03h`
  Display-/Interrupt-/Display-Enable, `04h` DMA-Richtung, `05h` Display-Start,
  `06h`/`07h` horizontale/vertikale Display-Range, `08h` Display-Mode,
  `09h` Textur-Disable, `10h` GPU-Info, `20h` VRAM-Größe; GPUSTAT-Bits für
  Ready/IDLE/DREQ, Feld/Interlaced, DMA-Richtung, Textur-Page/-Fenster,
  Masken, Dither, Draw-Area u. a.; nicht belegbare Bits stehen in
  `GPU_NOT_MODELLED`.
- **Wichtig zu `GP1(07)`:** Die Aufgabe nennt „GP1(07)-Reset“. Laut PSX-SPX
  ist der Reset **GP1(00h)** und **GP1(07h)** ist „Vertical Display Range“.
  So ist es umgesetzt und in den Tests (`GP1(07h)` setzt die vertikale Range,
  `GP1(00h)` liefert `14802000h`) sowie hier festgehalten.
- **DMA:** Kanal 2 (GPU) Block-Modus (BS×BA, MADR/BCR-Fortschreibung) und
  Linked-List-Modus (`DC<<24 | NPTR`, Datenwörter an GP0, `00FFFFFFh`-Ende,
  `>= 800000h` Busfehler, MADR=next); Kanal 6 (OTC) baut die Rückwärtsliste mit
  `Adresse-4`, letztem Wort `00FFFFFFh`, MADR/BCR bleiben erhalten; alle
  MADR/BCR/CHCR-Register, DPCR (Reset `07654321h`), DICR mit Maske 16–22,
  Flags 24–30 (W1C), Bus-Error 15, Master 23, Master-Flag 31 und IRQ3; CHCR6-
  Readback `51000002h`; Stubs für Kanäle 0/1/3/4/5 und GPU→RAM/SyncMode 0/3
  mit `lastMessage`/`stubMessages`/`stubTransfers`.
- **DICR-Widerspruch:** psx.wiki/dmatime zeigt, dass ein Kanal-Flag schon bei
  gesetztem Kanal-Maskenbit (16+n) entsteht, unabhängig von Bit 23, während
  Bit 31 und IRQ3 Bit 23 (oder Bus-Error 15) brauchen. Der stabile PSX-SPX-
  Text verlangt dagegen Maskenbit **und** Bit 23 für das Flag. Umgesetzt ist
  das Hardware-Ergebnis von psx.wiki; der Widerspruch ist in `Dma.js` und hier
  dokumentiert.

### Annahmen und Modellgrenzen (im Code markiert)

- **GPU:** feste Ausgabe 320×240 RGB888, 15→24 Bit durch Bit-Replikation
  `(c<<3)|(c>>2)`; Display-Start und horizontale Auflösung wählen Quellspalten,
  vertikal immer 240 Zeilen; Interpolation (Gouraud/UV) linear mit Floor-
  Trunkierung (nicht die exakte Subpixel-DDA der Hardware); Linien als
  Integer-Bresenham; Semi-Modus 3 mit `B+F/4` abgeschnitten; bei Dither wird
  die Modulation über einen 8-Bit-Zwischenwert gerechnet (weicht von der
  nicht geditherten psx.wiki-Formel ab); Copy liest/schreibt in 128-Pixel-
  Stücken zeilenweise von oben nach unten; Textur-Page/CLUT bei Polygonen aus
  den UV-Wörtern der Vertices, bei Rechtecken Page aus E1 und CLUT aus dem
  UV-Wort; X/Y-Flip durch dekrementierende U/V-Koordinate; Tiefe 3 wird wie
  15 Bit behandelt. Nicht modelliert: 2 MiB VRAM/TBY2, 24-Bit-Display (LBS),
  Interlace-Feldparität/VDS/ODE/REV, GP1(09/20)-VRAM-Umschaltung, GP0(E1h).10-
  Clipping (nur gespeichert/gemeldet), C0-Timing (sofortiger Readback),
  Textur-/CLUT-Cache, FIFO-Backlog, exakte Busy-/Ready-Zeiten und 8-/16-Bit-
  Portzugriffe. Ready-Bits spiegeln den Parserzustand.
- **DMA:** alle Transfers laufen synchron beim CHCR-/DPCR-Schreiben (keine
  Zyklen, Chopping, CPU-Stalls, Kanalpriorität oder FIFO-Backpressure); 8-MiB-
  RAM-Fenster mit 2 MiB Spiegelung (Annahme); CHCR-Schreibmasken und Readback
  nicht genutzter Bits sind Modellwahl (CHCR6 `51000002h`); Busfehler bei
  Daten-/Header-Adressen `>= 800000h`; Linked-List-Zähler `DC` verarbeitet
  `DC` Wörter, BCR bleibt bei Liste unverändert; Block-Modus dekrementiert BA,
  hält BS und schreibt MADR fort; Stub-Kanäle und nicht unterstützte Sync-
  Modi verändern keine Daten, melden aber klar.

### Testprogramme und Golden-Hashes

Neun eigene Hex-Programme in `tests/psx/programs/` (aus `tools/psx-test-bins.js`,
Marker `600Dh`, alle ohne `unsupported`/`noOp`-Kommandos):

| Programm | SHA-256 des 320×240-RGB888-Framebuffers |
|---|---|
| `gpu-fill.hex` | `f9af2f6cad96ef73e42724b35e15add757f0cba51d9c5607cf094fd15339241b` |
| `gpu-line.hex` | `21d155926c9ce1d1e8197c0a7446742601c61c9ede2d40fc1132a5854df9c449` |
| `gpu-rect.hex` | `e8753080aad2f00d1fff4de6ef1421d3c6633ffea0e36812c6f74e8cdc29df46` |
| `gpu-tri-flat.hex` | `052bfd965a15fe4f4acdce435f7e22056b17aad86ebdfcb128ff731bea7e4b75` |
| `gpu-tri-gouraud.hex` | `d32eda5751facb951c73407b59a0794e45aff475154ec50690ad396203b9ab20` |
| `gpu-sprite-textured.hex` | `d339581e16ddb5b3c39f35190ada0fd583dbbe2315ca9b5d94ee897d6a0c3fff` |
| `gpu-mask.hex` | `f022bd434fe7a9508336b56af029ec7bf507d6ccf8c70f0690911ec8762804c9` |
| `dma-block.hex` | `45118a637be0bcb9f1ea7b031d9a15c26a982c264d9d3cbe7e944cc6762b5dd3` |
| `dma-linked-list.hex` | `fb13816964c537bb04d2a640801902a26ef70bfd30fd6c329790ef58af871eda` |

Die drei neuen Testdateien enthalten **39 Tests** (inkl. je eines Negativtests
für falsche Fill-Rundung, fehlende Maskenprüfung, falsche Halbwort-/Nibble-
Reihenfolge, falsche Dreiecksregel/Z-Reihenfolge, falsche Linienendpunkte,
falsche Rechteck-Größe/-Dither, falsche OTC-/Listenend-Behandlung), davon 11
für Programme/Generator/Golden-Hashes. Zusammen mit den 28 bestehenden
PSX-Tests: **67 PSX-Tests, alle grün**.

### Prüfungen

| Prüfung | Ergebnis |
|---|---|
| PSX-Tests (`node --test tests/psx/*.test.js`) | 67/67 grün |
| Root `npm test` | 1271 Tests, 1271 grün, 0 Fehler (430,3 s) |
| `npm run compat -- tests/roms` | 136/136 OK, 0 FAIL, 0 UNSUPPORTED (113 NES 350,3 s, langsamste `polycore-mmc5-irq.nes` 8227,5 ms; 23 SMS/GG 38,3 s, langsamste `sms/polycore-gg-demo.gg` 2504,6 ms) |
| `npm run roms:check` | 224 Dateien = 224 Einträge (113 NES, 83 GB, 23 SMS/GG, 5 PSX), 0 fehlend, 0 überzählig |
| `npm run build` | 414 Dateien, 57068.3 KiB in `dist/` |
| `npm run bench` | 113 ROMs / 33.900 Frames, 282693,4 ms, 119,9 FPS, P95 14,3 ms; 89/89 referenzierte ROMs innerhalb 35 %, 0 langsamer, 24 ohne Referenz (erster Lauf auf geteilter VM: `polycore-mapper19-audio.nes` 66,5 statt ≥68,1 FPS, danach grüner Wiederholungslauf; NES-Code unverändert) |
