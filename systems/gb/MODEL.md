# PolyCore GB – Modellwerte (Runde 46)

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

## Rewind-Format (Runde 46)

- Delta-Snapshots (256-Byte-Seiten, Keyframe alle 64 Einträge, Front-Keyframe)
  mit LZ4-artiger Blockkompression (Format v2, `GameBoy::kRewindDeltaFormat`).
- `rewind_memory_bytes()` zählt komprimierte Keyframe-/Delta-Bytes,
  `sizeof(RewindEntry)` je Eintrag und den vollen Delta-Basis-Snapshot.
- Der Ring ist Kern-/Hostzustand und **nicht** im Save-State; der Save-State
  bleibt GB27 **v10 / 14325 Byte** (kein Layoutwechsel, v1–v9 laden weiter).
- Gemessen: 1800-Frame-Ring mit vollem Paletten-/Bildwechsel und Audio je
  Frame 33.666.949 B (1800 Vollkopien wären 543.938.400 B); normaler
  1800-Frame-Ring 1.700.607 B; inkompressibler 128-KiB-RAM-Worst-Case sättigt
  an der harten 192-MiB-Grenze mit 1514 von 1801 Einträgen (201.278.959 B).
