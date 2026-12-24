# PolyCore – PlayStation 1 (`systems/psx/`)

Dieser Ordner ist der Grundstein für die PlayStation-1-Unterstützung. Runde 38
legte CPU, Speicherkarte/Bus-Stub und den eigenen Test-Binär-Bau an; Runde 39
erweiterte den Kern um GPU (`Gpu.js`) und DMA (`Dma.js`); Runde 40 ergänzt
Timer (`Timers.js`), Interrupt-Controller (`Interrupt.js`), Controller-Ports
(`Pads.js`), SIO0/SIO1 (`Sio.js`) und die Systemverdrahtung (`System.js`). Es
gibt **kein BIOS, kein CD-Image, keine fremden Dateien** und keine fremden
Texturen.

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

### Interrupt-Controller (`Interrupt.js`, Runde 40)

- I_STAT (`0x1F801070`) und I_MASK (`0x1F801074`), Bits 0–10 gültig
  (`0x7FF`), Bits 11–15 immer 0. I_STAT ist edge-getriggert; Schreiben auf
  I_STAT: **0 löscht, 1 = keine Änderung** (`iStat &= value`), Schreiben auf
  I_MASK: **1 aktiviert, 0 deaktiviert**.
- `(I_STAT & I_MASK) != 0` treibt `R3000A.setInterruptLines(0x04)` →
  Cause.IP2 (Bit 10); die Exception braucht zusätzlich Status.IM2 und
  Status.IEc. Quellen: PSX-SPX „Interrupts“; Testfälle in beide Richtungen in
  `interrupt.test.js` und `intc-ack.hex`.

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

### Systemverdrahtung (`System.js`, Runde 40)

- `PsxSystem` verbindet Bus, R3000A, GPU, DMA, Timer, INTC, Pads und SIO:
  Timer-IRQs → INTC-Bits 4/5/6, SIO-/ACK-IRQ → Bit 7, DMA-`irqLine` → Bit 3;
  INTC → Cause.IP2 → Exception-Vektor `0x80000080` und RFE zurück.
- `step()` führt eine CPU-Instruktion aus und tickt Timer/SIO um die
  verbrauchten CPU-Zyklen (jede Instruktion derzeit 1 Zyklus).

### Eigener Hex-Assembler und Test-Binaries (`tools/`)

- `tools/asm-mips.js`: Zwei-Pass-MIPS-I-Assembler für die hier genutzten
  Befehle, Labels, `.org`, `.word`, `.equ` und Pseudo-Befehle (`nop`, `move`,
  `li`, `la`, `b`, `bal`). Ausgabe: `@Origin` plus 8-stellige Hex-Wörter,
  `#`/`;`-Kommentare. `assembleMips`, `parseHex`, `formatHex`.
- `tools/psx-test-bins.js` erzeugt `tests/psx/bins/*.hex` vollständig aus
  eigenem Quelltext: `alu.hex`, `branches.hex`, `loaddelay.hex`, `muldiv.hex`
  und `exceptions.hex` (Handler bei `0x80000080`, Main bei `0x80000100`,
  Log bei `0x80000200`). Zusätzlich erzeugt es die neun Runde-39-Programme und
  die vier Runde-40-Programme in `tests/psx/programs/*.hex` (eigener,
  synthetischer Hex-/Kommandoinhalt, keine fremden Texturen/Spiele).
- Tests unter `tests/psx/` prüfen CPU-Befehle, Delay-Slots, Exceptions,
  Speicherkarte/Bus-Stub, die Binaries selbst sowie GPU, DMA, Timer, INTC,
  Controller/SIO, Systemverdrahtung, die neun Runde-39- und die vier
  Runde-40-Programme.

## Noch nicht gebaut

Nach Runde 40 sind Timer, INTC, Controller-Ports (digitales Pad) und SIO0
vorhanden. Der verbleibende Rest sind **CD-ROM, SPU, GTE, MMU/TLB, Cache und
BIOS/HLE** sowie CD-Images, ein vollständiger PSX-Save-State und echte
Zyklusgenauigkeit. GPU und DMA sind Grundstein (Runde 39), Timer/SIO-Timing
ist modelliert (Runde 40), aber nicht zyklusgenau. Nichts darüber hinaus ist
implementiert oder zugesagt.

## Verbleibender Rest (Plan nach Runde 40)

- **CD-ROM:** Register-/FIFO-Modell (`0x1F801800`–`0x1F801803`) mit
  Kommando-/Antwort-FIFOs, Statusbits und IRQ2; Disc-Image-Leser später
  separat. Kein BIOS, kein fremdes Image, nur synthetische Testdaten.
- **SPU:** Registermodell für 24 ADPCM-Stimmen, Haupt-/Reverb-Lautstärken,
  RAM-Transfer (`0x1F801C00`–`0x1F801DFF`), später Sample-Takt und Mischung;
  zuerst Register/RAM testen, danach ADPCM und Ton.
- **GTE (COP2):** 64-Bit-Akkumulator, 3D-Vektor-/Projektions-/Lichtbefehle und
  Datenregister; eigener Test-Binärsatz, noch nicht begonnen.
- **MMU/TLB:** KUSEG/KSEG2-Übersetzung, 32 TLB-Einträge, CP0-Register 0–7,
  TLB-Exceptions; der Bus bildet derzeit alles direkt auf 29 Bit ab.
- **Cache:** Instruction-/Data-Cache (1 KiB I-Cache, 1 KiB D-Cache), Tag-/
  Dirty-/Valid-Bits, Isolate-/Scratchpad (`0x1F800000`, 1 KiB) und Cache-
  Kontrollbefehle; aktuell gibt es keinen Cache und kein Scratchpad.
- **BIOS/HLE:** Boot-ROM-Ersatz nur aus freier, eigener HLE-Quelle oder einer
  lizenzierten BIOS-Datei; kein BIOS im Repository. Dazu Kernel-/A0-/B0-/
  C0-HLE-Tabellen und Boot-Ablauf.
- **Weitere Ausbaupunkte:** GPU-IRQ1/VBlank-Quelle, FIFO-/Bus-Timing,
  exakte CPU-Zykluskosten, VBlank-Timer-Sync für T0/T1, Speicherkarten- und
  Analog-Pad-Protokolle, SIO1-Linkkabel, vollständiger Save-State.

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

- **Timer-Timing:** Dotclock 11/7 pro CPU-Zyklus, HBlank alle 2154 CPU-Zyklen
  (GPU nicht zyklusgenau); Pulsweite 2 Timer-Eingangstakte; MODE-Reset hält 0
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
