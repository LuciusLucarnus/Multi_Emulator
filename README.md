# Multi_Emulator
ein quelloffener multi-konsolen-emulator, der so viele systeme wie möglich in einer app vereint. von nes, game boy und ps1 über n64, dreamcast und ps2 bis zu den großen wie gamecube, wii, 360 und ps3. bau von leicht nach schwer, sauber dokumentiert, mit eigenem debugger und frontend. rein legal: keine roms, keine bios-dateien im repo.

# PolyCore

Ein quelloffener Multi-Konsolen-Emulator. Ein Projekt, ein Frontend, so viele Systeme wie möglich.

## Ziel

PolyCore vereint klassische und moderne Spielkonsolen in einer einzigen, sauberen Anwendung. Jeder Systemkern wird selbst gebaut, getestet und dokumentiert.

## Systeme (Roadmap)

**Phase 1, klassisch**
- NES
- Game Boy / Game Boy Color
- Master System / Game Gear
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

## Architektur

- `core/` gemeinsame Bausteine: CPU-Helfer, Speicherbus, Timer, Grafik- und Sound-Schnittstellen
- `systems/` ein Ordner pro Konsole mit eigener CPU, Grafik, Sound und Mappern
- `frontend/` Bedienoberfläche mit Spieleliste, Controller-Support und Einstellungen
- `debugger/` CPU-Ansicht, Speicherinspektor, Breakpoints, Save-States
- `tests/` Unit-Tests und frei lizenzierte Test-ROMs

## Rechtliches

PolyCore enthält keine urheberrechtlich geschützten ROMs, BIOS-Dateien oder Firmware. Nutzer müssen eigene Sicherungen ihrer legal erworbenen Datenträger selbst erstellen und bereitstellen. Das Projekt enthält keine Schlüssel und keine Kopierschutz-Umgehung.

## Mitmachen

Issues und Pull Requests sind willkommen. Für neue Systeme bitte zuerst ein Issue mit dem Umfang aufmachen.

## Status

In Entwicklung. Erste Kerne sind noch nicht fertig.
