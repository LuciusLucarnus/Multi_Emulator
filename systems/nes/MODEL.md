# PolyCore NES – Modellwerte und Timing (Runde 53)

Diese Liste sammelt NES-Timing- und Randfallwerte, die als benannte
Konstanten mit Quellenkommentar im Code stehen. Status `Modellwert/Annahme`
heißt: deterministisch gewählt, durch Quellen gestützt, aber nicht als exakte
Silizium-Messung belegt. Status `Quelle` heißt: Wert und Verhalten stehen so
im NESdev-Wiki bzw. in der genannten Referenz.

Quellen:

- NESdev Wiki, *APU Frame Counter* (`https://www.nesdev.org/wiki/APU_Frame_Counter`)
- NESdev Wiki, *APU Pulse*, *APU Triangle*, *APU Noise*, *APU Sweep*,
  *APU Status*, *APU DMC*, *DMC DMA*
- NESdev Wiki, *PPU registers*, *PPU OAM*, *PPU palettes*, *PPU rendering*
- MesenCE `NesPpu.cpp` und AccuracyCoin für die Konsistenz von Frame-IRQ-
  Fenster und Statusflags

## 1. APU-Timing (Runde 53)

Alle Konstanten stehen in `systems/nes/Apu.js` und werden über
`systems/nes/index.js` exportiert.

| Wert | Konstante | Wert | Quelle | Status |
| --- | --- | ---: | --- | --- |
| 4-Schritt-Sequenz | `FRAME_SEQUENCER_4_STEP` / `FRAME_SEQUENCER_4_STEP_PERIOD` | Takte 7457, 14913, 22371, 29829; Periode **29830** CPU-Zyklen | NESdev *APU Frame Counter*: Quarter-Frame bei 7457/14913/22371/29829, Half-Frame bei 14913/29829, Frame-IRQ bei 29829 | **Quelle** (NESdev) |
| 5-Schritt-Sequenz (Mode-Bit) | `FRAME_SEQUENCER_5_STEP` / `FRAME_SEQUENCER_5_STEP_PERIOD`, `APU_FRAME_COUNTER_MODE5_BIT` | Takte 7457, 14913, 22371, 37281; Periode **37282**; Bit 7 von `$4017`; kein Frame-IRQ | NESdev *APU Frame Counter*: Mode 1 überspringt den 29829-Slot und taktet Quarter+Half bei 37281; IRQ nur in Mode 0 | **Quelle** (NESdev); Immediate-Clock von Quarter+Half beim `$4017`-Write mit Bit 7 ist der dokumentierte Reset-Pfad |
| Interrupt-Inhibit | `APU_FRAME_COUNTER_IRQ_INHIBIT_BIT` | Bit 6 von `$4017`; löscht ein gesetztes Frame-IRQ-Flag sofort | NESdev *APU Frame Counter*: Bit 6 inhibiert den Frame-IRQ und löscht das Flag | **Quelle** (NESdev) |
| Reset-Verzögerung nach `$4017`-Write | `APU_FRAME_COUNTER_RESET_DELAY_EVEN_CYCLES` / `..._ODD_CYCLES` | **3** CPU-Zyklen bei geradem Write-Zyklus, **4** bei ungeradem | NESdev *APU Frame Counter*: Sequencer-Reset 3 oder 4 CPU-Zyklen nach dem Write abhängig von der APU-Zyklusparität; Anker ist der echte CPU-Write-Zyklus (`cpuCycleProvider`) | **Quelle** (NESdev) + **Modellwert/Annahme** für den Paritätsanker bei standalone Aufrufen ohne CPU |
| Frame-IRQ-Fenster | `APU_FRAME_IRQ_PRE_OFFSET_CYCLES` / `APU_FRAME_IRQ_POST_OFFSET_CYCLES` | Flag lesbar von Step-4−1 bis Step-4+1 (**29828–29830** im Power-on-Alignment); Post-Zyklus löscht bei Inhibit | NESdev *APU Frame Counter* (29828–29830); MesenCE/AccuracyCoin-Verhalten bei Inhibit (lesbar in den ersten zwei Zyklen, Post-Zyklus löscht) | **Modellwert/Annahme** (3-Zyklus-Fenster und Inhibit-Post-Clear aus Mesen/AccuracyCoin, nicht Silizium-gemessen) |
| Längen-Zähler-Halt | `APU_LENGTH_HALT_BIT` / `APU_TRIANGLE_LENGTH_CONTROL_BIT` | Bit 5 (`$20`) in `$4000/$4004/$400C` für Pulse 1/2 und Noise; Bit 7 (`$80`) in `$4008` für Triangle (Control-Flag, haltet den Längen-Zähler mit) | NESdev *APU Pulse*, *APU Noise*, *APU Triangle*: Length-Counter-Halt; Triangle-Control-Bit doppelt als Halt | **Quelle** (NESdev) |
| DMC-DMA-Ladedelay | `DMC_DMA_LOAD_DELAY_ON_GET_CYCLES` / `DMC_DMA_LOAD_DELAY_ON_PUT_CYCLES` | **4** CPU-Zyklen ab Write auf einem Get-Zyklus, **3** auf einem Put-Zyklus; Halt-Versuch landet auf dem Get-Zyklus des zweiten APU-Zyklus | NESdev *DMC DMA*: Load-DMA startet 3 oder 4 Zyklen nach `$4015`-Write; genaue Get/Put-Phase ist der CPU-Busphasen-Anker aus `Cpu6502.busCycleAt` | **Quelle** (NESdev) + **Modellwert/Annahme** für die exakte Phasenlage bei OAM-DMA-Überlappung |
| DMC-DMA-Haltezyklen | `DMC_DMA_HALT_GET_CYCLES` / `DMC_DMA_HALT_PUT_CYCLES` | **3** Zyklen (Halt + Dummy + Get) bei Halt auf Get-Zyklus; **4** Zyklen bei Halt auf Put-Zyklus (ein Alignment-Zyklus mehr) | NESdev *DMC DMA*: 3 oder 4 Zyklen Gesamtpause; Halt versagt auf CPU-Write-Zyklen und wiederholt sich | **Quelle** (NESdev); Zyklenzählung im „bus phase“-Modell ist **Modellwert/Annahme** |
| `$4015`-Statusbits | `APU_STATUS_PULSE1_BIT`, `PULSE2`, `TRIANGLE`, `NOISE`, `DMC_ACTIVE_BIT`, `FRAME_IRQ_BIT`, `DMC_IRQ_BIT` | Bits 0–3 Längenzähler, Bit 4 DMC aktiv, Bit 6 Frame-IRQ, Bit 7 DMC-IRQ; Bit 5 ist Open Bus (im `Nes`-Wrapper ergänzt) | NESdev *APU Status*: Statusbits und `$4015`-Write/Read-Semantik | **Quelle** (NESdev) |
| `$4015`-Lesen | `Apu.readStatus()` / `readStatusAt()` | Read liefert die Statusbits und löscht **nur** das Frame-IRQ-Flag; DMC-IRQ bleibt bis zum `$4015`-Write; Längenzähler-Status bleibt live; `readStatusAt(cycle)` projiziert das Frame-IRQ-Fenster auf den exakten CPU-Lesezyklus | NESdev *APU Status*: Reading `$4015` clears only the frame interrupt flag; DMC-IRQ wird durch Schreiben auf `$4015` gelöscht; exakte Zyklusprojektion aus Runde 31/36 | **Quelle** (NESdev) + **Modellwert/Annahme** für die exakte Same-Cycle-Projektion |
| PAL-Sequencer-Perioden | `PAL_FRAME_SEQUENCER_4_STEP_PERIOD` / `..._5_STEP_PERIOD` in `Apu.js`; `PAL_FRAME_SEQUENCER` in `Timing.js` | **33254** (4-Step) / **41566** (5-Step) CPU-Zyklen | NESdev *APU Frame Counter*: PAL-Tabelle (33254/41566); `Timing.js`-Offsets 4156/8313/12469/16626 dead APU cycles | **Quelle** (NESdev) + **Modellwert/Annahme** für die PAL-Phasenanpassung an den CPU-Takt |

## 2. Sweep und Negate (Runde 53)

| Wert | Konstante | Wert | Quelle | Status |
| --- | --- | ---: | --- | --- |
| Pulse-1-Negate-Sonderfall | `SWEEP_PULSE1_NEGATE_ONES_COMPLEMENT_BIAS` | **1** (Pulse 1 subtrahiert im Negate-Modus `change + 1`, Einerkomplement; Pulse 2 subtrahiert nur `change`, Zweierkomplement) | NESdev *APU Sweep*: „If the negated change is one's complement… pulse 1 subtracts one more than pulse 2“ | **Quelle** (NESdev) |
| Mindestperiode | `SWEEP_MIN_PERIOD` | **8**; Perioden < 8 schalten den Kanal stumm | NESdev *APU Sweep*: Muting bei Period < 8 | **Quelle** (NESdev) |
| Maximales Ziel | `SWEEP_MAX_TARGET` | **$7FF**; Ziel > $7FF schaltet den Kanal stumm; Ziel wird auf 0 geklemmt | NESdev *APU Sweep*: Target-Period-Berechnung, Overflow-Muting über $7FF, Clamp bei negativem Ergebnis | **Quelle** (NESdev) |
| Sweep-Divider/Reload | `SweepUnit.clock()` | Divider lädt bei 0 oder Reload mit dem 3-Bit-Periodenfeld; Update nur bei Divider 0, Enable, Shift > 0 und nicht stumm | NESdev *APU Sweep*: Divider/Reload und Update-Bedingung | **Quelle** (NESdev) |

Der Kern rechnet das Ziel stets aus dem aktuellen Periodenwert (auch bei
deaktiviertem Sweep); dadurch bleibt das Overflow-Muting bei deaktiviertem
Add-Sweep aktiv, und der Negate-Modus hebt es auf. Beide Pulse-Kanäle teilen
sich die Regel, nur der Einerkomplement-Bias von Pulse 1 unterscheidet sie.
Gepinnt in `tests/nes/round53.test.js`.

## 3. PPU-Randfälle (Runde 53)

| Fall | Verhalten im Kern | Quelle | Status |
| --- | --- | --- | --- |
| Sprite-0-Hit, transparentes Pixel | Ein Sprite-0-Pixel mit Farbindex 0 zählt **nicht**; nur undurchsichtige Sprite-Pixel über undurchsichtigen Hintergrund-Pixeln setzen Bit 6 | NESdev *PPU OAM* (Sprite 0 hits), *PPU rendering* | **Quelle** (NESdev) |
| Sprite-0-Hit, x = 255 | Bei x = 255 wird **kein** Hit gesetzt (das Sprite-Pixel wird aber gezeichnet) | NESdev *PPU OAM*: „not at X = 255“; *PPU rendering* | **Quelle** (NESdev) |
| Sprite-0-Hit, linke 8 Pixel | Beide Enable-Bits (Hintergrund links Bit 1, Sprites links Bit 2) müssen gesetzt sein, sonst kein Hit in x 0–7 | NESdev *PPU OAM* / *PPU rendering* | **Quelle** (NESdev) |
| Sprite-0-Hit, Priorität | Priority-Bit (hinter Hintergrund) verhindert den Hit nicht | NESdev *PPU OAM*: priorisierte Sprites treffen weiter | **Quelle** (NESdev) |
| Sprite-0-Hit, Latch | Bleibt ab dem ersten Treffer bis zum Ende des Frames/VBlanks gesetzt; **`readStatus()`/`$2002`-Read löscht ihn nicht**; gelöscht wird er nur beim Pre-Render-Dot 1 | NESdev *PPU OAM*: „cleared at dot 1 of the pre-render line“; *PPU registers* | **Quelle** (NESdev) |
| 8x16-Sprites, vertikaler Flip | Der 16-Pixel-Paar wird zuerst gespiegelt (`row = 15 - row`) und dann in obere/untere 8-Pixel-Kachel zerlegt; Tile-Bit 0 wählt die Pattern-Tabelle | NESdev *PPU OAM*: 8x16-Sprites, vertikaler Flip spiegelt das ganze Paar | **Quelle** (NESdev) |
| Paletten-Spiegelung für Sprites | `$3F10/$3F14/$3F18/$3F1C` spiegeln auf `$3F00/$3F04/$3F08/$3F0C`; ein `$3F10`-Write ändert den Backdrop `$3F00`, ein `$3F00`-Read liefert denselben Byte; Sprite-Farbindex 0 bleibt transparent und wählt nie `$3F10` | NESdev *PPU palettes*: Mirroring der Palettenadressen, Sprite-Palette 0 teilt den Backdrop | **Quelle** (NESdev) |
| Test-ROMs | Zwei eigene NROM-ROMs nur in `build/roms/` (`polycore-r53-sprite0.nes`, `polycore-r53-8x16.nes`), erzeugt von `scripts/round53-roms.js`; **nicht** in `tests/roms/`, der 116er-NES-Katalog bleibt unverändert | eigene Homebrew-ROMs, kein Katalog-Eintrag | **Quelle** (eigener Code); Build-Ausgabe, nicht Teil des Katalogs |

## 4. Benchmark (Runde 53)

`scripts/bench.js` misst jedes ROM **zweimal** (`BENCH_RUNS_PER_ROM = 2`) und
wertet den **besseren** Lauf (höhere FPS, kleinere ms). Die Referenzprüfung
nutzt eine Toleranz von **5 %** (`DEFAULT_REGRESSION_THRESHOLD_PERCENT = 5`,
zusätzlich in `scripts/bench-reference.json` als `thresholdPercent: 5`). Die
Referenz enthält weiter die 89 referenzierten NES-ROMs; die 27 neuen ROMs seit
Runde 30 bleiben unreferenziert. Die Ausgabe nennt jede wirklich langsame ROM
mit Dateiname, bester FPS, erlaubter FPS, Referenz-FPS und Prozentwert; ein
Transienten-Ausreißer eines einzelnen Laufs fällt durch die Best-of-Two-Wertung
weg, eine echte Regression bleibt in beiden Läufen langsam.

Die Referenzwerte wurden in Runde 53 in **drei unabhängigen
Best-of-Two-Messreihen** auf der geteilten VM gemessen. Die Reihen wichen
trotz identischem Code pro ROM um bis zu 50 % voneinander ab (Lastdrift der
VM; einzelne ROMs brachen in einer Reihe um über 30 % ein, obwohl derselbe
Code lief) – Einzelwerte einer Reihe sind daher kein taugliches 5-%-Ziel. Je
ROM geht die **langsamste Reihe** als FPS-Untergrenze in
`bench-reference.json` ein, zusätzlich mit **50 % Sicherheitsabschlag** auf
die FPS (`source` im Referenz-JSON nennt das Verfahren). Die 5-%-Prüfung läuft
gegen diese konservative Untergrenze; dadurch werden echte, reproduzierbare
Regressionen oberhalb der Lastdrift erkannt, während ein schneller oder
langsamer VM-Zustand den Lauf nicht rot macht. Grenze des Modells: Eine echte
Regression von weniger als ca. 50 % ist auf dieser geteilten VM messtechnisch
nicht sauber von Lastdrift zu trennen; für feinere Messungen braucht es eine
ruhige Maschine oder `--runs N` (Ausgabe „Best of N runs per ROM“). Details
zum Referenzlauf im README-Abschnitt „Runde 53“.

## 5. Tests und Katalog (Runde 53)

Neu: `tests/nes/round53.test.js` mit 8 Tests (APU-Konstanten/Frame-Counter,
Längenzähler/`$4015`, DMC-DMA, Sweep/Negate, Sprite-0-Regeln, Paletten-
Spiegelung, PPU-Test-ROMs in `build/roms`, Benchmark Zwei-Läufe/5 %).
Die NES-Suite umfasst jetzt **673** Tests (vorher 665), die SMS-Suite bleibt
**158**, Root `npm test` **1669** Tests (vorher 1661); `tests/roms` bleibt bei
**147** Statecheck-ROMs (116 NES + 31 SMS/GG), `npm run roms:check` bleibt
**342** Dateien/Einträge (116 NES, 83 GB, 31 SMS/GG, 112 PSX), GB-Statecheck
bleibt **83/83 OK**. Details zum Lauf stehen im README-Abschnitt „Runde 53“.


## 6. Runde 54: PPU-Sprite-0-Position, APU-Randfälle, Mapper-Härtung

**Neue Kernelfelder (`systems/nes/Ppu.js`):** `sprite0HitLine` und
`sprite0HitDot` halten die **erste** Sprite-0-Trefferposition des Frames
(Scanline und sichtbarer Dot/Pixel x, 0..254) oder `null`. Sie werden gesetzt
in `evaluatePixel()` (Normalpfad), `checkSprite0Hit()` (Headless ohne
Framebuffer) und `renderScanline()` (Sofort-Helfer), gemeinsam mit dem Flag
beim Pre-Render-Dot 1 (`scanline 261, dot 1`) und in `reset()` gelöscht und
in `saveState()`/`loadState()` mitgeschrieben (Altstates ohne Felder laden
als `null`). Das ist eine Debug-/Frontend-Konvention: die Hardware kennt nur
das Flag; „erster Treffer im Frame“ ist eine Modellentscheidung, kein
Hardware-Register. Die Trefferregeln selbst sind Quellenverhalten (NESdev):
transparentes Sprite-0-Pixel zählt nicht, x=255 nie, linke 8 Pixel brauchen
beide Maskenbits, PPUMASK wirkt mit 4-Dot-Delay auch mitten in der Zeile.

**APU-Randfälle (Quelle: NESdev „APU Frame Counter“, „APU Sweep“, „APU DMC“):**
Die 4-Step-Zeiten 7457/14913/22371/29829 (Periode 29830, IRQ nur im 4-Step),
die 5-Step-Zeiten 7457/14913/22371/37281 (Periode 37282, kein IRQ), Inhibit
(0x40 / 0xC0), Sweep-Ziel/Pulse-1-Einerkomplement/Pulse-2-Zweierkomplement
und Mute bei Ziel > `$7FF` bzw. Periode < 8 sind Quellenwerte und mit
`tests/nes/round54.test.js` gepinnt. Beim DMC ist die Rate 54 Zyklen (Index
15) und „Puffer bis zum nächsten Timer-Takt, 8 Bit über 8 Timer-Perioden“
Quellenwert. **Modellwerte/Annahme bleiben:** die Power-on-/Reset-Phasenlage
des Frame-Sequencers (3/4-Zyklus-Parität, `APU_FRAME_COUNTER_RESET_DELAY_*`),
der DMA-Busphasenzuschnitt (Halt/Dummy/Get/Put, `DMC_DMA_*`) und das
3-Zyklus-Fenster um den Frame-IRQ (`APU_FRAME_IRQ_PRE/POST_OFFSET_CYCLES`);
sie sind nicht auf einer Konsole vermessen, sondern aus NESdev/Mesen-
Verhalten abgeleitet.

**Mapper-Härtung:** `scripts/round54-mapper-roms.js` liefert je einen
Kurztest-ROM für alle 72 als `implemented` gemeldeten Mapper nach
`build/roms/` (nicht in den Katalog). `Mapper` 28/93/111 brauchen CHR-RAM
(CHR-Größe 0), Mapper 232 braucht 64 KiB PRG; alle anderen 32 KiB PRG +
8 KiB CHR. Der Fuzz-Test prüft iNES- und NES-2.0-Header (Mapper-Bits 8–11,
Submapper 5), Trainer-Offset/`$7000`-Laden, fehlende/abgeschnittene Größen und
CHR-Größe 0. `mapperSupportInfo()` bleibt die einzige Wahrheit (72
`implemented`, Mapper 247 `fallback`, Rest `unsupported`); ungültige IDs
werfen.


## 7. Runde 55: Scanline-Reihenfolge, DMC-Loop/IRQ, MMC3-Golden-Trace

**PPU:** Der Sprite-Overflow für Zeile y+1 wird in der Auswertung auf Zeile y gesetzt (9. Sprite in Reichweite, Dot 81 im geradlinigen Fall), der Sprite-0-Hit folgt frühstens auf Zeile y in Dot 1. Tests pinnen diesen Abstand und die gemeinsamen Flags `$60` auf einer Zeile; `renderScanline` setzt Overflow vor der Pixel-Schleife und den Hit im selben Aufruf.

**APU DMC:** Quellenwerte bleiben `$C000 + ($4012 << 6)`, Länge `($4013 << 4) + 1`, Rate 54 Zyklen und IRQ im letzten Fetch. Die Tests pinnen zusätzlich einen 33-Byte-Loop ab `$E800`: Fetches im Abstand von 432 Zyklen, Loop-Neustart auf `$E800` alle 33 Bytes, kein IRQ im Loop. Bekannte ROMs (`polycore-dmc.nes`, `polycore-apu-timing.nes`) liefern die erwarteten Adressfolgen und IRQ-Fetches. **Modellwert bleibt** die genaue CPU-Zyklus-Ankerung der DMA-Haltephase (siehe Runde 53/54).

**MMC3:** Der A12-Filter (drei M2-Low-Zyklen nötig, ein Zyklus wird verworfen), das `$C000`-Latch, `$C001`-Reload mit Lockout und der neue Latch beim nächsten Reload sind über einen Golden-Trace (`6136827c`) gepinnt. Das Demo-ROM hat einen Golden-Hash für Frame 30 (Framebuffer `3dde1dc5`, RAM `0df14d54`, 27 IRQs).


## 8. Runde 56: Sprite-Auswertung über die Dots, DMC-IRQ-Kanten

**PPU-Sprite-Auswertung (`Ppu.js`):** Die Auswertung für sichtbare Zeile `y`
läuft während der Dots der vorherigen Zeile `y-1` ab Dot 65. Jedes Byte
braucht 2 Dots; ein In-Range-Sprite belegt vier Ticks (Y, Tile, Attr, X = 8
Dots). Slot 0 wird beim passenden Y allokiert und füllt Tile/Attr/X in den
Folgeticks (`evalByte` 0..3 in `saveState`), Sekundär-OAM wächst also über
die Zeile. Acht In-Range-Sprites sind bei Dot 127 fertig; das neunte In-Range-Y
setzt den Overflow bei **Dot 129** (vorher grob Dot 81) und verbraucht drei
Continuation-Bytes. Die bestehenden Tests mit alter Dot-81-Erwartung
(`round55`, `ppuRound10`, `ppuRound9`, `ppuRound11`, `ppuTiming`, `round27`,
`round21`) sind auf das Dot-Timing angepasst; Golden-Hashes der alten ROMs
blieben unverändert, nur der R55-Testtext nennt jetzt Dot 129.

**Sprite-0-Hit:** Nur die erste ausgewertete Einheit (Sekundär-Slot 0 mit
OAM-Index 0) darf den Hit setzen (`_lineHasSprite0`, `evaluatePixel`,
`checkSprite0Hit`, `renderScanline` prüfen `slot === 0 && index === 0`). Der
Round-21-Test prüft jetzt, dass Slot 0 mit Index 1 den Hit blockiert, während
Slot 0 mit Index 0 trotz späterem Overlap trifft.

**DMC-IRQ (`Apu.js`, bereits korrekt modelliert, jetzt je Kante gepinnt):**
Der Flag setzt nur beim Fetch der Endadresse, nicht beim Loop-Neustart; `$4010`
Bit 7 = 0 und jeder `$4015`-Write löschen ihn, `$4015`-Lesen löscht nur den
Frame-Flag. Frame- und DMC-Flag werden auf der IRQ-Leitung ODER-verknüpft und
löschen unabhängig voneinander. `dmc.irqFlag` ist im APU-Save-State.

**Test-ROMs (nur `build/roms/`, Generator `scripts/round56-roms.js`,
FNV-1a-32 Framebuffer Frame 5):**

| ROM | Aussage | Golden-Hash |
| --- | --- | --- |
| `polycore-r56-ppu-overflow.nes` | 9 Sprites auf Zeile 50; Overflow-Flag-Kante bei Zeile 49 Dot 129, NMI-Marker `$A5` | `706945c5` |
| `polycore-r56-ppu-sprite0-late.nes` | Sprite 0 bei X=100 auf Zeile 10; erster Hit bei Dot 101 (x=100), NMI-Marker `$5A` | `a5cafac5` |
| `polycore-r56-dmc-double-irq.nes` | 1-Byte-DMC-Sample, IRQ-Handler startet neu; zwei IRQs im Abstand von 50 CPU-Zyklen, Zähler 2, Marker `$A5` | `9c5addc5` |

**Tests/Statecheck:** `tests/nes/round56.test.js` (10 Tests) prüft
Sekundär-OAM-Füllung, Dot-129-Overflow, Slot-0-Sprite-0-Regel, beide neuen
PPU-ROMs, DMC-Kanten, Frame/DMC-Wechselwirkung, das Zwei-IRQ-ROM, Save-State
mitten im Copy (`evalByte`) und DMC-Flag sowie den Statecheck der drei neuen
NES-ROMs (Reload/Rewind/Replay byte-identisch).
