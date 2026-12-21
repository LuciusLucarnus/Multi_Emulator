# PolyCore

PolyCore ist ein quelloffener Multi-Konsolen-Emulator: ein Projekt, ein Frontend, so viele Systeme wie möglich. Jeder Systemkern wird selbst gebaut, getestet und dokumentiert – von NES, Game Boy und PlayStation 1 über Nintendo 64, Dreamcast und PlayStation 2 bis hin zu GameCube, Wii, Xbox 360 und PlayStation 3. Schritt für Schritt, von leicht nach schwer.

Rein legal: keine ROMs, keine BIOS-Dateien, keine Firmware und keine Schlüssel im Repository.

## Ziel

PolyCore vereint klassische und moderne Spielkonsolen in einer einzigen, sauberen Anwendung. Die Kerne sind unabhängig vom Frontend aufgebaut, teilen sich aber eine gemeinsame Basis für Speicherbus, Timer, Cartridge-Laden, Save-States und Debugger. So kann ein neues System später als eigener Ordner unter `systems/` entstehen, ohne das Frontend neu zu schreiben.

## Systeme (Roadmap)

**Phase 1, klassisch**

- NES – **in Arbeit, Runde 1 fertig** (siehe Status)
- Game Boy / Game Boy Color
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

## Status – Runde 1 (NES)

**Runde 3 (Debugger-Grafik & Save-States)**: Der Debugger zeigt jetzt die echten PPU-Daten des NES-Kerns im Abschnitt „PPU Graphics“: Nametable/VRAM (2 KB, Hex-Ansicht), Pattern-Tabellen (beide 4-KB-Bänke als 128×128-Pixelvorschau), OAM (64 Sprites mit Position/Tile/Flags) und Paletten (BG 0–3 und SPR 0–3 als Farbfelder mit NES-Farbcode). Die Daten kommen seiteneffektfrei aus `getGraphicsSnapshot()` direkt aus dem PPU-Speicher; ein neuer Lesezugriff im Kern war dafür nicht nötig. Save-States enthalten jetzt Framebuffer (Base64) und PPU-Position, sodass nach dem Laden sofort das richtige Bild steht; alte States ohne Framebuffer werden weiter geladen. BRK wird als echter Interrupt gemeldet (`runFrame` liefert `'brk'`, Status + Toast in der UI), ohne die Emulation anzuhalten; JAM/KIL frieren die CPU wirklich ein (`isHalted()` spiegelt den echten Zustand). `ticks` startet nach Reset wieder bei 0. 221 Tests, alle grün.

**Runde 2 (Zusammenführung)**: Das ausgebaute Frontend/Debugger wurde mit `main` zusammengeführt und ersetzt dort die einfache Version. Das Frontend nutzt für NES jetzt den echten Kern (`core/` + `systems/nes/`) über einen Adapter (`frontend/src/nes-adapter.js`) am gemeinsamen Core-Interface; alle anderen Systeme laufen weiter auf dem Mock-8-Demo-Kern. Die Demo-ROM `tests/roms/polycore-demo.nes` läuft im Browser mit Bild, Eingabe und Debugger (6502-Register, Disassembler, Speicher, Breakpoints, Einzelschritt, Save-States). Offene Punkte des NES-Kerns: nur Mapper 0 (Grafik-Ansichten und Framebuffer-Save-States kamen in Runde 3 dazu).

Runde 1 legt das Fundament und bringt den NES-Kern zum Laufen:

- **Gemeinsamer Kern (`core/`)**: Speicherbus (`MemoryBus`), CPU-Basisklasse (`CpuBase`), `Clock`/`Timer`, Cartridge-Interface mit `RomLoader`/`RomFormat`, Save-State-Format (binärer Rahmen mit Magic, Version, Länge und FNV-1a-Prüfsumme) sowie `SaveStateSlots`.
- **NES-CPU (`Cpu6502`)**: alle 151 offiziellen 6502-Befehle inklusive Seiten-Wechsel-Strafzyklen, Interrupts (NMI/IRQ/Reset), BCD-Modus als Option (beim NES standardmäßig aus). Inoffizielle Opcodes werden als 2-Zyklus-NOP behandelt.
- **NES-PPU (`Ppu`)**: 256×240-Bild, Loopy-Scrolling (`v`/`t`/`x`), Nametables inklusive Spiegelung, Attribute, Hintergrund- und Sprite-Rendering (8×8 und 8×16, Flips, Priorität, Paletten), Sprite-0-Hit, Sprite-Overflow, NMI bei VBlank, OAM und OAM-DMA. Gerendert wird einmal pro Scanline (siehe Einschränkungen).
- **NES-APU (`Apu`)**: zwei Puls-Kanäle, Dreieck, Rauschen, Hüllkurven, Längen- und Sweep-Zähler, Frame-Sequencer und Sample-Ausgabe an das Frontend. DMC und genaue Rahmen-Taktung fehlen noch.
- **Cartridge-Format**: iNES 1.0 und NES 2.0 (inkl. Exponent-Multiplier-Größen, RAM-Shift, TV-Region, Trainer, Four-Screen) sowie **Mapper 0 (NROM)** mit 16/32 KiB PRG, CHR-ROM oder CHR-RAM und PRG-RAM.
- **Debugger (`debugger/`)**: eigenständiges Panel (`src/debugger-panel.js`, `debugger.css`) mit CPU-Registern und Flags (6502-Layout für NES, Paare für Mock-8), Disassembler um den PC, Speicher-Hex-Viewer, Breakpoints, Einzelschritt, Lauf/Pause/Reset. Der 6502-Disassembler steckt im NES-Adapter. Für den NES-Kern kommt der Abschnitt „PPU Graphics“ mit Nametable-, Pattern-, OAM- und Paletten-Ansicht hinzu (`src/nes-graphics.js` für die DOM-freien Helfer); Mock-8 blendet ihn aus.
- **Web-Frontend (`frontend/`)**: Systemauswahl (NES = echter Kern, alle anderen = Mock-8-Demo), ROM per Dateiauswahl oder Drag & Drop, Canvas-Ausgabe mit Seitenverhältnis, Tastatur- und Gamepad-Steuerung mit Belegung im Dialog, Pause/Einzelschritt/Reset, vier Save-State-Slots pro System (im Browser via `localStorage`), Lautstärke/Stumm, Ton über Web Audio, Debugger-Dock.
- **Tests**: 221 Tests mit dem eingebauten Node-Testrunner, alle grün (Kern unter `tests/`, Frontend/Debugger unter `frontend/tests/` und `debugger/tests/`). Dazu gehören CPU-, PPU-, APU-, Mapper-, Parser-, Save-State-, Adapter- und Integrationstests mit einer selbst erzeugten Demo-ROM sowie Tests für die Grafik-Helfer (OAM, Pattern-Vorschau, Paletten-Swatches), BRK/JAM-Halt und Save-States mit Framebuffer.

### Was funktioniert

- Der komplette NES-Startpfad: Reset-Vektor, VBlank-Warten, CPU/PPU/APU-Taktung, NMI, OAM-DMA, Controller-Abfrage.
- Die mitgelieferte Demo-ROM `tests/roms/polycore-demo.nes` (eigene Homebrew-ROM, mit dem Projekt-Assembler erzeugt) startet, zeichnet Hintergrund und Sprite, bewegt den Sprite per Steuerkreuz und zeigt die Frame-Zählung.
- Save-State-Roundtrip (CPU, PPU, APU, RAM, Mapper, Cartridge-RAM) im Kern und über die Weboberfläche; NES-States tragen zusätzlich Framebuffer und PPU-Position, dadurch steht das Bild nach dem Laden sofort.
- Debugger-Grafikansichten für den NES-Kern (Nametable, Pattern-Tabellen, OAM, Paletten), BRK-Status/Toast ohne Emulationsstopp und echter Halt bei JAM/KIL.
- Browser-Frontend mit echtem NES-Kern: `polycore-demo.nes` läuft auf dem echten 6502/PPU/APU-Kern, Steuerkreuz bewegt den Sprite, Debugger liest Register, PC, Speicher und Disassembler aus dem Kern, Breakpoints/Einzelschritt/Save-States funktionieren.

### Was noch nicht (oder nur eingeschränkt) funktioniert

- **Nur Mapper 0 (NROM)**. Größere Spiele mit MMC1, MMC3, UNROM usw. werden mit einer klaren Fehlermeldung abgelehnt.
- **PPU**: Rendering pro Scanline statt Dot-für-Dot-Pipeline. Mid-Scanline-Effekte (z. B. rasterbasierte Statusleisten, präzises Sprite-0-Hit-Timing) sind daher nicht exakt. Die grobe Bildausgabe und die meisten Spiele der ersten Generation laufen.
- **APU**: DMC fehlt, die Frame-Sequencer-Taktung ist vereinfacht (gleichmäßiger Timer statt 4/5-Schritt-Modus), Filterung/Mischung ist bewusst einfach gehalten.
- **CPU**: inoffizielle Opcodes sind NOPs (außer den JAM/KIL-Halts, die die CPU wirklich anhalten), kein Cycle-genaues Bus-Timing.
- **Debugger-Grafik**: Die Nametable-Ansicht ist das physische 2-KB-Nametable-RAM als Hex (keine Four-Screen-Zusatzbank, keine gerenderte Tilemap); der CPU-Speicher-Hex-Viewer löst bei `$2000–$401F` weiter Bus-Seiteneffekte aus. Save-States sind durch den Framebuffer ca. 360 KB pro Slot.
- **PAL/Dendy**: Timing-Konstanten sind vorhanden, aber nicht gegen echte PAL-Software geprüft.
- **Frontend**: außer NES läuft jedes System auf dem Mock-8-Demo-Kern (echte Kerne folgen); kein Vollbild, keine Spieleliste; Save-States liegen nur lokal im Browser. Ein Desktop-Wrapper (Tauri/Electron) kommt später.
- Kein Test gegen kommerzielle ROMs – absichtlich. Die Tests nutzen ausschließlich selbst erzeugte Programme.

## Schnellstart

Voraussetzungen: Node.js 20 oder neuer (entwickelt mit Node 24). Es gibt **keine** npm-Abhängigkeiten.

```bash
npm test          # alle Tests ausführen (node --test)
npm test --prefix frontend   # nur Frontend-/Debugger-Tests
npm start         # Frontend unter http://localhost:3000 starten
npm run build     # statische Dateien nach dist/ bauen
npm run preview   # dist/ unter http://localhost:3000 ausliefern
npm run roms      # Demo-Test-ROM neu aus dem Quelltext bauen
```

Andere Ports gehen über `--port`, z. B. `node scripts/serve.js --port 8080`.

### Steuerung im Frontend

| Taste | NES |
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
- `systems/` – ein Ordner pro Konsole mit eigener CPU, Grafik, Sound und Mappern; `systems/nes/` enthält `Cpu6502`, `Ppu`, `Apu`, `Nes`, `Mapper`/`Mapper0`, `InesParser`, `NesCartridge` und `Timing`
- `frontend/` – Bedienoberfläche (Web): `index.html`, `serve.mjs`, `src/` mit `app.js`, `nes-adapter.js` (Brücke zum echten NES-Kern), `core-registry.js` (NES → echter Kern, sonst Mock-8), `mock-core.js`, `input.js`, `audio.js`, `save-states.js`, `display.js`; Tests unter `frontend/tests/`
- `debugger/` – eigenständiges Debugger-Panel: `src/debugger-panel.js`, `debugger.css`, Formatierung, `src/nes-graphics.js` (NES-Grafik-Helfer); Tests unter `debugger/tests/`
- `tests/` – Unit-Tests, Hilfsdateien und die selbst erzeugte Test-ROM unter `tests/roms/`
- `scripts/` – Mini-6502-Assembler (`asm6502.js`), Test-ROM-Generator (`make-test-rom.js`), statischer Server (`serve.js`) und Build (`build.js`)

### Warum dieser Stack?

- **Modernes JavaScript (ES2022, ES-Module), keine Laufzeitabhängigkeiten.** Der Code läuft unverändert in Node (Tests, Tools) und im Browser (Frontend). Die Kernmodule sind reine Rechenlogik ohne Node- oder DOM-Bezug.
- **Node-Testrunner (`node --test`).** Teil von Node, kein Framework, kein Bundler nötig – die Tests starten in rund einer Sekunde.
- **Web-Frontend mit Canvas und Web Audio.** Läuft sofort im Cloud-Workspace und in jedem modernen Browser. Später lässt sich dieselbe Oberfläche ohne Umbau in Tauri oder Electron als Desktop-App verpacken.
- **Build = Kopieren.** `npm run build` legt die statischen Dateien in `dist/` ab; kein Transpiler, kein Bundler, keine Lieferketten-Risiken. Das passt zu einem Projekt, das über Jahre viele Systemkerne aufnehmen soll.

## NES-Kern im Detail

- **Taktung**: NTSC mit 3 PPU-Dots pro CPU-Zyklus und 262 Scanlines zu je 341 Dots; PAL (3,2 Dots, 312 Scanlines) und Dendy (3 Dots, 312 Scanlines) sind als Konstanten hinterlegt.
- **CPU-Speicherkarte**: 2 KiB RAM gespiegelt, PPU-Register, APU-/IO-Bereich, OAM-DMA (`$4014`), Controller (`$4016`/`$4017`), Cartridge-Bereich.
- **PPU**: zwei Nametables mit horizontaler/vertikaler Spiegelung oder Four-Screen; Paletten-RAM; Pattern-Tables aus CHR-ROM oder CHR-RAM; OAM; Scroll-Register mit Loopy-Inkrementen; Sprite-Auswertung mit maximal 8 Sprites pro Scanline, Sprite-0-Hit und Overflow-Flag.
- **Save-States**: `system.serializeState()` liefert einen JSON-fähigen Snapshot; `serializeState()` aus `core/SaveState.js` verpackt ihn binär (`PLYCSV1\0`, Version, Länge, FNV-1a-Prüfsumme). Das Frontend speichert die Slots base64-kodiert in `localStorage`. Der PPU-Snapshot enthält den Framebuffer als Base64-String und die PPU-Position, damit nach dem Laden sofort das richtige Bild steht.

## Tests

`npm test` führt alle Tests im Repository aus (`node --test`):

- `tests/core/` – MemoryBus, Clock/Timer, Save-State-Format
- `tests/nes/` – CPU (alle offiziellen Opcodes, Adressierungsarten, Interrupts, BCD), iNES-/NES-2.0-Parser, Mapper 0, PPU (Rendering, Sprites, Flags, Save-State), APU (Kanäle, Hüllkurven, Sample-Puffer), System-Integration, Demo-ROM
- `tests/helpers/` – Test-Hilfen (iNES-ROM-Bau, 6502-Assembler-Fixtures)
- `frontend/tests/` – Frontend-Logik inkl. Adapter zum echten NES-Kern (ROM-Laden, Frame-Budget, Eingabe, Framebuffer, Debugger-Snapshot, 6502-Disassembler, Speicher, Breakpoints, Save-States, Mock-Fallback) und Mock-8-Referenzkern
- `debugger/tests/` – Formatierung (Hex, Adressen, Hex-Dump) und NES-Grafik-Helfer (OAM-Dekodierung, Pattern-Vorschau, Paletten-Swatches)

Die Demo-ROM `tests/roms/polycore-demo.nes` wird vollständig aus dem Quelltext in `scripts/make-test-rom.js` mit dem eigenen Mini-Assembler gebaut. Sie enthält keine fremden Daten und darf frei weitergegeben werden.

## Rechtliches

PolyCore enthält keine urheberrechtlich geschützten ROMs, BIOS-Dateien oder Firmware. Nutzer müssen eigene Sicherungen ihrer legal erworbenen Datenträger selbst erstellen und bereitstellen. Das Projekt enthält keine Schlüssel und keine Kopierschutz-Umgehung. Die mitgelieferte Demo-ROM ist selbst erzeugter Code; für Tests und Entwicklung dürfen nur frei lizenzierte Homebrew-ROMs oder eigene Sicherungen verwendet werden.

## Mitmachen

Issues und Pull Requests sind willkommen. Für neue Systeme bitte zuerst ein Issue mit dem Umfang aufmachen. Neue Kerne sollen eigene Tests mitbringen und nur frei lizenzierte Test-ROMs verwenden; die Regeln aus „Rechtliches“ gelten für alle Beiträge.
