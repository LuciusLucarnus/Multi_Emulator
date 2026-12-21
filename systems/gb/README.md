# PolyCore – Game Boy / Game Boy Color Core (`systems/gb`)

Game-Boy- (DMG) und Game-Boy-Color-Core (CGB) für PolyCore, geschrieben in
C++17 ohne externe Abhängigkeiten. Der Core startet im Post-Boot-Zustand
(kein Boot-ROM nötig, kein Boot-ROM enthalten) und wird über eine kleine
C-API eingebunden (Adapter, siehe unten).

Stand: Branch `freebuff/gb-core`. Der Branch wurde von `main` abgezweigt, als
dort nur die README lag; der gemeinsame Kern auf `main` ist inzwischen in
JavaScript entstanden (`core/`, `frontend/`). Dieser Core ist eigenständig und
lässt sich über den Adapter (C-API) bzw. einen WASM-/FFI-Wrapper anbinden.

## Aufbau

```
systems/gb/
├── Makefile                     Build: Tests, Runner, Test-ROMs
├── README.md                    diese Datei
├── include/polycore/gb/
│   ├── gb_adapter.hpp           markierte Adapter-Schicht (C-API, Plug-Point)
│   ├── gameboy.hpp              komplette Maschine (Speicherkarte, IO, DMA, Save-State)
│   ├── gb_bus.hpp               kleine Bus-/IRQ-Schnittstelle (read/write/tick/IRQ)
│   ├── cpu.hpp                  Sharp SM83
│   ├── ppu.hpp                  PPU (DMG + CGB)
│   ├── apu.hpp                  APU (4 Kanäle, 44,1 kHz)
│   ├── timer.hpp                DIV/TIMA/TMA/TAC
│   ├── serial.hpp               Serial-Stub (Link-Port)
│   ├── joypad.hpp               P1/JOYP + Joypad-IRQ
│   ├── cartridge.hpp            Header, ROM-only, MBC1, MBC3 (+RTC), MBC5
│   └── state.hpp                binärer (De-)Serializer für Save-States
├── src/                         Implementierung (*.cpp)
├── tools/gb_runner.cpp          Headless-Runner: ROM laden, N Frames, optional PPM
└── tests/
    ├── test_framework.hpp       winziges eigenes Test-Framework
    ├── test_main.cpp            Test-Runner
    ├── test_bus.hpp             Test-Bus, IRQ-Sink
    ├── test_cpu.cpp             CPU-Befehle, Flags, Timing, Interrupts, HALT
    ├── test_timer.cpp           Timer
    ├── test_serial_joypad.cpp   Serial-Stub, Joypad
    ├── test_ppu.cpp             PPU-Register, Timing, STAT, DMG/CGB-Rendering
    ├── test_apu.cpp             APU-Register, Kanäle, Samples
    ├── test_cartridge.cpp       Header, Mapper, RAM, RTC, Serialisierung
    ├── test_system.cpp          ganze Maschine mit Test-ROMs, Save-State, C-API
    └── roms/make_test_roms.py   erzeugt die eigenen Test-ROMs (Python 3)
```

## Was implementiert ist

### CPU (Sharp SM83)
- Alle dokumentierten Befehle (inkl. CB-Präfix), korrekte Zyklenzahlen pro
  M-Cycle, alle Flags (Z, N, H, C), DAA, 8-/16-Bit-Arithmetik, Sprünge,
  Aufrufe, Stapel, `LD HL, SP+e8`, `ADD SP, e8`.
- Interrupts: IE/IF, IME, Priorität, Vektor `0x40 + 8*bit`, 20 T-Cycles
  Ausführungszeit, `RETI`, `EI`-Verzögerung (greift nach dem Folgebefehl),
  `EI; HALT`-Sonderfall, HALT-Bug, Aufwachen aus HALT mit IME=0.
- Undefinierte Opcodes sperren die CPU (Lock-Zustand, 1 M-Cycle pro Schritt).

### Speicher und IO
- Vollständige Speicherkarte: ROM, VRAM (2 Bänke im CGB), externe RAM,
  WRAM (8 Bänke im CGB über SVBK, Echo-RAM), OAM, IO, HRAM, IE.
- OAM-DMA (FF46): 1 M-Cycle Verzögerung, danach 160 Bytes im Takt von
  1 Byte pro M-Cycle, umgeht die OAM-Sperren.
- CGB: KEY1 + STOP für den doppelten CPU-Takt (PPU/APU laufen weiter im
  Basistakt), SVBK, VBK, HDMA/GDMA (FF51–FF55, vereinfacht, siehe Grenzen).

### Timer
- DIV (FF04) als oberer Teil des Systemzählers, TIMA/TMA/TAC mit allen vier
  Frequenzen (4096/262144/65536/16384 Hz), Überlauf mit 4-Cycle-Verzögerung,
  Reload aus TMA und Timer-Interrupt, Schreiben von TIMA während der
  Reload-Phase bricht den Reload ab.

### PPU (DMG + CGB)
- Register LCDC, STAT, SCY, SCX, LY, LYC, BGP, OBP0/1, WY, WX sowie
  CGB: VBK, BCPS/BCPD, OCPS/OCPD, OPRI.
- Modi 2/3/0/1 mit dokumentiertem Timing (80/172/204 Dots, 456 Dots pro
  Zeile, 154 Zeilen), LY/LYC-Koinzidenz, STAT-IRQ (flankengetriggert, mit
  Stat-Line-Logik), VBlank-IRQ, Frame-Abschluss beim VBlank-Start.
- Zugriffssperren: VRAM in Modus 3, OAM in Modus 2/3, Paletten-RAM in
  Modus 3 (Schreiben ignoriert, Auto-Inkrement läuft trotzdem), OAM-DMA
  schreibt vorbei an den Sperren; LCD aus = frei.
- Rendering pro Scanline beim Wechsel in Modus 3: Background mit SCX/SCY,
  Window mit WY/WX und eigenem Zeilenzähler, Tile-Daten 0x8000/0x8800,
  BG-/Window-Maps 0x9800/0x9C00.
- Sprites: 8x8 und 8x16, X-/Y-Flip, max. 10 pro Zeile (OAM-Reihenfolge),
  Priorität DMG (kleineres X, dann OAM) / CGB (OAM-Reihenfolge),
  OBJ-hinter-BG-Bit, Palette 0/1 (DMG) bzw. 8 Paletten (CGB),
  Farbindex 0 ist transparent.
- CGB: BG-Attributkarte (Palette, VRAM-Bank, H-Flip, V-Flip, BG-Priorität),
  RGB555-Paletten, LCDC.0-Regel (DMG: BG weiß, OBJ sichtbar; CGB: BG
  sichtbar, OBJ immer oben), BGP/OBP werden im CGB-Modus ignoriert.
- Framebuffer: 160x144, je Pixel `uint32_t` im Format `0xAARRGGBB`.
  DMG-Standardpalette: `0xFF9BBC0F`, `0xFF8BAC0F`, `0xFF306230`, `0xFF0F380F`
  (änderbar über `PPU::set_dmg_palette`).

### APU
- Zwei Rechteckkanäle (Duty 12,5/25/50/75 %, Hüllkurve, Längenzyklus;
  Kanal 1 mit Frequenz-Sweep inkl. Overflow-Prüfung und Negate-Quirk),
  Wellenkanal (32 4-Bit-Samples, Lautstärkestufen, DMG-/CGB-Sperre des
  Wave-RAM), Rauschkanal (15-/7-Bit-LFSR, Teiler).
- Frame-Sequencer (Length bei Schritt 0/2/4/6, Sweep bei 2/6, Hüllkurven
  bei 7), an die DIV-Flanke gekoppelt.
- Register-Lesemasken, NR52-Power-Off-Verhalten (NR10–NR51 werden gelöscht,
  Wave-RAM bleibt; im DMG bleiben Length-Werte schreibbar).
- Stereo-Mixer (NR50/NR51), Box-Filter-Ausgabe als 44,1-kHz-Samples
  (interleaved `int16_t` L/R) über `audio_samples()` bzw. Callback.

### Serial, Joypad
- Serial-Stub: interner Takt 8192 Hz (CGB schnell 262144 Hz), 8 Bits
  werden aus SB herausgeschoben (Einsen werden hereingeschoben), danach
  Serial-IRQ. Externer Takt bleibt offen (kein Link-Partner).
  Ausgegebene Bytes werden in `serial_log()` protokolliert (für Tests und
  Debugger), damit lassen sich Test-ROMs wie ein Terminal beobachten.
- Joypad: P1-Bits 4/5 (Richtung/Aktion), alle 8 Tasten, Joypad-IRQ bei
  fallender Flanke einer ausgewählten Leitung.

### Cartridges
- Header-Parsing: Titel (15 Zeichen bei CGB-Flag), CGB-Flag (0x80 = CGB
  enhanced, 0xC0 = CGB only), Typ, ROM-/RAM-Größe, Version,
  Header-Checksumme (geprüft, nicht erzwungen).
- Erkannt und unterstützt: ROM-only (0x00, 0x08, 0x09), MBC1
  (0x01–0x03), MBC3 mit/ohne RTC (0x0F–0x13), MBC5 mit/ohne Rumble
  (0x19–0x1E). Alles andere (z. B. MBC2, MMM01, MBC6, MBC7, HuC) wird mit
  Fehlermeldung abgelehnt.
- ROM-Größen: 32 KiB bis 8 MiB (Padding auf Zweierpotenz an 16-KiB-Bänken),
  RAM 2/8/32/64/128 KiB.
- MBC1: 5-Bit-Bank + 2 Bit obere Bank, Bank-0-zu-1-Regel, Banking-Modes
  0/1 (obere Bank für 0x0000-Bereich bzw. RAM-Bank), RAM-Enable (0x0A),
  RAM-Größen-Maskierung.
- MBC3: 7-Bit-ROM-Bank (0 → 1), RAM-Bank 0–7 (maskiert) oder RTC-Register
  0x08–0x0C, RAM/RTC-Enable, Latch über 0x00→0x01. RTC mit injizierbarer
  Zeitquelle (Tests), Sekunden/Minuten/Stunden, 9-Bit-Tageszähler,
  Halt-Bit, Carry-Bit und 512-Tage-Überlauf; Latch kopiert die Zeit in die
  Leseregister, Schreiben setzt die Uhr.
- MBC5: 9-Bit-ROM-Bank (0x2000–0x2FFF + Bit 8 in 0x3000–0x3FFF), Bank 0
  im oberen Bereich erlaubt, 4-Bit-RAM-Bank.

### Save-States
- `GameBoy::save_state()` / `load_state()`: binärer Blob mit Magic
  `PGB1` (0x31424750), Version 1, ROM-Bankzahl, RAM-Größe, gesamtem
  Maschinenzustand (Mapper, CPU, PPU inkl. beider VRAM-Bänke, OAM,
  Paletten-RAM, Framebuffer, APU inkl. Wave-RAM, Timer, Serial, Joypad,
  WRAM/HRAM/IO, DMA/HDMA-Zustand, CGB-Modus, Doppeltempo, RTC) und
  abschließender FNV-1a-Prüfsumme.
- Beim Laden werden Größe, Magic, Version, Kartuschen-Identität (ROM-Bänke
  und RAM-Größe) und Prüfsumme geprüft, bevor irgendein Zustand geändert
  wird; bei Fehler bleibt die Maschine unverändert.
- Nicht im State: Serial-Log, bereits erzeugte Audio-Samples, die
  Host-Zeitbasis der RTC (die Uhr läuft beim Laden mit der neuen
  Host-Zeit weiter).
- Batterie-RAM: `save_ram()` / `load_save_ram()` bzw. über die C-API.

## Adapter (Einbindung in den gemeinsamen Kern)

`include/polycore/gb/gb_adapter.hpp` ist die markierte Adapter-Schicht. Sie
ist eine reine C-API (keine C++-Typen), damit sie sich direkt aus dem
gemeinsamen Kern, dem Debugger, dem Frontend oder einem WASM-/FFI-Wrapper
aufrufen lässt. `src/gb_adapter.cpp` ist der einzige Ort mit Klebe-Code;
der eigentliche Emulator (`core/`-Kandidaten: `GameBoy` und die Module)
bleibt unverändert.

| Aufgabe | Funktion(en) |
| --- | --- |
| Lebenszyklus | `gb_create`, `gb_destroy`, `gb_set_callbacks`, `gb_load_rom`, `gb_load_rom_file`, `gb_reset` |
| Bus lesen/schreiben | `gb_bus_read(core, addr)`, `gb_bus_write(core, addr, value)` |
| Frame-/Audio-Callback | `GbHostCallbacks { user, on_frame, on_audio }`; `on_frame` liefert 160×144 `uint32_t` (0xAARRGGBB) und optional 44,1-kHz-Stereo-Samples, `on_audio` die Samples vorab |
| Ausführung | `gb_run_frame` (ein Frame inkl. Callbacks, Rückgabe T-Cycles), `gb_run_frame_raw` (ein Frame, Samples bleiben im Puffer), `gb_step_instruction`, `gb_set_buttons` (Maske wie `joypad::kA` …) |
| Info | `gb_is_loaded`, `gb_is_cgb`, `gb_last_error` |
| Save-State | `gb_save_state` (Größe abfragen oder schreiben), `gb_load_state` |
| Batterie-RAM | `gb_get_save_ram_size`, `gb_read_save_ram`, `gb_write_save_ram` |
| Video/Audio-Puffer (WASM) | `gb_framebuffer` (160×144, 0xAARRGGBB), `gb_audio_data`, `gb_audio_frames`, `gb_clear_audio` |
| Frame-Schleife/Debugger | `gb_frame_complete`, `gb_clear_frame_complete`, `gb_frame_budget`, `gb_instruction_count`, `gb_debug_u32` (gepackte Register-/Status-Wörter) |

## WebAssembly und JS-Adapter

Der Core läuft im Browser über Emscripten-WASM und erfüllt die JS-Core-
Schnittstelle aus `frontend/src/core-interface.md`:

- **Build**: `systems/gb/wasm/build.sh` (bzw. `make wasm` im Core-Verzeichnis)
  baut mit `em++` (Emscripten, `-O2`, `-flto`, `MODULARIZE`/`EXPORT_ES6`,
  `ALLOW_MEMORY_GROWTH`) die Dateien `systems/gb/wasm/gb_core.mjs` und
  `systems/gb/wasm/gb_core.wasm`. Beide sind eingecheckt, damit das Frontend
  sie ohne Build-Schritt laden kann. `wasm/build.sh` findet `emcc`/`em++` im
  `PATH` oder in `$EMSDK` / `~/emsdk`.
- **Adapter**: `frontend/src/gb-adapter.js` (`GbAdapter`, `coreInfo.id = 'gb'`,
  `mock: false`) lädt das WASM-Modul beim Import (Top-Level-Await), der
  Konstruktor bleibt synchron. Er bietet: Systemdeskriptor, Lebenszyklus
  (`loadROM`, `reset`, `destroy`), Framebuffer 160×144 als RGBA8888,
  Audio (44,1 kHz, Stereo-int16 → Mono-Float32), Save-States (Base64-PGB1-Blob
  plus `frames`/`ticks`), Save-RAM (`getSaveRam`/`loadSaveRam`), Input-Maske
  (`toGbButtons`: Frontend-Bits → Joypad-Bits, X/Y/L/R werden ignoriert),
  Breakpoints, `stepInstruction`, `readMemory`, Debug-Snapshot mit SM83-
  Registern A/F/B/C/D/E/H/L/SP/PC, Flags Z/N/H/C, Paaren BC/DE/HL, Zyklen,
  HALT-/Lock-Zustand, PPU-Position, Mapper und Header-Infos.
- **HALT-Semantik**: `HALT` ist ein normaler, transienter Zustand und stoppt
  `runFrame` nicht; nur ein gelockter CPU-Zustand (undefinierter Opcode,
  fataler Stop) liefert `stopped: 'halt'`, `isHalted() === true` und 0 Cycles
  pro Frame bis `reset()`.
- **Disassembler**: `frontend/src/gb-disasm.js` (`disassembleSm83`,
  `disassembleAroundSm83`) dekodiert alle 256 Basis- und alle 256 CB-Opcodes,
  relative Sprünge als absolute Ziele, undefinierte Opcodes als `DB $XX`.
  `disassembleAround` scannt wie beim NES-Adapter bis zu 24 Bytes zurück und
  nie unter Adresse 0.
- **Aufrufer**: `frontend/src/core-registry.js` ist absichtlich nicht
  angefasst; die Registrierung übernimmt ein anderer Schritt
  (`gb: async () => (await import('./gb-adapter.js')).GbAdapter`).
- **Tests**: `frontend/tests/gb-adapter.test.mjs` und
  `frontend/tests/gb-disassembler.test.mjs` (Stil wie `nes-adapter.test.mjs`)
  laden die Test-ROMs aus `tests/roms/gb/` durch den Adapter und prüfen Bild
  (DMG, CGB, MBC1/3/5), Eingabe, Save-State-Roundtrip, Save-RAM, Audio-Samples,
  Breakpoints, Stepping, HALT/Lock und Debug-Snapshot.
- **Browser-Testseite**: `frontend/gb-test.html` (nicht Teil der App, ohne
  `core-registry.js`-Änderung). Über `node scripts/serve.js` öffnen unter
  `http://localhost:3000/frontend/gb-test.html`: Canvas, Tasten (Pfeile,
  X=A, Z=B, Enter=Start, ShiftSelect), ROM-Auswahl, Debug-Snapshot und
  Disassembler-Ausgabe werden live angezeigt.
- **Test-ROM-Kopien**: `make test-roms-repo` erzeugt die sechs ROMs nach
  `tests/roms/gb/` (eingecheckt für JS-Tests und Browser-Testseite).

## Build, Tests, Runner

Voraussetzungen: `g++` (C++17), `make`, `python3` (nur für die Test-ROMs).
Für den WASM-Build zusätzlich Emscripten (`em++` in `PATH` oder emsdk in
`$EMSDK`/`~/emsdk`).

```sh
cd systems/gb
make test      # baut Core + Tests, erzeugt die Test-ROMs, führt alle Tests aus
make runner    # baut build/gb_runner
make all       # test + runner
make wasm      # baut wasm/gb_core.mjs + wasm/gb_core.wasm neu (braucht em++)
make test-roms-repo  # schreibt die Test-ROMs nach ../../tests/roms/gb/
make clean
```

Headless-Runner:

```sh
./build/gb_runner <rom.gb> [frames=120] [frame.ppm]
```

Er lädt das ROM, führt N Frames aus und gibt Titel, Mapper, DMG/CGB-Modus,
durchschnittliche Cycles pro Frame, Serial-Ausgabe und Audio-Framezahl aus;
optional schreibt er den letzten Frame als PPM (`P6`, 160×144).

Aktueller Teststand (frischer Build, `make test`): **81 Tests, 1458 Checks,
0 Fehler**, keine Compiler-Warnungen mit `-Wall -Wextra -Wpedantic`.

Testabdeckung:
- `test_cpu.cpp`: Lade-/ALU-/Rotations-/Bit-Befehle, DAA (alle Fälle),
  Sprünge/Aufrufe/Stapel, 16-Bit-Arithmetik, Interrupt-Annahme (alle
  Vektoren, 20 T-Cycles), EI-Verzögerung, HALT/Aufwachen/HALT-Bug, Lock
  bei undefinierten Opcodes, Zyklenzahlen.
- `test_timer.cpp`: DIV, alle TAC-Frequenzen, Überlauf/Reload/IRQ,
  Schreibkonflikte, Serialisierung.
- `test_serial_joypad.cpp`: SB/SC, 8-Bit-Transfer, Serial-IRQ, Abbrechen,
  CGB-Schnelltakt, Joypad-Auswahl, Joypad-IRQ, Serialisierung.
- `test_ppu.cpp`: Registerwerte/-masken, Modus-Timing, STAT-IRQs, VBlank,
  LCD aus + Zugriffssperren, DMG-BG/Scrolling/Window/Tile-Daten/Sprites
  (Flips, 8x16, Priorität, 10-Sprite-Limit), CGB-Palettenregister inkl.
  Auto-Inkrement/Sperre in Modus 3, CGB-Rendering (Attribute, Banken,
  Flips, Prioritäten, LCDC.0), Serialisierung.
- `test_apu.cpp`: Lesemasken, Power-Off/On, Trigger/Length, Sweep inkl.
  Overflow/Negate-Quirk, Wave-RAM (DMG/CGB), Noise, Sample-Erzeugung,
  Serialisierung.
- `test_cartridge.cpp`: Header/CGB-Flag, Typ-/Größenzuordnung, ROM-only,
  MBC1 (Banking, Mode 0/1, RAM), MBC3 (ROM, RAM, RTC mit Fake-Uhr, Halt,
  Carry, Serialisierung), MBC5 (9-Bit-Bank, RAM, Rumble-Typ), Serialisierung.
- `test_system.cpp`: komplette Maschine mit den unten beschriebenen
  Test-ROMs, Post-Boot-Zustand, Joypad-Eingaben, Doppeltempo, GDMA,
  WRAM-Bänke, OAM-DMA, Save-State-Roundtrip inkl. Fehlerfällen
  (Prüfsumme, Version, falsche Kartusche, abgeschnittener Blob),
  Interrupt-/HALT-ROM mit Replay-Vergleich, C-API komplett.

### Eigene Test-ROMs

`tests/roms/make_test_roms.py` erzeugt mit einem kleinen eigenen Assembler
sechs winzige ROMs nach `build/roms/` (nicht eingecheckt; Kopien für die
JS-Tests und die Browser-Testseite liegen in `tests/roms/gb/`). Alle Bytes
sind selbst erzeugt; es sind **keine** Nintendo-ROMs, BIOS- oder Boot-ROM-
Dateien enthalten:

| ROM | Was es prüft |
| --- | --- |
| `dmg_basic.gb` | ROM-only/DMG: druckt `GBOK` über den Serial-Stub, schaltet das LCD an, zeigt BG-Tiles, einen Sprite und reagiert auf A/B (Palette umschalten, `A`/`B` senden) |
| `cgb_basic.gb` | CGB-Erkennung (Flag 0x80): `CGBOK`, VRAM-Bank 1 als Attributkarte, BG-Paletten 0/1 (rot/grün) |
| `apu_test.gb` | DMG ohne LCD: schaltet die APU ein und spielt eine 256-Hz-Rechteckwelle auf Kanal 2 (Audio-Samples im Adapter-Test) |
| `mbc1_test.gb` | MBC1: Bänke 2/3/1, RAM-Enable/Write/Read/Disable über 0xA000, `MBC1OK` |
| `mbc3_test.gb` | MBC3: Bänke 5/1, RAM-Bänke 1/2, `MBC3OK` |
| `mbc5_test.gb` | MBC5: Bank 0/5/31, RAM-Bänke 2/3, `MBC5OK` |

Die ROMs nutzen das Post-Boot-Verhalten (Start bei 0x0100, LCD an, VBlank
in IF) und laufen daher ohne Boot-ROM.

## Bekannte Grenzen / offene Punkte

- **Kein Boot-ROM**: Start immer im Post-Boot-Zustand (DMG: A=0x01, F=0xB0,
  …; CGB: A=0x11, F=0x80, …). Ein optionaler Boot-ROM-Loader ist nicht
  enthalten.
- **DMG auf CGB**: DMG-ROMs laufen im DMG-Modus (keine CGB-Farbmodi/
  Colorization, kein DMG-Paletten-Hack).
- **Rendering**: Eine Scanline wird beim Wechsel in Modus 3 mit dem dann
  gültigen Registerzustand gezeichnet; Mid-Scanline-Effekte (Raster-Bars
  über STAT/LYC während der Zeile, WX-Wechsel mitten in der Zeile) werden
  nicht abgebildet.
- **HDMA**: GDMA kopiert sofort, HDMA kopiert ein 16-Byte-Block pro HBlank
  (bzw. sofort wenn LCD aus/Modus 0); die CPU wird währenddessen nicht
  angehalten. VBK wird beim Kopieren gelesen, Zielüberlauf bricht ab.
- **OAM-DMA**: kein Buskonflikt (CPU kann in der DMA-Zeit normal weiter
  zugreifen); DMA selbst braucht 1 M-Cycle + 160 M-Cycles.
- **APU**: Grundimplementierung mit korrekten Registern, Kanälen, Längen,
  Hüllkurven, Sweep und 44,1-kHz-Mixdown. Feine Hardware-Eigenheiten
  (z. B. Zombie-Modus, exaktes Delay beim Trigger/Length, Obscure
  Length-Clock-Quirks, hochauflösende Sample-Genauigkeit) fehlen. Der
  Hochpassfilter ist ein einfacher Box-Filter; `clear_samples()` leert nur
  den Ausgabepuffer, nicht den laufenden Filter.
- **Serial**: Nur interner Takt als Stub (Bytes werden protokolliert);
  externer Takt/Link-Kabel werden nicht simuliert.
- **CGB-Doppeltempo**: CPU läuft doppelt, PPU/APU im Basistakt; DIV-Reset
  beim Umschalten ist vorhanden, exaktes Timing des Umschaltvorgangs nicht.
- **Mapper**: MBC2, MMM01, MBC6, MBC7, HuC1/HuC3, TAMA5 usw. werden nicht
  unterstützt und beim Laden abgelehnt. RTC-Zustand wird im Save-State
  mitgespeichert, aber nicht als `.sav`-Datei persistiert (die RTC zählt
  nach dem Laden mit der Host-Uhr weiter).
- **Save-States** sind versionsgebunden (Magic `PGB1`, Version 1) und nicht
  zwischen verschiedenen Core-Versionen portabel; der Serial-Log und
  bereits erzeugte Audiosamples sind nicht Teil des States.
- **Frontend-Anbindung**: Die WASM-Brücke und der JS-Adapter sind fertig
  (`frontend/src/gb-adapter.js`, `frontend/gb-test.html`), aber noch nicht in
  `frontend/src/core-registry.js` registriert (macht ein anderer Schritt).
  Audio wird im Adapter mono gemischt; der Adapter unterstützt feste 44,1 kHz
  (kein abweichender `sampleRate`-Parameter).
- **Browser-Test**: Nur die Testseite `frontend/gb-test.html` wurde im
  Browser geprüft (Bild, Eingabe, ROM-Wechsel, Audio-Sample-Zähler), nicht
  die vollständige App mit Debugger-Panel, Save-State-Slots und Web-Audio-
  Ausgabe (dafür fehlt die Registrierung in `core-registry.js`).

## Rechtliches

Dieses Verzeichnis enthält ausschließlich selbst geschriebenen Quellcode,
eigene Test-ROMs (zur Build-Zeit aus `make_test_roms.py` erzeugt) und keine
Nintendo-ROMs, keine BIOS-/Boot-ROM-Dumps und keine urheberrechtlich
geschützten Daten. ROMs für den Runner müssen vom Nutzer selbst bereitgestellt
werden.
