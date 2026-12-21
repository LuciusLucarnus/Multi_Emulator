# PolyCore – Game Boy / Game Boy Color Core (`systems/gb`)

Game-Boy- (DMG) und Game-Boy-Color-Core (CGB) für PolyCore, geschrieben in
C++17 ohne externe Abhängigkeiten. Der Core startet im Post-Boot-Zustand,
wenn keine Boot-ROM gesetzt ist; eine vom Nutzer gelieferte DMG- oder
CGB-Boot-ROM kann geladen und ausgeführt werden (keine Boot-ROM-Dateien im
Repo). Eingebunden über eine kleine C-API (Adapter, siehe unten).

Stand: Branch `freebuff/gb-core`, Runde 7 (Genauigkeit: 8-Pixel-BG-/OBJ-FIFO
mit Datenlatch, Window-Zeilenzähler, DMG-OAM-Korruption, VRAM-/OAM-Sperren,
LCD-Ein/Aus-Verhalten inkl. DMG-Glitches, Per-Dot-HDMA/GDMA mit CPU-Bus-Stall
nur an Zugriffen). Der
Branch wurde von `main` abgezweigt, als dort nur die README lag; der
gemeinsame Kern auf `main` ist inzwischen in JavaScript entstanden (`core/`,
`frontend/`). Dieser Core ist eigenständig und lässt sich über den Adapter
(C-API) bzw. einen WASM-/FFI-Wrapper anbinden.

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
│   ├── serial.hpp               Serial-Port (Link-Kabel: SB/SC, Takt, Host-Kopplung)
│   ├── joypad.hpp               P1/JOYP + Joypad-IRQ
│   ├── cartridge.hpp            Header, ROM-only, MBC1, MBC2, MBC3 (+RTC), MBC5
│   └── state.hpp                binärer (De-)Serializer für Save-States
├── src/                         Implementierung (*.cpp)
├── tools/gb_runner.cpp          Headless-Runner: ROM laden, N Frames, optional PPM
├── tools/make_test_roms.py      erzeugt die eigenen Test-ROMs (Python 3)
└── tests/
    ├── test_framework.hpp       winziges eigenes Test-Framework
    ├── test_main.cpp            Test-Runner
    ├── test_bus.hpp             Test-Bus, IRQ-Sink
    ├── test_cpu.cpp             CPU-Befehle, Flags, Timing, Interrupts, HALT
    ├── test_timer.cpp           Timer
    ├── test_serial_joypad.cpp   Serial-Port (intern/extern, Host, Kopplung, Save-State), Joypad
    ├── test_ppu.cpp             PPU-Register, Fetch-/Sprite-Timing, STAT-Quirks, DMG/CGB-Rendering
    ├── test_apu.cpp             APU-Register, Kanäle, HPF/VIN, Wave-Fenster, Quirks, Samples
    ├── test_cartridge.cpp       Header, Mapper, RAM, RTC, Serialisierung
    └── test_system.cpp          ganze Maschine mit Test-ROMs, Save-State, C-API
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
  WRAM (8 Bänke im CGB über SVBK, Echo-RAM), OAM, IO, HRAM, IE; OAM-Reads
  laufen im DMG-Mode-2-Quirk über den Korruptionspfad.
- OAM-DMA (FF46): Die DMA startet nach dem aktuellen Buszugriff (1 M-Cycle
  Startup-Verzögerung), danach 160 Bytes im Takt von 1 Byte pro M-Cycle an
  der M-Cycle-Grenze (am Ende des jeweiligen CPU-Ticks).
  Während der Übertragung (Delay vorbei, Bytes offen) besteht der
  Buskonflikt nur für VRAM (0x8000–0x9FFF) und OAM (0xFE00–0xFEA0): CPU-
  Lesezugriffe dorthin liefern 0xFF, Schreibzugriffe werden verworfen. ROM,
  WRAM, IO, HRAM und IE bleiben zugänglich; die DMA liest ihre Quelle pro
  Byte live (Änderungen am Quell-WRAM während der Übertragung wirken auf
  noch nicht kopierte Bytes) und umgeht selbst die OAM-Sperren.
- CGB: KEY1 (FF4D) + STOP für den doppelten CPU-Takt (Details siehe
  CGB-Doppeltempo; PPU/APU laufen weiter im Basistakt), KEY0 (FF4C,
  Schreibzugriff akzeptiert; Kompatibilitätsmodus wird beim Reset aus
  Hardware + Cartridge bestimmt), SVBK (FF70), VBK (FF4F), HDMA/GDMA
  (FF51–FF55). GDMA/HDMA kopieren per Dot: 1 Byte alle 2 Basis-Dots
  (2 Bytes pro normalem M-Cycle, 1 Byte pro M-Cycle im Doppeltempo), jeweils
  auf der Dot-Grenze, sodass die PPU einen HDMA-Schreibzugriff sofort beim
  nächsten Fetch sieht. Der Besitz der VRAM-Busleitung ist an den
  16-Byte-Blöcken und dem laufenden Block ausgerichtet: Die CPU wird nur
  dann blockiert, wenn sie währenddessen tatsächlich auf den Bus zugreift
  (`GameBoy::read/write` rufen den Bus-Stall auf); interne CPU-Zyklen und
  bereits begonnene Instruktionen laufen weiter, bis der nächste Speicher-
  zugriff ansteht (`step_instruction()` misst die echten Ticks inklusive
  Stall). Der erste Block startet nach einem Startup-Tick; GDMA läuft
  blockweise bis zur letzten angefragten Blockzahl, HDMA startet je Block
  an der Mode-0-Kante des HBlanks und wartet danach auf den nächsten HBlank.
  Ein Schreibzugriff mit Bit 7 = 0 bricht HDMA ab (inkl. laufendem Block),
  ein Zielüberlauf über 0x9FFF beendet den Transfer.
- Boot-ROM: `GameBoy::set_boot_rom()` nimmt 256 Bytes (DMG) oder 2304 Bytes
  (CGB) an. Passend zur Hardware (CGB-Hardware → CGB-Boot-ROM, DMG-Hardware →
  DMG-Boot-ROM) wird sie beim Reset gemappt: DMG 0x0000–0x00FF, CGB zusätzlich
  0x0200–0x08FF (Header 0x0100–0x01FF bleibt Cartridge). Der Startzustand ist
  dann Power-On (PC/Register 0, LCD aus, DIV 0, IF 0, APU aus, Timer 0). Die
  Boot-ROM wird real vom SM83 abgearbeitet: CPU, Bus, PPU, Timer und Register
  laufen während des Boots normal; Schreibzugriffe auf 0x0000–0x7FFF gehen an
  den Cartridge-Controller und ändern das Boot-Mapping nicht. Scroll-/Paletten-
  und LCD-Writes der Boot-ROM wirken auf die PPU/das Bild, und der
  Registerzustand bleibt nach dem Unmap erhalten. Jeder Schreibzugriff
  ungleich 0 auf FF50 unmappt die Boot-ROM; ohne passende Boot-ROM bleibt es
  beim Post-Boot-Zustand.

### Timer
- DIV (FF04) als oberer Teil des Systemzählers, TIMA/TMA/TAC mit allen vier
  Frequenzen (4096/262144/65536/16384 Hz), Überlauf mit 4-Cycle-Verzögerung,
  Reload aus TMA und Timer-Interrupt, Schreiben von TIMA während der
  Reload-Phase bricht den Reload ab.
- DIV-Reset erzeugt wie auf Hardware eine fallende Flanke: War das von TAC
  selektierte Teiler-Bit vor dem Reset 1 (und TAC aktiv), steigt TIMA beim
  Schreiben von DIV um 1 (inkl. Überlauf/Reload/IRQ); `cpu_stop()` im
  Doppeltempo nutzt denselben Reset-Pfad.

### CGB-Doppeltempo
- KEY1 (FF4D): Bit 7 = aktueller Takt (1 = doppelt), Bit 0 = Prepare;
  lesbar mit 0x7E-Maske, Writes auf Bit 0 werden akzeptiert. Auf DMG liefert
  KEY1 0xFF, Writes werden ignoriert; im DMG-Kompatibilitätsmodus ebenso.
- Umschalten zur Laufzeit: KEY1 Bit 0 = 1 schreiben, dann `STOP` (0x10 plus
  Padding-Byte) ausführen. Nur mit gesetztem Prepare-Bit wechselt der Takt;
  danach ist das Speed-Bit gesetzt und Prepare gelöscht. Ein zweites STOP
  ohne Prepare ändert nichts; der Zustand bleibt bis zum Reset und steckt im
  Save-State (Version 3, `double_speed`).
- CPU doppelt: pro PPU-Frame werden rund doppelt so viele Befehle ausgeführt
  (CPU-Cycles pro Frame ~140448 statt ~70224, LCD an). PPU und APU bleiben
  im Basistakt: pro CPU-M-Cycle laufen 2 Dots bzw. 2 APU-Basis-Ticks statt 4;
  Frame-Abschluss und Audio-Samplezahl pro Frame bleiben gleich (~738 bei
  44,1 kHz und LCD an).
- DIV/Timer/Serial doppelt pro PPU-Zeit: Timer- und Serial-Ticks laufen mit
  dem CPU-Takt (4 pro M-Cycle), also 2× so schnell pro PPU-Dot. DIV damit
  32768 Hz, TIMA-Frequenzen 8192/524288/131072/32768 Hz, Serial-Innentakt
  16384 Hz (Schnelltakt 524288 Hz) statt 8192/262144 Hz. Messbar: 8 vs. 16
  abgeschlossene Bytes pro 32768 PPU-Dots im 8192-Hz-Modus.
- `STOP` setzt den Systemzähler/DIV auf 0 zurück; war das TAC-selektierte
  Bit vorher 1, gibt es dabei den TIMA-Increment (siehe Timer).
- LCD aus: Das `run_frame`-Limit verdoppelt sich im Doppeltempo auf 140448
  CPU-Cycles, damit ein Frame in Echtzeit gleich lang bleibt.
- Nicht modelliert: die STOP-Wartezeit (CPU-Halt/2050-Cycle-Verzögerung) vor
  dem Umschalten; der Wechsel passiert sofort. Kein Speed-Switch auf DMG.

### PPU (DMG + CGB)
- Register LCDC, STAT, SCY, SCX, LY, LYC, BGP, OBP0/1, WY, WX sowie
  CGB: VBK, BCPS/BCPD, OCPS/OCPD, OPRI.
- Modi 2/3/0/1 mit 456 Dots pro Zeile und 154 Zeilen; Mode 2 dauert 80
  Dots (OAM-Scan, 2 Dots pro OAM-Eintrag, bis zu 10 Treffer in OAM-Reihenfolge
  gelatcht), Mode 3 ist variabel, HBlank füllt den Rest der Zeile, VBlank
  (Zeilen 144–153) ist Mode 1. LY/LYC-Koinzidenz und STAT-IRQ laufen über eine
  flankengetriggerte Stat-Line mit Mode-0/1/2-, LYC- und VBlank-Quellen;
  Frame-Abschluss beim VBlank-Start.
- BG-Fetcher und Datenlatch: Der BG-/Window-Fetcher hat fünf Zustände
  (Get Tile → Get Data Low → Get Data High → Sleep/Push → Push-Wait), 2 Dots
  pro Zustand, und lädt Tile-ID, Attribute, Low- und High-Byte in einen
  Datenlatch. Ein 16-Eintrag-Ringpuffer (2 Tiles à 8 Pixel) wird nur in
  8-Pixel-Blöcken gefüllt, wenn mindestens 8 Plätze frei sind; ein Pixel
  wird pro Dot gepoppt und liest seine Farbdaten direkt aus den beim Fetch
  gelatchten Bytes. Spätere Register-/VRAM-Änderungen wirken daher nur auf
  neu gefetchte Tiles, nicht mehr auf bereits im FIFO liegende Pixel. Der
  erste Pixel wird bei Dot `80 + 12 + (SCX & 7) + 1` emittiert; die
  Mode-3-Länge ist `172 + (SCX & 7) + 6 pro Window + 6 pro sichtbarem Sprite
  (X < 168)` (Getter für Länge und Fetcher-Zustand vorhanden).
- OBJ-FIFO: Sprites werden getrennt von BG/Window gefetcht: 8 Pixel werden
  über einen Pending-Latch mit 6-Dot-Fetch geladen und dann screen-x-bündig
  in den OBJ-FIFO gemergt (getrennte `bg_fifo_count`/`obj_fifo_count`).
  Priorität und Overlap laufen über die FIFO-Reihenfolge: DMG kleineres X,
  bei Gleichstand früherer OAM-Eintrag; CGB OAM-Reihenfolge. Transparente
  OBJ-Pixel (Farbindex 0) werden übersprungen. 8x8/8x16, X-/Y-Flip, max. 10
  Sprites pro Zeile, OBJ-hinter-BG-Bit, Palette 0/1 (DMG) bzw. 8 Paletten
  (CGB); Fetch-Reihenfolge und -Zähler bleiben abfragbar.
- Window: Start bei `pixel_x + 7 >= WX`, leert den BG-FIFO und kostet 6 Dots
  Stall; WX ≥ 167 startet nie. Der Window-Zeilenzähler wird erst beim ersten
  tatsächlich emittierten Window-Pixel erhöht, nicht schon beim Start.
- Mid-Scanline: Die FIFO-Pipeline emittiert Pixel dotgenau nacheinander;
  bereits gezeichnete Pixel werden nie neu gerendert. Wegen des Datenlatch
  wirken Schreibzugriffe auf SCX/SCY/WX/WY/LCDC/BGP/OBP/Paletten/OPRI/VRAM
  nur auf Pixel, deren Tiles noch nicht gefetcht wurden (der laufende
  Fetcher liest beim Fetch); Register werden nicht mehr pro emittiertem
  Pixel live neu gelesen. Ein LY-Write setzt Scan/Window/Mode 2 zurück;
  LYC-Writes wirken sofort auf Koinzidenz und STAT-IRQ.
- OAM-Korruption (DMG): Bei aktiviertem PPU in Mode 2 korrumpiert ein
  Schreibzugriff auf OAM die gerade gescannte Zeile `clamp(dot/4, 0, 19)`,
  Zeile 0 ist ausgenommen. Der Write-Fall kombiniert die ersten beiden
  16-Bit-Wörter der Zielzeile und das dritte Wort der Vorzeile per
  `((a ^ c) & (b ^ c)) ^ c` und kopiert Bytes 2..7 der Vorzeile, statt den
  Schreibwert zu speichern; der CPU-Lesezugriff liefert 0xFF und kombiniert
  die Wörter per `b | (a & c)`. CGB-Hardware und CGB-Kompatibilität sind
  ausgenommen; in Mode 3 werden OAM-Writes verworfen, ohne zu korrumpieren.
- STAT-Quirk (DMG): Ein STAT-Write in Mode 0/1/2 oder bei LY = LYC verhält
  sich für 4 Dots wie 0x78 (alle Quellen aktiv) und fällt danach auf den
  geschriebenen Wert zurück; das kann einen STAT-IRQ auslösen und blockt
  danach wieder. CGB-Hardware und CGB im DMG-Kompatibilitätsmodus haben
  diesen Quirk nicht. LYC-Writes auf denselben Wert erzeugen keine neue
  Flanke, ein LYC-Write mit geänderter Koinzidenz reevaluiert das Flag sofort;
  Mode-2-Kante und Stat-Line-Logik werden abgebildet.
- LCD ein/aus: LCDC-Bit 7 mitten im Frame gestartet, beginnt ein neuer Frame
  bei Zeile 0/Mode 2; der erste Frame nach dem Einschalten wird beim VBlank
  weiß geschrieben (LCD-On-Blanking). Beim Ausschalten werden Mode 0/1 und STAT
  zurückgesetzt, LY/Mode sind 0, VRAM/OAM sind frei, und die Frame-Länge ist
  weiterhin ein Nominal-Frame (70224 Dots). DMG: Ein Ausschalten mitten im
  Frame führt zu einem Glitch-Frame mit abwechselnden schwarzen Zeilen
  (`dmg_glitch_frame`); CGB/Compat halten das letzte Bild für 70224 Dots
  (`lcd_off_held`), danach wird der Framebuffer weiß. LY liest ab Zeile 153
  Dot 4 als 0 (effektives LY für STAT/LYC).
- Zugriffssperren: VRAM in Modus 3 (Lesen 0xFF, Schreiben ignoriert), OAM in
  Modus 2/3 (Lesen 0xFF, Schreiben ignoriert bzw. im DMG-Mode-2-Quirk
  korrumpierend), Paletten-RAM in Modus 3 (Schreiben ignoriert,
  Auto-Inkrement läuft trotzdem), OAM-DMA schreibt vorbei an den Sperren;
  LCD aus = frei.
- Background mit SCX/SCY, Window mit WY/WX und eigenem Zeilenzähler,
  Tile-Daten 0x8000/0x8800, BG-/Window-Maps 0x9800/0x9C00. CGB: BG-
  Attributkarte (Palette, VRAM-Bank, H-Flip, V-Flip, BG-Priorität),
  RGB555-Paletten, LCDC.0-Regel (DMG: BG weiß, OBJ sichtbar; CGB: BG
  sichtbar, OBJ immer oben), BGP/OBP werden im CGB-Modus ignoriert.
- DMG-Kompatibilitätsmodus auf CGB-Hardware (DMG-Cartridge, Hardware CGB
  oder erzwungen): BGP/OBP0/OBP1 indizieren die CGB-Paletten (BG-Palette 0,
  OBJ-Palette 0/1 je OAM-Attribut Bit 4), VRAM-Bank-1-Attribute/Flips werden
  ignoriert, VBK/KEY1/SVBK/HDMA und Doppeltempo sind aus. Ohne Boot-ROM
  werden die Paletten mit DMG-ähnlichen RGB555-Farben vorbelegt.
- Framebuffer: 160x144, je Pixel `uint32_t` im Format `0xAARRGGBB`.
  DMG-Standardpalette: `0xFF9BBC0F`, `0xFF8BAC0F`, `0xFF306230`, `0xFF0F380F`
  (änderbar über `PPU::set_dmg_palette`).

### APU
- Zwei Rechteckkanäle (Duty 12,5/25/50/75 %, Hüllkurve, Längenzyklus;
  Kanal 1 mit Frequenz-Sweep inkl. Overflow-Prüfung und Negate-Quirk),
  Wellenkanal (32 4-Bit-Samples, Lautstärkestufen, Wave-RAM-Zugriff),
  Rauschkanal (15-/7-Bit-LFSR, Teiler).
- Frame-Sequencer (Length bei Schritt 0/2/4/6, Sweep bei 2/6, Hüllkurven
  bei 7), an die DIV-Flanke gekoppelt. Die Sequencer-Phase läuft auch bei
  ausgeschalteter APU weiter (ohne Kanal-Clocks); Power-On setzt die Phase
  zurück (inkl. DIV-APU-Bit-Quirk: CGB nächster Edge Step 7 / DMG ein
  übersprungener Edge). DMG-Length-Counter überleben Power-Off und werden
  ausgeschaltet nicht getaktet; CGB-Length-Counter werden bei Power-On/Off
  gelöscht.
- Feinquarks: Extra-Length-Clock beim NRx4-Write 0→1, wenn der nächste
  Sequencer-Schritt kein Length-Step ist; Trigger-Length-Quirk (um 1
  kürzerer Reload bei gesetztem Length-Enable und nächstem Nicht-Length-Step);
  Envelope-Timer-Quirk (bei Trigger mit nächstem Envelope-Schritt +1,
  Periode 0 zählt als 8); Sweep-Timer (Periode 0 zählt als 8, keine
  Berechnung bei Periode 0), Sweep-Overflow deaktiviert CH1 bis zum nächsten
  Trigger, Negate-Quirk; Trigger von CH1/CH2 behält Duty-Position und die
  unteren 2 Bits des Frequenztimers. Zombie-Modus beim NRx2-Write auf
  laufendem Kanal (Mesen-Regeln für Richtungswechsel/Perioden-0-Änderung,
  `env_stopped` an den Hüllkurven-Grenzen) für CH1, CH2 und CH4. CH3 hat kein
  Hüllkurven-Register (nur NR32-Pegel) und daher keinen Zombie-Modus.
- Länge/Envelope-Ecken: Length-Reload (64/256/64), Length-Enable-Writes
  während der Kanal läuft, Envelope-Periode 0 = 8, Stopp bei 0/15 (Kanal
  bleibt an), Retrigger setzt Envelope-Zustand zurück, Extra-Length-Clock und
  Trigger-Length-Quirk auf allen vier Kanälen.
- Wave-Kanal (CH3): Wellenposition 0..31, erster gelesener Sample nach
  Trigger ist Index 1 (niedriges Nibble von Byte 0), das Sample-Buffer wird
  beim Trigger NICHT neu geladen (letzter Sample bleibt bis zum nächsten
  Timer-Ablauf, beim APU-Power-On auf 0 gelöscht), NR32 verschiebt den
  digitalen 4-Bit-Wert (100/50/25 %, 0 = stumm). Wellen-RAM FF30–FF3F:
  Der DMG öffnet bei jedem CH3-Fetch ein 2-Basis-Cycle-Zugriffsfenster:
  innerhalb liest/schreibt der CPU-Zugriff das aktuelle Byte `pos >> 1`
  (jede Adresse im Wave-RAM zeigt darauf), außerhalb liefert Lesen 0xFF und
  Schreiben wird ignoriert. Auf dem CGB wird jeder Zugriff auf das aktuelle
  Byte umgeleitet. DMG-Trigger-Korruption: Wird CH3 auf dem DMG neu
  getriggert, während der Timer <= 2 T-Cycles vor dem nächsten Fetch steht,
  werden die ersten vier Wellen-RAM-Bytes gemäß Pan Docs überschrieben (bei
  Byte 0..3 nur Byte 0 mit dem aktuellen Byte, sonst mit der ausgerichteten
  Vierergruppe 4–7/8–11/12–15); CGB nicht.
- Mischer: Ein einziger linearer DAC für alle Kanäle, digital 0..15 →
  analog +15..−15 (negative Steigung wie auf Hardware), Summe über NR51,
  VIN (NR50-Bit 7 links / Bit 3 rechts, Pegel `vin_level_`, Default 15,
  per `set_vin_level()`) wird vor der NR50-Lautstärke addiert, Skalierung
  mit NR50 (Wert+1, 1..8), Vollausschlag 4×15×8 = 480. Im Ausgabepfad liegt
  ein Hochpassfilter pro Basis-Cycle nach Pan Docs
  (`out = in - capacitor; capacitor = in - out*0.999958`, Q24-Fixpunkt);
  die Box-Filterung für 44,1 kHz läuft über den HPF-Ausgang. Sind alle DACs
  aus, ist der Ausgang 0 und der Kondensator wird nicht geladen.
- Eine Ausgabe-Rate: 44100 Hz (Box-Filter über die HPF-Ausgangswerte seit
  dem letzten Sample); keine hartkodierten Ausgabekurven.
- Das 3/4-Zyklus-Delay nach `$4017`-Writes ist NES-spezifisch: Der Game Boy
  hat kein `$4017` (APU-Frame-Counter ist hier FF26/NR52 bzw. der DIV-Bus);
  der Punkt ist daher nicht anwendbar und bewusst nicht implementiert.
- Register-Lesemasken, NR52-Power-Off-Verhalten (NR10–NR51 werden gelöscht,
  Wave-RAM bleibt; im DMG bleiben Length-Werte schreibbar).
- Stereo-Mixer (NR50/NR51), Box-Filter-Ausgabe als 44,1-kHz-Samples
  (interleaved `int16_t` L/R) über `audio_samples()` bzw. Callback.

### Serial (Link-Kabel), Joypad
- Serial-Port: SB (FF01) und SC (FF02), 8-Bit-Schieberegister, Transferstart
  über SC-Bit 7, automatisches Ende nach 8 Bit (SC-Bit 7 wird gelöscht,
  Serial-IRQ), interner Takt 8192 Hz (512 T-Cycles pro Bit) bzw. auf dem CGB
  mit SC-Bit 1 262144 Hz (16 T-Cycles pro Bit).
- Externer Takt (SC-Bit 0 = 0): Der Transfer bleibt aktiv und wartet auf
  Taktimpulse. Ein gekoppelter Partner (interner Takt) taktet ihn Bit für
  Bit und tauscht die Bits vollduplex; ohne Partner bleibt er hängen, bis
  der Host `sendByte`/`Serial::send_byte()` aufruft oder SC-Bit 7 löscht.
- Ohne Partner liest ein Intern-Takt-Transfer 0xFF herein (Leitung high);
  die Bits werden MSB-first geschoben, das gesendete Byte landet in
  `serial_log()` (Debug, nicht Teil des Save-States).
- Host-Schnittstelle: `GameBoy::set_serial_callbacks()` (Callback mit
  gesendetem und empfangenem Byte), `serial_send_byte(byte)` (schließt einen
  wartenden Extern-Takt-Transfer mit 8 Taktimpulsen ab) und
  `connect_serial(other)`/`disconnect_serial()` (koppelt zwei Instanzen im
  selben Prozess Bit für Bit). C-API: `gb_set_serial_callback`,
  `gb_serial_send_byte`, `gb_serial_connect`, `gb_serial_disconnect`; im
  JS-Adapter: Option `onSerialByte`, `sendByte()`, `connectSerial()`,
  `disconnectSerial()`.
- Ausgegebene Bytes werden in `serial_log()` protokolliert (für Tests und
  Debugger), damit lassen sich Test-ROMs wie ein Terminal beobachten.
- Joypad: P1-Bits 4/5 (Richtung/Aktion), alle 8 Tasten, Joypad-IRQ bei
  fallender Flanke einer ausgewählten Leitung.

### Cartridges
- Header-Parsing: Titel (15 Zeichen bei CGB-Flag), CGB-Flag (0x80 = CGB
  enhanced, 0xC0 = CGB only), Typ, ROM-/RAM-Größe, Version,
  Header-Checksumme (geprüft, nicht erzwungen).
- Erkannt und unterstützt: ROM-only (0x00, 0x08, 0x09), MBC1
  (0x01–0x03), MBC2 (0x05, 0x06), MBC3 mit/ohne RTC (0x0F–0x13), MBC5
  mit/ohne Rumble (0x19–0x1E). Bewusst nicht unterstützt und mit
  Fehlermeldung (inkl. Cart-Typ in Hex) abgelehnt: MBC6, MBC7, HuC1, HuC3,
  TAMA5, MMM01 und sonstige unbekannte Typen.
- Header-Validierung beim Laden: ROM-Größen aus dem Header-Code 0x00–0x08
  (32 KiB–8 MiB) und 0x52/0x53/0x54 (72/80/96 Bänke = 1,125/1,25/1,5 MiB,
  nicht auf Zweierpotenz gerundet); RAM-Codes 0x00–0x05 (0/2/8/32/64/128 KiB).
  Ungültige Codes, ROM- oder RAM-Größen über dem Mapper-Limit und RAM-Codes
  außerhalb 0x00–0x05 werden mit klarer Fehlermeldung abgelehnt (Laden
  schlägt fehl, der Core bleibt entladen); die Meldung nennt Code, Größe
  und Mapper.
- Mapper-Limits: ROM-only max. 32 KiB ROM/8 KiB RAM; MBC1 max. 2 MiB
  (128 Bänke)/32 KiB RAM, ab 1 MiB ROM nur 8 KiB RAM; MBC2 max. 256 KiB
  (16 Bänke) + fest 512 Byte RAM; MBC3 max. 2 MiB/32 KiB RAM; MBC5 max.
  8 MiB (512 Bänke)/128 KiB RAM, Rumble-Typen max. 64 KiB RAM. Kürzere
  Dateien werden auf die deklarierte Bankzahl mit 0xFF gepaddet; größere
  Dateien werden angenommen, solange sie ins Mapper-Limit passen, sonst
  abgelehnt. RAM wird nur bei RAM-Cart-Typen angelegt (MBC2 immer 512 B);
  bei RAM-Typen mit Code 0x00 fallen 8 KiB an.
- Bank-Maskierung: Zweierpotenz-Bankzahlen per Bitmaske, die
  Sondergrößen 0x52–0x54 (72/80/96 Bänke) per Modulo.
- MBC2: RAM-Enable (A8=0, Wert 0x0A) und 4-Bit-ROM-Bank (A8=1, 0 → 1)
  über Schreibzugriffe auf 0x0000–0x3FFF; RAM ist 512 × 4 Bit (Adressen
  gespiegelt auf 0x1FF), Schreiben speichert das niedrige Nibble, Lesen
  liefert `0xF0 | Nibble`.
- MBC1: 5-Bit-BANK1 + 2-Bit-BANK2, Bank-0-zu-1-Regel (nutzt volle 5 Bit),
  Banking-Modes 0/1, RAM-Enable (0x0A), RAM-Größen-Maskierung.
  Klassischer 4-MBit-Modus (512 KiB ROM + 32 KiB RAM): Mode 1 setzt das
  Low-Fenster auf Bank 0, das High-Fenster nutzt nur BANK1 (BANK2-Bits
  werden auf dem ROM maskiert), die RAM-Bank kommt aus BANK2 (4 Bänke);
  Mode 0 hält RAM auf Bank 0. Bei 1–2-MiB-MBC1-Carts liegen die
  BANK2-Bits 5–6 am High-Fenster an und im Mode 1 mappt das Low-Fenster
  BANK2-Bänke; dafür sind nur 8 KiB RAM zulässig (mehr wird abgelehnt).
- MBC1-Multicart (MBC1M): 1-MiB-Bild (64 Bänke); Erkennung per Heuristik
  (Header-/Logo-Bereich 0x104–0x133 wiederholt in Bank 0x10 und nicht nur
  0x00/0xFF; Slots Bank 0x20/0x30 wiederholt oder 0xFF). BANK1 nur 4 Bit,
  BANK2 auf Bits 4–5; die 00→01-Prüfung nutzt weiter die vollen 5 Bit;
  Low-Fenster im Mode 1 nutzt BANK2<<4; max. 8 KiB RAM.
- MBC1-Multicart und 4-MBit-Modus sind nicht Teil des Save-States-Flags:
  die Erkennung läuft beim Laden deterministisch aus dem ROM.
- MBC3: 7-Bit-ROM-Bank (0 → 1), RAM-Bank 0–7 (maskiert) oder RTC-Register
  0x08–0x0C, RAM/RTC-Enable, Latch über 0x00→0x01. RTC mit injizierbarer
  Zeitquelle (Tests), Sekunden/Minuten/Stunden, 9-Bit-Tageszähler,
  Halt-Bit, Carry-Bit und 512-Tage-Überlauf; Latch kopiert die Zeit in die
  Leseregister, Schreiben setzt die Uhr.
- MBC5: 9-Bit-ROM-Bank (0x2000–0x2FFF = Low 8 Bit, 0x3000–0x3FFF nur
  Bit 0 = Bit 8), Bank 0 im oberen Bereich erlaubt; Low-Fenster bleibt fest
  auf Bank 0; 4-Bit-RAM-Bank (0x4000–0x5FFF, maskiert auf vorhandene Bänke).
  Rumble-Register: Bei Rumble-Typen (0x1C–0x1E) ist Bit 3 des RAM-Bank-
  Registers das Motor-Bit; `ram_bank_` speichert weiterhin die rohen 4 Bit,
  `ram_bank_selected()` maskiert auf 7 Bit (8 RAM-Bänke = max. 64 KiB),
  bei Nicht-Rumble-Typen auf 15 (16 Bänke = 128 KiB). `rumble_active()`
  (Cartridge/GameBoy) liefert den Motorzustand; Haptik wird nicht ausgegeben.
  Save-State-Layout bleibt Version 3 (roher 4-Bit-Wert enthalten).
- Save-Datei (`.sav`): `save_ram()` liefert das Batterie-Image; bei
  MBC3-Cartridges mit RTC hängt ein 16-Byte-Trailer an: `"RTC1"` (4 Byte),
  Version 1 (1 Byte), Flags (Bit 0 = Halt, Bit 1 = Carry), RTC-Sekunden
  (u32 LE), Host-Zeitstempel beim Speichern (u32 LE), 2 Byte reserviert.
  Beim Laden wird die vergangene Host-Zeit addiert, wenn die Uhr nicht
  angehalten ist (Sekunden modulo 512 Tage, Carry bei Überlauf); die Uhr
  läuft nie rückwärts, ein Zeitstempel in der Zukunft lässt die Uhr stehen.
  MBC3 ohne RTC und alle anderen Mapper speichern nur reine RAM-Bytes,
  MBC3+RTC ohne RAM nur den 16-Byte-Trailer.

### Save-States
- `GameBoy::save_state()` / `load_state()`: binärer Blob mit Magic
  `PGB1` (0x31424750), **Version 3**, ROM-Bankzahl, RAM-Größe, gesamtem
  Maschinenzustand (Mapper, CPU, PPU inkl. beider VRAM-Bänke, OAM,
  Paletten-RAM, Framebuffer, Kompatibilitätsmodus, APU inkl. Wave-RAM und
  ausstehender Audio-Samples, Timer, Serial-Zustand (SB, SC, Bit-Zähler,
  Schieberegister, Takt-Timer, externer/interne Transfer), Joypad,
  WRAM/HRAM/IO, DMA/HDMA-Zustand inkl. HDMA-Busbesitz/Blockposition,
  PPU-Streamingzustand inkl. OAM-Scan, Fetcher-Phase, Sprite-Fetch-Reihenfolge
  und STAT-Write-Quirk-Timer, APU inkl. Wave-Zugriffsfenster, VIN-Pegel und
  HPF-Kondensatorwerten, CGB-/Hardware-Modus, Boot-ROM-Mapping-Flags,
  Doppeltempo, RTC) und abschließender FNV-1a-Prüfsumme.
- Version 1 und 2 werden mit klarer Fehlermeldung abgelehnt
  (`save-state version 1/2 is not supported (current version 3)`), bevor
  Zustand geändert wird; die Serial-Link-Topologie (Callback/Peer) ist Host-
  Zustand und nicht Teil des States.
- Nach dem Laden stehen Bild (Framebuffer + PPU-Position) und Ton
  (ausstehende Samples) sofort identisch bereit; der JS-Adapter leert den
  Audio-Puffer beim `loadState()` nicht mehr.
- Beim Laden werden Größe, Magic, Version, Kartuschen-Identität (ROM-Bänke
  und RAM-Größe), Prüfsumme und bei aktivem Boot-ROM-Mapping die passende
  Boot-ROM geprüft; ein State aus dem Boot-ROM-Pfad ohne passende Boot-ROM
  wird mit Fehler abgelehnt.
- Nicht im State: Serial-Log (wird beim Laden geleert), Serial-Callback und
  Link-Peer (Host-Verdrahtung) sowie die Host-Zeitbasis der RTC (die Uhr
  läuft beim Laden mit der neuen Host-Zeit weiter).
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
| Info | `gb_is_loaded`, `gb_is_cgb`, `gb_is_hardware_cgb`, `gb_is_dmg_compat`, `gb_last_error` |
| Boot-ROM / Hardware | `gb_set_boot_rom(core, data, size)` (256/2304 Byte, 0 = löschen), `gb_boot_rom_active`, `gb_set_hardware_mode(core, 0 auto / 1 DMG / 2 CGB)` |
| Save-State | `gb_save_state` (Größe abfragen oder schreiben), `gb_load_state` |
| Batterie-RAM (`.sav`) | `gb_get_save_ram_size`, `gb_read_save_ram` (inkl. RTC-Trailer, synchronisiert die Uhr), `gb_write_save_ram` |
| Serial-Link | `gb_set_serial_callback`, `gb_serial_send_byte`, `gb_serial_connect`, `gb_serial_disconnect` |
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
  Audio (44,1 kHz, Stereo-int16 → Mono-Float32), Save-States (Base64-Blob
  PGB1 Version 3 plus `frames`/`ticks`, Bild und ausstehende Audio-Samples
  sofort nach dem Laden; v1/v2 werden abgelehnt), Save-RAM
  (`getSaveRam`/`loadSaveRam`, inkl. RTC-Trailer), Serial-Option
  `onSerialByte(sent, received)`, `sendByte(byte)` (Host schließt einen
  Extern-Takt-Transfer ab), `connectSerial(other)`/`disconnectSerial()`
  (zwei Adapter Bit für Bit gekoppelt), Boot-ROM-Option `bootRom`
  (256/2304 Byte) und `loadBootRom()`, Hardware-Option
  `hardware: 'auto' | 'dmg' | 'cgb'`, Input-Maske (`toGbButtons`:
  Frontend-Bits → Joypad-Bits, X/Y/L/R werden ignoriert), Breakpoints,
  `stepInstruction`, `readMemory`, Debug-Snapshot mit SM83-Registern
  A/F/B/C/D/E/H/L/SP/PC, Flags Z/N/H/C, Paaren BC/DE/HL, Zyklen, HALT-/Lock-
  Zustand, PPU-Position, Mapper (inkl. MBC2), Hardware-/Kompatibilitätsmodus,
  Boot-ROM-Status und Header-Infos.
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
  (DMG, CGB, CGB-Kompatibilitätsfarben, MBC1/2/3/5), Eingabe, Boot-ROM-Pfad
  (DMG/CGB, Fehlerfälle), Save-State-Roundtrip inkl. sofortigem Bild/Ton und
  Ablehnung von v1/v2, Save-RAM inkl. MBC3-RTC-Trailer mit Host-Zeit-Abgleich,
  Serial-Host (`sendByte`/`onSerialByte`) und zwei gekoppelte Adapter
  (`connectSerial`), Wave-Audio-Referenz, Breakpoints, Stepping, HALT/Lock
  und Debug-Snapshot.
- **Browser-Testseite**: `frontend/gb-test.html` (nicht Teil der App, ohne
  `core-registry.js`-Änderung). Über `node scripts/serve.js` öffnen unter
  `http://localhost:3000/frontend/gb-test.html`: Canvas, Tasten (Pfeile,
  X=A, Z=B, Enter=Start, ShiftSelect), ROM-Auswahl (inkl. MBC2, MBC3-RTC,
  Serial-Master/-Slave, Wave-Audio sowie PPU-Timing/STAT/FIFO, APU-Quirks,
  OAM-DMA, OAM-Bug, LCD-Glitch, DMA-Bus, HDMA/GDMA und Boot-State),
  Boot-ROM-Dateiauswahl/Clear, Hardware-
  Umschalter (Auto/DMG/CGB), Debug-Snapshot und Disassembler-Ausgabe werden
  live angezeigt.
- **Test-ROM-Kopien**: `make test-roms-repo` erzeugt die dreiundzwanzig ROMs
  nach `tests/roms/gb/` (eingecheckt für JS-Tests und Browser-Testseite).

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

Aktueller Teststand (frischer Build, `make test`): **138 Tests, 7963 Checks,
0 Fehler**, keine Compiler-Warnungen mit `-Wall -Wextra -Wpedantic`;
`npm test --prefix frontend`: **152 Tests, 0 Fehler**; `npm test` im Root:
**259 Tests, 0 Fehler** (enthält die Frontend-Tests); `npm run build`:
**141 Dateien** in `dist/`.

Testabdeckung:
- `test_cpu.cpp`: Lade-/ALU-/Rotations-/Bit-Befehle, DAA (alle Fälle),
  Sprünge/Aufrufe/Stapel, 16-Bit-Arithmetik, Interrupt-Annahme (alle
  Vektoren, 20 T-Cycles), EI-Verzögerung, HALT/Aufwachen/HALT-Bug, Lock
  bei undefinierten Opcodes, Zyklenzahlen.
- `test_timer.cpp`: DIV, alle TAC-Frequenzen, Überlauf/Reload/IRQ,
  DIV-Reset-Fallflanke mit TIMA-Increment (TAC an/aus), Schreibkonflikte,
  Serialisierung.
- `test_serial_joypad.cpp`: SB/SC, 8-Bit-Transfer, Serial-IRQ, Abbrechen,
  CGB-Schnelltakt, Extern-Takt wartend, Host-`send_byte`/Callback, Bit-für-Bit-
  Kopplung zweier Ports (Vollduplex, Teilbytes, Disconnect, kein Partner
  0xFF), Serialisierung mitten im Transfer, Joypad-Auswahl/-IRQ/Serialisierung.
- `test_ppu.cpp`: Registerwerte/-masken, Modus-Timing, STAT-IRQs, VBlank,
  LCD aus + Zugriffssperren, DMG-BG/Scrolling/Window/Tile-Daten/Sprites
  (Flips, 8x16, Priorität, 10-Sprite-Limit), CGB-Palettenregister inkl.
  Auto-Inkrement/Sperre in Modus 3, CGB-Rendering (Attribute, Banken,
  Flips, Prioritäten, LCDC.0), DMG-Kompatibilitätsmodus, Mid-Scanline-
  Registerwechsel (BGP, SCX, SCY, LCDC-Map/Window, LYC/STAT-Koinzidenz),
  Mode-2-OAM-Scan/Fetcher-Schritte/Sprite-Fetch-Reihenfolge/Mode-3-Länge
  (`ppu_mode3_fetch_and_timing`), STAT-Write-Quirk in Mode 0/1/2 und LY=LYC
  inkl. 4-Dot-Fenster, Stat-Line/Flanken und CGB/Compat-Ausnahme
  (`ppu_stat_quirks`), Serialisierung. Runde 7: `ppu_fifo_data_latch_and_window_edge`
  (Datenlatch, BG-/OBJ-FIFO, Mixed BG/OBJ, Window-Trigger ab WX-Pixel),
  `ppu_oam_corruption_and_stat_quirks` (DMG-OAM-Write-/Read-Formel,
  Zeile 0, Mode-3-Sperre, CGB/Compat-Ausnahme, LYC-/STAT-Quirks) und
  `ppu_lcd_on_off_and_glitches` (LCD-On-Blanking, DMG-Glitch-Frame,
  CGB-Hold 70224 Dots, LY ab Zeile 153 Dot 4).
- `test_apu.cpp`: Lesemasken, Power-Off/On, Trigger/Length-Ecken auf allen
  vier Kanälen inkl. Extra-Length-Clock, Trigger-Length-Quirk, Envelope-
  Timer-Quirk und Frame-Sequencer-Delay (DMG/CGB), Zombie-Modus (CH1/CH2/CH4;
  CH3 ohne Hüllkurve), Wellenkanal-Sonderfälle (Sample-Buffer bei Trigger,
  Position/erster Sample, NR32-Pegel, DMG/CGB-Wellen-RAM-Zugriff, DMG-
  Trigger-Korruption), Sweep inkl. Overflow/Negate-Quirk, Noise (LFSR-Reset),
  Hochpassfilter mit Overshoot/DC-Abfall und DAC-Gate, VIN vor NR50,
  DMG-Wave-Zugriffsfenster, Sweep-Overflow-disable/Perioden-0-Timer,
  Envelope-Periode-0, Zombie-CH1, Trigger behält Duty/Feintimer,
  Frame-Sequencer-Phase bei APU aus und DMG/CGB-Length-Power-Verhalten
  (`apu_highpass_and_vin`, `apu_dmg_wave_access_window`,
  `apu_quirks_sweep_envelope_frame`), lineare Mischer-Referenzwerte pro
  Kanal (Amplitude, Frequenz, Duty, NR50-Skalierung, Stereo), Serialisierung
  inkl. ausstehender Samples/HPF/Kondensator/Wave-Fenster.
- `test_cartridge.cpp`: Header/CGB-Flag, Typ-/Größenzuordnung,
  Header-Größenvalidierung (Codes, Padding, Mapper-Limits, Fehlerfälle),
  ROM-only, MBC1 (Banking, Mode 0/1, RAM, 4-MBit-Modus mit 512 KiB/32 KiB,
  ≥1 MiB nur 8 KiB RAM, MBC1M-Erkennung und -Mapping), MBC2 (4-Bit-RAM,
  Spiegelung, Bank/Enable über A8), MBC3 (ROM, RAM, RTC mit Fake-Uhr, Halt,
  Carry, Serialisierung, `.sav`-Trailer inkl. Host-Zeit-Abgleich/Überlauf/
  Fehlerfälle), MBC5 (9-Bit-Bank, 4-Bit-RAM, 128 KiB, Rumble-Maske/Getter,
  abgelehnte Typen), Serialisierung.
- `test_system.cpp`: komplette Maschine mit den unten beschriebenen
  Test-ROMs, Post-Boot-Zustand, Joypad-Eingaben, Doppeltempo (ROM-Test,
  CPU-Cycles/Befehle pro Frame ~2×, Timer/DIV pro PPU-Dot 2×, Serial-Transfers
  pro PPU-Zeit 2×, APU-Samples/Frame gleich, DIV-Reset durch STOP, KEY1 auf
  DMG ignoriert), MBC5-8-MiB-ROM/128-KiB-RAM-Test, progressives GDMA/HDMA
  (Start-Delay, 2 Bytes/M-Cycle normal bzw. 1 Byte/M-Cycle doppelt, Pause
  8/16 M-Cycles pro Block, HBlank-Start, Ziel-Bank), WRAM-Bänke,
  OAM-DMA-Mikrotiming (Buskonflikt nur VRAM/OAM, ROM/WRAM/IO zugänglich,
  Quell-WRAM live, verworfene VRAM/OAM-Writes) und Buskonflikt-Test,
  Save-State v3 (Bild/PPU/Audio-Samples sofort, Serial-Transfer mitten im
  Transfer, Ablehnung von v1/v2 mit klarer Meldung), Boot-ROM-Pfad DMG/CGB
  inkl. realem 256-Byte-Scroll-Boot (Inline-Boot-ROM, Mapping 0x0000–0x00FF,
  SCX/SCY/BGP/LCDC-Writes, LY-Wait, HRAM-Marker, FF50-Unmap,
  Registerzustand danach, `BOOTOK`-Cartridge) und
  Kompatibilitätsfarben/Save-State/Fehlerfällen, MBC2-/RTC-ROMs, Serial-Host-
  `sendByte` + Callback mit Slave-ROM, zwei gekoppelte Serien-ROMs
  (Vollduplex volle Bytes, Callbacks, Serial-IRQ), Interrupt-/HALT-ROM mit
  Replay-Vergleich, C-API komplett inkl. Serial-Funktionen. Runde 7:
  ROM-Tests für `ppu_fifo_test.gb`, `oam_bug_test.gb` (dynamische
  Korruptionszeile + Formel + Zeile 0), `lcd_glitch_test.gb` und
  `dma_bus_test.gb`, HDMA-Bus-Stall mitten in `PUSH BC`
  (`system_hdma_cpu_access_stall_mid_instruction`: 44 T-Cycles, interner
  Zyklus überlappt HDMA, Stack-Writes stallen) sowie Frame-Timing bei LCD
  aus (`system_lcd_off_frame_timing`).

### Eigene Test-ROMs

`tools/make_test_roms.py` erzeugt mit einem kleinen eigenen Assembler
dreiundzwanzig winzige ROMs nach `build/roms/` (nicht eingecheckt; Kopien für die
JS-Tests und die Browser-Testseite liegen in `tests/roms/gb/`). Alle Bytes
sind selbst erzeugt; es sind **keine** Nintendo-ROMs, BIOS- oder Boot-ROM-
Dateien enthalten (die Boot-ROM-Tests bauen ihre Mini-Boot-ROMs als
Byte-Arrays im C++-Testcode bzw. im JS-Test):

| ROM | Was es prüft |
| --- | --- |
| `dmg_basic.gb` | ROM-only/DMG: druckt `GBOK` über den Serial-Port, schaltet das LCD an, zeigt BG-Tiles, einen Sprite und reagiert auf A/B (Palette umschalten, `A`/`B` senden) |
| `cgb_basic.gb` | CGB-Erkennung (Flag 0x80): `CGBOK`, VRAM-Bank 1 als Attributkarte, BG-Paletten 0/1 (rot/grün) |
| `apu_test.gb` | DMG ohne LCD: schaltet die APU ein und spielt eine 256-Hz-Rechteckwelle auf Kanal 2 (Audio-Samples im Adapter-Test) |
| `mbc1_test.gb` | MBC1: Bänke 2/3/1, RAM-Enable/Write/Read/Disable über 0xA000, `MBC1OK` |
| `mbc2_test.gb` | MBC2: ROM-Bank 2/0→1, RAM-Enable über A8=0, 4-Bit-Werte, Spiegelung, Disable, `MBC2OK` |
| `mbc3_test.gb` | MBC3: Bänke 5/1, RAM-Bänke 1/2, `MBC3OK` (ohne RTC) |
| `mbc3_rtc_test.gb` | MBC3+RTC: RTC-Register setzen/latchen/lesen, RAM-Marker 0x42, `RTCOK` |
| `mbc5_test.gb` | MBC5: Bank 0/5/31, RAM-Bänke 2/3, `MBC5OK` |
| `mbc5_large_test.gb` | MBC5 8 MiB (512 Bänke, 9-Bit-Bank inkl. Bit 8, Bank 0 im High-Fenster) und 128 KiB RAM (4-Bit-Bank 0/5/15, Maske), Marker 0xC010=0x5A/0xEE, `MBC5LOK`/`MBC5LNO` |
| `double_speed_test.gb` | CGB-Doppeltempo: KEY1/STOP, DIV-Reset, KEY1 danach, fester Zähl-Loop pro PPU-Frame normal vs. doppelt (~2×), Zähler in 0xC000–0xC003, KEY1 in 0xC004, Marker 0xC010, `SPEEDOK`/`SPEEDNO` |
| `serial_link_master.gb` | Serial-Master (interner Takt): sendet 0x31/0x32, erwartet 0xA1/0xA2, schreibt Empfang nach 0xC000/0xC001 und Marker 0x5A/0xEE nach 0xC010, druckt `LINKOK`/`LINKNO` |
| `serial_link_slave.gb` | Serial-Slave (externer Takt): wartet auf 8-Bit-Transfers, antwortet 0xA1/0xA2, erwartet 0x31/0x32, Marker 0xC010 |
| `audio_wave_test.gb` | DMG ohne LCD: CH3 mit Wellen-RAM 0xF0…, 100%-Pegel, 2048 Hz, NR51 0x44 (Mono-Links/Rechts), für Wave-/Mixer-Referenzwerte |
| `ppu_timing_test.gb` | DMG: LYC-/STAT-IRQ-Handler auf Scanline 10 schreibt SCX=8 mitten im Frame und schaltet das Window (Map 0x9C00, Tile 2) ein; BG wird ab Zeile 10 gescrollt, Window ab x=80; zwei überlappende Sprites prüfen die DMG-X-Priorität; `PPUOK`/`PPUNO` |
| `ppu_stat_test.gb` | DMG: STAT-Write=0 in Mode 2 löst den DMG-Quirk-IRQ aus (IF Bit 1), in Mode 3 bei LY≠LYC nicht; `STATOK`/`STATNO` |
| `apu_quirks_test.gb` | DMG: NR52-Power-Bits, Sweep-Overflow deaktiviert CH1 (und neuer Trigger bei niedriger Frequenz reaktiviert), DMG-Wave-Retrigger-Korruption (Byte 0 = Byte 3), DMG-Wave-Zugriffsfenster liefert das aktuelle Byte statt 0xFF; `APU2OK`/`APU2NO` |
| `oam_dma_test.gb` | DMG: OAM-DMA nur mit VRAM/OAM-Konflikt, ROM/WRAM/IO bleiben zugänglich, Quell-WRAM live geändert (0xC250 → OAM 0x50 = 0x5A), verworfener VRAM-/OAM-Write, nach Ende alle Bytes kopiert; `DMAOK`/`DMANO` |
| `hdma_gdma_test.gb` | CGB: GDMA 2 Blöcke plus 1 Block in VRAM-Bank 1 (VBK-Isolation), HBlank-HDMA 2 Blöcke über zwei HBlanks (FF55 aktiv 0x01, dann 0xFF), Ziel 0x9900/0x9900+kopiert; `HDMAOK`/`HDMANO` |
| `boot_state_test.gb` | Cartridge für den 256-Byte-Scroll-Boot: prüft HRAM-Marker 0x5A, LY≥2, SCX=SCY=8, LCDC=0x91, BGP=0xE4; `BOOTOK`/`BOOTNO` (Boot-ROM selbst wird nur inline im Testcode erzeugt, nicht im Repo) |
| `ppu_fifo_test.gb` | DMG: testet das 8-Pixel-FIFO mit Datenlatch (VRAM-Änderung nach dem Fetch verändert bereits gepufferte Pixel nicht), Window-Zeilenzähler (WX per LYC-Handler erst ab Zeile 1, Zeile 0 bleibt BG) und OBJ-FIFO-Overlap mit DMG-X-Priorität; `FIFOOK` |
| `oam_bug_test.gb` | DMG: löst mit aktiviertem PPU einen OAM-Schreibzugriff in Mode 2 aus und prüft die Korruptionsformel sowie die unberührte Zeile 0 in der OAM; `OAMOK` |
| `lcd_glitch_test.gb` | DMG: schaltet das LCD mitten im Frame aus und wieder ein, prüft STAT/LY/Frame-Verhalten und den Glitch-Frame; `LCDOK` |
| `dma_bus_test.gb` | CGB: prüft OAM-DMA (Byte-Takt, OAM/VRAM-Ziel) und GDMA/HDMA (Per-Dot-Kopien, Bank 0/1, HBlank-Start, FF55-Status) mit CPU-Zugriffen; `DMAOK` |

Die ROMs nutzen das Post-Boot-Verhalten (Start bei 0x0100, LCD an, VBlank
in IF) und laufen daher ohne Boot-ROM; `boot_state_test.gb` wird im Test mit
der inline erzeugten 256-Byte-Scroll-Boot-ROM gestartet.

## Leistung

Messung mit `./build/gb_runner <rom> 3000` (3000 Frames, `g++ -O2`, Wanduhr
inkl. Prozessstart, gleiche VM; 3 Läufe, Median). Vorher = Stand Runde 4
(`11f7de1`), nachher = Runde 5:

| ROM | vorher | nachher | Änderung |
| --- | --- | --- | --- |
| `dmg_basic.gb` | 5533 ms (1,84 ms/Frame) | 3397 ms (1,13 ms/Frame) | −39 %, 1,63× |
| `cgb_basic.gb` | 5479 ms (1,83 ms/Frame)* | 2922 ms (0,97 ms/Frame) | −47 %, 1,88× |
| `apu_test.gb` | 5602 ms (1,87 ms/Frame)* | 2361 ms (0,79 ms/Frame) | −58 %, 2,37× |

\* Vorher-Werte für `cgb_basic`/`apu_test` aus je einem Lauf, `dmg_basic`
Median aus drei Läufen (5533/5434/5665 ms); Nachher-Werte Median aus drei
Läufen (dmg 3598/3397/3166, cgb 3036/2897/2922, apu 2266/2408/2361 ms).
Die VM-Zeit ist verrauscht; die Größenordnung (≈1 ms/Frame, deutlich unter
16 ms) ist stabil. Nach dem Umbau der PPU auf die pixelweise Streaming-
Pipeline (Runde 6) liegt eine Einzelmessung über 1000 Frames bei `dmg_basic`
bei 1675 ms (≈1,7 ms/Frame), `cgb_basic` bei 1363 ms (≈1,4 ms/Frame) und
`apu_test` bei 909 ms (≈0,9 ms/Frame) – weiterhin deutlich unter 16 ms.

Änderungen ohne Verhaltensänderung (alle APU-/PPU-Tests grün): `APU::tick`
mischt die vier Kanäle direkt inline (Pan/Volume/Duty/Wave-Zustand einmal
pro Aufruf statt `mix_cycle`/`channel_digital` pro T-Cycle), der PPU-Tick hat
einen Fast-Path ohne Grenzübertritt, Serial-/DMA-Aufrufe laufen nur bei
Bedarf.

## Reifegrad-Check (kommerzielle Titel, nur Klassifizierung)

Es sind keine kommerziellen ROMs im Repo und es wurden keine kommerziellen
ROMs vermessen; das ist eine Einschätzung nach Mapper- und Feature-Klassen:

- **Sehr wahrscheinlich spielbar:** DMG-/CGB-Titel mit ROM-only, MBC1 (inkl.
  4-MBit-Modus und MBC1M-Multicarts), MBC2, MBC3 ohne RTC und MBC5, sofern
  sie keine Hardware-Tricks oder Spezialhardware nutzen – also die große
  Masse der klassischen Puzzle-, Plattform-, Action- und Rollenspiel-Titel,
  auch CGB-Titel mit Doppeltempo. Batterie-RAM und Save-States funktionieren.
- **Wahrscheinlich mit Einschränkungen:** MBC3+RTC-Titel (Uhr läuft über
  Host-Zeit, `.sav`-Trailer ist ein eigenes Format), Rumble-Titel
  (Motorzustand nur als Register, keine Haptik), SGB-enhanced Titel (laufen
  als DMG/CGB-Titel ohne SGB-Rahmen/Paletten/Sound) und Titel, die exakte
  FIFO-/Busphasen oder weitere nicht modellierte Hardwarefehler ausnutzen.
- **Bedingt / mit Glitches:** Titel, die exakte FIFO-/Busphasen oder
  undocumented Quirks außerhalb der oben modellierten Punkte benötigen,
  sowie ROMs mit Nicht-Standard-Größen über dem Mapper-Limit (werden
  abgelehnt).
- **Nicht unterstützt (Laden wird abgelehnt):** MBC6, MBC7, HuC1, HuC3,
  TAMA5, MMM01, Game-Boy-Camera-Cart-Typen und sonstige unbekannte Typen.
  Sensoren (Tilt/Gyro/Licht), IR (z.B. Pokémon Gold/Silver/Crystal),
  Game-Boy-Printer, Link-Kabel-Protokolle auf höherer Ebene, SGB-Funktionen
  und Rumble-Haptik sind nicht emuliert.

Kurz, was fehlt: einige seltene undocumented PPU-/OAM-Feinheiten (z.B.
Pixel-FIFO-Push-Timing in Randfällen, vollständige LCD-Off-Glitch-Muster),
die Mapper MBC6/MBC7/HuC1/HuC3/TAMA5/MMM01/Camera, SGB, IR/Rumble-Haptik
(nur Register), eine sichere MBC1M-Erkennung, die STOP-Wartezeit beim
Speed-Switch, MBC3-RTC ohne Host-Zeitbasis sowie Link-Kabel jenseits zweier
gekoppelter Instanzen.

## Bekannte Grenzen / offene Punkte

- **Boot-ROM**: Nur die dokumentierten Größen 256 Byte (DMG) und 2304 Byte
  (CGB); kein Boot-ROM-Dump im Repo. Die Boot-ROM wird real vom SM83
  abgearbeitet (Mapping 0x0000–0x00FF bzw. CGB 0x0200–0x08FF, Scroll-/
  Paletten-/LCDC-Writes, LY-Wait, FF50-Unmap, Registerzustand danach); der
  Test nutzt eine inline erzeugte 256-Byte-Scroll-Boot-ROM und Prüf-Cartridge
  (`boot_state_test.gb`). Grenzen: Der Kompatibilitätsmodus wird beim Reset
  aus Hardware + Cartridge bestimmt; ein KEY0-Write zur Laufzeit schaltet
  die CPU nicht um, und das Verhalten des CGB-Boot-ROMs beim Umschalten ist
  nachgebildet, nicht Zyklus für Zyklus vermessen.
- **Rendering (FIFO-Pipeline)**: Mode 2 scannt OAM mit 2 Dots/Eintrag,
  getrennte 16-Eintrag-BG-/Window- und OBJ-FIFOs, 5-Zustands-BG-Fetcher mit
  Datenlatch, Push in 8-Pixel-Blöcken, OBJ-Pending-Latch mit 6-Dot-Fetch und
  screen-x-bündigem Merge. Pixel werden dotgenau ab `80 + 12 + (SCX & 7) + 1`
  emittiert; Mode 3 verlängert sich um `SCX & 7`, Window-Start (6 Dots, erst
  ab erstem sichtbarem WX-Pixel wird die Window-Zeile erhöht) und jeden
  sichtbaren Sprite (6 Dots, nach X sortiert). Wegen des Datenlatch wirken
  Register-/VRAM-Änderungen nur auf noch nicht gefetchte Tiles. OAM-Korruption
  (DMG Mode 2, Write-/Read-Formel, Zeile 0 ausgenommen), VRAM-/OAM-Sperren,
  DMG-STAT-Quirk, LYC-/STAT-Schreibquirks, LCD-On-Blanking, DMG-Glitch-Frame
  und CGB-Hold-Verhalten sind modelliert. Grenzen: Einige exotische
  FIFO-/Push-Randfälle und die vollständige zyklusgenaue LCD-Off-Glitch-
  Sequenz (nur alternierende schwarze Zeilen im Folgeframe) sind Näherungen;
  ein LY-Write setzt Scanline/Window/Mode 2 zurück.
- **OAM-DMA**: 1 M-Cycle Startup nach dem aktuellen Zugriff, danach 1 Byte
  pro M-Cycle an der M-Cycle-Grenze. Buskonflikt nur für VRAM/OAM (Lesen
  0xFF, Schreiben verworfen); ROM, WRAM, IO, HRAM und IE bleiben zugänglich,
  die DMA liest ihre Quelle pro Byte live. Grenzen: Der DMA-Zugriff liegt am
  M-Cycle-Ende des CPU-Ticks (keine feinere Sub-M-Cycle-Phase zwischen
  CPU-Zugriff und DMA-Byte); OAM-Korruption durch gleichzeitige PPU-OAM-
  Zugriffe ist über den Mode-2-Quirk abgedeckt, nicht als eigene Kollisions-
  simulation.
- **HDMA/GDMA**: Per-Dot 1 Byte pro 2 Basis-Dots (2 Bytes/Normal-M-Cycle,
  1 Byte/Doppeltempo-M-Cycle) auf der Dot-Grenze, Startup-Tick nach dem
  Start-Write, HBlank-Start an der Mode-0-Kante mit eigenem Startup-Tick,
  Abbruch per HDMA5-Bit 7 = 0, Zielüberlauf > 0x9FFF bricht ab, VBK wird
  beim Kopieren gelesen. Die CPU wird nur an tatsächlichen Buszugriffen
  gestallt (`stall_cpu_bus()` in `GameBoy::read/write`); interne Zyklen und
  laufende Instruktionen bis zum nächsten Zugriff laufen weiter. Grenzen:
  Der Bus-Stall ist an Zugriffsgrenzen der SM83-Instruktionen ausgerichtet,
  nicht an einer separaten CPU-Busphase innerhalb eines M-Cycles.
- **APU**: Implementiert sind Hochpassfilter pro Basis-Cycle (Q24-Fixpunkt,
  Overshoot/DC-Abfall, DAC-Gate), VIN (Pegel 15 bzw. `set_vin_level`),
  Wellen-RAM-Zugriffsfenster (DMG 2 Basis-Cycles, CGB Umleitung), DMG-
  Retrigger-Korruption, Extra-Length-Clock, Trigger-Length-Quirk,
  Envelope-/Sweep-Timer-Quirks, Sweep-Overflow-disable, Negate-Quirk,
  Frame-Sequencer-Phase bei APU aus, DMG/CGB-Power-Verhalten und Zombie-Modus
  für CH1/CH2/CH4. Grenzen: Der Hochpass ist eine Fixpunkt-Näherung der
  Pan-Docs-Formel; die Ausgabe wird mit einem einfachen Box-Filter auf feste
  44,1 kHz gebracht (keine Sample-Interpolation, kein zusätzliches analoges
  Tiefpassfilter/Verstärker-Modell). VIN ist ein konfigurierbarer Pegel
  (kein externes Signal), die Zombie-Regeln folgen der Mesen-Tabelle, und
  die DMG-Wellen-Korruption ist das deterministische Pan-Docs-Modell
  (`timer <= 2`, aktuelles Byte `pos >> 1`, ausgerichtete Vierergruppe), kein
  Sub-Cycle-Fetch-Timing. CH3 hat kein Hüllkurven-Register. Das 3/4-Zyklus-
  Delay nach `$4017`-Writes gibt es auf dem Game Boy nicht (NES-Register)
  und ist daher dokumentiert nicht anwendbar. `clear_samples()` leert nur den
  Ausgabepuffer, nicht den laufenden Filter.
- **Serial**: Bitgenaue Kopplung zweier Instanzen im selben Prozess
  (interner Takt Master, externer Takt Slave, Vollduplex, Serial-IRQ).
  Ohne Partner wartet ein Extern-Takt-Transfer auf den Host (`sendByte`)
  oder SC-Bit 7 = 0; ein Intern-Takt-Transfer liest 0xFF. Nicht modelliert:
  elektrische Kabelverzögerung, Multiplayer mit mehr als zwei Teilnehmern,
  Game-Boy-Link-Protokoll auf höherer Ebene (das machen die ROMs), CGB-
  Schnelltakt-Kompatibilitätsregeln mit DMG-Partnern.
- **CGB-Doppeltempo**: Umschalten, KEY1/Prepare, DIV-Reset (inkl.
  TIMA-Fallflanke), doppelte CPU-, Timer- und Serial-Rate pro PPU-Zeit sowie
  unveränderte PPU/APU sind getestet. Nicht modelliert: STOP-Wartezeit vor
  dem Wechsel, exaktes Prepare-/Interrupt-Timing, Speed-Switch auf DMG.
- **Mapper**: MBC6, MBC7, HuC1, HuC3, TAMA5, MMM01, Game-Boy-Camera-Typen
  usw. werden bewusst nicht unterstützt und beim Laden mit Hex-Typ
  abgelehnt. Unterstützt: ROM-only, MBC1 (inkl. 4-MBit-Modus und MBC1M-
  Heuristik), MBC2, MBC3 (+RTC), MBC5 (9-Bit-ROM-Bank, 4-Bit-RAM-Bank,
  Rumble-Register; Haptik nur als Registerzustand). RTC-Zustand steckt für
  MBC3 im `.sav`-Trailer (eigenes Format, kein Standard-Emulator-Save) und
  im Save-State; andere RTC-Formen nicht. Die MBC1M-Erkennung ist eine
  Heuristik und kann bei ungewöhnlichen 1-MiB-Images falsch liegen.
- **Save-States** sind versionsgebunden (Magic `PGB1`, Version 3) und nicht
  zwischen Core-Versionen portabel; Version 1 und 2 werden mit klarer
  Fehlermeldung abgelehnt. Nicht Teil des States: Serial-Log (wird beim
  Laden geleert), Serial-Callback/Link-Peer (Host-Verdrahtung) und die
  Host-Zeitbasis der RTC.
- **Frontend-Anbindung**: Die WASM-Brücke und der JS-Adapter sind fertig
  (`frontend/src/gb-adapter.js`, `frontend/gb-test.html`), aber weiterhin
  nicht in `frontend/src/core-registry.js` registriert (macht der
  Frontend-Chat). Audio wird im Adapter mono gemischt; feste 44,1 kHz (kein
  abweichender `sampleRate`-Parameter).
- **Browser-Test**: Geprüft wird die Testseite `frontend/gb-test.html`
  (Bild, Eingabe, ROM-/Boot-ROM-Auswahl inkl. MBC5-large und Doppeltempo,
  Hardware-Umschalter, Audio-Zähler), nicht die vollständige App mit
  Debugger-Panel, Save-State-Slots und Web-Audio-Ausgabe (dafür fehlt die
  Registrierung in `core-registry.js`).

## Rechtliches

Dieses Verzeichnis enthält ausschließlich selbst geschriebenen Quellcode,
eigene Test-ROMs (zur Build-Zeit aus `make_test_roms.py` erzeugt) und keine
Nintendo-ROMs, keine BIOS-/Boot-ROM-Dumps und keine urheberrechtlich
geschützten Daten. ROMs und Boot-ROMs für Runner/Adapter müssen vom Nutzer
selbst bereitgestellt werden.
