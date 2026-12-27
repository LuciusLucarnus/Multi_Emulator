# SMS / Game Gear – HANDOFF (Runde 51)

Stand: Runde 51, `main` nach NES R50. Kern: `systems/sms/`.

## 1. VDP: TMS9918-Modi 0–3 (Runde 51)

Quellen:
- SMS Power, *Modes* (`http://www.smspower.org/Development/Modes`): Tabelle der
  Mode-Bits M4/M3/M2/M1, Mode 0 Text, Mode 1 Graphics I, Mode 2 Graphics II,
  Mode 3 Multicolor; ausdrücklich **kein Scrolling** in den Modi 0–3, Scrolling
  ist eine Mode-4-Eigenschaft (R8 pro Zeile, R9 vertikal).
- TI TMS9918A Data Manual: Textzeichen 6×8, die beiden niederwertigen Bits jedes
  Pattern-Bytes werden ignoriert (Bits 7..2 werden gezeichnet).
- MesenCE `Core/SMS/SmsVdp.cpp` (`LoadBgTilesSg*`, `LoadSpriteTilesSg`): Adress-
  masken, Multicolor-Blockzeile `(y/8 & 3)*2 + (y/4 & 1)`, Sprites in Graphics I/II
  und Multicolor, 4 Sprites pro Zeile, 8×8/16×16, Zoom-Bit R1.0.

Umgesetzt in `systems/sms/Vdp.js`:

| Modus | Bits | Name-/Pattern-/Farbtabelle | Sprites | Scroll |
| --- | --- | --- | --- | --- |
| 0 Graphics I | M4=0,M3=0,M2=0,M1=0 | Name 32×24, Pattern $0000/… (R4), Farbe 64 B (`colorBase + name>>3`), 2 Farben pro Tile-Gruppe | 32, 4/Zeile, 8×8/16×16, Zoom, Early Clock | R8/R9 ignoriert |
| 1 Text | M1=1 | Name 40×24, Pattern 6×8 (Bits 7..2), Farbe global aus R7 (high = fg, low = backdrop), 8-px-Ränder | keine | R8/R9 ignoriert |
| 2 Graphics II | M2=1 | Name 32×24, je 3 Bänke à $800 für Pattern und Farbe (Gruppe = Tile-Zeile>>3), Farbe pro Zeile | wie Mode 0 | R8/R9 ignoriert |
| 3 Multicolor | M3=1 | Name 32×24, Pattern 8 B/Name, 4×4-Blöcke (Nibble high links, low rechts), 0 = backdrop | wie Mode 0, 4/Zeile | R8/R9 ignoriert |

Blank-Zeilen/Blanking: R1 Bit 6 aus liefert in allen Modi die Backdrop-Farbe
(16 + R7 low nibble); der Scroll/Blank-Test-ROM schaltet die Anzeige per
Line-IRQ für volle Frames ab und prüft einen uniformen Backdrop-Frame.

Golden-Hashes (FNV-1a 32-Bit über den Framebuffer, siehe
`tests/sms/round51-video.test.js`):

| ROM | Frame | Hash |
| --- | --- | --- |
| `polycore-r51-sms-graphics1.sms` | 5 | `4f35a936` |
| `polycore-r51-sms-text.sms` | 5 | `aeb79b90` |
| `polycore-r51-sms-graphics2.sms` | 5 | `ffa1f607` |
| `polycore-r51-sms-multicolor.sms` | 5 | `8fa44845` |
| `polycore-r51-sms-tms-sprites.sms` | 5 | `97d69059` |
| `polycore-r51-gg-graphics2.gg` | 5 | `1bdd6291` (160×144 GG-Crop) |
| `polycore-r51-sms-scroll-blank.sms` | 3 / 4 | `f70fcbc5` (Scrollbild) / `9b741dc5` (Blank-Frame, uniform Backdrop) |

Die Frame-Nummern beziehen sich auf `runFrame()` ab Reset (Frame 3 = dritter
Aufruf). Die Mode-ROMs sind ab Frame 4 stabil; der Scroll/Blank-ROM wiederholt
sein Scrollbild ab Frame 6 identisch.

Offene Modellgrenzen Video:
- Undokumentierte Mode-Bit-Kombinationen (z. B. M1+M2, M2+M3) werden wie
  bisher als höchste gesetzte Mode-Stufe behandelt, nicht als eigene Hardware-
  Zustände modelliert.
- TMS-Sprite-Y-Wraparound folgt der bestehenden Core-Konvention `top = Y+1`
  (bestehende Tests pinnen Y=0 → Zeile 1); der 16×16-/Zoom-Fall ist über
  Test-ROM und Unit-Test abgedeckt.
- Die TMS-Sprite-Sprite-Kollision setzt weiterhin das Kollisionsflag (erste
  Deckung zählt, zweite deckende Pixelfarbe setzt Flag), wie in Runde 5 gepinnt.

## 2. PSG: Analog-Audit (Runde 51)

Quellen:
- SMS Power, *SN76489* (`Development/SN76489`): 16-stufige Dämpfungstabelle
  (2 dB/Schritt), Game-Gear-Stereo-Bits (0–3 rechts, 4–7 links, 1 = hörbar).
- MAME `sn76496.c` / Maxim SN76489-Datenblatt: Dämpfungstabelle und Stereo-
  Routing bestätigt; keine SMS/GG-spezifische analoge Ausgangsmessung.

Im Code (`systems/sms/Psg.js`) als `PSG_ANALOG_MODEL` exportiert:

| Punkt | Status | Wert / Begründung |
| --- | --- | --- |
| Dämpfungstabelle pro Kanal | **Quelle** | exakt `ATTENUATION_TABLE = [32767, 26028, 20675, 16422, 13045, 10362, 8231, 6568, 5193, 4125, 3277, 2603, 2067, 1642, 1304, 0]` (SMS Power) |
| GG-Stereoausgang | **Quelle** | Bits 0–3 = rechts, Bits 4–7 = links; SMS-Mono nutzt Maske `0xFF` (SMS Power) |
| Mischung | **Modellwert** | Summe der vier Kanalpegel / 4 (Headroom); kein gemessenes SMS/GG-Mischernetzwerk in den Sega-Dokumenten |
| Nichtlinearer DAC pro Kanal | **Modellwert** | `dacCurve(v) = v*(1.5 - 0.5*v^3)` für `|v|<=1`, sonst ±1; SN76489 ist nichtlinear, aber es gibt keine öffentliche SMS/GG-Messkurve |
| Tiefpass | **Modellwert** | einpoliger Tiefpass, Default 8000 Hz (`filterAlpha = 1 - exp(-2π·fc/fs)`); der SMS/GG-Ausgangsfilter ist extern und nicht spezifiziert |
| GG-Lautstärke | **Modellwert** | zusätzliche Dämpfungsstufe 0..15 auf jeden Kanal (Host-/Lautsprecherpfad), keine Sega-Vorgabe |

Die Tests in `tests/sms/round51-psg.test.js` pinnen Tabelle, Mischung, Filter-
alpha, `dacCurve`-Eigenschaften und das Stereo-Bitlayout. Die bestehenden
Runde-5-PSG-Tests bleiben unverändert grün.

## 3. Test-ROMs und Katalog

Generator: `scripts/round51-roms.js` (originale Homebrew-ROMs, keine fremden
Daten). 7 SMS/GG-ROMs in `tests/roms/sms/`, Katalog in
`systems/sms/tools/round51-catalog.js`; angehängt von
`scripts/check-rom-catalog.mjs` nur mit `includeRound51: true` (Standard- und
Frontend-Check bleiben bei 315/331, CLI `npm run roms:check` zeigt 341 Einträge:
116 NES, 83 GB, 30 SMS/GG, 112 PSX).
