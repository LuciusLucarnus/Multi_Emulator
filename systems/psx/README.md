# PolyCore – PlayStation 1 (`systems/psx/`)

Dieser Ordner ist der Grundstein für die PlayStation-1-Unterstützung. Runde 38
legt ausschließlich CPU, Speicherkarte/Bus-Stub und den eigenen Test-Binär-Bau
an. Es gibt **kein BIOS, kein CD-Image, keine fremden Dateien** und noch keine
Peripheriegeräte.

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

### Eigener Hex-Assembler und Test-Binaries (`tools/`)

- `tools/asm-mips.js`: Zwei-Pass-MIPS-I-Assembler für die hier genutzten
  Befehle, Labels, `.org`, `.word`, `.equ` und Pseudo-Befehle (`nop`, `move`,
  `li`, `la`, `b`, `bal`). Ausgabe: `@Origin` plus 8-stellige Hex-Wörter,
  `#`/`;`-Kommentare. `assembleMips`, `parseHex`, `formatHex`.
- `tools/psx-test-bins.js` erzeugt `tests/psx/bins/*.hex` vollständig aus
  eigenem Quelltext: `alu.hex`, `branches.hex`, `loaddelay.hex`, `muldiv.hex`
  und `exceptions.hex` (Handler bei `0x80000080`, Main bei `0x80000100`,
  Log bei `0x80000200`).
- Tests unter `tests/psx/` prüfen CPU-Befehle, Delay-Slots, Exceptions,
  Speicherkarte/Bus-Stub und die Binaries selbst.

## Noch nicht gebaut

GPU, CD-ROM, SPU, Timer, DMA, Interrupt-Controller (INTC), Controller/Serial,
BIOS-HLE, TLB/MMU, GTE, Cache, CD-Image-Unterstützung und ein vollständiger
PSX-Save-State fehlen. Nichts davon ist in dieser Runde implementiert oder
zugesagt.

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

### GPU

- Interface: `read32/write32` auf GP0 (`0x1F801810`) und GP1
  (`0x1F801814`), FIFO-/DMA-Anbindung, `tick(cycles)`.
- Erster Umfang: GP1-Reset/Display-Modus, GP0-Fill/Draw-Mode/Clear, 15-Bit-
  Framebuffer in 1 MiB VRAM, VBlank-Timing; Ausgabe als RGB-Framebuffer.
- Danach: Texturen, Blending, Masken, Polygone/Linien/Sprite-Befehle.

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
3. GPU-Basis (GP0/GP1, VRAM, VBlank).
4. CD-ROM-Register/FIFO.
5. SPU-Register/RAM, danach Ton.
