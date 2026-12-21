# PolyCore frontend + debugger

Static web frontend and debugger for PolyCore. It runs in any modern browser
with no build step and no npm dependencies. The NES runs on the real core in
`core/` + `systems/nes/` through `src/nes-adapter.js`; every other system in
the selector uses the **Mock-8 demo core**. See
[`src/core-interface.md`](./src/core-interface.md) for the core contract and
the adapter notes.

## Start

From the repository root:

```bash
node frontend/serve.mjs            # http://localhost:3000/frontend/
# or
python3 -m http.server 8080        # http://localhost:8080/frontend/
```

`PORT=8080 node frontend/serve.mjs` changes the port. Keep the server rooted
at the repository root: the page imports modules from `../debugger/src/`, the
real NES core from `/core/` and `/systems/`, and fetches the NES demo ROM from
`/tests/roms/polycore-demo.nes` (`serve.mjs` allows those paths). Opening
`index.html` directly via `file://` does not work (ES modules).

## Tests

```bash
npm test --prefix frontend
# or: node --test frontend/tests/*.test.mjs debugger/tests/*.test.mjs
```

Logic tests use Node's built-in test runner (`node:test`), no packages needed.
They cover the real NES adapter (ROM loading via `core/Cartridge.js`, frame
budget, input mapping, framebuffer, 6502 debugger snapshot/disassembler/memory,
breakpoints, save states, reset/loadROM, Mock-8 fallback for systems without a
real core), the Mock-8 CPU/audio/renderer/save states/disassembler, the demo
ROM assembler and program, display sizing, input mapping, save-state storage,
settings, the audio engine wrapper and debugger format helpers. Browser
behaviour (canvas, input, debugger, system switching) is checked with a
headless browser; see "Verified" below.

## Features

- System selector (18 systems, phases 1–4) with per-system resolution, pixel
  aspect ratio and demo palette. Each option and the status bar show what runs:
  "real core" for the NES (real 6502/PPU/APU core from `core/` + `systems/nes/`),
  "demo core" / "Mock-8 demo core" for every other system. Switching systems
  reloads the demo on the matching core.
- ROM drag & drop anywhere on the window, plus "Open ROM" file picker and a
  built-in demo. NES ROMs (`.nes`, iNES/NES 2.0, mapper 0/NROM) run on the real
  NES core; the built-in NES demo is `tests/roms/polycore-demo.nes` (with a
  Mock-8 fallback when it cannot be fetched). Other systems run files on the
  Mock-8 demo core. Unambiguous extensions switch the system automatically.
  Files never leave the browser.
- Canvas with aspect-correct, pixel-crisp scaling (whole-number vertical
  scale when it fits, `image-rendering: pixelated`).
- Keyboard and gamepad input with remapping (Controls dialog), swap on
  conflict, gamepad axis d-pad, stored in localStorage.
- Pause / step frame / reset, plus save states (4 slots per system with
  thumbnails, load/save/delete, F5/F8 quick keys) in localStorage.
- Volume slider and mute, with a small chiptune audio unit in the mock core
  (Web Audio starts on the first click or key press).
- Toggleable debugger dock: CPU registers and flags (NES: 6502 A/X/Y/P/PC/SP
  with N/V/D/I/Z/C flags; Mock-8: pair layout), disassembly around PC (6502
  decoder on the NES), memory hex viewer with jump-to-address/paging/follow-PC,
  breakpoints (gutter click or address entry), step instruction, run/pause/reset,
  frame and tick counters, live refresh while running.

## Shortcuts

| Key | Action |
| --- | --- |
| `P` | Pause / resume |
| `.` | Step one frame |
| `F2` | Reset console |
| `F10` | Step one instruction |
| `` ` `` | Toggle debugger |
| `M` | Mute / unmute |
| `F5` / `F8` | Save / load the active save slot |
| `Ctrl+O` / `Cmd+O` | Open ROM file picker |

Shortcuts are ignored while typing in an input, while a dialog is open, or
during key capture. In the Controls dialog: click a binding, press a key or
gamepad button, `Esc` cancels.

## Layout

```
frontend/
  index.html            page shell (dark UI)
  serve.mjs             tiny static server (repo root: /frontend/, /debugger/,
                        /core/, /systems/, /tests/roms/)
  src/
    app.js              app controller (loop, transport, save states, wiring)
    styles.css          UI styles
    core-interface.md   core contract (v1), NES adapter notes/gaps, Mock-8 reference
    systems.js          system catalogue (resolution, PAR, fps, extensions)
    core-registry.js    system -> core factory map (NES -> NesAdapter, Mock-8 fallback)
    nes-adapter.js      bridges the core interface <-> core/ + systems/nes/
    mock-core.js        Mock-8 reference core (CPU, memory, audio, save states, debug)
    mock-renderer.js    software renderer for the mock core framebuffer
    mock-font.js        5x7 pixel font
    demo-rom.js         two-pass assembler + built-in demo ROM
    input.js            button bits, key/pad maps, remapping, InputManager
    display.js          aspect ratio + pixel-crisp canvas sizing helpers
    save-states.js      localStorage save slots
    settings.js         persisted settings
    audio.js            Web Audio wrapper (gain/mute, sample queue)
    bytes.js            base64/FNV-1a helpers
    storage.js          localStorage probing + memory fallback
  tests/                node:test logic tests
debugger/
  src/
    debugger-panel.js   DebuggerPanel (core-agnostic DOM component)
    debugger.css        panel styles (scoped under .dbg)
    format.js           hex/address/hex-dump helpers
  tests/format.test.mjs
```

## Mock-8 quick reference

- Framebuffer: system resolution, RGBA8888, rendered by `mock-renderer.js`.
- ROM mapped at `0x0000-0x7FFF` (first 32 KiB), entry `0x0100`; RAM
  `0x8000-0xFFFF`; 29780 cycles per frame; 44.1 kHz mono audio.
- MMIO bytes: `0xFF00/0xFF01` joypad low/high, `0xFF10/0xFF11` player X/Y
  (0–255), `0xFF14` shockwave timer, `0xFF15` palette phase, `0xFF16`
  scanlines, `0xFF22/0xFF23` frame counter (low/high).
- Full instruction set, flags and cycles: header comment of
  `src/mock-core.js`. Entry points for tests: `Assembler` and
  `buildDemoRom()` in `src/demo-rom.js`.

## Verified

- `npm test --prefix frontend`: 103 tests, all passing (Node 24, no packages).
  Root `npm test`: 210 tests, all passing (NES core, shared core, frontend and
  debugger).
- Chromium via the local server with the real NES demo
  (`tests/roms/polycore-demo.nes`, served on the real NES core; no console
  errors, all module requests 200): selector shows "NES · real core — …" and
  "demo core" for the other systems; status bar shows "real NES core"; the
  demo runs at ~60 fps with pixel-crisp 2x canvas scaling (256x240 at
  585x480 CSS px, PAR 8:7) and six palette colours; holding ArrowRight moves
  the ship (RAM `$00` 50 → 71), LEFT+DOWN moves it back diagonally
  (→ 56/114); debugger shows `NES 6502`, A/X/Y/P/PC/SP, flags N/V/D/I/Z/C
  (I and Z set), FRAME/TICKS counters, real 6502 disassembly around PC and
  the ROM hex dump at PC; Pause freezes the frame, "Step instr" advances PC
  by one instruction (`LDA $03` 2 bytes, 3 ticks); a breakpoint at `0xC0E6`
  stops the run with `Break · 0xC0E6` at that PC; save slot 1, step, load
  restores PC, ticks and RAM; memory jump to `0010` shows RAM; switching to
  GB/GBC loads the Mock-8 demo (160x144, "Mock-8 demo core", "demo core" in
  the selector); switching back loads the real NES demo again; dropping an
  invalid `.nes` shows the loader error and keeps the running demo. Mock-8
  UI behaviour (remapping, save-state thumbnails, shortcuts, drag & drop,
  invalid input feedback) was verified in round 1.
- Covered by unit tests with fakes, not in a real browser: gamepad polling
  and pad remapping (no physical controller attached) and Web Audio output
  (scheduling is tested against a fake `AudioContext`; no speakers were
  involved).

## Legal

The repository contains no copyrighted ROMs or BIOS files. The demo ROMs are
generated by our own assemblers. Non-NES systems run arbitrary dropped files as
raw Mock-8 code purely as a UI demonstration; use only backups you legally own.
