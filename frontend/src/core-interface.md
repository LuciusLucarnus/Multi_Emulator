# PolyCore core interface (v1)

This document defines the contract between the frontend/debugger and an
emulator core. The frontend only talks to cores through this interface, so
every system (NES, Game Boy, ...) can be built independently and plugged in
later without touching the UI. The reference implementation is
[`MockCore`](./mock-core.js) (Mock-8), which runs every system in the selector
today as a demo.

```
frontend/src/app.js ──► core-registry.js ──► Core class (systems/<id>/... or mock-core.js)
        │                                           ▲
        └──► debugger/src/debugger-panel.js ──► debug adapter (snapshot, readMemory, disassembly)
```

## 1. System descriptor

Every core receives a system descriptor from [`systems.js`](./systems.js):

```ts
interface SystemDescriptor {
  id: string;                 // 'nes', 'gb', 'snes', ...
  name: string;               // 'Nintendo Entertainment System'
  shortName: string;          // 'NES'
  manufacturer: string;
  year: number;
  phase: 1 | 2 | 3 | 4;
  screen: {
    width: number;            // framebuffer width in pixels, e.g. 256
    height: number;           // framebuffer height in pixels, e.g. 240
    pixelAspect: [number, number]; // PAR as [numerator, denominator], e.g. [8, 7]
  };
  fps: number;                // nominal refresh rate, e.g. 60.0988
  extensions: string[];       // ROM file extensions, e.g. ['.nes', '.unf']
}
```

The display aspect ratio is `screen.width * PAR / screen.height`. The
frontend (`display.js`) uses width, height and PAR to scale the canvas with
pixel-crisp nearest-neighbour rendering.

## 2. Creating a core

`core-registry.js` maps a system id to a core constructor. Add real cores
there; any system without a registered core falls back to Mock-8.

```js
// core-registry.js
export const CORE_FACTORIES = {
  mock: async () => MockCore,
  nes: async () => (await import('../../systems/nes/core.js')).NesCore,
};
```

```js
const core = await createCore({ system, rom: Uint8Array | null, options });
// calls: new Core({ system, rom, ...options })
```

The constructor **must not** need the DOM and **must not** start timers or
audio. It should load `rom` (when given) and power on. The frontend creates
cores with `{ system, rom, audio: true }`.

## 3. Core interface

All addresses are integers in `[0, memorySize)`. All methods are synchronous
except where noted. `Core` may expose `static coreInfo` / `core.coreInfo`:

```js
{ id: 'mock', name: 'Mock-8', description: '...', mock: true,
  capabilities: { debugger: true, saveStates: true, audio: true,
                  breakpoints: true, disassembleAround: true, stepInstruction: true } }
```

### ROM and reset

| Method | Description |
| --- | --- |
| `loadROM(rom: Uint8Array)` | Load a ROM image and power on. May warn for oversized images. Must not keep a mutable reference to the caller's buffer. |
| `reset()` | Power-on reset. Keeps the loaded ROM and the current breakpoints. Resets CPU, RAM, counters, pending audio and re-renders the framebuffer. |

### Running

| Method | Description |
| --- | --- |
| `runFrame(inputMask?: number): FrameResult` | Run one video frame (up to the core's per-frame cycle budget) with the buttons in `inputMask` held. Always updates the framebuffer and generates audio before returning. |
| `stepInstruction(): StepResult` | Execute exactly one CPU instruction (debugger stepping). Breakpoints are ignored. Does not advance the frame counter or generate audio. Re-renders the framebuffer so MMIO writes become visible. When the CPU is halted nothing executes. |
| `isHalted(): boolean` | True after HALT/BRK or a fatal stop. A halted core keeps producing identical frames (`runFrame` returns `stopped: 'halt'/'brk'`, `cycles: 0`) until `reset()`. |
| `setBreakpoints(addresses: Iterable<number>)` | Replace the core's breakpoint set. Breakpoints are owned by the frontend (the debugger keeps them across `reset()`; they are cleared when a new ROM is loaded). |
| `getBreakpoints(): number[]` | Optional read-back, sorted ascending. |

```ts
interface FrameResult {
  stopped: 'frame' | 'breakpoint' | 'halt' | 'brk';
  breakpoint: number | null; // address when stopped === 'breakpoint'
  cycles: number;            // CPU cycles executed in this call
  instructions: number;      // instructions executed in this call
  frames: number;            // frame counter after the call
  ticks: number;             // total CPU cycles since reset after the call
}

interface StepResult {
  executed: boolean;
  halted: boolean;
  brk?: boolean;
  pc: number;                // PC after the step
  cycles: number;            // cycles of the executed instruction (0 if none)
  ticks: number;
  text?: string;             // disassembly of the instruction at the new PC
}
```

**Frame semantics**

- `runFrame` increments `frames` on every call, including calls that stop
  early on a breakpoint or halt.
- `ticks` counts executed CPU cycles since reset. The frontend shows `frames`
  and `ticks` in the debugger.
- A frame budget (e.g. 29780 cycles for a NES-like core) is filled with whole
  instructions; the budget may be overshot by less than one instruction, and a
  core may stop before the budget is used up (HALT, BRK, breakpoint).
- **Breakpoints**: before executing an instruction at `PC`, `runFrame` stops
  if `PC` is in the breakpoint set. The instruction at `PC` has **not**
  executed yet. When the frontend resumes after a breakpoint hit, the core
  ignores the breakpoint at that same `PC` once, so "Run" continues past it
  (see `ignoreBreakpoint` in `MockCore.runFrame`). `stepInstruction` never
  checks breakpoints.
- **Input**: `inputMask` is a 12-bit button mask (see §5). It must be applied
  before the first instruction of the frame and latched for the frame.

### Video

| Method | Description |
| --- | --- |
| `getFramebuffer(): Uint8ClampedArray` | RGBA8888 pixels, length `width * height * 4`, row-major, top-left origin, alpha 255. The array is reused across frames (the frontend blits it with `putImageData` after every `runFrame`/`stepInstruction`/`reset`/`loadState`). |
| `getScreenSize(): { width, height }` | Current framebuffer size. Must equal `system.screen.width/height` for the mock; real cores may change it per game mode, but keep it stable per frame. |

The frontend scales the canvas with `image-rendering: pixelated` and keeps
the display aspect ratio. Cores must render at native resolution (no internal
stretching).

### Audio

| Method | Description |
| --- | --- |
| `drainAudio(): Float32Array` | Mono samples in `[-1, 1]` generated since the last call. The frontend queues them into Web Audio and applies volume/mute. May return an empty array. |
| `getAudioSampleRate(): number` | Sample rate of the drained samples. Mock-8 uses 44100 Hz. |

Audio after a breakpoint/halt is drained normally; while paused no new
samples are generated and the frontend flushes queued audio.

### Save states

| Method | Description |
| --- | --- |
| `saveState(): object` | Return a plain JSON-serialisable object capturing everything needed to resume (CPU, RAM, counters, mapper/audio state, RNG). No functions, typed arrays or references to live buffers. |
| `loadState(state: object)` | Restore a state produced by `saveState()` (possibly after a JSON round trip). Validate the format and throw an `Error` with a readable message on mismatch/corruption. Must leave breakpoints untouched and re-render the framebuffer. |

The frontend stores states in `localStorage` as
`{ version, systemId, slot, romName, romHash, createdAt, thumbnail, state }`
(4 slots per system, one key per slot). `loadState` should validate the
system and may accept a different ROM image of the same system; the frontend
warns when `romHash` differs from the slots metadata. Real cores may include
their own format tag and version in `state`.

### Debugger

| Method | Description |
| --- | --- |
| `getDebugSnapshot(): CpuSnapshot` | Current CPU state for the debugger (see below). Must be cheap enough to call ~8 times per second. |
| `disassemble(address: number, count: number): DisasmLine[]` | Decode up to `count` consecutive instructions starting at `address`. |
| `disassembleAround?(pc, before = 3, after = 9): DisasmLine[]` | Optional. Return a disassembly window with up to `before` instructions above and `after` instructions from `pc` (the mock scans back at most 24 bytes and never wraps below address 0). When absent, the debugger falls back to `disassemble(pc, before + 1 + after)` (PC at the top). |
| `readMemory(address: number, length: number): Uint8Array` | Return a **copy** of a memory range (clamped to the end of memory). Default size is 64 KiB. |
| `getMemorySize(): number` | Optional. Total addressable bytes (default `0x10000`), used for address widths and range validation. |

```ts
interface CpuSnapshot {
  core?: string;               // 'mock'
  coreName?: string;           // 'Mock-8' (shown in the debugger)
  system?: string;
  registers: { A, B, C, D, E, H, L, F: number; PC: number; SP: number };
  flags: { z: boolean; n: boolean; c: boolean };
  pairs?: { BC: number; DE: number; HL: number };
  frames: number;
  ticks: number;
  cyclesPerFrame?: number;
  halted: boolean;
  haltReason: 'halt' | 'brk' | null;
  inputMask?: number;
  romSize?: number;
  romHash?: string;            // hex string, e.g. 'A1B2C3D4'
  memorySize?: number;
}

interface DisasmLine {
  address: number;             // address of the instruction
  bytes: number[];             // raw opcode bytes (1..n)
  length: number;              // byte length, equals bytes.length
  text: string;                // e.g. 'LD A,$05', 'CALL $0120', 'DB $E1'
}
```

The debugger panel is core-agnostic: it renders whatever the snapshot and
disassembly provide. For register naming, keep the A/B/C/D/E/H/L/F + PC/SP +
Z/N/C convention where it fits; cores with different register files can
still fill these fields with their closest equivalents (the labels are shown
as-is).

## 4. Frontend behaviour the core can rely on

- The core is created once per ROM/system load. Breakpoints are cleared on
  load and pushed via `setBreakpoints` whenever the debugger changes them.
- The frontend runs `runFrame` from `requestAnimationFrame` with a fixed
  timestep of `1000 / system.fps` ms and at most 4 catch-up frames.
- Pause/breakpoint/halt stop calls to `runFrame`; the framebuffer stays as
  last rendered. `stepInstruction` is only called while paused (the frontend
  pauses first).
- Save states are stored per system; `loadState` gets the exact object that
  `saveState` returned (after a JSON round trip).
- Dropped files are passed as a `Uint8Array` without extension checks; the
  core decides what it accepts and throws readable errors.

## 5. Input bitmask

```js
UP = 1<<0, DOWN = 1<<1, LEFT = 1<<2, RIGHT = 1<<3,
A = 1<<4,  B = 1<<5,  X = 1<<6,  Y = 1<<7,
L = 1<<8,  R = 1<<9,  START = 1<<10, SELECT = 1<<11
```

Keyboard and gamepad bindings are mapped to these bits by the frontend
(`input.js`, editable in the Controls dialog). The same constants are exported
as `INPUT_BITS` from `frontend/src/input.js`.

## 6. Reference core: Mock-8

`mock-core.js` implements the full interface with a small 8-bit CPU, 64 KiB
memory, a software renderer, a square-wave/triangle/noise audio unit, save
states and a disassembler. The memory map, MMIO bytes, flag rules and the
complete instruction set (with cycle counts) are documented at the top of
`mock-core.js`. Highlights:

- ROM: up to 32 KiB at `0x0000-0x7FFF`, entry at `0x0100` (or `0x0000` for
  images of 0x100 bytes or less). RAM: `0x8000-0xFFFF`.
- MMIO (inside RAM): `0xFF00/0xFF01` joypad (written by the core),
  `0xFF10/0xFF11` player position, `0xFF14` shockwave timer, `0xFF15`
  palette phase, `0xFF16` scanlines, `0xFF22/0xFF23` frame counter.
- The built-in demo ROM (`demo-rom.js`, 512 bytes, our own code) waits for the
  frame counter, reads input, moves a ship, fires rings, toggles palette and
  scanlines, and calls a subroutine to recenter. It is a small but real
  program, so registers, memory, disassembly, breakpoints and stepping all
  show meaningful activity.
- Any other file dropped on the window is loaded as raw Mock-8 code at
  `0x0100`; random data usually hits HALT/BRK quickly, which the UI shows
  ("CPU HALTED — PRESS RESET") while the synthetic scene stays visible.

## 7. Adding a real core (checklist)

1. Create `systems/<id>/` with a class implementing §3 (constructor takes
   `{ system, rom, ...options }`).
2. Keep it DOM-free. Put ROM parsing in its own module; never ship ROMs/BIOS.
3. Register the class in `frontend/src/core-registry.js` under the system id.
   `createCore()` then picks it automatically; the UI badge switches from
   "Mock-8 demo core" to the core name.
4. Run `npm test --prefix frontend` (logic tests) and open
   `http://localhost:3000/frontend/` to check the canvas, audio, save states
   and debugger.
5. If the core cannot implement the debugger yet, omit `getDebugSnapshot`;
   the panel shows "This core does not provide debugger data yet." instead of
   failing.
