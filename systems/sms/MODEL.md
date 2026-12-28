# SMS / Game Gear – MODEL (Runde 52)

Stand: Runde 52, `main` nach `c84ad08` (GB R46, Frontend R45). Dieser Abschnitt
ergänzt `HANDOFF.md` (Runde 51) und trennt bei jeder Ton- und VDP-Aussage
zwischen **Quelle** (in Dokumentation oder Referenzcode belegt) und
**Modellwert** (geschätzt/nicht messbar, mit Begründung).

Quellen:

- SMS Power, *Audio Control Port* (`Development/AudioControlPort`) und
  *YM2413* (`Development/YM2413`)
- SMS Power, *SN76489* (`Development/SN76489`)
- SMS Power, *SMS Official Docs* und *msvdp-20021112.txt* (Line-Interrupt-
  Zähler, Statusflags)
- Yamaha YM2413 Application Manual (Register $00–$38, Rhythmus-Slots,
  vorgeschriebene F-Nummern für Kanäle 7–9)
- MesenCE `Core/SMS/SmsFmAudio.cpp` (FM-Ports $F0/$F1/$F2, Update alle 72
  Master-Takte, FM-Mute bei Audio-Control 0/2)
- NESdev Wiki „User:Ben Boldt/YM2413 Patches“ und emu2413 (MIT, Copyright (C)
  2026 Mitsutaka Okazaki) für die 15 ROM-Instrumente, die drei Rhythmus-Patches
  und die OPLL-Operatortabellen

## 1. Game Gear Stereo (Runde 52)

Umsetzung in `systems/sms/Psg.js` und `systems/sms/Sms.js`:

- Jeder PSG-Kanal führt jetzt ein explizites Links/Rechts-Paar:
  `channelStereo(ch)` liefert die Route `{left,right}` (bool),
  `channelStereoGains(ch)` die Lautstärkepaar-Gains `{left,right}` vor dem
  nichtlinearen DAC, `channelStereoLevels(ch)` das tatsächliche Ausgangspaar
  nach dem DAC, `stereoGains()` alle vier Kanäle auf einmal.
- **Quelle:** Der GG-Stereo-Port `$06` ist laut SMS Power ein **Ein/Aus-Schalter
  pro Kanal und Seite**: Bits 0–3 schalten rechts, Bits 4–7 links, `1` =
  hörbar. Er ist kein Pegelsteller. Die Lautstärke jedes Kanals kommt weiter
  aus dem 4-Bit-Dämpfungsregister des SN76489 (2-dB-Schritte). Ein Kanal, der
  auf beiden Seiten hörbar ist, liefert also `{left: level, right: level}`; ist
  er nur links hörbar, `{left: level, right: 0}`. Unterschiedliche RMS-Werte
  links/rechts entstehen daher aus Kanalroute **plus** Kanal-Dämpfung.
- **SMS:** `stereo = 0xFF` (beide Seiten für alle Kanäle an). Jedes Paar ist
  symmetrisch `{left: x, right: x}`; `Sms.accumulateSamples()` nutzt für SMS
  unverändert den Mono-Pfad `sampleMono()`. Die bestehenden SMS-Tests bleiben
  unberührt.
- **GG:** `Sms.accumulateSamples()` nutzt den Stereopfad `sampleStereo()` und
  schreibt pro Frame ein `(left, right)`-Paar in den Sample-Puffer. Der
  lineare Mischer (`Summe/4`) und der einpolige 8-kHz-Tiefpass bleiben wie in
  Runde 51 dokumentierte **Modellwerte** (`PSG_ANALOG_MODEL`).
- **Test:** `tests/sms/round52-stereo.test.js` prüft die Paare direkt und misst
  `polycore-gg-demo.gg` (Stereo `$21`: Kanal 0 mit Volumen 0 rechts, Kanal 1
  mit Volumen 2 links) über ein volles Frame mit RMS je Seite. Gemessen:
  RMS links ≈ 0,203, RMS rechts ≈ 0,248, Verhältnis ≈ 0,82; SMS bleibt mono
  und symmetrisch.

## 2. SMS-FM (YM2413, optional)

Umsetzung in `systems/sms/Fm.js` (Klasse `Ym2413`, `YM2413_MODEL`) und
`systems/sms/Sms.js`.

**Schalter:** `new Sms(rom, { fmEnabled: true })` bzw.
`createSmsSystem(rom, { fmEnabled: true })` (Alias `fm: true`). Standard ist
`false`: Dann wird kein `fm`-Objekt angelegt, `$F0–$F2` verhalten sich wie
bisher (Lesen `$FF`), und der Save-State hat unverändert keinen `fm`-Schlüssel.
Bestehende Tests und Save-States bleiben dadurch unverändert.

**Ports und Register (Quelle):**

| Port | Richtung | Bedeutung |
| --- | --- | --- |
| `$F0` | schreiben | YM2413-Registeradresse (Latch) |
| `$F1` | schreiben | Daten für die zuletzt geschriebene Adresse |
| `$F2` | schreiben | Audio-Control: Bit 0 = FM an, Bit 1 = PSG stumm (nur japanischer SMS) |
| `$F2` | lesen | untere zwei Bits des zuletzt geschriebenen Werts (C-Sync-Zählerbits nicht modelliert) |

- **Neun FM-Kanäle:** Kanäle 0–8 mit je zwei Operatoren (Modulator + Carrier,
  18 Slots). Register `$00–$07` = User-Patch 0, `$10–$18` = F-Nummer niedrig,
  `$20–$28` = Sustain/Key/Block/F-Nummer hoch, `$30–$38` = Instrument
  (Bits 7–4) und Volume (Bits 3–0). Adress-Spiegel `$19–$1F`, `$29–$2F`,
  `$39–$3F` falten auf die Basisregister (Quelle: SMS Power/emu2413).
- **Instrumenten-ROM:** `YM2413_PATCH_ROM` enthält 19 Einträge à 8 Byte:
  Index 0 User-Patch, 1–15 die dokumentierten Melodie-Instrumente (Violin,
  Guitar, Piano, Flute, Clarinet, Oboe, Trumpet, Organ, Horn, Synthesizer,
  Harpsichord, Vibraphone, Synth Bass, Acoustic Bass, Electric Guitar),
  16–18 die festen Rhythmus-Patches (Bass Drum, HH/SD, Tom/Cym). Die Tabelle
  steht als Quelle in `Fm.js` und wird in
  `tests/sms/round52-fm.test.js` Byte für Byte geprüft.
- **Rhythmus-Modus:** Register `$0E` Bit 5 = 1 schaltet auf sechs melodische
  Kanäle (0–5) plus fünf Schlagzeugstimmen. Slots: BD = 12/13 (Kanal 7),
  HH = 14 (Modulator Kanal 8), SD = 15 (Carrier Kanal 8), TOM = 16 (Modulator
  Kanal 9), CYM = 17 (Carrier Kanal 9). Key-Bits in `$0E`: Bit 4 BD, Bit 3 SD,
  Bit 2 TOM, Bit 1 CYM, Bit 0 HH. Die hohen Nibbles von `$37`/`$38` sind im
  Rhythmus-Modus die Lautstärken von HH/TOM; die Kanäle 7–9 nutzen die
  empfohlenen F-Nummern (`$16=$20`, `$17=$50`, `$18=$C0`, `$26=$05`,
  `$27=$05`, `$28=$01`). Beim Verlassen des Rhythmus-Modus werden die
  Melodie-Patches aus den hohen Nibbles von `$36–$38` wiederhergestellt.
- **Synthese:** Zweioparator-OPLL mit Log-Sinus-/Exp-Tabelle, Feedback,
  Key-Level-Scaling, Key-Rate-Scaling, Hüllkurven (Attack/Decay/Sustain/
  Release/Damp), AM/PM-LFO, Halbwellen-Wellenform, Rausch-LFSR
  (`noise ^= 0x800200` bzw. Shift) und Short-Noise-Logik. Die Tabellen und
  Operatoren folgen emu2413 (Quelle, MIT); die Implementierung ist auf neun
  Kanäle und Rhythmus erweitert.

**Modellwerte (geschätzt, in `YM2413_MODEL` markiert):**

| Punkt | Status | Wert / Begründung |
| --- | --- | --- |
| Update-Rate | **Modellwert (abgeleitet)** | ein OPLL-Update pro 72 CPU-T-states, also ≈ 49.716 Hz bei NTSC (3.579.545 Hz) und ≈ 49.263 Hz bei PAL (3.546.893 Hz); MesenCE nutzt Master-Takt/72, die genaue Taktquelle des FM-Unit-Add-ons ist nicht separat dokumentiert |
| Host-Ausgabe | **Modellwert** | Zero-Order-Hold des letzten OPLL-Updates auf die Host-Samplerate; keine Sinc-/Bandbegrenzungs-Resampling-Stufe |
| Peilung/Mischung | **Modellwert** | Summe/8192, auf ±1 geklemmt; FM+PSG-Mischverstärkung 1,0; MesenCE nutzt einen eigenen Resampler und eine einstellbare FM-Lautstärke |
| PSG-Stummschaltung | **Modellwert** | `$F2` Bit 1 stummt den PSG nur bei `model === 'sms' && consoleRegion === 'jp'`; die Quellen beschreiben das nur für den japanischen SMS, nicht für Mark III/Export |
| Analogteil | **Modellwert (nicht modelliert)** | kein DAC, kein Rekonstruktionsfilter, kein externes FM/PSG-Mischungsnetzwerk; nur der digitale OPLL-Pfad |
| C-Sync-/Statusbits | **Modellwert** | `$F2` lesen liefert nur die zwei Audio-Control-Bits; die C-Sync-Zählerbits sind nicht modelliert |

**Test-ROM:** `tests/roms/sms/polycore-r52-sms-fm.sms`, erzeugt von
`scripts/round52-roms.js` (originales Homebrew, 32 KiB, Produktcode 5201).
Das ROM schreibt `$F2 = 3`, programmiert sechs melodische Kanäle mit
Instrumenten 3–8 (Piano, Flute, Clarinet, Oboe, Trumpet, Organ), schaltet
`$0E = $3F` (Rhythmus-Modus plus alle fünf Schlagzeug-Key-Bits) und setzt den
RAM-Marker `$52` auf `$C000`. Katalog in
`systems/sms/tools/round52-catalog.js` (Topic `audio`, DE/EN, Schlüsselwörter
`ym2413 opll rhythm instrument rom`). Der Default-/Frontend-Katalog bleibt bei
315 Einträgen; `npm run roms:check` zeigt mit `--include-round51
--include-round52` **342 Einträge** (116 NES, 83 GB, 31 SMS/GG, 112 PSX).

## 3. VDP: Zeilenkollision und Line-Interrupt-Timing (Runde 52)

**Statusflags (Quelle: SMS Power/msvdp-20021112.txt, MesenCE):**

- Bit 6 (Sprite-Overflow) wird gesetzt, sobald bei der Zeilenauswertung ein
  neunter Sprite auf dieser Zeile gefunden wird. Der neunte Sprite wird nicht
  gezeichnet. Transparente Sprites zählen bei der Auswertung mit (das Limit
  ist eine SAT-/Zeilenlimit-Regel), auch wenn sie später unsichtbar sind.
- Bit 5 (Sprite-Kollision) wird am ersten sichtbaren Dot gesetzt, an dem sich
  zwei **undurchsichtige** Sprite-Pixel überlappen. Transparente Pixel und
  Overlap mit dem Hintergrund lösen keine Kollision aus. Der niedriger
  priorisierte Sprite (höherer SAT-Index) liefert die Pixelfarbe; der
  Kollisionscheck läuft in Mode 4 und in den TMS-Modi 0/2/3.
- Beide Flags sind **latch**-end: Sie bleiben bis zum nächsten
  `readStatus()` gesetzt, auch über Zeilen und Frames ohne Ereignis hinweg.
  `readStatus()` löscht sie zusammen mit VBlank/HBlank/Line-Pending.

**Line-Interrupt-Timing (Quelle: SMS Official Docs, msvdp-20021112.txt,
SMS Power GGOfficialDocs; exakt im Kern gepinnt):**

- R10 wird während jeder Zeile außerhalb des aktiven Bereichs (VBlank) neu
  geladen; geschrieben wird nur der Reload-Wert, nicht der laufende Zähler.
- In den Zeilen `0..activeLines` (192/224/240) wird der Zähler am Zeilenanfang
  dekrementiert. Ist er am Zeilenanfang `0`, unterläuft er, wird mit R10 neu
  geladen und der Line-Pending-Flag wird **`LINE_IRQ_DELAY_DOTS = 316` Dots
  nach Zeilenbeginn** (Dot 316, nahe dem Zeilenende) gesetzt. Die IRQ-Leitung
  ist zusätzlich durch R0 Bit 4 (IE1) freigegeben.
- Erster Interrupt nach dem VBlank-Reload: Zeile `R10`. Nach jedem Underflow
  wird R10 geladen; der nächste Underflow kommt `R10 + 1` Zeilen später.
  Beispiel R10 = 15: Interrupts bei V-Zeilen 15, 31, 47, … (SMS Official Docs:
  „R10 = one less than the raster line“, Periode R10+1). Der Referenzlauf in
  `tests/sms/round52-vdp.test.js` pinnt für R10 = 40 die Ereignisse
  `(Zeile 40, 81, 122, 163)` pro Frame bei Dot 316 und für R10 = 0 den
  Underflow auf Zeile 0.
- `linePending` bleibt bis `readStatus()` gesetzt; R0 Bit 4 maskiert nur die
  IRQ-Leitung, nicht das Flag. Ein Schreiben von R10 mitten im Frame wirkt
  erst beim nächsten Reload/Underflow.

**Referenzlauf (Tests):** `tests/sms/round52-vdp.test.js` vergleicht einen
zeilenweisen Status-Trace mit einer unabhängigen Erwartungstabelle:
- Kollision nur in Zeilen 51–58 (zwei überlappende undurchsichtige Sprites),
- Overflow nur in Zeilen 101–108 (neun Sprites, der neunte wird verworfen),
- Zeilen 151–158 mit undurchsichtigem und transparentem Sprite: kein
  Kollisions- und kein Overflow-Flag,
- Latch-Test: bis nach Zeile 192 ohne `readStatus()` bleiben beide Flags
  gesetzt (`$60`), ein Statusread löscht sie.
Bestehende Runde-35/51-ROM- und Unit-Tests zu Overflow, Kollision und
Line-IRQ bleiben unverändert grün.

**Modellgrenzen:** Die Sprite-Auswertung erfolgt einmal pro Zeile (keine
Dot-genaue SAT-/VRAM-Stall-Konkurrenz), und die Dot-Position 316 ist die im
Kern seit Runde 5 gepinnte Konstante; die genaue Die-Position innerhalb der
H-Blank-Zeit ist nicht vermessen. Mid-Frame-Umschaltungen von Modusbits
bleiben wie in Runde 51 dokumentiert ein Modell (Rest der Zeile wird
geblankt, neuer Modus ab nächster Zeile).

## 4. NES (Runde 52)

Keine Änderungen an `systems/nes/`. Der MMC5-Rest bleibt wie in
`systems/nes/HANDOFF.md` und `systems/nes/Mapper5.js` beschrieben: Digitale
Pulse-/PCM-/ExRAM-/IRQ-Pfade sind implementiert und getestet; das analoge
MMC5-Boardnetz (`MMC5_AUDIO_ANALOG`) wird weiterhin **nicht** simuliert, und
es gibt keine neue Analog-Board-Simulation in dieser Runde.

## 5. Tests und Katalog (Runde 52)

Neu: `tests/sms/round52-fm.test.js` (5 Tests), `tests/sms/round52-stereo.test.js`
(2 Tests), `tests/sms/round52-vdp.test.js` (2 Tests), also **9 neue Tests**.
SMS/GG-Suite: **158/158 grün** (vorher 149). NES-Suite unverändert **665/665**.
Root `npm test`: **1657/1657** im Alleinlauf. `statecheck.js tests/roms`:
**147/147 OK** (116 NES + 31 SMS/GG); GB-Statecheck `tests/roms/gb` bleibt
**83/83 OK**. `npm run roms:check`: **342 Dateien = 342 Einträge** (116 NES,
83 GB, 31 SMS/GG, 112 PSX), 0 fehlend, 0 überzählig.


## 6. Runde 54: Display-off-Flags, VINT-Auszeit und GG-PAL-Takt

**Test-ROMs + Golden-Hashes (nur `build/roms/`, Generator
`scripts/round54-roms.js`, FNV-1a-32 über den Framebuffer, Frame 5):**

| ROM | Kernaussage | Golden-Hash |
| --- | --- | --- |
| `polycore-r54-sms-overflow-off.sms` | Anzeige aus (R1 Bit 6 = 0), 9 Sprites auf einer Zeile → Overflow-Bit 6 gesetzt; Status `$C0` im IRQ | `74a9ee45` |
| `polycore-r54-sms-nocollision-off.sms` | Anzeige aus, 2 überlappende undurchsichtige Sprites → Kollisions-Bit 5 bleibt aus; Status `$80` | `74a9ee45` |
| `polycore-r54-sms-vint-off.sms` | Anzeige aus, R1 = `$20` (Frame-IRQ an): VINT-Flag `$80` wird gesetzt und der IRQ-Handler läuft („VDP-Interrupt-Auszeit“) | `74a9ee45` |
| `polycore-r54-gg-pal-clock.gg` | GG PAL: Port `$00` Bit 5 = 1, sichtbare PAL-Markierung (Tile 2 grün), 160×144-Crop | `f3303e45` |

Jedes ROM zeigt das Ergebnis als sichtbare Kachel (Tile 2 = grün bei
gesetztem/erwartetem Flag, Tile 3 = blau/weiß bei Abweichung); der Hash pinnt
das Ergebnisbild. GG NTSC mit demselben ROM zeigt Tile 3 (`5c03cbc5`).

**Quellen und Verhalten:** MesenCE `SmsVdp.cpp`, MAME `315_5124.cpp` und
SmsVdpTest/FluBBaOfWard: Sprite-Overflow wird auch bei Anzeige aus ausgewertet
(R1 Bit 6 maskiert nur die Pixelausgabe, nicht die Zeilenauswertung);
Kollision wird bei Anzeige aus nicht gesetzt (Sprite-/Pixelauswertung liefert
Backdrop, keine Kollision); das Frame-Interrupt-Flag wird weiterhin auf Zeile
`activeLines` (192/224/240) gesetzt und die IRQ-Leitung nur durch R1 Bit 5
freigegeben, unabhängig von der Anzeige. Die Runde-54-Tests pinnen zusätzlich
direkt am `Vdp`: Overflow bei Anzeige aus, keine Kollision bei Anzeige aus,
Kollision bei Anzeige an mit denselben Sprites, `framePending`/`irqPending`
auf Zeile 192 bei Anzeige aus.

**GG-PAL-Takt (korrigiert):** Das Sega *Game Gear Hardware Reference Manual*
nennt als CPU-Takt fest **3.579545 MHz** (32.215905-MHz-Kristall in allen
Regionen); nur der VDP schaltet im PAL-Modus auf 313 Zeilen. `Sms.cpuClock`
ist jetzt `GG_CPU_CLOCK = CPU_CLOCK_NTSC = 3579545` für `model: 'gg'` in
beiden Regionen; SMS PAL bleibt bei `CPU_CLOCK_PAL = 3546893`. Daraus folgt
bei 342 Dots/Zeile: GG PAL ≈ 50,16 Hz (71364 CPU-Zyklen/Frame), SMS PAL
≈ 49,70 Hz; GG NTSC ≈ 59,92 Hz. Die frühere modellübergreifende
PAL-Zuweisung an GG war falsch.

**Bewusst Modellwert:** Die GG-PAL-Bildrate 50,16 Hz ist aus festem
3.579545-MHz-Takt und 313 Zeilen abgeleitet (kein eigener PAL-Kristall wie
beim SMS); die genaue LCD-Bildwiederholrate im PAL-Modus ist nicht vermessen.
Linien-IRQ-Dot 316, die Sprite-Auswertung einmal pro Zeile und das Setzen des
VINT-Flags am Zeilenbeginn von Zeile `activeLines` bleiben die aus Runde 52
dokumentierten Kernmodellwerte (kein Dot-316-VINT im Kern).


## 7. Runde 55: GG-Kollision außerhalb des Crops, Zeilenlimit, Crop-Grenzen

**Korrigiertes Verhalten:** `Vdp.renderDot` wertet das volle 256x192-Feld aus; `plotPixel` beschneidet nur die Ausgabe auf 160x144. Zuvor brach `renderDot` für GG vor `pixelIndex` ab, sodass Kollisionen außerhalb des sichtbaren Fensters (x<48, x>=208, y<24, y>=168) nicht gesetzt wurden, `renderLine` aber schon. Jetzt sind beide Pfade gleich. Das bleibt eine Modellentscheidung zugunsten des VDP-Pfads: die LCD-Ausgabe ist beschnitten, die VDP-Kollision zählt auf dem gesamten aktiven Feld.

**Golden-Test:** `polycore-r55-sms-collision-limit.sms` (Generator `scripts/round55-roms.js`, nur `build/roms/`) zeigt neun Sprites auf Zeile 33, zwei davon überlappend, Display an. Der VINT-Handler liest Status `$E0` (VBlank, Overflow, Kollision), Tile 2 gruen. Golden-Hash FNV-1a-32 über den Framebuffer bei Frame 5: `74a9ee45` (stabil ab Frame 4). Direkte VDP-Tests pinnen: 8 Sprites setzen kein Overflow, 9. Sprite setzt Overflow beim Zeilenstart (Dot 0), Kollision erst am ersten überlappenden Pixel x=80 (Dot 80). Der bestehende GG-Golden-Hash `1bdd6291` (`polycore-r51-gg-graphics2.gg`) bleibt unverändert.

**GG-Crop:** Fensterursprung bleibt x=48, y=24 bei Größe 160x144 (Quelle 256x192). Grenztests: x=48/y=24 landet auf 0,0, x=207/y=167 auf 159,143, Quelle y=23 und y=168 schreiben nicht in den Framebuffer.


## 8. Runde 56: Kollisionspaar, exakter Line-IRQ-Delay, GG-Stereo

**Kollisionspaar (`Vdp.js`):** Beim ersten Kollisionsereignis speichert
`recordCollision(first, second, y, x)` zusätzlich `collisionPair = {first,
second, line, dot}` (SAT-Indizes des ersten und zweiten undurchsichtigen
Sprites in Auswertungsreihenfolge, Zeile und Pixelspalte). Mode-4- und
TMS-Sprite-Pfade tracken den ersten Index und reichen `y` durch;
`lineSprites` tragen `index`. `readStatus()` liefert das Flag und löscht Flag
und Paar; `saveState`/`loadState` speichern das Paar (auch in
`applySmsPostBiosState`/`applyGgPowerOnState` zurückgesetzt).

**Line-IRQ:** Der Delay von `LINE_IRQ_DELAY_DOTS = 316` Master-Dots ab
Zeilenbeginn ist jetzt exakt gepinnt: `tests/sms/round56.test.js` prüft, dass
nach 315 Dots `linePending`/`irqPending` noch aus sind und das 316. Dot
(Abschluss von Dot 315) den Pending-Flag setzt, inklusive Save/Load bei
Countdown 1.

**GG-Stereo:** Port `$06` (`$21`: Kanal 0 rechts, Kanal 1 links) wird
geschrieben, zurückgelesen und im laufenden ROM mit RMS je Seite geprüft
(rechts lauter als links wegen Volumen 0 vs. 4); `psg.stereo` liegt im
Save-State.

**Test-ROMs (nur `build/roms/`, Generator `scripts/round56-roms.js`,
FNV-1a-32 Framebuffer Frame 5):**

| ROM | Aussage | Golden-Hash |
| --- | --- | --- |
| `polycore-r56-sms-collision-pair.sms` | Sprites 2 und 5 überlappen auf Zeile 33 bei x=84; Status `$A0` (VBlank + Kollision, Overflow aus), Paar `2/5/33/84`, Tile 2 grün | `74a9ee45` |
| `polycore-r56-gg-stereo.gg` | GG-Stereo `$21`, Port-`$06`-Readback, Kanal 0 rechts/Kanal 1 links, L/R-RMS, Tile 2 grün | `c8d6e445` |

Der Kollisions-ROM-Hash entspricht `74a9ee45`, weil das sichtbare Bild wie
beim R55-Kollisions-ROM aus grünem Tile 2 oben links auf rotem Tile-1-Hintergrund
besteht; das Verhalten (Paar, Status, Overflow aus) ist neu geprüft. Die
bestehenden GG-Golden-Hashes bleiben unverändert.

**Tests/Statecheck:** `tests/sms/round56.test.js` (6 Tests) deckt
Kollisions-ROM, Mode-4-/TMS-Paar, `readStatus`-Löschen, Pair-Save/Load,
316-Dot-Trace, GG-Stereo-ROM+Audio+Save-State und den Statecheck beider neuen
SMS/GG-ROMs ab.
