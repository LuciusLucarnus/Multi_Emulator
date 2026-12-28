# PolyCore core interface (v1)

This document defines the contract between the frontend/debugger and an
emulator core. The frontend only talks to cores through this interface, so
every system (NES, Game Boy, ...) can be built independently and plugged in
later without touching the UI. The reference implementation is
[`MockCore`](./mock-core.js) (Mock-8), which runs every system without a real
core as a demo. The NES is the first system on a real core:
[`NesAdapter`](./nes-adapter.js) bridges this interface to `core/` and
`systems/nes/` (see §7). Game Boy / Color is described in §8 and Sega Master
System / Game Gear in §9.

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
  gb: async () => GbAdapter,   // frontend/src/gb-adapter.js -> systems/gb/ (WASM)
  sms: async () => SmsAdapter, // frontend/src/sms-adapter.js -> systems/sms/ (sms + gg)
  gg: async () => SmsAdapter,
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
(Mock-8, capability `false`) hide the section. `capabilities.rewind: true`
means the core implements the optional rewind API below; the frontend then
shows the rewind buttons and available-seconds display.

### Rewind (optional, round 16)

| Method | Description |
| --- | --- |
| `getRewindInfo?(): RewindInfo` | Snapshot of the rewind ring buffer: `{ enabled, capacity, frames, canRewind, seconds, fixedFrames }` (the adapter adds `fps`). `fixedFrames` is the configured fixed frame count or `null` for seconds-based capacity. |
| `rewindFrames?(frames: number): number` | Step back up to `frames` captured frames, restoring CPU/APU/PPU/framebuffer; returns the number of frames moved. The adapter drops audio from the abandoned future and syncs the framebuffer. |
| `setRewindOptions?(config)` | Live reconfiguration (`{ seconds }`, `{ frames }`, `{ capacity }` or `false`); returns whether the buffer changed. The frontend calls it when the Controls-dialog rewind length changes. |
| `getRewindMemoryBytes?(): number` | Optional adapter extension (round 18, NES): estimated JS-heap bytes of the snapshots currently in the rewind ring (numbers, strings, arrays and typed-array buffers). Per-snapshot sizes are cached in a WeakMap, shared ArrayBuffers are counted once, and new measuring work is capped at about 8 ms per call, so the value fills up over the next calls; 0 when rewind is empty. The frontend shows it as `Rewind-Puffer` in the performance overlay. |

The NES adapter captures one snapshot per completed frame (`runFrame`), accepts
`rewind`, `rewindSeconds` or `rewindFrames` in its constructor and stores the
length as the `rewindSeconds` setting (1–30 s, default 5 s).

### Input recording and replay (optional, round 17)

| Method | Description |
| --- | --- |
| `startInputRecording?(options)` | Start collecting one entry per NES frame: controller bytes (ports 0–3) and an end-of-frame state checksum (`hashNesState`). |
| `isInputRecording?(): boolean` / `getInputRecording?()` | Read whether recording is active and the live `InputRecording` (including `frames`, `startFrame`). |
| `stopInputRecording?()` | Stop and return the finished `InputRecording` (or `null` when none ran). |
| `parseInputRecording?(data)` | Build an `InputRecording` from JSON text or a decoded object; throws clear errors for invalid/incomplete data. |
| `serializeRecording?(recording)` | Return the plain JSON-safe object (`version`, `system`, `region`, `fps`, `devices`, `startFrame`, `frames` with `frame`, `buttons`, `checksum`). |
| `replayInputRecording?(recording, options)` | Apply the recorded inputs from `startFrame` on and compare each frame checksum (`verify: true`). |
| `getInputReplayInfo?(): InputReplayInfo` | `{ active, completed, ok, verify, strict, replayStartFrame, replayEndFrame, totalFrames, replayedFrames, mismatchCount, mismatches, firstMismatch, currentFrame }`; `firstMismatch` is `{ frame, expected, actual }`. |
| `stopInputReplay?()` | Stop an active replay and return the replay info. |

`resetCold?()` (NES adapter) rebuilds the cartridge and core from the loaded ROM
bytes so a replay starts from the same power-on state; plain `reset()` keeps
VRAM/palette/OAM and is not enough for frame-exact replays. The frontend shows
the German summaries from `recording.js` (`Lauf identisch …` or `Abweichung ab
Frame F …`) and maps core save-state errors to a banner while keeping the
original core message.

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
  nametables: Uint8Array;  // NES: 2048 bytes nametable bank 1 ($2000-$27FF)
  nametables2?: Uint8Array; // NES: 2048 bytes four-screen bank ($2800-$2FFF)
  pattern: Uint8Array;     // NES: 8192 bytes CHR, both 4 KiB pattern tables
  oam: Uint8Array;         // NES: 256 bytes (64 sprites: Y, tile, attr, X)
  palette: Uint8Array;     // NES: 32 bytes, folded ($3F10/14/18/1C mirror $3F00/04/08/0C)
  paletteRgb: Uint8Array;  // NES: 192 bytes RGB for the 64 NES colour indices
  ctrl: number;
  mask: number;             // PPUMASK including grayscale (bit 0) and emphasis (bits 5-7)
  region?: 'ntsc' | 'pal' | 'dendy'; // NES cartridge region (PAL/Dendy swap red/green emphasis)
  status: number;
  backgroundTable: number; // 0x0000 or 0x1000 (PPUCTRL bit 4)
  spriteTable: number;     // 0x0000 or 0x1000 (PPUCTRL bit 3)
  spriteHeight: number;    // 8 or 16 (PPUCTRL bit 5)
  mirroring: string;       // 'horizontal' | 'vertical' | 'single-screen' | 'four-screen'
  chrRam: boolean;         // CHR is writable RAM instead of ROM
  scrollX: number;         // 0..255, coarse/fine X from t and x
  scrollY: number;         // 0..255 (t coarse/fine Y; values >= 240 show attribute rows)
  scrollNtX: number;       // 0 or 1, base nametable X bit of t
  scrollNtY: number;       // 0 or 1, base nametable Y bit of t
}
```

The debugger renders the four views from this snapshot: Nametable as a 2 KiB
hex dump (with a bank switch between `$2000-$27FF` and the four-screen bank
`$2800-$2FFF` when `nametables2` is present) or as a 256×240 tilemap of the
actual PPU output (scroll offset, horizontal/vertical/four-screen/single-screen
mirroring, optional sprite overlay; tile clicks report tile index, palette,
attribute, nametable/bank and tile coordinates); Patterns as two 128×128 pixel
previews of the 4 KiB banks drawn with background palette 0; OAM as a 64-row
sprite table (X/Y/tile/attr and palette/flip/priority flags, off-screen entries
dimmed); and Palette as BG 0–3 plus SPR 0–3 colour swatches with NES colour
codes. For NES the Palette tab also has Grayscale/Red/Green/Blue switches
(round 16): they call the adapter's optional `setPpuMask(value)` to write
PPUMASK ($2001) into the running core, show the live register value and region,
and render swatches/patterns/tilemap with the PPU's grayscale and emphasis
attenuation (PAL/Dendy swap red and green emphasis). The GB/GBC `getGraphicsSnapshot()` uses `kind: 'gb'` with `vram`,
`oam`, `bgCram`, `objCram`, `dmgColors`, `registers`, `cgb` and `system`; its
views are described in §8. The SMS/GG `getGraphicsSnapshot()` uses
`kind: 'sms'` with `vram`, `cram`, `registers`, `mode`, `scroll`, `lineIrq`,
`psg`, `z80` and `mapper`; its views are described in §9.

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
their own format tag and version in `state`. SMS/GG states use
`format: 'polycore-sms-state'`, `version: 1`, `model: 'sms' | 'gg'` and the
core's `saveState()` object as `core` (see §9).

Real cores should include the rendered framebuffer and video position in
their state so that loading while paused shows the correct picture without
extra steps. The NES PPU stores `ppu.framebuffer` compactly as
`{ format: 'nes-palette-rle-v1', data }` (base64 of 2-byte `[paletteIndex,
runLength]` pairs, 1–255 pixels per run, fallback to raw base64 for
non-palette pixels) plus the PPU position (`scanline`, `dot`, `frame`,
`oddFrame`, `v`, `t`, `x`, `w`). States from earlier rounds with a raw base64
string (245,760 RGBA bytes) still load, as do states without `ppu.framebuffer`:
the PPU/CPU state is restored and the current pixels remain until the next
frame is rendered. The GB adapter stores the core's PGB5 blob (PGB1 magic,
version 5) as base64 (`format: 'polycore-gb-wasm'`, `version: 5`) with
`system: 'gb'` or `'gbc'`; `loadState` accepts both tags on either descriptor
and accepts old v1–v4 states: the core verifies the checksum and converts
legacy blobs to v5 (see §8).

### Debugger

| Method | Description |
| --- | --- |
| `getDebugSnapshot(): CpuSnapshot` | Current CPU state for the debugger (see below). Must be cheap enough to call ~8 times per second. |
| `disassemble(address: number, count: number): DisasmLine[]` | Decode up to `count` consecutive instructions starting at `address`. |
| `disassembleAround?(pc, before = 3, after = 9): DisasmLine[]` | Optional. Return a disassembly window with up to `before` instructions above and `after` instructions from `pc` (the mock and the NES adapter scan back at most 24 bytes and never wrap below address 0, so a window can start in data before a code block). When absent, the debugger falls back to `disassemble(pc, before + 1 + after)` (PC at the top). |
| `readMemory(address: number, length: number): Uint8Array` | Return a **copy** of a memory range (clamped to the end of memory). Default size is 64 KiB. |
| `getMemorySize(): number` | Optional. Total addressable bytes (default `0x10000`), used for address widths and range validation. |

```ts
// Four register layouts exist. Mock-8 (arch omitted or 'mock-8'):
//   registers { A,B,C,D,E,H,L,F, PC, SP }, flags { z,n,c }, pairs { BC,DE,HL }.
// SM83 (arch: 'sm83', real GB/GBC core):
//   registers { A,F,B,C,D,E,H,L, PC, SP }, flags { z,n,h,c }, pairs { BC,DE,HL };
//   extras cgb, doubleSpeed, ime, eiPending, haltBug, locked, ppu, header.
// 6502 (arch: '6502', real NES core):
//   registers { A,X,Y,P, PC, SP }, flags { n,v,d,i,z,c }, no pairs.
// Z80 (arch: 'z80', real SMS/GG core):
//   registers { A,F,B,C,D,E,H,L,IX,IY,I,R, PC, SP }, flags { s,z,h,pv,n,c },
//   pairs { BC,DE,HL,IX,IY } plus alt ({ A,F,B,C,D,E,H,L }) and interrupt
//   { im,iff1,iff2,halted,eiDelay,irqLine,nmiPending }.
interface CpuSnapshot {
  core?: string;               // 'mock' | 'nes' | 'gb' | 'sms'
  coreName?: string;           // 'Mock-8' | 'NES 6502' | 'GB/GBC SM83' | 'SMS/GG Z80' | 'Sega Z80'
  system?: string;
  arch?: 'mock-8' | '6502' | 'sm83' | 'z80'; // selects the register/flag layout
  registers: Record<string, number>;
  flags: Record<string, boolean>;
  pairs?: { BC: number; DE: number; HL: number; IX?: number; IY?: number };
  frames: number;
  ticks: number;               // zero-based CPU tick counter (cpu.cycles), zeroed by reset()
  cycleBase?: number;          // NES Round 37: absolute-cycle base (7 after the 7-cycle reset)
  absoluteCycles?: number;     // NES Round 37: cycleBase + cycles (first opcode at absolute cycle 7)
  cyclesPerFrame?: number;
  halted: boolean;
  haltReason: 'halt' | 'brk' | null;
  inputMask?: number;
  romSize?: number;
  romHash?: string;            // hex string, e.g. 'A1B2C3D4'
  memorySize?: number;
  // NES adapter extras (read-only summaries): mapper { id, name }, region,
  // inputDevices, zappers [{ port, active, device, x, y, trigger, persistence,
  // afterglow, decayTauLines, voltage, light, bits, ... }],
  // ppu { scanline, dot, frame, ctrl, mask, status, v, t, x, w, mirroring }.
  // halted/haltReason mirror the real CPU state (JAM/KIL halt); BRK is not a halt.
  // SMS/GG adapter extras: model, region, z80Halted, alt, pairs, interrupt
  // { im, iff1, iff2, halted, eiDelay, irqLine, nmiPending }, vdp, psg, mapper.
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
P, PC, SP and flags N, V, D, I, Z, C, no register pairs); with `arch: 'sm83'`
it shows the SM83 layout (A/B/C/D/E/H/L/F + 16-bit PC/SP, flags Z/N/H/C and
the BC/DE/HL pairs, plus a Mode counter DMG/CGB from `cgb`/`doubleSpeed`);
with `arch: 'z80'` it shows the Z80 layout (A/F/B/C/D/E/H/L + IX/IY/I/R/PC/SP,
flags S/Z/H/PV/N/C, pairs BC/DE/HL/IX/IY, alternate registers and interrupt
status IM/IFF/HALT); with `arch: 'mips'` it shows the R3000A layout (32 GPRs
`$zero`–`$ra`, `PC`, `HI`/`LO`, all 8 hex digits, no flags/pairs subrows) and
the PSX tabs State/COP0/Memory/System; other snapshots use the Mock-8 layout (A/B/C/D/E/H/L/F +
PC/SP, Z/N/C and the BC/DE/HL pairs). For `arch: '6502'` snapshots the
counters show both `Ticks` (`cpu.cycles`, zero-based since reset) and
`Absolute` (`cycleBase + cycles`, including the 7 reset cycles); each value
reads `not available` when the snapshot does not provide the field.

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
as `INPUT_BITS` from `frontend/src/input.js`. Round 18 keeps separate gamepad
maps for NES (`padMaps.nes`) and Game Boy (`padMaps.gb`; GBC uses the same GB
map); round 21 adds `padMaps.sms` for SMS and Game Gear (both use the same
map, default A = button 1, B = button 2, Start = Pause/Start). A left-stick
deadzone (`padDeadzone`, 0.10–0.80, default 0.45) applies to all systems;
other systems fall back to the legacy global `padMap`.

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
`Nes.runFrame()` stops when the CPU is halted. Round 4 added side-effect-free
read methods for the memory view (`Ppu.peekReg`, `Apu.peekStatus`,
`Nes.peekController`/`peekIo`/`peekRead`) and changed `Ppu.saveState`/
`loadState` to store the framebuffer as palette-index RLE while still reading
the old base64 string; no other core behaviour changed.

- **ROM loading** goes through `core/Cartridge.js` (`RomLoader`) with the iNES /
  NES 2.0 format registered from `systems/nes/InesParser.js`
  (`registerNesRomFormat`). Invalid images throw the loader/core errors; the
  core supports mappers 0–7, 9, 10, 11, 16, 18, 19, 21, 22, 23, 24, 25, 26, 28,
  30, 33, 48, 64, 66, 67, 68, 69, 71, 85, 111, 158, 159, 210, 215 and 232
  (NROM, MMC1, UxROM, CNROM, MMC3/MMC6 with NES 2.0 submitters 0–5 and
  `$A000` bit-3 four-screen, MMC5, Mapper 6 MMC3 clone, AxROM, MMC2, MMC4,
  Color Dreams, Bandai FCG, Jaleco SS88006, Namco 163, Konami VRC2/VRC4
  variants, VRC6a/VRC6b, Action 53, UNROM 512, Taito TC0190/TC0690, Tengen
  RAMBO-1, GxROM, Sunsoft-3/4, Sunsoft FME-7 + 5B audio, Camerica, VRC7 FM,
  Cheapocabra, Namco 175/340 (mapper 210 sub 1/2, no bus conflicts per NESdev),
  Sugar Softec UNL-8237 (mapper 215) and Codemasters Quattro). VRC6 (two pulses +
  sawtooth), Namco 163 (eight wavetable channels), Sunsoft 5B (three pulses
  + noise, amplifier filter and $0E/$0F I/O ports) and VRC7 FM expansion
  audio is mixed into `apu.mix()`/samples via the mapper `audioMix` hook. Unsupported mapper IDs (for example 8, 12 or 22) are
  rejected with "NES mapper N is not supported yet (supported mappers: ...)",
  which lists the registered IDs. The constructor needs an iNES ROM (`rom`),
  otherwise it throws.
- **ROM info**: `frontend/src/rom-info.js` exports `inspectNesRom(bytes)`,
  `formatNesRomInfo(info)`, `nesMapperName(id, submapper)`,
  `NES_MAPPER_NAMES` and `NES_KNOWN_SUBMMAPPERS`. The header-only helper works
  without a core (also for unsupported mappers) and reports mapper ID/name,
  supported flag, PRG size, CHR size (or CHR RAM size), NES 2.0 format and
  submapper, plus a short `Unknown NES 2.0 submapper N (mapper M)` warning for
  non-zero submappers outside the known sets (mapper 4 0–5 with 1 = MMC6 and
  5 = T9552,
  mapper 5 0/1, mapper 11 0/1/2, mapper 16 0/4/5, mapper 21 0–4, mapper 23
  0–3, mapper 25 0–4, mapper 30 0–4, mapper 210 0/1/2 with 1 = Namco 175 and
  2 = Namco 340, mapper 215 0/1 and mapper 232 0/1 with 1 = Aladdin). The app
  shows the one-line summary in the status bar element
  `#rom-info` after loading an NES ROM and also keeps it visible with
  `supported = no` when an unsupported mapper fails to start (the normal
  load-error toast still appears).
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
  The adapter also exposes the core's selectable input devices (Round 11/12):
  `setInputDevice(port, type)` / `setInputDevices(devices)` / `setFourScore()`,
  `getInputDevices()` and `getInputState()` (`standard`, `none`, `fourScore`,
  `zapper`; Four Score uses controllers 0..3). `setZapper(x, y, options)` (or
  the object overload / `setLightgun()` alias) configures the Zapper on port 1
  by default (player 1 → port 1, player 2 → port 0), with `persistence` /
  `whiteLines` / `decayLines` / `afterglow` in scanlines (default 26, 0 = direct
  beam window only), `trigger`, `windowDots`, `radius`, `lightThreshold` and
  `enabled`; `setZapperTrigger(pressed, port)` drives the half-pull bit and
  `clearZapper(port?)` restores standard controllers. The analog afterglow
  state is observable through `getZapper(port?)` (live `Zapper` object) and
  side-effect-free `getZapperState(port?)` (`voltage`, `lastPpuTime`,
  `decayTauLines`, `afterglow`, `light` bit, `bits`); the debug snapshot adds
  `inputDevices` and `zappers`. `applyOptions({ inputDevices, zapper, lightgun })`
  applies live options: the Controls dialog's `lightgun` object enables the
  Zapper on port 1 (player 1) and updates its coordinates, and `lightgun: null`
  clears a Zapper previously enabled that way. Manual zapper configurations
  survive unrelated `applyOptions` calls. The per-frame input mask never
  overwrites the port-1 zapper device; `reset()` keeps device/pose/persistence
  but drops capacitor charge, `loadROM()` re-applies the device/zapper
  configuration to the fresh core, and `saveState()` / `loadState()` include
  `inputState.zappers[]` with `persistence`, `voltage` and `lastPpuTime` so the
  analog afterglow resumes exactly.
- **Video**: the PPU RGBA framebuffer is copied into a reused
  `Uint8ClampedArray` (alpha 255). **Audio**: `apu.drainSamples()` at the APU
  sample rate (44100 Hz, or the `sampleRate` option).
- **Graphics** (`getGraphicsSnapshot()`): side-effect-free copies of
  `nametables` (2048 bytes, nametable bank 1 = `$2000-$27FF`), `nametables2`
  (2048 bytes, `ppu.vram[0x800..0xFFF]`, the four-screen bank `$2800-$2FFF`),
  `pattern` (8192 bytes, both 4 KiB banks from CHR ROM/RAM via `ppuBusRead`),
  `oam` (256 bytes), `palette` (32 bytes, folded per `$3F10/$3F14/$3F18/$3F1C`
  mirroring),   `paletteRgb` (192 bytes, NES master palette) plus `ctrl`, `mask`,
  `status`, `backgroundTable`, `spriteTable`, `spriteHeight`, `mirroring`,
  `chrRam` and the live scroll state (`scrollX`/`scrollY` from fine X/Y and
  coarse X/Y, `scrollNtX`/`scrollNtY` from the nametable bits of `t`).
  Round 13 adds `mmc5` (null for mappers without MMC5 state; otherwise
  `{ variant, prgMode, chrMode, exramMode, exram (1024-byte copy),
  prgRegs[4], prgSlots[4] { slot, address, ram, romBank, ramBank },
  prgRamWritable, ramProtect1/2, wramBase, prgBanks, chrBanks,
  chrRegisters[12], chrHigh, lastChrSet, ntMap[4], fillTile, fillAttr,
  split { enabled, right, threshold, scroll, bank, scanline, y, active },
  irq { target, enabled, pending, inFrame, scanlineCounter, line,
  pcmIrqEnabled, pcmIrqTripped, status5204 }, pcm { value, mode,
  soundEnable, level }, multiplier { a, b, product } }`). Round 27 adds
  `isMmc5a` and `mmc5a { portControl, portData, timerValue, timerRunning,
  timerIrqFlag }` from the Mapper5 fields; every field is copied only when
  the core provides it (typed arrays included, `lastChrSet` as boolean), so
  older/partial mapper objects omit fields and the debugger shows `not
  available` instead of invented zeros. Round 30 extends `mmc5a` with
  `pinInputCl3`, `pinInputSl3`, `cl3Strobes`, `sl3Strobes` and `lastStrobe`
  (`{ pin, kind, address, cycle, dot }` or `null`, copied field by field
  from the live core); missing MMC5A/timer fields are omitted, so the
  debugger still uses `not available` or `none yet` for a recorded empty
  strobe. Round 28 adds the Round-34 ExRAM
  same-dot arbitration fields `exramArbitration { cpuWins, ppuWins }`,
  `exramPendingWrites[] { dot, address, value, previous, mode }` and
  `exramLastConflict { dot, address, mode, winner } | null`; they are copied
  only when present (a real `null` conflict stays `null`, a missing field is
  omitted), so the debugger shows `none yet` only for a recorded empty
  conflict and `not available` for missing values.   `saveStateMapperBlocks()`
  reads the same fields plus `ppuTotalDots` from the NES2
  `payload.ppu.totalDots` for MMC5 version 2 blocks; MMC5 v1 blocks keep the
  plain `{ name, version }` shape. Round 30 reads MMC5 version 3 blocks with
  those v2 fields plus `mmc5a { portControl, portData, pinInputCl3,
  pinInputSl3, cl3Strobes, sl3Strobes, lastStrobe, timerValue, timerRunning,
  timerIrqFlag }` (every missing field stays `null` and a missing `lastStrobe`
  key stays absent; a stored `null` stays `null`). Version 2 blocks that
  already carry MMC5A fields get the same group, old v2 blocks without them
  keep the previous shape, and version 1 blocks keep the plain shape. MMC5
  blocks newer than v3 return `{ name: 'MMC5', version, unsupported: true,
  latestVersion: 3 }` from `saveStateMapperBlocks()`; `mapperBlockLegacy()`
  flags v1/v2 and `mapperBlockUnsupported()` flags v4+. The shelf labels old
  blocks `Mapper MMC5 v2 (alt)` / `v1 (alt)` (EN `old`) and rejects v4+ with
  `abgelehnt: MMC5 v4 wird nicht unterstützt (unterstützt v1–v3)`; the load
  button stays visible on a rejected slot so a click runs the core's real
  rejection and shows the alert banner with the exact core message.
  `describeSaveStateError()` also explains the core's `unsupported
  mapper state version N (expected ...)` message. Round 31 adds
  `saveStateCpuBlock()` and `saveStateApuBlock()`: the shelf shows the NES2
  `payload.cpu` version (`CPU v2`, EN/DE; old v1 or unversioned CPU blocks
  `CPU v1 (alt · mit Default geladen)` / `old · loaded with defaults` and load
  with `cycleBase 0`, with a load toast naming the default) and the
  `payload.apu` version (`APU v2` / old `APU v1` with defaults). CPU v3+ is
  marked `unsupported` with `latestVersion: 2` and rejected like mapper v4;
  `describeSaveStateError()` explains the core's `unsupported CPU state
  version N` message too. `apuMixer`
  (`{ window: 60, frames, channels: ['pulse1','pulse2','triangle','noise',
  'dmc','pcm','mix'], history[{ frame, ...levels }], peaks, current, last,
  sampleRate }`, levels normalised to 0..1, mix up to 1.25). Round 30 adds
  optional APU/CPU IRQ fields, copied only when the core provides them:
  `frameStatusReads[] { cycle, setAtRead }`, `frameIrq`, `frameIrqInhibit`,
  `frameMode5`, `frameStep`, `dmcIrq`, `irqPollDelayed` and `irqLine` (and
  `getDebugSnapshot().irqPollDelayed`). The `$4015` projection resolves all
  status bits at the read cycle with length clocks, a read-only DMC shadow
  (max 64 events) and the frame-IRQ window; the debugger labels that as a
  model note, not an error. The mixer
  history is sampled once per frame (peak every 8 instructions) and reset by
  `loadROM`, `reset` and `loadState`. The debugger's "PPU Graphics" section
  shows Nametable (256×240 tilemap of the actual PPU output with scroll,
  mirroring, optional sprite overlay and tile click info; Hex view with the
  `$2000-$27FF`/`$2800-$2FFF` bank switch), Patterns (two 128×128 previews),
  OAM (64 sprites with flags), Palette (BG/SPR swatches),   **MMC5** (ExRAM
  hex in 256-byte pages with Prev/Next plus rows for mapper/PRG/CHR/split/
  IRQ/PCM/multiplier/nametables), live `MMC5A pins` (CL3/SL3 inputs,
  `$5207`/`$5208`), `MMC5A strobes` (CL3/SL3 counters, last strobe with
  pin/kind/address/cycle/dot), `MMC5A 16-bit timer` (`$XXXX · running/
  stopped · IRQ yes/no`), `MMC5A last reset detection` (copied only when a
  backend records `mmc5a.lastReset`; the current core exposes no such record,
  so the row reads `not available`) and `MMC5A timer after reset` (live
  `$XXXX · running/stopped · IRQ yes/no · PCM trip yes/no`), the `PCM` row
  (raw digital code, negative linear in the mixer, 255 = -2× DMC full scale)
  and `Audio polarity` (inverted pulses on the shared APU pulse LUT, PCM
  negative linear; no analog values invented), and **APU Mixer** (per-frame
  bars for the last 60 frames, current level and peak % plus `Frame status
  reads`, `IRQ poll delay` and `Frame IRQ` rows); rows show `not available`
  when the core omits a field and `none`/`none yet` for recorded empty
  values. Model limits are notes, not errors: analog MMC5 audio network,
  ExRAM same-dot/sub-dot model, MMC5A `!(M2)` as a strobe event (not a
  waveform), MMC5A reset detection only via `detectReset()`/`reset()`, ANE
  magic `$EE`, DMC shadow max 64 events and synchronous 7-cycle CPU reset
  (`cycleBase 7`, no asynchronous `/RESET` pin timing). Mock-8 hides the
  section.
- **Save states**: `Nes.serializeState()` / `deserializeState()` with
  `system: 'nes'` validation; invalid or incomplete states throw readable
  errors. The state includes the framebuffer compactly as
  `ppu.framebuffer = { format: 'nes-palette-rle-v1', data }` (base64 of 2-byte
  `[paletteIndex, runLength]` pairs; raw-base64 fallback for non-palette
  pixels) and the PPU position (`scanline`, `dot`, `frame`, `oddFrame`, `v`,
  `t`, `x`, `w`), so loading while paused shows the saved picture immediately.
  Old raw-base64 strings (245,760 RGBA bytes) and states without the field
  still load and keep the current pixels until the next frame; corrupt or
  wrong-length framebuffers throw "Invalid PPU framebuffer in save state".
  Breakpoints survive `loadState`. Rejected states (wrong version, foreign ROM
  checksum, missing checksum, incomplete data) leave the running machine
  untouched and keep the core's original English error text; the frontend
  displays it together with a German explanation in the save-state shelf.
- **Input recording** (round 17): `startInputRecording()` / `stopInputRecording()`
  use the core's `InputRecording` and `hashNesState`; the adapter mirrors the
  recording/replay hooks around its own `Nes.step()` frame loop, so breakpoints
  and BRK reporting keep working while recording or replaying. `resetCold()`
  reloads cartridge and core from the saved ROM bytes for frame-exact replays.
  Recording, replay and cold reset are frontend-only; no core algorithm
  changed.

Debugger support on the real core:

- **Registers/flags**: A, X, Y, P, SP, PC and N, V, D, I, Z, C from the 6502
  CPU, plus `frames`, `ticks` (`cpu.cycles`, zeroed by `reset()`), instruction
  count, mapper, region, PPU position (`scanline`, `dot`, `frame`, `ctrl`,
  `mask`, `status`, `v`, `t`, `x`, `w`, `mirroring`) and the ROM hash (FNV-1a).
  `halted`/`haltReason` come from the real CPU state: a JAM/KIL halt sets
  `halted: true`, `haltReason: 'halt'`; BRK never halts. Round 31 adds
  `cycleBase` (7 after the 7-cycle reset sequence) and `absoluteCycles`
  (`cycleBase + cycles`, first opcode at absolute cycle 7), copied only when
  the core provides them; the debugger counters show `Ticks` and `Absolute`
  side by side and print `not available` for a missing field.
- **Memory**: `readMemory` returns copies and is side-effect free for the
  whole 64 KiB map via `nes.peekRead()`: `$0000-$1FFF` RAM mirrors,
  `$2000-$3FFF` PPU registers (`peekReg`: same value as `readReg` without
  clearing VBlank/`w`, touching `readBuffer`/`openBus` or advancing `v`),
  `$4000-$401F` APU/IO (`$4015` via `peekStatus` without clearing the frame
  IRQ, `$4016/$4017` without clocking the controller shift registers, `$4014`
  and `$4018-$401F` read as 0 without DMA) and `$4020-$FFFF` cartridge space
  via `mapper.cpuRead`. The CPU bus itself keeps the normal side effects. The
  memory hex viewer shows the CPU address space only; the PPU Graphics section
  reads VRAM/CHR/OAM/palette via `getGraphicsSnapshot()` and is also
  side-effect free.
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

- The core supports mappers 0–7, 9, 10, 11, 16, 18, 19, 21, 22, 23, 24, 25, 26,
  28, 30, 33, 48, 64, 66, 67, 68, 69, 71, 85, 111, 158, 159, 210, 215 and
  232 (including MMC5, MMC2/MMC4, VRC2/VRC4, VRC6a/b, Namco 163, Bandai FCG,
  Jaleco SS88006, Action 53, UNROM 512, Taito TC0190/TC0690, Tengen RAMBO-1,
  Sunsoft-3/4, FME-7/5B, VRC7, Cheapocabra, Namco 175/340, Sugar Softec
  UNL-8237, GxROM, Camerica and Quattro; mapper 4 covers NES 2.0 submitters
  0–5 including MMC6, T9552 and `$A000` bit-3 four-screen); unsupported IDs (8, 12,
  22, etc.) are rejected
  by the core's mapper registry with its supported-mappers error message.
  The adapter's pass-through covers all registered mappers.
- The NES tilemap renders the visible 256×240 PPU output. It matches the
  current core's dot pipeline, whose `incrementCoarseY()` wraps at coarse Y
  31→0 (32 tile rows) instead of hardware's 30-row wrap; vertical scrolling
  can therefore show attribute-table rows as tiles. The Hex view keeps the
  raw bank switch (`$2000-$27FF` / four-screen `$2800-$2FFF`).
- NES save states are compact (≈40 KB per slot in the browser versus ≈360 KB
  with the old raw-base64 framebuffer); GB/GBC slots store the core's PGB5
  blob (PGB1 magic, version 5).
- The BRK status/toast is transient (1.6 s); the emulation keeps running and
  the debugger status returns to RUNNING.
- A JAM/KIL instruction itself costs 2 cycles and then freezes the CPU
  (`cycles: 0` on every later call until reset).
- PPU/Mapper/APU limitations of the core (dot-pipeline edge cases, MMC1/MMC3
  approximations, DMC DMA stalls) are listed in the root README.

## 8. Real core adapter: Game Boy / Game Boy Color

[`gb-adapter.js`](./gb-adapter.js) (`GbAdapter`, `coreInfo.id = 'gb'`,
`coreInfo.name = 'Game Boy / Color'`, `mock: false`, `capabilities.graphics = true`)
wraps the C++ core in `systems/gb/` compiled to WebAssembly. Both registry
entries `gb` and `gbc` map to it (lazy import, so the WASM module only loads
when a GB/GBC core is created); the selector shows them separately as
"GB · real core — Game Boy" and "GBC · real core — Game Boy Color".

- **ROM/system matching**: `.gb` selects GB and `.gbc` selects GBC in
  `systems.js`. The core detects the CGB flag from the ROM header
  (`snapshot.cgb`, `snapshot.header.cgbFlag`); after loading, the app switches
  the system descriptor to match (`gb` for DMG, `gbc` for CGB), so a CGB ROM
  also loaded from a `.gb` file runs and displays as GBC and a DMG ROM as GB.
  Demo ROMs: `tests/roms/gb/dmg_basic.gb` for GB, `tests/roms/gb/cgb_basic.gb`
  for GBC.
- **Video/input/audio**: 160×144 RGBA framebuffer, 44100 Hz stereo-to-mono
  audio, the 12-bit frontend input mask mapped to the joypad bits (X/Y/L/R
  ignored), breakpoints, instruction stepping and SM83 disassembly
  (`gb-disasm.js`, all base + CB opcodes).
- **Debugger**: `getDebugSnapshot()` returns `arch: 'sm83'`, SM83
  registers/flags/pairs plus IME, EI pending, HALT bug, locked, CGB mode,
  double speed, PPU mode/line/dot, mapper and cartridge header summary. HALT
  is transient (the snapshot marks `halted` but `isHalted()` is only true for
  a locked CPU); `readMemory` uses the core bus read (`_gb_bus_read`).
- **Graphics/Audio/Serial/System** (`getGraphicsSnapshot()`): side-effect-free
  copies from the live core without changing core code or reading registers
  through the bus. `_gb_save_state` serializes the machine into the PGB5 blob
  (PGB1 magic, version 5, no state change); the adapter parses the blocks in
  JS. `gfx.format = 'pgb5'`, `gfx.version = 5`. Layout (round 10): 16-byte
  header, cartridge block (811 bytes + cartridge RAM, incl. RTC and round-9
  mapper/camera state; camera registers at offset `704 + ramSize`; MBC6 carts
  append a 1,049,108-byte tail: window registers, flash state, 128-byte
  program buffers, 256 hidden bytes and the 1 MiB flash vector), 20-byte
  CPU block, PPU block at `847 + ramSize` (+ `1049108` for mapper 12, +
  `1` for MBC5 rumble carts from round 15) (132229 bytes from round 16: CGB/compat flags,
  14 LCD registers, line/dot/mode, OAM scan and latched sprites, mode-3
  timing, round-7 FIFOs/fetcher/LCD-quirk counters, `vram` 16 KiB incl. bank
  1, `oam` 160 bytes, `bgCram`/`objCram` 64 bytes each, framebuffer
  160×144×4, round-8 2-bit SGB shade buffer (23040 bytes),   `dmgColors` 4 RGB
  triples, plus round-16 `wyTriggered`/`windowWxPending`/
  `bgGlitchPixelPending` bytes), APU block (242-byte fixed part from round 13:
  powered, frame-sequencer step, NR10–NR51, wave RAM/window, VIN, Q24 caps,
  CH1–CH4, accumulators, DAC fade/HPF fields, then pending samples), 7-byte
  timer, 6-byte serial, 4-byte joypad, WRAM/HRAM, system flags, DMA state,
  round-8 state and the extended round-16 SGB registers. The snapshot adds `audio` (`powered`, `nr52`,
  `nr50`, `nr51`, `channels[4]`), `serial` (`sb`, `sc`, `scStored`, `bitsLeft`,
  `shiftOut`, `timer`, `transferring`, `internalClock`, `externalClock`,
  `linked` from the adapter's JS bookkeeping), `key1` (`value`,
  `currentSpeed`, `prepare`, `cgb`), `ppuTiming` (FIFO/fetcher/timing/quirks),
  `dma` (OAM DMA, HDMA dest normalized to its VRAM offset 0x0000-0x1fff, GDMA)
  and `boot` (`mapped`, `cgbActive`, `ff50`); the adapter-level snapshot also
  exposes `colorCorrection` (host option) and `doubleSpeed`. Round 13 adds
  `gfx.pcm` (`{ pcm12, pcm34 }` from the read-only CGB FF76/FF77 direct taps,
  or `null` on DMG where those registers read `$FF`) and `gfx.audioOutput`
  (`{ pendingFrames, lastPeak, lastRms }` from the core's pending audio and
  the last non-empty `drainAudio()` block); both stay outside `gfx.audio` so
  existing audio snapshots keep their shape. The GB Audio tab renders
  PCM12/PCM34 and Audio output rows through `gbPcmRows()`/`gbAudioRows(audio,
  gfx)` (the one-argument `gbAudioRows(audio)` output is unchanged).
  Round 11 stores
  the VRAM base bit ($8000) in the core's internal HDMA destination; the PGB5
  parser masks it so debugger/snapshot `hdmaDest` stays the VRAM offset.
  `getGraphicsSnapshot()` merges `rom` (`mapper` incl. `mbc1m`/`mbc1Multicart`
  and MBC6, header summary, `rumbleActive`), `mbc6` (`present`,
  `flashEnabled`, `flashWriteEnabled`, `sector0Protected` from debug word
  [10] bits 12–14; round 50 adds `busy`, `remaining`, `timeout`, `mode`,
  `pendingOp`, `togglePhase` from the C-API getters), `rtc` (round 50:
  `present` for MBC3/MBC30 RTC carts, latched `registers[5]`, `liveSeconds`,
  `halted`, `carry`), `sgb` (`hardware`, `active`, `maskMode`,
  `commandCount`, `lastCommand`, `sound`, `palettes[4][4]` BGR555,
  `attributes` 20×18), `rumble` (`active`, `mbc5`, `mbc7`, `header`), `ir`
  (`ledOn`, `receivingLight`, `huc1`/`huc3` each `{mode, led, light}` from the
  getters), `mbc7` (`present`, `latched`, `rumble`, `eepromEwen`,
  `eepromSize`, `eeprom` copy, `accelX`, `accelY`), `camera` (`present`,
  `regsSelected`, `busy`, round-50 `frameIndex`, `remaining`, `total`,
  `rejections`, `lastRejected`, `registers`, `latched`, `image` (copy of the
  last 128×112 level-0..3 mock frame or `null`), `imageWidth`, `imageHeight`)
  and `format`/`version`. The
  debugger shows Tilemap, Patterns, OAM, Palettes, LCD (incl. PPU FIFO/
  Fetcher/Mode 3/Quirks), Serial, Audio and System: ROM info (mapper incl.
  MBC1M/round-9/MBC6, rumble bit), Save state (`v5 · PGB1`, core blob
  version 5 + JSON envelope v5), Speed (`Double Speed` / `Normal Speed`),
  Color correction (`on` / `off`, GBC LCD formula, host option, standard off,
  not in save states), Rumble output (MBC5/MBC7), SGB (status, PAL set,
  attributes, MASK_EN), IR port FF56 (sender/receiver plus HuC1/HuC3 IR),
  MBC6 flash flags and `MBC6 flash op` (busy/remaining/timeout/mode/pending/
  toggle phase), `MBC3 RTC` (live seconds, day, halt/carry, latched
  registers), MBC7 sensor X/Y and EEPROM state, Camera (capture status,
  `Camera frame` index, registers, mock image), KEY1, boot ROM/FF50,
  OAM DMA, HDMA1–2, HDMA3–4,
  HDMA5 and GDMA. Returned arrays and colours are copies; mutating them does
  not affect the core.
- **Rewind (round 46)**: the GB core's rewind ring is not part of the save
  state and uses delta format v2 with LZ4-like block compression (keyframes
  plus compressed delta payloads, `GameBoy::kRewindDeltaFormat = 2`). Measured
  memory for a 1800-frame ring with a full picture/palette change and audio on
  every frame: **33.666.949 B** (1800 full copies would be 543.938.400 B); a
  normal 1800-frame ring needs **1.700.607 B**. `GB27` save-state stays **v10 /
  14.325 Byte** (unchanged layout; states v1–v9 still load).
- **Save states**: JSON object with `system: 'gb'` (DMG descriptor) or `'gbc'`
  (CGB descriptor), `version: 5`, `format: 'polycore-gb-wasm'`, ROM size/hash,
  frames/ticks and the core's PGB5 blob (`PGB1` magic, version 5) as base64
  `state`; `loadState` accepts both `gb` and `gbc` tags and restores the
  framebuffer and pending audio immediately. The v5 blob also carries STOP
  state, the SGB shade buffer, IR state, the round-9 mapper/camera state
  (MBC7 EEPROM and latched sensor values, Camera registers/capture counters,
  HuC1/HuC3/MMM01/TAMA5) and the round-10 MBC6 state (window registers, flash
  state and 1 MiB flash array appended only for mapper 12) plus the round-11
  double-speed state (`double_speed`, `stop_wait`, `stop_switching`); the GBC
  colour-correction toggle is a host option and is not stored in the blob.
  Round 22 appends the versioned `GB22` block (Camera sensor/shift register,
  Tilt model/events, HuC3 IR events, SGB OBJ-CHR data/mask, IR enable/fade
  counters and open edges). Round 23 replaces it with `GB23` (tag `"GB23"`,
  version 1, payload 8352 bytes at the end of the v5 body): GB22 payload plus
  `uint16_t ir_delay_` and the latched SGB OAM (`obj_oam_[24][4]`,
  `obj_oam_msb_[6]`, `obj_oam_valid`). The loader accepts `GB23`, `GB22`
  (resets OAM/valid, leaves `ir_delay_` untouched) and v5 without a block
  (resets the round-22/23 extensions); an unknown tag is rejected as
  `corrupt save-state`. PGB1 stays version 5. Older JSON envelopes (v1–v4)
  and old core blobs (PGB1 v1–v4) are accepted:
  the core verifies the checksum first and converts the legacy layout to v5
  (verified with the round-11 WASM build via the v1/v3 real blobs and the
  envelope v1–v4 test); corrupt or incompatible blobs are rejected without
  changing the running machine (`save-state checksum mismatch`, `corrupt
  save-state`). Unknown JSON versions report `Unsupported Game Boy save state
  version: X (expected 5)`, a blob from another ROM reports `save-state belongs
  to a different ROM (state checksum …, current ROM checksum …)` and a
  different cartridge shape reports `save-state does not match the loaded
  cartridge`. The frontend turns these into the same German shelf banner used
  for NES (`Zustand abgelehnt`, German reason, exact core message in `<code>`),
  marks the slot `abgelehnt: <core message>` and leaves the running machine
  unchanged. Old GB/GBC slots are loadable again (the shelf no longer marks
  them incompatible) and the shelf hint names `Save states v5` (SMS/GG uses
  `Save states v3`, see §9). Cartridge save RAM (including the MBC3 RTC
  trailer) is exposed via `getSaveRam()`/`loadSaveRam()`. Note (round 20):
  the core's `Rtc::serialize()` reads the real host clock (`std::time` ->
  Emscripten `emscripten_date_now` -> `Date.now()`) and syncs it into the
  save-state blob (for every cartridge, not only RTC carts), so two captures
  over a second boundary legitimately differ; `frontend/tests/gb-adapter.test.mjs`
  pins `Date.now` to keep its `state blob untouched` check deterministic.
  The core itself was not changed. Round-12 v5 blobs
  (PGB1 v5 before the 40-byte DAC fade/HPF block at `apuBase + 198`, i.e.
  `apuBase = 847 + ramSize + (mapper 12 ? 1049108 : 0) + (MBC5 rumble ? 1 : 0) + 132229`) are migrated
  in `loadState` before core loading: `parsePgb5Graphics(bytes, { mapperId })`
  reports `apuLayout: 'round12' | 'round13'`, and `migrateGbV5StateBlob(bytes,
  { mapperId })` inserts 40 zero bytes at `apuBase + 198`, shifts the tail and
  recomputes the FNV-1a-32 checksum. Layout and MBC6 flash offset are detected
  from plausibility (sample count ≤ 1<<20, WRAM size); corrupt old blobs are
  still rejected and current round-13 blobs load unchanged.
- **Serial/link cable**: the constructor option `onSerialByte(sent, received)`
  forwards the core's serial callback; `sendByte(byte)` completes a waiting
  external-clock transfer from the host; `connectSerial(other)` couples two
  `GbAdapter`s bit-for-bit full duplex and throws on a missing/foreign/self
  peer; `disconnectSerial()` uncouples both sides. `destroy()` drops the peer
  reference. `serialLinked` reports the current coupling. Round 13 adds the
  constructor option `cableDelay` (0..65535 T-cycles, `GB_CABLE_DELAY_MAX`),
  `setSerialCableDelay(ticks)`/`serialCableDelay`, `connectSerialRing(others)`
  (2–4 adapters; each port sends to the next and receives from the previous,
  one internal-clock member) and `serialRing`. Round 14 adds real WASM
  exports `gb_serial_connect_ring`, `gb_set_serial_cable_delay` and `gb_pcm`:
  pairs, 3-/4-core rings and non-zero delays run directly through the native
  ring/cable-delay exports (no JS byte bridge), and the PCM taps read
  `gb_pcm` directly.
- **LinkCable ring** (`frontend/src/link-cable.js`): `ringTarget` (2–4),
  `setRingSize(n)`, `addPartner(core)`, `setPartnerAt(slot, core)`,
  `removePartner(slot)`, `clearPartners()`, `getPartnerSlots()`,
  `getMemberCores()`, `isReady()`; `pairStats` has one entry per ring edge
  (2 cores = 1 pair, 3 = 3, 4 = 4) with `aToB`, `bToA`, `transfers`, `lastA`,
  `lastB`, and `memberStats` tracks each member. `notifyMember(index, sent,
  received)` feeds per-member stats; member byte pairs are reported once so
  every ring edge is counted exactly once.
  `isCgbDoubleSpeedWithDmgPartner(mainGfx, partnerGfxList)` is the pure helper
  behind the app's Doppeltempo-Hinweis (CGB double speed + DMG partner).
- **Round 8/9/10 options and getters**: constructor option `sgb: true` enables
  the SGB receiver via `_gb_set_sgb` (DMG-based; commands need a user-supplied
  DMG boot ROM handshake; `bootRom` stays 256 bytes DMG / 2304 bytes CGB).
  The main app passes `sgb: true` for GB cores (main and link partner), so the
  debugger SGB rows (hardware/standby, PAL set, attributes, MASK_EN) are
  reachable without extra wiring.
  The camera callback is registered internally and receives the deterministic
  128×112 level-0..3 mock image; `setAccelerometer(x, y)` sets raw MBC7 X/Y
  for the next latch (neutral `$81D0`); `destroy()` removes the callback.
  The debugger fields come from packed debug words [9]–[11] and the round-9
  getters: SGB hardware/active (bit 0–2), rumble (bit 0), MBC1M (bit 3),
  STOP state (bits 4–6), IR sender/receiver (bits 7–8), MBC7 (bit 9 and word
  10), HuC1/HuC3 IR (word 10 bits 0–5), MMM01 mapped (bit 6), MBC7
  latch/rumble/EWEN (bits 7, 8, 11), Camera regs/busy (bits 9–10), MBC6
  flash enabled / flash write enabled / sector 0 protected (word 10 bits
  12–14) and sensor X/Y (word 11 low/high 16 bits). Mapper id 12 is `mbc6`.
  Round 11/12 adds the constructor option `colorCorrection` (default false),
  `setColorCorrection(enabled)` and the `colorCorrection` getter, backed by
  `_gb_set_color_correction(core, 0|1)` / `_gb_color_correction(core)`. The
  option is re-applied after create/loadROM/reset/loadState and never leaks
  into save states; it affects only CGB and CGB-compatibility rendering (DMG
  pixels stay unchanged). `doubleSpeed` and `key1.currentSpeed` report CGB
  2× mode for the System tab. `resolveRomSystem(system, bytes)` upgrades a
  `.gb` target to GBC when the cartridge header has the CGB flag (0x0143 bit
  7), so `.gb` double-speed ROMs run on CGB hardware in the app; the GB
  descriptor still enables SGB (`sgb: true`), while the GBC descriptor does
  not.
- **Test ROM buttons**: the app's link panel offers quick-load buttons for
  the round-13 ROMs (`apu_amp_lfsr_test.gb`, `apu_quirks_test.gb`,
  `link_echo_cgb_master.gb`, `link_echo_cgb_slave.gb`; plus a **CGB Slave**
  partner button) as well as the 12 round-7 GB/GBC test ROMs
  (`mbc5_large_test.gb`,
  `double_speed_test.gb`, `ppu_timing_test.gb`, `ppu_stat_test.gb`,
  `apu_quirks_test.gb`, `oam_dma_test.gb`, `hdma_gdma_test.gb`,
  `boot_state_test.gb`, `ppu_fifo_test.gb`, `oam_bug_test.gb`,
  `lcd_glitch_test.gb`, `dma_bus_test.gb`) and a "Round 8–10 ROMs" grid with
  `sgb_test.gb`, `rumble_test.gb`, `ir_test.gb`, `stop_test.gb`,
  `mbc1m_test.gb`, `huc1_test.gb`, `huc3_test.gb`, `mmm01_test.gb`,
  `tama5_test.gb`, `mbc7_test.gb`, `camera_test.gb` and `mbc6_test.gb`.
  `gb-test.html` has buttons for all GB/GBC test ROMs including the
  round-8/9/10 ROMs above (plus `timing_test.gb` stays available in
  `tests/roms/gb/`), shows `save-state: v5` in its status block, and has a
  visible "Rumble output" toggle (host vibration only when on); its Rumble
  status holds ON for 900 ms after a pulse so `rumble_test.gb` stays visibly
  ON over several frames. They fetch from `tests/roms/gb/`.
- **Rumble snapshot (round 19)**: `getRumbleEvents()` polls the WASM export
  `_gb_rumble_events(core)` (monotonic count of real motor output changes:
  guest writes, cartridge unload and real output changes on save-state load),
  `getRumbleActive()` polls `_gb_rumble_active(core)`, and `getRumbleInfo()`
  returns `{ supported, active, events }` (`supported` is true when both
  exports exist, also for non-rumble cartridges, which stay at `events: 0`).
  The frontend (`haptics.js`, `RumbleController`) compares the counter
  between frames and only a changed counter drives feedback:
  `vibrationActuator.playEffect('dual-rumble', { duration: 800,
  strongMagnitude: 0.85, weakMagnitude: 0.45 })` / `reset()` on connected pads
  and a short `navigator.vibrate(120)` / `vibrate(0)` pulse on phones
  (`maxTouchPoints > 0` or mobile user agent); a jump by two events ending
  inactive becomes a short 120 ms pulse. `rumbleEnabled` (default on) gates
  it; pause and new-core/reset baselines use `sync()`/`reset()` without
  feedback. `rumble_test.gb` yields exactly four transitions (ON at frame 1,
  OFF at 5, ON at 6, OFF at 7), so steady frames never vibrate.
- **Round 23 game-boy accuracy and approximations**: new WASM/C exports are
  `gb_set_camera_raw_callback` (128×112 8-bit raw frame; matrix cell
  `4*(y&3)+(x&3)`, comparator `sample<r0→3, <r1→2, <r2→1, else 0`, A004
  bit-3 invert; the legacy 0–3 callback maps to `level*85` for the matrix
  path and stays direct 2-bpp without a matrix), `gb_set_tilt_acceleration_mg`
  (`0x70` counts/g, `round(mg*112/1000)`, symmetric rounding, +X/+Y raise the
  raw value; 0x55 clear / 0xAA latch), and `gb_sgb_obj_oam_valid/x/y/tile/
  attr/large`, `gb_sgb_obj_palette(core, slot, color)`, `gb_sgb_obj_pixel`
  (OBJ_TRN control bits 0–1 only, palette IDs only with bit 1, palette wrap
  `(id+color/4)&0x1FF`, per-frame OAM latch from VRAM `$8F90–$8FEF` plus
  MSBs `$8FF0–$8FF5`, 8×8/16×16, flips, palettes 4–7, topmost pixel or 0,
  frame composition; OBJ-CHR stays separate). **Approximations that remain:**
  camera optics/noise/exposure/gain/edge filter; tilt physics/springs/axis
  coupling and the 1–2 ms latch delay (latch immediate); HuC3 IR has no
  carrier/pulse timing and no analog light (mode E read is
  `0x80|((cmd&7)<<4)|(result&0x0C)|(light?1:0)`, shared mask `0x7C`, bit 1
  always 0, own LED invisible); SGB OBJ_TRN is stubbed in retail hardware,
  so this is a prototype, and the renderer draws at most 24 sprites without
  the 10-sprites-per-line limit or SNES priority depths; GBC IR enable
  settle (512 dots) and fade (12583 dots) remain community approximations;
  MBC30 detection remains a header/image-size heuristic.
- **Round 24 game-boy accuracy and approximations**: new WASM/C exports are
  `gb_set_camera_scene_callback` (128×112 float lux at the sensor face, takes
  precedence over raw and legacy callbacks, runs the M64282FP/MAC-GBD sensor
  model: light-response curves, exposure, gain with +6 dB at G4, offset/Vref,
  edge kernel, dark current, deterministic 2 mV-rms noise as an assumption,
  48-byte threshold matrix and comparator/invert), `gb_camera_light_signal_mv`
  (light response in mV at 20 dB for lux and exposure) and
  `gb_camera_build_dither_matrix` (four anchors, mode 0 flat, 1 Bayer 4×4,
  2 2×2 blocks). The SGB OBJ renderer now evaluates per scanline like bsnes:
  at most 32 sprites and 34 8-pixel slivers per line, reverse OAM fetch order
  (lowest OAM index wins overlap and drops first above 34 slivers), X=256
  consumes a hidden sliver, X in 257..(512-width) is rejected up front,
  Y-wrap 256, flips and palettes 4–7; only priority 3 (bits 5–4) is visible
  over the GB picture, priorities 0–2 consume slots but stay transparent.
  `kIrEnableDelay` stays 512 base clocks, now documented as 256 double-speed
  CPU cycles (Pan Docs “a few hundred cycles”); the 12583-dot fade remains
  a SameBoy 3 ms approximation. MBC30 detection accepts only MBC3+RAM types
  0x10/0x12/0x13 with a complete image, when the declared ROM is >2 MiB or
  RAM code 0x05 with a declared ROM ≥1 MiB; RAM code 0x04 only qualifies
  with a >2 MiB ROM and is capped to 64 KiB. **Approximations that remain:**
  camera noise is deterministic per register state (2 mV rms Gaussian is an
  assumption), the threshold scale (byte×3.0/255), PM rule, 16 µs time
  constant (measured 15.26 µs), missing vignetting/streaks and gain-specific
  noise; SGB OAM is still the 24-entry per-frame latch from VRAM
  `$8F90–$8FF5` (not real SNES OAM), priorities 0–2 have no SNES layer,
  OBJ_TRN is stubbed in retail hardware, and MBC30 has no hardware ID so the
  header heuristic remains. Save-state stays PGB1 v5 with block `GB23`
  (8352 bytes), unchanged by round 24.
- **Lockstep helpers**: `runSlice(inputMask, cycles)` runs instructions for at
  most `cycles` T-cycles without framebuffer sync (audio is still drained);
  `runFrameLockstep(partner, mainMask, partnerMask, slice = 256)` runs a
  coupled frame with the partner first in 256-cycle slices until 70224
  T-cycles, then syncs the framebuffer and accumulates frames/ticks on both
  cores. `LinkCable` (`frontend/src/link-cable.js`) wraps this for the app
  (main/partner cores, input masks, stats, reset-on-connect, safe fallback
  when unlinked or paused at a breakpoint).

## 9. Real core adapter: Sega Master System / Game Gear

[`sms-adapter.js`](./sms-adapter.js) (`SmsAdapter`, `coreInfo.id = 'sms'`,
`mock: false`, `capabilities.graphics = true`) wraps the shared JavaScript
core in `systems/sms/`. Both registry entries `sms` and `gg` map to it, so
the selector shows "SMS · real core — Sega Master System" and "GG · real core —
Sega Game Gear". The core is pure ES modules without WASM or dependencies.

- **Model and ROM loading**: `systems.js` separates SMS (`256×192`, `.sms`)
  and GG (`160×144`, `.gg`). The constructor accepts `options.model: 'sms' |
  'gg'`; the order is explicit option, then the Sega header (`TMR SEGA`,
  region 5/6/7 = Game Gear), then the descriptor (`system.id === 'gg'`). After
  loading, the app matches the system descriptor to `snapshot.model`, so a GG
  ROM loaded from a `.gg` file displays as Game Gear. An optional 512-byte
  copier header is stripped. Empty files throw `ROM file is empty`; files
  below `0x400` bytes throw `ROM file is too small for a Master System / Game
  Gear ROM`; foreign headers (iNES `NES\x1A`, GB/GBC logo at `$0104`, Mega
  Drive `SEGA` at `$0100`) throw `Unsupported ROM format: looks like a …,
  not a Master System / Game Gear ROM`. Both demo ROMs
  (`tests/roms/sms/polycore-sms-demo.sms`, `tests/roms/sms/polycore-gg-demo.gg`) are
  built-in demos in the app (round 21 moved the SMS/GG ROMs into `tests/roms/sms/`).
- **Runtime**: `runFrame` applies the input mask and drives `Sms.step()` itself
  until the VDP completes a frame (59736 CPU cycles NTSC, with the usual
  instruction overshoot), a breakpoint PC is reached or the caller's budget
  ends. `sys.frames` increments on a completed frame; `ticks` counts the
  core's executed cycles. Z80 `HALT` is not a fatal halt: the adapter returns
  `halted: false`, `haltReason: null`, `isHalted()` is always `false`, and the
  snapshot exposes `z80Halted` plus the full `interrupt` block. `reset()`,
  `loadROM()`, breakpoints (skipped once on resume) and single-instruction
  stepping work as in §3; stepping a halted Z80 advances its 4-cycle HALT
  step and reports `z80Halted: true`.
- **Input**: d-pad → joystick bits 0–3; `X` → BUTTON1 (`1`), `Z` → BUTTON2
  (`2`); `Enter` → SMS Pause (`setPause`) or GG Start (`setStart` via the
  `$00` port), both edge-triggered with NMI; `Y`, `Select`, `L`, `R` are
  ignored. The frontend controls dialog labels the buttons for SMS/GG as
  `1 (A)`, `2 (B)` and `Pause` / `Start`.
- **Round-4/5 options and peripherals**: the constructor accepts `region:
  'ntsc' | 'pal'` (alias `pal: true`), `sms1Quirks` (alias `quirkSms1`),
  `lcdGhosting` (boolean or numeric strength), `ghostStrength`,
  `threeDGlasses` (alias `glasses3d`), `psgLowPassHz`, `psgNonlinearDac`
  (alias `dacCurve`; `dacCurve` is also re-exported from the adapter),
  `tvTuner`, `mapper`, `flash`, `cartRam`, `battery`, `vramStall` and
  `stallCycles`. Methods: `setLightgun(x, y, player = 1)`,
  `clearLightgun()`, `set3DGlasses(connected = true)`, `glasses3dInfo()`,
  `setLinkCable(connected, peerPowered = true)`, `serialLinked`, `linkPeer`,
  `connectSerial(peer)`, `disconnectSerial()` and `getSerialState()`.
  Round 12 adds live option methods that update the running core without a
  ROM reload: `setRegion(region)` (also `setPal(enabled)`), `setSms1Quirks`,
  `setLcdGhosting(enabled, strength)` and `applyOptions({ region|pal,
  sms1Quirks, lcdGhosting, ghostStrength, threeDGlasses, lightgun })`; they
  update region/CPU clock/VDP timing, mode geometry, ghost buffer and
  peripherals in place. The lightgun coordinates are remembered in the
  adapter and restored after `reset()`. `getGraphicsSnapshot()` and
  `getDebugSnapshot()` also report VDP mode details (`activeLines`,
  `linesPerFrame`, `pal`, `sms1Quirks`, `ghostStrength`), `lightgun`,
  `glasses3d`, `link`, `saveState: { format: 'polycore-sms-state',
  envelopeVersion: 1, coreVersion: 3 }`, top-level `sms35: { format: 'SMS35',
  version: 1 }` and PSG `channelLevels`, `channelStereo`, `mix`, `lowPassHz`,
  `nonlinearDac`, `noisePhase` and `ggVolume`. Round 35 fields also include
  VDP `lineIrqCountdown`, `lineIrqDelayDots` (316, model value),
  `lastOverflowLine`, `ggCramLatch`, `readBuffer`, `address`, `code`, `toggle`,
  the `io` block (`consoleRegion`, `biosPresent`, `biosBanks`,
  `biosWriteDetected`, `biosWrites`, `biosSlotWrites`, `biosMapperWrites`)
  and, in `lineIrq`, `countdown` and `delayDots`.
- **Video/audio**: RGBA framebuffer copied into a reused
  `Uint8ClampedArray` (alpha 255), normally 256×192 (SMS) or 160×144 (GG);
  the 224-/240-line VDP modes resize it dynamically to 256×224 / 256×240
  (SMS1 quirks keep 192 lines; GG stays cropped at 160×144). The PSG runs at
  44100 Hz (or the `sampleRate` option); the core emits mono for SMS and
  stereo-interleaved samples for GG. `drainAudio()` returns the raw order
  (SMS mono, GG interleaved L/R), while `drainAudioStereo()` splits GG into
  separate `{ left, right, mono: false }` arrays for
  `AudioEngine.pushStereo(left, right, rate)`; SMS yields `{ left, right,
  mono: true }` with equal channels. No mono averaging happens.
  `options.audio = false` discards the sample buffer after each frame/step
  (used by tests).
- **Debugger/CPU**: `getDebugSnapshot()` returns `arch: 'z80'`, `core: 'sms'`,
  `coreName: 'SMS/GG Z80'`, `model`, `region`, Z80 registers/flags/pairs,
  alternate registers, IM/IFF1/IFF2/HALT/EI-delay/IRQ/NMI status, VDP/PSG/
  mapper summaries and ROM hash (plus `header`, `z80Halted`, `im`, `iff1`,
  `iff2` as top-level convenience fields).
  `disassemble`/`disassembleAround` use the compact Z80 decoder in
  `sms-disasm.js` (main, CB, ED, DD/FD, DDCB/FDCB); `readMemory` returns copies
  of the 64 KiB Z80 address space via the mapper/RAM without side effects.
- **Graphics snapshot** (`getGraphicsSnapshot()`, `kind: 'sms'`):
  side-effect-free copies of `vram` (16384 bytes), `cram` (64 bytes), `registers`
  (16 bytes), `mode`, `mode4`, `displayOn`, `satBase`, `vdpState` (line, dot,
  line/frame pending, overflow/collision, `lastOverflowLine`,
  `lineIrqCountdown`, `lineIrqDelayDots`, `ggCramLatch`, `readBuffer`,
  `address`, `code`, `toggle`), `scroll` (x, y, latched y, H/V locks, name
  base), `lineIrq` (enabled, pending, line counter, reload, `countdown`,
  `delayDots`, frame pending, VBlank enabled, IRQ line), `psg` (3 tone
  registers, 4 volumes, noise, `noisePhase`, stereo, `ggVolume`, channel
  outputs and `channelLevels`, `channelStereo`, `mix`, `lowPassHz`,
  `nonlinearDac`, LFSR, latch, clock accumulator), `io` (Round-35 region/BIOS
  fields), `sms35: { format: 'SMS35', version: 1 }`, `z80`
  (registers, flags, alternate set, pairs, interrupt block, cycles), `mapper`
  (ROM/RAM banking and sizes), `rom` (model, size, header summary),
  `lightgun` (x, y, player, enabled or null), `glasses3d` (connected, shutter
  state, which lens is open) and `link` (model, connected, peer powered,
  linked, serial enabled, baud, TX/RX counters, busy, last TX/RX bytes). The
  debugger's "PPU Graphics" section adds a third tab bar for SMS/GG:
  **VRAM** (16 KiB in 256-byte pages, Prev/Next), **Patterns** (Mode 4
  pattern tiles: 512 tiles in a 32×16 grid, 4 bpp/32 bytes per tile, 256×128
  canvas, BG palette CRAM `$00-$0F` or sprite palette `$10-$1F`; TMS modes
  0–3 are reported as not drawn because the snapshot has no decoded 1-bpp
  pattern view), **Palettes** (BG palette `$00-$0F` and sprite palette
  `$10-$1F` as 16+16 swatches with RGB hex, raw CRAM code: SMS 6-bit, GG 12-bit),
  **Sprites** (Mode 4 64-entry or TMS 32-entry SAT list with position,
  visible Y offset, tile, size, zoom, flags), **Registers** (R0–R10 decoded:
  mode, display, IRQ enables, table bases, SAT size, backdrop, scroll, line
  IRQ reload, VRAM read latch `readBuffer`/address/code/toggle, GG CRAM
  latch), **Line IRQ** (enabled/pending, counter, reload, IRQ delay countdown
  and 316-dot model delay, VBlank/frame IRQ, overflow/collision flag rows,
  VDP line/dot, IRQ line), **Scroll** (R8/R9, latched Y, H/V lock from R0 bit
  6/7, name table), **PSG** (CH1–CH3 tone with 10-bit divider, CH4 noise with
  divider and noise phase, attenuation table, output level and per-channel
  left/right levels, GG stereo port `$06`, extra GG volume, L/R mix, DAC
  curve, low-pass, active register latch), **System** (ten rows: VDP mode
  192/224/240, PAL/NTSC, SMS1 quirks on/off, GG ghosting on/off with
  strength, link cable status with mode/baud/TX/RX/peer/last bytes, lightgun
  coordinates, IO/BIOS region and counters, `Save state v3 · SMS/GG` with
  `polycore-sms-state · JSON envelope v1 · core blob version 3` and `state
  block SMS35 v1`, and the three `ℹ` model limits; long labels and values
  wrap) and **Z80**
  (main/alternate registers, flags, pairs, interrupt mode, IFF1/IFF2, HALT,
  I/R, cycles). All helpers live in `debugger/src/sms-graphics.js`
  (`smsSystemRows`, `smsPsgRows`, ...). Rows show the live core values and
  `not available` for any field the snapshot does not provide (never invented
  defaults); the 316-dot line IRQ delay is labelled as a model value.
- **Save states**: a plain JSON envelope
  `{ format: 'polycore-sms-state', version: 1, system, model, region, romSize,
  romHash, core: Sms.saveState() }`. `loadState` validates the format, version,
  model and array lengths before calling the core: a foreign object throws
  `Not a Master System / Game Gear save state`; an unknown version throws
  `Unsupported Master System / Game Gear save state version: N`; missing or
  wrong-sized core arrays throw `SMS/GG save state is incomplete: <what>`; a
  state from the other model throws `Save state is for Game Gear, not Master
  System` (or vice versa). Restoring re-renders the framebuffer so the paused
  picture updates immediately, and breakpoints survive. Round 35 keeps
  `core.version = 3` and adds `core.stateBlocks` with `format: 'SMS35'`,
  `version: 1`, `vdp: { lineIrqCountdown, ggCramLatch }`, `psg: { noisePhase,
  ggVolume }` and `io: { consoleRegion, biosPresent, biosBanks,
  biosWriteDetected, biosWrites, biosSlotWrites, biosMapperWrites }`. The
  save-state shelf reads this block through `saveStateSms35Block()` (SMS and
  GG only), adds `· SMS35 v1` to the slot meta and shows every field in a
  detail line (`nicht verfügbar`/`not available` for missing fields); old v3
  states without `stateBlocks` get no block label or detail line and keep
  loading unchanged.
- **Link cable**: `SmsAdapter` implements the same serial host interface as
  `GbAdapter`. `LinkCable` accepts SMS/GG adapters on either side, polls
  their TX/RX counters in `syncSerialStats()` (without double counting),
  resets both cores on connect and restores the stored peer after
  `SmsAdapter.reset()`. The Link panel offers **Same ROM**, **Load partner
  ROM…** (`.gb`, `.gbc`, `.sms`, `.gg`), the **Link starten** / **Link
  trennen** toggle, a dynamic partner canvas and a persistent sent/received
  stats line with last bytes. `LinkCable.resetStats()` resets counters and
  last bytes and re-bases `_serialBase` on the adapters' current absolute
  TX/RX counters (the footer **Reset stats** button calls it without
  disconnecting); `syncSerialStats()` subtracts that baseline and re-bases
  when a core reset rewinds its counters. Round 12's **SMS/GG ROMs** quick
  grid lists the five test ROMs (`polycore-sms-vdp.sms`,
  `polycore-sms-sound.sms`, `polycore-gg-sound.gg`,
  `polycore-sms-psg-ramp.sms`, `polycore-mapper-test.sms`).
- **Known gaps**: the main app's Controls dialog exposes PAL/NTSC, SMS1
  quirks, GG ghosting + strength, 3D glasses and lightgun X/Y with live
  switching (and `gg-test.html` does the same); core limitations remain:
  Z80 undocumented opcodes beyond IXH/IXL/DDCB and exact bus/M-cycle timings
  are not implemented (see root README); a Z80 `HALT` is shown as a status
  in the debugger, not as a halted emulator.

## 10. Real core adapter: PlayStation / PSX

[`psx-adapter.js`](./psx-adapter.js) (`PsxAdapter`, `coreInfo.id = 'psx'`,
`mock: false`, `capabilities.graphics = true`, framework `R3000A`) wraps the
pure-JS PlayStation foundation in `systems/psx/`. The repo has **no WASM build**
for PSX; the adapter uses the JavaScript core directly. It imports
`R3000A.js`, `Memory.js`, `Gpu.js` and `Dma.js` from `systems/psx/` and
implements its own `parseHexText`; it must not import `systems/psx/index.js`, because that file
re-exports `asm-mips.js`, which imports `node:fs` and would break in the
browser. The system entry `ps1` (`systems.js`, `.psx`/`.bin`, 320×240) maps to
`PsxAdapter` in `core-registry.js` and shows "PS1 · real core — PlayStation" /
"PS1 · echter Kern — PlayStation". Round 33 maps the GPU at
`0x1F801810–0x1F801817` and the DMA controller at
`0x1F801080–0x1F8010FF` on the `PsxBus` and constructs `PsxDma({ bus, gpu })`,
so GP0/GP1 writes, DMA channel 2 GPU transfers and channel 6 OTC work in the
browser. Round 34 builds the core as `PsxSystem({ bus, gpu, dma })` (kept in
`adapter.machine`, while `adapter.system` stays the system descriptor) and
`runFrame`/`stepInstruction` call `machine.step()`, so the three root
counters/timers (`0x1F801100–0x1F80112F`), the INTC (`I_STAT`/`I_MASK` at
`0x1F801070/74` with the IRQ line to the CPU) and the SIO0 controller port
(`0x1F801040–0x1F80104F`, DigitalPad ID `5A41` on port 1) run in the browser.
Round 35 adds the Round 41 CD-ROM controller: `PsxSystem` creates
`machine.cdrom` and the adapter keeps `this.cdrom = machine.cdrom`. It loads
no disc image and no BIOS data (`imageLoaded` is always `false`). The adapter
wraps `cdrom._writeCommand` only to keep the last 10 accepted command writes
(command byte, name from the core command table, parameter bytes); writes
ignored while busy are not logged, and the log resets with the machine.
`frontend/src/psx-input.js` maps the fixed PSX input plan: keyboard arrows or
WASD → D-pad, Enter/NumpadEnter → Start, Space → Select, X/O/V/T → Cross,
Circle, Square, Triangle; standard Gamepad API buttons 0–3 → face buttons,
8/9 → Select/Start, 12–15 → D-pad and the left stick with the pad deadzone.
`InputManager` receives `extraKeyCheck: (code) => psx && isPsxInputCode(code)`
so Space/arrows do not scroll the page, and `app._frameInputMask()` feeds
`psxMaskFromInput({ codes, touchMask, gamepad, deadzone })` into `runFrame`.
The adapter applies the generic 12-bit mask to the DigitalPad register
(active-low `PAD_BUTTON` bits); the core transfers SIO0 bytes only while
`JOY_CTRL.1` Select and TXEN are active and ignores DR writes without Select.
Round 36 wires the Round 42 SPU: `PsxSystem` creates `machine.spu`, the
adapter keeps `this.spu = machine.spu` and `capabilities.audio = true`.
The adapter registers a stereo sample callback with `spu.setSamplesCallback`
and collects the core's interleaved `Int16Array` L/R blocks (44.1 kHz, 768
CPU cycles per sample) into chunks with Peak/RMS statistics; `drainAudioStereo()`
returns `{ left, right, mono: false }` Float32Arrays in −1..1 for the app
mixer (`app._pumpAudio` feeds `audio.pushStereo` with the existing volume
slider and mute button), and `drainAudio()` returns interleaved L,R floats.
With `audio: false` the adapter generates and counts frames but does not
collect samples; `spu.drainSamples()` empties the core queue so memory stays
bounded, and dropped samples/frames are counted. Silent output (no voice or
main volume zero) is reported as Peak 0/RMS 0; a core that delivers no
samples yet shows `generatedFrames: 0` (`no samples yet`), never audible
output.

- **Accepted programs**: only plain-text PolyCore hex test programs: an
explicit `@origin`/`@Origin` address line followed by hex words (one or more
per line), `#` and `;` comments allowed, word-aligned, origin not in KSEG2
(`>= 0xC0000000`), program within 2 MiB RAM. `.psx` and `.bin` are accepted as
file names only when the content is such text. Empty/binary data, BIOS dumps
(`Sony Computer Entertainment`), CD images (`CD001` at `0x8001`), `PS-X EXE`,
ELF, bad words, missing `@origin`, KSEG2 origins and oversized programs throw
readable errors; no BIOS, no CD images, no foreign files. Round 35 marks
programs that build the CD-ROM register window (`LUI 1F80h` followed within
four instructions by `ORI`/`ADDIU 1800h–1803h` on the same register;
`parsePsxTestProgram` returns `usesCdrom`) as needing a disc image. `loadROM`
rejects them with `Unsupported PSX test program: it accesses the CD-ROM
controller (0x1F801800-0x1F801803) and needs a CD-ROM image…` and
`inspectPsxRom` returns `supported: false, code: 'cd-image-needed',
needsImage: true`; the UI shows the DE/EN info note `romInfo.psxNeedsImage`
(the frontend loads no CD images and runs only test programs that work
without one) and no warning. The four R41 programs need the core-owned
`tests/psx/images/polycore-r41-cd.img`, which the frontend never loads.
Round 42: `psxProgramUsesCdrom` also matches the KSEG1 alias
`BF801800–BF801803` (cd-xa/cd-cdda use `li $s0, 0xbf801800`), and the new
`psxProgramUsesDma4` detector (LUI `1F80`/`BF80` + ORI/ADDIU base
`1080`–`10FF` on the same register with MADR4/BCR4/CHCR4 loads/stores at
offsets `0x40`–`0x4F`, or direct `10C0`–`10CF`) flags `dma4.hex`;
`parsePsxTestProgram` returns `usesDma4` and `program` carries it. `loadROM`
and `inspectPsxRom` reject a program when `usesCdrom || usesDma4`: the error
names the CD-ROM controller or DMA channel 4, both test images
(`polycore-r41-cd.img`, `polycore-r48-cd.img`) and "loads no CD images or
BIOS data"; `inspectPsxRom` returns `supported: false, code:
'cd-image-needed', needsImage: true, warning: null`. The three R48 programs
(`cd-xa.hex`, `cd-cdda.hex`, `dma4.hex`) are therefore shown with
`romInfo.psxNeedsImage` (DE/EN, naming the R41 and R48 images) and never run
in the frontend; every other program in `tests/psx/programs/` keeps loading.
- **Model and runtime**: 2 MiB main RAM (`0xC0000000` wrap), 29-bit physical
mask, so KUSEG/KSEG0/KSEG1 alias the same RAM and KSEG2 reads 0 (no TLB, no
MMU). `runFrame` executes up to `565045` CPU cycles (1 instruction = 1 cycle,
no stalls) or until a breakpoint; a self-branch (`j`/`jal`/branch/regimm whose
target is its own PC, e.g. `_halt: j _halt`) sets `halted` and `runFrame`
returns `stopped: 'halt'`. `stepInstruction` executes one instruction and
reports `halted: true` once a halt loop is reached; its disassembly `text` is
the instruction at the new PC (same convention as NES/SMS). `reset()` and
`loadROM()` restart the core. Graphics are the real GPU core output: each
`runFrame`, `stepInstruction` and `reset` copies `Gpu.getFramebuffer()`
(320×240 RGB888, 15-bit RGB decoded to 24-bit, black while display is off)
into the RGBA adapter framebuffer (no placeholder pixels). Audio is the real
SPU stereo output through the sample callback into the app mixer (44.1 kHz,
768 CPU cycles per sample; since Round 48/42 CD-DA/XA from the CD-ROM
decoder are decoded and mixed into the SPU output when SPUCNT bit 0 is set,
scaled by AVOL/AVOLR 0x0080 = 100 %, DMA4 (channel 4) moves RAM ↔ SPU RAM;
external audio BVOLL/BVOLR stays silent and reverb IRQs are not modelled).
Input is
supported through the `runFrame(inputMask)` mask (keyboard/Gamepad API plan →
DigitalPad on SIO0; `capabilities.inputs`, `capabilities.controller.supported`
and `inputs.supported` are `true`). There is no `saveState`/`loadState`, no
rewind and no recording; the shelf stays empty and rejects the actions with
the normal "not supported" path.
- **Snapshot**: `getDebugSnapshot()` returns `arch: 'mips'`, `registers` with
the 32 GPR names (`zero`, `at`, `v0`, `v1`, `a0`–`a3`, `t0`–`t9`, `s0`–`s7`,
`k0`, `k1`, `gp`, `sp`, `fp`, `ra`) plus `PC`, `HI`, `LO`; `cop0: { sr, cause,
epc, badvaddr }`; `execution: { halted, endLoop, inDelaySlot, pendingBranch,
loadDelay, loadDelayNext, lastException, cycles, instructions, frames }`;
`program: { format, origin, entry, physical, wordCount, size, romSize,
romHash }`; `memory: { ramSize, physicalMask, tlb: false, regions }` with
KUSEG/KSEG0/KSEG1/KSEG2 descriptors; top-level `romSize`, `romHash`,
`cycleBase: null`, `absoluteCycles: null`. `lastException` is `null` or
`{ name, code, bd, bt, epc, vector, instruction }`. Round 33 adds
`gpu: { status, commandsExecuted, noOpCommands, unsupportedCommands,
dmaDirection, displayDisabled, displayStartX/Y, displayX1/X2/Y1/Y2,
displayMode, interlaceField, drawMode, textureWindow, drawAreaX1/Y1/X2/Y2,
drawOffsetX/Y, maskSettings, irq, pending, uploading, readingBack,
vramWidth: 1024, vramHeight: 512, vram (live Uint16Array of 524288
halfwords), commandLog: { gp0, gp1 } }` (each log entry `{ port, address,
word, name }`, ring buffer of the last 10 command starts; `psx-gpu-log.js`
decodes the names, parameters and upload data are skipped) and
`dma: { dpcr, dicr, irqLine, irq3Pulses, waitingForGpu, waitingForSpu,
counters { gpuBlocks, spuWords, spuBlocks, spuTransfers }, busErrors,
stubTransfers, lastMessage, channels[7] }` (Round 42 adds `irq3Pulses`,
`waitingForSpu` and the SPU counters) with per channel `{ index, name, madr, bcr, chcr,
dpcrEnabled, start, trigger, directionBit, direction, sync, syncName,
remainingWords, remainingBytes, dicrMask, dicrFlag }`. `remainingWords`
comes from BCR (`BS × BA`, 0 after completion, `null` for SyncMode 2 linked
lists, which carry no word count in CHCR/BCR). Round 34 adds `timers: { channels[3], irqLine, ignored8BitWrites, lastMessage }`
(each channel `{ index, counter, target, mode, modeBits, intf, equf, ovff,
clock, irqRequest, irqActive, irqEnabled, irqEvents, targetEvents,
ovverflowEvents }`; the snapshot reads the flags without clearing EQUF/OVFF),
`interrupts: { iStat, iMask, irqLine, irqEdges, causeIp2, cpuIec, cpuIm2,
sources[11] (bit, name, status, mask, active) and lastException }` and
`controller: { mode, baud, ctrl, stat, select, port, txEnable, rxEnable,
ackIrqEnable, dsr, irqFlag, rxFifo, rxFifoCapacity, pending, transfers,
ignoredTransfers, acks, bytesWritten, lastExchange, lastMessage, pad
{present, id, buttons, pressedMask, pressedButtons, state, selected,
addressed, sessions}, inputMask }`; all three are read live from the core.
`getGraphicsSnapshot()` adds `kind: 'psx'`, `rom`, `audio.saveState`,
`controller: { ...snap.controller, supported: true, interface: 'sio0',
padModel: 'DigitalPad 5A41' }`, `inputs: { supported: true, keyboard: true,
gamepad: true }`, `gpu`, `dma`, `timers`, `interrupts`, `cdrom`, `gte`, `spu`,
`audio: { supported: true, sampleRate: 44100, channels: 2, stereo: true,
source: 'PsxSpu stereo samples callback' }`, `audioOutput` and
`modelLimits: ['MMU/TLB', 'cache', 'BIOS/HLE']`. Fields
the core does not provide stay absent/null and are shown as `not available` /
`nicht verfügbar`; nothing is invented. Round 36 adds `spu: { voiceCount: 24,
sampleRate: 44100, cyclesPerSample: 768, control, status, enabled, unmuted,
transferMode, transferModeName, transferAddressReg, transferAddress,
transferControl, transferFifoCapacity: 32, transferFifo, transferBusy,
dmaRequest, dmaReadRequest, dmaWriteRequest, fifoOverflowCount,
ignoredDataWrites, ignoredRegisterWrites, ignored8BitWrites,
mainVolumeRegisters[2], mainVolumes[2], reverbOutVolumes[2], cdAudioVolumes[2],
externalVolumes[2], cdAudioEnable, externalAudioEnable, cdAudioReverb,
cdAudioFramesSupplied, cdAudioFramesMixed, captureBufferPosition (Round 42),
reverbMasterEnable, reverbPreset (10 PSX-SPX presets or
`Custom`), reverbMBase, reverbBaseByteAddress, reverbWorkAreaSize,
reverbRegisters[32], reverbRegisterCount: 32, irqAddress, irqByteAddress,
irq9Flag, irqLine, irq9Enable, irqTriggerable, keyOnRegister, keyOffRegister,
keyOnPending, keyOffPending, pitchModulationRegister, noiseModeRegister,
reverbOnRegister, endxRegister, noiseLevel, noiseTimer, noiseStep, noiseShift,
voices[24] ({ index, phase, phaseName, active, adsrLevel, currentLeft,
currentRight, pitch, startAddress, repeatAddress, currentAddress,
blockFlags, ignoreLoopAddress, endx, keyOnDelay, hasSamples }),
audio: { enabled, sampleRate, channels, stereo, generatedFrames,
pendingFrames, queuedFrames, droppedOutputSamples, droppedFrames,
drainedFrames, lastPeak, lastRms } }` (all read live from the core; `active`
is derived from ADSR phase 1–3, key on/release/off from phase, loop flags
from `blockFlags` bits 0–2 and `ignoreLoopAddress`). Round 35 adds `cdrom: { imageLoaded,
index, hsts, irqMask, irqType, irqName, irqLine, delayedResponses[{ at, type,
name, kind }], lastEvent, responseHistory (last 8 responses), paramFifo,
paramFifoCapacity: 16, resultFifo, resultReadPos, dataFifo ({ size, position,
viewName, sectorLba, nextBytes (up to 16 unread bytes) } or null), pendingData,
commands (last 10 accepted writes { command, name, params }), lastCommand,
sector ({ kind, lba, trackNumber, mode, form, file, channel, submode,
codingInfo, header, headerBcd, headerMsf, subheader, viewName, size, idError }
or null), status, motorOn, shellOpen, reading, readingAudio, cddaPlayback,
paused, seeking, mode, audioMuted, filterFile, filterChannel, setlocLba,
positionLba, lastDeliveredLba, lastMessage, counters }`. Round 42 adds to
`cdrom`: `audioActive`, `audioKind` (`'xa'`/`'cdda'`/null), `audioQueueFrames`,
`audioQueueCapacityFrames` (9408 = 4 × 2352), `audioFramesProduced`,
`audioFramesConsumed`, `audioFramesDropped`, `cddaLoadedLba`, `cddaNextLba`,
`cddaFramePos`, `cddaSectorFrames` (588), `xaFile`, `xaChannel`,
`xaCodingInfo`, decoded `xaCoding { codingInfo, stereo, mono, sampleRate,
bitDepth, emphasis, reservedMode, reservedBitDepth, reservedBit7 }`,
`xaDecodeState { old[2], older[2] }`, `xaAdpcmMuted`, `adpctl`, `atv[4]`,
`audioVolumeApplied` and the counters `muteCommands`, `demuteCommands`,
`audioOutputBytes`, `cddaStarts`, `cddaSectorsDecoded`, `xaAdpcmSectors`,
`xaChannelSwitches`, `xaFormatSwitches`, `xaEmphasisSectors`,
`xaReservedCodingSectors`, `subheaderCopyMismatches`, `audioEndOfDisc`,
`audioStubStarts`, `audioFramesProduced`, `audioFramesConsumed`,
`audioFramesDropped`. `hsts`, the FIFOs and
the flags are read live from the core without clearing them; `imageLoaded` is
always `false`. Round 43/37 adds `gte` (also in `getDebugSnapshot()`):
`{ present: true, dataRegisterCount: 32, controlRegisterCount: 32,
dataRegisters[32] (via readDataRegister), controlRegisters[32] (via
readControlRegister; [31] = FLAG), flag, lzcr (via readLzcr()), lastCycles,
commands, unknownCommands, lastCommandWord, lastCommandOpcode (bits 0-5),
programUsesGte }`; `program.usesGte` and `parsePsxTestProgram(...).usesGte`
flag programs containing COP2/LWC2/SWC2 instructions, and `this.gte =
machine.gte`. In this core data register 31 reads the last command cycle
count; LZCR comes from `readLzcr()` (32 for LZCS=0). All 26 `gte-*.hex`
programs run without a disc image or BIOS.
- **Debugger**: `psx-graphics.js` formats the PSX panes: State (halted/end
loop or running with a short reason, delay slot, load delay, last exception,
cycles, instructions, frames), COP0 (SR with IEc/KUc/IM/BEV/CU0 bits, Cause
with ExcCode/IP/BD/BT, EPC, BadVAddr), Memory (KUSEG `0x00000000–0x7FFFFFFF`,
KSEG0 `0x80000000–0x9FFFFFFF`, KSEG1 `0xA0000000–0xBFFFFFFF`, KSEG2
`0xC0000000–0xFFFFFFFF` not mapped), GPU (GPUSTAT, Ready IDLE/WFEP/RFFL,
DMA request, field, interlace, DMA direction, display area, last GP0 and GP1
commands with address/name/raw word), VRAM (1024×512 halfword canvas in
colour RGB555 or mask-bit-15 view, zoom 1×/2× scrolling inside its box,
hover readout with halfword address, raw value, RGB555 value and mask bit),
DMA (DPCR, DICR masks/flags, IRQ line and seven channels with direction,
sync mode, remaining words/bytes and DICR flag), Timer (three timers with
counter, target, MODE sync/GATM, reset, compare, overflow, repeat, toggle,
clock source, INTF/EQUF/OVFF, IRQ request and I_STAT/I_MASK state), Interrupts
(I_STAT/I_MASK hex, IRQ line to the CPU with Cause.IP2/Status.IEc/IM2, last
accepted exception and the 11 named bits VBLANK, GPU, CDROM, DMA, TIMER0–2,
PAD, SIO, SPU, PIO as set/not set/active list), Controller (DE/EN binding plan
plus live JOY_MODE, BAUD, CTRL, STAT, Select, RX FIFO, pressed DigitalPad
buttons, last exchange, counters and explicit `nicht verfügbar`/`not
available` for analog pressure, memory card, multitap, rumble, exact SCK
timing and SIO1), CD-ROM (Index/HSTS with the six status bits, HINTSTS/HINTMSK
plus the IRQ line, pending and last responses, Parameter FIFO, Response FIFO
with read position and unread count, Data FIFO with the next unread bytes or
pending sector, the last 10 accepted commands with name/bytes/parameters,
sector header, subheader and sector rows when the core holds a decoded
sector, Mode/filter/audio flags, Position, Disc image, counters, last message
and an explicit `nicht verfügbar`/`not available` row for disc-image loading,
DMA channel 3, EDC/ECC, subchannel Q, the 8-sector buffer ring and HC05
quirks; Round 42 adds the second sub-table `[data-dbg-psx-cdaudio]` with
the 12 `psxCdAudioRows` rows below), SPU (Control with SPUCNT bits, Status/SPUSTAT, Transfer
address/TSA and FIFO, Main volume L/R plus current sweep volumes, Reverb
preset plus all 32 reverb registers, IRQ address and IRQ9 flags, KON/KOFF,
PMON/NON/EON, ENDX, Noise LFSR with timer/shift/step, voice count, Audio
output with generated/pending/queued/drained frames, Peak/RMS and honest
`no samples yet` / `silent` / `audible signal` states, an info-only `Model
note` for the SPU model values and an `Unavailable` row for what the core
does not model), Stimmen (a scrollable table of all 24 voices: `#`, Key
on/release/off, ADSR phase, ADSR level, Vol L/R, Pitch, Start, Repeat, Loop
flags, ENDX, Active), GTE (summary rows: last GTE command with name, opcode
and cycle count; FLAG with bit 31 Error, bit 30 MAC1 positive overflow, MAC
overflow bits 25–30, error bits 23–30 and lower bits 12–22 each named
set/clear; overflow and saturation summaries; LZCR from `readLzcr()`;
command counters; an info-only model note and an `Unavailable` row; two
horizontally scrollable tables of all 32 data registers and all 32 control
registers with `#`, name, width, access and live value; a `programUsesGte`
hint explaining that registers are 0 until a `gte-*.hex` program runs and
that they update live while it runs), the GPU tab with the Round 39 3D chain
block (observed GP0 polygons, NCLIP results, SZ3 → slot, per-frame and last-10
polygon tables) and System (core with GTE, program, program format, model
limits, a GTE info row with the honest GTE→GPU status, BIOS/HLE / CD / EXE,
save state/input). The PSX tab strip has 16 tabs in an eight-column grid
(two rows: 8+8; TLB and Cache are appended last so the existing tabs keep
their slots); at or below 420 px it uses four columns (4×4), so no label is
clipped and the strip never widens the dock. The Stimmen table scrolls
horizontally inside its own `.dbg-psx-voices-wrap` box and the GTE register
tables inside `.dbg-psx-gte-wrap`; the longer PSX graphics meta line wraps in
`.dbg-sec-head` instead of widening the dock. Counters show
`Ticks` (`cycles`), `Instr` (`instructions`) and `Absolute` (`not available`).
The register mask and disassembly mask use 32-bit addresses. The memory
header reads `3 GiB · KUSEG/KSEG0/KSEG1`. Frame, Memory, Debugger and GPU
panels show their normal NES/GB/SMS tabs only for their systems; the PSX
notices are `ℹ` notes (model limits, not errors). While the PSX core is
running below 60 fps (threshold 57 fps), `#psx-fps-hint` inside the notice
shows a DE/EN hint (`psx.fpsHint`).
- **Catalog programs**: the picker lists the five `tests/psx/bins/*.hex`
foundation programs as `psx/<name>.hex` and the 91 `tests/psx/programs/*.hex`
programs (nine round-39 GPU/DMA, the four round-40 `timer-compare-irq`,
`timer-repeat-off`, `intc-ack` and `pad-query`, the four round-41
`cdrom-commands`, `cdrom-read-mode1`, `cdrom-read-form2-whole` and
`cdrom-error-paths`, the seven round-42 SPU programs `spu-adsr`,
`spu-loop`, `spu-noise`, `spu-pitch`, `spu-reverb`, `spu-transfer` and
`spu-irq`, the 26 round-43 GTE programs `gte-*.hex` from
`systems/psx/tools/gte-catalog.js`, the 24 round-44 TLB/cache programs
`tlb-*.hex`/`cache-*.hex` and the 17 round-45 3D programs `3d-*.hex` from
`systems/psx/tools/gte-gpu-catalog.js`) as `psx/programs/<name>.hex`; they all
stay in the catalog and picker with DE/EN labels, summaries and search
keywords. The seven SPU programs use topic `spu` (`Audio/SPU`), labels
`PSX · Audio/SPU · …` and keywords `round 42`/`r42`, and run without a disc
image; the four CD-ROM programs carry the honest image-needed note and are
rejected on load because the frontend loads no disc image. The 26 GTE
programs use topic `gte` (`Grafik/Vektorrechnung` / `Graphics/Vector math`),
labels `PSX · Grafik/Vektorrechnung · …` / `PSX · Graphics/Vector math · …`,
keywords `round 43`/`r43`/`gte`/`cop2` and run without a disc image or BIOS;
`ROM_CATALOG` imports them from the core catalog with no filter/supplement
left in the checker. `_startTestRom` routes `psx/programs/` entries to
`../tests/psx/programs/` and all others to `../tests/psx/bins/`.
`scripts/build.js` copies both folders and `scripts/check-rom-catalog.mjs`
checks both directly with no exception (315 = 315: 113 NES, 83 GB, 23 SMS/GG,
96 PSX).
- **Known gaps**: GTE/COP2 is present (32 data and 32 control registers, all
22 commands, UNR divide, FLAG/saturation, cycle count per command) and the SPU
is present (24 ADPCM voices, ADSR, key on/off, loop/repeat/ENDX, noise LFSR,
pitch modulation, reverb with 10 presets, transfer FIFO, IRQ9, 44.1 kHz stereo
output); `modelLimits` is now `MMU/TLB, cache, BIOS/HLE`; no BIOS, no CD
images, no save states and no rewind. GTE model values (UNR/Newton-Raphson
divide with the 257-byte table, 44-bit MAC1–3/32-bit MAC0 arithmetic,
synchronous execution in one CPU step without pipeline stalls/CU2 gate,
unknown opcode 1 cycle no-op, registers 15/28/29 read 0, register 31 reads the
last command cycles, LZCR via `readLzcr()`) are a `ℹ` info note
(`romInfo.psxGteNote`, GTE tab model note), not an error. Since round 45 the
GTE→GPU chain runs via real `3d-*.hex` programs (projection with RTPT/RTPS,
NCLIP filtering, GP0 polygons also via DMA2/ordering table, rasterised by the
R39 GPU path); the GPU tab shows the observed polygons, NCLIP results and
SZ3 → slot per frame. The 3D model values (test camera H=128/TRZ=128, H/SZ3
rule, SZ3→OT slot convention `15 - min(15, SZ3>>5)`, own texture/CLUT pattern)
are an info note (`romInfo.psx3dNote`) for `3d-*.hex`, not hardware values;
fields the core does not export (GPU clip/pixel counters, ordering-table
pointer/list, frame hashes) read not available and are not invented. SPU model values (768 CPU cycles per 44.1 kHz sample, exact
512-entry Gaussian interpolation table, 39-tap FIR/20-tap upsampler reverb
coefficients with 10 PSX-SPX presets, transfer FIFO at 32 CPU cycles per
halfword, KON/KOFF every second sample with 4-sample delay, immediate
SPUSTAT mode bits) are a `ℹ` info note (`romInfo.psxSpuNote`,
`psxSpuRows` model note), not an error. Not modelled in the SPU: DMA channel
4, CD-DA/XA/external audio (register-only, mixed as silence), reverb IRQs,
capture beyond voices 1/3 and RAM_CTRL units beyond one 512 KiB bank; the
10 presets are the PSX-SPX/DuckStation model, not a silicon measurement. The
Round 41 CD-ROM controller is present with its model limits (timings, the
Test 20h response, XA/CDDA are silent stubs without audio, no DMA channel 3,
no EDC/ECC, no subchannel Q and no 8-sector buffer ring); these are `ℹ` info
notes, not errors. GPU/DMA model limits (fixed 320×240 RGB888 output, no
480-line/24-bit display, parser-state ready bits, synchronous DMA without
cycle timing/FIFO back-pressure), timer/controller assumptions (dot clock is
the video clock divided by N: 10/8/7/5/4 for 256/320/368/512/640 px, default
320 px; HBlank every 2154 CPU cycles, pulse width 2 timer ticks, ACK delay
and /ACK pulse 100 CPU cycles each) and the remaining gaps are stated as `ℹ`
hints in the ROM info line (`romInfo.psxGpuNote`, `romInfo.psxTimerNote`,
`romInfo.psxSpuNote`, `romInfo.psxCdromNote`, `romInfo.psxGteNote`), the
`.psx-notice` overlay and the System/GTE tabs. `romInfo.psxNeedsImage` is shown when a program needs a disc
image.

### Round 38: TLB and cache snapshots

`PsxAdapter.getDebugSnapshot()` (and `getGraphicsSnapshot()`) now includes:

- `tlb`: `{ present, entryCount, entries[64], registers, counters, random, randomRaw, lastUsedIndex, programUsesTlb }`.
  Each entry carries `index, entryHi, entryLo0, entryLo1, pageMask, vpn, asid, pfn0, pfn1, valid, dirty, global, v0/d0/g0/v1/d1/g1, nonCacheable0/1, pageSize, totalSize, singlePage`.
  `registers` is `{ index, random, entryHi, entryLo0, entryLo1, context, badVAddr, epc, pageMask }` read live with `readCop0()`; `counters` is `{ translations, faults, probes }`.
  The core has no last-used tracking, so the adapter returns `lastUsedIndex: null` and the debugger prints not available instead of inventing one.
- `cache`: `{ present, programUsesCache, control, bcc, bits, instructionCacheEnabled, scratchpadEnabled, dcacheModeEnabled, tagMode, isolatedInstructionDataMode, status, statusIsC, statusCM, isolatedMode, iCacheTags[256], iCacheValidLines, stats, lastCpuMapping }`.
  Each tag carries `index, raw, address, validBits, validWords[4]`. `stats` carries `iHits, iMisses, iFills, iFlushes, dHits, dMisses, dFills, isolatedReads, isolatedWrites, tagReads, tagWrites`.
  `lastCpuMapping` is `null` before the first CPU access, else `{ address, access, width, region, cached, mapped, physical, translatedBy, tlbEntryIndex, pageSize, nonCacheable, regionKey, device, fault }`.
  `translatedBy` is `direct` (KSEG0/KSEG1 or legacy KUSEG), `tlb`, `internal` (FFFE0000–FFFE01FF cache-control window) or `isolated` (Status.IsC); `regionKey` is `ram`, `scratchpad`, `io`, `bios`, `expansion1/2/3`, `unmapped`, `cache-control` or `isolated`.

The adapter reads `cpu.fetchInstructionWord`, `cpu.readMem8/16/32` and `cpu.writeMem8/16/32` only to record `lastCpuAccess`; translation itself reuses `tlb.translate`, COP0 Status and the bus classifier, without modifying the core. `modelLimits` is `['BIOS/HLE']`; memory rows mark KSEG2 as mapped through the TLB model and the TLB flag `tlb: true`.
Debugger helpers in `debugger/src/psx-graphics.js`: `psxTlbRegisterRow`, `psxTlbEntryTable`, `psxTlbRows`, `psxTlbHint`, `psxCacheRows`, `psxCacheTagTable`, `psxCacheHint`; German and English notes/not-available text come from the `lang` argument, and no note uses ⚠. The TLB tab is the 15th PSX tab, Cache the 16th; the strip is an 8+8 grid above 420 px and 4×4 at or below 420 px.

### Round 39: 3D chain snapshot (GTE → GPU)

`PsxAdapter.getDebugSnapshot()` (and `getGraphicsSnapshot()`) now includes:

- `gpu3d`: `{ present, frame, programUsesGte, current, frames, polygons, polygonLogLimit, frameHistoryLimit, sz3 }`.
  - `current`: observed counters for the current emulator frame: `{ frame, polygonsSent, trianglesSent, texturedPolygons, gouraudPolygons, semiTransparentPolygons, nclipCalls, nclipKept, nclipDegenerate, nclipDiscarded, lastNclipMac0, lastProjectedSz3, lastProjectedSlot, gpuClippedTriangles, frameHash }`.
  - `frames`: up to 8 completed per-frame snapshots (`PSX_3D_FRAME_HISTORY_LIMIT`); `_beginGpu3dFrame()` in `runFrame()` closes the previous frame and starts the next one.
  - `polygons`: the last 10 GP0 polygon commands (`PSX_3D_POLYGON_LOG_LIMIT`, opcode group 1 / `20h–3Fh`), each `{ sequence, frame, word, opcode, name, vertices, triangles, textured, gouraud, semiTransparent, rawTexture }`. Quads count as two triangles.
  - `sz3`: `{ live, liveSlot, lastProjected, lastProjectedSlot }` read from GTE data register 19; `psxOtSlot(sz3) = 15 - min(15, sz3 >> 5)` is exported from `psx-adapter.js` (rounds and clamps to the 16-bit range, non-numbers return `null`).
  - `gpuClippedTriangles` and `frameHash` stay `null`: the core exports no GPU clip/pixel counters and no frame hashes (the Round 45 tests compute SHA-256 over the 320×240 framebuffer; the UI says so and invents nothing). The core also exports no ordering-table pointer/list; the slot is computed from SZ3 by the Round 45 model convention, not read from RAM.

Observation without core changes: the adapter wraps `gte.executeCommand` on the instance to read MAC0 (data register 24) after NCLIP (negative = discarded, 0 = degenerate, positive = kept) and SZ3 (register 19) after RTPS/RTPT; the existing GP0 write wrapper additionally counts polygon opcodes per emulator frame and records the last 10 commands. This is observation at the GP0 port and GTE calls, not a GPU pixel/clip counter, and `modelLimits` stays `['BIOS/HLE']`.

Debugger helpers in `debugger/src/psx-graphics.js`: `psx3dRows`, `psx3dFrameTable`, `psx3dPolygonTable`, `psx3dHint`; German and English notes/not-available text come from the `lang` argument, and no note uses ⚠. The 3D block is part of the existing GPU tab (no new tab; 16-tab layout unchanged). The ROM info of `3d-*.hex` programs adds `romInfo.psx3dNote` (test camera H=128/TRZ=128, H/SZ3 rule, SZ3→OT slot convention, own 8×8 texture/CLUT pattern, frame hashes tests-only); `ROM_CATALOG` includes the 17 Round 45 entries (topic `3d`, labels `3D-Kette`/`3D pipeline`, keywords `round 45`/`r45`), and `check-rom-catalog.mjs` checks 315 = 315 (96 PSX) directly without a supplement/filter.

### Round 40: core debug values, frame hash, OT tracker and save state v4

Round 46 core values are exported by `psx-adapter.js` without core changes and shown in the existing GPU and System tabs (16 tabs unchanged):

- `gpu3d.coreDebug`: `{ available, frame, open, frameHash, frameHashInfo: { algorithm: 'sha256', width: 320, height: 240, bytes: 230400 }, counters, total, lastFrame, orderingTable, liveOrderingTable, frames, historyLimit }`.
  - `frame`/`open`: `runFrame()` opens a core frame with `machine.beginFrame()` and closes it with `machine.endFrame()` on frame end or halt; a breakpoint pause keeps the frame open (`open: true`). The next `runFrame()` continues the same frame.
  - `frameHash`: SHA-256 over the current 320×240 RGB888 framebuffer (230400 bytes); `null` when the core returns none. Before the first core frame it is the hash of the empty framebuffer.
  - `counters`: current core frame `{ polygonsDrawn, trianglesDrawn, backfacesRejected, clippedPrimitives, pixelsDrawn, dmaBlocks }`; `total`: cumulative counters; `lastFrame`: `{ frame, frameHash, counters, orderingTable }` of the last frame closed by `endFrame()` or `null`.
  - `orderingTable`/`liveOrderingTable`: `{ base, slotCount, usedSlots, source }` (`source` `'dma6'`/`'dma2'`/`null`; no OT observed: `base: null, slotCount: 0, usedSlots: [], source: null`). CPU writes to the OT are not detected.
  - `frames`: adapter history of the last 8 completed core frames (`PSX_3D_FRAME_HISTORY_LIMIT`), each `{ frame, frameHash, counters, orderingTable }`; cleared by `reset()` and seeded from `lastFrame` after `loadState()`.
  - Missing values stay `null` and are shown as `nicht verfügbar`/`not available`; nothing is estimated.
  - The Round 39 observation fields (`current`, `frames`, `polygons`, `sz3`) are unchanged; `current.gpuClippedTriangles` and `current.frameHash` remain `null` (they were never core fields).
- Save-state v4: `PsxAdapter.saveState()` returns the core object `{ system: 'PSX', version: 4, blocks: { cpu, tlb, cache, gte, spu, gpu, dma, ot, memory, debug } }`; `loadState(state)` restores it (GPU/VRAM, DMA, OT, 2 MiB RAM and debug values included), rebuilds `gpu3d` and seeds `frames` from the restored core `lastFrame`. `capabilities.saveStates = true`, `SAVE_STATE_VERSIONS.ps1 = 4`; slot keys stay `polycore.v1.state.ps1.<slot>`. Version 1–3 states and raw legacy CPU snapshots load migrated (missing GPU/VRAM, DMA, OT, RAM and debug blocks use power-on defaults; the next `saveState()` writes v4). Non-PSX or bad states are rejected with `Not a PlayStation save state`.
- `getDebugSnapshot()` and `getGraphicsSnapshot()` add `saveState: { supported, version: 4, format: 'PSX save state', blocks: [10 names], migrated, migratedFrom, legacy }` (and `gpu3d.coreDebug` on `gpu3d`). After a migrated load `migrated: true`, `migratedFrom: 3` (or `null` with `legacy: true` for a CPU-only state); `app.js` shows the `save.loadedPsxMigrated` toast when a slot is loaded. The System tab shows `v4 · 10 blocks` and the migration note; timers, INTC, pad, SIO and CD-ROM are not part of the save state.
- Debugger helpers in `debugger/src/psx-graphics.js`: `psx3dCounterTable(gpu3d, lang)` (Counter | Current frame | Last completed | Total; 6 rows), `psxFrameHashRows(gpu3d, lang)` (Frame, Algorithm, Last completed, History), `psx3dHashHistoryTable(gpu3d, lang)` (Frame | Hash | Poly | Tri | Backface | Clip | Pixels | DMA), `psx3dOtRows(gpu3d, lang)` (Base, Slot count, Used slots, Source), `psxHashCompare(a, b, lang)` → `{ state: 'empty' | 'invalid' | 'equal' | 'different', text }` (case-insensitive, trimmed, 64 hex chars). `psx3dRows`, `psx3dHint` and `psxSystemRows(gfx, lang)` now show the real values and the save-state row; missing values read not available.
- `debugger-panel.js` adds `[data-dbg-psx-counters]`, `[data-dbg-psx-frame-hash]` (live full hash `<code>`), `[data-dbg-psx-frame-hash-info]`, `[data-dbg-psx-hash-a]` / `[data-dbg-psx-hash-b]` compare inputs with `[data-dbg-psx-hash-result]` (`is-equal` / `is-different` / `is-invalid`), `[data-dbg-psx-hash-history]` and `[data-dbg-psx-ot]` inside the existing GPU tab; no new tab.
- Catalog: `FRONTEND_ROM_CATALOG` = `ROM_CATALOG` (315 entries) + the 3 `PSX_DEBUG_CATALOG` entries `dbg-pixels.hex` / `dbg-clip.hex` / `dbg-ot.hex` = 318 entries (113 NES, 83 GB, 23 SMS/GG, 99 PSX; 268 exact), topic `debug` (`Debug-Zähler`/`Debug counters`), used by the picker, ROM info and frontend tests. `ROM_CATALOG` stays the 315-entry base because `scripts/check-rom-catalog.mjs` filters `dbg-*.hex` in its default mode; `npm run roms:check` (CLI, `includeDebug: true`) checks 318 = 318. Searches `3D-Kette`/`3D pipeline` return 20 (17 `3d-*` + 3 `dbg-*`), `dbg` and `r46` return the 3 debug programs.


### Round 41: save-state v5, INTC next IRQ, CPU OT tracker and rewind ring

- Save-state v5: `SAVE_STATE_VERSIONS.ps1 = 5`; `SAVE_STATE_VERSION` from `systems/psx/System.js` and `PSX_SAVE_STATE_BLOCKS` supply the 15 block names (`cpu, tlb, cache, gte, spu, gpu, dma, ot, memory, debug, timers, intc, pads, sio, cdrom`). `saveStateInfo` reports `version: 5`, `blocks: [15 names]`; the System tab shows `v5 · 15 blocks`. `loadState` accepts v1–v4 and raw legacy CPU snapshots through the core migration: missing GPU/VRAM, DMA, OT, RAM, debug and the new timer/INTC/pad/SIO/CD-ROM blocks use power-on defaults; `migrated` is true when `version !== 5` or any of the 15 blocks is missing, `migratedFrom` holds 4/3/2/1 (null for legacy), the hint stays until the next load and the next `saveState()` writes v5. `app.js` shows `save.loadedPsxMigrated` (now v5) on migrated slot loads.
- Interrupts (`interrupts` in `getDebugSnapshot()`/`getGraphicsSnapshot()`): adds `priorityOrder` (`INTC_PRIORITY_ORDER`), `pendingMasked`/`pendingUnmasked` (`intc.getPendingSources(true/false)`), `nextSource`/`nextSourceName` (`intc.getHighestPriorityPending(true)`, fallback first pending-masked bit, name from `PSX_INTC_SOURCE_NAMES`), `programLog` (`{ order, pendingMasks }` read from RAM `0x8001F000` when pass word 1 and marker `600Dh` are present; `null` otherwise). Existing `iStat`, `iMask`, `irqLine`, `irqEdges`, CPU `Cause.IP2`/Status bits, `sources` and `lastException` stay unchanged.
- OT tracker: core `orderingTable`/`liveOrderingTable.source` may be `cpu`, `dma6`, `dma2` or null; the adapter passes it through unchanged. Debugger rows show `cpu (CPU-Stores)` / `cpu (CPU stores)` and describe it as distinct from `dma6`/`dma2`.
- Rewind (`rewind` snapshot; `capabilities.rewind = true`): `getRewindInfo()` returns the core `getRewindInfo()` fields plus ring `cursor`, `position`, `entries`, `rewindable`, `forwardable`, `canForward`, `memoryBytes` (`getRewindMemoryBytes()`), `fps: 60`, `defaultFrames: 300`, `maxFrames: 1800`, `minFrames: 1`, `supportsSingleStep`; without a ring it returns `enabled: false` with the default constants. `setRewindOptions({ frames })` clamps 1..1800 and calls the core live resize; `rewindFrames(n)` calls core `rewindFrames(n)` and returns frames moved; `forwardFrames(n)` steps through the stored future ring entries through the core `_loadRewindState` (redo; returns frames moved); both re-sync adapter frame count, framebuffer, halted flag, pad state and core frame history. The System tab adds `[data-dbg-psx-rewind-frames]`, `[data-dbg-psx-rewind-apply]`, `[data-dbg-psx-rewind-back]`, `[data-dbg-psx-rewind-step]`, `[data-dbg-psx-rewind-forward]`, `[data-dbg-psx-rewind-info]` and `[data-dbg-psx-rewind-rows]`; actions dispatch through `actions.onRewind({ action: 'apply' | 'back' | 'step' | 'forward', frames })` to `app.js` `_handleDebugRewind()`, which pauses/updates the UI and toasts the applied length. Back/forward move 60 frames (1 s); step moves 1 frame when the core supports `rewindFrames(1)`.
- Debugger helpers in `debugger/src/psx-graphics.js`: `psxRewindRows(rewind, lang)` (8 rows: Rewind ring, Ring length, Ring position, Back / forward, Memory, Single-frame step, Frame rate, Default / maximum) and `psxRewindSummary(rewind, lang)` (one-line status incl. memory footprint, default 300, max 1800, single-frame step). `psxInterruptRows` adds Service order, Pending masks (I_STAT / I_MASK), Pending sources and Next IRQ before the 11 bit rows (19 rows total); `psx3dOtRows`, `psx3dRows` and `psx3dHint` show `cpu (CPU stores)` / `cpu (CPU-Stores)` as an OT source distinct from `dma6`/`dma2` (hint label `Core (R46/R47)` / `Kern (R46/R47)`); `psxSystemRows` explains v5/15 blocks, v1–v4 migration and the rewind ring.
- Catalog: `FRONTEND_ROM_CATALOG` = `ROM_CATALOG` (315) + `PSX_DEBUG_CATALOG` (3) + `PSX_DEBUG_R47_CATALOG` (2) = 320 entries (113 NES, 83 GB, 23 SMS/GG, 101 PSX; 270 exact). The R47 `dbg-irq.hex` and `dbg-cpuot.hex` entries keep the core `PSX · Debug · …` labels/topic `debug`, drop the inherited `round 46 r46` keyword prefix, keep `round 47 r47`, and append the golden values (order/masks/hash; base/slots/pixels/DMA/source/hash) to both DE/EN summaries plus hash/mask keywords. The R46 entries gain 3D-chain search words; `TOPIC_TERMS.debug` is `debug zähler zaehler counters counter dbg`. Searches: `3D-Kette`/`3D pipeline` 20 (17 `3d-*` + 3 R46 `dbg-*`), `dbg` 5, `r46` 3, `r47` 2, `irq`/`cpuot` the matching debug program (other catalog hits for `irq` unchanged); fallback `Alle 320 Testprogramme` / `All 320 test programs`. `npm run roms:check` (CLI, `includeDebug: true, includeRound47Debug: true` in `scripts/check-rom-catalog.mjs`) checks 320 = 320 (113 NES, 83 GB, 23 SMS/GG, 101 PSX). `ROM_CATALOG` remains the 315-entry base.

### Round 42: CD audio, DMA4 and 323 programs

Round 48 core values (XA-ADPCM, CD-DA, DMA channel 4, CD volume, Mute/Demute) are shown without core changes; `systems/`, `core/` and `scripts/` stay untouched.

- **Catalog**: `FRONTEND_ROM_CATALOG` = `ROM_CATALOG` (315) + `PSX_DEBUG_CATALOG` (3) + `PSX_DEBUG_R47_CATALOG` (2) + `PSX_CD_AUDIO_FRONTEND` (3) = 323 entries (113 NES, 83 GB, 23 SMS/GG, 104 PSX; 273 exact, 48 partial, 2 undetermined, 0 approximate). `PSX_CD_AUDIO_FRONTEND` maps `PSX_CD_AUDIO_CATALOG` from `systems/psx/tools/cd-audio-catalog.js`: `cd-xa.hex` and `cd-cdda.hex` (topic `audio`), `dma4.hex` (topic `dma`), DE/EN labels `PSX · CD-Audio · …` / `PSX · CD audio · …`, core summaries plus the note `Braucht das kern-eigene R48-Test-Image (tests/psx/images/polycore-r48-cd.img) – das Frontend lädt keine CD-Images und führt es nicht aus.` / `Needs the core-owned R48 test image (tests/psx/images/polycore-r48-cd.img) – the frontend loads no CD images and does not run it.`, and keywords `cd`, `xa`, `cdda`, `dma4`, `round 48`, `r48`, `cd-audio`, `cdaudio`, `image`, `image-needed`. `ROM_CATALOG` remains the 315-entry base. `scripts/check-rom-catalog.mjs` (unchanged from R48) attaches `includeRound48Audio: true` in its CLI and checks 323 = 323 (113 NES, 83 GB, 23 SMS/GG, 104 PSX), 0 missing, 0 extra; frontend tests call `checkRomCatalog({ includeDebug: true, includeRound47Debug: true, includeRound48Audio: true })`. Picker fallback text in `index.html`/i18n is `Alle 323 Testprogramme …` / `All 323 test programs …`. Searches: `cd`, `xa`, `cdda`, `dma4` and `r48` all return the three R48 programs (`r48` exactly `cd-xa.hex`, `cd-cdda.hex`, `dma4.hex`).
- **Rejecting the R48 programs**: `psxProgramUsesCdrom` also matches the KSEG1 CD-ROM alias (`BF801800`–`BF801803`); `psxProgramUsesDma4` (exported) detects DMA4 via `LUI 1F80/BF80` + `ORI/ADDIU 1080–10FF` base plus loads/stores at offsets `0x40`–`0x4F` (MADR4/BCR4/CHCR4) or direct `10C0`–`10CF`; `parsePsxTestProgram` returns `usesDma4`, `loadROM` and `inspectPsxRom` block when `usesCdrom || usesDma4`. The `loadROM` message `Unsupported PSX test program: it accesses the CD-ROM controller (0x1F801800-0x1F801803) or DMA channel 4 and needs a CD-ROM image (the core-owned R41 test image tests/psx/images/polycore-r41-cd.img or R48 test image tests/psx/images/polycore-r48-cd.img). The frontend loads no CD images or BIOS data and runs only plain-text test programs that work without an image.` keeps the R41 test regexes (`needs a CD-ROM image`, `loads no CD images or BIOS data`, `polycore-r41-cd\.img`) and adds `polycore-r48-cd\.img`/`DMA channel 4`. `inspectPsxRom` returns `code: 'cd-image-needed'`, `needsImage: true`, `warning: null`; `romInfo.psxNeedsImage`, `romInfo.psxLimits`, `romInfo.psxFacts`, `romInfo.psxSpuNote`, `romInfo.psxCdromNote` and `psx.notice` describe the R41 and R48 images and the R48 audio state in DE and EN. Checked: only `cd-xa.hex`, `cd-cdda.hex`, `dma4.hex` (R48) and the four `cdrom-*.hex` (R41) are flagged in `tests/psx/programs/`; `dma4.hex` has `usesCdrom: false, usesDma4: true`.
- **Adapter snapshots (`psx-adapter.js`)**: imports `CD_AUDIO_QUEUE_MAX_FRAMES`, `CDDA_SECTOR_FRAMES`, `decodeXaCodingInfo` from `systems/psx/CdAudio.js`. `_cdromSnapshot()` adds `audioVolumeApplied`, `audioActive`, `audioKind`, `audioQueueFrames`, `audioQueueCapacityFrames`, `audioFramesProduced`, `audioFramesConsumed`, `audioFramesDropped`, `cddaLoadedLba`, `cddaNextLba`, `cddaFramePos`, `cddaSectorFrames`, `xaFile`, `xaChannel`, `xaCodingInfo`, `xaCoding` (decoded by `decodeXaCodingInfo`), `xaDecodeState { old, older }`, `xaAdpcmMuted`, `adpctl`, `atv[4]` and the new core counters. `_spuSnapshot()` adds `cdAudioEnable` (SPUCNT bit 0), `externalAudioEnable` (bit 1), `cdAudioReverb` (bit 2), `cdAudioFramesSupplied`, `cdAudioFramesMixed`, `captureBufferPosition`. `_dmaSnapshot()` adds `irq3Pulses`, `waitingForSpu` and `counters { gpuBlocks, spuWords, spuBlocks, spuTransfers }`. `program` carries `usesDma4`. Live values verified by adapter tests that run the three R48 programs manually on the adapter with the core-owned R48 image (not a frontend load): `cd-xa.hex` → audio kind `xa`, XA file 1/channel 2, mono, 37800 Hz, 4 bit, XA sectors 6, channel switches 1, queue capacity 9408, frames produced > 0, dropped 0, SPU frames mixed > 0, supplied = consumed, DMA4 1024 words / 2 blocks / 2 transfers, atv `[0x80, 0, 0x80, 0]`, CD volume `[0x0080, 0x0080]`; `cd-cdda.hex` → audio kind `cdda`, `cddaPlayback: true`, 588 sector frames, CDDA starts 1, decoded sectors 3, Mute 1/Demute 1, `audioMuted: false`, no XA coding, CD volume `[0x0080, 0x0080]`, SPU frames mixed > 0, DMA4 1536 words / 3 blocks / 3 transfers; `dma4.hex` → no audio stream, queue 0/9408, no XA state, CD volume 0, DMA4 40 words / 6 blocks / 4 transfers, DICR bit 20 (channel 4 mask) and bit 23 (master enable) set, channel 4 `dicrMask: true`, `irq3Pulses >= 1`, INTC source 3 consistent with `I_STAT`.
- **Debugger CD-audio table (`psxCdAudioRows(gfx, lang)`)**: new pure formatter in `debugger/src/psx-graphics.js` taking the graphics snapshot (`cdrom`, `spu`, `dma`, `interrupts`) and returning 12 rows: `Audio stream` (active/inactive · XA-ADPCM/CD-DA/no stream), `Audio queue` (`x / 9408 frames`, produced/consumed/dropped), `XA channel` (`file f · channel c` or `no XA stream yet` / `noch kein XA-Stream`), `XA coefficient set` (`4 sets (pos [0, 60, 115, 98] / neg [0, 0, -52, -55]) · active filter index not available` — the core stores only the decoder state `old`/`older`, so per-group filter indices are not available), `XA format` (`mono/stereo · 37800/18900 Hz · 4/8 bit · emphasis detected (not filtered)` from the decoded coding info, 8 bit and linear resampling marked as model), `CD-DA` (`active · LBA n → next m · frame f/588` or inactive), `CD volume (1F801DB0/DB2)` (`AVOLL 0x0080 (128) = 100 % · AVOLR …`, signed 16-bit value/128, 0x0080 = 100 %, SPUCNT CD enable/reverb/external bits, supplied/mixed CD frames, external BVOLL/BVOLR silent), `CD-ROM ATV (volume matrix)` (ATV0..3 hex and percent, 0x80 = 100 %), `Mute / Demute` (audioMuted, xaAdpcmMuted, ADPCTL, mute/demute counters), `DMA4 transfer` (`ch4 (SPU) · MADR · BCR · CHCR · sync · direction · start · remaining words`, waitingForSpu, last message, DPCR), `DMA4 counters` (`words · blocks · transfers`), `DMA4 IRQ` (DICR channel 4 mask bit 20, flag bit 28, master enable bit 23, master flag bit 31, IRQ line, INTC source 3/I_STAT/I_MASK, DICR total, IRQ3 pulses). Missing frames (`null` snapshot) read `not available` in EN and `nicht verfügbar` in DE for every value and description; DE descriptions and values are localized (`ja`/`nein`, `aktiv`/`inaktiv`, `noch kein XA-Stream`), technical tokens stay; no text contains `⚠`. No new tab: the table sits in the existing CD-ROM pane as `[data-dbg-psx-cdaudio]` below the CD-ROM table (16 PSX tabs stay), with a `.dbg-gfx-sub` heading `CD audio (Round 48 core values)` and an info hint naming the R48 model, the R48 image, the three R48 programs that do not run in the frontend and the not-available fields.
- **Existing rows and hints updated**: `psxCdromRows` (Status `CD-DA playback`, audio-sector text, Disc image names the R41/R48 images and the three R48 programs, Unavailable lists the R48 audio/DMA4 state and the remaining limits such as no DMA3, no EDC/ECC, no subchannel Q, emphasis not filtered, 8-bit/linear resampling as model, external audio silent), `psxSpuRows` (Transfer address mentions DMA4 and SPUCNT modes 2/3, Audio output mixes CD-DA/XA at SPUCNT bit 0 with AVOL/AVOLR and supplied/mixed frames, Model note and Unavailable updated for R48; external BVOLL/BVOLR silent, capture = CD input + voices 1/3, reverb IRQs not triggered), `psxSystemRows` (Core lists DMA channels 2 GPU/4 SPU/6 OTC, XA-ADPCM/CD-DA decoder, audio queue, Mute/Demute, ATV, CD input with AVOL/AVOLR 0x0080 = 100 %; Model limits and BIOS/HLE row name R41/R48 and no frontend CD programs), and the CD-ROM/SPU/System pane hints in `debugger-panel.js`. `psxCdAudioRows` is imported by `debugger-panel.js`, stored as `els.psxCdAudio` (`[data-dbg-psx-cdaudio]`) and rendered every frame with `this._renderSmsRows(this.els.psxCdAudio, psxCdAudioRows(gfx, lang))`.
- **Tests**: frontend 361 (new: 2 adapter tests for R48 rejection and live snapshots, 1 `rom-catalog`, 1 `psx-catalog` for 323/104/273, searches and fallback; updated `i18n`, `psx-catalog` and `rom-catalog` counts, SPU/CD-ROM note regexes and fallback); debugger 83 (new test for `psxCdAudioRows` with a 12-row live fixture, CD-DA state, missing DMA4 channel, DE values/descriptions and an all-`not available` null snapshot; updated System/SPU/CD-ROM row assertions). Text edits (`README.md`, `core-interface.md`) need no build.
- **Verified**: `node --test frontend/tests/*.test.mjs` 361/361, `node --test debugger/tests/*.test.mjs` 83/83, root `npm test` 1593/1593 (302.22 s), `npm run roms:check` 323/323 (113 NES, 83 GB, 23 SMS/GG, 104 PSX), `npm run build` 547 files / 59377.3 KiB. Browser QA (headless Chromium via the preview, DE/EN, 1280×800, 390×844, 844×390, `gpu-fill.hex` on the live PSX core without image): page and dock no horizontal overflow (1280/1280, 390/390, 844/844; dock 511/511 at 1280 and 844, 389/389 at 390), 16 PSX tabs, 12 CD-audio rows, picker fallback 323 with chips `Alle (323)`, `Exakt (273)`, `PSX (104)`, modal fits 1280×800 (760×498), 390×844 (366×660), 844×390 (720×382), searches `cd`/`xa`/`cdda`/`dma4`/`r48` return `cd-xa.hex`, `cd-cdda.hex`, `dma4.hex`, selecting `cd-xa.hex`/`cd-cdda.hex`/`dma4.hex` shows `#rom-info` with the R41/R48 image note and summary note and an error toast naming both images, no `⚠` anywhere; screenshots `round42-cdrom-*`, `round42-cdaudio-*`, `round42-system-*`, `round42-spu-*`, `round42-picker-r48-*`, `round42-r48info-*` (32 PNGs in `out/`). Open: the frontend still loads no CD images and runs neither R41 nor R48 programs; XA emphasis is detected but not filtered, external audio stays silent, the active XA coefficient set per sound group and the hardware 25-point zigzag resampler are not available; no new core limits were added.

### Round 43: CD images, R49 CD data path and block version 1

- **Image catalog and helpers**: `psx-adapter.js` exports `PSX_CD_IMAGE_CATALOG` (three entries: `polycore-r41-cd.img` 90 sectors, `polycore-r48-cd.img` and `polycore-r49-cd.img` 24 sectors each; each with `file`, `path` under `tests/psx/images/`, `round`, `bytes`, `sectors`, `tracks`, `region: 'SCEE'`, `discType: 'mode2'`, `sha256`, DE/EN label/summary and search keywords), `psxCdImageInfo(image)`, `psxCdImageForProgram(nameOrInfo)` and `normalizePsxCdImage(image)`. A raw CD image object must carry `file` (a catalog file name) and `bytes` (a 2352-byte-per-sector image); `normalizePsxCdImage` resolves the catalog metadata and rejects unknown or malformed images with a clear error.
- **Adapter API and core load**: constructor option `image`, `loadROM(rom, { image })`, `setCdImage(image)`, `clearCdImage()` and `cdImageInfo()`. `_buildMachine` hands the image to `machine.cdrom.loadImage(bytes, { tracks, region, discType, imageFile })`; `cdImage` in snapshots reports `{ loaded, file, round, sectors, sectorCount, tracks, region, discType }` or `null`. Switching the image on a running machine reloads the CD-ROM pipeline and resets CD/DMA state consistently; without an image a program that builds 1F801800h–1F801803h or DMA channel 4 is rejected with an error naming all three images.
- **Programs and goldens**: `inspectPsxRom` returns `supported: true`, `needsImage: true`, `usesCdrom`, `usesDma4`, `code: undefined` for the R41/R48/R49 CD programs; `formatPsxRomInfo` appends the matching image file. All twelve programs (R41 `cdrom-commands`, `cdrom-read-mode1`, `cdrom-read-form2-whole`, `cdrom-error-paths`; R48 `cd-xa`, `cd-cdda`, `dma4`; R49 `edcecc-error`, `subchannel-q`, `ring-overflow`, `dma3`, `dma4-timing`) run with their image, halt in 1–3 frames with pass word 1 at `0x8001F000` and marker `600Dh`, and their RGBA framebuffer hashes over RGB equal the core SHA-256 goldens (R41 covers Mode 1/Form 2 views, BFRD reloads and ring overruns; R48 covers XA/CD-DA/DMA4; R49 covers EDC/ECC errors, subchannel Q, ring overflow, DMA3 and timed DMA4).
- **Snapshots**: `getDebugSnapshot()`/`getGraphicsSnapshot()` add `cdImage`, `cdrom.ring` (`capacity: 8`, `length`, `free`, `lbas`, `nextReadLba`, `pendingLba`, `exhausted`, `overrun`, `overruns`, `sectorsSkipped`, `flushes`, `sectorsBuffered`), `cdrom.dataRequest` (`drqsts`, `dataActive`, `pos`, `size`, `remainingBytes`, `lba`, `pendingData`, `bfrdReloads`, `bfrdMidSectorWrites`), `cdrom.lastSectorCheck` (`lba`, `edcOk`, `eccOk`, `dataError`, `subchannelCrcOk`), `cdrom.subchannelQ` (`lba`, `track`, `index`, `controlAdr`, `bytes`, `locP`, `relativeBcd`, `absoluteBcd`, `crcOk`), sector `edcOk`/`eccOk`/`dataError`/`subchannelCrcOk`, and cumulative `cdrom.counters` (`edcErrors`, `eccErrors`, `sectorDataErrors`, `subchannelQCrcErrors`, `ringOverruns`, `ringSectorsSkipped`, `ringFlushes`, `ringSectorsBuffered`, `bfrdReloads`, `bfrdMidSectorWrites`). DMA adds `waitingForCdrom`, `cdromResume` and `counters` (`cdromWords`, `cdromBlocks`, `cdromTransfers`, `spuWords`, `spuBlocks`, `spuTransfers`, `spuCycles`, `spuBusConflicts`).
- **Save states**: `saveState()` writes v5 with 15 blocks and `blockVersion: 1` plus `blockVersions` (`cpu: null`; `tlb`, `cache`, `gte`, `spu`, `gpu`, `dma`, `ot`, `memory`, `debug`, `timers`, `intc`, `pads`, `sio`, `cdrom` each `1`); v4/v5 states without the R49 fields load with defaults (empty ring, counters 0, Q from the image), v1–v4 states still migrate. `psxSystemRows` shows `v5 · 15 blocks · Blockversion 1` and the `CD image` row (`polycore-r49-cd.img · 24 sectors · 56448 B` etc.) only while a save state is supported.
- **Debugger**: `psxCdDataPathRows(gfx, lang)` returns seven rows (`Ring state`, `Ring contents`, `BFRD / DRQSTS`, `EDC/ECC errors`, `Subchannel Q`, `DMA3 transfer`, `DMA3 counters`) rendered into `[data-dbg-psx-cdpath]`; `psxCdAudioRows` adds DMA4 counters, timed cycles and CPU bus conflicts; all other missing values read `not available` / `nicht verfügbar` (including nested numeric and hex fields in DE) and no row contains `⚠`. CD-ROM/CD/SPU/System pane hints and `psxCdromRows`/`psxSpuRows`/`psxSystemRows` describe R49/43: EDC/ECC for Mode 1 and Mode 2 Form 1 (Form 2 4-byte EDC), synthesized subchannel Q, 8-sector ring, BFRD/DRQSTS, DMA3 and timed DMA4, 4-tap Gaussian resampling, and the remaining model limits.
- **Catalog, picker and build**: `FRONTEND_ROM_CATALOG` has 328 entries (113 NES, 83 GB, 23 SMS/GG, 109 PSX; 278 exact; R49 programs appended from `round49-catalog.js` with `includeRound49: true`); `FRONTEND_CD_IMAGE_CATALOG` is separate and `filterCdImages(catalog, { query, filter, accuracy })` filters it (PSX/all groups only, accuracy `exact`). The picker has a `CD-Images (PSX, tests/psx/images/)` section (click loads the image; `_onCdImagePick`, `_ensureCdImage`, `_syncCdImageUi`); `#psx-cd-image` shows the loaded image; starting a CD program auto-loads its image. `scripts/build.js` copies `tests/psx/images/` into `dist/` (561 files, 59890.5 KiB).
- **Tests and checked state**: frontend 364/364 (adapter R41/R48 goldens with image, R49 all five programs/snapshots/block version 1, image API, catalog 328/109/278 + images/filter, i18n, build filter), debugger 85/85 (`psxCdDataPathRows` live/stress/partial/DE, CD image and save-state block version 1 rows), root `npm test` 1604/1604 before the DE-only nested missing-value fix (debugger rerun after the fix 85/85), `npm run build` 561 files. Browser smoke via the preview (DE): all twelve programs start from the picker, auto-load their image and halt; `[data-dbg-psx-cdpath]` shows live R49 values on `edcecc-error.hex`, System tab shows the CD image and `v5 · 15 blocks · Blockversion 1`.

### Round 44: R50 MDEC, CD shell/door, memory card and the R50 picker switch

- **Catalog and R50 switch**: `FRONTEND_ROM_CATALOG` now has 331 entries (113 NES, 83 GB, 23 SMS/GG, 112 PSX; 281 exact). The three R50 programs come from `systems/psx/tools/round50-catalog.js` (`PSX_ROUND50_CATALOG`; the core catalog stays off by default and `ROM_CATALOG` stays at 315 entries without an `r50` marker) and carry `r50: true` plus topic `video` (`mdec-decode.hex`), `cd` (`cd-shell-door.hex`) and `io` (`memcard-roundtrip.hex`). `cd-shell-door.hex` gets the keywords `image`/`image-needed` and an R49 image note (`polycore-r49-cd.img`, the R49 test image now lists it as a sixth consumer); `mdec-decode.hex` and `memcard-roundtrip.hex` need no image. `filterRomCatalog(catalog, { includeRound50 = true })` builds groups and counts (`counts`, `accuracyCounts`, `total`, `matches`) from the filtered source and returns `includeRound50`; with `false` all counts drop by 3 (328 total / 109 PSX / 278 exact, `r50` search 0 hits). `index.html` adds the visible switch `#rom-picker-r50` (checked) with DE/EN label, hint and aria keys (`romPicker.r50Toggle`, `romPicker.r50Hint`, `romPicker.r50ToggleAria`); `app.js` keeps `_romPickerState.includeRound50 = true`, listens to `change`, resets it to `true` on open/reset and syncs `checked` in `_renderRomPicker`; the fallback text is `Alle 331 Testprogramme…`.
- **ROM detection and adapter API**: `parsePsxTestProgram`/`inspectPsxRom(cd-shell-door.hex)` report `usesCdrom: true`, `needsImage: true`; `psxProgramUsesCdrom` tracks split LUI→ORI/ADDIU base registers so `BF801000h + 800h` is detected (12 CD programs; the R48 false-positive check lists 13), and `psxCdImageForProgram('cd-shell-door.hex')` resolves to `polycore-r49-cd.img`. Without an image the constructor and `loadROM` reject `cd-shell-door.hex` with the CD-ROM image error and keep the running program; `mdec-decode.hex` and `memcard-roundtrip.hex` load without an image.
- **Snapshots (live from the core, no core edits)**: `getDebugSnapshot()` and `getGraphicsSnapshot()` add `mdec` (`present`, `status`, `busy`/`coreBusy`, `dreqIn`/`dreqOut`, `inFull`/`outEmpty`, `depthBits`/`depth`/`signed`/`bit15`, `errorFlag`/`coreErrorFlag`, `currentBlock`, `remainingWords`, `lastError`, `command`, `outputWords`, `paramWords`, `enableIn`/`enableOut`, 64-entry `qtY`/`qtUV`/`scale`, `counters`, `decodeCommands`/`quantCommands`/`scaleCommands`/`resets`/`decodeErrors`/`truncatedStreams`/`runPast63Errors`/`wordsIn`/`wordsOut`/`blocksDecoded`/`macroblocksDecoded`, `vramRegion { x: 0, y: 0, width: 24, height: 16, halfwords: 384 }`) and `memoryCard` (`supported`, `size: 131072`, `sectorSize: 128`, `sectorCount: 1024`, `ports`/`port1`/`port2`/`port2Present`, per-card `flag`, `newCard`, `command`, `counters`, `usedSectors` with `index`/`hex`/`nonZeroBytes`/`checksum`/`bytes` (128), `usedSectorCount`, `usedBytes`, `nonZeroBytes`, `freeBytes`, `totalSectorBytes`, `cardMissing`/`cardResponses`, `lastExchange`, `lastCommand`, `traffic`). Because the core clears `card.command` at session end, the adapter wraps the SIO `_completeTransfer` instance method to remember the last memory-card command per port (`read` 52h, `write` 57h, get ID 53h) and the last exchange without changing the core. The CD-ROM block adds `shellOpen`, `shellLatch`, `shellStatus`, `spinUpPending`, `spinUpAt`, `spinUpRemaining`, `lastSeekDistance`, `seekingActive`, `doubleSpeed`, `sectorPeriod`, `shellOpens`, `shellCloses`, `seekCommands`, `seekDistanceTotal`, `pauseCommands`, `standbyCommands`, `doubleSpeedSwitches` and `modelTimings` (1200/1200/300/32/4800/600 cycles). Save states stay v5 with 15 blocks and block version 1 (the R50 data lives in the existing SIO/CD-ROM/MDEC state; old v4/v5 states load with defaults).
- **Goldens**: `mdec-decode.hex` halts in one frame (pass word 1 at `0x8001F000`, marker `600Dh`), framebuffer RGB SHA-256 `bc1e41fcf4e39893d166dfc3a4da0be43a86a292dd10cdd769a3fcd227c57725`; its 24×16 halfword VRAM excerpt hashed little-endian gives `e2da3273db58d049af08f51582359d948979b93f7aa3c60872d0116e84c54fbe`; live snapshot status `0x0A44FFFF` (DREQ1 set, 8bpp, error bit 22, block 4, remaining FFFFh), `lastError: 'MDEC stream truncated: missing block data'`, 6 commands (4 decode, 1 quant, 1 scale, 1 reset), 9 blocks, 4 macroblocks, 82 words in, 216 out. `cd-shell-door.hex` halts in one frame with the R49 image, framebuffer hash `c4e54ccfc092fb00bc898829a3428476bd64f4beebb9c7f071b79785a0d08072` (same as `subchannel-q.hex`); snapshot: shell closed, `shellStatus 4`, motor on, `lastSeekDistance 10`, `sectorPeriod 600`, counters 1 open / 1 close / 1 seek / 10 distance / 1 pause / 1 standby / 0 speed switches. `memcard-roundtrip.hex` halts in one frame without image, framebuffer hash `ee3857d61ad7db88aa7480a0551662c9fb75783ba529fb8a9be66b9f7d83ffe9`; snapshot: 128 KiB card on port 1, flag 0, one used sector `0010` with checksum `0x90`, 127 non-zero bytes, 128 used, 130944 free, bytes start `40 43 46 49`, counters bytes 290 / reads 1 / writes 1 / GetIDs 2 / sessions 15; port 2 missing with `cardMissing 2`, `cardResponses 290`, last command `read (0x52)` on port 2, last exchange `sent 0x52 → 0xFF · card-missing`.
- **Debugger**: two new PSX tabs `mdec` and `memcard` (tab strip now 18 tabs in an 8-column grid, 4 columns below 420 px). `psxMdecRows(mdec, lang)` (15 rows: Status, Busy, DREQ0 (data-in), DREQ1 (data-out), Output depth, Input FIFO, Output FIFO, Error flag, Last error, Block / remaining, Commands / tables, Counters, Decode errors, VRAM excerpt, Model note; 14 `not available`/`nicht verfügbar` rows when no snapshot data exists), `psxMdecHint(mdec, lang)` (names `Stream corrupt`/`Stream beschädigt` with cause, status bit 22 and decode error counters; `Stream ok` with counters; no-command and missing-data hints), `psxMdecImage(vram, region)` (RGB555→RGBA8888 pixels, 5-bit expansion `(v << 3) | (v >>> 2)`, bit 15 ignored, no row wrap, 24×16 at (0,0) by default, `null` without VRAM). The MDEC pane draws `[data-dbg-psx-mdec-image]` (canvas 24×16, CSS 288×192, pixelated) via `ImageData`, with meta `[data-dbg-psx-mdec-image-meta]`, hint `[data-dbg-psx-mdec-hint]` and rows `[data-dbg-psx-mdec]`. `psxMemCardRows(mc, lang)` (11 rows: Card port 1, Card port 2, Card content, Sector checksums, Flag, Last command, Last exchange, Missing card, Counters, Model note, Unavailable) and `psxMemCardSectorTable(mc, lang)` (columns Port/Sector/Checksum/Non-zero bytes/Content (128 bytes, hex); one row per used sector plus `missing`/`Karte fehlt` rows for empty ports; `missing` text with `rows: null` without snapshot data) render into `[data-dbg-psx-memcard]` and `[data-dbg-psx-memcard-sectors]`. `psxCdromRows` adds `Door / shell`, `Spin-up`, `Seek distance` and `Speed 1x/2x` live from the snapshot; a snapshot without the R50 fields reads `not available`/`nicht verfügbar`. CD-ROM/CD data path/SPU/controller/System hints and System rows (Core list includes `MDEC · Memory Card`, Model limits, save-state defaults, CD image list with R50) name Round 50; no `⚠`.
- **Tests and numbers**: frontend 370/370, debugger 91/91, `node scripts/check-rom-catalog.mjs` 331/331 (113 NES, 83 GB, 23 SMS/GG, 112 PSX), `npm run build` 568 files / 60106.7 KiB in `dist/` with `tests/psx/programs/{mdec-decode,cd-shell-door,memcard-roundtrip}.hex` and `tests/psx/images/polycore-r49-cd.img` copied, root `npm test` 1626/1626 (295.49 s). Browser smoke (headless Chromium via the preview, DE, fresh state): the picker shows 331 entries and the checked `R50-Programme` switch; off gives 328 entries / 0 R50 entries, search `r50` gives 3 hits; `mdec-decode.hex` runs without image and the MDEC tab shows 15 live rows (status `0x0A44FFFF`, error flag set, 24×16 excerpt), a 24×16 canvas with 384 non-black RGB555 pixels and the hint `Stream beschädigt: MDEC stream truncated: missing block data …`; `cd-shell-door.hex` auto-loads `polycore-r49-cd.img` (`CD-Image: polycore-r49-cd.img · 24 Sektoren · 55.1 KiB · 2 Tracks`) and the CD-ROM tab shows `Door / shell` (`shell closed · latch clear · hook bits 0x04 … · opens 1 · closes 1`), `Spin-up` (`motor on · spin-up idle · standby commands 1 · pause commands 1`), `Seek distance` (`last distance 10 sectors · total 10 · seek commands 1 · active no`), `Speed 1x/2x` (`1x (mode bit 7 clear) · sector period 600 cycles · speed switches 0`); `memcard-roundtrip.hex` runs without image and the Memory Card tab shows 11 live rows plus the sector table (`Port 1 · 0x0010 · 0x90 · 127/128 · 40 43 46 49 …`, `Port 2 · Karte fehlt · nicht verfügbar …`); no `⚠` in the panel. No screenshot/layout matrix this round.

### Round 45: R51 SMS/GG video modes, PSG analog note and NES mapper support lookup

- **Catalog**: `FRONTEND_ROM_CATALOG` now has 341 entries (116 NES, 83 GB, 30 SMS/GG, 112 PSX; 291 exact, 48 partial, 2 undetermined). The seven R51 SMS/GG entries come from `systems/sms/tools/round51-catalog.js` (`SMS_ROUND51_CATALOG`; group `sms`, path `sms/<file>`, topic `video`, labels `SMS · Runde 51 · …` / `SMS · Round 51 · …`, keywords `round 51` / `r51`), the three R51 NES entries from `systems/nes/tools/round51-catalog.js` (`NES_ROUND51_CATALOG`; group `nes`, path `<file>`, topic `accuracy`, labels `NES · Runde 51 · …` / `NES · Round 51 · …`, keywords `round 51` / `r51`). `ROM_CATALOG` stays at 315 entries; `scripts/check-rom-catalog.mjs` is unchanged and attaches the R51 catalogs only with `includeRound51: true` (`npm run roms:check` → 341/341; default `checkRomCatalog()` 315/315; the frontend-compatible call without R51 331/331). `filterRomCatalog` counts the R51 entries in every mode (R50 switch off: 338 entries, 116 NES, 83 GB, 30 SMS/GG, 109 PSX, 288 exact), search `r51` returns the 10 R51 entries; `index.html` fallback text is `Alle 341 Testprogramme…`.
- **SMS/GG adapter**: the TMS mode bits now match `systems/sms/Vdp.js` (`M4` R0.2, `M3` R1.3, `M2` R0.1, `M1` R1.4) in `getGraphicsSnapshot().mode`; `psg.analog` is added to `getDebugSnapshot()` and `getGraphicsSnapshot()` from `PSG_ANALOG_MODEL` (`source`; `mixing { kind, note, divisor: 4 }`; `nonlinearDac { kind, note, enabled, curve: 'v*(1.5-0.5*v^3)' }`; `lowPass { kind, note, hz, alpha }` with live `psg.filterAlpha(sampleRate)`; `ggVolume { kind, note, value }`; `stereo`; `attenuation`). All R51 SMS/GG ROMs run on the real adapter and report their modes (Graphics I 0, Text 1, Graphics II 2, Multicolor 3, Mode 4 scroll/blank) and analog model values.
- **Debugger SMS/GG**: `smsRegisterRows` appends four info rows after the latch rows (indices 14–17): `Video mode` (`Graphics I (mode 0)`, `Text (mode 1)`, `Graphics II (mode 2)`, `Multicolor (mode 3)`, `Mode 4 (SMS/GG)` with M4/M3/M2/M1 bits), `R1.6 blanking` (`display on` / `blanking` with backdrop index), `Sprite line limit` (8 per line in Mode 4, 4 per line in TMS modes 0/2/3, none in Text mode, plus live overflow flag / last overflow line) and `PSG analog (info)` (`ℹ model values` note from `smsPsgAnalogSummary`: mixing / 4, DAC curve, one-pole low-pass in Hz + alpha, GG extra volume 0–15). `smsPsgRows` appends the `Analog model` row (index 6). Exports `SMS_VIDEO_MODE_NAMES`, `smsVideoModeName`, `smsSpriteLineLimit`, `smsPsgAnalogSummary`; missing fields read `not available`, never invented. Registers/PSG pane hints and the NES System hint describe the new values; the PSG/line-IRQ/scroll/system helpers are unchanged.
- **NES mapper support**: `frontend/src/nes-adapter.js` imports `mapperSupportInfo`/`mapperSupportTable`, caches the 0–255 table (`supportTable`), the 0–4095 lookup (`supportLookup`) and counts (`supportCounts`: 72 implemented, 1 documented fallback, 183 unsupported) and exposes `mapper.support` in `getDebugSnapshot()` and `mapper.support`/`supportTable`/`supportLookup`/`supportCounts` in `getGraphicsSnapshot()`. `debugger/src/nes-graphics.js` adds `nesMapperKindLabel`, `nesMapperSupportCounts`, `nesMapperSupportSummary`, `nesMapperLookup`, `nesMapperLookupRows` and a `Mapper support` row in `nesSystemRows` (status + core reason + 0–255 counts; `not available` without support info). The NES System pane gains a lookup form `[data-dbg-nes-mapper-form]` with input `[data-dbg-nes-mapper-input]` (defaults to the loaded ROM ID, auto-follow on ROM change, user input/submit fixes the ID) and `[data-dbg-nes-mapper-lookup]` with rows `Selected mapper`, `Support status` (`implemented` / `documented fallback` / `not supported` / `invalid ID`) and `Reason`; IDs 0–4095 are accepted, invalid or out-of-range input is explained. Answers come from the snapshot (`supportLookup`, `supportTable`, or the loaded ROM's `support`), no core import in the debugger.
- **Tests and numbers**: frontend 374/374 (4 new: 1 R51 catalog test in `rom-catalog.test.mjs`, 2 in `sms-adapter.test.mjs`, 1 in `nes-adapter.test.mjs`; updated catalog/i18n/PSX counts 341/116/83/30/112, 291 exact, R50-off 338/288, plus updated mode-bit expectations), debugger 93/93 (2 new: `sms-graphics.test.mjs` R51 VDP/PSG rows, `nes-graphics.test.mjs` mapper support/lookup; corrected `smsVdpMode` test to the core bit layout), `npm run roms:check` 341/341 (116 NES, 83 GB, 30 SMS/GG, 112 PSX), default `node scripts/check-rom-catalog.mjs` 331/331, `npm run build` 582 files / 60461.7 KiB in `dist/` (10 R51 ROMs copied), root `npm test` 1648/1648 (268.36 s). Browser smoke (preview, DE/EN, 1280×800 / 390×844 / 844×390): picker shows `Alle 341 Testprogramme…`, `r51` returns 10 of 341 entries; `polycore-r51-sms-graphics2.sms` shows the four R51 rows live (`Graphics II (mode 2)`, `display on`, `4 sprites per line`, `ℹ model values`, overflow set, last overflow line 8), `scroll-blank` shows `Mode 4 (SMS/GG)`, `8 sprites per line`, and PSG tab `Analog model` shows the full note; `polycore-r51-nes2-pal.nes` shows `Mapper support` `implemented` with 72/1/183 counts and the lookup answers #0 implemented, #247 documented fallback, #999 not supported with reason, #4096 invalid ID; no `⚠`, no horizontal overflow, all rows wrap inside the dock. Screenshots in `out/round45-*.png` (23 files).

### Round 46: GB rewind docs, GG stereo meters and the SMS FM switch

- **GB rewind documentation**: the GB core's rewind ring uses delta format v2 (`GameBoy::kRewindDeltaFormat = 2`) with LZ4-like block compression (keyframes plus compressed delta payloads) and is not part of the save state. Measured memory: 1800-frame ring with a full picture/palette change and audio on every frame **33.666.949 B** (1800 full copies would be 543.938.400 B); normal 1800-frame ring **1.700.607 B**. The embedded `GB27` save-state stays **v10 / 14.325 Byte** and loads old v1–v9 states. The same numbers are in `frontend/README.md` and the `frontend/src/gb-adapter.js` header; no old 549,6-MB values were present in `frontend/` or `debugger/`.
- **GG stereo snapshot fields**: `SmsAdapter.getDebugSnapshot()`/`getGraphicsSnapshot()` add `psg.channelStereoLevels[4]` and `psg.channelStereoGains[4]` (from the core's `channelStereoLevels(ch)`/`channelStereoGains(ch)`), alongside the existing `channelLevels`/`channelStereo`/`mix`. SMS carries identical left/right pairs (`stereo = 0xFF`); Game Gear routes each channel through port `$06`.
- **PSG stereo meters**: `debugger/src/sms-graphics.js` exports `SMS_PSG_STEREO_NOTE` and `smsPsgStereoMeters(gfx)` returning `{ model, stereo, channels, note }` with four channels `{ channel, label, left, right }`; each side has `route` (GG: bits 0–3 right / bits 4–7 left from `psg.stereo`, or `psg.channelStereo` when present; SMS: always on), signed `level`, `gain`, 0–100 % `percent`, `active` and `text` (`±0.00`). Explicit `channelStereoLevels`/`channelStereoGains` win; otherwise the attenuation table `ATTENUATION_TABLE`/`toneOutput`/`noiseOutput`/`channelLevels` provide the fallback. Missing fields stay `null` / `not available`. The PSG pane adds `[data-dbg-sms-stereo]` (one L/R bar pair per channel, `role="meter"` with `aria-valuenow`) and `[data-dbg-sms-stereo-note]` above the PSG rows; `smsPsgRows` Stereo row also names the PSG attenuation register and that `$06` only switches each side on/off. CSS classes `.dbg-sms-stereo*` are appended to `debugger/src/debugger.css` and fit the 389 px dock at 390×844.
- **Catalog**: `FRONTEND_ROM_CATALOG` now has 342 entries (116 NES, 83 GB, 31 SMS/GG, 112 PSX; 292 exact, 48 partial, 2 undetermined) after appending `SMS_ROUND52_CATALOG` from `systems/sms/tools/round52-catalog.js` (`polycore-r52-sms-fm.sms`, group `sms`, path `sms/polycore-r52-sms-fm.sms`, topic `audio`, labels `SMS · Runde 52 · YM2413-FM-Zusatzmodul` / `SMS · Round 52 · YM2413 FM add-on`, keywords `round 52` / `r52` / `ym2413` / `opll` / `fm` / `fmEnabled`). `ROM_CATALOG` stays at 315; `checkRomCatalog()` default 315/315, without R51 331/331, with R51 only 341/341, with `includeRound52: true` 342/342 (`npm run roms:check` → 342/342: 116 NES, 83 GB, 31 SMS/GG, 112 PSX); R50 switch off gives 339 entries (116 NES, 83 GB, 31 SMS/GG, 109 PSX, 289 exact); `index.html` fallback is `Alle 342 Testprogramme…`. Searches `r52`, `round 52`, `ym2413`, `opll`, `rhythm`, `fmEnabled` find the entry.
- **SMS FM setting and adapter**: `settings.smsFm` defaults to `false` (sanitized as boolean); `app.js` `_coreOptionsFor('sms')` sets `opts.fmEnabled = !!s.smsFm` (never for Game Gear), `_applyCoreOptionsLive` passes `fmEnabled` for SMS, and `_handleSmsFmToggle(on)` persists the setting via `_setSetting`, calls `core.setFmEnabled(on)`, toasts `smsFm.on`/`smsFm.off` and refreshes the debugger. `SmsAdapter` accepts `fmEnabled`/`fm`, applies it in `applyOptions`, exposes `setFmEnabled(on)`/`getFmEnabled()`; toggling resets the core so ROMs that only write FM registers at boot start with the new option. `fmEnabled` defaults to `false`, so existing ROM, audio and save-state numbers stay unchanged. Snapshots add `fm: { enabled, present, audioControl, fmOn, psgMuted, rhythmMode, channels, model }`; the model carries `kind`, `source`, `tStatesPerUpdate: 72`, `outputDivider: 72`, `channels: 9`, `rhythmVoices: 5`, `mixGain: 1.0`, `registerInterface`, `output`, `analogKind` and `analog` (no analog DAC, reconstruction filter or external FM/PSG mixer network). Save states include `core.fm` only while enabled; disabled or old states load as before. Game Gear ignores the switch (`setFmEnabled(true)` returns `false`, `fm` stays absent).
- **Debugger SMS FM UI**: `smsSystemRows` adds `FM (YM2413)` before `Model limits` (index 9; `Model limits` moves to index 10): off shows `off` with the default `fmEnabled=false` note and the 72-T-state/no-analog-network model note on request; on shows `on · FM on · rhythm mode · audio control $03` with 9 FM channels (18 operators), 5 rhythm voices (6 melodic in rhythm mode), one OPLL update per 72 CPU T-states, output sum / 8192 clamped to ±1, FM+PSG mix gain 1.0 and no analog network. The System pane adds the checkbox `[data-dbg-sms-fm-toggle]` (disabled and unchecked on Game Gear), `[data-dbg-sms-fm-state]` and `[data-dbg-sms-fm-hint]`, wired through `actions.onSmsFm` (only in `app.js`, core untouched); CSS classes `.dbg-sms-fm*` in `debugger.css`. DE/EN keys `smsFm.on`/`smsFm.off`; no warning glyph.
- **Numbers and layout**: frontend 377/377, debugger 94/94, root `npm test` 1661/1661 (271.24 s), `npm run roms:check` 342/342, default `node scripts/check-rom-catalog.mjs` 331/331, `npm run build` 587 files / 60610.4 KiB. Browser smoke (preview, DE/EN, 1280×800, 390×844, 844×390): picker shows 342 entries and search `r52` returns 1 of 342 (`SMS · Runde 52 · YM2413-FM-Zusatzmodul`); GG PSG tab shows per-channel L/R bars (CH1 L off/R +1.00 100 %, CH2 L −0.82 82 %/R off, CH3/4 off, Stereo row `$21 · CH1 R · CH2 L · CH3 off · CH4 off`); SMS PSG tab shows equal L/R pairs; R52 System tab starts `off · default (fmEnabled=false)`, switching on gives `on · FM on · rhythm mode · audio control $03` with 14 channel values and mixer peak 0.1426, the setting persists across a reload, switching off returns to default and persists off; GG shows the switch disabled with `not available on Game Gear · SMS add-on only`; no warning glyph, no horizontal overflow (page 1280/1280, 390/390, 844/844; dock 511/511, 389/389, 511/511; picker 760/760, 366/366, 720/720; FM block 469/355/469 px, stereo block 469/355/469 px). Screenshots `out/round46-{picker,psg-gg,psg-sms,sms-fm}-{de,en}-{1280x800,390x844,844x390}.png` (24 files).

### Round 47: NES APU/PPU fields, catalog topics and debugger persistence

- **NES APU snapshot and rows**: `frontend/src/nes-adapter.js` copies the Round 53 core values into `getDebugSnapshot()`/`getGraphicsSnapshot()` (`apuMixer`): `frameMode5`, `frameIrq`, `frameIrqInhibit`, `frameStep`; per pulse channel `pulse1`/`pulse2` `{ sweepTarget, muted, period }` from `sweepTarget()`/`muted`/`period`; `dmc` `{ length, sampleLength, address, sampleAddress, dmaActive, dmaHaltCyclesRunning, dmaPending, lastDmaCycles }` from the DMC channel (`dmaHaltCyclesRunning = dmaActive && dmaPending`). Missing channel objects are omitted, so the UI never invents values. `debugger/src/nes-graphics.js` `apuIrqRows()` adds `Frame counter mode` (`4-step`/`5-step`, note names `frameMode5` and `frameStep`), `Pulse 1 sweep` and `Pulse 2 sweep` (`target $XXX · muted` / `not muted`; partial objects show `target not available · mute not available`), and `DMC` (`length N B · address $XXXX · DMA halt cycles running/idle`, plus `DMA pending` when set; a DMC object without the needed numbers shows `not available`). All absent values read `not available`, never a made-up zero.
- **NES PPU snapshot and rows**: `nesPpuDebugFields(ppu)` adds `sprite0Hit` (`($2002 & 0x40) !== 0`), `sprite0HitLine`/`sprite0HitDot` only when the core exposes them (the current core does not, so both are `null` → `line not available · dot not available`), and `left8Background`/`left8Sprites` from PPUMASK bits 1 (`0x02`) and 2 (`0x04`). The fields exist in debug and graphics snapshots. `nesSystemRows()` adds `Sprite 0 hit` (`set`/`not set`, hit line/dot when available, description cites `$2002 bit 6`) and `Left 8 pixels` (`BG shown/hidden · sprites shown/hidden`, description cites PPUMASK bits 1 and 2 and shows the mask byte; a missing boolean falls back to the mask bits, and no mask/data shows `not available`). The SMS/GG tab is unchanged from Round 46.
- **Catalog search and topic chips**: `frontend/src/rom-picker.js` extends `ROM_TOPICS` to 17 (`savestate, audio, spu, gte, 3d, debug, tlb, cache, mapper, mmc3, timing, mmc5, dma, cd, video, io, accuracy`), adds DE/EN label keys for the five new topics (`romPicker.topicDma/Cd/Video/Io/Accuracy`) and puts topic IDs and labels into the search haystack (`romHaystack(entry, lang)`). `filterRomCatalog()`/`filterCdImages()` accept `topic`, return `topic` (`all` on unknown), `topics` (17) and `topicCounts` (all counts 342; mmc5 11, gte 26, audio 4, dma 3, cd 4, video 8, io 1, accuracy 3); CD images are hidden by a non-`all` topic. `frontend/src/settings.js` persists `pickerFilter`, `pickerAccuracy`, `pickerTopic`, `pickerIncludeRound50` (defaults `all, all, all, true`; validated against `ROM_FILTERS`/`ROM_ACCURACY`/`ROM_TOPICS`). `index.html` adds `#rom-picker-topic-bar` with toggle `#rom-picker-topic-toggle` and panel `#rom-picker-topics`; `app.js` renders 18 chips (`All` + 17 topics) with counts and `aria-pressed`, switches the status counter to `{matches} von/ of {total}` (`0 von/of 342 · keine Treffer/no matches für/for`), closes the panel on outside click/Escape/selection, and resets query/filter/accuracy/topic/R50 through the existing reset button. CSS keeps `.rom-picker-chip` at `min-height: 44px`, lets the topic panel wrap and scroll vertically only (`overflow-y: auto`), and fits 390×844 without horizontal scrolling (panel 340 px wide, dialog 366/366, page 390/390).
- **Debugger tab persistence and reset**: new `debugger/src/debugger-state.js` (`DEBUGGER_STATE_KEY = 'polycore.v1.debugger'`, `DEBUGGER_TAB_OPTIONS`, `DEBUGGER_TAB_DEFAULTS`, `defaultDebuggerState`, `sanitizeDebuggerState`, `loadDebuggerState`, `saveDebuggerState`, `resetDebuggerState`) stores `{ version: 1, tabs: { nes, gb, sms, psx } }`; defaults are `nametable, tilemap, vram, state`; only tab IDs in the per-system option lists survive sanitize; corrupt JSON, missing or throwing storage falls back safely. `debugger-panel.js` loads the stored tabs on construction, saves on each tab click, updates the header reset button's DE/EN label via `_syncSettingsButton()`, and `resetSettings()` resets tabs, removes the storage key, calls `actions.onResetSettings()` and refreshes. `app.js` handles `onResetSettings` in `_handleDebuggerSettingsReset()`: resets picker filter/accuracy/topic/R50 to defaults, sets `smsFm: false` (and `core.setFmEnabled(false)` on the SMS core), refreshes an open picker, toasts `debugger.resetToast` and refreshes the debugger. The button `[data-dbg-reset-settings]` is 44×44 px in `debugger.css`.
- **Tests and numbers**: frontend 379/379 (new R47 tests: picker search/topic/count/wiring in `rom-catalog.test.mjs`, picker settings sanitize in `helpers.test.mjs`, PPU/APU adapter fields in `nes-adapter.test.mjs`, updated R50 switch expectation in `psx-catalog.test.mjs`), debugger 100/100 (new: `apuIrqRows`/`nesSystemRows` R47 cases in `nes-graphics.test.mjs`, 4 tests in `debugger-state.test.mjs`), root `npm test` 1677/1677 (292.95 s), `npm run roms:check` 342/342 (116 NES, 83 GB, 31 SMS/GG, 112 PSX), default `node scripts/check-rom-catalog.mjs` 331/331, `npm run build` 589 files / 60663.6 KiB. Browser smoke DE/EN at 1280×800, 390×844 and 844×390: picker counts/topics/chips 44 px no horizontal overflow, NES APU rows live, NES System `Sprite 0 hit` + `Left 8 pixels`, SMS FM on persisted across reload and reset, tabs/picker filters persisted across reload and cleared by reset, no `⚠`. Screenshots in `out/round47-{picker,nes-apu,nes-system,sms-fm}-{de,en}-{1280x800,390x844,844x390}.png` (24 files).

### Round 48: R53–R55 test ROMs in the picker, SMS VDP register names, NES timing and sprite-0 history

- **Picker catalog**: new `frontend/src/round48-catalog.js` defines `ROUND48_ROM_CATALOG` with 79 generated entries (2 R53 NES ROMs, 3 R54 SMS + 1 GG ROM, 72 R54 mapper stubs with `mapper`, 1 R55 SMS ROM; DE/EN names, summaries, keywords, `generated: true`, `path: 'build/roms/<file>'`). `frontend/src/rom-catalog.js` exports `PICKER_ROM_CATALOG` = `FRONTEND_ROM_CATALOG` (342) + 79 = 421 entries (190 NES, 83 GB, 36 SMS/GG, 112 PSX; 341 exact, 78 partial, 2 undetermined); `catalogEntry` and `app.js` use it, `FRONTEND_ROM_CATALOG` stays 342. `scripts/build.js` calls `writeRound53Roms`/`writeRound54Roms`/`writeRound54MapperRoms`/`writeRound55Roms` and copies `build/roms/` to `dist/build/roms/`; `_startTestRom` loads generated files through `../build/roms/<file>`. Picker options show `.rom-option-badge` (labels from `ROM_GROUP_BADGES` in `rom-picker.js`: `NES`, `GB/GBC`, `SMS/GG`, `PSX`) and `.rom-option-desc`; groups stay NES, GB/GBC, SMS/GG, PSX; search covers name, summary, keywords and mapper names; fallback text in `index.html`/i18n is `Alle 421 Testprogramme` / `All 421 test programs`.
- **SMS/GG VDP tab**: the SMS tab label is `VDP` (key `registers` unchanged). `smsVdpNamedRows(gfx)` in `debugger/src/sms-graphics.js` returns 13 named rows rendered before the raw rows: Video mode (M4/M3/M2/M1 with TMS9918 mode name), Display (R1.6), Name table base (R2), Color table base (R3), Pattern generator base (R4), Sprite attribute base (R5), Sprite pattern base (R6), Backdrop color (R7 with live CRAM RGB), Sprite size (R1.1), Sprite zoom (R1.0), VBlank interrupt (R1.5, frame pending), Line interrupt (R0.4, live line pending and reload) and Unused bits (set unknown/unused bits per register from `SMS_UNUSED_MASKS_MODE4`/`SMS_UNUSED_MASKS_TMS`, e.g. `R2 $FF (bit 0, bit 4, bit 5, bit 6, bit 7)`); all values come from the core snapshot, nothing is estimated. The raw R0–R10 rows (`smsRegisterRows`) stay below in `[data-dbg-sms-registers]`.
- **NES timing and sprite-0 history**: `frontend/src/nes-adapter.js` keeps `sprite0History` (last 8 hits, reset on load/reset/rewind/loadState), samples `_recordSprite0Hit()` every 8 instructions in `runFrame`/`stepInstruction`, and adds `getGraphicsSnapshot().timing` (`_nesTimingSnapshot()`: region, frame, scanline, dot, status, vblank, sprite0 with hit/flag/frame/line/dot/history, overflow, dmc loop/IRQ/sample addresses/length/rate/DMA, mmc3). The new NES debugger tab `Timing` (`data-dbg-gfx-pane="timing"`, options in `debugger-state.js`) renders `nesTimingRows()` (PPU position, VBlank start, sprite overflow, sprite-0 timing, DMC loops) and `nesSprite0Rows()` (last 8 hits as `frame N · scanline L · dot D`); `nesSystemRows()` shows the sprite-0 hit frame. VBlank is shown as scanline 241 dot 1 (NTSC; PAL/Dendy 291); the row states that dot 316 is not an NES VBlank point but the SMS/GG line-IRQ delay model (`LINE_IRQ_DELAY_DOTS = 316`), which is shown in the SMS VDP and Line IRQ tabs. SMS line-IRQ pending is visible live in the `Line interrupt (R0.4)` row and the Line IRQ tab.
- **Layout and input**: `debugger/src/debugger.css` raises tab, button, icon and toggle targets to at least 32 px (`.dbg-btn` min-width/height 32 px, `.dbg-input-wrap` min-height 32 px), keeps a visible `:focus-visible` ring, adds `prefers-reduced-motion` coverage and lets `.dbg-body` scroll inside the dock while the stage keeps its position. `frontend/src/styles.css` adds the badge/summary styles and a 44×44 px `#rom-picker-clear` button. Browser check at 1280×720, 1440×900 and 1920×1080: page overflow 0, dock 512 px wide (x = 768/928/1408), stage 768×517 / 928×699 / 1408×893, `.dbg-body` scrolls (2302 px NES, 2765 px SMS), no interactive target under 32 px (37 visible in the debugger, picker 0), Tab focus shows `outline: solid 2px`, reduced motion gives 1e-06 s transition, no console errors.
- **Tests and numbers**: frontend + debugger `node --test frontend/tests/*.test.mjs debugger/tests/*.test.mjs` 484/484 (20.9 s); new tests: `rom-catalog.test.mjs` (PICKER_ROM_CATALOG 421, R54 search, mapper names), `sms-graphics.test.mjs` (`smsVdpNamedRows` 13 rows, unused masks, line-IRQ pending), `nes-graphics.test.mjs` (`nesTimingRows`, `nesSprite0Rows`, sprite-0 frame), `nes-adapter.test.mjs` (history, timing snapshot), `debugger-state.test.mjs` (`timing` option), updated `i18n.test.mjs`/`psx-catalog.test.mjs` (421 fallback). Root `npm test` 1707/1707 (259.8 s), `npm run roms:check` 342/342 (116 NES, 83 GB, 31 SMS/GG, 112 PSX), `npm run build` 669 files / 63854.2 KiB. There is no typecheck script or `tsconfig.json` in the repository; `node --check` was used on changed JS files. Screenshots: `out/round48-{picker,nes-timing,sms-vdp}-{1280x720,1440x900,1920x1080}.png`, `out/round48-nes-sprite0-1280x720.png`, `out/round48-sms-lineirq-1280x720.png`.

### Round 49: Typecheck, Save-State-Dateien, R56-Livewerte, Kern-Timing

- **Typecheck**: `tsconfig.json` (TypeScript 5.9.3, `npm run typecheck` = `tsc -p tsconfig.json`) prüft `frontend/src/**/*.js` und `debugger/src/**/*.js`. `checkJs` ist global aus, jede dieser 43 Dateien trägt `// @ts-check`; global `checkJs: true` hätte 499 Fehler inklusive `core/*` und `systems/*` gemeldet, im Datei-Scope waren es 331, nach JSDoc-, `null`- und Property-Fixes 0. Scope, gelockerte `any`-Grenzen und offene Punkte stehen in `frontend/TYPECHECK-TODO.md`; `systems/*` und `core/*` bleiben ungeprüft.
- **Save-State-Dateien**: `frontend/src/state-file.js` definiert das Envelope-Format `polycore-save-state-file` v1 mit `core` (`nes|sms|gb|ps1|mock`), `coreName`, `system`, `coreVersion`, `romName`, `romHash`, `createdAt` und `state`. Das Spielstände-Popover enthält „Als Datei speichern“ (`#state-export-btn`) und „Aus Datei laden“ (`#state-import-btn`, verstecktes `#state-file-input`), beide 44 px hoch, dazu `#state-file-hint` und die Fehlerbox `#state-file-alert`. `Shift+F5` exportiert, `Shift+F8` öffnet die Dateiauswahl; `F5`/`F8` bleiben Slot-Speichern/-Laden. Der Export lädt `polycore-state-<core>-<rom>-<datum>.json` herunter, der Import prüft Format, Version, Kern, System/Modell und State und zeigt bei fremden oder beschädigten Dateien Dateiname, Grund und Kernmeldung. NES und SMS/GG sind über die echten Adapter getestet, inklusive identischer Folge-Frames nach dem Laden.
- **R56-Livewerte**: `NesAdapter` zählt DMC-IRQ-Flanken (`apu.dmc.irqFlag`) nach jedem `step()` als `timing.dmcEdges` (`rises`, `falls`, letzte Kante) und der Debugger-Timing-Tab hängt `R56 IRQ edges` an die DMC-Beschreibung. `frontend/src/live-status.js` (`liveStatusFor`) liefert die kompakte Statuszeile `#status-live` (alle 250 ms und bei Status-Updates): NES `Sprite-Eval n/8 · Byte n/4 · Overflow … · DMC-IRQ … (n↑/m↓)`, SMS/GG `Kollision SAT a→b Zeile l Dot d · Overflow …` und bei GG `Stereo $xx (CH1 R · CH2 L · CH3 … · CH4 …)`, jeweils mit vollständigem Titel. Die Statuszeile blendet bei vorhandenen Livewerten System-/Skalierungs-/Mapper-/Kern-Zusammenfassung aus; unter 640 px entfallen zusätzlich Skalierung, Rewind-Text und Mapper-Info, damit die Livewerte sichtbar bleiben.
- **Kern-Timing**: Das Leistungs-Overlay hat zwei neue Zeilen `Kern-FPS` (`#perf-core-fps`, aus dem `frames`-Delta des Kerns pro 0,5 s) und `Letzter Frame` (`#perf-last-frame`, letzte `runFrame`-Dauer); `perfSummary` markiert unter 90 % des Ziel-FPS als langsam. Die Anzeige bleibt über den Leistungsknopf und die Option `perfOverlay` abschaltbar.
- **Tests und Layout**: Frontend und Debugger `node --test frontend/tests/*.test.mjs debugger/tests/*.test.mjs` 494/494, Root `npm test` 1733/1733, `npm run typecheck` 0 Fehler, `npm run build` 677 Dateien / 64061,3 KiB. Neue Tests: `frontend/tests/state-file.test.mjs` und `frontend/tests/live-status.test.mjs`; erweitert: `i18n.test.mjs`, `perf.test.mjs`, `nes-adapter.test.mjs`, `debugger/tests/nes-graphics.test.mjs`. Browserprüfung bei 1280×800 und 390×844: kein horizontaler Überlauf, Export/Import-Buttons 171×44 px (390) bzw. 264×44 px (1280), Popover 374 px breit bei 390, NES-/SMS-/GG-Livezeile sichtbar (NES und SMS mit offenem Debugger vollständig, GG 453 px), Export-Download, fremde GB-Datei, kaputte JSON-Datei und gültiger Import geprüft, Konsole ohne Fehler. Screenshots: `out/round49-{desktop,shelf-desktop,perf-desktop,390,shelf-390,perf-390,sms-desktop,gg-desktop,import-foreign-390}.png`.

## 11. Adding a real core (checklist)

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
