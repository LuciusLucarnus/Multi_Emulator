# PolyCore

PolyCore ist ein quelloffener Multi-Konsolen-Emulator: ein Projekt, ein Frontend, so viele Systeme wie möglich. Jeder Systemkern wird selbst gebaut, getestet und dokumentiert – von NES, Game Boy und PlayStation 1 über Nintendo 64, Dreamcast und PlayStation 2 bis hin zu GameCube, Wii, Xbox 360 und PlayStation 3. Schritt für Schritt, von leicht nach schwer.

Rein legal: keine ROMs, keine BIOS-Dateien, keine Firmware und keine Schlüssel im Repository.

## Ziel

PolyCore vereint klassische und moderne Spielkonsolen in einer einzigen, sauberen Anwendung. Die Kerne sind unabhängig vom Frontend aufgebaut, teilen sich aber eine gemeinsame Basis für Speicherbus, Timer, Cartridge-Laden, Save-States und Debugger. So kann ein neues System später als eigener Ordner unter `systems/` entstehen, ohne das Frontend neu zu schreiben.

## Systeme (Roadmap)

**Phase 1, klassisch**

- NES – **Runde 3 fertig** (siehe Status)
- Game Boy / Game Boy Color – **Runde 4 fertig** (echter WASM-Kern, DMG/CGB; siehe Status)
- Master System / Game Gear
- SNES
- Game Boy Advance

**Phase 2, 32/64 bit**

- PlayStation 1
- Sega Mega Drive
- Nintendo 64
- Sega Saturn
- Dreamcast

**Phase 3, 6. Generation**

- PlayStation 2
- GameCube
- Xbox

**Phase 4, HD-Ära**

- PSP
- Nintendo DS
- Wii
- PlayStation 3
- Xbox 360

**Phase 5, Forschung**

- Xbox One / Series
- PlayStation 4 / 5
- Nintendo Switch

Reihenfolge und Umfang können sich ändern. Jeder Kern kommt erst in die Liste der fertigen Systeme, wenn seine Tests laufen.

## Status – Runde 4 (NES + Game Boy)

**Runde 4 (Game Boy / Game Boy Color & Debugger-Ausbau)**: Der Game-Boy-Kern aus `freebuff/gb-core` (`systems/gb/`, C++ als WebAssembly) ist in `main` integriert und in `frontend/src/core-registry.js` als echte Kerne für **GB (DMG)** und **GBC (CGB)** registriert. `systems.js` führt beide getrennt („GB · real core — Game Boy“ und „GBC · real core — Game Boy Color“, `.gb`/`.gbc`); nach dem Laden gleicht die App das System an das CGB-Flag im ROM-Header an, sodass DMG- und CGB-ROMs automatisch im richtigen Modus laufen (Demo-ROMs `dmg_basic.gb`/`cgb_basic.gb`). Der Debugger zeigt SM83-Register (A/B/C/D/E/H/L/F, PC/SP, Paare BC/DE/HL, Flags Z/N/H/C) und den Modus DMG/CGB; die Nametable-Ansicht des NES hat neben dem Hexdump eine gerenderte Tilemap (2 KB = zwei 1-KB-Nametables nebeneinander als 512×240-Bild) mit Umschalter zwischen `$2000–$27FF` und der Four-Screen-Bank `$2800–$2FFF`. Die NES-Speicheransicht liest `$2000–$401F` seiteneffektfrei: neue Peek-Methoden im Kern (`Ppu.peekReg`, `Apu.peekStatus`, `Nes.peekIo`/`peekRead`) liefern dieselben Werte wie ein Bus-Read, ohne PPU-Flags/Latches, VRAM-Adresse, APU-Frame-IRQ oder Controller-Shiftregister zu verändern. NES-Save-States speichern den Framebuffer kompakt als Palettenindizes mit RLE (`nes-palette-rle-v1`, 2 Byte pro Lauf) statt als 245.760-Byte-Base64-Rohbild; alte Base64-States und States ohne Framebuffer laden weiter. 302 Tests im Root-Lauf, 142 Frontend-/Debugger-Tests, alle grün.

**Runde 3 (Debugger-Grafik & Save-States)**: Der Debugger zeigt jetzt die echten PPU-Daten des NES-Kerns im Abschnitt „PPU Graphics“: Nametable/VRAM (2 KB, Hex-Ansicht), Pattern-Tabellen (beide 4-KB-Bänke als 128×128-Pixelvorschau), OAM (64 Sprites mit Position/Tile/Flags) und Paletten (BG 0–3 und SPR 0–3 als Farbfelder mit NES-Farbcode). Die Daten kommen seiteneffektfrei aus `getGraphicsSnapshot()` direkt aus dem PPU-Speicher; ein neuer Lesezugriff im Kern war dafür nicht nötig. Save-States enthalten jetzt Framebuffer (Base64) und PPU-Position, sodass nach dem Laden sofort das richtige Bild steht; alte States ohne Framebuffer werden weiter geladen. BRK wird als echter Interrupt gemeldet (`runFrame` liefert `'brk'`, Status + Toast in der UI), ohne die Emulation anzuhalten; JAM/KIL frieren die CPU wirklich ein (`isHalted()` spiegelt den echten Zustand). `ticks` startet nach Reset wieder bei 0. 271 Tests, alle grün.

**Runde 2 (Spielbarer NES-Kern)**: Runde 1 hat das Fundament gelegt, Runde 2 macht den NES-Kern spielbar. Parallel wurde das ausgebaute Frontend/Debugger mit `main` zusammengeführt und nutzt für NES jetzt den echten Kern (`core/` + `systems/nes/`) über einen Adapter (`frontend/src/nes-adapter.js`); alle anderen Systeme laufen weiter auf dem Mock-8-Demo-Kern.

- **Gemeinsamer Kern (`core/`)**: unverändert seit Runde 1 – Speicherbus (`MemoryBus`), CPU-Basisklasse (`CpuBase`), `Clock`/`Timer`, Cartridge-Interface mit `RomLoader`/`RomFormat`, Save-State-Format (binärer Rahmen mit Magic, Version, Länge und FNV-1a-Prüfsumme) sowie `SaveStateSlots`.
- **NES-CPU (`Cpu6502`)**: alle 151 offiziellen 6502-Befehle plus alle 105 inoffiziellen Opcodes. Stabile inoffizielle Befehle (LAX, SAX, DCP, ISC, SLO, RLA, SRE, RRA, ANC, ALR, ARR, SBX, LAS, NOP-Varianten) sind voll implementiert; instabile Opcodes sind klar dokumentiert genähert (ANE mit `$EE`, SHx/TAS mit High-Byte-Näherung, JAMs halten die CPU an). `UNOFFICIAL_OPCODE_COUNT` und `UNOFFICIAL_OPCODE_NAMES` listen sie auf. Weiterhin Seiten-Wechsel-Strafzyklen, NMI/IRQ/Reset, BCD optional.
- **NES-PPU (`Ppu`)**: Dot-Pipeline statt Scanline-Renderer. Hintergrund-Shift-Register mit Reload/Fetch-Zyklen, Sprite-Evaluation in den Dots 65–256 (2 Dots pro Sprite, 8-Sprite-Limit, Overflow-Flag), Sprite-Fetches 257–320 inklusive Dummy-Reads leerer Slots (für MMC3-A12), Pixelausgabe pro Dot, Loopy-Scrolling, Mid-Scanline-Registerwechsel (Maske/Scrollen/`$2006`), Sprite-0-Hit pro Dot, VBlank/NMI exakt bei Scanline 241 Dot 1, Odd-Frame-Skip, Scanline 0 ohne Sprites. Save-State enthält die komplette Pipeline.
- **NES-APU (`Apu`)**: zwei Puls-Kanäle, Dreieck, Rauschen, Hüllkurven, Längen-Zähler (Load nur bei aktivem Kanal, Halt, Disable löscht), extrahierte `SweepUnit` (Zielberechnung, Kanal-1/2-Negate, Overflow-Muting, Divider/Reload) und **DMC-Kanal** (`$4010`–`$4013`: Sample-Fetch über den CPU-Bus, 16 NTSC-Raten, Loop, IRQ, ±2-Delta, Direct Load `$4011`, TND-Mix). **Frame-Sequencer** mit exakten 4-Schritt-Zeitpunkten (7457/14913/22371/29829, Periode 29830, IRQ bei 29829) und 5-Schritt-Modus (7457/14913/22371/37281, Periode 37282, kein IRQ, sofortiger Quarter+Half-Clock beim `$4017`-Write). `$4015`-Statusbits inklusive DMC aktiv/IRQ; `irqLine` speist Frame- und DMC-IRQ in die CPU.
- **Cartridge-Format**: iNES 1.0 und NES 2.0 (inkl. Exponent-Multiplier-Größen, RAM-Shift, TV-Region, Trainer, Four-Screen) sowie **Mapper 0 (NROM)**, **1 (MMC1)**, **2 (UxROM)**, **3 (CNROM)** und **4 (MMC3 / TxROM)**. MMC1 mit seriellem Port, PRG-Modi 0–3, CHR 8 KiB/4 KiB und Mirroring inklusive Single-Screen; UxROM mit festem oberen 16-KiB-Bank; CNROM mit CHR-8-KiB-Bänken; MMC3 mit Bankregistern R0–R7, PRG-/CHR-Inversion, Mirroring-Kontrolle und A12-Scanline-IRQ. Alle Mapper haben Save-State-Unterstützung.
- **Demo-ROMs**: drei selbst erzeugte Homebrew-ROMs, alle aus `scripts/make-test-rom.js` mit dem eigenen Mini-Assembler gebaut (CC0-1.0):
  - `tests/roms/polycore-demo.nes` – NROM, Hintergrund, Sprite per Steuerkreuz.
  - `tests/roms/polycore-mmc1-scroll.nes` – MMC1, 64 KiB PRG, 16 KiB CHR, vertikales Mirroring per Control-Register, NMI-Scrolling, OAM-DMA-Sprites, PRG-Bankwechsel (Frame 30) und CHR-Bankwechsel (Frame 60).
  - `tests/roms/polycore-mmc3.nes` – MMC3, 32 KiB PRG, 16 KiB CHR, BG-Pattern-Table `$1000`/Sprites `$0000`, CHR-Banking, PRG-Bankwechsel (Frame 30), NMI-Scrolling/Sprites und ein scanline-genauer MMC3-IRQ, der mitten im Bild auf eine andere CHR-Bank für den unteren Bildbereich umschaltet.
- **Debugger (`debugger/`)**: eigenständiges Panel (`src/debugger-panel.js`, `debugger.css`) mit CPU-Registern und Flags (6502-Layout für NES, Paare für Mock-8), Disassembler um den PC, Speicher-Hex-Viewer, Breakpoints, Einzelschritt, Lauf/Pause/Reset. Der 6502-Disassembler steckt im NES-Adapter. Für den NES-Kern kommt der Abschnitt „PPU Graphics“ mit Nametable-, Pattern-, OAM- und Paletten-Ansicht hinzu (`src/nes-graphics.js` für die DOM-freien Helfer); Mock-8 blendet ihn aus.
- **Web-Frontend (`frontend/`)**: Systemauswahl (NES = echter Kern, alle anderen = Mock-8-Demo), ROM per Dateiauswahl oder Drag & Drop, Canvas-Ausgabe mit Seitenverhältnis, Tastatur- und Gamepad-Steuerung mit Belegung im Dialog, Pause/Einzelschritt/Reset, vier Save-State-Slots pro System (im Browser via `localStorage`), Lautstärke/Stumm, Ton über Web Audio, Debugger-Dock.
- **Tests**: 271 Tests mit dem eingebauten Node-Testrunner, alle grün (Kern unter `tests/`, Frontend/Debugger unter `frontend/tests/` und `debugger/tests/`). Neu in Runde 2: inoffizielle CPU-Opcodes, Mapper 1–4 inklusive Integration (Mirroring → PPU, IRQ → CPU), Dot-PPU-Timing, APU-Erweiterungen (DMC, Frame-Timing, SweepUnit, Save-State) und Tests der beiden neuen Demo-ROMs. Neu in Runde 3: Grafik-Helfer (OAM, Pattern-Vorschau, Paletten-Swatches), BRK/JAM-Halt, `getGraphicsSnapshot` und Save-States mit Framebuffer.

### Was funktioniert

- Der komplette NES-Startpfad: Reset-Vektor, VBlank-Warten, CPU/PPU/APU-Taktung, NMI, OAM-DMA, Controller-Abfrage.
- Die drei Demo-ROMs starten, zeichnen Hintergrund und Sprites, scrollen und wechseln PRG-/CHR-Bänke; die MMC3-Demo erzeugt einen echten IRQ-Split mitten im Bild.
- Dot-genaue PPU-Effekte: Mid-Scanline-Masken-/Scrollwechsel, Sprite-0-Hit auf den exakten Dot, Sprite-Evaluation mit 8-Sprite-Limit und Overflow, VBlank/NMI-Timing.
- DMC-Samples, exakter 4/5-Schritt-Frame-Sequencer, Sweep-Unit und Längen-Zähler.
- Save-State-Roundtrip (CPU, PPU inklusive Dot-Pipeline, APU inklusive DMC/Sweep, RAM, Mapper, Cartridge-RAM) im Kern und über die Weboberfläche; NES-States tragen zusätzlich Framebuffer (kompakt als Palettenindizes + RLE; alte Base64-States laden weiter) und PPU-Position, dadurch steht das Bild nach dem Laden sofort.
- Debugger-Grafikansichten für den NES-Kern (Nametable als Hexdump oder gerenderte 512×240-Tilemap mit Umschalter `$2000–$27FF`/`$2800–$2FFF`, Pattern-Tabellen, OAM, Paletten), seiteneffektfreie Speicheransicht auch für `$2000–$401F`, BRK-Status/Toast ohne Emulationsstopp und echter Halt bei JAM/KIL.
- Browser-Frontend mit echtem NES-Kern: `polycore-demo.nes` läuft auf dem echten 6502/PPU/APU-Kern, Steuerkreuz bewegt den Sprite, Debugger liest Register, PC, Speicher und Disassembler aus dem Kern, Breakpoints/Einzelschritt/Save-States funktionieren.
- Browser-Frontend mit echtem Game-Boy-/Game-Boy-Color-Kern: `dmg_basic.gb` und `cgb_basic.gb` laufen als WASM-Kerne (DMG/CGB getrennt), Eingabe A/B togglt die Palette, der Debugger zeigt SM83-Register/Flags/Paare und den Modus, Save-States der GB/GBC-Kerne funktionieren in der App.

### Was noch nicht (oder nur eingeschränkt) funktioniert

- **Mapper 5 und höher** werden mit einer klaren Fehlermeldung abgelehnt. Bei MMC1 sind das Ignorieren von Schreibzugriffen in direkt aufeinanderfolgenden Zyklen und der PRG-RAM-Disable-Bit nicht modelliert; bei MMC3 der PRG-RAM-Protect und der A12-Revision-Filter (jede A12-Flanke taktet den Zähler). Mapper 2/3 sind bewusst minimal (UxROM ohne Bus-Conflicts, CNROM ohne PRG-Bankwechsel).
- **PPU**: Dot-Pipeline ist vorhanden, aber Open-Bus-Verhalten, CPU-Zyklus-exakte Bus-Kollisionen und exotische Hardware-Glitches fehlen. Legacy-Helfer `renderScanline()` bleibt für ältere Tests erhalten.
- **APU**: DMC-DMA-Stalls (1–4 Zyklen pro Byte) und der 3/4-Zyklus-Delay nach `$4017`-Writes sind nicht modelliert (Reset wirkt sofort); Filterung/Mischung bleibt eine einfache nichtlineare Näherung ohne Hoch-/Tiefpass.
- **CPU**: instabile inoffizielle Opcodes sind genähert; kein Cycle-genaues Bus-Timing, kein Decimal-Modus auf dem NES (2A03).
- **Debugger-Grafik**: Die Nametable-Tilemap zeigt eine 2-KB-Bank (zwei 1-KB-Nametables) linear ohne Scroll/Sprite-Überlagerung; die zweite Bank ist die Four-Screen-Bank `$2800–$2FFF` (bei Mirroring-Spielen ungenutzt). Game-Boy-Grafikansichten (VRAM/Tilemaps) fehlen noch. NES-Save-States sind jetzt ca. 40 KB pro Slot (GB/GBC-Slots nutzen weiter das PGB1-Blob des GB-Kerns, ca. 190 KB).
- **PAL/Dendy**: Timing-Konstanten sind vorhanden, aber nicht gegen echte PAL-Software geprüft.
- **Frontend**: NES, GB und GBC laufen auf echten Kernen; alle anderen Systeme auf dem Mock-8-Demo-Kern (echte Kerne folgen); kein Vollbild, keine Spieleliste; Save-States liegen nur lokal im Browser. Der NES-Adapter reicht die Mapper 0–4 des Kerns durch; der GB/GBC-Adapter nutzt den WASM-Kern aus `systems/gb/` (MBC1/MBC3/MBC5); Grafikansichten und Framebuffer-Save-States sind vorhanden (Grenzen siehe oben). Ein Desktop-Wrapper (Tauri/Electron) kommt später.
- Kein Test gegen kommerzielle ROMs – absichtlich. Die Tests nutzen ausschließlich selbst erzeugte Programme.

## Schnellstart

Voraussetzungen: Node.js 20 oder neuer (entwickelt mit Node 24). Es gibt **keine** npm-Abhängigkeiten.

```bash
npm test          # alle Tests ausführen (node --test)
npm test --prefix frontend   # nur Frontend-/Debugger-Tests
npm start         # Frontend unter http://localhost:3000 starten
npm run build     # statische Dateien nach dist/ bauen
npm run preview   # dist/ unter http://localhost:3000 ausliefern
npm run roms      # Demo-Test-ROMs neu aus dem Quelltext bauen
```

Andere Ports gehen über `--port`, z. B. `node scripts/serve.js --port 8080`.

### Steuerung im Frontend

| Taste | NES / Game Boy |
| --- | --- |
| Pfeiltasten | Steuerkreuz |
| X | A |
| Z | B |
| Enter | Start |
| Shift | Select |
| P | Pause / Weiter |

Gamepads mit Standardbelegung werden automatisch erkannt (Steuerkreuz oder Analogstick, A/B, Select/Start). Weitere Shortcuts im Frontend: `.` Einzelframe, `F2` Reset, `F10` Einzelschritt, `` ` `` Debugger, `M` stumm, `F5`/`F8` Save-State speichern/laden, `Ctrl+O` ROM öffnen. Die Tastenbelegung ist im Controls-Dialog änderbar.

## Architektur

- `core/` – gemeinsame Bausteine: `MemoryBus`, `CpuBase`, `Clock`/`Timer`, `Cartridge`/`RomLoader`/`RomFormat`, Save-State-Envelope und `SaveStateSlots`
- `systems/` – ein Ordner pro Konsole mit eigener CPU, Grafik, Sound und Mappern; `systems/nes/` enthält `Cpu6502`, `Ppu`, `Apu`, `Nes`, `Mapper`/`Mapper0`–`Mapper4`, `InesParser`, `NesCartridge` und `Timing`; `systems/gb/` ist der C++-Game-Boy-/Color-Kern samt WASM-Build (`wasm/gb_core.mjs` + `.wasm`)
- `frontend/` – Bedienoberfläche (Web): `index.html`, `serve.mjs`, `src/` mit `app.js`, `nes-adapter.js`/`gb-adapter.js` (Brücken zu NES bzw. Game Boy/Color), `gb-disasm.js`, `core-registry.js` (NES, GB, GBC → echte Kerne, sonst Mock-8), `mock-core.js`, `input.js`, `audio.js`, `save-states.js`, `display.js`; Tests unter `frontend/tests/`
- `debugger/` – eigenständiges Debugger-Panel: `src/debugger-panel.js`, `debugger.css`, Formatierung, `src/nes-graphics.js` (NES-Grafik-Helfer inkl. Tilemap-Rendering); Tests unter `debugger/tests/`
- `tests/` – Unit-Tests, Hilfsdateien und die selbst erzeugten Test-ROMs unter `tests/roms/`
- `scripts/` – Mini-6502-Assembler (`asm6502.js`), Test-ROM-Generator (`make-test-rom.js`), statischer Server (`serve.js`) und Build (`build.js`)

### Warum dieser Stack?

- **Modernes JavaScript (ES2022, ES-Module), keine Laufzeitabhängigkeiten.** Der Code läuft unverändert in Node (Tests, Tools) und im Browser (Frontend). Die Kernmodule sind reine Rechenlogik ohne Node- oder DOM-Bezug.
- **Node-Testrunner (`node --test`).** Teil von Node, kein Framework, kein Bundler nötig – die Tests starten in wenigen Sekunden.
- **Web-Frontend mit Canvas und Web Audio.** Läuft sofort im Cloud-Workspace und in jedem modernen Browser. Später lässt sich dieselbe Oberfläche ohne Umbau in Tauri oder Electron als Desktop-App verpacken.
- **Build = Kopieren.** `npm run build` legt die statischen Dateien in `dist/` ab; kein Transpiler, kein Bundler, keine Lieferketten-Risiken. Das passt zu einem Projekt, das über Jahre viele Systemkerne aufnehmen soll.

## NES-Kern im Detail

- **Taktung**: NTSC mit 3 PPU-Dots pro CPU-Zyklus und 262 Scanlines zu je 341 Dots; PAL (3,2 Dots, 312 Scanlines) und Dendy (3 Dots, 312 Scanlines) sind als Konstanten hinterlegt.
- **CPU-Speicherkarte**: 2 KiB RAM gespiegelt, PPU-Register, APU-/IO-Bereich, OAM-DMA (`$4014`), Controller (`$4016`/`$4017`), Cartridge-Bereich.
- **PPU**: Dot-genaue Pipeline (341 Dots × 262 Scanlines), zwei Nametables mit horizontaler/vertikaler/Single-Screen-Spiegelung oder Four-Screen; Paletten-RAM; Pattern-Tables aus CHR-ROM oder CHR-RAM; OAM; Scroll-Register mit Loopy-Inkrementen; Sprite-Auswertung mit maximal 8 Sprites pro Scanline, Sprite-0-Hit pro Pixel und Overflow-Flag zur Evaluationszeit.
- **APU**: zwei Puls-Kanäle mit `SweepUnit`, Dreieck, Rauschen, DMC mit Sample-Fetch über den CPU-Bus, exakter 4/5-Schritt-Frame-Sequencer und TND-Mischung.
- **Mapper**: NROM, MMC1, UxROM, CNROM und MMC3 mit ihren jeweiligen Banking-, Mirroring- und IRQ-Funktionen.
- **Save-States**: `system.serializeState()` liefert einen JSON-fähigen Snapshot; `serializeState()` aus `core/SaveState.js` verpackt ihn binär (`PLYCSV1\0`, Version, Länge, FNV-1a-Prüfsumme). Das Frontend speichert die Slots base64-kodiert in `localStorage`. Der PPU-Snapshot enthält den Framebuffer (seit Runde 4 kompakt als Palettenindex-RLE, alte Base64-Strings werden weiter akzeptiert) und die PPU-Position, damit nach dem Laden sofort das richtige Bild steht.

## Tests

`npm test` führt alle Tests im Repository aus (`node --test`, 302 Tests):

- `tests/core/` – MemoryBus, Clock/Timer, Save-State-Format
- `tests/nes/` – CPU (alle offiziellen und inoffiziellen Opcodes, Adressierungsarten, Interrupts, BCD, BRK/JAM), iNES-/NES-2.0-Parser, Mapper 0–4, PPU (Rendering, Sprites, Flags, Save-State inklusive kompaktem RLE-Framebuffer und Legacy-Base64, Dot-Pipeline/Mid-Scanline-Timing), APU (Kanäle, Hüllkurven, Sample-Puffer, DMC, Frame-Sequencer, Sweep-Unit), System-Integration und Demo-ROMs
- `tests/helpers/` – Test-Hilfen (iNES-ROM-Bau, 6502-Assembler-Fixtures)
- `frontend/tests/` – Frontend-Logik inkl. Adapter zum echten NES-Kern (ROM-Laden, Frame-Budget, Eingabe, Framebuffer, Debugger-Snapshot, 6502-Disassembler, seiteneffektfreier Speicherzugriff, Breakpoints, BRK/JAM-Halt, Grafik-Snapshot mit Four-Screen-Bank, kompakte Save-States plus Legacy-Format, Mock-Fallback), GB/GBC-Adapter (WASM, DMG/CGB, Mapper, Audio, Save-States, SM83-Disassembler) und Mock-8-Referenzkern
- `debugger/tests/` – Formatierung (Hex, Adressen, Hex-Dump) und NES-Grafik-Helfer (OAM-Dekodierung, Pattern-Vorschau, Tilemap-Rendering, Paletten-Swatches)

Die drei NES-Demo-ROMs `polycore-demo.nes`, `polycore-mmc1-scroll.nes` und `polycore-mmc3.nes` werden vollständig aus dem Quelltext in `scripts/make-test-rom.js` mit dem eigenen Mini-Assembler gebaut. Sie enthalten keine fremden Daten und dürfen frei weitergegeben werden. Die Game-Boy-Test-ROMs (`dmg_basic.gb`, `cgb_basic.gb`, `apu_test.gb`, MBC-Tests) liegen unter `tests/roms/gb/`.

## Rechtliches

PolyCore enthält keine urheberrechtlich geschützten ROMs, BIOS-Dateien oder Firmware. Nutzer müssen eigene Sicherungen ihrer legal erworbenen Datenträger selbst erstellen und bereitstellen. Das Projekt enthält keine Schlüssel und keine Kopierschutz-Umgehung. Die mitgelieferte Demo-ROM ist selbst erzeugter Code; für Tests und Entwicklung dürfen nur frei lizenzierte Homebrew-ROMs oder eigene Sicherungen verwendet werden.

## Mitmachen

Issues und Pull Requests sind willkommen. Für neue Systeme bitte zuerst ein Issue mit dem Umfang aufmachen. Neue Kerne sollen eigene Tests mitbringen und nur frei lizenzierte Test-ROMs verwenden; die Regeln aus „Rechtliches“ gelten für alle Beiträge.
