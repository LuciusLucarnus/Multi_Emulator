# NES – HANDOFF (Runde 51)

Stand: Runde 51, `main` nach NES R50. Kern: `systems/nes/`.

## 1. Analog-Audit (Runde 51)

Quellen:
- NESdev Wiki, *APU Mixer*: nichtlineare DAC-Lookup-Tabellen (blargg-Messungen)
  `pulse = 95.52 / (8128 / n + 100)` für `n = pulse1 + pulse2` (0..30) und
  `tnd = 163.67 / (24329 / n + 100)` für `n = 3*triangle + 2*noise + dmc`
  (0..202); exakte Formel `159.79 / (1 / (tri/8227 + noise/12241 + dmc/22638) + 100)`.
- NESdev Wiki, *MMC5 audio* und MAME `mmc5.cpp`: MMC5-Pulse additiv zum APU-
  Puls-Pfad mit invertierter Polarität; MMC5-PCM invertiert und linear mit
  doppeltem DMC-Vollausschlag (Bit 7 = zusätzliches Bit, `MIXER_PCM_UNITS=254`).
- NESdev *APU Mixer* / blargg: RCA-Ausgangsfilter (90 Hz HP, 440 Hz HP, 14 kHz LP,
  243 kHz LC-LP; Famicom 37 Hz HP, 14 kHz, 243 kHz).

Digitale Teile (in `systems/nes/Apu.js` gepinnt, Tests in
`tests/nes/round51-analog.test.js`):

| Punkt | Status | Wert |
| --- | --- | --- |
| Puls-LUT `MIXER_PULSE_TABLE[0..60]` | **gepinnt** | `95.52 / (8128 / n + 100)` |
| TND-LUT `MIXER_TND_TABLE[0..203]` | **gepinnt** | `163.67 / (24329 / n + 100)`; Index `3*tri + 2*noise + dmc` |
| DMC-Pegeltabelle `MIXER_DMC_TABLE[0..127]` | **gepinnt** | `163.67 / (24329 / dmc + 100)`, identisch zu `MIXER_TND_TABLE[dmc]`; monoton, `DMC[127] = MIXER_DMC_FULL` |
| MMC5-Puls-Polarität | **gepinnt** | beide Pulse teilen die APU-Pulskurve, Summe wird vom APU-Ausgang subtrahiert |
| MMC5-PCM-Gewichtung | **gepinnt** | `-(pcm/255) * 2 * MIXER_DMC_FULL` (`MIXER_PCM_FULL_SWING = 2 * MIXER_DMC_FULL`) |
| Lookup-Näherung vs. exakte NESdev-Formel | **dokumentiert** | relative Abweichung < 5 % (Test für Einzel- und Vollkanal-Kombinationen); die Lookup-Tabelle ist der digitale Pin des Kerns |

Analoge Teile als **Modellwert** markiert (`NES_APU_MIXER_MODEL.analog`):
- NES/Famicom-RC-Filterkette (90/440/14k/243k bzw. 37/14k/243k) sind aus
  NESdev-Messwerten als einpolige Modelle nachgebildet, nicht auf einer Konsole
  nachgemessen.
- MMC5-Boardnetzwerk (`MMC5_AUDIO_ANALOG`, HVC-ETROM-02: 15 kΩ/100 nF-Kopplung,
  10 kΩ-Feedback, Pin-2-DAC 0,4·AVcc Swing + 0,1·AVcc Offset, Puls-Variante
  6,8 kΩ / +6,9 dB) ist vollständig als Topologie dokumentiert, aber
  `modelled: false` – der Kern simuliert es nicht (wie MesenCE/MAME).

## 2. NES-2.0-Randfälle (Runde 51)

`systems/nes/InesParser.js` liefert jetzt `warnings[]`:
- Trainer-Flag: Hinweis „Trainer present: 512 bytes are loaded into PRG-RAM at
  $7000-$71FF“; `NesCartridge` kopiert die 512 Bytes nach `prgRam[0x1000..0x11FF]`
  (`trainerLoaded`, `trainerAddress=0x7000`). Zu kleines PRG-RAM oder fehlender
  Payload: klarer Hinweis in `cartridge.loadWarnings`, kein Crash.
- NES 2.0 Byte 12 reservierte Bits ≠ 0: Hinweis + NTSC-Fallback.
- TV-System `multiple region` (Code 2): Hinweis + NTSC-Timing; PAL/Dendy bleiben
  eigene Timing-Objekte (`PAL_TIMING`, `DENDY_TIMING`).
- Console-Type 1/2/3 (Vs./PlayChoice/extended): Hinweis + Laden als Standard-NES.
- PRG-RAM > 64 KiB / CHR-RAM > 128 KiB: Hinweis; `NesCartridge` klemmt sicher.
- iNES 1.0 mit archaischen Byte-7-Bits 2–3: Hinweis + Laden als iNES 1.0.
- Falsche Magic, zu kleine Dateien, abgeschnittene Header/Trainer/PRG/CHR,
  PRG=0 und absurde Exponent-Multiplier-Größen: klare `Error`-Meldungen
  (Test in `tests/nes/round51-nes2.test.js`, inkl. 300 deterministischer
  Header-Fuzzing-Läufe ohne unerwarteten TypeError/RangeError).

Neue ROMs (original, NES 2.0, `scripts/round51-roms.js`):
- `polycore-r51-nes2-trainer.nes` – Trainer bei $7000–$71FF (Anfang/Mitte/Ende
  geprüft, PRG-RAM-Write bei $7200), Marker `$10=$55`.
- `polycore-r51-nes2-ram.nes` – 16 KiB PRG-RAM (Shift 8), 8 KiB CHR-RAM
  (Shift 7), Roundtrip $6000/$61FF/$7000/$7FFF und PPU $2007, Marker `$10=$55`,
  `$20=$5A`.
- `polycore-r51-nes2-pal.nes` – TV-System PAL (Byte 12 = 1), läuft mit
  `PAL_TIMING` (50,007 fps), Marker `$10=$55`, `$20=$01`.

## 3. Mapper 0–255: klare Antwort

`systems/nes/Mapper.js` exportiert `mapperSupportInfo(id)` und
`mapperSupportTable()` (0–255, zusätzlich bis 0xFFF für NES 2.0). Jeder Eintrag
hat `{ id, supported, kind, name, reason }`:

- **72 implementiert** (`kind: 'implemented'`): die registrierten Mapper ohne
  den Fallback, exakt die Liste aus `supportedMappers()`:
  `0,1,2,3,4,5,6,7,9,10,11,15,16,18,19,21,22,23,24,25,26,28,30,33,34,37,42,47,48,64,66,67,68,69,71,75,78,79,85,87,89,90,93,105,111,113,115,118,119,158,159,180,185,206,210,215,232,240–246,247,248–255`.
- **1 dokumentierter Fallback**: Mapper **247** (`kind: 'fallback'`) – keine
  öffentliche 247-Definition, bisheriges Multicart-Fallback-Verhalten bleibt
  (siehe `Mapper247.js`), ausdrücklich nicht als exakte Implementierung gezählt.
- **183 nicht unterstützt** (`kind: 'unsupported'`, alle übrigen IDs 0–255):
  Grund wird pro ID ausgegeben (`no implementation is registered for mapper N;
  createMapper rejects this id`), und `createMapper` nennt diesen Grund plus die
  Liste der unterstützten Mapper in der Fehlermeldung. Kein stiller Fallback auf
  einen falschen Mapper.

Test: `tests/nes/round51-nes2.test.js` prüft alle 256 Einträge, die Zählung
72/1/183, den 247-Fallback und die Fehlermeldungen für nicht unterstützte IDs.

## 4. Katalog / Tests

Katalog für die 3 NES-2.0-ROMs: `systems/nes/tools/round51-catalog.js`; zusammen
mit dem SMS/GG-Katalog wird er von `scripts/check-rom-catalog.mjs` nur mit
`includeRound51: true` angehängt (Default/Frontend unverändert, CLI
`npm run roms:check` = 341 Einträge).

Offene Modellgrenzen:
- Mapper 247 bleibt Fallback; alle nicht gelisteten IDs bleiben abgelehnt.
- MMC5-Analog-Netzwerk und die NES-RC-Filterkette bleiben Modellwerte (siehe 1).
- Console-Type Vs./PlayChoice wird nicht emuliert, sondern als Standard-NES mit
  Hinweis geladen.
