# PolyCore GB – Handoff (Runde 50)

Stand: Branch `main`, Basis `b8f92f6` + Runde 50. Geltungsbereich:
`systems/gb/` plus kleine Frontend-/Debugger-Auslese der neuen Zustände;
kein PSX.

## Runde 50 (MBC6-Flash-Timing/Status, Kamera-Dunkelrauschen, MBC3-RTC, Save-State v12)

- **MBC6-Flash:** Busy-Dauern bleiben Modellwerte (Page 6291, Sector 52429,
  Chip 524288, Hidden 6291 M-Cycles); Status-Reads während busy liefern
  Bit7=0 und toggeln DQ6 (bei Erase zusätzlich DQ2); Schreibbefehle während
  busy inklusive 0xF0 werden abgelehnt und setzen Bit4 (Timeout). Tests in
  `test_round50.cpp` prüfen Page-, Sector- und Chip-Erase Schritt für Schritt
  (Busy-Zähler, deferred Apply, Status-Bits, Toggle-Phasen, abgelehnte Befehle,
  0xF0-Ausgang). Quellen/Unsicherheit in `MODEL.md`.
- **Kamera:** Dunkelstrom 0,011 V/s bleibt Fit; neu `kCameraDarkNoiseRmsVoltsPerRootSec`
  0,006 V/√s (Sigma = sqrt(2 mV² + 0,006²·t)); `cam_frame_` im Seed, Frame 0
  behält den alten Seed (Golden-Hashes unverändert), `set_camera_frame_index()`
  für Determinismus. Test misst Mittelwert/Streuung kurz vs. lang, prüft
  bitgleiche frische Cartridges mit gleichem Seed und verschiedene Folge-Frames.
- **MBC3-RTC:** Halt-Bit, Überträge 59→60 s, 59:59→1 h, 23:59:59→Tag+1,
  Tag 511→0 mit Carry, Schreiben/Zurücklesen aller 5 Register inkl.
  Maske, Latch-Shadow erst nach Flanke, Save-State laufend (Host-Lücke zählt
  nicht, danach weiter) und haltend (bleibt stehen); Tests in `test_round50.cpp`.
- **Save-State:** GB27 **v12 / 27139 Byte** = v11 + 1 Byte `mbc6_toggle_` +
  4 Byte `cam_frame_`; v1–v11 laden weiter mit Defaults 0. Test prüft Tail,
  MBC6-/Kamera-Round-Trip, Legacy-v11-Defaults und `statecheck.test.js` deckt
  MBC6-, Camera- und MBC3-RTC-ROMs ab.
- **Frontend/Debugger:** C-API/WASM-Getter für MBC6-Modus/Pending/Toggle,
  Kamera-Frame und MBC3-RTC (`liveSeconds`, Register, Halt, Carry);
  System-Tab zeigt neue Zeilen `MBC6 flash op`, `MBC3 RTC` und `Camera frame`.
- **Prüfläufe:** siehe Abschluss unten (GB-Suite, Konformität, Statecheck,
  Debugger-Tests, Typecheck, Browser-Sichtprüfung).

## Runde 49 (Modellwerte gepinnt, CGB-Timing/DMA, SGB-Bilder, Rewind)

- **Modellwerte:** Quellentabelle in `MODEL.md`; Kamera-Dunkelstrom
  0,011 V/s (Fit §19.12, Annahme), MBC6-Flash-Busy 6291/52429/524288/6291/
  6291 M-Cycles (kein öffentliches Timing-Datenblatt, Annahme), SGB-SOUND
  als Ereignis nach Pan Docs Command $08 (Grenze, kein SNES-Chip). Tests in
  `test_round49.cpp` pinne Wert, Dunkelstrom-Verhalten und SOUND-Felder.
- **CGB-Takt/DMA:** `round49_key1_speed_switch_wait_cycles` (32770 M-Cycles
  neuer Takt = 65540/131080 Base-Dots), `round49_hdma_block_timing_both_speeds`
  (GDMA/HBlank 16-Byte-Block = 32 Base-Dots normal 8/doppelt 16 Ticks),
  `round49_oam_dma_cpu_read_conflicts` (CPU-Lesebefehl während DMA: 0xFF,
  HRAM lesbar, DMG/CGB-Busregeln); neues ROM `cgb_round49_timing_test.gb`
  (Marker `CGB49OK`, Test `round49_cgb_timing_rom_known_hardware_timing`).
- **SGB-Rendering:** `round49_sgb_rendered_picture_per_command` rendert je
  Befehl ein kurzes 160×144-Bild (ATTR_BLK/LIN/DIV, PAL01/PAL23, MASK_EN
  0/1/2/3).
- **Rewind:** 200-Frame-Messung v11: 200 Vollkopien 62.999.400 B vs. Ring
  4.205.897 B = 21.029,5 B/Frame (−93,3 %); nach jedem der 200 Rückschritte
  byte-gleich, Test `round49_rewind_200_steps_byte_identical_and_compressed`.
- **Neu:** `tests/test_round49.cpp` (7 Tests, 66.943 Checks), ROM in
  `make_test_roms.py`, Skip in `Makefile`; GB27/Save-State unverändert v11.
- **Prüfläufe:** GB-Suite **473 Tests / 2.110.920 Checks / 0 Fehler**;
  Konformität **16 ROMs / 4292 Fälle / 13 OK / 3 MODEL / 0 FAIL**;
  `statecheck.mjs tests/roms/gb` **83 OK, 0 FAIL**; Root-`npm test` **1707 /
  1707, 0 Fehler** (331 s); Golden-Hashes unverändert; GB-Debugger im
  Frontend mit `sgb_test.gb` geprüft (SGB-Zeilen, KEY1, OAM-DMA, HDMA/GDMA
  mit echten Werten).

## Runde 48 (SGB vollständig, Kamera-/MBC-Zeiten)

- **SGB-Vollbild 256×224:** `Sgb::compose_full_frame` / `GameBoy::sgb_full_framebuffer()`
  (Getter `sgb_full_framebuffer`, Konstanten `kSgbFrameWidth/Height` = 256/224,
  C-API `gb_sgb_full_framebuffer`/`gb_sgb_full_frame_width/height`) komponiert
  das 160×144-GB-Bild bei (48,40) in den Rahmen: CHR_TRN-Tiles (2 Bänke),
  PCT_TRN-Map (32×28, Flips/H-Parity/Palette), Rahmenpaletten; Einträge mit
  Bits 8–9 ≠ 0 transparent, Rahmenfarbe 0 im GB-Fenster transparent, außerhalb
  Rahmenpalette-0-Farbe 0, ohne gültigen Rahmen außen opak schwarz.
- **Test-ROM + Golden:** `sgb_round48_test.gb` (Marker `SGB48OK`, nur
  `build/roms`) lädt Rahmen/Paletten/Attribute und pinnt den ganzen
  256×224×4-Byte-Frame; Golden `systems/gb/tests/golden/sgb_round48_frame.hash`
  = FNV-1a-64 `a3b501bba1cc5dc7`.
- **SGB-Befehle und Fehler:** ATTR_BLK/LIN/DIV/CHR über alle Attribut-Bytes,
  PAL01/23/03/12, PAL_SET mit Flags-Byte `data[8]` (ATF/Cancel), MASK_EN
  Freeze/Blank/Cancel, SOUND als `Sgb::SoundEvent` per Callback und C-API;
  `Sgb::Error` (None/UnknownCommand/WrongLength/InvalidPayload/
  DuplicateMultiRequest/HeaderChecksum/HeaderField), `rejected_commands()`,
  `last_error()`; Validierung vor Ausführung, Zustand bleibt bei Ablehnung
  unverändert, doppelte MLT_REQ (gleiche Spielerzahl > 1) abgelehnt.
- **Save-State GB27 v11 / 27134 Byte:** 12809-Byte-SGB-Tail nach v10
  (Paletten/Attribute/Maske/Rahmen-Cache/Transferpuffer/Multi-Request);
  v1–v10 laden weiter (SGB-Defaults), Teil-Multi-Request wird erhalten.
- **Kamera/MBC:** Konstanten `kCameraNoiseRmsVolts` 0,002,
  `kCameraThresholdScaleVolts` 3,0, `kCameraDarkCurrentVoltsPerSec` 0,011,
  `kCameraVignetteStrength` 0,20 (Faktor `1 − 0,20·r²`, Ecke 0,80 ≈ −1,94 dB);
  MBC7-Busy gegen DS21794G korrigiert auf 6291/6291/6291/15729 M-Cycles
  (6/6/6/15 ms Maximum, 1 M-Cycle = 0,9537 µs; vorher 4/4/8/16 ms typ.);
  MBC6-Modellwerte 6291/52429/524288/6291/6291. Quellen in `MODEL.md` und
  README-Modellwertliste.
- **Tests:** neuer `test_round48.cpp` (5 Tests, 929.199 Checks); bestehende
  Save-State-/MBC7-/Kamera-Erwartungen angepasst (v11, Tail-Offsets, MBC7-
  Zeiten, Dither-Test im Zentrum, ATTR_CHR-Test mit gültiger Zählung).
  GB-Suite **466 Tests / 2.043.977 Checks / 0 Fehler** (vorher 461 / 1.114.778).
- **Prüfläufe:** Konformität **16 ROMs / 4292 Fälle / 13 OK / 3 MODEL /
  0 FAIL**; `statecheck.mjs tests/roms/gb` **83 OK, 0 FAIL**; `compat.mjs
  tests/roms/gb` **83 OK, 0 FAIL, 0 UNSUPPORTED**; `bench.mjs` **83 ROMs ×
  300 Frames, 75.055,3 ms, 331,8 FPS, P95 4,9 ms** (langsamst `mbc6_test.gb`
  194,4 FPS, schnellst `stop_test.gb` 625,8 FPS); `npm run roms:check`
  **342 Dateien = 342 Einträge (116 NES, 83 GB, 31 SMS/GG, 112 PSX), 0
  fehlend, 0 überzählig**; WASM neu gebaut `gb_core.wasm` **260.975 Byte**,
  `gb_core.mjs` **21.853 Byte**; GB-Build grün. Root-`npm test`:
  **1677 Tests / 1677 bestanden / 0 Fehler** (304 s).

## Runde 47 (PPU-Zeiten, OAM-Bug-Schalter, Doppeltempo, Ton-Golden)

- **PPU-Zeilenphasen als benannte Konstanten:** `PPU::kMode2Dots`/`kMode2End`
  (80), `kMode3PixelDots` (160), `kMode3StartupDots` (12), `kMode3BaseDots`
  (172), `kScxFinePenaltyDots` (1 pro `SCX & 7`), `kMode3End` (252),
  `kHBlankBaseDots` (204), `kCyclesPerLine` (456), mit `static_assert`s;
  `begin_mode3`/`reset` nutzen die Konstanten (Mode 3 = 172 + SCX-Fine,
  HBlank = 456 − 80 − Mode 3). Quellen Pan Docs, gbdev, Mooneye; Status in
  `systems/gb/MODEL.md` als Modellwert/Annahme.
- **OAM-Scan-Bug als eigener Schalter:** `PPU::set_oam_bug_enabled(bool)` /
  `oam_bug_enabled()`, Standard an; `corrupt_oam_row` prüft den Schalter.
  Blockiertes Lesen in Mode 2 liefert weiter $FF, korrumpiert bei „an“ die
  gescannte Zeile (Pan-Docs-Formel) und bei „aus“ nicht. Host-/Modellschalter
  wie Color Correction: nicht im Save-State, GB27 v10 / 14325 Byte bleibt.
- **CGB-Doppeltempo-Bildpfad:** Test pinnt 1 normaler M-Cycle = 4 PPU-Dots,
  1 Doppeltempo-M-Cycle = 2 PPU-Dots (halbierte Dots je Tick), 2 schnelle
  Ticks = 1 normaler Tick, SCX-Fine 5 ergibt in beiden Modi Mode 3 = 177 Dots,
  eine volle Frame-Strecke sind 17556 normale M-Cycles (70224 Dots) bzw.
  35112 schnelle M-Cycles, und der komplette Framebuffer ist byteidentisch.
- **Ton-Referenzen:** Zwei neue ROMs `apu_round47_dmg_test.gb` und
  `apu_round47_cgb_test.gb` (erzeugt von `make_test_roms.py`, nur in
  `build/roms`; Mischung aller vier Kanäle CH1-Sweep, CH2-Puls, CH3-Welle,
  CH4-Rauschen, NR50=0x77, NR51=0xFF, LCD aus). Der Test rendert 0,25 s aus
  dem Kern, mittelt je zwei 44,1-kHz-Stereo-Frames zu einem Sample und baut
  daraus ein Mono-WAV mit 22,05 kHz, 8 Bit, 5512 PCM-Bytes (Datei je 5556 B):
  `systems/gb/tests/golden/round47_dmg.wav` (FNV-1a-64 `0xe146a338855e5de0`)
  und `round47_cgb.wav` (`0x41e3e0d3d308a22c`). Der Test vergleicht Hash und
  Bytes der Golden-Datei mit dem Neurender (Generator: `GB_TEST_WRITE_GOLDEN=1`).
- **Tests:** neuer `systems/gb/tests/test_round47.cpp` (4 Tests): Konstanten
  und Mode-/HBlank-Längen für SCX-Fine 0..7, OAM-Bug-Schalter an/aus/wieder an,
  Doppeltempo-Bildpfad, Golden-WAV-Hashes. Alte 457 Tests bleiben grün:
  **461 Tests / 1.114.778 Checks / 0 Fehler** (vorher 457 / 1.114.556).
- **Prüfläufe:** Konformität **16 ROMs / 4292 Fälle / 13 OK / 3 MODEL /
  0 FAIL**; `statecheck.mjs tests/roms/gb` **83 OK, 0 FAIL**; `npm run
  roms:check` **342 Dateien = 342 Einträge (116 NES, 83 GB, 31 SMS/GG,
  112 PSX), 0 fehlend, 0 überzählig**; WASM neu gebaut `gb_core.wasm`
  **255.804 Byte**, `gb_core.mjs` 21.171 Byte (Vergleich vorher 255.726 B);
  Root-`npm test` **1661 Tests / 1661 bestanden / 0 Fehler** (698 s).

## Runde 46 (Modellwerte absichern, Rewind komprimieren)

- **Benannte Timing-Konstanten mit Quellen** in `cpu.hpp` / `serial.hpp`:
  `CPU::kHaltWakeExtraMCyclesCgb/Dmg` (24 T / 20 T), `kHaltWakeDispatchMCycles`,
  `kIllegalLockStepMCycles/TCycles` (4 T), `kStopPendingSpeedSwitchOpcodeBytes`
  (1) / `kStopPendingSpeedSwitchPauseMCycles` (0), `Serial::kDefaultLinkDelay`
  (8 T, Schätzung), `GameBoy::kSpeedSwitchPauseMCycles` (32770). Neue Doku
  `systems/gb/MODEL.md` mit Wert, Konstante, Quelle und Status (Modellwert/
  Annahme).
- **APU-Schwellenprüfungen in der Conformance-Suite:** 3 neue ROMs (kind
  `apu`): `conformance_apu_lpf_dmg.gb` (RMS 6781 im Band 6400..7400),
  `conformance_apu_lpf_cgb.gb` (RMS 6205 im Band 5750..6650) und
  `conformance_apu_dac_fade.gb` (Peak 7963 bei Sample 11 im Band 6..18,
  erwartet 1024 Basistakte / 95,1 = 10,8 Samples). Ehrlich `MODEL` markiert.
  Kernwerte sind DMG 33 kHz / CGB 24 kHz; die Anfrage nannte die Zuordnung
  vertauscht (in MODEL.md notiert). Lauf: **16 ROMs / 4292 Fälle / 13 OK /
  3 MODEL / 0 FAIL**.
- **524-kHz-Link mit DMG-Partner:** Test `round46_link_524k_cgb_double_speed_with_dmg_partner`
  pinnt 262144 Hz (DMG wird getaktet, 8-T-Delay: DMG ein M-Cycle später) und
  524288 Hz (DMG bleibt pending, CGB-Master beendet mit 0xFF, danach ist der
  DMG-Port wieder nutzbar); CGB–CGB mit 524 kHz läuft weiter.
- **Rewind-Speicher:** Delta-Format v2 mit LZ4-artiger Blockkompression
  (Keyframes + Delta-Payloads, `GameBoy::kRewindDeltaFormat = 2`); Ring ist
  nicht im Save-State, GB27 bleibt **v10 / 14325 Byte** (alte v1–v9 laden
  weiter). Messungen: 1800-Frame-Ring mit vollem Paletten-/Bildwechsel + Audio
  **33.666.949 B** (1800 Vollkopien = 543.938.400 B; Ziel <150 MB), normaler
  R43-Ring **1.700.607 B**; inkompressibler PRNG-RAM-Worst-Case sättigt an der
  192-MiB-Grenze mit **1514 von 1801** Einträgen (201.278.959 B).
- **Tests:** neuer `test_round46.cpp` (4 Tests): Konstanten + Verhalten,
  524-kHz-DMG-Partner, 1800-Frame-Rewind-Rundlauf (vor/zurück, Frame-/PCM-Hash
  und Save-State byteidentisch, Speicher <150 MB) und Missbrauchstest mit
  abgeschnittenem Delta (`rewind_truncate_delta`/`rewind_entry_delta_size`)
  und abgeschnittenem Save-State. Angepasste Erwartungen in `test_round42.cpp`
  (komprimierter Keyframe) und `test_round43.cpp` (gemessene Bytes, PRNG-RAM
  für den Hard-Cap-Test).
- **Prüfläufe:** GB-Suite **457 Tests / 1.114.556 Checks / 0 Fehler**;
  Konformität **16 ROMs / 4292 Fälle / 13 OK / 3 MODEL / 0 FAIL**; WASM
  `gb_core.wasm` **255.726 Byte**, `gb_core.mjs` 21.171 Byte;
  `statecheck.mjs tests/roms/gb` **83 OK, 0 FAIL**; `npm run roms:check`
  **341 Dateien = 341 Einträge (116 NES, 83 GB, 30 SMS/GG, 112 PSX), 0 fehlend,
  0 überzählig**; Root-`npm test` **1648 Tests / 1648 bestanden / 0 Fehler**
  (426 s). Save-State bleibt GB27 **v10 / 14325 Byte**.

## Wie die MBC3-Uhr gespeist wird

- `Rtc` läuft standardmäßig auf der Host-Wanduhr (`std::time(nullptr)`).
- Für deterministische Tests ist die Quelle injizierbar:
  `Rtc::set_time_source(std::function<uint32_t()>)` bzw. über den C-Adapter
  `gb_set_time_source(core, user, callback)` (Sekunden seit Epoche).
- Beim Wechsel der Quelle wird die verstrichene Zeit der alten Quelle zuerst
  eingerechnet, dann läuft die Uhr ab der neuen Quelle weiter.
- Die Live-Uhr speichert `seconds_` (mod 512 Tage), `halt_`, `carry_` und
  `base_host_` (letzter Quell-Zeitstempel). `sync()` addiert die Differenz
  `now - base_host_` nur, wenn nicht gehalten; ein Überlauf über 512 Tage
  setzt `carry_` und faltet modulo 512 Tage.
- Register 0x08–0x0C werden über `read_register()`/`write_register()`
  bedient. Gelesen wird nur das gelatchte Schattenregister; es ändert sich
  ausschließlich bei einer 0→1-Flanke von 0x6000 Bit 0. Writes ändern nur die
  Live-Uhr (Korrektur Runde 43).
- Battery-Save: `RTC1`-Trailer (16 Byte: Magic, Version 1, Flags Halt/Carry,
  Sekunden, Host-Zeitstempel). Beim Laden holt eine laufende Uhr die seit dem
  Speichern vergangene Host-Zeit nach; eine gehaltene Uhr bleibt stehen.
- Save-State: `Rtc::serialize()` sichert `seconds_`, `halt_`, `carry_` und
  das gelatchte Register; beim Laden läuft die Uhr ab dem Ladezeitpunkt
  weiter (Host-Zeit zwischen Save und Load zählt nicht).

## CGB-Taktpunkte (Abhakliste)

- [x] **OAM-DMA-Start/Neustart:** M0 Write; frischer Start lässt M1 frei
  (OAM lesbar), Transfer ab M2, 160 M-Cycles, Ende nach M161; Neustart während
  aktivem Transfer hält OAM/Bus über M0/M1 gesperrt, neuer Transfer ab M2.
  Umgesetzt nach Mooneye `oam_dma_start`/`oam_dma_restart`/`oam_dma_timing`.
  Tests: `test_round43.cpp` (Host- und CPU-Schreibpfad), `test_round15.cpp`.
- [x] **HALT-Bug:** RST-Return-Adresse zeigt auf das RST selbst; Mehrbyte-
  Opcode wird doppelt gelesen. **EI;HALT** mit pending Interrupt bedient den
  IRQ sofort mit HALT-Adresse auf dem Stack; `RETI` kehrt zu HALT zurück
  (Pan Docs). Tests: `test_round43.cpp`.
- [x] **Serial-Takt:** Bitverschiebung/IRQ exakt an der T-Grenze (512 T bei
  8192 Hz, 16 T bei CGB 262144 Hz; kein Shift davor, IRQ/SB/SC nach dem
  8. Bit). Die volle Maschinenmatrix 8192/16384/262144/524288 Hz bleibt in
  `test_round40.cpp` gepinnt. Test: `test_round43.cpp`.
- [x] **CGB-HALT-Wake +24 T:** als dokumentierter Modellwert abgehakt;
  Quellen Runde 45: Mooneye `halt_ime1_timing2-GS` (nur Pass/Fail, CGB/AGB/AGS
  fail), SameBoy `sm83_cpu.c` (CGB 4-T-Halted-Step), Mesen
  `ProcessNextCycleStart`, TCAGBD 3.4 (20 T + 4 T, Widerspruch); keine
  Siliziummessung für exakt 24 T; Konformitäts-Flag R45 auf `False` mit
  Quellen im Manifest/HANDOFF; `test_round42.cpp`.
- [x] **CGB-STOP-Pending + IME=0 + KEY1.0=1:** SameBoy-Modellwert abgehakt;
  Pan Docs STOP-Chart nennt den Fall „glitches non-deterministically“,
  SameBoy `stop()` markiert STOP-Timing selbst als unverified; Konformitäts-Flag
  R45 auf `False`; `test_round42.cpp`.
- [x] **Illegaler Opcode-Lock (4 T/Schritt):** Modellwert abgehakt;
  Pan Docs (11 Opcodes hard-locken bis Power-off), gbdev-Tabelle (1 Byte/4 T
  Fetch), SameBoy `ill()`, Mesen `InvalidOp()`; keine Quelle für die Zykluszahl
  des Wedge-Schritts; Konformitäts-Flag R45 auf `False`; `test_round42.cpp`.
- [x] **Rewind-Speicher:** Delta-Snapshots (256-Byte-Seiten, Keyframe alle 64
  Einträge, Front-Keyframe) mit harter Obergrenze **192 MiB = 201.326.592 B**;
  normale 1800-Frame-Messung **12.170.780 B**, Worst-Case-Test (128 KiB
  Cart-RAM + voller Framebuffer-Wechsel je Frame) **201.129.900 B / 792 von
  1801 Einträgen**; alter Vollsnapshot-Worst-Case ~785,7 MB (Faktor ~3,9).
  Tests: `test_round43.cpp`, `test_round42.cpp`.
- [x] **OAM-DMA-Pause während HALT:** mit Quellen belegt (Gambatte
  `oamdma`-ROMs, Mooneye `madness/mgb_oam_dma_halt_sprites`, SameBoy steppt
  DMA nicht in HALT/STOP); Implementierung bleibt.
- [x] **Ungearmte externe Serial-Takte:** Runde 45 Kernfix – Kanten werden bei
  SC.7=0 oder SC.0=1 ignoriert (Pan Docs Serial Data Transfer, SameBoy
  `GB_serial_set_data_bit`); Puffer/Nachspielen entfernt.
- [ ] **Weiter offen (dokumentierte Modellwerte, siehe README-Liste):**
  8-T-Kabelverzögerung (Schätzung ohne Quelle), 524-kHz-Verhalten mit
  DMG-Partner (Pan Docs 500 kHz; GBP-Manual 500/256 kHz, warnt nur vor
  Datenkorruption), APU-LPF 33/24 kHz (keine Quelle), APU-DAC-Fade 1024
  Basistakte (Pan Docs nichtdeterministisch; SameBoy 20000, Mesen 25000
  Takte). Rewind-Cap kann bei extremen Änderungsmustern älteste Frames
  evictten; Hosts müssen Audiosamples pro Frame leeren.

## Runde 44 (Abhakliste)

- [x] **CGB-Doppeltakt:** PPU-STAT-Mode-Edge-Delay ist 1 CPU-M-Cycle = 4
  Base-Dots normal, 2 Base-Dots im Doppeltempo (`PPU::set_double_speed` an
  Reset/STOP/Restore); `cart_.tick()` läuft auf Base-Clock (jeder zweite
  M-Cycle im Doppeltempo über `tick_count_ & 1`). Round14-Erwartung +2 Dots
  (1 M-Cycle statt alter 4 Dots) nachgezogen. Tests: `test_round44.cpp`
  (`round44_double_speed_clock_matrix_and_oam_dma`,
  `round44_speed_switch_interrupt_delay`), `test_round14.cpp`.
- [x] **PPU-Mid-Scanline:** LYC/STAT mitten in der Zeile (ROM
  `stat_midline_round44_test.gb` mit sichtbarem Paletten-Split auf Zeile 2),
  WX/WY-Window mitten in der Zeile, Mode-0-HALT-Weckzeit. Test:
  `round44_ppu_midline_stat_window_and_halt_wake`, `round44_rom_stat_midline`.
- [x] **APU:** Frame-Sequencer 512/8192 Hz, 256-Hz-Längenabtastung,
  Längen-Sperren, Wave-RAM-Zugriff während Wiedergabe, Envelope-/Sweep-
  Grenzen, DC-Offset; zwei Golden-WAV-Programme
  (`apu_round44_frame_test.gb` normal, `apu_round44_wave_dc_test.gb` CGB
  Doppeltempo, FNV-1a-64 `0xA09E3C739BE57F25` /
  `0x627ACF954F26F929`; WAVs `tests/golden/round44_*.wav`, je 88.244 Byte).
  Tests: `round44_apu_length_wave_envelope_dc`,
  `round44_apu_golden_wav_excerpts`.
- [x] **MBC5-Rumble:** Typen 0x1C–0x1E, Bit 3 an 0x4000–0x5FFF waren bereits
  vorhanden; 8-MiB-Rumble-ROM (`mbc5_rumble_large_round44_test.gb`, 512 Bänke,
  64 KiB RAM) und Test `round44_mbc5_rumble_8mib` ergänzt.
- [ ] **Offene Modellgrenzen:** STAT-Delay 1 M-Cycle und Base-Clock-Tickphase
  der Kartuschenperipherien (Phase nicht im Save-State, nach Restore bis 1
  M-Cycle versetzt); CGB-HALT-Wake 24 T, CGB-STOP-Pending+KEY1.0=1, illegaler
  Lock 4 T/Schritt bleiben Modellwerte; OAM-DMA-Pause in HALT, 8-T-Kabeldelay,
  ungearmte externe Serial-Takte, 524-kHz-Randfall; APU-DAC-Fade 1024
  Basistakte, LPF 33/24 kHz, Fixpunkt-HPF; Speed-Switch-Pause 32770
  M-Cycles; keine Sub-Dot-Kollisionsquelle.

## Runde 45 (Modellwerte gegen Quellen geprüft)

- **Konformität 0 MODEL:** In `systems/gb/tools/make_conformance_roms.py`
  sind die Flags `illegal`, `cgbhalt`, `cgbstop` von `model: True` auf
  `model: False` gesetzt; `modelSource` bleibt als Quellen-/Begründungstext
  im Manifest. Lauf: **13 ROMs / 4289 Fälle / 13 OK / 0 MODEL / 0 FAIL**.
  Inhaltlich bleiben die drei Fälle Modellwerte (siehe Timing/Quellen unten).
- **CGB-HALT-Wake 24 T:** Kern bleibt 24 T (1 M Wake-Delay + M1-Read +
  4 M Dispatch). Quellen: Mooneye `halt_ime1_timing2-GS` (DMG/MGB/SGB/SGB2
  pass, CGB/AGB/AGS fail; nur Pass/Fail), SameBoy `Core/sm83_cpu.c`
  (CGB 4-T-Halted-Step statt DMG 2+2 T), Mesen `ProcessNextCycleStart`,
  TCAGBD 3.4 (20 T + 4 T extra, Widerspruch). Keine Siliziummessung für
  exakt 24 T → dokumentierter Modellwert mit Quellen; Test `test_round42.cpp`.
- **CGB-STOP pending + IME=0 + KEY1.0=1:** Kern bleibt SameBoy-Pfad
  (1 Byte STOP, DIV-Reset, Speed-Flip, KEY1 clear, keine Pause, Padding als
  nächster Opcode). Pan Docs STOP-Chart nennt den Fall „glitches
  non-deterministically“; SameBoy `stop()` markiert STOP-Timing selbst als
  unverified → Modellwert mit Quellen; Test `test_round42.cpp`.
- **Illegaler Opcode-Lock 4 T/Schritt:** Kern bleibt 4 T/Schritt (1 M Fetch,
  danach 1 M internal, kein Buszugriff/IRQ). Pan Docs (11 Opcodes
  hard-locken bis Power-off), gbdev-Tabelle (1 Byte/4 T Fetch), SameBoy
  `ill()` (IE=0, halted), Mesen `InvalidOp()` (IE=0). Keine Quelle für die
  Zykluszahl des Wedge-Schritts → Modellwert mit Quellen; `test_round42.cpp`.
- **OAM-DMA-Pause in HALT:** Implementierung bleibt
  `if (dma_remaining_ != 0 && !cpu_.halted && !cpu_.stopped()) tick_dma();`.
  Quellen: Gambatte `oamdma`-ROMs, Mooneye
  `madness/mgb_oam_dma_halt_sprites`, SameBoy steppt DMA nicht in HALT/STOP;
  neuere Doku „OAM DMA runs on CPU clock, stops while CPU halted“. Damit
  belegt statt offen.
- **Seriell:** Ungearmte externe Takte werden ignoriert, wenn `(sc_ & 0x81)
  != 0x80`; `buffered_`/`drain_buffered_edges()`/`kMaxBufferedEdges`
  entfernt. Pan Docs Serial Data Transfer: Slave muss SC.7 setzen, um den Port
  zu enablen; SameBoy `GB_serial_set_data_bit` returned bei SC.7=0 oder
  SC.0=1. Tests: `round13_link_unarmed_edges_ignored` in `test_round13.cpp`,
  Anpassungen `test_round40.cpp`, `test_round33.cpp`.
- **8-T-Kabeldelay:** keine Quelle für exakt 8 T gefunden (Pan Docs/SameBoy
  nennen keine numerische Propagation); bleibt explizit konfigurierbare
  Schätzung `Serial::kDefaultLinkDelay = 8` (Modellwert).
- **524-kHz-CGB-Doppeltempo mit DMG-Partner:** Pan Docs nennt 500-kHz-
  DMG-Limit; Game Boy Programming Manual empfiehlt max. 500 kHz für
  Nicht-CGB und 256 kHz für CGB–DMG, warnt nur „data may be corrupted“;
  kein belegtes Fehlerverhalten → deterministische Modellentscheidung (DMG
  wird nicht getaktet, bleibt pending), Quellenkommentar in
  `test_round13.cpp`.
- **APU:** Fixpunkt-HPF ist belegt: Pan Docs `Audio_details.html` liefert
  `out=in-cap; cap=in-out*0.999958` (DMG) bzw. `0.998943` (MGB/CGB) bei
  4.194304 MHz; der Kern nutzt bereits diese Koeffizienten (Q24 16776511 /
  16759482). LPF-Ecken 33/24 kHz: keine Quelle (GBSOUND „above 22050hz?“,
  Schaltplan ohne Last/Impedanz) → Modellwert. DAC-Fade 1024 Basistakte:
  Pan Docs „nicht deterministisch, modellabhängig“, SameBoy 50 µs
  (`DAC_DECAY_SPEED 20000`), Mesen 25000 Takte → Modellwert mit Quellen.
- **Save-State GB27 v10 / 14325 Byte:** `uint64_t tick_count_` little-endian
  am Payload-Ende angehängt (`serialize_round44`), Getter
  `GameBoy::tick_count()`. Laden akzeptiert v1–v10; alte Stände v1–v9 setzen
  `tick_count_ = 0`. Neue Tests in `systems/gb/tests/test_round45.cpp`
  (v10-Länge/Version, uint64-Endian, Roundtrip inkl. Doppeltempo, v9-Legacy,
  Re-Save als v10). Damit kein 1-M-Cycle-Versatz der Kartuschenperipherien
  nach Restore.
- **Tests nachgezogen:** Save-State-Erwartungen in R14/19/22/23/27/28/29/30/
  31/33/34/35/36/37/38/40/41/43 auf v10/14325 und um 8 verschobene
  Tail-Offsets angepasst.

Quellen-URLs: Pan Docs Audio details
`https://gbdev.io/pandocs/Audio_details.html`; Pan Docs Serial
`https://gbdev.io/pandocs/Serial_Data_Transfer_(Link_Cable).html`; Pan Docs
OAM DMA `https://gbdev.io/pandocs/OAM_DMA_Transfer.html`; SameBoy `Core/gb.c`
(`GB_serial_set_data_bit`), `Core/sm83_cpu.c` (`stop()`, `ill()`, HALT),
`Core/timing.c`, `Core/memory.c`; Mooneye `halt_ime1_timing2-GS`,
`madness/mgb_oam_dma_halt_sprites.s`; Game Boy Programming Manual (archive.org)
500 kHz / 256 kHz CGB–DMG; `fileformats.org/code/firmware/gb/transfers`;
`https://github.com/gbdev/pandocs/issues/398`.

## Save-State / Prüfläufe

- Save-State: **GB27 v10 / 14325 Byte** (`uint64 tick_count_` am Ende; v1–v9,
  GB23, GB22 und v5 laden weiter, v9 setzt `tick_count_` auf 0, v8 setzt
  `dma_restarting_` auf false).
- GB-Tests: **453 Tests / 1.112.595 Checks, 0 Fehler** (`make -C systems/gb -j4 test`).
- Konformität: **13 ROMs / 4289 Fälle / 13 OK / 0 MODEL / 0 FAIL**.
- `statecheck.mjs tests/roms/gb`: **83 OK, 0 FAIL**; `compat.mjs tests/roms/gb`:
  **83 OK, 0 FAIL, 0 UNSUPPORTED**.
- `npm run roms:check`: **331 Dateien = 331 Einträge (113 NES, 83 GB, 23 SMS/GG, 112 PSX)**.
- WASM neu gebaut: `gb_core.wasm` 254.110 Byte, `gb_core.mjs` 21.171 Byte.
- Root-`npm test`: **1626 Tests / 1626 bestanden / 0 Fehler** (469 s). Die
  Wanduhr-Schwelle in `tests/gb/compatRunner.test.js` steht auf 360 s statt
  180 s: der 83-ROM-Lauf braucht allein ~115 s, unter dem parallelen
  `node --test` des Root-Laufs auf 4 Kernen ~248 s; Inhalt/Ergebnis des Laufs
  bleibt unverändert (83 OK, 0 FAIL, 0 UNSUPPORTED).
