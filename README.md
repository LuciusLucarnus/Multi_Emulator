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

Runde 1 legt das Fundament und bringt den NES-Kern zum Laufen:

- **Gemeinsamer Kern (`core/`)**: Speicherbus (`MemoryBus`), CPU-Basisklasse (`CpuBase`), `Clock`/`Timer`, Cartridge-Interface mit `RomLoader`/`RomFormat`, Save-State-Format (binärer Rahmen mit Magic, Version, Länge und FNV-1a-Prüfsumme) sowie `SaveStateSlots`.
- **NES-CPU (`Cpu6502`)**: alle 151 offiziellen 6502-Befehle inklusive Seiten-Wechsel-Strafzyklen, Interrupts (NMI/IRQ/Reset), BCD-Modus als Option (beim NES standardmäßig aus). Inoffizielle Opcodes werden als 2-Zyklus-NOP behandelt.
- **NES-PPU (`Ppu`)**: 256×240-Bild, Loopy-Scrolling (`v`/`t`/`x`), Nametables inklusive Spiegelung, Attribute, Hintergrund- und Sprite-Rendering (8×8 und 8×16, Flips, Priorität, Paletten), Sprite-0-Hit, Sprite-Overflow, NMI bei VBlank, OAM und OAM-DMA. Gerendert wird einmal pro Scanline (siehe Einschränkungen).
- **NES-APU (`Apu`)**: zwei Puls-Kanäle, Dreieck, Rauschen, Hüllkurven, Längen- und Sweep-Zähler, Frame-Sequencer und Sample-Ausgabe an das Frontend. DMC und genaue Rahmen-Taktung fehlen noch.
- **Cartridge-Format**: iNES 1.0 und NES 2.0 (inkl. Exponent-Multiplier-Größen, RAM-Shift, TV-Region, Trainer, Four-Screen) sowie **Mapper 0 (NROM)** mit 16/32 KiB PRG, CHR-ROM oder CHR-RAM und PRG-RAM.
- **Debugger (`debugger/`)**: 6502-Disassembler für alle Adressierungsarten, CPU/PPU-Zustand, Breakpoints, Einzelschritt, `runUntilBreakpoint`.
- **Web-Frontend (`frontend/`)**: ROM per Dateiauswahl oder Drag & Drop laden, Canvas-Ausgabe (256×240), Tastatur- und Gamepad-Steuerung, Pause, Reset, drei Save-State-Slots (im Browser via `localStorage`), Ton über Web Audio, Debugger-Panel mit Registern, Disassembler und Einzelschritt.
- **Tests (`tests/`)**: 110 Tests mit dem eingebauten Node-Testrunner, alle grün. Dazu gehören CPU-, PPU-, APU-, Mapper-, Parser-, Save-State-, Debugger- und Integrationstests mit einer selbst erzeugten Demo-ROM.

### Was funktioniert

- Der komplette NES-Startpfad: Reset-Vektor, VBlank-Warten, CPU/PPU/APU-Taktung, NMI, OAM-DMA, Controller-Abfrage.
- Die mitgelieferte Demo-ROM `tests/roms/polycore-demo.nes` (eigene Homebrew-ROM, mit dem Projekt-Assembler erzeugt) startet, zeichnet Hintergrund und Sprite, bewegt den Sprite per Steuerkreuz und zeigt die Frame-Zählung.
- Save-State-Roundtrip (CPU, PPU, APU, RAM, Mapper, Cartridge-RAM) im Kern und über die Weboberfläche.
- Browser-Frontend: Laden, Anzeigen, Tastatur/Gamepad, Pause, Reset, Einzelschritt, Ton (Web Audio).

### Was noch nicht (oder nur eingeschränkt) funktioniert

- **Nur Mapper 0 (NROM)**. Größere Spiele mit MMC1, MMC3, UNROM usw. werden mit einer klaren Fehlermeldung abgelehnt.
- **PPU**: Rendering pro Scanline statt Dot-für-Dot-Pipeline. Mid-Scanline-Effekte (z. B. rasterbasierte Statusleisten, präzises Sprite-0-Hit-Timing) sind daher nicht exakt. Die grobe Bildausgabe und die meisten Spiele der ersten Generation laufen.
- **APU**: DMC fehlt, die Frame-Sequencer-Taktung ist vereinfacht (gleichmäßiger Timer statt 4/5-Schritt-Modus), Filterung/Mischung ist bewusst einfach gehalten.
- **CPU**: inoffizielle Opcodes sind NOPs, kein Cycle-genaues Bus-Timing.
- **PAL/Dendy**: Timing-Konstanten sind vorhanden, aber nicht gegen echte PAL-Software geprüft.
- **Frontend**: keine Spieleliste, keine Einstellungen, keine Lautstärke-/Tastenbelegung, kein Vollbild; Save-States liegen nur lokal im Browser. Ein Desktop-Wrapper (Tauri/Electron) kommt später.
- Kein Test gegen kommerzielle ROMs – absichtlich. Die Tests nutzen ausschließlich selbst erzeugte Programme.

## Schnellstart

Voraussetzungen: Node.js 20 oder neuer (entwickelt mit Node 24). Es gibt **keine** npm-Abhängigkeiten.

```bash
npm test          # alle Tests ausführen (node --test)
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

Gamepads mit Standardbelegung werden automatisch erkannt (Steuerkreuz oder Analogstick, A/B, Select/Start). Einzelne CPU-Befehle lassen sich im Debugger-Panel ausführen, wenn das Spiel pausiert ist.

## Architektur

- `core/` – gemeinsame Bausteine: `MemoryBus`, `CpuBase`, `Clock`/`Timer`, `Cartridge`/`RomLoader`/`RomFormat`, Save-State-Envelope und `SaveStateSlots`
- `systems/` – ein Ordner pro Konsole mit eigener CPU, Grafik, Sound und Mappern; `systems/nes/` enthält `Cpu6502`, `Ppu`, `Apu`, `Nes`, `Mapper`/`Mapper0`, `InesParser`, `NesCartridge` und `Timing`
- `frontend/` – Bedienoberfläche (Web): `index.html`, `styles.css`, `app.js`, `input.js`, `audio.js`
- `debugger/` – CPU-Ansicht, Disassembler, Breakpoints, Einzelschritt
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
- **Save-States**: `system.serializeState()` liefert einen JSON-fähigen Snapshot; `serializeState()` aus `core/SaveState.js` verpackt ihn binär (`PLYCSV1\0`, Version, Länge, FNV-1a-Prüfsumme). Das Frontend speichert die Slots base64-kodiert in `localStorage`.

## Tests

`npm test` führt alle Tests unter `tests/` aus:

- `tests/core/` – MemoryBus, Clock/Timer, Save-State-Format
- `tests/nes/` – CPU (alle offiziellen Opcodes, Adressierungsarten, Interrupts, BCD), iNES-/NES-2.0-Parser, Mapper 0, PPU (Rendering, Sprites, Flags, Save-State), APU (Kanäle, Hüllkurven, Sample-Puffer), System-Integration, Demo-ROM
- `tests/debugger/` – Disassembler, Breakpoints, Einzelschritt

Die Demo-ROM `tests/roms/polycore-demo.nes` wird vollständig aus dem Quelltext in `scripts/make-test-rom.js` mit dem eigenen Mini-Assembler gebaut. Sie enthält keine fremden Daten und darf frei weitergegeben werden.

## Rechtliches

PolyCore enthält keine urheberrechtlich geschützten ROMs, BIOS-Dateien oder Firmware. Nutzer müssen eigene Sicherungen ihrer legal erworbenen Datenträger selbst erstellen und bereitstellen. Das Projekt enthält keine Schlüssel und keine Kopierschutz-Umgehung. Die mitgelieferte Demo-ROM ist selbst erzeugter Code; für Tests und Entwicklung dürfen nur frei lizenzierte Homebrew-ROMs oder eigene Sicherungen verwendet werden.

## Mitmachen

Issues und Pull Requests sind willkommen. Für neue Systeme bitte zuerst ein Issue mit dem Umfang aufmachen. Neue Kerne sollen eigene Tests mitbringen und nur frei lizenzierte Test-ROMs verwenden; die Regeln aus „Rechtliches“ gelten für alle Beiträge.
