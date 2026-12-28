# PolyCore GB – Modellwerte (Runde 50)

Diese Liste sammelt die Werte im GB-Kern, die **keine** direkt belegte
Silizium-Messung haben. Jeder Wert steht als benannte Konstante mit
Quellenkommentar im Code und ist hier mit Quelle und Status dokumentiert.
Status `Modellwert/Annahme` heißt: deterministisch gewählt, durch Quellen
gestützt, aber nicht als exakte Hardwarezahl gemessen.

## Timing

| Wert | Konstante | Wert | Quellen | Status |
| --- | --- | ---: | --- | --- |
| CGB-HALT-Aufwachen (IME=1) | `CPU::kHaltWakeExtraMCyclesCgb` / `CPU::kHaltWakeTotalTCyclesCgb` | +1 M-Cycle = **24 T** gesamt (DMG 5 M = 20 T) | Mooneye `halt_ime1_timing2-GS` (nur Pass/Fail: DMG/MGB/SGB/SGB2 pass, CGB/AGB/AGS fail); SameBoy `Core/sm83_cpu.c` (CGB 4-T-Halted-Step); Mesen `GbCpu::ProcessNextCycleStart`; TCAGBD 3.4 (20 T Dispatch + 4 T extra); Pan Docs HALT | **Modellwert/Annahme** (keine exakte CGB-Messung) |
| CGB-STOP mit pending IF&IE, IME=0, KEY1.0=1 (Speed-Switch) | `CPU::kStopPendingSpeedSwitchOpcodeBytes` / `CPU::kStopPendingSpeedSwitchPauseMCycles` | 1-Byte-STOP, **0** Pause-M-Cycles, DIV-Reset, Speed-Flip, KEY1.0=0, Padding als nächster Opcode | SameBoy `Core/sm83_cpu.c stop()` / `Core/gb.c`; Pan Docs STOP-Chart nennt genau diese Kombination „glitches non-deterministically“ | **Modellwert/Annahme** (SameBoy-Pfad; kein deterministisches Hardwareziel) |
| Illegaler Opcode-Lock | `CPU::kIllegalLockStepMCycles` / `CPU::kIllegalLockStepTCycles` | Fetch 4 T, danach **4 T pro gewedgtem Schritt** (1 internal M-Cycle, kein Bus, kein IRQ) | Pan Docs (11 Opcodes hard-locken bis Power-off); gbdev-Opcode-Tabelle (1 Byte/4 T Fetch); SonoSooS Decode-ROM; SameBoy `ill()` und Mesen `InvalidOp()` (IE=0) | 4-T-Schritt **Modellwert/Annahme** (Zykluszahl des Wedge nicht messbar) |
| Linkkabel-Verzögerung | `Serial::kDefaultLinkDelay` | **8 T** (2 M-Cycles) Standard, host-überschreibbar | Pan Docs Serial Data Transfer (Taktraten 8192/16384/262144/524288 Hz, Arming-Reihenfolge), SameBoy; keine numerische Quelle für Kabel-/Logiklaufzeit | **Annahme/Schätzung** |
| 524-kHz-CGB-Doppeltempo mit DMG-Partner | `Serial::link_clock_allowed()` | DMG-Partner wird **nicht** getaktet, bleibt pending; CGB-Master beendet mit 0xFF | Pan Docs: DMG-External-Clock-Limit 500 kHz; Game Boy Programming Manual: max. 500 kHz (Nicht-CGB) / 256 kHz (CGB–DMG), warnt nur vor Datenkorruption | **Modellwert/Annahme** (deterministisch gewählt) |
| Speed-Switch-Pause | `GameBoy::kSpeedSwitchPauseMCycles` | **32770** M-Cycles im neuen Takt | SameBoy `sm83_cpu.c/timing.c` (0x20008 T); Pan Docs STOP-Chart ~0x20000 T; Gambatte-Hardwaretests 0x20000 + 4 Base-Clocks; Programming Manual rundet ~16/32 ms | **Modellwert** (SameBoy-basiert) |

## APU

| Wert | Konstante | Wert | Quellen | Status |
| --- | --- | ---: | --- | --- |
| Tiefpass DMG | `APU::kLpfCutoffDmgHz` | **33 kHz** (1 RC-Pol, 6 dB/Oktave) | GBSOUND.txt: „cutoff somewhere above 22050hz?“; Schaltplan 47 nF + 510 Ω ohne Last/Impedanz; 96-kHz-Capture misst DMG-Töne bis 32,765 kHz | **Modellwert/Annahme** |
| Tiefpass CGB | `APU::kLpfCutoffCgbHz` | **24 kHz** (1 RC-Pol) | Wie DMG; GBSOUND > 22,05 kHz; CGB-Verstärker hat eigene Versorgung/HPF, Ecke nicht gemessen | **Modellwert/Annahme** |
| DAC-Fade beim Ausschalten | `APU::kDacFadeCycles` | **1024** Basistakte linear auf Analog-0 | Pan Docs: Fade nichtdeterministisch/modellabhängig ohne Zahl; SameBoy 50 µs (20000 Takte); Mesen 25000 Takte | **Modellwert/Annahme** |
| Fixpunkt-HPF | `kHpfCoeff` in `apu.cpp` | Q24 16776511 (DMG 0.999958) / 16759482 (MGB/CGB 0.998943) | Pan Docs `Audio_details.html` | belegt |

Hinweis zur Zuordnung: Der Kern nutzt **DMG 33 kHz** und **CGB 24 kHz**
(`apu.hpp`, Runde 45/46 geprüft). Die Rundenanfrage R46 nannte „33 kHz im
CGB-Modus beziehungsweise 24 kHz im DMG-Modus“ in umgekehrter Zuordnung; die
Konformitäts-Schwellenprüfungen in `tools/conformance.mjs` pinnen die
tatsächlichen Kernwerte DMG 33 kHz / CGB 24 kHz.

## Schwellenprüfungen (Conformance, Runde 46)

- `conformance_apu_lpf_dmg.gb` / `conformance_apu_lpf_cgb.gb` (kind `apu`,
  Probe `lpf`, `model: true`): 16,384-Hz-Rechteck auf CH2 bei voller Lautstärke;
  der Runner misst den PCM-RMS nach der HPF-Einschwingzeit und prüft den
  Manifest-Bandbereich (DMG 6400..7400, gemessen 6781; CGB 5750..6650,
  gemessen 6205). Erwartungswerte aus dem ersten RC-Pol: ~6889 (DMG) /
  ~6202 (CGB).
- `conformance_apu_dac_fade.gb` (Probe `fade`, `model: true`): konstantes
  CH3-DAC-Level (Wellen-RAM 0xFF), HPF einschwingen lassen, NR30=0; der
  HPF-Ausgangspuls muss ca. 1024 / 95,1 = 10,8 Samples nach DAC-off seinen
  Peak haben. Gemessen: Peak 7963 bei Sample 11 (Band: 6000..9000, Index
  6..18).
- Die drei neuen APU-ROMs sind ehrlich `MODEL` (Modellwerte ohne Primärquelle);
  der Lauf zeigt **16 ROMs / 4292 Fälle / 13 OK / 3 MODEL / 0 FAIL**.

## PPU-Zeilenphasen (Runde 47)

Die Zeile hat 456 Dots (70224 Dots pro Frame). Der Kern nutzt benannte
Konstanten in `ppu.hpp`; die Dots sind durch Pan Docs, gbdev und Mooneye
belegt, die exakte Sub-Dot-/Pipeline-Ausrichtung bleibt Modellwert.

| Wert | Konstante | Wert | Quellen | Status |
| --- | --- | ---: | --- | --- |
| OAM-Scan (Modus 2) | `PPU::kMode2Dots` / `kMode2End` | **80 Dots** (20 M-Cycles, 2 Dots pro OAM-Eintrag) | Pan Docs „Rendering“/„PPU modes: Mode 2 (OAM Scan)“; gbdev „Scanline“; Mooneye `lcdon_timing`/`stat_irq_blocking` | **Modellwert/Annahme** (Raster belegt, Sub-Dot nicht vermessen) |
| Pixel-Transfer Basis (Modus 3) | `PPU::kMode3PixelDots` + `kMode3StartupDots` = `kMode3BaseDots` | **172 Dots** = 160 Pixel + 12 Dots Start-Fetch (ohne Fenster/Sprite) | Pan Docs „Rendering“: Mode 3 = 172 + (SCX & 7); gbdev „Scanline“; Mooneye `ppu_mode3` | **Modellwert/Annahme** (Startaufschlag als 12-Dot-Block) |
| SCX-Feinwert-Aufschlag („SCX-Penalty“) | `PPU::kScxFinePenaltyDots` | **+1 Dot je `SCX & 7`** (0..7 Dots; Mode 3 = 172 + fine) | Pan Docs „Rendering“/„Background Scrolling“; gbdev; Mooneye `ppu_mode3` (SCX-Fine-Messungen) | **Modellwert/Annahme** (Raster belegt) |
| HBlank (Modus 0) | `PPU::kHBlankBaseDots` | **204 Dots** bei SCX-Fine 0 ohne Fenster/Sprites (= 456 − 80 − 172); mit Fine/Strafen entsprechend kürzer | Pan Docs „Rendering“ (Mode 0 füllt die Zeile auf 456 Dots); Mooneye `hblank_ly_scx_timing` | **Modellwert/Annahme** |
| Fenster-/Sprite-Strafen | Literale 6 Dots in `ppu.cpp` | Fenster **+6 Dots** (+5 bei WX=0 mit SCX%8≠0), je Sprite **+6 Dots** (Modell) | Pan Docs „Window“/„Rendering“; gbdev; Mooneye `window_*`/`sprite_*` | **Modellwert/Annahme** (Sprite-Detail-Strafen 6..11 nicht einzeln modelliert) |
| OAM-Scan-Bug-Schalter | `PPU::oam_bug_enabled_` (`set_oam_bug_enabled()`) | Standard **an**; DMG-Modus-2-Fehlzugriffe (OAM/$FEA0-$FEFF) korrumpieren die gescannte Zeile; aus: keine Korruption, blockiertes Lesen bleibt $FF | Pan Docs „OAM Corruption Bug“; Mooneye `oam_bug-*`; SameBoy `GB_trigger_oam_bug_read` | **Modellwert/Annahme** (Host-/Modellschalter, nicht im Save-State; CGB/Kompatibilität korrumpieren nie) |


## SGB-Vollbild und -Zustand (Runde 48)

| Wert | Konstante / Ort | Wert | Quellen | Status |
| --- | --- | ---: | --- | --- |
| Game-Boy-Fenster im SGB-Bild | `Sgb::kGameBoyX/Y` | **(48,40)**, 160×144 in 256×224 | SGB-Bildaufbau (SNES setzt 256×224 zusammen); Test `sgb_round48_test.gb` | belegt/dokumentiert |
| Rahmen-Tiles/-Map | `border_map_entry`, `compose_full_frame` | CHR_TRN 2×128 Tiles, PCT_TRN 32×28 Einträge, Bits 8–9 ≠ 0 transparent, Farbe 0 im GB-Fenster transparent, außen Palette-0-Farbe 0, ohne Rahmen schwarz | SGB-Hardwarebeschreibung; Golden `sgb_round48_frame.hash` = `a3b501bba1cc5dc7` | Modellwert für die genaue Transparenz-/Randkonvention (dokumentiert) |
| SGB-Sound | `Sgb::SoundEvent`, Callback/C-API | Ereignis mit `sound_a/b/attr/music` + Sequenznummer, **kein** SNES-Soundchip | SGB-SOUND-Paket; bewusst als Ereignis nach außen | Grenze/Modellwert (keine SPC700/DSP-Emulation) |
| SGB-Save-State | `serialize_round48` | **12809 Byte** Tail, GB27 **v11 / 27134 Byte**; seit Runde 50 GB27 **v12 / 27139 Byte**; v1–v11 laden weiter, SGB-Defaults | eigenes Format (Runde 48/50) | umgesetzt |

## Kamera, MBC6 und MBC7 (Runde 48)

| Wert | Konstante | Wert | Quellen | Status |
| --- | --- | ---: | --- | --- |
| Kamera-Rauschen | `Cartridge::kCameraNoiseRmsVolts` | **2 mV RMS** (`0.002` V) | Raphael-Boichot-Sensor-Guide §19.12 (aus M64282FP-Noise-Spezifikation abgeleitet) | **Modellwert mit Quelle** (deterministisches FPN, kein zeitliches Rauschen) |
| Kamera-Schwellwert | `Cartridge::kCameraThresholdScaleVolts` | **3,0 V** über das 8-Bit-Matrixbyte (`byte*3.0/255`) | Pan Docs Camera / Raphael-Boichot-Guide (Threshold-Skala, abgeleitet) | **Modellwert mit Quelle** |
| Kamera-Dunkelstrom | `Cartridge::kCameraDarkCurrentVoltsPerSec` | **0,011 V/s** | Fit an Kamera-1-Messung (`kd`, Guide/Modell) | **Modellwert/Fit** |
| Kamera-Vignettierung | `Cartridge::kCameraVignetteStrength` | **0,20**, Faktor `1 − 0,20·r²` mit `r²=(dx²+dy²)/2`; Ecke 0,80 ≈ **−1,94 dB** | cos⁴-Optiknäherung, angelehnt an ~−2,1 dB Eckmessung; keine Primärquelle für die exakte Kurve | **Modellwert/Annahme** (nur auf Lichtsignal) |
| MBC6 Flash-Busy | `Cartridge::kMbc6*BusyMCycles` | Page **6291**, Sector **52429**, Chip **524288**, Hidden Program **6291**, Hidden Erase **6291** M-Cycles (≈6/50/500/6/6 ms) | Pan Docs/MAME (Befehlsfluss), MX29F008TC-14-Klasse; kein öffentliches Timing-Datenblatt für den Toshiba-Controller | **Modellwerte** |
| MBC7 EEPROM-Busy | `Cartridge::kMbc7Ee*BusyMCycles` | WRITE **6291**, ERASE **6291**, ERAL **6291**, WRAL **15729** M-Cycles; 1 M-Cycle = 4 T = 0,9537 µs | DS21794G (93LC56): TWC 6 ms (AA/LC), TEC 6 ms, TWL 15 ms (4,5–5,5 V), auf ganze M-Cycles gerundet | **belegt/gerundet**; ERAL = TEC, keine eigenen Datenblattwerte je Zelle |

## MBC6-Flash, Kamera-Dunkelstrom und MBC3-RTC (Runde 50)

| Wert | Konstante / Ort | Wert | Quellen und Unsicherheit | Status |
| --- | --- | ---: | --- | --- |
| MBC6-Flash-Zeiten | `Cartridge::kMbc6*BusyMCycles` | Page **6291**, Sector **52429**, Chip **524288**, Hidden Program/Erase **6291** M-Cycles (≈6/50/500/6/6 ms) | Pan Docs MBC6 (`https://gbdev.io/pandocs/MBC6.html`) und Dan Docs beschreiben nur Befehlsfluss und ID (`C2 81`, MX29F008TC-14); iceboy NP-Flash-Doku (`https://iceboy.a-singer.de/doc/np_gb_memory.html`) misst ~6 ms längste Program/Erase-Operation auf NP 29F008ATC und 100 ms Reset-Wartezeit, aber **keine öffentliche Timing-Tabelle für MX29F008TC**. Page/Sector/Chip/Hidden sind daher 5-V-NOR-Klasse-Näherungen, nicht am MX29F008TC gemessen. | **Modellwerte** (Quellenlage dünn; Unsicherheit ausdrücklich) |
| MBC6-Status und Toggle-Bits | `Cartridge::mbc6_read_window` | Status: Bit7 ready (0 während busy), Bit4 Timeout, Bit1 Sector-0-Protect; während busy toggelt **DQ6** (0x40) bei jedem Status-Read, bei Erase zusätzlich **DQ2** (0x04); Schreibversuch während busy (auch `0xF0`) wird abgelehnt und setzt Timeout | Pan Docs/Dan Docs/iceboy: Bit7/4/1 und Befehlsfluss; iceboy nennt DQ6 auf NP 29F008ATC „undefined“; DQ6/DQ2-Toggle ist aus der Macronix MX29F/29LV-Familie übernommen (typisches NOR-Flash-Verhalten). Keine Messung für den MBC6-Flash der Pocket-Camera. | **Toggle-Bits Modellwerte**; Bit7/4/1 dokumentiert |
| Kamera-Dunkelrauschen | `Cartridge::kCameraDarkNoiseRmsVoltsPerRootSec` | **0,006 V/√s**; Sigma = `sqrt(read_noise² + dark_noise²·t)` mit Read-Noise 2 mV RMS | Dunkelstrom 0,011 V/s bleibt Fit an Kamera 1 (Raphael-Boichot Sensor-Guide §19.12). Das zusätzliche √t-Rauschen ist ein Shot-Noise-artiger **Modellwert** ohne eigene Messung; die 2 mV Read-Noise stammen aus §19.12. | **Modellwert/Annahme** (Dunkelstrom weiter Fit) |
| Kamera-Seed pro Frame | `Cartridge::cam_frame_`, `serialize_round50` | Seed = FNV-Mix aus gelatchten Registern, `cam_total_` und **Frame-Index**; Frame 0 entspricht dem bisherigen Seed (Golden-Hashes stabil), danach inkrementiert jeder Capture | Deterministisch gewählt, damit zwei Läufe mit gleichem Seed bitgleich sind und aufeinanderfolgende Aufnahmen verschiedenes Rauschen zeigen. Frame-Index liegt im Save-State GB27 v12. | **Modellwert** (Determinismus-Vorgabe) |
| MBC3-RTC | `Rtc` / `test_round50.cpp` | Halt-Bit friert ein; Überträge S→M→H→T; Tag 511 → 0 setzt Carry; Schreiben ändert nur die Live-Uhr, Latch-Shadow erst bei 0x6000-Bit-0-Flanke; Save-State lädt mit gespeicherten Sekunden (Host-Lücke zählt nicht), danach läuft die Uhr weiter bzw. bleibt bei Halt stehen | Pan Docs MBC3 RTC (Latch-Flanke, Halt, 9-Bit-Tag, Carry); MAME/ares/BizHawk-Konvention für Write/Live vs. Latch-Shadow. Kein neuer Modellwert in Runde 50, nur gehärtete Tests für Grenzen und Save-State-Verhalten. | **belegt/dokumentiert** |
| Save-State GB27 v12 | `serialize_round50` | **27139 Byte** = v11 (27134) + 5 Byte Tail: 1 Byte `mbc6_toggle_`, 4 Byte `cam_frame_` (LE); v1–v11 laden weiter und setzen beide Felder auf 0 | Eigenes Format (Runde 50); Test `round50_save_state_new_fields_and_legacy` prüft Tail, Round-Trip, Legacy-v11-Defaults und Statecheck-Abdeckung. | umgesetzt |

## Offene Modellwerte und Timing (Runde 49)

| Wert | Konstante / Ort | Wert | Quelle | Status |
| --- | --- | ---: | --- | --- |
| Kamera-Dunkelstrom | `Cartridge::kCameraDarkCurrentVoltsPerSec` | **0,011 V/s** | Raphael-Boichot, Game-Boy-Camera-disassembly, Sensor-Guide §19.12 (`https://github.com/Raphael-Boichot/Game-Boy-Camera-disassembly/blob/main/docs/19_sensor_guide.md`): Fit an Kamera 1 (`gb_cam_unit(1, 0.011, 0.002)`), keine Datenblatt-Messung | **Annahme/Fit** (Test `round49_open_model_values_pinned` pinnt Wert und Dunkelstrom-Verhalten) |
| MBC6-Flash-Busy | `Cartridge::kMbc6*BusyMCycles` | Page 6291, Sector 52429, Chip 524288, Hidden Program/Erase 6291 M-Cycles | Pan Docs MBC6 (`https://gbdev.io/pandocs/MBC6.html`): nur Befehlsfluss (MX29F008TC-14, C2 81), keine Zeiten; iceboy Nintendo-Power-Flash-Doku (`https://iceboy.a-singer.de/doc/np_gb_memory.html`) nennt 100 ms Reset-Wartezeit gemessen; kein öffentliches Timing-Datenblatt | **Annahme/Modellwert** (Test `round49_open_model_values_pinned` + Busy-Verhalten `test_round27.cpp`) |
| SGB-SOUND | `Sgb::SoundEvent` | Bytes A/B/Attributes/Music + Sequenz | Pan Docs SGB Command $08 (`https://eldred.fr/pandocs/SGB_Command_Sound.html`): Byte 1 A (Port 1), 2 B (Port 2), 3 Attribute (Pitch/Volume A/B), 4 Music Score; SGB spielt das über den SNES-SPC700/DSP | **Grenze/Annahme**: Felder belegt, Ton nur als Ereignis nach außen, kein SNES-Soundchip (Test `round49_open_model_values_pinned`) |
| CGB-Speed-Switch-Wartezeit | `GameBoy::kSpeedSwitchPauseMCycles` | **32770** M-Cycles im neuen Takt: N→D 65540, D→N 131080 Base-Dots | Pan Docs STOP-Chart / SameBoy `sm83_cpu.c`/`timing.c` (0x20008 T); Test `round49_key1_speed_switch_wait_cycles` pinnt beide Richtungen (KEY1, DIV-Reset, exakte Dot-Zahl) | **Modellwert** (SameBoy-basiert) |
| HDMA/GDMA pro Block | `GameBoy::tick_hdma_dot` | 16-Byte-Block = **8 Base-M-Cycles = 32 Base-Dots** in beiden Tempi (normal 2 Byte/Tick, Doppeltempo 1 Byte/Tick) | Pan Docs HDMA/GDMA (16 Bytes pro Block, 8 M-Cycles; HBlank-DMA ein Block pro HBlank); Test `round49_hdma_block_timing_both_speeds` pinnt GDMA und HBlank in normal und doppelt | **belegt/gerundet** |
| OAM-DMA-Buskonflikt | `GameBoy::dma_bus_conflict` | CPU liest während DMA in Konfliktregion **0xFF**; DMG blockt alles außer HRAM/FF46, CGB nur die Quell-Bus-Seite (hier WRAM), OAM-Ziel immer | Pan Docs OAM DMA Transfer (`https://gbdev.io/pandocs/OAM_DMA_Transfer.html`), CGB-getrennte Busse; Test `round49_oam_dma_cpu_read_conflicts` (CPU-Befehl liest während DMA) + `test_round15.cpp` | **belegt** |
| SGB-Rendering | `Sgb::compose_frame` / `GameBoy::apply_sgb_frame` | ATTR_BLK/LIN/DIV und PAL01/23 als 160×144-Testbild; MASK_EN 0 Farbe, 1 Freeze, 2 Schwarz, 3 Farbe 0 | Pan Docs SGB Command Summary/Attribute/MASK_EN; Test `round49_sgb_rendered_picture_per_command` rendert je Befehl ein kurzes Bild | **belegt** |
| CGB-Timing-ROM | `cgb_round49_timing_test.gb` | Doppeltempo-Loop, KEY1/DIV/LY 147..151, OAM-DMA-Konflikt ($FF/$77), HBlank-HDMA 2 Blöcke | Auf echter Hardware beobachtbares Timing (gleiche Checks wie `round25`/`round15`/`round19`); Test `round49_cgb_timing_rom_known_hardware_timing` (Marker `CGB49OK`, 0xC010=0x5A) | **belegt** |

## Rewind-Format (Runde 46/49)

- Delta-Snapshots (256-Byte-Seiten, Keyframe alle 64 Einträge, Front-Keyframe)
  mit LZ4-artiger Blockkompression (Format v2, `GameBoy::kRewindDeltaFormat`).
- `rewind_memory_bytes()` zählt komprimierte Keyframe-/Delta-Bytes,
  `sizeof(RewindEntry)` je Eintrag und den vollen Delta-Basis-Snapshot.
- Der Ring ist Kern-/Hostzustand und **nicht** im Save-State; der Save-State
  ist seit Runde 50 GB27 **v12 / 27139 Byte** (v11 + 5-Byte-Tail für
  MBC6-Toggle-Phase und Kamera-Frame; v1–v11 laden weiter).
- Gemessen: 1800-Frame-Ring mit vollem Paletten-/Bildwechsel und Audio je
  Frame 33.666.949 B (1800 Vollkopien wären 543.938.400 B); normaler
  1800-Frame-Ring 1.700.607 B; inkompressibler 128-KiB-RAM-Worst-Case sättigt
  an der harten 192-MiB-Grenze mit 1514 von 1801 Einträgen (201.278.959 B).
- Runde 49, 200-Frame-Messung auf GB27 v11: ein voller Snapshot ist
  **314.997 B** (200 Vollkopien = **62.999.400 B**), der komprimierte Ring
  (Delta + RLE/LZ-Block) hält **4.205.897 B** = **21.029,5 B/Frame**
  (**−93,3 %**, rund 15× kleiner); Test `round49_rewind_200_steps_byte_identical_and_compressed`
  vergleicht nach jedem der 200 Rückschritte den kompletten Save-State byte-gleich
  und prüft auch 200 Vorwärtsschritte.
