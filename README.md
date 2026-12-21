# PolyCore

PolyCore ist ein quelloffener Multi-Konsolen-Emulator: ein Projekt, ein Frontend, so viele Systeme wie möglich. Jeder Systemkern wird selbst gebaut, getestet und dokumentiert – von NES, Game Boy und PlayStation 1 über Nintendo 64, Dreamcast und PlayStation 2 bis hin zu GameCube, Wii, Xbox 360 und PlayStation 3. Schritt für Schritt, von leicht nach schwer.

Rein legal: keine ROMs, keine BIOS-Dateien, keine Firmware und keine Schlüssel im Repository.

## Ziel

PolyCore vereint klassische und moderne Spielkonsolen in einer einzigen, sauberen Anwendung. Die Kerne sind unabhängig vom Frontend aufgebaut, teilen sich aber eine gemeinsame Basis für Speicherbus, Timer, Cartridge-Laden, Save-States und Debugger. So kann ein neues System später als eigener Ordner unter `systems/` entstehen, ohne das Frontend neu zu schreiben.

## Systeme (Roadmap)

**Phase 1, klassisch**

- NES – **in Arbeit, Runde 2 fertig** (siehe Status)
- Game Boy / Game Boy Color
- Master System / Game Gear – **Kern fertig, Runde 3** (noch nicht im Frontend registriert)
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

## Status – Runde 3 (Sega Master System / Game Gear)

Runde 3 ergänzt den zweiten echten Systemkern: `systems/sms/` ist ein gemeinsamer Kern für Sega Master System und Game Gear in reinem JavaScript (ES-Module, keine Abhängigkeiten, kein Boot-ROM). `frontend/`, `debugger/`, `core/` und `systems/gb/` blieben unverändert; die Registrierung im Frontend übernimmt ein späterer Schritt.

- **Z80-CPU (`Z80.js`)**: vollständiger dokumentierter Befehlssatz inklusive CB-, DD/FD-, ED- und DDCB/FDCB-Präfixen, allen Flags (S, Z, H, P/V, N, C; DAA, 16-Bit-ADC/SBC, Blockbefehle, Rotations-/Bitbefehle), T-State-Zyklen pro Befehl, IX/IY-Adressierung mit Displacement, HALT, EI-Verzögerung, NMI, IRQ in IM 0/1/2, RETI/RETN sowie den üblichen undokumentierten IXH/IXL-Formen.
- **VDP (`Vdp.js`)**: Mode 4 (SMS/GG) sowie die TMS-ähnlichen Modi 0 (Graphics I), 1 (Text 40×24 … 240×192), 2 (Graphics II) und 3 (Multicolor); 16 KiB VRAM, 32 Farben in zwei 16-Farben-Paletten (CRAM 0–15 Hintergrund, 16–31 Sprites; das CPT-Bit im Name-Table-Eintrag wählt für Hintergrund-Tiles zwischen beiden; SMS 6-Bit-`%00BBGGRR`, Game Gear 12-Bit in 64 CRAM-Bytes), Backdrop aus R7. Mode 4 mit 8×8- und 8×16-Sprites, 2×-Zoom, H-/V-Flip, Early-Clock, Sprite-Tile-Bit 8 über R6, Priorität (BG-Priority-Bit), linke 8 Pixel ausblendbar, 8-Sprite-Limit pro Zeile (9. Sprite setzt Overflow) und 64-Sprite-SAT mit `$D0`-Terminator (im 192-Zeilen-Modus); TMS-Modi mit 32 Sprites und 4-Sprite-Limit pro Zeile. Kollisions- und Overflow-Flags werden beim Lesen des Statusports gelöscht. Scroll-Register R8/R9 inklusive Frame-Latch für R9, HScroll-Sperre für Zeilen 0–1 und VScroll-Sperre für Spalten 24–31. Line-Interrupt mit R10-Zähler, Reload außerhalb der aktiven Zeilen und Pending-Flag; VBlank-/Frame-Interrupt bei Zeile 192 (IRQ über R1); NMI kommt hardwaregerecht von Pause (SMS) bzw. Start (GG). V/H-Counter über `$7E`/`$7F`. Framebuffer: SMS 256×192, Game Gear 160×144 (Ausschnitt x=48, y=24). Timing: 342 Dots/Zeile, 228 CPU-Zyklen/Zeile, 262 Zeilen NTSC (313 PAL-Option), 59.736 CPU-Zyklen pro NTSC-Frame, CPU-Takt 3.579545 MHz.
- **PSG (`Psg.js`)**: SN76489 mit drei Rechteckkanälen (10-Bit-Tonregister, Periode 0/1 als DC-Pegel) und 16-Bit-LFSR-Rauschkanal (White-Noise-Taps 0&3, Periodic-Modus, Raten `$10/$20/$40` oder Tone-2-Periode, LFSR-Reset bei Noise-Write), Latch-/Datenprotokoll und exakter 16-stufiger Dämpfungstabelle. Hardware hat **keine ADSR-Hüllkurven**; die „Hüllkurve“ ist die 4-Bit-Lautstärkeabschwächung pro Kanal (0 = voll … 15 = stumm), die Software in 16 Stufen schreiben kann. Game-Gear-Stereo-Register (`$06`, Bits 0–3 rechts, 4–7 links) mit getrenntem Links-/Rechts-Mix. Abtastung mit konfigurierbarer Sample-Rate (Standard 44100 Hz), mono für SMS, stereo-interleaved für GG.
- **Sega-Memory-Mapper (`Mapper.js`)**: Register `$FFFC`–`$FFFF` (ROM-Write-Enable, Cartridge-RAM-Enable, RAM-Bank, Bank-Shift, drei 16-KiB-ROM-Bänke für Slots 0/1/2; erste 1 KiB von Slot 0 bleibt fest auf Bank 0), 8 KiB System-RAM gespiegelt unter `$C000`–`$FFFF`, 2×8 KiB Cartridge-RAM in Slot 2 bei gesetztem Enable-Bit. Kleine ROMs werden modulo ihrer Größe gemappt.
- **System (`Sms.js`)**: ein Kern für beide Modelle über die Option `model: 'sms' | 'gg'` (oder automatisch aus dem Cartridge-Header); Größen 256×192 bzw. 160×144. Speicherkarte `$0000–$BFFF` ROM/Mapper, `$C000–$FFFF` RAM; I/O-Dekodierung über das niedrige Portbyte inklusive Spiegelung: `$3E`/`$3F` Memory-/I/O-Control, `$40–$7F` PSG-Schreiben bzw. V/H-Counter-Lesen, `$80–$BF` VDP-Daten/-Control, `$C0–$FF` Controller (`$DC`/`$DD`, aktive-low, Spieler 1 und 2). Game-Gear-Register `$00–$06`: Start-Taste (Bit 7 aktiv low), Region/NTSC-Bits und Stereo `$06`. Pause (SMS) und Start (GG) lösen NMI mit Flankenerkennung aus und werden im NMI-Handler des jeweiligen Spiels bedient. Sauberer Reset ohne Boot-ROM (PC=0, VDP/PSG/Mapper im Reset-Zustand).
- **ROM-Parser**: `.sms`/`.gg` roh, optionales 512-Byte-Copier-Header wird entfernt; Sega-Header `TMR SEGA` bei `$7FF0` mit Prüfsumme, Produktcode (BCD), Version, Region (SMS/GG, Japan/Export) und Größenangabe; Modell- und Region-Option überschreibbar.
- **Save-States**: `saveState()`/`loadState()` erfassen den ganzen Kern (CPU inklusive Alternate-Registern, IFF, IM, HALT/EI-Verzögerung und Zyklen; VDP inklusive VRAM, CRAM, Register, Latch, Adress-/Codelogik, Zähler, Scroll-Latch, IRQ-/Statusflags, Timing und Framebuffer; PSG inklusive Kanälen, LFSR, Stereo und Takt-Akkumulator; Mapper inklusive RAM und Cartridge-RAM; Sample-Puffer, Sample-Akkumulator, Eingaben und GG-Register). Der Snapshot ist JSON-serialisierbar.
- **Demo-ROMs und Generator**: eigene, selbst erzeugte 32-KiB-ROMs ohne fremde Daten (Generator `scripts/make-sms-roms.js` mit eigenem Mini-Z80-Assembler `scripts/asmz80.js`, `npm run roms:sms`):
  - `tests/roms/polycore-sms-demo.sms` – Sega-Header (Region SMS Export), Mode 4, Hintergrund aus blauen und rot-weiß karierten Tiles, VBlank-IRQ mit automatischem Scrollen (R8) und variierender PSG-Tonhöhe, zwei 8×8-Sprites (Spieler-Sprite per Steuerkreuz bewegbar, zweites Sprite wandert automatisch), Pause-NMI-Zähler.
  - `tests/roms/polycore-gg-demo.gg` – gleiches Demo für Game Gear (Region GG Export), 160×144-Ausschnitt, Stereo-Register `$06` (Kanal 0 rechts, Kanal 1 links), Start-Taste über Port `$00` und Start-NMI.
- **Tests**: 46 neue Tests unter `tests/sms/` (Z80-Befehle/Flags/Zyklen, VDP-Timing/-Bild/Sprites/IRQs, PSG, Mapper, System-I/O, Game-Gear-Modus, Save-State-Roundtrip, Demo-ROMs); zusammen mit den bestehenden Tests **305 Tests, alle grün**.

### Was noch nicht (oder nur eingeschränkt) funktioniert (SMS/GG)

- **Hardware-Realität statt Wunschliste**: Der SMS-/GG-VDP hat 32 Farben in zwei 16-Farben-Paletten (nicht vier unabhängige Paletten); umgesetzt ist die echte Aufteilung mit CPT-Umschaltung. VBlank löst wie auf echter Hardware einen IRQ aus, NMI kommt von Pause/Start. Der SN76489 hat keine ADSR-Hüllkurven, sondern die 16-stufige Dämpfungstabelle.
- **VDP**: Die TMS-Modi 0–3 sind funktional, aber ohne exotische Glitches, ohne 224-/240-Zeilen-Modi (SMS2/GG) und ohne die SMS1-Masken-/Zoom-Bugs; in Mode 3 wird das vereinfachte 2-Byte-pro-Tile-Layout verwendet. Die Darstellung ist scanline-basiert (Rendering am Zeilenende), nicht dot-genau; Mid-Scanline-Effekte wirken daher zeilenweise. PAL ist nur als Timing-Option vorhanden (313 Zeilen), nicht gegen PAL-Software geprüft. VDP-RAM-Zugriffe während aktiver Anzeige werden nicht gestallt.
- **Z80**: dokumentierte Befehle, Flags und Zyklen sind implementiert und getestet; undokumentierte Opcodes (außer IXH/IXL/DDCB-Kopien) und exotische Bus-Timings (Contention, Refresh, genaue M-Zyklen) fehlen. Für Block-I/O-Befehle (INI/OUTI) sind die undokumentierten Flag-Bits genähert.
- **Mapper**: kein ROM-Write-Enable/Flash-Verhalten, kein Codemasters-Mapper, keine Batterie-Erkennung; Cartridge-RAM ist zwei 8-KiB-Bänke in Slot 2, RAM-Enable über `$FFFC` Bit 4 wird nicht als Overlay über dem System-RAM modelliert. Memory-Control-Register werden gespeichert, deaktivieren aber die I/O- oder RAM-Bereiche nicht.
- **PSG**: Rausch- und Tonkanäle werden pro 16 CPU-Zyklen getaktet; Filter, nichtlineare Mischung und der genaue Einschwing-Akkumulator fehlen. Die Sample-Rate ist konfigurierbar, die Ausgabe ist eine einfache Summe.
- **Game Gear**: kein Farb-LCD-Ghosting, keine TV-/Kabel-Erkennung, keine GG-spezifischen Extended-Register außer Start/Region/Stereo.
- **Frontend**: Der SMS/GG-Kern ist bewusst noch nicht im Frontend oder Debugger registriert.

## Status – Runde 2 (NES)

Runde 1 hat das Fundament gelegt, Runde 2 macht den NES-Kern spielbar. Parallel wurde das ausgebaute Frontend/Debugger mit `main` zusammengeführt und nutzt für NES jetzt den echten Kern (`core/` + `systems/nes/`) über einen Adapter (`frontend/src/nes-adapter.js`); alle anderen Systeme laufen weiter auf dem Mock-8-Demo-Kern.

- **Gemeinsamer Kern (`core/`)**: unverändert seit Runde 1 – Speicherbus (`MemoryBus`), CPU-Basisklasse (`CpuBase`), `Clock`/`Timer`, Cartridge-Interface mit `RomLoader`/`RomFormat`, Save-State-Format (binärer Rahmen mit Magic, Version, Länge und FNV-1a-Prüfsumme) sowie `SaveStateSlots`.
- **NES-CPU (`Cpu6502`)**: alle 151 offiziellen 6502-Befehle plus alle 105 inoffiziellen Opcodes. Stabile inoffizielle Befehle (LAX, SAX, DCP, ISC, SLO, RLA, SRE, RRA, ANC, ALR, ARR, SBX, LAS, NOP-Varianten) sind voll implementiert; instabile Opcodes sind klar dokumentiert genähert (ANE mit `$EE`, SHx/TAS mit High-Byte-Näherung, JAMs halten die CPU an). `UNOFFICIAL_OPCODE_COUNT` und `UNOFFICIAL_OPCODE_NAMES` listen sie auf. Weiterhin Seiten-Wechsel-Strafzyklen, NMI/IRQ/Reset, BCD optional.
- **NES-PPU (`Ppu`)**: Dot-Pipeline statt Scanline-Renderer. Hintergrund-Shift-Register mit Reload/Fetch-Zyklen, Sprite-Evaluation in den Dots 65–256 (2 Dots pro Sprite, 8-Sprite-Limit, Overflow-Flag), Sprite-Fetches 257–320 inklusive Dummy-Reads leerer Slots (für MMC3-A12), Pixelausgabe pro Dot, Loopy-Scrolling, Mid-Scanline-Registerwechsel (Maske/Scrollen/`$2006`), Sprite-0-Hit pro Dot, VBlank/NMI exakt bei Scanline 241 Dot 1, Odd-Frame-Skip, Scanline 0 ohne Sprites. Save-State enthält die komplette Pipeline.
- **NES-APU (`Apu`)**: zwei Puls-Kanäle, Dreieck, Rauschen, Hüllkurven, Längen-Zähler (Load nur bei aktivem Kanal, Halt, Disable löscht), extrahierte `SweepUnit` (Zielberechnung, Kanal-1/2-Negate, Overflow-Muting, Divider/Reload) und **DMC-Kanal** (`$4010`–`$4013`: Sample-Fetch über den CPU-Bus, 16 NTSC-Raten, Loop, IRQ, ±2-Delta, Direct Load `$4011`, TND-Mix). **Frame-Sequencer** mit exakten 4-Schritt-Zeitpunkten (7457/14913/22371/29829, Periode 29830, IRQ bei 29829) und 5-Schritt-Modus (7457/14913/22371/37281, Periode 37282, kein IRQ, sofortiger Quarter+Half-Clock beim `$4017`-Write). `$4015`-Statusbits inklusive DMC aktiv/IRQ; `irqLine` speist Frame- und DMC-IRQ in die CPU.
- **Cartridge-Format**: iNES 1.0 und NES 2.0 (inkl. Exponent-Multiplier-Größen, RAM-Shift, TV-Region, Trainer, Four-Screen) sowie **Mapper 0 (NROM)**, **1 (MMC1)**, **2 (UxROM)**, **3 (CNROM)** und **4 (MMC3 / TxROM)**. MMC1 mit seriellem Port, PRG-Modi 0–3, CHR 8 KiB/4 KiB und Mirroring inklusive Single-Screen; UxROM mit festem oberen 16-KiB-Bank; CNROM mit CHR-8-KiB-Bänken; MMC3 mit Bankregistern R0–R7, PRG-/CHR-Inversion, Mirroring-Kontrolle und A12-Scanline-IRQ. Alle Mapper haben Save-State-Unterstützung.
- **Demo-ROMs**: drei selbst erzeugte Homebrew-ROMs, alle aus `scripts/make-test-rom.js` mit dem eigenen Mini-Assembler gebaut (CC0-1.0):
  - `tests/roms/polycore-demo.nes` – NROM, Hintergrund, Sprite per Steuerkreuz.
  - `tests/roms/polycore-mmc1-scroll.nes` – MMC1, 64 KiB PRG, 16 KiB CHR, vertikales Mirroring per Control-Register, NMI-Scrolling, OAM-DMA-Sprites, PRG-Bankwechsel (Frame 30) und CHR-Bankwechsel (Frame 60).
  - `tests/roms/polycore-mmc3.nes` – MMC3, 32 KiB PRG, 16 KiB CHR, BG-Pattern-Table `$1000`/Sprites `$0000`, CHR-Banking, PRG-Bankwechsel (Frame 30), NMI-Scrolling/Sprites und ein scanline-genauer MMC3-IRQ, der mitten im Bild auf eine andere CHR-Bank für den unteren Bildbereich umschaltet.
- **Web-Frontend (`frontend/`)**: Systemauswahl (NES = echter Kern, alle anderen = Mock-8-Demo), ROM per Dateiauswahl oder Drag & Drop, Canvas-Ausgabe mit Seitenverhältnis, Tastatur- und Gamepad-Steuerung mit Belegung im Dialog, Pause/Einzelschritt/Reset, vier Save-State-Slots pro System (im Browser via `localStorage`), Lautstärke/Stumm, Ton über Web Audio, Debugger-Dock.
- **Debugger (`debugger/`)**: eigenständiges Panel (`src/debugger-panel.js`, `debugger.css`) mit CPU-Registern und Flags (6502-Layout für NES, Paare für Mock-8), Disassembler um den PC, Speicher-Hex-Viewer, Breakpoints, Einzelschritt, Lauf/Pause/Reset. Der 6502-Disassembler steckt im NES-Adapter.
- **Tests**: 259 Tests mit dem eingebauten Node-Testrunner, alle grün (`node --test` über Kern-, Frontend- und Debugger-Tests). Neu in Runde 2: inoffizielle CPU-Opcodes, Mapper 1–4 inklusive Integration (Mirroring → PPU, IRQ → CPU), Dot-PPU-Timing, APU-Erweiterungen (DMC, Frame-Timing, SweepUnit, Save-State) und Tests der beiden neuen Demo-ROMs.

### Was funktioniert

- Der komplette NES-Startpfad: Reset-Vektor, VBlank-Warten, CPU/PPU/APU-Taktung, NMI, OAM-DMA, Controller-Abfrage.
- Die drei Demo-ROMs starten, zeichnen Hintergrund und Sprites, scrollen und wechseln PRG-/CHR-Bänke; die MMC3-Demo erzeugt einen echten IRQ-Split mitten im Bild.
- Dot-genaue PPU-Effekte: Mid-Scanline-Masken-/Scrollwechsel, Sprite-0-Hit auf den exakten Dot, Sprite-Evaluation mit 8-Sprite-Limit und Overflow, VBlank/NMI-Timing.
- DMC-Samples, exakter 4/5-Schritt-Frame-Sequencer, Sweep-Unit und Längen-Zähler.
- Save-State-Roundtrip (CPU, PPU inklusive Dot-Pipeline, APU inklusive DMC/Sweep, RAM, Mapper, Cartridge-RAM) im Kern und über die Weboberfläche.
- Browser-Frontend mit echtem NES-Kern: `polycore-demo.nes` läuft auf dem echten 6502/PPU/APU-Kern, Steuerkreuz bewegt den Sprite, Debugger liest Register, PC, Speicher und Disassembler aus dem Kern, Breakpoints/Einzelschritt/Save-States funktionieren.

### Was noch nicht (oder nur eingeschränkt) funktioniert

- **Mapper 5 und höher** werden mit einer klaren Fehlermeldung abgelehnt. Bei MMC1 sind das Ignorieren von Schreibzugriffen in direkt aufeinanderfolgenden Zyklen und der PRG-RAM-Disable-Bit nicht modelliert; bei MMC3 der PRG-RAM-Protect und der A12-Revision-Filter (jede A12-Flanke taktet den Zähler). Mapper 2/3 sind bewusst minimal (UxROM ohne Bus-Conflicts, CNROM ohne PRG-Bankwechsel).
- **PPU**: Dot-Pipeline ist vorhanden, aber Open-Bus-Verhalten, CPU-Zyklus-exakte Bus-Kollisionen und exotische Hardware-Glitches fehlen. Legacy-Helfer `renderScanline()` bleibt für ältere Tests erhalten.
- **APU**: DMC-DMA-Stalls (1–4 Zyklen pro Byte) und der 3/4-Zyklus-Delay nach `$4017`-Writes sind nicht modelliert (Reset wirkt sofort); Filterung/Mischung bleibt eine einfache nichtlineare Näherung ohne Hoch-/Tiefpass.
- **CPU**: instabile inoffizielle Opcodes sind genähert; kein Cycle-genaues Bus-Timing, kein Decimal-Modus auf dem NES (2A03).
- **PAL/Dendy**: Timing-Konstanten sind vorhanden, aber nicht gegen echte PAL-Software geprüft.
- **Frontend**: außer NES läuft jedes System auf dem Mock-8-Demo-Kern (echte Kerne folgen); kein Vollbild, keine Spieleliste; Save-States liegen nur lokal im Browser. Die Systembeschreibung des NES-Adapters nennt noch NROM/Mapper 0, und es gibt keinen VRAM/OAM-Viewer; Save-States enthalten keinen Framebuffer. Ein Desktop-Wrapper (Tauri/Electron) kommt später.
- Kein Test gegen kommerzielle ROMs – absichtlich. Die Tests nutzen ausschließlich selbst erzeugte Programme.

## Schnellstart

Voraussetzungen: Node.js 20 oder neuer (entwickelt mit Node 24). Es gibt **keine** npm-Abhängigkeiten.

```bash
npm test          # alle Tests ausführen (node --test)
npm test --prefix frontend   # nur Frontend-/Debugger-Tests
npm start         # Frontend unter http://localhost:3000 starten
npm run build     # statische Dateien nach dist/ bauen
npm run preview   # dist/ unter http://localhost:3000 ausliefern
npm run roms      # NES-Demo-Test-ROMs neu aus dem Quelltext bauen
npm run roms:sms  # SMS- und Game-Gear-Demo-ROMs neu aus dem Quelltext bauen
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
- `systems/` – ein Ordner pro Konsole mit eigener CPU, Grafik, Sound und Mappern; `systems/nes/` enthält `Cpu6502`, `Ppu`, `Apu`, `Nes`, `Mapper`/`Mapper0`–`Mapper4`, `InesParser`, `NesCartridge` und `Timing`; `systems/sms/` enthält `Z80`, `Vdp`, `Psg`, `Mapper`, `Sms`, ROM-Parser und `index.js`
- `frontend/` – Bedienoberfläche (Web): `index.html`, `serve.mjs`, `src/` mit `app.js`, `nes-adapter.js` (Brücke zum echten NES-Kern), `core-registry.js` (NES → echter Kern, sonst Mock-8), `mock-core.js`, `input.js`, `audio.js`, `save-states.js`, `display.js`; Tests unter `frontend/tests/`
- `debugger/` – eigenständiges Debugger-Panel: `src/debugger-panel.js`, `debugger.css`, Formatierung; Test unter `debugger/tests/`
- `tests/` – Unit-Tests, Hilfsdateien und die selbst erzeugten Test-ROMs unter `tests/roms/`
- `scripts/` – Mini-6502-Assembler (`asm6502.js`), NES-Test-ROM-Generator (`make-test-rom.js`), Mini-Z80-Assembler (`asmz80.js`), SMS-/GG-Test-ROM-Generator (`make-sms-roms.js`), statischer Server (`serve.js`) und Build (`build.js`)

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
- **Save-States**: `system.serializeState()` liefert einen JSON-fähigen Snapshot; `serializeState()` aus `core/SaveState.js` verpackt ihn binär (`PLYCSV1\0`, Version, Länge, FNV-1a-Prüfsumme). Das Frontend speichert die Slots base64-kodiert in `localStorage`.

## SMS-/Game-Gear-Kern im Detail

- **Ein Kern, zwei Modelle**: `new Sms(cartridge, { model: 'sms' | 'gg', region: 'ntsc' | 'pal', sampleRate })` bzw. `createSmsSystem(romBytes, options)`. Ohne `model` entscheidet der Sega-Header (Region 5/6/7 = Game Gear), sonst SMS. Breite/Höhe und Framebuffer ergeben sich aus dem Modell (256×192 bzw. 160×144); der VDP rendert intern 256×192 und schneidet für Game Gear den sichtbaren Bereich x=48..207, y=24..167 aus.
- **CPU**: `Z80` arbeitet auf einem Bus mit `read8`, `write8`, `in8`, `out8`. `step()` führt genau einen Befehl aus und liefert dessen T-State-Zahl; IRQs werden an Befehlsgrenzen angenommen (IM 0/1 auf `$0038`, IM 2 über Vektor `(I<<8)|$FF`, SMS-Datenbus `$FF`), NMI springt auf `$0066`. `HALT` bleibt bis zum Interrupt stehen (4 Zyklen je Schritt).
- **VDP**: Port `$BF` nimmt Adress-/Registerkommandos an (erster Byte low, zweiter Byte `CD A13..A8`), Port `$BE` liest/schreibt Daten mit Puffer und Auto-Inkrement (14-Bit-Wrap). Register 0–10 wie beim SMS-Standard: Mode-/IRQ-/Blend-Bits, Name-Table-Basis, TMS-Tabellen, SAT-Basis, Sprite-Pattern-Bit 8, Backdrop, Scroll X/Y, Line-IRQ-Reload. Der Line-Zähler wird in den aktiven Zeilen 0–192 dekrementiert (Underflow setzt Pending und lädt R10), in den VBlank-Zeilen 193–261 neu geladen; sichtbare Zeilen werden am Zeilenende mit den dann gültigen Registern gerendert. Status (`$BF` lesen) liefert VBlank/Frame (Bit 7), Overflow (Bit 6), Kollision (Bit 5) und löscht alle Flags.
- **Timing**: `Vdp.stepCpuCycles(cycles)` rechnet 2 CPU-Zyklen = 3 Master-Dots; 59736 CPU-Zyklen = 89604 Dots = 262×342 Dots = ein NTSC-Frame.
- **Sound**: `Psg.write(byte)` implementiert das Latch-/Datenformat (Kanäle 0–2 Ton, Kanal 3 Noise, jeweils Volume), `Psg.step(cpuCycles)` taktet intern alle 16 CPU-Zyklen. `mix()`/`mixStereo()` liefern die aktuelle Ausgabe; `Sms.step()` erzeugt Samples (SMS mono, GG stereo-interleaved) und `drainSamples()` gibt sie als `Float32Array` zurück.
- **Eingaben**: `setButtons(0|1, SMS_BUTTONS-Maske)` für Spieler 1/2 (Ports `$DC`/`$DD`, aktiv low), `setPause(pressed)` (SMS) und `setStart(pressed)` (GG, Port `$00` Bit 7 und NMI-Flanke).
- **Save-State**: `system.saveState()` liefert ein JSON-fähiges Objekt, `loadState(obj)` stellt es wieder her – inklusive Framebuffer und Sample-Puffer.

## Tests

`npm test` führt alle Tests im Repository aus (`node --test`, 305 Tests):

- `tests/core/` – MemoryBus, Clock/Timer, Save-State-Format
- `tests/nes/` – CPU (alle offiziellen und inoffiziellen Opcodes, Adressierungsarten, Interrupts, BCD), iNES-/NES-2.0-Parser, Mapper 0–4, PPU (Rendering, Sprites, Flags, Save-State, Dot-Pipeline/Mid-Scanline-Timing), APU (Kanäle, Hüllkurven, Sample-Puffer, DMC, Frame-Sequencer, Sweep-Unit), System-Integration und Demo-ROMs
- `tests/sms/` – Z80 (Befehle, Flags, Zyklen, Präfixe, Interrupts), VDP (Ports, CRAM, Timing, Line-/VBlank-IRQ, Mode 4 inkl. Sprites/Limits/Scroll/Priorität, Modi 0–3, GG-Ausschnitt), PSG (Töne, Rauschen, Dämpfungstabelle, Stereo), Sega-Mapper, System-I/O und Game-Gear-Register, Save-State-Roundtrip sowie SMS-/GG-Demo-ROMs
- `tests/helpers/` – Test-Hilfen (iNES-ROM-Bau, 6502-Assembler-Fixtures)
- `frontend/tests/` – Frontend-Logik inkl. Adapter zum echten NES-Kern (ROM-Laden, Frame-Budget, Eingabe, Framebuffer, Debugger-Snapshot, 6502-Disassembler, Speicher, Breakpoints, Save-States, Mock-Fallback) und Mock-8-Referenzkern
- `debugger/tests/` – Formatierung (Hex, Adressen, Hex-Dump)

Die drei NES-Demo-ROMs `polycore-demo.nes`, `polycore-mmc1-scroll.nes` und `polycore-mmc3.nes` werden vollständig aus dem Quelltext in `scripts/make-test-rom.js` mit dem eigenen Mini-Assembler gebaut. Die beiden SMS-/GG-Demo-ROMs `polycore-sms-demo.sms` und `polycore-gg-demo.gg` entstehen ebenso aus `scripts/make-sms-roms.js` mit `scripts/asmz80.js`. Alle Demo-ROMs enthalten keine fremden Daten und dürfen frei weitergegeben werden.

## Rechtliches

PolyCore enthält keine urheberrechtlich geschützten ROMs, BIOS-Dateien oder Firmware. Nutzer müssen eigene Sicherungen ihrer legal erworbenen Datenträger selbst erstellen und bereitstellen. Das Projekt enthält keine Schlüssel und keine Kopierschutz-Umgehung. Die mitgelieferten Demo-ROMs sind selbst erzeugter Code; für Tests und Entwicklung dürfen nur frei lizenzierte Homebrew-ROMs oder eigene Sicherungen verwendet werden.

## Mitmachen

Issues und Pull Requests sind willkommen. Für neue Systeme bitte zuerst ein Issue mit dem Umfang aufmachen. Neue Kerne sollen eigene Tests mitbringen und nur frei lizenzierte Test-ROMs verwenden; die Regeln aus „Rechtliches“ gelten für alle Beiträge.
