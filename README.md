# PolyCore

PolyCore ist ein quelloffener Multi-Konsolen-Emulator: ein Projekt, ein Frontend, so viele Systeme wie möglich. Jeder Systemkern wird selbst gebaut, getestet und dokumentiert – von NES, Game Boy und PlayStation 1 über Nintendo 64, Dreamcast und PlayStation 2 bis hin zu GameCube, Wii, Xbox 360 und PlayStation 3. Schritt für Schritt, von leicht nach schwer.

Rein legal: keine ROMs, keine BIOS-Dateien, keine Firmware und keine Schlüssel im Repository.

## Ziel

PolyCore vereint klassische und moderne Spielkonsolen in einer einzigen, sauberen Anwendung. Die Kerne sind unabhängig vom Frontend aufgebaut, teilen sich aber eine gemeinsame Basis für Speicherbus, Timer, Cartridge-Laden, Save-States und Debugger. So kann ein neues System später als eigener Ordner unter `systems/` entstehen, ohne das Frontend neu zu schreiben.

## Systeme (Roadmap)

**Phase 1, klassisch**

- NES – **Runde 3 fertig** (siehe Status)
- Game Boy / Game Boy Color – **Runde 9 fertig** (echter WASM-Kern, DMG/CGB, MBC1/MBC2/MBC3/MBC5/MBC1M, HuC1, HuC3, MMM01, TAMA5, MBC7, Camera, SGB, Rumble, IR, Save-State v5, Debugger; siehe Status)
- Master System / Game Gear – **Runde 8 fertig** (eigener JS-Kern, im Frontend registriert, Debugger-Tabs; siehe Status)
- SNES
- Game Boy Advance

**Phase 2, 32/64 bit**

- PlayStation 1
- Sega Mega Drive
- Nintendo 64
- Sega Saturn
- Dreamcast

**Phase 3, 6. Generation**

- PlayStation 2
- GameCube
- Xbox

**Phase 4, HD-Ära**

- PSP
- Nintendo DS
- Wii
- PlayStation 3
- Xbox 360

**Phase 5, Forschung**

- Xbox One / Series
- PlayStation 4 / 5
- Nintendo Switch

Reihenfolge und Umfang können sich ändern. Jeder Kern kommt erst in die Liste der fertigen Systeme, wenn seine Tests laufen.

## Status – Runde 9 (Game Boy: SGB, Rumble, IR, neue Mapper, MBC7, Camera & Save-State v5)

Der Game-Boy-Kern aus `freebuff/gb-core` (Runde 8 `68ba1a1` und Runde 9 `e171f15`) ist nach `main` gemergt (Merge `886bf8a`); der SMS-/GG-Stand bleibt unverändert. Runde 8 bringt Super Game Boy (PAL-Set, 20×18-Attribute, MASK_EN, Sound/Commands, SGB-Boot-Handshake), MBC5-Rumble, den GBC-IR-Port (FF56) mit Sender/Empfänger, die STOP-Wartezeit und MBC1M-Multicarts; Runde 9 ergänzt HuC1, HuC3, MMM01, TAMA5, den vollständigen MBC7 (Beschleunigungssensor, 93C56-EEPROM, Rumble, Latch) und die Game Boy Camera (Register, Capture-Timing, Mock-Bild). Der Save-State ist jetzt Version 5 und enthält zusätzlich STOP-Zustand, SGB-Shade-Puffer, IR-Zustand, MBC7-EEPROM/Sensor-Latch, Camera-Register/Capture-Zähler sowie HuC1/HuC3/MMM01/TAMA5-Zustand.

**Adapter:** `gb-adapter.js` kennt die Mapper 0–11 inklusive MBC1M (`mbc1m`, `mbc1Multicart`), HuC1, HuC3, MMM01, TAMA5, MBC7 und Game Boy Camera – kein `Unknown (N)` mehr für diese Cartridges. Neu sind die Option `sgb: true`, `setAccelerometer(x, y)` für den MBC7-Sensor, ein interner Camera-Callback (deterministisches 128×112-Mockbild, 4 Stufen), die Debug-Wörter `[9]`–`[11]` sowie der PGB5-Parser (Version 5, PPU-Base `847 + RAM-Größe`, PPU 132226 Byte, SGB-Shade-Puffer und Camera-Block). Alte Save-States mit Version 1–4 werden vor dem Kernaufruf mit klarer Meldung abgelehnt (`Game Boy save-state version N is no longer supported (current version 5). The slot was left unchanged.`).

**Debugger „System“:** neue Zeilen für Rumble-Ausgabe (MBC5 und MBC7), SGB-Status mit PAL-Set, Attributen und MASK_EN, IR-Port FF56 mit Sender/Empfänger (plus HuC1/HuC3-IR), MBC7-Sensor X/Y und EEPROM-Zustand sowie Camera (Capture-Status, Register, Mock-Bild als Canvas). Die Werte kommen aus den Debug-Wörtern und den neuen Gettern.

**`gb-test.html`:** Knöpfe für `sgb_test.gb`, `rumble_test.gb`, `ir_test.gb`, `stop_test.gb`, `mbc1m_test.gb`, `huc1_test.gb`, `huc3_test.gb`, `mmm01_test.gb`, `tama5_test.gb`, `mbc7_test.gb` und `camera_test.gb` sowie ein sichtbarer Schalter „Rumble output“ (Host-Vibration nur bei aktivem Schalter, Statusanzeige im Testfeld).

Tests: 425 Tests im Root-Lauf (inkl. 17 neuer GB-Kern-Tests aus Runde 8/9), 219 Frontend-/Debugger-Tests, alle grün. `npm run build`: 128 Dateien, 14327.8 KiB. Browser-Prüfung mit Screenshots unter `out/round9-*.png` (GB-Demo mit System-Tab, MBC7 mit Sensor/EEPROM, Camera mit Registern und Mock-Bild, `gb-test.html` mit Test-ROM-Knöpfen und Rumble-Schalter).

## Status – Runde 8 (SMS/GG im Frontend: Adapter, Debugger-Tabs, Tests)

Runde 8 macht den SMS-/GG-Kern aus `systems/sms/` (Merge `c6e9293`) in der App nutzbar. `frontend/src/sms-adapter.js` übersetzt zwischen Frontend-Schnittstelle und Kern: Modell-Option `sms`/`gg` (sonst entscheidet der Sega-Header, dann das System), Laden von `.sms`/`.gg` inklusive 512-Byte-Copier-Header, Frame-Takt über `Sms.step()` mit Breakpoints, Eingabe (Steuerkreuz, `X` = Taste 1, `Z` = Taste 2, `Enter` = Pause bei SMS bzw. Start bei GG mit NMI-Flanke), Framebuffer (256×192 bzw. 160×144), Audio (SMS mono, GG-Stereo im Adapter zu Mono gemittelt) und Save-States über den Kern. Fremde Formate (NES, GB/GBC, Mega Drive) werden vor dem Kern mit klarer Meldung abgelehnt; leere oder zu kleine Dateien ebenso. Der Save-State ist ein versionierter Umschlag (`format: 'polycore-sms-state'`, `version: 1`, `model`, ROM-Hash, `core: Sms.saveState()`) und wird vor dem Kernaufruf auf Format, Version, Modell und Array-Längen geprüft. Z80-`HALT` gilt nicht als angehaltener Emulator: `isHalted()` bleibt `false`, der Snapshot liefert `z80Halted` und den Interrupt-Block.

`systems.js` führt SMS und GG getrennt (256×192/`.sms` und 160×144/`.gg`, 20 Systeme); `core-registry.js` registriert beide als echte Kerne, und die Startseite lädt die Demo-ROMs `polycore-sms-demo.sms` bzw. `polycore-gg-demo.gg`. Nach dem Laden gleicht die App das System an das erkannte Modell an.

Der Debugger erweitert den Abschnitt „PPU Graphics“ um eine dritte Tab-Leiste für SMS/GG: **VRAM** (16 KiB in 256-Byte-Seiten mit Prev/Next), **CRAM** (32 Farben mit SMS-6-Bit-/GG-12-Bit-Dekodierung und RGB-Hex), **Sprites** (Mode-4-64-Einträge bzw. TMS-32-Einträge mit Y/X/Tile/Größe/Zoom/Flags), **Registers** (R0–R10 ausgewertet), **Line IRQ** (R0.4/R10, Zähler, Pending, VBlank, Statusflags, IRQ-Leitung), **Scroll** (R8/R9, Latch, H-/V-Sperre, Name-Table-Basis), **PSG** (4 Kanäle mit Periode, Dämpfung in dB, Ausgabepegel, LFSR, GG-Stereo, Latch) und **Z80** (Haupt-/Alternativregister, Flags S/Z/H/PV/N/C, Paare BC/DE/HL/IX/IY, IM, IFF1/IFF2, HALT, I/R, Zyklen). Die Registeransicht des Debuggers beherrscht dafür `arch: 'z80'`. Alle Helfer sind DOM-frei in `debugger/src/sms-graphics.js`, der kompakte Z80-Disassembler (Main, CB, ED, DD/FD, DDCB/FDCB) liegt in `frontend/src/sms-disasm.js`. Die Schnittstelle ist in `frontend/src/core-interface.md` §9 dokumentiert.

Tests: 17 neue Tests (`frontend/tests/sms-adapter.test.mjs`, `debugger/tests/sms-graphics.test.mjs`) plus Anpassungen an 20 Systeme und `.gg`; **407 Tests im Root-Lauf, 201 Frontend-/Debugger-Tests, alle grün**. `npm run build`: 115 Dateien, 10954.9 KiB. Browser-Prüfung mit Screenshots unter `out/round8-*.png` (SMS- und GG-Demo, Tasteneingabe, alle Debugger-Tabs).

## SMS-/Game-Gear-Kern (Runde 3, Details)

Runde 3 ergänzt den zweiten echten Systemkern: `systems/sms/` ist ein gemeinsamer Kern für Sega Master System und Game Gear in reinem JavaScript (ES-Module, keine Abhängigkeiten, kein Boot-ROM). `frontend/`, `debugger/`, `core/` und `systems/gb/` blieben in Runde 3 unverändert; Runde 8 hat den Kern im Frontend und Debugger angebunden (siehe oben).

- **Z80-CPU (`Z80.js`)**: vollständiger dokumentierter Befehlssatz inklusive CB-, DD/FD-, ED- und DDCB/FDCB-Präfixen, allen Flags (S, Z, H, P/V, N, C; DAA, 16-Bit-ADC/SBC, Blockbefehle, Rotations-/Bitbefehle), T-State-Zyklen pro Befehl, IX/IY-Adressierung mit Displacement, HALT, EI-Verzögerung, NMI, IRQ in IM 0/1/2, RETI/RETN sowie den üblichen undokumentierten IXH/IXL-Formen.
- **VDP (`Vdp.js`)**: Mode 4 (SMS/GG) sowie die TMS-ähnlichen Modi 0 (Graphics I), 1 (Text 40×24 … 240×192), 2 (Graphics II) und 3 (Multicolor); 16 KiB VRAM, 32 Farben in zwei 16-Farben-Paletten (CRAM 0–15 Hintergrund, 16–31 Sprites; das CPT-Bit im Name-Table-Eintrag wählt für Hintergrund-Tiles zwischen beiden; SMS 6-Bit-`%00BBGGRR`, Game Gear 12-Bit in 64 CRAM-Bytes), Backdrop aus R7. Mode 4 mit 8×8- und 8×16-Sprites, 2×-Zoom, H-/V-Flip, Early-Clock, Sprite-Tile-Bit 8 über R6, Priorität (BG-Priority-Bit), linke 8 Pixel ausblendbar, 8-Sprite-Limit pro Zeile (9. Sprite setzt Overflow) und 64-Sprite-SAT mit `$D0`-Terminator (im 192-Zeilen-Modus); TMS-Modi mit 32 Sprites und 4-Sprite-Limit pro Zeile. Kollisions- und Overflow-Flags werden beim Lesen des Statusports gelöscht. Scroll-Register R8/R9 inklusive Frame-Latch für R9, HScroll-Sperre für Zeilen 0–1 und VScroll-Sperre für Spalten 24–31. Line-Interrupt mit R10-Zähler, Reload außerhalb der aktiven Zeilen und Pending-Flag; VBlank-/Frame-Interrupt bei Zeile 192 (IRQ über R1); NMI kommt hardwaregerecht von Pause (SMS) bzw. Start (GG). V/H-Counter über `$7E`/`$7F`. Framebuffer: SMS 256×192, Game Gear 160×144 (Ausschnitt x=48, y=24). Timing: 342 Dots/Zeile, 228 CPU-Zyklen/Zeile, 262 Zeilen NTSC (313 PAL-Option), 59.736 CPU-Zyklen pro NTSC-Frame, CPU-Takt 3.579545 MHz.
- **PSG (`Psg.js`)**: SN76489 mit drei Rechteckkanälen (10-Bit-Tonregister, Periode 0/1 als DC-Pegel) und 16-Bit-LFSR-Rauschkanal (White-Noise-Taps 0&3, Periodic-Modus, Raten `$10/$20/$40` oder Tone-2-Periode, LFSR-Reset bei Noise-Write), Latch-/Datenprotokoll und exakter 16-stufiger Dämpfungstabelle. Hardware hat **keine ADSR-Hüllkurven**; die „Hüllkurve“ ist die 4-Bit-Lautstärkeabschwächung pro Kanal (0 = voll … 15 = stumm), die Software in 16 Stufen schreiben kann. Game-Gear-Stereo-Register (`$06`, Bits 0–3 rechts, 4–7 links) mit getrenntem Links-/Rechts-Mix. Abtastung mit konfigurierbarer Sample-Rate (Standard 44100 Hz), mono für SMS, stereo-interleaved für GG.
- **Sega-Memory-Mapper (`Mapper.js`)**: Register `$FFFC`–`$FFFF` (ROM-Write-Enable, Cartridge-RAM-Enable, RAM-Bank, Bank-Shift, drei 16-KiB-ROM-Bänke für Slots 0/1/2; erste 1 KiB von Slot 0 bleibt fest auf Bank 0), 8 KiB System-RAM gespiegelt unter `$C000`–`$FFFF`, 2×8 KiB Cartridge-RAM in Slot 2 bei gesetztem Enable-Bit. Kleine ROMs werden modulo ihrer Größe gemappt.
- **System (`Sms.js`)**: ein Kern für beide Modelle über die Option `model: 'sms' | 'gg'` (oder automatisch aus dem Cartridge-Header); Größen 256×192 bzw. 160×144. Speicherkarte `$0000–$BFFF` ROM/Mapper, `$C000–$FFFF` RAM; I/O-Dekodierung über das niedrige Portbyte inklusive Spiegelung: `$3E`/`$3F` Memory-/I/O-Control, `$40–$7F` PSG-Schreiben bzw. V/H-Counter-Lesen, `$80–$BF` VDP-Daten/-Control, `$C0–$FF` Controller (`$DC`/`$DD`, aktive-low, Spieler 1 und 2). Game-Gear-Register `$00–$06`: Start-Taste (Bit 7 aktiv low), Region/NTSC-Bits und Stereo `$06`. Pause (SMS) und Start (GG) lösen NMI mit Flankenerkennung aus und werden im NMI-Handler des jeweiligen Spiels bedient. Sauberer Reset ohne Boot-ROM (PC=0, VDP/PSG/Mapper im Reset-Zustand).
- **ROM-Parser**: `.sms`/`.gg` roh, optionales 512-Byte-Copier-Header wird entfernt; Sega-Header `TMR SEGA` bei `$7FF0` mit Prüfsumme, Produktcode (BCD), Version, Region (SMS/GG, Japan/Export) und Größenangabe; Modell- und Region-Option überschreibbar.
- **Save-States**: `saveState()`/`loadState()` erfassen den ganzen Kern (CPU inklusive Alternate-Registern, IFF, IM, HALT/EI-Verzögerung und Zyklen; VDP inklusive VRAM, CRAM, Register, Latch, Adress-/Codelogik, Zähler, Scroll-Latch, IRQ-/Statusflags, Timing und Framebuffer; PSG inklusive Kanälen, LFSR, Stereo und Takt-Akkumulator; Mapper inklusive RAM und Cartridge-RAM; Sample-Puffer, Sample-Akkumulator, Eingaben und GG-Register). Der Snapshot ist JSON-serialisierbar.
- **Demo-ROMs und Generator**: eigene, selbst erzeugte 32-KiB-ROMs ohne fremde Daten (Generator `scripts/make-sms-roms.js` mit eigenem Mini-Z80-Assembler `scripts/asmz80.js`, `npm run roms:sms`):
  - `tests/roms/polycore-sms-demo.sms` – Sega-Header (Region SMS Export), Mode 4, Hintergrund aus blauen und rot-weiß karierten Tiles, VBlank-IRQ mit automatischem Scrollen (R8) und variierender PSG-Tonhöhe, zwei 8×8-Sprites (Spieler-Sprite per Steuerkreuz bewegbar, zweites Sprite wandert automatisch), Pause-NMI-Zähler.
  - `tests/roms/polycore-gg-demo.gg` – gleiches Demo für Game Gear (Region GG Export), 160×144-Ausschnitt, Stereo-Register `$06` (Kanal 0 rechts, Kanal 1 links), Start-Taste über Port `$00` und Start-NMI.
- **Tests**: 46 neue Tests unter `tests/sms/` (Z80-Befehle/Flags/Zyklen, VDP-Timing/-Bild/Sprites/IRQs, PSG, Mapper, System-I/O, Game-Gear-Modus, Save-State-Roundtrip, Demo-ROMs); zusammen mit den bestehenden Tests **407 Tests im Root-Lauf, alle grün**.

### Was noch nicht (oder nur eingeschränkt) funktioniert (SMS/GG)

- **Hardware-Realität statt Wunschliste**: Der SMS-/GG-VDP hat 32 Farben in zwei 16-Farben-Paletten (nicht vier unabhängige Paletten); umgesetzt ist die echte Aufteilung mit CPT-Umschaltung. VBlank löst wie auf echter Hardware einen IRQ aus, NMI kommt von Pause/Start. Der SN76489 hat keine ADSR-Hüllkurven, sondern die 16-stufige Dämpfungstabelle.
- **VDP**: Die TMS-Modi 0–3 sind funktional, aber ohne exotische Glitches, ohne 224-/240-Zeilen-Modi (SMS2/GG) und ohne die SMS1-Masken-/Zoom-Bugs; in Mode 3 wird das vereinfachte 2-Byte-pro-Tile-Layout verwendet. Die Darstellung ist scanline-basiert (Rendering am Zeilenende), nicht dot-genau; Mid-Scanline-Effekte wirken daher zeilenweise. PAL ist nur als Timing-Option vorhanden (313 Zeilen), nicht gegen PAL-Software geprüft. VDP-RAM-Zugriffe während aktiver Anzeige werden nicht gestallt.
- **Z80**: dokumentierte Befehle, Flags und Zyklen sind implementiert und getestet; undokumentierte Opcodes (außer IXH/IXL/DDCB-Kopien) und exotische Bus-Timings (Contention, Refresh, genaue M-Zyklen) fehlen. Für Block-I/O-Befehle (INI/OUTI) sind die undokumentierten Flag-Bits genähert.
- **Mapper**: kein ROM-Write-Enable/Flash-Verhalten, kein Codemasters-Mapper, keine Batterie-Erkennung; Cartridge-RAM ist zwei 8-KiB-Bänke in Slot 2, RAM-Enable über `$FFFC` Bit 4 wird nicht als Overlay über dem System-RAM modelliert. Memory-Control-Register werden gespeichert, deaktivieren aber die I/O- oder RAM-Bereiche nicht.
- **PSG**: Rausch- und Tonkanäle werden pro 16 CPU-Zyklen getaktet; Filter, nichtlineare Mischung und der genaue Einschwing-Akkumulator fehlen. Die Sample-Rate ist konfigurierbar, die Ausgabe ist eine einfache Summe.
- **Game Gear**: kein Farb-LCD-Ghosting, keine TV-/Kabel-Erkennung, keine GG-spezifischen Extended-Register außer Start/Region/Stereo.
- **SMS/GG im Frontend**: PAL ist nur als Kern-/Adapteroption vorhanden (kein UI-Schalter); GG-Stereo wird für die Mono-Audioengine des Frontends zu Mono gemittelt; kein Link-Kabel/Mehrspieler, keine Lightgun/3D-Brille; Z80-HALT erscheint im Debugger als Status, nicht als angehaltener Emulator.

## Status – Runde 7 (Game Boy: Hardware-genaue PPU, DMA, MBC5 & Doppeltempo)

**Runde 7 (Game Boy: Hardware-genaue PPU, DMA, MBC5 & Doppeltempo)**: Der Game-Boy-Kern aus `freebuff/gb-core` (Runde 5–7, Spitze `5d032b1`) ist in `main` gemergt: MBC5 mit 9-Bit-ROM-Bank, 4-Bit-RAM-Bank und Rumble-Register, MBC1-4-MBit-Modus, Header-Validierung, CGB-Doppeltempo über KEY1/STOP, dot-genaue PPU mit getrennten BG-/OBJ-8-Pixel-FIFOs und Datenlatch, OAM-Scan-Korruption auf DMG, VRAM-/OAM-Sperren, LCD-Ein/Aus-Glitches, Per-Dot-HDMA/GDMA, APU mit Q24-Hochpass, VIN, Wave-RAM-Zugriffsfenster und Zombie-CH1, echte Ausführung einer 256-Byte-Boot-ROM sowie rund 2× schnellerer Frame (neues WASM `systems/gb/wasm/gb_core.mjs`/`.wasm`). Die Runde-6-Änderungen in `frontend/` (Link-Kabel, PGB3, v1/v2-Ablehnung, Serial-/Audio-Tabs) und der NES-Code/die NES-Tilemap bleiben erhalten. **Test-ROMs:** Im Link-Panel der App und auf `gb-test.html` gibt es Knöpfe für die zwölf neuen ROMs `mbc5_large_test.gb`, `double_speed_test.gb`, `ppu_timing_test.gb`, `ppu_stat_test.gb`, `apu_quirks_test.gb`, `oam_dma_test.gb`, `hdma_gdma_test.gb`, `boot_state_test.gb`, `ppu_fifo_test.gb`, `oam_bug_test.gb`, `lcd_glitch_test.gb` und `dma_bus_test.gb` (Kopien unter `tests/roms/gb/`). **Adapter/Debugger:** `gb-adapter.js` parst das erweiterte PGB3-Layout (Version 3) seiteneffektfrei und liefert zusätzlich `key1` (Takt/Prepare), `ppuTiming` (BG-/OBJ-FIFO, Fetcher-Schritt, Mode-3-Länge, Pixel-Position, LCD-Quirks), `dma` (OAM-DMA, HDMA1–5, GDMA-Zustand), `boot` (Boot-ROM gemappt, FF50) und `rom` (Mapper, Rumble, Header). Der Debugger zeigt im LCD-Tab nun PPU FIFO, Fetcher, Mode 3 und Quirks; der neue GB/GBC-Tab „System“ zeigt ROM-Info (Mapper-Typ, Rumble-Bit), KEY1-Doppeltempo, Boot-ROM-Status (FF50) sowie OAM-DMA- und HDMA1–5/GDMA-Register. 344 Tests im Root-Lauf, 184 Frontend-/Debugger-Tests, alle grün; Build und Browser-Prüfung mit Screenshots unter `out/round7-*.png` (Hauptseite, Test-ROM-Knöpfe, System-/LCD-Tab, `gb-test.html` mit `mbc5_large_test.gb` und `double_speed_test.gb`).

**Runde 6 (Game Boy: Serial-Link, Audio, PGB3 & alte Slots)**: Der Game-Boy-Kern aus `freebuff/gb-core` (Runde 3+4, Spitze `11f7de1`) ist in `main` gemergt: Boot-ROM-Pfad, MBC2, MBC3-RTC im `.sav`, Serial-Port mit Host-Callback/`sendByte`/Bit-für-Bit-Kopplung zweier Kerne, neuer 44,1-kHz-Mixer mit Wave-Kanal-Fixes, neues WASM (`systems/gb/wasm/gb_core.mjs`/`.wasm`) und drei neue Test-ROMs (`serial_link_master.gb`, `serial_link_slave.gb`, `audio_wave_test.gb`). `gb-adapter.js` reicht `onSerialByte`, `sendByte`, `connectSerial` und `disconnectSerial` durch, parst das neue PGB3-Layout (PPU, Audio, Serial) für den Debugger und speichert States als Version 3. Alte GB/GBC-Slots mit v1/v2 werden vor dem Kernaufruf mit klarer Meldung abgelehnt („Game Boy save-state version N is no longer supported (current version 3). The slot was left unchanged.“); das Shelf markiert solche Slots als `incompatible (old GB save vN) — overwrite or delete`, bietet nur „Overwrite“/„Delete“ statt „Load“ an, und ein abgelehnter Ladeversuch lässt Slot, Kern und Anzeige unverändert. **Link-Kabel in der App:** Der „Link“-Knopf öffnet ein Panel mit Test-ROM-Knöpfen (Master/Slave/Wave audio), einem zweiten GB/GBC-Kern samt eigenem 160×144-Bildschirm, On-Screen-Pad und ROM-Auswahl (Datei oder Test-ROM) sowie Verbinden/Trennen und Transfer-Statistik. Die Kerne laufen gekoppelt im Lockstep (256-Takt-Slices, Partner zuerst, Framebuffer-Sync pro Frame); Verbinden setzt beide Kerne zurück, damit Serial-ROMs synchron starten. **Debugger:** Neue GB/GBC-Tabs „Serial“ (SB, SC inkl. CGB-Schnelltakt, laufender Transfer, gekoppelt ja/nein) und „Audio“ (NR52, aktive Kanäle, NR50, NR51), gelesen seiteneffektfrei aus `getGraphicsSnapshot()`. 329 Tests im Root-Lauf, 169 Frontend-/Debugger-Tests, alle grün; Build und Browser-Prüfung mit Screenshots (Link-Panel, Serial-/Audio-Tab, Legacy-Slot) ok.

**Runde 5 (Debugger-Grafik)**: Der Debugger zeigt jetzt auch für **Game Boy (DMG)** und **Game Boy Color (CGB)** echte Grafik-Tabs aus dem Live-Zustand des WASM-Kerns: Tilemap (32×32-Kacheln mit SCX/SCY-Viewport bzw. Window-Bereich als Outline), Pattern-Tabellen `$8000`/`$8800` (128×128-Tiles mit DMG- bzw. CGB-Palettenfarben), OAM (40 Sprites als Liste mit Y, X, Tile, Flags, Größe), Paletten (DMG BGP/OBP0/OBP1 als Farbmapping, CGB BG- und OBJ-Paletten 0–7 mit je 4 RGB555-Farben) und LCD-Register (LCDC, STAT, LY, LYC, Scroll/WX/WY). Die Daten liest `GbAdapter.getGraphicsSnapshot()` ohne Kernänderung aus dem vorhandenen PGB1-Save-State-Blob (`_gb_save_state`, reine Serialisierung): VRAM inkl. Bank 1, OAM, BG-/OBJ-Paletten-RAM, DMG-Farben und PPU-Register; die Rückgabe ist seiteneffektfrei und besteht aus Kopien. Die **NES-Tilemap** zeigt jetzt den tatsächlichen 256×240-PPU-Ausgang mit Scroll-Offset (fein/grob, Basis-Nametable), Spiegelung (horizontal, vertikal, four-screen, single-screen), Sprites ein-/ausblendbar und Klick-Info (Tile-Index, Palette, Attribut, Nametable/Bank, Kachelposition); die Hex-Ansicht behält den Bank-Umschalter `$2000–$27FF`/`$2800–$2FFF`. Die Tilemap-Renderer werden gegen den echten PPU-Framebuffer pixelgenau geprüft, inklusive Scroll, Mirroring, 8×8-/8×16-Sprites, Greyscale und Left-Column-Masken. 313 Tests im Root-Lauf, 153 Frontend-/Debugger-Tests, alle grün; Screenshots aller neuen Tabs wurden im Browser geprüft.

**Runde 4 (Game Boy / Game Boy Color & Debugger-Ausbau)**: Der Game-Boy-Kern aus `freebuff/gb-core` (`systems/gb/`, C++ als WebAssembly) ist in `main` integriert und in `frontend/src/core-registry.js` als echte Kerne für **GB (DMG)** und **GBC (CGB)** registriert. `systems.js` führt beide getrennt („GB · real core — Game Boy“ und „GBC · real core — Game Boy Color“, `.gb`/`.gbc`); nach dem Laden gleicht die App das System an das CGB-Flag im ROM-Header an, sodass DMG- und CGB-ROMs automatisch im richtigen Modus laufen (Demo-ROMs `dmg_basic.gb`/`cgb_basic.gb`). Der Debugger zeigt SM83-Register (A/B/C/D/E/H/L/F, PC/SP, Paare BC/DE/HL, Flags Z/N/H/C) und den Modus DMG/CGB; die Nametable-Ansicht des NES hat neben dem Hexdump eine gerenderte Tilemap (2 KB = zwei 1-KB-Nametables nebeneinander als 512×240-Bild) mit Umschalter zwischen `$2000–$27FF` und der Four-Screen-Bank `$2800–$2FFF`. Die NES-Speicheransicht liest `$2000–$401F` seiteneffektfrei: neue Peek-Methoden im Kern (`Ppu.peekReg`, `Apu.peekStatus`, `Nes.peekIo`/`peekRead`) liefern dieselben Werte wie ein Bus-Read, ohne PPU-Flags/Latches, VRAM-Adresse, APU-Frame-IRQ oder Controller-Shiftregister zu verändern. NES-Save-States speichern den Framebuffer kompakt als Palettenindizes mit RLE (`nes-palette-rle-v1`, 2 Byte pro Lauf) statt als 245.760-Byte-Base64-Rohbild; alte Base64-States und States ohne Framebuffer laden weiter. 302 Tests im Root-Lauf, 142 Frontend-/Debugger-Tests, alle grün.

**Runde 3 (Debugger-Grafik & Save-States)**: Der Debugger zeigt jetzt die echten PPU-Daten des NES-Kerns im Abschnitt „PPU Graphics“: Nametable/VRAM (2 KB, Hex-Ansicht), Pattern-Tabellen (beide 4-KB-Bänke als 128×128-Pixelvorschau), OAM (64 Sprites mit Position/Tile/Flags) und Paletten (BG 0–3 und SPR 0–3 als Farbfelder mit NES-Farbcode). Die Daten kommen seiteneffektfrei aus `getGraphicsSnapshot()` direkt aus dem PPU-Speicher; ein neuer Lesezugriff im Kern war dafür nicht nötig. Save-States enthalten jetzt Framebuffer (Base64) und PPU-Position, sodass nach dem Laden sofort das richtige Bild steht; alte States ohne Framebuffer werden weiter geladen. BRK wird als echter Interrupt gemeldet (`runFrame` liefert `'brk'`, Status + Toast in der UI), ohne die Emulation anzuhalten; JAM/KIL frieren die CPU wirklich ein (`isHalted()` spiegelt den echten Zustand). `ticks` startet nach Reset wieder bei 0. 271 Tests, alle grün.

**Runde 2 (Spielbarer NES-Kern)**: Runde 1 hat das Fundament gelegt, Runde 2 macht den NES-Kern spielbar. Parallel wurde das ausgebaute Frontend/Debugger mit `main` zusammengeführt und nutzt für NES jetzt den echten Kern (`core/` + `systems/nes/`) über einen Adapter (`frontend/src/nes-adapter.js`); alle anderen Systeme laufen weiter auf dem Mock-8-Demo-Kern.

- **Gemeinsamer Kern (`core/`)**: unverändert seit Runde 1 – Speicherbus (`MemoryBus`), CPU-Basisklasse (`CpuBase`), `Clock`/`Timer`, Cartridge-Interface mit `RomLoader`/`RomFormat`, Save-State-Format (binärer Rahmen mit Magic, Version, Länge und FNV-1a-Prüfsumme) sowie `SaveStateSlots`.
- **NES-CPU (`Cpu6502`)**: alle 151 offiziellen 6502-Befehle plus alle 105 inoffiziellen Opcodes. Stabile inoffizielle Befehle (LAX, SAX, DCP, ISC, SLO, RLA, SRE, RRA, ANC, ALR, ARR, SBX, LAS, NOP-Varianten) sind voll implementiert; instabile Opcodes sind klar dokumentiert genähert (ANE mit `$EE`, SHx/TAS mit High-Byte-Näherung, JAMs halten die CPU an). `UNOFFICIAL_OPCODE_COUNT` und `UNOFFICIAL_OPCODE_NAMES` listen sie auf. Weiterhin Seiten-Wechsel-Strafzyklen, NMI/IRQ/Reset, BCD optional.
- **NES-PPU (`Ppu`)**: Dot-Pipeline statt Scanline-Renderer. Hintergrund-Shift-Register mit Reload/Fetch-Zyklen, Sprite-Evaluation in den Dots 65–256 (2 Dots pro Sprite, 8-Sprite-Limit, Overflow-Flag), Sprite-Fetches 257–320 inklusive Dummy-Reads leerer Slots (für MMC3-A12), Pixelausgabe pro Dot, Loopy-Scrolling, Mid-Scanline-Registerwechsel (Maske/Scrollen/`$2006`), Sprite-0-Hit pro Dot, VBlank/NMI exakt bei Scanline 241 Dot 1, Odd-Frame-Skip, Scanline 0 ohne Sprites. Save-State enthält die komplette Pipeline.
- **NES-APU (`Apu`)**: zwei Puls-Kanäle, Dreieck, Rauschen, Hüllkurven, Längen-Zähler (Load nur bei aktivem Kanal, Halt, Disable löscht), extrahierte `SweepUnit` (Zielberechnung, Kanal-1/2-Negate, Overflow-Muting, Divider/Reload) und **DMC-Kanal** (`$4010`–`$4013`: Sample-Fetch über den CPU-Bus, 16 NTSC-Raten, Loop, IRQ, ±2-Delta, Direct Load `$4011`, TND-Mix). **Frame-Sequencer** mit exakten 4-Schritt-Zeitpunkten (7457/14913/22371/29829, Periode 29830, IRQ bei 29829) und 5-Schritt-Modus (7457/14913/22371/37281, Periode 37282, kein IRQ, sofortiger Quarter+Half-Clock beim `$4017`-Write). `$4015`-Statusbits inklusive DMC aktiv/IRQ; `irqLine` speist Frame- und DMC-IRQ in die CPU.
- **Cartridge-Format**: iNES 1.0 und NES 2.0 (inkl. Exponent-Multiplier-Größen, RAM-Shift, TV-Region, Trainer, Four-Screen) sowie **Mapper 0 (NROM)**, **1 (MMC1)**, **2 (UxROM)**, **3 (CNROM)** und **4 (MMC3 / TxROM)**. MMC1 mit seriellem Port, PRG-Modi 0–3, CHR 8 KiB/4 KiB und Mirroring inklusive Single-Screen; UxROM mit festem oberen 16-KiB-Bank; CNROM mit CHR-8-KiB-Bänken; MMC3 mit Bankregistern R0–R7, PRG-/CHR-Inversion, Mirroring-Kontrolle und A12-Scanline-IRQ. Alle Mapper haben Save-State-Unterstützung.
- **Demo-ROMs**: drei selbst erzeugte Homebrew-ROMs, alle aus `scripts/make-test-rom.js` mit dem eigenen Mini-Assembler gebaut (CC0-1.0):
  - `tests/roms/polycore-demo.nes` – NROM, Hintergrund, Sprite per Steuerkreuz.
  - `tests/roms/polycore-mmc1-scroll.nes` – MMC1, 64 KiB PRG, 16 KiB CHR, vertikales Mirroring per Control-Register, NMI-Scrolling, OAM-DMA-Sprites, PRG-Bankwechsel (Frame 30) und CHR-Bankwechsel (Frame 60).
  - `tests/roms/polycore-mmc3.nes` – MMC3, 32 KiB PRG, 16 KiB CHR, BG-Pattern-Table `$1000`/Sprites `$0000`, CHR-Banking, PRG-Bankwechsel (Frame 30), NMI-Scrolling/Sprites und ein scanline-genauer MMC3-IRQ, der mitten im Bild auf eine andere CHR-Bank für den unteren Bildbereich umschaltet.
- **Debugger (`debugger/`)**: eigenständiges Panel (`src/debugger-panel.js`, `debugger.css`) mit CPU-Registern und Flags (6502-Layout für NES, Paare für Mock-8), Disassembler um den PC, Speicher-Hex-Viewer, Breakpoints, Einzelschritt, Lauf/Pause/Reset. Der 6502-Disassembler steckt im NES-Adapter. Für den NES-Kern kommt der Abschnitt „PPU Graphics“ mit Nametable-, Pattern-, OAM- und Paletten-Ansicht hinzu (`src/nes-graphics.js` für die DOM-freien Helfer); Mock-8 blendet ihn aus.
- **Web-Frontend (`frontend/`)**: Systemauswahl (NES = echter Kern, alle anderen = Mock-8-Demo), ROM per Dateiauswahl oder Drag & Drop, Canvas-Ausgabe mit Seitenverhältnis, Tastatur- und Gamepad-Steuerung mit Belegung im Dialog, Pause/Einzelschritt/Reset, vier Save-State-Slots pro System (im Browser via `localStorage`), Lautstärke/Stumm, Ton über Web Audio, Debugger-Dock.
- **Tests**: 271 Tests mit dem eingebauten Node-Testrunner, alle grün (Kern unter `tests/`, Frontend/Debugger unter `frontend/tests/` und `debugger/tests/`). Neu in Runde 2: inoffizielle CPU-Opcodes, Mapper 1–4 inklusive Integration (Mirroring → PPU, IRQ → CPU), Dot-PPU-Timing, APU-Erweiterungen (DMC, Frame-Timing, SweepUnit, Save-State) und Tests der beiden neuen Demo-ROMs. Neu in Runde 3: Grafik-Helfer (OAM, Pattern-Vorschau, Paletten-Swatches), BRK/JAM-Halt, `getGraphicsSnapshot` und Save-States mit Framebuffer.

### Was funktioniert

- Der komplette NES-Startpfad: Reset-Vektor, VBlank-Warten, CPU/PPU/APU-Taktung, NMI, OAM-DMA, Controller-Abfrage.
- Die drei Demo-ROMs starten, zeichnen Hintergrund und Sprites, scrollen und wechseln PRG-/CHR-Bänke; die MMC3-Demo erzeugt einen echten IRQ-Split mitten im Bild.
- Dot-genaue PPU-Effekte: Mid-Scanline-Masken-/Scrollwechsel, Sprite-0-Hit auf den exakten Dot, Sprite-Evaluation mit 8-Sprite-Limit und Overflow, VBlank/NMI-Timing.
- DMC-Samples, exakter 4/5-Schritt-Frame-Sequencer, Sweep-Unit und Längen-Zähler.
- Save-State-Roundtrip (CPU, PPU inklusive Dot-Pipeline, APU inklusive DMC/Sweep, RAM, Mapper, Cartridge-RAM) im Kern und über die Weboberfläche; NES-States tragen zusätzlich Framebuffer (kompakt als Palettenindizes + RLE; alte Base64-States laden weiter) und PPU-Position, dadurch steht das Bild nach dem Laden sofort.
- Debugger-Grafikansichten für den NES-Kern (Nametable als Hexdump mit Bank-Umschalter `$2000–$27FF`/`$2800–$2FFF` oder als gerenderte 256×240-Tilemap mit Scroll, Mirroring, Sprite-Überlagerung und Tile-Klick-Info; Pattern-Tabellen, OAM, Paletten) sowie für GB/GBC (Tilemap, Patterns, OAM, Paletten, LCD-Register, Serial-Register, Audio-Status), seiteneffektfreie Speicheransicht auch für `$2000–$401F`, BRK-Status/Toast ohne Emulationsstopp und echter Halt bei JAM/KIL.
- Browser-Frontend mit echtem NES-Kern: `polycore-demo.nes` läuft auf dem echten 6502/PPU/APU-Kern, Steuerkreuz bewegt den Sprite, Debugger liest Register, PC, Speicher und Disassembler aus dem Kern, Breakpoints/Einzelschritt/Save-States funktionieren.
- Browser-Frontend mit echtem Game-Boy-/Game-Boy-Color-Kern: `dmg_basic.gb` und `cgb_basic.gb` laufen als WASM-Kerne (DMG/CGB getrennt, MBC1/MBC2/MBC3 inkl. RTC im `.sav`/MBC5, Boot-ROM-Pfad), Eingabe A/B togglt die Palette, der Debugger zeigt SM83-Register/Flags/Paare und den Modus sowie die Grafik-Tabs (Tilemap, Patterns, OAM, Paletten, LCD, Serial, Audio, System inkl. SGB, Rumble, IR, MBC7, Camera), Save-States (Version 5) funktionieren in der App, und das Link-Kabel koppelt zwei GB/GBC-Kerne mit eigenem Partner-Bildschirm, Pad und Transfer-Statistik (Serial-ROMs Master/Slave laufen gekoppelt durch).
- Browser-Frontend mit echtem SMS-/Game-Gear-Kern: `polycore-sms-demo.sms` und `polycore-gg-demo.gg` laufen auf `systems/sms/`, das Steuerkreuz bewegt den Spieler-Sprite, Pause/Start löst den NMI aus, der Debugger zeigt Z80-Register/Flags/IM/IFF/HALT und die Tabs VRAM, CRAM, Sprites, Registers, Line IRQ, Scroll, PSG und Z80, Save-States (Umschlag v1) funktionieren pro System, und fremde ROM-Formate werden mit klarer Meldung abgelehnt.

### Was noch nicht (oder nur eingeschränkt) funktioniert

- **Mapper 5 und höher** werden mit einer klaren Fehlermeldung abgelehnt. Bei MMC1 sind das Ignorieren von Schreibzugriffen in direkt aufeinanderfolgenden Zyklen und der PRG-RAM-Disable-Bit nicht modelliert; bei MMC3 der PRG-RAM-Protect und der A12-Revision-Filter (jede A12-Flanke taktet den Zähler). Mapper 2/3 sind bewusst minimal (UxROM ohne Bus-Conflicts, CNROM ohne PRG-Bankwechsel).
- **PPU**: Dot-Pipeline ist vorhanden, aber Open-Bus-Verhalten, CPU-Zyklus-exakte Bus-Kollisionen und exotische Hardware-Glitches fehlen. `incrementCoarseY()` wickelt vertikal erst bei coarse Y 31→0 (32 Tile-Reihen) statt bei 29; bei vertikalem Scrollen können dadurch Reihen der Attribut-Tabelle als Tiles erscheinen. Die Tilemap bildet diesen tatsächlichen PPU-Ausgang ab. Legacy-Helfer `renderScanline()` bleibt für ältere Tests erhalten.
- **APU**: DMC-DMA-Stalls (1–4 Zyklen pro Byte) und der 3/4-Zyklus-Delay nach `$4017`-Writes sind nicht modelliert (Reset wirkt sofort); Filterung/Mischung bleibt eine einfache nichtlineare Näherung ohne Hoch-/Tiefpass.
- **CPU**: instabile inoffizielle Opcodes sind genähert; kein Cycle-genaues Bus-Timing, kein Decimal-Modus auf dem NES (2A03).
- **Debugger-Grafik**: Die NES-Tilemap zeigt den sichtbaren 256×240-Ausschnitt (Scroll, Mirroring, optional Sprites); die 2-KB-Bänke `$2000–$27FF`/`$2800–$2FFF` gibt es nur noch in der Hex-Ansicht. Die GB/GBC-Ansichten lesen den PGB5-Blob (PGB1-Magic, Version 5) über den bestehenden Save-State-Aufruf (keine Kernänderung); bei deaktiviertem LCD zeigen sie den letzten VRAM-/OAM-Inhalt. NES-Save-States sind ca. 40 KB pro Slot (GB/GBC-Slots nutzen den PGB5-Blob des GB-Kerns).
- **PAL/Dendy**: Timing-Konstanten sind vorhanden, aber nicht gegen echte PAL-Software geprüft.
- **Frontend**: NES, GB/GBC und SMS/GG laufen auf echten Kernen; alle anderen Systeme auf dem Mock-8-Demo-Kern (echte Kerne folgen); kein Vollbild, keine Spieleliste; Save-States liegen nur lokal im Browser. SMS/GG-Slots sind nicht zwischen SMS und GG austauschbar (Modellprüfung); PAL und GG-Stereo sind im Frontend nicht als Optionen freigeschaltet. Der NES-Adapter reicht die Mapper 0–4 des Kerns durch; der GB/GBC-Adapter nutzt den WASM-Kern aus `systems/gb/` (MBC1/MBC2/MBC3 inkl. RTC/MBC5/MBC1M, HuC1, HuC3, MMM01, TAMA5, MBC7, Game Boy Camera, SGB-Option, Rumble, IR); Grafikansichten und Framebuffer-Save-States sind vorhanden (Grenzen siehe oben). Alte GB/GBC-Slots mit v1–v4 sind nicht ladbar und müssen überschrieben oder gelöscht werden. Der Rumble-Schalter auf `gb-test.html` steuert nur die Host-Vibration, nicht den Kern. Das Link-Kabel koppelt zwei GB/GBC-Kerne im selben Prozess (Bit-für-Bit-Vollduplex, Lockstep), aber ohne Kabelverzögerung und ohne Mehrspieler mit mehr als zwei Teilnehmern; der angeschlossene Partner ist nicht Teil des Save-States, und Verbinden setzt beide Kerne zurück. Ein Desktop-Wrapper (Tauri/Electron) kommt später.
- Kein Test gegen kommerzielle ROMs – absichtlich. Die Tests nutzen ausschließlich selbst erzeugte Programme.

## Schnellstart

Voraussetzungen: Node.js 20 oder neuer (entwickelt mit Node 24). Es gibt **keine** npm-Abhängigkeiten.

```bash
npm test          # alle Tests ausführen (node --test)
npm test --prefix frontend   # nur Frontend-/Debugger-Tests
npm start         # Frontend unter http://localhost:3000 starten
npm run build     # statische Dateien nach dist/ bauen
npm run preview   # dist/ unter http://localhost:3000 ausliefern
npm run roms      # NES-Demo-Test-ROMs neu aus dem Quelltext bauen
npm run roms:sms  # SMS- und Game-Gear-Demo-ROMs neu aus dem Quelltext bauen
```

Andere Ports gehen über `--port`, z. B. `node scripts/serve.js --port 8080`.

### Steuerung im Frontend

| Taste | NES / Game Boy / SMS / GG |
| --- | --- |
| Pfeiltasten | Steuerkreuz |
| X | A (bei SMS/GG: Taste 1) |
| Z | B (bei SMS/GG: Taste 2) |
| Enter | Start (bei SMS: Pause, bei GG: Start) |
| Shift | Select (bei SMS/GG ohne Funktion) |
| P | Pause / Weiter |

Gamepads mit Standardbelegung werden automatisch erkannt (Steuerkreuz oder Analogstick, A/B, Select/Start). Weitere Shortcuts im Frontend: `.` Einzelframe, `F2` Reset, `F10` Einzelschritt, `` ` `` Debugger, `M` stumm, `F5`/`F8` Save-State speichern/laden, `Ctrl+O` ROM öffnen. Die Tastenbelegung ist im Controls-Dialog änderbar.

## Architektur

- `core/` – gemeinsame Bausteine: `MemoryBus`, `CpuBase`, `Clock`/`Timer`, `Cartridge`/`RomLoader`/`RomFormat`, Save-State-Envelope und `SaveStateSlots`
- `systems/` – ein Ordner pro Konsole mit eigener CPU, Grafik, Sound und Mappern; `systems/nes/` enthält `Cpu6502`, `Ppu`, `Apu`, `Nes`, `Mapper`/`Mapper0`–`Mapper4`, `InesParser`, `NesCartridge` und `Timing`; `systems/gb/` ist der C++-Game-Boy-/Color-Kern samt WASM-Build (`wasm/gb_core.mjs` + `.wasm`); `systems/sms/` enthält den gemeinsamen SMS-/Game-Gear-Kern (`Z80`, `Vdp`, `Psg`, `Mapper`, `Sms`, ROM-Parser, `index.js`)
- `frontend/` – Bedienoberfläche (Web): `index.html`, `serve.mjs`, `src/` mit `app.js`, `nes-adapter.js`/`gb-adapter.js`/`sms-adapter.js` (Brücken zu NES, Game Boy/Color bzw. Master System/Game Gear), `gb-disasm.js`/`sms-disasm.js` (SM83- bzw. Z80-Disassembler), `link-cable.js` (Kopplung zweier GB/GBC-Kerne samt Lockstep und Statistik), `core-registry.js` (NES, GB, GBC, SMS, GG → echte Kerne, sonst Mock-8), `mock-core.js`, `input.js`, `audio.js`, `save-states.js`, `display.js`; Tests unter `frontend/tests/`
- `debugger/` – eigenständiges Debugger-Panel: `src/debugger-panel.js`, `debugger.css`, Formatierung, `src/nes-graphics.js` (NES-Grafik-Helfer inkl. Tilemap-Rendering), `src/gb-graphics.js` (GB/GBC-Grafik-Helfer) und `src/sms-graphics.js` (SMS/GG-VDP-, PSG- und Z80-Helfer); Tests unter `debugger/tests/`
- `tests/` – Unit-Tests, Hilfsdateien und die selbst erzeugten Test-ROMs unter `tests/roms/`
- `scripts/` – Mini-6502-Assembler (`asm6502.js`), NES-Test-ROM-Generator (`make-test-rom.js`), Mini-Z80-Assembler (`asmz80.js`), SMS-/GG-Test-ROM-Generator (`make-sms-roms.js`), statischer Server (`serve.js`) und Build (`build.js`)

### Warum dieser Stack?

- **Modernes JavaScript (ES2022, ES-Module), keine Laufzeitabhängigkeiten.** Der Code läuft unverändert in Node (Tests, Tools) und im Browser (Frontend). Die Kernmodule sind reine Rechenlogik ohne Node- oder DOM-Bezug.
- **Node-Testrunner (`node --test`).** Teil von Node, kein Framework, kein Bundler nötig – die Tests starten in wenigen Sekunden.
- **Web-Frontend mit Canvas und Web Audio.** Läuft sofort im Cloud-Workspace und in jedem modernen Browser. Später lässt sich dieselbe Oberfläche ohne Umbau in Tauri oder Electron als Desktop-App verpacken.
- **Build = Kopieren.** `npm run build` legt die statischen Dateien in `dist/` ab; kein Transpiler, kein Bundler, keine Lieferketten-Risiken. Das passt zu einem Projekt, das über Jahre viele Systemkerne aufnehmen soll.

## NES-Kern im Detail

- **Taktung**: NTSC mit 3 PPU-Dots pro CPU-Zyklus und 262 Scanlines zu je 341 Dots; PAL (3,2 Dots, 312 Scanlines) und Dendy (3 Dots, 312 Scanlines) sind als Konstanten hinterlegt.
- **CPU-Speicherkarte**: 2 KiB RAM gespiegelt, PPU-Register, APU-/IO-Bereich, OAM-DMA (`$4014`), Controller (`$4016`/`$4017`), Cartridge-Bereich.
- **PPU**: Dot-genaue Pipeline (341 Dots × 262 Scanlines), zwei Nametables mit horizontaler/vertikaler/Single-Screen-Spiegelung oder Four-Screen; Paletten-RAM; Pattern-Tables aus CHR-ROM oder CHR-RAM; OAM; Scroll-Register mit Loopy-Inkrementen; Sprite-Auswertung mit maximal 8 Sprites pro Scanline, Sprite-0-Hit pro Pixel und Overflow-Flag zur Evaluationszeit.
- **APU**: zwei Puls-Kanäle mit `SweepUnit`, Dreieck, Rauschen, DMC mit Sample-Fetch über den CPU-Bus, exakter 4/5-Schritt-Frame-Sequencer und TND-Mischung.
- **Mapper**: NROM, MMC1, UxROM, CNROM und MMC3 mit ihren jeweiligen Banking-, Mirroring- und IRQ-Funktionen.
- **Save-States**: `system.serializeState()` liefert einen JSON-fähigen Snapshot; `serializeState()` aus `core/SaveState.js` verpackt ihn binär (`PLYCSV1\0`, Version, Länge, FNV-1a-Prüfsumme). Das Frontend speichert die Slots base64-kodiert in `localStorage`. Der PPU-Snapshot enthält den Framebuffer (seit Runde 4 kompakt als Palettenindex-RLE, alte Base64-Strings werden weiter akzeptiert) und die PPU-Position, damit nach dem Laden sofort das richtige Bild steht.

## SMS-/Game-Gear-Kern im Detail

- **Ein Kern, zwei Modelle**: `new Sms(cartridge, { model: 'sms' | 'gg', region: 'ntsc' | 'pal', sampleRate })` bzw. `createSmsSystem(romBytes, options)`. Ohne `model` entscheidet der Sega-Header (Region 5/6/7 = Game Gear), sonst SMS. Breite/Höhe und Framebuffer ergeben sich aus dem Modell (256×192 bzw. 160×144); der VDP rendert intern 256×192 und schneidet für Game Gear den sichtbaren Bereich x=48..207, y=24..167 aus.
- **CPU**: `Z80` arbeitet auf einem Bus mit `read8`, `write8`, `in8`, `out8`. `step()` führt genau einen Befehl aus und liefert dessen T-State-Zahl; IRQs werden an Befehlsgrenzen angenommen (IM 0/1 auf `$0038`, IM 2 über Vektor `(I<<8)|$FF`, SMS-Datenbus `$FF`), NMI springt auf `$0066`. `HALT` bleibt bis zum Interrupt stehen (4 Zyklen je Schritt).
- **VDP**: Port `$BF` nimmt Adress-/Registerkommandos an (erster Byte low, zweiter Byte `CD A13..A8`), Port `$BE` liest/schreibt Daten mit Puffer und Auto-Inkrement (14-Bit-Wrap). Register 0–10 wie beim SMS-Standard: Mode-/IRQ-/Blend-Bits, Name-Table-Basis, TMS-Tabellen, SAT-Basis, Sprite-Pattern-Bit 8, Backdrop, Scroll X/Y, Line-IRQ-Reload. Der Line-Zähler wird in den aktiven Zeilen 0–192 dekrementiert (Underflow setzt Pending und lädt R10), in den VBlank-Zeilen 193–261 neu geladen; sichtbare Zeilen werden am Zeilenende mit den dann gültigen Registern gerendert. Status (`$BF` lesen) liefert VBlank/Frame (Bit 7), Overflow (Bit 6), Kollision (Bit 5) und löscht alle Flags.
- **Timing**: `Vdp.stepCpuCycles(cycles)` rechnet 2 CPU-Zyklen = 3 Master-Dots; 59736 CPU-Zyklen = 89604 Dots = 262×342 Dots = ein NTSC-Frame.
- **Sound**: `Psg.write(byte)` implementiert das Latch-/Datenformat (Kanäle 0–2 Ton, Kanal 3 Noise, jeweils Volume), `Psg.step(cpuCycles)` taktet intern alle 16 CPU-Zyklen. `mix()`/`mixStereo()` liefern die aktuelle Ausgabe; `Sms.step()` erzeugt Samples (SMS mono, GG stereo-interleaved) und `drainSamples()` gibt sie als `Float32Array` zurück.
- **Eingaben**: `setButtons(0|1, SMS_BUTTONS-Maske)` für Spieler 1/2 (Ports `$DC`/`$DD`, aktiv low), `setPause(pressed)` (SMS) und `setStart(pressed)` (GG, Port `$00` Bit 7 und NMI-Flanke).
- **Save-State**: `system.saveState()` liefert ein JSON-fähiges Objekt, `loadState(obj)` stellt es wieder her – inklusive Framebuffer und Sample-Puffer.

## Tests

`npm test` führt alle Tests im Repository aus (`node --test`, 424 Tests):

- `tests/core/` – MemoryBus, Clock/Timer, Save-State-Format
- `tests/nes/` – CPU (alle offiziellen und inoffiziellen Opcodes, Adressierungsarten, Interrupts, BCD, BRK/JAM), iNES-/NES-2.0-Parser, Mapper 0–4, PPU (Rendering, Sprites, Flags, Save-State inklusive kompaktem RLE-Framebuffer und Legacy-Base64, Dot-Pipeline/Mid-Scanline-Timing), APU (Kanäle, Hüllkurven, Sample-Puffer, DMC, Frame-Sequencer, Sweep-Unit), System-Integration und Demo-ROMs
- `tests/helpers/` – Test-Hilfen (iNES-ROM-Bau, 6502-Assembler-Fixtures)
- `frontend/tests/` – Frontend-Logik inkl. Adapter zum echten NES-Kern (ROM-Laden, Frame-Budget, Eingabe, Framebuffer, Debugger-Snapshot, 6502-Disassembler, seiteneffektfreier Speicherzugriff, Breakpoints, BRK/JAM-Halt, Grafik-Snapshot mit Scroll/Mirroring/Bänken und Pixelvergleich der Tilemap mit dem PPU-Framebuffer, kompakte Save-States plus Legacy-Format, Mock-Fallback), GB/GBC-Adapter (WASM, DMG/CGB, Mapper inkl. MBC1M, HuC1, HuC3, MMM01, TAMA5, MBC7, Camera und großer MBC5-ROMs, Audio, Save-States v5 inkl. Ablehnung von v1–v4, SGB, Rumble, IR-Port, MBC7-Sensor/EEPROM, Camera, Serial-Host und gekoppelte Adapter, LinkCable mit Lockstep/Statistik, SM83-Disassembler, seiteneffektfreier Grafik-Snapshot mit VRAM/OAM/Paletten/Registern, Serial-/Audio-Status sowie KEY1, PPU-FIFO/Fetcher, DMA/HDMA, Boot-ROM/FF50 und ROM-Info), SMS/GG-Adapter (Modellwahl sms/gg, Demo-ROMs, Fremdformat-Ablehnung, Frame-Takt, Audio-Downmix, Eingabe inkl. Pause/Start-NMI, Save-State-Umschlag v1 mit Modell-/Längenprüfung, seiteneffektfreie Snapshots, Breakpoints/Stepping, Z80-Disassembler, Registry) und Mock-8-Referenzkern
- `debugger/tests/` – Formatierung (Hex, Adressen, Hex-Dump), NES-Grafik-Helfer (OAM-Dekodierung, Pattern-Vorschau, Tilemap mit Scroll/Mirroring/Sprites exakt gegen den PPU-Framebuffer, Tile-Klick-Daten, Paletten-Swatches), GB/GBC-Grafik-Helfer (DMG/CGB-Tilemap, Patterns, OAM, Paletten, LCD inkl. PPU-Pipeline, Serial-/Audio-Dekodierung sowie ROM-Info/KEY1/DMA/Boot-ROM-, SGB-, IR-, MBC7- und Camera-Zeilen inkl. Camera-Pixeln) und SMS/GG-Grafik-Helfer (CRAM-Farben SMS/GG, Mode-4-/TMS-Sprites, Register-, Line-IRQ-, Scroll-, PSG- und Z80-Zeilen)

Die drei NES-Demo-ROMs `polycore-demo.nes`, `polycore-mmc1-scroll.nes` und `polycore-mmc3.nes` werden vollständig aus dem Quelltext in `scripts/make-test-rom.js` mit dem eigenen Mini-Assembler gebaut. Die beiden SMS-/GG-Demo-ROMs `polycore-sms-demo.sms` und `polycore-gg-demo.gg` entstehen ebenso aus `scripts/make-sms-roms.js` mit `scripts/asmz80.js`. Alle Demo-ROMs enthalten keine fremden Daten und dürfen frei weitergegeben werden.
Die Game-Boy-Test-ROMs (`dmg_basic.gb`, `cgb_basic.gb`, `apu_test.gb`, MBC1/2/3/5- und RTC-Tests, `serial_link_master.gb`, `serial_link_slave.gb`, `audio_wave_test.gb`, die zwölf Runde-7-ROMs `mbc5_large_test.gb`, `double_speed_test.gb`, `ppu_timing_test.gb`, `ppu_stat_test.gb`, `apu_quirks_test.gb`, `oam_dma_test.gb`, `hdma_gdma_test.gb`, `boot_state_test.gb`, `ppu_fifo_test.gb`, `oam_bug_test.gb`, `lcd_glitch_test.gb`, `dma_bus_test.gb` sowie die Runde-8/9-ROMs `sgb_test.gb`, `rumble_test.gb`, `ir_test.gb`, `stop_test.gb`, `mbc1m_test.gb`, `huc1_test.gb`, `huc3_test.gb`, `mmm01_test.gb`, `tama5_test.gb`, `mbc7_test.gb`, `camera_test.gb`) liegen unter `tests/roms/gb/`.

## Rechtliches

PolyCore enthält keine urheberrechtlich geschützten ROMs, BIOS-Dateien oder Firmware. Nutzer müssen eigene Sicherungen ihrer legal erworbenen Datenträger selbst erstellen und bereitstellen. Das Projekt enthält keine Schlüssel und keine Kopierschutz-Umgehung. Die mitgelieferten Demo-ROMs sind selbst erzeugter Code; für Tests und Entwicklung dürfen nur frei lizenzierte Homebrew-ROMs oder eigene Sicherungen verwendet werden.

## Mitmachen

Issues und Pull Requests sind willkommen. Für neue Systeme bitte zuerst ein Issue mit dem Umfang aufmachen. Neue Kerne sollen eigene Tests mitbringen und nur frei lizenzierte Test-ROMs verwenden; die Regeln aus „Rechtliches“ gelten für alle Beiträge.
