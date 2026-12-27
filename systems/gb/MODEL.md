# PolyCore GB – Modellwerte (Runde 48)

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
| SGB-Save-State | `serialize_round48` | **12809 Byte** Tail, GB27 **v11 / 27134 Byte**; v1–v10 laden weiter, SGB-Defaults | eigenes Format (Runde 48) | umgesetzt |

## Kamera, MBC6 und MBC7 (Runde 48)

| Wert | Konstante | Wert | Quellen | Status |
| --- | --- | ---: | --- | --- |
| Kamera-Rauschen | `Cartridge::kCameraNoiseRmsVolts` | **2 mV RMS** (`0.002` V) | Raphael-Boichot-Sensor-Guide §19.12 (aus M64282FP-Noise-Spezifikation abgeleitet) | **Modellwert mit Quelle** (deterministisches FPN, kein zeitliches Rauschen) |
| Kamera-Schwellwert | `Cartridge::kCameraThresholdScaleVolts` | **3,0 V** über das 8-Bit-Matrixbyte (`byte*3.0/255`) | Pan Docs Camera / Raphael-Boichot-Guide (Threshold-Skala, abgeleitet) | **Modellwert mit Quelle** |
| Kamera-Dunkelstrom | `Cartridge::kCameraDarkCurrentVoltsPerSec` | **0,011 V/s** | Fit an Kamera-1-Messung (`kd`, Guide/Modell) | **Modellwert/Fit** |
| Kamera-Vignettierung | `Cartridge::kCameraVignetteStrength` | **0,20**, Faktor `1 − 0,20·r²` mit `r²=(dx²+dy²)/2`; Ecke 0,80 ≈ **−1,94 dB** | cos⁴-Optiknäherung, angelehnt an ~−2,1 dB Eckmessung; keine Primärquelle für die exakte Kurve | **Modellwert/Annahme** (nur auf Lichtsignal) |
| MBC6 Flash-Busy | `Cartridge::kMbc6*BusyMCycles` | Page **6291**, Sector **52429**, Chip **524288**, Hidden Program **6291**, Hidden Erase **6291** M-Cycles (≈6/50/500/6/6 ms) | Pan Docs/MAME (Befehlsfluss), MX29F008TC-14-Klasse; kein öffentliches Timing-Datenblatt für den Toshiba-Controller | **Modellwerte** |
| MBC7 EEPROM-Busy | `Cartridge::kMbc7Ee*BusyMCycles` | WRITE **6291**, ERASE **6291**, ERAL **6291**, WRAL **15729** M-Cycles; 1 M-Cycle = 4 T = 0,9537 µs | DS21794G (93LC56): TWC 6 ms (AA/LC), TEC 6 ms, TWL 15 ms (4,5–5,5 V), auf ganze M-Cycles gerundet | **belegt/gerundet**; ERAL = TEC, keine eigenen Datenblattwerte je Zelle |

## Rewind-Format (Runde 46)

- Delta-Snapshots (256-Byte-Seiten, Keyframe alle 64 Einträge, Front-Keyframe)
  mit LZ4-artiger Blockkompression (Format v2, `GameBoy::kRewindDeltaFormat`).
- `rewind_memory_bytes()` zählt komprimierte Keyframe-/Delta-Bytes,
  `sizeof(RewindEntry)` je Eintrag und den vollen Delta-Basis-Snapshot.
- Der Ring ist Kern-/Hostzustand und **nicht** im Save-State; der Save-State
  ist seit Runde 48 GB27 **v11 / 27134 Byte** (12809-Byte-SGB-Tail; v1–v10
  laden weiter).
- Gemessen: 1800-Frame-Ring mit vollem Paletten-/Bildwechsel und Audio je
  Frame 33.666.949 B (1800 Vollkopien wären 543.938.400 B); normaler
  1800-Frame-Ring 1.700.607 B; inkompressibler 128-KiB-RAM-Worst-Case sättigt
  an der harten 192-MiB-Grenze mit 1514 von 1801 Einträgen (201.278.959 B).
