# PolyCore – PlayStation 1 (`systems/psx/`)

Dieser Ordner ist der Grundstein für die PlayStation-1-Unterstützung. Runde 38
legte CPU, Speicherkarte/Bus-Stub und den eigenen Test-Binär-Bau an; Runde 39
erweiterte den Kern um GPU (`Gpu.js`) und DMA (`Dma.js`); Runde 40 ergänzte
Timer (`Timers.js`), Interrupt-Controller (`Interrupt.js`), Controller-Ports
(`Pads.js`), SIO0/SIO1 (`Sio.js`) und die Systemverdrahtung (`System.js`).
Runde 41 ergänzt die CD-ROM-Einheit (`CdImage.js`, `Cdrom.js`) mit eigenem
synthetischem Test-Image-Generator (`tools/psx-cd-images.js`) und vier
CD-ROM-Hex-Programmen. Runde 42 ergänzt die Sound Processing Unit (`Spu.js`)
mit 24 ADPCM-Stimmen, ADSR/Sweep, Rausch-LFSR, Pitch-Modulation, Reverb,
Mischung, IRQ9 und versioniertem Save-State-Block sowie sieben
SPU-Hex-Programmen. Runde 43 ergänzt die Geometry Transformation Engine
(`Gte.js`, COP2) mit allen 22 GTE-Befehlen, exakter Festkomma-Arithmetik,
UNR-Division, Zyklenzählung, FLAG-/Sättigungsmodell, COP2-Anbindung an den
R3000A, versioniertem Save-State-Block und 26 GTE-Hex-Programmen. Runde 44
ergänzt die Speicherverwaltung (`Tlb.js`: 64-Eintrags-TLB-Modell,
Segment-/TLB-Übersetzung, TLB-Exceptions) und den Cache (`Cache.js`:
I-/D-Cache, Cache-Control/BCC, IsC-Isolation) sowie die physikalischen
Regionen in `Memory.js`, versionierte Save-State-Blöcke (System-Version 3,
seit R46 Version 4, seit R47 Version 5) und 24 MMU-/Cache-Hex-Programmen.
Runde 45 baut die 3D-Kette GTE -> GPU zusammen: 17 `3d-*.hex`-Programme
lesen GTE-Ergebnisse (SXY, SZ, MAC, IR) über MFC2/CFC2 und schicken
GP0-Polygone direkt oder als RAM-Paket über DMA2/Ordering-Table an die GPU
(R45 änderte die Kernklassen nicht; der Stand war Save-State Version 3).
Runde 46 liefert Debug-Werte aus dem Kern: einen deterministischen
SHA-256-Frame-Hash, GPU-/GTE-/DMA-Zähler pro Frame und die OT-Basis/-Slots;
dazu drei eigene `dbg-*.hex`-Referenzprogramme und Save-State Version 4 mit
VRAM, OT-Inhalt, DMA-/GPU-Zustand, RAM und Debug-Block. Runde 47 schließt die
drei gemeldeten Frontend-Grenzen: Save-State Version 5 mit 15 Blöcken (neu
Timer, INTC, Pads, SIO und CD-ROM), VBlank-/GPU-IRQ-Timing mit
Interrupt-Reihenfolge, OT-Tracker für reine CPU-Schreibzugriffe
(`source:'cpu'`) und einen Rewind-Ringpuffer (Standard 300 Frames, maximal
1800). Zwei weitere eigene Debug-Programme (`dbg-irq.hex`, `dbg-cpuot.hex`)
liefern die Golden-Werte. v1–v4-States laden weiter und werden migriert.
Runde 48 macht PSX-CD-Audio hörbar: XA-ADPCM- und CD-DA-Dekodierung in
`CdAudio.js`, CD-Audio-Streaming in `Cdrom.js`, DMA-Kanal 4 (RAM <-> SPU-RAM)
in `Dma.js`, CD-Eingang mit AVOL/AVOLR (`0x0080` = 100 %) in `Spu.js`, drei
eigene Hex-Programme (`cd-xa.hex`, `cd-cdda.hex`, `dma4.hex`) mit
Golden-Audio-Hashes und ein 24-Sektor-Test-Image (`tests/psx/images/
polycore-r48-cd.img`). Save-State bleibt Version 5 mit 15 Blöcken; alle
Blockversionen bleiben 1, neue Felder sind optional und alte v4/v5-States
laden mit Stille-Defaults. `frontend/`, `debugger/` und `systems/gb/` blieben
auch in Runde 48 unverändert.
Runde 49 macht den CD-Datenpfad echt: `CdErrorCorrection.js` berechnet und
prüft EDC/ECC (Mode 1, Mode 2 Form 1/2) und die 12-Byte-Subchannel-Q mit
CRC-16; `Cdrom.js` bekommt einen 8-Sektor-Ring mit Read-Ahead, Überlauf,
BFRD-Zählern, Fehlerflag und Q-Bytes über GetlocP/GetlocL; `CdAudio.js`
resampelt XA/CD-DA mit der SPU-Gauss-Tabelle statt linear; `Dma.js` ergänzt
Kanal 3 (CD-FIFO -> RAM) und getimten Kanal 4 (4 Zyklen/Wort, 16 Zyklen
Block-Overhead, 2 Zyklen Buskonflikt, Request-Modus mit Per-Slice-Flags).
Fünf neue selbstprüfende Hex-Programme, ein 24-Sektor-Test-Image
(`polycore-r49-cd.img`), `tools/round49-catalog.js` und `tests/psx/round49-datapath.test.js`
gehören dazu. Save-State bleibt Version 5 mit 15 Blöcken und Blockversion 1
(neue Felder sind optional mit Defaults).
Runde 50 ergänzt Video- und Timing-Grundlagen: `Mdec.js` (RLE/IDCT,
YUV->RGB, 4/8/24/15-Bit, Status/DREQ, Restart-Marker `FE00h`, Fehlerflag
Statusbit 22, DMA0/DMA1 mit 16x16-Raster-Reorder), realistische
CD-Zugriffszeiten in `Cdrom.js` (Shell/Door über Modell-Hook `1F801060h`,
Door-Statusbits, distanzabhängiger Seek `300 + min(4800, 32*d)`, 1x/2x-Periode,
Pause-/Standby-Übergänge mit IRQ-Bits, MotorOn), `MemoryCard.js` (128 KiB,
Sektor-R/W, XOR-Prüfsumme, GetID, Fehlerantworten) über JOY in `Sio.js` sowie
drei selbstprüfende Hex-Programme (`mdec-decode.hex`, `cd-shell-door.hex`,
`memcard-roundtrip.hex`), `tools/round50-catalog.js` und
`tests/psx/round50-*.test.js`. R49-Goldens bleiben unverändert; Save-State
bleibt System v5/15 Blöcke/Blockversion 1, MDEC liegt in `dma.state.mdec`,
Karten in `sio.state.cards`, alte Stände laden mit Defaults.
Es gibt **kein BIOS, keine fremden CD-Images, keine fremden Dateien** und
keine fremden Texturen; das einzige CD-Image ist ein selbst erzeugtes
synthetisches Test-Image aus eigenen Bytes.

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
- **COP0/MMU (Runde 44):** `MFC0`, `MTC0`, `RFE` sowie `TLBR`, `TLBWI`,
  `TLBWR`, `TLBP` und `SwC` (akzeptiert, ohne Wirkung); COP0-Register
  Index/Random/EntryLo0/EntryLo1/Context/PageMask/BadVAddr/EntryHi/Status/
  Cause/EPC/PRId mit den unten dokumentierten Schreibmasken. KUSEG und KSEG2
  laufen über den TLB, KSEG0/KSEG1 sind direkt abgebildet; TLB-Fehler
  (Refill, Invalid, Modified) laufen durch die bestehende Exception-Leitung
  mit Cause-Code, BadVAddr, EPC, Context und BD/BT im Delay-Slot. Details und
  Modellwerte im Runde-44-Abschnitt.
- **Cache (Runde 44):** 4-KiB-I-Cache (256 Zeilen × 16 Byte) mit 4
  Valid-Bits je Zeile, D-Cache/Scratchpad-Modell, Cache-Control (BCC) unter
  `FFFE0130h`, IsC-Isolation (Adressen `0000h-0FFFh`), getrennte I-/D-Tags,
  Tag- und Codewort-Flush über BCC.TAG/IS1. Füllungen nutzen
  `peekPhysical32` und lösen keine Peripherie-Seiteneffekte aus. Der R3000A
  hat **keinen CACHE-Befehl** (siehe Runde 44).
- **Cache-Control/IsC:** Mit Status.IsC (Bit 16) gehen Lade-/Speicherzugriffe
  auf die Cache-Region statt in TLB/Hauptspeicher/Peripherie; KSEG1 umgeht
  I-Cache und Scratchpad. Status.CM (Bit 19) meldet D-Cache-Tag-Misses im
  isolierten Modus.
- **COP2/GTE (Runde 43):** `MFC2`/`CFC2` (mit Load-Delay), `MTC2`/`CTC2`,
  `LWC2`/`SWC2` (mit Alignment-Exception) und `COP2 imm25`; der angeschlossene
  `PsxGte` ist über `attachGte()`/`cpu.gte` erreichbar. GTE-Befehle laufen
  synchron in einem CPU-Step; ihre Länge steht in GTE-Register 31, nicht als
  CPU-Stall.
- **3D-Kette GTE -> GPU (Runde 45):** Kein Sonderweg im Emulator: MIPS-Programme
  projizieren Vertices per COP2/RTPS/RTPT, lesen SXY/SZ/MAC/IR per MFC2/CFC2
  und schreiben GP0-Polygone (flach 20h/28h, Gouraud 30h/38h, texturiert
  24h/2Ch/2Eh/34h/36h/3Ch/3Eh) direkt oder als RAM-Paket über DMA2. Dazu
  kommen NCLIP-Backface-Filter, SX2/SY2-Sättigung und Bildschirm-Clipping,
  degenerierte Dreiecke, H/SZ3-Grenzfälle, Ordering Table mit OTC/DMA6 und
  DMA2-Liste sowie ein rotierender Würfel über 5 Frames mit Frame-Hashes.
- `saveState()`/`loadState()` als leichter CPU-Snapshot-Helfer; `PsxSystem`
  speichert ihn seit Runde 46 als Block `cpu` und seit Runde 47 in
  Save-State Version 5.

Bewusste Modellgrenzen: kein Cycle-genauer Cache/Pipeline, keine
Write-Queue, keine Pipeline-/HI-LO-Busy-Stalls, keine GTE-Pipeline-Stalls
und keine Cycle-Genauigkeit pro Befehl (jede Instruktion kostet in diesem
Grundstein 1 Zyklus). Der 64-Eintrags-TLB und der generische D-Cache sind
Modelle für Runde 44 (die echte PS1 hat keinen TLB und keinen
Allzweck-D-Cache; siehe Modellwerte im Runde-44-Abschnitt). Die Quellen für
die CPU-Regeln sind PSX-SPX (Nocash), PSX Notes (unaligned load/store, load
cancelling), IDT R30xx Family Reference Manual, jsgroth (PS1 CPU/load delay)
und DuckStation/MAME/PCSX-Redux als Vergleichsimplementierungen.

### Speicherkarte und Bus (`Memory.js`, Runde 38/44)

- Virtuelle Adressen: KUSEG (`0x00000000-0x7FFFFFFF`), KSEG0
  (`0x80000000-0x9FFFFFFF`), KSEG1 (`0xA0000000-0xBFFFFFFF`) und KSEG2
  (`0xC0000000-0xFFFFFFFF`). Die CPU übersetzt KUSEG/KSEG2 über den TLB,
  KSEG0/KSEG1 direkt auf den 29-Bit-Physikraum (`address & 0x1FFFFFFF`); das
  CPU-interne Cache-Control-Fenster `FFFE0000h-FFFE01FFh` (BCC `FFFE0130h`)
  wird vor der TLB-Übersetzung abgefangen.
- `PsxBus`: 2 MiB Haupt-RAM (little-endian) mit Spiegelung über die ersten
  8 MiB, 1 KiB Scratchpad (`1F800000h-1F8003FFh`), I/O-Fenster
  (`1F801000h-1F801FFFh`), optionales BIOS-Backing (512 KiB, schreibgeschützt),
  Expansion-1-Backing (8-MiB-Fenster) und leere Expansion-2/3-Fenster.
  Jede Region hat Größe und Verhalten ausserhalb; die vollständige Tabelle
  steht im Runde-44-Abschnitt und in `PSX_MEMORY_REGIONS`.
- **Physische API:** `readPhysical8/16/32`, `writePhysical8/16/32`,
  `peekPhysical32/8` (seiteneffektfrei für Cache-Füllungen und Peeks),
  `loadBios()`, `mapRegion(start, end, device, name)`,
  `unmapRegion()`; Zähler für unmapped Zugriffe, Scratchpad-, BIOS- und
  Expansion-Zugriffe sowie `peekDeviceSkips`.
- Die **Legacy-API** `read8/16/32`/`write8/16/32`/`loadWords` bildet
  KUSEG/KSEG0/KSEG1 weiterhin direkt auf 29 Bit ab (ohne TLB, KSEG2 unmapped)
  und bleibt für bestehende Tests/Debug-Aufrufer erhalten; die CPU nutzt die
  physische API. Wird ein Programm per `loadWords` an einer KUSEG-Adresse
  vorab geladen (alte Frontend-/Debug-Programme, u. a. der R32-Test), schaltet
  `PsxSystem` für dieses System auf die alte direkte KUSEG-Abbildung
  (`cpu.legacyKusegDirect`); neue Systeme ohne solchen Preload nutzen den TLB. Geräte können typisierte Methoden (`read32/write32` usw.)
  oder einen 8-Bit-Fallback (`read`/`write`) anbieten.
- Unmapped Reads liefern 0, Unmapped Writes werden verworfen und gezählt.
- Das 2-MiB-RAM, das Scratchpad und das I/O-Fenster sind in `System.js` mit
  GPU, DMA, INTC, SIO, Timern, CD-ROM und SPU gemappt (Runde 40–43).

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
- Runde 46: `getFrameHash()` (SHA-256 über den 320×240-RGB888-Framebuffer,
  230400 Byte), Zähler für Polygone/Dreiecke/Pixel/geclippte Primitive,
  eigenständiger Power-on-Reset (`resetPowerOn()`) und versionierter
  `gpu`-Save-State-Block Version 1 (VRAM 1024×512×16, Register, Parser-
  Zustand, Zähler); siehe Runde-46-Abschnitt.
- Runde 47: Scanline-/VBlank-Timing (`GPU_SCANLINES_NTSC=263`,
  `GPU_VBLANK_START_LINE=240`, `GPU_SCANLINE_CPU_CYCLES=2154`,
  `GPU_FRAME_CPU_CYCLES=566502`), `tick(cpuCycles)` liefert Ereignisse
  (`dotTicks`, `hblankTicks`, `vblankPulses`), `getTiming()`, VBlank-Puls am
  Übergang Zeile 239→240 (System → INTC-Quelle 0), GPU-IRQ1 als Level-Leitung
  (GP0 `1Fh` setzt GPUSTAT.24/IRQ, GP1 `02h` und `00h` löschen sie, INTC-
  Quelle 1), `vramVersion` für Base64-Sharing im Rewind-Ring; der GPU-Block
  speichert zusätzlich Timing-Felder (fehlen sie in alten v1-Blöcken, gilt
  Scanline 0/Zyklus 0).

### DMA (`Dma.js`, Runde 39)

- Alle sieben Kanäle mit MADR/BCR/CHCR (`0x1F801080`–`0x1F8010FF`), DPCR
  (`0x1F8010F0`, Reset `07654321h`) und DICR (`0x1F8010F4`) inkl. Masken-,
  Flag-, Bus-Error- und Master-Bit. **Kanal 2 (GPU):** Block-Modus (BS×BA) und
  Linked-List-Modus mit `DC<<24|NPTR`-Köpfen, `00FFFFFFh`-Ende und Busfehler
  bei ungültigen Enden; **Kanal 6 (OTC):** baut die Rückwärtsliste mit
  `(Adresse-4)` und letztem Wort `00FFFFFFh`. Kanäle 0/1/3/4/5 sowie
  GPU→RAM, SyncMode 0/3 sind Stubs mit klarer Meldung in `lastMessage` und
  `stubMessages`; Details und Annahmen im Runde-39-Abschnitt.
- Runde 46: Zähler `dmaBlocks` (Block-Modus je Block, Linked-List je Knoten
  mit `DC>0`), OT-Tracker (`base`, `slotCount`, `usedSlots`, `source` aus
  DMA6/OTC bzw. DMA2) und versionierter `dma`-Save-State-Block Version 1
  (alle Kanäle, DICR/IRQ, Meldungen, Zähler, OT-Tracker). Details im
  Runde-46-Abschnitt.
- Runde 47: Der OT-Tracker erkennt auch direkte 32-Bit-CPU-Stores in den
  OT-Bereich (`source:'cpu'`). Der CPU-Schreib-Hook (`Memory.js`/
  `R3000A.js`, nur `source:'cpu'`) führt eine kleine Wort-Historie
  (`cpuRamWrites`, max. 4096 Einträge); daraus werden Basis, Slot-Anzahl und
  `usedSlots` (Slot-Wort selbst Paketkopf `DC>0` oder Zeiger auf externen
  Paketkopf) abgeleitet. CPU-Stores in eine DMA6/DMA2-OT aktualisieren nur
  `usedSlots`, die Quelle bleibt `dma6`/`dma2`; DMA-/Legacy-/Debug-Writes
  lösen den Hook nicht aus. 16-Bit-CPU-Writes werden nicht getrackt.

### Timer (`Timers.js`, Runde 40)

- Drei 16-Bit-Root-Counter an `0x1F801100`–`0x1F80112F` (CURRENT/MODE/TARGET
  je Kanal `0x1F801100 + N*10h`), Quellen System-Clock, Dot-Clock (T0), HBlank
  (T1), System/8 (T2), Compare/ZRET/Repeat/Toggle/Pulse, EQUF/OVFF/INTF.
- Compare-Flag EQUF wird **vor** dem Reload gesetzt (Zähler zeigt TARGET);
  ZRET setzt auf 0 (nicht TARGET+1), mit zwei sichtbaren Null-Zyklen bei
  System-Clock; ohne ZRET läuft der Zähler bis FFFF weiter; FFFF setzt OVFF/
  OVFL, der 16-Bit-Wrap zeigt 0 für einen Zyklus. Repeat=0 löst nur beim ersten
  Event einen IRQ aus; MODE- und COUNTER-Write re-armen; Toggle-LEVL toggelt
  INTF und IRQ nur bei 1→0; TARGET=0 mit ZRET bleibt 0, EQUF bleibt, kein IRQ.
- EQUF/OVFF werden durch MODE-Lesen (auch oberes Byte) und MODE-Schreiben
  gelöscht; COUNTER-/TARGET-Lesen löscht nichts. Details, Quellen und
  Annahmen im Runde-40-Abschnitt; `TIMER_NOT_MODELLED` exportiert die Grenzen.
- Runde 47: `Timer.tick(cpuCycles, gpuClock)` verarbeitet die GPU-Ereignisse
  aus `Gpu.tick()` (`dotTicks`/`hblankTicks` nach dem 451584/715909-Takt und
  der aktuellen Horizontalbreite, sonst interne Akkumulatoren), Timer2 bleibt
  CPU-Zyklen/8. Der Save-State-Block (`timer`-Alias akzeptiert) enthält
  Zähler, Targets, Mode-Bits, Flags und Akkumulatoren.

### Interrupt-Controller (`Interrupt.js`, Runde 40)

- I_STAT (`0x1F801070`) und I_MASK (`0x1F801074`), Bits 0–10 gültig
  (`0x7FF`), Bits 11–15 immer 0. I_STAT ist edge-getriggert; Schreiben auf
  I_STAT: **0 löscht, 1 = keine Änderung** (`iStat &= value`), Schreiben auf
  I_MASK: **1 aktiviert, 0 deaktiviert**.
- `(I_STAT & I_MASK) != 0` treibt `R3000A.setInterruptLines(0x04)` →
  Cause.IP2 (Bit 10); die Exception braucht zusätzlich Status.IM2 und
  Status.IEc. Quellen: PSX-SPX „Interrupts“; Testfälle in beide Richtungen in
  `interrupt.test.js` und `intc-ack.hex`.
- Runde 47: `INTC_PRIORITY_ORDER` legt die Bedienreihenfolge aufsteigend nach
  `I_STAT`-Bit fest (0 VBlank, 1 GPU, 2 CD-ROM, 3 DMA, 4–6 Timer0–2, 7 Pad/SIO,
  8, 9 SPU, 10 Lightpen). `getPendingSources(masked=true)` liefert die
  gemeldeten Quellen in dieser Reihenfolge, `getHighestPriorityPending()` die
  erste; die CPU bekommt weiter nur ein IP2, die Software bestätigt eine
  Quelle pro Handler-Eintritt. `saveState()/loadState()` (Block `intc`,
  Version 1) speichern I_STAT, I_MASK, Leitungspegel, `irqLine`, `irqEdges`,
  Zähler und Meldung; der Loader treibt die CPU-Leitung ohne neuen Edge.

### Controller und Serial (`Pads.js`, `Sio.js`, Runde 40)

- Zwei Controller-Ports (`Pads`), digitales Pad (`DigitalPad`, ID `5A41h`,
  active-low Buttons) mit Protokoll `01h` → Hi-Z/FFh, `42h` → `41h`, `5Ah`,
  Buttons Low/High; `/ACK` nur auf den ersten vier Bytes, nicht auf dem letzten.
- SIO0 (`0x1F801040` DR, `0x1F801044` STAT, `0x1F801048` MODE, `0x1F80104A`
  CTRL, `0x1F80104E` BAUD): Übertragung nur bei Select (CTRL.1) + TXEN
  (CTRL.0), 8-Byte-RX-FIFO mit Preview, DSR (/ACK, STAT.7), sticky IRQ
  (STAT.9) und IRQ7-Anbindung an I_STAT.7; ACK-Verzögerung und -Pulsdauer
  sind als Annahme markiert (`SIO_ACK_DELAY_CYCLES`/`SIO_ACK_PULSE_CYCLES`).
- SIO1 (`0x1F801050`–`0x1F80105F`) ist ein Stub mit klarer Meldung in
  `lastMessage`/`stubMessages` und `stubAccesses`; Siehe `PAD_NOT_MODELLED`
  und `SIO_NOT_MODELLED`.
- Runde 47: versionierte Save-State-Blöcke `pads` und `sio` (je Version 1).
  `Pads` speichert beide Ports (`buttons`, `address`, `state`, `sessions`) und
  mutiert beim Laden die vorhandenen Pad-Objekte; `Sio` speichert Register,
  RX-FIFO, laufende Übertragung (`pending: {byte, remaining, port}`), Flags,
  IRQ-/Stub-/Zählerstände. Laufende Pad-/SIO-Übertragungen laufen nach einem
  v5-Roundtrip identisch weiter.

### CD-ROM (`CdImage.js`, `Cdrom.js`, Runde 41)

- **Register `0x1F801800`–`0x1F801803`:** Index (Bank 0–3, nur Bits 0–1
  schreibbar; Bits 2–7 sind read-only HSTS), HSTS (Busy/DRQ/RSLRDY/PRM-Flags,
  Reset `18h`), RESULT-FIFO (16 Byte, Padding/Overread), PARAMETER-FIFO
  (16 Byte), RDDATA, HCHPCTL (BFRD), HINTMSK/HINTSTS (Bits 5–7 lesen 1),
  HCLRCTL (CLRINT write-1-to-clear, CLRPRM, CHPRST) und Sound-Map-Stubs.
- **Interrupts:** Typen 0–5 (`None`, `DataReady`, `Complete`, `Acknowledge`,
  `DataEnd`, `Error`), Leitung `(HINTMSK & HINTSTS) != 0` → INTC `I_STAT.2`;
  Antworten werden erst gepostet, wenn HINTSTS leer ist; Ack leert RESULT.
- **Runde 47 Save-State:** versionierter Block `cdrom` (Version 1) mit
  Registern, FIFOs, Kommando-/Sektor-Pipeline, Zählern, Verzögerungsantworten
  und Kontext; das geladene CD-Bild bleibt extern und wird beim Laden nicht
  ersetzt, ein wartender Datensektor wird als Base64-Uint8Array gespeichert.
- **Kommandos:** Getstat/Nop, Setloc, ReadN/ReadS, Stop, Pause, Init, Mute,
  Demute, Setfilter, Setmode, Getparam, GetlocL, GetlocP, GetTN, GetTD,
  SeekL, SeekP, Test (20h), GetID; exakte Antwortbytes, Fehlercodes
  10h/20h/40h/80h und zweite Antworten (INT2/INT5) nach Ack.
- **Sektor-Pipeline:** Raw-Image (2352 Byte) mit Mode 1 und Mode 2 Form 1/2,
  Setmode-Größen 2048/2328/2340, Header/Subheader-Durchreichen, XA-Filter
  nach PSX-SPX, CDDA-Flag als stiller Stub, DataReady pro Sektor, DataEnd,
  BFRD/RDDATA inkl. Overread-Verhalten; Details, Quellen und Modellgrenzen im
  Runde-41-Abschnitt.
- **Eigenes Test-Image:** `tools/psx-cd-images.js` erzeugt deterministisch
  `tests/psx/images/polycore-r41-cd.img` (90 Sektoren, 211680 Byte, Track 1
  Data LBA 0–74, Track 2 Audio LBA 75–89, Lead-out LBA 90). Keine fremden
  Daten, EDC/ECC nur Dummy-Bytes.

### SPU (`Spu.js`, Runde 42)

- **Register/Ports `0x1F801C00`–`0x1F801DFF`:** 24 Stimmen × 8 Register
  (`VOLL`, `VOLR`, `PITCH`, `SSA`, `ADSR1`, `ADSR2`, `ENVX`, `LSAX`), globale
  Register `0x1F801D80`–`0x1F801D9F` (Main-/Reverb-Volume, KON/KOFF, PMON,
  NON, EON, ENDX, ESA) und `0x1F801DA0`–`0x1F801DB0` (Unused, IRQA, TSA,
  DATA-FIFO, SPUCNT, RAM_CTRL, STATX, AVOL/BVOL/aktuelle Hauptlautstärke),
  Reverb `0x1F801DC0`–`0x1F801DFF` (32 Register). Zusätzlich aktuelle
  Stimmlautstärken `0x1F801E00`–`0x1F801E5E`, unbenutzte `0x1F801E60`–
  `0x1F801E7E` und `>= 0x1F801E80` liest `FFFFh`. 8/16/32-Bit-Zugriffe sind
  modelliert (32 Bit = zwei 16-Bit-Writes; 8-Bit-Write auf gerade Adresse
  schreibt mit oberem Byte 0).
- **Transfer ins SPU-RAM:** TSA/DATA, FIFO mit 32 Halfwords inkl.
  Overflow-Zähler, ManualWrite, DMAwrite und DMAread, `STATX` Bits
  Transfer-Busy/DMA-Request/DMA-Read-Request, 32 CPU-Zyklen pro Halfword
  (Modellwert), TSA-Readback; IRQA löst auch bei TSA-/Transfer-Schreibzugriffen
  aus.
- **Stimmen:** 16-Byte-ADPCM-Blöcke mit 4 Prädiktorfiltern und Shift-Tabelle
  (reservierte Shifts 13–15 wie 9), echte 512er-Gaussian-Tabelle, 4
  ADSR-Phasen mit exponentiellen Raten und dem Hardware-Unterlauf
  (`FFFFh` für einen Tick, dann `0000h`), Lautstärke-Sweep (linear/exponentiell,
  Direction, Phase-Invert), Key On/Off, Key On auf laufender Stimme,
  Key-On-Delay 4 Samples, KON/KOFF-Latch alle 2 Samples, ENDX pro Stimme,
  Loop-Start/Ende mit Repeat-Adresse LSAX und End+Mute, Start-Adress-Maske,
  Noise-LFSR (16 Bit, Step/Shift aus SPUCNT), Pitch-Modulation (Stimme 0
  ignoriert, Pitch-Cap `3FFFh`), Capture-Puffer Voice 1/3.
- **Reverb:** alle zehn PSX-SPX-Presets (Room, Studio Small, Studio Medium,
  Studio Large, Hall, Half Echo, Space Echo, Chaos Echo, Delay, Off; Room und
  Hall Pflicht, Hall Standard), ESA/Work-Area-Adressierung und -Größe,
  IIR/Comb/Allpass-Netzwerk, 39-Tap-FIR-Downsample und 20-Tap-
  Polyphasen-Upsample; Schreibzugriffe bleiben innerhalb der Work-Area.
- **Mischung/Ausgabe:** Stimmlautstärken und Hauptlautstärke als 15-Bit-
  Direkt-/Sweep-Werte, Summierung mit Clipping, Mute-Bit (SPUCNT Bit 14 =
  Unmute), Reverb-Send EON/EVOL und Master-Bit, Stereo-Ausgabe als
  `Int16Array` an Callback (`setSamplesCallback`) und Export
  (`drainSamples()`, `renderFrames(n)`, `flushSamples()`). CD-/Extern-Audio
  (AVOL/BVOL) wird nur gespeichert und als Stille gemischt.
- **IRQ9:** IRQA-Vergleich bei Stimmen-Blockstart/+8 Byte, SPUCNT Bit 6,
  STATX Bit 6, Acknowledge durch Löschen von SPUCNT Bit 6; Leitung → INTC
  Quelle 9 (`I_STAT`-Bit 9) → CPU-Exception-Vektor `0x80000080`.
- **Save-State:** `PsxSpu.saveState()` liefert `{system:'PSX', block:'spu',
  version:1, state:{...alle Felder..., ram: base64}}`; `loadState()`
  akzeptiert diesen Block, rohe States sowie alte States ohne Version/Block
  (fehlende Felder = Defaults, Legacy-Aliase wie `spuRam`, `voiceRegisters`,
  `mBase`, `reverbRegs`), verweigert neuere Versionen und fremde Blöcke.
  In Runde 42 war der System-State Version 1 mit `blocks:{cpu, spu}`, in
  Runde 43 Version 2 mit `blocks:{cpu, gte, spu}`; seit Runde 46 schreibt
  `PsxSystem.saveState()` seit Runde 47 Version 5 mit 15 Blöcken (seit R46
  Version 4 mit zehn, siehe Runde-46- und Runde-47-Abschnitt).
  Alte PSX-States ohne GTE/SPU-Block laden die vorhandenen Blöcke und setzen
  die fehlende Engine zurück.

### GTE (`Gte.js`, Runde 43)

- **Register 0–31:** Daten- und Steuerregister mit 16-/32-Bit-Masken,
  Vorzeichenerweiterung für VZ0–2/IR0–3 und die 16-Bit-Steuerfelder,
  gepackten 16-Bit-Paaren (Matrizen, SPR) und 32-Bit-Feldern (TR, BK, FC,
  OFX/OFY, DQB). Die geschützten Datenregister 15 (SXYP), 28 (IRGB) und 29
  (ORGB) lesen 0; Schreiben auf 15 pusht SXY, auf 28 expandiert IRGB nach
  IR1–3, auf 29 wird ignoriert. Register 31 liefert die Zyklen des letzten
  Befehls; LZCS/LZCR werden auf Register 30 mitgeführt (`readLzcr()`).
  FLAG-Schreibmaske `0x7FFFF000`, Bit 31 = OR der Fehlerbits `0x7F87E000`.
- **Befehle:** RTPS, RTPT, MVMVA (alle mx-/v-/cv-Kombinationen inklusive
  ungültiger), NCLIP, AVSZ3, AVSZ4, OP, DPCS, INTPL, DCPL, DPCT, NCDS, NCDT,
  NCCS, NCCT, CDP, CCP, NCS, NCT, SQR, GPF, GPL, CC; unbekannter Opcode =
  No-op mit FLAG=0 und 1 Zyklus.
- **Arithmetik:** MAC1–3 als 44-Bit-Akkumulator mit Wrap und FLAG-Bits
  30–25 (auch für Zwischensummen), MAC0 als 32-Bit-Wrap (Bits 16/15),
  IR1–3-Sättigung auf ±0x7FFF (mit lm auf 0..0x7FFF), IR0 auf 0..0x1000,
  Farbkanäle auf 0..0xFF, SZ3/OTZ auf 0..0xFFFF, SX2/SY2 auf -0x400..+0x3FF;
  FLAG wird pro Befehl gelöscht, Fehlerbits bleiben gesetzt und brechen den
  Befehl nicht ab.
- **Projektion/Division:** H als Projektionsdistanz, UNR-Newton-Raphson-Tabelle
  (257 Bytes) mit Quotienten-Cap `0x1FFFF`; Division durch 0 und negatives
  SZ3 (erst auf 0 geklemmt) setzen FLAG.17, `H >= 2*SZ3` ebenfalls; SX2/SY2
  mit OFX/OFY, 16-Bit-Shift, 11-Bit-Offsetbereich und FLAG.14/13.
- **Licht/Farbe:** Lichtmatrix L11..L33 (Steuerregister 8–12), BK (13–15),
  Farbmatrix LR/LG/LB (16–20), FC (21–23), FARB-Klemme am Ende der Farbkette,
  NCS/NCT/NCCS/NCCT/NCDS/NCDT/CDP/CC/DPCS/DPCT/DCPL/INTPL/GPF/GPL.
- **Save-State:** `PsxGte.saveState()` → `{system:'PSX', block:'gte',
  version:1, state:{...}}`; in Runde 43 war `PsxSystem.saveState()` Version 2
  mit `blocks.{cpu,gte,spu}`, seit Runde 46 Version 4 mit zehn Blöcken und
  seit Runde 47 Version 5 mit 15 Blöcken (GTE-Block unverändert Version 1).
  Alte PSX-States ohne GTE-Block laden weiter und setzen die GTE auf den
  Einschaltzustand zurück.

### Systemverdrahtung (`System.js`, Runde 40/41/42/43/44/46/47)

- `PsxSystem` verbindet Bus, R3000A, TLB, Cache, GTE, GPU, DMA, Timer, INTC,
  Pads, SIO, CD-ROM und SPU: Bus-Regionen `cdrom` (`0x1F801800`–`0x1F801803`)
  und `spu` (`0x1F801C00`–`0x1F801FFF`), die GTE ist CPU-internes COP2 (kein
  Bus-Gerät); TLB und Cache gehören dem System, sind an die CPU angeschlossen
  und teilen `bus.scratchpad` als D-Cache-Datenspeicher. Timer-IRQs →
  INTC-Bits 4/5/6, SIO-/ACK-IRQ → Bit 7, DMA-`irqLine` → Bit 3, CD-ROM-IRQ2 →
  INTC-Quelle 2 (`I_STAT`-Bit 2), SPU-IRQ9 → INTC-Quelle 9 (`I_STAT`-Bit 9);
  seit Runde 47 kommen VBlank (Quelle 0, Puls bei Zeile 240) und GPU-IRQ1
  (Quelle 1, GP0(1Fh)/GP1(02h)/GP1(00h)) dazu. Die GPU-IRQ-Leitung ist ein
  Level-Callback auf den INTC, VBlank ein Puls pro Frame; die Reihenfolge
  mehrerer pending Quellen ist aufsteigend nach `I_STAT`-Bit
  (`INTC_PRIORITY_ORDER` = 0…10, `getPendingSources()`,
  `getHighestPriorityPending()`). INTC → Cause.IP2 → Exception-Vektor
  `0x80000080` und RFE zurück.
- Runde 46 ergänzt die Debug-Schnittstelle (`getFrameHash()`, `endFrame()`,
  `beginFrame()`, `getDebugSnapshot()`) und Save-State Version 4;
  Runde 47 erweitert beides um Save-State Version 5 mit 15 Blöcken und den
  Rewind-Ringpuffer. `saveState()`/`loadState()` speichern jetzt CPU, TLB,
  Cache, GTE, SPU, GPU (VRAM/Register/Parser/Zähler/Timing), DMA
  (Kanäle/DICR/OT-Tracker), OT-Inhalt, 2 MiB RAM als sparse 4-KiB-Seiten,
  Debug-Werte, Timer, INTC (`I_STAT`/`I_MASK`/Leitungspegel), Pads beider
  Ports, SIO und CD-ROM (ohne Bildbytes, Bild bleibt extern) in getrennten
  Blöcken. Alte v1/v2/v3/v4-States und rohe CPU-Snapshots laden weiter und
  setzen fehlende Blöcke auf den Einschaltzustand zurück; der nächste
  `saveState()` schreibt Version 5.
- `step()` führt eine CPU-Instruktion aus und tickt zuerst die GPU mit dem
  GPU-Takt (eine Instruktion = derzeit 1 CPU-Zyklus), dann Timer mit den
  GPU-Ereignissen (`dotTicks`, `hblankTicks`), SIO, CD-ROM und SPU. Der
  GPU-Takt ist 263 Zeilen × 2154 CPU-Zyklen (566.502 pro Frame), der
  VBlank-Puls liegt am Übergang Zeile 239→240 (`GPU_VBLANK_START_LINE=240`,
  `inVblank` ab Zeile 240). Timer0/1 nutzen die GPU-Dotclock-/HBlank-Ereignisse,
  Timer2 bleibt CPU-Zyklen/8; die GPU-Horizontalbreite folgt GP1(08h)
  (256/320/368/512/640 → N = 10/8/7/5/4).
- Rewind (Runde 47): `new PsxSystem()` hat den Ring standardmäßig an
  (300 Frames, Lazy-Seed beim ersten `step()`/`beginFrame()`/`endFrame()`),
  `rewind:false` oder `rewindSeconds:0` schaltet ihn komplett ab (kein
  `saveState()`, kein Base64, null Speicher). Der Ring hält `capacity+1`
  komplette v5-Zustände (aktueller + `capacity` rückwärts), teilt unveränderte
  VRAM- und SPU-RAM-Base64-Strings zwischen Einträgen und nutzt vorhandene
  `saveState()`/`loadState()`; API: `enableRewind()`, `disableRewind()`,
  `setRewindOptions()`, `captureRewindState()`, `rewindFrames(n)`,
  `canRewind`, `getRewindInfo()`, `getRewindMemoryBytes()`.

### Eigener Hex-Assembler und Test-Binaries (`tools/`)

- `tools/asm-mips.js`: Zwei-Pass-MIPS-I-Assembler für die hier genutzten
  Befehle, Labels, `.org`, `.word`, `.equ` und Pseudo-Befehle (`nop`, `move`,
  `li`, `la`, `b`, `bal`). Ausgabe: `@Origin` plus 8-stellige Hex-Wörter,
  `#`/`;`-Kommentare. `assembleMips`, `parseHex`, `formatHex`.
- `tools/psx-test-bins.js` erzeugt `tests/psx/bins/*.hex` vollständig aus
  eigenem Quelltext: `alu.hex`, `branches.hex`, `loaddelay.hex`, `muldiv.hex`
  und `exceptions.hex` (Handler bei `0x80000080`, Main bei `0x80000100`,
  Log bei `0x80000200`). Zusätzlich erzeugt es die neun Runde-39-Programme,
  die vier Runde-40-Programme, die vier Runde-41-CD-ROM-Programme, die
  sieben Runde-42-SPU-Programme und die 26 Runde-43-GTE-Programme
  (`tools/psx-gte-test-bins.js`) in `tests/psx/programs/*.hex` (eigener,
  synthetischer Hex-/Kommandoinhalt, keine fremden Texturen/Spiele); die
  R39-R43-Programme nutzen für HW-Zugriffe die KSEG1-Adressen
  (`BF801xxx` statt `1F801xxx`), weil die CPU Hardware nur noch physisch über
  KSEG0/KSEG1 oder TLB erreicht.
- `tools/psx-mmu-cache-test-bins.js` erzeugt die 24 Runde-44-Programme
  (`tlb-*.hex`, `kseg-access.hex`, `memory-*.hex`, `cache-*.hex`) mit
  eigenem Handler (`80000080h`), Main (`80000400h`), Log (`8001F000h`),
  Handler-Log (`8001E000h`), Exception-Zähler (`8001E030h`) und Resume-Slot
  (`8001E044h`).
- `tools/psx-debug-test-bins.js` erzeugt die drei Runde-46-Referenzprogramme
  `dbg-pixels.hex`, `dbg-clip.hex` und `dbg-ot.hex` (eigene kleine Szenen
  mit bekannten Pixelzahlen, siehe Runde-46-Abschnitt);
  `tools/psx-round47-test-bins.js` erzeugt die zwei Runde-47-Programme
  `dbg-irq.hex` und `dbg-cpuot.hex` (Interrupt-Reihenfolge/Zählerstände und
  CPU-only-OT, siehe Runde-47-Abschnitt).
- `tools/gte-catalog.js` hält die 26 Katalog-Einträge der GTE-Programme
  (`topic:'gte'`); `tools/mmu-cache-catalog.js` die 24 R44-Einträge
  (`topic:'mmu'`/`'cache'`); `tools/gte-gpu-catalog.js` die 17 R45-Einträge
  (`topic:'3d'`); `tools/debug-catalog.js` die drei R46-Einträge
  `PSX_DEBUG_CATALOG` (vom unveränderten Frontend importiert, 318/99) und die
  zwei R47-Einträge `PSX_DEBUG_R47_CATALOG` (`topic:'debug'`).
  `scripts/check-rom-catalog.mjs` nimmt die `dbg-*.hex` nur mit
  `includeDebug: true` auf (Frontend-kompatibel 318/99, drei R46-Dateien);
  Default-Check 315 = 315 (96 PSX, blendet alle `dbg-*.hex` aus), CLI mit
  `includeRound47Debug: true` 320 = 320 (113 NES, 83 GB, 23 SMS/GG, 101 PSX).
  `tools/debug-catalog.js` hält die R46- und R47-Debug-Einträge getrennt
  (siehe Runde-47-Abschnitt).
- `tools/psx-cd-images.js` erzeugt das eigene synthetische CD-Rohimage
  `tests/psx/images/polycore-r41-cd.img` (siehe Runde 41).
- Tests unter `tests/psx/` prüfen CPU-Befehle, Delay-Slots, Exceptions,
  Speicherkarte/Bus, die Binaries selbst sowie GPU, DMA, Timer, INTC,
  Controller/SIO, CD-ROM, SPU, GTE/COP2, TLB/MMU, Cache/Cache-Control,
  Systemverdrahtung, die neun Runde-39-, die vier Runde-40-, die vier
  Runde-41-, die sieben Runde-42-, die 26 Runde-43-, die 24 Runde-44-,
  die 17 Runde-45-, die drei Runde-46-, die zwei Runde-47-Debug- und die drei
  Runde-48-Audio-/DMA4-Programme (zusammen 99 `.hex`-Programme in
  `tests/psx/programs/`).

## Noch nicht gebaut

Nach Runde 48 sind Timer, INTC, Controller-Ports (digitales Pad), SIO0, die
CD-ROM-Einheit mit synthetischem Test-Image und CD-Audio (XA-ADPCM, CD-DA),
DMA4, die SPU mit 24 ADPCM-Stimmen, ADSR, Rauschen, Pitch-Modulation, Reverb,
CD-Mischung, IRQ9, die GTE mit allen 22 Befehlen, Festkomma-Arithmetik,
UNR-Division und Zyklenzählung, das R44-TLB-Modell, der R44-Cache, die
R45-3D-Kette GTE -> GPU über GP0, DMA2 und Ordering-Table, die R46-Debug-Werte
(Frame-Hash, Zähler, OT-Tracker) sowie die R47-Funktionen (VBlank/GPU-IRQ1,
Timer-Takt aus GPU-Ereignissen, Interrupt-Reihenfolge, CPU-OT-Quelle `cpu`,
Rewind-Ring) vorhanden. Alle 15 Zustandsblöcke (CPU, TLB, Cache, GTE, SPU,
GPU, DMA, OT, RAM, Debug, Timer, INTC, Pads, SIO, CD-ROM) liegen in
Save-State Version 5. Der verbleibende Rest sind **BIOS/HLE** sowie ein
tragfähiges Spiele-CD-Image (ISO9660/Subchannel/EDC/ECC, echte Track-/Pregap-
Verwaltung, DMA-Kanal 3), echte Zyklusgenauigkeit, die offenen
GPU-/SPU-/GTE-/MMU-/Cache-/3D-/Debug-/CD-Audio-/Timing-Grenzen
(GTE-Pipeline-Stalls und CU2-Gate, DMA4-Timing/Chopping, externer Audio-
Eingang, Reverb-IRQs, Hardware-Transfer-Timing, TLB als Projektmodell,
Cache-Modellwerte, 3D-Modellkonventionen der R45-Tabelle,
Zählerdefinitionen der R46-Tabelle, XA-Resampler/Emphasis/8-Bit-Modell,
synthetisches Scanline-/VBlank-Modell statt echter Pixeluhr) und die
Frontend-Anbindung der R47/R48-Werte. GPU/DMA/GTE/SPU sind Grundstein
(Runde 39/42/43), TLB/Cache sind ein Modell (Runde 44), die 3D-Kette nutzt
den vorhandenen GP0-Pfad (Runde 45), Frame-Hash und Zähler sind ein
Debug-Modell (Runde 46), VBlank/IRQ/Timer-Takt und Rewind sind ein Modell
(Runde 47), XA-/CD-DA-Wiedergabe und DMA4 sind ein Modell (Runde 48),
Timer/SIO/CD-ROM/SPU/GTE-Timing ist modelliert (Runde 40/41/42/43/47), aber
nicht zyklusgenau. Nichts darüber hinaus ist implementiert oder zugesagt.

## Verbleibender Rest (Plan nach Runde 48)

- **CD-ROM (Runde 41/48 vorhanden, Grenzen offen):** Register/FIFOs, Kommandos,
  Sektor-Pipeline aus rohen 2352-Byte-Images, eigenes Test-Image, CD-DA und
  XA-ADPCM sind da. Offen bleiben DMA-Kanal 3, EDC/ECC-Prüfung, Subchannel-Q,
  Multisession, 8-Sektor-Ring/Buffer-Overrun, HC05-Timing, echte Kommando-/
  Sektor-Zykluszeiten sowie der XA-Resampler-/Emphasis-/8-Bit-Modellwert; siehe
  `CDROM_NOT_MODELLED`.
- **SPU (Runde 42/48 vorhanden, Grenzen offen):** Register/Transfer, 24 Stimmen,
  ADPCM/Gaussian, ADSR/Sweep, Noise, PMON, Reverb-Presets, Mischung, IRQ9,
  Callback/Export, Save-State-Block, DMA-Kanal 4 (RAM <-> SPU-RAM) und
  CD-Eingang (AVOL/AVOLR, Capture) sind da. Offen bleiben externer Audio-
  Eingang (BVOLL/BVOLR nur gespeichert), Reverb-IRQs, RAM_CTRL-Funktion (nur
  gespeichert), zyklen- und samplegenaues Transfer-/Envelope-Timing sowie die
  in der R42-Tabelle genannten Modellwerte (Interpolation,
  Reverb-Koeffizienten, Transfer-Timing); siehe `SPU_NOT_MODELLED`.
- **GTE (COP2, Runde 43 vorhanden, Grenzen offen):** Register, alle 22
  Befehle, 44-Bit-MAC-Akkumulatoren, UNR-Division, FLAG-/Sättigungsmodell,
  Zyklenzählung, COP2-Anbindung und Save-State-Block sind da. Offen bleiben
  echte Pipeline-Stalls/CU2-Gate, LZCR über Register 31 (nur `readLzcr()`),
  Hardware-Messung der FLAG-/Sättigungsdetails und der in der R43-Tabelle
  genannten Modellwerte (Register 15/28/29/31, unbekannte Opcodes,
  synchrones CPU-Timing); siehe `GTE_MODEL_VALUES`.
- **MMU/TLB (Runde 44 vorhanden, TLB als Projektmodell):** 64-Eintrags-TLB,
  Index/Random, EntryHi/EntryLo0/EntryLo1/PageMask/Context/BadVAddr/EPC,
  TLBR/TLBWI/TLBWR/TLBP, KUSEG/KSEG2-Übersetzung, KSEG0/KSEG1 direkt,
  TLB-Exceptions (Refill/Invalid/Modified) und Regionen sind da. Offen
  bleiben die in der R44-Tabelle genannten Modellwerte (kein echter PSX-TLB,
  synthetischer 64-Eintrags-TLB, Dual-Flags, PageMask-Hybrid, Random-Tick,
  Cache-/TLB-Timing). Das RAM ist seit R46 im Save-State (sparse Seiten).
- **Cache (Runde 44 vorhanden, Modellgrenzen offen):** 4-KiB-I-Cache,
  BCC/Cache-Control, IsC-Isolation, getrennte I-/D-Tags, Tag-/Codewort-Flush,
  Scratchpad und D-Cache-Modell sind da. Offen bleiben die in der
  R44-Tabelle genannten Modellwerte (generischer D-Cache und gemeinsamer
  Scratchpad-Datenspeicher, BCC-Resetwert, Füllgranularität, kein echter
  CACHE-Befehl auf dem R3000A).
- **BIOS/HLE:** Boot-ROM-Ersatz nur aus freier, eigener HLE-Quelle oder einer
  lizenzierten BIOS-Datei; kein BIOS im Repository. Dazu Kernel-/A0-/B0-/
  C0-HLE-Tabellen und Boot-Ablauf.
- **Spiele-CD-Images:** Die R41- und R48-Images sind eigene synthetische
  Rohimages; offen bleiben ISO9660-Dateisystem, Subchannel-Q, EDC/ECC,
  Multisession, Track-/Pregap-Verwaltung und DMA-Kanal 3 (siehe
  CD-ROM-Abschnitt).
- **Save-State-Grenze:** Version 5 deckt CPU, TLB, Cache, GTE, SPU, GPU/VRAM,
  DMA, OT-Inhalt, RAM, Debug-Werte, Timer, INTC, Pads, SIO und CD-ROM ab; das
  CD-Bild bleibt extern und wird beim Laden nicht mitgespeichert.
- **Weitere Ausbaupunkte:** FIFO-/Bus-Timing, exakte CPU-Zykluskosten,
  PAL-Timing/Phase, Interlace-Feldparität, Speicherkarten- und
  Analog-Pad-Protokolle, SIO1-Linkkabel, Frontend-Anbindung der R46/R47-Werte
  (folgt in einer eigenen Frontend-Runde), Rewind-Speichergrenze bei 1800
  Frames mit stark wechselnden VRAM-/SPU-Daten (siehe Runde 47).


## Runde 49: Echter CD-Datenpfad, 8-Sektor-Ring, DMA3 und getimter DMA4

Basis auf `main`: `ce21f7b` (PSX-R48, GB-R43). Geändert bzw. neu
ausschliesslich in `systems/psx/`, den nötigen Tests/Fixtures unter
`tests/psx/` und `scripts/check-rom-catalog.mjs`; `frontend/`, `debugger/`
und `systems/gb/` blieben unverändert. Keine fremden BIOS-/CD-/ROM-Dateien,
keine neuen npm-Abhängigkeiten.

### Quellen und Modellwerte

- **EDC/ECC (CdErrorCorrection.js):** ECMA-130 Annex A / PSX-SPX „CDROM Disk
  Format“. EDC ist CRC-32 mit reflektiertem Polynom `0xD8018001`; ECC P/Q
  ist Reed-Solomon über GF(2^8) mit Polynom `0x11D` (86x24 P, 52x43 Q), wie
  im kanonischen eccedc-Algorithmus. Mode 1: EDC über Bytes 0..2063, Zero-
  8 Bytes, ECC mit Header; Mode 2 Form 1: EDC über 16..2071, ECC mit
  Null-Header; Mode 2 Form 2: nur 4-Byte-EDC bei 2348..2351, kein ECC. Ein
  EDC-/ECC-Fehler setzt DataReady-Statusbit0 (`CDROM_STATUS.ERROR = 0x01`),
  Meta `dataError` und Zähler `edcErrors`/`eccErrors`/`sectorDataErrors`;
  der CPU-lieferbare Sektor bleibt lesbar (kein Absturz).
- **Subchannel Q:** 12 Bytes (control/ADR, TNO, Index, relative MSF BCD,
  absolute MSF BCD, CRC-16) mit CRC-16/CCITT `0x1021`, Startwert 0, finales
  Einerkomplement, big-endian in Byte 9/10, Byte11=0. `CdImage.subchannelQ(lba)`
  liefert das komplette Q samt `crcOk`; `GetlocP` liefert Q-Bytes 1..8
  (Track, Index, relative/absolute Zeit), `GetlocL` Header+Subheader.
  Q wird aus Track/LBA synthetisiert (kein rohes P-W-Subchannel).
- **8-Sektor-Ring (Cdrom.js):** `CDROM_RING_SECTORS = 8`; Read-Ahead füllt
  den Ring im Hintergrund im Sektortakt (600 Zyklen, 2x 300). Überlauf wirft
  den ältesten ungelesenen Eintrag (`ringOverruns`, `ringSectorsSkipped`);
  der zuerst präsentierte Sektor bleibt `pendingDataSector`. Präsentation
  weiterhin eine Sektorperiode nach Ack (`nextPresentAt`). Mode-/Filterwechsel
  leeren den Ring (`ringFlushes`) und lesen ab dem frühesten gepufferten LBA
  neu. BFRD-Zähler: `bfrdReloads`, `bfrdMidSectorWrites` (BFRD mitten im
  Sektor wirkungslos, nach dem letzten Byte lädt BFRD denselben Sektor neu).
  GetlocL setzt den präsentierten Sektor als `lastSectorInfo` (Ring-Pfad).
- **XA/CDDA-Resampling (CdAudio.js):** 4-Tap-Gauss mit der 512-Einträge-
  `SPU_GAUSSIAN_TABLE` aus `Spu.js`, Taps `base-1..base+2`, Phase
  `floor(frac*256)`, Summe `>> 15`, Clamp am Rand; exakte Raten 7/6 (37.8 kHz)
  und 7/3 (18.9 kHz) je Sektor. Die unabhängige Referenz in
  `psx-r48-cd-images.js` verwendet dieselbe Formel. Golden-Audio-Hashes der
  R48-Programme: `cd-xa.hex`
  `7eb28eada8e08ae330542fadb2e51d9f8e9b19cfa3479035c577714112cf7a65`
  (1106 Frames), `cd-cdda.hex`
  `c542c462fe771336fd34f9a9734d0de51f6614fd134ab7e7866a203d80e1a5a0`
  (1654 Frames); Begründung: Gauss ändert die Samplewerte (und damit die
  Ausgabeframes leicht), die Goldens wurden mit dem neuen Resampler und der
  sicheren 128-Frame-Capture-Teilfenster-Lesung (DMA4 getimt) neu erzeugt.
- **DMA3 (Dma.js):** Kanal 3 liest die CD-Daten-FIFO (RDDATA) nach RAM,
  Burst (BC Wörter) und Block (BS x BA); Direction 1 und SyncMode 2/3 sind
  Stubs. Bei leerer FIFO wartet der Kanal (`waitingForCdrom`, CHCR.24 bleibt),
  BFRD lädt über `cdrom.onDataRequest` und weckt ihn; läuft die FIFO mitten im
  Transfer leer, bleibt START gesetzt und der nächste BFRD setzt fort. Zähler:
  `cdromWords`, `cdromBlocks`, `cdromTransfers`.
- **DMA4-Zyklen (Dma.js/System.js/Memory.js):** statt sofortigem Abschluss
  `DMA_SPU_WORD_CYCLES = 4` je Wort, `DMA_SPU_BLOCK_OVERHEAD_CYCLES = 16` je
  Block/Slice-Start, `DMA_SPU_CONFLICT_CYCLES = 2` je CPU-Datenzugriff auf
  RAM oder SPU während aktivem DMA4 (Bus-Hook `onCpuBusAccess`). `System.step()`
  ruft `dma.tick(cycles)`; Zähler `spuCycles`, `spuBusConflicts`, `spuWords`,
  `spuBlocks`, `spuTransfers`. Request-/Block-Modus setzt bei gesetztem
  Kanal-Maskenbit das DICR-Flag pro Block (`perSlice`), SyncMode 0 einmal am
  Ende. Die SPU-FIFO-Maschine pausiert während eines getimten DMA4-Lesens
  (`pauseTransferMachine`), damit TSA nicht doppelt fortgeschrieben wird.
  Kein Chopping, keine CPU-Stalls, keine Kanalpriorität; DMA2/6 und DMA3
  bleiben ohne Einzelzyklus-Timing.

### Test-Image und Hex-Programme (Golden-Hashes)

`tools/psx-r49-cd-images.js` erzeugt `tests/psx/images/polycore-r49-cd.img`
(24 Sektoren, alle Bytes selbst generiert): Track 1 LBA 0..4 Mode 1 gültig,
LBA 5 Mode 1 mit einem gekippten Nutzbyte (EDC und ECC ungültig), LBA 6..9
Mode 2 Form 1, LBA 10..11 Mode 2 Form 2, LBA 12..15 Mode 1 Filler; Track 2
LBA 16..23 CD-DA (bestimmtes 16-Bit-Stereo-PCM). SHA-256 des Images:
`93b7a8d9dcd531237e694792d81fe2e7c3fac5ef6348432fdc43ed2e910129c5`.

`tools/psx-round49-test-bins.js` erzeugt fünf selbstprüfende Programme
(Pass-Wort 1, Marker `600Dh`, eigene Framebuffer-Farbe, Log `8001F000h`):

| Programm | Prüft | Framebuffer-SHA-256 | Farbe |
|---|---|---|---|
| `edcecc-error.hex` | LBA0 gültig (Status `22h`), LBA5 defekt (Status `23h`, Bit0), GetlocL-Header | `88e695d32a3092d31fdf998b1e360069484b8ba2a69cf0775b7f215b0f0dc9d9` | `524231` |
| `subchannel-q.hex` | GetlocP-Bytes 1..8 (`01 01 00 00 06 00 02 06`) und GetlocL LBA6 | `c4e54ccfc092fb00bc898829a3428476bd64f4beebb9c7f071b79785a0d08072` | `635242` |
| `ring-overflow.hex` | 8-Sektor-Überlauf, LBA1 übersprungen, GetlocL LBA7 | `ee3857d61ad7db88aa7480a0551662c9fb75783ba529fb8a9be66b9f7d83ffe9` | `736352` |
| `dma3.hex` | Warten auf BFRD, Block BS=256 x BA=2, MADR/BCR/DICR, 512-Wort-Summe | `f5e36c7a2c40fe803e2e55355f4fb345d305c8a73a61b81e92192f56c64b44e5` | `847363` |
| `dma4-timing.hex` | CHCR.24 direkt nach Start gesetzt, Buskonflikt, Request-Modus, Readback | `58bd9ed3bca6daaf011837a6695fd2858cf24677381bafbd7478c38f012856f2` | `948473` |

`tests/psx/round49-datapath.test.js` prüft Generator/Image, EDC/ECC,
Subchannel-Q/CRC, Ring-Überlauf/BFRD/Mode-Flush, DMA3 und DMA4-Timing
(6 Tests). Katalog: `tools/round49-catalog.js` (`PSX_ROUND49_CATALOG`) wird
nur mit `includeRound49: true` angehängt; Default `checkRomCatalog()` bleibt
315/315 (96 PSX), `includeDebug: true` 318/318 (99 PSX), die CLI
(`npm run roms:check`) vergleicht 328 Dateien = 328 Einträge (113 NES, 83 GB,
23 SMS/GG, 109 PSX).

### Prüfungen

| Prüfung | Ergebnis |
|---|---|
| PSX-Tests (`node --test tests/psx/*.test.js`) | **330/330 grün** (6 neue R49-Tests) |
| Root `npm test` | **1599 Tests, 1599 grün, 0 Fehler** (417,0 s, Alleinlauf). Ein paralleler Lauf zu `compat` hatte 1598/1599 mit reinem GB-Zeitbudget-Fehler (`tests/gb/compatRunner.test.js`, 83 ROMs 293,9 s > 180 s); der fokussierte Alleinlauf bestand 4/4, GB-Code unverändert |
| `node scripts/statecheck.js` | **136/136 OK, 0 FAIL** |
| `npm run compat -- tests/roms` | **136/136 OK, 0 FAIL, 0 UNSUPPORTED** (113 NES 1158,6 s, langsamste `polycore-mmc5-nametables.nes` 15539,4 ms; 23 SMS/GG 75,4 s, langsamste `sms/polycore-r35-bios-start.sms` 4384,4 ms) |
| `npm run roms:check` | **328 Dateien = 328 Einträge** (113 NES, 83 GB, 23 SMS/GG, 109 PSX), 0 fehlend, 0 überzählig; Default 315/315 (96 PSX), `includeDebug` 318/318 (99 PSX) |
| `npm run build` | **558 Dateien, 59504,6 KiB** in `dist/` |

### Grenzen und offene Punkte

- Kein rohes P-W-Subchannel, keine echten Track-/Pregap-Rohdaten; Q wird aus
  Track und LBA synthetisiert.
- Kein BIOS/HLE, keine echten Spiele-CDs/ISO9660-Dateisysteme; nur eigene
  Test-Images. Form 2 prüft nur die 4-Byte-EDC (kein ECC, wie PSX-SPX-Layout).
- DMA3 hat kein Einzelzyklus-Timing; DMA4-Timing ist ein Zyklenmodell
  (4/16/2) ohne Chopping, CPU-Stall, Prioritätsarbitration oder SPU-FIFO-
  Backpressure. XA-Emphasis, 8-Bit-XA und der 25-Punkt-Zigzag-Resampler
  bleiben dokumentierte Modellwerte.
- Save-State bleibt System-Version 5/15 Blöcke, Blockversionen 1; neue
  Ring-/DMA-Felder sind optional und alte States laden mit Defaults.

## Runde 48: CD-Audio (XA-ADPCM, CD-DA, DMA4 und SPU-Mischung)

Basis auf `main`: `ed60582` (Game-Boy-Runde 42). Zuerst wurde `main` geholt und
die halbe Arbeit im Chat-Zweig geprüft; brauchbar waren `CdAudio.js`, die
DMA4-/SPU-Anbindung und die Generatoren. Fertiggestellt wurden die Testläufe
(Tests/Erwartungswerte korrigiert, `round48-programs.test.js` neu), die
README-Modellwerte und die Prüfungen. Geändert bzw. neu ausschliesslich in
`systems/psx/`, `tests/psx/` und `scripts/check-rom-catalog.mjs`; `frontend/`,
`debugger/` und `systems/gb/` blieben unverändert. Keine fremden ROMs, BIOS-,
Firmware- oder CD-Dateien: Image und Hex-Programme sind eigene synthetische
Daten (Generator `tools/psx-r48-cd-images.js` bzw.
`tools/psx-round48-test-bins.js`).

### Umgesetzt

- **`CdAudio.js` (neu):** XA-ADPCM-Dekoder (18 Sound-Gruppen × 128 Byte, 4
  Filterpaare, 4 Blöcke × 28 Samples, Mono/Stereo, 37,8/18,9 kHz, 4-Bit und
  8-Bit-Modell, Emphasis-/Reserved-Erkennung), Linear-Resampling auf 44,1 kHz,
  CD-DA-Sektor-Dekoder (2352 Byte -> 588 Stereo-Frames, Int16 LE), CD-ROM-
  ATV-Matrix (`ATV0..3`) und AVOL-/BVOL-Helfer. Konstanten und Modellwerte
  sind exportiert (`XA_MODEL_VALUES`, `XA_ADPCM_FILTER_COEFFICIENTS`,
  `CD_AUDIO_QUEUE_MAX_FRAMES`, `XA_CODING` u. a.).
- **`Cdrom.js`:** ReadN/ReadS auf einem Audio-Track mit `Setmode`-Bit 0
  startet echte CD-DA-Wiedergabe; XA-Sektoren mit passendem File/Channel und
  `Setmode`-Bit 6 werden dekodiert und in die Audio-Queue gelegt. Mute/Demute
  steuern `audioMuted` (CD-DA und XA), ADPCTL-Bit 0 (`xaAdpcmMuted`) stummt
  nur XA. Jeder Frame durchläuft die ATV-Matrix; die Queue liefert über
  `nextAudioFrame()` einen 44,1-kHz-Stereo-Frame oder `null`. Stop/Init/Seek/
  Pause/ReadN-Ende stoppen den Stream; am Track-/Disc-Ende wird `DataEnd`
  gemeldet. Neue Zähler (u. a. `cddaStarts`, `cddaSectorsDecoded`,
  `xaAdpcmSectors`, `xaChannelSwitches`, `xaFormatSwitches`,
  `xaEmphasisSectors`, `xaReservedCodingSectors`, `subheaderCopyMismatches`,
  `audioFramesProduced/Consumed/Dropped`, `audioEndOfDisc`, `muteCommands`,
  `demuteCommands`); `audioStubStarts` bleibt als Kompatibilitätsname erhalten.
- **`Spu.js`:** `setCdAudioSource(fn)` zieht pro 44,1-kHz-Sample genau einen
  CD-Frame und mischt ihn, wenn `SPUCNT.CD_AUDIO_ENABLE` (Bit 0) gesetzt ist,
  nach der Hauptlautstärke: `clamp16(voiceOut + cdOut)`. AVOL/AVOLR
  (`1F801DB0`/`DB2`) skalieren mit `(sample * s16(value)) >> 7`; `0x0080` ist
  **100 %** (Modellwert). `SPUCNT.CD_AUDIO_REVERB` (Bit 2) gibt den CD-Pegel
  auf den Reverb-Send. Die Capture-Puffer bekommen den CD-Eingang **vor**
  AVOL (PSX-SPX: Capture ist immer aktiv), unabhängig von CD-Enable und Mute.
  BVOLL/BVOLR (`1F801DB4`/`DB6`, Extern-/PIO-Eingang) werden gespeichert und
  gelesen, bleiben aber ohne Quelle stumm. `dmaWriteWord()`/`dmaReadWord()`
  übertragen je zwei Halfwords über die bestehende DATA-FIFO.
- **`Dma.js`:** DMA-Kanal 4 ist implementiert. **Wichtig:** DMA4 bewegt laut
  PSX-SPX Haupt-RAM <-> SPU-RAM über `TSA`, **nicht** CD-ROM-FIFO -> SPU-RAM.
  CD-Audio wird im CD-ROM-Dekoder erzeugt und direkt in den SPU-Mixer
  gespeist; DMA4 ist der allgemeine SPU-RAM-Transferkanal (z. B. ADPCM-Samples
  oder Capture-Puffer). Pro 32-Bit-Wort gehen zwei Halfwords über `TSA`
  (`transferAddress += 2` je Halfword, `TSA`-Register bleibt unverändert).
  SyncMode 0 (Burst) überträgt `BC` Wörter und lässt MADR/BCR auf den
  Startwerten; SyncMode 1 (Block/Request) überträgt `BS × BA` Wörter
  (`0` = `10000h`), MADR läuft mit Step ±4, BCR führt die Restblöcke im hohen
  Halfword und endet mit `BS`/`0`; Zähler `spuWords`/`spuBlocks`/
  `spuTransfers`; DICR-Kanalbit 4 (Bit 28), Maske 20, Master 23/31 und IRQ3
  wie bei den anderen Kanälen. DMA4 wartet mit gesetztem CHCR.24, wenn SPUCNT
  nicht im passenden Transfermodus 2 (Write, CHCR Bit 0 = 1) bzw. 3 (Read,
  Bit 0 = 0) ist; ein SPUCNT-Write weckt den Kanal (`onTransferModeChange`).
  SyncMode 2/3 und Kanal 3 (CD-ROM) bleiben klare Stubs.
- **`System.js`/`index.js`:** SPU wird vor DMA angelegt, DMA4 bekommt die SPU,
  `spu.setCdAudioSource(() => cdrom.nextAudioFrame())` und
  `spu.onTransferModeChange` verdrahten CD-Eingang und DMA4-Wiederaufnahme.
  Save-State bleibt Systemversion 5 mit 15 Blöcken; alle Blockversionen
  bleiben 1, die neuen Audio-/DMA4-Felder sind optional und alte v4/v5-States
  laden mit Stille-/Reset-Defaults. Das CD-Bild bleibt extern.
- **Eigenes Test-Image (`tests/psx/images/polycore-r48-cd.img`):** 24 rohe
  Sektoren (56448 Byte), SHA-256
  `abdc4955974250d95e0a0940c138849cb981a704375b7eef67b992b9049c2aa8`:
  LBA 0–3 XA Stereo 37,8 kHz (File 1/Kanal 1), LBA 4–5 XA Mono 37,8 kHz
  (File 1/Kanal 2), LBA 6–7 XA Stereo 18,9 kHz (File 2/Kanal 1), LBA 8 XA
  Mono 18,9 kHz (File 2/Kanal 2), LBA 9 XA Emphasis (File 3/Kanal 1,
  Coding `0x41`), LBA 10–15 Daten, LBA 16–23 CD-DA (Track 2). Der Generator
  enthält einen unabhängigen Referenzdekoder für die Erwartungswerte.
- **Drei selbstprüfende Hex-Programme** (Generator
  `tools/psx-round48-test-bins.js`, Log bei `0x8001F000`, Pass-Wort 1,
  Marker `600Dh`): `cd-xa.hex` (XA1 Stereo + XA2 Mono nach Kanalkanal-Wechsel,
  Capture-Summen gegen Generator-Referenz), `cd-cdda.hex` (CD-DA, Mute,
  Demute, Capture-Summen gegen PCM-Referenz), `dma4.hex` (Burst-/Block-
  Transfers, DICR/IRQ3, Readback in RAM und SPU-RAM).

### Modellwerte und offene Punkte

| Thema | Modellwert / offener Punkt |
|---|---|
| XA-Format | 18 Sound-Gruppen × 128 Byte (16 Header + 112 Daten), 4 Blöcke × 28 Samples; Header-Shift Bits 0–3 (`13..15` wie `9`), Filter Bits 4–5 (`0..3`), Copy-Header `00h..03h`/`0Ch..0Fh`; Quellen: PSX-SPX „CDROM XA Audio ADPCM Compression“ / psx.wiki „XA Audio“ |
| XA-Filter | Koeffizienten PSX-SPX: Pos `[0, 60, 115, 98]`, Neg `[0, 0, -52, -55]`; Formel `(signedNibble << (12 - shift)) + ((old * f0 + older * f1 + 32) >> 6)`, 16-Bit-Clamp; 4-Bit-Nibbles (Stereo: Low=L/High=R; Mono: beide Nibbles nacheinander) |
| XA-Raten/Auflösung | 37,8 kHz: 2016 native Stereo-Samples -> 2352 Frames, Mono 4032 -> 4704; 18,9 kHz: 4704 bzw. 9408 Frames; 8 Kanäle (`0..7`) über File/Channel-Filter, Mono/Stereo und 37,8/18,9 kHz; Coding-Info-Bits: 0–1 Modus (2/3 reserviert), Bit 2 Rate, Bits 4–5 Tiefe (0=4 Bit, 1=8 Bit Modell, 2/3 reserviert), Bit 6 Emphasis, Bit 7 reserviert |
| XA-Resampling | Lineare Interpolation mit exaktem Verhältnis 7/6 (37,8 kHz) bzw. 7/3 (18,9 kHz), Ganzzahl-Trunkierung, kein Phasenübertrag über Sektorgrenzen; **eigener Modellwert** – die Hardware nutzt einen 25-Punkt-Zickzack-Interpolator mit unbekannter Rundung |
| XA-Emphasis/8-Bit/Fehler | Emphasis-Bit wird erkannt und gezählt, aber **nicht gefiltert** (PSX-SPX: Formel unbekannt); 8-Bit-XA ist ein Modellpfad (4 Streams pro Gruppe, Header 4–7), 4-Bit ist der getestete Pflichtpfad; Copy-Header-Abweichungen werden gezählt, keine Fehlerkorrektur; reservierte Coding-Info wird gezählt und als Modellpfad (nicht-stereo = Mono) dekodiert |
| XA-Queue/Zustand | Queue max. `4 × 2352 = 9408` Frames; Überlauf verwirft die ältesten Frames und zählt sie; Dekoderzustand `old`/`older` wird bei Start, File-/Kanal-/Formatwechsel sowie Stop/Seek/Pause zurückgesetzt (Hardware kann „Garbage“/vorherige Werte behalten – deterministischer Modellwert) |
| CD-DA | Rohe 2352 Byte = 588 Stereo-Int16-LE-Frames bei 44,1 kHz; Wiedergabe streamingweise aus dem externen Bild (Sektor bei Bedarf); Track-Ende/Disc-Ende bei nicht-audiofolgendem LBA -> `DataEnd` |
| CD-ROM-ATV | `ATV0..3` (L->L, L->R, R->R, R->L), Default `[80h, 00h, 80h, 00h]`, `(l * atv + r * atv) >> 7` mit 16-Bit-Clamp; `80h` = 100 % |
| Mute/Demute/ADPCTL | `Mute`/`Demute` (Kommando `0Bh`/`0Ch`) stummen CD-DA und XA; ADPCTL-Bit 0 (`1F801803h` Bank 3) stummt nur XA; Capture erhält den bereits stummgeschalteten Pegel |
| SPU-CD-Mix/Volume | CD-Eingang wird pro 44,1-kHz-Sample gepullt, AVOL/AVOLR (`1F801DB0`/`DB2`) als 16-Bit-signed mit `(sample * s16(v)) >> 7`, Clamp16, **`0x0080` = 100 %** (Runden-/Aufgabenmodell); PSX-SPX beschreibt die Register nur als signed `-8000h..+7FFFh` ohne `80h=100%`-Skala. `SPUCNT` Bit 0 schaltet den CD-Mix, Bit 2 den Reverb-Send; CD wird nach der Hauptlautstärke addiert und mit den 24 Stimmen geclippt. BVOLL/BVOLR (`1F801DB4`/`DB6`, externer/PIO-Eingang) nur gespeichert/gelesen, ohne Quelle stumm |
| Capture | Capture-Puffer (SPU-RAM `000h`/`400h`) erhalten CD-L/R **vor** AVOL und unabhängig von CD-Enable/Mute sowie Stimme-1-/Stimme-3-Hüllkurvenwert (PSX-SPX: Capture immer aktiv); andere Stimmen werden nicht gecaptured |
| DMA4 | Haupt-RAM <-> SPU-RAM über `TSA` (Byteadresse `TSA × 8`), zwei Halfwords pro 32-Bit-Wort, `transferAddress += 2` je Halfword, `TSA` unverändert; SyncMode 0 Burst (`BC` Wörter, MADR/BCR bleiben), SyncMode 1 Block (`BS × BA`, `0` = `10000h`, MADR ±4, BCR hoch = Restblöcke, final `BS`/`0`); Zähler `spuWords`/`spuBlocks`/`spuTransfers`; DICR Bit 28/Maske 20/Master 23/31/IRQ3; wartet auf SPUCNT-Transfermodus 2/3, sonst `waitingForSpu` mit CHCR.24 |
| DMA4-Grenzen | Kein Timing, Chopping, CPU-Stall, Kanalpriorität oder FIFO-Backpressure (synchron wie DMA2/6); SyncMode 2/3 und DMA3 (CD-ROM) bleiben Stubs; **DMA4 ist kein CD-Audio-Pfad** (Hardware moved nur RAM <-> SPU-RAM) |
| Save-State | Systemversion 5, 15 Blöcke, Blockversionen 1; neue Felder in `cdrom` (Audio-Queue base64, Decoderzustand, CDDA-LBA/Frameposition, Zähler), `spu` (CD-Volumes, CD-Zähler) und `dma` (DMA4-Zähler/waitingForSpu) sind optional; alte v4/v5-States laden mit Stille-/Reset-Defaults; CD-DA-PCM wird beim Laden aus dem externen Bild rekonstruiert; Bild bleibt extern |
| Offene Punkte | Kein Hardware-geprüfter XA-Resampler/Emphasis/8-Bit-Pfad, keine Copy-Header-Reparatur; keine Track-/Pregap-/Subchannel-Q-Verwaltung, kein EDC/ECC, kein DMA3, kein 8-Sektor-Ring; kein Extern-Audio-Eingang (BVOLL/BVOLR), keine Reverb-IRQs; DMA4 ohne Zyklus-/Bus-Timing; Frontend unverändert (R48-Katalog nur CLI/Flag) |

### Testprogramme und Golden-Hashes

Die drei R48-Programme liegen in `tests/psx/programs/` und werden von
`tools/psx-round48-test-bins.js` byte-genau erzeugt
(`round48-programs.test.js` prüft Generator, Image und alle Goldens):

| Programm | Inhalt | Pass/Marker | Farbe | SHA-256 Framebuffer 320×240 RGB888 | SHA-256 Audio (800 Stereo-Frames, Int16 LE) |
|---|---|---|---|---|---|
| `cd-xa.hex` | XA Stereo 37,8 kHz (File 1/Kanal 1) + XA Mono 37,8 kHz nach Kanalkanal-Wechsel, Capture-Vergleich mit Generator-Referenz | 1 / `600Dh` | `423121` | `96810777f151c11ff7170ac6ea5176c10a100738a26d13a6ff18469ecc846ac2` | `dbbfb7f806d77e01834593d484591d58a52837b95a99a6d94a1682d13709c492` (1116 Frames gesamt) |
| `cd-cdda.hex` | CD-DA ab LBA16, AVOL/AVOLR `0080h`, Capture-Summen gegen PCM-Referenz; Mute -> Summen 0, Demute -> Referenz | 1 / `600Dh` | `214231` | `d1d3033330730a629dfba3e3893e7e183a9ee049dab15a7e874df0806ac64b44` | `41e6ab4f20cd9df53b1826795ff0483c7473d29825917b1dc9ae73cbc48c9eda` (1668 Frames gesamt) |
| `dma4.hex` | DMA4 Block- und Burst-Transfers RAM <-> SPU-RAM, MADR/BCR, DICR/IRQ3, Readback in RAM und SPU-RAM | 1 / `600Dh` | `312142` | `39477be2cc0c29cc366df9ed200d2752bcf0423653c3b0e5fce01450a4720ff4` | – (0 Frames) |

Der Audio-Hash ist SHA-256 über die ersten 800 Stereo-Frames (1600 Int16-Werte,
little-endian) nach `spu.drainSamples()`; `round48-programs.test.js` prüft
zusätzlich, dass die gemischte CD-Ausgabe nicht stumm ist, die drei
Framebuffer-Hashes/Farben verschieden sind und Logwerte, Zähler sowie
SPU-RAM-Inhalte stimmen. Die Programme prüfen ihre Erwartungen selbst
(Pass-Wort 1, Marker `600Dh`, keine nicht unterstützten GPU-Kommandos).

### Tests und Prüfungen

Neu sind 15 Tests: 7 in `tests/psx/round48-xa.test.js` (XA-Konstanten,
Dekoder gegen Generator-Referenz, Formel/Shift-Clamp, Queue/ATV/Mute,
Emphasis/Reserved/Copy-Mismatch, Save-State, CD-DA-Dekoder/AVOL/Clipping), 5 in
`round48-cdda-dma4.test.js` (CD-DA-Wiedergabe, CD-DA-Save-State, SPU-CD-Mix/
Capture/Clipping, DMA4-Transfer, DMA4-Fehler/Stubs/Rückwärts-Step/Save-State)
und 3 in `round48-programs.test.js` (Generator/Image, selbstprüfende
Hex-Programme, Golden-Hashes).

| Prüfung | Ergebnis |
|---|---|
| PSX-Tests (`node --test tests/psx/*.test.js`) | **324/324 grün** (18,0 s; 309 R47-Tests + 15 neue R48-Tests) |
| Root `npm test` | **1588 Tests, 1588 grün, 0 Fehler** (339,1 s, Alleinlauf). Ein erster Lauf parallel zu `compat` hatte 1587/1588 mit einem reinen Zeit-Budget-Fehler in `tests/gb/compatRunner.test.js` (83-ROM-Lauf 237923 ms > 180000 ms); der fokussierte Alleinlauf bestand 4/4 in 103,6 s (83 ROMs in 103587 ms), GB-Code unverändert |
| `node scripts/statecheck.js` | **136/136 OK, 0 FAIL** (113 NES + 23 SMS/GG; PSX-Programme haben keinen Statecheck-Eintrag) |
| `npm run compat -- tests/roms` | **136/136 OK, 0 FAIL, 0 UNSUPPORTED** (113 NES 922,1 s, langsamste `polycore-mmc5-exram-subdot.nes` 13545,1 ms; 23 SMS/GG 46,0 s, langsamste `sms/polycore-r35-sms-savestate.sms` 3033,4 ms; Lauf parallel zu Root-`npm test`, daher lange NES-Zeit) |
| `npm run roms:check` | **323 Dateien = 323 Katalog-Einträge** (113 NES, 83 GB, 23 SMS/GG, 104 PSX), 0 fehlend, 0 überzählig; Default-`checkRomCatalog()` bleibt 315/315 (96 PSX), `includeDebug: true` 318/318 (99 PSX), CLI 323/323 (104 PSX) |
| `npm run build` | **547 Dateien, 59315,6 KiB** in `dist/` |
| `npm run bench` Lauf 1 | **Exit 0**: 113 ROMs / 33.900 Frames, 373921,1 ms, **90,7 FPS**, P95 18,1 ms, 89/89 Referenzen innerhalb 35 %, 0 langsamer, 24 ohne Referenz |
| `npm run bench` Lauf 2 | **Exit 1** (VM-Streuung): 412055,4 ms, 82,3 FPS, P95 20,4 ms, 88/89 innerhalb 35 %, 1 langsamer: `polycore-mapper90b.nes` 71,6 < 72,6 FPS erlaubt (Referenz 111,7 FPS, 35,9 % langsamer), 24 ohne Referenz; NES-Code in R48 unverändert |

## Runde 47: Save-State v5, VBlank-/GPU-IRQ-Timing, CPU-OT und Rewind

Basis auf `main`: `6248d76` (Game-Boy-Runde 41, Frontend-Runde 40). Geändert
bzw. neu ausschliesslich in `systems/psx/` und den nötigen Kern-Katalogen/
Tests: neu `Rewind.js`, `tools/psx-round47-test-bins.js`,
`tests/psx/programs/dbg-irq.hex`, `tests/psx/programs/dbg-cpuot.hex` sowie
`tests/psx/round47-irq-timing.test.js`, `round47-cpu-ot.test.js`,
`round47-save-state.test.js`, `round47-rewind.test.js`; geändert `Gpu.js`,
`Timers.js`, `Interrupt.js`, `Pads.js`, `Sio.js`, `Cdrom.js`, `Dma.js`,
`Memory.js`, `R3000A.js`, `Spu.js`, `System.js`, `index.js`, `README.md`,
`tools/debug-catalog.js` und `scripts/check-rom-catalog.mjs`. `frontend/`,
`debugger/` und `systems/gb/` blieben unverändert. Keine fremden ROMs, BIOS-,
Firmware- oder CD-Dateien; die zwei neuen Testprogramme sind eigener
MIPS-Hex-Code, das CD-Image im Mid-Scene-Test ist das bestehende synthetische
R41-Image.

### Save-State Version 5

`PsxSystem.saveState()` schreibt `{system:'PSX', version:5, blocks:{cpu, tlb,
cache, gte, spu, gpu, dma, ot, memory, debug, timers, intc, pads, sio, cdrom}}`
(15 Blöcke; `cpu` bleibt der rohe Legacy-Snapshot, die übrigen 14 Blöcke haben
`system:'PSX'`, eigenen Blocknamen und Version 1). Die zehn R46-Blöcke bleiben
im Format kompatibel; `gpu` speichert zusätzlich optionale Timing-Felder
(`scanline`, `lineCycle`, `dotAccumulator`, `timingWidth`, `vblankCount`,
`frameCount`, `interlaceField`) und `spu` akzeptiert eine interne
`ramCache`-Option für den Rewind-Ring (Blockformat unverändert).

| Neuer Block (Version 1) | Inhalt |
|---|---|
| `timers` | drei Timer mit `counter`, `target`, `modeBits`, `flags`/`equf`/`ovff`/`intf`, `repeatToggle`, Synchronisations-/Gate-Zustand und Akkumulatoren; Loader akzeptiert den Alias `timer` |
| `intc` | `iStat`, `iMask`, `lineStates` (11 Pegel), `irqLine`, `irqEdges`, `ignored8BitWrites`, `lastMessage`; Laden setzt die CPU-Leitung ohne neuen Edge |
| `pads` | beide Ports `{buttons, address, state, sessions}`; Laden mutiert die vorhandenen Pad-Objekte, Port 1 wird bei Bedarf als DigitalPad angelegt |
| `sio` | MODE/CTRL/BAUD, RX-FIFO, `pending:{byte, remaining, port}`, DSR/IRQ/Sticky-Flags, ACK-/Stub-/Transfer-Zähler, `lastExchange` |
| `cdrom` | Index, HSTS/HINTMSK/HINTSTS/HCLRCTL, RESULT-/PARAMETER-FIFO, Leseposition, Kommando-/Sektor-Pipeline, Zähler, verzögerte Antworten/Seek-Kontext, `reading`, `irqMask`, `irqType`, `lastEvent`, wartender Datensektor als Base64-Uint8Array; das CD-Bild selbst bleibt extern |

Der v5-Test in `round47-save-state.test.js` prüft alle 15 Blöcke einzeln an
einer aktiven Szene (Timer-Zähler 12/3/25 bei Targets 50, I_MASK `73h`,
GPU-IRQ/ CD-/Pad-Pending, Pad `Cross+Start` sowie Port 2, SIO-Pending `42h`
mit 60 verbleibenden Zyklen, CD-ReadN mit DataReady/ wartendem Sektor 0).
Nach JSON-Roundtrip wird der Stand in ein verschmutztes System geladen;
`saveState()` ist deep-equal, CD-Bild und Sektorbytes sind identisch.

#### Migration von v1–v4 und rohen CPU-Snapshots

`loadState()` akzeptiert weiter v1, v2, v3 und v4 sowie rohe
CPU-Snapshots. Vorhandene Blöcke werden wie bisher geladen; fehlende Blöcke
werden auf den Einschaltzustand gesetzt:

| Alter Stand | Verhalten |
|---|---|
| v1 (`cpu,spu`) | GTE, TLB/Cache, GPU, DMA, OT, RAM, Debug und alle fünf R47-Blöcke fehlen → Power-on/Reset; SPU und CPU werden geladen |
| v2 (`+gte`) | GTE wird geladen; TLB/Cache, GPU, DMA, OT, RAM, Debug und die fünf R47-Blöcke fehlen → Reset |
| v3 (`+tlb,cache`) | TLB/Cache/GTE/SPU/CPU werden geladen; GPU, DMA, OT, RAM, Debug und die fünf R47-Blöcke fehlen → Reset |
| v4 (`+gpu,dma,ot,memory,debug`) | alle zehn R46-Blöcke werden geladen; ein alter `gpu`-Block ohne Timing-Felder startet mit Scanline 0/Zyklus 0; die fünf R47-Blöcke fehlen → Reset |
| roher CPU-Snapshot | CPU wird geladen; alle Engine-/Hardware-Blöcke einschliesslich R47 fehlen → Reset |

Power-on der R47-Blöcke: Timer-Counter/Targets/Mode-Bits 0 (MODE liest
`0400h`), INTC `I_STAT=0`, `I_MASK=0`, alle Leitungspegel 0, Pads
`buttons=FFFFh`, Adresse/State/Sessions 0 auf beiden Ports, SIO-Register/FIFO
leer/kein Pending, CD-ROM nicht busy/`reading=false`/`irqMask=0`/`irqType=0`
(ein extern geladenes CD-Bild bleibt erhalten). Der nächste `saveState()`
schreibt Version 5 mit allen 15 Blöcken. Ein Top-Level-`version > 5` wirft
`Unsupported PSX save-state version 6 (max 5)`; zu hohe Block-Versionen werfen
z. B. `Unsupported timers save-state version 2 (max 1)` oder
`Unsupported cdrom save-state version 2 (max 1)`; fremde Blocknamen werfen
`Unsupported PSX save-state block`. Der Migrationstest deckt v1–v4, rohen
CPU-Snapshot, den Alias `timer`→`timers` und den v5-Reload ab.

#### Mid-Scene-Continuation mit Timer, Pad und CD-ROM

Der Test lädt das synthetische R41-CD-Image, startet Timer0/1/2 (Targets
50000, Dotclock/HBlank/Sysclk/8), liest LBA 0 per Setloc+ReadN an (DataReady,
wartender Sektor), fährt den Würfel `3d-cube.hex` bis Marker 2 (Frames 1–2),
geht 300 Instruktionen in Frame 3 und startet eine Pad-Abfrage mit Cross
(`buttons=BFFFh`): Adresse `01h` ist durch, Kommando `42h` hängt mit 60
Zyklen Restzeit. Dann wird der v5-Snapshot gespeichert, in ein verschmutztes
System mit gleichem externem CD-Bild geladen und beide Systeme laufen im
CPU-Lockstep bis zur Halt-Schleife weiter. Beide lesen LBA 0 (SHA-256
`5f46085c110c39d1812c86f74cf77c15c131ac5e0afade5d9fbe74b0764e7dad`) und
später LBA 1, die Pad-Antwort `FF 41 5A FF BF` kommt auf beiden Systemen an
(`sessions=1`, `pressedMask=CROSS`), die Timer-Zähler steigen weiter und die
Frames 3–5 treffen die R46-Goldens:
`aa26d9ad…`, `490f5d6b…`, `002373d5…` mit Zählern
`6/6/6/0/8874/0`, `6/6/6/0/8879/0`, `6/6/6/0/8318/0` (Polygone/Dreiecke/
Backfaces/Clipped/Pixel/DMA-Blöcke). Nach dem Halt sind `saveState()` und
`getDebugSnapshot()` beider Systeme deep-equal.

### VBlank-/GPU-IRQ-Timing und Interrupt-Reihenfolge

- **GPU-Takt (`Gpu.tick`):** 263 Scanlines × 2154 CPU-Zyklen = 566.502
  CPU-Zyklen/Frame (`GPU_SCANLINES_NTSC`, `GPU_SCANLINE_CPU_CYCLES`,
  `GPU_FRAME_CPU_CYCLES`). `tick(cpuCycles)` akkumuliert Dotclock-/HBlank-
  Ereignisse und liefert `{dotTicks, hblankTicks, vblankPulses}`; `getTiming()`
  zeigt `{scanline, lineCycle, inVblank, scanlinesPerFrame, scanlineCycles,
  vblankStartLine, frameCycles, vblankCount, frameCount, interlaceField}`.
- **VBlank:** Der Puls entsteht genau beim Übergang Zeile 239→240
  (`GPU_VBLANK_START_LINE=240`); `System.step()` pulst INTC-Quelle 0
  (I_STAT-Bit 0), die Leitung bleibt nicht high. `inVblank` ist ab Zeile 240
  bis Frame-Ende (263→0) gesetzt; `vblankCount`/`frameCount` zählen.
- **GPU-IRQ1:** GP0 `1Fh` setzt GPUSTAT.24 und die GPU-IRQ-Leitung (Level-
  Callback → INTC-Quelle 1, I_STAT-Bit 1); GP1 `02h` (Acknowledge) und GP1
  `00h` (Reset) löschen GPUSTAT.24 und die Leitung; das I_STAT-Bit bleibt bis
  zum Software-Ack. Eine neue 0→1-Flanke setzt es erneut.
- **Timer-Takt:** Timer0 (Dotclock) und Timer1 (HBlank) verbrauchen die
  GPU-Ereignisse aus `Gpu.tick()` (Verhältnis 715909/451584 und
  Horizontalbreite 256/320/368/512/640 → N=10/8/7/5/4); Timer2 bleibt
  CPU-Zyklen/8. Exakte erste-IRQ-Tests: T2 (Sysclk/8, Target 100) bei Schritt
  8, T0 (Dotclock, Target 100, 256 px, N=10) bei Schritt 631 (Formel
  `ceil(100*451584*10/715909)`), T1 (HBlank, Target 1) bei Schritt 2154;
  bei 320 px (N=8) erwartet T0 `ceil(100*451584*8/715909)` = 505.
- **Reihenfolge:** `INTC_PRIORITY_ORDER = [0,1,2,3,4,5,6,7,8,9,10]`
  (VBlank, GPU, CD-ROM, DMA, Timer0, Timer1, Timer2, Pad/SIO, Quelle 8,
  SPU, Lightpen). `getPendingSources(masked=true)` liefert `I_STAT & I_MASK`
  in dieser Reihenfolge, `masked=false` alle pending Bits;
  `getHighestPriorityPending()` wählt die erste. Die CPU erhält weiter nur
  ein IP2; der Handler bestätigt eine Quelle pro Eintritt in dieser
  Reihenfolge, wodurch die nächste Quelle als nächstes IP2 erscheint. Der
  INTC-Block v1 speichert/restauriert diese Pegel und Flanken exakt.
- **Golden `dbg-irq.hex`** (`tools/psx-round47-test-bins.js`, 517.294
  Instruktionen bis Halt): GPU-IRQ1, T0-Dotclock, T1-HBlank und T2-Sysclk/8
  werden mit `IEc=0` pending, dann kommt der VBlank bei Zeile 240; der Handler
  protokolliert 5 Eintritte in Reihenfolge `[0,1,4,5,6]` mit Pending-Masken
  `[73h,72h,70h,60h,40h]`. Exit-Log: Pass `1`, Marker `600Dh`, `I_STAT=0`,
  T0=`079Eh` (1950), T1=`9`, T2=`1208h` (4616), GPUSTAT.24=`01000000h`,
  Entry-Count `5`; GPU-Timing `scanline 240`, `lineCycle 334`,
  `inVblank=true`, `vblankCount=1`, `frameCount=0`; Frame-Hash
  `2a589ae1f2fa2a6328223ff195a29c9244bec633dca49139f6f231e1d79c0eb2`.
  Zwei Läufe und ein Save-State-Reload liefern identische Logs/Hashes.

### OT-Quelle `cpu`

Der CPU-Schreibpfad markiert physische 32-Bit-Stores mit `source:'cpu'`
(`R3000A._writePhysical` → `PsxBus`-Hook `onCpuRamWrite` →
`Dma.noteCpuRamWrite`). DMA-, Legacy-`writeRam*`- und Debug-Writes rufen den
Hook nicht auf; 16-Bit-CPU-Writes werden nicht getrackt. Der Tracker hält
bis zu 4096 CPU-geschriebene Wörter (`cpuRamWrites`) und leitet daraus eine
Rückwärtskette ab: Terminator `00FFFFFFh` am niedrigsten Slot, Kettenlinks
zeigen auf den vorherigen Slot; `base` ist die niedrigste Slot-Adresse,
`slotCount` die Spannweite bis zur höchsten verketteten Adresse, `source`
ist `'cpu'`. Ein Slot zählt als benutzt (`usedSlots`), wenn sein Wort selbst
einen Paketkopf (`DC>0`) trägt oder auf einen externen Paketkopf mit `DC>0`
zeigt; die Liste wächst nach dem Terminator weiter, partielle/ungültige
Writes werden ignoriert. Schreibt die CPU in eine von DMA6/DMA2 aufgebaute
OT, werden nur die `usedSlots` aktualisiert, `source` bleibt `dma6`/`dma2`.
`beginFrame()`/`resetFrameOt()` leeren die Historie.

Golden `dbg-cpuot.hex` (512 Instruktionen): CPU baut 16 Slots ab `80014000h`
allein mit Stores, schreibt Paket A (rot 20×20, 400 px) und B (grün 10×10,
100 px) und läuft die OT selbst ab (kein DMA). Erwartet: OT `{base:14000h,
slotCount:16, usedSlots:[7,11], source:'cpu'}`, `pixelsDrawn=500`,
sichtbar 400 Nicht-Hintergrund-Pixel, `polygonsDrawn=0`, `dmaBlocks=0`,
Frame-Hash `518e2e05f2704ddd140bb2b9b01fe8544da5e5a8d6988b0c33e4bc938d942aaf`.
Der v5-Block `ot` enthält Quelle, Basis, Slots und Einträge; Laden stellt die
CPU-OT wieder her.

### Rewind-Ringpuffer

- **Konfiguration:** Standard 300 Frames (`PSX_REWIND_DEFAULT_FRAMES`),
  maximal 1800 (`PSX_REWIND_MAX_FRAMES`), Minimum 1, 60 FPS
  (`PSX_REWIND_FPS`). Optionen: `{frames:n}` (fest), `{capacity:n}`,
  `{seconds:s}` oder Konstruktor `{rewind:{...}}`, `rewindFrames`,
  `rewindSeconds`; Präzedenz `frames` > `capacity` > `seconds`. Werte werden
  auf 1…1800 begrenzt. `new PsxSystem()` hat Rewind an (Lazy-Seed beim ersten
  `step()`/`beginFrame()`/`endFrame()`), `new PsxSystem({rewind:false})` oder
  `rewindSeconds:0` schaltet ihn komplett aus: kein `saveState()`-Aufruf,
  keine Base64-Kodierung, `rewind===null`, `getRewindMemoryBytes()===0`.
- **Ring:** `PsxRewindBuffer` hält `capacity+1` vollständige v5-Snapshots
  (aktueller Stand + `capacity` rückwärts laufbare Frames). `endFrame()` und
  `beginFrame()` (sowie der erste `step()`) erfassen einen Stand über die
  vorhandenen `saveState()`/`loadState()`-Pfade; `rewindFrames(n)` springt
  bis zu `n` Frames zurück (auf den ältesten vorhandenen bei zu grossem `n`),
  Vorwärtslaufen verwirft die abgelegte Zukunft sauber, Überlauf entfernt die
  ältesten Einträge. `setRewindOptions()` passt die Länge live an (Verkleinern
  schneidet die ältesten Einträge ab); ein externes `loadState()` leert die
  Historie und seedet den geladenen Stand. API: `enableRewind()`,
  `disableRewind()`, `setRewindOptions()`, `captureRewindState()`,
  `rewindFrames(n)`, `canRewind`, `getRewindInfo()`, `getRewindMemoryBytes()`.
- **Tests:** 300 Frames aufnehmen, 300 zurück (Frame 0, Hash wie Start), dann
  300 vorlaufen → alle 300 Frame-Hashes identisch, finaler v5-State
  deep-equal; Überlauf mit Kapazität 5 behält Frames 15–20 (6 Einträge),
  `rewindFrames(999)` liefert 5 bis Frame 15, Live-Verkleinerung auf 2 behält
  die neuesten 3 Zustände; Speichertest prüft VRAM-/SPU-RAM-Sharing und
  Zähler nach externem `loadState()`.
- **Speicherbedarf (gemessen):** VRAM-Base64 hat `1.398.104` Zeichen
  (1 MiB × 16 Bit), SPU-RAM-Base64 `699.052` Zeichen (512 KiB); ein Snapshot
  liegt bei ca. 2,2 MB inkl. ~0,1 MB übriger Blöcke. Unverändertes VRAM und
  SPU-RAM werden als derselbe String zwischen Einträgen geteilt (`vramVersion`/
  `ramVersion`-Caches), ein zusätzlicher statischer Frame kostet nur rund
  113 KB. Gemessener 300-Frame-Ring (301 Snapshots): **36.347.280 Byte
  (≈34,7 MiB)**. Ändern sich VRAM und SPU-RAM in jedem Frame, steigt der
  Bedarf auf ca. 2,1 MB/Frame → 300 Frames ≈660 MB, 1800 Frames ≈4 GB
  (Worst Case; die Länge ist deshalb auf 1800 begrenzt).

### Offene Modelle und Grenzen

| Thema | Modellwert / offener Punkt |
|---|---|
| BIOS/HLE | Weiterhin kein BIOS und keine HLE: Boot-ROM-Ersatz nur aus freier eigener HLE-Quelle oder lizenzierter BIOS-Datei; Kernel-/A0-/B0-/C0-HLE-Tabellen und Boot-Ablauf fehlen |
| CD-Images | Nur das eigene synthetische R41-Rohimage; ISO9660, Subchannel-Q, echtes Audio/XA-ADPCM, EDC/ECC, Multisession und DMA-Kanal 3 bleiben offen; das CD-Bild ist nicht Teil des Save-States (extern) |
| TLB als Projektmodell | Der 64-Eintrags-TLB ist ein Projektmodell (synthetische Größe, Dual-Flags, PageMask-Hybrid, Random-Tick, kein echtes PSX-TLB-Timing); die R44-Modellwerte gelten weiter |
| Save-State-Grenze | Version 5 enthält alle 15 Blöcke; v1–v4 und rohe CPU-Snapshots werden migriert; das CD-Bild bleibt extern; Rewind speichert v5-Snapshots und ist standardmässig aktiv |
| GPU-Timing | 263×2154 CPU-Zyklen, VBlank-Puls bei Zeile 240, GPU-IRQ1 als Level-Leitung; kein echtes Pixel-/Dot-Timing, keine PAL-/Interlace-Feldparität, keine Phase; `beginFrame()`/`endFrame()` bleiben explizite Hash-/Frame-Grenzen |
| Interrupts | Reihenfolge aufsteigend nach I_STAT-Bit; die CPU bekommt nur IP2, die Software bestätigt eine Quelle pro Eintritt; DMA-/SPU-/CD-ROM-Timing ist weiter modelliert, nicht zyklusgenau |
| OT-Tracker | CPU-OT nur für 32-Bit-Stores (max. 4096 Wörter Historie); DMA-OT bleibt `dma6`/`dma2`; 16-Bit-CPU-Writes, DMA-/Legacy-/Debug-Writes werden nicht als CPU-OT gezählt |
| Rewind | Ring `capacity+1`, Standard 300, max 1800; Worst Case ~4 GB bei 1800 Frames mit vollständig wechselndem VRAM+SPU-RAM; statischer 300er-Ring ~34,7 MiB |
| Frontend | `frontend/` blieb unverändert; die R47-Debug-Katalogeinträge liegen in `PSX_DEBUG_R47_CATALOG` (nicht im Frontend-Import), damit die Frontend-Katalogtests 318/99 bleiben. Die eingefrorenen R40-Adaptertests erwarten noch Save-State v4/zehn Blöcke; die R47-Anbindung folgt in einer eigenen Frontend-Runde |
| Weitere Kerngrenzen | FIFO-/Bus-Timing, exakte CPU-Zyklen, DMA4, GTE-Pipeline/CU2-Gate, Reverb-IRQs, CD-/Extern-Audio-Mischung und die übrigen R39–R46-Modellwerte bleiben offen |

### Tests und Prüfungen

- `node --test tests/psx/*.test.js`: **309/309 PSX-Tests grün** (neu 19
  R47-Tests in vier Dateien: 8 IRQ-Timing, 3 CPU-OT, 4 Save-State/Migration,
  4 Rewind; 44,5 s).
- `node systems/psx/tools/psx-round47-test-bins.js`: `dbg-irq.hex` und
  `dbg-cpuot.hex` erzeugt; Generator-Fixture-Test bestätigt beide byte-genau.
- Root `npm test`: 1569 Tests, 1565 grün, 4 rot (alle vier in unveränderten
  `frontend/tests/`). Nach der Trennung des R47-Debug-Katalogs laufen die
  zwei Katalogtests fokussiert grün (`frontend/tests/psx-catalog.test.mjs` +
  `rom-catalog.test.mjs`: 22/22). Rot bleiben zwei eingefrorene Adaptertests
  (`frontend/tests/psx-adapter.test.mjs`: `version===4`/zehn Blöcke in
  Zeile 221 und 1738), die ohne `frontend/`-Änderung nicht grün werden
  können; die R47-Anbindung des Frontends steht noch aus.
- `npm run roms:check`: 320 Dateien = 320 Katalog-Einträge (113 NES, 83 GB,
  23 SMS/GG, 101 PSX), 0 fehlend, 0 überzählig; Default-`checkRomCatalog()`
  bleibt 315 = 315 (96 PSX), Frontend-kompatibel `includeDebug: true`
  318 = 318 (99 PSX), CLI 320 = 320 (101 PSX).
- `node scripts/statecheck.js`: 136/136 OK, 0 FAIL (113 NES + 23 SMS/GG;
  PSX-Programme haben keinen Statecheck-Eintrag).
- `npm run compat -- tests/roms`: 136/136 OK, 0 FAIL, 0 UNSUPPORTED (113 NES
  619,7 s, langsamste `polycore-mmc5-exram-arbitration.nes` 10567,6 ms;
  23 SMS/GG 42,3 s, langsamste `sms/polycore-r35-sms-savestate.sms`
  3404,6 ms; Alleinlauf).
- `npm run bench`: auf geteilter VM nicht grün. Lauf 1 Exit 1 (113 ROMs /
  33.900 Frames, 403544,1 ms, 84,0 FPS, P95 24,5 ms, 88/89 Referenzen
  innerhalb 35 %, 1 langsamer: `polycore-mapper248.nes` 65,4 < 67,0 FPS
  erlaubt = 36,6 % langsamer, 24 ohne Referenz). Ein zweiter Lauf wurde vom
  Runner-Neustart abgebrochen; Lauf 3 Exit 1 (535851,9 ms, 63,3 FPS, P95
  30,3 ms, 83/89 innerhalb 35 %, 6 langsamer: `polycore-fme7-512k.nes`,
  `polycore-mapper19-audio.nes`, `polycore-mapper248.nes`,
  `polycore-mapper255-ram.nes`, `polycore-mapper90b.nes`,
  `polycore-mmc5-scanline.nes`, 24 ohne Referenz). Lauf 4 Exit 1 (458444,5 ms,
  73,9 FPS, P95 29,1 ms, 87/89 innerhalb 35 %, 2 langsamer:
  `polycore-mmc4.nes` 60,0 < 60,6 FPS und `polycore-vrc1.nes` 60,8 < 64,5
  FPS, 24 ohne Referenz). NES-Code und NES-Testumfang sind in R47 unverändert;
  die Streuung 84,0 → 63,3 → 73,9 FPS zeigt VM-/Nachbarlast, kein
  R47-Verhalten.
- `npm run build`: 540 Dateien, 59122.7 KiB in `dist/`.

## Runde 46: Debug-Werte, Frame-Hash und Save-State v4

> Hinweis: Dieser Abschnitt beschreibt den R46-Stand. Runde 47 löst die dort
> genannten Grenzen ab (Save-State Version 5 mit 15 Blöcken, fünf
> `dbg-*.hex`-Programme, CLI 320/101, VBlank/GPU-IRQ1, CPU-OT, Rewind).

Basis auf `main`: `4c5b42a` (Game-Boy-Runde 40). Geändert bzw. neu
ausschliesslich in `systems/psx/` und den nötigen Kern-Katalogen/Tests:
neu `Sha256.js` (eigene SHA-256-Implementierung, browser- und Node-tauglich
ohne `node:crypto`), `Base64.js` (VRAM und RAM-Seiten),`tools/psx-debug-test-bins.js`
und `tools/debug-catalog.js`; geändert `Gpu.js`, `Gte.js`, `Dma.js`,
`System.js`, `index.js`, `systems/psx/README.md`, `scripts/check-rom-catalog.mjs`
und Tests unter `tests/psx/`. `frontend/`, `debugger/` und `systems/gb/`
blieben unberührt (das Frontend zieht die neuen Werte später nach). Keine
fremden ROMs, BIOS- oder Firmware-Dateien, keine neuen Abhängigkeiten; die
drei neuen Testprogramme sind eigener Hex-Assembler-Code.

### Debug-Schnittstelle des Kerns

`PsxSystem` exportiert die R46-Werte über die bestehende Systemschnittstelle
(keine Sonderpfade in GPU/DMA/GTE):

| Aufruf | Ergebnis |
|---|---|
| `getFrameHash()` | SHA-256 (64 Hex-Zeichen) über den aktuellen 320×240-RGB888-Framebuffer (`gpu.getFramebuffer()`, 230400 Byte); deterministisch über Läufe, ändert sich mit jedem Bild-Pixel |
| `beginFrame()` | setzt die Frame-Zähler-Baseline auf die aktuellen Summen und setzt den Live-OT-Tracker zurück (Frame-Anfang) |
| `endFrame()` | schließt den Frame ab: berechnet Hash, Zähler-Delta und OT-Snapshot, erhöht `frameNumber`, setzt die Zähler-Baseline auf die Summen und liefert `{frame, frameHash, counters, orderingTable}`; der Live-OT-Tracker bleibt bis zum nächsten `beginFrame()` als „letzter Frame“ sichtbar |
| `getDebugSnapshot()` | `{frame, frameHash, frameHashInfo:{algorithm:'sha256',width:320,height:240,bytes:230400}, counters, total, orderingTable, liveOrderingTable, lastFrame}`; `counters` ist das Delta seit der letzten Frame-Grenze, `total` die Summe seit Power-on, `orderingTable` die OT des letzten abgeschlossenen Frames (bzw. live, solange keiner abgeschlossen ist), `liveOrderingTable` der laufende Tracker, `lastFrame` der letzte Frame-Datensatz oder `null` |

`Sha256.js` ist gegen die FIPS-Testvektoren und Node `createHash('sha256')`
über 230400-Byte-Frames geprüft. Die Frame-Hashes entsprechen den
R45-Golden-Hashes des Würfels (`createHash('sha256')` über den
320×240×3-Framebuffer).

#### Zählerdefinitionen

| Zähler | Definition |
|---|---|
| `polygonsDrawn` | GP0-Polygonbefehl (Dreieck oder Quad), der mindestens ein Pixel geschrieben hat; ein Quad zählt als 1 Polygon |
| `trianglesDrawn` | tatsächlich rasterisiertes Dreieck mit mindestens einem geschriebenen Pixel; ein Quad sind 2 Dreiecke |
| `backfacesRejected` | NCLIP-Befehle mit vorzeichenbehaftetem `MAC0 < 0` (0 zählt als `nclipZero`, >0 als `nclipKept`; nur `Gte.getNclipCounters()` liefert alle vier NCLIP-Zähler) |
| `clippedPrimitives` | Dreieck-, Liniensegment- oder Rechteck-Bounding-Box reicht über den effektiven Draw-Bereich bzw. VRAM-Grenzen (0..1023 / 0..511) hinaus; ganz außerhalb zählt mit; bei Quads zählt jedes Dreieck einzeln; degenerierte Dreiecke (Fläche 0) und Kanten-Limit-Fälle (`|dx|>=1024` oder `|dy|>=512`) zählen nicht als geclippt |
| `pixelsDrawn` | tatsächlich geschriebene Pixel durch Polygone, Linien und Rechtecke (nach Draw-Area-/VRAM-Clipping und Masken-/Transparenzregeln); Fill, Upload, Copy und Readback zählen nicht; überlappende Writes zählen jeweils einzeln |
| `dmaBlocks` | abgeschlossene DMA2-Blöcke im Block-Modus (`BS×BA`) bzw. Linked-List-Knoten mit `DC > 0`; leere Knoten (`DC = 0`), abgebrochene Busfehler-Blöcke und OTC/DMA6 zählen nicht |

OT-Tracker (`Dma.js`): DMA6/OTC setzt nach erfolgreichem Lauf
`base = (MADR - (count-1)*4) & 0xffffff`, `slotCount = count`,
`source = 'dma6'`, `usedSlots = []`. DMA2-Linked-List ergänzt Slots, deren
Slot-Wort selbst einen Paketkopf (`DC > 0`) trägt oder deren leeres
Slot-Wort (`DC = 0`) auf einen externen Paketkopf mit `DC > 0` zeigt; ohne
beobachtetes OTC wird die Basis als kleinste besuchte Header-Adresse
abgeleitet (`source = 'dma2'`, `slotCount` = Spannweite). Direkte CPU-
Schreibzugriffe in die OT ohne DMA werden nicht erkannt. `usedSlots` ist
aufsteigend sortiert; ein Slot ohne Paket bleibt unbenutzt. `beginFrame()`
setzt den Tracker zurück, `endFrame()` lässt ihn bis dahin stehen, damit
ein Save-State nach Frame-Ende die OT des letzten Frames enthält.

### Drei eigene Referenzprogramme (`tests/psx/programs/dbg-*.hex`)

Erzeugt von `tools/psx-debug-test-bins.js` (jeweils Marker `600Dh` auf
`8001F004h`, Pass-Wort `1` auf `8001F000h`); die Zähler werden im Test exakt
gegen die Framebuffer-Pixelzahl geprüft:

| Programm | Szene / erwartete Zähler | Sichtbare Pixel | Frame-Hash (SHA-256) |
|---|---|---|---|
| `dbg-pixels.hex` | Flaches Dreieck (0,0)-(10,0)-(0,10) = 55 px; Quad (20,20)-(23,23) = 16 px (2 Dreiecke); Linie (40,40)-(59,40) = 20 px inklusiv; Rechteck 5×3 bei (70,30) = 15 px; Zähler `polygonsDrawn 2, trianglesDrawn 3, backfacesRejected 0, clippedPrimitives 0, pixelsDrawn 106, dmaBlocks 0` | 106 | `e5051c3bf8a7aa578c5156c27332e26ebe3e882b439c5ee9e9a8fb690e1a3f47` |
| `dbg-clip.hex` | NCLIP-Backface (SXY0/1/2 = `00500064h`/`00B400A0h`/`005000DCh`, `MAC0 = FFFFD120h = -12000`); Dreieck innen (100,100)-(110,100)-(100,110) = 55 px; Offscreen-Dreieck (340,400)-(400,400)-(370,430); degeneriertes Dreieck; beschnittenes Rechteck 20×20 bei (310,230) = sichtbar 10×10 = 100 px; Zähler `1, 1, 1, 2, 155, 0` | 155 | `00c256686926d995e7ef259e5ff4cb653cbbfbdeef1907164efecaea688d76fd` |
| `dbg-ot.hex` | OTC/DMA6 baut 16 Slots ab `80014000h` (MADR `8001403Ch`), Paket A in Slot 11 (rotes 20×20-Rechteck = 400 px, `80014100h`), Paket B in Slot 7 (grünes 10×10-Rechteck = 100 px innerhalb A, `80014120h`), DMA2-Linked-List; Zähler `0, 0, 0, 0, 500, 2`; OT `base 14000h, slotCount 16, usedSlots [7, 11], source 'dma6'` | 500 geschrieben / 400 sichtbar | `518e2e05f2704ddd140bb2b9b01fe8544da5e5a8d6988b0c33e4bc938d942aaf` |

Zusätzlich prüft der Test bestehende Programme gegen die neuen Zähler:
`dma-block.hex` (6000 Pixel, 1 DMA-Block), `dma-linked-list.hex` (6000
Pixel, 2 DMA-Blöcke), `3d-order-ot.hex` (2 Polygone, 2 Dreiecke, 19360
Pixel, 2 DMA-Blöcke, OT `[7, 11]`, Hash `eaff208f…21f8`). Für den Würfel
`3d-cube.hex` werden die fünf Frame-Hashes der R45-Goldtabelle reproduziert:
Polygone/Dreiecke `4/6/6/6/6`, Backfaces `8/6/6/6/6`, geclippt 0, Pixel
`8160/8326/8874/8879/8318`, DMA-Blöcke 0; NCLIP gesamt 60 = 32 abgelehnt +
28 behalten + 0 degeneriert. Zwei Läufe liefern identische Hashes, Zähler
und Finalsave-States; ein geändertes Einzelpixel ändert den Hash.

### Save-State Version 4

`PsxSystem.saveState()` schreibt `{system:'PSX', version:4, blocks:{cpu,
tlb, cache, gte, spu, gpu, dma, ot, memory, debug}}`. Die vorhandenen Blöcke
`cpu`, `tlb`, `cache`, `gte` und `spu` bleiben im Format unverändert
(jeweils Block-Version 1); die fünf neuen Blöcke haben `system:'PSX'`,
eigenen Blocknamen und Version 1:

| Block | Inhalt (Version 1) |
|---|---|
| `gpu` | VRAM 1024×512×16 Bit als Base64 (`1,048,576` Byte = `1,398,104` Base64-Zeichen), `drawMode`, `textureWindow`, `drawAreaX1/Y1/X2/Y2`, `drawOffsetX/Y`, `maskSettings`, Display-Register (`displayDisabled`, `displayStartX/Y`, `displayX1/X2/Y1/Y2`, `displayMode`), `dmaDirection`, `irq`, `interlaceField`, `gp0ReadLatch`, Parserzustand `pending` (`words`, `needed`, `config`; Polyline-`Infinity` JSON-sicher als `'Infinity'`), `cpuWrite`, `vramRead`, `commandsExecuted`, `noOpCommands`, `unsupportedCommands`, `counters` (`polygonsDrawn`, `trianglesDrawn`, `clippedPrimitives`, `pixelsDrawn`) |
| `dma` | `madr`, `bcr`, `chcr` für alle 7 Kanäle, `dpcr`, `dicr`, `irqLine`, `irq3Pulses`, `busErrors`, `stubTransfers`, `lastMessage`, `stubMessages`, `waitingForGpu`, `counters:{gpuBlocks}`, `orderingTable:{base,slotCount,usedSlots,source}` |
| `ot` | OT-Metadaten (`base`, `slotCount`, `usedSlots`, `source`) und der komplette Inhalt `entries` (Wort je Slot, aus RAM gelesen); ohne OT `base:null`, `slotCount:0`, `entries:[]` |
| `memory` | 2 MiB Haupt-RAM als sparse 4-KiB-Seiten: `ramSize:2097152`, `pageSize:4096`, `pages:[[index, base64], …]` nur für nichtleere Seiten; bei `dbg-ot.hex` drei Seiten (0, 20, 31), JSON < 20 KB; Laden setzt fehlende Seiten auf 0 und rekonstruiert das RAM exakt |
| `debug` | `frameNumber`, `lastFrame` (`frame`, `frameHash`, `counters`, `orderingTable`), Counter-`baseline`, `gteNclip` (`nclipCommands`, `backfacesRejected`, `nclipZero`, `nclipKept`) |

Die komplette `dbg-ot`-Sicherung ist als JSON ca. 2,17 MB groß (VRAM- und
SPU-RAM-Base64 dominieren); `memory` bleibt durch die sparse Seiten klein.
Der Test lädt einen JSON-Roundtrip in ein absichtlich verschmutztes System
und prüft `saveState()`-Gleichheit, VRAM/RAM-Bitgleichheit, OT-Inhalt,
DMA-Register, GPU-Felder, Frame-Hash und Debug-Snapshot.

#### Migration von Version 3 (und v1/v2/rohen CPU-Snapshots)

`loadState()` akzeptiert weiter v1, v2 und v3. Fehlen in einem alten State
die R46-Blöcke, werden sie auf den Einschaltzustand gesetzt:
`gpu` → VRAM 0, Register auf GP1(00h)-Defaults (Draw-Area 0/0, Offset 0,
Masks 0, Display aus), Zähler 0, Parser leer; `dma` → DPCR `07654321h`,
MADR/BCR 0, CHCR6 nur Bit 1, DICR/IRQ/Meldungen/Zähler/OT-Tracker leer;
`memory` → 2 MiB RAM 0; `ot` → leer; `debug` → Frame 0, `lastFrame:null`,
NCLIP-Zähler 0, Baseline = aktuelle Summen. Vorhandene Blöcke `cpu`, `tlb`,
`cache`, `gte`, `spu` werden normal geladen. Der nächste `saveState()`
schreibt Version 4 mit allen zehn Blöcken; der Test prüft das inklusive
Reload und rohem CPU-Snapshot. Ein Top-Level-`version > 4` wirft lesbar
`Unsupported PSX save-state version 5 (max 4)`; zu hohe Block-Versionen
werfen z. B. `Unsupported GPU save-state version 2 (max 1)` (ebenso DMA,
OT, Memory, Debug).

#### Mid-Scene-Continuation-Test

Der Test schließt beim Würfel die Frames 1 und 2 mit `endFrame()` ab und
läuft dann 100 Instruktionen in Frame 3 hinein. Der Marker steht noch auf
2, die GPU hat einen unvollständigen GP0-Polygonbefehl im Parser
(`pending.type = 'poly'`, 1 von 4 Wörtern). Nach JSON-Roundtrip wird der
Snapshot in ein verschmutztes System geladen (RAM `AAh`, VRAM-Pixel,
Draw-Area, DMA-Register, OT-Tracker, Parserzustand). Vor dem Weiterlaufen
ist `saveState()` identisch; danach laufen beide Systeme 2568 Instruktionen
im Gleichschritt. An den Markern 3, 4 und 5 sind Frame-Datensatz, Hash,
Zähler, OT und Debug-Snapshot jeweils identisch und treffen die
R45-Golden-Hashes (`aa26d9ad…`, `490f5d6b…`, `002373d5…`); auch der finale
`saveState()` ist byte-gleich (deep-equal).

### Katalog und Tests

`tools/debug-catalog.js` hält die drei R46-Einträge (`topic:'debug'`, DE/EN
`PSX · Debug · …`, Keywords `round 46`/`r46`). Runde 47 ergänzt dort den
separaten Export `PSX_DEBUG_R47_CATALOG` mit den zwei neuen Programmen
(`round 47`/`r47`), damit der unveränderte Frontend-Import von
`PSX_DEBUG_CATALOG` bei 318/99 bleibt. `scripts/check-rom-catalog.mjs`
importiert beide und blendet `psx/programs/dbg-*.hex` im Default-Check aus
(unveränderte Frontend-Prüfung: 315 = 315, 96 PSX); `includeDebug: true`
liefert die Frontend-kompatible Sicht 318 = 318 (113 NES, 83 GB, 23 SMS/GG,
99 PSX), die Kern-CLI nutzt zusätzlich `includeRound47Debug: true` und zählt
320 = 320 (113 NES, 83 GB, 23 SMS/GG, 101 PSX). Die CLI-Erwartungen in
`gte-catalog.test.js`, `gte-gpu-catalog.test.js` und `mmu-cache-catalog.test.js`
sind auf 320/101 angepasst; der bestehende Runde-42-Programmfilter blendet
`dbg-*` zusätzlich aus. Neue Tests stehen in
`tests/psx/round46-debug-state.test.js` (11 Tests); die alten
Version-3-Erwartungen in `gte.test.js`, `mmu.test.js`, `spu.test.js` und
`round45-programs.test.js` sind auf Version 5/15 Blöcke aktualisiert.

### Offene Modelle und Grenzen

| Thema | Modellwert / offener Punkt |
|---|---|
| BIOS/HLE | Weiterhin kein BIOS und keine HLE: Boot-ROM-Ersatz nur aus freier eigener HLE-Quelle oder lizenzierter BIOS-Datei; Kernel-/A0-/B0-/C0-HLE-Tabellen und Boot-Ablauf fehlen |
| CD-Images | Nur das eigene synthetische R41-Rohimage; ISO9660, Subchannel-Q, echtes Audio/XA-ADPCM, EDC/ECC, Multisession und DMA-Kanal 3 bleiben offen |
| TLB als Projektmodell | Der 64-Eintrags-TLB ist ein Projektmodell (synthetische Größe, Dual-Flags, PageMask-Hybrid, Random-Tick, kein echtes PSX-TLB-Timing); die TLB-Modellwerte der R44-Tabelle gelten weiter |
| Save-State-Grenze | Version 4 enthält CPU, TLB, Cache, GTE, SPU, GPU/VRAM, DMA, OT-Inhalt, 2 MiB RAM und Debug-Werte; Timer, INTC, Pads, SIO und CD-ROM sind noch nicht Teil des Save-States |
| Frame-Grenzen | Kein VBlank-Timing im Kern: `beginFrame()`/`endFrame()` sind explizite Frame-Grenzen; der Hash bildet den 320×240-RGB888-Modell-Framebuffer (Display aus = schwarz) ab, keine Hardware-Timing-/Scanline-Effekte |
| Zähler/OT | Zähler sind Modellwerte laut Definitionstabelle (z. B. geclippte Quads je Dreieck, Pixel-Writes inkl. Überlappung, keine Fill/Upload/Copy-Pixel, DMA-Blöcke ohne OTC); OT-Tracker erkennt nur DMA6/DMA2, keine reinen CPU-OT-Schreibzugriffe |
| Frontend | `frontend/` blieb unverändert; der PSX-Adapter meldet die neuen Werte dort noch als „nicht verfügbar“, bis die eigene Frontend-Runde folgt |
| Weitere Kerngrenzen | GPU-IRQ1/VBlank, FIFO-/Bus-Timing, exakte CPU-Zyklen, DMA4, GTE-Pipeline/CU2-Gate, Reverb-IRQs, CD-/Extern-Audio-Mischung und die übrigen R39–R45-Modellwerte bleiben offen |

### Tests und Prüfungen

- `node --test tests/psx/*.test.js`: **290/290 PSX-Tests grün** (11 neue
  R46-Tests, 11,4 s).
- `npm test` (Root): 1544 Tests, 1544 grün, 0 Fehler (405,9 s, Alleinlauf).
- `npm run roms:check`: 318 Dateien = 318 Katalog-Einträge (113 NES, 83 GB,
  23 SMS/GG, 99 PSX), 0 fehlend, 0 überzählig; Default-`checkRomCatalog()`
  für die unveränderte Frontend-Prüfung bleibt 315 = 315 (96 PSX).
- `node scripts/statecheck.js`: 136/136 OK, 0 FAIL (113 NES + 23 SMS/GG;
  PSX-Programme haben keinen Statecheck-Eintrag).
- `npm run compat -- tests/roms`: 136/136 OK, 0 FAIL, 0 UNSUPPORTED (113 NES
  1419,2 s, langsamste `polycore-mmc3-rev-a.nes` 40811,5 ms; 23 SMS/GG 39,0 s,
  langsamste `sms/polycore-r35-vdp-reg-timing.sms` 2444,2 ms; der Lauf teilte
  sich anfangs die CPU mit Root-Test/Statecheck und war dadurch langsam).
- `npm run bench` (Alleinlauf): 113 NES-ROMs, 33.900 Frames, 365259,6 ms /
  92,8 FPS gesamt, P95 19,7 ms; 89/89 referenzierte ROMs innerhalb der
  35-%-Schwelle, 24 ohne Referenzwert (Exit 0). Ein erster Lauf direkt nach
  den anderen Prüfläufen lag bei zwei ROMs unter der VM-Last über der Schwelle
  (Exit 1); der Wiederholungslauf allein war grün.
- `npm run build`: 536 Dateien, 58949.9 KiB in `dist/`.

## Runde 45: 3D-Kette GTE -> GPU

Basis auf `main`: `a32fcf4` (Game-Boy-Runde 39, GB-Konformitätssuite).
Geändert wurden ausschliesslich `systems/psx/` (neu
`tools/psx-gte-gpu-test-bins.js`, `tools/gte-gpu-catalog.js`, README; keine
Änderung an `Gpu.js`, `Gte.js`, `Dma.js`, `System.js`, `index.js`),
`tests/psx/` (neu 17 `programs/3d-*.hex`, `round45-programs.test.js`,
`gte-gpu-catalog.test.js`; angepasst `round42-programs.test.js`,
`gte-catalog.test.js`, `mmu-cache-catalog.test.js`) und
`scripts/check-rom-catalog.mjs`. `frontend/`, `debugger/`, `systems/gb/`,
`systems/sms/` und `tests/roms/` blieben unberührt. Kein BIOS, keine
fremden Spiele, keine fremden Texturen, keine neuen Abhängigkeiten.

### Quellen

- PSX-SPX (Nocash): GPU-Polygonbefehle und Attribute
  (<https://psx-spx.consoledev.net/gpu/rendering-attributes/>,
  <https://psx-spx.consoledev.net/gpu/render-polygon-commands/>),
  GTE-Register/Projektion/Division/NCLIP
  (<https://psx-spx.consoledev.net/geometrytransformationenginegte/>),
  DMA-Kanäle 2/6 und Verkettung
  (<https://psx-spx.consoledev.net/dmachannels/>).
- psx.wiki-Gegenproben aus Runde 39: `gpu-rasterization` (Top-Left-Regel,
  Quad-Split) und `dmatime` (Linked-List-/OTC-Verhalten).
- Die GTE-Arithmetik, UNR-Division und SX2/SY2-Sättigung sind der R43-Stand
  (`Gte.js`, R43-Abschnitt); die GPU-Rasterung, Alpha-/Semi-Regeln und das
  DMA/OTC-Verhalten sind der R39-Stand (`Gpu.js`, `Dma.js`, R39-Abschnitt).
  Runde 45 fügt keinen Emulator-Sonderpfad und keine neuen Kernfelder hinzu.

### Belegt umgesetzt (normaler GP0-/DMA-Pfad)

- **Kopplung:** Die 17 selbstprüfenden MIPS-Programme laufen auf dem
  unveränderten `PsxSystem`. Sie konfigurieren die GTE per CTC2/MTC2,
  projizieren mit RTPS/RTPT, lesen SXY0–SXY3/SZ0–SZ3/MAC0–MAC3/IR0–IR3 mit
  MFC2 und schreiben die GP0-Wörter in den GPU-Port `BF801810h` oder in ein
  RAM-Paket, das DMA2-Kanal 2 als GP0-Befehle abarbeitet. Farbwörter werden
  aus MAC1–MAC3 bzw. IR1–IR3 gebaut (Byte 0/8/16), UV-/CLUT-/Tpage-Attribute
  aus eigenen Konstanten.
- **Polygonbefehle:** flache Dreiecke/Quads (20h/28h), Gouraud
  (30h/38h), texturiert opak/halbtransparent (24h/2Ch/2Eh) und texturiert
  mit Gouraud (34h/36h/3Ch/3Eh) werden mit GTE-SXY als Eckpunkten gezeichnet.
  Die Textur ist ein eigenes 8×8-4-Bit-Muster mit eigener 16-Farben-CLUT
  (CLUT bei (16,8), Attribut `0201h`, Tpage 0) und wird per GP0-A0h geladen.
- **NCLIP-Backface:** Das Programm berechnet NCLIP (MAC0 = −12000,
  `FFFFD120h`) und verzweigt bei negativem MAC0 vor den GP0-Schreibzugriffen;
  der Framebuffer bleibt reines Hintergrundbild, und die GPU hat keinen
  Dreiecksbefehl gesehen (Befehlszähler bleibt bei den 4 Setup-/Füllbefehlen).
- **Clipping und Sättigung:** SX2/SY2 sättigen auf 11 Bit (positiv
  `03FF03FFh`, negativ `FC00FC00h`, FLAG `80006000h`); ein Dreieck mit
  SXY2 jenseits des Bildschirms wird von der GPU am Draw-Bereich beschnitten
  (Pixel innen blau, oberhalb der Kante Hintergrund).
- **Degenerierte Dreiecke:** kollineares Dreieck und Dreieck mit doppelten
  Ecken erreichen GP0 (Befehlszähler 6 = 4 Setup/Füll + 2 Dreiecke), NCLIP
  liefert 0, der Rasterizer zeichnet keine Pixel.
- **Division H/SZ3:** fünf Fälle werden geprüft: `H=SZ3` und `H<SZ3`
  (jeweils ohne Overflow-Flag), `H>=2*SZ3` (Quotient `1FFFFh` → SXY
  `009F00EFh`, FLAG `80020000h`), `SZ3=0` (gleicher Quotient, FLAG
  `80020000h`) und negatives `SZ3` (zusätzlich SZ3-Sättigung, FLAG
  `80060000h`). Danach zeichnet ein normales Dreieck.
- **Ordering Table + DMA2:** Ein Programm baut per OTC/DMA6 eine
  Rückwärtsliste mit 16 Slots ab `8001403Ch` (Slot 15→14→…→0), hängt zwei
  Dreieckspakete ein (A: SZ3 128 → Slot 11, Paket `80014100h`; B: SZ3 256 →
  Slot 7, Paket `80014120h`) und startet DMA2-Linked-List. Die Liste läuft
  von Slot 15 abwärts, zeichnet A zuerst und B später; im Überlappungsbereich
  gewinnt B (grün). DMA-Readback: CHCR `401h`, MADR `FFFFFFh`.
- **Rotierender Würfel:** 8 Vertices, 12 Dreiecke konsistenter Windung,
  5 Frames mit 0°/18°/36°/54°/72° um Y und 20° X-Tilt; pro Frame RTPS/RTPT,
  NCLIP-Filter (behaltene Dreiecke 4/6/6/6/6 = 28 von 60 Kandidaten),
  GP0-Zeichnung und ein eigener SHA-256-Frame-Hash. Die Frame-Marker
  `1..5` stehen auf `8001F100h`, die behaltenen Zähler für Frame-Index 0..4
  auf `8001F040h+4·Index`.
- **Save-State:** Keine neuen Felder nötig; `PsxSystem.saveState()` bleibt
  Version 3 mit `blocks.{cpu,tlb,cache,gte,spu}`. Der Test prüft
  Round-Trip-Gleichheit und dass ein alter v1-State ohne TLB/Cache-Blöcke
  weiter lädt; GTE-Block bleibt Version 1. GPU/DMA-Zustand (VRAM, Register,
  OT) war bereits in R39–R44 nicht Teil des Save-States und wurde nicht
  erweitert.
- **Katalog:** `tools/gte-gpu-catalog.js` hält 17 Einträge (`topic:'3d'`, DE
  `PSX · 3D-Kette ·`, EN `PSX · 3D pipeline ·`, Keywords mit `round 45`/`r45`).
  `scripts/check-rom-catalog.mjs` nimmt sie nur mit `includeGteGpu:true`
  (CLI) auf; `checkRomCatalog()` default bleibt für die unveränderte
  Frontend-Prüfung bei 298 = 298 (79 PSX), die CLI zählt 315 = 315 (96 PSX).

### Modellwerte und offene Grenzen

| Thema | Modellwert | Quelle / Begründung |
|---|---|---|
| Testkamera der Fixtures | Identitätsrotation, `H=128`, `TRZ=128`, `OFX=160<<16`, `OFY=120<<16`, `DQA=0`, `DQB=2000h`, `sf=1`; SXY = `(160+vx, 120+vy)`, SZ=128, MAC0=`2000h`, IR0=2 | Runden-Fixture, keine Hardware-Messung; GTE-Formeln aus PSX-SPX/R43, nur für exakte, leicht prüfbare Bildkoordinaten gewählt |
| Divisionsbedingung „H <= SZ3“ | Der Rundenauftrag nennt „H <= SZ3 (Division durch 0/negativ)“; tatsächlich setzt die R43/PSX-SPX-Regel Overflow (`FLAG.17`, Quotient `1FFFFh`) nur bei `SZ3 <= 0` oder `H >= 2*SZ3`. `H = SZ3` und `H < SZ3` (mit `H < 2*SZ3`) liefern keinen Overflow; negatives SZ3 setzt zusätzlich `FLAG.18`. Alle fünf Fälle sind getestet. | PSX-SPX GTE-Division, R43-Implementierung; Abweichung zur Auftragsformulierung hier dokumentiert |
| SZ3-Reihenfolge in der Anzeigeliste | `Slot = 15 - min(15, SZ3 >> 5)`; OTC/DMA6 baut die Rückwärtsliste, DMA2 läuft von Slot 15 nach 0, damit wird das grössere SZ3 (kleinerer Slot) später gezeichnet und gewinnt die Überlappung (A SZ3=128→Slot 11, B SZ3=256→Slot 7) | Rundenauftrag R45 („grösseres SZ3 wird später gezeichnet“), PSX-SPX Ordering Table/DMA; echte Spiele bilden oft grosses Z nach oben ab (zuerst zeichnen) -> bewusste Rundenkonvention, kein Spielverhalten |
| Textur-/CLUT-Fixture | Eigenes 8×8-4-Bit-Muster, 16 CLUT-Einträge bei (16,8), CLUT-Attribut `0201h`, Tpage 0; Eintrag 0 transparent, Einträge 1–15 mit STP; falsche Tpage 5 bleibt leer und liefert transparente Pixel | PSX-SPX Textur-/CLUT-Format; eigene Bytes, keine fremden Texturen |
| Rasterung/Clipping/Semi | Genutzt wird der R39-GPU-Pfad: 320×240-RGB888-Ausgabe, Top-Left-Regel, Quad-Split, lineare (abgeschnittene) Gouraud-/UV-Interpolation, Semi-Modus `B+F/4`; Farben werden auf 15 Bit quantisiert | R39-Modell (siehe R39-Abschnitt), keine neue Hardware-Behauptung in R45; Abweichungen von echter DDA/Dither dort dokumentiert |
| Framebuffer-Hash | SHA-256 über den 320×240-RGB888-Framebuffer (230400 Byte) nach Halt; Cube-Hash je Frame beim Schreiben des Markers `1..5` | Rundenmodell R39/R42/R44; reproduzierbar mit `getFramebuffer()` |
| Timing | CPU, GTE, GPU und DMA laufen synchron in einem Step; keine Pipeline-Stalls, keine Busy-/Ready-Zeiten, keine DMA-Zyklen | R38–R44-Modell, in R45 unverändert |
| Save-State | System-Version 3 unverändert; GPU/DMA/VRAM/OT nicht im State (bestehende Grenze), alte States laden weiter | Rundenauftrag R45 (nur neue Felder versionieren); keine neuen Felder -> keine Versionserhöhung |

### Testprogramme und Golden-Hashes

Die 17 R45-Programme liegen in `tests/psx/programs/3d-*.hex` und werden von
`node systems/psx/tools/psx-gte-gpu-test-bins.js` erzeugt. Jedes schreibt
Pass-Maske nach `8001F000h`, Marker `600Dh` nach `8001F004h`, Logs ab
`8001F010h` und endet in einer Halt-Schleife. `round45-programs.test.js`
prüft Generatorgleichheit, selbstprüfende Pass-Bits, unabhängige
Log-Snapshots, Framebuffer-Hashes, Pixel-Negativchecks, OT-/DMA-Pakete,
Cube-Frame-Hashes und Save-State-Kompatibilität.

| Programm | Prüfungen / Pass-Maske | Schwerpunkt / Negativcheck | SHA-256 Framebuffer 320×240 RGB888 |
|---|---:|---|---|
| `3d-flat.hex` | 6 / `3Fh` | flaches Dreieck GP0 20h aus RTPT, MFC2-SXY/MAC/IR, Pixel rot | `083350dbb9f71d25f95ab93434e7f3debfc57e9e2857f5d12c2677aac0b74484` |
| `3d-flat-quad.hex` | 6 / `3Fh` | flaches Quad GP0 28h, SXY3/SZ0–3, Pixel grün | `4547c6b5e0c667e5aee4dd9456177735f1fe6e6cea46cb8d095b5a96f2bf2e1c` |
| `3d-gouraud.hex` | 7 / `7Fh` | Gouraud GP0 30h, Farben aus MAC1–3, Interpolation | `01a77b541b52ee15763aeddb630f5c6e578fea0c635f204e4e6deeba2794a0a7` |
| `3d-gouraud-quad.hex` | 9 / `1FFh` | Gouraud-Quad GP0 38h, vier MAC-Farben | `41ad239a983f137e5b8875a2c806cd009647321b98ef65edf86b59cfd76b78c1` |
| `3d-textured.hex` | 7 / `7Fh` | Textur-Upload, CLUT, texturiertes Dreieck GP0 24h | `28135c4c793e7ed948cb8c53aa739f3d83903d1db9a8563ea858275f3fca21ae` |
| `3d-textured-quad.hex` | 9 / `1FFh` | texturiertes Quad opak 2Ch und halbtransparent 2Eh | `eda7062316f06435cd242dd05e863d7b2fd0a6be5fcab48e5646bb2b3b79323f` |
| `3d-textured-gouraud.hex` | 7 / `7Fh` | texturiertes Gouraud-Dreieck 34h und halbtransparent 36h | `97e0648f1dbb3f5a045f25f0af1324e6e803ce0f9c6a8a2ae4491f3a8ae1c7fb` |
| `3d-textured-gouraud-quad.hex` | 9 / `1FFh` | texturiertes Gouraud-Quad 3Ch und halbtransparent 3Eh | `d6dcf039dff3e50f8599b334d06263a0e927c666afb4f057009d3134075fbbe9` |
| `3d-mac-ir.hex` | 13 / `1FFFh` | MAC0–3/IR0–3, TRZ-Skalierung, GP0-Paket in RAM, DMA2 Block-Modus (CHCR `201h`, MADR `14010h`) | `fbcf34f4ad9f6cb7933d2afaeafb62c026c9dd73cbd3dd7aef69798a90825b53` |
| `3d-clip.hex` | 8 / `FFh` | SX2/SY2-Sättigung 11 Bit, FLAG `80006000h`, Bildschirm-Clipping | `78d7406787c0916a1d964b230f17923e347766ed3893977e50f8ec5b6a4f4497` |
| `3d-offscreen.hex` | 4 / `Fh` | **Negativcheck Offscreen:** SXY 340/440/390, GPU erhält GP0 und clippt alles, Hintergrund-Hash | `414001c65ead740502caa558cc7fff700b5d68f0423e0a8db41e5cb27207ebc9` |
| `3d-backface.hex` | 6 / `3Fh` | **Negativcheck Backface:** NCLIP `FFFFD120h`, kein GP0-Dreieck (Befehlszähler 4), Hintergrund-Hash | `414001c65ead740502caa558cc7fff700b5d68f0423e0a8db41e5cb27207ebc9` |
| `3d-degenerate.hex` | 9 / `1FFh` | **Negativcheck degeneriert:** kollinear + doppelte Ecken, NCLIP 0, 2 GP0-Befehle, keine Pixel | `414001c65ead740502caa558cc7fff700b5d68f0423e0a8db41e5cb27207ebc9` |
| `3d-divide.hex` | 19 / `7FFFFh` | **Divisions-Grenzfälle:** H=SZ3, H<SZ3, H>=2*SZ3, SZ3=0, negatives SZ3, danach normales Dreieck | `c9af60037c8d58473faf5297de20b82696fcafa20b6a89d49091180eb9207c3d` |
| `3d-wrong-tpage.hex` | 6 / `3Fh` | **Negativcheck falsche Texturseite:** Tpage 0 texturiert, Tpage 5 leer/transparent | `e20f0ed5f04c7330df4821ba792708f0cfd133395a607ece3a39dbf35b8954b9` |
| `3d-order-ot.hex` | 12 / `FFFh` | Ordering Table + OTC/DMA6 + DMA2-Liste; SZ3 128/256 → Slot 11/7; Überlappung grün | `eaff208fc11bd379d28469706dc7b14047934c20cfbf13cda294bb657c1d21f8` |
| `3d-cube.hex` | 7 / `7Fh` | rotierender Würfel, 5 Frames, NCLIP-Behalten 4/6/6/6/6, Frame-Hashes; End-Hash | `002373d54a67a8904457296f8a605be6c879e89b0c0b649d655940bdbd7c4c71` |

Cube-Frame-Hashes (Marker 1..5, jeweils nach dem Frame):

| Frame | Winkel | Behaltene Dreiecke | Pixel ≠ Hintergrund | SHA-256 Frame-Framebuffer |
|---:|---:|---:|---:|---|
| 1 | 0° | 4 | 8160 | `78bb02953cfea6666bdee5f70f0ecf9cd0ec05500b9f2f68fadfbacdc3215eae` |
| 2 | 18° | 6 | 8326 | `02f94ef80052f4b4bdd677d1b161f7a41db1a26a5ad676cbca9ed5138d65e242` |
| 3 | 36° | 6 | 8874 | `aa26d9ad0fe07e129b65ee6bc095bd22f50b164c1ebe08682404260255a4382a` |
| 4 | 54° | 6 | 8879 | `490f5d6b3d10e4986ab64149b974dfce1d77f3285093952b535078677f29107e` |
| 5 | 72° | 6 | 8318 | `002373d54a67a8904457296f8a605be6c879e89b0c0b649d655940bdbd7c4c71` |

Alle 9 Zeichen-Programme (8 Einzelpolygone + Cube-Finalframe) haben
verschiedene Framebuffer-Hashes; die drei Negativprogramme teilen sich den
reinen Hintergrund-Hash `414001c6…c9`. Die Frame-Hashes des Würfels sind
alle fünf verschieden.

### Tests und Prüfungen

Neu: 25 Tests in `tests/psx/round45-programs.test.js` (Generatorgleichheit,
17 Programme mit Log-Snapshots, Golden-Framebuffers, Pixel-/Negativchecks,
OT-/DMA-Pakete, Cube-Frames, Save-State) und 2 Tests in
`tests/psx/gte-gpu-catalog.test.js`; angepasst wurden
`round42-programs.test.js` (Filter um `3d-`), `gte-catalog.test.js` und
`mmu-cache-catalog.test.js` (Default 298/79, CLI 315/96). Insgesamt
**279/279 PSX-Tests grün**.

| Prüfung | Ergebnis |
|---|---|
| PSX-Tests (`node --test tests/psx/*.test.js`) | 279/279 grün (3,6 s) |
| `node systems/psx/tools/psx-gte-gpu-test-bins.js` | 17 `3d-*.hex`-Programme erzeugt; `round45-programs.test.js` bestätigt alle 17 als byte-genau aktuell |
| `npm run roms:check` | 315 Dateien = 315 Katalog-Einträge (113 NES, 83 GB, 23 SMS/GG, 96 PSX), 0 fehlend, 0 überzählig; Default-`checkRomCatalog()` ohne `includeGteGpu` bleibt für die unveränderte Frontend-Prüfung 298 = 298 (79 PSX) |
| `npm run build` | 529 Dateien, 58810.7 KiB in `dist/` |
| `node scripts/statecheck.js` | 136/136 OK, 0 FAIL (113 NES + 23 SMS/GG; PSX-Programme haben keinen Statecheck-Eintrag) |
| Root `npm test` | 1529 Tests, 1529 grün, 0 Fehler (505,8 s, Alleinlauf) |
| `npm run compat -- tests/roms` | 136/136 OK, 0 FAIL, 0 UNSUPPORTED (113 NES 870,0 s, langsamste `polycore-mmc3-rev-c.nes` 15775,4 ms; 23 SMS/GG 49,2 s, langsamste `sms/polycore-sms-sound.sms` 3461,2 ms) |
| `npm run bench` | Zwei Läufe auf geteilter VM: Lauf 1 Exit 1 (113 ROMs / 33.900 Frames, 485815,5 ms, 69,8 FPS, P95 29,7 ms, 87/89 Referenzen innerhalb 35 %, 2 langsamer: `polycore-fme7-512k.nes` 62,2 < 71,7 FPS, `polycore-mapper115.nes` 66,8 < 69,7 FPS). Lauf 2 Exit 0 (Alleinlauf): 113 ROMs / 33.900 Frames, 458916,5 ms, 73,9 FPS, P95 27,0 ms, 89/89 innerhalb 35 %, 0 langsamer, 24 ohne Referenz; NES-Code in R45 unverändert |

## Runde 44: MMU/TLB und Cache

Basis auf `main`: `502e96c` (Game-Boy-Runde 38, GB-APU). Geändert wurden
`systems/psx/` (neu `Tlb.js`, `Cache.js`, `tools/psx-mmu-cache-test-bins.js`,
`tools/mmu-cache-catalog.js`; erweitert `Memory.js`, `R3000A.js`, `System.js`,
`index.js`, `tools/asm-mips.js`, `tools/psx-test-bins.js`, `README.md`),
`tests/psx/` (neu `mmu.test.js`, `cache.test.js`,
`round44-programs.test.js`, `mmu-cache-catalog.test.js` und 24
`programs/*.hex`; angepasst `memory.test.js`, `gte.test.js`, `spu.test.js`,
`round42-programs.test.js`, `gte-catalog.test.js`) und
`scripts/check-rom-catalog.mjs`. `systems/gb/`, `systems/sms/`, `frontend/`
und `debugger/` blieben unangetastet.

### Quellen

- **Nocash PSX-SPX** (https://psx-spx.consoledev.net/): „Memory Map“ (2 MiB
  RAM mit Spiegelung über 8 MiB, 1 KiB Scratchpad `1F800000h–1F8003FFh`,
  Expansion 1 `1F000000h–1F7FFFFFh` mit 512 KiB Default und max. 8 MiB,
  Expansion 2 `1F802000h–1F803FFFh`, Expansion 3 `1FA00000h–1FBFFFFFh`,
  BIOS `1FC00000h–1FC7FFFFh`, I/O `1F801000h–1F801FFFh`), „Caches“ und
  „Cache Control“ (4 KiB I-Cache, 256 Zeilen × 16 Byte, 4 Valid-Bits je
  Tag, Cache-Control `FFFE0130h`, IsC, TAG/IS1-Zugriffe, KSEG1-Bypass,
  Scratchpad nur bei BCC.RAM/DS).
- **IDT R30xx Family Reference Manual**: CP0-Register und -Befehle des
  R3000 (Index/Random/EntryHi/EntryLo0/EntryLo1/Context/PageMask/BadVAddr/
  EPC, TLBR/TLBWI/TLBWR/TLBP), EntryLo-Bits D/V/G, Random 63..8, wired
  Einträge, PageMask-Grössen; MIPS-I kennt keinen `CACHE`-Befehl.
- **psx.wiki / PSX-Hardwareübersichten**: die PS1-R3000A-Variante hat keinen
  TLB/MMU und keinen Allzweck-D-Cache; das 1-KiB-Scratchpad dient als
  D-RAM/Cache-Ersatz. Der Rundenauftrag R44 hat Vorrang und verlangt ein
  64-Eintrags-TLB-Modell sowie einen D-Cache; die Abweichung steht unten.

### Belegt umgesetzt

- **TLB (`Tlb.js`):** 64 Einträge `{entryHi, entryLo0, entryLo1, pageMask}`.
  Index und Random nutzen Bits `[13:8]` (`value = index << 8`); Random zählt
  von 63 bis 8 rückwärts (ein Tick pro CPU-Step), TLBWR schreibt in den
  aktuellen Random-Slot und lässt die wired Einträge 0–7 unangetastet.
  Schreibmasken: Index `0x00003F00`, EntryHi `0xFFFFF0FF`, EntryLo0/1
  `0xFFFFFF07`, PageMask `0x01FFE000`, Context-PTEBase `0xFFE00000`
  (`Context = PTEBase | BadVPN`). BadVAddr/Random/PRId sind schreibgeschützt.
  TLBP liefert `index << 8` bei Treffer oder `0x80000000` bei Miss; TLBR/
  TLBWI/TLBWR/TLBP laufen über echte COP0-Befehle; `SwC` wird akzeptiert und
  hat keine modellierte Wirkung.
- **Adressübersetzung:** KUSEG (`00000000h–7FFFFFFFh`) und KSEG2
  (`C0000000h–FFFFFFFFh`) über den TLB; KSEG0/KSEG1 direkt über den
  29-Bit-Physikraum; das CPU-interne Cache-Control-Fenster
  `FFFE0000h–FFFE01FFh` wird vorher abgefangen. Ein TLB-Eintrag kann ein
  Seitenpaar (4 KiB, EntryLo0/EntryLo1), eine Einzelseite (EntryHi-Bit 12 =
  1, nur EntryLo0) oder über PageMask ein Paar aus 2 × Seitengrösse
  (4 KiB–16 MiB) abbilden; der erste Treffer in Indexreihenfolge gewinnt.
  Global (G in EntryLo0 oder EntryLo1) ignoriert ASID; N markiert einen
  nicht cachebaren Zugriff; die physische Adresse ist `PFN | offset` mit
  seitengrössenabhängiger Maske. Ausnahme Rückwärtskompatibilität: ein per
  Legacy-`loadWords` an KUSEG vorab geladenes Programm läuft wie bisher ohne
  TLB-Zwang (siehe Speicherkarte/Legacy-API).
- **TLB-Exceptions:** Sie laufen durch die bestehende `takeException`-Leitung
  (Status-Mode-Bits, Vektor `80000080h` bei BEV=0 bzw. `BFC00180h` bei
  BEV=1, Handler-Rückkehr per RFE). Kein Treffer = Refill, V=0 = Invalid,
  Store mit D=0 = Modified. Cause-Codes: TLBL = 2 (Laden/Fetch, Cause-Bits
  `[6:2]` = 8), TLBS = 3 (Speichern, 12), MOD = 1 (4). BadVAddr und EPC
  werden gesetzt; Context bekommt `BadVPN = (badvaddr >>> 10) & 0x001FFFFC`
  bei Erhalt von PTEBase. Im Branch-Delay-Slot zeigt EPC auf den Branch,
  Cause.BD/BT werden gesetzt. Fetch-Fehler und fehlende Seitenseiten
  (ungerade Hälfte) sind enthalten.
- **Cache (`Cache.js`):** 4 KiB I-Cache (256 Zeilen × 16 Byte = 1024 Wörter);
  Tag = physische Adresse `[31:12]` plus 4 Valid-Bits je Wort; Treffer nur
  bei passendem Tag und gültigem Wort. Eine Füllung startet beim angefragten
  Wort bis zum Zeilenende; bei `IBLKSZ=0` und Wort 0 werden nur die Wörter
  0–1 gefüllt (PSX-SPX). `status.IsC` (Bit 16) leitet Lade-/Speicherzugriffe
  auf die Cache-Region `0000h–0FFFh` um (kein TLB, kein RAM, keine
  Peripherie); KSEG1 und TLB-Einträge mit N umgehen den I-Cache.
- **Cache-Control (BCC, `FFFE0130h`):** Resetwert `0001E988h` (Modellwert),
  Schreibmaske `FFFFFBBFh` (Bits 6 und 10 sind unbenutzt und lesen 0),
  Byte-/Halbwortzugriffe auf BCC mischen in die richtige Byterane;
  übrige Adressen im Fenster lesen 0 / ignorieren Schreiben.
- **Isolationsmodi:** `BCC.TAG + BCC.IS1`: Tag-RAM unter `0000h–0FFFh`;
  Store schreibt `(data & 0Fh) | (address & FFFFF000h)`, Load liefert
  Valid-Bits `[3:0]` plus Bit 4 = Tag-Adresse passt (`match`). `BCC.IS1`
  ohne TAG: Codewort-Schreib-/Lesezugriff auf den I-Cache-Datenwörtern.
  Sonst (IsC, kein TAG/IS1): D-Cache isoliert; Loads ignorieren Tags und
  setzen Status.CM (Bit 19) bei Tag-Miss, ein Vollwort-Store setzt Tag und
  Valid, ein Teilwort-Store invalidiert die Zeile. Getrennte I- und
  D-Tags erlauben Tag-Flush per Index ohne die Daten des anderen Caches zu
  verlieren.
- **D-Cache-Normalmodus:** BCC.RAM=0 und BCC.DS=1 (generischer
  R3000A-D-Cache, von der PSX nicht genutzt): 256 Wort-Tags, Write-Through,
  Read-Allocate, Teilwort-Merge bei Treffer. Als Datenspeicher dient das
  1-KiB-Scratchpad (`bus.scratchpad`), das auch im Scratchpad-Modus über
  KSEG0/TLB erreichbar ist; BCC.RAM/DS schalten das Scratchpad frei oder ab.
- **Cache-Füllung ohne Peripherie-Seiteneffekt:** Füllungen und
  Instruction-Peeks nutzen `PsxBus.peekPhysical32`; ein Gerät in der
  gemappten Region wird dabei **nicht** aufgerufen (Rückgabe 0, Zähler
  `peekDeviceSkips`). Der Negativtest mappt ein Testgerät auf `1F802000h`
  und führt aus KSEG0 bzw. über einen TLB-Eintrag aus: `device.reads` bleibt
  0, `peekDeviceSkips` und `iFills` steigen, ein NOP wird ausgeführt.
- **Welche Cache-Befehle der R3000A hat:** Keine. Der MIPS-I/R3000A-Kern
  kennt keinen `CACHE`-Befehl (den gibt es erst ab MIPS III/R4000); Software
  flusht den I-Cache per `IsC` mit BCC.TAG/IS1 (Tags und Codewörter) und
  nutzt `SwC` als Befehl ohne modellierte Wirkung. `PsxCache.invalidateInstructionCache()`
  ist nur ein Debug-/Testhelfer, kein CPU-Befehl.
- **Physikalische Regionen (`Memory.js`):**

| Region | Fenster / Grösse | Verhalten | Quelle / Modellwert |
|---|---|---|---|
| Main-RAM | 2 MiB (`00000000h–001FFFFFh`), gespiegelt über die ersten 8 MiB | Schreiben/Lesen little-endian; 2-MiB-Spiegelung nur bei `ramSize === 2 MiB`; ab `00800000h` unmapped (Read 0, Write ignoriert/gezählt) | PSX-SPX Memory Map; Spiegelung nur im ersten 8-MiB-Fenster als Modell |
| Scratchpad | 1 KiB (`1F800000h–1F8003FFh`) | nur bei BCC.RAM und BCC.DS aktiv; KSEG1-Alias (`BF800000h`) und deaktiviert unmapped; ausserhalb Read 0 / Write ignoriert | PSX-SPX Caches; BCC-Schaltung als Modell |
| Expansion 1 (DEV0) | 8-MiB-Fenster (`1F000000h–1F7FFFFFh`), Default 512 KiB | optionales Backing (im Modell auf 8 MiB normalisiert, beschreibbar); ohne Backing Read 0 / Write ignoriert; ausserhalb unmapped | PSX-SPX Memory Map; Backing-Grösse/Writes Modellwert |
| Expansion 2 (DEV8) | 8 KiB (`1F802000h–1F803FFFh`) | Gerät per `mapRegion` oder leer (Read 0 / Write ignoriert/gezählt) | PSX-SPX Memory Map |
| Expansion 3 (DEV1) | 2 MiB (`1FA00000h–1FBFFFFFh`) | Gerät per `mapRegion` oder leer (Read 0 / Write ignoriert/gezählt) | PSX-SPX Memory Map |
| I/O / HW-Register | 4 KiB (`1F801000h–1F801FFFh`) | gemappte Geräte antworten; Lücken und ungemappte Register lesen 0 / ignorieren Writes (als unmapped gezählt) | PSX-SPX Memory Map |
| BIOS ROM | 512 KiB (`1FC00000h–1FC7FFFFh`) | optionales Backing (`loadBios`/`options.bios`); immer schreibgeschützt (Writes ignoriert und `biosWrites` gezählt); ohne Backing Read 0; ab `1FC80000h` unmapped | PSX-SPX Memory Map; Backing/Writes Modellwert |

- **Save-State:** `PsxTlb.saveState()` liefert `{system:'PSX', block:'tlb',
  version:1, state:{random, entries[64]}}`, `PsxCache.saveState()`
  `{system:'PSX', block:'cache', version:1, state:{control, icacheData,
  icacheTags, dcacheData, dcacheTags, dcacheValid}}` (Binärdaten als
  Base64). `PsxSystem.saveState()` schreibt Version 3 mit
  `blocks.{cpu,tlb,cache,gte,spu}`; der CPU-Snapshot enthält zusätzlich
  `tlb`/`cache`. Alte PSX-States (v1/v2 oder rohe CPU-Snapshots) ohne diese
  Felder laden weiter und setzen fehlende TLB-/Cache-Teile auf den
  Einschaltzustand zurück. Fremde/ungültige Blocknamen oder neuere Versionen
  werden abgelehnt; TLB/Cache-Blöcke sind einzeln versioniert.

### Modellwerte und offene Grenzen

| Thema | Modellwert | Quelle / Begründung |
|---|---|---|
| 64 TLB-Einträge, KUSEG nur über TLB | Die echte PS1 hat keinen TLB; KUSEG wäre direkt abgebildet. PolyCore verlangt für KUSEG/KSEG2 einen TLB-Treffer (sonst Refill). Die Legacy-Bus-API behält die direkte 29-Bit-Abbildung; per Legacy-`loadWords` an KUSEG vorab geladene Programme schalten das System ebenfalls auf die direkte KUSEG-Abbildung (R32-Frontend-Kompatibilität). | **Rundenauftrag R44** (Vorrang vor PSX-SPX/psx.wiki „PSX hat keinen TLB“); bewusste Abweichung, Legacy-Preload als Kompatibilitätsmodell |
| TLB-Registerbreiten/Masken | Index/Random Bits `[13:8]`; Random zählt 63..8 einmal pro CPU-Step (Reset 63, wired 0–7); EntryHi `0xFFFFF0FF`, EntryLo `0xFFFFFF07`, PageMask `0x01FFE000`, Context-PTEBase `0xFFE00000`, BadVPN `0x001FFFFC` | IDT R30xx (Register/TLB-Mechanik) + Rundenmodell; Tick-Timing und Bits `[13:8]` sind Modellwerte |
| EntryLo-Flags | Dual: N=0x800, D=0x400, V=0x200, G=0x100 **oder** D=0x004, V=0x002, G=0x001; global wenn G in EntryLo0 oder EntryLo1; Prüfreihenfolge Refill → Invalid → Modified | IDT R30xx (D/V/G) + R4000-Aliase als Modellwert; Dual-Konvention bewusst für Testprogramme |
| Seitenlayout | PageMask 0: EntryHi-Bit 12=1 Einzelseite (Lo0), sonst Paar; PageMask ≠ 0: Paar aus 2 × grösster gesetzter Maske (4 KiB–16 MiB); erster Treffer 0..63 gewinnt, Duplikate erlaubt; TLBP ignoriert V und findet auch ungültige Einträge | Rundenauftrag/Hybrid aus R3000-Paar und R4000-PageMask; keine Hardware-PS1-Eigenschaft (Modellwerte) |
| TLB-Exceptions | TLBL=2, TLBS=3, MOD=1; Cause-Bits `[6:2]` = 8/12/4; EPC/BadVAddr/Context wie oben; Delay-Slot BD/BT mit EPC=Branch | IDT R30xx/PSX-SPX Exception-Mechanik; Refill/Invalid teilen sich TLBL/TLBS (Unterscheidung nur im `Tlb.translate`-Ergebnis) als Modellwert |
| BCC-Resetwert/Maske | Reset `0001E988h`; Bits 6 und 10 lesen 0 (Maske `FFFFFBBFh`) | Resetwert ist der vom PSX-BIOS geschriebene Initialisierungswert (PSX-SPX nennt keinen garantierten Hardware-Resetwert) -> Modellwert; Maske aus PSX-SPX |
| I-Cache-Füllung | 4 KiB, 256×16 Byte, Tag `[31:12]` + 4 Valid-Bits; Füllung ab angefragtem Wort bis Zeilenende; bei `IBLKSZ=0` und Wort 0 nur Wörter 0–1 | PSX-SPX Caches/Tag-Format; Füllgranularität ab Wort (statt ganzer Zeile) als Modellwert |
| D-Cache-Modell | 256 Wort-Tags über `scratchpad` (1 KiB) als Datenspeicher; Modus nur bei BCC.RAM=0 und DS=1, Write-Through/Read-Allocate; isolierter D-Cache: Vollwort setzt Tag+Valid, Teilwort invalidiert, Load ignoriert Tags + CM bei Miss | PSX hat keinen Allzweck-D-Cache (nur Scratchpad); R3000A-generischer D-Cache und gemeinsamer Datenspeicher sind Modellwerte, ebenso CM-Verhalten/Invalidierung |
| Cache-Befehle | Kein `CACHE`-Befehl auf dem R3000A/MIPS-I; `SwC` akzeptiert ohne Wirkung; Flush per IsC + BCC.TAG/IS1 (Tags/Codewörter) und Debug-Helfer `invalidateInstructionCache()` | MIPS-I/IDT R30xx; PSX-SPX Cache-Control; fehlende `SwC`-Wirkung ist Modellwert |
| Füllung ohne Peripherie-Seiteneffekt | `peekPhysical32` ruft Geräte nicht auf und liefert 0; `peekDeviceSkips` zählt das; Daten-/I-Cache-Füllung nutzt nur Peek | Rundenauftrag R44; Geräte-Peek-Verhalten ist Modellwert |
| Physikalische Backings | RAM 2 MiB, Scratchpad 1 KiB, Expansion 1 optional 8 MiB, Expansion 2/3 leer, I/O-Geräte per `mapRegion`, BIOS optional 512 KiB; BIOS-Writes ignoriert/gezählt; Expansion-1-Defaultgrösse 512 KiB im Regionseintrag, Fenster 8 MiB | PSX-SPX Memory Map; optionale Backings, Schreibverhalten und Normalisierung auf 8 MiB sind Modellwerte |
| Save-State | System-Version 3, Blöcke cpu/tlb/cache/gte/spu; TLB-/Cache-Block Version 1; alte States laden und resetten fehlende TLB-/Cache-Teile; RAM selbst nicht im State (Scratchpad über `cache.dcacheData`) | Rundenauftrag R44 (nur neue Felder versionieren); RAM-Ausschluss und Scratchpad-Abbildung sind Modellwerte |

### Testprogramme

Die 24 R44-Programme liegen in `tests/psx/programs/` und werden von
`node systems/psx/tools/psx-mmu-cache-test-bins.js` erzeugt. Jedes Programm
schreibt eine Pass-Maske nach `8001F000h` und Marker `600Dh` nach
`8001F004h`, loggt Werte ab `8001F010h` und nutzt bei Exceptions den
Handler `80000080h` (Handler-Log `8001E000h`, Zähler `8001E030h`,
Resume-Slot `8001E044h`). `round44-programs.test.js` prüft alle 24 Hex-Dateien
byte-genau gegen den Generator, führt sie mit Fixtures (BIOS-Wörter
`11223344h`/`99AABBCCh`, Expansion-Wörter `A1B2C3D4h`/`10203040h`, HW-Testgerät
`1F801000h–1F80101Fh`) aus und vergleicht jeden Log gegen unabhängige
Snapshot-Tabellen.

| Programm | Prüfungen | Schwerpunkt / Negativcheck |
|---|---:|---|
| `tlb-registers.hex` | 24 | Register-/Schreibmasken, TLBR/TLBWI-Rundlauf, Index/Context/BadVAddr, Random, SwC |
| `tlb-probe.hex` | 9 | TLBP Treffer/Miss (Bit 31), ASID/global, Eintrag 63, Duplikat erster Treffer, Übersetzung |
| `tlb-random.hex` | 8 | Random-Zählung 63..8, TLBWR-Slot, wired 0–7 unverändert |
| `tlb-map-ram.hex` | 10 | KUSEG auf RAM: Wort/Halbwort, gerade/ungerade Seite, physikalischer Alias, N uncached |
| `tlb-map-pair.hex` | 8 | Seitenpaar EntryLo0/1, Einzelseite (EntryHi Bit 12), ASID-Fehlschlag |
| `tlb-page-mask.hex` | 13 | PageMask 16 KiB/64 KiB, gerade/ungerade Hälften, TLBP in Grossseiten |
| `tlb-context.hex` | 15 | BadVAddr/Context bei Refill, PTEBase erhalten und umstellen |
| `tlb-exception-refill.hex` | 17 | **Negativcheck Refill:** TLBL/TLBS, EPC/BadVAddr, kein Store-Seiteneffekt, Fetch-Fault |
| `tlb-exception-invalid.hex` | 15 | **Negativcheck Invalid:** V=0 Laden/Speichern/ungerade Seite, kein Store |
| `tlb-exception-modified.hex` | 13 | **Negativcheck Modified:** D=0 Laden ok, Store MOD, D=1 danach ok, ungerade Seite |
| `tlb-exception-delay.hex` | 9 | Refill im Branch-Delay-Slot: BD/BT, EPC=Branch, genommen/nicht genommen |
| `kseg-access.hex` | 10 | **Negativcheck KSEG:** KSEG0/KSEG1 direkt ohne TLB, Scratchpad, BCC-Resetwert |
| `memory-ram-mirror.hex` | 15 | RAM-Spiegelung 4/6 MiB und letztes Wort, Lesezugriff ausserhalb 8 MiB |
| `memory-scratchpad.hex` | 13 | **Negativcheck Scratchpad:** 1 KiB über TLB/KSEG0, Halbwort, letztes Wort, BCC aus/an |
| `memory-hw-register.hex` | 8 | **Negativcheck HW-Register:** Gerät über KSEG1/TLB, Lücke liest 0 |
| `memory-bios.hex` | 10 | BIOS 512 KiB über KSEG1/TLB, Write ignoriert, ausserhalb 0 |
| `memory-expansion.hex` | 13 | Expansion 1 (8 MiB) Backing, Word+100/letztes Wort, leeres Expansion 2 |
| `memory-unmapped.hex` | 18 | Unbelegte Lücken (RAM-Spiegelende, 1Eh, Scratchpad-Ende, I/O, Exp2/3, BIOS-Ende, Physikende) lesen 0 |
| `cache-control.hex` | 10 | BCC-Reset/Maske, I-Cache-Routine, Tag-Valid voll/teilweise, Restore |
| `cache-icache.hex` | 6 | Selbstmodifizierender Code: stale Hit, Flush TAG+IS1/IS1, KSEG1-Bypass |
| `cache-isolate.hex` | 13 | **Negativcheck Isolation:** IsC umgeht TLB/RAM/INTC, danach Refill, D-Cache-CM |
| `cache-tag-flush.hex` | 14 | Tag-RAM lesen/schreiben, Tag-Flush, Codewort-Flush, getrennte I/D-Tags, Teilwort-Invalidierung |
| `cache-dcache.hex` | 13 | D-Cache-Modus: Fill/Stale, deaktiviert, stale nach Reenable, Write-Through/Teilwort, Scratchpad aus/an |
| `cache-fill-sideeffect.hex` | 2 | Fill/Tag bei `80002600h`; Seiteneffekt-Negativtest im Runner (Gerät auf Fill-Adresse, `device.reads===0`, `peekDeviceSkips>0`, `iFills` steigt) |

Die R39–R43-Programme wurden in `tools/psx-test-bins.js` auf KSEG1-Adressen
für Hardwarezugriffe umgestellt (`BF801xxx` statt `1F801xxx`) und neu
erzeugt; ihre Golden-Framebuffers und Pass-Masken blieben unverändert. Die
vier R41-CD-ROM-Programme tragen dahinter (nach der Halt-Schleife, nie
ausgeführt) zwei tote Kompatibilitätswörter (`LUI 1F80h`, `ORI 1800h`), weil
der unangetastete Frontend-R35-Detektor (`psxProgramUsesCdrom`) weiterhin
nach `LUI 1F80h` sucht und die Programme sonst nicht mehr als CD-ROM-bedürftig
erkennen würde; die echten Zugriffe laufen über `BF801800h`.

### Tests und Prüfungen

Neu: 9 Tests in `tests/psx/mmu.test.js` (TLB/Register/Befehle, Übersetzung,
Exceptions, Regionen, Random, Save-State inkl. Legacy-KUSEG-Preload),
8 Tests in `tests/psx/cache.test.js` (I-/D-Cache, BCC, IsC/Tag/IS1,
Seiteneffektfreiheit, Save-State), 27 Tests in
`tests/psx/round44-programs.test.js` (Generatorgleichheit, 24 Programme mit
Fixtures und Log-Snapshots, Negativlogs, Seiteneffekt-Negativtest),
2 Tests in `tests/psx/mmu-cache-catalog.test.js` und 3 bestehende in
`tests/psx/gte-catalog.test.js`. Angepasst wurden `memory.test.js`,
`gte.test.js`, `spu.test.js` (State-/Region-Erwartungen),
`round42-programs.test.js` (24 Nicht-GTE/R44-Programme) und
`gte-catalog.test.js` (CLI 298/79). Insgesamt **252 PSX-Tests grün**.

| Prüfung | Ergebnis |
|---|---|
| PSX-Tests (`node --test tests/psx/*.test.js`) | 252/252 grün (9,1 s) |
| Frontend-Adapter-Tests (`frontend/tests/psx-adapter.test.mjs`, unverändert) | 32/32 grün, inkl. R32-KUSEG-Preload und R35-CD-ROM-Erkennung der R41-Hexe |
| `npm run roms:check` | 298 Dateien = 298 Katalog-Einträge (113 NES, 83 GB, 23 SMS/GG, 79 PSX), 0 fehlend, 0 überzählig; 24 R44-Programme über `systems/psx/tools/mmu-cache-catalog.js`/`includeMmuCache` in der Kern-CLI, Default-Check für die unveränderte Frontend-Prüfung weiter 274 = 274 (55 PSX) |
| `npm run build` | 508 Dateien, 58397.9 KiB in `dist/` |
| Root `npm test` | 1496 Tests, 1496 grün, 0 Fehler (392,9 s, Alleinlauf) |
| `npm run compat -- tests/roms` | 136/136 OK, 0 FAIL, 0 UNSUPPORTED (113 NES 467,5 s, langsamste `polycore-mmc5-exram-subdot.nes` 10546,8 ms; 23 SMS/GG 33,3 s, langsamste `sms/polycore-sms-demo.sms` 2001,4 ms) |
| `npm run bench` | Exit 0: 1 Lauf, 113 ROMs / 33.900 Frames, 253149,3 ms, 133,9 FPS, P95 11,6 ms, 89/89 referenzierte ROMs innerhalb 35 %, 0 langsamer, 24 ohne Referenz (NES in R44 unverändert) |
| `node scripts/statecheck.js` | 136/136 OK, 0 FAIL (113 NES + 23 SMS/GG; unverändert, PSX-Programme haben keinen Statecheck-Eintrag) |
| `node systems/psx/tools/psx-mmu-cache-test-bins.js` | 24 R44-Programme regeneriert; `round44-programs.test.js` bestätigt alle 24 Hex-Dateien als aktuell |

## Runde 43: Geometry Transformation Engine (GTE, COP2)

Basis auf `main`: `80d34bc` (Game-Boy-Runde 37). Geändert wurden
`systems/psx/` (neu `Gte.js`, `tools/psx-gte-test-bins.js`,
`tools/gte-catalog.js`; erweitert `R3000A.js`, `System.js`, `index.js`,
`tools/asm-mips.js`, `tools/psx-test-bins.js`, `README.md`), `tests/psx/`
(neu `gte.test.js`, `round43-programs.test.js`, `gte-catalog.test.js` und
26 `programs/gte-*.hex`; angepasst `round42-programs.test.js`,
`spu.test.js`) und `scripts/check-rom-catalog.mjs` (GTE-Supplement und
`includeCoreGte`). `frontend/`, `debugger/`, `systems/gb/`, `systems/sms/`
und `tests/roms/` blieben unberührt. Kein BIOS, keine fremden Spiele, keine
neuen Abhängigkeiten.

### Quellen

- PSX-SPX (Nocash), Geometry Transformation Engine:
  <https://psx-spx.consoledev.net/geometrytransformationenginegte/> (Register
  `cop2r0-31`/`cop2r32-63`, Befehlsübersicht, 16-/32-Bit-Masken, FLAG-Bits
  und -Schreibmaske, `H`/`SZ3`-Division, Licht-/Farbmatrix, FC 1.27.4 und
  FARB-Klemme).
- Zyklustabelle: PSX-SPX-Kommandoübersicht mit den Werten des
  **Polyphemus/GTE-Testprogramms** (wie im Rundenauftrag gefordert), abgeglichen
  mit DuckStation `gte.cpp` `CyclesOf()`; unbekannter Opcode = 1 Zyklus
  (PsxEmu-Modell).
- Vergleichsimplementierungen nur als Abgleich und Quelle der markierten
  Modellwerte: DuckStation `src/core/gte.cpp`/`gte_types.h` (UNR-Tabelle,
  44-Bit-MAC-Zwischensummen, MVMVA-Bugs, Flag-/Klemmlogik) und PsxEmu
  `psxemu-gte.cpp`/`psxemu-gte_test.cpp` (amidog-`psxtest_gte`-kompatibel).
  Keine Hardware-Messung der Arithmetik; maßgeblich für Register- und
  Hardwarenamen ist PSX-SPX.
- Die Rundenabweichungen bei den Datenregistern 15/28/29/31 und beim
  CPU-Timing stehen zusätzlich als `GTE_MODEL_VALUES` in `Gte.js` und unten
  als Modellwerte.

### Belegt umgesetzt

- **Datenregister 0–31 (`readDataRegister`/`writeDataRegister`):**
  - `VXY0-2` (0/2/4) und `RGBC` (6) sind 32-Bit-Wörter aus zwei
    vorzeichenbehafteten 16-Bit-Paaren bzw. vier Bytes; `VZ0-2` (1/3/5),
    `IR0-IR3` (8–11) werden beim Lesen 16-Bit-signiert erweitert
    (`0x8000` → `0xFFFF8000`), `OTZ` (7) und `SZ0-SZ3` (16–19) sind
    unsigned 16-Bit. `MAC0-MAC3` (24–27), `RGB0-RGB2` (20–22) und `RES1`
    (23) sind rohe 32-Bit-Wörter.
  - **Geschützte Register:** 15 (SXYP), 28 (IRGB) und 29 (ORGB) lesen immer
    0. Schreiben auf 15 pusht `(x,y)` in die SXY-FIFO (SXY0←SXY1←SXY2),
    Schreiben auf 28 expandiert 5 Bit je Kanal (`R*0x80`, `G*0x80`,
    `B*0x80`) nach IR1–IR3, Schreiben auf 29 wird ignoriert.
  - `LZCS` (30) speichert das Wort und berechnet LZCR (führende Bits);
    `LZCR` ist über `readLzcr()` verfügbar. Register 31 liefert über
    `readDataRegister(31)` die Zyklen des letzten Befehls
    (`lastCycles`/`getCommandCyclesLast()`).
- **Steuerregister 0–31 (`readControlRegister`/`writeControlRegister`):**
  - Rotationsmatrix (0–4), Lichtmatrix L11..L33 (8–12), Farbmatrix LR/LG/LB
    (16–20) als gepackte 16-Bit-Paare, letzte Komponente jeweils 16-Bit;
    TRX/TRY/TRZ (5–7), BK (13–15), FC (21–23), OFX/OFY (24/25) als
    32-Bit-Werte; H (26), DQA (27), DQB (28) und ZSF3/ZSF4 (29/30) mit
    ihren 16-/32-Bit-Formaten; H, DQA, ZSF3/ZSF4, RT33/L33/LB3 und die
    Matrix-Endfelder lesen signiert erweitert.
  - FLAG (31): Lesen liefert das 32-Bit-FLAG; Schreiben maskiert auf
    `0x7FFFF000`, Bit 31 wird nicht gespeichert, sondern als OR der
    Fehlerbits `0x7F87E000` (Bits 30–23 und 18–13) neu berechnet.
- **Befehle (alle 22 offiziellen Opcodes):** RTPS, RTPT, MVMVA, NCLIP,
  AVSZ3, AVSZ4, OP, DPCS, INTPL, DCPL, DPCT, NCDS, NCDT, NCCS, NCCT, CDP,
  CC, NCS, NCT, SQR, GPF, GPL; MVMVA akzeptiert alle mx-/v-/cv-Werte
  (0–3). Unbekannte Opcodes ändern keine Register, löschen FLAG und kosten
  1 Zyklus.
- **Festkomma-Arithmetik:** MAC1–MAC3 als 44-Bit-Akkumulatoren mit
  Wrap-around und Überlauf-Flags 30–25; jede Zwischensumme (Translation +
  Produkt, Produkt + Produkt) wird geprüft und gewrappt (Teilsummen-FLAG wie
  bei amidog getestet). MAC0 als 32-Bit-Wrap mit FLAG 16/15. IR1–IR3
  sättigen auf `-0x8000..0x7FFF` (mit `lm=1` auf `0..0x7FFF`), IR0 auf
  `0..0x1000`; Farbkanäle auf `0..0xFF`, SZ3/OTZ auf `0..0xFFFF`, SX2/SY2
  auf `-0x400..+0x3FF`. FLAG wird am Befehlsanfang gelöscht, Fehlerbits
  bleiben bis zum nächsten Befehl gesetzt; ein gesetztes Flag bricht den
  Befehl nie ab, alle Folgeoperationen laufen mit den gesättigten/gewrappten
  Zwischenwerten weiter.
- **MVMVA-Besonderheiten:** `mx=3` nutzt die Garbage-Matrix aus RGBC,
  RT13 und RT22; `v=3` nutzt den IR-Vektor (IR1–IR3); `cv=2` bildet den
  FC-Bug nach (Translation + erstes Produkt werden geprüft/gesetzt, dann
  verworfen; Ergebnis enthält nur Produkt 2 + 3); `cv=3` bedeutet keine
  Translation. Alle Kombinationen laufen als normale Operation.
- **Projektion (RTPS/RTPT):** H als Projektionsdistanz, perspektivische
  Division über die 257-Byte-UNR-Tabelle (Newton-Raphson, keine echte
  Division), Quotient auf `0x1FFFF` begrenzt. Division durch 0 und negatives
  SZ3 (zuerst auf 0 geklemmt, FLAG.18) sowie `H >= 2*SZ3` setzen FLAG.17 und
  liefern `0x1FFFF`; `H < SZ3` liefert einen kleinen Quotienten, `H=2*SZ3-1`
  ist noch gültig. SX2/SY2 = `(divided*IR + OFX/OFY) >> 16`, geklemmt auf
  `-0x400..+0x3FF` (11-Bit-Offsetbereich, FLAG.14/13), MAC0-Overflow
  FLAG.16/15. RTPT verschiebt SXY-FIFO und berechnet IR0/MAC0 nur für den
  letzten Vektor; der IR3-Flag wird beim `sf=0`-Shift auf `>>12` geprüft,
  gespeichert wird der mit `sf`/`lm` geklemmte IR3-Wert. SZ-FIFO wird mit
  `saturateSz3(z >> 12)` gepusht.
- **Licht und Farbe:** Lichtmatrix L11..L33, BK (Hintergrund), Farbmatrix
  LR/LG/LB, FC (1.27.4: 1 Vorzeichenbit, 27 Integerbits, 4 Fraktionsbits;
  z. B. `0x400` = Farbe `0x40`) und die FARB-Klemme am Ende der Kette
  (`pushColourFromMac`: MAC/16 auf 0..0xFF, CODE aus RGBC). NCS/NCT,
  NCCS/NCCT, NCDS/NCDT, CDP/CC, DPCS/DPCT/DCPL, INTPL, GPF und GPL sind
  implementiert; IR0-Tiefenstaffelung (`DQA`/`DQB`, MAC0/0x1000), Farb-FIFO
  RGB0←RGB1←RGB2 und CODE-Bit bleiben erhalten.
- **Zykluszählung:** `executeCommand` setzt `lastCycles` aus
  `GTE_COMMAND_CYCLES`; `readDataRegister(31)`, `CFC2` und
  `getCommandCyclesLast()` liefern den Wert. Tabelle unten.
- **CPU-Anbindung:** `R3000A` führt `MFC2`/`CFC2` (Load-Delay),
  `MTC2`/`CTC2`, `LWC2`/`SWC2` (AdEL/AdES bei falscher Ausrichtung) und
  `COP2 imm25` (25-Bit-Kommando, Bits 25..0) aus. Der Opcode ist bits 0–5;
  Bits 20–25 werden ignoriert. `PsxSystem` erzeugt die GTE, hängt sie über
  `attachGte()` an und ruft sie synchron im CPU-Step auf.
- **Save-State:** `PsxGte.saveState()` liefert `{system:'PSX', block:'gte',
  version:1, state:{data, control, flag, lastCycles, lzcs, lzcr, commands,
  unknownCommands, lastCommand, lastCommandOpcode}}`; `loadState()`
  akzeptiert versionierte Blöcke, rohe States und ältere Blöcke ohne
  `block`/`version`, normalisiert 16-Bit-Steuerfelder und berechnet Bit 31
  aus den Fehlerbits neu; Version > 1 oder fremde Blöcke werfen.
  `PsxSystem.saveState()` ist Version 2 mit `blocks.{cpu,gte,spu}`;
  `loadState()` lädt alle vorhandenen Blöcke, akzeptiert alte PSX-States
  (Version 1, CPU+SPU oder rohe CPU-Snapshots) und setzt fehlende GTE/SPU
  auf den Einschaltzustand zurück.

### Zyklustabelle je Befehl

| Befehl | Opcode | Zyklen | | Befehl | Opcode | Zyklen |
|---|---:|---:|---|---|---:|---:|
| RTPS | `01h` | 15 | | NCDS | `13h` | 19 |
| RTPT | `30h` | 23 | | NCDT | `16h` | 44 |
| MVMVA | `12h` | 8 | | NCCS | `1Bh` | 17 |
| NCLIP | `06h` | 8 | | NCCT | `3Fh` | 39 |
| AVSZ3 | `2Dh` | 5 | | CDP | `14h` | 13 |
| AVSZ4 | `2Eh` | 6 | | CC | `1Ch` | 11 |
| OP | `0Ch` | 6 | | NCS | `1Eh` | 14 |
| DPCS | `10h` | 8 | | NCT | `20h` | 30 |
| INTPL | `11h` | 8 | | SQR | `28h` | 5 |
| DCPL | `29h` | 8 | | GPF | `3Dh` | 5 |
| DPCT | `2Ah` | 17 | | GPL | `3Eh` | 5 |
| unbekannt | — | 1 | | | | |

Quelle der Werte: PSX-SPX-Kommandoübersicht (Polyphemus/GTE-Testprogramm),
abgeglichen mit DuckStation `gte.cpp CyclesOf()`; der 1-Zyklus-Fall für
unbekannte Opcodes ist das PsxEmu-Modell.

### Modellwerte und offene Grenzen

| Bereich | Umgesetzter Modellwert | Quelle/Begründung |
|---|---|---|
| Register 15/28/29/31 | Lesen von 15/28/29 liefert 0 (Schreiben 15 pusht SXY, 28 expandiert IRGB, 29 ignoriert); Register 31 liefert die Zyklen des letzten Befehls statt LZCR | **Rundenauftrag R43** (bewusste Abweichung von Hardware/PSX-SPX, wo 15 SXYP, 28 IRGB, 29 ORGB und 31 LZCR spiegeln); LZCR bleibt über `readLzcr()` |
| Unbekannte Opcodes | Kein Registereffekt, FLAG gelöscht, 1 Zyklus | PsxEmu-Modell; Hardwareverhalten unbeschrieben/nicht gemessen |
| CPU-Timing | GTE-Befehl läuft synchron in einem CPU-Step; keine Pipeline-Stalls, kein CU2-Gate; Zyklenzahl nur in Register 31/lastCycles | Modellwert, siehe `GTE_MODEL_VALUES.cpuTiming`; echte GTE-Pipeline und CPU-Kopplung nicht modelliert |
| Arithmetik/FLAG | 44-Bit-MAC1–3 mit Wrap und Teilsummenprüfung, 32-Bit-MAC0, IR-/Farb-/SX2-/SY2-/SZ3-Klemmen, FLAG-Bit 31 als OR-Maske `0x7F87E000` | DuckStation `gte.cpp` und PsxEmu `psxemu-gte.cpp` (amidog-`psxtest_gte`-kompatibel); Referenzmodell, keine Hardware-Messung der Rundung/Sättigungsdetails |
| UNR/Division | 257-Byte-UNR-Tabelle, Newton-Raphson-Formel, Cap `0x1FFFF` ohne Flag; Division-Overflow-Flag bei `2*SZ3 <= H` (inkl. SZ3=0), negatives SZ3 vorher auf 0 geklemmt | Tabelle/Formel aus PSX-SPX/DuckStation; `H < SZ3` ist **kein** Overflow, sondern ein kleiner Quotient; keine echte Division |
| MVMVA ungültige Werte | mx=3 Garbage-Matrix aus RGBC/RT13/RT22, v=3 IR-Vektor, cv=2 FC-Bug, cv=3 keine Translation; alle Kombinationen laufen | DuckStation/PsxEmu-Referenz (MVMVA-Bugs); kein Hardware-Gegenbeweis in dieser Runde |
| FC/BK/FARB | FC als 32-Bit-Register im 1.27.4-Format (`farColor * 16`), BK als 32-Bit-Farbvektor, FARB-Klemme auf 0..0xFF am Ende | PSX-SPX-Registerbeschreibung; FC-Format 1.27.4 (1/27/4 Bit) |
| Padding/Code | RGB2/RGB-FIFO kopieren das CODE-Byte aus RGBC; `RES1` bleibt rohes 32-Bit-Register | PSX-SPX/DuckStation; nicht separat hardwaregemessen |
| Nicht modelliert | Pipeline-Stalls/CU2-Gate, LZCR über Register 31 (nur `readLzcr()`), GTE-Interrupt/Kopplung an Timing, DCPL-Alias `1Ah`, Hardware-Messung der Flags | in `Gte.js`/`README.md` dokumentiert; siehe `GTE_MODEL_VALUES` |

### Testprogramme und Prüftabelle

Die 26 R43-Programme liegen in `tests/psx/programs/gte-*.hex` und werden
von `systems/psx/tools/psx-gte-test-bins.js` erzeugt (Aufruf über
`node systems/psx/tools/psx-test-bins.js`). Jedes Programm ist ein
selbstprüfendes MIPS-Programm mit Log bei `0x8001F000` (Pass-Maske bei
Log+0, Marker `600Dh` bei Log+4, Logwerte ab Log+10h), endet in einer
Halt-Schleife und prüft GTE-Register/FLAG nach jedem Befehl; die
Pass-Maske hat `checks` Bits. Zusätzlich prüft
`tests/psx/round43-programs.test.js` alle 26 Hex-Dateien gegen den
Generator, jeden Log-Snapshot und ausgewählte Negativwerte unabhängig.

| Programm (`tests/psx/programs/`) | Inhalt (Kurzfassung) | Checks | Pass-Maske |
|---|---|---:|---|
| `gte-registers.hex` | Daten-/Steuerregister, Masken, SXY-FIFO-Push, IRGB, geschützte Register 15/28/29, LZCR, FLAG-Schreibmaske | 23 | `7FFFFF` |
| `gte-cycles.hex` | alle 22 Befehlslängen über Register 31/MFC2, unbekannter Opcode = 1 | 26 | `3FFFFFF` |
| `gte-divide.hex` | UNR-Cap `FE3F/7F20`, `H=2*SZ3`-Overflow, SZ3=0, negatives SZ3, Grenze 199/200 | 11 | `7FF` |
| `gte-rtps.hex` | Projektion, OFX/OFY, SX2/SY2-Klemme, MAC0-Overflow, IR3-Quirk, SZ-FIFO | 21 | `1FFFFF` |
| `gte-rtpt.hex` | drei Vektoren, SXY-/SZ-FIFO, IR0/MAC0 nur letzter Vektor, 23 Zyklen | 13 | `1FFF` |
| `gte-mvmva.hex` | Rotations-/Licht-/Farbmatrix, TR/BK/FC, IR-Vektor, sf=0/1, 8 Zyklen | 14 | `3FFF` |
| `gte-mvmva-invalid.hex` | mx=3 Garbage, v=3 IR-Vektor, cv=2 FC-Bug, cv=3 ohne Translation, Teilsummen | 12 | `FFF` |
| `gte-nclip.hex` | positive/negative Fläche, Degenerate-Fall, MAC0-Overflow positiv/negativ | 10 | `3FF` |
| `gte-avsz.hex` | AVSZ3/AVSZ4, ZSF-Skalierung, OTZ-Klemme, negativ, Overflow | 11 | `7FF` |
| `gte-op.hex` | Kreuzprodukt, sf=0/1, IR-Sättigung/FLAG | 12 | `FFF` |
| `gte-sqr.hex` | Quadrate, IR0-Skalierung, IR-Sättigung, 5 Zyklen | 11 | `7FF` |
| `gte-gpf.hex` | GPF-Farbinterpolation, FARB-Klemme, negativer Shift, FLAG 19–21/31 | 8 | `FF` |
| `gte-gpl.hex` | GPL linear, MAC1-Überlauf, IR1-/RGB2-Sättigung, FLAG 24/30/31 | 9 | `1FF` |
| `gte-dpcs.hex` | Tiefenstaffelung, FARB-Mix, RGB1-Kopie, zweiter Quellenfall | 9 | `1FF` |
| `gte-dpct.hex` | drei Farben mit IR0/FARB, RGB0/1/2-FIFO, IR3 | 8 | `FF` |
| `gte-dcpl.hex` | DCPL-Farbmischung mit FARB, MAC1–3, FLAG | 6 | `3F` |
| `gte-intpl.hex` | INTPL aus IR1–3 und FARB, RGB2-Ausgabe | 6 | `3F` |
| `gte-ncs.hex` | Lichtmatrix + BK, Licht-/Ambient-Fall, RGB2-FIFO, 14 Zyklen | 14 | `3FFF` |
| `gte-nct.hex` | drei Normalen, Lichtmatrix/BK, RGB-FIFO, IR3, 30 Zyklen | 6 | `3F` |
| `gte-nccs.hex` | NCCS mit Licht-/Farbmatrix, RGBC, FARB-Klemme, Sättigungsfall, 17 Zyklen | 10 | `3FF` |
| `gte-ncct.hex` | drei Normalen mit Licht-/Farbmatrix, RGB-FIFO, 39 Zyklen | 8 | `FF` |
| `gte-ncds.hex` | NCDS mit Tiefenstaffelung/FARB, RGB2, 19 Zyklen | 9 | `1FF` |
| `gte-ncdt.hex` | NCDT drei Normalen mit Tiefenstaffelung, RGB-FIFO, 44 Zyklen | 8 | `FF` |
| `gte-cc.hex` | CC-Farbmatrix + BK, RGB2, zweiter BK-Fall, 11 Zyklen | 11 | `7FF` |
| `gte-cdp.hex` | CDP-Farbmatrix + Tiefenstaffelung/FARB, RGB2, 13 Zyklen | 9 | `1FF` |
| `gte-flags.hex` | Teilsummen-FLAG, NCS-Teilsumme, IR1-Sättigung mit/ohne LM, FARB-Klemme, NCLIP-Overflow | 15 | `7FFF` |

Negativchecks in den Programmen: geschützte Register 15/28/29 (Lesen 0,
FIFO-/IRGB-Writes), Division durch 0/negative Z/`H>=2*SZ3` mit FLAG.17/18,
MAC-/IR-/Farb-/SX2-/SY2-/SZ3-Sättigung mit exaktem FLAG (u. a.
`0xC1000000`, `0xC9000000`, `0x81000000`, `0x00380000`, `0xC1200000`,
`0x80010000`, `0x80008000`, `0x80050000`), und jeder Befehl läuft trotz
gesetztem Flag weiter (Folgechecks im selben Programm).

### Tests und Prüfungen

Neu: 14 Tests in `tests/psx/gte.test.js`,
28 Tests in `tests/psx/round43-programs.test.js` und
2 Tests in `tests/psx/gte-catalog.test.js`; angepasst wurden
`tests/psx/round42-programs.test.js` (24 Nicht-GTE-Programme) und
`tests/psx/spu.test.js` (System-State-Version 2 mit GTE-Block). Insgesamt
**205 PSX-Tests grün**.

| Prüfung | Ergebnis |
|---|---|
| PSX-Tests (`node --test tests/psx/*.test.js`) | 205/205 grün (14,7 s) |
| `npm run roms:check` | 274 Dateien = 274 Katalog-Einträge (113 NES, 83 GB, 23 SMS/GG, 55 PSX), 0 fehlend, 0 überzählig; 26 GTE-Programme über `systems/psx/tools/gte-catalog.js`/`includeCoreGte` in der Kern-CLI, Default-Check für die unveränderte Frontend-Prüfung weiter 248 = 248 |
| `npm run build` | 480 Dateien, 58046.9 KiB in `dist/` |
| Root `npm test` | 1444 Tests, 1444 grün, 0 Fehler (441,6 s im Alleinlauf; ein paralleler Lauf zu `compat` riss zwei zeitkritische Compat-Runner-Schwellen, der Alleinlauf ist grün) |
| `npm run compat -- tests/roms` | 136/136 OK, 0 FAIL, 0 UNSUPPORTED (113 NES 1318,9 s, langsamste `polycore-mmc3-rev-c.nes` 34085,0 ms; 23 SMS/GG 62,7 s, langsamste `sms/polycore-r35-vdp-flags.sms` 4916,0 ms; parallel zum Root-Test gelaufen, daher langsam) |
| `npm run bench` | 1 Lauf (Exit 1 auf lauter VM): 113 ROMs / 33.900 Frames, 545,9 s, 62,1 FPS, P95 35,9 ms, 74/89 Referenzen innerhalb 35 % (15 langsamer, 24 ohne Referenz); NES-Code in R43 unverändert, daher VM-/Nachbarlast, kein GTE-Effekt |

## Runde 40: Timer, INTC, Controller/Serial

Basis auf `main`: `ad65841` (Game-Boy-Runde 34, davor Frontend-Runde 33).
NES, Game Boy, SMS/GG, Frontend und `tests/psx/bins/` blieben unverändert.
Neu sind `systems/psx/Timers.js`, `Interrupt.js`, `Pads.js`, `Sio.js`,
`System.js`; erweitert wurden `R3000A.js` (`attachInterruptController`),
`index.js`, `tools/psx-test-bins.js` und `scripts/check-rom-catalog.mjs`
(letzteres nimmt die vier reinen Kern-Programme von der unveränderten
Frontend-Katalogprüfung aus: weiter 233 = 233, 4 ignoriert). Neue Tests:
`tests/psx/timers.test.js`, `interrupt.test.js`, `sio.test.js`,
`system.test.js`, `round40-programs.test.js`; neue Hex-Programme:
`tests/psx/programs/timer-compare-irq.hex`, `timer-repeat-off.hex`,
`intc-ack.hex`, `pad-query.hex`. Kein BIOS, kein CD-Image, keine fremden
Texturen oder Spieldaten, keine neuen Abhängigkeiten.

### Quellen

- PSX-SPX (Nocash): <https://psx-spx.consoledev.net/timers/>,
  <https://psx-spx.consoledev.net/interrupts/>,
  <https://psx-spx.consoledev.net/controllersandmemorycards/>,
  <https://psx-spx.consoledev.net/serialinterfacessio/> sowie
  `dev/timers/` (Repeat-/Re-Trigger-Hinweise) und „Controller and Memory Card
  Signals“ (ACK nur für weitere Bytes, Kernel wartet/ignoriert ~100 Zyklen).
- Hardware-Gegenproben: <https://psx.wiki/hardware/timers>,
  <https://psx.wiki/tests/timers2> (MODE-Readback 0400h, ZRET-Sequenz 0,0,1…
  mit Periode TARGET+2, EQUF/OVFF-Löschung durch MODE-Read inkl. oberem Byte,
  TARGET-0-Verhalten, Toggle- vs. Pulse-Wiederholung, Counter-Write),
  <https://psx.wiki/hardware/interrupts> und <https://psx.wiki/hardware/sio>
  (DSR = /ACK auf SIO0, Stat-Bits).
- Vergleichsimplementierungen für Timing-Details: DuckStation (`timers.cpp`,
  `pad.cpp`), PCSX-Redux, PCSX2 (`SioTypes.h`/`Sio0.cpp`); nur als Abgleich,
  maßgeblich sind PSX-SPX und die psx.wiki-Hardwaretests.
- Grenzen sind zusätzlich als `TIMER_NOT_MODELLED`, `PAD_NOT_MODELLED` und
  `SIO_NOT_MODELLED` exportiert und in den Modulen kommentiert.

### Belegt umgesetzt

- **Timer:** Drei 16-Bit-Zähler an `0x1F801100 + N*10h` mit CURRENT/MODE/
  TARGET; T0-Quellen Sysclk/Dotclock, T1 Sysclk/HBlank, T2 Sysclk/Sysclk/8
  über Bits 8/9; MODE-Bits 0–9 gespeichert, Bit 10 INTF (1 = kein IRQ; MODE-
  Write setzt 1), Bits 11 EQUF und 12 OVFF, Bits 13–15 = 0; Reset liest
  0400h. Compare setzt EQUF **beim Erreichen von TARGET, bevor** der Reload
  stattfindet (Zähler zeigt in diesem Tick TARGET); ZRET=1 lädt auf **0**
  (nicht TARGET+1) und hält 0 für zwei Sysclk-Zyklen (Periode TARGET+2);
  ZRET=0 läuft über TARGET hinaus bis FFFF. FFFF setzt OVFF/OVFL; der 16-Bit-
  Wrap zeigt 0 für einen Zyklus. ZRET+OVFL+CMP auf TARGET=FFFF setzt beide
  Flags und löst in einem Tick nur einen IRQ aus. Repeat=0 löst nur beim
  ersten Event aus (EQUF/OVFF werden weiter gesetzt); MODE-Write re-armt
  (zusätzlich COUNTER-Write als Annahme). Toggle (LEVL=1) toggelt INTF pro
  Event und löst nur beim Übergang 1→0 aus (Repeat: jeder zweite Event;
  One-Shot bleibt INTF=0); Pulse löst pro Event aus und zieht INTF kurz auf 0.
  TARGET=0 mit ZRET bleibt bei 0, EQUF bleibt gesetzt, kein IRQ. EQUF/OVFF
  werden durch MODE-Lesen (auch oberes Byte) und MODE-Schreiben gelöscht,
  nicht durch COUNTER-/TARGET-Lesen. COUNTER-Write gleich TARGET oder FFFF
  setzt EQUF (TARGET+1 nicht), ohne IRQ; T2-Sync GATF=1/GATM=0 oder 3 stoppt.
- **INTC:** I_STAT (`0x1F801070`) Schreiben **0 = Bit löschen, 1 = keine
  Änderung**; ein geschriebenes 1 setzt kein Bit. I_MASK (`0x1F801074`)
  normales R/W: **1 = aktivieren, 0 = deaktivieren**, Bits 11–15 immer 0.
  I_STAT ist edge-getriggert (nur 0→1 der Quelle setzt; gehaltene Leitungen
  setzen ein gelöschtes Bit nicht erneut). `(I_STAT & I_MASK) != 0` setzt
  Cause.IP2 (Bit 10); die Exception feuert nur mit Status.IM2 und Status.IEc.
- **Pads/SIO0:** Digital-Pad-Protokoll: Adresse `01h` → Hi-Z (FFh gelesen),
  Kommando `42h` → ID Low `41h`, ID High `5Ah`, Buttons Low, Buttons High;
  Buttons active-low (0 = gedrückt; Select/Start/Up/Right/Down/Left/L2/R2/
  L1/R1/Dreieck/Kreis/Kreuz/Quadrat); `/ACK` nach Adresse und den ersten drei
  Datenbytes, nicht nach dem letzten Byte. Übertragung nur bei Select
  (CTRL.1 low) und TXEN (CTRL.0); leerer Port/falscher Befehl liefert FFh ohne
  ACK/IRQ. JOY_CTRL gespeicherte Bits 0–2 und 8–13 (`3F07h`), Bit 4 ACK/IRQ-
  Clear und Bit 6 Reset write-only; JOY_MODE gespeichert `013Fh`; JOY_BAUD
  16 Bit. JOY_STAT: TX-bereit/leer, RXRDY, DSR (Bit 7 = /ACK low), sticky IRQ
  (Bit 9); CTRL.4 löscht JOY_STAT.9, INTRST setzt die JOY-Register zurück.
  RX-FIFO (8 Byte) mit 1-/4-Byte-Preview-Verhalten beim Lesen; Slot-Bit 13
  wählt Port 2. SIO1 ist ein Stub mit klarer Meldung in `lastMessage` /
  `stubMessages`.
- **R3000A/System:** Timer-IRQs (Bits 4/5/6), Pad-IRQ (Bit 7) und DMA-IRQ3
  (Bit 3, optional mitverdrahtet) gehen an den INTC; INTC treibt Cause.IP2;
  die Programme erreichen den Handler bei `0x80000080`, bestätigen I_STAT
  (Pad zusätzlich CTRL.4) und verlassen ihn per `RFE` im `JR`-Delay-Slot.

### Klarstellungen zu Aufgabenformulierungen

- **„8-Bit/16-Bit-Compare-Modus“:** Einen solchen Modus gibt es weder in
  PSX-SPX noch in psx.wiki oder DuckStation. Die Root-Counter sind immer
  16 Bit und der Compare-Wert ist immer 16 Bit. PSX-SPX markiert 8-/16-Bit-
  Schreibzugriffe auf Timer als unzuverlässig („(w32)“). Deshalb ist nichts
  erfunden: 32-Bit-Zugriffe sind der Standard, 16-Bit-Writes aktualisieren die
  unteren 16 Bit (Annahme), 8-Bit-Writes werden ignoriert und gezählt.
- **INTC „an denselben Bits schreiben wie lesen“:** Die Wirkung von 1 hängt
  vom Register ab: Auf I_STAT bedeutet 1 „keine Änderung“ (0 löscht), auf
  I_MASK bedeutet 1 „aktivieren“ (0 deaktiviert). Ein pauschales „Write 1
  löscht/setzt“ ist laut PSX-SPX falsch; beides wird in `interrupt.test.js`
  und `intc-ack.hex` in beide Richtungen geprüft.

### Annahmen und Modellgrenzen (im Code markiert)

- **Nachtrag Runde 41 (geprüft):** Die hier genannte Dotclock-Annahme 11/7
  pro CPU-Zyklus war falsch (11/7 ist Video-/CPU-Takt 53,2224/33,8688 MHz,
  nicht der Timer-Dotclock). Richtig ist Video-Takt/CPU-Takt 715909/451584
  geteilt durch die GPU-Horizontalbreite N (256:10, 320:8, 368:7, 512:5,
  640:4); in Runde 41 in `Timers.js`/`System.js` korrigiert. HBlank 2154,
  Pulsweite 2 und SIO-ACK 100 sind als Modellwerte benannt und belegt bzw.
  begründet im Runde-41-Abschnitt; HBlank 2154, Puls 2 und ACK 100 bleiben
  unverändert, nur der Dotclock-Teiler wurde korrigiert.
- **Timer-Timing:** Dotclock 11/7 pro CPU-Zyklus (in Runde 41 korrigiert,
  siehe Nachtrag/Runde 41), HBlank alle 2154 CPU-Zyklen
  (Modellwert; GPU nicht zyklusgenau); Pulsweite 2 Timer-Eingangstakte
  (Modellwert); MODE-Reset hält 0
  für 2 Sysclk-Takte (0 bei anderen Quellen, PCSX-Redux/psx.wiki); COUNTER-
  Write hält 1 Takt (DuckStation; PSX-SPX nennt 2); COUNTER-Write re-armt
  One-Shot; COUNTER-Write FFFF setzt EQUF, aber kein OVFF/IRQ;
  T0/T1-Sync-Modi (HBlank/VBlank-Gating) nur gespeichert; obere 16 Bit der
  Timer-Reads liefern 0 statt Garbage; 16-Bit-Writes unten; 8-Bit-Writes
  ignoriert; T2-Sync-Stop/free-run modelliert.
- **INTC-Zugriffe:** 16-Bit-Writes werden als Write der unteren 16 Bit
  modelliert, 8-Bit-Writes ignoriert und gezählt (PSX-SPX: 32-Bit ist der
  korrekte Zugriff).
- **Controller/SIO0:** Byte-Transfer dauert `SIO_ACK_DELAY_CYCLES = 100`
  CPU-Zyklen (Annahme: Kernel ignoriert /ACK in den ersten ~100 Zyklen);
  /ACK-Puls (`JOY_STAT.7`) dauert `SIO_ACK_PULSE_CYCLES = 100` Zyklen
  (PSX-SPX: ~100 Zyklen / mindestens 2 µs). Der Hardware-Glitch, dass
  JOY_STAT.9 nicht gelöscht werden kann, solange /ACK low ist, ist nicht
  modelliert (CTRL.4 wirkt jederzeit). Bit-Timing (SCK 250 kHz, CPOL/CPHA,
  BAUD-Faktor), TXEN-Latching, RXEN-Force-High und TX-/RX-FIFO-IRQs sind nicht
  modelliert (nur /ACK-IRQ7); CTRL.6-Reset setzt MODE/BAUD/CTRL mit zurück
  (Annahme); 16-/32-Bit-Packing von MODE/CTRL/BAUD ist Modell, 32-Bit-Zugriffe
  auf SIO0 laut PSX-SPX CROP; leeres DR liest FFh; Hi-Z des Adressbytes wird
  als FFh gelesen; Deselect bricht einen laufenden Byte-Transfer ab. Nicht
  modelliert: Speicherkarten, Analog-Pad, Multitap, Maus, Lightgun, SIO1.
- **CPU/System:** Jede Instruktion kostet weiterhin 1 Zyklus; kein VBlank/
  GPU-IRQ1, keine DMA-Zykluszeit, kein Scratchpad, kein Cache/TLB. DMA-IRQ3
  wird über den DICR-Bit-31-Pegel in `step()` synchronisiert.

### Testprogramme und Golden-Hashes

Vier eigene Hex-Programme in `tests/psx/programs/` (Generator in
`tools/psx-test-bins.js`, Handler `0x80000080`, Main `0x80000200`, Log
`0x8001F000`, Marker `600Dh`, jeweils Vollbild-GP0-Fill aus den Log-Werten):

| Programm | Inhalt | SHA-256 des 320×240-RGB888-Framebuffers |
|---|---|---|
| `timer-compare-irq.hex` | Timer2 Compare-IRQ (IRQ6), Repeat-Pulse, ZRET, 3 IRQs; MODE-Read zeigt EQUF und löscht es | `135789050f9932f32c94604eeff184f5911bf9f70e1307b5f489aae462952aec` |
| `timer-repeat-off.hex` | Timer2 One-Shot (REPT=0): 1 IRQ, nach Wartezeit weiter 1, MODE-Write re-armt auf 2, danach still | `afe39a8ce22101e2b62f9944c3c17ac689604b52eb9baf5cdadbbbdb4ce92b4f` |
| `intc-ack.hex` | I_STAT Write-1-No-Change/Write-0-Clear, I_MASK Write-1-Enable, Bits 11–15 = 0, Handler-Ack 2× | `50ba84dcb4dd7481c5f4c3b7b2e81c21308d6e48555eead61784ea4d72fa9954` |
| `pad-query.hex` | Digital-Pad-Abfrage (Buttons `0xFFFE`) → `FF 41 5A FE FF`, 4 ACK-IRQs, Select-Gate | `dfa1bb2a373ad8d4072640f0ad4228f211d6ed72f1dd56b8c37799d563afaeb0` |

Negative Tests: falsche Timer-Rundung/ZRET-auf-TARGET+1, EQUF-Löschung durch
COUNTER-Read, „Read-Clear“/„Write-1-Clear“ bei I_STAT, CPU-IRQ ohne
`(I_STAT & I_MASK)`, gehaltene Leitung ohne neuen Edge, Übertragung ohne
Select, vorzeitige Antwort vor der ACK-Verzögerung, ACK/IRQ auf dem letzten
Byte, leerer Port ohne ACK/IRQ, SIO1-Stub ohne Wirkung; `pad-query.hex` wird
zusätzlich mit anderen Buttons (`0xFFF6`) und ohne Pad ausgeführt (andere
Logs/Hashes, kein IRQ).

### Prüfungen

| Prüfung | Ergebnis |
|---|---|
| PSX-Tests (`node --test tests/psx/*.test.js`) | 101/101 grün (davon 34 neue Runde-40-Tests) |
| Root `npm test` | 1317 Tests, 1317 grün, 0 Fehler (483,2 s) |
| `npm run roms:check` | 233 Dateien = 233 Katalog-Einträge (113 NES, 83 GB, 23 SMS/GG, 14 PSX), 0 fehlend, 0 überzählig; 4 kern-eigene Runde-40-Programme von der Frontend-Prüfung ausgenommen |
| `npm run build` | 433 Dateien, 57295.8 KiB in `dist/` |

## Runde 41: CD-ROM-Einheit, eigenes Test-Image und Quellenprüfung der R40-Annahmen

Basis auf `main`: `9b6cd28` (Game-Boy-Runde 35, davor Frontend-Runde 34
`82a249e`, davor PSX-Runde 40 `2f44efc`). Geändert wurden nur `systems/psx/`
(neu `CdImage.js`, `Cdrom.js`, `tools/psx-cd-images.js`; erweitert `Timers.js`,
`Sio.js`, `System.js`, `index.js`, `tools/psx-test-bins.js`, `README.md`),
`tests/psx/` (neu `cdrom.test.js`, `round41-programs.test.js`, vier `.hex`-
Programme und `images/polycore-r41-cd.img`; erweitert `timers.test.js`,
`sio.test.js`, `system.test.js`), `scripts/check-rom-catalog.mjs` (externe
Frontend-Katalogprüfung nimmt die vier kern-eigenen R41-Programme aus, weiter
237 = 237, 4 ignoriert) und der Root-`README.md`. `systems/nes/`,
`systems/gb/`, `systems/sms/`, `frontend/`, `tests/roms/` und `tests/psx/bins/`
blieben unberührt. Kein BIOS, keine fremden CD-Images/Spiele, keine neuen
Abhängigkeiten; das Test-Image ist vollständig selbst erzeugt.

### Quellen

- PSX-SPX (Nocash): <https://psx-spx.consoledev.net/cdromdrive/> (Register,
  HSTS/HINTMSK/HINTSTS/HCLRCTL, FIFOs, Kommando- und Fehlercodes, Statusbits,
  zweite Antworten, IRQ-Typen), <https://psx-spx.consoledev.net/cdromformat/>
  (Mode 1/Mode 2 Form 1/Form 2, Subheader, Sync, MSF/BCD), außerdem
  <https://psx-spx.consoledev.net/timers/>,
  <https://psx-spx.consoledev.net/gpu-video-timings/> (Video-/CPU-Takt,
  Dotclock-Teiler) und <https://psx-spx.consoledev.net/controllersandmemorycards/>
  (SIO-ACK-Timing).
- Hardware-Gegenproben: <https://psx.wiki/hardware/timers>,
  <https://psx.wiki/tests/timers2> (gemessene CPU-Zyklen pro Dot bei
  256/320/368/512/640 px, HBlank-Messungen 2143–2154), psx.wiki-Cache-
  Registerbeschreibungen zu CD-ROM.
- Vergleichsimplementierungen nur als Abgleich: DuckStation `cdrom.cpp`,
  PCSX-Redux `cdrom.cc`, FBNeo; maßgeblich sind PSX-SPX und die
  psx.wiki-Hardwaretests.
- Alle Grenzen sind zusätzlich als `CDROM_NOT_MODELLED` exportiert und in
  `Cdrom.js`/`CdImage.js` kommentiert.

### Klarstellung zur „Write-Sperre per Bit 7 von Index 0“

Eine solche Sperre gibt es auf der PSX-Hardware nicht. `0x1F801800` ist
lesbar HSTS (Bit 0–1 Bank, Bit 2 ADPBUSY, Bit 3 PRMEMPT, Bit 4 PRMWRDY,
Bit 5 RSLRRDY, Bit 6 DRQSTS, Bit 7 BUSYSTS) und schreibbar nur als ADDRESS
mit gültigen Bits 0–1; Bits 2–7 sind read-only (PSX-SPX „Index/Status Register
(Bit0-1 R/W) (Bit2-7 Read Only)“, psx.wiki, DuckStation/PCSX-Redux/FBNeo).
Der Schreibzugriff auf `0x1F801800` speichert daher nur Bits 0–1; geschriebene
obere Bits werden ignoriert und in `ignoredIndexBits` gezählt. Als sauberer,
reproduzierbarer **Modell**-Schreibschutz werden zusätzlich COMMAND-,
PARAMETER- und HCHPCTL-Writes ignoriert und in `ignoredBusyWrites` gezählt,
solange BUSYSTS (HSTS Bit 7) gesetzt ist; echte Hardware korrumpiert/hängt
bei solchen Zugriffen (PSX-SPX), was nicht modelliert wird. Das ist ein
Modellwert, kein Bit-7-Lock.

### Belegt umgesetzt

- **Register/FIFOs:** HSTS-Reset `18h` (Index 0, PRMEMPT/PRMWRDY; nicht busy,
  kein DRQ/RSLRDY); RESULT-FIFO 16 Byte in allen Bänken lesbar, nach letztem
  Byte fällt RSLRRDY, ein Overread setzt es wieder (bis 32 Byte über Ende),
  Padding mit `00h` bis zum 16-Byte-Slot, danach Wiederholung von Byte 0;
  PARAMETER-FIFO 16 Byte (17. Byte wird im Modell ignoriert/gezählt); RDDATA;
  HINTMSK Bits 0–4 in Bank 1 schreibbar, lesbar in Bank 0/2 mit Bits 5–7 = 1
  (`|E0h`); HINTSTS in Bank 1/3 mit Typ in Bits 0–2 und Bits 5–7 = 1; HCLRCTL
  Bank 1 (CLRINT write-1-to-clear pro Typ-Bit, CLRPRM, CHPRST); HCHPCTL Bank 0
  (BFRD Bit 7: 1 lädt Sektor, 0 setzt Data-FIFO/DRQSTS zurück); Audio-Register
  ATV0–3/CI/ADPCTL und WRDATA/Sound-Map nur als Stub gespeichert/ignoriert.
- **IRQ:** Typen 0 None, 1 DataReady, 2 Complete, 3 Acknowledge, 4 DataEnd,
  5 Error (`CDROM_IRQ`/`CDROM_IRQ_NAMES`/`cdromIrqName`); Leitung aktiv bei
  `(HINTMSK & HINTSTS & 1Fh) != 0`; HINTSTS hält genau einen Typ (keine
  OR-Verknüpfung), HC05-Modell postet die nächste Antwort erst bei HINTSTS=0;
  HCLRCTL-Ack (CLRINT) leert das RESULT-FIFO; im System treibt die Leitung
  `INTC`-Quelle 2 (`I_STAT`-Bit 2) und den CPU-Exception-Pfad.
- **Status/Fehler:** Statusbits 01h Error, 02h Motor, 04h SeekError, 08h
  IdError, 10h ShellOpen, 20h Read, 40h Seek, 80h Play. Erste Fehlerantwort
  `INT5(status|01h, code)` mit 10h ungültiger Parameter/Subfunktion, 20h
  falsche Parameterzahl, 40h unbekanntes Kommando, 80h keine Antwort/keine
  Disc. Zweite Fehlerantworten tragen eigene Statusbits (nicht Bit 0):
  SeekL/Read auf Audio ohne CDDA `INT5(06h,04h)`, Seek hinter Disc-Ende
  `INT5(06h,10h)`, GetID ohne Disc `INT5(08h,40h,00h...)`, GetID auf Audio-
  Disc `INT5(0Ah,90h,00h...)`.
- **Kommandos (mindestens gefordert):** Getstat/Nop `01h` → `INT3(stat)`;
  Setloc `02h` (BCD mm,ss,ff validiert, sonst `11h,10h`) → `INT3(stat)`;
  ReadN `06h`/ReadS `1Bh` → `INT3(stat)`, pro Sektor `INT1(stat)`, am Ende
  `INT4(stat)`; Stop `08h` → `INT3(stat mit Bit5 bereits gelöscht)`, nach
  Ack `INT2(stat ohne Bit1)`; Pause `09h` → `INT3(alter stat inkl. Bit5)`,
  nach Ack `INT2(stat ohne Bit5, Motor bleibt)`; Init `0Ah` → Mode `20h`,
  Motor an, `INT3(stat)`, nach Ack `INT2(stat)`, demutet nicht; Mute `0Bh`/
  Demute `0Ch` → `INT3(stat)` und Flag; Setfilter `0Dh` → `INT3(stat)`;
  Setmode `0Eh` → `INT3(stat)`; Getparam `0Fh` → `INT3(stat,mode,00h,file,
  channel)`; GetlocL `10h` → 4 Byte Header + 4 Byte Subheader (Mode 1: Header
  + vier 00h) bzw. `13h,80h` ohne Datensektor/im Seek; GetlocP `11h` →
  `INT3(BCD track,index,rel mm,ss,ff,abs mm,ss,ff)`; GetTN `13h` →
  `INT3(stat,first,last)`; GetTD `14h` → `INT3(stat,mm,ss)` (Track 0 =
  Lead-out/Disc-Ende, Sekunden abgerundet, ungültig `11h,10h`); SeekL `15h`/
  SeekP `16h` → `INT3(stat)`, nach Seek `INT2(stat)` oder zweite Fehlerantwort
  (SeekP auf Audio ohne CDDA ist erlaubt; Pause während Seek → `11h,80h` im
  Modell); Test `19h`: mindestens Subfunktion `20h` → `INT3(99h,02h,01h,C3h)`,
  falsche Parameterzahl/Subfunktion → Fehler; GetID `1Ah` → `INT3(stat)`,
  danach `INT2(02h,00h,type,00h,"SCEE")` (type `20h` für Mode2, `00h` für
  Mode1) bzw. Fehlerantworten ohne/auf Audio-Disc. Getstat/Pause/Read-Resume:
  Read ohne neues Setloc nach Pause startet einen Sektor vor dem zuletzt
  gelieferten (PSX-SPX-Wortlaut, getestet LBA1 → LBA0). Nicht implementierte
  Kommandos (z. B. Shell/Door/Play/GetQ) liefern `11h,40h`; Test-Subfunktionen
  außer 20h liefern `11h,10h`.
- **Setmode/Sektorgrößen:** Bit 7 Double Speed (Modell-Sektorperiode 300 statt
  600), Bit 6 XA-ADPCM, Bit 5 SectorSize, Bit 4 Form2-Size, Bit 3 XA-Filter,
  Bit 2 Report (gespeichert), Bit 1 AutoPause (gespeichert), Bit 0 CDDA.
  Init setzt Mode `20h`, also standardmäßig **924h = 2340 Byte** ganzer Sektor
  ohne die 12 Sync-Bytes (Header/Subheader durchgereicht, Modell testet die
  Bytefolge `00 02 02 02 01 01 08 00` am Sektoranfang). Setmode Bit5=0: **800h
  = 2048 Byte** Daten (Mode 1 ab Offset 16, Mode 2 ab Offset 24). Setmode
  Bit4=1: **918h = 2328 Byte** Form2-Daten ab Offset 24 nur für Mode 2
  Form 2 (inkl. 4 Dummy-EDC-Bytes); bei Nicht-Form2-Sektoren nutzt echte
  Hardware den alten Puffer, das Modell wählt deterministisch die Bit5- bzw.
  2048-Ansicht und setzt Status-Bit 3 IdError in der DataReady-Antwort (`2Ah`
  statt `22h`), dokumentiert als Modellwahl. Overread im Data-FIFO wiederholt
  Byte `[800h-8]` (2048) bzw. `[924h-4]` (2340), für 2328 das Modell Byte
  `[size-4]`; DRQSTS fällt nach dem letzten Byte; BFRD erneut nach Ende lädt
  denselben Sektor von 0, mittendrin ist BFRD wirkungslos, BFRD=0 setzt zurück.
- **XA-Filter (PSX-SPX):** Nur Realtime-XA-ADPCM-Sektoren (Mode 2, Submode
  Audio+RealTime, hier `64h`, file 3/channel 1) werden gefiltert;
  Nicht-Realtime-Sektoren (Form1/Form2/Data) werden **immer** an den Host
  geliefert, auch bei Filter-/File-Channel-Mismatch. Mit Bit3=1 und
  Mismatch → verworfen (`sectorsFiltered`); mit Bit3=1, Match und Bit6=0 →
  verworfen; mit Bit6=1 (allein oder mit Bit3+Match) → XA-ADPCM-Stub
  (`xaAdpcmStubSectors`, kein Host-IRQ, kein Ton); nur wenn Bit3 und Bit6
  beide 0 sind, wird ein Realtime-Sektor als normale Daten an den Host
  geliefert. Getestet in allen fünf Kombinationen.
- **Audio/CDDA:** ReadN/ReadS auf einem Audio-Track mit CDDA=0 liefert nach
  dem ersten Ack die zweite Antwort `INT5(06h,04h)`; mit CDDA=1 startet ein
  stiller Playback-Stub (Status-Bit 5 Read, keine DataReady-IRQs, kein Ton,
  BFRD liefert nichts, `audioOutputBytes=0`). Mute/Demute setzen nur ein Flag
  (`audioMuted`), Init demutet nicht. Kein Audio-Sampling/Dekodieren.

### Modellwerte/Timings (nicht zyklusgenau)

| Konstante | Wert (CPU-Zyklen) | Bedeutung |
|---|---|---|
| `CDROM_COMMAND_DELAY_CYCLES` | 120 | COMMAND-Write bis BUSYSTS clear + erste Antwort |
| `CDROM_SECOND_RESPONSE_DELAY_CYCLES` | 240 | zweite Antwort nach Kommandoausführung |
| `CDROM_SEEK_DELAY_CYCLES` | 300 | impliziter Seek/Read-Start/Seek-Antwort |
| `CDROM_SECTOR_PERIOD_CYCLES` | 600 (2x: 300) | Abstand zwischen DataReady-Sektoren |

Echte Hardware ist deutlich langsamer (PSX-SPX misst Kommando-Pickup und
Antworten in Zehntausenden bis Hunderttausenden Zyklen; ein 1x-Sektor dauert
1/75 s = 451584 CPU-Zyklen). Nächster Sektor wartet im Modell auf das
DataReady-Ack und wird danach um eine Modell-Sektorperiode auseinandergezogen;
kein 8-Sektor-Ring, kein Buffer-Overrun/Skipping. Weitere Grenzen:
EDC/ECC werden nicht geprüft (Dummy-Zero in Test-Images), kein DMA3 (bleibt
DMA-Stub), kein Subchannel-Q, keine Multisession/Shell/Door/Focus/Spin-up,
keine HC05-Firmware-Timing/Quirks, Test-20h-Antwort fest `99h,02h,01h,C3h`
(PSone/late vC3-Modellwert), kein Kopierschutz/SCEx/Lizenzprüfung, 16/32-Bit-
MMIO als Little-Endian-Byte-Split modelliert (32-Bit-HSTS wiederholt HSTS,
RDDATA-Read16/32 verbraucht 2/4 Bytes), CLRINT-Bitweise-Löschung und CHPRST
ohne HC05-Reboot-Delay. Alles steht in `CDROM_NOT_MODELLED`.

### Runde-40-Annahmen mit Quellen geprüft

| R40-Annahme | Befund (Quelle) | R41-Umsetzung |
|---|---|---|
| Dotclock-Teiler 11/7 | **Falsch als Timer-Dotclock.** 11/7 = alter Video-/CPU-Takt 53,2224/33,8688 MHz. Timer0-Dotclock ist Video-Takt / N mit N = 10/8/7/5/4 für 256/320/368/512/640 px; nominal NTSC 53,693175/33,8688 MHz = 715909/451584, also ~6,30/5,05/4,42/3,16/2,53 CPU-Zyklen pro Dot (PSX-SPX „Timers“/„GPU Video Timings“, psx.wiki `tests/timers2`). | `DOT_CLOCK_VIDEO_NUMERATOR=715909`, `DOT_CLOCK_VIDEO_DENOMINATOR=451584`, `DOT_CLOCK_DIVIDER_BY_WIDTH`, `PsxTimers.setDotClockWidth()`; Default 320 px (N=8), `PsxSystem.step()` folgt der GPU-Breite (GP1(08h)); PAL 53,203425 MHz, Phase und GPU-Timing bleiben Modellgrenzen; Test prüft alle fünf Breiten und dass 7 Zyklen 1 statt 11 Dots geben. |
| HBlank 2154 CPU-Zyklen | **Nicht exakt belegt, Modellwert.** Nominal NTSC ~2152,5 CPU-Zyklen (63,56 µs); psx.wiki-Messungen 2143–2154, 2154 ist eine gemessene Obergrenze; 2142 nirgends belegt. | `HBLANK_PERIOD_CPU_CYCLES=2154` bleibt als benannter Modellwert für stabile R40-Goldens; `TIMER_NOT_MODELLED`/README benennen nominal ~2152,5 und fehlende GPU-Phasensynchronität. |
| Pulsweite 2 Timer-Eingangstakte | **Nicht belegt, Modellwert.** PSX-SPX sagt nur „a few clock cycles“ ohne Zahl; psx.wiki-Polltest (236/4000 Low-Polls bei Target 30) liefert keine Breite. | `TIMER_PULSE_TICKS=2` bleibt als Modellwert (`TIMER_PULSE_MODEL_NOTE`); Tests dokumentieren ihn. |
| Pad-/ACK-Timing 100 Zyklen | **Delay ist Modellwert, Puls ist gestützt.** PSX-SPX: Kernel ignoriert /ACK in den ersten 2–3 µs (~68–100 Zyklen), Controller-/ACK-low „around 100 clk cycles“, gemessen 90–152; tatsächlicher /ACK-Abfall gemessen ~1613–1755 Zyklen nach JOY_DATA-Write, Byte-Transfer ~1194–1226 Zyklen (SCK 250 kHz). | `SIO_ACK_DELAY_CYCLES=100` bleibt als Modellwert (nicht Hardware-Delay), `SIO_ACK_PULSE_CYCLES=100` als empirisch gestützter Modellwert; `Sio.js`-Header und `SIO_NOT_MODELLED` präzisiert, Bit-Timing/BAUD weiter nicht modelliert, R40-Tests/Goldens unverändert. |

### Test-Image und Testprogramme

`tools/psx-cd-images.js` erzeugt `tests/psx/images/polycore-r41-cd.img`
(211680 Byte = 90 × 2352, SHA-256
`02fe742133a097efdd7e489c4a7715cfee293de8dd1b5292b5b8ee735e0d6413`):
Track 1 Data LBA 0–74 (Mode 1 LBA 0/1; Mode 2 Form 1 file1/ch1,2 LBA 2/3;
Form 2 file2/ch1,2 LBA 4/5; Form 2 Realtime XA file3/ch1 Submode `64h`
Coding `01h` LBA 6; Form 1 file3/ch1 LBA 7; Filler LBA 8–74), Track 2 Audio
LBA 75–89, Lead-out LBA 90 (MSF `00:03:15`); GetTN `01 02`, GetTD(1)
`00:02`, GetTD(2) `00:03`, GetTD(0) `00:03`. Header exakt BCD/MSF, Payloads
synthetisch, EDC/ECC Dummy-Null; Manifest `round41ImageManifest()` exportiert
je Sektor Metadaten. Das Image wird aus dem Generator geprüft (Byte-Identität,
SHA-256, ungültige Größe/Sync/Mode als Negativtests).

| Programm (`tests/psx/programs/`) | Inhalt | SHA-256 Framebuffer 320×240 RGB888 | SHA-256 Sektordaten in RAM |
|---|---|---|---|
| `cdrom-commands.hex` | 25 Antworten über IRQ2-Handler (Init, Getstat, Test 20h, Getparam/Setmode/Setfilter, GetTN/GetTD, Mute/Demute, Setloc/SeekL/GetlocL/GetlocP, GetID, Stop, Getstat), Init- und Seek-/GetID-/Stop-Zweitantworten nach Ack | `737799a98c853ecb30d3c006c99a61f27e320ddf4264eb3a6f753e53f087159a` | – |
| `cdrom-read-mode1.hex` | Setmode 00h, LBA0 als 2048 Byte nach `0x80030000`, 2 DataReady-IRQs (LBA0/LBA1), Pause; `0x8001F040`-Log = Typ+Antwortbytes | `1b81416b803310f75db557bd9999a7a0421d75ab997d8690cfbd4a512113db7b` | `5f46085c110c39d1812c86f74cf77c15c131ac5e0afade5d9fbe74b0764e7dad` (2048 Byte LBA0) |
| `cdrom-read-form2-whole.hex` | Form2 2328 (LBA4) nach `0x80030000`; Whole 2340 (LBA2) nach `0x80031000` inkl. Header/Subheader-Log `0x8001F020/24` (`0x02020200`/`0x00080101`); XA-Filter 08h + Setfilter 3,2: LBA6 verworfen, LBA7 nach `0x80032000`; je Pause | `85c6f9e0518a8a8f30064aec9403770ecf60bf0c151bdb1ee9bedbe1fd105f96` | `cf332008039eb4dc83f51e3c610b4f4142376d19b7e2fa26a3bdf7ec202260cc` (2328 LBA4), `3493de6e38b090ece27c4feced56ef4cd1cee3ab21ab1837fb9ea44bde171f29` (2340 LBA2), `28db4f55d5e3ffc06f7858f40796e14b336eb0ec035b93cb6f64d69bb53bf1d6` (2048 LBA7) |
| `cdrom-error-paths.hex` | Unbekanntes Kommando, falsche Parameterzahlen, ungültige BCD-Felder, Seek hinter Disc (`06h,10h`), SeekL/ReadN auf Audio ohne CDDA (`06h,04h`), GetlocL ohne Datensektor (`03h,80h`), ungültiges GetTD, Stop + Getstat | `e9f60ffd764f3eb80589b569471a927bb4480076c12d48078703dcc4ebde73f8` | – |

Die Programme nutzen den IRQ2-Handler bei `0x80000080` (löscht nur
`I_STAT.2`, zählt IRQs in `0x8001F000`), Main bei `0x80000200`, Log ab
`0x8001F040` (je Antwort HINTSTS-Typbyte + RESULT-Bytes, exakt gleich der
`responseHistory`), Marker `600Dh` bei `0x8001F004`, Vollbild-GP0-Fill aus
IRQ-Anzahl/Loglänge. Zusätzliche Negativläufe: `cdrom-read-mode1.hex` mit
altertem Image-Byte liefert andere RAM-Daten (Hash
`b791f3eff7d4ec562480c1e3eee6c9a3298f17432939a581ac8903c06663c537`) bei
gleichem Framebuffer; `cdrom-commands.hex` mit Mode1-Metadaten liefert
GetID-Typbyte `00h` und anderes Log; Einheitstests decken No-Disc, Audio-Disc,
Busy-Write-Sperre, falsche BCD-Werte, Filterkombinationen, CDDA-Fehler, DataEnd,
FIFO-Overread/BFRD-Kanten und ungültige Images ab.

### Tests und Prüfungen

33 neue Tests (25 `cdrom.test.js`, 7 `round41-programs.test.js`, 1 neuer
Systemtest für CD-ROM-IRQ2/Dotclock; dazu angepasste Timer-/SIO-/System-
Tests), insgesamt **134/134 PSX-Tests grün**.

| Prüfung | Ergebnis |
|---|---|
| PSX-Tests (`node --test tests/psx/*.test.js`) | 134/134 grün |
| Root `npm test` | 1363 Tests, 1363 grün, 0 Fehler (597,6 s) |
| `npm run compat -- tests/roms` | 136/136 OK, 0 FAIL, 0 UNSUPPORTED (113 NES 392,2 s, langsamste `polycore-mmc5-savestate.nes` 8809,6 ms; 23 SMS/GG 35,4 s, langsamste `sms/polycore-r35-sms-savestate.sms` 3015,1 ms) |
| `npm run roms:check` | 237 Dateien = 237 Katalog-Einträge (113 NES, 83 GB, 23 SMS/GG, 18 PSX), 0 fehlend, 0 überzählig; 4 kern-eigene R41-Programme von der unveränderten Frontend-Prüfung ausgenommen |
| `npm run build` | 441 Dateien, 57484.8 KiB in `dist/` |
| `npm run bench` | 113 ROMs / 33.900 Frames, 317681,4 ms, 106,7 FPS, P95 16,2 ms; 89/89 referenzierte ROMs innerhalb 35 %, 0 langsamer, 24 ohne Referenz |

## Runde 42: Sound Processing Unit (SPU)

Basis auf `main`: `4f5702f` (Game-Boy-Runde 36, davor PSX-Runde 41 `1568d2c`).
Geändert wurden `systems/psx/` (neu `Spu.js`; erweitert `System.js`,
`index.js`, `tools/psx-test-bins.js`, `README.md`), `tests/psx/` (neu
`spu.test.js`, `round42-programs.test.js`, sieben `programs/spu-*.hex`;
erweitert `system.test.js`) und `scripts/check-rom-catalog.mjs` (die externe
Frontend-Katalogprüfung nimmt die sieben kern-eigenen R42-Programme über
`SPU_ONLY_TEST_PROGRAMS` aus, weiter 241 = 241, 22 PSX/17 Programme).
`systems/nes/`, `systems/gb/`, `systems/sms/`, `frontend/`, `debugger/`,
`tests/roms/` und `tests/psx/bins/` blieben unberührt. Kein BIOS, keine
fremden Spiele, keine neuen Abhängigkeiten.

### Quellen

- PSX-SPX (Nocash): <https://psx-spx.consoledev.net/soundprocessingunitspu/>
  (Register `1F801C00h` ff., Stimmen, ADPCM, ADSR, Sweep, KON/KOFF, Noise,
  Pitch-Modulation, Reverb-Presets und -Work-Area, IRQ9, Transfer-FIFO) und
  <https://psx-spx.consoledev.net/spurammap/> (SPU-RAM, Capture-Puffer,
  ADPCM-Blocklayout).
- Hardware-Gegenprobe: psx.wiki-SPU-/ADSR-Tests (u. a. Release-Trace
  `3FFFh -> FFFFh -> 0000h`), PSX-SPX-Envelope-Traces.
- Vergleichsimplementierungen nur als Abgleich und Quelle der markierten
  Modellwerte: DuckStation `src/core/spu.cpp` (Gaussian-Tabelle, ADPCM-Decode,
  Envelope-/Sweep-Formeln, Key-On-Delay, Reverb-FIR/Polyphasen-/IIR-Netzwerk,
  `ReverbMemoryAddress`), Octoshock und PCSX-Redux. Maßgeblich für Register-
  und Hardwareverhalten sind PSX-SPX und die psx.wiki-Tests.
- Alle offenen Grenzen sind zusätzlich als `SPU_NOT_MODELLED` exportiert und
  in `Spu.js`/`README.md` kommentiert.

### Belegt umgesetzt

- **Register/Ports:** 24 Stimmen × 8 Register (`0x1F801C00`–`0x1F801D7E`),
  globale Register `0x1F801D80`–`0x1F801D9F` (MVOLL/R, EVOLL/R, KON/KOFF,
  PMON, NON, EON, ENDX, ESA), `0x1F801DA0`–`0x1F801DB6` (Unused, IRQA, TSA,
  DATA, SPUCNT, RAM_CTRL, STATX, AVOL/BVOL, aktuelle MVOLL/R), Reverb
  `0x1F801DC0`–`0x1F801DFF`; aktuelle Stimmlautstärken `0x1F801E00`–
  `0x1F801E5E`, Reserved `0x1F801E60`–`0x1F801E7E`, ab `0x1F801E80` liest
  `FFFFh`. 8-/16-/32-Bit-Zugriffe über den Bus: 32 Bit = zwei 16-Bit-Zugriffe,
  8-Bit-Write auf gerader Adresse setzt das obere Byte auf 0.
- **Transfer/SPU-RAM:** TSA × 8 als Byte-Adresse, DATA-FIFO mit 32 Halfwords
  (33. Write wird verworfen und in `fifoOverflowCount` gezählt), ManualWrite,
  DMAwrite, DMAread, `STATX` Transfer-Busy/DMA-Request/DMA-Read-Request,
  TSA-Readback, Block-/IRQ-Trigger beim Transfer. Stoppen im ManualWrite-Modus
  verwirft ein noch nicht übertragenes FIFO, Stoppen im DMAwrite-Modus
  flusht es (DuckStation-Modell).
- **ADPCM/Gaussian:** 16-Byte-Blöcke, 4 Filter (`+60/-52`, `+115/-48`,
  `+98/-55`, `+122/-60`), Shift 0–12, reservierte Shifts 13–15 wie Shift 9;
  Decode-Formel wie PSX-SPX/DuckStation inkl. Clamp auf 16 Bit und
  letzten zwei Samples; Gaussian-Interpolation mit 512er-Tabelle, 3 Samples
  History, `sum >> 15`.
- **Hüllkurven/Sweep:** Attack linear/exponentiell (ab `6000h` verlangsamt),
  Decay exponentiell auf `(Sustain-Level+1)*800h`, Sustain linear/exponentiell
  in beide Richtungen (Rate `7Fh` friert), Release linear/exponentiell;
  Counter-Takt alle 2 Samples (`counter += 8000h`); Attack klemmt auf `7FFFh`
  und wechselt in Decay; Release-Unterlauf zeigt `FFFFh` für genau einen Tick
  und danach `0000h`; Sweep mit Direction/Exponential/Phase-Invert und
  `pendingDirect`-Übernahme im nächsten Sample.
- **Key On/Off, Loop, ENDX:** Key On setzt `ENVX=0`, `currentAddress=SSA`,
  Counter auf `3<<12` (4-Sample-Fenster), Key-On-Delay 4 Samples, Phase
  Attack; Key On auf laufender Stimme startet neu und löscht ENDX; Key Off
  wechselt in Release; KON/KOFF werden alle 2 Samples gelatcht; Blockflags
  Loop-Start (LSAX), Loop-End (ENDX), Loop-Repeat (Sprung auf LSAX) und
  End+Mute (Stimme aus, außer im Noise-Modus); negative/ungültige Sample-
  Bereiche und ENDX-Bits pro Stimme.
- **Noise/Pitch:** 16-Bit-LFSR mit `level = (level<<1) | parity` und
  `parity = bit15^bit12^bit11^bit10^1`, Step `4..7`, Shift 8–15 mit Reload
  `20000h >> shift` wie PSX-SPX; Noise-Stimme ignoriert ADPCM/Pitch und
  nutzt denselben LFSR; Pitch-Modulation `step = (pitch * (prevVol+8000h))
  >> 15` für Stimmen 1–23 (Bit 0 ignoriert), Pitch-Cap `3FFFh`.
- **Reverb:** alle zehn PSX-SPX-Presets (Room, Studio Small, Studio Medium,
  Studio Large, Hall, Half Echo, Space Echo, Chaos Echo, Delay, Off) mit
  ihren 32 Registerwerten und ESA; Preset „Off“ setzt ESA `FFFEh`;
  `getReverbPresetName()` prüft Register und ESA (`Custom` sonst);
  ESA-basierte Work-Area (`reverbWorkAreaSize`, `reverbBaseByteAddress`),
  Schreibzugriffe bleiben in der Work-Area; 39-Tap-FIR-Downsample,
  20-Tap-Polyphasen-Upsample, IIR-/Comb-/Allpass-Zweige und
  `ReverbMemoryAddress`-Adressierung; `EON`/`EVOLL`/`EVOLR`/Master-Bit und
  Mute steuern den Send/Rückweg.
- **Mischung/Ausgabe:** Stimmen- und Hauptlautstärke als 15-Bit-Direktwert
  bzw. Sweep, Summierung mit Clipping, Mute-Bit (`SPUCNT` Bit 14 = Unmute),
  Stereo-Callback (`setSamplesCallback`), Export-Queue mit Limit
  (`outputQueueLimit`, `droppedOutputSamples`), `drainSamples()`,
  `renderFrames(n)`, `flushSamples()`; AVOL/BVOL werden gespeichert, aber
  als Stille gemischt.
- **IRQ9:** IRQA in Block-Einheiten (× 8 Byte); Stimmen-Blockstart oder
  `+8 Byte` setzt `STATX.IRQ9`; SPUCNT Bit 6 aktiviert, Löschen von Bit 6
  quittiert Flag und Leitung; IRQA-/TSA-Writes lösen einen verspäteten
  RAM-IRQ aus, wenn die Adresse passt; Leitung über `onIrqLine` an
  `PsxSystem`/INTC-Quelle 9.
- **Save-State:** `PsxSpu.saveState()` → `{system:'PSX', block:'spu',
  version:1, state:{...}}` mit allen SPU-Feldern (RAM base64, Zähler, FIFO,
  Lautstärken/Sweeps, Register, Noise, Reverb, Down-/Upsample-Puffer,
  Capture-Position und allen 24 Stimmen inkl. Envelope/Counter/Flags);
  `loadState()` akzeptiert den versionierten Block, Rohobjekte und alte
  States ohne Version/Block inkl. Legacy-Aliase (`spuRam`, `spuControl/attr`,
  `irqa`, `tsa`, `ramCtrl`, `mainVolume`, `voiceRegisters/voiceRegs`,
  `pmon/non/eon/endx`, `flags`, `mBase/esa`, `reverbRegs`) und wirft bei
  Version > 1 oder falschem Block. `PsxSystem.saveState()` →
  `{system:'PSX', version:1, blocks:{cpu, spu}}`; `loadState()` lädt beide
  Blöcke, akzeptiert alte CPU-only-States und setzt die SPU dann zurück.

### Modellwerte und offene Grenzen (nicht hardware-/zyklusbelegt)

| Bereich | Umgesetzter Modellwert | Quelle/Begründung |
|---|---|---|
| Gaussian-Interpolation | Exakte 512er-Tabelle und 4-Tap-Formel mit 3 Samples History und `sum >> 15`; Startfenster `counter=3<<12`; keine Hardware-Messung der Rundung/Term-Reihenfolge | Tabelle/Formel aus PSX-SPX-/DuckStation-Referenz (`SPU_GAUSSIAN_TABLE`), gegen DuckStation geprüft; Interpolation ist damit ein **Referenzmodell**, kein gemessener Hardwarewert |
| Reverb-Koeffizienten und Signalverarbeitung | 10 Preset-Registersätze aus PSX-SPX; FIR-39-Tap-Downsample, 20-Tap-Polyphasen-Upsample, IIR-/Comb-/Allpass-Formeln, `>>14`/`>>15`, `-8000h`-Negierung und Work-Area-Wrap als DuckStation-Nachbildung | Presetwerte: PSX-SPX; Filter-/Netzwerkdetails: DuckStation `spu.cpp`/Octoshock, **nicht** auf echter Hardware verifiziert (u. a. `SPU_REVERB_UPSAMPLE_COEFFICIENTS` exportiert) |
| Transfer-Timing | 32 CPU-Zyklen pro Halfword, FIFO-Busy/DMA-Request-Bitverhalten, ManualWrite-Stop verwirft FIFO, DMAwrite-Stop flusht | PSX-SPX/DuckStation-Modell; echte Transferdauer und Busarbitration nicht gemessen |
| Sample-/Envelope-Takt | 768 CPU-Zyklen pro 44,1-kHz-Sample (nominal NTSC 33,8688 MHz / 44100 = exakt 768); alle 2 Samples Envelope-/Sweep-Tick; KON/KOFF-Latch alle 2 Samples; Key-On-Delay 4 Samples; Reverb-Down-/Upsample alle 2 Samples | NTSC-Nominaltakt aus PSX-SPX; PAL-Takt, Sample-Jitter und CPU-Stall-Kopplung nicht modelliert; Timingwerte aus DuckStation/Hardwaretests |
| ADPCM | Filter-/Shift-Tabelle nach PSX-SPX/DuckStation; reservierte Shifts 13–15 wie Shift 9; Decode mit 16-Bit-Clamp | PSX-SPX/psx.wiki/DuckStation; keine Messung der Rundung bei Filter-Sättigung |
| Rausch-LFSR/Pitch | Parity-Formel und Timer-Reload nach PSX-SPX; Pitch-Modulationsfaktor `(prevVol+8000h)>>15`; Pitch-Cap `3FFFh`; Noise nutzt denselben LFSR | PSX-SPX/DuckStation-Modell; genaue Phase des Noise-Timers beim Key On nicht hardwaregemessen |
| IRQ9 | Stimmen-IRQ bei Blockstart oder `+8 Byte`, später RAM-IRQ bei IRQA-/TSA-Write; `STATX.IRQ9`/SPUCNT-Bit-6-Acknowledge | PSX-SPX/DuckStation; keine Reverb-IRQs, kein IRQ bei jedem beliebigen RAM-Zugriff |
| Nicht modelliert | DMA-Kanal 4 nicht angebunden (DMA read/write nur über DATA-FIFO), CD-/Extern-Audio nur Register (Stille), `RAM_CTRL` nur gespeichert, Reverb-IRQs nicht modelliert, kein echtes PAL-Timing, keine Bus-Stalls | dokumentiert in `Spu.js`/`SPU_NOT_MODELLED` |

### Testprogramme und Golden-Hashes

Die sieben R42-Programme liegen in `tests/psx/programs/` und werden von
`tools/psx-test-bins.js` erzeugt (Layout: Sprung bei `0x80000000`, optionaler
IRQ9-Handler bei `0x80000080`, Main bei `0x80000200`, Log bei `0x8001F000`,
Marker `600Dh` bei Log+4, Pass-Maske bei Log+0, Stack `0x8001E000`; ADPCM-
Blöcke werden über TSA/DATA in SPU-RAM geladen). Jedes Programm prüft seine
Erwartungen im Programm selbst (Pass-Maske; Negativchecks: unkeyed Voice,
End+Mute, NON nur für Voice 1, Reverb ohne EVOL/Master, Masken-IRQ, FIFO-
Overflow usw.) und hinterlässt eine laufende Stimme bzw. einen Reverb-Tail
für die Audio-Goldens. Zusätzlich prüft `round42-programs.test.js` die
Framebuffer-, Farb- und Audio-Hashes, Logwerte, SPU-RAM-Inhalte und
Negativläufe in JavaScript.

| Programm (`tests/psx/programs/`) | Inhalt | Pass-Maske | Farbe | SHA-256 Framebuffer 320×240 RGB888 | SHA-256 Audio (300 Stereo-Frames, Int16 LE) |
|---|---|---|---|---|---|
| `spu-adsr.hex` | KON, Attack `3800/7000/7FFF`, Decay/Sustain `3FFF`, KOFF-Release `FFFF -> 0000`, unkeyed Voice 1 = 0; danach laufender Ton | `3FFh` | `0000ff` | `c8b61573c306fd1993819f64f5204fe62b3d885b7ad7e27a07362edd577bf37a` | `5858d42f2086f352ba45d74e1a346f1c2afce9ecb6cd2586a89b8d3a110a2e99` |
| `spu-loop.hex` | Loop Repeat auf LSAX `0400h`, End+Mute Voice 1 (`0402h`), ENDX `0003h`, Loop-Stimme bleibt `3FFFh`, unkeyed Voice 2 = 0 | `0FFh` | `0018ff` | `aecef8596d9ab284c3b903cf882edec9855401dc7c6e0e85d07500e3adb37dea` | `1a5823a40185e91d7f1b3ac4df971daad08f4c99f4fb73c79704a3898aa4e9c6` |
| `spu-noise.hex` | NON0 `0002h`, ENDX `000Ah`, Noise Voice 1 vs. ADPCM Voice 3, Capture-Vergleich (LFSR vs. konstanter ADPCM-Sample) | `07Fh` | `5a107b` | `d58961e7d4a41d33f1566ba112432870176e461d80ea0be9721f695be1ee979a` | `5445008937c1c8c85f73de6c5c7bb9e1bdd85c71b6151851c178c6d5fe3160de` |
| `spu-pitch.hex` | PITCH0 `1000h`, PMON0 `0002h`, ENDX `000Bh`, modulierte Voice 1 vs. unmodulierte Voice 3 (Capture unterschiedlich) | `07Fh` | `10007b` | `65ad0ffd6cf2cbb143af676058eb03aaf1657dc3fb37a57d7985c80716bcd2cd` | `36ea49bc47cba1b74dceb50368292330769615c7b6ac94d5769469be5f1887db` |
| `spu-reverb.hex` | Hall-Preset (ESA `EA44h`, alle 32 Reverb-Register), Ende+Mute, ESA-/EVOLL-/EVOL-Bitreadback, Work-Area-Grenzen | `1FFh` | `0008ff` | `58896a24879ef80e43b8c162378cc50674274964a0923d5cdbc32adbbe3cea38` | `d90f76f47d1b91aa02d8fa458167a1f43e39f96c7c0ac1acb2fa009e53e4e70e` |
| `spu-transfer.hex` | ManualWrite 40 Writes (32 gespeichert, 8 Overflow), DMAwrite, DMAread, STATX-Busy/DMA-Request, TSA-Readback, RAM-Vergleich `2800h/3000h/3200h`, danach Block `3800h` | `3FFh` | `0094ff` | `c57e671eafedcbe84f663b28a6a8699c0e9c5033f7a9cfd83d468d6a602854ab` | `0b28457ec3253eef5f074bac86f331ca9d9c53c74caadd39c07e6de8b0c0cbaa` |
| `spu-irq.hex` | IRQA=`0400h`, IRQ9-Handler bei `0x80000080` zählt genau einmal, löscht SPUCNT-Bit 6 und I_STAT.9, verspäteter maskierter RAM-IRQ (`TSA=IRQA`) setzt STATX.IRQ9/I_STAT.9 ohne zweiten Handler | `3FFh` | `4208ff` | `c2ffa089be17e9e379aafff82eda7680e2003c35adf942b66b89bc7e6e37f56e` | `40186c1573b82843e89123568416463ed80ec7c83d6df515d7ef777af9f02974` |

Der Framebuffer-Hash ist SHA-256 über den 320×240-RGB888-Framebuffer
(230400 Byte), die Farbe ist der GP0-Fillwert (GPU-Fill quantisiert auf
15 Bit; die Finish-Farbe faltet die unteren 5 Bits von Log+8/Log+C in die
sichtbaren Bits, damit alle sieben Programme unterscheidbar bleiben). Der
Audio-Hash ist SHA-256 über 300 Stereo-Frames (600 Int16-Werte, little-endian)
nach `drainSamples()` und `spu.renderFrames(300)`; bei `spu-reverb.hex` wird
vorher `spu.tick(1900 * 768)` als Warmup getickt und geleert, weil der
Hall-Echo-Zug erst ~2000 Frames nach dem Stimmenende hörbar wird (Room-Burst
schon ab ~1855 Frames); ohne Warmup sind die ersten 300 Frames still, was
der Negativtest prüft. Alle sieben Framebuffer- und Audio-Hashes sind
verschieden. Negativläufe in `round42-programs.test.js`: Reverb ohne Warmup
= Stille, EVOL=0 = Stille, Reverb schreibt nichts unterhalb ESA `75220h`
(192 Bytes in der Work-Area berührt), Loop-/ADSR-Audio unterscheiden sich,
Noise-/ADPCM-Captures unterscheiden sich und der maskierte IRQ erhöht
`irqCount` nicht.

### Tests und Prüfungen

Neu: 17 Tests in `tests/psx/spu.test.js` und 10 Tests in
`tests/psx/round42-programs.test.js`; angepasst wurde `system.test.js`
(SPU-Busregion und Main-Volume-Zugriff). Insgesamt **161/161 PSX-Tests grün**.

| Prüfung | Ergebnis |
|---|---|
| PSX-Tests (`node --test tests/psx/*.test.js`) | 161/161 grün (5,9 s) |
| `npm run roms:check` | 241 Dateien = 241 Katalog-Einträge (113 NES, 83 GB, 23 SMS/GG, 22 PSX), 0 fehlend, 0 überzählig; 7 kern-eigene R42-Programme über `SPU_ONLY_TEST_PROGRAMS` von der unveränderten Frontend-Prüfung ausgenommen |
| `npm run build` | 449 Dateien, 57737.5 KiB in `dist/` |
| Root `npm test` | 1395 Tests, 1395 grün, 0 Fehler (740,5 s; parallel zu `compat` gelaufen, daher längere Laufzeit als R41) |
| `npm run compat -- tests/roms` | 136/136 OK, 0 FAIL, 0 UNSUPPORTED (113 NES 765,2 s, langsamste `polycore-example.nes` 14115,5 ms; 23 SMS/GG 92,1 s, langsamste `sms/polycore-r35-vdp-vram-latch.sms` 6143,9 ms; parallel zu `npm test`) |
| `npm run bench` | 2 Läufe auf deutlich lauter VM (Exit 1): Lauf 1 113 ROMs / 33.900 Frames, 378,4 s, 89,6 FPS, P95 23,9 ms, 88/89 Referenzen innerhalb 35 % (`polycore-mmc4.nes` 57,2 FPS < 60,6 FPS); Lauf 2 541,4 s, 62,6 FPS, P95 34,3 ms, 84/89 innerhalb 35 % (5 ROMs langsamer). Referenz R41: 317,7 s, 106,7 FPS, 89/89; NES-Code in R42 unverändert, daher VM-/Nachbarlast, kein SPU-Effekt |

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
