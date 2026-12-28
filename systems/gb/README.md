# PolyCore – Game Boy / Game Boy Color Core (`systems/gb`)

Game-Boy- (DMG) und Game-Boy-Color-Core (CGB) für PolyCore, geschrieben in
C++17 ohne externe Abhängigkeiten. Der Core startet im Post-Boot-Zustand,
wenn keine Boot-ROM gesetzt ist; eine vom Nutzer gelieferte DMG- oder
CGB-Boot-ROM kann geladen und ausgeführt werden (keine Boot-ROM-Dateien im
Repo). Eingebunden über eine kleine C-API (Adapter, siehe unten).

Stand: Branch `main`, Runde 50 (Details unten; Runde 49 zuvor). Runde 50 schärft MBC6-Flash, Kamera-Dunkelstrom/Rauschen, MBC3-RTC und Save-State-Vollständigkeit: MBC6-Status-Reads während busy liefern Bit7=0 und toggeln DQ6 (bei Erase zusätzlich DQ2; als Modellwert gekennzeichnet), Schreibbefehle während busy inklusive 0xF0 werden abgelehnt und setzen Timeout (Bit4), Page-/Sector-/Chip-Erase sind Schritt für Schritt getestet (`test_round50.cpp`); die Kamera bekommt zusätzlich zum Dunkelstrom-Fit 0,011 V/s ein belichtungsabhängiges √t-Dunkelrauschen (`kCameraDarkNoiseRmsVoltsPerRootSec` 0,006 V/√s, Sigma = sqrt(2 mV² + 0,006²·t)) und einen deterministischen Frame-Index im Seed (Frame 0 behält den bisherigen Seed, Golden-Hashes unverändert); die MBC3-RTC ist mit Grenzwert-/Lese-Schreib-/Halt-/Save-State-Tests gehärtet (kein Modellumbau nötig); Save-State ist jetzt GB27 **v12 / 27139 Byte** (v11 + 5 Byte: MBC6-Toggle-Phase + Kamera-Frame), v1–v11 laden weiter; neue C-API-/WASM-Getter und Debugger-Zeilen zeigen MBC6-Modus/Pending/Toggle, Kamera-Frame und MBC3-RTC (live/Register/Halt/Carry). Quellen und Unsicherheiten (kein öffentliches MX29F008TC-Timing-Datenblatt; Toggle-Bits aus der Macronix-Familie abgeleitet; √t-Rauschen Modellwert) stehen in `MODEL.md`. Zuvor Runde 49: Modellwerte gepinnt, CGB-Timing/DMA, SGB-Bilder, Rewind. Runde 48 macht SGB und die Zusatz-Hardware vollständig und ehrlich: Die SGB-Ausgabe ist jetzt eine echte 256×224-Komposition (Game-Boy-Bild bei (48,40), Rahmen aus CHR_TRN-Tiles, PCT_TRN-Map und Rahmenpaletten, Transparenz für Einträge mit Bits 8–9 ≠ 0 und für Rahmenfarbe 0 im GB-Fenster, Schwarz außerhalb ohne gültigen Rahmen) mit `GameBoy::sgb_full_framebuffer()`, C-API (`gb_sgb_full_framebuffer`, `gb_sgb_full_frame_width/height`) und neuem Test-ROM `sgb_round48_test.gb` (Marker `SGB48OK`); der Golden-Hash des ganzen 256×224×4-Byte-Framebuffers liegt in `systems/gb/tests/golden/sgb_round48_frame.hash` (FNV-1a-64 `a3b501bba1cc5dc7`). ATTR_BLK/LIN/DIV/CHR sind über alle Attribut-Bytes gepinnt, PAL01/PAL23/PAL03/PAL12, PAL_SET-Flags (ATF/Cancel, Byte `data[8]`) und MASK_EN (Freeze/Blank/Cancel) sind vollständig; SOUND-Pakete werden als `Sgb::SoundEvent` (snapshot der vier Bytes plus Sequenznummer) per Callback und C-API nach außen gegeben, ausdrücklich als Ereignis ohne SNES-Soundchip. Fehlerhafte Pakete haben definierte Gründe (`Sgb::Error`: `None`, `UnknownCommand`, `WrongLength`, `InvalidPayload`, `DuplicateMultiRequest`, `HeaderChecksum`, `HeaderField`), werden vor der Ausführung abgelehnt, gezählt (`rejected_commands()`, `last_error()`) und verändern den Zustand nicht; doppelte MLT_REQ mit gleicher Spielerzahl > 1 werden abgelehnt. Der SGB-Zustand (Paletten, Attribute, Maske, Rahmen-Cache, OBJ-/Farb-/Sounddaten, Multi-Request) liegt im neuen 12809-Byte-Tail des Save-States **GB27 v11 / 27134 Byte**; v1–v10 laden weiter und setzen den SGB-Zustand auf Defaults. Kamera-Modell: Rauschen 2 mV RMS, Schwellwert 3,0 V über das 8-Bit-Matrixbyte, Dunkelstrom 0,011 V/s und radiale Vignettierung `1 − 0,20·r²` (0,80 in der Ecke, ca. −1,94 dB) als benannte Konstanten mit Quellen in `MODEL.md`; MBC7-EEPROM-Busyzeiten sind gegen DS21794G geprüft (6 ms/6 ms/6 ms/15 ms Maximum → 6291/6291/6291/15729 M-Cycles), MBC6-Flashzeiten bleiben benannte Modellwerte (6291/52429/524288/6291/6291). Neuer `test_round48.cpp` (5 Tests, 929.199 Checks); 466 Tests / 2.043.977 Checks, WASM `gb_core.wasm` 260.975 Byte, `gb_core.mjs` 21.853 Byte. Zuvor Runde 47: Runde 47 macht den PPU-Bildpfad genauer und den Ton prüfbar: die PPU-Zeilenphasen stehen als benannte Konstanten im Code und in `systems/gb/MODEL.md` (OAM-Scan 80 Dots, Pixel-Transfer 172 Dots Basis plus 1 Dot je SCX-Feinwert, HBlank 204 Dots bei Fine 0 = Rest der 456-Dot-Zeile, mit Pan Docs/gbdev/Mooneye-Quellen und Status Modellwert/Annahme), der DMG-OAM-Scan-Bug ist über `PPU::set_oam_bug_enabled()` schaltbar (Standard an, nicht im Save-State), der CGB-Doppeltempo-Bildpfad ist mit einem Test gepinnt (1 normaler M-Cycle = 4 Dots, 1 Doppeltempo-M-Cycle = 2 Dots, SCX 5 Mode 3 = 177 Dots in beiden Modi, ganzer Framebuffer byteidentisch, 17556 normale bzw. 35112 schnelle M-Cycles pro Frame), und zwei neue kleine Golden-WAVs (`systems/gb/tests/golden/round47_dmg.wav` und `round47_cgb.wav`, je 5556 Byte, Mono 22,05 kHz 8 Bit, 0,25 s, alle vier Kanäle inklusive Rauschen) pinnen die Tonausgabe per FNV-1a-64-Hash `0xe146a338855e5de0` (DMG) und `0x41e3e0d3d308a22c` (CGB) aus den neuen ROMs `apu_round47_dmg_test.gb` / `apu_round47_cgb_test.gb`; 461 Tests / 1.114.778 Checks, WASM `gb_core.wasm` 255.804 Byte, `gb_core.mjs` 21.171 Byte. Zuvor Runde 46: Runde 46 sichert die offenen GB-Modellwerte ab und senkt den Rewind-Speicher: Timing-Werte stehen als benannte Konstanten mit Quellenkommentar im Code und in der neuen Liste `systems/gb/MODEL.md` (CGB-HALT-Wake 24 T, CGB-STOP pending + IME=0 + KEY1.0=1, illegaler Lock 4 T/Schritt, 8-T-Kabeldelay, 524-kHz-DMG-Partner, APU-LPF 33/24 kHz, DAC-Fade 1024 Basistakte – jeweils Modellwert/Annahme mit Quelle), die APU-Werte werden über drei neue Conformance-ROMs als Schwellenprüfung gepinnt (16 ROMs / 4292 Fälle / 13 OK / 3 MODEL / 0 FAIL; DMG-LPF-RMS 6781, CGB 6205, DAC-Fade-Peak 7963 bei Sample 11), der 524-kHz-CGB-Doppeltakt gegen einen DMG-Partner ist zusätzlich als C++-Test gepinnt, und das Rewind-Delta-Format v2 komprimiert Keyframes und Delta-Payloads LZ4-artig: gemessener 1800-Frame-Ring mit vollem Paletten-/Bildwechsel und Audio 33.666.949 B statt 543.938.400 B für 1800 Vollkopien (normaler Ring 1.700.607 B; inkompressibler 128-KiB-RAM-Worst-Case sättigt an der 192-MiB-Grenze mit 1514/1801 Einträgen), Save-State bleibt GB27 v10 / 14325 Byte (v1–v9 laden weiter); 457 Tests / 1.114.556 Checks, WASM `gb_core.wasm` 255.726 Byte, `gb_core.mjs` 21.171 Byte. Zuvor Runde 45: Runde 45 prüft die offenen GB-Modellwerte gegen Quellen und schließt, was belegbar ist: ungearmte externe Serial-Takte werden jetzt ignoriert statt gepuffert (Pan Docs/SameBoy), der Fixpunkt-HPF ist mit den Pan-Docs-Koeffizienten belegt, OAM-DMA-Pause in HALT, CGB-HALT-Wake 24 T, CGB-STOP-Pending+KEY1.0=1 und illegaler Opcode-Lock bleiben mit Quellen begründete Modellwerte, 8-T-Kabeldelay, 524-kHz-DMG-Partner, LPF 33/24 kHz und DAC-Fade 1024 Basistakte ebenfalls; der Save-State GB27 v10 / 14325 Byte hängt `tick_count_` (uint64) an und lädt v1–v9 weiter; die drei Konformitäts-Modellfälle sind als Modell mit Quellen dokumentiert, der Lauf zeigt 13 ROMs / 4289 Fälle / 13 OK / 0 MODEL / 0 FAIL; 453 Tests / 1.112.595 Checks, WASM neu gebaut (`gb_core.wasm` 254.110 Byte, `gb_core.mjs` 21.171 Byte). Zuvor Runde 44: Runde 44 zieht Timing und Ton nach: CGB-Doppeltakt durchgezogen (PPU-STAT-Delay skaliert mit der CPU-M-Cycle auf 2 Base-Dots im Doppeltempo, Kartuschen-Zeitperipherien laufen auf Base-Clock, Doppeltempo-Matrix für CPU/PPU/DIV/APU/OAM-DMA/Interrupt-Delay gepinnt), PPU-Mid-Scanline-Zeitpunkte (LYC/STAT mitten in der Zeile sichtbar per neuem ROM, WX/WY-Fenster mitten in der Zeile, Mode-0-HALT-Weckzeit), APU-Genauigkeit inkl. zwei neuer Golden-WAV-Programme (Frame-Sequencer, Längen-Sperren, Wave-RAM, Envelope/Sweep, DC-Offset; FNV-1a-64-Hashes), MBC5-Rumble mit 8-MiB-ROM/64-KiB-RAM, neue Tests; 452 Tests / 1.112.574 Checks, 13 Konformitäts-ROMs / 4289 Fälle (10 OK, 3 MODEL, 0 FAIL), WASM neu gebaut (`gb_core.wasm` 253.932 Byte, `gb_core.mjs` 21.171 Byte). Save-State bleibt GB27 v9 / 14317 Byte. Zuvor Runde 43: Runde 43 schließt drei Baustellen im GB-Kern: **MBC3-RTC** (Sekunden/Minuten/Stunden/Tage, Latch nur bei 0x6000-Bit-0-Flanke 0→1, Writes ändern nur die Live-Uhr und nicht das gelatchte Schattenregister, Halt/Fortsetzen, 512-Tage-Überlauf mit Carry, ungültige Werte werden maskiert/normalisiert, RTC-Zeit im `RTC1`-Battery-Save mit Host-Zeit-Aufholen; injizierbare Zeitquelle über `Rtc::set_time_source`/`gb_set_time_source`, Default Host-Uhr), **Rewind als Delta** (geänderte 256-Byte-Seiten relativ zum Vorgänger, Keyframe alle 64 Einträge, Front immer Keyframe, harte Obergrenze 192 MiB = 201.326.592 B mit Eviction der ältesten Einträge; gemessener normaler 1800-Frame-Ring 12.170.780 B/1801 Einträge, Worst-Case-Test mit 128 KiB Cart-RAM + vollem Framebuffer-Wechsel sättigt bei 201.129.900 B/792 Einträgen; alte Vollsnapshot-Rechnung 785,7 MB Worst Case) und **Timing** (OAM-DMA-Start/Neustart nach Mooneye: M0 Write, M1 bei frischem Start frei, ab M2 Transfer, bei Neustart bleibt die OAM/Bus-Sperre über M0/M1 erhalten, 160 Transfer-M-Cycles; HALT-Bug mit RST/Mehrbyte-Opcode und EI;HALT mit pending Interrupt; Serial-Bit-/IRQ-Grenzen; GB27 v9/14317 Byte mit `dma_restarting_`-Byte, v1–v8/GB23/GB22/v5 laden weiter). Die drei CGB-Modellfälle der Konformitäts-Suite (CGB-HALT-Wake 24 T, CGB-STOP-Pending+KEY1.0=1, illegaler Lock 4 T/Schritt) bleiben als dokumentierte Modellwerte bestehen und sind im `systems/gb/HANDOFF.md` abgehakt. 445 Tests / 1.111.779 Checks, 13 Konformitäts-ROMs / 4289 Fälle (10 OK, 3 MODEL, 0 FAIL), WASM neu gebaut (`gb_core.wasm` 253857 Byte, `gb_core.mjs` 21171 Byte). Zuvor Runde 42: Runde 41 vertieft die Audio-Einheit an ihren Grenzfällen: CH3-Wellen-RAM-Zugriffe während der Wiedergabe (DMG: außerhalb des 1-Basistakt-Fetch-Fensters 0xFF/Ignorieren, im Fenster aktuelles Byte; CGB: jeder FF30–FF3F-Zugriff wird auf das aktuelle Byte umgeleitet; beide Modelle getrennt getestet; die vertauschte Aufgaben-Kurzformel „DMG liest laufendes Byte, CGB 0xFF“ widerspricht Pan Docs/gbdev/SameBoy und wurde nicht übernommen), NR52 aus/ein (Reset NR10–NR51, sofortige Stille/DAC-State 0, DMG-Längen bleiben erhalten und sind offline schreibbar, CGB löscht sie; Mid-Ton-Test), Sweep-Überlauf (CH1 aus ohne Frequenz-Overflow-Writeback), Hüllkurve bei Lautstärke 0, Zombie-NRx2-Writes nun nur bei aktivem Kanal (Pan Docs „while playing“, SameBoy `nrx2_glitch`; Korrektur der Mesen-unconditional-Annahme aus R26; DAC-aus-Write setzt Volumen 0/env-Felder und Kanal aus, ohne Arithmetik), DAC ein/aus (Fade-Start über neue `analog_digital()` Mixer-Sicht inkl. Pulse-`start_suppress` und NR32; Klick 1024 Basistakte Modellwert; Trigger mit DAC aus startet nicht), Doppeltempo (Audiotakt/Sample-Accumulator, 512-Hz-Frame-Sequencer und alle Zähler; Sekundenlänge bleibt gleich; 44100 Frames/s) sowie fester 3-Sekunden-Golden-PCM-Vergleich (4 Kanäle, 1,5 s + Retrigger + 1,5 s, 132300 Stereo-Frames = 529200 Byte, SHA256 `bc5bcebbd7e15ea278e6947f21791c30f924c703f5e6312279e8560d0ad8665c`). Neuer C++-Test `test_round41.cpp` (9 Tests/2118 Checks); Anpassungen in `test_round26.cpp`/`test_apu.cpp` an das neue DAC-/Zombie-Modell. 433 Tests / 1.100.427 Checks, 13 Konformitäts-ROMs / 4289 Fälle (10 OK, 3 MODEL, 0 FAIL), WASM neu gebaut (`gb_core.wasm` 243311 Byte, `gb_core.mjs` 19951 Byte), Save-State bleibt GB27 v8/14316 Byte (keine neuen Audio-Felder, alte v1–v8/GB23/GB22/v5-Stände laden weiter). Zuvor Runde 40: Runde 40 schließt die offenen Modellwerte aus Runde 37–39 mit Quellen bzw. klarer Modell-Kennzeichnung: die 11 illegalen Opcodes sperren die CPU nach Pan Docs/gbdev weiterhin mit 4 T Fetch + 4 T internal, lassen aber IE/IF, IME/EI und alle Register unverändert (Korrektur: Runde 37 löschte IME/EI-Pending/HALT-Bug; SameBoy setzt IE=0 und hält an, Mesen schreibt IE=0); der CGB-HALT-Wake-Delay +1 M (24 T) bleibt ausdrücklich Modellwert, weil Mooneye `halt_ime1_timing2-GS` nur Pass/Fail meldet (DMG/MGB/SGB/SGB2 bestehen, CGB/AGB/AGS scheitern) und TCAGBD 20 T nennt, ohne CGB-Zahl; der CGB-STOP-Pending-Pfad mit KEY1.0=1 (Speed-Switch angefordert) ist gegen SameBoy `stop()` bestätigt (1 Byte, DIV-Reset, Speed-Flip, KEY1=0, keine Pause, Pending nicht dispatcht, Padding als nächster Opcode) und bleibt Modell, weil der Pan-Docs-STOP-Chart ihn nichtdeterministisch nennt; pending ohne Speed-Switch (KEY1.0=0) ist deterministisch 1 Byte STOP + DIV-Reset + Low-Power-STOP ohne Speed-Flip. Neues Gebiet Link-Kabel-Grenzfälle: Doppeltempo-Matrix × Langsam-/Schnelltakt × reale Bitdauer (8192/16384/262144/524288 Hz) × Skew 0/8 T bitgenau, Rollentausch/Polaritätswechsel mitten im Byte im Doppeltempo, SC-Bits/Abort ohne Overflow-/Fehlerbits mit 8er-Puffer und verworfenem 9. Takt, Trennen/Wiederverbinden mitten im Byte (aligned, verlorene Inflight-Flanke, neuer Partner), gleichzeitiger Start zweier Intern-Takt-Master (beide 0xFF, keine stale Flanken) sowie Partner in HALT/STOP; Kernänderungen: Low-Power-STOP friert den internen Serial-Takt ein und lässt nur den SIO-Extremtakt-Pfad weiterlaufen (Nintendo-Handbuch S. 23; SameBoy `timers_run`/`GB_serial_set_data_bit`), externe Takte werden bei Intern-Takt-Auswahl ignoriert statt gepuffert (SameBoy/libretro; Modell), neuer C++-Test `test_round40.cpp` und fünf neue Test-ROMs nur in `build/roms`; 424 Tests / 1.098.306 Checks, 13 Konformitäts-ROMs / 4289 Fälle (10 OK, 3 MODEL, 0 FAIL), WASM neu gebaut (`gb_core.wasm` 243173 Byte, `gb_core.mjs` 19951 Byte), Save-State bleibt GB27 v8/14316 Byte. Zuvor Runde 39: Runde 39 ergänzt eine eigene, vollständig selbst geschriebene Konformitäts-Suite für den SM83-Kern: `tools/make_conformance_roms.py` erzeugt 13 ROMs mit 4289 Fällen nur in `build/roms/`, `tools/conformance.mjs` führt sie über die WASM-Build aus und meldet je ROM `OK`/`MODEL`/`FAIL` (Fehlerliste, `--json`, Exit 1 bei `FAIL`). Die Erwartungswerte stammen aus Pan Docs, der gbdev-Opcodetabelle und dokumentierten Busregeln, nicht aus dem Emulator; drei Modell-ROMs werden bewusst als `MODEL` (nicht grün) geführt (Abschnitt „Runde 39“). **Kernbefund: 0 Kernfehler**; alle anfangs gemeldeten Abweichungen waren Fehler in Generator/Runner und sind behoben. Zuvor Runde 38: Runde 38 macht die APU exakt: **Frame-Sequencer** mit acht Schritten in Basistakten ab dem APU-Einschalten (DIV-APU-Flanke alle 8192 Basistakte = 512 Hz, normal Bit 12 / Doppeltempo Bit 13, Length 0/2/4/6 = 256 Hz, Sweep 2/6 = 128 Hz, Envelope 7 = 64 Hz), Power-On-Phase 0 und Skip bei hohem DIV-APU-Bit (Zähler 2→1 überspringt, 1→0 führt aus, zählt als ungerader Schritt); **Envelope** (Startphase/Richtung, Periode 0 = 8, Trigger-Restart, Periodenänderung mitten in der Zählung lässt den Timer unverändert – Mesen-Modell); **Sweep** (Overflow/Abschalten inkl. zweiter Prüfung, Negate-Quirk, Trigger mit leerem Sweep-Register, Pace-0-Verhalten, Doppeltempo in derselben Basistakt-Zeit); **Länge** (zählt nur bei Enable, Writes während der Zählung ersetzen den Restwert, Trigger mit Länge 0 lädt 64/256, Extra-Length-/Trigger-Length-Quirk); **Wave-Kanal** (Positionen 0–3, DMG außerhalb des einen Basistakt breiten Fetch-Fensters 0xFF/Ignorieren vs. aktuelles Byte im Fenster, CGB leitet jeden FF30–FF3F-Zugriff auf das aktuelle Byte um, DMG-Retrigger-Korruption); **NR52** (Power-Off löscht NR10–NR51 und stoppt alle Kanäle, Wave-RAM bleibt, DMG-Length schreibbar; Power-On startet keinen Kanal, erster Ton erst nach Trigger-Delay; DAC aus/an mit 1024-Takt-Fade-Klick und Hängezustand DAC an/Kanal aus); **Klarstellung Zombie/NR43** („Kanal bleibt an, wenn NR52 aus ist“ ist falsch: NR52=0 stoppt und löscht die Kanäle; Zombie sind NRx2-Writes während der Wiedergabe, Kanal bleibt bei Volume 0/15 an; NR43 Divisor 0 = 8<<shift, Shift 14/15 friert den LFSR, Reset 0 bei Trigger); **Read-Masken** NRx4 auf $BF korrigiert (vorher $B8) und `APU::channel_frequency()` ergänzt; **Ausgabe** 44.100 Hz Stereo interleaved int16 aus dem 4,194304-MHz-Basistakt über `sample_acc_` (4194304/44100 ≈ 95,09 Takte je Sample, exakt `floor(cycles*44100/4194304)` Frames, keine Interpolation/Box-Mittelung; die Annahme einer 4096-/8192-Hz-Hardware-Digitalausgabe war falsch – die Hardware gibt analog aus). **Modellwerte mit Quelle:** Trigger-Delays CH1/CH2 +10/+8 (inaktiv) bzw. +6/+4 (aktiv) je 1-MHz-Phase (Mesen/SameBoy; Single-Speed-Phase 0 Konvention), CH3 +6 (SameBoy/SameSuite), DAC-Fade 1024 Takte (SameBoy ~50 µs, Mesen 25000 Takte; Pan Docs nennt keine Zahl), LPF 33/24 kHz, CGB-DAC-Spanne 820 mV/Offset 2330 mV, DMG-Wellenfenster effektiv 1 Tick (`wave_window_=2` mit Dekrement im selben Tick), sofortige zweite Sweep-Prüfung, Envelope-Timer bei NRx2-Write unverändert (Mesen), PCM12/PCM34 ohne First-Step-Unterdrückung (Duty×Volumen sofort; wegen `apu_round26_test.gb`/Audio-Hash 0xCC059381). Quellen: Pan Docs „Audio Registers“/„Audio Details“, gbdev Wiki, Mesen `GbApu.cpp`/`GbChannelDac.h`, SameBoy `Core/apu.c`. 12 neue Tests in `test_round38.cpp` (gesamt 415 Tests / 1.063.678 Checks) und acht neue Test-ROMs (`apu_round38_frame/envelope/sweep/length/wave_cgb/wave_dmg/power/zombie_noise_test.gb`, Marker `APU38FS/EN/SW/LN/W3/WD/PW/ZN`, Negativ `APU38NO`, 0xC010=0x5A/0xEE) nur in `build/roms/` (132 → 140 `.gb`, 141 Dateien inkl. `boot_rom_round37.bin`); der 83er-Katalog in `tests/roms/gb/` bleibt unverändert. Save-State bleibt `GB27` **v8/14316 Byte** (keine neuen APU-Felder; alte v1–v8/GB23/GB22/v5-States laden weiter). WASM mit Emscripten 3.1.74 neu gebaut (`gb_core.wasm` 241966 Byte, `gb_core.mjs` 19781 Byte). Zuvor Runde 37: Runde 37 macht die SM83-CPU exakt: **vollständige Bus-/Zyklustabelle aller 512 Opcodes** (256 Basis plus 256 CB, inklusive der 11 illegalen) in `cpu_cycles.hpp/.cpp` mit Test, der jeden Opcode über einen Trace-Bus ausführt und M-Zyklus für M-Zyklus (Adresse und Lesen/Schreiben/Internal) gegen die Tabelle prüft; **exakte Interrupt-Annahme** (5 M: M1 liest Opcode an PC ohne PC-Inkrement, M2 internal, M3 Push PC-High an SP-1, M4 Push PC-Low an SP-2, M5 internal; IE wird nach M3, IF nach M4 abgetastet; DI an PC unterdrückt den Interrupt; kein Dispatch mitten im Opcode; EI+Interrupt dispatcht erst nach dem Folgebefehl); **HALT-Varianten** (IE&IF≠0 mit IME=1 rewound PC auf HALT und dispatcht mit HALT-Adresse im Stack, IME=0 HALT-Bug, EI;HALT, Doppel-HALT, HALT während OAM-DMA pausiert DMA, Wake mit IME=0 ohne Extra-M, IME=1 auf DMG/SGB ohne Extra-M und auf CGB mit 1 M Wake-Delay als Modellwert); **STOP-Entscheidungsbaum** nach Pan-Docs-STOP-Chart/SameBoy (Joypad gedrückt: pending 1-Byte/Modus unverändert, sonst 2-Byte/HALT-Modus, DIV nicht zurückgesetzt; ohne Joypad: DIV-Reset, Speed-Switch-Pfad bzw. Low-Power-STOP, Padding nur ohne Pending; Low-Power-STOP wacht nur per Joypad-Flanke, Serial/Timer/PPU/IF wecken nicht, bleiben aber pending; STOP mitten in der Zeile mit CGB-Locks bzw. DMG-Freeze); **undokumentierte Opcodes** (11 illegale sperren die CPU dauerhaft mit 1 M internal/4 T, kein Buszugriff, kein IRQ, IME/EI-Pending/HALT-Bug gelöscht; die übrigen oft „undokumentiert“ genannten Opcodes sind dokumentierte Aliase/Quirks und stehen mit Zyklen in der Tabelle); **Boot-ROM-Endzustand** mit eigenem generierten 256-Byte-Boot-ROM (`boot_rom_round37.bin`, keine Nintendo-Daten) und Cartridge-Test (`boot_round37_test.gb`), der nach dem echten Boot-Lauf A=01, F=B0, B=00, C=13, D=00, E=D8, H=01, L=4D, SP=FFFE, PC=0100, DIV=AB sowie IO/APU-Werte prüft; `GB_TEST_BOOT_ROM` lädt zusätzlich eine vorhandene 256-Byte-Boot-ROM. Quellen: Pan Docs „CPU Instruction Set“, „Interrupts“, „HALT“, „STOP“, „Undefined Opcodes“, „Power-Up Sequence“, „OAM DMA Transfer“; gbdev-Opcodetabelle (`gbdev.io/gb-opcodes`); SameBoy `Core/sm83_cpu.c` (`stop()`, `halt()`, illegale Opcodes) und `Core/timing.c`; Mooneye-Tests `di_timing-GS`, `intr_timing`, `ei_timing`, `halt_ime0_nointr_timing`, `halt_ime1_timing2-GS`, `boot_regs-dmgABC`, `boot_hwio-dmgABCmgb`. **Modellwerte mit Quelle:** CGB-HALT-Wake-Delay +1 M (24 T; Mooneye `halt_ime1_timing2-GS` besteht auf DMG/MGB/SGB/SGB2 und scheitert auf CGB/AGB, TCAGBD +4 Takte, SameBoy als Vorlage); illegale Opcodes 1 M internal/4 T und dauerhafter Lock (SameBoy; echtes DMG hängt, Busverhalten nicht messbar); HALT pausiert OAM-DMA (Pan Docs/Test); STOP-Pfade mit pending+IME=0 beim Speed-Switch als SameBoy-Pfad (Chart nennt nichtdeterministisch); Boot-PPU-STAT beim Unmap 0x84/LY=0 (Modellwert; Pan Docs nennt 0x85 nach echtem Boot-ROM, No-Boot-Modell 0x86), Post-Boot-DMA=FF (Power-On ebenfalls FF als Modellwert), APU-/IO-Werte nach Pan Docs/Mooneye `boot_hwio`; eigene Boot-ROM-Delays nur so gewählt, dass DIV=AB und die Übergabewerte passen; kein Original-Boot-ROM gebunden. Save-State bleibt `GB27` **v8/14316 Byte** (keine neuen CPU-/STOP-Felder; das alte Wake-Masken-Byte bleibt im Layout, ist immer 0 und alte States laden weiter). Tests: 9 neue in `test_round37.cpp`, gesamt 403 Tests / 1.063.265 Checks; ROMs: 9 neue `.gb`-Test-ROMs plus `boot_rom_round37.bin` nur in `build/roms/` (123 → 132 `.gb`), der 83er-Katalog in `tests/roms/gb/` bleibt unverändert. WASM neu gebaut mit Emscripten 3.1.74 (`gb_core.wasm` 267944 Byte, `gb_core.mjs` 34784 Byte). Zuvor Runde 36: Runde 36 schließt die PPU-Fenster-Sonderfälle und die STOP-/HALT-/DMA-Randfälle: **WX-Retrigger pro Zeile (exakter Dot)**, **12-Schritt-Fetcher-Prefill**, **WX=0/WX 1..6/SCX-Penalty**, **OAM/PPU während STOP/HALT**, **OAM-DMA/HDMA im Window-Fetcher** und die **Runde-35-Restpunkte (OPRI nach Boot, CGB-TAC-Enable mit Clock-Wechsel)**. Quellenbasis: Pan Docs „Window“ (Y-Bedingung, Zähler, WX-Bereiche inkl. WX=0), „Rendering“ (Mode-3-Länge 172 + SCX%8 + 6 Dots, WX=0 mit SCX%8>0 5 Dots), „LCDC“ (LCDC.5-Clear-Reset auf CGB), „GBC Enhancements“ (CGB-STOP-Pause: Modus 0/1 alle Video-Speicher gesperrt/schwarz, Modus 2 OAM gesperrt/BG ohne Sprites, Modus 3 unverändert), „OAM DMA Transfer“ (DMA vor PPU, Buskonflikte), SameBoy `Core/memory.c`/`timing.c`/`display.c` (OPRI `GB_IO_OPRI`, `GB_emulate_timer_glitch`, STOP-/HDMA-Läufe, VRAM-DMA-Lesen). Belegt umgesetzt: LCDC.5-Clear in Mode 3 beendet das Fenster für den nächsten Tile-Fetch (Rest-FIFO bleibt), ein erneuter WX-Trigger startet auf DMG in derselben Zeile neu, aktiviert bei exaktem Dot (Pixel `WX-7`, 6-Dot-Penalty je Start), zählt `window_line_` schon bei Aktivierung hoch und liefert die nächste Fensterzeile; auf CGB setzt der Clear `wy_triggered_` zurück (kein Same-Line-Retrigger). WX-Rewrite ohne Clear erzeugt das Modell-Glitchpixel (Farbindex 0 ohne FIFO-Pop) und verschiebt die restliche Zeile um ein Pixel. Der 12-Schritt-Prefill ist als `PPU::kWindowPrefillSteps = 12` benannt und bleibt ein **Modellwert** (Pan Docs nennt nur die Penalty; SameBoy lässt den Fetcher laufen); die Mode-3-Länge bleibt bei den belegten Werten (`WX=0, SCX=5`: 182 = 172+5+6−1; WX 1..6: 172+SCX%8+6). **Modellwerte/offene Punkte:** Der exakte Dot seltener WX-Änderungen mitten in der Zeile (Retrigger/Glitch-Pixel, Sub-Dot-Phase) ist emulatorbasiert und nicht am Silizium vermessen; der 12-Schritt-Prefill ist Implementierungsmaßnahme; OPRI nach Boot bleibt SameBoy-Modellwert (Pan Docs „TO BE VERIFIED“); CGB-TAC-Enable mit Clock-Wechsel bleibt **kein Tick** nach SameBoy `GB_emulate_timer_glitch` (Pan Docs „may or may not tick … varies between individual consoles“). STOP/HALT: PPU/Timer/APU/Serial laufen bei HALT weiter, Mode-Wechsel und STAT-/LYC-IRQs setzen IF ohne CPU, CPU wacht ohne ISR (IME=0) auf; Host-/Debugger-LCDC-Writes ohne CPU sind nur der Host-Pfad. CGB-STOP friert die Video-Speicher-Locks beim Eintritt fest (`stop_locks_`: 0 keiner, 1 Mode 0/1 alles blockiert → schwarzes Bild, 2 Mode 2 nur OAM blockiert → BG/Fenster ohne Sprites, 3 Mode 3 unverändert; Teil-Mode-2-Auswahl wird verworfen), Lock bleibt während STOP fix; LCD aus löscht den Lock, LCD an während STOP nimmt keinen neuen Lock, Wake löscht ihn; DMG-STOP friert die PPU komplett ein (Zeile/Dot unverändert, kein Lock); HBlank-HDMA pausiert auch im Low-Power-STOP. LCD-aus/an während STOP ist **Modellwert** (Hardware kann LCDC während gestoppter CPU nicht schreiben; nur Host/Debugger-Pfad). DMA im Window-Fetcher: CPU-VRAM-Write bleibt in Mode 3 blockiert (Read `$FF`); OAM-DMA aus VRAM ist eigener Bus-Master und umgeht den Mode-3-Lock über `read_vram_bank` (**Modellwert**, Pan Docs „OAM DMA Transfer“/SameBoy; Fenster rendert ungestört, Mode-3-Länge 178, OAM erhält die Bytes); HDMA/GDMA-Writes sind in Mode 3 unblockiert, der PPU-Fetch sieht neue Bytes ab dem nächsten Dot (PPU-Tick vor HDMA; 16-Byte-GDMA mitten in Zeile 4 ändert Fensterpixel von Cyan auf Gelb), ohne Fetcher-Stall oder Penalty. Save-State: `GB27` **v8** (14316 Byte = v7 14315 + 1 Byte `PPU::stop_locks_`) hängt ein Tail-Byte an; PGB1-Body bleibt v5; Loader akzeptiert `GB27` v1–v8, `GB23`/`GB22` und v5 ohne Block; alte v1–v7-Stände setzen `stop_locks_ = 0`. Tests: 16 neue in `test_round36.cpp` (Fenster-Retrigger exakter Dot/Zeile/CGB-Negativfall, Prefill/WX=0/WX 1..6/SCX-Penalty, CGB-STOP-Locks Modus 0/1/2/3/DMG, LCD-aus/an/DMG-Freeze, HALT-Status/Modi/Host-LCDC, OAM-DMA/HDMA im Window-Fetch, v8-/v7-Legacy-Roundtrips, neun ROM-Tests mit Markern und Negativchecks), gesamt 394 Tests / 1.054.316 Checks. ROMs: neun neue R36-Test-ROMs nur in `build/roms/` (114 → 123), der 83er-Katalog in `tests/roms/gb/` bleibt unverändert. WASM neu gebaut mit Emscripten 3.1.74 (`gb_core.wasm` 267485 Byte, `gb_core.mjs` 34784 Byte). Zuvor Runde 35: Runde 35 schließt die zwei offenen Runde-34-Modellwerte mit Quellen und öffnet den PPU-Fensterbereich: **OPRI-Schreibzeitpunkt**, **CGB-TAC-Enable mit Clock-Wechsel** und **PPU-Fenster/WX/WY-Randfälle**. Belegt umgesetzt mit Quellen: SameBoy `Core/memory.c` `GB_IO_OPRI` (die effektive Objektpriorität `opri_priority_` ändert sich nur, solange das Boot-ROM gemappt ist oder CGB-PGB-Modus aktiv ist, `KEY0` FF4C Bit 3; nach dem Boot-Unmap und ohne PGB schreibt FF6C nur den lesbaren OPRI-Registerwert; ein FF50-Unmap aktualisiert die Sperre), Pan Docs „CGB Registers“ (OPRI nach Boot ohne Sofortwirkung, „TO BE VERIFIED“), Pan Docs „Window“ (Y-Bedingung wird bei VBlank und auf CGB beim Löschen von LCDC.5 zurückgesetzt und am Zeilenanfang nur geprüft, wenn der Fenster-Zeilenzähler 0 ist; der Zähler zählt nur tatsächlich sichtbare Fensterzeilen, Kartenzeile = Zähler >> 3; WX 7..166 startet bei x = WX-7; WX 1..6 startet linksversetzt um 7-WX Spalten; WX=0 schaltet vor der SCX-Fine-Scroll-Anpassung und ist um SCX%8 linksversetzt sichtbar; WX>=167 startet nie; DMG-WX=166-Bug zeigt das Vollbildfenster um eine Scanline nach unten verschoben, Zeile WY bleibt BG, ab WY+1 Vollfenster; CGB WX=166 zeigt ein einzelnes Pixel bei x=159; ein Fenster-Enable während Mode 3 startet in derselben Zeile nur, wenn der WX-Trigger noch nicht vorbei ist), Pan Docs „Rendering“ (Mode-3-Länge 172 + SCX%8 + 6 Dots Fenster-Penalty; WX=0 mit SCX%8>0 teilt sich einen Discard-Dot und kostet 5 Dots) und Pan Docs „LCDC“ (LCDC.5-Clear-Reset der Y-Bedingung auf CGB). **Abweichung zur Aufgaben-Klammer:** WX=0 ist auf Hardware/Pan Docs nicht unsichtbar, sondern sichtbar (vor Fine-Scroll um SCX%8 verschoben); als Positiv- und Negativtest (`WX=0` gegen „unsichtbar“) sowie im README dokumentiert. Zur Vermeidung eines FIFO-Unterlauf-Stalls bei linksversetztem Fensterstart lädt der Fensterstart während der festen Penalty zusätzlich 12 Fetcher-Schritte vor (zwei Window-Tiles), die Mode-3-Länge bleibt dabei unverändert. CGB-TAC-Enable mit gleichzeitigem Clock-Wechsel bleibt **Modellwert kein Tick** nach SameBoy `Core/timing.c` `GB_emulate_timer_glitch` (Pan Docs Timer Obscure Behaviour: „may or may not tick … varies between individual consoles“); Code und Tests benennen das ausdrücklich. Save-State: `GB27` **v7** (14315 Byte) hängt zwei Tail-Bytes an: `PPU::opri_priority_` (u8, wirksamer OPRI-Latch) und `GameBoy::key0_` (u8, FF4C); der Loader akzeptiert v1–v7, `GB23`/`GB22` und v5 ohne Block; alte Stände ohne die Felder setzen `opri_priority_ = opri_` (altes Sofort-Verhalten) und `key0_ = 0`. Tests: 15 neue in `test_round35.cpp` (Fenster-Zeilenzähler/WY-Latch/LCD-Reset, WX-Bereiche inkl. Negativfälle, Mode-3-Enable und Midline-Start, Kanten inkl. WX=166 DMG/CGB und WY 140..144, neun ROM-Tests, OPRI/KEY0/TAC, v7- und v6/v5-Legacy-Roundtrips), gesamt 378 Tests / 1.053.638 Checks. ROMs: neun neue R35-Test-ROMs nur in `build/roms/` (105 → 114), der 83er-Katalog in `tests/roms/gb/` bleibt unverändert. WASM neu gebaut mit Emscripten 3.1.74 (`gb_core.wasm` 240569 Byte, `gb_core.mjs` 19781 Byte). Zuvor Runde 34: Runde 34 schließt die zwei verbliebenen Annahmen in PPU und Timer: **Sprite-Priorität/OBJ-Limit** (OPRI, Auswahl/10er-Limit, X=0/Y=0, gesperrtes OAM, BG-vs-OBJ inkl. Master-Priority und Maskierung) und **CGB-TAC-Quirks**. Belegt umgesetzt mit Quellen: Pan Docs „OAM“ (Selektion: sequenzieller OAM-Scan, erste 10 Y-Treffer in OAM-Reihenfolge; X=0/X>=168 unsichtbar, zählen aber; Y=0 auf Zeile 0 nicht ausgewählt; Zeichnungspriorität Non-CGB kleineres X, dann OAM; CGB OAM-Reihenfolge; OBJ-Priorität vor BG-über-OBJ-Maskierung), Pan Docs „GBC Enhancements“ FF6C OPRI (Bit 0: 0 = CGB-, 1 = DMG-Priorität; Non-CGB `$FF`/ignoriert), Pan Docs „Tile Maps“ (BG-Attribut Bit 7 pro Tile, LCDC.0-Master-Priority, OBJ-Attribut Bit 7, BG-Farbindex 0), Pan Docs „Accessing VRAM and OAM“/„OAM DMA Transfer“ (OAM-Sperre in Mode 2/3; DMA priorisiert vor PPU, Mode-2-Auswahl liest `$FF` → keine Sprites) und SameBoy `Core/memory.c` `GB_IO_OPRI` + `Core/display.c` (OPRI-/Overlay-Priorität) bzw. `Core/timing.c` `GB_emulate_timer_glitch`. CGB-Timer: TAC-Disable tickt auf Color-Hardware nie („This does not happen on Color models“, auch im DMG-Kompatibilitätsmodus), auf DMG einmal bei selektiertem Bit 1→0; Clock-Select 1→0 tickt auf beiden; Enable tickt nie beim Write, der erste Tick folgt der nächsten fallenden Flanke des gewählten Bits (Systemzähler-Phase bleibt); TAC-Writes in Overflow-Zyklus A/B stoppen Reload/IF nicht und erzeugen auf CGB keinen Disable-Tick. **Annahmen/Modellwerte:** OPRI-Write wirkt in CGB-Modus sofort (SameBoy; Pan Docs markiert späte Writes nach Boot als „TO BE VERIFIED“); CGB-Enable mit Clock-Wechsel und alter 1→0-Bedingung ist „may or may not tick“ (Pan Docs) → Modellwert kein Tick nach SameBoy-Guard; DMG-Disable-Tick in Overflow-Zyklus A/B bleibt als Konsequenz der DMG-Schaltung modelliert (Reload/IF unberührt). Nebenbefund behoben: Die Screen-X-Dekodierung für Sprites nutzt den vollen Bereich `-8..159` (byte-kompatibel als Modulo 256; die alte int8-Signumerweiterung versteckte alle Sprites mit X>=136 und verfälschte rechtes Rand-Overlap). Golden-Screenshot-Hashes (FNV-1a über 160×144×4 ARGB nach zwei Frames): DMG-Sprite-Szene `0x58894005`, CGB-OPRI=0-Szene `0x6B8A3625`, CGB-OPRI=1-Szene `0xE45AE145`, 10-Limit/X=0/Y=0-Szene `0xABC87545`. Tests: 11 neue in `test_round34.cpp`, gesamt 363 Tests / 1.052.308 Checks. Save-State: PGB1 bleibt v5, `GB27` bleibt **v6** (14313 Byte), Loader unverändert v1–v6 plus `GB23`/`GB22`/v5-ohne-Block, da Runde 34 keine neuen Felder braucht (OPRI liegt im PGB1-Body; Timer-Hardwaremodell wird beim Reset und Laden aus `hardware_cgb_` abgeleitet); WASM neu gebaut (`gb_core.wasm` 239665 Byte, `gb_core.mjs` 19781 Byte). Zuvor Runde 33: Runde 33 schließt die fünf offenen Runde-32-Punkte mit Quellen und erweitert den Kern um genau einen Genauigkeitsbereich: **Timer-Write-Timing (Overflow-Zyklus A/B)**. Overflow setzt TIMA auf `$00`; Reload auf TMA und IF folgen genau eine M-Cycle (4 T-Cycles) später in Zyklus B. Ein TIMA-Write in Zyklus A bricht Reload und IF ab (Wert bleibt), in Zyklus B wird er ignoriert (TIMA bleibt TMA), ein TMA-Write in Zyklus B wird sofort nach TIMA kopiert; DIV-/TAC-Writes in A stoppen Reload/IF nicht; ein TIMA-Write eine M-Cycle vor dem Overflow wird angenommen und mitgezählt (`$7F` → `$80`). Quellen: Pan Docs „Timer Obscure Behaviour“ (Regeln 1–3), Mooneye `tima_reload` / `tima_write_reloading` / `tma_write_reloading` / `rapid_toggle` (bekannte Werte `$FF`/`$00`/`$FE` und `$7F` → `$80`) und SameBoy `Core/timing.c` + `Core/memory.c` (`GB_IO_TIMA` ignoriert Writes in `GB_TIMA_RELOADED`, `GB_IO_TMA` kopiert außerhalb `GB_TIMA_RUNNING`, 4-T-Reload-Zustand). Pan Docs gilt bei der IF-Unterdrückung nach TIMA-Write in A (SameBoy setzt IF trotzdem; die Mooneye-Tests lesen dort kein IF); die CGB-TAC-Disable-Quirk und der konsolenspezifische TAC-Enable-Tick bleiben unmodelliert (Pan Docs: „varies between individual consoles“). **Wahl:** Timer-Write-Timing statt PPU-Sprite-Priorität/-Limit (Scan, 10er-Limit und X-/OAM-Priorität sind bereits modelliert; OPRI bleibt offen) oder DMA-Konflikt mit CPU (bereits detailliert modelliert); die Timer-Regeln waren die größte reale Abweichung. **Runde-32-Punkte (Runde 33, mit Quellen):** **`base[-4]`:** Pan Docs „OAM Corruption Bug“ ist maßgeblich: Read-Korruption der aktuellen Zeile `b | (a & c)` (a = aktuelles Wort 0, b = Vorgängerwort 0, c = Vorgängerwort 2), letzte drei Wörter aus der Vorgängerzeile, Vorgängerzeile unverändert. SameBoy `Core/memory.c` `GB_trigger_oam_bug_read` (Standardzweig) schreibt zusätzlich `base[-4] = base[0] = bitwise_glitch_read(...)` (erstes Wort der Vorgängerzeile) und kopiert sie danach ganz; Pan Docs beschreibt eine Vorgängerzeilen-Änderung nur für den separaten Read-during-inc/dec-Fall. Der `base[-4]`-Write ist als undokumentierte SameBoy-Implementierung verworfen; ob DMG-Silizium ihn wirklich schreibt, wurde in dieser Runde nicht unabhängig vermessen. **Lesen bei Sperre:** Pan Docs „Accessing VRAM and OAM“ nennt blockierte Reads undefiniert, typisch `$FF`; das Modell liefert `$FF` (VRAM in Mode 3, OAM in Mode 2/3 nach der Mode-2-Read-Korruption). SameBoy-Varianten (`secondary` bei `(offset & 0x18) == 0x10`, `tertiary`/`quaternary` bei `(offset & 0x18) == 0x00` inkl. Zeile `0x40`, Kopie Zeile `0x80` → Zeile 0, MGB-Zeile `0x40` → Zeile 0) und die `display_state == 22`-VRAM-Pfade (SameBoy „TODO: verify“, modell-/instanzabhängig) sind verworfen; die Pan-Docs-Formel gilt für alle Zeilen 1–19. **`0xA0`-Sentinel:** SameBoy `Core/display.c` setzt `accessed_oam_row = (oam_search_index & ~1) * 4 + 8`, erreicht `0xA0` beim letzten Sprite-Paar und hat eigene `0xA0`-Zweige in `read_high_memory`/`write_high_memory` („Probably instance specific“). Pan Docs: 20 Zeilen à 1 M-Cycle, letzte M-Cycle = Zeile 19. Modell: `row = dot / 4`, geklemmt auf 0..19; Dots 76–79 nutzen die normale Formel für Zeile 19. Der `0xA0`-Sentinel ist ein SameBoy-interner Endmarker und verworfen; das exakte Grenzverhalten der letzten M-Cycle bleibt Pan-Docs-Modellwert. **HDMA-/OAM-Alias:** bleibt SameBoy-Modellwert (`GB_hdma_run` → `write_oam`, Phase `dma_cycles_modulo == 2` bzw. Doppeltempo, `< 0xA0` direkt in OAM unter Umgehung des PPU-Blockings, `≥ 0xA0` Extra-OAM auf Revision 0–D, ignoriert auf E/AGB/GBP/DMG); keine Pan-Docs- oder unabhängige Hardwarequelle. **32770-Pause:** bleibt SameBoy-Modellwert (`speed_switch_halt_countdown = 0x20008` CPU-T-Cycles = 131080 T = 32770 M-Cycles; Nintendo-Manual ~16/32 ms); Pan Docs STOP-Chart ~`0x20000` T-Cycles vs. KEY1-Text 2050 M-Cycles sind widersprüchlich und verworfen; Gambatte-Hardwaretests passen zu `0x20000 + 4` Base-Clocks; keine Primärmessung der exakten M-Cycle-Zahl. **Link-Kabel 8 T:** bleibt ausdrückliche Schätzung (keine Quelle nennt eine T-Cycle-Latenz; 8 T < 16 T/Bit, nur Taktflanken verzögert, Datenrückweg nicht separat, analoge Effekte nicht modelliert). **Save-State:** Der PGB1-Body bleibt Version 5 (Frontend-Offsets und 7-Byte-Timer-Block unverändert), die `GB27`-Extension steigt auf **v6** = v5-Payload + 1 Byte `Timer::reload_cycle_` (Leerlauf 8352+5855+6+1+1+1+96+1 = 14313 Byte); `GB27` v1–v5, `GB23`/`GB22` und v5 ohne Block laden weiter, v5 und älter setzen `reload_cycle_` auf 0 (ein TIMA-Write wird danach angenommen). Tests: 9 neue in `test_round33.cpp`, gesamt 352 Tests / 1.050.387 → 1.051.989 Checks. Danach Runde 32 (deren ℹ-Punkte in Runde 33 geschlossen wurden): Runde 32 schloss die offenen Modelllücken aus Runde 31: **CGB-Erstzeile:** Zeile 0 ist auf CGB/DMG-Kompatibilität 456 Dots lang; der Test vergleicht die Zeilenlängen 0, 1 und 2 dot-genau (`line_length()` liefert 454 nur für `dmg_silicon()`). **DMG-Extra-OAM-Korruption:** Im Mode-2-Scan (nicht Erstzeilen-Scan, nicht CGB/Compat) lösen blockierte Lese-/Schreibzugriffe auf `$FEA0–$FEFF` die OAM-Row-Korruption aus: Row = `dot / 4` (Row 0 immun), Read `b | (a & c)`, Write `((a ^ c) & (b ^ c)) ^ c`, Bytes 2–7 aus der Vorgänger-Row; Mode 3 und Erstzeilen-Scan bleiben ohne Korruption. **HDMA-/OAM-Alias:** Bei aktiver OAM-DMA (Phase 2 oder Doppeltempo) schreibt HDMA das Quell-Lowbyte nach SameBoy `write_oam`: `< 0xA0` direkt in OAM (ohne PPU-Blocking), `≥ 0xA0` in Extra-OAM (Revisionen 0–D, D faltet `$C0–$FF`; Revision E/AGB/GBP/DMG ignoriert). **Link-Kabel:** 8 T (2 M-Cycles) bleiben als Schätzung gekennzeichnet (keine Quelle nennt eine T-Cycle-Latenz); Grenzen: nur Taktflanken verzögert, Datenrückweg nicht separat, 8 T < 16 T/Bit, analoge Effekte nicht modelliert. **STOP-Reihenfolge:** Interrupt-Check vor STOP; Prepare → `IE & IF`-Check → DIV-Reset/Tempo/Prepare-Löschen; Pending ⇒ kein Pause-Eintritt und 1-Byte-STOP; offener Interrupt beendet die Pause vor dem nächsten M-Cycle-Tick früh. **Runde-32-ℹ-Notizen (in Runde 33 entschieden):** `base[-4]`-Write, SameBoy-Read-Varianten und `0xA0`-Sentinel sind gegen Pan Docs entschieden und mit Positiv-/Negativtests belegt; HDMA/OAM-Alias und Pausenlänge 32770 sind SameBoy-Modellwerte ohne unabhängige Hardwarequelle; Link-Latenz bleibt Schätzung. Runde 31 schließt die offenen Modellwerte aus Runde 30: **LCD-Erstzeile:** Auf DMG hat die erste Zeile nach LCD-on 454 Dots und einen versteckten OAM-Scan (80 Dots intern, STAT liefert Mode 0, kein Mode-2-IRQ, OAM und VRAM bleiben bis Dot 80 offen); Mode 3 beginnt bei Dot 80, Mode 0 bei Dot 252 (Mooneye `lcdon_timing-GS`, SameBoy `ppu.c`, DMG-CPU-B). **Modellgrenze:** CGB und DMG-Kompatibilität bleiben beim 456-Dot-Modell; die Hardwareabweichung dort ist undokumentiert. **Sub-Dot-Bus:** Das Modell bleibt CPU-Zugriff am M-Cycle-Rand vor dem PPU-Schritt; `subdot_bus_round31_test.gb` deckt zusätzlich OAM-Write, Extra-OAM-Read und Schreib-/Lesemuster in Normal- und Doppeltempo ab. **Extra-OAM `$FEA0–$FEFF`:** CGB-Revisionen 0/A/B/C (`addr & ~0x18`, 24 Bytes), D (`addr ≥ 0xC0 → addr | 0xF0`, 48 Bytes) und E/AGB/GBP (Muster `(addr & 0xF0) | (addr >> 4)`, keine Speicherung); Writes sind auf E ignoriert, auf 0–D gespeichert; DMG liest 0 und ignoriert Writes; Mode 2/3 blockiert außer im Erstzeilen-Scan; Revision über `set_cgb_revision(0..2)` wählbar. **Speed-Switch-Pause:** Während der 32770 M-Cycles von `STOP` mit Prepare laufen Timer, DIV, Frame-Sequencer und Serial weiter (nur der Low-Power-Halt friert Timer/DIV/FS ein); PPU/APU bleiben im Basistakt, OAM-DMA pausiert. **Link im Doppeltempo:** Die 8-T-Cycle-Verzögerung gilt auch bei CGB-Schnelltakt im Doppeltempo (2 M-Cycles = halbes Bit); Übertragung, Taktwechsel mitten im Byte, Skew und Partner-Disconnect sind getestet. **Save-State (Runde 32):** `GB27` v5 = v4-Payload + 97 Byte (Revision u8 + 96-Byte-Extra-OAM-RAM, Leerlauf 8352+5855+6+1+1+1+96 = 14312 Byte); v1–v4, `GB23`/`GB22` und v5 ohne Block laden und setzen Revision E/Extra-OAM 0. Runde 33 erweitert auf `GB27` v6 (14313 Byte, +1 Byte `Timer::reload_cycle_`), PGB1 bleibt v5. Neue Test-ROMs nur in `systems/gb/build/roms` (Generator 105 ROMs, 83er-Frontend-Katalog unverändert): `lcd_first_line_round31_test.gb`, `subdot_bus_round31_test.gb`, `extra_oam_cgb_round31_test.gb`, `extra_oam_dmg_round31_test.gb`, `speed_switch_pause_round31_test.gb`. Runde 30 schloss die offenen Modellwerte aus Runde 29 und legte jede Frage als belegt oder ausdrücklich als Modell fest: **Sub-Dot-Busarbitration:** CPU-Buszugriffe laufen in 4-Dot-M-Cycles (Iceboy T1–T4; GBCTR §6.1 erlaubt höchstens einen CPU-Zugriff pro M-Cycle), die PPU liest 2 Dots pro Zugriff und hat Vorrang; weder Pan Docs noch SameBoy noch SameSuite dokumentieren eine Dot-genaue Kollision zwischen einem CPU-Zugriff und einem gleichzeitigen PPU-Fetch innerhalb eines Dots. **Modell:** Der CPU-Zugriff liegt am M-Cycle-Rand vor dem 4-Dot-PPU-Schritt, das Blocking ist modusbasiert (Mode 2: VRAM frei/OAM blockiert; Mode 3: beides blockiert; Mode 0: beides frei), es gibt keine Sub-Dot-Überlappung. Neues CGB-Test-ROM `subdot_bus_round30_test.gb` sweept VRAM-Read, OAM-Read und VRAM-Write über M-Cycle-Offsets im 4-Dot-Raster (Normal, 52 Fälle) und 2-Dot-Raster (Doppeltempo, 164 Fälle), prüft die 648 Ergebnisbytes gegen die Erwartungstabelle (Grenzen Dot 80/252) und setzt Marker 0xC010=0x5A (`SDOT30OK`). **OAM-DMA/Extra-OAM:** Die DMA kopiert exakt 160 Bytes 0x00–0x9F (GBCTR/Pan Docs/Mooneye), kein Zugriff ≥0xA0; die SameBoy-Werte 0xA0/0xA1 in `dma_current_dest` sind End-Sentinels, kein 161. Byte (Erst-/Letzt-M-Cycle dort als TODO offen). `$FEA0–$FEFF` ist eine eigene Fläche: CGB-E/AGB/GBP lesen `(addr & 0xF0) | (addr >> 4)`, DMG liest 0, Schreiben werden ignoriert, in Mode 2/3 liefert die Fläche `$FF`; ein HDMA/OAM-Alias mit Quell-Lowbyte ≥0xA0 (SameBoy, undokumentiert) wird verworfen. OAM-DMA pausiert in HALT/STOP und braucht 1 Setup- plus 160 Transfer-M-Cycles. **Modell (Runde 30):** CGB-Revisionen 0–D (faltender Speicher) und DMG-OAM-Korruption bei blockierten Extra-OAM-Zugriffen waren damals nicht modelliert; Runde 31 ergänzt die Revisionen 0/A/B/C, D und E/AGB/GBP samt Extra-OAM-Speicher, die DMG-OAM-Korruption bei blockierten Extra-OAM-Zugriffen bleibt offen. Neues CGB-ROM `oam_dma_extra_round30_test.gb` prüft Muster, Writes, Mode-2/3-Sperre, DMA-Sperre, 160 Bytes, HALT-Pause und Marker 0xC010=0x5A (`DMA30OK`). **STOP:** DIV wird bei STOP-Eintritt zurückgesetzt (Pan Docs/SameBoy `enter_stop_mode`); Timer, DIV und Frame-Sequencer sind während des Low-Power-STOP in beiden Modi eingefroren; Runde 31 präzisiert die Speed-Switch-Pause: während der 32770 M-Cycles laufen Timer, DIV, Frame-Sequencer und Serial weiter (nur `stop_halt` friert Timer/DIV/FS ein), PPU/APU bleiben im Basistakt, OAM-DMA pausiert. SameBoy lässt den Timer auch beim Speed-Switch laufen; Pan Docs/TCAGBD-Messung stützen die Pause. DMG friert PPU und APU ein, CGB lässt PPU und APU-Oszillatoren weiterlaufen, der Frame-Sequencer bleibt pausiert. Nach dem Wake laufen alle Phasen vom Haltezustand weiter: Timer-Zähler ab 0, PPU/APU-Position gehalten (DMG) bzw. weitergelaufen (CGB), nächster Frame-Sequencer-Tick exakt 2048 M-Cycles nach Wake (Doppeltempo 4096), Speed-Switch-Pause 32770 M-Cycles im neuen Takt. **Modell:** Der DMG-PPU/APU-Freeze ist eine Modellannahme (Nintendo-Programming-Manual nur „all operation is halted except SIO external clock“; SameBoy friert DMG-PPU/APU ein, CGB nicht; kein Oszillator-/Strommodell). Neue ROMs `stop_round30_test.gb` (DMG: LCD bleibt bei LY=5, DIV<3, TIMA ohne Durchlauf, APU-Länge aktiv, Marker `STP30OK`) und `stop_round30_cgb_test.gb` (CGB: LY läuft während STOP weiter, sonst gleiche Prüfungen, `STP30OK`). **LCD-off-Randeffekte:** LCD-aus in Mode 2/3 setzt sofort LY=0, DOT=0, STAT-Mode-Bits 00, Blocking frei und den Dot-/Zeilen-Zähler zurück; das LYC=LY-Flag bleibt erhalten, STAT-Writes speichern Bits 3–6 ohne IRQ (der DMG-`$78`-Quirk ist auf LCD-an gegated), LYC-Writes werden gespeichert aber erst mit LCD-an verglichen; sofortiges Wiedereinschalten (auch direkt nach LCD-aus in Mode 3) startet eine saubere Zeile 0 mit Mode 2 und leerem ersten Frame. **Modell/Abweichung:** In Runde 30 begann die erste Zeile nach LCD-on mit vollem 80-Dot-Mode-2; Runde 31 ersetzt das auf DMG durch die belegte Erstzeile (454 Dots, versteckter 80-Dot-Scan mit STAT Mode 0, keinem Mode-2-IRQ und offenem OAM/VRAM, Mode 3 ab Dot 80, Mode 0 ab Dot 252; Mooneye `lcdon_timing-GS`, SameBoy, DMG-CPU-B). CGB und DMG-Kompatibilität bleiben beim 456-Dot-Modell mit verstecktem Scan; die CGB-Hardware weicht ab/ist undokumentiert. Neues DMG-ROM `lcd_off_edge_round30_test.gb` (`LCO30OK`). **Save-State:** `GB27` v4 = v3-Payload + 1 Byte `stop_wake_irq_mask_` (Leerlauf 8352+5855+6+1+1 = 14215 Byte); Runde 31 erweitert auf `GB27` v5 (14312 Byte, Revision + Extra-OAM-RAM). Der Loader akzeptiert `GB27` v1–v5, `GB23`/`GB22`/v5; Legacy setzt Maske 0, Revision E und Extra-OAM 0; 300-Frame-Roundtrip mitten in STOP (Doppeltempo, Serial-IF-Maske 0x08) byteidentisch. Fünf neue Test-ROMs der Runde 30 nur in `build/roms`, damals 100-ROM-Generator, 83er-Frontend-Katalog unverändert. Runde 29 schloss die offenen Schätzungen aus Runde 28: **Puls-Trigger/DIV-APU-Phase:** Der +10/+6-Offset hängt nicht von DIV-Bits 5–7 oder der Frame-Sequencer-Position ab. Pan Docs nennt nur, dass die unteren zwei Timer-Bits unverändert bleiben und die Duty-Position nicht zurückgesetzt wird; SameBoy `apu.c` (`delay = 6 ± lf_div`, 2-MHz-Ticks) und Mesen `GbSquareChannel.cpp` (`IsOddApuCycle`) machen die freilaufende 1-MHz-APU-Phase verantwortlich, SameSuite `channel_1_delay`/`channel_1_restart` bestätigen netto +10/+8 aus inaktiv und +6/+4 bei Retrigger; Mealybug/GBDev „The Cycle-Accurate Game Boy Docs“ nennt für DIV nur Sweep/Fade/Timeout (APU-Update bei DIV-Bit-5-Fall) und sagt ausdrücklich, dass die Wellenform-Erzeugung von einem anderen Timer getrieben wird (kein DIV-APU-Einfluss auf den Trigger-Start dokumentiert). Modelliert als 2-Bit-Zähler `APU::clock_phase_` (jeder Basistakt +1, Phase = Bit 1, Power-On setzt 0); im Normaltempo landen alle CPU-Writes auf Phase 0 (+10/+6), im CGB-Doppeltempo alterniert die Phase pro M-Cycle (+10/+8 bzw. +6/+4). Welches Phase-Bit ein Single-Speed-Write trifft, ist nicht dokumentiert und bleibt Projektkonvention. Neues CGB-Test-ROM `apu_trigger_phase_test.gb` triggert bei DIV-Bits 5–7 = 0..7 (Bit 4 low) und gibt `D0..D7=000,008` aus, im Doppeltempo `P0=000,008`, `P1=008,008`, Marker `APU29OK`. **Mode 3:** `ppu_mode3_scroll_test.gb` auf 36 Fälle A–Z,a–j erweitert (WX0 mit SCX2–7, WX7 mit SCX1/3/5/7, WX10 mit SCX0/1/2/7, WX7+WY0, SCY15/127/200/255) und im Test festgeschrieben; direkter Kreuztest mit 1344 Fällen (SCX 0–7 × SCY 0/1/7/255 × WX 0/1/7/8/15/40/166 × WY 0–2 × LCDC) gegen `172 + (SCX&7) + Window` (+6, −1 bei WX=0 mit SCX%8≠0), WX≥167 ohne Window. **HDMA/OAM:** SameBoy-Phasenmodell (Phase 2 mod 4 im Normaltempo, jedes HDMA-Byte im Doppeltempo) bleibt; kein Sub-Dot-Anteil ist belegt, daher nichts implementiert (offen dokumentiert; Test deckt beide Tempi). **STOP-Freeze:** Nintendo-Programming-Manual sagt „all operation is halted except SIO external clock“, SameBoy friert DMG-PPU/APU ein, CGB nicht; exaktes PPU/APU-Resume-Verhalten ist nicht vermessen → ausdrücklich Modellannahme. **LCD-off:** neues DMG-Test-ROM `lcd_off_round29_test.gb` deckt LY/STAT (LY=0, STAT-Mode-Bits 00, LY-Write ignoriert), STAT-Interrupt-Stille, VRAM/OAM-Schreib-/Lesbarkeit, gefrorenes LY=LYC-Latch mit LYC-Write erst bei LCD an, sofortigen VRAM/OAM-Zugriff nach LCD-aus in Mode 3 und Erhalt nach Re-Enable; Marker `LCO29OK`. Offen bleiben weitere Glitch-Muster (CPU-Zugriffe exakt an der LCD-off-Flanke, OAM/VRAM beim Einschalten innerhalb der ersten Zeile, Sub-Dot-Latch). **Save-State:** bleibt v5, `GB27` v3 = v2-Payload + 1 Byte `APU::clock_phase_` (Leerlauf 8352+5855+6+1 = 14214 Byte); Loader akzeptiert `GB27` v1–v3, `GB23`/`GB22`/v5, ältere Versionen setzen Phase 0; 300-Frame-Roundtrip im CGB-Doppeltempo mit Phase 2 byteidentisch. Neue ROMs nur in `build/roms` (83er-Frontend-Katalog unverändert). Runde 28 schärfte die Hardware-Genauigkeit ohne neue Feature-Fläche: **PPU/STAT** (automatische Mode-0/1/2-Kanten melden IF 4 Dots später, während die STAT-Linie/Blocking sofort wechselt; LY/LYC-Latch friert bei LCD-off ein, LYC-Writes wirken erst mit LCD an; DMG-STAT-Write-Bug mit einem M-Cycle `$78` nur auf DMG, nicht auf CGB/Compat; Mode 3: SCX-Bits 0–2 verlängern um 0–7 Dots, SCY hat keinen Einfluss, Window +6 Dots außer WX=0 mit SCX%8≠0 → −1 Dot; Test-ROM `ppu_mode3_scroll_test.gb` mit 17 Fällen A–Q: 036, 037×4, 038×3, 036×3, 038×3, 039, 036, 038, Marker `PPU28OK`). **DMA** (OAM-DMA 640 Dots Transfer plus 1 Start-M-Cycle, pausiert in HALT/STOP; Quellen <`$E000` roh, auf DMG `$E000–$FFFF` als WRAM-Echo `src−$2000`, auf CGB `$FF` nach Mooneye `sources-GS`; VRAM/OAM-Zugriffssperre in Mode 3; HDMA/OAM-Seitenschreibkonflikt nach SameBoy `GB_hdma_run` bei Phase 2 mod 4 bzw. im Doppeltempo). **APU** (Puls-Trigger +10 Basistakte aus inaktiv / +6 bei Retrigger mit erhaltenen Timer-Bits 0–1 und Duty-Position; erster Duty-Schritt aus inaktiv im analogen Mixer unterdrückt, `PCM12/34` nicht; Sweep-Overflow/Negate-Reset; 7-Bit-LFSR; DMG-Wave-RAM-Fenster/CGB-Umleitung auf das laufende Byte; vorhandener Power-On-Frame-Sequencer-Skip samt Extra-Length-Clock getestet). **CPU** (HALT-Bug, EI;EI/EI;DI, Interrupt-Priorität und Mooneye `interrupts/ie_push`: IE/IF werden nach dem High-Byte-Push neu geprüft, Low-Push ist zu spät). **STOP** (Timer in beiden Modi eingefroren; DMG friert zusätzlich PPU/APU im Low-Power-Halt ein, CGB lässt LCD/APU weiterlaufen). **Save-State** weiter v5 mit Block `GB27` v2 = GB27-v1-Payload + 6-Byte-Runde-28-Tail (PPU `lyc_match_`/`stat_irq_delay_`/`stat_irq_delay_active_`, APU `ch1/ch2.start_suppress`, `hdma_oam_phase_`); `GB27` v1, `GB23`/`GB22` und v5 ohne Block laden weiter und setzen die neuen Felder zurück; 300-Frame-Roundtrip exakt auf DMG und CGB. Runde 27 machte die nach Runde 26 verbliebenen Schätzungen echt: **Game Boy Printer** am Link-Port als serielles Gerät (Pakete `0x88 0x33`, Kommandos 0x01 Initialize, 0x04 Data/Data-End bei Länge 0, 0x02 Print mit 4 Byte bzw. Data-Alias, 0x0F Status, 0x08 Break; Checksumme, zwei Dummy-Nullbytes mit Antwort 0x81 und Status; Statusbits 0 Checksumme, 1 Druckt, 2 Bild voll, 3 Unverarbeitet, 4 Paketfehler, 5 Papierstau, 6 Sonstiger Fehler, 7 Batterie schwach; exakter 30-Hz-Basistakt-Akkumulator mit 4.194.304/30 Basistakten pro 16-Dot-Band, neun Bänder = 5760 Byte 2-bpp in 20×18-Tile-Layout, Bilddaten-Event mit Callback und C-API/WASM-Exporten wie beim Rumble; das Timing ist ein Host-Ausgabemodell, keine Mechanik-Simulation). **CGB-IR:** zwei CGB-Kerne im Lockstep über `connect_infrared`, Flanken-Warteschlange mit 32 Plätzen und Verzögerung, 16-Bit-Burst als Software-Protokoll (Pulsbreiten 1U/2U, Slot 4U, Sync 4U an + 2U aus, Abtastung 1,5U nach der Flanke), vollständiger 16-Bit-Empfang und Abbruch mitten im Burst als Timeout; das ist ausdrücklich kein CGB-Hardwaremodus. **Cartridges:** MBC6 mit echtem Flash-Kommandoablauf (AA/55/80 + AA/55/30 Sektor-Erase, AA/55/10 Chip-Erase, 80/AA/55 Hidden-Kommandos), zwei Fenstern und Busy-Zeiten (Page/Sektor/Hidden 6291 M-Cycles ≈ 6 ms, Chip-Erase 52429 ≈ 50 ms; Schreiben während Busy setzt Timeout-Bit 4, 0xF0 wird ignoriert, Änderung erst nach Busy); MBC7-93LC56 mit WRITE/ERASE 4194, ERAL 8389, WRAL 16777 M-Cycles, DO low während Busy, CS-Poll und verzögerter Übernahme; MMM01 mit schreibgeschützter ROM-Bank-Low-Maske; HuC3 mit IR-Warmup 32000 und Fade 25048 M-Cycles im selben Tick/Kern wie die RTC. **Save-State:** weiter v5 mit neuem versioniertem Block `GB27` v1 = alter GB23-Payload (8352 Byte) + Runde-27-Tail (Cart 27 + Printer 5826 + Serial-Pending 2 = 5855 Byte; bei laufendem Druckjob zusätzlich die 5760-Byte-Jobkopie); `GB23`, `GB22` und v5 ohne Block laden weiter und setzen die Runde-27-Felder zurück. Acht neue Test-ROMs nur in `systems/gb/build/roms` (der 83er-Frontend-Katalog bleibt unverändert), `test_round27.cpp`; die vier geänderten Bestands-ROMs `mbc6_test.gb`, `mbc7_test.gb`, `mbc7_edge_test.gb`, `huc3_test.gb` wurden bytegleich in `tests/roms/gb/` regeneriert. Bewusste Schätzungen: Printer-30-Hz-Ausgabe/Mechanik und Fehlerursachen sind Host-Modell; IR-Burst ist ein definiertes Software-Protokoll mit U ≈ 384 Basistakten, keine elektrische/optische Vermessung; MBC6-Busy-Zeiten sind Datenblatt-Näherungen (Page/Sektor 6 ms, Chip 50 ms), MBC7-Busy-Zeiten sind 93LC56-Datenblattwerte, HuC3-Warmup/Fade folgen der SameBoy-Konvention; keine echten analogen Pegel/Träger. Runde 26 schloss die Audio-/Erkennungsgrenzen aus Runde 25: analoge Ausgabekette mit DAC-Gleichspannungsoffset und Spanne (DMG 0,7–3,7 V, CGB 1,92–2,74 V), Pan-Docs-HPF und echtem 1-Pol-RC-Tiefpass pro Modell (6 dB/Okt, DMG 33 kHz / CGB 24 kHz, Quellen und Unsicherheit unten), exakte 1024-Basistakt-DAC-Off-Rampe, Mesen-Zombie-Envelope-Writes inkl. `value & 0xF8 == 0`, Power-On-Frame-Sequencer-Skip für beide Modelle (Mesen/SameBoy, inkl. Extra-Length-Clock während des Skips), VIN-Default 0 (schwebender Pin = Mittenpegel/Stille), Test-ROM `apu_round26_test.gb` mit 300-Frame-Audio-Hash (`0x824078A9`), neue MBC30-Regel nur aus MBC3+RAM-Typ 0x10/0x12/0x13, vollständigem Bild und ROM>2 MiB oder RAM-Code 0x05 (keine 128-KiB-Kappung mehr) sowie `test_round26.cpp`; Test-ROM-Katalog bleibt bei 83 GB-ROMs (Frontend unverändert, das neue ROM wird nur nach `systems/gb/build/roms` gebaut). Runde 25 schärfte die APU (CH3-Trigger-Delay +6 Basistakte, Retrigger-Quellbyte `((pos+1)>>1)&15`, Wave-RAM-Zugriff beim dritten Sample über `pos>>1`, DC-Offset/HPF und Box-Filter-Grenzen) und die Doppeltempo-Umschaltung (32770 M-Cycles Pause im neuen Takt, sofortiger KEY1-Speed-Flip bei STOP, 65540/131080 Basis-Dots); dazu kamen `apu_round25_test.gb`, `double_speed_round25_test.gb`, `test_round25.cpp` und die ROM-Zählungen (83 GB-ROMs). Runde 24 schärft Kamera, SGB-Objekte, GBC-IR-Konstante und MBC30-Erkennung: Die Game Boy Camera nutzt ein belegtes Sensor-/Optikmodell (`set_camera_scene_callback`, 128×112 Lux, M64282FP-Kurven, Belichtung, Gain-Tabelle +6 dB bei G4, Edge-Kernel, Dark Level/Strom, 2 mV-rms-Rauschen als Annahme, Komparator/Invert) und einen Dither-Matrix-Helfer (`camera_build_dither_matrix`: flach, Bayer 4×4, 2×2-Blöcke); der Scene-Callback hat Vorrang vor Raw- und Legacy-Callback. SGB-Objekte laufen über einen Scanline-Renderer nach bsnes: bis 32 sichtbare Sprites, 34 8-Pixel-Sliver, umgekehrte OAM-Fetch-Reihenfolge (niedrige Indizes fallen zuerst weg, niedrigster Index gewinnt), X=256 verbraucht einen Sliver und bleibt unsichtbar, X=257..(512-Breite) wird abgelehnt, Priorität 3 sichtbar über dem GB-Bild, Prioritäten 0–2 belegen Slots bleiben transparent. Die GBC-IR-Einschwingzeit 512 Basisclocks ist als 256 Doppeltempo-CPU-Cycles (Pan Docs „a few hundred cycles“) belegt; MBC30 wird nur bei MBC3+RAM-Typen 0x10/0x12/0x13, vollständigem Bild und entweder ROM>2 MiB oder RAM-Code 0x05 bei ROM≥1 MiB erkannt. Dazu kommen drei neue Test-ROMs, `test_round24.cpp` und die ROM-Zählungen (81); Save-State bleibt `GB23` (8352 Byte). Runde 23 präzisierte die vier grob nachgebildeten Runde-22-Teile: Camera-Rohbild über die Threshold-Matrix (`set_camera_raw_callback`, 128×112 8-Bit, Zellzuordnung `cell = 4*(y&3)+(x&3)`, Komparator `sample<r0 → Farbe 3, <r1 → 2, <r2 → 1, sonst 0`, Invert Bit 3 von A004; Legacy-0..3-Callback wird auf `level*85` abgebildet und bleibt ohne Matrix direkt 2-bpp), Tilt in mg (`set_tilt_acceleration_mg`, `kTiltCountsPerG = 0x70`, Delta = round(mg*112/1000), +X/+Y erhöhen den Rohwert, Slew/Clamp und Latch 0x55/0xAA bleiben), HuC3-IR Mode-E-Read (`0x80 | (cmd&7)<<4 | result&0x0C | light`, gemeinsame Bits mit Mode C über Maske `0x7C`, Bit 1 immer 0, eigenes LED unsichtbar) und SGB-Objekte (OBJ_TRN-Control nur Bits 0–1, Paletten-IDs nur bei Control-Bit 1, `obj_palette_color(slot,color)` aus vier Systempaletten mit Wrap `(id+color/4)&0x1FF`, OAM pro Frame aus VRAM `$8F90–$8FEF` plus MSB `$8FF0–$8FF5` gelatcht, 8×8/16×16 inkl. Flips und Paletten 4–7, `obj_pixel`/`compose_frame_with_objects`, OBJ-CHR bleibt getrennt). Der Save-State-Block heißt jetzt `GB23` (GB22-Payload + `ir_delay_` + SGB-OAM = 8352 Byte; `GB22`, v5 ohne Block und v1–v4 laden weiter). Dazu kommen vier neue Test-ROMs, `test_round23.cpp` und die ROM-Zählungen (78). Runde 22 schloss die Sensorik- und Sonderhardware-Lücken: MBC30 mit 8-Bit-ROM-Bank (256 Bänke) und 8 RAM-Bänken (64 KiB), Game-Boy-Camera mit 88-Bit-Sensor-Schieberegister (8×11 Bit, ein Bit pro zwei M-Cycles), Sensorregistern A001–A005/P/M/X/A004 und Threshold-Matrix A006–A035, Tilt-Modell für MBC7 (Neigung in Q16 mit Rate, Kalibrierung, Neutral/Target, Ereigniszähler und Callback wie beim Rumble), HuC3-IR-Kopplung zweier Kerne plus Status-Handshake, TAMA5-Timer-Stopp/Start (0x40/0x41) und Alarm-Flags (0x50/0x51), bitgenaues GBC-IR-Timing (Flankenverzögerung 0–65535 Basisclocks, Enable-Settle 512 Dots bei vorhandenem Träger, Fade nach 12583 Dots) sowie SGB-Ausbau (OBJ-CHR_TRN getrennt über Bit 1, ICON_EN-Getter, ATTR_BLK inside+outside ohne Middle). Dazu kommen sieben neue Test-ROMs, `test_round22.cpp`, der versionierte Save-State-Block `GB22` am Ende des v5-Bodys (alte v5- und v1–v4-Stände laden weiter) und die angepassten ROM-Zählungen (74). Runde 21 schärft die APU (Rechteck-Sweep mit
Überlauf schaltet den Kanal ab, Hüllkurve im 64-Hz-Takt, Wave-RAM-Zugriff mit
DMG-Fetch-Fenster und CGB-Umleitung, Schreiben nur bei ausgeschaltetem Kanal,
NR52-Aus setzt die Register zurück, Save-State mitten im Ton), Kassetten
(MBC1M-Bank-0-Regel über die effektiven Low-Bits, MBC2-RAM mit oberem Nibble
`0xF0` und ROM-Banking, MBC5 mit getrenntem Rumble-Bit, HuC1-IR-Register und
Erkennung; je ein Test-ROM mit echtem Bankwechsel), Bild (Fenster-Zeilenzähler,
STAT-Unterbrechung für Modus 0/1/2 und LYC mit Sperrlogik, OAM-DMA während der
Anzeige, Verhalten bei ausgeschaltetem LCD) und CGB (BCPS/BCPD-Auto-Inkrement
nur nach Writes inkl. blockierter Writes, VRAM-Bank-1-Attribute, HDMA mit
Taktwechsel auf doppeltes Tempo) und bringt sieben neue Test-ROMs,
`test_round21.cpp` sowie die erhöhten ROM-Zählungen in den JS-Prüfläufen mit.
Runde 20 prüft das Link-Kabel über die
Ring-Verbindung (zwei DMG-Kerne tauschen 60 Frames lang vollduplex
mindestens 500 Bytes bitgenau, dazu Kabelversatz 0/8 T, Taktpolarität mit
vertauschten Rollen und Abschalten eines Partners mitten im Transfer),
ergänzt dafür `Serial::line_out_bit()` für den Frame-step-Ringpfad (das
Peer-Ausgangsbit wird auch in bereits zugestellte Flanken geschaut), weckt
den STOP-Low-Power-Halt über eine transiente Maske nun auch bei echten
Timer-/Serial-IRQ-Anforderungen (handgeschriebene IF-Bits wecken weiter
nicht), testet CPU-Randfälle (HALT/STOP-Aufwachen per Timer und Serial,
Taktwechsel an den Randpunkten inkl. 32770-M-Cycle-Umschaltpause im neuen Takt normal/doppelt
und STOP im Doppeltempo), fügt den Save-State-Prüflauf `tools/statecheck.mjs`
analog zum NES hinzu (60 Frames, Save, frischer Kern, Byte-Vergleich,
+1 Frame, Bericht/JSON/Exitcode), erweitert `tools/bench.mjs` um die
95-Prozent-Frame-Zeit und die langsamsten Einzelframes, macht
`tools/compat.mjs` ohne Ordnerargument standardmäßig über `tests/roms/gb`
lauffähig und bringt das neue ROM-Paar
`link_stream_master.gb`/`link_stream_slave.gb`, `test_round20.cpp` sowie
`tests/gb/statecheck.test.js` mit. Runde 19 präzisiert HDMA/GDMA (Blockzeit
exakt 8 normale M-Cycles bzw. 16 CPU-M-Cycles im Doppeltempo = 32 Basis-Dots,
HBlank-Transfer in den freien Zyklen mit CPU-Freiheit danach, GDMA mit
CPU-Stopp, Abbruch und Neustart mitten im Block per HDMA5 inkl. Doppeltempo;
je Fall ein Test), prüft CGB-Farben und Attribute (VRAM-Bank-1-Attribute,
BG-/OBJ-Paletten, BG/OBJ-Prioritätsmatrix inkl. LCDC.0, BG-Index 0 und
OAM-Reihenfolge) mit vier festen Test-ROM-Bildern (`cgb_attr_test.gb`,
`cgb_palette_test.gb`, `cgb_priority_test.gb`,
`cgb_priority_lcdc0_test.gb`), macht den MBC5-Rumble-Ausgang über einen
monotonen Ereigniszähler (`gb_rumble_events`, WASM-Export) auch ohne Callback
abfragbar und zählt Abschalten beim ROM-Wechsel sowie echte Ausgangswechsel
beim Save-State-Laden, erweitert den v5-Save-State append-only um diesen
4-Byte-Zähler (alte v5-/v1–v4-Blobs bleiben ladbar, ROM-Prüfsummen-Trailer
bleibt) und erweitert `tools/bench.mjs` um den rekursiven
Kompatibilitätsordner (`--compat`, `listRomEntries`) sowie
`slowest`/`fastest`-Auswertung in Tabelle und JSON. Runde 18 brachte exaktes DIV-APU-Frame-
Sequencer-Timing (DIV-/STOP-Reset mit fallendem DIV-APU-Bit taktet den
Sequencer sofort; natürliche Flanken werden an der exakten Basis-Takt-
Position innerhalb des M-Cycles angewandt, auch im CGB-Doppeltempo),
Sweep-Feinschliff (ein NR10-Write mit Pace 0 deaktiviert Iterationen sofort,
erneutes Setzen eines Nichtzero-Pace lädt den Sweep-Timer neu, Overflow
setzt `sweep_enabled` zurück), Hüllkurven-/Length-Randfälle (Retrigger-Timer
am Envelope-Schritt, Länge ohne Enable), digital 0 inaktiver Kanäle an
DAC/PCM/Fade, Wave-RAM-Sperre während Wiedergabe, einen Save-State-Trailer
`ROM1` mit FNV-1a-ROM-Prüfsumme und klarer Ablehnung fremder States (alte
v1–v4-/v5-Blobs ohne Trailer bleiben ladbar), den rekursiven
Kompatibilitätslauf mit gemischten Endungen und Ordner-Zusammenfassung, den
Headless-Durchsatzlauf `tools/bench.mjs` sowie die neue Test-ROM
`apu_round18_test.gb` mit `test_round18.cpp`. Runde 17 brachte bankgenaue
MBC6-Flash-Freigabesequenzen und Status auch in den Programmiermodi,
korrigierte MMM01-RAM-Masken-/Mode-0-/Mode-Lock-Semantik, die Randfall-ROMs
`mbc7_edge_test.gb` und `mmm01_lock_test.gb`, eine Standard-Kabelverzögerung
von 8 T-Cycles zwischen gekoppelten GameBoy-Kernen (explizit überschreibbar),
den Game-Boy-Kompatibilitätslauf `tools/compat.mjs` (300 Frames pro ROM,
Tabelle, JSON, Exitcodes) sowie eine ehrliche Einordnung, welche Mapperteile
nur aus Pan Docs/Community-Wissen abgeleitet und nicht an Hardware geprüft
sind. Runde 16 brachte
PPU-Randfälle (FIFO-nahes Umschalten Sprites→Fenster mid-scanline, WY-Latch,
WX-Änderungen/Retrigger, Fenster-Innenzähler pro sichtbarer Zeile, LCD-
Off/On ohne Altlasten, VRAM/OAM-Zugriff bei LCD-Off), den vollständigen SGB-
Befehlssatz `$00`–`$19` inkl. Paletten-/Attributdateien, Border-Übertragung,
vier SGB-Sound-Einheiten als zusätzliche Audiomischquelle und Multiplayer-
Befehlen, MBC1-Multicart mit zwei 512-KiB-Bänken und Bank-0-Abbildung in
allen vier Modes, RAM-Header-Größen 2/8/16/32/128 KiB inkl. falsch
deklarierter Größen sowie die neuen ROMs `sgb_round16_test.gb`,
`ppu_round16_test.gb`, `mbc1_2x512_test.gb` und `ram16_test.gb`. Runde 15 brachte das
hardwaregetreue OAM-DMA-Busmodell (DMG: VRAM-Quelle sperrt nur VRAM/OAM,
sonst sind außer HRAM und `$FF46` alle Bereiche gesperrt; CGB: getrennte
Busse für Cartridge, VRAM und WRAM; OAM-Ziel immer gesperrt; PPU liest
während DMA `$FF` und überspringt/verfälscht Sprites; CPU-Write mit exakt
1 Setup- plus 160 Transfer-M-Cycles; Abbruch/Neustart per `$FF46`; parallele
HDMA-/OAM-DMA-Transfers), CPU-Randfälle (HALT-Bug mit offenem IE, STOP als
Low-Power-Halt inkl. DIV-Reset und Joypad-Wake, Interrupt-Latenz exakt
5 M-Cycles, EI-Verzögerung inkl. EI;HALT und doppelte IRQs pro Flanke),
Joypad-Randfälle (alle vier Richtungen und Tasten gleichzeitig, P1-Schreib-
logik Bits 4/5, abgezogenes Kabel), MBC3-RTC (Latch auf Bit-0-Flanke,
Halt-Bit, Tag-511-Überlauf, Save-State mit laufender Uhr und Nachlauf ab
Laden), MBC5-Rumble mit eigenem Motorzustand im Save-State plus
Legacy-v5-Fallback sowie die neuen ROMs `dma_corners_test.gb`,
`cgb_dma_corners_test.gb` und `joypad_corners_test.gb`.
Runde 14 brachte die Rückwärtskompatibilität von Save-State v5 zu Runde 12
(fehlende DAC-Fade-Felder werden mit inaktivem Fade-Zustand belegt, Test mit
eingefrorenem Runde-12-Blob `tests/fixtures/round12_v5_state.bin`),
Timer-Härtung (DIV-Reset-Fallflanke für jede Taktquelle, TAC-Umschalt- und
Enable/Disable-Flanken, Überlauf/Reload über eine TAC-Flanke und exakte
4-Takt-Verzögerung), PPU-/Timing-Randfälle (LYC-Matches auf den
VBlank-Zeilen 145–153, LYC=153, LYC=0 auf Zeile 153 Dot 4, LYC=0 im ersten
Frame nach LCD-on sowie OAM-/STAT-Flanken im CGB-Doppeltempo), HDMA-Neustart
mit Bit 7 = 1 und neuer Blockzahl aus Mode 0/Mode 2, korrigiertes HuC1-
Banking (festes Low-Fenster, 6-Bit-BANK1, immer aktives 4-Bank-RAM, IR über
Low-Nibble 0x0E) und MBC7-Gate-Reset (Gate 1 schließt Gate 2), dazu neue
ROMs `timer_corners_test.gb` und `lyc_vblank_test.gb`.
Für das Frontend (Runde 14) sind Ring, Kabelverzögerung und PCM jetzt echte
C-API-/WASM-Exporte (`gb_serial_connect_ring`, `gb_set_serial_cable_delay`,
`gb_pcm`); die JS-Byte-Bridge im Frontend ist entfernt.
Runde 13 brachte PCM12/PCM34 als direkte Digital-Taps, DAC-Off-Rampe,
HPF/Box-Filter, Link-Delay/Buffer/Ring und CGB-Doppeltempo-Link.
Runde 12 brachte die APU-Härtung gegen Pan Docs (Frame-Sequencer-Raten
512/256/128/64 Hz, Envelope-Reset, Sweep Schritt 0 mit Overflow-Prüfung
ohne Writeback, korrigierte Noise-LFSR-Polarität Bit 0 = 1 liefert Volume,
DAC-Mischung inkl. inaktiver Kanäle mit digital 0 = analog +15, NR52-Power/
Panning), Linkkabel-Bit-Timing-/IRQ-Test und die Echo-ROMs
`link_echo_master.gb`/`link_echo_slave.gb` sowie das Amplituden-/LFSR-ROM
`apu_amp_lfsr_test.gb`. Runde 11
brachte die optionale GBC-LCD-Farbkorrektur mit Farbrampen-Test, gehärtetes
Doppeltempo und HDMA inkl. `gbc_quality_test.gb`, CGB-Prioritäts- und
Palettenregeln samt DMG-Kompatibilitätsmodus, Post-Boot-Register ohne
Boot-ROM gegen Pan Docs geprüft und dokumentiert. Runde 10 brachte MBC6 mit
1 MiB Flash, 32 KiB RAM, Hidden-Block und Schreibmodus-Registern, eigene
MBC6-Test-ROM; Save-State-Konverter v1–v4 nach v5, alte Slots werden statt
abgelehnt konvertiert; überarbeitete Rumble-Test-ROM mit sichtbarer
Statusanzeige und mehreren Motor-Frames; erweiterte SGB-Tests für PAL-Set,
Attribute, MASK_EN, deterministischen Handshake und DMG-Fallback; Timing-
Prüf-ROM für Instruction-Kosten, Frame-Grenzen, HALT-Bug und OAM-DMA.
Runde 9 brachte HuC1, HuC3, MMM01, TAMA5, Camera und MBC7; Runde 8 Super
Game Boy mit Boot-ROM-Handshake und SGB-Kommandos, Rumble-Callback (MBC5),
GBC-Infrarotport FF56, STOP-Wartezeit/Speed-Switch, gehärtete MBC1M-
Erkennung. Der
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
│   ├── joypad.hpp               P1/JOYP + Joypad-IRQ, Wake-Edge
│   ├── sgb.hpp                  Super-Game-Boy-Empfänger (P1-Pakete, Befehle $00–$19, Paletten, Attribute, Border, Sound)
│   ├── cartridge.hpp            Header, ROM-only, MBC1/MBC1M, MBC2, MBC3 (+RTC), MBC5, MBC6, MBC7,
│   │                            HuC1, HuC3, MMM01, TAMA5, Game Boy Camera
│   └── state.hpp                binärer (De-)Serializer für Save-States
├── src/                         Implementierung (*.cpp)
├── tools/gb_runner.cpp          Headless-Runner: ROM laden, N Frames, optional PPM
├── tools/compat.mjs             rekursiver Kompatibilitätslauf über einen ROM-Ordner (WASM, 300 Frames, Default tests/roms/gb)
├── tools/statecheck.mjs         Save-State-Prüflauf: speichern, frisch laden, vergleichen, +1 Frame (WASM)
├── tools/bench.mjs              Headless-Durchsatzlauf (WASM, Frames/s, P95-Frame-Zeit, langsamste Einzelframes)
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
    ├── test_system.cpp          ganze Maschine mit Test-ROMs, Save-State, C-API
    ├── test_peripherals.cpp     SGB, Rumble/MBC7, IR, STOP-Wartezeit, MBC1M, Runde-8-C-API
    ├── test_round9.cpp          HuC1/HuC3/MMM01/TAMA5/MBC7/Camera, Runde-9-C-API
    ├── test_round10.cpp         MBC6, Legacy-Save-State-Konverter, Timing-ROM
    ├── test_round11.cpp         GBC-Farbkorrektur, Doppeltempo/HDMA, CGB-Priorität/Paletten, Boot-Register
    ├── test_round12.cpp         APU-Bausteine exakt, Amplituden-/LFSR-ROM, Link-Timing/-IRQ/-Echo-ROM
    ├── test_round13.cpp         PCM12/34, DAC-Fade/HPF/Box-Filter, Link-Delay/Buffer/Ring, CGB-Doppeltempo-Link
    ├── test_round14.cpp         Save-State-v5-Runde-12-Fixture, Timer-/PPU-Randfälle, HDMA-Neustart, HuC1/MBC7, neue ROMs
    ├── test_round14_exports.cpp Runde-14-Exporte: gb_serial_connect_ring, gb_set_serial_cable_delay, gb_pcm
    ├── test_round15.cpp         OAM-DMA-Bus/Timing/PPU/HDMA, CPU-/Joypad-Randfälle, RTC-/MBC5-Rumble-State, neue ROMs
    ├── test_round16.cpp         PPU-Randfälle, SGB-Befehle $00–$19, MBC1-Varianten/Bank 0, RAM-Header, neue ROMs
    ├── test_round17.cpp         MBC6-Unlock/Status, MMM01-Modus/Maske, MBC7-Randfälle, Link-Standarddelay, neue ROMs
    ├── test_round18.cpp         DIV-Edge/Frame-Sequencer, Sweep/Envelope/Length, Wave-RAM/DAC, ROM-Prüfsumme, neue ROM
    ├── test_round19.cpp         HDMA/GDMA-Blockzeit/-Abbruch/Doppeltempo, CGB-Attribut-/Paletten-/Priorität-ROMs, Rumble-Ereigniszähler, Save-State-Feld
    ├── test_round20.cpp         Link-Ring-Stream/Versatz/Polarität/Disconnect, HALT-/STOP-Aufwachen, Doppeltempo-Randpunkte
    ├── test_round21.cpp         APU (Sweep/Envelope/Wave/NR52/Save-State), Mapper (MBC1M/MBC2/MBC5/HuC1), PPU (Fenster/STAT/DMA/LCD), CGB (Paletten/HDMA+Takt)
    ├── test_round22.cpp         MBC30/Camera/Tilt/HuC3-IR/TAMA5/GBC-IR-Timing/SGB-Ausbau, GB22-Block, 7 neue ROMs
    ├── test_round23.cpp         Camera-Grid/Tilt-mg/HuC3-Mode-E/SGB-Objekte, GB23-Block, GB22-/v5-Legacy, C-API, 4 neue ROMs
    ├── test_round24.cpp         Camera-Sensor/Dither, SGB-Scanline-Grenzen, MBC30-Heuristik, IR-Konstante, 3 neue ROMs
    ├── test_round25.cpp         APU-Wave-Delay/-RAM/Retrigger, Sweep/Envelope/Length/FS, DC/HPF/LPF, Doppeltempo-Grenzfälle, 2 neue ROMs
    ├── test_round26.cpp         Analogkette (Offset/Spanne/1-Pol-RC/1024-Fade), Mesen-Zombie, FS-Skip, VIN-Default, 300-Frame-Audio-Hash
    └── fixtures/round12_v5_state.bin  eingefrorener Save-State v5 aus Runde 12 (ohne Fade-Felder)
```

## Was implementiert ist

### CPU (Sharp SM83)
- Alle Opcodes inkl. 256 CB-Präfix-Befehle, Flags (Z, N, H, C), DAA,
  8-/16-Bit-Arithmetik, Sprünge, Aufrufe, Stapel, `LD HL, SP+e8`,
  `ADD SP, e8`. **Zyklustabelle Runde 37:** `cpu_cycles.hpp/.cpp` enthält
  für alle 512 Opcodes die echte M-Zyklus-Zahl und die symbolische Busfolge
  (Fetch, Operanden, Speicher-/Stackzugriffe, interne M-Zyklen; bedingte
  Befehle mit Not-taken-/Taken-Pfad, STOP mit 2-Byte-/1-Byte-Pfad, CB als
  Präfix-Marker plus 256 CB-Einträge, die 11 illegalen mit `illegal`-Flag).
  `round37_cycle_table_base_and_cb_trace` führt jeden Opcode mit einem
  Trace-Bus aus und vergleicht jeden M-Zyklus (Adresse und Read/Write/
  Internal) mit der Tabelle und den Zyklen.
- **Interrupts (Runde 37 exakt):** IE/IF, IME, Priorität, Vektor
  `0x40 + 8*bit`. Die Annahme dauert 5 M (20 T): M1 liest den Opcode an PC
  (PC bleibt stehen, Byte wird nicht ausgeführt), M2 internal, M3 Push
  PC-High an SP-1, M4 Push PC-Low an SP-2, M5 internal; erst nach M5 wird
  IF quittiert und PC auf den Vektor gesetzt. IE wird nach M3 abgetastet,
  IF nach M4; wird dadurch nichts mehr pending, endet die Annahme mit
  PC=0000, ohne Ack und ohne IF-Änderung. Ist das Byte an PC `DI` (F3),
  wird statt des Interrupts DI ausgeführt (1 M, PC++, IME=0, kein Push,
  kein Ack) – nicht nach einem HALT-Wake. `EI` wirkt nach dem Folgebefehl;
  ein EI direkt vor einem Interrupt dispatcht erst nach dem Folgebefehl,
  mit dessen Folgadresse im Stack. Ein Interrupt wird nie mitten in einem
  mehrzyklischen Opcode angenommen (die Prüfung steht am Befehlsanfang).
  `RETI` setzt IME. Doppelte IRQ-Anforderungen auf derselben Eingabe-Flanke
  werden nur einmal quittiert.
- **HALT-Varianten (Runde 37):** HALT mit IE&IF≠0 und IME=1 (oder EI;HALT)
  schläft nicht, sondern setzt PC auf die HALT-Adresse zurück und
  dispatcht im nächsten Schritt; der Stack enthält die HALT-Adresse, der
  Handler kehrt zu HALT zurück. HALT mit IE&IF≠0 und IME=0 ohne EI setzt
  den HALT-Bug (nächster Opcode wird doppelt gelesen; PC-Inkrement entfällt
  einmal). EI wirkt nach dem HALT-Schritt. Doppel-HALT schläft mit PC auf
  dem zweiten HALT; ein Wake mit IME=0 kostet keinen Extra-M-Zyklus
  (Mooneye `halt_ime0_nointr_timing` besteht auf allen Modellen), mit IME=1
  fallen 5 M Dispatch an, auf DMG/SGB ohne, auf CGB mit 1 M Wake-Delay
  (Modellwert). Ein Interrupt während HALT wird nicht mitten im HALT-Takt
  angenommen, sondern beim nächsten CPU-Schritt. HALT während OAM-DMA
  pausiert den DMA-Transfer, solange die CPU schläft.
- **STOP (Runde 37, Pan-Docs-STOP-Chart/SameBoy):** `cpu_stop()` prüft
  zuerst, ob eine gewählte Joypad-Leitung low ist (`JOYP & 0x0F != 0x0F`):
  dann kein DIV-Reset und kein Speed-Switch; mit pending Interrupt 1-Byte-
  STOP und Modus unverändert, ohne pending 2-Byte-STOP und HALT-Modus
  (CPU schläft wie HALT, Peripherie inkl. PPU/Timer/APU läuft, kein
  PPU-Lock). Ohne Joypad wird DIV zurückgesetzt (inkl. TIMA-Fallflanke und
  DIV-APU-Edge) und entweder der CGB-Speed-Switch ausgeführt (KEY1.0=0,
  Speed-Bit kippt sofort; ohne pending 32770-M-Pause im neuen Takt, mit
  pending+IME=1 1-Byte ohne Pause und Dispatch, mit pending+IME=0 der
  SameBoy-Pfad als Modellwert) oder der Low-Power-STOP gestartet
  (`stop_halt`, 2-Byte, bei pending 1-Byte und weiter STOP-Modus).
  Low-Power-STOP wacht **nur per Joypad-Flanke** auf einer gewählten
  Leitung; Serial-, Timer-, PPU- oder direkt gesetzte IF-Bits bleiben
  pending und wecken nicht, eine alte Flanke wird verworfen. Während des
  Low-Power-STOP stehen Timer/DIV/Frame-Sequencer und der interne Serial-Takt;
  PPU/APU laufen auf CGB weiter (DMG friert PPU/APU komplett ein, CGB behält
  die R36-STOP-Locks), nur der SIO-Extremtakt-Pfad verschiebt noch Taktflanken
  (Runde 40; Nintendo-Handbuch S. 23, SameBoy).
  Registerwerte nach dem Aufwachen bleiben erhalten; PC steht hinter dem
  STOP-Befehl (bzw. hinter dem Padding, je nach Zweig).
- **Undokumentierte Opcodes:** Die 11 undefinierten Opcodes `D3, DB, DD, E3,
  E4, EB, EC, ED, F4, FC, FD` sperren die CPU dauerhaft (Pan Docs „Undefined
  Opcodes“: hard-lock bis Power-off; die Decode-ROM holt nie wieder einen
  Befehl, sonoSooS-Gist; gbdev-Tabelle 1 Byte / 4 T = der Fetch). `lock()`
  setzt nur `locked`: der Fetch kostet 1 M (4 T), jeder weitere Schritt ist
  1 M internal (4 T) ohne Buszugriff und ohne IRQ-Annahme; IE/IF, IME/EI und
  alle Register bleiben unverändert (Runde 40). Abweichung zu Emulator-
  Modellen: SameBoy `ill()` setzt IE=0 und hält an, Mesen `InvalidOp()`
  schreibt IE=0 nach `$FFFF` und HaltCounter=1; die 4 T pro gesperrtem
  Schritt sind ein Modellwert (Zykluszahl am Silizium nicht messbar). Alle
  anderen oft „undokumentiert“ genannten Opcodes sind dokumentierte
  Aliase/Quirks mit Eintrag in der Zyklustabelle: `E2`/`F2` (`LD (C),A` /
  `LD A,(C)`, 2 M: Fetch + Write/Read HighC), `E0`/`F0` (`LDH (a8),A` /
  `LDH A,(a8)`, 3 M), `EA`/`FA` (`LD (a16),A` / `LD A,(a16)`, 4 M), `08`
  (`LD (a16),SP`, 5 M), `E8` (`ADD SP,e8`, 4 M mit 2 internal), `F8`
  (`LD HL,SP+e8`, 3 M mit 1 internal), `CB` (Präfix, 2 M plus CB-Zyklus),
  `10` (STOP: 2 M, bei pending 1 M), `76` (HALT, 1 M), `F3` (DI, 1 M),
  `FB` (EI, 1 M), `D9` (RETI, 4 M). Andere „anders lesende“ Opcodes außer
  STOP-Padding und HALT-Bug sind nicht belegt/implementiert.
- **Abweichungen zum alten CPU-Kern (Runde 37 korrigiert):** Interrupt-
  Annahme hatte M1/M2 als zwei interne Zyklen vor dem High-Push und führte
  `DI` an PC nicht aus (alter Kern: Dispatch trotz DI); jetzt M1-Opcode-Read
  an PC mit DI-Unterdrückung, getrennte IE-/IF-Abtastung nach M3/M4 und
  Cancel mit PC=0 ohne Ack. HALT mit IME=1/pending   schlief zuvor und
  pushte die Adresse nach HALT; jetzt PC-Rewind auf HALT und Dispatch im
  Folgeschritt. HALT-Wake mit IME=0 kostete einen Extra-M-Zyklus; jetzt
  keiner. CGB-HALT-Wake hat +1 M Modellwert. STOP hatte die alte Reihenfolge
  Prepare-vor-Joypad/Interrupt, DIV-Reset auch bei gehaltenem Joypad und
  weckte per Timer-/Serial-Maske; jetzt Joypad-first-Baum, Joypad-only-Wake
  und DIV-Reset nur in den Nicht-Joypad-Zweigen. Runde 40 korrigiert die
  Runde-37-Löschung: `lock()` parkt die CPU nur noch, IME/EI-Pending/HALT-Bug,
  IE/IF und Register bleiben unverändert. `GameBoy::reset()` setzt den DMA-Quellregister-
  Wert auf `$FF` statt `$00` (Post-Boot-/Power-On-Wert, Pan Docs/Mooneye
  `boot_hwio`). Die Zyklenzahlen der normalen Befehle stimmten mit der neuen
  Tabelle überein; neu ist deren vollständige Busfolge-Prüfung.

### Speicher und IO
- Vollständige Speicherkarte: ROM, VRAM (2 Bänke im CGB), externe RAM,
  WRAM (8 Bänke im CGB über SVBK, Echo-RAM), OAM, IO, HRAM, IE; OAM-Reads
  laufen im DMG-Mode-2-Quirk über den Korruptionspfad.
- OAM-DMA (FF46): Die DMA startet nach dem aktuellen Buszugriff mit genau
  1 Startup-M-Cycle und 160 Transfer-M-Cycles (1 Byte pro M-Cycle an der
  M-Cycle-Grenze). Ein CPU-Write auf `$FF46` (z. B. per `LDH ($46),A`) hält
  eine zusätzliche Setup-Runde zurück, sodass die Transferdauer nach der
  Instruktion exakt 1 + 160 M-Cycles beträgt; ein Host-/Debug-Write nutzt
  dieselbe 161-Tick-Grenze. Während der Übertragung (Delay vorbei, Bytes
  offen) gilt das Busmodell von Pan Docs/GBCTR:
  - Das OAM-Ziel (`$FE00–$FE9F`) ist immer gesperrt (Lesen 0xFF, Schreiben
    verworfen).
  - DMG ohne VRAM-Quelle: außer HRAM (`$FF80–$FFFE`) und `$FF46` ist der
    gesamte Speicher- und IO-Bereich gesperrt; ROM, WRAM, VRAM, OAM und IO
    liefern 0xFF, Schreibzugriffe werden verworfen. `$FF46` bleibt lesbar
    und ein erneuter Write bricht den laufenden Transfer ab und startet
    einen neuen (1 Setup + 160 M-Cycles).
  - DMG mit VRAM-Quelle (`$80–$9F`): nur VRAM und OAM sind gesperrt; ROM,
    WRAM und IO bleiben zugänglich.
  - CGB (auch DMG-Kompatibilitätsmodus): Cartridge-Quellen (`$00–$7F` bzw.
    `$A0–$BF`) sperren den Cartridge-Bus (`$0000–$7FFF`, `$A000–$BFFF`),
    VRAM-Quellen sperren VRAM, WRAM-/Echo-Quellen (`$C0–$FF`) sperren
    `$C000–$FDFF`; die jeweils anderen Busse und IO/HRAM bleiben nutzbar.
  Die DMA liest ihre Quelle pro Byte (ohne den eigenen Buskonflikt zu
  beachten) und schreibt OAM vorbei an den PPU-Sperren; bei aktivem DMA
  liest die PPU OAM-Inhalte als `$FF`: Mode 2 überspringt alle Sprites,
  Mode 3 verfälscht Tile-Index/Attribute bereits ausgewählter Sprites auf
  `$FF`. OAM-DMA und HBlank-/GDMA-HDMA sind getrennte Engines und können
  gleichzeitig laufen; ein Start mitten im HBlank verschiebt die
  PPU-Zeitachse nicht.
- Extra-OAM `$FEA0–$FEFF` (96 Bytes): separate Fläche neben OAM, in Mode 2
  (außer im versteckten Erstzeilen-Scan) und Mode 3 blockiert (Lesen 0xFF,
  Writes ignoriert). DMG liest 0 und ignoriert Writes; CGB-Revision 0/A/B/C
  speichert 24 Bytes (`addr & ~0x18`), Revision D 48 Bytes (`addr ≥ 0xC0 →
  addr | 0xF0`, `$FEC0–$FEFF` spiegeln `$FEF0–$FEFF`), Revision E/AGB/GBP
  liefert `(addr & 0xF0) | (addr >> 4)` und speichert nicht; Revision über
  `GameBoy::set_cgb_revision(0..2)`/`PPU::set_cgb_revision`, Default E; CGB
  im DMG-Kompatibilitätsmodus verhält sich wie E. Quellen: Pan Docs,
  SameBoy `memory.c`, TCAGBD. Modellgrenze: DMG-OAM-Korruption bei
  blockierten Extra-OAM-Zugriffen bleibt offen.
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
  Ein 16-Byte-Block braucht exakt 8 normale M-Cycles (32 Basis-Dots, 2 Bytes
  pro M-Cycle) bzw. im Doppeltempo 16 CPU-M-Cycles bei gleicher Wanduhrzeit
  von 32 Dots (1 Byte pro M-Cycle). Der Block liegt vollständig im
  204-Dot-HBlank; danach stehen der CPU bis zur nächsten Zeile freie Zyklen
  zur Verfügung. Ein GDMA pausiert die CPU an ihrem nächsten Buszugriff für
  alle angeforderten Blöcke (8 normale bzw. 16 CPU-M-Cycles pro Block).
  Ein Schreibzugriff mit Bit 7 = 0 bricht HDMA ab (inkl. laufendem Block),
  die verbleibende Blockzahl bleibt für ein späteres Fortsetzen mit den
  erhaltenen Quell-/Zieladressen stehen (Status `0x80 | (Blöcke-1)`);
  ein Schreibzugriff mit Bit 7 = 1 während eines aktiven HBlank-Transfers
  startet ihn mit der neuen Blockzahl (Bits 0–6) und den aktuellen
  Quell-/Zieladressen neu (in Mode 0 sofort, sonst ab dem nächsten HBlank);
  ein Zielüberlauf über 0x9FFF beendet den Transfer mit Status `$FF`.
  Startet HBlank-HDMA bereits in Mode 0, beginnt der Block sofort; bei
  ausgeschaltetem LCD läuft genau ein Block und danach erst wieder nach
  LCD-on am nächsten HBlank; ein Start in VBlank wartet bis zum HBlank von
  Zeile 0. Während `HALT` pausiert HBlank-HDMA. Die HDMA1–4-Register sind
  write-only (Lesen `$FF`); die internen Adressen werden pro Byte erhöht und
  nach Abschluss/Abbruch beibehalten (`hdma_source()`/`hdma_dest()`).
  Quell-/Zielmaske: Ziel liegt immer in `$8000–$9FFF` (HDMA3 Bits 5–7
  ignoriert, HDMA4 Low-Nibble ignoriert, High-Bit 15 wird nicht mehr
  verworfen), Quelle in `$0000–$FFF0` (HDMA2 Low-Nibble ignoriert).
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

### Boot-Sequenz ohne Boot-ROM (Post-Boot-Register)
Ohne Boot-ROM setzt `GameBoy::reset()` den von Pan Docs für den
Übergabezeitpunkt PC=`$0100` dokumentierten Zustand statt Power-On. Gesetzt
wird:

- **CPU**: voller CGB: A=`$11`, F=`$80`, B=`$00`, C=`$00`, D=`$FF`, E=`$56`,
  H=`$00`, L=`$0D`; CGB-Hardware im DMG-Kompatibilitätsmodus: A=`$11`,
  F=`$80`, B=`$00`, C=`$00`, D=`$00`, E=`$08`, H=`$00`, L=`$7C`; DMG:
  A=`$01`, F=`$B0`, B=`$00`, C=`$13`, D=`$00`, E=`$D8`, H=`$01`, L=`$4D`.
  SP=`$FFFE`, PC=`$0100`, IME=0, HALT/Lock/STOP-Zustände aus.
- **Speicher**: WRAM (8 KiB bzw. 32 KiB) und HRAM 0, VRAM und OAM 0,
  IE=`$00`, IF liest `$E1` (IF=`$01`); WRAM-Bank 1 über SVBK-Wert 0.
- **Timer**: DIV=`$AB` (Systemzähler `$ABCC`), TIMA=`$00`, TMA=`$00`,
  TAC liest `$F8` (aus).
- **Serial/Joypad**: SB=`$00`; SC liest `$7E` auf DMG-Hardware und `$7F`
  auf CGB-Hardware (auch im Kompatibilitätsmodus; Schnelltakt-Bit 1 ist nur
  im vollen CGB-Modus schreibbar); JOYP liest `$CF` (beide Gruppen gewählt,
  keine Taste gedrückt).
- **PPU**: LCDC=`$91`, BGP=`$FC`, OBP0/OBP1=`$FF`, SCY/SCX/LYC/WY/WX=`$00`.
  Die PPU startet in Zeile 0, Dot 0, Modus 2 (STAT liest `$86`). CGB:
  VBK=`$FE`, BCPS/OCPS lesen `$C0` (Index 0, Auto-Increment-Bit gesetzt;
  in Nicht-CGB-Modus lesen beide `$FF`), OPRI=`$00`, BG-Paletten-RAM=`$FF`
  (weiß), OBJ-Paletten-RAM=`$00` (schwarz). Im Kompatibilitätsmodus sind
  BG-Palette 0 und OBJ-Paletten 0/1 mit `kDmgCompatPalette =
  {0x06F3, 0x06B1, 0x1986, 0x04E1}` vorbelegt.
- **CGB-Register**: KEY1=`$7E`, HDMA1–4 write-only (Lesen `$FF`; intern
  Quelle `$0000`, Ziel `$8000`), HDMA5=`$FF`, RP=`$3E`, SVBK=`$F8`
  (gespeichert 0, mappt Bank 1), KEY0 lesen `$FF`.
- **APU**: an; Registerwerte `FF10=$80, FF11=$BF, FF12=$F3, FF13=$FF,
  FF14=$BF, FF16=$3F, FF17=$00, FF18=$FF, FF19=$BF, FF1A=$7F, FF1B=$FF,
  FF1C=$9F, FF1D=$FF, FF1E=$BF, FF20=$FF, FF21=$00, FF22=$00, FF23=$BF,
  FF24=$77, FF25=$F3, FF26=$F1`. NR52=`$F1` heißt: CH1 aktiv (unhörbare
  Frequenz `$7FF`, Lautstärke 15), CH2–CH4 aus; Wave-RAM 0.
- **DMG-Kompatibilitätsmodus**: CGB-only-Register sind gesperrt (VBK liest
  `$FE`, KEY1/HDMA5/SVBK/RP/OPRI/KEY0 `$FF`, Writes ignoriert); BCPS/OCPS
  lesen `$FF`, Writes setzen den Index, BCPD/OCPD bleiben nutzbar,
  Auto-Increment ist aus.
- **Abweichungen/Annahmen**: OAM/VRAM sind deterministisch 0 statt wie auf
  Hardware mit Boot-Logo/Restwerten; B und HL im Kompatibilitätsmodus hängen
  auf Hardware vom Header/Boot-ROM ab (hier B=`$00`, HL=`$007C`); STAT liest
  `$86` (Modus 2, LYC=LY) statt des von Pan Docs genannten `$85` nach dem
  echten Boot-ROM; die Kompatibilitätspaletten sind eine feste DMG-nahe
  Vorbelegung; der Boot-ROM-Pfad startet weiterhin bei Power-On und führt
  die geladene Boot-ROM real aus (Runde 37, siehe unten).

### Boot-ROM-Lauf mit 256-Byte-Boot-ROM (Runde 37)
- `tools/make_test_roms.py` erzeugt einen **eigenen** 256-Byte-Boot-ROM
  `boot_rom_round37.bin` (keine Nintendo-Daten, kein Original-BIOS) und die
  Cartridge `boot_round37_test.gb`. Der Boot-ROM ist reiner SM83-Code:
  zuerst ein Delay-Loop mit APU-/IO-Initialisierung, dann NOP-Padding bis
  `$E7`, dort Register-Setup (SP=`$FFFE`; A=`$01`, F=`$B0`; BC=`$0013`;
  DE=`$00D8`; HL=`$014D`), ab `$F8` `LD A,$91; LDH ($40),A; LD A,$01;
  LDH ($50),A` – der Write `1` auf FF50 unmappt den Boot-ROM bei PC=`$FE`
  und springt an `$0100`. Die Delay-Länge wird so gewählt, dass der
  Systemzähler beim Unmap in `$AB00..$AB50` liegt (DIV=`$AB`).
- `GameBoy::set_boot_rom()` mappt den Boot-ROM auf `$0000–$00FF` und startet
  bei Power-On; der Test `round37_boot_rom_register_end_state` führt die 256
  Byte echt aus und prüft direkt am FF50-Unmap: A=`01`, F=`B0`, B=`00`,
  C=`13`, D=`00`, E=`D8`, H=`01`, L=`4D`, SP=`FFFE`, PC=`0100`, IME=0,
  DIV=`AB`, LY=0, LCDC=`91`, BGP=`FC`, OBP0/1=`FF`, SCY/SCX/LYC/WY/WX=`00`,
  JOYP=`CF`, SB=`00`, SC=`7E` (DMG), TIMA/TMA=`00`, TAC=`F8`, IF=`E1`,
  IE=`00`, DMA=`FF` sowie alle APU-Register `FF10–FF26` mit den Werten
  `80 BF F3 FF BF FF 3F 00 FF BF 7F FF 9F FF BF FF FF 00 00 BF 77 F3 F1`
  (CH1 aktiv, CH2–CH4 aus; NR52=`F1`). Die Cartridge prüft danach dieselben
  Werte (inklusive Stack `FFFD..FFF6` = `01 B0 00 13 00 D8 01 4D`) und
  setzt Marker `BOOT37OK`/C010=`5A` (Fehler `BOOT37NO`/C010=`EE`).
- **Modellwerte/Quellen:** Der Boot-Pfad liefert beim Unmap STAT=`$84`
  (Modus 0, LYC=LY) und LY=0; Pan Docs nennt für ein echtes Nintendo-
  Boot-ROM `$85`, das No-Boot-Modell liefert `$86`. Das ist ein bewusst
  dokumentierter Modellwert des eigenen Boot-ROM-/PPU-Übergangs, kein
  gemessener Original-Boot-ROM-Zustand. Der DMA-Quellregisterwert ist beim
  Power-On und Post-Boot `$FF` (Pan Docs/Mooneye `boot_hwio-dmgABCmgb`;
  Power-On selbst ist unbelegt und als Modellwert `$FF` gewählt, damit kein
  Boot-ROM-DMA nötig ist). Die APU-/IO-Registerwerte folgen Pan Docs
  „Power-Up Sequence“ und Mooneye `boot_regs-dmgABC`/`boot_hwio-dmgABCmgb`;
  das Delay-Loop-Layout und die NOP-/Setup-Adressen sind eigene
  Test-ROM-Konstruktion. Die PPU-/APU-Läufe während des Boot-ROM sind nicht
  Bit-exakt am Silizium vermessen; geprüft wird der Übergabezustand.
- `GB_TEST_BOOT_ROM` (Pfad zu einer vorhandenen 256-Byte-Boot-ROM) lädt
  diese zusätzlich; der Test prüft dort nur stabile Register und LCDC, weil
  eine fremde Boot-ROM andere Zwischenzustände/Spielstände schreiben kann.
  Ohne `GB_TEST_BOOT_ROM` läuft der generierte eigene Boot-ROM; es wird
  keine Nintendo-Boot-ROM gebündelt oder benötigt.

### Timer
- DIV (FF04) als oberer Teil des Systemzählers, TIMA/TMA/TAC mit allen vier
  Frequenzen (4096/262144/65536/16384 Hz), Überlauf mit 4-Cycle-Verzögerung,
  Reload aus TMA und Timer-Interrupt, Schreiben von TIMA während der
  Reload-Phase bricht den Reload ab.
- DIV-Reset erzeugt wie auf Hardware eine fallende Flanke: War das von TAC
  selektierte Teiler-Bit vor dem Reset 1 (und TAC aktiv), steigt TIMA beim
  Schreiben von DIV um 1 (inkl. Überlauf/Reload/IRQ); `cpu_stop()` im
  Doppeltempo nutzt denselben Reset-Pfad.
- Runde 34, TAC-Quirks (Pan Docs „Timer Obscure Behaviour“, SameBoy
  `Core/timing.c` `GB_emulate_timer_glitch`): Auf DMG tickt ein TAC-Disable
  (oder Clock-Select-Wechsel) bei altem selektiertem Bit 1→0 einmal
  (AND-Gate vor dem Flankendetektor); auf CGB-Hardware nie („This does not
  happen on Color models“, Detektor hinter dem Mux), auch im
  DMG-Kompatibilitätsmodus. Ein Clock-Select-Wechsel 1→0 bei aktivem Timer
  tickt auf beiden Modellen, 0→1 und 0→0 nicht. Enable tickt nie beim Write:
  Der erste Tick folgt der nächsten fallenden Flanke des neu gewählten
  Zählerbits; die Systemzähler-Phase läuft weiter (kein Reset). Modellwert
  für Enable mit Clock-Wechsel, während das alte selektierte Bit 1 war: kein
  Tick (SameBoy-Guard alte TAC aus; Pan Docs CGB: „may or may not … varies
  between individual consoles“). TAC-Writes in Overflow-Zyklus A/B stoppen
  Reload/IF nicht und erzeugen auf CGB keinen Disable-Tick; der DMG-Tick
  bleibt dort als Schaltungsfolge sichtbar. `Timer::set_cgb()` folgt
  `hardware_cgb_` (Reset und Save-State-Load). Runde 35 hat den Enable-
  mit-Clock-Wechsel-Modellwert gegen SameBoy `GB_emulate_timer_glitch` und
  Pan Docs nochmals bestätigt: kein Tick beim Enable-Write, auch wenn das
  alte selektierte Bit 1 war; der erste Tick folgt der nächsten fallenden
  Flanke.

### CGB-Doppeltempo
- KEY1 (FF4D): Bit 7 = aktueller Takt (1 = doppelt), Bit 0 = Prepare;
  lesbar mit 0x7E-Maske, Writes auf Bit 0 werden akzeptiert. Auf DMG liefert
  KEY1 0xFF, Writes werden ignoriert; im DMG-Kompatibilitätsmodus ebenso.
- Umschalten zur Laufzeit (Runde 37 vollständig nach STOP-Chart): KEY1
  Bit 0 = 1 schreiben, dann `STOP` ausführen. Ist eine gewählte Joypad-
  Leitung low (`JOYP & 0x0F != 0x0F`), findet **kein** Speed-Switch statt und
  DIV wird nicht zurückgesetzt (siehe unten). Sonst kippt das Speed-Bit
  sofort bei STOP (KEY1 Bit 7 zeigt den neuen Takt, Prepare wird gelöscht),
  DIV/Systemzähler werden auf 0 zurückgesetzt (inkl. TIMA-Fallflanke und
  DIV-APU-Edge). Ohne pending Interrupt pausiert die CPU 32770 M-Cycles im
  NEUEN Takt mit unverändertem PC und Befehlszähler (`stop_wait`; ein
  pending IE&IF beendet die Pause vorzeitig, Interrupt wird danach
  dispatcht); das entspricht normal→doppelt 65540 Basis-Dots (~15,6 ms) und
  doppelt→normal 131080 Basis-Dots (~31,3 ms). Mit pending Interrupt und
  IME=1 ist STOP 1 Byte, die Pause entfällt, der Takt kippt und der
  Interrupt wird als Nächstes dispatcht; mit pending und IME=0 gilt der
  SameBoy-Pfad als Modellwert (1 Byte, keine Pause, Takt kippt, Padding
  wird als nächster Opcode ausgeführt). Quellen: Nintendo-Handbuch (~16/32
  ms), SameBoy `speed_switch_halt_countdown = 0x20008` und daids
  `speed_switch_timing_ly.gbc`; Pan Docs nennt an einer Stelle 2050
  M-Cycles, das widerspricht Manual, SameBoy und STOP-Chart und wurde nicht
  übernommen. Während der Pause laufen DIV/Systemzähler, Timer,
  Frame-Sequencer und Serial mit dem neuen Takt weiter (Runde 31; SameBoy
  lässt den Timer laufen, Pan Docs/TCAGBD-Messung stützen die Pause; nur der
  Low-Power-STOP friert Timer/DIV/FS ein). PPU/APU-Ausgabe bleiben im
  Basistakt, OAM-DMA pausiert, HDMA läuft; Serial bekommt die neue
  Geschwindigkeit sofort. Nach Ablauf der Pause läuft der nächste Befehl im
  neuen Takt. Der Zustand bleibt bis zum Reset und steckt im Save-State
  (Version 5, `double_speed`, `stop_wait`, `stop_switching`).
- STOP ohne Prepare (auf CGB und DMG) ist ein Low-Power-Halt (`stop_halt`),
  der **nur** durch eine Joypad-Flanke auf einer ausgewählten Leitung endet
  (Runde 37; Pan-Docs-STOP-Chart/SameBoy). Der Wake-Edge wird beim
  STOP-Eintritt zurückgesetzt, damit eine alte Flanke nicht sofort weckt.
  Serial-, Timer-, PPU- oder direkt gesetzte IF-Bits werden während des
  Halts nur pending gehalten und wecken nicht; nach der Joypad-Flanke
  werden sie normal bedient. Bei pending Interrupt ist STOP 1 Byte und
  bleibt im STOP-Modus (Padding wird nicht gelesen); ohne pending 2 Byte.
  Ist schon beim STOP eine Joypad-Leitung low, ist DIV nicht zurückgesetzt
  und STOP wird zum HALT-Modus (ohne pending 2 Byte, mit pending 1 Byte und
  Modus unverändert; kein PPU-Lock). Pending ohne Speed-Switch (KEY1.0=0) ist
  deterministisch 1 Byte STOP, DIV-Reset und Low-Power-STOP ohne Speed-Flip
  (Runde 40, Pan-Docs-STOP-Chart/SameBoy; C++-Test in `test_round37.cpp`).
  Während des Low-Power-STOP laufen PPU (CGB mit R36-Locks, DMG eingefroren)
  und APU-Ausgabe (CGB; DMG eingefroren) weiter; Timer, Frame-Sequencer und
  der interne Serial-Takt stehen, OAM-/HDMA pausieren, nur der SIO-Extremtakt-
  Pfad verschiebt noch Taktflanken (Runde 40; Nintendo-Handbuch S. 23,
  SameBoy). PC/Befehlszähler bleiben unverändert.
- CPU doppelt: pro PPU-Frame werden rund doppelt so viele Befehle ausgeführt
  (CPU-Cycles pro Frame ~140448 statt ~70224, LCD an). PPU und APU bleiben
  im Basistakt: pro CPU-M-Cycle laufen 2 Dots bzw. 2 APU-Basis-Ticks statt 4;
  Frame-Abschluss und Audio-Samplezahl pro Frame bleiben gleich (~738 bei
  44,1 kHz und LCD an).
- DIV/Timer/Serial doppelt pro PPU-Zeit: Timer- und Serial-Ticks laufen mit
  dem CPU-Takt (4 pro M-Cycle), also 2× so schnell pro PPU-Dot. DIV damit
  32768 Hz, TIMA-Frequenzen 8192/524288/131072/32768 Hz, Serial-Innentakt
  16384 Hz (Schnelltakt 524288 Hz) statt 8192/262144 Hz. Messbar: 8 vs. 16
  abgeschlossene Bytes pro 32768 PPU-Dots im 8192-Hz-Modus; `gbc_quality_test.gb`
  misst TIMA über einen Frame und DIV über 16 Zeilen in beiden Takten und
  prüft GDMA sowie HBlank-HDMA im Doppeltempo. HDMA/GDMA braucht im
  Doppeltempo 16 CPU-M-Cycles pro 16-Byte-Block (8 normal), also weiterhin
  32 Basis-Dots pro Block.
- `STOP` setzt den Systemzähler/DIV auf 0 zurück; war das TAC-selektierte
  Bit vorher 1, gibt es dabei den TIMA-Increment (siehe Timer).
- LCD aus: Das `run_frame`-Limit verdoppelt sich im Doppeltempo auf 140448
  CPU-Cycles, damit ein Frame in Echtzeit gleich lang bleibt.
- Kein Speed-Switch auf DMG: dort führt STOP immer in den Halt bis zur
  Joypad-Flanke. Runde 31 prüft während der 32770-M-Cycle-Pause Timer
  (TIMA 0x40→0xC0 bei TAC=0x04) und Serial (Schnelltakt-Byte fertig, SC.7=0,
  SB=0xFF, Serial-IF) auf Maschinenebene und mit
  `speed_switch_pause_round31_test.gb`. Grenze: exaktes Prepare-/Interrupt-
  Timing während der 32770 M-Cycles ist nicht vermessen.
- Runde 21 HDMA + Taktwechsel (`test_round21.cpp`, `cgb_round21_test.gb`):
  40 HBlank-Blöcke starten im Normaltakt, STOP schaltet mitten im Transfer
  auf doppeltes Tempo; die Blöcke brauchen weiter 32 Basis-Dots, die
  Quellschritte zählen 2 Bytes pro normalem M-Cycle bzw. 1 Byte pro
  Doppel-M-Cycle, HDMA5 bleibt bis zum letzten Block aktiv und liefert
  danach 0xFF, das Ziel 0x9280 enthält 640 Bytes Muster 0x40+i. Der
  Direkttest prüft die exakte Taktgrenze um 32769/32770 M-Cycles sowie Quell- und
  Zieladresse. CGB-Paletten-Test: BCPS/BCPD- und OCPS/OCPD-Auto-Inkrement
  mit Index-Wrap 63→0, Lesen ohne Inkrement, Mode-3-blockierte Writes mit
  trotzdem laufendem Inkrement, VRAM-Bank-1-Attribute und -Tile-Daten.
- Randpunkte normal/doppelt (Runde 20, `test_round20.cpp`): STOP mit
  Prepare kippt das Speed-Bit sofort und pausiert exakt 32770 M-Cycles im
  neuen Takt (normal→doppelt 65540 Basis-Dots, doppelt→normal 131080
  Basis-Dots), bevor der nächste Befehl im neuen Takt mit 2 Dots/M-Cycle
  (doppelt) bzw. 4 Dots/M-Cycle (normal) läuft; STOP ohne Prepare im
  Doppeltempo bleibt ein Low-Power-Halt mit Doppeltempo, friert Timer/DIV
  ein und weckt per Joypad-Flanke, danach läuft der nächste Befehl weiter
  doppelt. Die Seriell-/Timer-Takte folgen dem Umschaltpunkt; seit Runde 37
  werden Serial-/Timer-IF-Bits während des Low-Power-STOP nur pending
  gehalten und wecken erst nach der Joypad-Flanke (nicht mehr selbst).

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
  Priorität und Overlap laufen über die FIFO-Reihenfolge nach Pan Docs „OAM“:
  Non-CGB (DMG und CGB-DMG-Kompatibilitätsmodus) kleineres X, bei
  Gleichstand früherer OAM-Eintrag; CGB-Modus OAM-Reihenfolge. FF6C OPRI
  (CGB-only, Pan Docs „GBC Enhancements“, SameBoy `memory.c`/`display.c`):
  Bit 0 = 0 CGB-OAM-Priorität (Default), 1 DMG-Priorität X-dann-OAM; außerhalb
  des CGB-Modus liest OPRI `$FF` und ignoriert Writes. Der Sprite-Scan wählt
  die ersten 10 Y-Treffer sequenziell in OAM-Reihenfolge (nicht X-sortiert);
  X=0 und X>=168 sind unsichtbar, zählen aber, Y=0 wird auf Zeile 0 nicht
  ausgewählt. Bei aktiver OAM-DMA liest die PPU `$FF` und wählt kein Sprite
  (Pan Docs „Accessing VRAM and OAM“/„OAM DMA Transfer“); CPU-OAM-Writes in
  Mode 2/3 sind gesperrt. OBJ-Priorität wird vor BG-über-OBJ aufgelöst
  (Maskierung: der Gewinner bestimmt, ob BG ihn verdeckt). BG-Priorität:
  Pan Docs „Tile Maps“ (BG-Attribut Bit 7 pro Tile, LCDC.0-Master-Priority,
  OBJ-Attribut Bit 7, BG-Farbindex 0 immer OBJ). Die Screen-X-Dekodierung
  deckt `-8..159` byte-kompatibel als Modulo-256-Wert ab (alte
  int8-Signumerweiterung versteckte X>=136). Transparente OBJ-Pixel
  (Farbindex 0) werden übersprungen. 8x8/8x16, X-/Y-Flip, max. 10 Sprites pro
  Zeile, Palette 0/1 (DMG) bzw. 8 Paletten (CGB); Fetch-Reihenfolge und
  -Zähler bleiben abfragbar.
- Window (Runde 35, Pan Docs „Window“/„Rendering“/„LCDC“): Die
  Y-Bedingung (`WY == LY`) wird am Zeilenanfang nur geprüft, solange der
  Fenster-Zeilenzähler 0 ist; sie bleibt danach bis VBlank erhalten. Auf CGB
  setzt das Löschen von LCDC.5 die Y-Bedingung zurück, auf DMG nicht. Der
  Fenster-Zeilenzähler zählt nur tatsächlich sichtbare Fensterzeilen; die
  Fensterkarten-Zeile ist `Zähler >> 3`. LCD-aus/-an setzt Zähler und
  Y-Bedingung zurück. WX 7..166 startet bei `x = WX-7`; WX 1..6 startet
  linksversetzt um `7-WX` Spalten (Pixel links davon werden verworfen);
  WX=0 schaltet vor der SCX-Fine-Scroll-Anpassung und ist um `SCX & 7`
  Spalten linksversetzt sichtbar (nicht unsichtbar); WX ≥ 167 startet nie.
  DMG-WX=166-Bug: Vollbildfenster um eine Scanline nach unten verschoben
  (Zeile WY bleibt BG, ab WY+1 Vollfenster); CGB-WX=166: einzelnes Pixel
  bei x=159. Ein Fenster-Enable während Mode 3 startet in derselben Zeile
  nur, wenn der WX-Trigger noch nicht vorbei ist. Fensterstart leert den
  BG-FIFO, lädt für linksversetzte Starts 12 Fetcher-Schritte vor und kostet
  6 Dots Penalty; WX=0 mit `SCX & 7 > 0` kostet 5 Dots (geteilter
  Discard-Dot). WX-Änderungen mitten in der Zeile können das Fenster erneut
  auslösen (inkl. Glitch-Pixel); der Zähler wird erst bei sichtbarem
  Fensterpixel erhöht.
- Runde 21 (`test_round21.cpp`, `ppu_round21_test.gb`): Fenster-Zeilenzähler
  (WX/WY, nur tatsächlich angezeigte Fensterzeilen zählen, WX-Wechsel und
  Retrigger), STAT-IRQ auf Mode 0/1/2 und LYC inkl. Sperrlogik (deaktivierte
  Quelle löst nicht aus, LYC erneut nur bei neuer Koinzidenz), OAM-DMA
  während der Anzeige (Start in Mode 2/HBlank, Quelle VRAM/WRAM, Busregeln,
  Sprite-0-Treffer) und LCD-aus-Verhalten (VRAM/OAM frei, LY/Mode 0,
  Zurücksetzen beim Ausschalten) sind mit Direkt- und ROM-Tests abgedeckt.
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
  zurückgesetzt, LY/Mode sind 0, FIFO-/Fenster-/Sprite-Scan-Zustand werden
  verworfen, VRAM/OAM sind frei, und die Frame-Länge ist
  weiterhin ein Nominal-Frame (70224 Dots). DMG: Ein Ausschalten mitten im
  Frame führt zu einem Glitch-Frame mit abwechselnden schwarzen Zeilen
  (`dmg_glitch_frame`); CGB/Compat halten das letzte Bild für 70224 Dots
  (`lcd_off_held`), danach wird der Framebuffer weiß. LY liest ab Zeile 153
  Dot 4 als 0 (effektives LY für STAT/LYC).
- Runde 31 (LCD-Erstzeile): Auf DMG hat die erste Zeile nach LCD-on 454
  Dots (alle weiteren 456). Dot 0–79 sind ein versteckter OAM-Scan: STAT
  liest Mode 0, es gibt keinen Mode-2-IRQ, OAM und VRAM sind les- und
  schreibbar; Mode 3 beginnt bei Dot 80 (OAM/VRAM blockiert), Mode 0 bei
  Dot 252 (LY bleibt 0), ab Dot 454 folgt Zeile 1 mit sichtbarem Mode 2.
  Das Verhalten gilt für alle Hardwareklassen; CGB und DMG-Kompatibilität
  behalten jedoch die 456-Dot-Zeile 0. Quellen: Mooneye `lcdon_timing-GS`,
  SameBoy `ppu.c`, DMG-CPU-B-Netzliste/-Spezifikation. Modellgrenze: die
  CGB-Erstzeile ist nicht vermessen/undokumentiert; der Sub-Dot-Bus bleibt
  CPU-Zugriff am M-Cycle-Rand vor dem PPU-Schritt, `subdot_bus_round31_test.gb`
  ergänzt OAM-Write, Extra-OAM-Read und Lese-/Schreibmuster in Normal- und
  Doppeltempo.
- Zugriffssperren: VRAM in Modus 3 (Lesen 0xFF, Schreiben ignoriert), OAM in
  Modus 2/3 (Lesen 0xFF, Schreiben ignoriert bzw. im DMG-Mode-2-Quirk
  korrumpierend; im versteckten Erstzeilen-Scan frei), Paletten-RAM in Modus 3
  (Schreiben ignoriert, Auto-Inkrement läuft trotzdem), OAM-DMA schreibt
  vorbei an den Sperren; LCD aus = frei. Extra-OAM `$FEA0–$FEFF` ist in
  Mode 2 (außer im versteckten Erstzeilen-Scan) und Mode 3 blockiert (Lesen
  0xFF, Writes ignoriert), sonst frei.
- Background mit SCX/SCY, Window mit WY/WX und eigenem Zeilenzähler,
  Tile-Daten 0x8000/0x8800, BG-/Window-Maps 0x9800/0x9C00. CGB: BG-
  Attributkarte (Palette, VRAM-Bank, H-Flip, V-Flip, BG-Priorität),
  RGB555-Paletten, LCDC.0-Regel (DMG: BG weiß, OBJ sichtbar; CGB: BG
  sichtbar, OBJ immer oben), BGP/OBP werden im CGB-Modus ignoriert.
- CGB-Priorität: Ein OBJ ist immer über BG, wenn der BG-Farbindex 0 ist
  oder LCDC.0=0; sonst nur, wenn sowohl BG-Attribut Bit 7 als auch OAM-
  Attribut Bit 7 des Gewinner-OBJ 0 sind. Die OBJ-zu-OBJ-Auswahl läuft in
  CGB-Modus zuerst über den OAM-Index (auch bei unterschiedlichem X), im
  DMG-Modus über kleineres X und bei X-Gleichstand über den OAM-Index; die
  BG-Priorität des so gewählten Gewinners entscheidet danach, ein späterer
  OAM-Eintrag wird also nicht sichtbar (Maskierung).
- CGB-Paletten: BCPS/OCPS (Bit 6 liest 1, Bit 7 Auto-Increment, Index 0–63)
  erhöhen nach jedem BCPD/OCPD-Write (auch wenn Mode 3 den Write blockiert)
  und wrappen von 63 auf 0; ein Lesen von BCPD/OCPD ändert den Index nie;
  Mode-3-Writes werden verworfen, Reads liefern 0xFF. In Nicht-CGB-Modus lesen BCPS/OCPS `$FF`, Writes setzen den Index,
  BCPD/OCPD bleiben nutzbar, Auto-Increment ist aus; auf reinem DMG lesen
  auch BCPD/OCPD `$FF`. OPRI (FF6C) ist CGB-only.
- GBC-Farbkorrektur als Host-Option (`PPU::set_color_correction`,
  `GameBoy::set_color_correction`, C-API `gb_set_color_correction` /
  `gb_color_correction`, WASM-Export): Standard aus, nicht im Save-State.
  Bei CGB- und Kompatibilitäts-Rendering wird die finale 8-Bit-Farbe mit
  `R'=(26R+4G+2B)>>5`, `G'=(24G+8B)>>5`, `B'=(16G+16B)>>5` korrigiert
  (kompensiert den Grün-/Blau-Stich des CGB-LCDs); reines DMG bleibt
  unverändert. Getestet mit einer Farbrampe (weiß, rot, grün, blau) an/aus.
- DMG-Kompatibilitätsmodus auf CGB-Hardware (DMG-Cartridge, Hardware CGB
  oder erzwungen): BGP/OBP0/OBP1 indizieren die CGB-Paletten (BG-Palette 0,
  OBJ-Palette 0/1 je OAM-Attribut Bit 4), VRAM-Bank-1-Attribute/Flips werden
  ignoriert, VBK/KEY1/SVBK/HDMA und Doppeltempo sind aus; VBK liest `$FE`.
  Ohne Boot-ROM werden die Paletten mit DMG-ähnlichen RGB555-Farben
  vorbelegt.
- Framebuffer: 160x144, je Pixel `uint32_t` im Format `0xAARRGGBB`.
  DMG-Standardpalette: `0xFF9BBC0F`, `0xFF8BAC0F`, `0xFF306230`, `0xFF0F380F`
  (änderbar über `PPU::set_dmg_palette`).

### APU
- Zwei Rechteckkanäle (Duty 12,5/25/50/75 %, Hüllkurve, Längenzyklus;
  Kanal 1 mit Frequenz-Sweep inkl. Overflow-Prüfung und Negate-Quirk),
  Wellenkanal (32 4-Bit-Samples, Lautstärkestufen, Wave-RAM-Zugriff),
  Rauschkanal (15-/7-Bit-LFSR mit XNOR-Rückkopplung auf Bit 0/Bit 1,
  Feedback in Bit 14 und im 7-Bit-Modus zusätzlich in Bit 6; Ausgabe ist
  Bit 0: 1 liefert die aktuelle Lautstärke, 0 liefert 0; Lock-up bei
  Umschalten auf 7-Bit mit unteren 7 Bits = 0x7F bis zum Retrigger).
- Frame-Sequencer exakt nach Pan Docs: 512 Hz (an die fallende Flanke von
  DIV-Bit 4 bzw. Bit 5 im Doppeltempo gekoppelt, alle 8192 Basistakte),
  Length bei Schritt 0/2/4/6 = 256 Hz (Länge 64 für CH1/CH2/CH4, 256 für
  CH3), Sweep bei Schritt 2/6 = 128 Hz, Hüllkurven bei Schritt 7 = 64 Hz.
  Die natürliche DIV-APU-Fallflanke wird an der exakten Basis-Takt-Position
  innerhalb des M-Cycles angewandt (APU-Tick davor, Sequencer-Clock,
  APU-Tick danach; im Doppeltempo aus dem 4-Takt-Zähler auf 2 Basis-Takte
  abgebildet). Ein DIV- oder STOP-Reset bei hohem DIV-APU-Bit (Bit 12
  normal, Bit 13 doppelt) erzeugt die Fallflanke sofort und taktet den
  Sequencer unmittelbar; ein Write bei niedrigem Bit nicht.
  Die Sequencer-Phase läuft auch bei
  ausgeschalteter APU weiter (ohne Kanal-Clocks); Power-On setzt die Phase
  auf Schritt 0 zurück. Power-On-Frame-Sequencer-Quirk für DMG und CGB
  identisch: Ist DIV-APU beim NR52-Power-On hoch, wird der nächste
  512-Hz-Event übersprungen (Mesen `GbApu.cpp`: `_skipFirstEventCounter =
  bit ? 2 : 0`, Dekrement vor dem Event; SameBoy `apu.c` `skip_div_event`).
  Der Zähler 2→1 überspringt den ersten, 1→0 führt den zweiten Event aus.
  Ein ausstehender Skip zählt für die Extra-Length-Clock- und
  Trigger-Length-Bedingung wie ein ungerader Schritt (Mesen
  `ProcessLengthEnableFlag`: `((step & 1) == 1) || _skipFirstEventCounter`).
  DMG-Length-Counter überleben Power-Off und werden ausgeschaltet nicht
  getaktet; CGB-Length-Counter werden bei Power-On/Off gelöscht.
- Feinquarks: Extra-Length-Clock beim NRx4-Write 0→1, wenn der nächste
  Sequencer-Schritt kein Length-Step ist; Trigger-Length-Quirk (um 1
  kürzerer Reload bei gesetztem Length-Enable und nächstem Nicht-Length-Step);
  Envelope-Timer-Quirk (bei Trigger mit nächstem Envelope-Schritt +1,
  Periode 0 zählt als 8); Sweep-Timer (Periode 0 zählt als 8, keine
  Berechnung bei Periode 0); ein NR10-Write mit Pace 0 deaktiviert Sweep-
  Iterationen sofort, ein anschließender Write mit Pace ungleich 0 lädt den
  Sweep-Timer sofort neu; Sweep-Overflow deaktiviert CH1 bis zum nächsten
  Trigger (inkl. zweiter Overflow-Prüfung nach Writeback) und setzt
  `sweep_enabled` zurück, Sweep mit individuellem Schritt 0 prüft nur auf
  Overflow und verwirft ein passendes Ergebnis ohne Writeback, Negate-Quirk;
  Trigger von CH1/CH2 behält
  Duty-Position und die unteren 2 Bits des Frequenztimers, Frequenz- und
  Sweep-Änderungen wirken erst beim nächsten Timer-Reload. Zombie-Modus
  nach Mesen `GbEnvelope::WriteRegister` für CH1, CH2 und CH4, seit Runde 41
  nur bei aktivem Kanal (`ch.on`); ein NRx2-Write bei ausgeschaltetem Kanal
  ist ein normaler Register-Write (kein Volumen-Zombie, erst der Trigger lädt
  Volumen/Hüllkurve), ein DAC-off-Write setzt Volumen 0 und die Env-Felder:
  `period = value & 7`, `raise = (value & 8) != 0`; bei
  `(value & 0xF8) == 0` wird nur das Volumen auf 0 gesetzt (keine
  Richtungs-Arithmetik), `env_period`/`env_raise` werden trotzdem
  aktualisiert. Sonst: Richtungswechsel zu Raise mit `!env_stopped &&
  env_period == 0` → `volume ^= 0x0F`, sonst `(14 - volume) & 0x0F`;
  Richtungswechsel zu Decrease → `(16 - volume) & 0x0F`; danach bei
  `!env_stopped && !prevent && env_period == 0 && (period || raise)` ein
  Schritt ±1 (`& 0x0F`). `env_timer` bleibt unverändert; `env_stopped`
  stoppt an den Hüllkurven-Grenzen 0/15 bis zum nächsten Trigger. Trigger
  setzt Volumen, Timer, Richtung und `env_stopped` zurück. CH3 hat kein
  Hüllkurven-Register (nur NR32-Pegel) und daher keinen Zombie-Modus.
- Länge/Envelope-Ecken: Length-Reload (64/256/64), Length-Enable-Writes
  während der Kanal läuft, Länge ohne Length-Enable bleibt über beliebig
  viele Sequencer-Schritte erhalten; Aktivieren auf einem ungeraden Schritt
  extra-clockt sofort. Envelope-Periode 0 = 8, Stopp bei 0/15 (Kanal bleibt
  an), Retrigger setzt Envelope-Zustand und Timer zurück (Trigger bei
  nächstem Envelope-Schritt +1), Extra-Length-Clock und Trigger-Length-Quirk
  auf allen vier Kanälen.
- Wave-Kanal (CH3): Wellenposition 0..31, erster gelesener Sample nach
  Trigger ist Index 1 (niedriges Nibble von Byte 0). Der Trigger lädt den
  Timer mit `(2048 - freq) * 2 + 6` Basistakten (`kWaveTriggerDelay = 6`);
  der erste Fetch (Sample 1) folgt damit nach `2*(2048-freq) + 6`
  Basistakten. Belegt durch SameBoy (`sample_countdown = (sample_length ^
  0x7FF) + 3` in 2-MHz-Ticks) und SameSuite `channel_3_delay.asm`
  („sample length + 3 ticks“). Das Sample-Buffer wird beim Trigger NICHT neu
  geladen (letzter Sample bleibt bis zum nächsten Timer-Ablauf, beim
  APU-Power-On auf 0 gelöscht), NR32 verschiebt den digitalen 4-Bit-Wert
  (100/50/25 %, 0 = stumm). Wellen-RAM FF30–FF3F: Gelesen/geschrieben wird
  `wave_ram_[pos >> 1]`; bei der Wiedergabe ist das aktuelle Byte das Byte
  des Samples, das CH3 gerade ausgibt (Sample 0/1 → FF30, Sample 2/3 →
  FF31). Auf dem CGB wird jeder CPU-Zugriff auf FF30–FF3F auf dieses Byte
  umgeleitet: Das dritte Sample (pos = 2) liest damit FF31, und ein Read
  von FF30 liefert Byte 1. Der DMG öffnet bei jedem CH3-Fetch ein Zugriffsfenster. Die Implementierung
  setzt `wave_window_` auf 2 und dekrementiert im selben Basistakt, sodass
  effektiv genau ein Basistakt sichtbar ist (Modellwert; Pan Docs nennt
  „the cycle after“): innerhalb liest/schreibt der CPU-Zugriff dasselbe
  aktuelle Byte `pos >> 1` (jede Adresse im Wave-RAM zeigt darauf), außerhalb
  liefert Lesen 0xFF und Schreiben wird ignoriert. Weil das Fenster nur einen
  Tick breit ist, hängt ein CPU-Treffer von der Phasenlage ab (das R38-ROM
  triggert mit Frequenz 0x7FF und liest an Position 2 das aktuelle Byte 0x97). DAC aus
  (NR30 = 0) stoppt CH3, gibt das Wave-RAM sofort vollständig frei und
  stellt die normale Adressierung wieder her. DMG-Trigger-Korruption: Wird
  CH3 auf dem DMG neu getriggert, während der Timer <= 2 T-Cycles vor dem
  nächsten Fetch steht, werden die ersten vier Wellen-RAM-Bytes gemäß Pan
  Docs/SameBoy überschrieben; Quellbyte ist das Byte, das CH3 als Nächstes
  lesen will, `((pos + 1) >> 1) & 15` (bei Byte 0..3 nur Byte 0 mit diesem
  Byte, sonst die ausgerichtete Vierergruppe 4–7/8–11/12–15); CGB nicht.
- DACs pro Kanal: CH1/CH2/CH4 sind genau dann aktiv, wenn NRx2-Bits 3–7
  ungleich 0 sind; CH3 wird allein von NR30-Bit 7 gesteuert (NR32-Mute
  stoppt den Kanal nicht). DAC aus stoppt den Kanal (Trigger mit
  ausgeschaltetem DAC startet nicht) und blendet seinen analogen
  DAC-Ausgang exakt linear über `kDacFadeCycles` = 1024 Basistakte auf
  analog 0 (digital 7,5) aus: Der erste Tick nach dem Write nutzt
  `1023/1024` des Startpegels, der 1024. Tick exakt `0/1024`, dann bleibt
  der Pegel 0 (`dac_level_q()`/`dac_fade_remaining()` prüfbar). Die 1024
  Basistakte sind Projekt-/Modellwert: Pan Docs dokumentiert, dass die
  Fade-Zeit nicht deterministisch und modellabhängig ist, nennt aber keine
  Zahl; SameBoy nutzt 50 µs (`DAC_DECAY_SPEED 20000`, `Core/apu.c`),
  Mesen 100 Schritte × 250 Clocks = 25000 Clocks (`GbChannelDac.h`). Der
  Fade-Startpegel ist seit Runde 41 der tatsächliche Mischer-Sichtwert
  `analog_digital()` (inkl. Pulse-`start_suppress` und NR32-Shift; nicht
  mehr der PCM-Tap/Duty×Volumen-Wert) und wird vor dem Mesen-Reset des
  Volumens erfasst. Während
  der Rampe bleibt der Kanal im Mischer/HPF/LPF. Ein aktiver DAC wird
  immer in den Mischer eingespeist: ein inaktiver Kanal liefert digital 0
  (analog +15) bis der Hochpass den DC-Anteil entfernt; auch
  `channel_digital()` und PCM12/PCM34 liefern für einen ausgeschalteten
  Kanal 0, und eine DAC-Off-Rampe eines inaktiven Kanals startet bei analog
  +15 (digital 0).
- CGB-PCM-Register: `PCM12` (FF76, low Nibble CH1, high Nibble CH2) und
  `PCM34` (FF77, low CH3, high CH4) sind read-only Direktabgriffe der
  digitalen Kanalausgänge vor DAC/Mischer, unabhängig von NR50/NR51. Bei
  inaktiver APU, ausgeschaltetem Kanal/DAC oder NR52-Power-Off liefern sie
  0; auf DMG/DMG-Kompatibilität lesen FF76/FF77 `$FF`, Writes werden
  ignoriert.
- Analoger DAC/Mischer: Die modelierten DAC-Ausgangsspannungen (Gleich-
  spannungsoffset + Spanne) stammen aus iceboy „Game Boy analog audio“
  (`analog_audio.html`, DMG-CPU-B-Die-Analyse): DMG `0,7 V + 0,2 V ×
  digital` = 0,7–3,7 V, Offset 2,2 V, Spanne 3,0 V; gbdev Wiki nennt als
  DMG/MGB-VIN-Äquivalent 0,847–3,710 V. Für CGB/MGB nennt gbdev „Vin
  Mixing“ 1,920–2,740 V (Offset 2,33 V, Spanne 0,82 V = 1/4 der DMG-Spanne);
  das ist das CGB-Mischer-/DAC-Vollausschlagsmodell, die exakten CGB-DAC-
  Die-Pegel sind nicht dokumentiert (Näherung). Der Mischer arbeitet mit
  der Abweichung vom Mittenpegel, normiert digital 0..15 → analog +15..−15
  (negative Steigung); der Gleichspannungsoffset wird vom Serien-
  kondensator/HPF entfernt (Modell „Kondensator eingeschwungen“). Summe
  über NR51 (Bits 0–3 rechts, 4–7 links), VIN (NR50-Bit 7 links / Bit 3
  rechts, `vin_level_`, Default 0 = Mittenpegel/Stille; gbdev Wiki „Gameboy
  sound hardware“: ein unverbundener VIN-Pin floatet auf mittlere
  Versorgungsspannung; `set_vin_level()` bleibt für externe Tests) wird vor
  der NR50-Lautstärke addiert, Skalierung mit NR50 (Wert+1, 1..8, getrennt
  für links/rechts), Vollausschlag 4×15×8 = 480. Danach folgt der Pan-Docs-
  Hochpass pro Basis-Cycle (`out = in - capacitor; capacitor = in - out ×
  coeff`, Q24-Fixpunkt) mit DMG 0.999958 bzw. MGB/CGB 0.998943; er entfernt
  den DC-Anteil inaktiver DACs.
- Analoger Tiefpass (DMG und CGB getrennt): ein echter 1-Pol-RC-Tiefpass
  pro Stereoseite und Basistakt, `y += alpha × (x - y)`, `alpha = 1 -
  exp(-2π·fc/4194304)` in Q24: DMG `fc = 33 kHz` → `alpha = 0.048232910`
  (809214), CGB `fc = 24 kHz` → `alpha = 0.035314054` (592472). Das ist
  ein 6-dB/Okt-Filter (-20 dB/Dekade) mit 45° Phasenverzögerung bei fc,
  kein ideales/Brick-Wall-Filter. Quellen und Unsicherheit: GBSOUND.txt
  (Lord Nightmare, 2004) nennt für DMG/MGB/CGB nur „a lowpass filter with
  a cutoff somewhere above 22050hz?“ (CGB zusätzlich ~60 Hz HPF); Pan Docs
  beschreibt keinen LPF; SameBoy hat keinen analogen LPF (nur Band-Limited-
  Sinc 15/16 bei 2 MHz + HPF); die DMG-CPU-06-/MGB-Schemata zeigen 47-nF-
  Shunt-Kondensatoren am Ausgang (DMG C7–C9, MGB C14–C16) mit 510 Ω
  Serienwiderständen, aber keine Verstärker-Ausgangsimpedanz, weshalb die
  Eckfrequenz nicht aus dem Schaltplan berechenbar ist. holycater (2021,
  96-kHz-Aufnahme) misst auf dem DMG noch Puls-Töne bis 32,765 kHz; die
  eigene 44,1-kHz-FFT der vorhandenen psgcabal-OGG-Vergleiche
  (`sndtest_dmg.ogg`/`sndtest_gbc.ogg`, Rauschburst 8,30–8,42 s) zeigt bei
  beiden Modellen ca. −6 dB von 2–5 kHz auf 18–20 kHz, aber keine
  modelltrennende Ecke unter der 22,05-kHz-Nyquistgrenze. **Die beiden
  Cutoffs sind daher dokumentierte Modellwerte direkt oberhalb der belegten
  Untergrenzen (DMG oberhalb des gemessenen 32,765-kHz-Tons, CGB oberhalb
  22,05 kHz), keine gemessenen Konstanten; die exakte CGB-Ecke bleibt offen.**
- Ausgabe – **Rate und Hochrechnung:** Der Game Boy hat keine
  4096-/8192-Hz-Digitalausgabe; 4096/8192 Hz sind keine Sampleraten dieses
  Kerns (die frühere Annahme einer digitalen Hardware-Ausgaberate war falsch;
  die Hardware gibt analog aus). Der Kern synthetisiert die analoge Kette bei
  4.194304 MHz (Basistakt) und tastet den kontinuierlichen LPF-Ausgang bei
  **44.100 Hz** ab (Stereo interleaved `int16_t`, L/R). Pro Basistakt gilt
  `sample_acc_ += 44100`; sobald `sample_acc_ >= 4194304`, wird ein Sample
  ausgegeben und 4194304 abgezogen. Das sind 4194304/44100 ≈ 95,09 Basistakte
  je Sample (abwechselnd 95 und 96), exakt
  `floor(cycles * 44100 / 4194304)` Frames, keine Interpolation und keine
  Box-Mittelung. Konkret: 44,1-kHz-Abtastung des kontinuierlichen
  LPF-Ausgangs an exakten Basistakt-Zeitpunkten (`sample_acc_`). `APU::tick(1)`, `tick(2)`
  (CGB-Doppeltempo-M-Cycle) und `tick(4)` (Normal-M-Cycle) liefern bei
  gleicher Basistaktzahl identische Samples und exakt
  `floor(cycles * 44100 / 4194304)` Frames. Sind alle DACs aus (und keine
  Rampe aktiv), ist der Ausgang 0 und HPF-Kondensator sowie LPF-Zustand
  werden auf 0 gesetzt. Save-State v5 bleibt binärkompatibel: die alten
  Box-Filter-Slots (`sum_left_`/`sum_right_`/`sum_cycles_`) tragen jetzt
  LPF-L/LPF-R und einen Legacy-Marker; alte v5-Stände mit Box-Filter
  (Marker ≠ 0) starten den LPF bei 0, das APU-Blob bleibt 242 Byte groß.
- Das 3/4-Zyklus-Delay nach `$4017`-Writes ist NES-spezifisch: Der Game Boy
  hat kein `$4017` (APU-Frame-Counter ist hier FF26/NR52 bzw. der DIV-Bus);
  der Punkt ist daher nicht anwendbar und bewusst nicht implementiert.
- Register-Lesemasken und NR52: NR10=$80, NR11=$3F, NR12=$00, NR13=$FF,
  NR14=$BF, NR30=$7F, NR31=$FF, NR32=$9F, NR33=$FF, NR34=$BF, NR41=$FF,
  NR42=$00, NR43=$00, NR44=$BF, NR50=$00, NR51=$00, NR52=$70 (aus)/$F0 (an,
  Bits 7 und 6–4) plus Kanalbits. Die NRx4-Masken waren bis Runde 37
  fälschlich $B8 und sind jetzt $BF (Bit 6 Length-Enable ist lesbar; Pan Docs,
  gbdev, Mesen, SameBoy); die Frequenzbits 0–2 bleiben write-only und werden
  über `APU::channel_frequency()` beobachtet. NR52=0 löscht NR10–NR51 und
  stoppt alle Kanäle sofort; das Wave-RAM bleibt, im DMG bleiben Length-Werte
  schreibbar und akzeptieren Writes, auf dem CGB werden Lengths bei
  Power-Off/On gelöscht. Writes außer NR52 werden bei ausgeschalteter APU
  ignoriert (DMG-Length ausgenommen). NR52=1 allein startet keinen Kanal:
  erst ein NRx4-Trigger mit aktivem DAC startet ihn; der erste Ton kommt nach
  dem Trigger-Delay (CH1/CH2 +10/+8 Basistakte je 1-MHz-Phase, CH3 +6, CH4 0)
  bzw. bei CH3 erst mit dem ersten Fetch. DAC aus stoppt den Kanal sofort
  (Trigger mit DAC aus startet nicht), DAC an allein startet nicht; ein
  Kanal mit DAC an, aber ohne Trigger hängt digital auf 0 (analog +15 im
  Mischer) und liefert PCM 0. Der „Zombie-Modus“ ist kein „Kanal bleibt an,
  wenn NR52 aus ist“: NR52=0 stoppt und löscht die Kanäle; Zombie meint
  NRx2-Writes während der Wiedergabe (seit Runde 41 nur bei aktivem Kanal;
  ein Write auf einen ausgeschalteten Kanal ist ein normaler Register-Write),
  und ein Kanal bleibt bei Volume 0 bzw. 15 und laufender Hüllkurve (gestoppt)
  aktiv, solange die APU an ist.
- Runde 21 (`test_round21.cpp`, `apu_round21_test.gb`): Rechteck-Sweep mit
  Overflow schaltet CH1 ab (auch sofort beim Trigger); Hüllkurve im
  64-Hz-Takt verändert das Volumen; Wave-RAM liefert auf dem DMG im
  Fetch-Fenster das aktuelle Byte, außerhalb (und am Host) 0xFF, auf dem CGB
  an jeder Adresse das aktuelle Byte; Schreiben nur bei ausgeschaltetem CH3
  (auf dem DMG außerhalb des Fensters verworfen); NR52-Aus löscht NR10–NR51
  und stoppt alle Kanäle, das Wave-RAM bleibt erhalten; ein Save-State
  mitten im Ton lädt Frequenz, Timer, Hüllkurve, Sweep- und Wellenposition
  byteidentisch weiter.
- Runde 25 (`test_round25.cpp`, `apu_round25_test.gb`): Belegt und exakt
  nachgebildet: Envelope-Takt 64 Hz (Schritt 7), Periode 0 = 8, Trigger
  lädt Volumen/Timer/Richtung; Length 64/256/64 mit 256-Hz-Schritt
  0/2/4/6, Extra-Length-Clock und Trigger-Length-Quirk; Sweep 128 Hz
  (Schritt 2/6), Addition > 2047 schaltet CH1 ab, Subtraktion unterläuft
  nicht, individueller Schritt 0 prüft Overflow ohne Writeback, zweite
  Overflow-Prüfung nach Writeback, Pace 0 und Negate-Quirk; Frame-Sequencer
  512 Hz an der DIV-APU-Fallflanke (Length 256 Hz, Sweep 128 Hz, Envelope
  64 Hz) inkl. sofortiger Clock bei DIV-/STOP-Reset. Wave-Frequenz-Delay,
  Wave-RAM-Mapping und Retrigger-Korruption siehe oben. **Annahmen/Grenzen:**
  Zombie-Envelope-Writes auf CH1/CH2/CH4 folgen den Mesen-Regeln
  (dokumentierte Emulator-Konvention, nicht Hardware-vermessen); der
  Power-On-Frame-Sequencer-Quirk (CGB nächster Edge Step 7 / DMG ein
  übersprungener Edge) bleibt eine Näherung; Trigger-Timerecken sind für die
  getesteten Fälle belegt. **Runde 26 ersetzt die alten Annahmen:** Mesen-
  Zombie-Regeln jetzt exakt inkl. `value & 0xF8 == 0`; die damalige Annahme
  „WriteRegister auch bei ausgeschaltetem Kanal“ ist ab Runde 41 auf aktiv
  only korrigiert (Pan Docs/SameBoy); Power-On-Skip gilt für DMG und CGB mit
  Skip-Zähler 2 (inkl. Extra-Length-Clock); DAC-Off-Fade exakt 1024 Takte
  (Wert selbst bleibt Projektmodell, Quellen oben); echter 1-Pol-RC-LPF
  (DMG 33 kHz/CGB 24 kHz, Modellwerte mit Quellen/Unsicherheit oben) statt
  Box-Filter; VIN-Default 0 (schwebender Pin = Mittenpegel) statt 15;
  DAC-Offsets/Spanne DMG 2,2 V/3,0 V und CGB 2,33 V/0,82 V als Modell.
- Runde 38 (`test_round38.cpp`, acht neue ROMs nur in `build/roms`): Macht die
  APU in den belegbaren Punkten exakt und dokumentiert die Modellwerte.
  **Frame-Sequencer:** acht Schritte in Basistakten ab dem APU-Einschalten:
  DIV-APU-Flanke alle 8192 Basistakte (512 Hz; normal Bit 12, Doppeltempo
  Bit 13 = 2 Basistakte je M-Cycle), Length (256 Hz) bei Schritt 0/2/4/6,
  Sweep (128 Hz) bei 2/6, Envelope (64 Hz) bei 7; Power-On setzt die Phase
  auf Schritt 0, bei hohem DIV-APU-Bit wird der nächste Event übersprungen
  (Skip-Zähler 2→1 überspringt, 1→0 führt aus; der ausstehende Skip zählt
  als ungerader Schritt für Extra-Length und Trigger-Length). **Envelope:**
  Startphase/Richtung aus NRx2, Periode 0 = 8, Trigger setzt Volumen, Timer,
  Richtung und Stopp-Zustand zurück; eine mitten in der Zählung geänderte
  Periode lässt den laufenden Timer unverändert (Mesen-Modell,
  `env_timer` bleibt; nur die neue Periode gilt nach dem nächsten Ablauf).
  **Sweep:** Overflow (auch sofort beim Trigger und bei der zweiten Prüfung
  nach Writeback) schaltet CH1 ab und löscht `sweep_enabled`; Negate-Quirk
  (nach einer Subtraktionsrechnung mit gesetztem Negate schaltet eine
  Richtungsänderung auf Addieren den Kanal ab); Trigger mit leerem
  Sweep-Register (Frequenz 0, Shift 0, Pace 0) prüft nur und lässt den Kanal
  an; Pace 0 deaktiviert Iterationen sofort, erneutes Setzen lädt den Timer
  neu; im Doppeltempo läuft der Sweep in derselben Basistakt-Zeit (DIV doppelt
  so schnell). **Länge:** zählt nur bei gesetztem Length-Enable, Writes ins
  Length-Register ersetzen den laufenden Restwert (z. B. 40→1 schaltet beim
  nächsten Length-Schritt ab), Trigger mit Länge 0 lädt 64 (CH3 256) neu;
  Extra-Length-Clock und Trigger-Length-Quirk wie oben. **Wave:** Positionen
  0–3 (Position 0 spielt noch den alten Puffer, Position 1 = niedriges Nibble
  Byte 0, Position 2 = hohes Nibble Byte 1, Position 3 = niedriges Nibble
  Byte 1), Puffer bleibt über Trigger erhalten; DMG außerhalb des
  Fetch-Fensters 0xFF/Ignorieren, innerhalb aktuelles Byte; CGB leitet jeden
  Zugriff auf FF30–FF3F auf das aktuelle Byte um (Lesen und Schreiben);
  DMG-Retrigger-Korruption wie oben. **NR52/DAC:** Power-Off während
  Wiedergabe löscht NR10–NR51, stoppt alle Kanäle, lässt Wave-RAM stehen und
  ignoriert Writes/PCM; Power-On braucht einen Trigger mit DAC und liefert
  erst nach dem Trigger-Delay Ton; DAC ein/aus mit linearem 1024-Takt-Klick
  (`kDacFadeCycles`) und Hängezustand (DAC an, Kanal aus: PCM 0, analog +15).
  **Noise/NR43:** Divisor 0 = `8 << shift`, Shift 14/15 friert den LFSR
  (Ausgabe 0, Kanal bleibt an), LFSR wird bei Trigger auf 0 zurückgesetzt.
  **Read-Masken:** NRx4-Masken auf $BF korrigiert (siehe oben),
  `APU::channel_frequency()` ergänzt; Test-ROMs und Alt-Tests prüfen Sweep-
  Frequenzen über den Getter bzw. NR52-Status statt über NR14&7.
  **Offene Modellwerte (nicht am Silizium vermessen, Quellen in Klammern):**
  Trigger-Delays CH1/CH2 +10/+8 Basistakte (inaktiv) bzw. +6/+4 (aktiv) je
  nach 1-MHz-Phase (Mesen/SameBoy; Single-Speed-Phase 0 als Konvention),
  CH3-Trigger-Delay +6 (SameBoy/SameSuite), DAC-Fade 1024 Basistakte (Pan
  Docs nennt keine Zahl; SameBoy ~50 µs, Mesen 25000 Takte), LPF-Eckfrequenzen
  DMG 33 kHz/CGB 24 kHz, CGB-DAC-Spanne 820 mV/Offset 2330 mV, effektives
  DMG-Wellenfenster 1 Basistakt (`wave_window_ = 2` mit Dekrement im selben
  Tick), sofortige zweite Sweep-Overflow-Prüfung nach Writeback (Mesen),
  Envelope-Timer bleibt bei NRx2-Write unverändert (Mesen-Modell), PCM12/
  PCM34 ohne First-Step-Unterdrückung (liefern Duty×Volumen sofort; Pan Docs
  beschreibt „always output digital zero“ am Kanalanfang – Modellkonvention,
  damit `apu_round26_test.gb`/Audio-Hash 0xCC059381 stabil bleiben).
  Quellen: Pan Docs „Audio Registers“/„Audio Details“, gbdev Wiki „Gameboy
  sound hardware“, Mesen `GbApu.cpp`/`GbEnvelope`/`GbChannelDac.h`, SameBoy
  `Core/apu.c`. Save-State bleibt `GB27` v8/14316 Byte (keine neuen Felder).
- Runde 41 (`test_round41.cpp`, `tests/golden/round41_tone_3s.pcm`):
  Audio-Grenzfälle mit Quellen/Modellwerten im Abschnitt „Runde 41“:
  CH3-Wellen-RAM aktiv (DMG-Fenster vs. CGB-Umleitung), NR52 aus/ein mit
  Längenerhalt (DMG) bzw. Löschung (CGB), Sweep-Überlauf ohne
  Frequenz-Writeback, Hüllkurve bei Volumen 0, Zombie-NRx2-Writes nur bei
  aktivem Kanal (CH1/CH2/CH4), DAC-Fade-Start aus der Mischer-Sicht,
  Trigger mit DAC aus, Doppeltempo mit identischer Sekundenlänge und
  3-Sekunden-Golden-PCM (44100 Hz stereo int16, 132300 Frames, SHA256
  `bc5bcebbd7e15ea278e6947f21791c30f924c703f5e6312279e8560d0ad8665c`).
  Save-State unverändert GB27 v8/14316 Byte (keine neuen Felder).
- Stereo-Mixer (NR50/NR51), LPF-Ausgabe als 44,1-kHz-Samples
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
- Linkkabel-Timing im Kern: Ein interner Takt (8192 Hz = 512 T pro Bit;
  CGB-Schnelltakt 262144 Hz = 16 T pro Bit normal bzw. 524288 Hz = 8 T im
  Doppeltempo) verschiebt genau 8 Bits und setzt am Ende SC.7 zurück,
  protokolliert das Byte und löst den Serial-IRQ aus. Der gekoppelte Slave im
  Extern-Takt wird bei jedem Bit des Masters mitgetaktet (Vollduplex) und
  löst seinen IRQ im selben Takt aus. Getestet mit
  `round12_link_byte_timing_and_irq` (kein Abschluss vor 4096 T, exakt bei
  4096 T, SB-Tausch und IF-Bit auf beiden Kernen) sowie dem Interrupt-Echo-
  ROM `link_echo_master.gb`/`link_echo_slave.gb` (8 Bytes Senden/Empfangen in
  Schleife, IRQ-Handler prüft und armt neu).
- Runde 13/17 Linkkabel-Optionen: `Serial::set_cable_delay(ticks)` bzw.
  `GameBoy::set_serial_cable_delay(ticks)` verzögert die vom taktgebenden
  Port gesendeten Taktflanken in `Serial::tick()`-Einheiten. Low-Level
  (`Serial::connect`) ist der Default 0; `GameBoy::connect_serial()` und
  `connect_serial_ring()` setzen ohne explizite Vorgabe
  `Serial::kDefaultLinkDelay = 8` T-Cycles (zwei M-Cycles) auf beiden/
  allen Seiten. Dieser Wert ist eine geschätzte Kabel-/Logik-Latenz, keine
  Hardware-Messung, und kurz genug für den schnellsten CGB-Takt (16 T pro
  Bit). `set_serial_cable_delay(0)` setzt die Verzögerung explizit außer
  Kraft; die C-API `gb_set_serial_cable_delay` setzt denselben Schalter.
  (Das Frontend setzt seine eigene Option weiterhin explizit.) Bis zu 64
  Flanken sind gleichzeitig unterwegs. Taktflanken, die einen noch nicht
  scharfen Slave erreichen (SC.7 nicht gesetzt), werden bis zu einem Byte
  (8 Bits) gepuffert und beim Arming sofort abgearbeitet; ein 9. Takt wird
  verworfen. Dieses Puffern ist ein Modell (Hardware, Pan-Docs-Issue #398 und
  SameBoy ignorieren Flanken bei SC.7=0). Bei Intern-Takt-Auswahl (SC.0=1)
  werden externe Takte ignoriert und nicht gepuffert (Runde 40;
  SameBoy/libretro).
  `Serial::connect_ring()` / `GameBoy::connect_serial_ring()` koppelt 3–4
  Kerne in einem Ring: Port i sendet an (i+1) mod N und empfängt von
  (i+N−1) mod N; ein Port liefert den internen Takt, die übrigen stehen
  auf Extern-Takt.
- CGB-Schnelltakt mit DMG-Partner nach Pan Docs: 262144 Hz (SC.1 = 1,
  Normalgeschwindigkeit) liegt unter der dokumentierten DMG-Grenze von
  500 kHz für externe Takte und tauscht Bytes korrekt mit einem DMG-Slave
  (SC.1 liest auf DMG fest 1, Schreibzugriffe ändern ihn nicht). 524288 Hz
  (Schnelltakt im CGB-Doppeltempo) überschreitet die 500-kHz-Grenze: in
  diesem einen Fall wird der DMG-Partner nicht getaktet, bleibt auf
  Extern-Takt wartend und der CGB-Master liest 0xFF. Neue Runde-13-ROMs
  `link_echo_cgb_master.gb`/`link_echo_cgb_slave.gb` schalten beide CGB-
  Kerne per KEY1/STOP ins Doppeltempo und tauschen 8 Bytes interrupt-
  gesteuert mit CGB-Schnelltakt (SC = 0x83/0x80, 524288 Hz) aus.
- Runde 20 Link-Stream: `link_stream_master.gb` und `link_stream_slave.gb`
  (DMG, LCD aus, Serial-IRQ-HALT-Schleife, vollduplex Sequenz Master
  `0x40+0x1D*k`, Slave `0x9E+0x3B*k`, Zähler/Fehlerbyte/last RX in
  `0xC000–0xC006`) tauschen über `connect_serial_ring()` 60 Frames lang
  Byte für Byte; der Test läuft beide Kerne lockstep über
  `step_instruction()` bis 60 × 70224 T-Cycles und prüft an einem sauberen
  Transfer-Checkpoint mindestens 500 Bytes sowie jedes gesendete/empfangene
  Paar bitgenau (Capture-Callbacks). `Serial::line_out_bit()` liefert das
  Ausgangsbit auch für Flanken, die noch im `inflight_`-Puffer liegen;
  Ring- und Peer-Pfad lesen es statt nur `SB.7`, wodurch auch der
  Frame-step-Aufruf (`run_frame()` je Kern) bitgenau bleibt. Versatz 0 T
  und Default 8 T sowie Taktpolarität mit vertauschten Rollen (A extern,
  B intern) werden geprüft; schaltet ein Partner mitten im Transfer ab,
  behält der verbleibende Kern die bis dahin geschobenen Bits in SB und
  schließt nach erneutem Verbinden bzw. SC-Neustart korrekt ab.
- Runde 31 Link im Doppeltempo: Die 8-T-Cycle-Verzögerung
  (`Serial::kDefaultLinkDelay`) gilt auch bei CGB-Schnelltakt im Doppeltempo
  (16 CPU-T pro Bit = 4 M-Cycles; 8 T = 2 M-Cycles = halbes Bit). Getestet
  sind volle Übertragung beider Seiten im Doppeltempo (Master nach 32
  M-Cycles fertig, Slave mit letzter verzögerter Flanke einen M-Cycle
  später), Skew-Delays 0–20 T, Taktwechsel beider oder nur des Masters
  mitten im Byte während der STOP-Pause sowie Partner-Disconnect: der Master
  beendet mit den schon empfangenen Nullbits und `$FF`-Einschub (0x3F), der
  Slave bleibt mit SC.7=1 aktiv und empfängt keine weiteren Flanken.
- Runde 40 Link-Grenzfälle (`test_round40.cpp`, 9 Tests, 31608 Checks;
  ROMs `link_double_round40_master/slave.gb`, `link_sc_round40_test.gb`,
  `link_stop_round40_master/slave.gb`): Die Doppeltempo-Matrix (langsam/
  schnell × normal/doppelt × Kabel-Skew 0/8 T) prüft SB an jedem Takt Bit für
  Bit und die reale Bitdauer in Basistakte: 512/16/256/8 Dots = 8192/262144/
  16384/524288 Hz; der Slave schließt mit 8 T Versatz einen M-Cycle später
  (bei 524288 Hz: halbes Bit = 2 M-Cycles). Rollentausch mitten im Byte
  (3 Bits gelaufen, SC 0x80/0x83 getauscht, noch 5 Bit) liefert beide
  Originalbytes; der letzte verzögerte Edge kommt zwei Lockstep-Ticks nach
  dem Abschluss des neuen Masters (der neue Slave tickt zuerst). SC-Bits:
  Bits 6..2 lesen 1, DMG Bit 1 fest 1, CGB Bit 1 schreibbar, Bit 7 Enable
  auto-clear, Bit 0 Takt; Abbruch mitten im Byte lässt SB-Teilstände stehen,
  kein Log/IRQ; externe Takte am ungearmten Port werden maximal 8 gepuffert,
  der 9. wird verworfen, es gibt keine Overflow-/Fehlerbits (Pan Docs/gbctr).
  Trennen/Wiederverbinden mitten im Byte: aligned (Delay 0/8, alle Flanken
  zugestellt) tauscht die Restbits korrekt; geht die dritte Inflight-Flanke
  verloren, liest der Master ein dupliziertes Bit (0x4D statt 0x5A) und der
  Slave bleibt mit 7 Bits (0x45) hängen; ein neuer Partner mitten im Byte
  erhält nur die Restbits (4 Bits, bleibt armed) – Abbruch/Neustart ist
  sauber. Gleichzeitiger Start zweier Intern-Takt-Master: beide empfangen
  0xFF, jeder beendet in seinem eigenen Takt (auch 5 T versetzt und im
  Doppeltempo), es bleiben keine gepufferten Flanken, der nächste
  Extern-Transfer läuft unverfälscht (Modell wie SameBoy/libretro; die alte
  Runde-37-Pufferung entfällt). HALT-Partner: Serial läuft weiter, IF weckt
  HALT mit IME=0 erst im Folge-Step (nächster Befehl führt aus). Low-Power-
  STOP: der interne Serial-Takt friert ein (Master-Transfer pausiert, nach
  Joypad-Wake Rest 4088 T = 1022 M-Cycles), ein Slave im STOP mit externem
  Takt empfängt weiter, setzt IF und bleibt bis zur Joypad-Flanke im STOP
  (Nintendo-Handbuch S. 23 „all operation is halted except that of the SIO
  external clock“; SameBoy `timers_run`/`GB_serial_set_data_bit`); die
  Speed-Switch-Pause (`stop_wait`) lässt den Serial-Takt normal laufen.
  Kabel-Delay 8 T bleibt explizite Schätzung/Modell (keine Quelle für
  T-Cycle-Propagation; Pan Docs nennt nur 20 µs Pull-up nach Disconnect),
  Flanken-Pufferung vor dem Arming und das 0xFF-Verhalten beider Master sind
  Modellwerte.
- Joypad: P1-Bits 4/5 (Richtung/Aktion), alle 8 Tasten, Joypad-IRQ bei
  fallender Flanke einer ausgewählten Leitung.

### Cartridges
- Header-Parsing: Titel (15 Zeichen bei CGB-Flag), CGB-Flag (0x80 = CGB
  enhanced, 0xC0 = CGB only), Typ, ROM-/RAM-Größe, Version,
  Header-Checksumme (geprüft, nicht erzwungen).
- Erkannt und unterstützt: ROM-only (0x00, 0x08, 0x09), MBC1
  (0x01–0x03), MBC2 (0x05, 0x06), MBC3 mit/ohne RTC (0x0F–0x13) inkl.
  MBC30-Erkennung, MBC5
  mit/ohne Rumble (0x19–0x1E), MBC6 (0x20), MBC7 (0x22), HuC1 (0xFF),
  HuC3 (0xFE), MMM01 (0x0B–0x0D), TAMA5 (0xFD) und Game Boy Camera (0xFC).
  Bewusst nicht unterstützt und mit Fehlermeldung (inkl. Cart-Typ in Hex)
  abgelehnt: sonstige unbekannte Typen.
- Header-Validierung beim Laden: ROM-Größen aus dem Header-Code 0x00–0x08
  (32 KiB–8 MiB) und 0x52/0x53/0x54 (72/80/96 Bänke = 1,125/1,25/1,5 MiB,
  nicht auf Zweierpotenz gerundet); RAM-Codes 0x00–0x06 (0/2/8/16/32/64/128 KiB,
  0x06 = 16 KiB). Falsch deklarierte Größen: RAM-fähige Typen mit Code 0x00
  erhalten 8 KiB, Nicht-RAM-Typen ignorieren einen RAM-Code und legen keinen
  RAM an, MBC2 hat immer die festen 512 Byte. Ungültige Codes, ROM- oder
  RAM-Größen über dem Mapper-Limit und RAM-Codes außerhalb 0x00–0x06 werden
  mit klarer Fehlermeldung abgelehnt (Laden schlägt fehl, der Core bleibt
  entladen); die Meldung nennt Code, Größe und Mapper.
- Mapper-Limits: ROM-only max. 32 KiB ROM/8 KiB RAM; MBC1 max. 2 MiB
  (128 Bänke)/32 KiB RAM, ab 1 MiB ROM nur 8 KiB RAM; MBC2 max. 256 KiB
  (16 Bänke) + fest 512 Byte RAM;   MBC3 max. 2 MiB/32 KiB RAM;   MBC30 max. 4 MiB
  (256 Bänke)/64 KiB RAM (8 Bänke);   MBC5 max.
  8 MiB (512 Bänke)/128 KiB RAM, Rumble-Typen max. 64 KiB RAM; MBC6 max.
  1 MiB (64 Bänke) ROM/32 KiB RAM (4×8 KiB) plus 1 MiB Flash und 256 B
  Hidden; MBC7 max.
  2 MiB (128 Bänke)/0 Byte Cart-RAM; HuC1/HuC3 max. 2 MiB (128 Bänke)/
  32 KiB RAM; MMM01 max. 1 MiB (64 Bänke)/32 KiB RAM; TAMA5 max. 512 KiB
  (32 Bänke)/0 Byte Cart-RAM (32 Byte interne Memory); Camera max. 1 MiB
  (64 Bänke)/128 KiB RAM. Kürzere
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
- MBC1-Multicart: erkennt zwei Varianten im 1-MiB-Bild (64 Bänke).
  MBC1M mit vier 256-KiB-Slots: Slots 0 und 1 (Bänke 0 und 0x10) müssen eine
  gültige Header-Checksumme und dieselben 48 Logo-/Signatur-Bytes
  (0x104–0x133) tragen, die nicht komplett 0x00/0xFF sein dürfen; Slots 2
  und 3 (Bänke 0x20/0x30) müssen entweder denselben gültigen Header oder
  einen komplett auf 0xFF gelöschten Headerbereich 0x100–0x14F haben.
  Zwei-512-KiB-Variante: gültige Header/Logo in Bank 0 und Bank 0x20 sowie
  unterschiedliche Low-Hälften ab 0x80000. Gespiegelte Overdumps werden in
  beiden Fällen abgelehnt. `mbc1_multicart_variant()` /
  `gb_mbc1_multicart_variant()` liefert 0/4/2 (aus/ vier 256 KiB/ zwei
  512 KiB). MBC1M: BANK1 nur 4 Bit, BANK2 auf Bits 4–5, Low-Fenster im Mode 1
  BANK2<<4, max. 8 KiB RAM; Zwei-512-KiB: Standard-MBC1-Banking (BANK1
  5 Bit, BANK2 auf Bits 5–6), max. 8 KiB RAM.   Die Bank-0-Regel gilt in Mode 0 und Mode 1 und in beiden Varianten und
  benutzt die effektiven Bank-Bits: Bei MBC1M wird Bit 4 von BANK1 ignoriert,
  daher zählt 0x10 als Low-Wert 0 und wird auf Bank 1 im aktuellen Slot
  abgebildet (0x10 → 0x11, 0x1F mit Low-Bits 0x0F bleibt 0x3F). Die
  Bank-0-Abbildung ist für alle vier Kombinationen (Mode 0/1 × BANK2 0/1)
  geprüft. Sonst bleibt es beim normalen MBC1-Banking. Der neue
  MBC1M-Test-ROM nutzt echte Bankwechsel in Mode 0/1 (Code läuft aus WRAM).
- MBC1-Multicart-Variante und 4-MBit-Modus sind nicht Teil des Save-State-
  Flags: die Erkennung läuft beim Laden deterministisch aus dem ROM.
- MBC3: 7-Bit-ROM-Bank (0 → 1), RAM-Bank 0–7 (maskiert) oder RTC-Register
  0x08–0x0C, RAM/RTC-Enable, Latch auf der 0→1-Flanke von Bit 0 des
  0x6000-Registers (andere Bits und ein wiederholtes 1 lösen nicht aus).
  RTC mit injizierbarer Zeitquelle (Tests), Sekunden/Minuten/Stunden,
  9-Bit-Tageszähler, Halt-Bit, Carry-Bit und 512-Tage-Überlauf (Tag 511 +
  1 Tag → Tag 0 + Carry); Latch kopiert die Zeit in die Leseregister,
  Schreiben setzt die Uhr. Save-States synchronisieren eine laufende Uhr
  vor dem Speichern und zählen nach dem Laden ab dem Ladepunkt weiter.
- MBC30 (Header-Typ bleibt 0x10/0x12/0x13 mit MBC3-Verhalten): Die
  belastbare Regel nutzt die beiden MBC30-only-Fähigkeiten (SameBoy
  `Core/mbc.c`: MBC3 + (`rom_size > 0x200000` || `mbc_ram_size > 0x8000`);
  Pan Docs/gbdev: MBC3-RAM max. 32 KiB, MBC30-RAM 64 KiB): MBC3+RAM-Typ
  0x10/0x12/0x13, **vollständiges Bild** (Datei ≥ deklarierte Größe) UND
  (deklarierter ROM >2 MiB ODER RAM-Code 0x05 = 64 KiB; die frühere
  ≥1-MiB-Hürde für 0x05 ist gestrichen). RAM-Code 0x04 (128 KiB) ist keine
  gültige MBC3/MBC30-Größe und wird abgelehnt, nicht mehr auf 64 KiB
  gekappt. 8-Bit-ROM-Bank (0 → 1, 256 Bänke), 8 RAM-Bänke (64 KiB),
  RTC-Selektoren 0x08–0x0C wie MBC3; Mapper-ID 13 in C-API/Debug und
  `tools/compat.mjs`. **Restunsicherheit, aus dem Header nicht auflösbar:**
  Flashcarts/Homebrew mit MBC3-Typ und >2 MiB ROM oder 64 KiB RAM werden
  als MBC30 erkannt, obwohl die Platine ein einfacher MBC3 sein könnte; ein
  MBC30 mit ≤2 MiB ROM und ≤32 KiB RAM bleibt MBC3. `mbc30_test.gb` (4 MiB,
  RAM-Code 0x05) prüft Bank 0x80/0xFF, alle 8 RAM-Bänke und die RTC-Auswahl;
  `mbc30_crystal_test.gb` (2 MiB, RAM-Code 0x05) und `mbc3_guard_test.gb`
  (2 MiB, RAM-Code 0x03) prüfen die Grenze.
- MBC5: 9-Bit-ROM-Bank (0x2000–0x2FFF = Low 8 Bit, 0x3000–0x3FFF nur
  Bit 0 = Bit 8), Bank 0 im oberen Bereich erlaubt; Low-Fenster bleibt fest
  auf Bank 0; 4-Bit-RAM-Bank (0x4000–0x5FFF, maskiert auf vorhandene Bänke).
  ROM-Bank-Register (0x2000–0x2FFF/0x3000–0x3FFF) und Rumble-/RAM-Bank-
  Register (0x4000–0x5FFF) sind getrennt: Ein Write auf 0x2000–0x3FFF
  ändert den Motor nicht, Bit 3 des RAM-Bank-Registers gehört nicht zur
  9-Bit-ROM-Bank (das prüft `mbc5_round21_test.gb` mit Typ 0x1E über echte
  ROM- und RAM-Bankwechsel und Motor an/aus). Rumble-Register: Bei
  Rumble-Typen (0x1C–0x1E) ist Bit 3 des RAM-Bank-Registers das Motor-Bit; `ram_bank_` speichert weiterhin die rohen 4 Bit,
  `ram_bank_selected()` maskiert auf 7 Bit (8 RAM-Bänke = max. 64 KiB),
  bei Nicht-Rumble-Typen auf 15 (16 Bänke = 128 KiB). Rumble-Ausgabe:
  `Cartridge::rumble_active()` / `GameBoy::rumble_active()` liefern den
  Motorzustand, bei jedem Wechsel feuert ein optionaler Callback
  (`set_rumble_callback`, C-API `gb_set_rumble_callback` mit User-Pointer,
  WASM-Export). Zusätzlich zählt `Cartridge::rumble_event_count()` /
  `GameBoy::rumble_event_count()` (C-API `gb_rumble_events(core)`, WASM-Export
  `_gb_rumble_events`) jeden echten Ausgangswechsel monoton: Guest-Writes,
  das Motor-Aus beim Entladen/Wechseln der Cartridge (`unload()`) und ein
  echter Ausgangswechsel beim Save-State-Laden; ein Write mit gleichem Pegel
  erzeugt kein Ereignis. Das Frontend kann den Zähler zusammen mit
  `gb_rumble_active()` pollen oder den Callback nutzen. Bei Nicht-Rumble-Typen
  bleibt Bit 3 ein normales RAM-Bank-Bit ohne Rumble. Der Motorzustand liegt
  in einem eigenen Feld `mbc5_rumble_` und wird im Save-State (Version 5) für
  MBC5-Rumble-Carts als zusätzliches Byte angehängt; alte v5-States ohne
  dieses Byte werden über Bit 3 des gespeicherten RAM-Bankwerts geladen. Der
  Ereigniszähler ist ein eigenes 4-Byte-Feld am Ende des v5-Bodys (siehe
  Save-States). Nach erfolgreichem `load_state` meldet der Core den
  wiederhergestellten Motorzustand über den Rumble-Callback. MBC7-Rumble ist
  im MBC7-Eintrag beschrieben.
- MBC7 (Typ 0x22, weitgehend implementiert, teils geschätzt): 7-Bit-ROM-Bank (128 Bänke, Bank 0 erlaubt),
  16-Bank-Registerfenster A000–AFFF statt Cart-RAM (`ram_bytes = 0`),
  freigeschaltet nur wenn 0x0000 = 0x0A und 0x4000 Bit 6/3-Muster 0x40
  bzw. 0x48 geschrieben wurde (Maske 0xF7); ein Schließen von Gate 1 (Wert
  ungleich 0x0A) setzt auch Gate 2 zurück. Beschleunigungssensor: Register
  0 (0x55) löscht X/Y auf 0x8000 und das Latch-Flag, Register 1 (0xAA)
  latcht einmalig bis zum nächsten Clear über einen Host-Callback
  (`set_accelerometer_callback`/`gb_set_accelerometer_callback`, liefert
  rohe 16-Bit-X/Y; ohne Callback gelten die gespeicherten Werte, Default
  Neutral 0x81D0, Setter `set_accelerometer_values`/`gb_set_mbc7_accel`);
  Getter `mbc7_accel_x()/y()` liefern die gelatchten Werte, Register 2–5
  X/Y Low/High, 6 = 0x00, 7 = 0xFF. Rumble: Bit 3 in 0x4000 treibt den
  Motor (`rumble_active()`, Callback bei Wechseln, MBC7-Rumble-Bit).
  Runde 22 ergänzt ein Tilt-Modell: `set_tilt_neutral`, `calibrate_tilt`,
  `set_tilt_target(dx,dy)`, `set_tilt_rate_q16` (Default 32/65536 Raw pro
  M-Cycle = 1 Raw/2048 M-Cycles), `tick_tilt`/`Cartridge::tick` slewte
  Q16-Positionen mit Clamp auf 0x0000–0xFFFF; Latch zählt nur bei
  geändertem X/Y (`tilt_event_count()`), Callback mit X/Y
  (`set_tilt_callback`, C-API `gb_set_tilt_callback`/`gb_tilt_events`),
  Legacy-Werte via `set_accelerometer_values` deaktivieren das Modell.
  Runde 23 ergänzt die belegbare Skala: `set_tilt_acceleration_mg(int32_t
  x_mg, int32_t y_mg)` (C-API `gb_set_tilt_acceleration_mg`) rechnet mit
  `kTiltCountsPerG = 0x70` und `Delta = round(mg*112/1000)` symmetrisch
  gerundet; positives X/Y erhöht den Rohwert (Pan Docs: X höher = links,
  Y höher = oben). Latch-Protokoll: 0x55 Clear → 0x8000, 0xAA latcht
  einmalig bis zum nächsten Clear. **Näherung bleiben:** Slew/Clamp ohne
  echte Beschleunigungs-/Federungs-/Rausch- oder Achsenkopplungsphysik und
  die 1–2-ms-Latch-Verzögerung (der Latch wirkt sofort).
  EEPROM 93C56: 128×16 Bit, Pins in 0xA080 (Bit 7 CS, Bit 6 CLK, Bit 1 DI,
  Bit 0 DO; Lesen `0x3C | (pins & 0xC2) | DO`, DO im Leerlauf 1), Takt auf
  steigender CLK-Flanke, 11-Bit-Kommando (Start, 2-Bit-Opcode, Dummy/Sub,
  7-Bit-Adresse) und 16 Datenbits MSB-first. Implementiert: READ (`10`,
  mit Dummy-0 und Sequential Read inkl. Adress-Inkrement), WRITE (`01`),
  ERASE (`11`), EWEN (`0011`), EWDS (`0000`), ERAL (`0010`), WRAL (`0001` +
  16 Datenbits); Schreiben/Erase nur mit EWEN. Register 9–F und B000–BFFF
  liefern 0xFF. Header setzt Rumble/Batterie/RAM-Flags, Mapper-ID 6,
  Debug-Bit 9 und Debug-Wort `[11]` = X | Y<<16. **Geschätzt/unbestätigt
  (nicht Pan Docs):** Bank-0-Abbildung im High-Fenster (Pan Docs nennt sie
  unbestätigt), Rumble-Bit 3 in 0x4000 (Pan Docs nennt es nicht; Header-Typ
  0x22/Community), Enable2-Muster außer 0x40/0x48 (Maske 0xF7), sofortige
  EEPROM-/Erase-Timings ohne Busy-Phase; der Sensor liefert nur Host-Werte.
- MBC6 (Typ 0x20, weitgehend implementiert, Flash-Timing geschätzt): 64 ROM-Bänke (1 MiB, 8 KiB-Bänke, 7-Bit-
  Register), zwei unabhängige 8 KiB-Fenster 0x4000–0x5FFF (A) und
  0x6000–0x7FFF (B), je Bank-A/B-Register (0x1400–0x27FF bzw.
  0x3000–0x37FF) und Flash-Select (0x2800–0x2FFF bzw. 0x3800–0x3FFF,
  Bit 3 = Flash statt ROM). Flash: 1 MiB als zwei 512-KiB-Chips (8×128-KiB-
  Sektoren), Freigabe über 0x0C00 Bit 0, `/WP` über 0x1000 Bit 0 (nötig für
  Schreiben in Sektor 0 und Hidden; Sektoren 1–7 sind ohne /WP schreibbar).
  RAM: 32 KiB (4×8 KiB) als 8×4-KiB-Seiten, Freigabe 0x0000 Low-Nibble
  0x0A, Bank A 0x0400–0x07FF für 0xA000–0xAFFF, Bank B 0x0800–0x0BFF
  für 0xB000–0xBFFF (je 3 Bit, 4 KiB). Flash-Kommandos sind bankgenau
  qualifiziert (Pan Docs): Unlock 0xAA bei Flash-Offset 0x5555 = Bank 2
  (CPU 0x5555/0x7555) und 0x55 bei Flash-Offset 0x2AAA = Bank 1
  (CPU 0x4AAA/0x6AAA), Kommando bei 0x5555; 0xF0 Reset, 0x90 ID (C2 81),
  0xA0 128-Byte-Page-Programmierung mit Extra-Commit-Write und AND-Semantik,
  0x80/0x30 Sektor-Erase, 0x80/0x10 Chip-Erase, 0x60-Präfix für 0x20/0x40
  Protect/Unprotect Sektor 0, 0x77 Hidden-Read, 0xE0 Hidden-Programm
  (2×128 Byte) und 0x04 Hidden-Erase; Status 0x80 | (Sektor-0-Protect ?
  0x02 : 0) wird auch im Page-Programm- und Hidden-Programm-Modus geliefert.
  **Geschätzt:** Programmieren/Erase wirkt sofort (keine echten Busy-/
  Timeout-Bits, keine CFI-/JEDEC-Feinmodi, kein Lock anderer Sektoren,
  keine Spannungs-/Timing-Nachbildung); nicht an Hardware gemessen.
  Hidden-Block: 256 Byte. Save-Datei: 32 KiB RAM + 1 MiB Flash + 256 B
  Hidden + 1 Byte Protect-Flag (1.081.601 Byte); Save-State enthält
  Register, Flash-Modi inkl. Programmpuffer, Hidden und Flash. Header setzt
  RAM/Batterie, Mapper-ID 12, Debug-Bits 12–14 in `[10]` (Flash aktiv,
  `/WP`/Schreibfreigabe, Sektor-0-Protect).
- HuC1 (Typ 0xFF): Low-Fenster 0x0000–0x3FFF fest auf ROM-Bank 0; High-Fenster
  mit 6-Bit-BANK1 (0x2000–0x3FFF, Maske 0x3F, Bank 0 ist selektierbar, keine
  0→1-Regel). 0x4000–0x5FFF wählt die RAM-Bank (2 Bit, 4 Bänke = 32 KiB) und
  wird nicht von einem Mode-Bit beeinflusst; 0x6000–0x7FFF wird ignoriert.
  Cart-RAM ist immer zugänglich (kein RAM-Enable-Gate). Schreibzugriff auf
  0x0000–0x1FFF mit Low-Nibble 0x0E schaltet den IR-Stub ein, jeder andere
  Wert schaltet zurück in den RAM-Modus. IR-Fenster ist wie beim HuC1 der
  Bereich A000–BFFF (Abweichung zum Wunsch „FFxx“: HuC1 hat kein
  FFxx-Register; Register-Port liegt im Cart-RAM-Fenster): Lesen liefert
  `0xC0 | Empfängerlicht`, Schreiben setzt Bit 0 = LED. Zustand
  (`huc1_ir_mode/led/light`, Setter für das Empfängerlicht) steckt im
  Save-State; Sender sendet keine echten IR-Impulse. Die Erkennung läuft
  über Cart-Typ 0xFF; `huc1_round21_test.gb` prüft 128 KiB mit Bankwechsel
  2/0/3, 32 KiB RAM in den Bänken 0/2/3/1 und den IR-Modus mit LED/Licht.
  **Geschätzt:** exakte
  IR-Bitdecodierung (nur Low-Nibble 0x0E, LED-Bit 0, Licht-Bit 0),
  eventuelle obere Bank-Bits/Spiegelungen und das Ignorieren von 0x6000
  stammen aus Pan Docs/Community-Wissen, nicht aus Hardware-Messungen.
- HuC3 (Typ 0xFE): 7-Bit-ROM-Bank (Bank 0 erlaubt), 4-Bit-RAM-Bank
  (32 KiB), Mode-Register in 0x0000–0x1FFF: 0x00 Read-only-RAM,
  0x0A Read/Write-RAM, 0x0B Command-Write (Mailbox: High-Nibble 0–7 =
  Kommando, Low-Nibble = Argument), 0x0C Result-Read (`0x80 | cmd<<4 |
  result`), 0x0D Semaphore (Read 0xF1 = bereit, Write mit Bit 0 = 0 führt
  das Kommando aus), 0x0E IR-Stub (`0xC0 | Licht`, Write Bit 0 = LED).
  Kommandos: 0/1 Register lesen (mit/ohne Index-Inkrement), 2/3 Register
  schreiben (mit/ohne Inkrement), 4/5 Index Low/High setzen, 6 Argument 0
  Zeit latcht, Argument 1 setzt die Zeit aus den Registern 0–5, Argument 2
  Status = 1. RTC wie MBC3 aus der Host-Zeit (injizierbare Zeitquelle):
  12-Bit-Minuten/Tag und 12-Bit-Tage binär in Registern 0–5, Modulo
  4096 Tage × 1440 Minuten; Latch/Setzen nutzt die gehostete Uhr. Runde 22
  ergänzt die Status-/Handshake-Folge (Kommando 0x62: vor Ausführung 0,
  danach 1 und erneut 1) und die IR-Kopplung zweier HuC3-Kerne:
  `connect_huc3_ir(other)`/`disconnect_huc3_ir()`, Mode 0x0E (Write Bit 0
  treibt die LED, Read liefert `0x80 | ((cmd&7)<<4) | (result&0x0C) |
  (light?1:0)`), Empfängerlicht kommt vom Peer-LED in `Cartridge::tick()`,
  eigenes LED bleibt unsichtbar; `huc3_ir_led()/huc3_ir_light()/
  huc3_ir_event_count()` und C-API `gb_huc3_ir_connect/_disconnect/_light/
  _events`. Runde 23 korrigiert Mode E: Bit 7 = 1, Bits 6–4 = `cmd&7`,
  Bits 3–2 = `result&0x0C` (mit Mode C geteilt, gemeinsame Maske `0x7C`),
  Bit 1 immer 0, Bit 0 = Empfängerlicht; das eigene LED ist im Licht nie
  sichtbar. Ohne Peer bleibt das Host-Licht (`set_huc3_ir_light`) nutzbar;
  MBC5-Rumble bleibt unberührt. **Näherung bleibt:** logische
  Lichtkopplung ohne Träger-/Impuls-Timing und ohne analoges Signal.
- MMM01 (Typ 0x0B–0x0D, bis 1 MiB/64 Bänke, 32 KiB RAM): Header wird im
  Footer-Block `(Größe − 0x8000) + 0x100` erkannt (Footer-Typ 0x0B–0x0D
  und gültige Checksumme); ohne Mapping zeigen beide Fenster den letzten
  32-KiB-Block (Bänke `n−2`/`n−1`). Register sind über `addr & 0xF000`
  gespiegelt, Daten `& 0x7F`: 0x0000 Maske Bits 5–4 + Mapping-Enable Bit 6
  (+ RAM-Enable Low-Nibble 0x0A), 0x2000 Bank-Low 5 Bit (+ Bank-Mid Bits
  6–5 vorm Mapping), 0x4000 RAM-Low 2 Bit (+ RAM-High Bits 3–2, Bank-High
  Bits 5–4, WE-Disable Bit 6 vorm Mapping), 0x6000 Mode Bit 0 (+ Game-Maske
  Bits 5–2, Mux Bit 6 vorm Mapping). Die RAM-Maske (0x0000 Bits 5–4) lässt
  maskierte RAM-Bank-Low-Bits beim Schreiben unverändert; Mode 0 sperrt die
  unmaskierten Low-Bits (nur maskierte Low-Bits wirken, RAM-High bleibt).
  Der Mode-Write-Lock (WE-Disable Bit 6) friert das Mode-Register ein.
  Nach dem Mapping sind Bank-High/Mid, Masken, Mux und WE-Disable gesperrt.
  High-Fenster nutzt die Bank-0→1-Regel (Low-Bits außerhalb der Maske = 0
  → Bank | 1). Images über 1 MiB werden mit MMM01-Fehlermeldung abgelehnt;
  der Mux-Modus wird nur gespeichert, nicht modelliert. **Grundverhalten
  (Erkennung, Mapping, Banken, RAM, Modus, Masken) aus Pan Docs; Mux,
  exakte unmapped Sonderfälle und >1 MiB sind Grenzen.**
- TAMA5 (Typ 0xFD, Erkennung + Grundgerüst ohne volles EEPROM; **nicht in Pan Docs, alles aus Community-WIP abgeleitet und geschätzt**): Ports A000 (Daten)
  und A001 (Registerwahl), dekodiert über `addr & 0xC001` (A100/A101 usw.
  spiegeln), High-Nibble immer `0xF`, Status-Register 0x0A = 0xF1 (ready),
  Register-Read liefert `0xF0 | reg`. Register: 0/1 ROM-Bank (4 Bit low +
  1 Bit high = 5 Bit, 512 KiB), 4/5 Data-In, 6 Kommando/Adresse, 7 Trigger,
  C/D Data-Out. Modes über Register 6/7: 0 schreibt und 1 liest die
  32-Byte-Volume-Memory, 2 führt MCU-Kommandos aus (0x40/0x41 Timer aus/an,
  0x44 Minuten setzen, 0x45 Stunden setzen, 0x46/0x47 Minuten/Stunden BCD
  lesen, 0x50/0x51 Alarm aus/an), Mode 4 (`cmd_high == 0x08`) ist der
  transparente TC8521AM-RTC-Zugriff (Register 4 = RTC-Register, 5 = Wert,
  7 = Operation: Bit 0 lesen, Bits 2–1 Page 0 Timer / 1 Alarm / 2–3 freies
  RAM). Timer-Nibbles 0–12 werden aus der Host-UTC-Zeit (2000+) berechnet:
  Sekunden/Minuten/Stunden/Wochentag/Tag/Monat/Jahr in BCD-Nibbles;
  Schreiben setzt die Uhr. Unbekannte Modes (3, 5–7) und unbekannte
  MCU-Kommandos werden gezählt (`tama5_rejections`, `tama5_last_rejected`)
  und klar abgelehnt; kein vollständiger EEPROM-Support. Runde 22 schärft
  Timer/Alarm: 0x40 friert das RTC ein (keine Host-Zeit nach Stop), 0x41
  startet ab jetzt neu (gestoppte Zeit wird nicht nachgezählt), 0x50/0x51
  schalten das Alarm-Flag; `tama5_timer_enabled()/tama5_alarm_enabled()`,
  C-API `gb_tama5_timer_enabled/gb_tama5_alarm_enabled`. Der Stop-Zustand
  steckt im bestehenden v5-Cart-Block, das Flag überlebt Save/Load; beim
  Laden wird gestoppte Zeit nicht addiert. Nicht an Hardware
  geprüft; die Erkennung verhindert nur, dass solche Module als kaputt
  gemeldet werden.
- Game Boy Camera (Typ 0xFC, Grundgerüst): 6-Bit-ROM-Bank (64 Bänke,
  1 MiB, Bank 0 erlaubt), 16 RAM-Bänke (128 KiB), Bank-Register 0x4000:
  Low-4-Bit = RAM-Bank, Bit 4 = Camera-Registerfenster A000–BFFF (alle
  0x80 gespiegelt, Register 0x00–0x35). A000 ist lesbar/schreibbar
  (Bits 2–1 gespeichert, Bit 0 = busy), A001–0x35 sind write-only und lesen
  0; Offsets > 0x35 werden gezählt (`camera_rejections`,
  `camera_last_rejected`) und ignoriert. RAM-Lesen geht ohne RAM-Enable,
  Schreiben braucht es; während eines Captures liefern alle SRAM-Bänke 0x00
  und Schreibzugriffe werden verworfen. Capture-Start: Write A000 Bit 0 = 1
  (latcht die Register), Dauer `32446 + (N?0:512) + 16*exposure` M-Cycles
  (N = Bit 7 von Register 1, Exposure = Register 2/3); Bit 0 = 0 pausiert,
  erneutes Starten setzt die restlichen Zyklen fort. `Cartridge::tick()`
  (aufgerufen pro M-Cycle aus `GameBoy::tick()`) zählt herunter; fertige
  Captures rufen den Mock-Bild-Callback (`set_camera_image_callback`,
  128×112 Pixel-Level 0–3, Default deterministisches Gitter) und schreiben
  16×14 2-bpp-Tiles (3584 Byte) nach SRAM Bank 0 ab Offset 0x100. Runde 22 modelliert zusätzlich das Sensor-Schieberegister: 8 Register ×
  11 Bit (A005→reg0, A001→reg1, A002/A003→reg2/3, P/M aus A000→reg4/5,
  X=1→reg6, A004→reg7), ein Bit pro zwei M-Cycles (88 Bit in 176
  M-Cycles; Pause friert den Stand ein); P/M 00→P=0/M=1, 01→P=1/M=0,
  10/11→P=1/M=2; A004 Bit 3 invertiert das Bild. Die Threshold-Matrix
  A006–A035 (16 Zellen à 3 Bytes Low/High/Invert) ist nur aktiv, wenn sie
  von null verschieden ist; sonst bleibt der alte direkte Level→2bpp-Mock-
  Pfad für bestehende ROMs. Mit Matrix werden Pixel deterministisch aus
  einer Gitter-Mock-Aufnahme (128×112, Level 0–3) gegen die Schwellen und
  Invert-Bits in 2-bpp-Tiles (Farbe = 3 − Level) umgesetzt. Runde 23
  schärft das: `set_camera_raw_callback` (C-API `gb_set_camera_raw_callback`,
  WASM-Export) liefert ein 128×112-8-Bit-Rohbild; die Matrix-Zuordnung ist
  `cell = 4*(y&3) + (x&3)`, der Komparator liefert Farbe 3 bei
  `sample < r0`, 2 bei `< r1`, 1 bei `< r2`, sonst 0, danach Invert Bit 3
  von A004. Der Rohpfad geht immer über die Matrix (auch Nullmatrix); der
  Legacy-0..3-Callback wird für den Matrixpfad auf `level*85` abgebildet
  und bleibt ohne Matrix der direkte 2-bpp-Pfad. **Näherung bleibt:**
  Optik, Rauschen, Exposure/Gain und Edge-Filter sind nicht modelliert;
  Sensorwerte und Rohbild kommen vom Host-Callback bzw. deterministischen
  Gitter-Mock. C-API: `gb_camera_sensor_register/_bit`, `gb_camera_shift_bits`,
  `gb_camera_matrix_configured`, `gb_set_camera_raw_callback`.
- Save-Datei (`.sav`): `save_ram()` liefert das Batterie-Image; bei MBC6
  ist das Image 32 KiB RAM + 1 MiB Flash + 256 B Hidden + 1 Byte
  Protect-Flag (1.081.601 Byte). Bei MBC3- und HuC3-Cartridges mit
  RTC hängt ein 16-Byte-Trailer an: `"RTC1"`
  (4 Byte), Version 1 (1 Byte), Flags (Bit 0 = Halt, Bit 1 = Carry),
  RTC-Sekunden (u32 LE), Host-Zeitstempel beim Speichern (u32 LE), 2 Byte
  reserviert. Beim Laden wird die vergangene Host-Zeit addiert, wenn die
  Uhr nicht angehalten ist (bei MBC3 modulo 512 Tage mit Carry, bei HuC3
  modulo 4096 Tage); die Uhr läuft nie rückwärts, ein Zeitstempel in der
  Zukunft lässt die Uhr stehen. MBC7 speichert die 256-Byte-EEPROM-Sicht
  (128 Worte little-endian), TAMA5 die 32-Byte-Memory; Camera speichert
  die 128 KiB RAM (inkl. Bilddaten). Andere Mapper speichern reine
  RAM-Bytes, MBC3+RTC ohne RAM nur den 16-Byte-Trailer.

### Hardware-Nähe der Mapper (Runde 17)
Diese Einordnung sagt ehrlich, was belegt und was nur geschätzt ist. Es
gibt keine Hardware-Captures und keine kommerziellen ROMs im Repo; getestet
wurde gegen Pan Docs/Community-Dokumentation und die eigenen Test-ROMs.
- **MBC6 (Pan Docs):** Banken beider Fenster, RAM-Seiten, Flash-Freigabe,
  `/WP`, bankgenaue Unlock-Sequenz (Bank 2/1), ID C2/81, Status (auch in
  Programmiermodi), Page-Programm mit AND/Commit, Sektor-/Chip-Erase,
  Sector-0-Protect/Unprotect, Hidden-Read/-Programm/-Erase und Save-Datei
  sind modelliert. **Nur geschätzt:** sofortige Flash-Operationen ohne
  Busy-/Timeout-Timing, kein CFI oder JEDEC-Modus jenseits der Kommandos,
  kein Lock anderer Sektoren, keine echte Spannungs-/Schaltzeit-Nachbildung.
- **MBC7 (Pan Docs + Schätzung):** Dual-Gate, Registerfenster A000–AFFF,
  Latch/Clear, 93C56-Befehlssatz und Save-Datei sind implementiert.
  **Nur geschätzt/unbestätigt:** ROM-Bank-0-Verhalten im High-Fenster,
  Rumble-Bit 3 in 0x4000 (nicht in Pan Docs), Enable2-Muster außer
  0x40/0x48, sofortige EEPROM-/Erase-Zeiten ohne Busy; der Sensor kommt aus
  dem Host-Callback, nicht aus Physik.
- **HuC1 (Pan Docs + Schätzung):** festes Low-Fenster Bank 0, 6-Bit-BANK1,
  4 RAM-Bänke ohne Enable-Gate, 0x6000 ignoriert, IR-Mode über Low-Nibble
  0x0E und Licht/LED-Bits sind umgesetzt. **Nur geschätzt:** exakte
  IR-Bitdecodierung, eventuelle obere Bank-Bits/Spiegelungen; IR ist ein
  logischer Zustand, keine Impulsübertragung.
- **MMM01 (Pan Docs + Grundverhalten):** Footer-Header-Erkennung,
  Boot-Mapping, Bank-Bits, Game-/RAM-Masken, Mode 0/1, Mode-Write-Lock und
  RAM-Banking sind umgesetzt. **Nicht modelliert:** Mux-Modus (nur
  gespeichert), exakte unmapped Sonderfälle, mehr als 1 MiB; ungetestet an
  realer Hardware.
- **TAMA5 (Community-WIP, kein Pan-Docs-Kapitel):** Erkennung, 4-Bit-Ports,
  ROM-Banken, 32-Byte-Memory, RTC-Seiten, MCU-Kommandos und Ablehnungen
  sind ein Grundgerüst. **Alles geschätzt**, kein volles EEPROM, kein
  Hardware-Nachweis; 0x40/0x41/0x50/0x51 sind Zeitbasis-/Flaggen-Nachbildung
  ohne echtes Alarm-Pin-Timing.
- **Runde 23 (präzisiert, mit verbleibenden Näherungen):** Camera:
  Rohbild-Pfad über die Threshold-Matrix (eigene Zellzuordnung
  `4*(y&3)+(x&3)`, Komparator, Invert Bit 3 von A004, Legacy-Level auf
  `level*85`) ist die belegbare Schnittstelle. **Näherung bleibt:** Optik,
  Rauschen, Exposure/Gain und Edge-Filter; das Rohbild kommt vom Host-Callback
  bzw. deterministischen Mock. Tilt: lineare mg-Skala (`0x70` Counts/g,
  Delta = round(mg*112/1000), +X/+Y erhöhen den Rohwert), symmetrische
  Rundung, Slew und Clamp. **Näherung bleiben:** keine Physik/Federung,
  keine Achsenkopplung, Latch-Verzögerung von 1–2 ms nicht modelliert
  (Latch/Sample wirken sofort). HuC3-IR: Mode-E-Read korrigiert
  (`0x80 | (cmd&7)<<4 | result&0x0C | light`, Bits 2–6 mit Mode C geteilt,
  Maske `0x7C`, Bit 1 = 0, Bit 0 Empfängerlicht, eigenes LED unsichtbar).
  **Näherung bleiben:** kein Träger-/Impuls-Timing, kein analoges Licht.
  SGB-Objekte: OBJ_TRN-Control nur Bits 0–1, Paletten-IDs nur bei Bit 1,
  OAM-Latch pro Frame, Paletten-, Pixel- und Frame-Overlay-Pfad implementiert.
  **Näherung bleiben:** OBJ_TRN ist im Retail-SGB gestubbt (hier Prototyp),
  der Renderer kennt max. 24 Objekte ohne 10-Objekte-pro-Zeile-Grenze und
  ohne SNES-Objekt-Prioritäts-/Window-Tiefen. OBJ-CHR bleibt getrennt
  gespeichert/geprüft. GBC-IR-Flankendelay ist bitgenau; Enable-Settle 512
  und Fade 12583 Dots bleiben Community-Näherungen ohne analoges Signal.
  MBC30-Erkennung bleibt eine Header-/Bildgrößen-Heuristik, weil der Mapper
  keine eigene ID hat.
- **Runde 24 (Kamera, SGB-Grenzen, IR, MBC30):** Camera: Der Scene-Callback
  (Lux) speist das Modell aus Raphael-Boichots M64282FP-/MAC-GBD-Doku
  (Sensorkurven, Belichtung, Gain-Tabelle, Offset/Vref, Edge-Kernel,
  Dark Current, Komparator, Invert); Dither-Matrix aus vier Ankern (flach,
  Bayer 4×4, 2×2-Blöcke). **Annahmen:** Rauschpegel 2 mV rms Gauß,
  deterministisch aus Registerzustand und Zähler geseedet (gleicher
  Registerzustand → gleiches Muster); Schwelle `byte*3.0/255` aus dem
  `0x55`-Kommentar; PM-Regel; 16-µs-Zeitkonstante statt gemessener
  15,26 µs; kein Vignettieren/Streifen und kein gainspezifisches Rauschen.
  SGB-Objekte: Scanline-Renderer nach bsnes `object.cpp` mit bis 32
  sichtbaren Sprites, 34 Slivern, umgekehrter OAM-Reihenfolge und
  Priorität-3-Sichtbarkeit; **Näherung bleibt:** OAM wird weiter pro Frame
  aus `$8F90–$8FF5` gelatcht (24 Einträge, kein echtes SNES-OAM),
  Prioritäten 0–2 werden belegt aber nicht als Ebenen gerendert, und
  OBJ_TRN ist im Retail-SGB gestubbt. GBC-IR: Enable-Settle 512 Basisclocks
  = 256 CPU-Cycles im Doppeltempo (Pan Docs „a few hundred cycles“); der
  Fade 12583 Dots bleibt der SameBoy-3-ms-Wert ohne analogen Beleg.
  MBC30: Runde 24 nutzte eine Heuristik für MBC3+RAM-Typen 0x10/0x12/0x13,
  vollständiges Bild und ROM >2 MiB oder RAM-Code 0x05 bei ROM ≥1 MiB
  (0x04 gekappt). **Runde 26 ersetzt sie** durch die Regel oben (0x05 ohne
  ROM-Mindestgröße, 0x04 abgelehnt, SameBoy-/Pan-Docs-Begründung); die
  Restunsicherheit bei MBC3-Flashcarts/Homebrew und kleinen MBC30-Boards
  bleibt, weil die Hardware keine eigene Mapper-ID hat.

### Super Game Boy (SGB)
- Der SGB-Empfänger (`sgb.hpp/cpp`) beobachtet die P1-Schreibzugriffe der
  DMG-Hardware: JOYP-Select-Übergänge 1/2 senden Bits (LSB first) mit
  Stop-Bit und Reset-Puls (beide Leitungen low), 128 Bits = 16-Byte-Paket.
- Erkennung: Über den Boot-ROM-Pfad werden während gemappter DMG-Boot-ROM die
  Header-Pakete F1/F3/F5/F7/F9/FB (je 14 Inhaltsbytes plus Checksumme) ge-
  sammelt; das letzte Paket muss SGB-Flag 0x03 und Old-Licensee 0x33 tragen,
  sonst wird der Empfänger dauerhaft deaktiviert. Ohne Boot-ROM bleibt SGB
  standardmäßig aus; `GameBoy::set_sgb(true)` bzw. `gb_set_sgb(core, 1)`
  aktiviert SGB direkt über `enable_without_boot()` und akzeptiert Kommandos
  ohne Header-Pakete (`header_ok()`/`commands_disabled()` bleiben false).
  Es ist keine SGB-Firmware und keine Boot-ROM im Repo; die Tests bauen ihre
  256-Byte-Mini-Boot-ROM inline.
- Kommandos `$00`–`$19`: PAL01/PAL23/PAL03/PAL12 und PAL_SET (4 Paletten ×
  4 Farben, BGR555 LE, Farbe 0 geteilt, Systempaletten-IDs), PAL_TRN (512
  Systempaletten aus VRAM), PAL_PRI, ATTR_BLK (bis 0x12 Datensätze à 6 Byte,
  inside/middle/outside, Auto-Middle, 2-Paket-fähig), ATTR_LIN, ATTR_DIV,
  ATTR_CHR, ATTR_TRN (45 Attributdateien à 90 Byte aus VRAM), ATTR_SET
  (Datei anwenden, optional Maske aufheben), ATRC_EN (Attract-Disable), TEST_EN
  (Testmodus-Flag), ICON_EN (Icon-Disable-Flag), SOUND (A, B, Attribute,
  Music), SOU_TRN (Sound-Transfer in den VRAM-Puffer), DATA_SND/DATA_TRN
  (Datenbytes/Transferadresse), JUMP (Ziel-PC/NMI), CHR_TRN (2×4 KiB
  Zeichensatz-Hälften aus VRAM), PCT_TRN (4 KiB Border-Daten aus VRAM),
  MLT_REQ (1/2/4 Spieler), OBJ_TRN (Prototyp-Control und vier Paletten-IDs),
  MASK_EN (0 Farbmodus, 1 Freeze, 2 Schwarz, 3 Farbe 0). Unbekannte oder
  längelose Kommandos werden ignoriert und gezählt. Runde 22: CHR_TRN wertet
  Bit 1 aus (0 = BG-CHR, 1 = OBJ-CHR getrennt in `obj_chr_data_[2][4096]`
  mit `chr_obj_mask_`/`obj_chr_transfer_mask()`, BG-Zähler bleibt getrennt);
  `icon_disable()` liefert die ICON_EN-Bits (Bit 0 Paletten, Bit 1
  Controller, Bit 2 Kommandos) samt Gettern; ATTR_BLK mit inside+outside
  ohne Middle lässt die Randtiles unverändert (inside-only/outside-only
  setzen weiter Auto-Middle). OBJ-CHR-Daten werden gespeichert und geprüft,
  nicht als SNES-Objekte gerendert. Runde 23: OBJ_TRN wertet nur die
  Control-Bits 0–1 aus (übrige Bits ignoriert, Change-Bit), liefert die
  vier Paletten-IDs aber nur bei Control-Bit 1; `obj_palette_color(slot,
  color)` holt die Farbe aus den vier Systempaletten mit Index-Wrap
  `(id + color/4) & 0x1FF`. `GameBoy::apply_sgb_frame()` latched einmal pro
  Frame OAM kontinuierlich aus VRAM `$8F90–$8FEF` (24×4 Byte) und den
  X-MSBs `$8FF0–$8FF5`; `latch_obj_oam()`, `obj_oam_valid/x/y/tile/attr/
  large()`, `obj_pixel(x,y)` (oberstes ARGB oder 0) und
  `compose_frame_with_objects()` rendern 8×8 sowie 16×16
  (`tile&0xFE` plus n/n+1/n+16/n+17), Flips vor der Tile-Wahl, Paletten 4–7.
  Runde 24 ersetzt den Pixel-Renderer durch einen Scanline-Renderer nach
  bsnes `object.cpp`: bis 32 Sprites pro Zeile (aufsteigende OAM-Prüfung),
  34 8-Pixel-Sliver (16×16 = 2), Fetch in umgekehrter OAM-Reihenfolge
  (höchste Indizes zuerst; bei >34 Slivern fallen die niedrigsten Indizes
  zuerst weg, niedrigster Index gewinnt Überlappung), X 257..(512-Breite)
  vorab abgelehnt, X=256 belegt einen Sliver bleibt aber unsichtbar,
  Y-Wrap 256, Flips, Paletten 4–7; Priorität 3 (Bits 5–4) ist über dem
  GB-Bild sichtbar, Prioritäten 0–2 belegen Slots bleiben transparent.
  **Näherung bleibt:** Retail-SGB stubbt OBJ_TRN; OAM ist weiter der pro
  Frame aus `$8F90–$8FF5` gelatchte 24-Einträge-Puffer (kein echtes
  SNES-OAM), und die SNES-Objektprioritäten 0–2 werden nicht als Ebenen
  gerendert.
- Wiedergabe: Die PPU führt pro Pixel zusätzlich den 2-Bit-DMG-Schatten
  (`sgb_shade_`). Am Frame-Ende färbt `GameBoy::apply_sgb_frame()` über die
  20×18-Tile-Attributkarte und die vier Paletten ein (BGR555 → RGB888 mit
  `(v<<3)|(v>>2)`), hält bei MASK_EN 1 das letzte SGB-Bild (`sgb_display_`),
  füllt bei 2 schwarz bzw. bei 3 mit Farbe 0. Border-Daten aus CHR_TRN/PCT_TRN
  werden gespeichert und sind abfragbar, aber nicht als SNES-Rahmen um das
  Bild zusammengesetzt. SGB-Hardware ist DMG-basiert (KEY1/FF56 wie DMG).
  SGB-Sound: SOUND/Attribute/SOU_TRN betreiben bis zu vier Sound-Einheiten;
  `Sgb::mix_audio()` mischt sie als zusätzliche Quelle auf die 44,1-kHz-APU-
  Stereosamples (gleicher Puffer, gleiche Abtastrate, Sample-genau pro
  APU-Sample statt eigener Phase). Multiplayer: MLT_REQ schaltet zwischen
  1/2/4 Spielern um, ein Select-Übergang schaltet den aktiven Spieler zyklisch
  weiter, `GameBoy::set_sgb_player_buttons(player, mask)` setzt Knöpfe pro
  Spieler, und bei abgewählten Gruppen meldet das P1-Nibble die aktive ID
  (`0xF` = Spieler 1 bis `0xC` = Spieler 4). Ohne aktivierten SGB-Modus
  bleibt der Frame exakt das DMG-Bild; mit Handshake bzw. `set_sgb(true)` sind
  Paket-/Kommandozähler, Paletten, Attribute, Soundzustand und Frames zwischen
  zwei identischen Instanzen byteidentisch (Tests
  `sgb_palette_set_attributes_mask_extended`,
  `sgb_handshake_deterministic_and_fallback` und `sgb_extended_commands_and_border`).

### Rumble und MBC7
- MBC5-Rumble: Bit 3 im 0x4000–0x5FFF-Register treibt `rumble_active()`, ein
  Callback wird nur bei echten Ausgangswechseln gerufen (nicht bei erneutem
  Schreiben desselben Werts). Der Motorzustand ist als eigenes Feld Teil des
  Save-States; beim Laden wird der Callback einmal mit dem wiederhergestellten
  Zustand aufgerufen. Der Callback selbst ist Host-Verdrahtung und nicht Teil
  des Save-States.
- MBC7 (0x22): weitgehend implementierter Mapper mit Banking, dualem
  Enable-Gate, Registerfenster, Beschleunigungssensor (Callback/Getter,
  Latch/Clear), 93C56-EEPROM mit Befehlssatz (READ/Sequential Read, WRITE,
  ERASE, EWEN, EWDS, ERAL, WRAL) und Rumble-Bit in 0x4000; Details und
  Schätzstatus unter Cartridges/Hardware-Nähe. Der Sensor-Callback und die
  Rumble-/EEPROM-Pins sind Host-Verdrahtung bzw. Zustand: Callback nicht im
  Save-State, EEPROM und Latch/Rumble/EWEN schon.
- `rumble_test.gb`: MBC5+Rumble mit sichtbarer Statusanzeige (BG-Text
  `MOTOR ON`/`MOTOR OFF` aus selbst generierten 8×8-Font-Tiles, invertierte
  BGP-Palette bei Motor an, normale Palette bei aus). Der Motor bleibt beim
  ersten Puls drei VBlanks (drei Frames) an, der zweite Puls prüft die
  8-KiB-RAM-Spiegelung mit Bankbits 3; Callback-Events bleiben `[1,0,1,0]`,
  Ende inaktiv, Marker 0xC010=0x5A, `RUMBLEOK` (im C++-Test wird zusätzlich
  geprüft, dass der Motor über mehrere Frames aktiv ist und sich Status-Tile
  und Pixel sichtbar ändern).

### GBC-Infrarotport (FF56)
- FF56 ist nur im vollen CGB-Modus vorhanden (DMG und DMG-Kompatibilität
  liefern 0xFF, Writes werden ignoriert). Gespeichert werden RP-Bit 7/6
  (Read-Enable) und Bit 0 (LED); Lesen liefert `0x3C | (RP & 0xC1)`, Bit 1
  ist nur dann 0, wenn RP-Bits 7 und 6 gesetzt sind und `ir_signal_visible()`
  gilt, sonst 1.
- Zwei Kerne im selben Prozess werden über `connect_infrared(other)`
  gekoppelt (nur wenn beide volle CGB-Kerne sind; Selbstkopplung und DMG
  werden abgelehnt). Runde 22: Der Sender führt eine Flanken-Warteschlange
  pro Peer (`IrEdge`: Level + Verzögerung 0–65535 Basisclocks, max. 8
  Kanten; `set_infrared_delay`/`infrared_delay`, C-API `gb_set_ir_delay`,
  Delay 0 = nächster Dot). Der Empfänger liefert jede Flanke exakt nach N
  Basisclocks, unabhängig vom Doppeltempo; Pulsbreiten bleiben bitgenau
  (Test mit Delay 100 und 200, mitten im Flug gespeichertem Zustand und
  zwei gekoppelten Kernen mit `ir_timing_test.gb`). Enable-Settle: 512 Dots,
  wenn beim Enable bereits ein Träger anliegt (`ir_enable_remaining()`);
  Fade: nach 12583 Dots (≈3 ms) Dauerlicht liefert Bit 1 wieder 1
  (`ir_faded()`), Dunkelheit setzt Fade zurück; `ir_signal_visible()` =
  enabled && wait==0 && !faded && Licht.
- `disconnect_infrared()` und der Destruktor trennen die Kopplung, leeren
  offene Kanten und setzen Fade/Enable zurück.
- Der IR-Zustand (RP, gelatchtes Licht, offene Kanten, Enable-/Fade-Zähler)
  steckt im Save-State (GB23-Block); der Peer ist Host-Verdrahtung und
  nicht Teil des States. Nach `load_state` plant der Kern bei abweichendem
  Peer-LED eine Resync-Kante ein. **Grob nachgebildet:** Enable-Settle und
  Fade sind Community-Näherungen, es gibt kein analoges Träger-/Störsignal;
  die Kopplung verbindet nur zwei CGB-Kerne im selben Prozess.

### Save-States
- `GameBoy::save_state()` / `load_state()`: binärer Blob mit Magic
  `PGB1` (0x31424750), **Version 5**, ROM-Bankzahl, RAM-Größe, gesamtem
  Maschinenzustand (Mapper, CPU inkl. STOP-Feldern `stop_halt`/`stop_wait`,
  PPU inkl. beider VRAM-Bänke, OAM, Paletten-RAM, Framebuffer und
  2-Bit-SGB-Schatten, Kompatibilitätsmodus, APU inkl. Wave-RAM und
  ausstehender Audio-Samples, Timer, Serial-Zustand (SB, SC, Bit-Zähler,
  Schieberegister, Takt-Timer, externer/interne Transfer), Joypad inkl.
  Wake-Edge, WRAM/HRAM/IO, DMA/HDMA-Zustand inkl.
  HDMA-Busbesitz/Blockposition, PPU-Streamingzustand inkl. OAM-Scan,
  Fetcher-Phase, Sprite-Fetch-Reihenfolge und STAT-Write-Quirk-Timer, APU
  inkl. Wave-Zugriffsfenster, VIN-Pegel und HPF-Kondensatorwerten,
  CGB-/Hardware-Modus, Boot-ROM-Mapping-Flags, Doppeltempo, SGB-Empfänger
  plus Paletten/Attributkarte/SGB-Bildpuffer/SGB-Hardware-Flag, Runde 16:
  Systempaletten, Attributdateien, Border-/Transferdaten, Sound-Register und
  vier Sound-Einheiten inkl. Phase/Amplituden, Multiplayer-Status und
  Transferzähler, IR-Register RP und IR-Licht-Latch, RTC). Runde 15 ergänzt: RTC speichert
  vor dem Schreiben die nachgeholte Host-Zeit und setzt beim Laden die
  Zeitbasis auf den Ladepunkt; MBC5-Rumble hängt ein eigenes Motorbyte an
  (Nicht-Rumble-States bleiben byteidentisch, alte v5-Rumble-States werden
  über den Legacy-Fallback geladen). Runde 9 ergänzt: MBC7-Sensor-
  Latch/EWEN/EEPROM-Worte, HuC1-IR- und HuC3-Kommando-/RTC-Zustand mit
  Host-Zeitoffset, MMM01-Register/Mapping, TAMA5-Register/Memory/RTC-Pages/
  Ablehnungszähler mit Host-Zeitoffset sowie Camera-Register/Capture-Zähler.
  Runde 18 ergänzt vor der abschließenden 4-Byte-Prüfsumme einen 8-Byte-
  Trailer `ROM1` + uint32 FNV-1a über die gesamte geladene ROM; die
  Version bleibt 5 (Header-Byte 4). Runde 19 hängt am Ende des v5-Bodys
  (nach `ir_in_light_`, vor dem Trailer) einen uint32-Rumble-Ereigniszähler
  an; die Version bleibt 5 und die vom Frontend gelesenen PPU-/APU-Offsets
  verschieben sich nicht. Ältere v5-Blobs ohne diese 4 Bytes werden über die
  Layout-Erkennung (`legacy_round19`) geladen und starten mit Zähler 0; ein
  realer Ausgangswechsel beim Laden zählt danach als Ereignis, v1–v4 setzen
  den Zähler ebenfalls auf 0. Runde 22 hängt direkt vor dem ROM-Trailer
  einen versionierten Block `GB22` an (Tag `"GB22"`, uint32 Version = 1,
  uint32 Länge, Payload); die Version bleibt 5, alle v5-Offsets und
  Frontend-Felder bleiben unverändert, der Rumble-Zähler behält seine alte
  Position vor `GB22`. Payload: Camera-Sensor/Schieberegister, Tilt-Modell
  und -Ereigniszähler, HuC3-IR-Ereigniszähler, SGB-OBJ-CHR-Daten und Maske,
  IR-Enable-/Fade-Zähler und offene Kanten. Runde 23 prüft `GB22` auf
  Vollständigkeit: es fehlte `ir_delay_` (GBC-IR-Flankendelay), und Runde-22/23-
  Felder wurden bei v5 ohne Block nicht zurückgesetzt. Neuer Block `GB23`
  (Tag `"GB23"`, Version 1, Länge, Payload) = GB22-Payload + `uint16_t
  ir_delay_` + SGB-OAM `obj_oam_[24][4]` (96) + `obj_oam_msb_[6]` + `bool
  obj_oam_valid_` = 8352 Byte (+105); Header 12, Trailer 12 (`ROM1` + ROM-
  Summe + Prüfsumme). Der Loader akzeptiert `GB23`, `GB22` (setzt OAM/valid
  zurück, `ir_delay_` bleibt unangetastet) und v5 ohne Block (setzt
  Runde-22/23-Erweiterungen zurück: Camera/Tilt/HuC3/Round22-Cart-State,
  SGB-OBJ-CHR/OAM, IR-Enable/Fade/Kanten); unbekannter Tag → `corrupt
  save-state`. PGB1-Version bleibt 5. `tests/fixtures/round12_v5_state.bin`
  und v1–v4 bleiben ladbar.
- Alte Versionen 1, 2, 3 und 4 werden beim Laden nach v5 konvertiert
  (`deserialize_legacy` je Modul) statt abgelehnt. Die Serializer waren
  append-only; der Konverter liest die historischen Layouts (v1 `385e6ca`,
  v2 `d678d5e`, v3 in drei Layouts `bb18091`/`35cdd2e`/`5d032b1`, v4
  `68ba1a1`) und übernimmt CPU, PPU (inkl. alter Scan-/FIFO-/Quirk-Felder
  bis Round 7), APU (inkl. alter Kanal-/Env-Layouts), Timer, Serial, Joypad,
  Cart-RAM/RTC/Mapper, WRAM/HRAM/IO, DMA/HDMA, Hardware-/Boot-Flags, SGB-
  und IR-Zustand. Version 3 hat drei Layouts ohne Versionsbump und wird in
  der Reihenfolge 33 → 32 → 31 probiert (mit Backup/Restore, falls ein
  Layout nicht passt). Fehlende spätere Felder werden mit Defaults belegt
  (v1: Hardware aus `cgb`; neue Round-8/9/10-Felder wie SGB-Display,
  STOP-Felder, Rumble-/IR-/RTC-Erweiterungen). Die Prüfsumme wird vor der
  Konvertierung geprüft; kaputte Legacy-Blobs scheitern mit
  `corrupt save-state`, ohne den laufenden Zustand zu ändern (Backup/
  Restore). Nicht-MBC6-v5-States bleiben byteidentisch (MBC6-Felder hängen
  nur bei Mapper MBC6 am Ende). Die Serial-Link- und IR-Topologie
  (Callback/Peer) ist Host-Zustand und nicht Teil des States. HuC3- und
  TAMA5-RTC addieren beim Laden die Host-Zeit, die seit dem Speichern
  vergangen ist.
- Nach dem Laden stehen Bild (Framebuffer + PPU-Position) und Ton
  (ausstehende Samples) sofort identisch bereit; der JS-Adapter leert den
  Audio-Puffer beim `loadState()` nicht mehr.
- Runde 18 prüft beim Laden die ROM-Prüfsumme aus dem Trailer gegen die
  aktuell geladene ROM: gleiche ROM-Bänke und RAM-Größe reichen nicht, ein
  State von einem anderen ROM wird mit `save-state belongs to a different ROM
  (state checksum XXXXXXXX, current ROM checksum YYYYYYYY)` abgelehnt, ohne
  den laufenden Zustand zu ändern (Backup/Restore). Alte v1–v4-States und
  v5-Blobs ohne Trailer (Runde 12/Frontend) werden weiter als Legacy erkannt;
  ein manipulierter Trailer, eine falsche Endprüfsumme oder nachlaufende
  Bytes scheitern mit `save-state checksum mismatch` bzw. `corrupt
  save-state`, eine unbekannte Version mit `unsupported save-state version X
  (expected 5)`.
- Beim Laden werden Größe, Magic, Version, Kartuschen-Identität (ROM-Bänke,
  RAM-Größe und ROM-FNV-1a-Trailer), Prüfsumme und bei aktivem Boot-ROM-
  Mapping die passende Boot-ROM geprüft; ein State aus dem Boot-ROM-Pfad
  ohne passende Boot-ROM wird mit Fehler abgelehnt.
- **Runde 38 (`GB27` bleibt v8):** Runde 38 führt keine neuen persistenten
  APU-Felder ein. Der Zustand bleibt `GB27` **v8 mit 14316 Byte** Payload
  (8352 + 5855 + 6 + 1 + 1 + 1 + 96 + 1 + 2 + 1). Alle für die Runde-38-
  Semantik nötigen APU-Zustände (Sequencer-Phase, Skip, Kanaltimer, Envelope/
  Sweep-Zustand, DAC-Rampe, Wellenposition, LFSR, `sample_acc_`, Audio-Puffer)
  waren bereits in v5/v6/v8 enthalten; nur Getter, Read-Masken und
  Fenster-Semantik änderten sich, nicht das Layout. Alte v1–v8-Stände,
  `GB23`/`GB22` und v5 laden weiter; Tests decken v8-Länge/Layout,
  v8-Roundtrip mit laufendem Ton und Audio-Puffer sowie Legacy-Loads ab.
- **Runde 37 (`GB27` bleibt v8):** Runde 37 führt keine neuen persistenten
  CPU-/STOP-Felder ein. Der Zustand bleibt `GB27` **v8 mit 14316 Byte**
  Payload (8352 + 5855 + 6 + 1 + 1 + 1 + 96 + 1 + 2 + 1). Das alte Byte
  `stop_wake_irq_mask_` aus v4 bleibt an seiner Stelle im Layout, ist aber
  immer 0: Low-Power-STOP wacht nur per Joypad, Interrupt-Anforderungen
  werden nicht mehr als Weckquelle gespeichert. Alte v8-Stände mit z. B.
  Maske `0x08` laden weiter und round-trippen (Maske wird auf 0 gesetzt),
  wecken STOP aber nicht mehr; v1–v8, `GB23`/`GB22` und v5 laden weiter.
  Tests decken v8-Länge/Layout, Legacy-Maske und den Joypad-Wake-Roundtrip
  ab.
- **Runde 36 (`GB27` v8):** hängt an den unveränderten v7-Payload ein Byte
  `PPU::stop_locks_` (u8: 0 = keiner, 1 = Mode 0/1 alle Video-Speicher
  blockiert, 2 = Mode 2 nur OAM blockiert, 3 = Mode 3 unverändert). Im
  Leerlauf sind das 8352 + 5855 + 6 + 1 + 1 + 1 + 96 + 1 + 2 + 1 = 14316
  Byte Gesamtpayload. Der Loader akzeptiert `GB27` v1–v8, `GB23`/`GB22` und
  v5 ohne Block; v1–v7 und ältere Blöcke setzen `stop_locks_ = 0`. Der
  PGB1-Body bleibt v5. Tests decken den v8-Roundtrip mit aktivem CGB-STOP-Lock
  (Modus 1, Byte 1), v7-Legacy (CPU bleibt gestoppt, Lock 0) und den
  v8-Resave ab.
- **Runde 35 (`GB27` v7):** hängt an den unveränderten v6-Payload zwei
  Tail-Bytes: `PPU::opri_priority_` (u8, wirksamer OPRI-Latch, ändert sich
  nur bei Boot-ROM-Mapping oder CGB-PGB-Modus) und `GameBoy::key0_` (u8,
  FF4C). Im Leerlauf sind das 8352 + 5855 + 6 + 1 + 1 + 1 + 96 + 1 + 2 =
  14315 Byte Gesamtpayload. Der Loader akzeptiert `GB27` v1–v7,
  `GB23`/`GB22` und v5 ohne Block; v1–v6 und ältere Blöcke setzen
  `opri_priority_ = opri_` (altes Sofort-Verhalten) und `key0_ = 0`. Der
  PGB1-Body bleibt v5. Tests decken v7-Roundtrips mit getrenntem Register
  und Latch, v6-Legacy (Latch aus OPRI, KEY0=0, Post-Boot-Write nur
  Register) und v5-Legacy (zusätzlich Timer-Zyklus-Reset) ab.
- **Runde 33 (`GB27` v6):** hängt an den unveränderten v5-Payload ein Byte
  `Timer::reload_cycle_` (u8: 4..0 T-Cycles in Overflow-Zyklus B, 0 = nicht
  im Reload-Zyklus). Im Leerlauf sind das 8352 + 5855 + 6 + 1 + 1 + 1 + 96 +
  1 = 14313 Byte Gesamtpayload. Der PGB1-Body bleibt Version 5, damit die
  festen Frontend-Offsets und der 7-Byte-Timer-Block unverändert bleiben.
  Der Loader akzeptiert `GB27` v1–v6, `GB23`/`GB22` und v5 ohne Block; v1–v5
  und ältere Blöcke setzen `reload_cycle_` auf 0 (ein TIMA-Write in Zyklus B
  wird nach einem Legacy-Load angenommen). Tests decken Zyklus-A- und
  Zyklus-B-Roundtrips, das v5-Legacy-Reset und den v6-Roundtrip byteidentisch
  ab.
- **Runde 34 (`GB27` bleibt v6):** Runde 34 führt keine neuen persistenten
  Felder ein. `PPU::opri_` liegt bereits im PGB1-v5-Body, und das
  Timer-Hardwaremodell (`Timer::cgb_`) wird beim Reset und nach jedem
  Save-State-Load aus dem ebenfalls in v5 gespeicherten `hardware_cgb_`
  abgeleitet (CGB-Hardware auch im DMG-Kompatibilitätsmodus = Color-Timer).
  `GB27` bleibt daher v6 mit 14313 Byte Payload (kein v7 nötig); der Loader
  akzeptiert unverändert `GB27` v1–v6, `GB23`/`GB22` und v5 ohne Block.
  Roundtrips mit OPRI=1 und Timer-Zustand prüfen die Ableitung auch beim
  Laden in einen anders gestarteten Hardwaremodus.
- **Runde 31 (`GB27` v5):** hängt an den unveränderten v4-Payload 97 Byte:
  `cgb_revision_` (u8: 0 = 0/A/B/C, 1 = D, 2 = E/AGB/GBP) und 96 Byte
  Extra-OAM-Speicher. Im Leerlauf sind das 8352 + 5855 + 6 + 1 + 1 + 1 + 96
  = 14312 Byte Gesamtpayload. Der Loader akzeptiert `GB27` v1–v5,
  `GB23`/`GB22` und v5 ohne Block; v1–v4 und ältere Blöcke setzen Revision E
  und Extra-OAM 0. Tests decken Revision D mit vier Speicherwerten, den
  v5-Roundtrip, alle Legacy-Loads und einen 300-Frame-Roundtrip mit
  LCD-an-Zustand, Revision D und Extra-OAM-Erhalt byteidentisch inklusive
  Framebuffer ab.
- **Runde 30 (`GB27` v4):** `GB27` v4 hängt an den unveränderten
  v3-Payload ein Byte `stop_wake_irq_mask_` (u8, Bitmaske der während eines
  STOP-Low-Power-Halts neu eingetroffenen echten IRQ-Anforderungen, Bits
  0–4 wie IF) an. Im Leerlauf sind das 8352 + 5855 + 6 + 1 + 1 = 14215 Byte
  Gesamtpayload. Der Loader akzeptiert `GB27` v1–v4, `GB23`/`GB22` und v5
  ohne Block; v1–v3 und ältere Blöcke setzen die Maske auf 0. Tests decken
  die Maske 0x08 (Serial-IF während STOP), das v3-Legacy-Reset (Phase und
  Felder bleiben erhalten), v2/v1/GB23/v5-Loads und einen 300-Frame-
  Roundtrip mitten in STOP mit gesetzter Maske byteidentisch inklusive
  Framebuffer ab.
- **Runde 29 (`GB27` v3):** `GB27` v3 hängt an den unveränderten
  Runde-28-Payload ein Byte `APU::clock_phase_` (u8, 0–3, Bit 1 = 1-MHz-
  Phase) an. Im Leerlauf sind das 8352 + 5855 + 6 + 1 = 14214 Byte
  Gesamtpayload (in v4 um das STOP-Maskenbyte auf 14215 erweitert). Der
  Loader akzeptiert `GB27` v1–v4, `GB23`/`GB22` und v5 ohne Block;
  v1/v2/ältere Blöcke setzen `clock_phase_` auf 0. Tests decken das
  Phasenbyte mit Phase 2 im CGB-Doppeltempo, alle Legacy-Loads und einen
  300-Frame-Roundtrip byteidentisch inklusive Framebuffer ab.
- **Runde 28 (`GB27` v2):** `GB27` v2 hängt an den unveränderten
  Runde-27-Payload einen 6-Byte-Tail an: PPU `lyc_match_` (u8),
  `stat_irq_delay_` (u8), `stat_irq_delay_active_` (u8); APU
  `ch1_.start_suppress` (u8), `ch2_.start_suppress` (u8); `hdma_oam_phase_`
  (u8). Im Leerlauf sind das 8352 + 5855 + 6 = 14213 Byte Gesamtpayload.
  Der Loader akzeptiert `GB27` v1 (setzt die sechs Felder zurück;
  `lyc_match_` wird aus LY/LYC neu berechnet), `GB23`/`GB22` und v5 ohne
  Block (setzt Runde-27/28-Felder zurück). Tests decken alle sechs Felder
  inklusive nicht-default `hdma_oam_phase_=2` im Doppeltempo, v1/v5/GB22/
  GB23-Kompatibilität und einen 300-Frame-Roundtrip auf DMG und CGB
  byteidentisch inklusive Framebuffer ab.
- **Runde 27 (`GB27` v1):** Der Block trägt weiter die v5-Basis; `GB27` v1
  hängt an den unveränderten 8352-Byte-GB23-Payload den Runde-27-Tail an
  (MBC6 Busy/Pending/Timeout, MBC7 Busy/Pending, HuC3 IR-Warmup/Run/Fade,
  kompletter Printer-Zustand inklusive Jobpuffer und 5760-Byte-Bild, sowie
  Serial-Device-Pending und Antwortbyte = 5855 Byte im Leerlauf; ein laufender
  Druckjob mit `job_data_` verlängert den Printer-Abschnitt um dessen Länge).
  Der Loader akzeptiert `GB27`, `GB23`/`GB22` (setzt Runde-27-Zustand zurück)
  und v5 ohne Block; Tests decken Roundtrip, Druckjob mitten im Lauf,
  laufendes Serial-Byte und alte Blöcke ab.
- Nicht im State: Serial-Log (wird beim Laden geleert), Serial-Callback,
  Link- und IR-Peer (Host-Verdrahtung), Rumble-Callback sowie die
  Host-Zeitbasis der RTC (die Uhr läuft beim Laden mit der neuen Host-Zeit
  weiter).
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
| Farbkorrektur (Host) | `gb_set_color_correction(core, 0/1)` (Standard 0 = aus), `gb_color_correction(core)`; CGB/Kompatibilität, nicht im Save-State |
| Save-State | `gb_save_state` (Größe abfragen oder schreiben), `gb_load_state` |
| Batterie-RAM (`.sav`) | `gb_get_save_ram_size`, `gb_read_save_ram` (inkl. RTC-Trailer, synchronisiert die Uhr), `gb_write_save_ram` |
| Serial-Link | `gb_set_serial_callback`, `gb_serial_send_byte`, `gb_serial_connect`, `gb_serial_connect_ring`, `gb_serial_disconnect`, `gb_set_serial_cable_delay` |
| SGB | `gb_set_sgb`, `gb_sgb_hardware`, `gb_sgb_active`, `gb_sgb_palette`, `gb_sgb_attribute`, `gb_sgb_mask_mode`, `gb_sgb_sound`, `gb_sgb_command_count`, `gb_sgb_last_command`; Runde 23: `gb_sgb_obj_oam_valid/x/y/tile/attr/large`, `gb_sgb_obj_palette(core, slot, color)`, `gb_sgb_obj_pixel(core, x, y)` |
| Rumble / MBC7 | `gb_rumble_active`, `gb_set_rumble_callback` (User-Pointer + `GbRumbleCallback`), `gb_rumble_events` (monotoner Zähler echter Ausgangswechsel, WASM-Export) |
| Host-Zeit | `gb_set_time_source(core, user, GbTimeCallback)` (MBC3, HuC3, TAMA5; NULL = Systemuhr) |
| Tilt (Runde 23) | `gb_set_tilt_acceleration_mg(core, x_mg, y_mg)` (mg-Skala `0x70` Counts/g, symmetrisch gerundet, +X/+Y erhöht Rohwert) |
| MBC7-Sensor/EEPROM | `gb_mbc7_accel_x/y`, `gb_set_mbc7_accel`, `gb_set_accelerometer_callback` (User-Pointer + `GbAccelerometerCallback` mit `uint16_t*`-Ausgabe), `gb_mbc7_latched`, `gb_mbc7_eeprom_size/byte/ewen` |
| HuC1 | `gb_huc1_ir_mode/led/light`, `gb_set_huc1_ir_light` |
| HuC3 | `gb_huc3_ir_mode/led/light`, `gb_set_huc3_ir_light`, `gb_huc3_rtc_minutes/days`, `gb_huc3_register` |
| MMM01 / TAMA5 | `gb_mmm01_mapped`, `gb_mmm01_header_offset`, `gb_tama5_rejections`, `gb_tama5_last_rejected`, `gb_tama5_rtc_nibble(core, page, reg)` |
| Game Boy Camera | `gb_camera_active/remaining/total/rejections/last_rejected`, `gb_set_camera_image_callback` (User-Pointer + `GbCameraCallback(pixels, 128, 112)`, Legacy-Level 0–3), Runde 23: `gb_set_camera_raw_callback` (User-Pointer + `GbCameraRawCallback(pixels, 128, 112)`, 8 Bit), Runde 24: `gb_set_camera_scene_callback` (User-Pointer + `GbCameraSceneCallback(lux, 128, 112)`, Float-Lux), `gb_camera_light_signal_mv(lux, seconds)`, `gb_camera_build_dither_matrix(anchors, mode, out48)` |
| IR | `gb_ir_connect(core, peer)`, `gb_ir_disconnect(core)`; Runde 27: `gb_mbc6_flash_busy`, `gb_mbc6_flash_busy_mcycles`, `gb_mbc6_flash_timeout`, `gb_mbc7_eeprom_busy`, `gb_mbc7_eeprom_busy_mcycles`, `gb_huc3_ir_sensed_light`, `gb_huc3_ir_faded`, `gb_huc3_ir_warmup` |
| Game Boy Printer | `gb_set_printer_connected`, `gb_printer_connected`, `gb_set_printer_callback` (User-Pointer + `GbPrinterCallback(data, width, height)`, 160×144, 5760 Byte 2-bpp), `gb_printer_events`, `gb_printer_status`, `gb_printer_busy`, `gb_printer_pending_bands`, `gb_printer_packets`, `gb_printer_packet_errors`, `gb_printer_checksum_errors`, `gb_printer_width/height/image_size`, `gb_printer_image_byte`, `gb_printer_pixel`, `gb_set_printer_faults` (Batterie/Papierstau/sonstiger Fehler); alle in WASM exportiert |
| MBC1M | `gb_mbc1_multicart(core)`; Debug-Wort `[9]` führt Runde-8-Flags (Rumble, SGB, MBC1M, STOP-Wait/-Halt, IR-LED/-Licht, MBC7); Debug-Wort `[10]` Runde-9-Flags (HuC1/HuC3-IR, MMM01 gemappt, MBC7-Latch/Rumble/EWEN, Camera-Register/Busy) sowie Runde-10-Bits 12–14 (MBC6: Flash aktiv, Schreibfreigabe/`/WP`, Sektor-0-Protect); `[11]` = MBC7-X|Y<<16; Mapper-IDs in `[5]`: 6 MBC7, 7 HuC1, 8 HuC3, 9 MMM01, 10 TAMA5, 11 Camera, 12 MBC6 |
| Video/Audio-Puffer (WASM) | `gb_framebuffer` (160×144, 0xAARRGGBB), `gb_audio_data`, `gb_audio_frames`, `gb_clear_audio`, `gb_pcm` (`$76`/`$77` → 0–255, DMG `$FF`, ungültig/NULL −1) |
| Frame-Schleife/Debugger | `gb_frame_complete`, `gb_clear_frame_complete`, `gb_frame_budget`, `gb_instruction_count`, `gb_debug_u32` (gepackte Register-/Status-Wörter) |

## WebAssembly und JS-Adapter

Der Core läuft im Browser über Emscripten-WASM und erfüllt die JS-Core-
Schnittstelle aus `frontend/src/core-interface.md`:

- **Build**: `systems/gb/wasm/build.sh` (bzw. `make wasm` im Core-Verzeichnis)
  baut mit `em++` (Emscripten 3.1.74, `-O2`, `-flto`, `MODULARIZE`/`EXPORT_ES6`,
  `ALLOW_MEMORY_GROWTH`) die Dateien `systems/gb/wasm/gb_core.mjs` und
  `systems/gb/wasm/gb_core.wasm`. Beide sind eingecheckt, damit das Frontend
  sie ohne Build-Schritt laden kann. `EXPORTS` enthält neben den bisherigen
  Funktionen die Runde-14-Exporte `gb_serial_connect_ring`,
  `gb_set_serial_cable_delay` und `gb_pcm`. Das Skript sucht `emcc`/`em++` in
  `PATH`, `$EMSDK`, `~/emsdk` und dem Cache; fehlt Emscripten, bootstrappt es
  reproduzierbar **3.1.74** (Commit `8a318c8b9a41a21936328f0fdff3498d46b7b518`)
  nach `${XDG_CACHE_HOME:-$HOME/.cache}/polycore-emsdk` (oder
  `POLYCORE_EMSDK_DIR`), damit `make wasm` ohne Handinstallation läuft.
- **Adapter**: `frontend/src/gb-adapter.js` (`GbAdapter`, `coreInfo.id = 'gb'`,
  `mock: false`) lädt das WASM-Modul beim Import (Top-Level-Await), der
  Konstruktor bleibt synchron. Er bietet: Systemdeskriptor, Lebenszyklus
  (`loadROM`, `reset`, `destroy`), Framebuffer 160×144 als RGBA8888,
  Audio (44,1 kHz, Stereo-int16 → Mono-Float32), Save-States (Base64-Blob
  PGB1 Version 5 plus `frames`/`ticks`, Bild und ausstehende Audio-Samples
  sofort nach dem Laden; v1–v4 werden im Core nach v5 konvertiert), Save-RAM
  (`getSaveRam`/`loadSaveRam`, inkl. RTC-Trailer), Serial-Option
  `onSerialByte(sent, received)`, `sendByte(byte)` (Host schließt einen
  Extern-Takt-Transfer ab),   `connectSerial(other)`/`disconnectSerial()`/`connectSerialRing(peers)`
  (zwei Adapter oder Ring bis 4 Kerne Bit für Bit gekoppelt, direkt über
  `gb_serial_connect_ring`; Kabelverzögerung direkt über
  `gb_set_serial_cable_delay`, keine JS-Byte-Bridge mehr), PCM-Taps direkt
  über `gb_pcm`, Boot-ROM-Option `bootRom`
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
  Legacy-Konverter v1/v2/v3/v4 → v5 (alte Slots laden), Save-RAM inkl. MBC3-RTC-Trailer mit Host-Zeit-Abgleich,
  Serial-Host (`sendByte`/`onSerialByte`) und zwei gekoppelte Adapter
  (`connectSerial`), Wave-Audio-Referenz, Breakpoints, Stepping, HALT/Lock
  und Debug-Snapshot. Runde 8 prüft zusätzlich SGB-Handshake/Kommandos/Bild
  und den MBC1M-, STOP- und IR-Pfad über die rohe WASM-C-API (separate
  Modulinstanz, `addFunction`-Rumble-Callback, zwei gekoppelte CGB-Kerne mit
  `ir_test.gb`), Rumble- und MBC1M-ROMs über `onSerialByte` sowie Save-State
  und Debug-Wort `[9]`. Runde 9 prüft über die rohe WASM-C-API die ROMs
  `huc1_test.gb`, `huc3_test.gb` (Time-Callback per `addFunction`),
  `mmm01_test.gb`, `tama5_test.gb` (Time-Callback), `mbc7_test.gb`
  (Accelerometer-Callback `'viii'` mit `HEAPU16`, Rumble-Callback, EEPROM-
  Getter) und `camera_test.gb` (Camera-Callback `'viiii'` mit `HEAPU8`),
  Save-State v5 (der Core konvertiert v1–v4; die alten JS-Tests in
  `frontend/tests/gb-adapter.test.mjs` erwarten noch die frühere Ablehnung
  und werden im Frontend-Chat angepasst) und die Debug-Wörter `[10]`/`[11]`.
  Runde 10 ergänzt im Kern MBC6, den Legacy-Konverter, die überarbeitete
  Rumble-ROM (sichtbare Statusanzeige, mehrere Motor-Frames) und den Timing-
  Prüf-ROM. Runde 11 exportiert zusätzlich `gb_set_color_correction` und
  `gb_color_correction` (Standard aus) und prüft `gbc_quality_test.gb`
  (DIV/TIMA in beiden Takten, GDMA/HBlank-HDMA im Doppeltempo) über die
  C++-Tests. Runde 13/14 prüft zusätzlich die nativen Exporte `gb_pcm`,
  `gb_serial_connect_ring` und `gb_set_serial_cable_delay` (inkl.
  Ring-Validierung, Delay 128 T, Marker und Disconnect), PCM12/PCM34,
  CGB-Doppeltempo-Echo-ROMs, die 3-/4-Kern-Ringe im Frontend
  (`link-cable.test.mjs`) und die Runde-14-ROMs. Runde 17 ergänzt
  `tests/gb/compatRunner.test.js` (alle eigenen ROMs × 300 Frames durch
  `tools/compat.mjs`, synthetische Fehlerfälle und CLI-Exitcodes). Runde 18
  erweitert das auf 54 ROMs und rekursive Ordner mit gemischten Endungen und
  Ordner-Zusammenfassung sowie `tests/gb/bench.test.js` für `tools/bench.mjs`.
  Runde 19 erweitert das auf 58 ROMs und ergänzt `tests/gb/round19.test.js`
  (CGB-ROM-Pixelbilder, `_gb_rumble_events`, Save-State-Roundtrip und
  Legacy-v5-Blob ohne Zähler über WASM) sowie Bench-Tests für `--compat`,
  rekursive Kompatibilitätsordner und `slowest`/`fastest`. Runde 20 erweitert
  das auf 60 ROMs und ergänzt `tests/gb/statecheck.test.js` (Format, Checksummen,
  Save-Load-Vergleich, CLI/Exitcodes) sowie Bench-Tests für
  `percentile`/`summarizeFrameTimes`, `p95Ms` und `slowestFrames`. Runde 21
  zieht die ROM-Zählungen in Compat, Statecheck und Bench auf 67 ROMs nach;
  Runde 22 hebt sie auf 74 ROMs und passt den Legacy-v5-Aufbau in
  `tests/gb/round19.test.js` an (Rumble-Zähler und `GB22`-Block entfernen);
  die neuen Hardware-Tests stecken in `systems/gb/tests/test_round22.cpp`.
  Runde 23 hebt die Zählungen auf 78 ROMs und ergänzt
  `systems/gb/tests/test_round23.cpp` (Camera-Grid, Tilt-mg, HuC3 Mode E,
  SGB-Objekte, GB23/GB22/v5-Legacy, C-API); `tests/gb/round19.test.js`
  akzeptiert GB22 oder GB23. Runde 24 hebt die Zählungen auf 81 ROMs und
  ergänzt   `systems/gb/tests/test_round24.cpp` (Camera-Sensor/Dither,
  SGB-Scanline-Grenzen, MBC30-Heuristik, IR-Konstante); der Save-State-Block
  `GB23` bleibt unverändert. Runde 25 hebt die Zählungen auf 83 ROMs und
  ergänzt `systems/gb/tests/test_round25.cpp` (APU-Wave/Sweep/Envelope/
  Length/Frame-Sequencer/DC/HPF/LPF, Doppeltempo-Grenzfälle, zwei neue ROMs).
  Runde 26 ergänzt `systems/gb/tests/test_round26.cpp` (Analogkette,
  exakter 1024-Fade, Mesen-Zombie, FS-Skip, VIN-Default, 300-Frame-Hash) und
  die neue MBC30-Regel in `test_round22/24/16`; der Katalog bleibt bei 83
  GB-ROMs, weil `frontend/` in dieser Runde unberührt bleibt. Das neue ROM
  `apu_round26_test.gb` wird vom Generator nur nach `systems/gb/build/roms`
  geschrieben (`make test-roms-repo` überspringt es).
  Runde 27 ergänzt `systems/gb/tests/test_round27.cpp` (Printer-Protokoll,
  Status/Fehler, RLE, exakter 30-Hz-Akkumulator, Bild-Event/C-API und
  ROMs; IR-Burst-Lockstep, Abbruch-Timeout, 16-Flanken-Queue und
  GB27-Wiederherstellung; MBC6 Busy/Timeout/Erase/State, MBC7 Busy/DO/
  Deferred/State, MMM01-Schreibsperre, HuC3-Warmup/Fade/RTC und Zwei-Kern-
  ROM, GB27-Roundtrip inklusive laufendem Druckjob und Serial-Byte sowie
  GB23/v5-Kompatibilität). Die acht neuen ROMs werden nur nach `build/roms`
  gebaut und von `make test-roms-repo` übersprungen; der 83er-Katalog bleibt
  unverändert.
  Runde 28 ergänzt `systems/gb/tests/test_round28.cpp` (STAT-Delay, LCD-off-
  LYC-Latch, STAT-Write-Bug, Mode-3-Längen direkt und über die 17-Fall-ROM,
  OAM-DMA-Start/Dauer/Quellen/Mode-3-Sperre, DMA-Pause in HALT/STOP und
  HDMA/OAM-Konflikt, Puls-Trigger/Suppress/Frame-Sequencer/Envelope/Sweep,
  LFSR-7-Bit/Wave-RAM-Konflikt, HALT-Bug/EI/Interrupt-Priorität/ie_push,
  STOP DMG/CGB, GB27-v2-Tail/v1/v5/300-Frame-Roundtrip). Die neue ROM
  `ppu_mode3_scroll_test.gb` wird nur nach `build/roms` gebaut und von
  `make test-roms-repo` übersprungen; der 83er-Katalog bleibt unverändert.
  Runde 29 ergänzt `systems/gb/tests/test_round29.cpp` (APU-Phase direkt
  für CH1/CH2, Power-On-Reset, alle acht Frame-Sequencer-Positionen ohne
  Delay-Einfluss, Envelope-Quirk als Kontrast, Maschinenebene Normal-/
  Doppeltempo, neues CGB-ROM `apu_trigger_phase_test.gb`; Mode-3-Kreuztest
  mit 1344 Fällen plus geänderte 36-Fall-ROM; HDMA/OAM-Phasenmodell in
  Normal-/Doppeltempo; neues DMG-ROM `lcd_off_round29_test.gb` plus direkte
  PPU-Checks; `GB27`-v3-Phasenbyte, v5-Fixture und 300-Frame-Roundtrip im
  Doppeltempo mit Phase 2). Beide neuen ROMs werden nur nach `build/roms`
  gebaut und von `make test-roms-repo` übersprungen; der 83er-Katalog bleibt
  unverändert. Runde 30 ergänzt `systems/gb/tests/test_round30.cpp`
  (Sub-Dot-ROM plus direkte Modusgrenzen-Checks an Dot 76/80/252;
  OAM-DMA/Extra-OAM-ROM plus direkte Extra-OAM-/DMA-/HALT-/Alias-Checks;
  STOP-ROMs DMG/CGB plus direkte Phasen-Checks für DIV-Reset, Timer/FS-Freeze,
  PPU/APU-Freeze bzw. -Weiterlauf, FS-Tick nach 2048/4096 M-Cycles und
  Speed-Switch-Pause 32770; LCD-off-ROM plus direkte Mode-2/3-, STAT-/LYC-,
  Immediate-Re-Enable- und First-Frame-Checks; `GB27`-v4-Maske, v3/v2/v1/GB23/
  v5-Loads und 300-Frame-Roundtrip mitten in STOP). Fünf neue ROMs werden nur
  nach `build/roms` gebaut und von `make test-roms-repo` übersprungen; der
  83er-Katalog bleibt unverändert. Runde-30-Prüfläufe: `make -C systems/gb -j4 test`
  **332 Tests, 1.045.859 Checks, 0 Fehler**; Root `npm test` **1148 Tests, alle
  grün**; `npm test --prefix frontend` **346 Tests, alle grün**; `statecheck.mjs`
  **83 OK, 0 FAIL**; `compat.mjs` **83 OK, 0 FAIL, 0 UNSUPPORTED**; `roms:check`
  **216 Dateien = 216 Katalogeinträge (110 NES, 83 GB, 23 SMS/GG), 0 fehlend,
  0 überzählig**; `bench.mjs --compat --json` (83 ROMs × 300 Frames):
  **98295,9 ms / 253,32 FPS / P95 8,332 ms** (Einzellauf auf geteilter VM, kein
  Vorher/Nachher-Paar); WASM neu gebaut (`gb_core.wasm` 239169 Byte,
  `gb_core.mjs` 19781 Byte). Runde 31 ergänzt
  `systems/gb/tests/test_round31.cpp` (LCD-Erstzeile DMG 454 Dots plus
  versteckter 80-Dot-Scan und CGB-456-Dot-Kontrast; Sub-Dot-ROM mit 216
  Fällen × 5 Ergebnisbytes in Normal-/Doppeltempo plus direkte
  Mode-2/3/0-Grenzen; Extra-OAM-Revisionen 0/A/B/C, D und E mit
  Alias-/Speicher-/Mode-2/3-/Erstzeilen-Checks und beiden ROMs;
  Speed-Switch-Pause Timer/Serial auf Maschinenebene und mit ROM; Link im
  Doppeltempo mit Default-Delay, Skew 0–20 T, Taktwechsel mitten im Byte
  und Partner-Disconnect; `GB27`-v5-Tail, Legacy-Loads v1–v4/GB23/GB22/
  v5-ohne-Block und 300-Frame-Roundtrip mit Revision D). Fünf neue ROMs
  werden nur nach `build/roms` gebaut und von `make test-roms-repo`
  übersprungen; drei geänderte Katalog-ROMs (`ppu_stat_test.gb`,
  `oam_bug_test.gb`, `ppu_round21_test.gb`) wurden mit dem Generator neu
  erzeugt, der 83er-Katalog bleibt unverändert. Runde-31-Prüfläufe:
  `make -C systems/gb -j4 test` **338 Tests, 1.048.345 Checks, 0 Fehler**;
  Root `npm test` **1162 Tests, alle grün**; `npm test --prefix
  frontend` **350 Tests, alle grün**; `statecheck.mjs` **83 OK, 0 FAIL**;
  `compat.mjs` **83 OK, 0 FAIL, 0 UNSUPPORTED**; `roms:check` **219 Dateien
  = 219 Katalogeinträge (113 NES, 83 GB, 23 SMS/GG), 0 fehlend, 0
  überzählig**; `bench.mjs --compat --json` (83 ROMs × 300 Frames = 24900
  Frames): vorher **60524,5 ms / 411,40 FPS / P95 4,988 ms** (alter
  WASM-Stand), nachher **46590,2 ms / 534,45 FPS / P95 3,006 ms** (geteilte
  VM, Schwankung, kein belastbarer Geschwindigkeitsvergleich); WASM neu
  gebaut (`gb_core.wasm` 238488 Byte, `gb_core.mjs` 19781 Byte). Runde 32
  ergänzt `systems/gb/tests/test_round32.cpp` (CGB-Erstzeile 456 Dots im
  Vergleich der Zeilen 0/1/2; DMG-Extra-OAM-Korruption mit Read-/Write-
  Formel, Row-0-Immunität, Mode-3-/Erstzeilen-Ausnahme und CGB-Kontrast;
  HDMA-OAM-Alias mit Low-Byte `< 0xA0` (inkl. Mode-3-Umgehung) und
  `≥ 0xA0` auf Revision 0/D/E, Doppeltempo; Link-Delay-Grenze 32/33
  M-Cycles bei 16 T/Bit; STOP-Reihenfolge Prepare → `IE & IF`-Check →
  Pause mit sechs Szenarien inkl. 1-Byte-STOP und frühem Pause-Ende).
  Keine neuen ROMs; der 83er-Katalog bleibt unverändert. Runde-32-
  Prüfläufe: `make -C systems/gb -j4 test` **343 Tests, 1.050.381 Checks,
  0 Fehler**; `node systems/gb/tools/statecheck.mjs` **83 OK, 0 FAIL**;
  `node systems/gb/tools/compat.mjs tests/roms` **83 OK, 0 FAIL, 0
  UNSUPPORTED**; `npm run roms:check` **219 Dateien = 219
  Katalogeinträge (113 NES, 83 GB, 23 SMS/GG), 0 fehlend, 0 überzählig**;
  WASM neu gebaut (`gb_core.wasm` 238915 Byte, `gb_core.mjs` 19781 Byte);
  Root `npm test` **1174 Tests, alle grün**; `npm run compat -- tests/roms`
  **136 ROMs (113 NES, 23 SMS/GG): 136 OK, 0 FAIL, 0 UNSUPPORTED**
  (GB separat über `compat.mjs`: 83 OK). Runde 33 ergänzt
  `systems/gb/tests/test_round33.cpp` (Positiv-/Negativtests zu `base[-4]`,
  Read-Varianten und `$FF`-Sperrwert, `0xA0`/Zeile 19, HDMA-Alias, 32770-Pause,
  Link-8-T sowie Timer-Zyklus A/B auf Unit- und Maschinenebene und GB27-v6-/
  v5-Legacy-Save-State). Keine neuen ROMs; der 83er-Katalog bleibt unverändert.
  Runde-33-Prüfläufe: `make -C systems/gb -j4 test` **352 Tests, 1.051.989
  Checks, 0 Fehler**; `node systems/gb/tools/statecheck.mjs tests/roms/gb`
  **83 OK, 0 FAIL**; `node systems/gb/tools/compat.mjs tests/roms` **83 OK,
  0 FAIL, 0 UNSUPPORTED** (136/136 systemübergreifend über Root `npm run
  compat -- tests/roms`); `npm run roms:check` **224 Dateien = 224
  Katalogeinträge (113 NES, 83 GB, 23 SMS/GG, 5 PSX-Bins), 0 fehlend, 0
  überzählig**; `npm run build` **412 Dateien, 56982.9 KiB in `dist/`**; WASM
  neu gebaut (`gb_core.wasm` 239435 Byte, `gb_core.mjs` 19781 Byte); Root
  `npm test` **1232 Tests, alle grün** (607,7 s); `npm run compat -- tests/roms`
  **136 ROMs (113 NES, 23 SMS/GG): 136 OK, 0 FAIL, 0 UNSUPPORTED**
  (GB separat über `compat.mjs`: 83 OK). Runde 34 ergänzt
  `systems/gb/tests/test_round34.cpp` (11 Tests: vier Golden-Sprite-Szenen
  mit FNV-1a-Hashes über 160×144×4 ARGB nach zwei Frames; OPRI/Overlap in
  DMG, CGB und CGB-Kompatibilität; 10er-Limit/OAM-Auswahl, X=0, Y=0, X>=168;
  OAM-DMA- und Mode-2-OAM-Sperre; BG-vs-OBJ-Matrix, Per-Tile-Attribut,
  LCDC.0-Master-Priority und Maskierung; TAC-Disable auf DMG/CGB sowie in
  Overflow A/B, Enable-Timing, Clock-Select 1→0/0→1/0→0, CGB-
  Enable-Modellwert; Maschinen-Wiring inkl. Kompatibilitätsmodus und
  GB27-v6-/Hardwarewechsel-Save-State-Roundtrips). Je Regel Positiv- und
  Negativtest. Keine neuen ROMs; der 83er-Katalog bleibt unverändert.
  Runde-34-Prüfläufe: `make -C systems/gb -j4 test` **363 Tests, 1.052.308
  Checks, 0 Fehler**; `node systems/gb/tools/statecheck.mjs tests/roms/gb`
  **83 OK, 0 FAIL**; `node systems/gb/tools/compat.mjs tests/roms` **83 OK,
  0 FAIL, 0 UNSUPPORTED**; `npm run roms:check` **233 Dateien = 233
  Katalogeinträge (113 NES, 83 GB, 23 SMS/GG, 14 PSX), 0 fehlend, 0
  überzählig**; `npm run build` **424 Dateien, 57207.0 KiB in `dist/`**; WASM
  neu gebaut (`gb_core.wasm` 239665 Byte, `gb_core.mjs` 19781 Byte);
  Root `npm test` **1283 Tests, 1283 grün, 0 Fehler** (673,3 s); Root
  `npm run compat -- tests/roms` **136 ROMs (113 NES, 23 SMS/GG): 136 OK,
  0 FAIL, 0 UNSUPPORTED** (113 NES 872,2 s, 23 SMS/GG 33,1 s).
  Runde 35 ergänzt `systems/gb/tests/test_round35.cpp` (15 Tests: Fenster-
  Zeilenzähler/WY-Latch/LCD-Reset, WX-Bereiche inkl. Negativfällen, Mode-3-
  Enable und Midline-Start, Kanten inkl. WX=166 DMG/CGB und WY 140..144,
  neun ROM-Tests mit eigenen Markern, OPRI/KEY0/TAC-Modellwert, GB27-v7-
  sowie v6/v5-Legacy-Roundtrips). Die neun neuen R35-ROMs liegen nur in
  `build/roms/` (105 → 114), der 83er-Katalog in `tests/roms/gb/` bleibt
  unverändert. Runde-35-Prüfläufe: `make -C systems/gb -j4 test` **378 Tests,
  1.053.638 Checks, 0 Fehler**; `node systems/gb/tools/statecheck.mjs
  tests/roms/gb` **83 OK, 0 FAIL**; `node systems/gb/tools/compat.mjs
  tests/roms` **83 OK, 0 FAIL, 0 UNSUPPORTED**; `npm run roms:check` **237
  Dateien = 237 Katalogeinträge (113 NES, 83 GB, 23 SMS/GG, 18 PSX), 0
  fehlend, 0 überzählig**; `npm run build` **434 Dateien, 57358.7 KiB in
  `dist/`**; WASM mit Emscripten 3.1.74 neu gebaut (`gb_core.wasm` 240569
  Byte, `gb_core.mjs` 19781 Byte); Root `npm test` **1330 Tests, 1330 grün,
  0 Fehler** (410,1 s); Root `npm run compat -- tests/roms` **136 ROMs (113
  NES, 23 SMS/GG): 136 OK, 0 FAIL, 0 UNSUPPORTED** (113 NES 601,3 s, 23
  SMS/GG 74,1 s).
- **Browser-Testseite**: `frontend/gb-test.html` (nicht Teil der App, ohne
  `core-registry.js`-Änderung). Über `node scripts/serve.js` öffnen unter
  `http://localhost:3000/frontend/gb-test.html`: Canvas, Tasten (Pfeile,
  X=A, Z=B, Enter=Start, ShiftSelect), ROM-Auswahl (inkl. MBC2, MBC3-RTC,
  Serial-Master/-Slave, Wave-Audio sowie PPU-Timing/STAT/FIFO, APU-Quirks,
  OAM-DMA, OAM-Bug, LCD-Glitch, DMA-Bus, HDMA/GDMA und Boot-State),
  Boot-ROM-Dateiauswahl/Clear, Hardware-
  Umschalter (Auto/DMG/CGB), Debug-Snapshot und Disassembler-Ausgabe werden
  live angezeigt; die Runde-8-Buttons laden `sgb_test.gb`, `rumble_test.gb`,
  `ir_test.gb`, `stop_test.gb` und `mbc1m_test.gb`, die Runde-9-Buttons
  `huc1_test.gb`, `huc3_test.gb`, `mmm01_test.gb`, `tama5_test.gb`,
  `mbc7_test.gb` und `camera_test.gb` (SGB kann ohne Boot-ROM per Schalter
  aktiviert werden, IR braucht zwei gekoppelte Kerne; die neuen Mapper erscheinen im JS-Snapshot als
  `Unknown (N)`, weil `gb-adapter.js` in dieser Runde unverändert bleibt).
- **Test-ROM-Kopien**: `make test-roms-repo` erzeugt die 83 Katalog-ROMs
  nach `tests/roms/gb/` (eingecheckt für JS-Tests, Browser-Testseite und den
  Kompatibilitätslauf); Stand Runde 26: weiterhin 83 ROMs, weil der
  Frontend-Katalog in dieser Runde unverändert bleibt. `mbc30_test.gb` wurde
  auf RAM-Code 0x05 (64 KiB, neue MBC30-Regel) neu erzeugt; das neue
  `apu_round26_test.gb` wird nur in `systems/gb/build/roms` gebaut und von
  `test_round26.cpp` über `GB_TEST_ROM_DIR` getestet.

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

Kompatibilitätslauf über einen Ordner eigener ROMs (wie beim NES):

```sh
node systems/gb/tools/compat.mjs                 # Default: tests/roms/gb
node systems/gb/tools/compat.mjs tests/roms/gb   # vom Repo-Root
node tools/compat.mjs ../../tests/roms/gb        # aus systems/gb
node systems/gb/tools/compat.mjs [ordner] [--frames N] [--json] [--stop-on-error]
```

`tools/compat.mjs` lädt jede `.gb`/`.gbc`-Datei im Ordner und in allen
Unterordnern (Endungen groß/klein geschrieben) über die C-API des
eingecheckten WASM-Cores, lässt sie standardmäßig **300 Frames** laufen und
gibt eine Tabelle `File | Mapper | Result | Errors` mit relativen Pfaden,
Gesamt-Zusammenfassung und einer Zusammenfassung je Ordner aus. Ergebnisse:
`OK`, `FAIL` (Ladefehler, abgeschnittene/ungültige Datei, CPU-Lock durch
undefinierten Opcode, Endlosschleife im Reset-Bereich `$0100–$010F`) und
`UNSUPPORTED` (gültiger Header, aber nicht implementierter Cartridge-Typ).
Optionen: `--frames N`, `--json` (Liste `{file, folder, mapper, result,
errors}`), `--stop-on-error`, `--help`. Exitcodes: 0 = alles OK, 1 =
mindestens ein FAIL/UNSUPPORTED, 2 = Aufruf-/Ordnerfehler. Der Lauf ist ein
Smoke-Test (kein Gameplay-/Pixel-/Audio-Vergleich) und läuft sequenziell;
ohne Ordnerargument nutzt er `tests/roms/gb`. Der JS-Test lässt alle 83
eigenen ROMs 300 Frames durch und erwartet 83× OK.

Save-State-Prüflauf (wie beim NES):

```sh
node systems/gb/tools/statecheck.mjs [ordner] [--frames N] [--json] [--help]
```

`tools/statecheck.mjs` lädt jede `.gb`/`.gbc`-Datei im Ordner (Default
`tests/roms/gb`, rekursiv) in einen WASM-Kern, führt **60 Frames** aus,
schreibt einen Save-State, lädt ihn in einen frischen Kern mit demselben
ROM, prüft Magie/Version/Prüfsumme und vergleicht den neu gespeicherten
Zustand byteidentisch mit dem gespeicherten; danach läuft auf beiden Kernen
je ein weiterer Frame und auch diese Zustände müssen byteidentisch sein.
Der kurze Bericht hat die Spalten `File | Result | State checksum |
After +1 frame | Errors` plus `Summary: N ROM(s): N OK, 0 FAIL`; `--json`
liefert die Ergebnisse als Liste. Exitcodes: 0 = alle OK, 1 = mindestens ein
FAIL, 2 = Aufruf-/Ordnerfehler. Der Prüflauf setzt eine feste Host-Zeit
(`0x60000000`) über `gb_set_time_source`, damit zeitabhängige Cartridges
(TAMA5-/HuC3-RTC) beim Laden in einen frischen Kern deterministisch
byteidentisch bleiben. Alle 83 eigenen ROMs bestehen den Lauf (83 OK).

Headless-Durchsatzlauf ohne Rendern (WASM):

```sh
node systems/gb/tools/bench.mjs [--frames N] [--roms <datei|ordner>] [--compat] [--json]
```

`tools/bench.mjs` führt CPU, PPU, APU und Cartridge-Logik aus, verwirft aber
Audio pro Frame und überspringt die Host-Ausgabe (kein Pixel-/Audio-Handoff);
pro ROM und gesamt werden Millisekunden, Frames/s und Cycles ausgegeben
(Standard 300 Frames, Ordner `tests/roms/gb`). Ordner werden über
`listRomEntries` aus `tools/compat.mjs` rekursiv und mit gemischten
`.gb`/`.GB`/`.gbc`-Endungen gelesen, sodass der Kompatibilitätsordner
denselben ROM-Satz abdeckt; `--compat` wählt ihn explizit (nicht mit `--roms`
kombinierbar). Tabelle und JSON nennen zusätzlich `slowest` und `fastest`
(langsamste/schnellste ROM nach FPS) sowie die relativen Pfade in
Unterordnern; `--json` liefert `{roms, slowest, fastest, ...}`. Runde 20
misst jeden Frame einzeln und ergänzt pro ROM `p95Ms`/`slowestFrames`
(3 langsamste Frames) sowie global `p95Ms` (95-Prozent-Frame-Zeit,
Nearest-Rank) und `slowestFrames` (5 langsamste Einzelframes aus allen
ROMs); die Tabelle hat die Spalte `P95ms` und die Zeilen `P95 frame time:`
und `Slowest individual frames:` mit `datei frame N: ms`. Runde-25-Lauf
(83 ROMs × 300 Frames = 24900 Frames): **78171,2 ms, 318,5 FPS**, P95
**6,807 ms**, mittlere Frame-Zeit 3,139 ms; davon die neuen ROMs
`apu_round25_test.gb` 1085,5 ms (276,4 FPS) und
`double_speed_round25_test.gb` 1105,0 ms (271,5 FPS), die 81 alten im
selben Lauf zusammen 75980,7 ms. Der alte 81er-Satz separat im Nachlauf:
24300 Frames, 68974,8 ms / 352,3 FPS, P95 6,360 ms (die VM war in dieser
Messreihe deutlich langsamer als in Runde 24 und schwankte stark). Gleicher
81er-Satz mit altem Kern (Git-Runde 24) und neuem Kern im Back-to-Back-Paar:
61167,7 ms / 397,3 FPS / P95 5,204 ms gegen 64374,1 ms / 377,5 FPS / P95
5,675 ms (+5,2 % im Rauschen; Mikroläufe siehe unten). Runde-24-Lauf
(81 ROMs × 300 Frames = 24300 Frames, sauberer Back-to-Back-Lauf):
**41988,7 ms, 578,7 FPS**, P95 **2,931 ms**, mittlere Frame-Zeit 1,728 ms;
davon die 78 alten ROMs zusammen 40719,4 ms und die drei neuen zusammen
1269,3 ms. Der Basis-Lauf mit `a6c6767` (78 ROMs, gleiche VM) lag bei
44436,3 ms / 526,6 FPS / P95 3,823 ms; der alte 78er-Satz war im Nachlauf
8,36 % schneller. Die VM schwankte während der Messreihe stark (weitere
Paare zwischen +30,6 % und −8,4 % für den alten Satz); Mikroläufe über 1000
Frames zeigten keine systematische Regression (DMG −2 %, Camera ±0,
SGB-Objekte −3 %, MBC1 +4 % im Rauschen). Die drei neuen ROMs brauchen
398,0 ms (Camera-Szene), 405,2 ms (MBC3-Guard) und 466,1 ms (MBC30 Crystal);
schnellster ROM war `ram16_test.gb` (909,7 FPS), langsamster
`double_speed_test.gb` (254,5 FPS). Runde-23-Lauf
(78 ROMs × 300 Frames = 23400 Frames): **50422,6 ms, 464,1 FPS**, P95
**4,373 ms**, mittlere Frame-Zeit 2,155 ms; davon die 74 alten ROMs zusammen
47475,6 ms, die vier neuen zusammen 2946,9 ms. Der Vorlauf mit 74 ROMs lag
bei 54978,8 ms / 403,8 FPS / P95 5,389 ms; der alte 74er-Satz war im
Nachlauf 13,65 % schneller, also stammt der Gesamtsprung aus der VM-Last
und nicht aus den Codeänderungen. Runde-22-Lauf
(74 ROMs × 300 Frames = 22200 Frames): **31211,2 ms, 711,3 FPS**, P95
**1,78 ms**, mittlere Frame-Zeit 1,406 ms; davon die 67 alten ROMs zusammen
28171,8 ms (+1,67 % gegenüber Runde 21 mit 27709,6 ms), die sieben neuen
ROMs zusammen 3039,4 ms. Runde-21-Lauf (67 ROMs × 300 Frames): 53910,5 ms,
372,8 FPS, P95 5,6 ms (anderer VM-Zustand); die Zahlen sind daher nur
innerhalb eines Laufs vergleichbar.

Runde-38-Lauf (frischer Build): `make -C systems/gb -j4 test`: **415 Tests,
1.063.678 Checks, 0 Fehler** (12 neue Tests in `test_round38.cpp`, inkl. acht
R38-ROM-Runner). `statecheck.mjs tests/roms/gb`: **83 ROMs, 83 OK, 0 FAIL**;
`compat.mjs tests/roms`: **83 ROMs, 83 OK, 0 FAIL, 0 UNSUPPORTED**;
Cross-Compat über `systems/gb/build/roms`: **140 ROMs, 140 OK, 0 FAIL, 0
UNSUPPORTED**; `statecheck.mjs systems/gb/build/roms`: **140 ROMs, 140 OK, 0
FAIL** (132 → 140 `.gb`, 141 Dateien inkl. `boot_rom_round37.bin`; der
83er-Katalog in `tests/roms/gb/` bleibt unverändert). Root `npm test`:
**1450 Tests, 1450 pass, 0 fail, 0 cancelled/skipped** (Dauer 503893 ms auf
dieser VM). `npm run roms:check`: **274 Dateien in 274 Katalog-Einträgen
(113 NES, 83 GB, 23 SMS/GG, 55 PSX), 0 fehlend, 0 überzählig**. `npm run
build`: **480 Dateien, 58099.6 KiB in `dist/`**. WASM mit Emscripten 3.1.74
neu gebaut: `gb_core.wasm` 241966 Byte, `gb_core.mjs` 19781 Byte.
`bench.mjs --compat --json` (83 ROMs × 300 Frames = 24900 Frames):
**71042.0 ms, 350.5 FPS**, P95 **5.613 ms**; langsamster `huc1_test.gb`
(158.7 FPS), schnellster `stop_test.gb` (1479.2 FPS). **VM-Last:** Einzelmessung
auf der geteilten Cloud-VM direkt nach dem langen Root-Testlauf, kein
Vorher/Nachher-Paar; die absoluten FPS schwanken je VM-Last (Runde 37 lag im
selben Werkzeug bei 300.9 FPS, Runde 25 bei 318.5 FPS) und sind nur innerhalb
einer Messreihe vergleichbar.

Runde-37-Lauf (frischer Build): `make -C systems/gb -j4 test`: **403 Tests,
1.063.265 Checks, 0 Fehler**. `statecheck.mjs tests/roms/gb`: **83 ROMs, 83
OK**; `compat.mjs tests/roms`: **83 ROMs, 83 OK**; Cross-Compat über
`systems/gb/build/roms`: **132 ROMs, 132 OK**; `statecheck.mjs
systems/gb/build/roms`: **132 ROMs, 132 OK**; `make -C systems/gb
test-roms-repo`: Skip-Liste greift, der 83er-Katalog in `tests/roms/gb`
bleibt unverändert (build/roms: 133 Dateien = 132 `.gb` + `boot_rom_round37.bin`).
Root `npm test`: **1400 Tests, 0 Fehler** (Dauer 673222 ms auf dieser VM).
`npm run roms:check`: **248 Dateien in 248 Katalog-Einträgen (113 NES, 83
GB, 23 SMS/GG, 29 PSX), 0 fehlend, 0 überzählig**. `npm run build`:
**451 Dateien, 57898.9 KiB in `dist/`**. WASM mit Emscripten 3.1.74 neu
gebaut: `gb_core.wasm` 267944 Byte, `gb_core.mjs` 34784 Byte.
`bench.mjs` (83 ROMs × 300 Frames = 24900 Frames): **82743.8 ms, 300.9
FPS**, P95 6.7 ms; langsamster `cgb_round21_test.gb` (164.1 FPS),
schnellster `stop_test.gb` (1154.9 FPS). **VM-Lautstärke:** Die VM war in
diesem Lauf langsam/ausgelastet (Runde 25 lag bei 318.5 FPS, ältere
Läufe bei 578.7 FPS); die absoluten FPS sind nur innerhalb derselben
Messreihe vergleichbar.

Runde-25-Lauf (frischer Build, `make -j4 test`): **299 Tests, 1.004.639
Checks, 0 Fehler** (vorher 294/95726); WASM `wasm/gb_core.wasm` neu gebaut
(223670 Byte, `gb_core.mjs` 18135 Byte). Root `npm test`: **1056 Tests,
alle grün** (inkl. vier GB-Compat-Tests mit 83 eigenen ROMs × 300 Frames,
vier Statecheck-Tests, drei Bench-Tests und zwei Runde-19-WASM-Tests);
`npm test --prefix frontend`: **324 Tests, alle grün** (Katalog auf 179
Einträge/83 GB nachgezogen, i18n-Zählung 179). Save-State bleibt PGB1 v5
mit Block `GB23` (8352 Byte); `tools/statecheck.mjs` setzt eine feste
Host-Zeit, damit TAMA5-/HuC3-RTC-Stände deterministisch byteidentisch laden.

Runde-24-Lauf (frischer Build, `make -j4 test`): **294 Tests, 95726
Checks, 0 Fehler** (vorher 290/81220), keine neuen Compiler-Warnungen mit
`-Wall -Wextra -Wpedantic` (die bekannten `-Wclass-memaccess`-Warnungen im
Legacy-Deserialisierer von PPU/GameBoy bestehen unverändert); WASM
`wasm/gb_core.wasm` neu gebaut (223646 Byte, `gb_core.mjs` 18135 Byte).
Root `npm test`: **1045 Tests, alle grün** (inkl. vier GB-Compat-Tests in
`tests/gb/compatRunner.test.js` mit 81 eigenen ROMs × 300 Frames,
rekursiven Ordnern/Endungen/Ordner-Zusammenfassung, drei
Benchmark-Tests mit P95/langsamsten Einzelframes, vier
Statecheck-Tests in `tests/gb/statecheck.test.js` sowie zwei
Runde-19-WASM-Tests in `tests/gb/round19.test.js`);
`npm test --prefix frontend`: **319 Tests, alle grün** (Katalog auf 173
Einträge/81 GB nachgezogen, i18n-Zählung 173).

Runde-36-Prüfläufe: `make -C systems/gb -j4 test` **394 Tests, 1.054.316 Checks,
0 Fehler**; `node systems/gb/tools/statecheck.mjs tests/roms/gb` **83 OK, 0 FAIL**;
`node systems/gb/tools/compat.mjs tests/roms` **83 OK, 0 FAIL, 0 UNSUPPORTED**;
Cross-Compat `node systems/gb/tools/compat.mjs systems/gb/build/roms` **123 OK,
0 FAIL, 0 UNSUPPORTED** und `statecheck.mjs systems/gb/build/roms` **123 OK, 0 FAIL**;
`npm run roms:check` **241 Dateien = 241 Katalogeinträge (113 NES, 83 GB, 23 SMS/GG,
22 PSX), 0 fehlend, 0 überzählig**; `npm run build` **441 Dateien, 57597.2 KiB**;
WASM `wasm/gb_core.wasm` neu gebaut mit Emscripten 3.1.74 (267485 Byte,
`gb_core.mjs` 34784 Byte); Root-Compat `node scripts/compat.js tests/roms --jobs 4`
**136 ROMs: 136 OK, 0 FAIL, 0 UNSUPPORTED** (113 NES, 23 SMS/GG); Root
`npm test`: **1368 Tests, alle grün** (Dauer 503,6 s).

Runde-25-Prüfläufe: `node systems/gb/tools/statecheck.mjs` **83 OK, 0 FAIL**;
`node systems/gb/tools/compat.mjs` **83 OK, 0 FAIL, 0 UNSUPPORTED**;
`node systems/gb/tools/bench.mjs --compat --json` **83 ROMs, 24900 Frames,
78171,2 ms / 318,5 FPS, P95 6,807 ms**; `npm run roms:check` **179 Dateien
= 179 Katalogeinträge (89 NES, 83 GB, 7 SMS/GG)**; `npm run bench` (NES):
**89 ROMs, 26700 Frames, 222480,2 ms / 120,0 FPS, P95 16,4 ms, 89/89
innerhalb der Schwelle** (VM rund 20 % langsamer als Runde 30, Regression
grün).

Runde-26-Prüfläufe: `make -C systems/gb -j4 test` **304 Tests, 1.008.715
Checks, 0 Fehler** (vorher 299/1.004.639); Root `npm test` **1067 Tests,
alle grün**; `npm test --prefix frontend` **328 Tests, alle grün**;
`node systems/gb/tools/statecheck.mjs` **83 OK, 0 FAIL**; `node
systems/gb/tools/compat.mjs` **83 OK, 0 FAIL, 0 UNSUPPORTED**; `npm run
roms:check` **184 Dateien = 184 Katalogeinträge (94 NES, 83 GB, 7 SMS/GG)**;
`node systems/gb/tools/bench.mjs --compat --json` (83 Katalog-ROMs × 300
Frames): vorher **72185,1 ms / 344,9 FPS / P95 5,878 ms**, nachher
**47742,7 ms / 521,5 FPS / P95 3,710 ms** (die VM war im Vorher-Lauf
stärker belastet; die Differenz ist kein belastbarer Geschwindigkeits-
gewinn, nur der geforderte Vorher-/Nachher-Lauf).

Runde-28-Prüfläufe: `make -C systems/gb -j4 test` **321 Tests, 1.019.785
Checks, 0 Fehler** (vorher 312/1.016.707); WASM `wasm/gb_core.wasm` mit
Emscripten 3.1.74 neu gebaut (263472 Byte, `gb_core.mjs` 34784 Byte);
Root `npm test` **1098 Tests, alle grün**; `npm test --prefix frontend`
**337 Tests, alle grün**; `node systems/gb/tools/statecheck.mjs` **83 OK,
0 FAIL**; `node systems/gb/tools/compat.mjs` **83 OK, 0 FAIL, 0
UNSUPPORTED**; `npm run roms:check` **198 Dateien = 198 Katalogeinträge
(108 NES, 83 GB, 7 SMS/GG), 0 fehlend, 0 überzählig**; `node
systems/gb/tools/bench.mjs --compat --json` (83 Katalog-ROMs × 300 Frames
= 24900 Frames): vorher **39877,2 ms / 624,4 FPS / P95 2,331 ms** (alter
WASM-Stand von `main`), nachher **41419,6 ms / 601,2 FPS / P95 2,438 ms**
(−3,7 % Durchsatz, +0,107 ms P95). Im selben VM-Zustand lief der alte Kern
als Kontrolle **51433,2 ms / 484,1 FPS / P95 4,152 ms**, der neue direkt
danach **41419,6 ms / 601,2 FPS / P95 2,438 ms**; ein früherer Nachher-Lauf
lag bei **92286,5 ms / 269,8 FPS / P95 8,648 ms** (VM-Scheduling). Die VM
rauschte stark; kein belastbarer Rückgang, aber auch kein belastbarer
Geschwindigkeitsgewinn.

Runde-27-Prüfläufe: `make -C systems/gb -j4 test` **312 Tests, 1.016.707
Checks, 0 Fehler** (vorher 304/1.008.715); WASM `wasm/gb_core.wasm` mit
Emscripten 3.1.74 neu gebaut (261360 Byte, `gb_core.mjs` 34784 Byte) und mit
`gb_set_printer_connected`/`gb_printer_events`/`gb_printer_image_byte` sowie
den neuen MBC6-/MBC7-/HuC3-Gettern end-to-end über `printer_test.gb` geprüft;
dabei wurden in `frontend/tests/gb-adapter.test.mjs` zwei seit Runde 26
veraltete Amplituden-Grenzen an die neue Analogkette angepasst (der
Runde-26-WASM-Stand war auf `main` nicht neu gebaut). Root `npm test`
**1079 Tests, alle grün** (inkl. vier GB-Compat-Tests mit 83 ROMs × 300
Frames, vier Statecheck-Tests, drei Bench-Tests und zwei Runde-19-WASM-Tests);
`npm test --prefix frontend` **332 Tests, alle grün**; `node
systems/gb/tools/statecheck.mjs` **83 OK, 0 FAIL**; `node
systems/gb/tools/compat.mjs` **83 OK, 0 FAIL, 0 UNSUPPORTED**; `npm run
roms:check` **191 Dateien = 191 Katalogeinträge (101 NES, 83 GB, 7 SMS/GG)**;
`node systems/gb/tools/bench.mjs --compat --json` (83 Katalog-ROMs × 300
Frames = 24900 Frames): vorher **53981,4 ms / 461,3 FPS / P95 4,080 ms**
(langsamster ROM `double_speed_test.gb` 1130,5 ms; langsamste Einzelframes
`double_speed_test.gb` Frame 40 17,64 ms, `apu_amp_lfsr_test.gb` Frame 17
15,39 ms, `dma_bus_test.gb` Frame 223 12,21 ms), nachher **86401,4 ms /
288,2 FPS / P95 7,963 ms** (langsamster ROM `mbc30_crystal_test.gb`
2289,9 ms; langsamste Frames `mbc7_test.gb` Frame 237 59,82 ms,
`serial_link_slave.gb` Frame 272 53,77 ms, `camera_scene_round24_test.gb`
Frame 290 44,95 ms; die VM war im Nachher-Lauf stark durch Scheduling
gestört). Kontrollpaar im selben VM-Zustand: alter Kern (`707bedc`) **74665,2
ms / 333,5 FPS / P95 6,369 ms** gegen neuen Kern **78975,4 ms / 315,3 FPS /
P95 6,731 ms** (+5,8 % Durchsatz, P95 0,36 ms schlechter, Ausreißer bis
84,56 ms durch VM-Scheduling; keine belastbare Regression, aber auch kein
Geschwindigkeitsgewinn).

Runde-24-Prüfläufe: `node systems/gb/tools/statecheck.mjs` **81 OK, 0 FAIL**;
`node systems/gb/tools/compat.mjs` **81 OK, 0 FAIL, 0 UNSUPPORTED**;
`node systems/gb/tools/bench.mjs --compat --json` **81 ROMs, 24300 Frames,
41988,7 ms / 578,7 FPS, P95 2,931 ms**; `npm run roms:check` **173 Dateien
= 173 Katalogeinträge (85 NES, 81 GB, 7 SMS/GG)**.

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
  inkl. ausstehender Samples/HPF/Kondensator/Wave-Fenster; Runde 12
  korrigiert die Noise-Polarität (Bit 0 = 1 → Volume) im bestehenden
  CH4-Mischer-Test.
- `test_cartridge.cpp`: Header/CGB-Flag, Typ-/Größenzuordnung,
  Header-Größenvalidierung (Codes, Padding, Mapper-Limits, Fehlerfälle),
  ROM-only, MBC1 (Banking, Mode 0/1, RAM, 4-MBit-Modus mit 512 KiB/32 KiB,
  ≥1 MiB nur 8 KiB RAM, MBC1M-Erkennung und -Mapping), MBC2 (4-Bit-RAM,
  Spiegelung, Bank/Enable über A8), MBC3 (ROM, RAM, RTC mit Fake-Uhr, Halt,
  Carry, Serialisierung, `.sav`-Trailer inkl. Host-Zeit-Abgleich/Überlauf/
  Fehlerfälle), MBC5 (9-Bit-Bank, 4-Bit-RAM, 128 KiB, Rumble-Maske/Getter),
  MBC7 (Typ 0x22, 7-Bit-Bank, Dual-Gate, Registerfenster, EEPROM-Pins,
  Serialisierung), Lade-Typ-Tabelle inkl. HuC1/HuC3/MMM01/TAMA5/Camera und
  Serialisierung (v5).
- `test_peripherals.cpp`: SGB-Protokoll (Reset-Puls, Bit-Bang, Header-Pakete
  F1–FB, Checksumme/Flag/Licensee, falsche Header deaktivieren, kein Boot
  ohne Erkennung), PAL01/23/03/12, ATTR_BLK (mehrere Datensätze,
  Auto-Middle, 2 Pakete), ATTR_LIN/DIV/CHR (Umbruch, ungültige Startwerte),
  SOUND/MASK_EN, unbekannte/längelose Kommandos, SGB-ROM mit Handshake,
  Farbbild, Freeze/Schwarz/Farbe-0 und Save-State; Runde 10 erweitert:
  PAL_SET/PAL12/PAL01/PAL23, ATTR_BLK (outside-/inside-only, inside/middle/
  outside, ungültige Anzahl), ATTR_LIN horizontal/vertikal mit
  out-of-range Zeilen, ATTR_CHR vertikal mit Umbruch und gekappter Anzahl,
  MASK_EN 1/2/3/0 inkl. Farbwechsel und `color0_argb`, deterministischer
  Handshake zwischen zwei Instanzen (Pakete, Kommandos, Paletten, Attribute,
  Frame, Save-State identisch) sowie DMG-Fallback ohne Boot-ROM-Handshake;
  Rumble-Callback/MBC7;
  GBC-IR-Port (RP-Bits, Read-Enable, Latch pro Tick, Save-State,
  Doppeltempo, Disconnect, DMG/Kompatibilität) und gekoppeltes `ir_test.gb`;
  STOP-Wartezeit (32770 M-Cycles im neuen Takt, PC/Befehlszähler stehen, Timer/DIV
  eingefroren, PPU läuft, Speed-Flip bei STOP, Save-State mittendrin), CGB-Gerät
  STOP-Halt mit Joypad-Wake/Save-State, DMG-`stop_test.gb`; MBC1M-Erkennung
  (positive Slots/erased, Logo-/Checksummen-Fehler, falscher Slot 2/3,
  Spiegel-Overdump 256 KiB/512 KiB, >8 KiB RAM abgelehnt, RAM-loses Layout,
  MBC1M-ROM) und Runde-8-C-API inkl. Debug-Flags.
- `test_round9.cpp`: HuC1 (festes Low-Fenster Bank 0, 6-Bit-BANK1 inkl.
  Bank 0 und 0→keine-Regel, 4 RAM-Bänke ohne Enable-Gate, 0x6000 ignoriert,
  IR-Mode 0x0E/andere Werte, Save-State), HuC3 (ROM/RAM-Banking, Modes 0/0A/05/0B/0C/0D/0E, Semaphore,
  RTC-Latch/Read/Write, Kommando-Byte-Layout, IR-Stub, `.sav`-Trailer mit
  Host-Zeit-Abgleich, Save-State mit RTC-Offset), MMM01 (Footer-Header,
  Boot-Mapping, Unlock/Mapping, Bank-Bits, Bank-0-Regel, Masken, RAM-Bänke,
  >1 MiB abgelehnt), TAMA5 (Status/ROM-Bänke, gemirrorte Ports, 32-Byte-
  Memory, RTC-Timer/Alarm/freie Pages aus Host-UTC, MCU-Kommandos,
  Ablehnung/Zähler, `.sav`-Memory, Save-State mit RTC-Offset), MBC7
  (Callback/Getter, Latch nur nach Clear, gespeicherte Werte als Fallback,
  Rumble-Bit-Events, kompletter 93C56-Befehlssatz inkl. EWEN/EWDS-Schutz,
  ERASE/ERAL/WRAL, Sequential Read, Adressgrenzen, Pin-Reads, `.sav` 256
  Byte, Save-State), Camera (Mapper/Register-Fenster/Spiegelung/Rejects,
  RAM-Enable und Busy-Sperre, Pause/Resume, exakte Zyklen, Tile-Ausgabe,
  Default-Mock, Save-State mitten im Capture) sowie Systemtests mit den
  sechs neuen ROMs und die Runde-9-C-API (Time-/Accel-/Camera-Callbacks,
  Debug-Wörter `[10]`/`[11]`, v5-Ablehnung kaputter Legacy-Checksummen).
- `test_round10.cpp`: MBC6-Mapper (Banking beider Fenster, ROM/Flash-Auswahl,
  32 KiB RAM in 4-KiB-Fenster, Flash-Freigabe/`/WP`, bankgenaue Unlock-
  Sequenz inkl. falscher Bank und Fenster B, Status auch im Programm-Modus,
  ID C2/81, Page-Programm mit AND und Commit, Sektor-/Chip-Erase,
  Protect/Unprotect Sektor 0, Hidden-Read/Programm/Erase, Save-Datei-Export/Import, Save-State-Roundtrip)
  mit `mbc6_test.gb` bis `MBC6OK` inkl. Adapter-ID 12; Legacy-Konverter
  v1/v2/v3 (drei Layouts)/v4 → v5 mit exakt aufgebauten Blobs (CPU, WRAM/
  HRAM, Cart-RAM/RTC, PPU, APU, Timer, Serial, Joypad, Hardware, SGB),
  Reload als v5, Prüfsummen-/Truncated-Fehler mit Zustands-Restore;
  `timing_test.gb` für Instruction-Kosten, OAM-DMA, HALT-Bug und
  Frame-Grenzen.
- `test_round11.cpp`: GBC-Farbkorrektur mit Farbrampe (an/aus, CGB/Compat,
  DMG unverändert, Save-/Host-Verhalten, C-API); CGB-Prioritätsmatrix
  (LCDC.0 × BG-Attribut × OBJ-Attribut, BG-Index 0), OAM-Priorität mit
  X-Gleichstand (CGB OAM-Index, DMG X dann OAM), Maskierung durch den
  Gewinner; Paletten-Auto-Increment/Wrap/Mode-3-Sperre, BCPS/OCPS-Lesen,
  Kompatibilitätsmodus (VBK `$FE`, gesperrte CGB-Register, BCPD/OCPD ohne
  Auto-Increment), Post-Boot-Register ohne Boot-ROM (CPU CGB/Compat/DMG,
  JOYP, SC, DIV, IF, LCDC, BGP/OBP, APU-Tabelle, KEY1/VBK/HDMA/RP/SVBK,
  BCPS/OCPS, Paletten-RAM); HDMA/GDMA   (Registermasken, write-only, Start
  in Mode 0/LCD aus/VBlank, HALT-Pause, Abbruch/Fortsetzen mit erhaltenen
  Adressen, Neustart mit Bit 7 = 1 und neuer Blockzahl, Zielüberlauf,
  Doppeltempo-Timing); Doppeltempo-Timing
  (32770-M-Cycle-Pause im neuen Takt = 65540/131080 Basis-Dots, Speed-Flip bei STOP, DIV/TIMA-Raten normal/doppelt) und
  `gbc_quality_test.gb`.
- `test_round12.cpp`: Runde 12: Frame-Sequencer exakt (Length 64/256 Schritte
  bei 256 Hz, Envelope 64 Hz, Sweep 128 Hz, DIV-Flanken alle 8192 Basistakte
  normal und im CGB-Doppeltempo), Envelope-Reset/Retrigger an den Grenzen
  0/15, Sweep mit Schritt-0-Overflow ohne Writeback, zweiter Overflow-Prüfung,
  Negate ohne Unterlauf und Mute/HPF-Abfall, CH1/CH2-Frequenz- und
  Sweep-Timer-Timing inkl. Trigger-Feintimer, Noise-LFSR exakt für 15-bit
  und 7-bit (500/400 Takte gegen Referenz, 127-Takt-Zyklus, Lock-up und
  Retrigger, Shift 14/15), Wave-Timing/erster Sample/NR32/aktiver Wave-RAM-
  Zugriff (DMG-Fenster, CGB-Umleitung) und DMG-Retrigger-Korruption, DACs
  pro Kanal, NR52-Power (DMG/CGB-Length, Wave-RAM, Mute), NR51-Panning-Matrix
  und NR50-Volumes, Link-Timing über 4096 T mit IF-Bit auf beiden GameBoy-
  Kernen, Interrupt-Echo-ROM beider Kerne sowie Amplituden-/LFSR-ROM mit
  Phasen-Audiomessung (Stereo, Links-Panning, 15-/7-Bit-Rauschen).
- `test_round13.cpp`: Runde 13: PCM12/PCM34 direkt auf APU- und GameBoy-
  Ebene (Nibble-Mapping CH1–CH4, Direktausgabe unabhängig von NR50/NR51,
  0 ohne aktiven Kanal/DAC/NR52, read-only, DMG `$FF`); DAC-Off-Rampe über
  1024 Basistakte inkl. Sample-Verlauf, Ende bei analog 0 und Save-State
  mitten in der Rampe; HPF mit DC-Abfall und CGB-Koeffizient schneller als
  DMG; Box-Filter identisch für `tick(1/2/4)` und im CGB-Normal-/Doppel-
  tempo (gleiche Basistaktzahl, exakte 44,1-kHz-Framenzahl); Serial-
  Kabelverzögerung (100 Ticks, Slave hinkt nach, letzte Flanke unterwegs),
  gepufferte Taktflanken vor SC.7 (8 Bits, Arming saugt sie sofort ab),
  3-/4-Kern-Ring mit GameBoy-Instanzen (jeder empfängt den Vorgänger),
  CGB-Schnelltakt mit DMG-Partner (262144 Hz klappt, 524288 Hz im
  Doppeltempo taktet DMG nicht), zwei CGB-Kerne im Doppeltempo (genau 32
  M-Cycles für ein Schnelltakt-Byte) und die CGB-Doppeltempo-Echo-ROMs.
- `test_round14_exports.cpp`: Runde-14-Exporte: `gb_serial_connect_ring` (gültige
  Ringe 2–4 Kerne, ungültige Eingaben/NULL, Port-0-Identität), Markeraustausch
  über den Ring, `gb_set_serial_cable_delay` (Klemme 0–65535, Rückgabe,
  Delay 128 T verändert den Bytezeitpunkt), `gb_pcm` (`$76`/`$77` CGB-Werte,
  DMG `$FF`, ungültige Register/NULL −1) und Disconnect.
- `test_round14.cpp`: Runde 14: Save-State-v5-Rückwärtskompatibilität mit
  eingefrorenem Runde-12-Blob (Laden, Resave exakt +40 Byte, Roundtrip,
  laufende Audio-Erzeugung, kaputter/überhängender v5-State wird abgelehnt
  und der vorherige Zustand exakt wiederhergestellt), Timer (DIV-Reset-
  Fallflanke für alle vier Taktquellen, TAC-Umschalt-/Disable-/Enable-
  Flanken, Überlauf über TAC-Flanke mit 4-Takt- Reload-Verzögerung, normaler
  Überlauf-/Reload-Zeitpunkt), PPU (LYC=150/153 in VBlank, LYC=153-LY-Umschlag
  bei Dot 4, LYC=0-Match auf Zeile 153 statt Zeile 0, erster Frame nach
  LCD-on mit LYC=0, OAM-/STAT-Flanken-Timing normal vs. CGB-Doppeltempo
exakt auf dem Dot, inkl. Doppeltempo-LYC=0), HDMA/GDMA (3-Block-GDMA mit
  LCD aus, HBlank-Abbruch mit erhaltenen Adressen, Neustart während aktivem
  Transfer mit neuer Blockzahl in Mode 0 sofort und in Mode 2 erst zum
  nächsten HBlank), HuC1-Kornerfälle (Bankmaske/Bank 0, Low-Fenster fest,
  0x6000 ignoriert, RAM ohne Enable, IR-Umschaltung, Save-State) und MBC7
  (Gate-1-Reset von Gate 2, Latch einmalig/Clear, Rumble, Pin-Register,
  EWEN-Schutz, Leading-Zeros, Dummy-0, Sequential Read, CS-Abbruch, ERAL/
  WRAL, Save-State mitten in der READ-Datenphase) sowie die System-ROMs
  `timer_corners_test.gb` und `lyc_vblank_test.gb`.
- `test_round15.cpp`: Runde 15: OAM-DMA (exakte 161 M-Cycles für Host und
  CPU, Restart/Abbruch per FF46, DMG- und CGB-Buskonflikte inkl. VRAM-,
  ROM- und WRAM-Quellen, PPU Mode-2-Hide/Mode-3-Korruption, Start mitten im
  HBlank mit exakter Dot-Zeitachse, parallele OAM-DMA-/HBlank-HDMA-
  Transfers), CPU (HALT-Bug mit offenem IE, HALT mit IF=0, STOP-Halt mit
  DIV-Reset/Timer-Freeze/stale Wake-Edge/Joypad-Wake, Interrupt-Latenz mit
  Bus-Log über 5 M-Cycles, EI;NOP/EI;DI/EI;HALT, doppelte IRQs auf einer
  Flanke), Joypad (P1-Schreiblogik inkl. Bits 4/5, abgezogenes Kabel, alle
  vier Richtungen und Tasten gleichzeitig, Flanken/Wake-Edge/Save-State),
  MBC3-RTC (Latch-Bitflanke, Halt, Tag-511-Überlauf, Save-State laufender
  und angehaltener Uhr, Nachlauf ab Laden, System-Roundtrip) und MBC5-
  Rumble (eigenes Motorbyte, Callback beim Laden, Legacy-v5-Fallback mit
  neu berechneter Prüfsumme, Nicht-Rumble-MBC5 unverändert) sowie die drei
  neuen ROMs `dma_corners_test.gb`, `cgb_dma_corners_test.gb` und
  `joypad_corners_test.gb`.
- `test_round17.cpp`: Runde 17: aktualisierte/neue ROMs (`mbc6_test.gb`,
  `mbc7_edge_test.gb`, `mmm01_test.gb`, `mmm01_lock_test.gb`) im kompletten
  GameBoy; MBC6-Unlock über CPU-Schreibzugriffe (falsche Bank wirkungslos,
  Bank 2/1 öffnet ID-Modus, Status im Programmiermodus); MBC7-Gates,
  Enable2-Muster, Latch/Clear mit Host-Callback, Rumble-Wechsel,
  WRITE/EWEN/EWDS/ERASE/WRAL/ERAL; Standard-Kabeldelay 8 T-Cycles zwischen
  zwei GameBoy-Kernen (Master bei 4096 T fertig, Slave eine Flanke später)
  und expliziter Override 0. Dazu `tests/gb/compatRunner.test.js`: drei
  Node-Tests für Default 300 Frames, alle 53 ROMs 300 Frames OK, synthetische
  FAIL/UNSUPPORTED-Fälle (zu klein, CPU-Lock, Reset-Loop, Typ 0x99),
  Stop-on-Error, Ordnerfehler und CLI-Exitcodes 0/1/2.
- `test_round18.cpp`: Runde 18: DIV-Write-/STOP-Frame-Sequencer-Fallflanke
  normal und im CGB-Doppeltempo (sofortiger Schritt, exakte Position im
  M-Cycle, kein Doppel-Clock), Sweep-Pace-0-Write deaktiviert Iterationen
  sofort, erneutes Setzen ungleich 0 lädt Timer neu und berechnet beim
  nächsten Sweep-Clock, Trigger-Overflow bei Pace 0, Retrigger setzt
  Sweep-Timer/Shadow/Negate-Flag zurück, Length ohne Enable bleibt erhalten,
  Length-Enable auf ungeradem Schritt, Envelope-Retrigger-Timer (Schritt 7
  +1) und Envelope-Neustart nach Stopp, DMG/CGB-Wave-RAM während/nach
  Wiedergabe, inaktiver Kanal liefert digital 0 an `channel_digital`/PCM,
  DAC-Off-Fade eines inaktiven Kanals ab analog +15; Save-State-Trailer
  `ROM1`+ROM-FNV-1a, Ablehnung eines States mit anderem ROM (Zustand
  unverändert, klare Meldung), manipulierte Prüfsumme; `apu_round18_test.gb`
  über den Serial-Port (`R18OK`, Marker 0xC010=0x5A).
- `test_round19.cpp`: Runde 19: HBlank-Blockzeit normal (2 Bytes/M-Cycle,
  8 M-Cycles für 16 Bytes, Blockende innerhalb des 204-Dot-HBlanks, freie
  CPU-Zyklen danach, nächster Block erst am nächsten HBlank), GDMA-Blockzeit
  und CPU-Stopp (2 Blöcke = 64 T Stall), Abbruch mitten im Block per HDMA5
  Bit 7=0 (Status `0x80|Rest`, Quell-/Zielzeiger erhalten, keine weiteren
  Kopien in späteren HBlanks) und Neustart mit Bit 7=1 (aus aktuellem Zeiger)
  sowie Doppeltempo (HBlank 16 CPU-M-Cycles/Block, 1 Byte/Tick, GDMA 128 T
  Stall für 2 Blöcke, Abbruch/Neustart); die vier CGB-Test-ROMs mit festen
  Bildern und Pixelprüfungen (Attribute/Bank 1/Flips/Priorität, 8 BG- und
  8 OBJ-Paletten, BG/OBJ-Prioritätsmatrix inkl. BG-Index 0/OAM-Maske/
  OAM-Index, LCDC.0=0); Rumble-Ereigniszähler (Callback, gleicher Pegel ohne
  Ereignis, `unload()` beim ROM-Wechsel, C-API `gb_rumble_events`,
  WASM-Export) sowie Save-State v5 mit 4-Byte-Zähler (Version bleibt 5,
  Roundtrip, gleicher Pegel, Legacy-v5-Blob ohne Zähler, fremde ROM und
  Trailing-Garbage abgelehnt).
- `test_round20.cpp`: Runde 20: Link-Ring-Stream über 60 Frames mit
  `link_stream_master.gb`/`link_stream_slave.gb` (Lockstep bis 60 × 70224
  T-Cycles, mindestens 500 Bytes, jedes gesendete/empfangene Paar bitgenau,
  Zähler/Fehlerbyte), Kabelversatz 0/8 T und Taktpolarität mit vertauschten
  Rollen, Abschalten eines Partners mitten im Transfer (Teilbits bleiben in
  SB, sauberer Neustart), HALT-Aufwachen durch Timer- und Serial-IRQ,
  STOP-Low-Power-Halt mit Serial-Weckung (Timer/DIV eingefroren, PC bleibt,
  IME=0/1, softwaregeschriebene IF-Bits wecken nicht) sowie Taktwechsel
  normal/doppelt an den Randpunkten (32770 M-Cycles im neuen Takt =
  65540/131080 Basis-Dots, PPU-/Serial-/Timer-Position, STOP mit/ohne Prepare
  im Doppeltempo).
- `test_round22.cpp`: Runde 22: MBC30-Erkennung/Banking/RAM/RTC und
  Legacy-ROM-Ablehnung, Camera-Sensor/Schieberegister/Pause/Matrix/Invert
  und GB22-State, Tilt-Modell (Kalibrierung, Rate, Klemmen, Ereignisse,
  Callback, State/Legacy), HuC3-Status/IR-Kopplung/Save-State und
  MBC5-Rumble-Regression, TAMA5-Stopp/Start/Alarm/State, GBC-IR-Delay/
  Enable/Fade/Resync/State/Legacy, alle sieben neuen Test-ROMs (MBC30,
  Camera, Tilt, HuC3 gekoppelt, TAMA5, IR gekoppelt, SGB) und die neuen
  C-API-Exporte.
- `test_round23.cpp`: Runde 23: vier Testfall-Sammlungen mit klaren
  Erwartungswerten – Camera-Grid (Raw-Callback 128×112 8 Bit, Zellzuordnung,
  Komparator-Grenzen, Invert, Nullmatrix, Legacy-Callback auf `level*85`,
  ROM `camera_grid_round23_test.gb`), Tilt (Skala `0x70` Counts/g, Rundung,
  +X/+Y-Richtung, Clamp, Latch 0x55/0xAA, ROM `tilt_round23_test.gb`),
  HuC3-IR (Mode E Bits, Maske `0x7C`, Bit 1 = 0, Lichtkopplung, zwei Kerne,
  ROM `huc3_ir_round23_test.gb`) und SGB-Objekte (OBJ_TRN-Control Bits 0–1,
  Paletten nur bei Bit 1, OAM-Latch aus `$8F90–$8FF5`, 8×8/16×16/Flips,
  Paletten-Wrap, `obj_pixel`/`compose_frame_with_objects`, OAM pro Frame,
  ROM `sgb_obj_round23_test.gb`); dazu GB23-Block (8352 Byte), GB22- und
  v5-Legacy inkl. Zurücksetzen, unbekannter Tag und C-API.
- `test_round24.cpp`: Runde 24: Camera-Sensor-Modell (M64282FP-Kurven,
  Dither-Matrix flach/Bayer/2×2-Blöcke, Scene-Callback-Vorrang, ROM
  `camera_scene_round24_test.gb`, erwartete Tiles aus Spannungen und Matrix,
  deterministisches Rauschen, Exposure/Invert/Extraktion, C-API),
  SGB-Scanline-Grenzen (Priorität 3 vs 0–2, OAM-Priorität, X=256/504,
  17/18 16×16-Sprites = 34/36 Sliver, X=256-Slotverbrauch, Y-Wrap,
  compose), MBC30-Regel (beide ROMs; Runde 26: 32 KiB+RAM 0x05 wird MBC30,
  128 KiB/0x04 wird abgelehnt, 4 MiB mit ≤2-MiB-Header/0x03 bleibt MBC3
  und scheitert am ROM-Limit, bogus Header abgelehnt, No-RAM bleibt MBC3,
  4 MiB+32 KiB MBC30, Typ 0x12+64 KiB MBC30) und IR-Konstante.
- `test_round26.cpp`: Runde 26: Analogkette (Konstanten DMG/CGB-Offset
  und -Spanne, 1-Pol-RC-Grenzfrequenzen, RMS-Frequenzgang DMG/CGB inkl.
  nicht-idealer Dämpfung, exakte 1024-Basistakt-DAC-Off-Rampe Tick für
  Tick in beide Richtungen, Save-State-Roundtrip mitten im Ton, Blob
  weiter 242 Byte), Mesen-Zombie-Writes exhaustiv über alle 256 NR22-Werte
  für laufende und gestoppte Hüllkurven plus CH1/CH4-Stichproben und
  WriteRegister bei ausgeschaltetem Kanal, Power-On-FS-Skip für DMG/CGB
  inkl. Extra-Length-Clock und Trigger-Length-Quirk (126 vs. 127 Calls),
  VIN-Default 0 (schwebender Pin stumm, `set_vin_level(15)` weiter aktiv),
  Test-ROM `apu_round26_test.gb` mit WRAM-Zustand, stabilem Endakkord
  (Volumes 10/7/12) und 300-Frame-Audio-Hash `0x824078A9` über 442916
  Samples (FNV-1a 32 über interleaved int16 L/R).
- `test_round25.cpp`: Runde 25 (Box-LPF-Teil durch den Runde-26-RC-LPF
  ersetzt): CH3-Trigger-Delay (Timer `2*(2048-freq)+6`,
  erster Fetch, letzter Sample-Puffer bleibt), CGB-/DMG-Wave-RAM-Mapping
  `pos >> 1` inklusive drittem Sample (FF30 liefert Byte 1), DMG-Fenster und
  Retrigger-Korruption mit Quellbyte `((pos+1)>>1)&15`, Frequenz-Grenzen;
  Sweep-Overflow/Clamp, Negate, Pace 0, Envelope-Grenzen, Length-Maxima und
  Frame-Sequencer-Zuordnung mit DIV-APU-512-Hz-Flanken normal und doppelt;
  DC-Offset/HPF (DMG- vs. CGB-Koeffizient), alle DACs aus plus VIN,
  44,1-kHz-LPF (Runde 26: 1-Pol-RC-Modell statt Box-Filter);
  Doppeltempo-Umschaltung mitten in der Zeile und
  mehrfaches Umschalten (exakte Dots, Save-State mitten im Doppeltempo-zu-
  Normal-Wait mit Version 5 und 31770 Rest-M-Cycles, CPU-/DIV/TIMA-/APU-
  Raten) sowie beide neuen ROMs inklusive gespeicherter Messwerte.
- `test_round16.cpp`: Runde 16: PPU (VRAM/OAM-Zugriff bei LCD-Off, LCD-Off
  mitten im Frame setzt LY/Mode/STAT zurück, erster Frame nach LCD-On ohne
  Altlasten, WY-Latch und WX-Änderungen/Retrigger mid-scanline, FIFO-nahes
  Sprites→Fenster-Umschalten, Fenster-Zeilenzähler über angezeigte Zeilen),
  SGB (Befehle $00–$19 inkl. Paletten-/Attributdateien, ATTR_SET/ATTR_TRN,
  Border CHR_TRN/PCT_TRN, SOU_TRN/DATA_SND/DATA_TRN/JUMP, MLT_REQ mit
  P1-Spieler-IDs, OBJ_TRN/PAL_PRI, vier Sound-Einheiten im Audiomix), MBC1-
  Multicart-Varianten (vier 256 KiB und zwei 512 KiB, Bank-0-Abbildung in
  allen vier Mode-/BANK2-Kombinationen, Variantengetter/C-API), RAM-Header-
  Größen 2/8/16/32/64/128 KiB inkl. Code 0x06 und falsch deklarierter Größen
  (Code 0 bei RAM-Typ, RAM-Code bei Nicht-RAM-Typ, MBC2 fest) sowie die vier
  neuen ROMs `sgb_round16_test.gb`, `ppu_round16_test.gb`,
  `mbc1_2x512_test.gb` und `ram16_test.gb`.
- `test_system.cpp`: komplette Maschine mit den unten beschriebenen
  Test-ROMs, Post-Boot-Zustand, Joypad-Eingaben, Doppeltempo (ROM-Test,
  CPU-Cycles/Befehle pro Frame ~2×, Timer/DIV pro PPU-Dot 2×, Serial-Transfers
  pro PPU-Zeit 2×, APU-Samples/Frame gleich, DIV-Reset durch STOP, KEY1 auf
  DMG ignoriert), MBC5-8-MiB-ROM/128-KiB-RAM-Test, progressives GDMA/HDMA
  (Start-Delay, 2 Bytes/M-Cycle normal bzw. 1 Byte/M-Cycle doppelt, Pause
  8/16 M-Cycles pro Block, HBlank-Start, Ziel-Bank), WRAM-Bänke,
  OAM-DMA-Mikrotiming (DMG-Busblockade außer HRAM/FF46, Quell-WRAM nicht
  mehr live lesbar, verworfene VRAM/OAM-Writes) und Buskonflikt-Test,
  Save-State v5 (Bild/PPU/Audio-Samples sofort, Serial-Transfer mitten im
  Transfer, STOP-Wartezeit, Legacy-v1–v4-Ablehnung bei kaputter Prüfsumme),
  Boot-ROM-Pfad DMG/CGB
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
145 `.gb`-Test-ROMs (davon 5 neue in Runde 40) sowie den 256-Byte-Boot-ROM
`boot_rom_round37.bin` nach `build/roms/` (nicht eingecheckt; Kopien für die
JS-Tests, die Browser-Testseite und den Kompatibilitätslauf liegen in
`tests/roms/gb/`, der 83er-Katalog bleibt unverändert). Runde 39 erzeugt mit
`tools/make_conformance_roms.py` zusätzlich 13 Konformitäts-ROMs (siehe
Runde 39). Alle Bytes sind
selbst erzeugt; es sind **keine** Nintendo-ROMs, BIOS- oder Boot-ROM-Dateien
enthalten (die Boot-ROM-Tests bauen ihre Mini-Boot-ROMs als Byte-Arrays im
C++-Testcode bzw. im JS-Test; Runde 37 nutzt den generierten eigenen
256-Byte-Boot-ROM):

| ROM | Was es prüft |
| --- | --- |
| `dmg_basic.gb` | ROM-only/DMG: druckt `GBOK` über den Serial-Port, schaltet das LCD an, zeigt BG-Tiles, einen Sprite und reagiert auf A/B (Palette umschalten, `A`/`B` senden) |
| `cgb_basic.gb` | CGB-Erkennung (Flag 0x80): `CGBOK`, VRAM-Bank 1 als Attributkarte, BG-Paletten 0/1 (rot/grün) |
| `cgb_attr_test.gb` | CGB (Flag 0x80, ROM-only, 32 KiB): festes Bild aus Tile-Attributen in VRAM-Bank 1 (BG-Palette 0/1, H-/V-Flip, Bank-1-Tile, BG-Priorität) mit zwei Sprites (über normaler Zelle gewinnt der Sprite, über Prioritätszelle verdeckt); Marker 0xC010=0x5A, `CATOK` |
| `cgb_palette_test.gb` | CGB (Flag 0x80): festes Bild mit allen 8 BG-Paletten (2-Pixel-Streifen je Farbindex in Zeile 0) und allen 8 OBJ-Paletten (8 Sprites, Y=96, X=8+16p), RGB555-Tabellen; Marker 0xC010=0x5A, `CPALOK` |
| `cgb_priority_test.gb` | CGB (Flag 0x80, LCDC=0x93): BG/OBJ-Prioritätsmatrix (BG-Prio × OBJ-Prio, BG-Index 0, OAM-Maske 5/6, OAM-Index-Reihenfolge 7/8) mit BG rot vs. OBJ weiß/gelb; Marker 0xC010=0x5A, `CPRI93` |
| `cgb_priority_lcdc0_test.gb` | CGB (Flag 0x80, LCDC=0x92): gleiche Prioritätsanordnung mit LCDC.0=0 – Sprites immer über BG, BG bleibt sichtbar; Marker 0xC010=0x5A, `CPRI92` |
| `apu_test.gb` | DMG ohne LCD: schaltet die APU ein und spielt eine 256-Hz-Rechteckwelle auf Kanal 2 (Audio-Samples im Adapter-Test) |
| `mbc1_test.gb` | MBC1: Bänke 2/3/1, RAM-Enable/Write/Read/Disable über 0xA000, `MBC1OK` |
| `mbc2_test.gb` | MBC2: ROM-Bank 2/0→1, RAM-Enable über A8=0, 4-Bit-Werte, Spiegelung, Disable, `MBC2OK` |
| `mbc3_test.gb` | MBC3: Bänke 5/1, RAM-Bänke 1/2, `MBC3OK` (ohne RTC) |
| `mbc3_rtc_test.gb` | MBC3+RTC: RTC-Register setzen/latchen/lesen, RAM-Marker 0x42, `RTCOK` |
| `mbc5_test.gb` | MBC5: Bank 0/5/31, RAM-Bänke 2/3, `MBC5OK` |
| `mbc5_large_test.gb` | MBC5 8 MiB (512 Bänke, 9-Bit-Bank inkl. Bit 8, Bank 0 im High-Fenster) und 128 KiB RAM (4-Bit-Bank 0/5/15, Maske), Marker 0xC010=0x5A/0xEE, `MBC5LOK`/`MBC5LNO` |
| `double_speed_test.gb` | CGB-Doppeltempo: KEY1/STOP, DIV-Reset, KEY1 danach, fester Zähl-Loop pro PPU-Frame normal vs. doppelt (~2×), Zähler in 0xC000–0xC003, KEY1 in 0xC004, Marker 0xC010, `SPEEDOK`/`SPEEDNO` |
| `gbc_quality_test.gb` | CGB Runde 11: DIV/TIMA pro Frame bzw. 16 Zeilen normal vs. doppelt (TAC=0x04), KEY1/STOP inkl. DIV-Reset, GDMA 2 Blöcke und HBlank-HDMA 2 Blöcke im Doppeltempo, HDMA1 write-only; Messwerte in 0xC000–0xC004, Marker 0xC010, `GBCQOK`/`GBCQNO` |
| `serial_link_master.gb` | Serial-Master (interner Takt): sendet 0x31/0x32, erwartet 0xA1/0xA2, schreibt Empfang nach 0xC000/0xC001 und Marker 0x5A/0xEE nach 0xC010, druckt `LINKOK`/`LINKNO` |
| `serial_link_slave.gb` | Serial-Slave (externer Takt): wartet auf 8-Bit-Transfers, antwortet 0xA1/0xA2, erwartet 0x31/0x32, Marker 0xC010 |
| `link_echo_master.gb` | Serial-Master (interner Takt), Runde 12: Interrupt-getriebene Echo-Schleife über 8 Bytes (0x40,0x51,…,0xB7), Serial-IRQ-Vektor 0x58 → Handler 0x300 prüft SB gegen Erwartung und zählt; Hauptschleife armt mit Warteabstand neu; Marker 0xC000–0xC004, 0xC010/0xC011=0x5A bzw. 0xEE |
| `link_echo_slave.gb` | Serial-Slave (externer Takt), Runde 12: gleiche Interrupt-Echo-Schleife, armt extern und echoet die erwartete Sequenz; Marker wie Master |
| `link_echo_cgb_master.gb` | CGB (Flag 0x80), Runde 13: schaltet per KEY1/STOP ins Doppeltempo und betreibt die Interrupt-Echo-Schleife mit CGB-Schnelltakt (SC=0x83, 524288 Hz) über 8 Bytes; Marker wie `link_echo_master.gb` |
| `link_echo_cgb_slave.gb` | CGB (Flag 0x80), Runde 13: Doppeltempo + Extern-Takt, gleiche Interrupt-Echo-Schleife, echoet die 8-Byte-Sequenz; Marker wie Master |
| `link_stream_master.gb` | DMG, Runde 20: LCD aus, Serial-IRQ-HALT-Schleife als Master (interner Takt), sendet `0x40+0x1D*k`, erwartet `0x9E+0x3B*k`; Zähler `0xC000/C001`, Fehler `0xC002`, letztes RX `0xC003`, Re-Arm-Flag `0xC004`, nächstes TX/RX `0xC005/C006` |
| `link_stream_slave.gb` | DMG, Runde 20: gleiche Schleife als Slave (externer Takt), sendet `0x9E+0x3B*k`, erwartet `0x40+0x1D*k`, gleiche Zähler/Marker |
| `link_double_round40_master.gb` | CGB (Flag 0x80), Runde 40: beide CGB per KEY1/STOP im Doppeltempo, Master taktet mit SC=0x83 (524288 Hz) in einer Serial-IRQ-HALT-Schleife 512 Bytes sequenziell (vollduplex, `0x40+0x1D*k` / Slave `0x9E+0x3B*k`), prüft jedes RX-Byte, Zähler C000/C001, Fehler C002, letztes RX C003, Re-Arm C004, TX/RX C005/C006, Marker C010=0x5A/0xEE, `DSPD40OK`/`DSPD40NO` |
| `link_double_round40_slave.gb` | CGB (Flag 0x80), Runde 40: Slave-Seite des 512-Byte-Doppeltempo-Schnelltakt-Streams (SC=0x80 Extern-Takt, gleiche Sequenzen/Zähler/Marker, `DSPD40OK`/`DSPD40NO`) |
| `link_sc_round40_test.gb` | CGB (Flag 0x80), Runde 40: SC-Masken (0x7C/0x7E/0x7D/0xFC/0xFF), Abbruch extern/intern mitten im Byte, Schnell- und Langsamtakt-Abschluss ohne Partner (SB=0xFF, SC=0x7F/0x7D, IF), Marker C010=0x5A/0xEE, `SC40OK`/`SC40NO` |
| `link_stop_round40_master.gb` | DMG, Runde 40: Master wartet auf Slave-Armed, sendet 0xA5 mit internem Takt, prüft IF Bit 3, SB=0x3C und SC.7=0, Marker C010=0x5A/0xEE, `MSTOP40OK`/`MSTOP40NO` |
| `link_stop_round40_slave.gb` | DMG, Runde 40: Slave armt extern (SC=0x80, SB=0x3C) und geht in Low-Power-STOP; Empfang läuft im STOP weiter (SB=0xA5, SC.7=0, IF Bit 3), Auswertung/Druck erst nach Joypad-Wake, Marker C010=0x5A/0xEE, `STOPL40OK`/`STOPL40NO` |
| `audio_wave_test.gb` | DMG ohne LCD: CH3 mit Wellen-RAM 0xF0…, 100%-Pegel, 2048 Hz, NR51 0x44 (Mono-Links/Rechts), für Wave-/Mixer-Referenzwerte |
| `ppu_timing_test.gb` | DMG: LYC-/STAT-IRQ-Handler auf Scanline 10 schreibt SCX=8 mitten im Frame und schaltet das Window (Map 0x9C00, Tile 2) ein; BG wird ab Zeile 10 gescrollt, Window ab x=80; zwei überlappende Sprites prüfen die DMG-X-Priorität; `PPUOK`/`PPUNO` |
| `ppu_stat_test.gb` | DMG: STAT-Write=0 in Mode 2 löst den DMG-Quirk-IRQ aus (IF Bit 1), in Mode 3 bei LY≠LYC nicht; `STATOK`/`STATNO` |
| `apu_quirks_test.gb` | DMG: NR52-Power-Bits, Sweep-Overflow deaktiviert CH1 (und neuer Trigger bei niedriger Frequenz reaktiviert), DMG-Wave-Retrigger-Korruption (Byte 0 = Byte 3), DMG-Wave-Zugriffsfenster liefert das aktuelle Byte statt 0xFF; `APU2OK`/`APU2NO` |
| `apu_amp_lfsr_test.gb` | DMG ohne LCD, vier Phasen mit Marker 0xC000: CH2-Rechteck max. Stereo, CH2 nur links, CH4-Rauschen 15-bit (NR43=0x50), CH4-Rauschen 7-bit (NR43=0x58); C++-Test misst Audio pro Phase (Amplitude, Stereo/Links-Panning, LFSR-Rauschen) und prüft `APU3OK`, Marker 0xC001=0x5A |
| `apu_round18_test.gb` | DMG (ROM-only): Runde 18 – DIV-Write-Frame-Sequencer-Flanken und Length ohne Enable, Extra-Length-Clock, Sweep-Pace-0/Reload/Overflow bei Trigger, Envelope bis Volumen 0, DMG-Wave-RAM-Sperre während Wiedergabe und Freiheit nach DAC aus; Marker 0xC010=0x5A, `R18OK`/`R18NO` |
| `oam_dma_test.gb` | DMG: OAM-DMA aus HRAM gestartet (FF46, Busblockade außer HRAM/FF46: ROM/WRAM/VRAM/OAM/IO liefern 0xFF, Writes verworfen), Byte 0x50 = 0x5A aus Quell-WRAM, nach Ende alle 160 Bytes in OAM, verworfene Writes ohne Wirkung; `DMAOK`/`DMANO` |
| `dma_corners_test.gb` | DMG: OAM-DMA-Neustart per FF46 mitten im Transfer (neue Quelle C3, alte Bytes restlos überschrieben), FF46-Readback; Phase 2 mit VRAM-Quelle 0x80 (nur VRAM/OAM gesperrt, ROM/WRAM/IO les- und schreibbar, verworfener VRAM-Write), Marker 0xC010=0x5A, `DMA2OK`/`DMA2NO` |
| `cgb_dma_corners_test.gb` | CGB (Flag 0x80): OAM-DMA aus WRAM während HBlank-HDMA (CGB-Busregel: WRAM blockiert, ROM/IO nutzbar), beide Engines vollständig (OAM 0..159, VRAM 0x9800/0x9810), zweiter HDMA-Block per LCD-on, Marker 0xC010=0x5A, `CGBDOK`/`CGBDNO` |
| `joypad_corners_test.gb` | DMG: P1-Schreiblogik (Bits 4/5 latchen, Bits 0–3/6–7 ignoriert), abgezogenes Kabel (alle Linien hoch, kein IRQ), wartet auf alle vier Richtungen und Tasten gleichzeitig (P1=$C0), prüft IF-Bit 4 und dass Halten keinen zweiten IRQ auslöst; Marker 0xC010=0x5A, `JOY2OK`/`JOY2NO` |
| `hdma_gdma_test.gb` | CGB: GDMA 2 Blöcke plus 1 Block in VRAM-Bank 1 (VBK-Isolation), HBlank-HDMA 2 Blöcke über zwei HBlanks (FF55 aktiv 0x01, dann 0xFF), Ziel 0x9900/0x9900+kopiert; `HDMAOK`/`HDMANO` |
| `boot_state_test.gb` | Cartridge für den 256-Byte-Scroll-Boot: prüft HRAM-Marker 0x5A, LY≥2, SCX=SCY=8, LCDC=0x91, BGP=0xE4; `BOOTOK`/`BOOTNO` (Boot-ROM selbst wird nur inline im Testcode erzeugt, nicht im Repo) |
| `ppu_fifo_test.gb` | DMG: testet das 8-Pixel-FIFO mit Datenlatch (VRAM-Änderung nach dem Fetch verändert bereits gepufferte Pixel nicht), Window-Zeilenzähler (WX per LYC-Handler erst ab Zeile 1, Zeile 0 bleibt BG) und OBJ-FIFO-Overlap mit DMG-X-Priorität; `FIFOOK` |
| `oam_bug_test.gb` | DMG: löst mit aktiviertem PPU einen OAM-Schreibzugriff in Mode 2 aus und prüft die Korruptionsformel sowie die unberührte Zeile 0 in der OAM; `OAMOK` |
| `lcd_glitch_test.gb` | DMG: schaltet das LCD mitten im Frame aus und wieder ein, prüft STAT/LY/Frame-Verhalten und den Glitch-Frame; `LCDOK` |
| `dma_bus_test.gb` | CGB: prüft OAM-DMA (Byte-Takt, OAM/VRAM-Ziel) und GDMA/HDMA (Per-Dot-Kopien, Bank 0/1, HBlank-Start, FF55-Status) mit CPU-Zugriffen; `DMAOK` |
| `sgb_test.gb` | DMG mit SGB-Flag 0x03: sendet über P1 neun SGB-Kommandos (PAL01/23/03, ATTR_DIV/LIN/CHR sowie zweipaketiges ATTR_BLK, SOUND, MASK_EN 0), richtet BG-Tiles/-Karte für Farbprüfungen ein, Marker 0xC010=0x5A, `SGBOK`/`SGBNO`; Handshake braucht die inline erzeugte SGB-Boot-ROM |
| `rumble_test.gb` | 64 KiB MBC5+Rumble mit LCD und sichtbarer Statusanzeige (`MOTOR ON`/`MOTOR OFF` als 8×8-Font-Tiles, BGP invertiert bei Motor an): erster Motor-Puls bleibt über drei VBlanks an, zweiter Puls mit Bankbits 3 prüft die 8-KiB-RAM-Spiegelung, Events ON/OFF/ON/OFF, Marker 0xC010=0x5A, `RUMBLEOK`/`RUMBLENO` |
| `ir_test.gb` | CGB (Flag 0xC0): Rolle per Start-Taste, Master sendet 0xA5 und erwartet Echo 0x5A, Slave empfängt 0xA5 und echot `~0xA5` = 0x5A, Marker 0xC000/0xC001/0xC010, `IROK`/`IRNO` |
| `stop_test.gb` | DMG: setzt Marker 0xC000=1, führt `STOP` aus (Halt bis Joypad-Flanke), schreibt danach 0xC001=0x5A und Marker 0xC010, `STOPOK` |
| `mbc1m_test.gb` | 1 MiB MBC1M mit vier gültigen Slot-Headern und synthetischem Logo, Bankmarker bei Offset 0x800 pro Bank: prüft 4-Bit-BANK1/Bit-4 ignoriert, BANK2-Bits im High-Fenster, 8-KiB-RAM-Spiegelung, Marker 0xC010=0x5A, `MBC1MOK`/`MBC1MNO` |
| `huc1_test.gb` | 64 KiB HuC1 (0xFF): Low-Fenster fest Bank 0, High-Fenster Bänke 2/0/3 und 6-Bit-Maske (0x20 → Bank 0), RAM-Bänke 0/2/3 ohne Enable-Gate, 0x6000 ignoriert, IR-Modus 0x0E (Read `0xC1` bei Host-Licht, LED-Write, Rückkehr per Wert ≠ 0x0E), Marker 0xC010=0x5A, `HUC1OK`/`HUC1NO` |
| `timer_corners_test.gb` | DMG (ROM-only): Timer-Eckenfälle über DIV-Polling – DIV-Reset-Fallflanke auf Modus 0 (TIMA 0xFF → Overflow → Reload/IRQ), TAC-Disable-Flanke, Enable bei hohem Signal ohne Increment, TAC-Flanke mit TIMA=0xFF → Overflow/Reload TMA; Marker 0xC010=0x5A, `TIMEROK`/`TIMERNO` |
| `lyc_vblank_test.gb` | DMG (ROM-only): LY/LYC-Eckenfälle – STAT-LYC-IRQ auf Zeile 150 und 153, LY=153 → LY=0 bei Dot 4, LYC=0-Match noch in Zeile 153 (Modus 1) statt bei Zeile 0; Marker 0xC010=0x5A, `LYCOK`/`LYCNO` |
| `huc3_test.gb` | 64 KiB HuC3 (0xFE): Bank 2/0, RAM-Bänke 0/2, Mode-0-Read-only, Semaphore, RTC-Latch/Read (Index + Kommando 0x10), Schreiben 45 min/2 Tage (0x30..), Apply 0x61, IR-Stub (Mode E mit Host-Licht 1 erwartet 0x91), Marker 0xC010=0x5A, `HUC3OK`/`HUC3NO` |
| `mmm01_test.gb` | 512 KiB MMM01 mit Footer-Header (Bänke 30/31 booten), Boot-Loader kopiert die Routine nach WRAM 0xC200: Boot-Mapping, Config vor Mapping, Unlock 0x40, Bank-Low/Bank-0-Regel, Mode 0 sperrt RAM-Low (Bank 4), Mode 1 erlaubt Bank 5, Marker 0xC010=0x5A, `MMM01OK`/`MMM01NO` |
| `mmm01_lock_test.gb` | 512 KiB MMM01 mit Footer-Header: RAM-Bank-Maske (Bit 0) erhält gesperrte Low-Bits beim Schreiben, Mode-0 sperrt unmaskierte Low-Bits, Mode-Write-Lock (Bit 6 vor Mapping) verhindert Mode-1-Umschaltung, Bank-4/5-Marker, `MMM01LK`/`MMM01LN` |
| `tama5_test.gb` | 64 KiB TAMA5 (0xFD): Status 0xF1, ROM-Bänke 2/3/1 über Register 0/1, 32-Byte-Memory Write/Read, RTC-Timer (2000-01-02 03:04:05 UTC), Alarm-/Free-Page, MCU Get/Set Minutes, zwei Ablehnungen (Mode 3, Kommando 0x43), Marker 0xC010=0x5A, `TAMA5OK`/`TAMA5NO` |
| `mbc7_test.gb` | 256 KiB MBC7 (0x22): Clear/Latch mit Host-Sensorwerten 0x1234/0xABCD, Rumble 0x48/0x40, 93C56 EWEN, WRITE 0xCAFE an Wort 5, READ zurück, Marker 0xC010=0x5A, `MBC7OK`/`MBC7NO` |
| `mbc7_edge_test.gb` | 256 KiB MBC7 (0x22): geschlossene Gates/Falschwerte 0x41/0x50, Enable1 allein, Latch/Clear mit Default 0x81D0, EWDS blockiert WRITE/ERASE/WRAL/ERAL, EWEN+WRITE/ERASE, WRAL 0xA55A, ERAL, Wort 0/1/127, Marker 0xC010=0x5A, `MBC7EOK`/`MBC7ENO` |
| `camera_test.gb` | 1 MiB Game Boy Camera (0xFC): Capture mit N=1/Exposure 0 (32446 M-Cycles), 0x80-gespiegelte Register, SRAM-Bank 0 nach Capture, Bytes A100/A101/AEFF nach C000–C002, Marker 0xC010=0x5A, `CAMERAOK` |
| `mbc6_test.gb` | 1 MiB MBC6 (0x20): ROM-Bänke beider Fenster inkl. Bank 0x7F, RAM-A/B-Bänke in 4-KiB-Fenstern, Flash-Freigabe, falsche Bank-Unlock abgelehnt, bankgenaue AA/55-Sequenz (Bank 2/1), ID C2/81, Status auch im Page-Programm-Modus, Page-Programmierung mit AND, Sektor-Erase, `/WP`-Schutz für Sektor 0, Protect/Unprotect und Erase, Marker 0xC010=0x5A/0xEE, `MBC6OK`/`MBC6NO` |
| `sgb_round16_test.gb` | DMG mit SGB-Flag 0x03: sendet zehn erweiterte Befehle (ATRC_EN, TEST_EN, DATA_SND, JUMP, CHR_TRN, PCT_TRN, ATTR_SET, OBJ_TRN, PAL_PRI, MLT_REQ), prüft die P1-Spieler-IDs 0xF/0xE, Marker 0xC010=0x5A, `SGBNEW`/`SGBNO`; braucht aktiven SGB-Modus (`set_sgb(true)` oder Boot-ROM) |
| `ppu_round16_test.gb` | DMG: VRAM/OAM-Schreib-/Lesezugriff bei LCD-Off, LCD-Off mitten im Frame (LY/Mode zurück), Window-Schreibzugriffe, sauberer erster Frame nach LCD-On; Marker 0xC010=0x5A, `PPU16OK`/`PPU16NO` |
| `mbc1_2x512_test.gb` | 1 MiB MBC1 mit zwei 512-KiB-Spielen (Header in Bank 0/0x20): Mode-0-/Mode-1-Banking und Bank-0-Abbildung (low fest/High mit BANK2), Marker 0xC010=0x5A, `MBC1VOK`/`MBC1VNO` |
| `ram16_test.gb` | MBC5 mit Header-RAM-Code 0x06 (16 KiB): RAM-Enable, Bänke 0/1 schreiben/lesen, Marker 0xC010=0x5A, `RAM16OK`/`RAM16NO` |
| `timing_test.gb` | DMG-Timing-Probe: 1024 T-Cycles Instruktionsmix über TIMA (16-Cycle-Ticks), OAM-DMA aus HRAM mit Poll-Routine und VRAM-Marker (Dauer/Buskonflikt), HALT-Bug mit pending IRQ und IME=0 (`INC A` doppelt), VBlank-Frame-Grenze mit LY=144; Messwerte in 0xC020–0xC026, Marker 0xC010=0x5A/0xEE, `TIMINGOK`/`TIMINGNO` |
| `mbc1_round21_test.gb` | 1 MiB MBC1M (64 Bänke, Code läuft aus WRAM): echte Bankwechsel in Mode 0/1, BANK1-Bit-4 ignoriert (0x10 → 0x11), BANK2-Slot 0x20/0x30, Bank-0-Regel, 8-KiB-RAM, Marker 0xC010=0x5A, `MBC121OK`/`MBC121NO` |
| `mbc2_round21_test.gb` | 256 KiB MBC2 (Typ 0x06): 4-Bit-ROM-Bänke 2/0→1/0xF, 512-Byte-RAM mit oberem Nibble `0xF0`, Spiegelung auf 0x1FF, 0x4000 ignoriert, Marker 0xC010=0x5A, `MBC221OK`/`MBC221NO` |
| `mbc5_round21_test.gb` | 512 KiB MBC5 mit Rumble (Typ 0x1E): 9-Bit-ROM-Bank 0x101/0x100 über 0x2000/0x3000, RAM-Bank und Motor-Bit 3 in 0x4000 getrennt von der ROM-Bank, Motor am Ende aus, Marker 0xC010=0x5A, `MBC521OK`/`MBC521NO` |
| `huc1_round21_test.gb` | 128 KiB HuC1 (Typ 0xFF) mit 32 KiB RAM: festes Low-Fenster, 6-Bit-BANK1 (Bänke 2/0/3), RAM-Bänke 0/2/3/1, IR-Modus 0x0E mit Lesen `0xC0|Licht`, LED-Write, Rückkehr in RAM-Modus, endet mit IR an/LED an/Licht aus, Marker 0xC010=0x5A, `HUC121OK`/`HUC121NO` |
| `apu_round21_test.gb` | DMG (ROM-only): Sweep-Overflow schaltet CH1 ab, Hüllkurve im 64-Hz-Takt, DMG-Wave-RAM-Fenster (aktuelles Byte im Fenster, sonst 0xFF) und Schreibsperre, NR52-Aus setzt NR10–NR51 zurück und behält das Wave-RAM, laufende CH2/CH3-Töne am Ende, Marker 0xC010=0x5A, `APU21OK`/`APU21NO` |
| `ppu_round21_test.gb` | DMG: Fenster-Zeilenzähler (WX/WY, Zeile 0 bleibt BG), STAT-IRQ auf Mode 0/1/2 und LYC mit Sperrlogik, OAM-DMA aus VRAM während Zeile 100 (Sprite 0), LCD-Aus/An-Verhalten, festes Fenster-/Sprite-Bild; Marker 0xC010=0x5A, `PPU21OK`/`PPU21NO` |
| `cgb_round21_test.gb` | CGB (Flag 0x80): BCPS/BCPD- und OCPS/OCPD-Auto-Inkrement inkl. Wrap 63→0 und Lesen ohne Inkrement, VRAM-Bank-1-Attribute und -Tile-Daten (BG-Palette 1, grün/rot), HBlank-HDMA über 40 Blöcke mit STOP-Taktwechsel auf doppeltes Tempo; Marker 0xC010=0x5A, `CGB21OK`/`CGB21NO` |
| `mbc30_test.gb` | 4 MiB MBC3-Header (0x10) wird als MBC30 erkannt: Bank 0x80/0xFF im High-Fenster, alle 8 RAM-Bänke über 64 KiB, RTC-Register 0x08–0x0C selektier-/lesbar, Mapper-ID 13; Marker 0xC010=0x5A, `MB30OK`/`MB30NO` |
| `camera_round22_test.gb` | 1 MiB Camera (0xFC): 8 Sensorregister (A005=0x5A, A001=0x80, A002/3=0, P/M=01, A004=0x08) über das 88-Bit-Schieberegister, Threshold-Matrix A006–A035 und Invert-Bit, Capture liefert Tile 0 = 0xFF/0x00 (Farbe 3/0); Marker 0xC010=0x5A, `CAM22OK`/`CAM22NO` |
| `tilt_test.gb` | 256 KiB MBC7 (0x22): zwei Latch-Runden; Start-Taste gibt die zweite Runde frei, während der Host die Achsen von 0x81D0 auf 0x91D0/0x79D0 kippt; beide Rohpaare in 0xC000–0xC007, Marker 0xC010=0x5A, `TILT22OK` |
| `huc3_round22_test.gb` | 64 KiB HuC3 (0xFE): Status-Handshake 0x62 (0→1→1), zwei gekoppelte Kerne im IR-Modus (Start = Master), Master-LED an/aus, Slave-LED an/aus, Ereigniszähler 2/2, Marker 0xC010=0x5A, `HUC22OK` |
| `tama5_round22_test.gb` | 64 KiB TAMA5 (0xFD): MCU 0x44–0x47 (12:25), Timer-Stopp 0x40, Host-Zeit läuft weiter ohne RTC-Änderung, Start-Taste, 0x41, Host +180 s → 12:28, Alarm 0x51; Marker 0xC010=0x5A, `TAMA22OK` |
| `ir_timing_test.gb` | CGB (Flag 0xC0): zwei gekoppelte Kerne, Start = Master; langer Puls (>3 ms) lässt den Slave-Fade greifen, kurzer Puls setzt ihn zurück, danach Dunkelheit; Marker 0xC010=0x5A, `IR22OK`/`IR22NO` |
| `sgb_round22_test.gb` | DMG mit SGB-Flag 0x03: ICON_EN=3, ATTR_BLK inside+outside ohne Middle, OBJ-CHR_TRN-Hälften 0/1 (Bit 1), PCT_TRN, MASK_EN 1; Marker 0xC010=0x5A, `SGB22OK`/`SGB22NO` |
| `camera_grid_round23_test.gb` | 1 MiB Camera (0xFC): Threshold-Matrix mit vier Zellen (Grenzen r0/r1/r2, Invert), Raw-Callback mit 8-Bit-Muster, Capture-Tiles gegen Erwartung; Marker 0xC010=0x5A, `CAM23OK`/`CAM23NO` |
| `tilt_round23_test.gb` | 256 KiB MBC7 (0x22): mg-Skala (0x70 Counts/g, ±Rundung, +X/+Y-Richtung), 0x55 Clear/0xAA Latch, Clamp; Marker 0xC010=0x5A, `TILT23OK`/`TILT23NO` |
| `huc3_ir_round23_test.gb` | 64 KiB HuC3 (0xFE): Mode E mit cmd/result/light-Kombinationen (Maske 0x7C, Bit 1 = 0), Host- und Peer-Licht, eigenes LED unsichtbar; Marker 0xC010=0x5A, `HUC23OK`/`HUC23NO` |
| `sgb_obj_round23_test.gb` | DMG mit SGB-Flag 0x03: OBJ_TRN-Control/Paletten, OAM aus VRAM `$8F90–$8FF5`, 8×8/16×16/Flips/Paletten 4–7, `obj_pixel`/Frame-Overlay; Marker 0xC010=0x5A, `SGB23OK`/`SGB23NO` |
| `camera_scene_round24_test.gb` | 1 MiB Camera (0xFC): Szenen-Callback 128×112 Lux (A001=0xE4, Exposure 0x2000, A004=0x03, A005=0x80), Bayer-Dither-Matrix (Anker 0x80/0x90/0xA0/0xC0), Capture-Tiles aus Spannungen und Matrix, deterministisches Rauschen; Marker 0xC010=0x5A, `CAM24OK`/`CAM24NO` |
| `mbc30_crystal_test.gb` | 2 MiB MBC3-Typ 0x10 (ROM-Code 0x06, RAM-Code 0x05): wird als MBC30 erkannt, 8 RAM-Bänke, RTC-Register, Bank 0xFF→0x7F; Marker 0xC010=0x5A, `MB30COK`/`MB30CNO` |
| `mbc3_guard_test.gb` | 2 MiB MBC3-Typ 0x12 (ROM-Code 0x06, RAM-Code 0x03): bleibt MBC3 (kein MBC30), RAM-Maskierung 0x80→Bank 1; Marker 0xC010=0x5A, `MB30GOK`/`MB30GNO` |
| `apu_round25_test.gb` | CGB (Flag 0x80): PCM34-Polling über CH3 (pos 1/FF30=0x35, pos 2/drittes Sample: FF30+FF35=0x97, FF35-Write ändert Byte 1→0x6A, pos 3 Sample 0x0A), DAC-Aus über Bytes 0x35/0x6A/0x4C, CH1-Sweep-Overflow; Marker 0xC010=0x5A, `APU25OK`/`APU25NO` |
| `double_speed_round25_test.gb` | CGB (Flag 0x80): N→D/D→N/N→D mitten in Zeile LY5+50 NOPs, KEY1/DIV/LY-Sprung, CPU-Loopzählung ~2×, TIMA-Rate LY1→LY5 ~2×, CH2-Length 32 bleibt nach 4 Frames an und geht innerhalb 6 weiterer Frames aus; Messwerte in 0xC000–0xC009, Marker 0xC010=0x5A, `DSW25OK`/`DSW25NO` |
| `apu_round26_test.gb` | CGB (Flag 0x80, nur `build/roms`): Power-On-Skip mit DIV-APU hoch (CH2-Length-Enable wird sofort extra-getaktet), Zombie-Volumes auf CH1 (0xA8→5, 0xA9→6, 0x07-DAC-Aus→0/off), CH2 (0x59→6, 0x50→10, 0xA8→5) und CH4 (0x98→6) über PCM12/PCM34, NR50=0xFF (VIN floatend = 0), 32 Frames frame-synchrone Zombie-Writes auf CH1/CH2/CH4, danach stabiler Vierkanal-Akkord (Volumes 10/7/12, Envelope-Periode 0); WRAM 0xC000–0xC005, Frame-Zähler 0xC020, Marker 0xC010=0x5A, `APU26OK`/`APU26NO` |
| `printer_test.gb` | CGB (Flag 0x80, nur `build/roms`): Game-Boy-Printer-Pakete (Init, neun 640-Byte-Data-Pakete mit Bandwerten `b*17`, Status, Print 0x02 mit 4 Byte), prüft Antworten 0x00/0x81/Status, Poll bis Druckende, Marker 0xC010=0x5A, `PRNTOK`/`PRNNO` |
| `printer_rle_test.gb` | CGB: Checksummenfehler-Paket (Status 0x01), Init-Recovery (Status 0), RLE-Data-Paket (44×129 + 84 = 5760 Byte 0xAA), Data-End 0x04 mit Länge 0, Status 0x0C→0x0E, Poll bis fertig, Marker 0xC010=0x5A, `PRNROK`/`PRNNO` |
| `ir_burst_master.gb` | CGB: sendet 16-Bit-Burst 0xA5C3 (Sync 4U an/2U aus, Puls 1U/2U, Slot 4U), danach 10U-Pause und einen nach 5 Bits abgebrochenen Burst; Marker 0xC011=0x5A, `IRABOK`/`IRABNO` |
| `ir_burst_slave.gb` | CGB: empfängt 16 Bit in 0xC000/C001, zählt im zweiten Burst die empfangenen Bits bis Timeout (0xC002=5, 0xC003=1), Marker 0xC010/C011=0x5A, `IRBSOK`/`IRBSNO` |
| `mbc6_round27_test.gb` | 1 MiB MBC6 (0x20): zwei Flash-Fenster (Bank 0x10/0x11), Page-Programm 0x55/0xAA, Busy-Bit7=0, Timeout-Bit4 nach Schreiben während Busy, 0xF0 während Busy ignoriert, danach Daten 0x55/0xAA, Marker 0xC010=0x5A, `MBC627OK`/`MBC627NO` |
| `mbc7_round27_test.gb` | 256 KiB MBC7 (0x22): 93LC56 EWEN, WRITE/ERASE/WRAL/ERAL mit DO-low-Prüfung während Busy und CS-Poll bis bereit, Marker 0xC010=0x5A, `MBC7BOK`/`MBC7BNO` |
| `mmm01_lock27_test.gb` | 512 KiB MMM01 mit Footer-Header: Boot-Bänke 30/31, Bank-Low-Maske 0x0E schreibgeschützt (Schreibversuch 0x02 ändert nur ungeschützte Bits), Mapping, Low=4/High=6→5, Marker 0xC010=0x5A, `MMM27OK`/`MMM27NO` |
| `huc3_round27_test.gb` | 64 KiB HuC3 (0xFE): RTC-Minuten 45/Tage 1, danach Zwei-Kern-IR-Handshake (Master-LED an, Slave-Warmup/Fade, Slave-LED an 200 Loops, Master wartet auf Licht/Dunkel), Marker 0xC010=0x5A, `HUC27OK`/`HUC27NO` |
| `ppu_mode3_scroll_test.gb` | DMG (nur `build/roms`): 36 Fälle A–Z,a–j zur Mode-3-Länge (SCX 0–7, SCY 1/7/15/127/200/255, Window WX7/WX0/WX0+SCX1..7/WX10+SCX0/1/2/7/WX7+WY0/WY1/WY5), gemessen über den Mode-0-STAT-Interrupt als M-Cycles nach dem NOP-Sled (4-Dot-Raster); serielle Ausgabe `<Fall>=<k>` (A=036, B–E=037, F–H=038, I–K=036, L–N=038, O=039, P=036, Q=038, R/S=036, T=037, U=038, V–W=038, X–Z=039, a=039, b=038, c/d=039, e=040, f/g/h=038, i=040, j=038), Marker 0xC011=0x5A, 0xC020=36, `PPU28OK`/`PPU28NO` |
| `apu_trigger_phase_test.gb` | CGB (Flag 0xC0, nur `build/roms`): CH1 (Duty 3, Volume 8, Frequenz 0x7C0) aus inaktiv getriggert, `PCM12` nach 63/64 NOPs (Normal) bzw. 129/130 NOPs (Doppeltempo) gelesen; Teil 1 pollt DIV-Bits 5–7 = 0..7 (Bit 4 low) und erwartet je `000,008` (keine DIV-/Frame-Sequencer-Abhängigkeit), Teil 2 beide M-Cycle-Paritäten im Doppeltempo: `P0=000,008` (Phase 0, +10) und `P1=008,008` (Phase 1, +8); serielle Ausgabe `D0..D7=000,008`, `P0`/`P1`, WRAM 0xC000–0xC023, Marker 0xC010=0x5A, `APU29OK`/`APU29NO` |
| `lcd_off_round29_test.gb` | DMG (nur `build/roms`): LCD-off-Muster – LY liest 0, STAT-Mode-Bits 00, LY-Write ignoriert; VRAM 0x8000–0x801F und 0x9FFF sowie OAM 0xFE00 frei schreib-/lesbar; alle STAT-Quellen an ohne STAT-IRQ; LY=LYC-Latch (Match bei LY=0, Latch bei LCD-aus eingefroren, LYC-Write 0x12 wird gespeichert aber erst bei LCD-an verglichen; LCD-an mit LYC=0x12 kein Match, LYC=0 Match); LCD-aus in Mode 3 gibt VRAM/OAM sofort frei (0x8123=0x77, 0xFE10=0x66), nach Re-Enable LY-laufend und Daten erhalten; Marker 0xC010=0x5A, `LCO29OK`/`LCO29NO` |

| `subdot_bus_round30_test.gb` | CGB (Flag 0xC0, nur `build/roms`): 52 Normal- + 164 Doppeltempo-Fälle mit VRAM-Read, OAM-Read und VRAM-Write bei M-Cycle-Offsets (4-/2-Dot-Raster), 648-Byte-Erwartungstabelle bei 0x2000 (Mode 2/3/0, Grenzen 80/252), Ergebnisse 0xC100; Marker 0xC010=0x5A, `SDOT30OK`/`SDOT30NO` |
| `oam_dma_extra_round30_test.gb` | CGB (Flag 0xC0, nur `build/roms`): Extra-OAM `$FEA0–$FEFF` (Muster 0xAA/0xBB/0xCC/0xFF, Writes ignoriert, Mode 2/3 `$FF`), OAM-DMA kopiert 160 Bytes, sperrt OAM und Extra-OAM während des Transfers, HALT-Pause mit anschließender Fertigstellung; Marker 0xC010=0x5A, `DMA30OK`/`DMA30NO` |
| `stop_round30_test.gb` | DMG (nur `build/roms`): STOP mit Joypad-Wake, DIV-Reset/-Freeze (post <3), TIMA ohne Durchlauf, APU-Länge aktiv (FS eingefroren), LCD bei LY=5 eingefroren und danach weiterlaufend; Marker 0xC010=0x5A, `STP30OK`/`STP30NO` |
| `stop_round30_cgb_test.gb` | CGB (Flag 0xC0, nur `build/roms`): gleicher Ablauf mit CGB-Verhalten (LCD/APU-Oszillatoren laufen während STOP weiter, LY ändert sich; Timer/DIV/FS eingefroren); Marker 0xC010=0x5A, `STP30OK`/`STP30NO` |
| `lcd_off_edge_round30_test.gb` | DMG (nur `build/roms`): LCD-aus in Mode 2 und Mode 3 (LY=0, STAT-Mode 00, LYC-Flag erhalten, VRAM/OAM frei, kein STAT-IRQ), STAT-Write gespeichert ohne Quirk, LYC-Write gespeichert ohne Vergleich, Re-Enable mit LYC=5, sofortiges Aus/An in Mode 3; Marker 0xC010=0x5A, `LCO30OK`/`LCO30NO` |
| `lcd_first_line_round31_test.gb` | DMG (nur `build/roms`): erste Zeile nach LCD-on (454 Dots) – STAT sofort Mode 0, kein Mode-2-IRQ, OAM/VRAM offen; Mode 3 mit LY=0, OAM/VRAM `$FF`; Mode 0 mit LY=0/offen; danach LY=1; Marker 0xC010=0x5A, `LCD31OK`/`LCD31NO` |
| `subdot_bus_round31_test.gb` | CGB (Flag 0xC0, nur `build/roms`): 52 Normal- + 164 Doppeltempo-Fälle mit VRAM-Read, OAM-Read, Extra-OAM-Read, OAM-Write und Writeback-Prüfung (5 Ergebnisbytes je Fall in 0xC100); danach Doppeltempo-Zeile 1 Mode-2-Reads und Zeile 2 Mode-2-Writes (0xC600–0xC604); Marker 0xC010=0x5A, `SDOT31OK` |
| `extra_oam_cgb_round31_test.gb` | CGB (Flag 0xC0, nur `build/roms`): CGB-E-Muster `(addr & 0xF0) | (addr >> 4)` über alle 96 Adressen `$FEA0–$FEFF`, Writes ignoriert; Marker 0xC010=0x5A, `XOA31OK`/`XOA31NO` |
| `extra_oam_dmg_round31_test.gb` | DMG (nur `build/roms`): Extra-OAM liest 0/ignoriert Writes, Erstzeilen-Scan offen, Mode 2/3 `$FF`, Mode 0 wieder offen; Marker 0xC010=0x5A, `XOD31OK`/`XOD31NO` |
| `speed_switch_pause_round31_test.gb` | CGB (Flag 0xC0, nur `build/roms`): STOP mit KEY1-Prepare – Timer TIMA 0x40→0xC0 (TAC=0x04), Schnelltakt-Serial fertig (SC.7=0, SB=0xFF, Serial-IF), KEY1 Doppeltempo; Marker 0xC010=0x5A, `SWP31OK`/`SWP31NO` |
| `win_line_counter_round35_test.gb` | DMG (nur `build/roms`): Fenster-Zeilenzähler zählt nur sichtbare Zeilen, Kartenzeile = Zähler >> 3 (Zeile 7/15 = Tile-Reihe 0 Farbe 2, Zeile 8/16 = Tile-Reihe 1 Farbe 3; versteckte Zeilen zählen nicht); Marker 0xC010=0x5A, `WIN35CNTOK`/`WIN35CNTNO` |
| `win_wy_check_round35_test.gb` | CGB (Flag 0xC0, nur `build/roms`): dynamische WY-Prüfung – WY=0 startet Zeilen 0..4, LCDC.5-Clear setzt Y-Bedingung zurück, WY=8 wird bei Zähler != 0 nicht erneut geprüft (Zeile 8/20 bleiben BG); Marker 0xC010=0x5A, `WIN35WYOK`/`WIN35WYNO` |
| `win_wx_range_round35_test.gb` | DMG (nur `build/roms`): WX=1 linksversetzt um 6 Spalten (Streifentile: x=0/1/6 Farbe 3 = Fensterspalte 4, x=2 Farbe 2 = neue Kachelspalte 0; Negativ gegen unverschobenes/verstecktes Fenster); Marker 0xC010=0x5A, `WIN35WXOK`/`WIN35WXNO` |
| `win_mode3_enable_round35_test.gb` | DMG (nur `build/roms`): LCDC.5 mitten in Mode 3 per LYC-IRQ einschalten – Zeile 19/Startzeile 20 bleiben vor x=73 BG, ab x=73 Fenster in derselben Zeile (Farbe 2), Zeile 21 weiter Fenster, Zeile 28 Tile-Reihe 1 (Farbe 3); Marker 0xC010=0x5A, `WIN35M3OK`/`WIN35M3NO` |
| `win_midline_start_round35_test.gb` | DMG (nur `build/roms`): Fensterstart mitten in der Zeile bei WX=80 (x=72 BG, x=73 Farbe 2; Zeile 7 Farbe 2, Zeile 8 Farbe 3); Marker 0xC010=0x5A, `WIN35MIDOK`/`WIN35MIDNO` |
| `win_edge_round35_test.gb` | DMG (nur `build/roms`): WX=166-Bug – Zeile 0 BG, ab Zeile 1 Vollbildfenster (Zeile 1/8 Farbe 2, Zeile 9 Farbe 3; Negativ gegen CGB-Einzelpixel); Marker 0xC010=0x5A, `WIN35EDGEOK`/`WIN35EDGENO` |
| `win_scx_penalty_round35_test.gb` | DMG (nur `build/roms`): Fenster + SCX=3 – x=0..2 BG, ab x=3 Fenster (Farbe 2; Zeile 7 Farbe 2, Zeile 8 Farbe 3), Penalty-Verträglichkeit; Marker 0xC010=0x5A, `WIN35SCXOK`/`WIN35SCXNO` |
| `win_lcd_toggle_round35_test.gb` | DMG (nur `build/roms`): LCD aus/an setzt Fenster-Zähler und Y-Bedingung zurück – nach 10 Fensterzeilen startet der nächste Frame wieder bei Zeile 0 (Zeile 0/7 Farbe 2, Zeile 8 Farbe 3; Negativ gegen weiterzählenden Zähler); Marker 0xC010=0x5A, `WIN35LCDOK`/`WIN35LCDNO` |
| `win_double_speed_round35_test.gb` | CGB (Flag 0xC0, nur `build/roms`): Fenster in Doppeltempo (WX=15: x=0..7 Gelb, x=8+ Cyan; Zeile 8 Fenster Reihe 0 Blau, x=0..7 Gelb); Marker 0xC010=0x5A, `WIN35DSOK`/`WIN35DSNO` |
| `win_retrigger_round36_test.gb` | DMG (nur `build/roms`): WY=0, WX=7, alternierende Fensterzeilen (gerade Farbe 2, ungerade Farbe 3); LYC-IRQ Zeile 8 wartet auf Mode 3, löscht LCDC.5, setzt WX=140 und aktiviert wieder – bei x=133 startet Zeile 9 (Farbe 3), x=0..132 Zeile 8 (Farbe 2), Zeile 9 stellt WX=7 wieder her; Marker 0xC010=0x5A, `WIN36RTOK`/`WIN36RTNO` |
| `win_wx_rewrite_round36_test.gb` | DMG (nur `build/roms`): WX=7, Streifenfenster; LYC-IRQ Zeile 8 schreibt nach Fensterstart WX=140 – bei x=133 ein Farbindex-0-Glitchpixel ohne FIFO-Pop, danach ist das Streifenfenster um ein Pixel verschoben (x=136 Farbe 3, x=137 Farbe 2); Marker 0xC010=0x5A, `WIN36GWOK`/`WIN36GWNO` |
| `win_wx0_scx_round36_test.gb` | DMG (nur `build/roms`): WX=0, SCX=5, Streifenfenster – x=0 Fensterspalte 5 (Farbe 3), x=3 neue Kachelspalte 0 (Farbe 2), Mode-3-Länge 172+5+6−1=182; Marker 0xC010=0x5A, `WIN36WX0OK`/`WIN36WX0NO` |
| `halt_ppu_round36_test.gb` | DMG (nur `build/roms`): LYC=8, STAT-LYC-IRQ, IE=STAT, IME=0, HALT – PPU läuft ohne CPU, Zeile 8 setzt IF Bit 1 und weckt die CPU, Prüfung IF Bit 1 und LY≥8; Marker 0xC010=0x5A, `HLT36OK`/`HLT36NO` |
| `stop_cgb_vblank_round36_test.gb` | CGB (Flag 0x80, nur `build/roms`): STOP in Mode 1 (VBlank), PPU läuft mit Lock 1 weiter (schwarzes Bild), Joypad A weckt; Marker 0xC010=0x5A, `STP36M1OK`/`STP36M1NO` |
| `stop_cgb_mode3_round36_test.gb` | CGB (Flag 0x80, nur `build/roms`): STOP in Mode 3 (Zeile 4), Lock 3 unverändert, Fenster-Rendering läuft während STOP weiter, Joypad A weckt; Marker 0xC010=0x5A, `STP36M3OK`/`STP36M3NO` |
| `stop_dmg_freeze_round36_test.gb` | DMG (nur `build/roms`): STOP mit LCD an in Mode 3 (Zeile 4), PPU friert komplett ein (Zeile/Dot unverändert, kein CGB-Lock), Joypad A weckt; Marker 0xC010=0x5A, `STP36DMGOK`/`STP36DMGNO` |
| `cgb_round49_timing_test.gb` | CGB (Flag 0x80, nur `build/roms`): Doppeltempo-Loop über einen Frame (normal vs. doppelt), KEY1/STOP-Wechsel (KEY1 Bit 7, DIV-Reset, LY 147..151 = 65540 Base-Dots), OAM-DMA aus WRAM mit CPU-Lesetest ($FF im Konflikt, HRAM $77 lesbar, OAM=$40) und 2-Block-HBlank-HDMA nach VRAM 0x9800; Marker 0xC010=0x5A, `CGB49OK`/`CGB49NO`, WRAM 0xC020..0xC023 = Loop-Zählungen, 0xC002 = LY nach Wechsel |
| `win_dma_round36_test.gb` | CGB (Flag 0xC0, nur `build/roms`): Streifenfenster, Zeile 4 Mode 3 – GDMA kopiert 16 Byte FF/00 nach 0x8038 (Tile3 Zeile 4..7), während ein CPU-Write nach 0x8050 blockiert bleibt; Zeile 4 x=0 Cyan, x=140 Gelb, Selbstprüfung 0x8038=0xFF, 0x8039=0x00, 0x8050=0xAA; Marker 0xC010=0x5A, `WIN36DMAOK`/`WIN36DMANO` |
| `win_oam_dma_round36_test.gb` | CGB (Flag 0xC0, nur `build/roms`): Fensterszene, Zeile 4 Mode 3 – OAM-DMA aus VRAM 0x8800 (mit 0x5A gefüllt), OAM 0xFE00/0xFE9F enden als 0x5A, Fenster rendert weiter Cyan; Marker 0xC010=0x5A, `WIN36OAMOK`/`WIN36OAMNO` |
| `cpu_cycles_round37_test.gb` | DMG (nur `build/roms`): misst 8× Zielbefehl gegen 8×M NOPs über TIMA (TAC=0x05) für `INC A` (1 M), `LD A,n` (2 M), `LD HL,nn` (3 M), `LD (a16),A` (4 M), `LD (a16),SP` (5 M), CB `RLC B` (2 M), CB `BIT 0,(HL)` (3 M), CB `SET 0,(HL)` (4 M); Marker `CYCL37OK`/`CYCL37NO`, 0xC010=0x5A/0xEE |
| `cpu_irq_round37_test.gb` | DMG (nur `build/roms`): `EI;DI;NOP;NOP` muss Pending 04 stehen lassen (DI unterdrückt Annahme, kein Ack), `EI;NOP` dispatcht erst nach dem NOP (ISR zählt 0xC000, `RETI`); Marker `CPUIRQ37OK`/`CPUIRQ37NO`, 0xC010=0x5A/0xEE |
| `halt_bug_round37_test.gb` | DMG (nur `build/roms`): IE/IF=04, IME=0, `HALT; INC A` – HALT-Bug führt `INC A` doppelt aus (A=2), IF bleibt 04; Marker `HALT37OK`/`HALT37NO`, 0xC010=0x5A/0xEE |
| `ei_halt_round37_test.gb` | DMG (nur `build/roms`): `EI; HALT` mit pending IRQ – ISR prüft die gepushte Rücksprungadresse (BC=0x0171 = HALT-Adresse), setzt C=0x72, `RETI`; Zähler 0xC000=1, IF-Bit 4 gelöscht; Marker `EIHALT37OK`/`EIHALT37NO`, 0xC010=0x5A/0xEE |
| `stop_wake_round37_test.gb` | DMG (nur `build/roms`): startet internen Serial-Transfer, der während STOP IF Bit 3 setzt – darf STOP nicht wecken; 30 Frames ohne Taste kein Marker, danach Joypad A weckt, `IF & 0x08` ist gesetzt, Marker `STOPW37OK`/`STOPW37NO`, 0xC010=0x5A/0xEE |
| `stop_joyp_round37_test.gb` | DMG (nur `build/roms`): JOYP=0x10 (Action-Gruppe), STOP; 15 Frames ohne Taste kein Marker, nach Joypad A Wake mit JOYP-Nibble 0x0E; Marker `STOPJ37OK`/`STOPJ37NO`, 0xC010=0x5A/0xEE |
| `speed_switch_round37_test.gb` | CGB (nur `build/roms`): LCD aus, JOYP=0, KEY1-Prepare + STOP; Key1 nach normal→doppelt `0x80`, nach doppelt→normal `0x00` (jeweils Prepare-Bit gelöscht); Marker `SPEED37OK`/`SPEED37NO`, 0xC010=0x5A/0xEE |
| `illegal_lock_round37_test.gb` | DMG (nur `build/roms`): mit gehaltener Start-Taste `ILL37RUN` und dann undefinierter Opcode 0xD3 – CPU sperrt dauerhaft, `ILL37OK` und 0xC010=0x5A werden nie erreicht (C++-Negativcheck); ohne Start (Compat-Smoke) `ILL37SKIP` und sichere Endlosschleife |
| `boot_round37_test.gb` | DMG-Cartridge für `boot_rom_round37.bin`: prüft am 0x100-Übergang SP=FFFE, gedrückte Register A/F/B/C/D/E/H/L (Stack FFFD..FFF6 = 01 B0 00 13 00 D8 01 4D), DIV=AB, LY=0, IO- und APU-Register (LCDC=91, IF=E1, DMA=FF usw.) und setzt Marker `BOOT37OK`/`BOOT37NO`, 0xC010=0x5A/0xEE |
| `boot_rom_round37.bin` | eigener 256-Byte-Boot-ROM (kein Nintendo-Code): Delay-Loop mit APU-/IO-Init, NOP-Padding bis 0xE7, Register-Setup (SP=FFFE; A=01, F=B0, BC=0013, DE=00D8, HL=014D), ab 0xF8 `LD A,91; LDH (40),A; LD A,01; LDH (50),A` (Unmap-Write bei 0xFE), Systemzähler beim Unmap in 0xAB00..0xAB50 (DIV=AB) |
| `apu_round38_frame_test.gb` | CGB (Flag 0x80, nur `build/roms`): NRx4-Masken 0xBF; Power-On Schritt 0, CH2-Länge 2 schaltet bei Schritt 2 ab (~24576 Dots, DIV 0x60); Power-On-Skip bei hohem DIV-APU (Länge 2, Extra-Clock auf 1, Abschaltung ~16384 Dots, DIV 0x40); Sweep-Overflow bei Schritt 2 (~24576 Dots, DIV 0x60) und im Doppeltempo in derselben Basistakt-Zeit (DIV 0xC0); WRAM 0xC000–0xC003 = DIV-Werte, Marker 0xC010=0x5A, `APU38FS`/`APU38NO` |
| `apu_round38_envelope_test.gb` | CGB (nur `build/roms`): Envelope-Startphase/Richtung, Periode 0 = 8, Abfall bis 0 mit Kanal an, Trigger-Restart, Anstieg bis 15 mit Stopp, Periodenänderung mitten in der Zählung (Timer bleibt, statt neue Periode 7); PCM12-Beobachtung, Marker 0xC010=0x5A, `APU38EN`/`APU38NO` |
| `apu_round38_sweep_test.gb` | CGB (nur `build/roms`): Sweep-Overflow beim Trigger und bei der zweiten Prüfung, Negate-Quirk (Richtungswechsel nach Subtraktionsrechnung schaltet CH1 ab), Trigger mit leerem Sweep-Register, Pace 0 mit Shift≠0 prüft Overflow beim Trigger, Pace-Wechsel mitten in der Zählung (alter Timer bleibt), Doppeltempo-Sweep (Overflow bei DIV 0xC0); Marker 0xC010=0x5A, `APU38SW`/`APU38NO` |
| `apu_round38_length_test.gb` | DMG (nur `build/roms`): Length zählt nur bei Enable, Trigger mit Länge 0 lädt 64 neu, NR21-Write während laufender Zählung ersetzt den Restwert (40→1 schaltet binnen 2 Frames ab), DMG behält Length-Zähler bei NR52=0 und akzeptiert Writes; Marker 0xC010=0x5A, `APU38LN`/`APU38NO` |
| `apu_round38_wave_cgb_test.gb` | CGB (Flag 0xC0, nur `build/roms`): Wellenpositionen 0–3 (alter Puffer bei Position 0, Position 1 = niedriges Nibble Byte 0, Position 2 = hohes Nibble Byte 1, Position 3 = niedriges Nibble Byte 1, Position 4 = hohes Nibble Byte 2), CGB-Wave-RAM-Konflikt (FF30–FF3F lesen/schreiben das aktuelle Byte), alter Puffer bleibt über Trigger erhalten; Marker 0xC010=0x5A, `APU38W3`/`APU38NO` |
| `apu_round38_wave_dmg_test.gb` | DMG (nur `build/roms`): CH3 aktiv außerhalb des Fetch-Fensters liest 0xFF, Writes werden ignoriert; nach DAC aus ist das unveränderte RAM lesbar; ein Zugriff im Fetch-Fenster (Frequenz 0x7FF, Position 2) liefert das aktuelle Byte 0x97 statt 0xFF (DMG/CGB-Unterschied); Marker 0xC010=0x5A, `APU38WD`/`APU38NO` |
| `apu_round38_power_test.gb` | CGB (Flag 0xC0, nur `build/roms`): NR52-Power-Off während Wiedergabe löscht NR10–NR51 (Masken), stoppt alle Kanäle, Wave-RAM bleibt, Writes/PCM ignoriert; Power-On lässt Kanäle aus; CGB löscht Length-Zähler (4→Trigger lädt 64, Kanal bleibt >3 Frames an); DAC aus/an/Hängezustand (DAC aus Trigger startet nicht, DAC an allein startet nicht, Kanal aus mit DAC an liest PCM 0, DAC aus stoppt sofort); erster Duty-Schritt bei Frequenz 0x600: nach ~1600 Dots noch Position 0 (PCM 0xF0), erster Schritt bei 2058 Dots; Marker 0xC010=0x5A, `APU38PW`/`APU38NO` |
| `apu_round38_zombie_noise_test.gb` | CGB (Flag 0xC0, nur `build/roms`): Zombie-Writes auf CH2 (0xA8→5, 0xA9→6, 0x07=Volume 0/Kanal aus), Kanal bleibt bei Envelope 0 an, LFSR-Reset 0 bei Noise-Trigger, Divisor 0/1 liefern ersten Nichtnullwert nach 15 LFSR-Clocks (7-Bit: 7 Clocks), Clock-Shift 14/15 halten LFSR-Ausgabe 0 bei Kanal an; Marker 0xC010=0x5A, `APU38ZN`/`APU38NO` |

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

### Durchsatzlauf Runde 35 (headless, WASM)

`node systems/gb/tools/bench.mjs --compat --json` (83 Katalog-ROMs × 300
Frames = 24900 Frames, 1.873.020.248 Basistakte), je ein Lauf auf derselben
geteilten VM, Vorher mit dem R34-WASM (`gb_core.wasm` 239665 Byte), Nachher
mit dem R35-WASM (240569 Byte): **vorher 39516,3 ms / 630,12 FPS / P95
2,331 ms**, **nachher 38130,2 ms / 653,03 FPS / P95 1,982 ms** (−3,5 %
Gesamtzeit, +3,6 % FPS, P95 −0,349 ms). Langsamster ROM vorher
`cgb_round21_test.gb` (729,4 ms, 411,3 FPS), nachher `double_speed_test.gb`
(694,0 ms, 432,3 FPS); langsamster Einzelframe vorher
`apu_round18_test.gb` Frame 3 (8,20 ms), nachher `apu_amp_lfsr_test.gb`
Frame 1 (7,28 ms); schnellster ROM beide Male `stop_test.gb` (2049,2 bzw.
2100,4 FPS). Die VM ist erfahrungsgemäß laut (Einzelprozesse, kein
Back-to-Back-Kontrollpaar); der Unterschied ist klein und belegt keinen
Geschwindigkeitsgewinn, zeigt aber auch keine Regression.

### Durchsatzlauf Runde 29 (headless, WASM)

`node systems/gb/tools/bench.mjs --compat --json` (83 ROMs × 300 Frames,
24900 Frames, 1.873.020.248 Basistakte): Baseline auf `95a0503` mit altem
WASM **51784,3 ms / 480,84 FPS / P95 4,071 ms**; erster Nachher-Lauf (noch
mit einem 2-Bit-Zähler pro Basistakt im heißen APU-Loop, parallel zu fremder
CPU-Last) **105678,3 ms / 235,62 FPS / P95 10,303 ms**. Daraufhin wurde der
Zähler auf einmal pro `APU::tick()` verschoben (`clock_phase_ =
(clock_phase_ + base_cycles) & 3`, semantisch identisch, da nur Register-
Writes die Phase lesen); der finale Lauf mit diesem WASM auf derselben
geteilten VM (Last avg ~1,1, kein sichtbarer Fremdprozess, aber die VM lief
insgesamt deutlich langsamer als am Morgen) ergab **114720,0 ms /
217,05 FPS / P95 9,217 ms** (langsamste Einzelframes
`ppu_round16_test.gb` Frame 257 mit 63,1 ms, `mbc5_test.gb` Frame 227 mit
61,0 ms, `cgb_round21_test.gb` Frame 170 mit 56,8 ms). Kontrolllauf im
selben VM-Zustand (83 ROMs × 60 Frames, altes WASM `95a0503` gegen finales
WASM, je zwei Paare): alt **16953,6 ms / 293,7 FPS / P95 6,561 ms** und
**20889,3 ms / 238,4 FPS / P95 8,510 ms**, neu **16538,9 ms / 301,1 FPS /
P95 6,791 ms** und **21227,4 ms / 234,6 FPS / P95 8,994 ms** – kein
messbarer Unterschied zwischen altem und neuem Kern, die absoluten Zahlen
schwanken auf dieser VM stark (wie schon in Runde 28).

### Durchsatzlauf Runde 30 (headless, WASM)

`node systems/gb/tools/bench.mjs --compat --json` (83 ROMs × 300 Frames,
24900 Frames, 1.873.020.248 Basistakte) auf der geteilten VM, Einzellauf ohne
Kontrollpaar: **98295,9 ms / 253,32 FPS / P95 8,332 ms**. Langsamster ROM
`ppu_stat_test.gb` (2600,1 ms, 115,38 FPS), schnellster `stop_test.gb`
(468,0 ms, 641,0 FPS); langsamste Einzelframes `ppu_fifo_test.gb` Frame 212
(60,77 ms), `apu_amp_lfsr_test.gb` Frame 7 (53,98 ms) und Frame 1 (50,46 ms).
Die Werte liegen im Bereich des Runde-29-Schlusslaufs (114720,0 ms / 217,05
FPS / P95 9,217 ms) auf derselben VM; wegen der starken VM-Schwankung und
fehlendem Vorher/Nachher-Paar ist daraus keine belastbare Änderung ableitbar.

### Durchsatzlauf Runde 19 (headless, WASM)

Gemessen mit `tools/bench.mjs --compat` über den Kompatibilitätsordner
(58 eigene ROMs inkl. der vier neuen CGB-ROMs; CPU/PPU/APU/Cartridge, ohne
Host-Rendering, Audio pro Frame verworfen). Alte WASM (`94a71de`) und neue
WASM im Wechsel; die VM-Zeit ist stark verrauscht (ca. ±20 % zwischen
Läufen).

| Lauf | vorher (`94a71de`) | nachher (Runde 19) | Änderung |
| --- | --- | --- | --- |
| 58 ROMs × 30 Frames, Median aus 5 Läufen | ~495,5 FPS (370,9–559,0) | ~499,8 FPS (484,5–538,1) | im Rauschen, ≈0 % |
| 58 ROMs × 300 Frames, Einzellauf | 36.596,7 ms, 475,5 FPS | 38.030,7 ms, 457,5 FPS | Schwankung |

Die neue Auswertung nennt in Tabelle und JSON langsamste und schnellste ROM:
Im 300-Frame-Lauf der neuen WASM war `huc1_test.gb` am langsamsten
(277,1 FPS), `mbc3_test.gb` am schnellsten (774,3 FPS); der alte Kern auf
demselben ROM-Satz: `cgb_palette_test.gb` 300,3 FPS (langsamste) und
`sgb_round16_test.gb` 841,9 FPS (schnellste). Ein Durchsatzverlust der neuen
CGB-Pfade ist nicht erkennbar; die Unterschiede liegen innerhalb der
VM-Schwankung. Die drei neuen CGB-ROMs `cgb_attr_test.gb` (420,4 FPS),
`cgb_palette_test.gb` (318,1 FPS) und `cgb_priority_test.gb` (432,2 FPS)
liegen im Bereich der übrigen CGB-ROMs.

### Durchsatzlauf Runde 20 (headless, WASM)

Gemessen mit `tools/bench.mjs --compat --json` über alle 60 eigenen ROMs
(CPU/PPU/APU/Cartridge, ohne Host-Rendering, Audio pro Frame verworfen),
neue WASM, Einzellauf in der VM (Zeit schwankt zwischen Läufen):

| Lauf | Ergebnis |
| --- | --- |
| 60 ROMs × 300 Frames (18.000 Frames) | 32.639,7 ms, 551,5 FPS |
| 95-Prozent-Frame-Zeit (alle Frames) | 2,98 ms |
| Langsamster ROM | `ppu_stat_test.gb` 330,8 FPS |
| Schnellster ROM | `sgb_round16_test.gb` 901,3 FPS |

Die langsamsten Einzelframes im 300-Frame-Lauf waren `camera_test.gb`
Frame 75 (45,6 ms), `ppu_stat_test.gb` Frame 237 (35,7 ms), Frame 235
(27,9 ms) und Frame 229 (25,3 ms) sowie `boot_state_test.gb` Frame 108
(24,7 ms). Die typische Frame-Zeit liegt mit P95 = 2,98 ms deutlich unter
16 ms; die Ausreißer sind einzelne teure Frames (Kamera-Capture bzw.
STAT-/LyC-Wechsel), keine dauerhafte Last.

### Durchsatzlauf Runde 21 (headless, WASM)

Gemessen mit `tools/bench.mjs` über alle 67 eigenen ROMs (CPU/PPU/APU/
Cartridge, ohne Host-Rendering, Audio pro Frame verworfen), neue WASM,
Einzellauf in der VM (Zeit schwankt zwischen Läufen):

| Lauf | Ergebnis |
| --- | --- |
| 67 ROMs × 300 Frames (20.100 Frames) | 53.910,5 ms, 372,8 FPS |
| 95-Prozent-Frame-Zeit (alle Frames) | 5,6 ms |
| Langsamster ROM | `double_speed_test.gb` 169,8 FPS |
| Schnellster ROM | `sgb_round16_test.gb` 757,3 FPS |

Der langsamste Einzelframe war `dma_bus_test.gb` Frame 189 mit 51,6 ms.
Die typische Frame-Zeit liegt mit P95 = 5,6 ms unter 16 ms; die Ausreißer
sind einzelne teure Frames, keine dauerhafte Last.

### Durchsatzlauf Runde 25 (headless, WASM)

Vorher (Basis `5325649` / Runde 24, 81 ROMs) und Nachher (Runde 25, 83
ROMs); der gleiche 81er-Satz zusätzlich mit altem Kern (Git-Runde 24) und
neuem Kern im Back-to-Back-Paar. Die VM war während der Runde-25-Messungen
deutlich langsamer als in Runde 24 und schwankte stark.

| Lauf | Runde 24 (81) | Runde 25 (83) | alter 81er-Satz, neuer Kern |
| --- | --- | --- | --- |
| ROMs × Frames | 81 × 300 = 24300 | 83 × 300 = 24900 | 81 × 300 = 24300 |
| Gesamtzeit | 41988,7 ms | 78171,2 ms | 64374,1 ms (alter Kern 61167,7 ms) |
| Gesamt-FPS | 578,7 | 318,5 | 377,5 (alter Kern 397,3) |
| ms pro Frame | 1,728 | 3,139 | 2,649 (alter Kern 2,517) |
| P95-Frame-Zeit | 2,931 ms | 6,807 ms | 5,675 ms (alter Kern 5,204 ms) |
| neue 2 ROMs | – | 2190,5 ms | – |

Schnellster ROM im 83er-Lauf ist `mbc5_round21_test.gb` (619,3 FPS),
langsamster `camera_test.gb` (158,0 FPS). Der 81er-Satz separat im Nachlauf
brauchte 68974,8 ms / 352,3 FPS / P95 6,360 ms. Wegen der starken
VM-Schwankung sind die Mikroläufe auf demselben ROM-Satz maßgeblich: Vier
alternierende Läufe über vier repräsentative ROMs (`dmg_basic`, `cgb_basic`,
`apu_test`, `double_speed_test`; je 1500 Frames = 6000 Frames) mit altem
Kern (Runde 24) und neuem Kern ergaben alt 11890,9 ms und 11665,8 ms, neu
12678,6 ms und 11571,0 ms – der beste neue Lauf ist schneller als beide
alten, also keine systematische Regression, die Unterschiede liegen im
VM-Rauschen.

### Durchsatzlauf Runde 24 (headless, WASM)

Vorher (Basis `a6c6767` / Runde 23, 78 ROMs) und Nachher (Runde 24, 81
ROMs) mit derselben Kommandozeile `node systems/gb/tools/bench.mjs --compat
--json` in der VM (300 Frames pro ROM, sauberer Back-to-Back-Lauf; die
VM-Leistung schwankte in dieser Messreihe stark, daher derselbe alte
ROM-Satz auch separat verglichen):

| Lauf | vorher (Runde 23) | nachher (Runde 24) |
| --- | --- | --- |
| ROMs × Frames | 78 × 300 = 23400 | 81 × 300 = 24300 |
| Gesamtzeit | 44436,3 ms | 41988,7 ms |
| Gesamt-FPS | 526,6 | 578,7 |
| ms pro Frame | 1,899 | 1,728 |
| P95-Frame-Zeit | 3,823 ms | 2,931 ms |
| alter 78er-Satz | 44436,3 ms | 40719,4 ms (−8,36 %) |
| neue 3 ROMs | – | 1269,3 ms |

Die drei neuen ROMs brauchen 398,0 ms (Camera-Szene), 405,2 ms (MBC3-Guard)
und 466,1 ms (MBC30 Crystal, 300 Frames). Schnellster ROM im Nachlauf ist
`ram16_test.gb` (909,7 FPS), langsamster `double_speed_test.gb` (254,5 FPS).
Weitere Back-to-Back-Paare lagen wegen VM-Last zwischen −8,4 % und +30,6 %
für den alten Satz; die Änderungen liegen nur in Kamera-Capture und
SGB-Objekten, und Mikroläufe über 1000 Frames zeigten keine systematische
Regression.

### Durchsatzlauf Runde 23 (headless, WASM)

Vorher (Runde 22, 74 ROMs) und Nachher (Runde 23, 78 ROMs) mit derselben
Kommandozeile `node systems/gb/tools/bench.mjs --compat --json` in der VM
(300 Frames pro ROM; die VM-Leistung schwankt, daher derselbe alte ROM-Satz
auch separat verglichen):

| Lauf | vorher (Runde 22) | nachher (Runde 23) |
| --- | --- | --- |
| ROMs × Frames | 74 × 300 = 22200 | 78 × 300 = 23400 |
| Gesamtzeit | 54978,8 ms | 50422,6 ms |
| Gesamt-FPS | 403,8 | 464,1 |
| ms pro Frame | 2,477 | 2,155 |
| P95-Frame-Zeit | 5,389 ms | 4,373 ms |
| alter 74er-Satz | 54978,8 ms | 47475,6 ms (−13,65 %) |
| neue 4 ROMs | – | 2946,9 ms |

Die vier neuen ROMs brauchen 394,6 ms (Camera-Grid), 571,8 ms (Tilt),
734,6 ms (HuC3-IR) und 1246,0 ms (SGB-Objekte, 300 Frames). Schnellster
ROM im Nachlauf ist `link_stream_slave.gb` (912,6 FPS), langsamster
`sgb_test.gb` (218,3 FPS). Da der alte 74er-Satz im Nachlauf selbst 13,65 %
schneller lief, ist der Gesamtsprung ein VM-Effekt und kein
Geschwindigkeitsgewinn; die neuen Pfade kosten nur die Laufzeit der vier
neuen ROMs.

### Durchsatzlauf Runde 22 (headless, WASM)

Vorher (Runde 21, 67 ROMs) und Nachher (Runde 22, 74 ROMs) mit derselben
Kommandozeile `node systems/gb/tools/bench.mjs --compat --json` in der VM
(300 Frames pro ROM; die VM-Leistung schwankt, daher derselbe alte ROM-Satz
auch separat verglichen):

| Lauf | vorher (Runde 21) | nachher (Runde 22) |
| --- | --- | --- |
| ROMs × Frames | 67 × 300 = 20100 | 74 × 300 = 22200 |
| Gesamtzeit | 27709,6 ms | 31211,2 ms |
| Gesamt-FPS | 725,4 | 711,3 |
| ms pro Frame | 1,379 | 1,406 |
| P95-Frame-Zeit | 1,771 ms | 1,780 ms |
| alter 67er-Satz | 27709,6 ms | 28171,8 ms (+1,67 %) |
| neue 7 ROMs | – | 3039,4 ms |

Die sieben neuen ROMs liegen mit ca. 330–535 ms/300 Frames im Rahmen der
bestehenden; der alte Satz wird um rund 2 % langsamer (zusätzliche
Tick-Prüfungen für Camera/Tilt/HuC3 pro M-Cycle, IR nur bei Bedarf). Der
P95-Wert bleibt praktisch gleich; der Aufwand ist damit klein gegenüber
den 16-ms-Frame-Budgets.

## Reifegrad-Check (kommerzielle Titel, nur Klassifizierung)

Es sind keine kommerziellen ROMs im Repo und es wurden keine kommerziellen
ROMs vermessen; das ist eine Einschätzung nach Mapper- und Feature-Klassen:

- **Sehr wahrscheinlich spielbar:** DMG-/CGB-Titel mit ROM-only, MBC1 (inkl.
  4-MBit-Modus und MBC1M-Multicarts), MBC2, MBC3 ohne RTC, MBC5 und HuC3
  (Banking, RAM, RTC über Host-Zeit; IR nur Stub), sofern sie keine
  Hardware-Tricks oder Spezialhardware nutzen – also die große Masse der
  klassischen Puzzle-, Plattform-, Action- und Rollenspiel-Titel, auch
  CGB-Titel mit Doppeltempo. Batterie-RAM und Save-States funktionieren.
- **Wahrscheinlich mit Einschränkungen (teils geschätzt):** MBC3+RTC- und
  HuC3-RTC-Titel (Uhr über Host-Zeit, `.sav`-Trailer eigenes Format),
  HuC1-Titel (RAM-Banking; IR nur logischer Stub ohne Impulse), MMM01-Titel
  (Footer-Header, Banking, RAM, Mode/Masken; Mux nur gespeichert, max.
  1 MiB), MBC6-Titel (bankgenaue Flash-Kommandos, 32 KiB RAM, Hidden-Block,
  Sektor-0-Schutz; Flash wirkt sofort ohne Busy/Timing, kein CFI/Lock
  anderer Sektoren), MBC7-Titel (Sensor vom Host-Callback, 93C56-EEPROM und
  Rumble-Bit vorhanden; Bank 0/Rumble-Bit/Enable2-Muster geschätzt, EEPROM
  ohne Busy), TAMA5-Titel (Grundgerüst aus Community-WIP: Banking,
  32-Byte-Memory, RTC-Timer/Alarm/Free-Pages, MCU-Kommandos; kein volles
  EEPROM, unbekannte Modes werden abgelehnt; nicht in Pan Docs), Game-Boy-
  Camera-Titel (Mapper, Register, Capture-Ablauf, Matrix/Rohbild-Callback;
  Optik, Rauschen und Exposure bleiben Näherung), Rumble-Titel (MBC5/MBC7 liefern den
  Motorzustand per Getter/Callback an den Host), SGB-enhanced Titel
  (Erkennung und Paletten/Attribute/MASK_EN funktionieren, brauchen aber
  eine vom Nutzer gelieferte Boot-ROM; SGB-Sound bleibt stumm), IR-Titel
  (nur mit zwei gekoppelten CGB-Kernen im selben Prozess) und Titel, die
  exakte FIFO-/Busphasen oder weitere nicht modellierte Hardwarefehler
  ausnutzen.
- **Bedingt / mit Glitches:** Titel, die exakte FIFO-/Busphasen oder
  undocumented Quirks außerhalb der oben modellierten Punkte benötigen,
  sowie ROMs mit Nicht-Standard-Größen über dem Mapper-Limit (werden
  abgelehnt).
- **Nicht unterstützt (Laden wird abgelehnt):** sonstige unbekannte
  Cart-Typen. Sensoren (Tilt/Gyro/Licht außer den MBC7-/Camera-Callbacks),
  Game-Boy-Printer, SGB-Firmware/Boot-ROM, echtes HuC1/HuC3-IR-Senden sowie
  Link-Kabel-Protokolle auf höherer Ebene sind nicht enthalten.

Kurz, was fehlt: einige seltene undocumented PPU-/OAM-Feinheiten (z.B.
Pixel-FIFO-Push-Timing in Randfällen, vollständige LCD-Off-Glitch-Muster),
vollständiges TAMA5-EEPROM, echte HuC1/HuC3-IR-Übertragung,
MMM01-Mux-Vollmodellierung, echte Camera-Sensorik, SGB-Boot-ROM/Sound, IR
jenseits zweier gekoppelter Kerne, RTC ohne Host-Zeitbasis sowie Link-Kabel
jenseits zweier gekoppelter Instanzen. Bei MBC6, MBC7, HuC1, MMM01 und
TAMA5 ist der Schätzstatus oben unter „Hardware-Nähe der Mapper“ und in
den bekannten Grenzen aufgeführt.

## Bekannte Grenzen / offene Punkte

- **Timing-Prüfung Runde 10 (`timing_test.gb`)**: Der Test-ROM misst mit
  TAC=0x05 (16 T-Cycles pro TIMA-Tick) einen 1024-Cycle-Instruktionsmix aus
  64×(`LD A,d8` 8 + `LD (HL),A` 8): Ergebnis 65 Ticks (64 erwartet, +1 durch
  Timer-Phasenlage beim Start/Read), eingefroren 67. OAM-DMA aus WRAM mit
  LCD aus (Poll-Routine in HRAM): 47 Ticks bis der VRAM-Marker nach dem DMA
  wieder lesbar ist (DMA 1 Startup-M-Cycle + 160 Kopier-M-Cycles = 644
  T-Cycles plus Poll-/Read-Overhead), 17 Poll-Iterationen; OAM-Byte 0
  korrekt kopiert.
  HALT-Bug mit IE=IF=Timer und IME=0: `INC A` wird doppelt ausgeführt (A=2).
  VBlank-Rahmen: 1254 Iterationen × 56 Cycles = 70224 T-Cycles, LY=144 bei
  Erkennung. Keine Abweichung zu den bestehenden CPU-/Timer-/DMA-Modellen
  gefunden; die bereits dokumentierten Näherungen (DMA-Zugriff am M-Cycle-
  Ende, PPU-FIFO-Randfälle, APU-Fixpunktfilter) bleiben.
- **Runde-38-Grenzen (APU exakt, Samplerate, Zombie/NR43):** Belegt und
  per C++-Unit- und acht ROM-Tests geprüft: Frame-Sequencer in Basistakten
  (8192 Dots je 512-Hz-Flanke; Length 0/2/4/6, Sweep 2/6, Envelope 7; im
  Doppeltempo Bit 13/DIV doppelt so schnell; Power-On Phase 0 und Skip 2→1
  überspringt, 1→0 führt aus; Skip zählt als ungerader Schritt), Envelope
  (Startphase/Richtung, Periode 0 = 8, Trigger-Restart, Periodenänderung
  mitten in der Zählung), Sweep (Overflow bei Trigger und zweiter Prüfung,
  Abschalten, Negate-Quirk, leerer Sweep bei Trigger, Pace 0, Doppeltempo),
  Length (nur bei Enable, Writes ersetzen Restwert, Trigger mit Länge 0 lädt
  64/256, Extra-Length/Trigger-Length), Wave (Positionen 0–3, DMG-Fenster
  0xFF vs. aktuelles Byte, CGB-Umleitung aller FF30–FF3F-Zugriffe auf das
  aktuelle Byte, DMG-Retrigger-Korruption), NR52 (Power-Off löscht
  NR10–NR51/stoppt Kanäle, Wave-RAM bleibt, DMG-Length schreibbar, CGB
  Length gelöscht; Power-On startet keinen Kanal, erster Ton nach
  Trigger-Delay; DAC aus/an mit 1024-Takt-Fade und Hängezustand), NR43
  (Divisor 0 = 8<<shift, Shift 14/15 LFSR eingefroren, LFSR-Reset 0 bei
  Trigger), Read-Masken NRx4=$BF (Bug vorher $B8) mit
  `APU::channel_frequency()`. **Klarstellung:** „Kanal bleibt an, wenn NR52
  aus ist“ ist falsch; NR52=0 stoppt und löscht alle Kanäle, Zombie sind
  NRx2-Writes während der Wiedergabe, und ein Kanal bleibt bei Volume 0/15
  an, solange die APU an ist; Writes bei APU aus werden ignoriert (außer
  DMG-Length). **Samplerate:** Es gibt keine 4096-/8192-Hz-Digitalausgabe auf
  der Hardware (die frühere Annahme war falsch); der Kern rechnet die analoge
  Kette bei 4.194304 MHz und gibt 44.100 Hz Stereo interleaved int16 aus
  (`sample_acc_ += 44100`, Sample bei ≥4194304, exakt
  `floor(cycles*44100/4194304)` Frames, 95/96 Basistakte je Sample, keine
  Interpolation/Box-Mittelung). **Offene Modellwerte:** Trigger-Delays
  CH1/CH2 +10/+8 (inaktiv) bzw. +6/+4 (aktiv) je 1-MHz-Phase (Mesen/SameBoy;
  Single-Speed-Phase 0 als Konvention), CH3 +6 (SameBoy/SameSuite),
  DAC-Fade 1024 Takte (Pan Docs nennt keine Zahl; SameBoy ~50 µs, Mesen
  25000 Takte), LPF-Ecken 33/24 kHz, CGB-DAC-Spanne 820 mV/Offset 2330 mV,
  DMG-Wellenfenster effektiv 1 Basistakt (`wave_window_=2` mit Dekrement im
  selben Tick; CPU-Treffer phasenabhängig), sofortige zweite
  Sweep-Overflow-Prüfung nach Writeback (Mesen), Envelope-Timer bleibt bei
  NRx2-Write unverändert (Mesen-Modell), PCM12/PCM34 ohne
  First-Step-Unterdrückung (liefern Duty×Volumen sofort; Pan Docs
  „always output digital zero“ wäre eine Alternative, würde aber
  `apu_round26_test.gb`/Audio-Hash 0xCC059381 brechen). Quellen: Pan Docs
  „Audio Registers“/„Audio Details“, gbdev Wiki, Mesen
  `GbApu.cpp`/`GbEnvelope`/`GbChannelDac.h`, SameBoy `Core/apu.c`.
  Save-State bleibt `GB27` **v8/14316 Byte** ohne neue Felder; alte Stände
  laden weiter.
- **Runde-40-Grenzen (Modellwerte, Link-Kabel):** Die drei MODEL-Fälle der
  Konformitäts-Suite bleiben bewusst MODEL und sind hier konkret benannt:
  illegale Opcodes (4 T Fetch + 4 T internal, kein Bus/IRQ, IE/IF/IME/EI/
  Register unverändert; SameBoy setzt IE=0, Mesen schreibt IE=0; 4 T pro
  Schritt ist Modellwert), CGB-HALT-Wake +1 M = 24 T (keine CGB-spezifische
  Quelle; Mooneye `halt_ime1_timing2-GS` nur Pass/Fail DMG/MGB/SGB/SGB2 vs.
  CGB/AGB/AGS, TCAGBD 20 T; Modellwert) und CGB-STOP pending + IME=0 +
  KEY1.0=1 (SameBoy `stop()` bestätigt 1 Byte, DIV-Reset, Speed-Flip, KEY1=0,
  keine Pause, Pending nicht dispatcht, Padding als nächster Opcode; Pan
  Docs nennt den Fall nichtdeterministisch; pending ohne Speed-Switch
  KEY1.0=0 ist deterministisch 1 Byte STOP + Low-Power-STOP ohne Speed-Flip,
  C++-Test). Link-Modellwerte: Low-Power-STOP friert den internen Serial-Takt
  ein, nur der SIO-Extremtakt-Pfad verschiebt weiter (Nintendo-Handbuch
  S. 23; SameBoy `timers_run`/`GB_serial_set_data_bit`); externe Takte bei
  Intern-Takt-Auswahl werden ignoriert statt gepuffert (SameBoy/libretro);
  ungearmte externe Takte werden bis 8 gepuffert, der 9. verworfen
  (Runde-13-Modell; Hardware/Pan-Docs-Issue #398/SameBoy ignorieren Flanken
  bei SC.7=0), es gibt keine Overflow-/Fehlerbits in SC (Pan Docs/gbctr);
  Kabel-Delay 8 T bleibt Schätzung (keine Quelle für T-Cycle-Propagation;
  Pan Docs nennt nur 20 µs Pull-up nach Disconnect); gleichzeitiger Start
  zweier Intern-Takt-Master liefert 0xFF auf beiden Seiten (keine Hardware-
  quelle für zwei Master; SameBoy/libretro-Modell), verlorene Inflight-Flanke
  beim Wiederverbinden lässt den Slave ein Bit zu kurz und den Master ein Bit
  dupliziert lesen (physikalisches Modell, Test pinnt 0x4D/0x45); die
  Doppeltempo-ROM-Parität nutzt einen kurzen Master-Gap pro Byte, um dem
  Slave-ISR Zeit zum Re-Armen zu geben. Keine neuen Save-State-Felder:
  `GB27` v8/14316 Byte unverändert, alte Stände laden weiter.
- **Runde-37-Grenzen (SM83-CPU, Interrupts, HALT/STOP, Boot-ROM):** Belegt
  umgesetzt und per Trace-Bus/Test-ROM geprüft: vollständige Zyklus-/Bus-
  tabelle für 256 Basis- und 256 CB-Opcodes (`kOpcodeCycles`,
  `kCbOpcodeCycles`, `kInterruptCycles`; M-Zyklus-Zahl und Adresse je Read/
  Write/Internal, bedingte Zweige, STOP-Zweige, 11 illegale), Interrupt-
  Annahme mit M1-Opcode-Read/DI-Unterdrückung, IE-Abtastung nach M3, IF nach
  M4, 5 M, Push High/Low, Cancel PC=0 ohne Ack, EI-Verzögerung und kein
  Dispatch mitten im Opcode; HALT-Fälle (pending mit IME=1/EI→PC-Rewind auf
  HALT, IME=0-HALT-Bug, Doppel-HALT, HALT während DMA, Wake IME=0 ohne
  Extra-M), STOP-Baum (Joypad gehalten/getrennt, Speed-Switch, Pending,
  DIV-Reset-Zweige, Padding, PPU-Locks/Freeze) und Joypad-only-Wake;
  illegale Opcodes `D3,DB,DD,E3,E4,EB,EC,ED,F4,FC,FD` sperren dauerhaft
  (4 T Fetch, danach 4 T internal, kein Bus, kein IRQ, IE/IF/IME/EI/Register
  unverändert – Runde 40); die übrigen oft undokumentiert
  genannten Opcodes sind dokumentierte Aliase/Quirks (Liste mit Zyklen im
  CPU-Abschnitt); eigener 256-Byte-Boot-ROM mit Register-/IO-/APU-Probe.
  Quellen: Pan Docs (CPU Instruction Set, Interrupts, HALT, STOP-Chart,
  Undefined Opcodes, Power-Up Sequence, OAM DMA Transfer), gbdev-
  Opcodetabelle, SameBoy `Core/sm83_cpu.c`/`Core/timing.c`, Mooneye
  `di_timing-GS`, `intr_timing`, `ei_timing`, `halt_ime0_nointr_timing`,
  `halt_ime1_timing2-GS`, `boot_regs-dmgABC`, `boot_hwio-dmgABCmgb`.
  **Offene Modellwerte:** (1) CGB-HALT-Wake-Delay +1 M = 24 T (Runde 40:
  keine Primärquelle für einen CGB-spezifischen +4-T-Delay; Mooneye
  `halt_ime1_timing2-GS` meldet nur Pass/Fail – DMG/MGB/SGB/SGB2 bestehen,
  CGB/AGB/AGS scheitern; TCAGBD nennt 20 T auf DMG; SameBoy/Mesen prüfen den
  IRQ während HALT auf CGB eher früher statt eines dokumentierten Delays;
  DMG/SGB 0 M nach `halt_ime0_nointr_timing`/`halt_ime1_timing2-GS`);
  (2) illegale Opcodes: dauerhafter Lock mit 4 T Fetch + 1 M internal/4 T
  und ohne Buszugriff/IRQ; IE/IF, IME/EI und Register bleiben unverändert
  (Pan Docs/gbdev/Decode-ROM; SameBoy setzt IE=0 und hält an, Mesen schreibt
  IE=0; echtes DMG bleibt hängen, Busverhalten und exakte Taktzahl sind nicht
  am Silizium messbar); (3) HALT pausiert OAM-DMA (Pan Docs/Test; exakte
  DMA-Pause über den HALT-Zustand ist Modellwert); (4) STOP-Speed-Switch
  mit pending+IME=0 und KEY1.0=1 folgt dem SameBoy-Pfad (1 Byte, keine
  Pause, Takt kippt, KEY1=0, Padding als nächster Opcode), weil der
  Pan-Docs-STOP-Chart diesen Fall als nichtdeterministisch/Glitch bezeichnet;
  pending ohne Speed-Switch (KEY1.0=0) ist dagegen deterministisch 1 Byte
  STOP + DIV-Reset + Low-Power-STOP ohne Speed-Flip (Runde 40, C++-Test);
  die übrigen STOP-Zweige folgen Chart/SameBoy auf M-Cyklus-Ebene, seltene
  Joypad-/Pending-Kombinationen sind nicht am Silizium vermessen; (5) Boot-ROM: eigener
  256-Byte-Boot-ROM, kein Nintendo-Boot-ROM vorhanden/gebündelt;
  `GB_TEST_BOOT_ROM` lädt ein vorhandenes Image; der Boot-Pfad liefert
  STAT=`$84`/LY=0 am Unmap als Modellwert (Pan Docs nennt `$85` nach
  echtem Boot-ROM; No-Boot-Modell `$86`); Power-On-DMA=`$FF` ist
  Modellwert (Post-Boot `$FF` nach Pan Docs/Mooneye `boot_hwio`); Delay-
  Loop/NOP-Adressen und APU-/IO-Übergabewerte sind eigene Boot-ROM-
  Konstruktion nach Pan Docs/Mooneye; PPU-/APU-Läufe während des Boot-
  ROM sind nicht bit-exakt vermessen; (6) die Zyklustabelle beschreibt
  Buszugriffe und interne M-Zyklen auf M-Cyklus-Ebene, keine Sub-M-Cycle-
  Dot-Reihenfolge. Save-State bleibt v8/14316 Byte ohne neue Felder; das
  Legacy-Wake-Masken-Byte ist immer 0 und alte Stände laden weiter.
- **Runde-36-Grenzen (Fenster-Retrigger, Prefill, STOP/HALT, DMA im Window-Fetcher):** Belegt umgesetzt und getestet: LCDC.5-Clear in Mode 3 beendet den Fenster-Fetch für das nächste Tile (Rest-FIFO bleibt), erneuter WX-Trigger startet auf DMG in derselben Zeile neu (exakter Dot `WX-7`, 6-Dot-Penalty, Zähler-Inkrement bei Aktivierung, nächste Fensterzeile), auf CGB kein Same-Line-Retrigger nach LCDC.5-Clear; WX-Rewrite ohne Clear erzeugt das Glitchpixel (Farbindex 0 ohne FIFO-Pop) mit Ein-Pixel-Verschiebung; WX=0 sichtbar um `SCX%8` linksversetzt mit 182 Dots bei SCX=5, WX 1..6 mit 6-Dot-Penalty, WX≥167 ohne Fenster; CGB-STOP-Locks Mode 0/1 schwarz, Mode 2 BG ohne Sprites (Teilscan verworfen), Mode 3 unverändert, LCD aus löscht Lock, LCD an ohne neuen Lock, DMG-STOP friert PPU (Zeile/Dot) ein, HBlank-HDMA pausiert in HALT/STOP; HALT lässt PPU/Timer/APU/Serial laufen, STAT-/LYC-IRQs und Mode-Wechsel setzen IF ohne CPU, Host-/Debugger-LCDC-Write ohne CPU; CPU-VRAM-Write in Mode 3 blockiert, OAM-DMA aus VRAM umgeht den Lock, HDMA/GDMA in Mode 3 schreibt unblockiert und PPU-Fetch sieht es ab nächstem Dot (PPU-Tick vor HDMA), ohne Penalty. **Modellwerte, die offen bleiben:** 12-Schritt-Prefill (`PPU::kWindowPrefillSteps = 12`, zwei Window-Tiles während der festen Penalty; Pan Docs nennt nur die Penalty, SameBoy lässt den Fetcher laufen); exakter Dot seltener WX-Änderungen/Retrigger mitten in der Zeile (Sub-Dot-Phase, emulatorbasiert, nicht am Silizium vermessen); OAM-DMA aus VRAM als eigener Bus-Master mit Lock-Umgehung (SameBoy/Pan Docs, nicht am Silizium vermessen); LCD-aus/an während STOP (Hardware kann LCDC bei gestoppter CPU nicht schreiben, nur Host/Debugger-Pfad); exakte HDMA-Dot-Reihenfolge (PPU-Tick vor HDMA, nächster Dot); Verwerfen der Teil-Mode-2-Auswahl bei STOP. **Runde-35-Restpunkte bleiben Modellwerte:** OPRI nach Boot nur Registerwert, wirksamer Latch gesperrt bis Boot-Unmap oder CGB-PGB (`KEY0` FF4C Bit 3) nach SameBoy `GB_IO_OPRI`; Pan Docs „CGB Registers“ führt späte Writes nach Boot als „TO BE VERIFIED“ – einzelne Silizium-Revisionen können abweichen. CGB-TAC-Enable mit gleichzeitigem Clock-Wechsel tickt nicht (SameBoy `GB_emulate_timer_glitch`; Pan Docs „Timer Obscure Behaviour“: „may or may not tick … varies between individual consoles“) – auf echter Hardware konsolenabhängig. Save-State `GB27` v8 (14316 Byte) mit `stop_locks_`, Loader v1–v8 plus `GB23`/`GB22`/v5.
- **Runde-35-Grenzen (OPRI-Schreibzeitpunkt, CGB-TAC-Enable, PPU-Fenster):**
  OPRI ist exakt nach SameBoy `GB_IO_OPRI` modelliert: Der wirksame
  Prioritäts-Latch ändert sich nur bei gemapptem Boot-ROM oder CGB-PGB-Modus
  (`KEY0` FF4C Bit 3), sonst nur der OPRI-Registerwert; ein FF50-Unmap
  aktualisiert die Sperre. Pan Docs markiert späte OPRI-Writes nach Boot
  weiterhin als „TO BE VERIFIED“; ob einzelne Silizium-Revisionen dort
  abweichen, bleibt offen (Modellwert SameBoy). CGB-TAC-Enable mit
  gleichzeitigem Clock-Wechsel bleibt **Modellwert kein Tick** (SameBoy
  `GB_emulate_timer_glitch`; Pan Docs „may or may not tick … varies between
  individual consoles“); auf echter Hardware kann das konsolenabhängig sein.
  PPU-Fenster: Y-Bedingung nur bei Zähler 0, VBlank-Reset, CGB-LCDC.5-Clear-Reset,
  Zähler nur sichtbare Zeilen, WX 7..166, WX 1..6 linksversetzt, WX=0 sichtbar
  und um `SCX & 7` linksversetzt (weicht von der Aufgaben-Klammer „WX=0
  unsichtbar“ ab; Pan Docs/Hardware ist maßgeblich, Negativtest vorhanden),
  WX>=167 unsichtbar, DMG-WX=166-Bug (Vollbildfenster eine Zeile nach unten),
  CGB-WX=166-Einzelpixel, Mid-Mode-3-Enable nur vor dem WX-Trigger,
  SCX-Fine-Scroll + 6-Dot-Penalty (WX=0 mit `SCX & 7 > 0`: 5 Dots),
  LCD-aus/-an-Reset und Doppeltempo. Der 12-Schritt-Fetcher-Prefill bei
  linksversetztem Start ist eine Modell-/Implementierungsmaßnahme, um
  FIFO-Unterlauf-Stalls zu vermeiden; die exakte Dot-Position seltener
  WX-Änderungen mitten in der Zeile (Retrigger/Glitch-Pixel) bleibt
  emulatorbasiertes Modell, nicht am Silizium vermessen. Save-State `GB27`
  v7 (14315 Byte) mit `opri_priority_` und `key0_`, Loader v1–v7 plus
  `GB23`/`GB22`/v5.
- **Runde-34-Grenzen (Sprite-Priorität/OBJ-Limit + CGB-Timer-Quirks):**
  Belegt umgesetzt: OPRI/Objektpriorität (Non-CGB X-dann-OAM, CGB
  OAM-Reihenfolge, OPRI=1 DMG-Stil; OPRI `$FF`/ignoriert außerhalb CGB),
  OAM-Auswahl der ersten 10 Y-Treffer in OAM-Reihenfolge, X=0/X>=168 zählen
  mit, Y=0 nicht auf Zeile 0, OAM-DMA sperrt die PPU-Auswahl (liest `$FF`,
  keine Sprites) und CPU-OAM-Writes in Mode 2/3 werden verworfen,
  BG-vs-OBJ-Vollmatrix (Per-Tile-Attribut Bit 7, LCDC.0-Master-Priority,
  OBJ-Attribut Bit 7, BG-Farbindex 0), BG-über-OBJ-Maskierung nach
  OBJ-Priorität sowie gleiche-X-Overlaps in beiden Modi. Rechte Bildkante:
  Sprite-Screen-X `-8..159` wird byte-kompatibel dekodiert (X>=136 sichtbar).
  CGB-Timer: TAC-Disable ohne Tick auf Color-Hardware (auch Kompatibilitäts-
  modus), DMG-Disable-Tick einmal, Clock-Select 1→0 auf beiden, Enable erst
  an der nächsten fallenden Flanke, TAC-Writes in Overflow A/B stoppen
  Reload/IF nicht (Quellen Pan Docs „OAM“, „GBC Enhancements“, „Tile Maps“,
  „Accessing VRAM and OAM“, „OAM DMA Transfer“, „Timer Obscure Behaviour“;
  SameBoy `memory.c`/`display.c`/`timing.c`). **Annahmen/Modellwerte:**
  OPRI-Write wirkt in CGB-Modus sofort (SameBoy; Pan Docs markiert späte
  Writes nach Boot als „TO BE VERIFIED“); CGB-Enable mit Clock-Wechsel und
  alter 1→0-Bedingung ist „may or may not tick“ (Pan Docs) → Modellwert kein
  Tick nach SameBoy-Guard; DMG-Disable-Tick in Overflow A/B bleibt
  Schaltungsfolge (Reload/IF unberührt). Die SameBoy-Sperre
  `oam_ppu_blocked` während CPU-STOP (Pan Docs Mode-2-Sonderfall im
  STOP-Pause-Abschnitt) bleibt außerhalb des Modells; OAM-DMA-/Mode-2/3-
  Sperren sind abgedeckt. Golden-Hashes: DMG `0x58894005`, CGB OPRI=0
  `0x6B8A3625`, CGB OPRI=1 `0xE45AE145`, Limit/X=0/Y=0 `0xABC87545`.
  Save-State: `GB27` bleibt v6 (14313 Byte, kein v7; OPRI im PGB1-Body,
  Timer-Modell aus `hardware_cgb_` abgeleitet), Loader v1–v6 unverändert.
- **Runde-33-Grenzen (Runde-32-Punkte geschlossen, Timer-Write-Timing):**
  OAM-Row-Korruption folgt Pan Docs (Vorgängerzeile unverändert, auch kein
  `base[-4]`-Write); SameBoy-Read-Varianten (`secondary`/`tertiary`/
  `quaternary`, Zeile-0x80-Kopie, MGB-Zeile-0x40-Kopie) und der
  `0xA0`-Sentinel sind verworfen, ebenso die `display_state == 22`-
  VRAM-Sonderpfade; blockierte Reads liefern `$FF`. Die letzte Mode-2-M-Cycle
  (Dots 76–79) ist Zeile 19 als Pan-Docs-Modellwert. HDMA-/OAM-Alias und die
  32770-M-Cycle-Pause bleiben SameBoy-Modellwerte; die Link-Kabelverzögerung
  von 8 T bleibt Schätzung. Timer: Overflow-Zyklus A/B, TIMA-Write in A
  (bricht Reload und IF ab) und B (ignoriert), TMA-Write in B (sofortige
  Kopie nach TIMA), Write eine M-Cycle vor A (`$7F` → `$80`) sowie DIV-/
  TAC-Writes in A sind modelliert und gegen Pan Docs/Mooneye-Werte getestet;
  die IF-Unterdrückung in A folgt Pan Docs (SameBoy setzt IF trotzdem). Die
  CGB-TAC-Disable-Quirk und der konsolenspezifische TAC-Enable-Tick bleiben
  offen; die Hardware-Exaktheit der übrigen Timer-Fallflanken bleibt die
  bisherige Pan-Docs-/Mooneye-Basis. Save-State: `GB27` v6 (14313 Byte,
  Timer-Zyklus-B-Byte); v1–v5/`GB23`/`GB22`/v5 ohne Block laden weiter und
  setzen `reload_cycle_` 0 sowie Revision E/Extra-OAM 0.
- **Runde-31-Grenzen:** LCD-Erstzeile: DMG 454 Dots/versteckter 80-Dot-Scan
  sind durch Mooneye `lcdon_timing-GS`, SameBoy und DMG-CPU-B belegt; CGB
  und DMG-Kompatibilität bleiben beim 456-Dot-Modell (Hardware abweichend,
  nicht vermessen). Sub-Dot-Bus bleibt das M-Cycle-Modell (CPU-Zugriff am
  Rand vor dem PPU-Schritt); eine Dot-genaue Kollisionsquelle gibt es nicht.
  Extra-OAM: Revisionen 0/A/B/C, D und E/AGB/GBP, DMG 0 und die Mode-2/3-
  Sperre (außer Erstzeilen-Scan) sind modelliert; offen bleiben DMG-OAM-
  Korruption bei blockierten Extra-OAM-Zugriffen und der undokumentierte
  SameBoy-HDMA/OAM-Alias. Speed-Switch-Pause: Dauer 32770 M-Cycles, Timer/
  DIV/FS/Serial laufen während `stop_wait`, nur `stop_halt` friert Timer/DIV/
  FS ein, PPU/APU bleiben im Basistakt, OAM-DMA pausiert; offen bleibt
  exaktes Prepare-/Interrupt-Timing während der Pause. Link: die 8-T-Cycle-
  Kabelverzögerung ist eine Schätzung, keine Messung; im Doppeltempo gelten
  die Modell-Ticks (4 pro M-Cycle) auch bei 2-Dot-M-Cycles. Save-State:
  `GB27` v5 (14312 Byte); v1–v4, `GB23`/`GB22` und v5 ohne Block setzen
  Revision E und Extra-OAM 0.
- **Runde-30-Grenzen (Modellwerte aus Runde 29, Runde 31 geschlossen):** Sub-Dot-Busarbitration
  ist als Modell festgeschrieben: CPU-Zugriff am M-Cycle-Rand vor dem
  4-Dot-PPU-Schritt, Blocking modusbasiert, keine Sub-Dot-Überlappung; eine
  Dot-genaue Kollisionsquelle gibt es nicht (Pan Docs/SameBoy/SameSuite).
  Offen bleibt die exakte CPU-Busphase innerhalb eines M-Cycles und eine
  gleichzeitige Kollision mit einem PPU-Fetch, ebenso Sub-Dot-Kollisionen
  zwischen HDMA-Byte und PPU-Fetch. **OAM-DMA/Extra-OAM:** Exakt 160 Bytes
  0x00–0x9F, keine Zugriffe ≥0xA0, Pause in HALT/STOP, 1 Setup- + 160
  Transfer-M-Cycles; `$FEA0–$FEFF` separat (CGB-E-Muster, DMG 0, Writes
  ignoriert, Mode 2/3 `$FF`, HDMA-Alias ≥0xA0 verworfen). Modellgrenzen
  (Runde 31): CGB-Revisionen 0/A/B/C/D/E samt Extra-OAM-Speicher sind
  modelliert; offen bleiben DMG-OAM-Korruption bei blockierten Extra-OAM-
  Zugriffen und der undokumentierte SameBoy-Alias. **STOP:** DIV-Reset bei
  Eintritt, beim Low-Power-STOP Timer/DIV/Frame-Sequencer eingefroren,
  DMG-PPU/APU eingefroren, CGB-PPU und APU-Oszillatoren laufen, nach Wake
  Phasenfortsetzung (nächster FS-Tick nach 2048 M-Cycles, Doppeltempo 4096).
  Der DMG-PPU/APU-Freeze ist Modellannahme (kein Oszillator-/Strommodell);
  in der Speed-Switch-Pause laufen Timer/DIV/FS/Serial weiter (Runde 31, Pan
  Docs/TCAGBD gegen den SameBoy-Timer-Widerspruch). **LCD-off:** Mode 2/3
  aus, sofortiges Re-Enable, STAT-/LYC-Writes off und leerer erster Frame
  sind getestet und modelliert. Runde 31 behebt die Erstzeilen-Abweichung
  auf DMG (454 Dots, versteckter 80-Dot-Scan, STAT Mode 0, kein Mode-2-IRQ,
  OAM/VRAM offen bis Dot 80, Mode 3 ab Dot 80, Mode 0 ab Dot 252); CGB und
  DMG-Kompatibilität bleiben beim 456-Dot-Modell (Hardware abweichend/
  undokumentiert). LCD-off-Flanken-Glitches jenseits der getesteten Fälle
  bleiben offen. **Save-State:** `GB27` v5 mit Revision + Extra-OAM-RAM
  (14312 Byte); v1–v4/GB23/GB22/v5 ohne Block laden weiter und setzen
  Maske 0/Revision E/Extra-OAM 0.
- **Runde-29-Grenzen (Schließung der Runde-28-Schätzungen):**
  **Puls-Trigger:** Die Abhängigkeit von der 1-MHz-APU-Phase ist belegt und
  modelliert (`APU::clock_phase_`, Bit 1; +10/+8 aus inaktiv, +6/+4 aktiv),
  eine Abhängigkeit von DIV-Bits 5–7 oder der Frame-Sequencer-Position gibt
  es nicht (SameBoy/Mesen/SameSuite; Test-ROM pollt alle acht DIV-Stände und
  alle acht Frame-Sequencer-Positionen). Bewusst offen: Welches Phase-Bit
  ein CPU-Write im Normaltempo trifft, ist nicht dokumentiert; das Modell
  legt Phase 0 fest (+10/+6) und lässt die Phase nur im Doppeltempo pro
  M-Cycle alternieren. **Mode 3:** Die 36 ROM-Fälle sind am 4-Dot-Raster
  gemessen (Differenzen als Ceil); der direkte Kreuztest (1344 Fälle) prüft
  die Formel 172 + SCX&7 + Window (+6, −1 bei WX=0/SCX%8≠0), WX≥167 ohne
  Window, ohne Sprite-Einfluss. **HDMA/OAM:** SameBoy `GB_hdma_run`
  (Phase 2 mod 4, im Doppeltempo immer) bleibt das einzige belegte Modell;
  ein kleiner Sub-Dot-Anteil ist nicht belegt und wurde nicht implementiert.
  Offen bleiben gemeinsame Sub-Dot-Busarbitrierung von OAM-DMA/HDMA/PPU und
  OAM-Bytes ≥0xA0 (Extra-OAM auf CGB). **STOP:** Der DMG-STOP-Freeze von
  PPU/APU ist ausdrücklich eine Modellannahme (Nintendo-Manual: „all
  operation is halted except SIO external clock“; SameBoy friert DMG-PPU/APU
  ein, CGB nicht), kein Oszillator- oder Stromverbrauchsmodell; exaktes
  PPU/APU-Resume-Verhalten ist nicht vermessen. **LCD-off:**
  `lcd_off_round29_test.gb` deckt die häufigsten Muster (LY/STAT, LY-Write,
  STAT-IRQ-Stille, VRAM/OAM-Zugriff, LYC-Latch, LCD-aus in Mode 3,
  Re-Enable); offen bleiben CPU-Zugriffe exakt an der LCD-off-Flanke,
  OAM/VRAM-Verhalten beim Einschalten innerhalb der ersten Zeile,
  Sub-Dot-Latch und Glitch-Muster jenseits der getesteten Fälle.
- **Boot-ROM**: Nur die dokumentierten Größen 256 Byte (DMG) und 2304 Byte
  (CGB); kein Boot-ROM-Dump im Repo. Die Boot-ROM wird real vom SM83
  abgearbeitet (Mapping 0x0000–0x00FF bzw. CGB 0x0200–0x08FF, Scroll-/
  Paletten-/LCDC-Writes, LY-Wait, FF50-Unmap, Registerzustand danach); der
  Test nutzt eine inline erzeugte 256-Byte-Scroll-Boot-ROM und Prüf-Cartridge
  (`boot_state_test.gb`). Grenzen: Der Kompatibilitätsmodus wird beim Reset
  aus Hardware + Cartridge bestimmt; ein KEY0-Write zur Laufzeit schaltet
  die CPU nicht um, und das Verhalten des CGB-Boot-ROMs beim Umschalten ist
  nachgebildet, nicht Zyklus für Zyklus vermessen.
- **GBC-Qualität Runde 11**: Farbkorrekturmatrix, CGB-Priorität/Paletten und
  DMG-Kompatibilitätsregister sind gegen Pan Docs umgesetzt und getestet;
  die Farbkorrektur ist eine feste 5-Bit-Matrix (keine einstellbare
  Temperatur/Gamma/Helligkeit, kein Farbprofil pro Spiel) und absichtlich
  nicht Teil des Save-States. Post-Boot ohne Boot-ROM weicht bei STAT
  (`$86` statt `$85`), OAM/VRAM-Inhalt (0 statt Boot-Reste) und B/HL im
  Kompatibilitätsmodus (Header-abhängig) bewusst ab (siehe Tabelle oben).
- **Rendering (FIFO-Pipeline)**: Mode 2 scannt OAM mit 2 Dots/Eintrag,
  getrennte 16-Eintrag-BG-/Window- und OBJ-FIFOs, 5-Zustands-BG-Fetcher mit
  Datenlatch, Push in 8-Pixel-Blöcken, OBJ-Pending-Latch mit 6-Dot-Fetch und
  screen-x-bündigem Merge. Pixel werden dotgenau ab `80 + 12 + (SCX & 7) + 1`
  emittiert; Mode 3 verlängert sich um `SCX & 7`, Window-Start (6 Dots, bei
  WX=0 mit SCX%8≠0 nur 5 Dots plus einmaliger Fetcher-Schritt, erst ab
  erstem sichtbarem WX-Pixel wird die Window-Zeile erhöht) und jeden
  sichtbaren Sprite (6 Dots, nach X sortiert). Wegen des Datenlatch wirken
  Register-/VRAM-Änderungen nur auf noch nicht gefetchte Tiles. OAM-Korruption
  (DMG Mode 2, Write-/Read-Formel, Zeile 0 ausgenommen), VRAM-/OAM-Sperren,
  DMG-STAT-Quirk, LYC-/STAT-Schreibquirks, LCD-On-Blanking, DMG-Glitch-Frame,
  CGB-Hold-Verhalten sowie Runde-28-STAT-Delay (automatische Mode-0/1/2-
  Kanten 4 Dots verzögert, STAT-Linie/-Blocking sofort), LY/LYC-Latch bei
  LCD-off und DMG-STAT-Write-Bug (ein M-Cycle `$78`, nicht auf CGB/Compat)
  sind modelliert. Grenzen: Einige exotische
  FIFO-/Push-Randfälle und die vollständige zyklusgenaue LCD-Off-Glitch-
  Sequenz (nur alternierende schwarze Zeilen im Folgeframe) sind Näherungen;
  ein LY-Write setzt Scanline/Window/Mode 2 zurück.
- **OAM-DMA**: 1 Setup- plus 160 Transfer-M-Cycles (CPU-Write mit einem
  zusätzlichen Setup-Tick, sodass die Dauer nach der Instruktion exakt 161
  M-Cycles beträgt); Quellen unter `$E000` werden roh gelesen, auf DMG
  werden `$E000–$FFFF` als WRAM-Echo (`src−$2000`) gelesen (kein HRAM/IO),
  auf CGB liefern sie `$FF`; der Transfer pausiert in HALT und STOP, und
  während PPU Mode 3 sind CPU-Zugriffe auf VRAM/OAM gesperrt. Buskonflikt
  nach Hardwaremodell (DMG: VRAM-Quelle nur VRAM/OAM, sonst alles außer
  HRAM/FF46; CGB: Cartridge/VRAM/WRAM getrennt, OAM-Ziel immer gesperrt;
  Schreiben in konfliktbehaftete Bereiche wird verworfen, FF46 bleibt für
  Abbruch/Neustart schreibbar). Die DMA liest ihre Quelle pro Byte, die PPU
  liest währenddessen `$FF` (Mode-2-Sprites werden übersprungen, Mode-3-
  Tile/Attr bereits gewählter Sprites werden `$FF`). Grenzen: Ein erneuter
  FF46-Write bricht den laufenden Transfer sofort ab und startet einen neuen
  mit frischem Setup (nicht das um einen M-Cycle verzögerte Restart-Timing
  mancher Mesen-/Mooneye-Szenarien); der DMA-Zugriff liegt am M-Cycle-Ende
  des CPU-Ticks (keine Sub-M-Cycle-Phase zwischen CPU-Zugriff und DMA-Byte).
  Runde 28 modelliert den HDMA/OAM-Seitenschreibkonflikt nach SameBoy
  `GB_hdma_run` (das HDMA-Byte wird bei laufendem OAM-DMA und Phase 2 mod 4
  bzw. im Doppeltempo zusätzlich nach OAM[`src & 0xFF`] geschrieben); eine
  gemeinsame Sub-Dot-Busarbitrierung der beiden Engines bleibt Näherung.
  Runde 30 legt die Sub-Dot-Frage als Modell fest (CPU-Zugriff am
  M-Cycle-Rand, keine Sub-Dot-Überlappung, Blocking modusbasiert) und
  modelliert Extra-OAM `$FEA0–$FEFF` separat (CGB-E-Muster, DMG 0, Writes
  ignoriert, Mode 2/3 `$FF`, DMA sperrt die Fläche, HDMA-Alias ≥0xA0
  verworfen).
- **HDMA/GDMA**: Per-Dot 1 Byte pro 2 Basis-Dots (2 Bytes/Normal-M-Cycle,
  1 Byte/Doppeltempo-M-Cycle) auf der Dot-Grenze, Startup-Tick nach dem
  Start-Write, HBlank-Start an der Mode-0-Kante mit eigenem Startup-Tick
  (auch sofort beim Start in Mode 0), LCD-aus startet einen Block und wartet
  danach auf LCD-on, VBlank-Start wartet auf den HBlank von Zeile 0, HALT
  pausiert HBlank-HDMA; Abbruch per HDMA5-Bit 7 = 0 mit erhaltenem Rest-
  zähler und Quell-/Zieladressen für das Fortsetzen, Zielüberlauf > 0x9FFF
  bricht mit `$FF` ab, VBK wird beim Kopieren gelesen. HDMA1–4 lesen `$FF`.
  Die CPU wird nur an tatsächlichen Buszugriffen gestallt (`stall_cpu_bus()`
  in `GameBoy::read/write`); interne Zyklen und laufende Instruktionen bis
  zum nächsten Zugriff laufen weiter. Bei laufendem OAM-DMA wird das HDMA-
  Byte phasenabhängig zusätzlich in OAM geschrieben (SameBoy `GB_hdma_run`,
  Runde 28). Runde 29 prüfte, ob ein kleiner Sub-Dot-Anteil der
  Seitenkopie belegbar ist: weder SameBoy (`GB_hdma_run`, selbst mit
  unsicheren Kommentaren) noch Pan Docs/Mooneye dokumentieren etwas über
  die 1-Dot-Phase hinaus, daher bleibt es beim Phasenmodell (Normal-
  tempo Phase 2 mod 4, Doppeltempo jedes Byte) und es wurde nichts
  Zusätzliches implementiert. Grenzen: Der Bus-Stall ist an Zugriffsgrenzen
  der SM83-Instruktionen ausgerichtet, nicht an einer separaten CPU-Busphase
  innerhalb eines M-Cycles; exotische Sub-Dot-Kollisionen zwischen HDMA-Byte
  und PPU-Fetch bleiben offen. OAM-Bytes ≥0xA0 (Extra-OAM) sind seit
  Runde 30 als eigene Fläche modelliert (siehe OAM-DMA und Runde-30-
  Grenzen).
- **APU**: Implementiert sind die analoge DAC-/Mischer-Kette (DMG 0,7–3,7 V
  Offset 2,2 V/Spanne 3,0 V, CGB 1,92–2,74 V Offset 2,33 V/Spanne 0,82 V,
  normiert +15..−15; VIN Default 0 = schwebender Mittenpegel bzw.
  `set_vin_level`), Pan-Docs-HPF pro Basis-Cycle (Q24-Fixpunkt, DMG
  0.999958/CGB 0.998943), echter 1-Pol-RC-LPF pro Modell (6 dB/Okt, DMG
  33 kHz, CGB 24 kHz, Q24, Phasenlage; kein idealer Filter) und 44,1-kHz-
  Abtastung an exakten Basistakt-Zeitpunkten (keine Box-Mittelung, keine
  Interpolation), exakte 1024-Takt-DAC-Off-Rampe (Projektwert; Pan Docs
  nennt keine feste Zeit, SameBoy 50 µs, Mesen 25000 Clocks),
  Wellen-RAM-Zugriffsfenster (DMG 2 Basis-Cycles, CGB Umleitung), DMG-
  Retrigger-Korruption, Extra-Length-Clock, Trigger-Length-Quirk,
  Envelope-/Sweep-Timer-Quirks, Sweep-Overflow-disable inkl. Schritt 0 und
  zweiter Prüfung, Negate-Quirk (inkl. Reset von `sweep_enabled` bei
  Negate-Aus), Frame-Sequencer-Phase bei APU aus, Runde 28: Puls-Trigger
  +10 Basistakte aus inaktiv/+6 bei Retrigger (Timer-Bits 0–1 und Duty-
  Position bleiben), Unterdrückung des ersten Duty-Schritts aus inaktiv im
  analogen Mixer (PCM12/34 bleiben digital), 7-Bit-LFSR-Modus;
  Power-On-Skip bei DIV-APU hoch für DMG und CGB (Skip-Zähler 2, zählt für
  Extra-Length-Clock wie ungerader Schritt), Runde 29: Puls-Trigger-Startup
  phasenabhängig über `clock_phase_` (Bit 1): +10/+6 bei Phase 0, +8/+4 bei
  Phase 1, Power-On setzt die Phase 0; im Normaltempo Phase 0 bei jedem
  CPU-Write (Konvention, nicht dokumentiert), im CGB-Doppeltempo alterniert
  die Phase pro M-Cycle; keine Abhängigkeit von DIV-Bits 5–7 oder der
  Frame-Sequencer-Position (SameBoy `apu.c`, Mesen `GbSquareChannel.cpp`,
  SameSuite `channel_1_delay`/`channel_1_restart`). DMG/CGB-Power-Verhalten,
  Zombie-Modus nach Mesen `GbEnvelope::WriteRegister` für CH1/CH2/CH4
  inkl. `value & 0xF8 == 0`, unverändertem `env_timer` (der damalige Aufruf
  auch bei ausgeschaltetem Kanal ist ab Runde 41 auf aktiv-only korrigiert),
  DAC-Mischung auch inaktiver Kanäle (digital 0 = analog +15) und die
  korrigierte Noise-Polarität (Bit 0 = 1 → Volume).
  **Grenzen:** Offset/Spanne sind gemessene/abgeleitete Modellwerte (CGB-
  DAC-Die-Pegel nicht dokumentiert); die LPF-Eckfrequenzen 33/24 kHz sind
  dokumentierte Modellwerte knapp oberhalb der belegten Untergrenzen
  (GBSOUND >22,05 kHz; DMG 32,765-kHz-Ton bei 96 kHz; DMG-CPU-06 47 nF
  Shunt ohne bekannte Ausgangsimpedanz; eigene 44,1-kHz-OGG-FFT zeigt keine
  Ecke unter Nyquist) und nicht direkt gemessen – Cutoff/Flankensteilheit/
  Phase der echten Hardware bleiben offen. Der Hochpass ist eine
  Fixpunkt-Näherung der Pan-Docs-Formel. Die DIV-APU-Fallflanke wird
  innerhalb des M-Cycles per Split-Tick an der exakten Basis-Takt-Position
  angewandt; direkte `clock_frame_sequencer()`-Aufrufe bleiben diskrete
  Test-Hooks. NR52-Power-Off trennt sofort. Die CGB-PCM-Register
  PCM12/PCM34 (FF76/FF77) gibt es nur im vollen CGB-Modus (auf
  DMG/DMG-Kompatibilität `$FF`). VIN ist ein konfigurierbarer Pegel (kein
  externes Signal), die Zombie-Regeln folgen Mesen (dokumentierte
  Emulator-Konvention), die DMG-Wellen-Korruption ist das deterministische
  Pan-Docs-/SameBoy-Modell (`timer <= 2`, Quellbyte `((pos + 1) >> 1) & 15`,
  ausgerichtete Vierergruppe), kein Sub-Cycle-Fetch-Timing. Save-State v5
  bleibt unverändert (LPF-Zustände in den alten Box-Filter-Slots, alte
  Box-Stände setzen den LPF auf 0). CH3 hat kein Hüllkurven-Register. Das
  3/4-Zyklus-Delay nach `$4017`-Writes gibt es auf dem Game Boy nicht
  (NES-Register) und ist daher dokumentiert nicht anwendbar.
  Die Puls-Trigger-Zuschläge +10/+6 sind phase-fixiert (keine DIV-APU-
  Phasenabhängigkeit; Mesen-/SameBoy-Werte für ungerade Phase), die echte
  Hardware variiert sie je Phase – bleibt Schätzung. `clear_samples()` leert
  nur den Ausgabepuffer, nicht den laufenden Filter.
- **Serial**: Bitgenaue Kopplung von zwei bis vier Instanzen im selben
  Prozess (interner Takt Master, externer Takt Slave, Vollduplex, Serial-
  IRQ; 3–4 Kerne als Ring `connect_ring`/`connect_serial_ring`). Die
  Kabelverzögerung ist eine Option in `Serial::tick()`-Einheiten und
  verzögert die Taktflanken vom taktgebenden Port zum Partner; der
  Datenrückweg wird nicht separat verzögert. `Serial::set_cable_delay`
  (Low-Level) hat Default 0; `GameBoy::connect_serial()`/`connect_serial_ring()`
  setzen ohne explizite Vorgabe 8 T-Cycles. **ℹ-Schätzung, keine Quellenlatenz:**
  Keine Quelle nennt eine T-Cycle-Kabellatenz (Pan Docs nur Taktraten,
  SameBoy keine numerische Latenz); 8 T = 2 M-Cycles sind kurz genug für
  den schnellsten CGB-Takt mit 16 T/Bit (halbes Bit). Grenzen: nur
  Taktflanken vom gebenden zum Partner werden verzögert, der Datenrückweg
  nicht separat; die Pufferung deckt bis zu 8 Flanken; analoge Effekte wie
  Flankenanstiegszeit und das 20-µs-Disconnect-Verhalten sind nicht
  modelliert. Hosts können den Wert mit `set_serial_cable_delay()`
  überschreiben (0 setzt die Verzögerung ab). Bis zu 8 Taktflanken werden
  gepuffert, wenn der Slave noch nicht scharf ist. Das Echo-ROM tauscht 8
  feste Bytes interruptgesteuert in einer Schleife (Master mit Warteabstand,
  Slave vorab extern armend); es ist ein Minimal-Linkprogramm, kein
  vollständiges Pokémon-/Link-Protokoll. Nicht modelliert: elektrische
  Kabelverzögerung mit Flankenanstiegszeit (20-µs-Disconnect-Verhalten),
  DMG-07-4-Player-Adapter-Protokoll (Ping-Pakete/Player-IDs; der Ring ist
  eine abstrakte Mehrkern-Kopplung), Game-Boy-Link-Protokoll auf höherer
  Ebene (das machen die ROMs). CGB-Schnelltakt mit DMG-Partner folgt Pan
  Docs: 262144 Hz (normal) funktioniert, 524288 Hz (Doppeltempo) liegt über
  der 500-kHz-Grenze und taktet den DMG-Partner nicht (Hardware könnte dort
  auch Daten verfälschen statt hängen zu bleiben). Ohne Partner wartet ein
  Extern-Takt-Transfer auf den Host (`sendByte`) oder SC-Bit 7 = 0; ein
  Intern-Takt-Transfer liest 0xFF.
- **CGB-Doppeltempo/STOP**: Umschalten mit 32770-M-Cycle-Pause im neuen
  Takt (N→D 65540, D→N 131080 Basis-Dots), Speed-Flip sofort bei STOP,
  KEY1/Prepare, DIV-Reset (inkl. TIMA-Fallflanke), doppelte CPU-, Timer- und
  Serial-Rate pro PPU-Zeit sowie unveränderte PPU/APU sind getestet. DMG-
  und CGB-STOP ohne Prepare halten bis zur Joypad-Flanke (Wake-Edge
  zurückgesetzt, Save-State v5). Runde 28: Der Timer ist in beiden Modi
  eingefroren; DMG-STOP-Low-Power-Halt friert zusätzlich PPU und APU ein,
  CGB lässt LCD/APU bei stehendem Timer weiterlaufen. Dieser DMG-STOP-
  Freeze von PPU/APU ist ausdrücklich eine Modellannahme (Nintendo-
  Programming-Manual: „all operation is halted except SIO external clock“;
  SameBoy friert DMG-PPU/APU ein, CGB nicht), kein Oszillator- oder
  Stromverbrauchsmodell; exaktes PPU/APU-Resume-Verhalten ist nicht
  vermessen. **STOP-Reihenfolge (Runde 37, ersetzt die Runde-32-Beschreibung):**
  Zuerst prüft `cpu_stop()` gehaltenes Joypad (`JOYP & 0x0F != 0x0F`: kein
  DIV-Reset, kein Speed-Switch; pending 1 Byte/Modus unverändert, sonst
  2 Byte/HALT-Modus). Ohne Joypad folgen DIV-Reset, Speed-Switch (KEY1.0=0,
  Takt kippt) bzw. Low-Power-STOP; mit pending Interrupt wird kein Padding
  geholt (1-Byte-STOP). Die Speed-Switch-Pause (32770 M-Cycles, Modellwert;
  Pan Docs nennt an einer Stelle 2050 M-Cycles, nicht übernommen, da es
  Manual/SameBoy/daid widerspricht) endet früh, wenn ein aktivierter
  Interrupt `IE & IF` eintritt; danach dispatcht der nächste Schritt bei
  IME=1 den Interrupt oder führt die Folgeinstruktion aus. Der Low-Power-
  STOP endet nur per Joypad-Flanke. Kein Speed-Switch auf DMG.
- **Mapper**: Unterstützt werden ROM-only, MBC1 (inkl. 4-MBit-Modus und
  gehärteter MBC1M-Erkennung), MBC2, MBC3 (+RTC), MBC5 (9-Bit-ROM-Bank,
  4-Bit-RAM-Bank, Rumble-Bit mit Getter/Callback), MBC7 (7-Bit-Bank,
  Registerfenster, Sensor-Callback/Getter, 93C56-EEPROM, Rumble-Bit), HuC1
  (festes Low-Fenster, 6-Bit-BANK1, 4-Bank-RAM ohne Gate, IR-Stub im Fenster
  A000–BFFF), HuC3 (Banking, Mode-/RTC-/
  IR-Register, Host-Zeit), MMM01 (Footer-Header, Boot-Mapping, Banken,
  Game-/RAM-Masken, Mode 0/1, Mode-Write-Lock, bis 1 MiB), TAMA5 (Erkennung
  + Grundgerüst: 4-Bit-Ports, ROM-Banken, 32-Byte-Memory,
  RTC-Timer/Alarm/Free-Pages, MCU-Kommandos, Ablehnung unbekannter Modes),
  MBC6 (bankgenaue Flash-Kommandos, 1 MiB Flash, 32 KiB RAM, Hidden-Block,
  Schreibmodus-/Bank-Register) und Game Boy Camera (64 ROM-Bänke, 128 KiB
  RAM, Camera-Registerfenster, Capture-Ablauf mit Mock-Bild-Callback).
  Abgelehnt werden nur noch unbekannte Typen (Hex-Typ in der Fehlermeldung).
  Bekannte Grenzen: HuC1 hat kein FFxx-Register (IR liegt wie beim Original
  im Cart-RAM-Fenster A000–BFFF, nur Zustand/LED/Licht, keine echten
  IR-Impulse; Bitdecodierung/Bankdetails geschätzt); MMM01-Mux wird nur
  gespeichert, die 1-MiB-Grenze kappt Bank-High-Bits per Wrap; TAMA5 ist
  nicht in Pan Docs, alles ist aus Community-WIP abgeleitet/geschätzt, es
  gibt kein volles EEPROM und unbekannte Modes (3, 5–7) sowie unbekannte
  MCU-Kommandos werden gezählt abgelehnt;   die Camera rendert mit Matrix/Rohbild-Callback oder dem
  Runde-24-Sensor-/Szenenmodell 2-bpp-Tiles in SRAM Bank 0; Annahmen
  bleiben Rauschpegel 2 mV rms (deterministisch), PM-Regel,
  16-µs-Zeitkonstante und fehlende Vignettierung/Streifen. SGB-Objekte sind
  ein Prototyp (Retail stubbt OBJ_TRN; 32 Sprites/34 Sliver/Priorität-3-
  Grenze nach Scanline-Renderer, aber OAM nur 24 Einträge pro Frame und
  keine SNES-Prioritätsebenen 0–2). Tilt bleibt ohne Physik und Latch-Verzögerung. Runde 27 ergänzt HuC3-IR-
  Empfänger-Timing (Warmup 32000, Fade 25048 M-Cycles nach SameBoy-Konvention,
  im selben Tick wie die RTC) sowie MBC6-/MBC7-Busy-Phasen (siehe unten).
  RTC-Zustand steckt für MBC3 und HuC3 im `.sav`-Trailer (eigenes Format,
  kein Standard-Emulator-Save) und im Save-State; TAMA5 speichert die
  32-Byte-Memory und hält die RTC über den Save-State. Die MBC1M-Prüfung
  verlangt gültige Header in Slot 0/1, identische nichtleere Logos, gültige
  oder gelöschte Slots 2/3 und lehnt Spiegel-Overdumps ab; exotische
  1-MiB-Images ohne diese Merkmale laufen als normales MBC1. MBC6 ist mit
  Banking beider Fenster, bankgenauer Unlock-Sequenz (Bank 2/1), Status in
  allen Modi, 32 KiB RAM, 1 MiB Flash inkl. ID/Page-Programm/Erase/Hidden/
  Protect und Save-Datei weitgehend komplett; Flash-Busy-Zeiten und
  JEDEC-Modi jenseits der genannten Kommandos (z. B. CFI, Lock anderer
  Sektoren) sind nicht modelliert. Runde 27 modelliert Busy-Zeiten
  (Page/Sektor/Hidden 6291, Chip-Erase 52429 M-Cycles), verzögerte
  Übernahme, Timeout-Bit 4 bei Schreiben während Busy und ignoriertes 0xF0.
  MBC7-Grenzen: Bank-0-Abbildung im High-Fenster ist laut Pan Docs
  unbestätigt, Rumble-Bit 3 in 0x4000 und Enable2-Muster außer 0x40/0x48
  sind geschätzt; Runde 27 ergänzt 93LC56-Busy-Phasen (WRITE/ERASE 4194,
  ERAL 8389, WRAL 16777 M-Cycles), DO low während Busy, CS-Poll und
  verzögerte Übernahme.
- **SGB**: Mit Boot-ROM akzeptiert der Empfänger Header-Pakete nur während
  der gemappten DMG-Boot-ROM und Kommandos erst nach erfolgreichem Handshake
  (SGB-Flag 0x03, Licensee 0x33, Checksummen); ohne Boot-ROM aktiviert
  `set_sgb(true)` den Modus explizit und akzeptiert Kommandos direkt. Die
  Farbwiedergabe nutzt den 2-Bit-DMG-Schatten der PPU. SGB-Sound ist eine
  zusätzliche Mischquelle aus vier einfachen Rechteck-Einheiten auf den
  APU-Samples, keine exakte SNES-Sound-Emulation; Border-Daten aus
  CHR_TRN/PCT_TRN werden gespeichert, aber nicht als Rahmen gerendert;
  Multiplayer bildet Spieler-IDs/Knopfmasken im selben Kern ab (kein echtes
  Vier-Spieler-Linkkabel), OBJ_TRN ist nur ein gespeicherter Prototyp.
  Nicht enthalten: SGB-Boot-ROM/Firmware und SNES-seitige Bildaufbereitung.
- **Rumble/MBC7**: MBC5- und MBC7-Rumble liefern den Motorzustand und einen
  Wechsel-Callback an den Host; die eigentliche Haptik macht der Host.
  MBC7 ist weitgehend implementiert (Banking, Gates, Registerfenster,
  Beschleunigungssensor mit Latch/Clear und Host-Callback/Getter,
  93C56-EEPROM mit Befehlssatz EWEN/EWDS-Schutz, READ mit Sequential Read,
  WRITE, ERASE, ERAL, WRAL und Rumble-Bit). Grenzen/Schätzung: Der Sensor
  liefert nur die vom Host gesetzten Werte (keine physikalische Simulation);
  das EEPROM ist ein synchrones 128×16-Bit-Modell ohne Schreibzeiten/
  Busy-Phasen (DO im Leerlauf 1); ROM-Bank 0 im High-Fenster, Rumble-Bit 3
  in 0x4000 und Enable2-Muster außer 0x40/0x48 sind geschätzt/nicht in Pan
  Docs; nicht angeschlossene Bereiche liefern 0xFF.
- **GBC-IR**: Nur zwei volle CGB-Kerne im selben Prozess, gekoppelt über
  `connect_infrared`/`gb_ir_connect`; der Empfänger latcht den Peer-LED-Pegel
  pro Basis-Dot, Flanken laufen über eine Queue mit 32 Plätzen und
  konfigurierbarer Verzögerung. Runde 27 prüft den 16-Bit-Burst als
  Software-Protokoll im Zwei-Kern-Lockstep; das ist kein CGB-Hardwaremodus und
  keine optische Vermessung. Kein DMG-Kompatibilitäts- oder DMG-IR, kein
  Netzwerk/mehr als zwei Teilnehmer.
- **Game Boy Printer**: Runde 27 ergänzt ein serielles Link-Port-Gerät mit
  echten Paketen, Kommandos, Checksummen, Statusbits/Fehler-Eingängen und
  30-Hz-Druckausgabe (Bild-Event/Callback/C-API/WASM). Das 30-Hz-Timing ist
  ein Host-Modell (ein 16-Dot-Band pro 4.194.304/30 Basistakte), keine
  Mechanik-Simulation; Papierstau/sonstige Fehler sind Host-Eingänge.
- **Save-States** nutzen Magic `PGB1` in Version 5; States älterer Core-
  Stände (Version 1–4) werden beim Laden über den Legacy-Konverter nach v5
  gehoben, kaputte oder nicht passende Legacy-Blobs werden mit Fehlern
  abgelehnt, ohne den Zustand zu ändern. Neu in v5: MBC7-Sensor-Latch/EWEN/
  EEPROM-Worte, HuC1-IR-Zustand, HuC3-Mode-/Kommando-/RTC-Zustand mit
  Host-Zeitoffset, MMM01-Register/Mapping, TAMA5-Register/Memory/RTC-Pages/
  Ablehnungszähler mit Host-Zeitoffset und Camera-Register/Capture-Zähler;
  Runde 10 ergänzt MBC6-Register/Flash-Modus/Programmpuffer/Hidden/Flash
  (nur bei MBC6).   Runde 18 hängt vor der Endprüfsumme `ROM1` + FNV-1a der geladenen ROM an
  und lehnt States eines anderen ROMs mit klarer Meldung ab; alte v1–v4-
  und v5-Blobs ohne Trailer werden als Legacy geladen (siehe Save-States).
  Runde 14 lädt kürzere Runde-12-v5-Blobs weiter (Fade-Felder
  mit Inaktiv-Defaults, siehe Save-States). Runde 13 erweitert den APU-Abschnitt in v5 um den DAC-
  Fade-Zustand (Level/Start/Rest pro Kanal). Runde 14 lädt States aus
  Runde 12 weiter: Die gleiche Version 5 hat dort einen um 40 Byte kürzeren
  APU-Abschnitt; der Loader erkennt das exakt konsumierte Body-Ende und
  belegt die fehlenden drei Fade-Arrays mit ruhigem Startzustand (Fade
  inaktiv, Level/Start/Rest 0), statt den State als corrupt abzulehnen. Der
  Test nutzt den echten Runde-12-Blob `tests/fixtures/round12_v5_state.bin`.
  Nicht Teil des States: Serial-Log (wird beim Laden geleert),
  Serial-Callback/Link-/Ring-Peer, Kabelverzögerung, gepufferte/unterwegs
  befindliche Taktflanken, Rumble-/Accelerometer-/Camera-Callback
  (Host-Verdrahtung) sowie die Callback-freie Host-Zeitbasis (MBC3 zählt ab
  Ladepunkt weiter, HuC3/TAMA5 addieren die vergangene Host-Zeit).
- **Frontend-Anbindung (Runde 14)**: Der Core ist in `frontend/src/core-registry.js`
  registriert und läuft in der Haupt-App samt Debugger, Save-State-Slots und
  WebAudio-Ausgabe (Latenzausgleich + Peak/RMS-Pegelanzeige).
  `frontend/src/gb-adapter.js` nutzt `gb_serial_connect_ring`,
  `gb_set_serial_cable_delay` und `gb_pcm` direkt; die frühere
  `JsSerialRingBridge` ist entfernt. Audio wird im Adapter mono gemischt;
  feste 44,1 kHz (kein abweichender `sampleRate`-Parameter). Die Option
  `sgb: true` ist in der Haupt-App verdrahtet; die JS-Tests decken
  Save-State-Konvertierung v1–v4, Runde-12-Migration und Link-Ring ab.
- **Browser-Test**: Geprüft sind die Haupt-App (CGB-Bild, CH2-Audio mit
  `Peak 47% · RMS 11%`, Debugger-System-/Audio-Tab, Save-State-Slot,
  Link-Panel mit Round-13-/Round-14-ROMs) und `frontend/gb-test.html`
  (37 ROM-Knöpfe inkl. `mbc6_test.gb`, `lyc_vblank_test.gb` und
  `timer_corners_test.gb`). Screenshots: `out/round14-audio-meter.png`,
  `out/round14-link-panel.png`, `out/round14-link-panel-roms.png`.

## Runde 39 – Konformitäts-Suite

`tools/make_conformance_roms.py` erzeugt 13 eigene ROMs mit 4289 Fällen nach
`build/roms/` (nicht im 83er-Katalog `tests/roms/gb/`). `tools/conformance.mjs`
lädt sie über die WASM-Build, liest Marker (`0xC010=0x5A`), Fallzähler,
Fehlerzähler und Fehlerliste (`0xC900`, 4 Byte je Eintrag: Fehler-ID = Fall
<< 4 | Feld, Ist, Soll) und meldet je ROM `OK`/`MODEL`/`FAIL` mit
Fehlerliste; `--json` liefert Maschinenlesbarkeit, der Exit-Code ist 1 sobald
ein ROM `FAIL` ist (`MODEL` zählt nicht als Fehler und nie als grün). Alle
ROMs sind selbst geschrieben (keine Nintendo-, BIOS- oder Boot-ROM-Daten).
Die Erwartungswerte stehen in Generator und Trace-Tabelle und sind aus
Pan Docs „CPU Instruction Set“, der gbdev-Opcodetabelle und dokumentierten
Busregeln (Fetch, Operanden, Speicher-/Stackzugriffe, interne M-Zyklen)
abgeleitet, nicht aus dem Emulator.

| ROM | Fälle | Inhalt |
| --- | ---: | --- |
| `conformance_opcodes.gb` | 276 | Basis-Opcodes außerhalb von ALU/CB/Verzweigungen/Stack: NOP, LD rp,d16, LD (BC/DE/HL±) und A,(BC/DE/HL±), INC/DEC rp, ADD HL,rp, INC/DEC r/(HL), LD r,d8, LD r,r', RLCA/RRCA/RLA/RRA, CPL/SCF/CCF, LD (a16)/LDH/LD (C) |
| `conformance_alu.gb` | 466 | ADD/ADC/SUB/SBC/AND/OR/XOR/CP in Register-, `(HL)`-, A- und Immediate-Form mit den Flag-Kombinationen |
| `conformance_cb.gb` | 800 | alle 256 CB-Befehle: RLC/RRC/RL/RR/SLA/SRA/SWAP/SRL, BIT, SET, RES für alle Register und `(HL)` |
| `conformance_daa.gb` | 2048 | DAA erschöpfend: 256 A-Werte × 8 N/H/C-Kombinationen, Ergebnis A und F |
| `conformance_branches.gb` | 113 | JR/JP/CALL/RET-Bedingungen (4 Bedingungen × 4 Z-Flag/C-Flag-Kombinationen), unbedingte JR/JP/CALL/RET/JP HL, RST, Branch-Timings über TIMA gegen NOPs |
| `conformance_stack.gb` | 48 | PUSH/POP-Reihenfolge, POP AF-Nibbelmaske, LD/INC/DEC SP, ADD SP, LD HL,SP+e8, CALL/RST-Stack und Stack-Timings |
| `conformance_interrupts.gb` | 4 | Dispatch-Timing, IF/IE/IME, Prioritätsreihenfolge, EI-Verzögerung, 5M Dispatch + 4M Vektor + 63M ISR gegen 8×87M NOPs |
| `conformance_halt_stop.gb` | 4 | HALT-Bug, HALT-Wake mit IME=0/1 per Timer, EI;HALT-PC-Rewind |
| `conformance_stop.gb` | 1 | Low-Power-STOP: DIV-Reset, Joypad-Wake per A, Register/F/SP erhalten |
| `conformance_trace.gb` | 516 | Bus-Trace je Instruktion: 228 unbedingte Basis-Opcodes + 16 bedingte Opcodes (beide Pfade) + 256 CB; Read/Write/Internal mit Adresse in Reihenfolge |
| `conformance_illegal.gb` | 11 | 11 undefinierte Opcodes (Modell, siehe unten) |
| `conformance_model_cgb_halt.gb` | 1 | CGB-HALT-Wake-Timing (Modell, siehe unten) |
| `conformance_model_cgb_stop.gb` | 1 | CGB-STOP-Pfad mit Pending-Interrupt (Modell, siehe unten) |

Der Bus-Trace läuft über die neue Trace-API (`_gb_trace_enable`,
`_gb_trace_count`, `_gb_trace_event` in WASM; `GameBoy::set_trace_enabled`,
`trace_size`, `trace_event`): ein `uint32` je M-Zyklus, Bits 30–31 Art
(0=Read, 1=Write, 2=Internal), Bits 16–23 Datenbyte (Write), Bits 0–15
Adresse. Die Trace-ROM kopiert die Zielinstruktion nach `0xC100`, führt sie
mit definierten Registern/Flags aus und vergleicht die aufgezeichneten
Ereignisse mit der Erwartungstabelle.

**Kernbefund:** Die Suite findet **0 Fehler im Kern**. Alle beim Aufbau
aufgetretenen Abweichungen waren Fehler im Generator/Runner und sind behoben
(Fehler-ID-Shift in `record_error`, F-Prüfung nach `CP`, Branch-Marker,
Interrupt-Testaufbau mit DI unterdrücktem IRQ, Trace-Flags, Trampolin-Skip,
Illegal-Selector). Am Kern kam nur die Trace-API als Beobachtungshilfe hinzu.

**Modell-Tests (Runde 45 als dokumentierte Modellfälle mit Quellen in den HANDOFF übernommen, Manifest-Flags jetzt `model=False`):**

| ROM | Fälle | Modellannahme | Quelle |
| --- | ---: | --- | --- |
| `conformance_illegal.gb` | 11 | `$D3/$DB/$DD/$E3/$E4/$EB/$EC/$ED/$F4/$FC/$FD` sperren die CPU dauerhaft: Fetch-Schritt liest den Opcode in 1 M (4 T), jeder weitere Schritt ist 1 M internal (4 T) ohne Buszugriff und ohne IRQ-Annahme; IE/IF, IME/EI und Register bleiben unverändert (Runde 40) | Pan Docs „Undefined Opcodes“/sonoSooS-Decode-ROM, gbdev-Tabelle (1 Byte/4 T Fetch); SameBoy `ill()` setzt IE=0+halted, Mesen schreibt IE=0+HaltCounter=1; 4 T/Schritt = Modellwert; README Runde 40 |
| `conformance_model_cgb_halt.gb` | 1 | CGB-HALT-Wake bei Interrupt mit IME=1 kostet 24 T (1 M Wake-Delay + M1-Read + 4 M Dispatch) statt 20 T auf DMG – ausdrücklich Modellwert | Mooneye `halt_ime1_timing2-GS` nur Pass/Fail (DMG/MGB/SGB/SGB2 bestehen, CGB/AGB/AGS scheitern); TCAGBD 20 T auf DMG; SameBoy/Mesen ohne dokumentierten CGB-Delay; README Runde 40 |
| `conformance_model_cgb_stop.gb` | 1 | CGB-STOP mit pending IF&IE, IME=0 und KEY1.0=1 (Speed-Switch angefordert) folgt dem SameBoy-Pfad: 1-Byte-STOP (Padding wird später als nächster Opcode ausgeführt), DIV-Reset, Speed-Flip, KEY1=0, keine Pause, pending Interrupt wird nicht dispatcht | SameBoy `stop()` bestätigt (Runde 40); Pan Docs STOP-Chart nennt diese Kombination nichtdeterministisch/nicht grün; pending ohne Speed-Switch (KEY1.0=0) ist deterministisch 1 Byte STOP + DIV-Reset + Low-Power-STOP (C++-Test `test_round37.cpp`); README Runde 40 |

Prüflauf Konformität (Runde 45): 13 ROMs, 4289 Fälle, **13× `OK`, 0× `MODEL`,
0× `FAIL`**; der 83er-Katalog in `tests/roms/gb/` bleibt unverändert.
Die drei Fälle bleiben inhaltlich Modellwerte (illegaler Lock 4 T/Schritt,
CGB-HALT-Wake 24 T, CGB-STOP pending mit KEY1.0=1/SameBoy-Pfad), sind aber
mit Quellen und Begründung im HANDOFF festgeschrieben; die `modelSource`-Texte
bleiben im Manifest als Dokumentation. Runde 40 hatte die Modelltexte
präzisiert (IE/IF/IME/EI/Register unverändert beim Lock, +1 M CGB-HALT-Wake,
SameBoy-STOP-Pfad); Determinismus bei STOP nur ohne Speed-Switch.

## Runde 40 – Modellwerte geschlossen, Link-Kabel-Grenzfälle

**Teil 1 – offene Modellwerte aus Runde 37–39:**

| Thema | Ergebnis Runde 40 | Quellen | Status |
| --- | --- | --- | --- |
| 11 illegale Opcodes `$D3/$DB/$DD/$E3/$E4/$EB/$EC/$ED/$F4/$FC/$FD` | `CPU::lock()` parkt nur noch: Fetch 1 M (4 T), danach 1 M internal (4 T), kein Buszugriff, keine IRQ-Annahme; IE/IF, IME/EI-Pending, HALT-Bug und alle Register bleiben unverändert. Die Runde-37-Löschung von IME/EI-Pending/HALT-Bug war eine Modellabweichung und ist entfernt (Test `round37_halt_variants_and_undefined_lock` mit IME=1 ohne Pending unterscheidet alt/neu). | Pan Docs „Undefined Opcodes“ (hard-lock bis Power-off), sonoSooS-Decode-ROM (kein weiterer Fetch), gbdev-Opcodetabelle (1 Byte/4 T = Fetch), SameBoy `ill()` (IE=0, halted), Mesen `InvalidOp()` (IE=0 nach `$FFFF`, HaltCounter=1) | 4 T/Schritt nach dem Fetch ist Modellwert; Buszugriff/IRQ-Verhalten belegt; Konformitäts-ROM bleibt `MODEL` |
| CGB-HALT-Wake +24 T | Bleibt +1 M Wake-Delay (24 T statt 20 T auf DMG); bestehender Trace-Test prüft 20 T (DMG/SGB) gegen 24 T (CGB mit `wake_delay=1`), Konformitäts-ROM `conformance_model_cgb_halt.gb` prüft 24 T. | Keine Primärquelle für einen CGB-spezifischen +4-T-Delay: Mooneye `halt_ime1_timing2-GS` meldet nur Pass/Fail (DMG/MGB/SGB/SGB2 bestehen, CGB/AGB/AGS scheitern); TCAGBD nennt 20 T auf DMG; SameBoy/Mesen prüfen IRQ auf CGB während HALT, ohne dokumentierten Zusatz-Delay | Modellwert, im README und Modelltext ausdrücklich benannt; Konformitäts-ROM bleibt `MODEL` |
| CGB-STOP pending + IME=0 + KEY1.0=1 | Gegen SameBoy `stop()` bestätigt: 1-Byte-STOP (Padding nicht geholt, später nächster Opcode), DIV-Reset, Speed-Flip, KEY1=0, keine Pause, Pending nicht dispatcht. Der Konformitäts-Text nennt jetzt korrekt KEY1.0=1 (Speed-Switch angefordert), nicht 0. | Pan Docs STOP-Chart nennt genau diese Kombination „glitches non-deterministically“; SameBoy `Core/sm83_cpu.c stop()` | Modell (SameBoy-Pfad); Konformitäts-ROM bleibt `MODEL` |
| CGB-STOP pending + IME=0 + KEY1.0=0 | Deterministisch: 1-Byte-STOP, DIV-Reset, Low-Power-STOP (`stop_halted`), kein Speed-Flip, KEY1 unverändert, Pending bleibt stehen; nach Joypad-Flanke läuft zuerst das Padding, dann der Folgebefehl (neuer C++-Test in `test_round37.cpp`). | Pan Docs STOP-Chart, SameBoy `stop()` | belegt (C++-Test) |
| 3 MODEL-Fälle der Konformitätsrunde | Keiner ist belegbar OK: illegaler Lock (4-T-Schritt-Modell), CGB-HALT (24-T-Modell), CGB-STOP-Pending+Speed-Switch (nichtdeterministisch/SameBoy-Modell). Alle drei bleiben `MODEL`; Abweichungen sind in der Tabelle oben und im Abschnitt Runde 39 benannt. | siehe oben | 10 OK, 3 MODEL, 0 FAIL (13 ROMs / 4289 Fälle) |

**Teil 2 – Link-Kabel-Grenzfälle:** Kernänderungen in `Serial` und
`GameBoy::tick`:
- Low-Power-STOP friert den Systemtakt und damit den internen Serial-Timer
  ein; `Serial::tick_stopped()` verschiebt nur noch verzögerte und gepufferte
  Kabel-Flanken (SIO-Extremtakt). Belegt: Nintendo Game Boy Programming
  Manual S. 23 („all operation is halted except that of the SIO external
  clock“), SameBoy `timers_run` (return bei `stopped`) plus
  `GB_serial_set_data_bit` (shiftet auch im STOP). Die Speed-Switch-Pause
  (`stop_wait`) ist kein Low-Power-STOP und tickt Serial weiter.
- Externe Taktimpulse werden nur angenommen, wenn SC.0=0 (Extern-Takt)
  gewählt ist; bei Intern-Takt-Auswahl werden sie ignoriert statt gepuffert
  (`accepts_external_clock()`; SameBoy/libretro-Modell), und ein Start eines
  internen Transfers leert alte Puffer. Damit liefern zwei gleichzeitig
  gestartete Intern-Takt-Master beide 0xFF, ohne dass stale Flanken einen
  späteren Extern-Transfer korrumpieren.
- Das Puffern ungearmter externer Takte (bis 8, 9. verworfen) bleibt
  bestehendes Runde-13-Modell; Hardware, Pan-Docs-Issue #398 und SameBoy
  ignorieren Flanken bei SC.7=0. Es gibt keine Overflow-/Fehlerbits in SC
  (Bits 6..2 lesen 1; DMG Bit 1 fest 1; CGB Bit 1 schreibbar; Bit 7
  auto-clear; Bit 0 Takt), bestätigt gegen Pan Docs/gbctr und per
  SC-Masken-/Abbruch-Tests.
- Kabel-Delay bleibt `Serial::kDefaultLinkDelay = 8` T, eine explizite
  Schätzung ohne T-Cycle-Quelle (Pan Docs nennt nur ~20 µs Pull-up nach
  Disconnect).

Neue Tests: `test_round40.cpp` mit 9 Tests/31608 Checks (Matrix
Doppeltempo × Langsam-/Schnelltakt × Skew 0/8 T; Polaritäts-/Rollentausch
mitten im Byte im Doppeltempo; SC-Bits/Abort/8er-Puffer/9. Flanke;
Trennen/Wiederverbinden aligned, mit verlorener Inflight-Flanke und mit
neuem Partner; gleichzeitiger Start zweier Intern-Takt-Master; Partner in
HALT/STOP inklusive Master- und Slave-STOP sowie Master-STOP-Freeze;
ROM-Paar für den Doppeltempo-Schnelltakt-Stream, SC-ROM, STOP-ROM-Paar). Fünf
neue Test-ROMs nur in `build/roms/` (nicht im 83er-Katalog; in der
`test-roms-repo`-Skip-Liste): `link_double_round40_master.gb`,
`link_double_round40_slave.gb`, `link_sc_round40_test.gb`,
`link_stop_round40_master.gb`, `link_stop_round40_slave.gb`.

Link-Zahlen: Doppeltempo-Matrix prüft 8 Konfigurationen (2 Takte × 2 Tempi ×
2 Skew-Werte) an jedem Takt; reale Bitdauern 512/16/256/8 Basistakte
(8192/262144/16384/524288 Hz); Schnelltakt-Stream 512 Bytes vollduplex über
mehrere Frames (bitgenaues Soll/Ist je Byte, Fehlerzähler 0); SC-ROM prüft
Masken 0x7C/0x7E/0x7D/0xFC/0xFF inkl. Abbruch; STOP-Paar überträgt 0xA5/0x3C
im Low-Power-STOP und druckt `STOPL40OK` erst nach Joypad-Wake. Prüfläufe
Runde 40: `make -C systems/gb -j4 test` 424 Tests / 1.098.306 Checks / 0
Fehler; `conformance.mjs` 13 ROMs / 4289 Fälle / 10 OK / 3 MODEL / 0 FAIL;
`statecheck.mjs` 83 ROMs / 83 OK / 0 FAIL; `compat.mjs` 83 ROMs / 83 OK /
0 FAIL / 0 UNSUPPORTED; `bench.mjs` 83 ROMs × 300 Frames, Exit 0 (schnellstes
`stop_test.gb` 1091.9 FPS, langsamstes `mmm01_lock_test.gb` 263.2 FPS);
Root-`npm test` 1533 Tests / 1533 bestanden / 0 Fehler (474 s);
`npm run roms:check` 315 Katalogdateien / 315 Einträge (113 NES, 83 GB,
23 SMS/GG, 96 PSX), 0 fehlend / 0 überzählig. Save-State unverändert `GB27`
v8/14316 Byte (keine neuen persistenten Felder; Link-Puffer/Peer/Delay sind
Host-State und werden beim Laden geleert). WASM neu gebaut:
`gb_core.wasm` 243173 Byte, `gb_core.mjs` 19951 Byte.

**Offene Punkte Runde 40:** Exakte Silizium-Taktzahl des illegalen Locks,
ein möglicher CGB-spezifischer HALT-Wake-Delay und das nichtdeterministische
CGB-STOP-Verhalten mit pending+Speed-Switch sind nicht am Silizium vermessen
und bleiben Modellwerte; T-Cycle-Propagation des Link-Kabels und analoge
Effekte (Flankensteilheit, Pull-up, Kabelkapazität) sind nicht modelliert;
das Puffern ungearmter Takte weicht bewusst von Pan Docs/SameBoy ab;
gleichzeitiger Start zweier interner Master ist ein SameBoy/libretro-Modell
(keine Hardwarequelle für zwei Master); das Doppeltempo-Stream-ROM enthält
einen kurzen Master-Gap pro Byte für den Slave-ISR.

## Runde 41 – Audio-Grenzfälle und Golden-PCM

Neues Gebiet: die APU an ihren Grenzfällen, nicht der normale Klang. Die
Kernänderungen sind klein und gezielt: `APU::analog_digital()` liefert die
tatsächliche Mischer-Sicht (inklusive Pulse-`start_suppress` und NR32-Shift)
und wird für den Startpegel des DAC-Off-Fades benutzt; Zombie-NRx2-Writes
laufen nur noch bei aktivem Kanal (`ch.on`), ein DAC-off-Write setzt Volumen
0, `env_period`/`env_raise` und stoppt den Kanal ohne Zombie-Arithmetik.
Die CH3-Wellen-RAM-Modelltrennung war bereits aus Runde 38 vorhanden und
wird in Runde 41 für Lesen und Schreiben bei aktivem Kanal auf beiden
Modellen getrennt geprüft. Save-State bleibt unverändert.

| Thema | Verhalten / Test | Quelle | Status |
| --- | --- | --- | --- |
| CH3-Wellen-RAM während Wiedergabe | DMG: außerhalb des 1-Basistakt-Fetch-Fensters liest `0xFF`, Writes werden ignoriert; im Fenster liefert jede Adresse FF30–FF3F das aktuelle Byte `wave_ram_[pos >> 1]`, Writes landen dort. CGB: jeder FF30–FF3F-Zugriff wird auf das aktuelle Byte umgeleitet (Lesen und Schreiben), auch außerhalb eines Fensters. Getestet mit aktiver Wiedergabe, Positionswechsel, DAC aus (normale Adressierung wiederhergestellt) und beiden Modellen getrennt. | Pan Docs „FF30–FF3F Wave pattern RAM“, gbdev Wiki, SameBoy `apu.c` (`wave_form_just_read`, `GB_IO_WAV_START`) | Lesen/Schreiben modellgetrennt belegt; **Fensterbreite 1 Basistakt ist Modellwert** (siehe unten) |
| NR52 aus/ein | NR52=0 setzt NR10–NR51 auf 0, stoppt alle Kanäle sofort, Ausgabe/DAC-Status 0 (kein Fade), Wave-RAM bleibt. DMG-Längen bleiben erhalten und sind bei ausgeschalteter APU über NR11/21/31/41 schreibbar (nächster Trigger nutzt sie); CGB löscht Längen bei Off/On und ignoriert Längen-Writes im Aus-Zustand. Mid-Ton aus/ein: nach Power-On startet kein Kanal, erst ein Trigger mit DAC; PCM12/PCM34 sind aus (0 auf CGB, `0xFF` auf DMG). | Pan Docs „NR52“, gbdev Wiki „Power“, SameBoy `GB_apu_init`/Power-Off | Reset/Länge/PCM belegt; sofortige Stille ohne Klick ist Modellwert |
| Sweep-Überlauf | Überschreitet die Sweep-Rechnung 2047 (auch bei der zweiten Prüfung nach Writeback), wird CH1 abgeschaltet, `sweep_enabled` gelöscht und der überlaufende Kandidat **nicht** ins Frequenzregister geschrieben; das Frequenzregister behält den letzten gültigen Wert. | Pan Docs „Audio Details – Sweep“, gbdev Wiki, SameBoy `apu.c` | belegt (C++-Test) |
| Hüllkurve bei Lautstärke 0 | Hüllkurve stoppt bei 0 (abwärts) bzw. 15 (aufwärts), Kanal bleibt aktiv; Periode 0 zählt weiter, ändert aber nichts; ein direkter NRx2-Write mit Volumen 0 und Abwärtsrichtung hat DAC-Bits 0 und schaltet den DAC aus (deshalb wird Volumen 0 über Abfall von Volumen 1 getestet); Retrigger startet Hüllkurve neu. | Pan Docs „Audio Details – Envelope“, gbdev Wiki, SameBoy | belegt (C++-Test) |
| Zombie-Modus CH1/CH2/CH4 | NRx2-Write nur bei **aktivem** Kanal führt die Zombie-Transformation aus (Richtungswechsel-Volumen, Periode-0-Schritt, `value & 0xF8 == 0`-Sonderfall mit Volumen 0/Kanal aus); ein Write auf einen inaktiven Kanal ist ein normaler Register-Write, erst der Trigger lädt Volumen/Hüllkurve. Zusätzlich: Trigger mit Länge 0 lädt 64 (127 FS-Aufrufe), Neustart der Hüllkurve, gestoppte Hüllkurve bleibt transformierbar. | Pan Docs „while a channel is playing“, SameBoy `nrx2_glitch` (nur aktive Kanäle), Mesen `GbEnvelope::WriteRegister` für die aktive Transformation | active-only belegt nach Pan Docs/SameBoy; Transformationsformel Mesen-Konvention |
| DAC ein/aus | DAC aus stoppt den Kanal sofort, startet einen linearen 1024-Basistakt-Fade vom tatsächlichen Mischer-Pegel (`analog_digital()`, inkl. `start_suppress` und NR32) auf analog 0; Trigger mit DAC aus startet nicht; DAC an allein startet nicht; erneutes DAC an erzeugt einen DC-Klick; alle DACs aus = Ausgabe 0. | Pan Docs „DAC“, gbdev Wiki, SameBoy/Mesen DAC-Modelle | 1024 Takte sind Modellwert; Fade-Start korrigiert (siehe unten) |
| Doppeltes Tempo | Im CGB-Doppeltempo bleibt die Audiozeit in Basistakten identisch: 44.100 Stereo-Frames/s, 512-Hz-Frame-Sequencer (8192 Basistakte), Length/Sweep/Envelope-Zähler laufen in derselben Wanduhrzeit; 1-Sekunden-Ton ergibt 44100 Frames mit identischen Samples, Envelope-Abfall 15→0 dauert normal und doppelt speed 15 × 65536 Basistakte; die Speed-Switch-Pause friert die APU nicht ein (nur Low-Power-STOP tut das). | Pan Docs „Double Speed“, gbdev Wiki, SameBoy `timers_run`/Speed-Switch | belegt (C++-Tests) |

**Wichtige Korrektur gegenüber der Aufgaben-Kurzform:** Die Kurzform
„DMG liest das gerade laufende Byte, CGB liefert 0xFF“ ist gegenüber Pan
Docs, gbdev Wiki und SameBoy vertauscht. In den Quellen und diesem Kern
liest der DMG bei aktivem CH3 außerhalb des Fetch-Fensters `0xFF` (Writes
ignoriert) und nur im kurzen Fenster das aktuelle Byte; der CGB leitet
jeden Zugriff auf FF30–FF3F auf das aktuelle Byte um. Beide Modelle sind
getrennt implementiert und getestet; die quellenwidrige Kurzform wurde
nicht übernommen.

**Modellwerte und Quellen:**
- DMG-Wellenfenster: `wave_window_ = 2` mit Dekrement im selben Basistakt,
effektiv ein Basistakt sichtbar. Pan Docs spricht von „the cycle after“;
die exakte Breite/Phasenlage ist nicht am Silizium vermessen und bleibt
Modellwert. In der Praxis hängt ein CPU-Treffer von der Taktphasenlage ab.
- CGB-Umleitung auf das aktuelle Byte: aus Pan Docs/gbdev SameBoy belegt;
AGB/SGB werden nicht gesondert modelliert.
- Zombie: Gate auf `ch.on` (Pan Docs „while playing“, SameBoy
`nrx2_glitch`); die Volumen-Transformation selbst folgt der Mesen-Formel
(`value & 0xF8 == 0`: Volumen 0, Kanal aus, keine Arithmetik; sonst
Richtungswechsel-Transformation und Periode-0-Schritt). Diese Formel ist
Emulator-Konvention, keine Siliziummessung. Die frühere Annahme aus Runde 26,
NRx2-Writes seien grundsätzlich Zombie (auch inaktive Kanäle), ist damit
korrigiert.
- DAC-Fade: `kDacFadeCycles = 1024` Basistakte bleibt Projekt-/Modellwert;
Pan Docs nennt keine feste Zahl (SameBoy ~50 µs, Mesen 25000 Takte).
Neu ist der Startpegel aus `analog_digital()`: bei einem frisch getriggerten
Puls mit `start_suppress` (digital 0, analog +15) startet der Fade bei +15
statt fälschlich beim PCM-Tap-Wert (digital 10, analog −5). NR32-Shift und
Kanal-aus werden dabei berücksichtigt.
- NR52 aus: Ausgabe und DAC-Status gehen sofort auf 0 (kein Fade). Das ist
eine Modellvereinfachung; ein hörbarer Hardware-Klick/Pop beim Abschalten
ist nicht modelliert.
- LPF-, HPF-, DAC-Spannungs- und PCM12/PCM34-Konventionen bleiben wie in
Runde 38 beschrieben (DMG-LPF 33 kHz, CGB-LPF 24 kHz, HPF-Koeffizienten,
CGB-DAC-Spanne 820 mV/Offset 2330 mV, PCM-Taps ohne First-Step-Suppression).

**Golden-PCM:** `systems/gb/tests/golden/round41_tone_3s.pcm` ist eine
headerlose Rohdatei: 44.100 Hz, Stereo, interleaved `int16` little-endian,
132300 Frames = 3,0 s = 529200 Byte. Die Sequenz spielt alle vier Kanäle
zusammen 1,5 s, retriggert dann und spielt weitere 1,5 s (dieselbe eigene
Sequenz wie `golden_tone_part1/part2`, inklusive Hüllkurven-/Sweep-/DAC-
Verhalten). SHA256:
`bc5bcebbd7e15ea278e6947f21791c30f924c703f5e6312279e8560d0ad8665c`.
Der Test `round41_golden_tone_3s` rendert die Sequenz direkt über die APU
und vergleicht **jedes Sample** (`132300 × 2` Werte); zusätzlich prüft er
Größe, nicht konstantes Signal und Energie. Die Datei ist selbst erzeugt,
enthält keine fremden ROM-/BIOS-Daten und liegt unter `systems/gb/tests/`.

**Tests und Save-State:** Neun neue C++-Tests in `test_round41.cpp`
(2118 Checks): `wave_ram_active_models_dmg_cgb`, `nr52_power_off_reset_lengths_mid_tone`,
`sweep_overflow_preserves_frequency`, `envelope_volume_zero`,
`zombie_mode_ch1_ch2_ch4`, `dac_clicks_fade_and_off_trigger`,
`double_speed_audio_counters_seconds`, `save_state_gb27_v8_audio`, `golden_tone_3s`.
`test_round26.cpp` und `test_apu.cpp` sind an das neue Zombie-/DAC-Fade-Modell
angepasst (inaktiver Zombie-Write verändert das Volumen nicht; DAC-Fade
startet bei +15). Keine neuen Test-ROMs in Runde 41; der 83er-ROM-Katalog
in `tests/roms/gb/` bleibt unverändert, `build/roms` enthält weiterhin die
161 R40-Dateien (158 `.gb`: 145 Test-ROMs und 13 Konformitäts-ROMs, dazu
`boot_rom_round37.bin`, `.stamp` und `conformance_manifest.json`). Save-State: **keine neuen Audio-Felder**, `GB27` bleibt
Version 8 / 14316 Byte; die Prüfung speichert mitten im Ton (aktive Sweep-,
Envelope-, Noise-, Wave- und DAC-Fade-Zustände), lädt den Blob und vergleicht
Frequenz, Wellenposition, LFSR, Fade-Rest/Level und 400 weitere Ticks
sampleidentisch. Migration ist nicht nötig: alte `GB27`-v8-Stände haben
dasselbe Layout und laden weiter; ältere v1–v7/GB23/GB22/v5-Stände werden
weiterhin von den bestehenden Save-State-Tests geladen und migriert.

**Prüfläufe Runde 41:** `make -C systems/gb -j4 test` 433 Tests / 1.100.427
Checks / 0 Fehler; `conformance.mjs` 13 ROMs / 4289 Fälle / 10 OK / 3 MODEL /
0 FAIL; `statecheck.mjs` 83 ROMs / 83 OK / 0 FAIL; `compat.mjs` 83 ROMs /
83 OK / 0 FAIL / 0 UNSUPPORTED; `bench.mjs` 83 ROMs × 300 Frames (24900
Frames), Exit 0, 312.1 FPS gesamt, P95 6.4 ms, langsamstes `huc1_test.gb`
164.2 FPS, schnellstes `stop_test.gb` 1453.5 FPS; `npm run roms:check` 318
Katalogdateien / 318 Einträge (113 NES, 83 GB, 23 SMS/GG, 99 PSX), 0 fehlend
/ 0 überzählig; Root-`npm test`: 1550 Tests / 1550 bestanden / 0 Fehler (536 s). WASM neu gebaut:
`gb_core.wasm` 243311 Byte, `gb_core.mjs` 19951 Byte.

**Offene Punkte Runde 41:** Die exakte Breite und Phasenlage des DMG-
Wellenfensters ist ein Modellwert (ein Basistakt; Pan Docs formuliert nur
„the cycle after“); ein hörbarer Pop/Klick bei NR52-Power-Off ist nicht
modelliert (sofortige Stille); die Zombie-Transformation folgt Mesen, das
active-only-Gate Pan Docs/SameBoy; die DAC-Fade-Dauer 1024 Takte ist
Projektwert und keine gemessene Hardwarezahl; AGB/SGB-Verhalten, analoge
Filter- und DAC-Spannungsdetails bleiben Näherungen wie in Runde 38; das
Golden-PCM hängt bewusst von genau diesen Modellwerten ab und muss bei
gewollten Audio-Modelländerungen neu erzeugt werden.

## Runde 44 – Doppeltakt, Mid-Scanline-PPU, APU-Golden und MBC5-Rumble

**Teil 1 – CGB-Doppeltakt durchgezogen:** Die automatische STAT-Mode-Edge-
Verzögerung ist ein CPU-M-Cycle, also 4 Base-Dots im Normaltempo und **2
Base-Dots im CGB-Doppeltempo** (`PPU::set_double_speed`, gesetzt bei Reset,
STOP-Speed-Switch, Save-State-Restore und nach `cpu_stop()`). **Nachgezogener
Erwartungswert:** `test_round14.cpp` nahm im Doppeltempo fälschlich weiter
4 Dots (= 2 M-Cycles) an; jetzt +2 Dots/1 M-Cycle (IF-Fall nach Dot 2 statt
Dot 4, Loop-Zähler 215→216). Die Kartuschen-Zeitperipherien (`cart_.tick()`:
Camera/MBC7/HuC3/MBC6-Busy) laufen nun auf Base-Clock und werfen im
Doppeltempo nur jeden zweiten M-Cycle einen Tick (deterministisch über
`tick_count_ & 1`, kein neues Save-State-Feld). Matrix-Test
`round44_double_speed_clock_matrix_and_oam_dma`: CPU-T, PPU-/APU-Takt, DIV,
OAM-DMA-Dauer, Sample-Anzahl und sichtbare Pixel stimmen in beiden Modi;
`round44_speed_switch_interrupt_delay` prüft die Interrupt-/STOP-Verzögerung
beim Umschalten.

**Teil 2 – PPU-Mid-Scanline:** Neuer C++-Test
`round44_ppu_midline_stat_window_and_halt_wake` für LYC/STAT mitten in der
Zeile, WX/WY-Window-Wechsel mitten in der Zeile und exakte Mode-0-HALT-
Weckzeit. Neues Test-ROM `stat_midline_round44_test.gb` (aus
`make_test_roms.py`, im GB-Projekt gibt es keinen `.hex`-Loader): LYC=2
löst im Mode 3 einen STAT-IRQ aus; der ISR schreibt BGP 0xE4→0x1B und
hinterlässt im sichtbaren Zeile-2-Framebuffer einen echten Paletten-Split
(vor dem IRQ Schattenton 1, danach Schattenton 2), Marker 0xC010=0x5A,
Serial `MSTAT44OK`; Zeilen 0/4 zeigen alten/neuen Palettenstand.

**Teil 3 – APU:** `channel_length(int)`-Getter ergänzt; neue Tests
`round44_apu_length_wave_envelope_dc` (Frame-Sequencer 512/8192 Hz,
256-Hz-Längenabtastung, Längen-Sperren, Wave-RAM-Zugriff während der
Wiedergabe, Envelope-/Sweep-Grenzen, DC-Offset mit DAC-Fade/HPF) und
`round44_apu_golden_wav_excerpts` mit zwei neuen Programmen:
`apu_round44_frame_test.gb` (DMG; CH1 Sweep+Envelope, CH2 Länge 2, CH3 Wellen,
CH4 Rauschen; 44100 Stereo-Frames nach 4 Warmup-Frames; FNV-1a-64
`0xA09E3C739BE57F25`) und `apu_round44_wave_dc_test.gb` (CGB, KEY1+STOP
Doppeltempo, CH3-Welle 0xF0/0x0F, CH1 als DC, CH2-Ton; 8 Warmup-Frames;
FNV-1a-64 `0x627ACF954F26F929`). Goldens:
`tests/golden/round44_frame.wav` und `round44_wave_dc.wav` (je 88.244 Byte,
44 Byte Header + 88.200 Byte PCM, 44.100 Hz 16-Bit Stereo).

**Teil 4 – MBC5 mit Rumble und 8 MiB:** Rumble war bereits als Mapper-Typ
0x1C–0x1E mit Bit 3 an 0x4000–0x5FFF implementiert; neu ist das
End-to-End-Test-ROM `mbc5_rumble_large_round44_test.gb` (8 MiB, 512 Bänke,
64 KiB RAM, Typ 0x1E, Schreibzugriffe über 0x4000/0x4FFF/0x5000/0x5FFF,
Marker 0xC010, Serial `MBC544OK`) plus `round44_mbc5_rumble_8mib` für
Bank-/Rumble-Aliase, RAM-Bank 8 und Motor-Callback; der 8-MiB-Fall liegt
nur in `build/roms` (Testkatalog `tests/roms/gb` bleibt 83 ROMs).

**Prüfläufe Runde 44:** GB-Suite 452 Tests / 1.112.574 Checks / 0 Fehler
(davon `test_round44.cpp`: 7 Tests); Konformität 13 ROMs / 4289 Fälle /
10 OK / 3 MODEL / 0 FAIL; `statecheck.mjs tests/roms/gb` 83/83 OK;
`compat.mjs tests/roms/gb` 83/83 OK / 0 FAIL; Root-`npm run roms:check`
328 Katalogdateien / 328 Einträge (113 NES, 83 GB, 23 SMS/GG, 109 PSX),
0 fehlend / 0 überzählig; Root-`npm test` 1604 Tests / 1604 bestanden /
0 Fehler (293 s).

**Offene Modellgrenzen Runde 44:** STAT-Delay-Modellwert (1 M-Cycle) und
Base-Clock-Tickphase der Kartuschenperipherien (Phase aus `tick_count_`,
nicht im Save-State, daher nach Restore um bis zu 1 M-Cycle versetzt);
CGB-HALT-Wake 24 T, CGB-STOP-Pending+KEY1.0=1 und illegaler Lock 4 T/Schritt
bleiben die dokumentierten Modellwerte aus Runde 40/42; OAM-DMA-Pause in
HALT, 8-T-Kabeldelay, ungearmte externe Serial-Takte und 524-kHz-
Randfall bleiben wie in der Modellwert-Liste; APU-DAC-Fade/LPF/HPF bleiben
Näherungen (1024 Basistakte, 33/24 kHz, Fixpunkt-HPF); der Speed-Switch
pausiert 32770 M-Cycles als Modellwert; keine Sub-Dot-Kollisionsquelle.

## Runde 43 – MBC3-RTC, Delta-Rewind und Timing-Lücken

**Teil 1 – MBC3-Echtzeituhr:** `Rtc` bildet die fünf RTC-Register
(Sekunden 0x08, Minuten 0x09, Stunden 0x0A, Tage nieder 0x0B, Tage hoch/Halt/Carry
0x0C) ab. Die Uhr wird aus einer injizierbaren Zeitquelle gespeist
(`Rtc::set_time_source(std::function<uint32_t()>)` bzw. der C-Adapter
`gb_set_time_source`; ohne Injektion `std::time(nullptr)`); `HANDOFF.md`
notiert das im Detail. Das gelatchte Registerfile ändert sich nur bei einer
0→1-Flanke von Bit 0 eines Writes an 0x6000 (hohe Bits ignoriert, wiederholte
1 latcht nicht). **Korrektur gegenüber Runde 42:** Register-Writes aktualisieren
nur die Live-Uhr, nicht mehr sofort das gelatchte Schattenregister (Pan Docs,
MAME, ares, BizHawk); gelesen wird ausschließlich der Schatten. Halt (Bit 6)
friert die Uhr ein, Fortsetzen zählt ab dem Write-Zeitpunkt weiter; Schreiben
setzt die Basiszeit neu. Der Tageszähler läuft modulo 512 Tage; ein Überlauf
setzt Carry (Bit 7), Carry lässt sich per Write an 0x0C löschen. Ungültige
Werte werden maskiert (z. B. Sekunden `& 0x3F`, Stunden `& 0x1F`) und in
gültige Einheiten normalisiert (Modellentscheidung; Pan Docs definiert nur
die gültigen Bereiche). Out-of-range-Registerwahl und deaktiviertes RAM/RTC
liefern 0xFF. Battery-Save: `export_save_ram()` hängt den 16-Byte-Trailer
`RTC1` (Version 1, Flags Halt/Carry, Sekunden, Host-Zeitstempel) an; beim
Laden werden RAM und Uhr wiederhergestellt, bei laufender Uhr holt
`persist_import()` die seit dem Speichern vergangene Host-Zeit nach (mit
512-Tage-Überlauf/Carry), eine gehaltene Uhr bleibt stehen. Ungültige
Trailer (Größe, Magic, Version) werden abgelehnt. Die bestehende Uhr wird
weiter im Save-State mitgesichert.

**Teil 2 – Rewind als Delta-Snapshots:** Jeder Frame speichert nur noch die
geänderten 256-Byte-Seiten relativ zum vorherigen Eintrag (Runs: u32
Startseite, u32 Seitenzahl, Seitendaten); alle 64 Einträge wird ein voller
Keyframe gespeichert, der vorderste Eintrag ist immer ein Keyframe (beim
Entfernen wird der nächste Eintrag aus dem alten Front-Keyframe plus Delta
materialisiert). Das Format unterstützt wechselnde Snapshot-Größen (Audio-
Queue); der Hash bleibt FNV-1a 64 über den rekonstruierten vollen Snapshot.
`rewind_memory_bytes()` zählt Keyframe-/Delta-Nutzbytes, `sizeof(RewindEntry)`
je Eintrag und den vollen Delta-Basis-Snapshot. Harte Obergrenze:
`kRewindMaxMemoryBytes = 192 MiB = 201.326.592 Byte`; bei Überschreitung
werden die ältesten Einträge evictet (die API meldet dann die tatsächlich
gelaltenen Frames). Messungen (Runde 43):

| Fall | Einträge | Gemessen (API) |
| --- | ---: | ---: |
| Normaler 1800-Frame-Ring (Muster aus R42) | 1801 | 12.170.780 B (11,6 MiB) |
| Worst-Case-Test: 128 KiB Cart-RAM + voller Framebuffer-Wechsel je Frame | 792 von 1801 | 201.129.900 B (191,8 MiB) |
| Harte Obergrenze | – | 201.326.592 B (192 MiB) |

Damit liegt der Worst Case um Faktor ~3,9 unter den alten ~785,7 MB (749,3
MiB) des Vollsnapshot-Rings aus Runde 42; der normale 1800-Frame-Ring
brauchte damals 549,6 MB (524,2 MiB), jetzt 12,17 MB. Der Katalog/die
API-Namen bleiben unverändert; der Ring ist weiter Host-/Kernzustand und
nicht im Save-State. Der `test_round43.cpp`-Test pinnt beide Messbereiche und
den 192-MiB-Deckel; `test_round42.cpp` prüft weiter 300 zurück/vor/nach mit
identischen Hashes, Branch/Reset/Load-Semantik und den C-Adapter.

**Teil 3 – Timing-Lücken:** OAM-DMA-Start und -Neustart folgen jetzt Mooneye
`oam_dma_start`/`oam_dma_restart`/`oam_dma_timing`: Der FF46-Write ist M0;
bei einem frischen Start ist M1 frei (OAM lesbar), ab M2 läuft der Transfer
(160 M-Cycles, OAM/Bus gesperrt, Ende nach M161). Bei einem Write während
eines aktiven Transfers bleibt die OAM-/Bus-Sperre über M0 und M1 erhalten
(auch der PPU-/Bus-Sichtbarkeitszustand), der neue Transfer startet in M2
und läuft 160 M-Cycles; der alte Transfer wird nicht fortgesetzt. Neues
Save-State-Feld `dma_restarting_` → **GB27 v9 / 14317 Byte** (v8 = 14316
Byte ohne das Flag; Loader akzeptiert v1–v9, GB23, GB22 und v5; das Flag
wird bei Altständen auf false gesetzt). Tests decken zusätzlich die
CPU-Schreibpfad-Variante (`LDH ($46),A`), Save/Load mitten im Neustart-Warmup
und v8-Laden ab. HALT-Bug: RST-Return-Adresse zeigt auf das RST selbst,
Mehrbyte-Opcode wird doppelt gelesen; `EI;HALT` mit pending Interrupt wird
sofort bedient, Return-Adresse ist HALT, `RETI` kehrt zu HALT zurück (Pan
Docs). Seriell: neue Bit-/IRQ-Grenzprüfung (kein Shift vor Ablauf des
Bitperiode, exakt nach 512 T bei 8192 Hz bzw. 16 T bei CGB 262144 Hz,
IRQ/SB/SC erst nach dem 8. Bit); die volle Maschinenmatrix mit 8192/16384/
262144/524288 Hz bleibt in `test_round40.cpp`. Die drei CGB-Modellfälle aus
R42 (HALT-Wake +24 T, STOP-Pending+KEY1.0=1, illegaler Lock 4 T/Schritt)
bleiben bewusst Modellwerte (keine Siliziummessung); sie sind im
`systems/gb/HANDOFF.md` als geprüft/abgehakt geführt und weiter mit Tests
und `MODEL`-Konformitäts-ROMs gepinnt.

**Tests Runde 43:** `systems/gb/tests/test_round43.cpp` mit 6 Tests (RTC-
Register/Latch/Halt/ungültige Werte, RTC-Battery-Save/Host-Catch-up/Halt,
Delta-Rewind 1800 normal + Worst-Case-Cap, OAM-DMA-Start/Neustart/CPU-Pfad/
v9-v8-State, HALT-Bug/EI;HALT, Serial-Bitgrenzen). Angepasst wurden die
Save-State-Erwartungen der Runden 14/19/22/23/27–38/41/42 (v9/14317 statt
v8/14316, Offsets +1, Legacy-Konverter) und der RTC-/OAM-DMA-Restart-Test in
`test_cartridge.cpp`/`test_round15.cpp`; kein neuer Katalog-ROM, keine neuen
Abhängigkeiten. Prüfläufe: `make -C systems/gb -j4 test` 445 Tests /
1.111.779 Checks / 0 Fehler; `conformance.mjs` 13 ROMs / 4289 Fälle / 10 OK /
3 MODEL / 0 FAIL; `statecheck.mjs` 83/83 OK; `compat.mjs` 83/83 OK;
`npm run roms:check` 323 (113 NES, 83 GB, 23 SMS/GG, 104 PSX); Root-`npm test`
1593 Tests / 1593 bestanden / 0 Fehler (295 s); WASM neu gebaut
(`gb_core.wasm` 253.857 Byte, `gb_core.mjs` 21.171 Byte); `git diff --check`
und `node --check` auf geänderten JS-Dateien sauber.

**Offene Punkte Runde 43:** Die drei CGB-Modellwerte (CGB-HALT-Wake 24 T,
CGB-STOP-Pending+KEY1.0=1, illegaler Lock 4 T/Schritt) bleiben mangels
Siliziummessung Modellwerte; die OAM-DMA-Pause in HALT (SameBoy-Modell), die
8-T-Kabelverzögerung (Schätzung), das Puffern ungearmter externer Takte und
das 524-kHz-Verhalten mit DMG-Partner bleiben dokumentierte Modellwerte.
Der Rewind-Deckel kann bei extremen Änderungsmustern älteste Frames evictten
(API liefert die tatsächliche Framezahl); Hosts müssen Audiosamples pro Frame
leeren, sonst wachsen die Snapshots mit. Details und Abhakliste:
`systems/gb/HANDOFF.md`.

## Runde 42 – Rewind-Ringpuffer und Modellwert-Liste

> Runde 43 ersetzt die hier beschriebenen vollen Snapshots durch Delta-
> Snapshots mit 192-MiB-Deckel und erweitert den Save-State auf GB27 v9
> (14317 Byte); die R42-Zahlen bleiben als historischer Vergleich stehen.

**Teil 1 – Rewind im Kern:** `GameBoy` hält einen Ringpuffer aus vollständigen
`save_state()`-Snapshots (PGB1 v5 + GB27 v8) im Speicher. Die Länge ist die
Zahl der rückwärts gehbaren Frames: Standard 300, einstellbar 1..1800; der
Ring hält `Länge + 1` Einträge (aktuellen Zustand plus Historie). Bei 300
Frames sind das 301 Snapshots, bei 1800 Frames 1801. Jeder Snapshot enthält
den kompletten Maschinenzustand inklusive Framebuffer (160×144), SGB-Bild,
VRAM/OAM, Cartridge-RAM und der noch nicht vom Host abgeholten
APU-Audiosamples (`apu_.samples()`). Der Ring ist Host-/Kernzustand und
**nicht Teil des Save-States**; `GB27` bleibt **v8 / 14316 Byte**, alte
v1–v8/GB23/GB22/v5-Stände laden weiter.

Pro abgeschlossenem Frame werden drei Werte mit **FNV-1a 64** (Offset
`14695981039346656037`, Prime `1099511628211`) berechnet: `frame_hash` über
die 160×144×4 Byte Framebuffer, `pcm_hash` über die in diesem Frame neu
erzeugten Stereo-`int16`-Samples (bereits vorher gepufferte Samples werden
nicht erneut gehasht), `rewind_hash` über den kompletten Snapshot-Blob. Jeder
Ring-Eintrag speichert zusätzlich den Frame- und PCM-Hash seines Frames
(`rewind_frame_hash`, `rewind_pcm_hash`; der Seed hat 0/0).

C++-API (`gameboy.hpp`): `set_rewind_length(int)` (klemmt auf 1..1800,
liefert die effektive Länge), `rewind_length()`, `rewind_back(n)` /
`rewind_forward(n)` (liefern die tatsächlich bewegten Frames, klemmen an den
Enden), `rewind_position()` (0 = ältester, `frames-1` = neuester, -1 = leer),
`rewind_frames()`, `rewind_back_frames()`, `rewind_forward_frames()`,
`rewind_memory_bytes()`, `frame_hash()`, `pcm_hash()`, `rewind_hash()`,
`rewind_frame_hash()`, `rewind_pcm_hash()`. C-Adapter/WASM:
`gb_rewind_set_length`, `gb_rewind_length`, `gb_rewind_back`,
`gb_rewind_forward`, `gb_rewind_position`, `gb_rewind_frames`,
`gb_rewind_back_frames`, `gb_rewind_forward_frames`, `gb_rewind_memory` sowie
die 64-Bit-Hashes als `gb_frame_hash_lo/hi`, `gb_pcm_hash_lo/hi`,
`gb_rewind_hash_lo/hi`, `gb_rewind_frame_hash_lo/hi`,
`gb_rewind_pcm_hash_lo/hi` (NULL-Core liefert 0 bzw. -1).

Semantik: `reset()`/`load_rom()` leeren den Ring und speichern den aktuellen
Zustand als Seed; ein öffentliches `load_state()` leert den Ring ebenfalls und
seedet den geladenen Zustand (ein fehlgeschlagenes `load_state()` lässt den
Ring unverändert). Ein internes Laden in `rewind_back/forward` behält den
Ring. Das Ausführen eines neuen Frames nach einem Rewind verwirft die alte
Zukunft und hängt den neuen Snapshot an. `set_rewind_length()` kürzt zuerst
alte Einträge, nie den aktuellen Zustand (ist der aktuelle der älteste,
werden Zukunftseinträge von hinten entfernt). Die eingestellte Länge bleibt
als Host-Einstellung über `reset()`/`load_rom()` erhalten. `rewind_back` setzt
den aktuellen `frame_hash`/`pcm_hash` auf die gespeicherten Werte des
erreichten Eintrags. Ist der APU-Puffer beim Snapshot gefüllt, wird er mit
wiederhergestellt; Hosts leeren ihn üblicherweise pro Frame (wie im Test).

**Speicherbedarf (ehrlich, gemessen):** Ein Basis-Snapshot (32-KiB-ROM, kein
Cart-RAM, leere Audio-Queue) ist **302.179 Byte** groß. Nach einem Frame mit
ausstehenden Audiosamples sind es **304.939–305.135 Byte** (735–739
Stereoframes ≈ 2.940–2.956 Byte). Gemessener Ring über die API:

| Frames | Einträge | Gemessen (API) | Mit 128 KiB Cart-RAM (Worst Case) |
| ---: | ---: | ---: | ---: |
| 300 | 301 | 91.856.159 B (87,6 MiB) | 131.312.755 B (125,2 MiB) |
| 1800 | 1801 | 549.626.779 B (524,2 MiB) | 785.695.255 B (749,3 MiB) |

Die Worst-Case-Zahl rechnet pro Eintrag mit 302.179 B Snapshot + 2.956 B
einem Frame Audiosamples + 131.072 B maximalem Cart-RAM (Camera/MBC5) +
48 B `sizeof(RewindEntry)` (64-Bit-Native; im 32-Bit-WASM kleiner) = 436.255 B; die API zählt Snapshot-Bytes plus
`sizeof(RewindEntry)` je Eintrag, nicht die deque-Verwaltungsblöcke. Wenn der
Host `audio_samples()` nie leert, wächst die Audiosample-Liste und damit jeder
Snapshot entsprechend weiter; die Tabellenwerte gelten für Hosts, die pro
Frame leeren. Es gibt keine Kompression und kein Sharing zwischen Frames.

**Tests und WASM-End-to-End:** `tests/test_round42.cpp` bringt 6 Tests /
6.692 Checks (439 Tests / 1.107.119 Checks gesamt): Längenklemmung und
Memory-API, „300 zurück, 300 vor, 300 nachgespielt“ mit 300 eindeutigen
Frame-, PCM- und State-Hashes, byteidentischem End-Save-State und identischen
Frame-/PCM-Hashes beim Nachspielen, Branch/Verwerfen der Zukunft,
`load_state`/`reset`/`load_rom`-Semantik inklusive fehlgeschlagenem Laden,
C-Adapter inklusive NULL-Core und Hash-lo/hi, voller 1800-Frame-Ring
(`rewind_memory_bytes()` 540–560 MB) sowie die erneut geprüften Modellfälle.
Der WASM-End-to-End-Lauf (Skript `systems/gb/build/wasm_rewind_e2e.mjs`, nicht
committet, über `node build/wasm_rewind_e2e.mjs` in `systems/gb`) bootet
`dmg_basic.gb` mit deterministischem Video-/Audio-Muster pro Frame, erzeugt
300 eindeutige Frame-/PCM-/State-Hashes, geht 300 zurück (Seed-Hash stimmt),
300 vor (jeder gespeicherte und laufende Hash stimmt), spielt 300 Frames nach
(alle 300 Frame- und PCM-Hashes identisch) und endet bei `frames=300` mit
91.853.475 B Ring; Seed `8579b02a7744c183`, erster Frame
`58d91fd347f2afb5`, letzter Frame `783333540438b6bd`, letztes PCM
`d6f51dfe463cee91`, letzter State `3779a6f9c69f790c`.

**Teil 2 – geprüfte Modellwerte:** Die drei MODEL-Fälle der Konformitäts-Suite
wurden erneut gegen Pan Docs, SameBoy, Mesen, TCAGBD und Mooneye geprüft und
bleiben alle drei ehrlich `MODEL` (10 OK, 3 MODEL, 0 FAIL bei 13 ROMs / 4289
Fällen):

| Thema | Ergebnis der Quellenprüfung Runde 42 | Status |
| --- | --- | --- |
| CGB-HALT-Wake +24 T | TCAGBD 3.4 nennt 20 T Dispatch + 4 T extra im HALT-Modus (gleiche Regel für alle Modelle); SameBoy `GB_cpu_run` verwendet auf CGB einen 4-T-Halted-Schritt (IF-Sample davor), auf DMG 2+2 T mit Sample in der Mitte; Mesen `GbCpu::ProcessNextCycleStart` prüft IRQ auf CGB vor `ExecCpuCycle`, auf DMG nach 1 Master-Cycle + 3 weitere; Mooneye `halt_ime1_timing2-GS` bleibt Pass/Fail (DMG/MGB/SGB/SGB2 pass, CGB/AGB/AGS fail) und nennt keine CGB-Zahl. Keine Quelle misst die exakte CGB-Taktzahl → **eigener Modellwert** (+1 M = 24 T), Konformitäts-ROM bleibt `MODEL`. | MODEL |
| CGB-STOP pending + IME=0 + KEY1.0=1 | SameBoy `stop()`/`gb.c`: 1-Byte-STOP (kein Padding-Fetch, Padding läuft als nächster Opcode), DIV-Reset, Speed-Flip, KEY1=0, keine Pause, Pending wird nicht dispatcht. Pan Docs STOP-Chart nennt genau diese Kombination „glitches non-deterministically“; der deterministische Pending-Pfad ohne Speed-Switch (KEY1.0=0) ist weiter separat gepinnt. Kein deterministisches Hardwareziel → **eigener Modellwert** (SameBoy-Pfad), Konformitäts-ROM bleibt `MODEL`. | MODEL |
| Illegaler Opcode-Lock | Pan Docs/gbdev/Decode-ROM: 1 Byte/4 T Fetch, danach kein Fetch/Bus/IRQ; SameBoy setzt IE=0 und hält an, Mesen schreibt IE=0; unser IE/IF/IME/EI/Register unverändert. Die 4 T pro gewedgtem Schritt sind nicht am Silizium messbar → **eigener Modellwert**, Konformitäts-ROM bleibt `MODEL`. | MODEL |

Die Modelltexte in `tools/make_conformance_roms.py` (Manifest/`modelSource`),
die ROMs in `build/roms` und die Ausgabezeile in `tools/conformance.mjs`
(„see systems/gb/README.md round 42 model list“) sind entsprechend
aktualisiert. Neue C++-Prüfungen in `test_round42.cpp` pinnen die drei
Verhaltensweisen zusätzlich auf `GameBoy`-Ebene (CGB HALT 24 T vs. DMG 20 T,
STOP-Pending-SameBoy-Pfad, Illegal-Lock).

### Liste aller offenen Modellwerte (Stand Runde 42)

Jeder Eintrag ist ein bewusst offener Punkt; die Spalte nennt die Quelle bzw.
ausdrücklich **eigener Modellwert** (ohne Anspruch auf Siliziummessung):

| Bereich | Offener Modellwert | Quelle / Einstufung |
| --- | --- | --- |
| CPU | CGB HALT interrupt wake (IME=1): +1 M Wake-Delay = 24 T statt 20 T auf DMG/SGB | Mooneye `halt_ime1_timing2-GS` (nur Pass/Fail), TCAGBD 3.4, SameBoy `GB_cpu_run`, Mesen `ProcessNextCycleStart`; keine exakte CGB-Messung → **eigener Modellwert** |
| CPU | Illegale Opcodes: 4 T Fetch, danach 1 interner M-Zyklus/4 T je Schritt, kein Bus/IRQ, IE/IF/IME/EI/Register unverändert | Pan Docs/gbdev/sonoSooS; SameBoy/Mesen weichen bei IE ab; 4 T/Schritt → **eigener Modellwert** |
| CPU | HALT pausiert OAM-DMA: exakte Dauer/Übergänge der Pause | Pan Docs HALT/OAM-DMA (Zustand belegt); Pause → **eigener Modellwert** |
| CPU | CGB STOP pending IF&IE, IME=0, KEY1.0=1: SameBoy-Pfad (1 Byte, DIV-Reset, Speed-Flip, KEY1=0, keine Pause, Padding folgt) | Pan Docs nennt den Fall nichtdeterministisch, SameBoy `stop()` → **eigener Modellwert** |
| CPU | Seltene STOP-Joypad-/Pending-Kombinationen; exaktes Prepare-/IRQ-Timing während der Speed-Switch-Pause | Pan Docs STOP-Chart/SameBoy auf M-Cyklus-Ebene; nicht am Silizium vermessen → **eigener Modellwert** |
| CPU | Speed-Switch-Pause 32.770 M-Cycles im neuen Takt | SameBoy `timing.c`/Manual ~16 bzw. 32 ms; Pan Docs 0x20000 bzw. 2050 widersprüchlich → **eigener Modellwert** (SameBoy) |
| CPU | Boot-ROM-Modell: STAT=`$84`/LY=0 am Unmap, Power-On-DMA=`$FF`, Delay-/NOP-Adressen, APU-/IO-Übergabewerte, PPU-/APU-Läufe während Boot-ROM | Pan Docs/Mooneye `boot_hwio` für Einzelwerte; Boot-ROM-Konstruktion → **eigener Modellwert** |
| CPU/Timer | OPRI-Write nach Boot wirkt nur als Registerwert; wirksamer Latch erst nach Boot-Unmap oder CGB-PGB (`KEY0` Bit 3) | SameBoy `GB_IO_OPRI`; Pan Docs „TO BE VERIFIED“ → **eigener Modellwert** |
| Timer | CGB-TAC-Enable mit gleichzeitigem Clock-Wechsel tickt nicht | Pan Docs „may or may not tick … varies“, SameBoy `GB_emulate_timer_glitch` → **eigener Modellwert** |
| Bus/PPU | Sub-M-Cycle-CPU-Busphase; CPU-PPU-/HDMA-/OAM-DMA-Kollisionen nur am M-Cycle-Rand modelliert | Pan Docs/SameBoy/SameSuite; keine Dot-genaue Kollisionsquelle → **eigener Modellwert** |
| CPU/STOP | DMG-Low-Power-STOP friert PPU/APU ein; Resume-Phase nur angenähert, kein Oszillator-/Strommodell | Nintendo-Manual/SameBoy; nicht vermessen → **eigener Modellwert** |
| PPU | Letzte Mode-2-M-Cycle (Dots 76–79) entspricht OAM-Zeile 19; blockierte VRAM/OAM-Reads liefern `$FF` | Pan Docs (20 Zeilen, undefinierte Reads); Zeile-19-/FF-Konvention → **eigener Modellwert** |
| PPU/DMA | OAM-DMA-Start/Neustart: frischer Start M0 Write/M1 frei/ab M2 Transfer; Neustart während aktivem Transfer hält OAM-/Bus-Sperre über M0/M1, neuer Transfer ab M2, 160 Transfer-M-Cycles; DMA-Byte am M-Cycle-Ende | Runde 43 gegen Mooneye `oam_dma_start`/`oam_dma_restart`/`oam_dma_timing` umgesetzt und getestet → **kein Modellwert mehr** (belegt); die OAM-DMA-Pause in HALT bleibt SameBoy-Modellwert |
| PPU | Fenster-Prefill mit 12 Schritten (`PPU::kWindowPrefillSteps = 12`, zwei Window-Tiles während der Penalty) | Pan Docs nennt nur die Penalty; SameBoy lässt den Fetcher laufen → **eigener Modellwert** |
| PPU/STAT | Automatische STAT-Mode-Edge-Verzögerung: 1 CPU-M-Cycle = 4 Base-Dots normal, 2 Base-Dots im CGB-Doppeltempo (Runde 44) | Pan Docs/SameBoy-Modell der 1-M-Cycle-Verzögerung, nicht am Silizium vermessen → **eigener Modellwert** |
| PPU | Exakter Dot seltener WX-Änderungen/Retrigger/Glitch-Pixel mitten in der Zeile (Sub-Dot-Phase) | emulatorbasiert, nicht am Silizium vermessen → **eigener Modellwert** |
| PPU/DMA | OAM-DMA aus VRAM als eigener Bus-Master mit Lock-Umgehung; HDMA/OAM-Seitenschreibkonflikt Phase 2 mod 4 (Doppeltempo jedes Byte) | SameBoy/Pan Docs, nicht am Silizium vermessen → **eigener Modellwert** |
| PPU/DMA | HDMA-Dot-Reihenfolge (PPU-Tick vor HDMA, nächster Dot); gemeinsame Sub-Dot-Busarbitrierung | eigene Festlegung, nicht vermessen → **eigener Modellwert** |
| Cartridge | Zeitperipherien (Camera/MBC7/HuC3/MBC6-Busy) ticken auf Base-Clock; im CGB-Doppeltempo jeder zweite M-Cycle über `tick_count_ & 1`, Phase nicht im Save-State | Runde-44-Modellwert, nicht am Silizium vermessen → **eigener Modellwert** |
| PPU/STOP | LCD-aus/an während STOP (nur Host/Debugger-Pfad); Verwerfen der Teil-Mode-2-Auswahl bei STOP | Hardware kann LCDC bei gestoppter CPU nicht schreiben; Modell → **eigener Modellwert** |
| PPU | CGB und DMG-Kompatibilität: erste sichtbare Zeile mit 456-Dot-Modell (DMG 454 Dots + versteckter 80-Dot-Scan sind belegt) | Hardware abweichend/nicht vermessen → **eigener Modellwert** |
| PPU/OAM | DMG-OAM-Korruption bei blockierten Extra-OAM-Zugriffen; undokumentierter SameBoy-HDMA/OAM-Alias | Pan Docs/SameBoy; offen → **eigener Modellwert** |
| PPU | LCD-off-Flanken-Glitches jenseits der Tests, Sub-Dot-Latch, OAM/VRAM-Verhalten in der ersten Zeile, exotische FIFO-/Push-Randfälle, vollständige LCD-off-Glitch-Sequenz (nur alternierende schwarze Zeilen) | Näherungen → **eigener Modellwert** |
| APU | Puls-Trigger-Delays CH1/CH2 +10/+8 (inaktiv) bzw. +6/+4 (aktiv) je 1-MHz-Phase; im Normaltempo feste Phase 0 pro CPU-Write | Mesen/SameBoy/SameSuite für die Phasenabhängigkeit; Phasenkonvention → **eigener Modellwert** |
| APU | CH3-Trigger-Delay +6 Basistakte | SameBoy/SameSuite → übernommener Modellwert (Quelle vorhanden) |
| APU | DMG-CH3-Wellenfenster effektiv 1 Basistakt (`wave_window_ = 2` mit Dekrement im selben Tick; CPU-Treffer phasenabhängig) | Pan Docs „the cycle after“; Breite/Phasenlage nicht vermessen → **eigener Modellwert** |
| APU | DAC-Fade beim Aus-/Einschalten 1024 Basistakte | Pan Docs nennt keine Zahl; SameBoy ~50 µs, Mesen 25000 Takte → **eigener Modellwert** |
| APU | LPF-Eckfrequenzen 33 kHz (DMG) / 24 kHz (CGB), Flankensteilheit/Phase; HPF als Fixpunkt-Näherung der Pan-Docs-Formel | dokumentierte Modellwerte/Näherung, nicht direkt gemessen → **eigener Modellwert** |
| APU | DAC-Spannungen: DMG 0,7–3,7 V (Offset 2,2 V, Span 3,0 V), CGB 1,92–2,74 V (Offset 2,33 V, Span 0,82 V); VIN als konfigurierbarer Mittelpegel | CGB-Die-Pegel nicht dokumentiert; abgeleitete/gemessene Modellwerte → **eigener Modellwert** |
| APU | PCM12/PCM34 liefern Duty×Volumen sofort (keine First-Step-Unterdrückung) | Pan Docs „always output digital zero“ wäre Alternative, bricht Audio-Hash → **eigener Modellwert** |
| APU | Zombie-NRx2-Transformation (Richtungswechsel, Periode-0-Schritt, `value & 0xF8 == 0`-Fall) | active-only-Gate Pan Docs/SameBoy; Formel Mesen-Konvention → **eigener Modellwert** |
| APU | Envelope-Timer bleibt bei NRx2-Write unverändert | Mesen-Modell → **eigener Modellwert** |
| APU | Zweite Sweep-Overflow-Prüfung sofort nach Writeback | Mesen → **eigener Modellwert** |
| APU | NR52-Power-Off: sofortige Stille/DAC-Status 0 ohne hörbaren Klick/Pop | Modellvereinfachung → **eigener Modellwert** |
| APU | DMG-CH3-Retrigger-Korruption deterministisch (`timer <= 2`, Quellbyte `((pos+1)>>1)&15`, ausgerichtete Vierergruppe), kein Sub-Cycle-Fetch-Timing | Pan Docs/SameBoy-Modell → **eigener Modellwert** |
| APU | Ausgabe 44,1 kHz Stereo-`int16` exakt `floor(cycles*44100/4194304)` ohne Box-Mittelung/Interpolation; keine 4096-/8192-Hz-Digitalausgabe; AGB/SGB-Audio nicht gesondert modelliert | eigene Ausgabekette; Hardware analog → **eigener Modellwert** |
| Serial | Kabel-Delay 8 T-Cycles (`Serial::kDefaultLinkDelay`), nur Taktflanken zum Partner verzögert, Datenrückweg nicht separat | keine Quelle für T-Cycle-Propagation; Pan Docs nur ~20 µs Pull-up → **eigener Modellwert/Schätzung** |
| Serial | Ungearmte externe Takte werden bis 8 gepuffert, der 9. verworfen (weicht von Pan Docs/SameBoy ab, die bei SC.7=0 ignorieren) | Runde-13-Modell; bewusste Abweichung → **eigener Modellwert** |
| Serial | Gleichzeitiger Start zweier Intern-Takt-Master: beide lesen 0xFF | keine Hardwarequelle für zwei Master; SameBoy/libretro-Modell → **eigener Modellwert** |
| Serial | Verlorene Inflight-Flanke beim Wiederverbinden (Slave ein Bit zu kurz, Master ein Bit dupliziert); kurzer Master-Gap pro Byte im Doppeltempo-ROM | physikalisches Modell/Testkonvention → **eigener Modellwert** |
| Serial | 524.288-Hz-Extremtakt mit DMG-Partner taktet nicht (über 500-kHz-Grenze); Hardware könnte stattdessen Daten verfälschen | Pan Docs 500-kHz-Grenze; Randfall offen → **eigener Modellwert** |
| Serial | Analoge Kabelsignale (Flankenanstiegszeit, 20-µs-Disconnect-Pull-up) und DMG-07-4-Player-Adapter-Protokoll nicht modelliert | nicht modelliert/offen → **eigener Modellwert/Grenze** |
| Cartridge | HuC1: kein FFxx-Register, IR im Cart-RAM-Fenster A000–BFFF, nur Zustand/LED/Licht, keine echten IR-Impulse; Bitdecodierung/Bankdetails geschätzt | Community-Wissen, kein Pan-Docs-Kapitel → **eigener Modellwert/geschätzt** |
| Cartridge | MMM01: MUX nur gespeichert, 1-MiB-Grenze kappt Bank-High-Bits per Wrap | eigene Näherung → **eigener Modellwert** |
| Cartridge | TAMA5: Erkennung, 4-Bit-Ports, ROM-Banken, 32-Byte-Memory, RTC/Alarm/Free-Pages, MCU-Kommandos; kein volles EEPROM, Alarm-Pin-Timing nicht modelliert, unbekannte Modes/Kommandos gezählt abgelehnt | Community-WIP, alles geschätzt → **eigener Modellwert** |
| Cartridge | MBC30: Header-/Bildgrößen-Heuristik (keine eigene Mapper-ID); Restunsicherheit bei Flashcarts/kleinen MBC30-Boards | SameBoy/Pan-Docs-Regel; Restunsicherheit → **eigener Modellwert** |
| Cartridge | MBC6: Flash-Busy modelliert mit Page 6291 (≈6 ms, 128-Byte-Seite), Sektor 52429 (≈50 ms), Chip 524288 (≈500 ms), Hidden-Programm 6291, Hidden-Erase 6291 M-Cycles; verzögerte Übernahme, Timeout-Bit 4 bei Write während Busy, 0xF0 ignoriert; CFI/andere Sektoren nicht modelliert | Pan Docs/MAME (Befehlsfluss/Status), MX29F008TC-14-Klasse (5-V-NOR-Näherung); kein öffentliches Timing-Datenblatt für den Toshiba-Controller → **benannte Modellwerte** |
| Cartridge | MBC7: Bank-0-Abbildung im High-Fenster, Rumble-Bit 3 in 0x4000, Enable2-Muster außer 0x40/0x48 geschätzt; 93LC56-EEPROM-Busy nach DS21794G-Maxima TWC/TEC/TWL 6/6/15 ms → WRITE 6291, ERASE 6291, ERAL 6291, WRAL 15729 M-Cycles (1 M-Cycle = 0,9537 µs); Sensor liefert nur Host-Werte, keine Physik, Latch-Verzögerung 1–2 ms nicht modelliert | DS21794G (93LC56, 4,5–5,5 V) für die Maximalzeiten; ERAL = TEC, Umrechnung gerundet → belegt/MODELWERT nur für Rundung |
| Cartridge | Game Boy Camera: deterministisches Rauschen 2 mV RMS (`kCameraNoiseRmsVolts`), Schwelle `byte*3.0/255` (`kCameraThresholdScaleVolts`), Dunkelstrom 0,011 V/s (`kCameraDarkCurrentVoltsPerSec`), radiale Vignettierung `1 − 0,20·r²` (0,80 Ecke, ca. −1,94 dB; `kCameraVignetteStrength`), 16-µs-Zeitkonstante statt 15,26 µs, kein Streifen-/gainspezifisches Rauschen; Optik/Exposure/Edge-Filter nur Host-Callback/Mock | Rauschen: Raphael-Boichot-Sensor-Guide §19.12 (2 mV RMS aus M64282FP-Spezifikation); Schwelle: Pan Docs Camera/Guide (3,0-V-Skala, abgeleitet); Dunkelstrom: Fit `kd=0,011 V/s`; Vignette: Modellwert cos⁴-Näherung vs. ~−2,1 dB Eckmessung → **Modellwert/Annahme mit Quellen** |
| SGB | SGB-Sound als vier einfache Rechteck-Einheiten auf APU-Samples **und** als `SoundEvent` nach außen (keine SNES-SPC700/DSP-Emulation); Rahmen wird seit R48 vollständig als 256×224-Bild komponiert (CHR_TRN/PCT_TRN, Transparenzregeln, Schwarz ohne Rahmen), aber keine SNES-Firmware/Attract/Colorization; OBJ_TRN-Prototyp, 24-Einträge-OAM-Latch (kein SNES-OAM), Prioritäten 0–2 nicht als Ebenen; Multiplayer nur Knopfmasken (kein echtes Vier-Spieler-Kabel) | Näherung → **eigener Modellwert** (Rahmenkomposition nach SGB-Doku, Sound bewusst Ereignis) |
| GBC-IR | Nur zwei CGB-Kerne im selben Prozess, 32-Kanten-Queue, konfigurierbare Verzögerung; Enable-Settle 512 Dots, Fade 12583 Dots (~3 ms SameBoy-Wert) ohne analogen Beleg; kein Träger/Störsignal, kein DMG-IR/Netzwerk | SameBoy/Pan Docs „a few hundred cycles“ + Community-Näherung → **eigener Modellwert** |
| Drucker | 30-Hz-Host-Modell (ein 16-Dot-Band pro 4.194.304/30 Basistakte), keine Mechanik-Simulation; Papierstau/Fehler sind Host-Eingänge | eigenes Host-Modell → **eigener Modellwert** |
| Rumble | MBC5/MBC7-Rumble und Haptik nur als Host-Zustand/Callback, keine Motor-/Physiksimulation | Host-Verdrahtung → **eigener Modellwert** |
| GBC-Bild | Farbkorrektur als feste 5-Bit-Matrix (Host-Einstellung, nicht im Save-State); keine Temperatur-/Gamma-/Profilwahl | eigene Matrix → **eigener Modellwert** |
| Rewind | Ring ist Host-/Kernzustand (nicht im Save-State); seit Runde 43 Delta-Snapshots (256-Byte-Seiten, Keyframe alle 64 Einträge, Front-Keyframe) mit harter Obergrenze 192 MiB (201.326.592 B), Eviction der ältesten Einträge; gemessen 12.170.780 B normaler 1800-Frame-Ring, 201.129.900 B/792 Einträge im Worst-Case-Test; Speicher-API zählt Keyframe-/Delta-Nutzbytes + `sizeof(RewindEntry)` je Eintrag + Delta-Basis-Snapshot, ohne deque-Overhead; Host muss Audiosamples pro Frame leeren; Länge bleibt über `reset()`/`load_rom()` erhalten, Ring wird geleert und neu geseedet | eigene Festlegung/Dokumentation (kein Hardwarewert) → **eigener Modellwert** |

**Prüfläufe Runde 42:** `make -C systems/gb -j4 test` 439 Tests / 1.107.119
Checks / 0 Fehler (davon `test_round42.cpp`: 6 Tests / 6.692 Checks);
`conformance.mjs` 13 ROMs / 4289 Fälle / 10 OK / 3 MODEL / 0 FAIL;
`statecheck.mjs tests/roms/gb` 83 ROMs / 83 OK / 0 FAIL; `compat.mjs
tests/roms/gb` 83 ROMs / 83 OK / 0 FAIL / 0 UNSUPPORTED; `bench.mjs
--roms tests/roms/gb` 83 ROMs × 300 Frames (24.900 Frames), 80.889 ms,
307,8 FPS gesamt, P95 6,2 ms, langsamstes `double_speed_round25_test.gb`
153,3 FPS, schnellstes `stop_test.gb` 826,4 FPS; Root-`npm run roms:check`
320 Katalogdateien / 320 Einträge (113 NES, 83 GB, 23 SMS/GG, 101 PSX), 0
fehlend / 0 überzählig; Root-`npm run build` 540 Dateien / 59.215,0 KiB in
`dist/`; Root-`npm test` 1573 Tests / 1573 bestanden / 0 Fehler (346 s).
WASM neu gebaut:
`gb_core.wasm` 249.473 Byte, `gb_core.mjs` 21.171 Byte; `build/roms` enthält
weiterhin 161 Dateien (158 `.gb`: 145 Test-ROMs + 13 Konformitäts-ROMs, dazu
`boot_rom_round37.bin`, `.stamp`, `conformance_manifest.json`), der
83er-Katalog in `tests/roms/gb/` bleibt unverändert. Save-State bleibt
`GB27` **v8 / 14316 Byte** ohne neue Felder; alte v1–v8/GB23/GB22/v5-Stände
laden weiter (alle bestehenden Save-State-Tests grün).

**Offene Punkte Runde 42:** Exakte CGB-HALT-Wake-Taktzahl, das nichtdeterministische CGB-STOP-Verhalten mit Pending+Speed-Switch und die
exakte Taktzahl des illegalen Opcode-Locks sind nicht am Silizium vermessen
und bleiben Modellwerte (die drei MODEL-Fälle bleiben bewusst `MODEL`).
Runde 43 hat diese drei Punkte als endgültige dokumentierte Modellwerte
abgehakt (siehe `systems/gb/HANDOFF.md`); die früheren Rewind-Größen unten
sind durch die Delta-Snapshots aus Runde 43 überholt. Der
Rewind-Ring kostet bei 1800 Frames bis zu ~785,7 MB (Worst Case mit 128 KiB
Cart-RAM) und speichert jeden Frame als vollen Snapshot ohne Kompression;
Hosts müssen Audiosamples pro Frame leeren und nach einem Rewind ggf. den
eigenen Audiopuffer verwerfen. Link-Peers/Callbacks/Host-Verdrahtung sind
nicht Teil eines Snapshots (ein Rewind koppelt gekoppelte Kerne nicht
zurück); das WASM-End-to-End-Skript liegt nur in `build/` (nicht im Repo).
Die übrigen offenen Punkte stehen vollständig in der Modellwert-Liste oben.

## Runde 45 – Modellwerte gegen Quellen geprüft

| Thema | Ergebnis Runde 45 | Quellen | Status |
| --- | --- | --- | --- |
| Ungearmte externe Serial-Takte | Kanten werden ignoriert, solange SC.7=0 oder SC.0=1 (kein Puffer/Nachspielen mehr; `buffered_` und `drain_buffered_edges()` entfernt). | Pan Docs Serial Data Transfer (Slave muss SC.7 setzen); SameBoy `GB_serial_set_data_bit` (return bei SC.7=0 oder SC.0=1) | Kernfix, belegt |
| 8-T-Kabelverzögerung | Bleibt explizit konfigurierbare Schätzung `Serial::kDefaultLinkDelay = 8`. | Keine numerische Quelle in Pan Docs/SameBoy gefunden | Modellwert/Schätzung |
| 524-kHz-CGB-Doppeltempo mit DMG-Partner | Deterministisch: DMG wird nicht mitgetaktet, Transfer bleibt pending. | Pan Docs nennt 500-kHz-DMG-Limit; Game Boy Programming Manual empfiehlt max. 500 kHz (Nicht-CGB) bzw. 256 kHz (CGB–DMG), warnt nur vor Datenkorruption | Modellwert mit Quellen |
| CGB-HALT-Wake 24 T | Bleibt 24 T (1 M Wake-Delay + M1 + 4 M Dispatch). | Mooneye `halt_ime1_timing2-GS` (nur Pass/Fail: DMG/MGB/SGB/SGB2 pass, CGB/AGB/AGS fail); SameBoy `sm83_cpu.c` (CGB 4-T-Halted-Step); Mesen `ProcessNextCycleStart`; TCAGBD 3.4 nennt 20 T + 4 T (Widerspruch) | Modellwert mit Quellen |
| CGB-STOP pending + IME=0 + KEY1.0=1 | Bleibt SameBoy-Pfad: 1 Byte STOP, DIV-Reset, Speed-Flip, KEY1 clear, keine Pause, Padding als nächster Opcode. | Pan Docs STOP-Chart „glitches non-deterministically“; SameBoy `stop()` markiert STOP-Timing selbst als unverified | Modellwert mit Quellen |
| Illegaler Opcode-Lock 4 T/Schritt | Bleibt 4 T/Schritt (Fetch 1 M, danach 1 M internal, kein Buszugriff/IRQ). | Pan Docs (11 Opcodes hard-locken bis Power-off), gbdev-Tabelle (1 Byte/4 T Fetch), SameBoy `ill()` (IE=0, halted), Mesen (IE=0) | 4 T/Schritt Modellwert mit Quellen |
| OAM-DMA-Pause in HALT | DMA steht während HALT/STOP still (`dma_remaining_ != 0 && !cpu_.halted && !cpu_.stopped()`). | Gambatte `oamdma`-ROMs; Mooneye `madness/mgb_oam_dma_halt_sprites`; SameBoy steppt DMA nicht in HALT/STOP | belegt mit Quellen |
| APU-Fixpunkt-HPF | Koeffizienten Q24 16776511 (DMG) / 16759482 (MGB/CGB) entsprechen exakt Pan Docs. | Pan Docs `Audio_details.html`: `out=in-cap; cap=in-out*0.999958` (DMG) / `0.998943` (MGB/CGB) bei 4.194304 MHz | belegt |
| APU-LPF 33/24 kHz | Bleibt Modellwert. | Keine Quelle für Ecken (GBSOUND „above 22050hz?“, Schaltplan ohne Last/Impedanz) | Modellwert |
| APU-DAC-Fade 1024 Basistakte | Bleibt Modellwert. | Pan Docs: nicht deterministisch/modelabhängig; SameBoy 50 µs (20000 Takte), Mesen 25000 Takte | Modellwert mit Quellen |
| Save-State `tick_count_` | GB27 **v10 / 14325 Byte**: `uint64 tick_count_` little-endian am Payload-Ende; v1–v9 laden weiter und setzen `tick_count_=0`; Test `test_round45.cpp`. | eigener Fix gegen 1-M-Cycle-Versatz nach Restore | umgesetzt |

**Prüfläufe Runde 45:** GB-Tests **453 Tests / 1.112.595 Checks / 0 Fehler**;
Konformität **13 ROMs / 4289 Fälle / 13 OK / 0 MODEL / 0 FAIL**;
`statecheck.mjs tests/roms/gb` **83 OK, 0 FAIL**; `compat.mjs tests/roms/gb`
**83 OK, 0 FAIL, 0 UNSUPPORTED**; `npm run roms:check` **331 Dateien = 331
Einträge (113 NES, 83 GB, 23 SMS/GG, 112 PSX)**; WASM neu gebaut
(`gb_core.wasm` 254.110 Byte, `gb_core.mjs` 21.171 Byte); Root-`npm test`
**1626 Tests / 1626 bestanden / 0 Fehler** (469 s; Wanduhr-Schwelle in
`tests/gb/compatRunner.test.js` von 180 s auf 360 s erhöht, weil der
83-ROM-Lauf unter dem parallelen Root-Runner auf 4 Kernen ~248 s braucht,
allein aber ~115 s).

## Runde 46 – Modellwerte absichern, Rewind komprimieren

| Thema | Ergebnis Runde 46 | Quellen / Status |
| --- | --- | --- |
| Timing-Konstanten | `CPU::kHaltWakeExtraMCyclesCgb/Dmg` (24 T / 20 T), `kHaltWakeDispatchMCycles` (5), `kIllegalLockStepMCycles/TCycles` (4 T), `kStopPendingSpeedSwitchOpcodeBytes` (1), `kStopPendingSpeedSwitchPauseMCycles` (0), `Serial::kDefaultLinkDelay` (8 T), `GameBoy::kSpeedSwitchPauseMCycles` (32770); Quellenkommentare im Code, Gesamtliste in `systems/gb/MODEL.md` | Modellwert/Annahme, wo keine Siliziummessung existiert (CGB-HALT-Wake, CGB-STOP-Pending, Lock-Schritt, Kabeldelay, 524 kHz); Details in MODEL.md |
| APU-LPF-Schwellen | Neue Conformance-ROMs `conformance_apu_lpf_dmg.gb` (16,384-Hz-Rechteck, RMS-Band 6400..7400, gemessen 6781) und `conformance_apu_lpf_cgb.gb` (Band 5750..6650, gemessen 6205); Erwartung aus RC-Pol 33 kHz (DMG) / 24 kHz (CGB): ~6889 / ~6202 | Modellwert (keine Quelle für Ecken); Konformitäts-ROMs ehrlich `MODEL` (kind `apu`, Probe `lpf`) |
| APU-DAC-Fade-Schwelle | Neues ROM `conformance_apu_dac_fade.gb`: HPF-Ausgangspuls nach DAC-off (konstantes CH3-Level, NR30=0) muss ca. 1024 / 95,1 = 10,8 Samples nach DAC-off peaken; gemessen Peak 7963 bei Sample 11 (Band 6000..9000, Index 6..18) | Modellwert; Konformitäts-ROM `MODEL` (Probe `fade`) |
| Linkkabel 524 kHz mit DMG-Partner | `test_round46.cpp`: 262144 Hz (CGB fast, normal) taktet DMG mit 8-T-Delay (DMG ein M-Cycle später); 524288 Hz (CGB fast + Doppeltakt) lässt DMG pending, CGB-Master beendet mit 0xFF, DMG-Port danach wieder nutzbar; CGB–CGB mit 524 kHz weiter OK | Modellwert mit Quellen (Pan Docs 500 kHz; GBP-Manual 500/256 kHz) |
| Rewind-Speicher | Delta-Format v2 mit LZ4-artiger Blockkompression für Keyframes und Delta-Payloads (`GameBoy::kRewindDeltaFormat = 2`); Ring bleibt Kern-/Hostzustand, Save-State bleibt GB27 v10 / 14325 Byte (v1–v9 laden weiter). Gemessen: 1800-Frame-Ring mit vollem Paletten-/Bildwechsel + Audio je Frame **33.666.949 B** (1800 Vollkopien wären 543.938.400 B, Ziel <150 MB); normaler R43-Ring **1.700.607 B**; inkompressibler 128-KiB-RAM-PRNG-Worst-Case sättigt an der harten 192-MiB-Grenze mit **1514 von 1801** Einträgen (201.278.959 B) | eigene Festlegung; Format v2 ohne Save-State-Layoutwechsel |
| Tests | Neuer `test_round46.cpp` (4 Tests): Konstanten + Verhalten, 524-kHz-DMG-Partner, 1800-Frame-Rewind-Rundlauf (vor/zurück, Frame-/PCM-Hash und Save-State byteidentisch, Speicher <150 MB) und Missbrauchstest (abgeschnittener Delta-Stand über `rewind_truncate_delta`/`rewind_entry_delta_size`, abgeschnittener Save-State); R42/R43-Erwartungen an das komprimierte Format angepasst (R43-Worst-Case nutzt jetzt inkompressiblen PRNG-RAM) | GB-Suite **457 Tests / 1.114.556 Checks / 0 Fehler** |

Hinweis zur LPF-Zuordnung: Der Kern nutzt DMG 33 kHz und CGB 24 kHz
(`APU::kLpfCutoffDmgHz` / `kLpfCutoffCgbHz`). Die Rundenanfrage nannte
„33 kHz im CGB-Modus beziehungsweise 24 kHz im DMG-Modus“ vertauscht; die
Schwellenprüfungen pinnen die tatsächlichen Kernwerte.

**Prüfläufe Runde 46:** GB-Suite **457 Tests / 1.114.556 Checks / 0 Fehler**;
Konformität **16 ROMs / 4292 Fälle / 13 OK / 3 MODEL / 0 FAIL**;
`statecheck.mjs tests/roms/gb` **83 OK, 0 FAIL**; `npm run roms:check`
**341 Dateien = 341 Einträge (116 NES, 83 GB, 30 SMS/GG, 112 PSX), 0 fehlend,
0 überzählig**; WASM neu gebaut (`gb_core.wasm` 255.726 Byte, `gb_core.mjs`
21.171 Byte); Root-`npm test` **1648 Tests / 1648 bestanden / 0 Fehler**
(426 s). Save-State bleibt GB27 **v10 / 14325 Byte**.

## Runde 47 – PPU-Zeiten, OAM-Bug-Schalter, Doppeltempo, Ton-Golden

| Thema | Ergebnis Runde 47 | Quellen / Status |
| --- | --- | --- |
| PPU-Zeilenphasen | Benannte Konstanten `PPU::kMode2Dots`/`kMode2End` = 80, `kMode3PixelDots` = 160, `kMode3StartupDots` = 12, `kMode3BaseDots` = 172, `kScxFinePenaltyDots` = 1 je `SCX & 7`, `kMode3End` = 252, `kHBlankBaseDots` = 204, `kCyclesPerLine` = 456; Mode 3 = 172 + `SCX & 7`, HBlank = 456 − 80 − Mode 3 | Pan Docs „Rendering“, gbdev „Scanline“, Mooneye; in `MODEL.md` als Modellwert/Annahme eingetragen |
| OAM-Scan-Bug | `PPU::set_oam_bug_enabled(bool)` / `oam_bug_enabled()`, Standard an; blockiertes Lesen in Mode 2 liefert $FF und korrumpiert bei „an“ die gescannte Zeile, bei „aus“ bleibt OAM unverändert; Host-/Modellschalter, nicht im Save-State (GB27 v10 / 14325 Byte unverändert) | Pan Docs „OAM Corruption Bug“; Test pinnt an/aus/wieder an |
| CGB-Doppeltempo | Test pinnt halbierte Dots je CPU-Tick (normal 4, doppelt 2 pro M-Cycle), 2 schnelle Ticks = 1 normaler Tick, Mode 3 = 177 Dots bei SCX 5 in beiden Modi, Frame = 17556 normale bzw. 35112 schnelle M-Cycles (70224 Dots), kompletter Framebuffer byteidentisch | eigene Prüfung, `test_round47.cpp` |
| Golden-WAVs | Neue ROMs `apu_round47_dmg_test.gb` und `apu_round47_cgb_test.gb` (alle vier Kanäle gemischt inkl. CH4-Rauschen, nur in `build/roms`); Test rendert 0,25 s neu, mittelt auf Mono 22,05 kHz 8 Bit (5512 PCM-Bytes, Datei 5556 B) und vergleicht Bytes und FNV-1a-64-Hash: DMG `round47_dmg.wav` `0xe146a338855e5de0`, CGB `round47_cgb.wav` `0x41e3e0d3d308a22c`; Dateien in `systems/gb/tests/golden/` | Golden aus dem Kern erzeugt (`GB_TEST_WRITE_GOLDEN=1`), Test `round47_golden_wav_hashes` |
| Tests | Neuer `test_round47.cpp` (4 Tests, 222 Checks); alte 457 Tests grün | GB-Suite **461 Tests / 1.114.778 Checks / 0 Fehler** |

**Prüfläufe Runde 47:** GB-Suite **461 Tests / 1.114.778 Checks / 0 Fehler**;
Konformität **16 ROMs / 4292 Fälle / 13 OK / 3 MODEL / 0 FAIL**;
`statecheck.mjs tests/roms/gb` **83 OK, 0 FAIL**; `npm run roms:check`
**342 Dateien = 342 Einträge (116 NES, 83 GB, 31 SMS/GG, 112 PSX), 0 fehlend,
0 überzählig**; WASM neu gebaut (`gb_core.wasm` 255.804 Byte, `gb_core.mjs`
21.171 Byte; Vergleich vorher 255.726 B); Root-`npm test` **1661 Tests /
1661 bestanden / 0 Fehler** (698 s).

## Runde 48 – SGB vollständig, Kamera- und MBC-Zeiten

| Thema | Ergebnis Runde 48 | Quellen / Status |
| --- | --- | --- |
| SGB-Vollbild 256×224 | `Sgb::compose_full_frame` und `GameBoy::sgb_full_framebuffer()`: Game-Boy-Bild 160×144 bei (48,40), Rahmen aus CHR_TRN-Tiles (2 Bänke à 128 Tiles), PCT_TRN-Map (32×28 Einträge, Flips/H-Parity/Palette) und Rahmenpaletten; Einträge mit Bits 8–9 ≠ 0 sind transparent, Rahmenfarbe 0 ist im GB-Fenster transparent, außerhalb des GB-Fensters gilt Rahmenpalette-0-Farbe 0, ohne gültigen Rahmen ist außen opak schwarz; C-API `gb_sgb_full_framebuffer`, `gb_sgb_full_frame_width/height` (256/224) | SGB-Hardwarebeschreibung (CHR_TRN/PCT_TRN/Paletten), Test `round48_sgb_full_frame_rom_and_golden`, ROM `sgb_round48_test.gb` (Marker `SGB48OK`) |
| Golden 256×224 | `systems/gb/tests/golden/sgb_round48_frame.hash` = FNV-1a-64 `a3b501bba1cc5dc7` über 256×224×4 Byte ARGB; Test vergleicht kompletten Frame und C-API-Spiegel | Golden aus dem Kern erzeugt (`GB_TEST_WRITE_GOLDEN=1`), Test `round48_sgb_full_frame_rom_and_golden` |
| SGB-Befehle | ATTR_BLK/LIN/DIV/CHR über alle Attribut-Bytes (Inside/Middle/Outside, H/V, 4-Bit-Tiles, Flips, 360 Einträge), PAL01/PAL23/PAL03/PAL12, PAL_SET inkl. Flags-Byte `data[8]` (Bit 7 ATF, Bit 6 Masken-Abbruch), MASK_EN Freeze/Blank/Cancel; SOUND als `Sgb::SoundEvent` (`sound_a/b/attr/music`, `sequence`) per Callback und C-API `gb_set_sgb_sound_callback`, `gb_sgb_sound_event_count`, `gb_sgb_last_sound_event`, `gb_sgb_last_sound_event_sequence`; kein SNES-Soundchip | Test `round48_sgb_palettes_and_all_attribute_combinations`, `round48_sgb_malformed_packets_and_sound_events` |
| Fehlerhafte Pakete | `Sgb::Error` = `None(0)`, `UnknownCommand(1)`, `WrongLength(2)`, `InvalidPayload(3)`, `DuplicateMultiRequest(4)`, `HeaderChecksum(5)`, `HeaderField(6)`; Validierung vor Ausführung, `rejected_commands()`, `last_error()` (bei akzeptiertem Paket wieder `None`), C-API `gb_sgb_rejected_commands`, `gb_sgb_last_error`; falsche Längen, unbekannte Befehle, ungültige Zählwerte/Payloads, falsche Header-Prüfsumme/-Felder und doppelte MLT_REQ (gleiche Spielerzahl > 1) werden abgelehnt, ohne den Zustand zu ändern | Test `round48_sgb_malformed_packets_and_sound_events` (51 negative Checks) |
| SGB-Save-State | GB27 **v11 / 27134 Byte** = 14325 Byte v10 + 12809 Byte SGB-Tail (`Sgb::serialize_round48`): Paletten (inkl. System-/Attribut-Farben), Attribut-Map, Maske, Rahmen-Cache (CHR/PCT/Paletten), OBJ-/Farb-/Sound-Transferpuffer, Multi-Request-/Spielerzustand; v1–v10 laden weiter und setzen den SGB-Zustand auf Defaults; Teil-Multi-Request wird erhalten | Test `round48_sgb_save_state_v11_and_v10_load`, bestehende Save-State-Tests auf v11 nachgezogen |
| Kamera-Modell | `Cartridge::kCameraNoiseRmsVolts = 0.002` (2 mV RMS), `kCameraThresholdScaleVolts = 3.0` (3,0 V über 8-Bit-Matrixbyte), `kCameraDarkCurrentVoltsPerSec = 0.011` (0,011 V/s), `kCameraVignetteStrength = 0.20` (Faktor `1 − 0,20·r²` mit `r²=(dx²+dy²)/2`, Ecke 0,80 ≈ −1,94 dB, nur auf Lichtsignal); Test `round48_camera_model_and_mbc_timings`; bestehender Dither-Test prüft das Zentrum (Vignette dunkelt den Rand bewusst ab) | Quellen: Raphael-Boichot-Sensor-Guide §19.12, Pan Docs Camera, Fit `kd`; Vignette benannter Modellwert (cos⁴-Näherung, ~−2,1 dB Eckmessung) |
| MBC6-Flashzeiten | Benannte Konstanten: Page Program 6291 M-Cycles (≈6 ms), Sector Erase 52429 (≈50 ms), Chip Erase 524288 (≈500 ms), Hidden Program 6291, Hidden Erase 6291; Test pinnt Werte und Busy-/Timeout-Verhalten | Pan Docs/MAME (MBC6/Flash-Befehlssatz), MX29F008TC-14-Klasse; kein öffentliches Timing-Datenblatt → **Modellwerte** |
| MBC7-EEPROM-Zeiten | Gegen DS21794G geprüft: 93LC56-Maxima TWC 6 ms (AA/LC), TEC 6 ms, TWL 15 ms (4,5–5,5 V); bei 1 M-Cycle = 4 T = 0,9537 µs → WRITE/ERASE/ERAL **6291**, WRAL **15729** M-Cycles (vorher 4194/4194/8389/16777 = 4/4/8/16 ms typ.); Test pinnt Werte, Zeitumrechnung und Busy-/Save-State-Verhalten | DS21794G (Microchip 93LC56) + `test_round27.cpp`; Rundung auf ganze M-Cycles ist Modellwert |
| Tests | Neuer `test_round48.cpp` (5 Tests, 929.199 Checks): Vollbild-ROM+Golden, Paletten/alle Attribut-Kombinationen, Fehler/MLT/SOUND, Save-State v11/v10/Teil-Multi-Request, Kamera/MBC-Zeiten; negative Tests für alle Fehlergründe | GB-Suite **466 Tests / 2.043.977 Checks / 0 Fehler** (vorher 461 / 1.114.778); bestehende Tests auf v11/27134 und neue Tail-Offsets sowie MBC7-Zeiten nachgezogen |

**Prüfläufe Runde 48:** GB-Suite **466 Tests / 2.043.977 Checks / 0 Fehler**;
Konformität **16 ROMs / 4292 Fälle / 13 OK / 3 MODEL / 0 FAIL**;
`statecheck.mjs tests/roms/gb` **83 OK, 0 FAIL**; `compat.mjs tests/roms/gb`
**83 OK, 0 FAIL, 0 UNSUPPORTED**; `bench.mjs --roms tests/roms/gb`
**83 ROMs × 300 Frames (24.900 Frames), 75.055,3 ms, 331,8 FPS gesamt,
P95 4,9 ms**, langsamstes `mbc6_test.gb` 194,4 FPS, schnellstes
`stop_test.gb` 625,8 FPS; `npm run roms:check` **342 Dateien = 342 Einträge
(116 NES, 83 GB, 31 SMS/GG, 112 PSX), 0 fehlend, 0 überzählig**; WASM neu
gebaut (`gb_core.wasm` **260.975 Byte**, `gb_core.mjs` **21.853 Byte**;
Vergleich vorher 255.804 / 21.171 B); GB-Build `make -C systems/gb -j4`
grün. Root-`npm test`: **1677 Tests / 1677 bestanden / 0 Fehler** (304 s).

## Runde 49 – Modellwerte gepinnt, CGB-Timing/DMA, SGB-Bilder, Rewind

| Thema | Ergebnis Runde 49 | Quellen / Status |
| --- | --- | --- |
| Offene Modellwerte | Kurze Quellentabelle in `MODEL.md` für Kamera-Dunkelstrom (0,011 V/s, Fit §19.12), MBC6-Flash-Busy (6291/52429/524288/6291/6291, kein öffentliches Timing-Datenblatt), SGB-SOUND (Felder nach Pan Docs Command $08, kein SNES-Chip); Test `round49_open_model_values_pinned` pinnt Werte, Dunkelstrom-Verhalten und SOUND-Event-Felder | Annahmen/Fits bleiben als solche markiert; Quellen in `MODEL.md` |
| CGB-Takt und DMA | Speed-Switch-Wartezeit exakt gepinnt (32770 M-Cycles im neuen Takt = 65540/131080 Base-Dots, KEY1/DIV-Reset), GDMA/HBlank-HDMA pro 16-Byte-Block in normal (8 Ticks, 2 B/Tick) und doppelt (16 Ticks, 1 B/Tick) = 32 Base-Dots, OAM-DMA-Buskonflikt mit CPU-Befehl während DMA (Konflikt 0xFF, HRAM lesbar, DMG/CGB-Busregeln); Tests `round49_key1_speed_switch_wait_cycles`, `round49_hdma_block_timing_both_speeds`, `round49_oam_dma_cpu_read_conflicts` | Pan Docs/SameBoy/Mooneye + bestehende `test_round15`/`round25`/`round19`; neues ROM `cgb_round49_timing_test.gb` (Marker `CGB49OK`) mit auf Hardware beobachtbarem Timing, Test `round49_cgb_timing_rom_known_hardware_timing` |
| SGB-Rendering | Je Befehl ein kurzes 160×144-Testbild: ATTR_BLK/LIN/DIV, PAL01/PAL23 und MASK_EN 0/1/2/3 (Farbe/Freeze/Schwarz/Farbe 0) gerendert und pixelgeprüft; Test `round49_sgb_rendered_picture_per_command` | Pan Docs SGB Command Summary; Kern kannte die Befehle bereits, Tests ergänzt |
| Rewind | 200-Frame-Messung: voller Snapshot 314.997 B, 200 Vollkopien 62.999.400 B, komprimierter Ring 4.205.897 B = 21.029,5 B/Frame (−93,3 %); nach jedem der 200 Rückschritte Save-State byte-gleich (auch 200 vorwärts); Test `round49_rewind_200_steps_byte_identical_and_compressed` | Delta + RLE/LZ-Format v2 (Runde 46) beibehalten, keine Formatänderung |
| Tests | Neuer `test_round49.cpp` (7 Tests, 66.943 Checks, 0 Fehler); GB-Suite **473 Tests / 2.110.920 Checks / 0 Fehler** | Golden-Hashes unverändert (R44/R47/R48 weiter grün) |

**Prüfläufe Runde 49:** GB-Suite **473 Tests / 2.110.920 Checks / 0 Fehler**;
Konformität **16 ROMs / 4292 Fälle / 13 OK / 3 MODEL / 0 FAIL**;
`statecheck.mjs tests/roms/gb` **83 ROMs: 83 OK, 0 FAIL**; Root-`npm test`
**1707 Tests / 1707 bestanden / 0 Fehler** (331 s); GB-Debugger im Frontend
mit `sgb_test.gb` geöffnet: GB-System-Tab zeigt SGB aktiv (9 Befehle, letzter
`$17`, Sound `$44332211`), PAL, ATTR, MASK_EN, OAM-DMA, HDMA/GDMA mit echten
Werten; keine goldenen Hashes geändert.

## Runde 50 – MBC6-Flash, Kamera-Dunkelrauschen, MBC3-RTC, Save-State v12

| Thema | Ergebnis Runde 50 | Quellen / Status |
| --- | --- | --- |
| MBC6-Flash | Busy-Zeiten Page 6291 / Sector 52429 / Chip 524288 / Hidden 6291 M-Cycles bleiben benannte Modellwerte; während busy: Bit7=0, DQ6 toggelt je Status-Read, bei Erase zusätzlich DQ2, Timeout Bit4; Schreibbefehle inkl. `0xF0` während busy abgelehnt (Pending-Op und Zähler unverändert), nach Ablauf deferred Apply; Tests prüfen Page-Program, Sector-Erase und Chip-Erase Schritt für Schritt | Pan Docs/Dan Docs/iceboy nur Befehlsfluss/Statusbits/„~6 ms“ und DQ6 undefined; kein öffentliches MX29F008TC-Timing-Datenblatt; DQ2/DQ6-Toggle aus MX29F/29LV-Familie abgeleitet → `MODEL.md` mit Unsicherheit |
| Kamera-Dunkelstrom/Rauschen | Dunkelstrom 0,011 V/s bleibt Fit; neu `kCameraDarkNoiseRmsVoltsPerRootSec` = **0,006 V/√s**, Sigma = `sqrt(0,002² + 0,006²·t)`; deterministischer Seed enthält `cam_frame_` (Frame 0 = alter Seed, Golden stabil); Test: Mittelwert/Streuung kurz vs. lang plausibel, zwei frische Cartridges mit gleichem Seed bitgleich, Folge-Frames verschieden, `set_camera_frame_index()` reproduziert | Raphael-Boichot Sensor-Guide §19.12 (Read-Noise/Dunkelstrom-Fit); √t-Dunkelrauschen ist Shot-Noise-artiger Modellwert |
| MBC3-RTC | Halt-Bit, Überträge S→M→H→Tag, Tag 511→0 + Carry, Schreiben/Zurücklesen aller 5 Register, Maskierung, Latch-Shadow erst bei 0x6000-Bit-0-Flanke, Save-State laufend (Host-Lücke zählt nicht, danach weiter) und haltend (bleibt stehen) getestet | Pan Docs/MAME/ares/BizHawk-Konventionen; Implementierung war bereits vollständig, Tests und Save-State-Fälle ergänzt |
| Save-State-Vollständigkeit | GB27 **v12 / 27139 Byte** = v11 + 1 Byte `mbc6_toggle_` + 4 Byte `cam_frame_` (LE); v1–v11 laden weiter und setzen Defaults 0; MBC6-Busy/Status, Kamera-Sensor/Frame und RTC über Save/Load geprüft; `tests/gb/statecheck.test.js` deckt `mbc6_test.gb`, `camera_scene_round24_test.gb` und `mbc3_rtc_test.gb` über 60 Frames ab | Eigenes Format; neue Felder im Tail, Test `test_round50.cpp` + Statecheck-Testfall |
| Frontend/Debugger | Neue C-API/WASM-Getter `gb_mbc6_flash_mode/pending_op/toggle_phase`, `gb_camera_frame_index`, `gb_rtc_present/live_seconds/register/halted/carry`; System-Tab zeigt `MBC6 flash op` (busy/Rest/Timeout/Modus/Pending/Toggle), `MBC3 RTC` (live/Tag/Halt/Carry + Latch-Register) und `Camera frame` | `gb-adapter.js` + `gb-graphics.js`; Debugger-Tests erweitert |
| Tests | Neuer `test_round50.cpp` (4 Tests, 28.919 Checks); GB-Suite **477 Tests / 2.139.839 Checks / 0 Fehler**; Golden-Hashes unverändert | Konformität **16 ROMs / 4292 Fälle / 13 OK / 3 MODEL / 0 FAIL**; Statecheck **83 OK**; Debugger-Tests **14/14** |

## Rechtliches

Dieses Verzeichnis enthält ausschließlich selbst geschriebenen Quellcode,
eigene Test-ROMs (zur Build-Zeit aus `make_test_roms.py` erzeugt) und keine
Nintendo-ROMs, keine BIOS-/Boot-ROM-Dumps und keine urheberrechtlich
geschützten Daten. ROMs und Boot-ROMs für Runner/Adapter müssen vom Nutzer
selbst bereitgestellt werden.
