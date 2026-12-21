# PolyCore frontend + debugger

Static web frontend and debugger for PolyCore. It runs in any modern browser
with no build step and no npm dependencies. Every system in the selector is
powered by the **Mock-8 demo core** until real cores are registered in
`src/core-registry.js` (see [`src/core-interface.md`](./src/core-interface.md)).

## Start

From the repository root:

```bash
node frontend/serve.mjs            # http://localhost:3000/frontend/
# or
python3 -m http.server 8080        # http://localhost:8080/frontend/
```

`PORT=8080 node frontend/serve.mjs` changes the port. Keep the server rooted
at the repository root: the page imports modules from `../debugger/src/`.
Opening `index.html` directly via `file://` does not work (ES modules).

## Tests

```bash
npm test --prefix frontend
# or: node --test frontend/tests/*.test.mjs debugger/tests/*.test.mjs
```

Logic tests use Node's built-in test runner (`node:test`), no packages needed.
They cover the Mock-8 CPU/audio/renderer/save states/disassembler, the demo
ROM assembler and program, display sizing, input mapping, save-state storage,
settings, the audio engine wrapper and debugger format helpers. Browser
behaviour (canvas, drag & drop, remapping, debugger DOM) is checked with a
headless browser; see "Verified" below.

## Features

- System selector (18 systems, phases 1–4) with per-system resolution, pixel
  aspect ratio and demo palette; switching systems reloads the current ROM or
  demo on the mock core.
- ROM drag & drop anywhere on the window, plus "Open ROM" file picker and a
  built-in demo ROM. Unambiguous extensions switch the system automatically.
  Files never leave the browser.
- Canvas with aspect-correct, pixel-crisp scaling (whole-number vertical
  scale when it fits, `image-rendering: pixelated`).
- Keyboard and gamepad input with remapping (Controls dialog), swap on
  conflict, gamepad axis d-pad, stored in localStorage.
- Pause / step frame / reset, plus save states (4 slots per system with
  thumbnails, load/save/delete, F5/F8 quick keys) in localStorage.
- Volume slider and mute, with a small chiptune audio unit in the mock core
  (Web Audio starts on the first click or key press).
- Toggleable debugger dock: CPU registers and flags, disassembly around PC,
  memory hex viewer with jump-to-address/paging/follow-PC, breakpoints
  (gutter click or address entry), step instruction, run/pause/reset, frame
  and tick counters, live refresh while running.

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
  serve.mjs             tiny static server (repo root, /frontend/ + /debugger/)
  src/
    app.js              app controller (loop, transport, save states, wiring)
    styles.css          UI styles
    core-interface.md   core contract (v1) + Mock-8 reference + how to plug in cores
    systems.js          system catalogue (resolution, PAR, fps, extensions)
    core-registry.js    system -> core factory map (Mock-8 now, real cores later)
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

- `npm test --prefix frontend`: 92 tests, all passing (Node 24, no packages).
- Chromium via the local server (no console errors, all assets 200):
  demo runs at ~60 fps with pixel-crisp 2x canvas scaling (256x240 at
  585x480 CSS px, PAR 8:7); debugger dock opens automatically when the
  persisted preference says so, including after a reload; CPU registers,
  flags, pairs, disassembly around PC, frame/tick counters and the memory
  hex viewer render; a breakpoint stops the run at the right PC and shows
  `Break · 0x0105`; "Step instr" resumes one instruction; memory jump,
  invalid input feedback and the PC button work; save, overwrite, load and
  delete of slots work (state restored to the same frame and tick, thumbnail
  stored); keyboard input moves the ship and fires (MMIO bytes checked);
  remap, swap on conflict, Esc cancel and reset-to-defaults work; system
  switch to GB/GBC (160x144, 10:9) reloads the demo and persists; dropping a
  file switches the system by extension; empty files are rejected; all
  documented shortcuts work.
- Covered by unit tests with fakes, not in a real browser: gamepad polling
  and pad remapping (no physical controller attached) and Web Audio output
  (scheduling is tested against a fake `AudioContext`; no speakers were
  involved).

## Legal

The repository contains no copyrighted ROMs or BIOS files. The demo ROM is
generated by our own assembler. The mock core runs arbitrary dropped files as
raw Mock-8 code purely as a UI demonstration; use only backups you legally own.
