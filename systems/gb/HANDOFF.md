# PolyCore GB – Handoff (Runde 44)

Stand: Branch `main`, Basis `9071176` + Runde 44. Geltungsbereich: nur
`systems/gb/` (Kern, Tests, WASM, Doku); kein Frontend, kein NES/PSX.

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
- [x] **CGB-HALT-Wake +24 T:** als dokumentierter Modellwert abgehakt
  (SameBoy/Mesen/TCAGBD/Mooneye geben keine eindeutige CGB-Siliziumzahl;
  bleibt `MODEL` im Konformitäts-ROM; `test_round42.cpp`).
- [x] **CGB-STOP-Pending + IME=0 + KEY1.0=1:** als SameBoy-Modellwert
  abgehakt (Pan Docs nennt den Fall nichtdeterministisch; bleibt `MODEL`;
  `test_round42.cpp`).
- [x] **Illegaler Opcode-Lock (4 T/Schritt):** als Modellwert abgehakt
  (keine Siliziummessung; bleibt `MODEL`; `test_round42.cpp`).
- [x] **Rewind-Speicher:** Delta-Snapshots (256-Byte-Seiten, Keyframe alle 64
  Einträge, Front-Keyframe) mit harter Obergrenze **192 MiB = 201.326.592 B**;
  normale 1800-Frame-Messung **12.170.780 B**, Worst-Case-Test (128 KiB
  Cart-RAM + voller Framebuffer-Wechsel je Frame) **201.129.900 B / 792 von
  1801 Einträgen**; alter Vollsnapshot-Worst-Case ~785,7 MB (Faktor ~3,9).
  Tests: `test_round43.cpp`, `test_round42.cpp`.
- [ ] **Weiter offen (dokumentierte Modellwerte, siehe README-Liste):**
  OAM-DMA-Pause während HALT (SameBoy-Modell, keine Pan-Docs-/Mooneye-Quelle),
  8-T-Kabelverzögerung (Schätzung), Puffern ungearmter externer Takte,
  524-kHz-Verhalten mit DMG-Partner. Rewind-Cap kann bei extremen
  Änderungsmustern älteste Frames evictten; Hosts müssen Audiosamples pro
  Frame leeren.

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

## Save-State / Prüfläufe

- Save-State: **GB27 v9 / 14317 Byte** (unverändert; v1–v8, GB23, GB22 und
  v5 laden weiter, v8 setzt `dma_restarting_` auf false).
- GB-Tests: **452 Tests / 1.112.574 Checks, 0 Fehler** (`make -C systems/gb -j4 test`).
- Konformität: **13 ROMs / 4289 Fälle / 10 OK / 3 MODEL / 0 FAIL**.
- `statecheck.mjs tests/roms/gb`: **83 OK, 0 FAIL**; `compat.mjs tests/roms/gb`:
  **83 OK, 0 FAIL, 0 UNSUPPORTED**.
- `npm run roms:check`: **328 Dateien = 328 Einträge (113 NES, 83 GB, 23 SMS/GG, 109 PSX)**.
- WASM neu gebaut: `gb_core.wasm` 253.932 Byte, `gb_core.mjs` 21.171 Byte.
- Root-`npm test`: **1604 Tests / 1604 bestanden / 0 Fehler** (293 s).
