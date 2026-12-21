# PolyCore core interface (v1)

This document defines the contract between the frontend/debugger and an
emulator core. The frontend only talks to cores through this interface, so
every system (NES, Game Boy, ...) can be built independently and plugged in
later without touching the UI. The reference implementation is
[`MockCore`](./mock-core.js) (Mock-8), which runs every system without a real
core as a demo. The NES is the first system on a real core:
[`NesAdapter`](./nes-adapter.js) bridges this interface to `core/` and
`systems/nes/` (see §7).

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
`coreIdForSystem(id)` and `hasRealCore(id)` expose that mapping, and
`createCore({ system, rom, coreId: 'mock' })` (or `options.core: 'mock'`)
forces a specific core, e.g. the Mock-8 demo on the NES.

```js
// core-registry.js
export const CORE_FACTORIES = {
  mock: async () => MockCore,
  nes: async () => NesAdapter, // frontend/src/nes-adapter.js -> core/ + systems/nes/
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
                  breakpoints: true, disassembleAround: true, stepInstruction: true,
                  graphics: false } }
```

`capabilities.graphics: true` means the core implements
`getGraphicsSnapshot()` (see Video); the debugger then shows its "PPU
Graphics" section (Nametable, Patterns, OAM, Palette). Cores without it
(Mock-8, capability `false`) hide the section.

### ROM and reset

| Method | Description |
| --- | --- |
| `loadROM(rom: Uint8Array)` | Load a ROM image and power on. May warn for oversized images. Must not keep a mutable reference to the caller's buffer. |
| `reset()` | Power-on reset. Keeps the loaded ROM and the current breakpoints. Resets CPU, RAM, counters, pending audio and re-renders the framebuffer. |

### Running

| Method | Description |
| --- | --- |
| `runFrame(inputMask?: number): FrameResult` | Run one video frame (up to the core's per-frame cycle budget) with the buttons in `inputMask` held. Always updates the framebuffer and generates audio before returning. May stop early on a breakpoint, a BRK (`stopped: 'brk'`, report only) or a real CPU halt (`stopped: 'halt'`). |
| `stepInstruction(): StepResult` | Execute exactly one CPU instruction (debugger stepping). Breakpoints are ignored. Does not advance the frame counter or generate audio. Re-renders the framebuffer so MMIO writes become visible. When the CPU is halted nothing executes (`executed: false`). Reports BRK via `brk: true` and `brkAddress`. |
| `isHalted(): boolean` | True only when the CPU is actually frozen (e.g. after a 6502 JAM/KIL instruction) or stopped fatally. A halted core keeps producing identical frames (`runFrame` returns `stopped: 'halt'`, `cycles: 0`) until `reset()`. A BRK is **not** a halt: it is a normal interrupt and `isHalted()` stays false. |
| `setBreakpoints(addresses: Iterable<number>)` | Replace the core's breakpoint set. Breakpoints are owned by the frontend (the debugger keeps them across `reset()`; they are cleared when a new ROM is loaded). |
| `getBreakpoints(): number[]` | Optional read-back, sorted ascending. |

```ts
interface FrameResult {
  stopped: 'frame' | 'breakpoint' | 'halt' | 'brk';
  breakpoint: number | null; // address when stopped === 'breakpoint'
  brk: number | null;        // address of the executed BRK when stopped === 'brk'
  cycles: number;            // CPU cycles executed in this call
  instructions: number;      // instructions executed in this call
  frames: number;            // frame counter after the call
  ticks: number;             // total CPU cycles since reset after the call
}

interface StepResult {
  executed: boolean;
  halted: boolean;
  brk?: boolean;
  brkAddress?: number | null; // address of the BRK when brk === true
  pc: number;                // PC after the step
  cycles: number;            // cycles of the executed instruction (0 if none)
  ticks: number;
  text?: string;             // disassembly of the instruction at the new PC
}
```

**Frame semantics**

- `frames` counts video frames. `MockCore` increments it on every call,
  including early stops. `NesAdapter` increments it when a frame completes or
  when a halted core is polled; a call that stops early on a breakpoint or on
  BRK leaves `frames` unchanged.
- `ticks` counts executed CPU cycles since the last reset; `reset()` sets it
  back to 0. The frontend shows `frames` and `ticks` in the debugger.
- A frame budget (e.g. 29780 cycles for a NES-like core) is filled with whole
  instructions; the budget may be overshot by less than one instruction, and a
  core may stop before the budget is used up (halt, BRK, breakpoint).
- **BRK** (`stopped: 'brk'`, `brk: address`): the 6502 BRK instruction is a
  real interrupt. It executes, pushes PC/flags and jumps through the IRQ/BRK
  vector; the CPU is **not** halted (`isHalted()` is false, snapshot
  `halted: false`). `runFrame` only reports it once and stops the frame loop
  early; the next `runFrame` continues at the interrupt handler.
  `stepInstruction` reports the same instruction as `brk: true`,
  `brkAddress`. The frontend shows a transient "BRK" status and toast and
  keeps running.
- **Halt** (`stopped: 'halt'`): the CPU is truly frozen (NES: JAM/KIL opcode,
  snapshot `halted: true`, `haltReason: 'halt'`, PC stays on the opcode).
  Further `runFrame` calls return `stopped: 'halt'` with `cycles: 0`;
  `stepInstruction` returns `executed: false`. Only `reset()` leaves this
  state.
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
| `getGraphicsSnapshot?(): GraphicsSnapshot` | Optional read-only view of video memory for the debugger's "PPU Graphics" section (`capabilities.graphics: true`). Must be side-effect free and return copies, never live core buffers. |

The frontend scales the canvas with `image-rendering: pixelated` and keeps
the display aspect ratio. Cores must render at native resolution (no internal
stretching).

```ts
interface GraphicsSnapshot {
  nametables: Uint8Array;  // NES: 2048 bytes physical nametable VRAM
  pattern: Uint8Array;     // NES: 8192 bytes CHR, both 4 KiB pattern tables
  oam: Uint8Array;         // NES: 256 bytes (64 sprites: Y, tile, attr, X)
  palette: Uint8Array;     // NES: 32 bytes, folded ($3F10/14/18/1C mirror $3F00/04/08/0C)
  paletteRgb: Uint8Array;  // NES: 192 bytes RGB for the 64 NES colour indices
  ctrl: number;
  mask: number;
  status: number;
  backgroundTable: number; // 0x0000 or 0x1000 (PPUCTRL bit 4)
  spriteTable: number;     // 0x0000 or 0x1000 (PPUCTRL bit 3)
  spriteHeight: number;    // 8 or 16 (PPUCTRL bit 5)
  mirroring: string;       // 'horizontal' | 'vertical' | 'single-screen' | 'four-screen'
  chrRam: boolean;         // CHR is writable RAM instead of ROM
}
```

The debugger renders the four views from this snapshot: Nametable as a 2 KiB
hex dump, Patterns as two 128×128 pixel previews of the 4 KiB banks drawn
with background palette 0, OAM as a 64-row sprite table (X/Y/tile/attr and
palette/flip/priority flags, off-screen entries dimmed) and Palette as BG 0–3
plus SPR 0–3 colour swatches with NES colour codes.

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
| `loadState(state: object)` | Restore a state produced by `saveState()` (possibly after a JSON round trip). Validate the format and throw an `Error` with a readable message on mismatch/corruption. Must leave breakpoints untouched and restore/re-render the framebuffer so the picture is right immediately after loading. |

The frontend stores states in `localStorage` as
`{ version, systemId, slot, romName, romHash, createdAt, thumbnail, state }`
(4 slots per system, one key per slot). `loadState` should validate the
system and may accept a different ROM image of the same system; the frontend
warns when `romHash` differs from the slots metadata. Real cores may include
their own format tag and version in `state`.

Real cores should include the rendered framebuffer and video position in
their state so that loading while paused shows the correct picture without
extra steps. The NES adapter stores `ppu.framebuffer` as a base64 string plus
the PPU position (`scanline`, `dot`, `frame`, `oddFrame`, `v`, `t`, `x`, `w`).
States saved before the framebuffer was added still load: the PPU/CPU state is
restored and the current pixels remain until the next frame is rendered.

### Debugger

| Method | Description |
| --- | --- |
| `getDebugSnapshot(): CpuSnapshot` | Current CPU state for the debugger (see below). Must be cheap enough to call ~8 times per second. |
| `disassemble(address: number, count: number): DisasmLine[]` | Decode up to `count` consecutive instructions starting at `address`. |
| `disassembleAround?(pc, before = 3, after = 9): DisasmLine[]` | Optional. Return a disassembly window with up to `before` instructions above and `after` instructions from `pc` (the mock and the NES adapter scan back at most 24 bytes and never wrap below address 0, so a window can start in data before a code block). When absent, the debugger falls back to `disassemble(pc, before + 1 + after)` (PC at the top). |
| `readMemory(address: number, length: number): Uint8Array` | Return a **copy** of a memory range (clamped to the end of memory). Default size is 64 KiB. |
| `getMemorySize(): number` | Optional. Total addressable bytes (default `0x10000`), used for address widths and range validation. |

```ts
// Two register layouts exist. Mock-8 (arch omitted or 'mock-8'):
//   registers { A,B,C,D,E,H,L,F, PC, SP }, flags { z,n,c }, pairs { BC,DE,HL }.
// 6502 (arch: '6502', real NES core):
//   registers { A,X,Y,P, PC, SP }, flags { n,v,d,i,z,c }, no pairs.
interface CpuSnapshot {
  core?: string;               // 'mock' | 'nes'
  coreName?: string;           // 'Mock-8' | 'NES 6502' (shown in the debugger)
  system?: string;
  arch?: 'mock-8' | '6502';    // selects the register/flag layout in the panel
  registers: Record<string, number>;
  flags: Record<string, boolean>;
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
  // NES adapter extras (read-only summaries): mapper { id, name }, region,
  // ppu { scanline, dot, frame, ctrl, mask, status, v, t, x, w, mirroring }.
  // halted/haltReason mirror the real CPU state (JAM/KIL halt); BRK is not a halt.
}

interface DisasmLine {
  address: number;             // address of the instruction
  bytes: number[];             // raw opcode bytes (1..n)
  length: number;              // byte length, equals bytes.length
  text: string;                // e.g. 'LD A,$05', 'LDA #$12', 'JSR $C000'
}
```

The debugger panel is core-agnostic: it renders whatever the snapshot and
disassembly provide. With `arch: '6502'` it shows the 6502 layout (A, X, Y,
P, PC, SP and flags N, V, D, I, Z, C, no register pairs); other snapshots use
the 8-bit layout (A/B/C/D/E/H/L/F + PC/SP, Z/N/C and the BC/DE/HL pairs).

## 4. Frontend behaviour the core can rely on

- The core is created once per ROM/system load. Breakpoints are cleared on
  load and pushed via `setBreakpoints` whenever the debugger changes them.
- The frontend runs `runFrame` from `requestAnimationFrame` with a fixed
  timestep of `1000 / system.fps` ms and at most 4 catch-up frames.
- Pause/breakpoint/halt stop calls to `runFrame`; the framebuffer stays as
  last rendered. `stepInstruction` is only called while paused (the frontend
  pauses first). BRK does not stop the loop: the frontend shows a transient
  "BRK · 0x…" status and toast and keeps running; the next frame continues at
the IRQ vector.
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

## 7. Real core adapter: NES

[`nes-adapter.js`](./nes-adapter.js) (`NesAdapter`, `coreInfo.id = 'nes'`,
`mock: false`, `capabilities.graphics = true`) wraps the shared NES core.
Round 3 made a few small changes inside the core so the adapter can expose
the real state: `Cpu6502` flags BRK (`brkHit`/`brkAddress`) and treats JAM/KIL
as a real halt, `Cpu6502.reset()` zeroes `cycles`/`instructions` (reset used
to add 7 cycles), `Ppu` keeps the framebuffer in its save states, and
`Nes.runFrame()` stops when the CPU is halted. The graphics views only read
PPU memory that was already reachable (`ppu.vram`, `ppu.ppuBusRead`,
`ppu.oam`, `ppu.palette`); no new read access was needed in the core.

- **ROM loading** goes through `core/Cartridge.js` (`RomLoader`) with the iNES /
  NES 2.0 format registered from `systems/nes/InesParser.js`
  (`registerNesRomFormat`). Invalid images throw the loader/core errors; the
  core supports mappers 0–4 (NROM, MMC1, UxROM, CNROM, MMC3) and rejects
  others with "mapper N is not supported". The constructor needs an iNES ROM
  (`rom`), otherwise it throws.
- **Runtime** is `systems/nes/Nes.js` (6502 CPU, PPU, APU, mapper 0).
  `runFrame` drives `Nes.step()` itself until the PPU finishes a frame
  (~29780 CPU cycles, 60.0988 Hz), a breakpoint PC is reached, a BRK executes
  or the CPU halts. On BRK it returns `stopped: 'brk'`, `brk: address` with
  `frames` unchanged; the CPU has already jumped through the IRQ vector, so
  the next call just continues. On a JAM/KIL opcode it returns
  `stopped: 'halt'` with `cycles: 0` and `frames` incremented; the JAM
  instruction itself costs 2 cycles. `isHalted()` mirrors `nes.cpu.halted` and
  stays true (0 cycles per call) until `reset()`.
- **Input** maps the 12-bit frontend mask to the NES controller byte via
  `setController(0, byte)`; X/Y/L/R have no NES equivalent and are ignored.
- **Video**: the PPU RGBA framebuffer is copied into a reused
  `Uint8ClampedArray` (alpha 255). **Audio**: `apu.drainSamples()` at the APU
  sample rate (44100 Hz, or the `sampleRate` option).
- **Graphics** (`getGraphicsSnapshot()`): side-effect-free copies of
  `nametables` (2048 bytes, physical nametable RAM), `pattern` (8192 bytes,
  both 4 KiB banks from CHR ROM/RAM via `ppuBusRead`), `oam` (256 bytes),
  `palette` (32 bytes, folded per `$3F10/$3F14/$3F18/$3F1C` mirroring),
  `paletteRgb` (192 bytes, NES master palette) plus `ctrl`, `mask`, `status`,
  `backgroundTable`, `spriteTable`, `spriteHeight`, `mirroring` and `chrRam`.
  The debugger's "PPU Graphics" section shows Nametable (hex), Patterns
  (two 128×128 previews), OAM (64 sprites with flags) and Palette (BG/SPR
  swatches); Mock-8 hides the section.
- **Save states**: `Nes.serializeState()` / `deserializeState()` with
  `system: 'nes'` validation; invalid or incomplete states throw readable
  errors. The state includes the framebuffer (`ppu.framebuffer`, base64 of
  the 245,760 RGBA bytes) and the PPU position (`scanline`, `dot`, `frame`,
  `oddFrame`, `v`, `t`, `x`, `w`), so loading while paused shows the saved
  picture immediately. A corrupt or wrong-length framebuffer throws
  "Invalid PPU framebuffer in save state"; older states without the field
  still load and keep the current pixels until the next frame. Breakpoints
  survive `loadState`.

Debugger support on the real core:

- **Registers/flags**: A, X, Y, P, SP, PC and N, V, D, I, Z, C from the 6502
  CPU, plus `frames`, `ticks` (`cpu.cycles`, zeroed by `reset()`), instruction
  count, mapper, region, PPU position (`scanline`, `dot`, `frame`, `ctrl`,
  `mask`, `status`, `v`, `t`, `x`, `w`, `mirroring`) and the ROM hash (FNV-1a).
  `halted`/`haltReason` come from the real CPU state: a JAM/KIL halt sets
  `halted: true`, `haltReason: 'halt'`; BRK never halts.
- **Memory**: `readMemory` returns copies. `$0000-$1FFF` (2 KiB RAM mirrors)
  and `$4020-$FFFF` (PRG-ROM / PRG-RAM via `mapper.cpuRead`) are side-effect
  free; `$2000-$401F` (PPU/APU/IO) go through `bus.read8`, so reading them has
  the same side effects as the CPU ($2002 clears VBlank, $2007 advances the
  VRAM address, $4016 clocks the controller). The memory hex viewer shows the
  CPU address space only; the PPU Graphics section reads VRAM/CHR/OAM/palette
  via `getGraphicsSnapshot()` and is side-effect free.
- **Disassembly**: own 6502 decoder using the core's `OPCODES` table (all
  151 official and 105 unofficial opcodes; JAM/KIL shows as `JAM`, the other
  unofficial opcodes use their real names and lengths). `disassembleAround`
  scans back at most 24 bytes and never below address 0.
- **Stepping/breakpoints**: `stepInstruction` executes one 6502 instruction
  (breakpoints ignored; generated audio is discarded) and returns `brk`,
  `brkAddress`, `halted`. A halted core returns `executed: false`. Breakpoints
  stop `runFrame` before the instruction and are skipped once on resume, like
  Mock-8.

Known gaps:

- Mapper 5+ are rejected by the core's mapper registry; the adapter passes
  mappers 0–4 (NROM, MMC1, UxROM, CNROM, MMC3) through unchanged.
- The Nametable view shows the first 2 KiB bank of the nametable RAM. Horizontal
  and vertical mirroring show the same 2 KiB; four-screen nametables 2/3
  (`$2800-$2FFF`) are not part of the view. It is a hex view, not a rendered
  tilemap.
- The CPU memory hex viewer still triggers bus side effects for `$2000-$401F`
  (see above); only the graphics views and RAM/PRG reads are side-effect free.
- The framebuffer makes save states larger: the base64 string is 327,680
  characters, so one slot is roughly 360 KB in localStorage (4 slots ≈ 1.5 MB).
- The BRK status/toast is transient (1.6 s); the emulation keeps running and
  the debugger status returns to RUNNING.
- A JAM/KIL instruction itself costs 2 cycles and then freezes the CPU
  (`cycles: 0` on every later call until reset).
- PPU/Mapper/APU limitations of the core (dot-pipeline edge cases, MMC1/MMC3
  approximations, DMC DMA stalls) are listed in the root README.

## 8. Adding a real core (checklist)

1. Create `systems/<id>/` with a class implementing §3 (constructor takes
   `{ system, rom, ...options }`).
2. Keep it DOM-free. Put ROM parsing in its own module; never ship ROMs/BIOS.
3. Register an adapter in `frontend/src/core-registry.js` under the system id
   (pattern: `NesAdapter` in `nes-adapter.js`). `createCore()` then picks it
   automatically; the system selector marks it as "real core" and the status
   bar shows the core label instead of "Mock-8 demo core".
4. Run `npm test --prefix frontend` (logic tests) and open
   `http://localhost:3000/frontend/` to check the canvas, audio, save states
   and debugger.
5. If the core cannot implement the debugger yet, omit `getDebugSnapshot`;
   the panel shows "This core does not provide debugger data yet." instead of
   failing.
