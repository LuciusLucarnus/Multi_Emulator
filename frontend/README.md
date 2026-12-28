# PolyCore frontend + debugger

Static web frontend and debugger for PolyCore. It runs in any modern browser
with no build step and no npm dependencies. The NES runs on the real core in
`core/` + `systems/nes/` through `src/nes-adapter.js`; Game Boy (DMG) and
Game Boy Color (CGB) run on the real WebAssembly core in `systems/gb/` through
`src/gb-adapter.js`; Sega Master System (SMS) and Game Gear (GG) run on the
pure-JS core in `systems/sms/` through `src/sms-adapter.js`; PlayStation (PS1)
uses the pure-JS R3000A foundation in `systems/psx/` through
`src/psx-adapter.js` (no WASM build exists; plain-text test programs and raw 2352-byte CD test images from `tests/psx/images/`);
every other system in the selector uses the **Mock-8 demo core**. See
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
real cores from `/core/` and `/systems/`, and fetches the demo ROMs from
`/tests/roms/` (`polycore-demo.nes`, `gb/dmg_basic.gb`, `gb/cgb_basic.gb`,
`sms/polycore-sms-demo.sms`, `sms/polycore-gg-demo.gg`, and the PSX test
programs from `/tests/psx/bins/*.hex` (`psx/alu.hex`, `branches.hex`,
`loaddelay.hex`, `muldiv.hex`, `exceptions.hex`) and
`/tests/psx/programs/*.hex` (the nine round-39 GPU/DMA programs `gpu-fill`,
`gpu-line`, `gpu-rect`, `gpu-tri-flat`, `gpu-tri-gouraud`,
`gpu-sprite-textured`, `gpu-mask`, `dma-block`, `dma-linked-list`; `serve.mjs`
also allows `/tests/psx/` and serves `.hex` as `text/plain`). It serves
`.wasm` as `application/wasm`. Opening
`index.html` directly via `file://` does not work (ES modules).

## Tests

```bash
npm test --prefix frontend
# or: node --test frontend/tests/*.test.mjs debugger/tests/*.test.mjs
```

Logic tests use Node's built-in test runner (`node:test`), no packages needed.
They cover the real NES adapter (ROM loading via `core/Cartridge.js`, frame
budget, input mapping, framebuffer, 6502 debugger snapshot/disassembler,
side-effect-free `readMemory` for `$2000-$401F`, breakpoints, BRK/JAM halt
handling, graphics snapshot including the four-screen nametable bank, the MMC5
block (ExRAM, PRG/CHR registers, split, IRQ, PCM, live MMC5A pins/strobes/
16-bit timer) and the 60-frame APU mixer history plus `frameStatusReads`,
`irqPollDelayed` and frame-IRQ state (reset/loadState behaviour), compact
save states with palette-index RLE plus legacy base64 states, reset/loadROM,
Mock-8 fallback for systems without a real core), the real GB/GBC adapter
(WASM core, DMG/CGB detection, MBC1/MBC2/MBC3 (+RTC)/MBC5 incl. 9-bit MBC5
ROM banks and 128 KiB save RAM, MBC1M, HuC1, HuC3, MMM01, TAMA5, MBC7, Game
Boy Camera and MBC6 mapper names, double speed, audio, PGB5
graphics/audio/serial snapshots (incl. the MBC6 flash tail), SGB option and
PAL/attribute/MASK_EN debug fields, MBC5/MBC7 rumble output, GBC IR port FF56,
MBC7 sensor/EEPROM and Camera capture/registers/mock image, KEY1, PPU
FIFO/fetcher/timing, DMA/HDMA, boot ROM/FF50 and ROM-info snapshots,
version-5 save states incl. v5 round-trips for MBC7/MBC6, legacy v1–v4
conversion (real v1 and v3 blobs load through the core converter) and round-12
v5 blob migration (DMG + MBC6, checksum refresh, corrupt blobs still rejected),
CGB PCM12/PCM34 taps and `gb_pcm` WASM export, audible output peak
(apu_amp_lfsr_test.gb), serial host `sendByte`/`onSerialByte`, two coupled
adapters, 3- and 4-core link rings with per-pair statistics, native WASM
`gb_serial_connect_ring`/`gb_set_serial_cable_delay` cable-delay ring and CGB
double-speed/DMG hint helper,
SM83 registers and
disassembler, registry entries), the
SMS/GG adapter (model selection `sms`/`gg`, demo ROMs, rejection of foreign
formats, frame timing and cycles, SMS mono and separated GG left/right audio
with interleaved `drainAudio()` parity, round-4/5 options and APIs such as
PAL, `sms1Quirks`, 224/240-line modes with dynamic framebuffer resizing,
`lcdGhosting`/`ghostStrength`, lightgun coordinates, 3D glasses, `dacCurve`
and `psgNonlinearDac`, GG serial and link state, input including SMS Pause and
GG Start NMI edges, save-state envelope v1 with model/length validation,
side-effect-free graphics/debug snapshots including link/lightgun/3D and
per-channel PSG levels, round-12 live options (`setRegion`/`setPal`,
`setSms1Quirks`, `setLcdGhosting`, `applyOptions`) without ROM reload and
lightgun restore after reset, breakpoints/stepping, Z80 disassembler,
registry entries), GB GBC colour correction (default off, live toggle,
CGB-only pixel differences, DMG unaffected, kept across reset/loadROM, not
in save states, legacy v1–v4 blob converter), the
link cable (`LinkCable`: coupling, lockstep frames, partner input mask,
transfer stats, 2–4 core ring selection/slots, pair/member statistics, native
WASM cable-delay ring (no JS byte bridge), two coupled SMS/GG adapters with
serial send/receive
counters, `resetStats()` with absolute-counter baseline), the Mock-8
CPU/audio/renderer/save
states/disassembler, the demo ROM assembler and program, display sizing, input
mapping, save-state storage, save-state version labels (GB v5 / SMS/GG v3), settings
(incl. console option defaults, clamps and invalid-value fallbacks),
`resolveRomSystem` (CGB-flagged `.gb` -> GBC), the audio engine wrapper and
the debugger format, NES graphics helpers (including tilemap rendering),
GB/GBC helpers (tilemap, patterns, OAM, palettes, LCD incl. PPU pipeline, serial,
audio incl. PCM12/PCM34 and Audio output rows, system/ROM-info plus save-state
version, SGB, IR, MBC6, MBC7 and Camera rows, and camera pixel conversion),
NES MMC5/APU-mixer/system-tab formatting helpers and SMS/GG helpers (SMS/GG CRAM colours,
VDP mode, Mode-4/TMS sprite decode, register/Line-IRQ/Scroll/PSG/Z80 rows;
round 22 adds Mode 4 pattern rendering and grouped BG/sprite palettes).
Round 16 adds rewind helpers (available seconds from `getRewindInfo()`, fixed frame counts, display text), adapter rewind capture/rewind/live reconfiguration plus live PPUMASK writes, and debugger grayscale/emphasis controls whose output colours match the real PPU on NTSC and PAL. Round 17 adds the NES input recording/replay helpers (`recordingSummary`, `replaySummary`, `describeSaveStateError`, `formatDeNumber`, `shortChecksum`), adapter recording/replay with per-frame state checksums and `resetCold()`, and the `rewindReplay` setting. Round 18 adds the gamepad UI helpers (`gamepad.js`: per-system NES/Game Boy maps, German status/list/monitor texts, `padMaps`/`padDeadzone` settings), the performance helpers (`perf.js`: cached, budgeted rewind memory estimate and German FPS/frame-time/rewind summary) with `NesAdapter.getRewindMemoryBytes()`, `perfOverlay`, and GB save-state rejection wording plus `describeSaveStateError()` coverage. Round 19 adds the rumble helpers (`haptics.js`: `RumbleController`, `supportsGamepadRumble`, `isMobileVibrator`, `RUMBLE_TIMING`) wired to the GB core's `_gb_rumble_events`/`_gb_rumble_active` via `GbAdapter.getRumbleInfo()`, the language catalogue (`i18n.js`: `t`, `formatSlotDate`, `shortcutHelpRows`, `normalizeLanguage`), the bench-style `percentile()`/P95 frame time and over-budget hint in `perf.js`, `InputManager.rawGamepads()`, and the `language`/`rumbleEnabled` settings. Round 20 moves the remaining UI onto the DE/EN switch (`i18n.js` catalogue with `formatNumber`, `lang` parameters on `recording.js`/`gamepad.js`/`rom-info.js`/`rewind.js`, `data-i18n*` attributes in `index.html`), parks the compact HUD on short landscape screens in the free strip right of the canvas and above A/B, and makes the GB adapter test's `state blob untouched` check deterministic by freezing `Date.now` (the GB core's RTC serializes the host clock into the save-state blob). Round 21 moves the seven self-made SMS/GG test ROMs (`polycore-sms-demo.sms`, `polycore-sms-vdp.sms`, `polycore-sms-sound.sms`, `polycore-sms-psg-ramp.sms`, `polycore-mapper-test.sms`, `polycore-gg-demo.gg`, `polycore-gg-sound.gg`) into `tests/roms/sms/` and updates the generator, demo loader, quick test loader, link panel and `gg-test.html`; it adds a separate SMS/GG gamepad map (`padMaps.sms`), fills the DE/EN texts that still named only NES/GB/GBC as real cores, and adds the round-27 NES ROMs plus the two missing SMS/GG ROMs to the Test ROM select. Round 22 replaces that select with a searchable quick picker: the static catalog in `rom-catalog.js` listed the 163 ROMs of that round   (now 219: 113 NES, 83 GB, 23 SMS/GG including the 16 round-35 SMS/GG ROMs and the 3 round-36 NES ROMs), `rom-picker.js` holds the DOM-free search/filter logic, and `scripts/check-rom-catalog.mjs` (`npm run roms:check`) fails on missing, extra or duplicate entries. It added the central mapper table (now 73 rows) (`nes-mappers.js`, searchable `#mapper-dialog` with an approximate-only chip and a legend), mirroring plus approximate warnings in `rom-info.js`, and extends the SMS/GG debugger with Mode 4 pattern tiles (512 tiles, 32×16 grid, BG/sprite palette toggle; TMS reported as not drawn) and a grouped BG/sprite palette view with RGB hex values. Browser behaviour (canvas, input, debugger, system switching) is checked with a
headless browser; see "Verified" below. Round 37 wires the Round 43 GTE into the frontend: `psx-adapter.js` keeps `this.gte = machine.gte`, adds `program.usesGte`/`parsePsxTestProgram().usesGte` (COP2/LWC2/SWC2 opcodes 0x12/0x32/0x3A) and exposes a live `gte` snapshot in `getDebugSnapshot()`/`getGraphicsSnapshot()` with all 32 data registers (`readDataRegister`), all 32 control registers (`readControlRegister`, `[31]` = FLAG), `flag`, `lzcr` (`readLzcr()`), last command word/opcode/cycles, command and unknown-command counts and `programUsesGte`; `modelLimits` is now `MMU/TLB, cache, BIOS/HLE`. All 26 `gte-*.hex` programs run without a CD image or BIOS. The debugger gains a 14th PSX tab `GTE` appended last: last GTE command with name and cycle count (22 official opcodes, unknown opcodes named as 1-cycle no-op), FLAG `0x…` with bit 31 Error, bit 30 MAC1 positive overflow, MAC overflow bits 25–30, error bits 23–30 and lower bits 12–22 each named set/clear, overflow and saturation summaries, LZCR from `readLzcr()`, command counters, an info-only model note and an `Unavailable` row; two horizontally scrollable tables list all 32 data and 32 control registers with name, width, access (read/write, read-only, reads-0/write notes, FLAG mask) and live value. Without a GTE program the registers read 0 (LZCR 32 for LZCS=0) and a hint says a `gte-*.hex` program must be loaded; with `gte-flags.hex` the tab updates live (NCLIP, 8 cycles, FLAG 0x80008000, MAC0 negative overflow) and data register 31 reads the last command cycles. Missing values read `nicht verfügbar`/`not available`; the tab strip is 14 tabs in a 7+7 grid (5+5+4 below 420 px) with no clipped labels and no horizontal overflow (the longer PSX meta line wraps in the header; GTE tables scroll inside `.dbg-psx-gte-wrap`). The catalog imports the 26 core GTE entries from `systems/psx/tools/gte-catalog.js` into `ROM_CATALOG` with topic `gte` (`Grafik/Vektorrechnung` / `Graphics/Vector math`), DE/EN labels `PSX · Grafik/Vektorrechnung · …`/`PSX · Graphics/Vector math · …`, summaries and keywords; `check-rom-catalog.mjs` drops its GTE filter/supplement and checks 274 = 274 (113 NES, 83 GB, 23 SMS/GG, 55 PSX). The info note is honest: the GTE computes, but GTE results do not yet flow into the GPU display (no drawn polygons; the test programs log to RAM only and there is no GTE→GPU draw-command link; the GPU can rasterise triangles since round 39) — a clear `ℹ` note (`psx.notice`, `romInfo.psxGteNote`, System/GTE tab), not an error. Round 36 wires the Round 42 SPU into the frontend: `psx-adapter.js` keeps `this.spu = machine.spu`, sets `capabilities.audio = true` and registers a stereo sample callback (`spu.setSamplesCallback`) that collects the core's 44.1 kHz interleaved L/R samples (768 CPU cycles per sample) into chunks with Peak/RMS; `drainAudioStereo()` returns `{ left, right, mono: false }` Float32Arrays in −1..1 for the app mixer (`_pumpAudio` → `audio.pushStereo` with the existing volume slider and mute button), and `drainAudio()` returns interleaved L/R floats. Silent output (Peak 0/RMS 0) is named as silent and a core without frames as `no samples yet`, never as audible output. The debugger gains two PSX tabs: SPU (Control, Status, Transfer address and FIFO, Main volume L/R, Reverb preset plus all 32 reverb registers, IRQ address and IRQ9 flags, KON/KOFF, PMON/NON/EON, ENDX, Noise LFSR, voice count, Audio output with frames/Peak/RMS, an info-only model note and an `Unavailable` row) and Stimmen (a horizontally scrollable table of all 24 voices with Key on/release/off, ADSR phase and level, Vol L/R, Pitch, Start, Repeat, Loop flags, ENDX and Active); the tab strip has 13 tabs in a seven-column grid (five columns below 420 px) and missing core values read `nicht verfügbar`/`not available`. Model limits are now `GTE, MMU/TLB, cache, BIOS/HLE` (SPU is present); the SPU model values (768 CPU cycles per sample, Gaussian interpolation with the exact 512-entry table, 39-tap FIR/20-tap upsampler reverb coefficients with 10 PSX-SPX presets, transfer FIFO at 32 CPU cycles per halfword, DMA4/reverb IRQs/CD audio not modelled) are the DE/EN info note `romInfo.psxSpuNote`, not an error. The catalog adds the seven round-42 programs `spu-adsr`, `spu-loop`, `spu-noise`, `spu-pitch`, `spu-reverb`, `spu-transfer` and `spu-irq` as `psx/programs/<name>.hex` with topic `spu` (`Audio/SPU`), DE/EN labels, summaries and keywords (`round 42`, `r42`), the `SPU_ONLY_TEST_PROGRAMS` exception in `scripts/check-rom-catalog.mjs` is removed and the check is 248 = 248 (113 NES, 83 GB, 23 SMS/GG, 29 PSX). Round 35 wires the Round 41 CD-ROM controller into the frontend: `psx-adapter.js` keeps `this.cdrom = machine.cdrom` (no image loaded, no BIOS data) and exposes a live `cdrom` snapshot (index/HSTS, HINTSTS/HINTMSK plus IRQ line, pending/last responses, parameter/result/data FIFOs with bytes and the last 10 accepted commands with names, decoded sector header/subheader/sector, position and counters). The frontend loads no CD images and runs only plain-text test programs that work without one: programs that build the CD-ROM register window are rejected with a clear error and `inspectPsxRom` reports `cd-image-needed`; the four round-41 programs `cdrom-commands`, `cdrom-read-mode1`, `cdrom-read-form2-whole` and `cdrom-error-paths` stay in the picker with DE/EN labels, summaries and keywords and an honest note that they need the core-owned R41 test image (`tests/psx/images/polycore-r41-cd.img`), which the frontend does not load. The debugger gains a CD-ROM tab (11 PSX tabs in a six-column grid; unavailable fields read `nicht verfügbar`/`not available`). Model limits are now `SPU, GTE, MMU/TLB, cache, BIOS/HLE`; the CD-ROM model values (timings, Test 20h response, XA/CDDA as silent stubs, no DMA3/EDC/ECC/subchannel) are an info note (`romInfo.psxCdromNote`), not an error, and the timer note's dot clock is corrected to the video clock divided by N (10/8/7/5/4 for 256/320/368/512/640 px). The catalog adds the four round-41 programs and `scripts/check-rom-catalog.mjs` checks without exception: 241 = 241 (113 NES, 83 GB, 23 SMS/GG, 22 PSX). Round 34 wires the PSX timer, INTC and controller cores into the frontend: `psx-adapter.js` builds the core as `PsxSystem({ bus, gpu, dma })` and drives it with `system.step()`, so the three root counters/timers, I_STAT/I_MASK with the IRQ line to the CPU and the SIO0 controller port with the DigitalPad (ID 5A41) run live. `psx-input.js` defines the fixed PSX keyboard and Gamepad API plan (arrows/WASD D-pad, Enter/Start, Space/Select, X/O/V/T face buttons; standard Gamepad 0–3, 8, 9, 12–15 and left stick), and the core exchanges bytes only while Select and TXEN are active and ignores DR writes without Select. The debugger gains three PSX tabs: Timer (all three timers with counter, target, MODE sync/reset/compare/overflow/repeat/toggle bits, clock source, INTF/EQUF/OVFF and IRQ active), Interrupts (I_STAT and I_MASK as an 11-bit list with names, the IRQ line to the CPU and the last accepted exception) and Controller (JOY_MODE, BAUD, CTRL, STAT, RX FIFO, Select, pressed buttons, SIO counters plus the DE/EN binding plan; unavailable core fields read `nicht verfügbar`/`not available`). Model limits are now `CD-ROM, SPU, GTE, MMU/TLB, cache, BIOS`; the ROM info adds one DE/EN timer-assumption sentence (`romInfo.psxTimerNote`: dot clock 11/7, HBlank 2154 CPU cycles, pulse width 2 timer ticks, ACK delay and /ACK pulse 100 CPU cycles each). The catalog adds the four round-40 programs `timer-compare-irq`, `timer-repeat-off`, `intc-ack` and `pad-query` as `psx/programs/<name>.hex` (group `PSX`, DE/EN labels, summaries, search keywords), the round-40 exception in `scripts/check-rom-catalog.mjs` is removed and the check is 237 = 237 (113 NES, 83 GB, 23 SMS/GG, 18 PSX). Round 33 wires the PSX GPU and DMA cores into the frontend: `psx-adapter.js` imports `Gpu.js` and `Dma.js` directly, maps GP0/GP1 (`0x1F801810/0x1F801814`) and DMA (`0x1F801080–0x1F8010FF`) on the bus and returns the real 320×240 RGB888 GPU frame each frame (black while display is off; no placeholder). A small `psx-gpu-log.js` decodes the last GP0/GP1 command starts (address, name, raw word; parameters and upload data skipped) into a 10-entry ring buffer, and the adapter snapshot gains `gpu` (GPUSTAT, display/draw registers, live 1024×512 halfword VRAM, command log) and `dma` (DPCR, DICR, IRQ line, seven channels with direction, sync mode, remaining words from BCR and DICR mask/flag; linked lists report no word count). Model limits are now `CD-ROM, SPU, timer, INTC, controller, BIOS`. The debugger gets three new PSX tabs (the System tab is reworked): GPU (GPUSTAT bits Ready/IDLE/WFEP/RFFL, DMA request, field, interlace, DMA direction, display area plus last GP0/GP1 commands), VRAM (1024×512 canvas, colour RGB555 or mask-bit-15 view, zoom 1×/2×, hover readout with halfword address, raw halfword, RGB555 value and mask bit) and DMA (DPCR, DICR flags/masks, IRQ line and seven channel rows); the tab strip wraps on narrow screens and the VRAM picture scrolls inside its own box so the toolbar never overflows. The PSX notice now lists GPU/DMA as present and only CD, SPU, Timer, INTC, Controller and BIOS as missing, gains a shared FPS hint when the running core measures below 60 fps (threshold 57 fps for 59.94 Hz jitter) and the ROM info adds one DE/EN GPU note sentence (`romInfo.psxGpuNote`). The catalog includes the nine `tests/psx/programs/*.hex` programs as `psx/programs/<name>.hex` (group `PSX`, DE/EN labels, summaries, search keywords), the picker routes them to `../tests/psx/programs/`, the build copies that folder and `scripts/check-rom-catalog.mjs` checks bins plus programs (233 = 233: 113 NES, 83 GB, 23 SMS/GG, 14 PSX). Round 23 adds the resume hint (`settings.lastRom`, `sanitizeLastRom`, `#resume-hint` above the stage, DE/EN `resume.*` keys, no auto-start), wraps the transport on narrow widths and updates the mapper status/limit flags for 4, 6, 9, 11, 15 and 215 to the core/README state (73 mapper IDs, 5 approximate). Round 24 brings the catalog to 177 ROMs (89 NES, 81 GB, 7 SMS/GG), adds accuracy chips (All/Exact/Partial/Approximate with counts) and per-ROM favourites (localStorage, Favourites chip) to the quick picker, and puts the accuracy chips beside the search on short landscape screens. Round 25 brings the catalog and mapper table to the NES round 31 state: 184 ROMs (94 NES, 83 GB, 7 SMS/GG), mapper 85 `partial` (only 247 approximate), topic groups plus short summaries for the five round-31 ROMs, per-slot state versions, the v1→v2 NES save-state hint/rewrite and core error messages for rejected NES states; at ≤640 px the save-state shelf is pinned above the scrollable transport row. Round 26 brings the catalog and mapper table to the NES round 32 state: 191 ROMs (101 NES, 83 GB, 7 SMS/GG), seven new ROMs grouped under MMC3-IRQ and Timing, mapper 247 reclassified from `approximate` to `undetermined` (not determinable/fallback, so 0 approximate and 1 undetermined mapper like the core), an extra `Nicht bestimmbar` accuracy/filter chip, NES 2.0 byte-12 timing (NTSC/PAL/Dendy) and the MMC3 IRQ revision from submapper 0/2/3/4 in the ROM info line, and the running MMC3 IRQ revision in the debugger System tab. `scripts/check-rom-catalog.mjs` verifies the catalog directly again (191 = 191, no script-only supplement). Round 27 brings the catalog and mapper data to the NES round 33 state: 198 ROMs (108 NES, 83 GB, 7 SMS/GG), the seven new MMC5 ROMs grouped under the `MMC5` topic with DE/EN summaries, the MMC5 debugger rows covering PRG/CHR modes, `$5114`-`$5117`, `$5105` nametable mapping with fill tile/palette, IRQ target/pending/in-frame (`$5203`/`$5204`) and the multiplier result (plus MMC5A pins/timer), explicit "not available" for values the core does not provide, MMC5A pin inputs and analog audio polarity shown as documented estimates (hints, not errors) in the MMC5 panel, mapper table, ROM info and catalog, and mapper sub-blocks (`NES2` `payload.mapper`, e.g. `MMC5 v1`) with version in the save-state shelf slots; `roms:check` checks 198 = 198 directly. Round 28 brings the catalog to the NES round 34 state: 200 ROMs (110 NES, 83 GB, 7 SMS/GG), the two new MMC5 ROMs `polycore-mmc5-exram-arbitration.nes` and `polycore-mmc5-split.nes` under the `MMC5` topic with DE/EN summaries and search words (accuracy 200 total / 151 exact / 47 partial / 2 undetermined / 0 approximate), ROM-info facts for audio polarity, split formula and ExRAM rule plus the four model limits as `ℹ` hints, ExRAM arbitration rows in the MMC5 debugger tab (CPU/PPU wins, pending writes, last conflict, `not available` when missing), and MMC5 v2 state details in the save-state shelf slots (`exramArbitration`, `exramPendingWrites`, `exramLastConflict`, PPU `totalDots`); old MMC5 v1 blocks still load and display without errors, and `roms:check` checks 200 = 200 directly (no supplement). Round 29 brings the frontend to the SMS/GG round 35 state: the catalog grows to 216 ROMs (110 NES, 83 GB, 23 SMS/GG) with the 16 new `polycore-r35-*` SMS/GG ROMs (group `SMS/GG`, DE/EN labels, DE/EN summaries, per-ROM search keywords; accuracy 216 total / 167 exact / 47 partial / 2 undetermined / 0 approximate) and `roms:check` compares directly (216 = 216, no supplement in the default/CLI check; explicit `checkRomCatalog({ catalog })` calls keep the legacy round-35 200-entry view by filtering the 16 supplement paths so the frozen core test stays green). The SMS/GG ROM-info line carries two `ℹ` hints: the documented core values (line IRQ counter/reload and 316-dot delay, sprite overflow/collision latches, scroll locks R0.6/R0.7, VRAM read latch, PSG tone divider with volume and GG stereo) and the three model limits (316-dot line IRQ is a model value, post-BIOS/GG power-on registers are modelled, PSG DAC and low-pass remain open). The SMS/GG debugger shows live values from the core: IRQ delay countdown and 316-dot delay, sprite overflow/collision flags, scroll locks R0 bit 6/7, VRAM read latch and GG CRAM latch, PSG tone divider/noise phase/volume, GG stereo port `$06` and extra GG volume, IO/BIOS fields, `state block SMS35 v1` and the `ℹ` limits; any value the core does not supply reads `not available`. The save-state shelf reads the `SMS35` v1 block (`saveStateSms35Block()`), labels the slot `· SMS35 v1` and shows line IRQ counter, GG CRAM latch, noise phase, GG volume, region, BIOS state/banks/writes and write detection, while old v3 states without the block render and load unchanged. `frontend/src/core-interface.md` documents the new snapshot fields, debugger rows and state block. Round 30 brings the catalog and mapper data to the NES round 36 state: 219 ROMs (113 NES, 83 GB, 23 SMS/GG) with the three new NES ROMs (`polycore-mmc5-exram-subdot.nes` under `MMC5`, `polycore-cpu-interrupts.nes` and `polycore-apu-4015.nes` with DE/EN summaries and search keywords) and 219 = 219 direct `roms:check`. The MMC5 save-state block is now v3: the shelf shows MMC5A `$5207/$5208`, pin inputs CL3/SL3, CL3/SL3 strobe counters, last strobe with pin/kind/address/cycle/dot and the 16-bit timer value/running/IRQ flag when the block carries them (missing fields show `nicht verfügbar`/`not available`, a recorded `null` strobe `keiner`/`none`); v2 and v1 slots stay readable and are labelled `Mapper MMC5 v2 (alt)` / `v1 (alt)` (EN `old`), and v4+ blocks are marked `abgelehnt: MMC5 v4 wird nicht unterstützt (unterstützt v1–v3)` with no load button before the core throws. The NES adapter copies the new MMC5A/timer fields plus APU `frameStatusReads`/`frameIrq`/`frameIrqInhibit`/`frameMode5`/`frameStep`/`dmcIrq`/`irqPollDelayed`/`irqLine` and the CPU `irqPollDelayed` only when present; the debugger shows live `MMC5A pins`, `MMC5A strobes`, `MMC5A 16-bit timer`, and in the APU panel `Frame status reads`, `IRQ poll delay` and `Frame IRQ`, with `not available` fallbacks; mapper-5 limits and ROM-info hints now name the external board wiring/strobe waveform and ExRAM sub-dot/same-dot model, and `describeSaveStateError` explains rejected mapper block versions. The save-state shelf was widened to 560 px so the longer v3 detail lines stay readable without squashing the slot columns. Round 31 brings the frontend to the NES round 37 state: the NES adapter copies `cycleBase` (7 after reset) and `absoluteCycles` when the core provides them, and the debugger counters show `Ticks` (`cpu.cycles`, zero-based) beside `Absolute` (`cycleBase + cycles`), with `nicht verfügbar`/`not available` for missing fields. The MMC5 panel gains live `MMC5A last reset detection` (copied only when a backend records `mmc5a.lastReset`; the current core has no such record, so `not available`) and `MMC5A timer after reset` (`$XXXX · running/stopped · IRQ yes/no · PCM trip yes/no`), plus the documented digital audio polarity (both pulses inverted on the shared APU pulse LUT, PCM negative linear, 255 = −2× DMC full scale) and the model limits as `ℹ` notes (analog MMC5 audio network, ExRAM same-dot, `!(M2)` strobe, ANE magic `$EE`, DMC shadow max 64 events, synchronous 7-cycle CPU reset). The save-state shelf reads the NES2 CPU block version (`CPU v2`, old v1 or unversioned blocks `CPU v1 (alt · mit Default geladen)`/`CPU v1 (old · loaded with defaults)` with a load toast naming `cycleBase 0`) and APU version (`APU v2` / old `APU v1 …`); CPU v3+ is marked rejected like mapper v4+, and a rejected slot keeps its load button until a real click runs the core rejection and shows the alert banner. The catalog labels three extended test ROMs as round 36/37 with updated summaries and search terms (still 219 = 219, no new ROM files); short-landscape screens above 640 px also pin the shelf between topbar and transport so it no longer overflows at 844×390. Round 32 makes the PSX foundation visible and usable without promising what the core cannot do: PS1 becomes a real core entry in the selector, driven by the new pure-JS `psx-adapter.js` (direct imports of `systems/psx/R3000A.js` and `Memory.js`; no WASM build exists, and `systems/psx/index.js` is avoided because it re-exports the Node-only `asm-mips.js`). The adapter loads only plain-text PolyCore hex test programs (`@origin` + hex words, `.psx`/`.bin` names; BIOS dumps, CD images, PS-X EXE, ELF and foreign files are rejected), uses a 2 MiB RAM with a 29-bit physical mask (KUSEG/KSEG0/KSEG1 alias RAM, KSEG2 unmapped), 565,045 cycles per frame, 1 instruction = 1 cycle, detects self-branch halt loops, and returns a 320×240 placeholder framebuffer with silent audio and no save states. Its snapshot has `arch: 'mips'`, the 32 GPRs plus PC/HI/LO, COP0 (`sr`, `cause`, `epc`, `badvaddr`), execution state (halted/end loop, delay slot, load delay, last exception, cycles, instructions, frames), program and memory regions; missing cycle fields stay `not available`. The debugger gains the `mips` register layout and the PSX tabs State, COP0, Memory and System (with GPU, CD, SPU, timer, DMA and INTC listed as ℹ model limits, not errors), and the app shows a persistent ℹ PSX notice over the stage while the PS1 core is active. The 5 PSX binaries (`alu`, `branches`, `loaddelay`, `muldiv`, `exceptions` in `tests/psx/bins/*.hex`) are catalog entries in the `PSX` group (224 = 224; `check-rom-catalog.mjs` now scans `tests/psx/bins` as well), and `tests/sms/round35.test.js` expects the new totals.

Round 38 wires the Round 44 TLB and cache models into the frontend: `psx-adapter.js` keeps `this.tlb = machine.tlb` and `this.cache = machine.cache`, adds `program.usesTlb` (COP0 TLBR/TLBWI/TLBWR/TLBP) and `program.usesCache` (LUI 0xFFFE cache-control access or SwC opcode 0x1F), wraps the CPU instruction fetch and memory access methods to record `lastCpuAccess` without changing the core, and exposes live `tlb` and `cache` snapshots in `getDebugSnapshot()`/`getGraphicsSnapshot()`. The TLB snapshot lists all 64 entries (index, VPN, ASID, PFN pair, V/D/G flags, PageMask, page size and total size, single-page flag), the register row Index/Random/EntryHi/EntryLo0/EntryLo1/Context/BadVAddr/EPC, counters (translations/faults/probes), Random and `lastUsedIndex` (`null` because the core does not track a last-used entry, shown as `nicht verfügbar`/`not available`). The cache snapshot has BCC, decoded bits, IsC/CM, isolated mode, all 256 I-cache tags with address/valid bits/raw word, hit/miss/fill/tag/isolation counters and `lastCpuMapping` (virtual → physical → region through KSEG0/KSEG1 direct mapping, TLB translation, the CPU-internal FFFE0000–FFFE01FF cache-control window or the IsC isolated cache, classified as RAM, Scratchpad, I/O, BIOS, Expansion 1–3 or unmapped). `modelLimits` is now `['BIOS/HLE']`. The debugger gains two PSX tabs appended after GTE: TLB (summary rows for entries, registers, translations, faults, probes, Random, last-used availability, model note and unavailable fields, the register row and a scrollable table of all 64 entries) and Cache (BCC with decoded bits, IsC, CM, isolated mode, I-cache/scratchpad/D-cache state, counters, last CPU address, virtual → physical → region, mapping source, model note, unavailable fields and a scrollable table of all 256 I-cache tag lines); both work without a program (0 entries/registers, reset BCC) and name `tlb-*.hex`/`cache-*.hex` in the hint, while missing fields such as the last-used entry read not available. An honest info note in both tabs, `romInfo.psxTlbNote`/`romInfo.psxCacheNote`, the ROM info line, the `.psx-notice` overlay and the System/Memory tabs says the real PlayStation 1 has no TLB and that the TLB is a model old programs need, without ⚠. The tab strip now has 16 tabs in an 8+8 grid (4×4 below 420 px) with no clipped labels and no horizontal overflow. The catalog includes all 24 Round 44 programs (18 topic `tlb`, 6 `cache`), so `ROM_CATALOG` and `check-rom-catalog.mjs` are 298 = 298 (113 NES, 83 GB, 23 SMS/GG, 79 PSX; 248 exact).

Round 39 wires the Round 45 GTE→GPU chain into the frontend: `psx-adapter.js` observes GP0 polygon commands (opcodes 20h–3Fh, quads as two triangles, textured/Gouraud/semi-transparent flags, last 10 in `polygons`), wraps `gte.executeCommand` on the instance to read NCLIP MAC0 (data register 24: negative discarded, 0 degenerate, positive kept) and RTPS/RTPT SZ3 (register 19), computes the model OT slot with `psxOtSlot()` (`15 - min(15, SZ3>>5)`) and exposes `gpu3d` per emulator frame in `getDebugSnapshot()`/`getGraphicsSnapshot()` (`current`, up to 8 `frames`, `polygons`, live/last-projected `sz3`); no core fields were added or changed. Fields the core does not export stay `null` and read not available in the UI: GPU clip/pixel counters, the ordering-table pointer/list and frame hashes (the R45 cube frame hashes are tests-only SHA-256 over the framebuffer, so the UI shows none and says so). The existing GPU tab gains a 3D block (no new tab; 16 tabs in an 8+8 grid, 4×4 below 420 px): summary rows for polygons/triangles sent to the GPU, NCLIP kept/zero/discarded calls and last MAC0, live SZ3 → slot, last projected SZ3 → slot, honest not-available rows and an info-only model note; a per-frame table and a last-10 GP0 polygon table with frame, GP0 word, command, vertex count, textured and semi flags, plus a dynamic hint. With `3d-cube.hex` the block shows 28 polygons/28 triangles sent, NCLIP 60 calls with 28 kept and 32 discarded (last MAC0 0x000015CC), SZ3 182 → slot 10, 10 logged GP0 triangles, no ⚠. The ROM info of `3d-*.hex` programs shows the R45 model values as an info note (`romInfo.psx3dNote`: test camera H=128, TRZ=128, H/SZ3 overflow rule, SZ3→OT slot convention, own 8×8 texture/CLUT pattern, no hardware values, frame hashes tests-only), while the PSX notice and GTE note now describe the GTE→GPU chain; the known limits stay (PSX CD programs need an image and do not run in the frontend, no BIOS/HLE, no frontend save states, the core save state has no VRAM/OT). The catalog imports all 17 Round 45 `3d-*.hex` programs from `systems/psx/tools/gte-gpu-catalog.js` with topic `3d` (`3D-Kette`/`3D pipeline`), DE/EN labels, summaries and keywords (`round 45`, `r45`); `check-rom-catalog.mjs` drops its GTE→GPU supplement/filter and checks 315 = 315 (113 NES, 83 GB, 23 SMS/GG, 96 PSX; 265 exact; 91 PSX programs).

Round 40 brings the Round 46 core debug values to the screen without core changes: `psx-adapter.js` opens/closes core frames in `runFrame()` with `PsxSystem.beginFrame()`/`endFrame()` (breakpoint pauses keep the frame open, halt closes it), keeps a history of the last 8 completed frames (`gpu3d.coreFrames`, seeded from `lastFrame` after a load) and adds `gpu3d.coreDebug` to `getDebugSnapshot()`/`getGraphicsSnapshot()` with the live SHA-256 frame hash (320×240 RGB888, 230400 bytes) and `frameHashInfo`, the per-frame counters (`polygonsDrawn`, `trianglesDrawn`, `backfacesRejected`, `clippedPrimitives`, `pixelsDrawn`, `dmaBlocks`), cumulative `total`, `lastFrame`, the OT tracker (`orderingTable`/`liveOrderingTable`: `base`, `slotCount`, `usedSlots`, `source` `dma6`/`dma2`) and the frame history; missing fields stay `null` and read `nicht verfügbar`/`not available`. The adapter implements save-state v4 via `machine.saveState()`/`loadState()` (CPU, TLB, cache, GTE, SPU, GPU/VRAM, DMA, OT, 2 MiB RAM, debug; `capabilities.saveStates = true`, `SAVE_STATE_VERSIONS.ps1 = 4`); v1–v3 states load migrated and the snapshot reports `saveState: { supported, version: 4, format, blocks, migrated, migratedFrom, legacy }`, shown as a migration note in the System tab and as a `save.loadedPsxMigrated` toast after loading an old slot (the next save writes v4; timers, INTC, pad, SIO and CD-ROM are not part of the save state). The GPU tab (still 16 PSX tabs, no new tab) gains a GPU/GTE/DMA counter table (current frame / last completed / total), a live frame-hash block with frame/algorithm/last-completed/history rows, two SHA-256 compare inputs with a live equal/different/invalid result, a frame-history table (frame, short hash, counters) and an OT tracker (base, slot count, used slots, source); the System tab shows the save-state version and migration note, and the shelf no longer marks PSX states as another system. The catalog adds the three Round 46 debug programs `dbg-pixels.hex` (2 polygons, 3 triangles, 106 pixels), `dbg-clip.hex` (1 polygon/triangle, 2 clipped primitives, 1 backface, 155 pixels) and `dbg-ot.hex` (500 written / 400 visible pixels, OT `[7, 11]`, 2 DMA blocks) with topic `debug` (`Debug-Zähler`/`Debug counters`), DE/EN labels, summaries and keywords (`3D-Kette`, `dbg`, `r46`, `round 46`); `FRONTEND_ROM_CATALOG` (315 `ROM_CATALOG` entries + 3 `PSX_DEBUG_CATALOG` entries) has 318 entries / 99 PSX / 268 exact and feeds picker, ROM info and frontend tests, while `ROM_CATALOG` stays the 315-entry base so the default CLI check (which filters `dbg-*.hex`) and the root catalog tests stay green; `npm run roms:check` (CLI, `includeDebug: true`) checks 318 = 318. `psxLimits`, `psx3dNote` and the PSX notice/GTE notes now describe v4 and the R46 values.

Round 41 brings the Round 47 core values to the screen without core changes: `SAVE_STATE_VERSIONS.ps1 = 5` and core save-state v5 with 15 blocks (`cpu, tlb, cache, gte, spu, gpu, dma, ot, memory, debug, timers, intc, pads, sio, cdrom`); v1–v4 states and raw legacy CPU snapshots load migrated (missing blocks use power-on defaults, `migratedFrom` names v4/v3/null, the migration hint stays until the next load and the next `saveState()` writes v5); the System tab shows `v5 · 15 blocks`, the German/English migration toast names v5 (`save.loadedPsxMigrated`) and `romInfo.psxLimits` names all 15 blocks, v1–v4 migration and the rewind ring (15 PSX tabs stay unchanged; no new tab). Interrupts in the existing Interrupts tab: the adapter adds `priorityOrder` (`INTC_PRIORITY_ORDER`, `[0..10]`), `pendingMasked`/`pendingUnmasked` (core `getPendingSources`), `nextSource`/`nextSourceName` (core `getHighestPriorityPending`, fallback first pending-masked bit) and `programLog` from the `dbg-irq.hex` RAM log at `0x8001F000` (pass word 1, marker `600Dh`, count at `+1Ch`, order at `+20h+4n`, pending masks at `+40h+4n`; `null` for every other program). The tab adds `Service order`, `Pending masks (I_STAT / I_MASK)`, `Pending sources` and `Next IRQ` rows above the 11 bit rows (19 rows total; `dbg-irq.hex` shows order `[0, 1, 4, 5, 6]` and pending masks `[73h, 72h, 70h, 60h, 40h]` next to the live I_STAT/I_MASK/next-IRQ values). OT tracker: source `cpu` (CPU stores) is shown as `cpu (CPU-Stores)` / `cpu (CPU stores)` and described as distinguished from `dma6`/`dma2` in the OT rows, the `Ordering Table` row of the GPU tab and the 3D hint (`Core (R46/R47)`); `gpu3d.coreDebug` still comes from the core unchanged (`dbg-cpuot.hex`: base `14000h`, 16 slots, `[7, 11]`, 500 written/400 visible pixels, 0 DMA blocks, source `cpu`). Rewind in the existing System tab: `capabilities.rewind = true`; adapter methods `getRewindInfo()` (core `getRewindInfo()` plus ring `cursor`, `position`, `entries`, `rewindable`, `forwardable`, `canForward`, `memoryBytes`, `fps: 60`, `defaultFrames: 300`, `maxFrames: 1800`, `minFrames: 1`, `supportsSingleStep`), `getRewindMemoryBytes()`, `setRewindOptions({ frames })` (clamped 1..1800; number/{frames}/{capacity} accepted), `rewindFrames(n)` (core ring restore) and `forwardFrames(n)` (redo through the stored future ring entries via the core `_loadRewindState`); `getDebugSnapshot()`/`getGraphicsSnapshot()` add `rewind`. Controls: numeric length input (1..1800, default 300, `Set length` / `Länge setzen`), `Rewind 1 s` (60 frames), `1 frame back` (`rewindFrames(1)` when `supportsSingleStep`), `Forward 1 s` (60 frames); rows show ring state, length, position (`position / entries`), back/forward counts, memory footprint in B/KiB/MB, single-frame step, 60 fps and default/maximum, plus a one-line summary (`psxRewindSummary`); unavailable/disabled reads `nicht verfügbar`/`not available`, never `⚠`. The existing transport Rewind hold button now works for PSX too because `getRewindInfo()`/`rewindFrames()` are present (`fps` stays 59.94 for the play clock, the ring reports 60 fps). Catalog: `FRONTEND_ROM_CATALOG` = `ROM_CATALOG` (315) + 3 R46 + 2 R47 `PSX_DEBUG_R47_CATALOG` entries = 320 entries (113 NES, 83 GB, 23 SMS/GG, 101 PSX; 270 exact), with DE/EN labels `PSX · Debug · …`, summaries and keywords. The R47 copies drop the core `round 46 r46` keyword prefix, keep `round 47 r47`, and append the golden values to the DE/EN summaries: `dbg-irq.hex` order `[0, 1, 4, 5, 6]`, pending masks `[73h, 72h, 70h, 60h, 40h]`, frame hash `2a589ae1…`; `dbg-cpuot.hex` base `14000h`, 16 slots, `[7, 11]`, 500 written / 400 visible pixels, 0 DMA blocks, source `cpu`, frame hash `518e2e05…`. The three R46 entries gain 3D-chain search words so `3D-Kette`/`3D pipeline` still return 20 (17 `3d-*` + 3 R46 `dbg-*`), `TOPIC_TERMS.debug` is trimmed to `debug zähler zaehler counters counter dbg`, and the picker finds `dbg` 5, `r46` 3, `r47` 2, `irq`/`cpuot` their programs; the fallback text is `Alle 320 Testprogramme` / `All 320 test programs`. All 320 programs are checked (`npm run roms:check`: 320 = 320, 113 NES, 83 GB, 23 SMS/GG, 101 PSX). Round 41 tests: 3 new adapter tests in `psx-adapter.test.mjs` (INTC order/pending/next/log incl. live `raiseIrq`, CPU OT source, rewind ring default/back/forward/length clamp), save-state tests rewritten for v5/15 blocks with v4/v3/legacy migration, 1 new debugger test in `psx-graphics.test.mjs` for `psxRewindRows`/`psxRewindSummary` plus updated interrupt/OT/v5-row assertions, and catalog/i18n/save-state tests for 320/101/270.

Round 42 brings the Round 48 CD-audio and DMA4 core values to the screen without core changes: the catalog grows to 323 entries (113 NES, 83 GB, 23 SMS/GG, 104 PSX; 273 exact) because `FRONTEND_ROM_CATALOG` now also appends `PSX_CD_AUDIO_FRONTEND` from `systems/psx/tools/cd-audio-catalog.js` — `cd-xa.hex`, `cd-cdda.hex` and `dma4.hex` with DE/EN labels `PSX · CD-Audio · …` / `PSX · CD audio · …`, topics `audio` (cd-xa, cd-cdda) and `dma` (dma4), summaries (core text plus the clear note `Braucht das kern-eigene R48-Test-Image (tests/psx/images/polycore-r48-cd.img) – das Frontend lädt keine CD-Images und führt es nicht aus.` / `Needs the core-owned R48 test image (tests/psx/images/polycore-r48-cd.img) – the frontend loads no CD images and does not run it.`) and keywords `cd`, `xa`, `cdda`, `dma4`, `round 48`, `r48`, `image`, `image-needed`; `ROM_CATALOG` stays the 315-entry base, the picker fallback reads `Alle 323 Testprogramme` / `All 323 test programs`, and `npm run roms:check` checks 323 = 323 (104 PSX). The three R48 programs are rejected honestly like the R41 CD-ROM programs: `psxProgramUsesCdrom` now also matches the KSEG1 alias `BF801800–1803` (used by cd-xa/cd-cdda), the new `psxProgramUsesDma4` detector (LUI 1F80/BF80 + ORI/ADDIU 1080–10FF base plus MADR4/BCR4/CHCR4 offsets 0x40–0x4F or direct 10C0–10CF) flags `dma4.hex`, `parsePsxTestProgram` returns `usesDma4`, and `loadROM`/`inspectPsxRom` block on `usesCdrom || usesDma4` (`code: 'cd-image-needed'`, `needsImage: true`, no warning) with the error text naming the R41 and R48 test images and DMA channel 4; `romInfo.psxNeedsImage`, `romInfo.psxFacts`, `romInfo.psxLimits`, `romInfo.psxSpuNote`, `romInfo.psxCdromNote` and `psx.notice` describe the R48 state (XA-ADPCM/CD-DA decoded and mixed into the SPU, Mute/Demute, ATV, CD volume 0x0080 = 100 %, DMA4, no CD image in the frontend). The adapter snapshots add the live CD-audio fields: `cdrom` gains `audioActive`, `audioKind`, `audioQueueFrames`, `audioQueueCapacityFrames` (9408), `audioFramesProduced/Consumed/Dropped`, `cddaLoadedLba/NextLba/FramePos` (588 `cddaSectorFrames`), `xaFile`, `xaChannel`, `xaCodingInfo`, decoded `xaCoding { codingInfo, stereo, mono, sampleRate, bitDepth, emphasis, reserved* }`, `xaDecodeState { old, older }`, `audioMuted`, `xaAdpcmMuted`, `adpctl`, `atv[4]`, `audioVolumeApplied` plus the new counters (`xaAdpcmSectors`, `xaChannelSwitches`, `xaFormatSwitches`, `xaEmphasisSectors`, `xaReservedCodingSectors`, `subheaderCopyMismatches`, `cddaStarts`, `cddaSectorsDecoded`, `muteCommands`, `demuteCommands`, `audioEndOfDisc`, `audioStubStarts`, `audioOutputBytes` …); `spu` gains `cdAudioEnable`, `externalAudioEnable`, `cdAudioReverb`, `cdAudioFramesSupplied`, `cdAudioFramesMixed`, `captureBufferPosition`; `dma` gains `irq3Pulses`, `waitingForSpu` and `counters { gpuBlocks, spuWords, spuBlocks, spuTransfers }`. The existing CD-ROM tab (no new tab; 16 PSX tabs stay) gets a second sub-table `[data-dbg-psx-cdaudio]` rendered by the new `psxCdAudioRows(gfx, lang)` in `debugger/src/psx-graphics.js` with 12 rows: Audio stream, Audio queue (`x / 9408 frames`, produced/consumed/dropped), XA channel (`file f · channel c` or `no XA stream yet`), XA coefficient set (4 sets, pos `[0, 60, 115, 98]` / neg `[0, 0, -52, -55]`; the active filter index per sound group is `not available`/`nicht verfügbar` because the core stores only the decoder state old/older), XA format (mono/stereo · 37800/18900 Hz · 4/8 bit · emphasis detected but not filtered), CD-DA (active with loaded/next LBA and frame n/588, or inactive), CD volume `1F801DB0/DB2` (AVOLL/AVOLR as hex, signed value and percent with 0x0080 = 100 %, SPUCNT enable/reverb bits, supplied/mixed CD frames, external BVOLL/BVOLR silent), CD-ROM ATV volume matrix (0x80 = 100 %), Mute/Demute (audioMuted, xaAdpcmMuted, ADPCTL, mute/demute counters), DMA4 transfer (channel 4 MADR/BCR/CHCR, sync mode, direction, start, remaining words, waitingForSpu, DPCR), DMA4 counters (spuWords/spuBlocks/spuTransfers) and DMA4 IRQ (DICR channel 4 mask bit 20, flag bit 28, master enable bit 23, master flag bit 31, IRQ line, INTC source 3, I_STAT/I_MASK, irq3Pulses). Missing snapshots read `not available` / `nicht verfügbar` in every value and description, DE descriptions use German wording (missing numbers as `nicht verfügbar`, booleans as ja/nein), and no text uses `⚠`; `psxCdromRows`, `psxSpuRows` and `psxSystemRows`, the CD-ROM/SPU/System pane hints and `debugger-panel.js` were updated from the old stub wording to the R48 model (CD-ROM IRQ note, availability row, SPU Audio output/Model note/Unavailable, System Core/Model limits/BIOS row).

Round 43 runs the Round 49 CD data path in the frontend and closes the CD image gap: `psx-adapter.js` exports `PSX_CD_IMAGE_CATALOG`, `psxCdImageInfo`, `psxCdImageForProgram` and `normalizePsxCdImage`; the adapter accepts a raw 2352-byte test image (`{ file, bytes }`, with catalog `region`/`discType`/`tracks`: R41 90 sectors, R48/R49 24 sectors each, two tracks with audio track 2) through the constructor option `image`, `loadROM(rom, { image })` and `setCdImage(image)` (`clearCdImage()` and `cdImageInfo()` round it out) and loads it into `machine.cdrom.loadImage`. Programs that build the CD-ROM window (1F801800h–1F801803h) or use DMA channel 4 are only rejected when no image is selected; the error names all three images. With an image, all twelve CD programs run (4 R41, 3 R48, 5 R49); `inspectPsxRom` reports `supported: true`, `needsImage: true`, `usesCdrom`/`usesDma4` and `code: undefined`, and `formatPsxRomInfo` names the matching `tests/psx/images/polycore-r4X-cd.img`. The catalog grows to 328 entries (113 NES, 83 GB, 23 SMS/GG, 109 PSX; 278 exact) because `FRONTEND_ROM_CATALOG` also appends the 5 R49 programs from `systems/psx/tools/round49-catalog.js`; `FRONTEND_CD_IMAGE_CATALOG` lists the three core-owned images separately (not counted as ROMs; `filterCdImages`), the picker shows `CD-Images (PSX, tests/psx/images/)`, clicking an image loads it (`#psx-cd-image` status `psx.cdImageStatus`, toast `psxImage.loaded`), and starting a CD program auto-loads its image through `psxCdImageForProgram`/`_ensureCdImage`. `scripts/build.js` copies `tests/psx/images/` into `dist/`. Adapter snapshots add `cdImage`, `cdrom.ring` (capacity 8, length, free, lbas, nextReadLba, pendingLba, exhausted, overrun, overruns, sectorsSkipped, flushes, sectorsBuffered), `cdrom.dataRequest` (drqsts, dataActive, pos, size, remainingBytes, lba, pendingData, bfrdReloads, bfrdMidSectorWrites), `cdrom.lastSectorCheck` (lba, edcOk, eccOk, dataError, subchannelCrcOk), `cdrom.subchannelQ` (lba, track, index, controlAdr, bytes, locP, relativeBcd, absoluteBcd, crcOk), sector `edcOk`/`eccOk`/`dataError`/`subchannelCrcOk`, cumulative counters (`edcErrors`, `eccErrors`, `sectorDataErrors`, `subchannelQCrcErrors`, `ringOverruns`, `ringSectorsSkipped`, `ringFlushes`, `ringSectorsBuffered`, `bfrdReloads`, `bfrdMidSectorWrites`) plus `dma.waitingForCdrom`, `dma.cdromResume` and `dma.counters` (`cdromWords`/`cdromBlocks`/`cdromTransfers`/`spuWords`/`spuBlocks`/`spuTransfers`/`spuCycles`/`spuBusConflicts`); save states carry `blockVersion: 1` with `blockVersions` (`cpu: null`, the other 14 blocks `1`; v5, 15 blocks) and old v4/v5 states load with defaults. The debugger CD-ROM tab adds `[data-dbg-psx-cdpath]` with seven rows from `psxCdDataPathRows(gfx, lang)` (Ring state, Ring contents, BFRD / DRQSTS, EDC/ECC errors, Subchannel Q, DMA3 transfer, DMA3 counters), `psxCdAudioRows` adds DMA4 counters, timed cycles and CPU bus conflicts, `psxSystemRows` adds the `CD image` row and shows `v5 · 15 blocks · Blockversion 1` with the old-state defaults note, and the CD-ROM/CD/SPU/System hints name R49/43; missing values read `not available` / `nicht verfügbar`, no `⚠`. Tests: frontend 364, debugger 85.

## Features

- System selector (20 systems, phases 1–4) with per-system resolution, pixel
  aspect ratio and demo palette. Each option and the status bar show what runs:
  "real core" for the NES (`core/` + `systems/nes/`), for GB and GBC
  (`systems/gb/`, WebAssembly; separate "GB · real core — Game Boy" and
  "GBC · real core — Game Boy Color" entries) and for SMS and GG
  (`systems/sms/`, pure JS; separate "SMS · real core — Sega Master System"
  and "GG · real core — Sega Game Gear" entries), "demo core" / "Mock-8 demo
  core" for every other system. Switching systems reloads the demo on the
  matching core. After loading, GB/GBC follow the mode the core detects in the
  ROM header (CGB flag), so a CGB ROM also loaded from a `.gb` file selects GBC
  and a DMG ROM selects GB; SMS/GG follow the model the core detects from the
  Sega header (or the descriptor for headerless ROMs).
- ROM drag & drop anywhere on the window, plus "Open ROM" file picker and a
  built-in demo. The status line (`#rom-info`) reports mapper ID, mapper name,
  supported/not supported and PRG/CHR sizes (plus ROM/RAM sizes and cartridge
  type for GB/GBC and SMS/GG) for every loaded file, including unsupported
  mappers (which stay visible as `not supported` with a readable error toast).
  NES ROMs (`.nes`, iNES/NES 2.0, mappers 0–7, 9, 10, 11, 66
  and 71: NROM, MMC1, UxROM, CNROM, MMC3, MMC3 clone, AxROM, MMC2, MMC4,
  Color Dreams, GxROM, Camerica; MMC5/MMC5A) run on the real NES core; GB/GBC
  ROMs (`.gb`, `.gbc`,
  MBC1/MBC3/MBC5) run on the real WASM core; SMS/GG ROMs (`.sms`, `.gg`, Z80 +
  VDP + SN76489 PSG + Sega mapper) run on the real JS core. Foreign formats
  (NES, GB/GBC, Mega Drive) and empty/too-small files are rejected with a
  readable message before the core starts. Built-in demo ROMs per real core:
  `tests/roms/polycore-demo.nes`, `tests/roms/gb/dmg_basic.gb` (GB),
  `tests/roms/gb/cgb_basic.gb` (GBC), `tests/roms/sms/polycore-sms-demo.sms`
  (SMS) and `tests/roms/sms/polycore-gg-demo.gg` (GG), with a Mock-8 fallback when a demo
  cannot be fetched. Other systems run files on the Mock-8 demo core. Unambiguous
  extensions switch the system automatically. Files never leave the browser.
- **PlayStation round 32**: PS1 is the eighth real core in the selector (`PS1 · echter Kern — PlayStation` / `PS1 · real core — PlayStation`); it runs the pure-JS `R3000A` foundation in `systems/psx/` through `psx-adapter.js` (no WASM build exists in the repo). The adapter imports `R3000A.js` and `Memory.js` directly instead of `systems/psx/index.js`, because `index.js` re-exports `asm-mips.js` with `node:fs` and would break in the browser. It accepts `.psx`/`.bin` names only for plain-text PolyCore hex programs (`@origin` line plus hex words, `#`/`;` comments); BIOS dumps, CD images, PS-X EXE, ELF and foreign binaries are rejected with readable DE/EN messages. The 5 self-made PSX test programs (`alu`, `branches`, `loaddelay`, `muldiv`, `exceptions`) live in `tests/psx/bins/*.hex` and are catalog entries with group `PSX` (playable via picker and Demo; catalog 224 = 224). A self-branch (`_halt: j _halt`) marks the program as halted; the framebuffer is a 320×240 placeholder and audio is silent. No BIOS, no CD images, no save states, no rewind, no controller input, no audio output. The debugger has an `mips` layout (32 GPR, PC, HI/LO in two columns, 8-digit hex) and PSX tabs: State (halted/end loop, delay slot, load delay, last exception, cycles, instructions, frames), COP0 (SR, Cause, EPC, BadVAddr with decoded bits), Memory (KUSEG/KSEG0/KSEG1 alias 2 MiB RAM via the 29-bit mask; KSEG2 not mapped without TLB) and System (core, program, model limits, BIOS/CD, save state). Missing fields such as `Absolute` cycles read `not available`/`nicht verfügbar`. A `.psx-notice` overlay and the ROM info show the limits as ℹ notes (not errors): GPU, CD, SPU, timer, DMA and INTC are still missing.
- Canvas with aspect-correct, pixel-crisp scaling (whole-number vertical
  scale when it fits, `image-rendering: pixelated`).
- Keyboard, Gamepad API and touch controls: remapping in the Controls dialog
  (Tastatur/Gamepad table with German action labels, swap on conflict, `Esc`
  cancels capture). Gamepad round 18: connected controllers are listed with
  name and index; connecting/disconnecting shows a `Controller: <Name>` item
  in the status bar and German toasts; the first pad drives input with a
  left-stick deadzone (`padDeadzone` setting 0.10–0.80, default 0.45) and a
  live monitor (pressed actions, stick X/Y, direction). Gamepad maps are
  stored per system (`padMaps.nes`, `padMaps.gb` and since round 21
  `padMaps.sms`; GBC uses `gb`, SMS and GG share `sms`, other systems fall back
  to the old global `padMap`, and old settings with only `padMap` migrate all
  three), so NES, Game Boy and SMS/Game Gear can use different buttons. The
  SMS/GG pad map defaults to A = button 1, B = button 2 and Start = Pause (SMS)
  or Start (GG); keyboard defaults are X = button 1, Z = button 2 and Enter =
  Pause/Start.
  Round 19 adds rumble: the GB core's real motor-output changes
  (`_gb_rumble_events` counter plus `_gb_rumble_active`, polled through
  `GbAdapter.getRumbleInfo()`) drive the Gamepad API vibration actuator
  (`playEffect('dual-rumble', …)` on supported controllers) and a short
  `navigator.vibrate(120)` pulse on phones. `haptics.js` only fires when the
  event counter changes (never per frame); a two-event jump ending inactive
  becomes a short pulse. The **Rumble (Vibration)** switch in the Controls
  dialog (`rumbleEnabled` setting, default on) stops feedback at once and
  persists. Large on-screen touch buttons for
  D-pad, A/B and Select/Start use multi-touch pointer capture; in landscape they
  sit as overlays left and right of the picture. Fullscreen button enters a
  play view (`requestFullscreen` + landscape orientation lock, CSS fallback for
  browsers without element fullscreen) with Pause/Reset/Exit and Escape exit.
  `?rom=<test-rom>` in the URL loads a built-in test ROM on start.
- **Performance overlay** round 18/19: the **Leistung** switch in the Controls
  dialog (`perfOverlay` setting, default off) and the **Leistung** button in
  the play-view toolbar toggle `#perf-overlay` over the stage. It shows live
  FPS, frame time in ms (mean main-loop frame work over a 0.5 s window), the
  95th-percentile frame time (P95 over the last 300 frame samples, same
  nearest-rank definition as `scripts/bench.js`) and the rewind buffer memory
  need of the running core in MB with frames/capacity
  (`NesAdapter.getRewindMemoryBytes()` via `perf.js`: per-snapshot cache,
  shared ArrayBuffers counted once, 8 ms budget; systems without rewind show
  `—`). When the average or P95 frame time is above the smooth-play budget
  (`1000 / target FPS`), a hint appears (`Über Budget (16,74 ms)` / `Over
  budget (16.74 ms)`) and the overlay switches to the amber `slow` level,
  making stutters visible even when FPS still looks fine. Values turn green
  when on target, amber when slow and grey while idle or paused; the overlay
  texts follow the language switch. On short landscape screens the HUD becomes
  compact and is centred above the canvas, clear of the touch controls.
- **Language and shortcut help** round 19: a small **DE / EN** switch in the
  transport bar (`language` setting, default `de`, persisted) switches the
  UI texts added in round 19 and the save-state shelf: German shows
  `Spielstände`, `Überschreiben`, `Leer`, `Laden`/`Speichern` and German
  dates (`22. Dez., 19:51`), English restores the legacy labels `Save states`,
  `Overwrite`, `Empty`, `Load`/`Save` and US dates (`Dec 22, 07:51 PM`). The
  **Hilfe** button (`?`) in the transport bar opens a short shortcut dialog
  (`#help-dialog`) listing `F5` Zustand speichern, `F8` Zustand laden,
  `Backspace` Zurückspulen (hold) and `P` Pause/Weiter with the active slot
  note; `?` toggles it, `Esc` or **Schließen** closes it. All shortcuts are
  ignored while typing in an input, during key capture or while a dialog is
  open. All new controls (help, DE/EN, dialog buttons, rumble/perf switches)
  are at least 44 px and keep the 3 px accent focus ring.
- **SMS/GG round 21**: SMS (256×192) and Game Gear (160×144, cropped with the same scale rules as other systems) are registered as real cores (`systems.js`, `core-registry.js`, `sms-adapter.js`); their test ROMs live in `tests/roms/sms/` (generator `npm run roms:sms`, 7 files). The Controls dialog has a third target **SMS / GG** next to **NES** and **Game Boy**: the action column shows `1 (A)`, `2 (B)` and `Pause` (SMS) or `Start` (GG), the default pad map is A = button 1, B = button 2, Start = Pause/Start, and the keyboard defaults are X = button 1, Z = button 2, Enter = Pause/Start. The drop overlay, demo tooltip and Controls subtitle name SMS/Game Gear as real cores in German and English.
- **Console options** in the Controls dialog: PAL/NTSC, SMS1 quirks, GG
  ghosting with strength slider, 3D glasses, lightgun X/Y, GB SGB mode
  (default on, toggles live) and GBC colour correction (default off). They are saved in settings, passed to main and
  link-partner cores, applied live without reloading the ROM (same core
  object/frame counter) and reset by **Reset to defaults**.
- Pause / step frame / reset, plus save states (4 slots per system with
  thumbnails, load/save/delete, F5/F8 quick keys) in localStorage. NES states
  store the framebuffer compactly as NES palette indices with run-length
  encoding (`nes-palette-rle-v1`, fallback to raw base64 for non-palette
  pixels) plus the PPU position, so loading while paused shows the saved
  picture immediately; old raw-base64 framebuffer states and states without a
  framebuffer still load. GB/GBC states use the core's PGB5 blob (PGB1
  magic, version 5, tagged `gb` or `gbc`, including STOP state, SGB shade
  buffer, IR state, the round-9 mapper/camera state and the round-10 MBC6
  flash tail); slots are kept per system. Old GB/GBC slots with envelope
  v1–v4 and core blobs v1–v4 are accepted: the core verifies the checksum
  first and converts the legacy layout to v5; corrupt or incompatible blobs
  are rejected without changing the running machine. Round-12 v5 PGB1 blobs
  (without the 40-byte DAC fade/HPF block at `apuBase + 198`) are detected by
  `parsePgb5Graphics` (`apuLayout: 'round12'`) and migrated by
  `migrateGbV5StateBlob` before the checksum is verified; MBC6 blobs with the
  1 MiB flash tail are recognised automatically, and current round-13 v5
  blobs still load unchanged. `saveStateVersionLabel()` returns
  `Save states v2` (NES), `Save states v5` (GB/GBC) or `Save states v3`
  (SMS/GG); the shelf hint shows the localized prefix (`Spielstände v2` in
  German, the default, or `Save states v2` in English); old GB slots are no
  longer marked incompatible. Round 25: every shelf row shows the stored
  state version (`· v2`, `· v1 (alt)` / `· v1 (old)`, `· v3`; helper
  `saveStateSlotVersion`), and loading an old NES v1 slot returns no error: the
  toast `Slot X geladen · älterer Stand, wird auf v2 umgeschrieben · NES`
  (`save.loadedLegacy`) appears and the slot is written back as NES v2 with a
  `NES2` block after the successful load (best effort). Rejected NES loads now
  show the core message in the shelf banner and toast, like GB: `Invalid NES2
  save-state block: …` (`Der NES2-Block des Zustands ist ungültig oder
  beschädigt.`), `NES save state belongs to a different ROM …` (`Der Zustand
  gehört zu einem anderen ROM.`), `Unsupported NES save state version 3
  (expected 2)` (`Falsche Version: gefunden 3, erwartet 2.`).
  Rejected Game Boy loads use the same shelf banner as NES (round 18):
  `Zustand abgelehnt`, a German reason (`Falsche Version: gefunden X,
  erwartet Y.`, `Der Zustand gehört zu einem anderen ROM.`, `Der Zustand
  gehört zu einem anderen ROM oder einer anderen Cartridge.`, `Die Prüfsumme
  des Zustands stimmt nicht. …`) and the exact core message (`Unsupported Game
  Boy save state version: X (expected 5)`, `save-state belongs to a different
  ROM (state checksum …, current ROM checksum …)`, `save-state does not match
  the loaded cartridge`); the slot is marked `abgelehnt: <core message>` with
  only Overwrite/delete, a toast `Zustand nicht geladen: …` appears and the
  running machine stays unchanged. Round 46 updates the Game Boy rewind
  numbers: the rewind ring uses delta format v2 with LZ4-like block
  compression (keyframes plus compressed delta payloads `GameBoy::kRewindDeltaFormat = 2`)
  and stays outside the save state. Measured memory for a 1800-frame ring
  with a full picture/palette change and audio on every frame is
  **33.666.949 B** (1800 full copies would be 543.938.400 B); a normal
  1800-frame ring needs **1.700.607 B**. The embedded `GB27` save-state stays
  **v10 / 14.325 Byte** and loads old v1–v9 states.
  SMS/GG states use the versioned envelope `{ format: 'polycore-sms-state',
  version: 1, model, core: Sms.saveState() }`; `loadState` validates format,
  version, model and array lengths before touching the core and keeps the
  previous state on error (`Not a Master System / Game Gear save state`,
  `Unsupported ... version: N`, `SMS/GG save state is incomplete: …`,
  `Save state is for Game Gear, not Master System`).
- Link cable (GB/GBC): the "Link" transport button opens a panel with quick
  test-ROM buttons (`serial_link_master.gb`, `serial_link_slave.gb`,
  `audio_wave_test.gb`), a "Round 7 ROMs" grid with all twelve round-7 test
  ROMs (`mbc5_large_test.gb`, `double_speed_test.gb`, `ppu_timing_test.gb`,
  `ppu_stat_test.gb`, `apu_quirks_test.gb`, `oam_dma_test.gb`,
  `hdma_gdma_test.gb`, `boot_state_test.gb`, `ppu_fifo_test.gb`,
  `oam_bug_test.gb`, `lcd_glitch_test.gb`, `dma_bus_test.gb`) and a
  "Round 8–10 ROMs" grid with `sgb_test.gb`, `rumble_test.gb`, `ir_test.gb`,
  `stop_test.gb`, `mbc1m_test.gb`, `huc1_test.gb`, `huc3_test.gb`,
  `mmm01_test.gb`, `tama5_test.gb`, `mbc7_test.gb`, `camera_test.gb` and
  `mbc6_test.gb`; a second
  GB/GBC core on a 160×144 partner screen with its own on-screen pad and ROM
  picker (file or test ROM), a Connect/Disconnect button and live transfer
  stats. Coupled cores run in lockstep (256-cycle slices, partner first,
  framebuffer sync per frame) over the serial port; Connect resets both cores
  so serial ROMs start together and the partner runs while the main game
  runs. The app passes `sgb: true` for GB cores (main and link partner), so
  the debugger System tab always has the SGB rows (hardware/standby, PAL set,
  attributes, MASK_EN). All new and existing GB test ROMs are also available
  as buttons on `gb-test.html`, including the round-8/9/10 ROMs above and
  `timing_test.gb` in `tests/roms/gb/`; the page shows `save-state: v5`, has a
  visible "Rumble output" checkbox that gates the host vibration
  (`navigator.vibrate`), and its Rumble status holds ON for 900 ms after a
  pulse so `rumble_test.gb` stays visibly ON over several frames.
- Resume hint and transport wrap round 23: `settings.lastRom` stores the last played test ROM (`{ kind: 'test', system, name, file }`) or local file (`{ kind: 'file', system, name }`), sanitised by `sanitizeLastRom`; the demo autostart and an explicit Demo are not stored. On the next start `#resume-hint` sits above the stage (outside `#play-area`) and only offers, never auto-starts: the main button reads **Weiter mit {name}** / **Continue with {name}** with a system badge, the 44×44 close button hides the hint for the session. A test ROM loads on click; a local file opens the file chooser (**ROM erneut öffnen: {name}**). The hint follows the DE/EN switch. Under 480 px height the touch overlay hides while the hint is visible so both never overlap at 568×320. The transport bar (`.transport`) wraps at narrow widths (`flex-wrap: wrap; row-gap: 6px`; ROM chip max 200 px) so two rows fit beside the open 1280 px debugger dock; at ≤640 px it stays one scrollable row, and from 1024 px the existing dock drawer overlays the stage.
- ROM picker round 24: the accuracy chips **Alle (198) / Exakt (151) / Teilweise (45) / Nicht bestimmbar (2) / Grob (0)** (DE) / **All / Exact / Partial / Not determinable / Approximate** (EN) sit above the search (`#rom-picker-accuracy`, counts from `accuracyCounts`) and combine with search and system chips. NES mapper ROMs take their status from `nes-mappers.js` via `romAccuracy(entry)` (exact, partial, undetermined or approximate; entries carry a `mapper` field in `rom-catalog.js`); every other test ROM counts as exact. Every option has a 44×44 star button (`aria-pressed`, DE/EN label) that must not load the ROM: it toggles the entry path in `settings.favorites` (`sanitizeFavorites`, localStorage only, no auto-start, no server), and the **Favoriten / Favourites (n)** chip filters across systems. On short landscape screens (≤640 px wide, ≤480 px high) the accuracy chips share a row with the search and the hit-count line is visually hidden so the list keeps 94 px at 568×320; all chips stay 44 px high.
- ROM picker and mapper table round 25: the five round-31 ROMs carry a `topic` (`savestate`, `audio`, `mapper`) and a short `summary` (`{ de, en }`) in `rom-catalog.js`; labels read `Save-State · …`, `Audio/OPLL · …`, `Mapper · …`, the picker search also matches the topic words (`save-state`, `opll`, `audio`, `mapper`), and the ROM info line plus the option tooltip show the summary (`catalogSummary(file, lang)`). `nes-mappers.js` marks mapper 85 as `partial` (real OPLL port; remaining limits: no resonator on VRC7b, no analog DAC/mixer, no rhythm mode) and left only mapper 247 `approximate` (`APPROXIMATE_MAPPER_COUNT = 1`; reclassified in round 26); `rom-info.js` knows sub-mappers 1 = VRC7b and 2 = VRC7a, so submapper 2 no longer triggers the unknown-submapper warning. The picker modal is anchored at the top (`margin-top: 12px`, `max-height: min(780px, calc(100dvh - 160px))`; at ≤480 px height `margin: 4px auto`) so the 191-entry card ends above the transport bar at 1280×800 and 1024×768. The mapper subtitle since round 26 reads `Alle {count} Mapper-IDs, die der NES-Kern unterstützt. Grob nachgebildet: {approx}. Nicht bestimmbar (Fallback): {undetermined}.`
- ROM picker, mapper table, ROM info and debugger round 26:
  - **Catalog:** the seven round-32 ROMs `polycore-mmc3-rev-a.nes`, `polycore-mmc3-rev-b.nes`, `polycore-mmc3-rev-c.nes`, `polycore-mmc3-mcacc.nes` and `polycore-timing-ntsc.nes`, `polycore-timing-pal.nes`, `polycore-timing-dendy.nes` carry `topic` `mmc3` (labels `MMC3-IRQ · …` / `MMC3 IRQ · …`) or `timing` (`Timing · …`) and a short DE/EN `summary` (`catalogSummary`); the picker search also matches the topic words (`mmc3`, `irq`, `revision`, `mc-acc`, `prescaler`, `reload lockout`, `timing`, `ntsc`, `pal`, `dendy`, `byte 12`). The four MMC3 ROMs map to mapper 4 (`partial`), the three timing ROMs to mapper 0 (`exact`); accuracy counts are 191 total, 151 exact, 38 partial, 2 undetermined (the two mapper 247 ROMs), 0 approximate.
  - **Mapper table and counts:** mapper 247 is no longer `approximate`: `mapperStatus()` returns `undetermined` for it, `UNDETERMINED_MAPPER_COUNT = 1` and `APPROXIMATE_MAPPER_COUNT = 0`. Its board reads `nicht bestimmbar / Fallback (undokumentiert)` / `not determinable / fallback (undocumented)` and its limits cite the core documentation: no NESdev mapper-247 page or NES 2.0 submapper entry, FCEUX registration commented out, no Mesen/MesenCE mapper-247 code, MAME marks the number unused, no public schematic/board name/bank register definition; the deterministic fallback stays without any claim about real hardware. The dialog subtitle reports both counts, the filter chips are `Alle (73)`, `Nicht bestimmbar (1)` and `Nur grob nachgebildet (0)` (the last opens the empty state), the badge is `Nicht bestimmbar (Fallback)` with a dashed warning outline, and the legend explains the new status. Status totals match the core's 73 mapper IDs: 42 full, 30 partial, 0 approximate, 1 undetermined. Mapper 4's note now names the IRQ revisions A/B/C/MC-ACC via NES 2.0 submappers (0 = MMC3B, 1 = MMC6, 2 = MMC3C, 3 = MC-ACC, 4 = NEC MMC3A, 5 = T9552), the three-M2-low A12 filter and the reload lockout.
  - **ROM info:** `inspectNesRom()` adds `timing`/`timingByte` from NES 2.0 byte 12 (NTSC, PAL, multi-region, Dendy; reserved bits fall back to NTSC; plain iNES reports null) and `irqRevision` for NES 2.0 mapper 4 (submapper 0/1 → `B`, 2 → `C`, 3 → `MC-ACC`, 4 → `A`, 5 → `B`, unknown → `B` fallback), exported as `MMC3_IRQ_REVISIONS`, `mmc3IrqRevision()` and `timingText()`. `nesMapperName(4, n)` adds `MMC3C`, `MC-ACC` and `MMC3A`; the info line shows `Submapper n` (also for submapper 0 on mapper 4), `MMC3-IRQ-Revision X` / `MMC3 IRQ revision X` and `Timing: NTSC/PAL/Dendy` right after the mapper/support flag (before mirroring and sizes) so the new fields stay visible in the narrow status line; Dendy is shown as `Dendy`, never as PAL. Mapper 247 is marked `⚠ nicht bestimmbar (Fallback)` / `⚠ not determinable (fallback)` instead of approximate.
  - **Debugger/adapter:** `getDebugSnapshot().mapper.irqRevision` and `getGraphicsSnapshot().mapper.irqRevision` expose the running core's `mapper.irqRevision` (`A`, `B`, `C` or `MC-ACC`; `null` for other mappers). The debugger NES System tab adds an `IRQ revision` row right under `Mapper` with the revision and a short explanation (old style NEC, Sharp new style, hard-wired mirroring, A12 falling-edge prescaler).
- ROM picker, MMC5 debugger, estimates and save-state mapper blocks round 27:
  - **Catalog:** the seven round-33 ROMs `polycore-mmc5-memory.nes`, `polycore-mmc5-nametables.nes`, `polycore-mmc5-graphics.nes`, `polycore-mmc5-audio.nes`, `polycore-mmc5-irq.nes`, `polycore-mmc5-multiplier.nes` and `polycore-mmc5-savestate.nes` carry `topic` `mmc5` (label prefix `MMC5 · …`), map to mapper 5 and have a short DE/EN `summary` (`catalogSummary`). The existing `polycore-mmc5a.nes` also gets the `mmc5` topic and a summary that names the MMC5A pin estimate. `ROM_TOPICS`/`TOPIC_LABEL_KEYS` include `mmc5` (`MMC5`), the search also matches MMC5 words (`mmc5`, `exram`, `extended attributes`, `fill`, `nametable`, `vertical split`, `multiplier`, `pcm`, `pulse`, `snoop`, `bank`). Accuracy counts are 198 total, 151 exact, 45 partial (seven more mapper 5 ROMs), 2 undetermined, 0 approximate; the picker fallback and subtitle say 198 ROMs. `scripts/check-rom-catalog.mjs` has no script-only supplement any more: it compares `ROM_CATALOG` directly (198 files = 198 entries: 108 NES, 83 GB, 7 SMS/GG).
  - **Mapper 5 hints:** mapper 5 remains `partial` (known model limits) and its note/limits now name MMC5A (`$5207`-`$520A` pins, 16-bit CPU timer) and label the two known limits as **estimates, not errors**: MMC5A pin inputs read 0 and the hardware pulse polarity/analog filter/DAC network are not modelled. `romInfo` adds the info hint `ℹ Hinweis: MMC5A-Pins und Audio-Polarität sind Schätzungen` / `ℹ Note: MMC5A pins and audio polarity are estimates` for supported mapper 5 ROMs (no `⚠`, never a warning).
  - **Debugger MMC5 panel:** `getGraphicsSnapshot().mmc5` only copies fields the core actually provides (typed arrays from the core included; `lastChrSet` normalised to boolean) and adds `isMmc5a` plus `mmc5a { portControl, portData, timerValue, timerRunning, timerIrqFlag }`; a mapper without the new fields yields only `exram`/`prgRegs`, so nothing is invented. `mmc5SummaryRows()` shows readable rows for `PRG mode`, `CHR mode`, `ExRAM mode`, `PRG regs $5114-$5117`, PRG slots, `CHR regs $5120-$5127`, `CHR regs 2 $5128-$512B`, `Nametable $5105` (decoded CIRAM 0/1/ExRAM/Fill per page), `Fill tile/palette`, `Split`, `IRQ $5203/$5204` (target, pending, in-frame, `$5204` value with bit 7 pending/bit 6 in-frame), `Multiplier` (operands, product, low/high), `PCM`, `MMC5A pins` (estimate) and `Audio polarity` (estimate). Missing values read `not available`; the panel hint explains the rows, the estimates and the ExRAM pages.
  - **Save-state shelf:** `saveStateMapperBlocks()` reads the NES2 `payload.mapper` sub-block (`name`, `version`); each shelf slot row appends `· Mapper MMC5 v1` (DE/EN key `shelf.mapperBlock`, full text also as `title`), while NROM, legacy v1 and malformed states add nothing. The slot still shows its state version (`· v2`).
- MMC5 round 34, ExRAM arbitration, state details and responsive check round 28:
  - **Catalog:** 200 ROMs (110 NES, 83 GB, 7 SMS/GG). `polycore-mmc5-exram-arbitration.nes` (`MMC5 · ExRAM-Arbitration (Modus 0/1 vs. 2/3)`) and `polycore-mmc5-split.nes` (`MMC5 · Split-Fetch (Grenze, Fine-X, Scroll)`) carry mapper 5, topic `mmc5`, DE/EN summaries (same-dot rule, `x = 8·T − (SCX & 7)`, ten configurations, scroll wrap) and the shared MMC5 search words (`arbitration`, `gleichtakt`, `conflict`, `same-dot`, `split-fetch`, `fetch`, `scroll`, `fine-x`, `prefetch`). Accuracy counts: `Alle (200)` / `Exakt (151)` / `Teilweise (47)` / `Nicht bestimmbar (2)` / `Grob (0)` (EN `All` / `Exact` / `Partial` / `Not determinable` / `Approximate`); `Alle 200 ROMs` fallback in `index.html`. `scripts/check-rom-catalog.mjs` compares `ROM_CATALOG` directly again (`CATALOG_SUPPLEMENT` removed): 200 files = 200 entries, 0 missing/extra.
  - **ROM info and mapper note:** for supported mapper 5 ROMs `formatNesRomInfo()` adds two `ℹ` hints (never `⚠`): documented facts (`Audio-Polarität (Pulse invertiert, PCM 2× linear)`, `Split x = 8·T − (SCX & 7)`, `ExRAM-Regel (Modus 0/1 CPU gewinnt, Modus 2/3 PPU gewinnt)`) and four model limits (`analoges Audio-Netz`, `ExRAM-Gleichtakt nur Modell`, `MMC5A-Pins ohne Strobe`, `PRG-RAM als 64-KiB-Superset`). The mapper-5 table note names the same documented parts and four limits; mapper 5 stays `partial` (42 full / 30 partial / 0 approximate / 1 undetermined). Catalog summaries for `polycore-mmc5-audio.nes` (documented polarity/PCM 2×, analog network not modelled) and `polycore-mmc5a.nes` (pin inputs static 0, `$5800–$5BFF` without strobe) are updated.
  - **Debugger MMC5 tab:** new rows `ExRAM arbitration` (CPU/PPU win counters and same-dot rule per mode), `ExRAM pending writes` (count plus dot/address/value/previous/mode) and `Last ExRAM conflict` (dot/address/mode/winner); missing core fields read `not available`, an empty pending list reads `none` and a real `null` conflict reads `none yet`. The `Split` row names the boundary formula, `Audio polarity` shows `documented · inverted pulses, PCM 2× linear` (analog pin-2 network not modelled), and `MMC5A pins` names static 0 inputs and memoryless `$5800–$5BFF` without strobe. Adapter `mmc5` snapshot copies `exramArbitration`, `exramPendingWrites` and `exramLastConflict` only when the core provides them, including typed-array-safe copies; sparse mapper objects still yield only `exram`/`prgRegs`.
  - **Save-state UI:** `saveStateMapperBlocks()` keeps returning `{ name, version }` for MMC5 v1 blocks (old states load unchanged) and adds `mmc5: { exramArbitration, exramPendingWrites, exramLastConflict, ppuTotalDots }` for MMC5 v2 blocks (fields read from `payload.mapper.state` and `payload.ppu.totalDots`; missing/partial fields are null or omitted, never invented zeros). The shelf slot meta still shows `· v2 · Mapper MMC5 v2`; a second `.slot-mapper-details` line shows `MMC5 v2: ExRAM Siege CPU 5 / PPU 3 · Pending-Writes … · Letzter Konflikt … · PPU-Dots …` (also in the `title`), in DE and EN.
  - **Responsive check (round 27 follow-up):** browser checks via the preview at 1280×800, 390×844 and 844×390 (DE, no screenshots required): picker, MMC5 debugger and save-state shelf fit each viewport and scroll where needed (details in Verified).
- Test ROM quick picker round 22: the topbar button **ROMs…** (`#rom-picker-btn`)
  opens `#rom-picker-dialog` with a search field (file name, German/English
  label, mapper, system words; accent-insensitive), system chips with counts
  (All 198, NES 108, Game Boy 83, SMS/GG 7), a live hit count (`role=status`),
  groups with `x of y` counters and an empty state with a reset button. All
  198 files from `tests/roms/` are listed, including the 27 NES mapper ROMs
  from round 28 (`polycore-mapper15.nes` … `polycore-mapper255.nes`), the
  three round-29 ROMs (`polycore-mapper115.nes`, `polycore-mapper90b.nes`,
  `polycore-mapper255-ram.nes`), the four round-30 ROMs
  (`polycore-mapper19-audio.nes`, `polycore-fme7-512k.nes`,
  `polycore-vrc7b.nes`, `polycore-mmc5-scanline.nes`), the five round-31
  ROMs (`polycore-savestate-midframe.nes`, `polycore-savestate-dmc.nes`,
  `polycore-savestate-irq.nes`, `polycore-vrc7-fm.nes`,
  `polycore-mapper247-banking.nes`) and the seven round-32 ROMs
  (`polycore-mmc3-rev-a.nes`, `polycore-mmc3-rev-b.nes`,
  `polycore-mmc3-rev-c.nes`, `polycore-mmc3-mcacc.nes`,
  `polycore-timing-ntsc.nes`, `polycore-timing-pal.nes`,
  `polycore-timing-dendy.nes`), the seven round-33 MMC5 ROMs
  (`polycore-mmc5-memory.nes`, `polycore-mmc5-nametables.nes`,
  `polycore-mmc5-graphics.nes`, `polycore-mmc5-audio.nes`,
  `polycore-mmc5-irq.nes`, `polycore-mmc5-multiplier.nes`,
  `polycore-mmc5-savestate.nes`). Keyboard:
  type to search, ArrowDown/Enter in the search field focuses or loads the
  first hit, ArrowUp/Down/Home/End move through the list, chips support the
  arrow keys, Escape clears the query first and then closes the dialog. The
  footer button opens `#mapper-dialog`: the searchable 73-row NES mapper table
  (ID, name, board, note + known gaps, status badge Implemented / Partial /
  Not determinable (fallback) / Approximate), a **Not determinable** chip
  (1 row: 247), an **Approximate only** chip (0 rows since round 26), a
  legend and empty state. All
  dialog controls (search, chips, options, close, footer buttons) are at least
  44 px high; the ROM info line also shows the iNES mirroring, marks mapper 247
  as `⚠ nicht bestimmbar (Fallback)` / `⚠ not determinable (fallback)` and
  approximate mappers with `⚠ approximate` / `⚠ grob nachgebildet`, and adds
  `Submapper n`, `MMC3-IRQ-Revision X` and `Timing: NTSC/PAL/Dendy` for NES 2.0
  headers plus the `ℹ` estimate hint for mapper 5. Mapper 5 stays `partial`
  (42 full / 30 partial / 0 approximate / 1 undetermined).
- Test ROM selection round 15: the topbar test ROM picker (round 22:
  `#rom-picker-btn` / `#rom-picker-dialog`, formerly `#test-rom-select`) also includes
  the example ROM `polycore-example.nes`, the GB round-15/16 ROMs
  (`dma_corners_test.gb`, `cgb_dma_corners_test.gb`, `joypad_corners_test.gb`,
  `ppu_round16_test.gb`, `ram16_test.gb`, `sgb_round16_test.gb`,
  `mbc1_2x512_test.gb`), the NES test ROMs through round 27 (e.g.
  `polycore-vrc7.nes`, `polycore-action53.nes`, `polycore-cheapocabra.nes`,
  `polycore-sugar8237.nes`, `polycore-quattro.nes`, `polycore-apu27.nes`,
  `polycore-input27.nes`) and all seven SMS/GG test ROMs from
  `tests/roms/sms/` (`polycore-sms-demo.sms`, `polycore-sms-vdp.sms`,
  `polycore-sms-sound.sms`, `polycore-sms-psg-ramp.sms`,
  `polycore-mapper-test.sms`, `polycore-gg-demo.gg`, `polycore-gg-sound.gg`).
  The link panel keeps its earlier grids. `?rom=polycore-example.nes` loads
  that ROM directly on start.
- Test ROM selection round 14: the topbar test ROM list (round 22:
  `#rom-picker-btn` / `#rom-picker-dialog`) is reachable on every system,
  including NES, and loads
  the Round-14 GB ROMs `lyc_vblank_test.gb`/`timer_corners_test.gb` or the NES
  mapper test ROMs `polycore-mapper6.nes` (MMC3-Klon), `polycore-axrom.nes`
  (AxROM), `polycore-mmc2.nes` (MMC2), `polycore-mmc4.nes` (MMC4),
  `polycore-colordreams.nes` (Color Dreams), `polycore-gxrom.nes` (GxROM)
  and `polycore-camerica.nes` (Camerica). The link panel has a matching
  **Round 14 ROMs** row, and `gb-test.html` has buttons for both new GB ROMs
  (37 ROM buttons in total).
- Link cable (GB/GBC) round 13/14: a **Ring** selector links 2, 3 or 4 GB/GBC
  cores; the **Cores** list shows one row per partner (core 2–4) with **Load
  ROM**, **Show** (switches the partner preview/pad to that core) and
  **Remove**. The **Link delay** slider (0–512 T, step 16) sets
  `linkCableDelay` in settings (0–65535) and applies live to all linked cores;
  since round 14, non-zero delay and 3-/4-core rings call the native WASM
  exports `gb_set_serial_cable_delay` and `gb_serial_connect_ring` directly
  (`JsSerialRingBridge` is gone); `LinkCable` counts ring edges natively in
  the member callback. Each ring edge has its own pair statistics row (2 cores
  = 1 pair, 3 cores = 3 pairs, 4 cores = 4 pairs) with direction, last bytes
  and total; member statistics are also shown in the footer. A **Round 13
  ROMs** grid loads `apu_amp_lfsr_test.gb`, `apu_quirks_test.gb`,
  `link_echo_cgb_master.gb` and `link_echo_cgb_slave.gb`, the **Round 14
  ROMs** grid loads `lyc_vblank_test.gb` and `timer_corners_test.gb`, and the
  partner row has a **CGB Slave** button. When the main CGB core runs in
  double speed with a DMG partner, the panel shows the **Doppeltempo-Hinweis**:
  the CGB fast clock (SC.1=1) is 524288 Hz, above the DMG 500 kHz limit, so
  the DMG partner is not clocked and the CGB master reads `$FF`.
- GB/GBC audio debugger round 13/14: the Audio tab adds **PCM12**/**PCM34**
  (`FF76`/`FF77`, read-only CGB direct taps for CH1–CH4; DMG shows `$FF`; read
  since round 14 through the WASM export `gb_pcm`) and an **Audio output** row
  with the last drained host block's Peak/RMS and queued sample frames. The
  CGB PCM/DAC signal is mixed into the normal host audio path and can be
  checked audibly with `apu_amp_lfsr_test.gb` or a CGB ROM with active PCM
  channels.
- Link cable (SMS/GG): the same panel couples two SMS or GG cores. **Same
  ROM** loads the current ROM into the partner instance, **Load partner
  ROM…** accepts `.gb`, `.gbc`, `.sms` and `.gg` files, and the toggle button
  reads **Link starten** (or **Link trennen** while connected). Starting the
  link resets both cores together; the partner canvas resizes to 256×192
  (SMS) or 160×144 (GG), and the stats line always shows sent/received bytes
  per side plus the last bytes. Counters are read from the adapters through
  `LinkCable.syncSerialStats()` without double counting. The **SMS/GG ROMs**
  quick row loads `polycore-sms-vdp.sms`, `polycore-sms-sound.sms`,
  `polycore-gg-sound.gg`, `polycore-sms-psg-ramp.sms` and
  `polycore-mapper-test.sms`; **Reset stats** re-bases the absolute SMS/GG
  counters (`LinkCable.resetStats()`) without disconnecting.
- SMS/GG audio and debugger: Game Gear stereo is kept as separate left and
  right channels (`AudioEngine.pushStereo`), never averaged to mono; the PSG
  debug tab lists left/right levels for every channel plus mix, DAC curve and
  low-pass. The SMS/GG debugger also has a **System** tab with VDP mode
  (192/224/240), PAL/NTSC, SMS1 quirks, GG ghosting and strength, link cable
  status, lightgun coordinates, 3D glasses state and `Save state v3 · SMS/GG`;
  the GB System tab adds **Speed** (`Double Speed`/`Normal Speed`), **Color
  correction** (`on`/`off`, default off) and `Save state v5 · PGB1`. Long
  labels wrap.
- SMS/GG test page: `gg-test.html` is a standalone smoke-test page with
  buttons for `polycore-sms-vdp.sms`, `polycore-sms-sound.sms`,
  `polycore-gg-sound.gg`, `polycore-sms-psg-ramp.sms`, `polycore-mapper-test.sms`
  (plus the SMS/GG demos), options for PAL, SMS1 quirks, GG ghosting +
  strength, 3D glasses and lightgun, and a status block with VDP geometry,
  PSG per-channel levels, L/R mix, DAC curve, low-pass and link state.
  PAL/quirks/ghosting/strength/3D changes apply live through
  `SmsAdapter.applyOptions` without booting or reloading the ROM.
- Volume slider and mute, with a small chiptune audio unit in the mock core
  (Web Audio starts on the first click or key press). Since round 14 the
  `AudioEngine` compensates device latency (`baseLatency + outputLatency`,
  clamped to 500 ms) with a scheduling lead of `max(10 ms, 60 ms − latency)`,
  analyses every queued mono/stereo block for Peak/RMS and resets both on
  `flush()`. The transport bar shows a small **Peak/RMS** meter (`#audio-meter`,
  two bars plus percentages, tooltip with the WebAudio latency in ms), so
  audible output is visible for every core.
- Toggleable debugger dock: CPU registers and flags (NES: 6502 A/X/Y/P/PC/SP
  with N/V/D/I/Z/C flags; GB/GBC: SM83 A/B/C/D/E/H/L/F + PC/SP, pairs BC/DE/HL,
  flags Z/N/H/C and a Mode counter DMG/CGB; SMS/GG: Z80 A/F/B/C/D/E/H/L +
  IX/IY/I/R/PC/SP, pairs BC/DE/HL/IX/IY, alternate registers AF'/BC'/DE'/HL',
  flags S/Z/H/PV/N/C and interrupt status IM/IFF1/IFF2/HALT/EI delay/IRQ/NMI;
  Mock-8: pair layout), disassembly around PC (6502 decoder on the NES, SM83
  decoder in `gb-disasm.js` on GB/GBC, Z80 decoder in `sms-disasm.js` on
  SMS/GG), memory hex viewer with
  jump-to-address/paging/follow-PC, breakpoints (gutter click or address entry),
  step instruction, run/pause/reset, frame and tick counters, live refresh
  while running. On the NES core the memory viewer reads `$2000-$401F`
  side-effect free via the core's peek access (`Nes.peekRead`): PPU flags and
  latches, VRAM addresses, the APU frame IRQ and controller shift registers
  stay untouched. The debugger's "PPU Graphics" section shows real graphics
  for NES, GB/GBC and SMS/GG; Mock-8 hides it.
  - **NES**: Nametable tab with a 256×240 tilemap of the actual PPU output
    (scroll X/Y, horizontal/vertical/four-screen/single-screen mirroring,
    sprite overlay toggle, tile click info with index, palette, attribute,
    nametable/bank and tile coordinates); the Hex view keeps the bank switch
    between `$2000-$27FF` and the four-screen bank `$2800-$2FFF`. Also
    Patterns (both 4 KiB banks as 128×128 previews), OAM (64 sprites with
    X/Y/tile/flags), Palette (BG 0–3 + SPR 0–3 swatches), **MMC5** (1 KiB
    ExRAM as 256-byte hex pages with Prev/Next; PRG `$5114`–`$5117` and
    `$8000`–`$E000` slots with RAM/ROM bank and write protect; CHR
    `$5120`–`$512B` plus `$5130`; vertical split line/threshold/bank/active;
    IRQ `$5203`/`$5204`/PCM IRQ; PCM/multiplier; nametable mapping) and
    **APU Mixer** (per-frame bars for the last 60 frames for Pulse 1/2,
    Triangle, Noise, DMC, MMC5 PCM and Mix, with current level and peak %)
    and **System** (round 14: `Mapper MMC4 · #10` style mapper name/number,
    iNES format, PRG/CHR ROM/RAM sizes, PRG RAM, mirroring, scroll X/Y and
    sprite size, from `gfx.mapper`/`gfx.cartridge` through `nesSystemRows()`).
    Both read `gfx.mmc5` and `gfx.apuMixer` from the side-effect-free NES
    snapshot; the mixer history resets on loadROM/reset/loadState.
  - **GB/GBC**: Tilemap (32×32 map, BG/WIN switch, scroll viewport or window
    outline in cyan, CGB attributes), Patterns (`$8000` unsigned and `$8800`
    signed, 128×128 tiles with palette colours), OAM (40 sprites with Y, X,
    tile, flags, size), Palettes (DMG BGP/OBP0/OBP1 shade mapping or CGB BG
    and OBJ palettes 0–7 with RGB555 hex), LCD (LCDC, STAT, LY, LYC,
    SCX/SCY, WX/WY plus PPU FIFO counts, fetcher step/timer/tile, Mode 3
    length/pixel position, sprite fetches and LCD quirk state), Serial (SB, SC
    with clock/fast-clock note, running transfer or idle, linked yes/no),
    Audio (NR52, active channels, NR50, NR51) and System (ROM info with mapper
    type incl. MBC1M/HuC1/HuC3/MMM01/TAMA5/MBC7/Camera/MBC6 and rumble bit,
    Save state `v5 · PGB1` with legacy-conversion note, Rumble
    output for MBC5/MBC7, SGB status with PAL set, 20×18 attributes and
    MASK_EN, IR port FF56 sender/receiver plus HuC1/HuC3 IR, MBC6 flash
    flags, MBC7 sensor X/Y
    and EEPROM state with EWEN/words, Camera capture status, registers and a
    rendered 128×112 mock image, KEY1 double-speed state, boot ROM/FF50, OAM
    DMA and HDMA1–2, HDMA3–4, HDMA5 and GDMA registers). The data comes from a
    side-effect-free `PGB5` peek of the live WASM core via
    `getGraphicsSnapshot()`; `PGB1` magic, version 5.
  - **SMS/GG**: the "PPU Graphics" section gets a third tab bar with VRAM
    (16 KiB in 256-byte pages, Prev/Next), CRAM (32 colours with SMS 6-bit or
    GG 12-bit RGB hex and register bytes), Sprites (Mode-4 64-entry or TMS
    32-entry SAT list with Y/X/screen X/tile/attributes, size, zoom, flags and
    off-screen dimming), Registers (R0–R10 decoded: mode, display, IRQ
    enables, TMS/Mode-4 table bases, SAT size, backdrop, scroll, line IRQ
    reload), Line IRQ (line IRQ enabled/pending, down-counter/reload, VDP
    line/dot, VBlank IRQ, status flags, IRQ line), Scroll (R8/R9, latched Y,
    H/V scroll locks, name table base), PSG (CH1–CH3 tone period/volume in dB
    and output level, GG stereo port `$06`, active register latch, clock
    accumulator, per-channel L/R levels and L/R mix with DAC curve and
    low-pass), System (VDP mode 192/224/240, PAL/NTSC, SMS1 quirks, GG
    ghosting with strength, link cable status with baud/TX/RX/peer/last
    bytes, lightgun coordinates, 3D glasses) and Z80 (main and alternate
    registers, pairs, flags, IM/IFF/IRQ/NMI/EI-delay/HALT, I/R, cycles). The
    data comes side-effect free from `getGraphicsSnapshot()` (`kind: 'sms'`)
    via `debugger/src/sms-graphics.js`.
  BRK is shown as a transient status/toast while the CPU keeps running; a
  JAM/KIL halt freezes the CPU and shows Halted.

- NES input recording and replay (round 17, German UI): the transport button
  **Aufnahme** opens the dialog **Eingabeaufnahme**. **Aufnahme starten**
  records the NES controller input per frame with a state checksum; stopping
  shows the length (`156 Frames · 2,60 s`, start frame) in the dialog and in
  the status bar (`#recording-info`). **Als JSON herunterladen** saves the
  recording (`polycore-aufnahme-<rom>-<timestamp>.json`); **Aufnahme laden…**
  loads a JSON file again, rejects foreign, incomplete or invalid data with a
  readable German message, and shows the loaded length and frame range.
  **Abspielen** cold-resets the cartridge/core (`resetCold()`), applies the
  recorded buttons frame by frame and compares every frame checksum: the
  result is either `Lauf identisch · N Frames ab Frame S verglichen` (detail
  `Alle Frame-Prüfsummen stimmen mit der Aufnahme überein.`) or `Abweichung ab
  Frame F · C von N Frames` with the first expected/actual checksum; a summary
  also appears in the status bar and as a toast. **Wiedergabe stoppen** ends a
  running replay; **Fertig** closes the dialog. The dialog stays usable while
  the game runs and blocks global shortcuts while open; GB/GBC/SMS/GG/Mock-8
  cores show that recording needs the NES core.
- Save-state warning (round 17): when `loadState` rejects a slot (wrong
  version, foreign ROM checksum, missing checksum, incomplete or invalid
  state), the save-state shelf shows a banner (`#shelf-alert`) with a German
  explanation and the exact core message (e.g. `Unsupported NES save state
  version 99 (expected 1)` or `NES save state belongs to a different ROM
  (state checksum …, current ROM checksum …)`), the slot meta gets
  `abgelehnt: <core message>`, a toast reads `Zustand nicht geladen: <core
  message>`, and the running machine keeps its state. The banner has a 44 px
  close button.
- Rewind with recording (round 17): the checkbox **Aufnahme mit abspielen beim
  Zurückspulen** (`rewindReplay` setting, default off) in the recording dialog
  makes a finished rewind resume the run and automatically replay the loaded
  recording from the current frame; the result is shown like a manual replay.
  Without the checkbox (or without a loaded recording) rewind still stops in
  `Paused` after release.
- 44 px touch targets (round 17): transport buttons, recording dialog buttons
  and toggles, Play-toolbar buttons (including Exit) and the small touch
  buttons (`SELECT`, `START`, rewind) are at least 44×44 px; the D-pad is at
  least 44 px per button. On short landscape screens (568×320) the A/B buttons
  move up and the bottom touch row narrows so no touch button overlaps the
  canvas or another button.
- Round 16 NES rewind and colour control: hold `Backspace` or the transport/
  Play-toolbar/Touch rewind button to rewind 60 frames/s back through the
  core's ring buffer; `Rewind x.x / y.y s` in the status bar and Play toolbar
  comes from `getRewindInfo()` and follows the Controls-dialog rewind length
  (1–30 s, default 5 s, live re-applied). Rewinding has its own blue state
  (`REWIND` status, stage outline, badge `#rewind-indicator`, pressed buttons,
  debugger badge) and stops on the oldest snapshot into `Paused`. The debugger
  Palette tab has Grayscale/Red/Green/Blue switches that write real PPUMASK
  through `setPpuMask()`; meta line, swatches, pattern previews and tilemap
  apply grayscale/emphasis (0.84 attenuation, `$xE/$xF` unchanged, PAL/Dendy
  red/green swap) like the PPU. The four new mapper/test ROMs
  (`polycore-mapper22.nes`, `polycore-namco163-8ch.nes`,
  `polycore-vrc2b.nes`, `polycore-vrc2c.nes`) are in the topbar select.

## Shortcuts

| Key | Action |
| --- | --- |
| `P` | Pause / resume |
| `Backspace` (hold) | Rewind |
| `.` | Step one frame |
| `F2` | Reset console |
| `F10` | Step one instruction |
| `` ` `` | Toggle debugger |
| `M` | Mute / unmute |
| `F5` / `F8` | Save / load the active save slot |
| `?` | Open / close the shortcut help dialog |
| `Ctrl+O` / `Cmd+O` | Open ROM file picker |

Shortcuts are ignored while typing in an input or text field, while a dialog
is open, or during key capture. The **Hilfe** button (`?`) in the transport
bar opens the short shortcut help dialog with save, load, rewind and pause in
the active language. In the Controls dialog: click a binding, press a key or
gamepad button, `Esc` cancels.

## Layout

```
frontend/
  index.html            page shell (dark UI)
  gg-test.html          standalone SMS/GG test page (test ROMs, options, status)
  serve.mjs             tiny static server (repo root: /frontend/, /debugger/,
                        /core/, /systems/, /tests/roms/, /tests/psx/)
  src/
    app.js              app controller (loop, transport, save states, wiring)
    styles.css          UI styles
    core-interface.md   core contract (v1), NES/GB/SMS/PSX adapter notes/gaps, Mock-8 reference
    systems.js          system catalogue (resolution, PAR, fps, extensions; GB/GBC and SMS/GG separate)
    core-registry.js    system -> core factory map (NES -> NesAdapter, GB/GBC -> GbAdapter, SMS/GG -> SmsAdapter, PS1 -> PsxAdapter, Mock-8 fallback)
    nes-adapter.js      bridges the core interface <-> core/ + systems/nes/
    gb-adapter.js       bridges the core interface <-> systems/gb/ WASM core (DMG/CGB)
    sms-adapter.js      bridges the core interface <-> systems/sms/ core (SMS/GG)
    sms-disasm.js       Z80 disassembler (main, CB, ED, DD/FD, DDCB/FDCB)
    psx-adapter.js      bridges the core interface <-> systems/psx/ R3000A core (PSX, plain-text hex programs)
    psx-disasm.js       MIPS-I (R3000A) disassembler
    link-cable.js       couples two GB/GBC or SMS/GG cores over serial (lockstep frames, stats)
    gb-disasm.js        SM83 disassembler
    mock-core.js        Mock-8 reference core (CPU, memory, audio, save states, debug)
    mock-renderer.js    software renderer for the mock core framebuffer
    mock-font.js        5x7 pixel font
    demo-rom.js         two-pass assembler + built-in demo ROM
    input.js            button bits, key/pad maps, remapping, InputManager
    gamepad.js          German/English gamepad status/list/monitor texts, per-system pad maps
    haptics.js          RumbleController: GB rumble events -> gamepad vibration / phone vibration
    i18n.js             German/English catalogue (DE default), formatNumber, slot date format, shortcut help rows
    perf.js             FPS/frame-time/P95/rewind texts, budget hint, percentile, rewind memory estimate
    display.js          aspect ratio + pixel-crisp canvas sizing helpers
    save-states.js      localStorage save slots
    settings.js         persisted settings
    audio.js            Web Audio wrapper (gain/mute, sample queue, latency compensation, Peak/RMS analysis)
    bytes.js            base64/FNV-1a helpers
    storage.js          localStorage probing + memory fallback
  tests/                node:test logic tests
debugger/
  src/
    debugger-panel.js   DebuggerPanel (core-agnostic DOM component)
    debugger.css        panel styles (scoped under .dbg)
    format.js           hex/address/hex-dump helpers
    nes-graphics.js     DOM-free NES graphics helpers (OAM decode, pattern preview, tilemap render, palette swatches)
    gb-graphics.js      DOM-free GB/GBC helpers (tilemap, patterns, OAM, palettes, LCD/PPU, serial/audio/system rows)
    sms-graphics.js     DOM-free SMS/GG helpers (CRAM colours, VDP mode, sprites, register/IRQ/scroll/PSG/Z80 rows)
    psx-graphics.js     DOM-free PSX helpers (GPR cells, cycle counters, State/COP0/GPU/Memory/System/DMA rows, VRAM readout, not available)
  tests/format.test.mjs
  tests/nes-graphics.test.mjs
  tests/gb-graphics.test.mjs
  tests/sms-graphics.test.mjs
  tests/psx-graphics.test.mjs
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

- Runde 48 (Round 48): Frontend/Debugger 484/484 (`node --test frontend/tests/*.test.mjs debugger/tests/*.test.mjs`, 20,9 s), Root `npm test` 1707/1707 (259,8 s), `npm run roms:check` 342/342 (116 NES, 83 GB, 31 SMS/GG, 112 PSX), `npm run build` 669 files / 63854,2 KiB. **Picker:** new `src/round48-catalog.js` adds 79 generated entries (2 R53 NES ROMs, 3 R54 SMS + 1 GG ROM, 72 R54 Mapper-Stubs, 1 R55 SMS ROM; `scripts/build.js` writes them to `build/roms/` and copies them to `dist/build/roms/`), `PICKER_ROM_CATALOG` has 421 entries (190 NES, 83 GB, 36 SMS/GG, 112 PSX; 341 exact, 78 partial, 2 undetermined), each option shows name, system badge (`ROM_GROUP_BADGES`) and a one-line summary, grouped by system and searchable; `FRONTEND_ROM_CATALOG` stays 342. **SMS/GG VDP tab** (label `VDP`, key `registers`): `smsVdpNamedRows()` shows 13 named TMS9918/SMS rows (video mode, display, R2 name table, R3 colour table, R4 pattern generator, R5 SAT, R6 sprite patterns, R7 backdrop with live CRAM RGB, sprite size/zoom, R1.5 VBlank IRQ with pending, R0.4 line IRQ with pending and reload, plus visible unknown bits from `SMS_UNUSED_MASKS_MODE4`/`_TMS`); raw R0–R10 rows stay below. **NES:** `sprite0History` (last 8 hits) drives the Sprite-0 list with frame/scanline/dot and the System row shows the hit frame; the new `Timing` tab shows PPU position, VBlank start (241/1 NTSC), sprite overflow, sprite-0 timing and DMC loops; the row explains that dot 316 is not an NES VBlank point but the SMS/GG line-IRQ delay (316 dots), shown in the SMS VDP/Line IRQ views. **Layout:** 32 px minimum targets, 44 px picker clear button, visible focus ring, reduced motion, `.dbg-body` scrolls on its own while the stage stays fixed. Browser smoke DE at 1280×720, 1440×900 and 1920×1080: picker `76 von 421` (`r54`: NES 72, SMS/GG 4), NES `polycore-sprite0.nes` Timing tab with 5 rows and 8 sprite-0 hits, SMS `polycore-r54-sms-overflow-off.sms` VDP tab with 13 named rows, SMS Line IRQ pending; no page overflow, dock 512 px, no console errors. Screenshots `out/round48-{picker,nes-timing,sms-vdp}-{1280x720,1440x900,1920x1080}.png` plus `out/round48-nes-sprite0-1280x720.png` and `out/round48-sms-lineirq-1280x720.png`. Only `frontend/`, `debugger/` and `scripts/build.js` changed; `systems/` stays untouched.
- Runde 47 (Round 47): `node --test frontend/tests/*.test.mjs` 379/379, `node --test debugger/tests/*.test.mjs` 100/100, root `npm test` 1677/1677 (292.95 s), `npm run roms:check` 342/342 (116 NES, 83 GB, 31 SMS/GG, 112 PSX, 0 missing, 0 extra), default `node scripts/check-rom-catalog.mjs` 331/331 (113 NES, 83 GB, 23 SMS/GG, 112 PSX), `npm run build` 589 files / 60663.6 KiB in `dist/`. Only `frontend/` and `debugger/` changed; `systems/`, `core/` and `scripts/` stay untouched. **NES APU Mixer:** `nes-adapter.js` exports the R53 core values (`apuMixer.frameMode5`, `frameIrq`, `frameIrqInhibit`, `frameStep`; per pulse `pulse1`/`pulse2` `{ sweepTarget, muted, period }` via `sweepTarget()`; `dmc` `{ length, sampleLength, address, sampleAddress, dmaActive, dmaHaltCyclesRunning, dmaPending, lastDmaCycles }`). `apuIrqRows()` adds `Frame counter mode` (`4-step`/`5-step` plus `frameMode5`/`frameStep` note), `Pulse 1 sweep` and `Pulse 2 sweep` (`target $XXX · muted/not muted`, or `mute not available`), and `DMC` (`length N B · address $XXXX · DMA halt cycles running/idle · DMA pending`); every field shows `not available`/`nicht verfügbar` when the core or snapshot does not supply it, and the existing `Frame IRQ`, `Frame status reads` and `IRQ poll delay` rows stay. **NES PPU:** `nesPpuDebugFields()` adds `sprite0Hit` (`$2002` bit 6) plus `sprite0HitLine`/`sprite0HitDot` to debug and graphics snapshots (`null` when the core has no hit position), and `left8Background`/`left8Sprites` from PPUMASK bits 1 and 2. `nesSystemRows()` adds `Sprite 0 hit` (`set`/`not set`, `line … · dot …` when present, otherwise `line not available · dot not available`) and `Left 8 pixels` (`BG shown/hidden · sprites shown/hidden`, or `not available`); the SMS/GG tab is unchanged from Round 46. **Catalog:** `FRONTEND_ROM_CATALOG` stays 342 entries; `rom-picker.js` exports 17 `ROM_TOPICS` (`savestate, audio, spu, gte, 3d, debug, tlb, cache, mapper, mmc3, timing, mmc5, dma, cd, video, io, accuracy`) with DE/EN labels, searches name, topic labels/IDs and system words, returns `topic`, `topics` and per-topic `topicCounts` from `filterRomCatalog()`/`filterCdImages()`, and keeps an unknown topic at `all`. The picker adds the popover toggle `#rom-picker-topic-toggle` (`Themen: …` / `Topics: …`) and wrapping panel `#rom-picker-topics` with 18 chips (All plus 17 topics); the status line reads `X von 342` / `X of 342` (empty: `0 von 342 · keine Treffer für „…“` / `0 of 342 · no matches for “…”`). Chips, toggle and search field are 44 px high; the panel wraps, scrolls vertically only, and 390×844 has no horizontal overflow (panel 340 px, dialog 366/366, page 390/390; 1280×800 panel 716 px, dialog 760/760; 844×390 panel 692 px, dialog 720/720). **Debugger persistence:** new `debugger/src/debugger-state.js` stores per-system tabs under `polycore.v1.debugger` (`{ version: 1, tabs: { nes, gb, sms, psx } }`; defaults `nametable, tilemap, vram, state`; invalid tabs fall back to defaults, blocked/corrupt storage is safe). The debugger header adds a 44×44 reset button `[data-dbg-reset-settings]` (`Debugger-Einstellungen zurücksetzen (Tabs, Systeme, FM)` / `Reset debugger settings (tabs, systems, FM)`) that clears the key, restores the default tab, resets the picker system/accuracy/topic/R50 filters, turns `smsFm` off (calling `core.setFmEnabled(false)` on SMS), and shows the DE/EN toast `debugger.resetToast`. Picker filter choices persist in the existing settings store as `pickerFilter`, `pickerAccuracy`, `pickerTopic`, `pickerIncludeRound50` (defaults `all, all, all, true`; sanitized). Browser smoke (DE/EN, 1280×800 / 390×844 / 844×390): picker `342 von 342` / `342 of 342`, 18 topic chips with 44 px height, `MMC5` chip gives `11 von 342`, search `YM2413` gives `1 von 342`, `Sega Master System` gives `31 von 342`, `Save-State` gives `6 von 342`, `MMC5` gives `13 von 342`, no-match shows the empty state; NES `polycore-example.nes` APU Mixer shows `Frame counter mode 4-step`, `Frame IRQ flag yes · inhibit no · 4-step · step 1/2`, `Pulse 1 sweep target $000 · muted`, `Pulse 2 sweep target $000 · muted`, `DMC length 0 B · address $C000 · DMA halt cycles idle`; NES `polycore-scroll-y.nes` System shows `Sprite 0 hit not set` and `Left 8 pixels BG shown · sprites hidden`; SMS `polycore-r52-sms-fm.sms` shows FM `on · FM on · rhythm mode · audio control $03`; saved NES tab `system` survives a reload and the picker filter `NES` survives as `116 von 342`; reset clears `polycore.v1.debugger`, returns to `Nametable`/`Vram`, `Alle (342)`, `smsFm=false`, and shows `Debugger-Einstellungen zurückgesetzt (Tabs, Systeme, FM)`; SMS FM `true` and tab `system` survive a reload, reset turns FM off and returns to the default tab. No `⚠`, no horizontal overflow (page 1280/1280, 390/390, 844/844; dock 511/511 at 1280/844 and 389/389 at 390). Screenshots `out/round47-{picker,nes-apu,nes-system,sms-fm}-{de,en}-{1280x800,390x844,844x390}.png` (24 files).
- Runde 46 (Round 46): `node --test frontend/tests/*.test.mjs` 377/377, `node --test debugger/tests/*.test.mjs` 94/94, root `npm test` 1661/1661 (271.24 s), `npm run roms:check` 342/342 (116 NES, 83 GB, 31 SMS/GG, 112 PSX, 0 missing, 0 extra), default `node scripts/check-rom-catalog.mjs` 331/331 (113 NES, 83 GB, 23 SMS/GG, 112 PSX; `ROM_CATALOG` 315/315, `checkRomCatalog()` default 315/315), `npm run build` 587 files / 60610.4 KiB in `dist/`. Only `frontend/` and `debugger/` changed; `systems/`, `core/` and `scripts/` stay untouched. **GB rewind docs:** the Game Boy rewind ring now uses delta format v2 with LZ4-like block compression (`GameBoy::kRewindDeltaFormat = 2`, keyframes plus compressed delta payloads) and stays outside the save state. Measured memory for a 1800-frame ring with a full picture/palette change and audio on every frame is **33.666.949 B** (1800 full copies would be 543.938.400 B); a normal 1800-frame ring needs **1.700.607 B**. The embedded `GB27` save-state stays **v10 / 14.325 Byte** and loads old v1–v9 states. The new numbers are in `frontend/README.md`, `frontend/src/core-interface.md` (§8) and the `gb-adapter.js` header; no old 549,6-MB numbers existed in `frontend/` or `debugger/` (the old values remain only in `systems/gb/README.md`, untouched). **GG stereo in the PSG tab:** the adapter snapshots now carry `psg.channelStereoLevels` and `psg.channelStereoGains` per channel; `debugger/src/sms-graphics.js` exports `SMS_PSG_STEREO_NOTE` and `smsPsgStereoMeters(gfx)` (per channel `{ channel, label, left, right }` with `route`, signed `level`, `gain`, 0–100 % `percent`, `active`, `text`; SMS both sides route on and equal, GG follows port `$06` — bits 0–3 right, bits 4–7 left — with an attenuation-table fallback when core pairs are missing; missing values read `not available`). The PSG pane shows the compact `[data-dbg-sms-stereo]` L/R bars and `[data-dbg-sms-stereo-note]` above the PSG rows; the Stereo row and the note say that GG loudness comes from the PSG attenuation register and `$06` only switches each side on/off. Browser smoke: `polycore-gg-demo.gg` shows CH1 L off / R +1.00 (100 %), CH2 L −0.82 (82 %) / R off, CH3/4 off; SMS ROMs show identical L/R values (for example `+0.89 on` on both sides). **SMS FM:** `polycore-r52-sms-fm.sms` from `systems/sms/tools/round52-catalog.js` is appended to `FRONTEND_ROM_CATALOG` = 342 entries (116 NES, 83 GB, 31 SMS/GG, 112 PSX; 292 exact, 48 partial, 2 undetermined; group `sms`, path `sms/polycore-r52-sms-fm.sms`, topic `audio`, labels `SMS · Runde 52 · YM2413-FM-Zusatzmodul` / `SMS · Round 52 · YM2413 FM add-on`, keywords `round 52` / `r52` / `ym2413` / `opll` / `fm` / `fmEnabled`); `ROM_CATALOG` stays 315, `checkRomCatalog()` default 315/315, without R51 331/331, with R51 without R52 341/341, with both 342/342; R50 switch off gives 339 entries (116 NES, 83 GB, 31 SMS/GG, 109 PSX; 289 exact); `index.html` fallback is `Alle 342 Testprogramme…`. Setting `smsFm` defaults to `false`; `_coreOptionsFor('sms')` sets `fmEnabled` and `_applyCoreOptionsLive` passes it live; the SMS System tab has the checkbox `[data-dbg-sms-fm-toggle]` with `[data-dbg-sms-fm-state]` and `[data-dbg-sms-fm-hint]`, wired through `actions.onSmsFm` → `_handleSmsFmToggle()`; the switch is disabled on Game Gear. `SmsAdapter.setFmEnabled(on)` also resets the core so ROMs that configure FM only at boot start with the new option; the snapshots expose `fm` (`enabled`, `present`, `audioControl`, `fmOn`, `psgMuted`, `rhythmMode`, 14 `channels` when present, `model` with `tStatesPerUpdate: 72`, `outputDivider: 72`, `channels: 9`, `rhythmVoices: 5`, `mixGain: 1.0`, `analogKind: 'model'` and the source/output/analog notes: 72 CPU T-states per update, zero-order hold, sum / 8192 clamped, no analog DAC, reconstruction filter or external FM/PSG mixer network); save states include `core.fm` only while enabled and old states load unchanged. The System table adds the `FM (YM2413)` row before `Model limits` (`off` default or `on · FM on · rhythm mode · audio control $03` with the model-value note); DE/EN toasts `smsFm.on`/`smsFm.off`, no warning glyph. Browser smoke: R52 loads with the switch off and row `off`; switching on shows `on · FM on · rhythm mode · audio control $03`, 14 FM channel values and audible mixer peak 0.1426, and the setting survives reloading R52 (then on); switching off gives `off · default (fmEnabled=false)` and stays off after reload. **Layout/screenshots:** DE/EN at 1280×800, 390×844 and 844×390: page `scrollWidth == clientWidth` 1280/1280, 390/390, 844/844; dock 511/511 at 1280 and 844, 389/389 at 390; picker modal 760/760, 366/366, 720/720; FM block 469 px (844/1280) and 355 px (390) inside the dock, stereo block 469/355 px; no warning glyph. 24 screenshots `out/round46-{picker,psg-gg,psg-sms,sms-fm}-{de,en}-{1280x800,390x844,844x390}.png`.
- Runde 45 (Round 45): `node --test frontend/tests/*.test.mjs` 374/374, `node --test debugger/tests/*.test.mjs` 93/93, root `npm test` 1648/1648 (268.36 s), `npm run roms:check` 341/341 (116 NES, 83 GB, 30 SMS/GG, 112 PSX, 0 missing, 0 extra), default `node scripts/check-rom-catalog.mjs` 331/331 (113 NES, 83 GB, 23 SMS/GG, 112 PSX; `ROM_CATALOG` 315/315, `checkRomCatalog()` default 315/315), `npm run build` 582 files / 60461.7 KiB in `dist/`. Only `frontend/` and `debugger/` changed; `systems/`, `core/` and `scripts/` stay untouched. **Catalog/picker:** `FRONTEND_ROM_CATALOG` = 341 entries (116 NES, 83 GB, 30 SMS/GG, 112 PSX; 291 exact, 48 partial, 2 undetermined) = 315 base + 5 R46/R47 debug + 3 R48 + 5 R49 + 3 R50 + 10 R51 from `systems/sms/tools/round51-catalog.js` (7 SMS/GG: `polycore-r51-sms-graphics1.sms`, `-text.sms`, `-graphics2.sms`, `-multicolor.sms`, `-tms-sprites.sms`, `-scroll-blank.sms`, `polycore-r51-gg-graphics2.gg`; topic `video`, labels `SMS · Runde 51 · …` / `SMS · Round 51 · …`) and `systems/nes/tools/round51-catalog.js` (3 NES: `polycore-r51-nes2-trainer.nes`, `-nes2-ram.nes`, `-nes2-pal.nes`; topic `accuracy`, labels `NES · Runde 51 · …` / `NES · Round 51 · …`); all carry keywords `round 51`/`r51` and DE/EN summaries without `⚠`. Search `r51` returns the 10 R51 programs (7 SMS/GG, 3 NES), `round 51` finds all 10; the R50 switch off gives 338 entries (116 NES, 83 GB, 30 SMS/GG, 109 PSX; 288 exact) and does not hide R51; fallback text is `Alle 341 Testprogramme…` / `All 341 test programs…`. **SMS/GG VDP + PSG:** the adapter fixes the TMS mode bits to the core layout (`M4` R0.2, `M3` R1.3, `M2` R0.1, `M1` R1.4; R51 Graphics II ROM = mode 2, Multicolor ROM = mode 3) and adds `psg.analog` to `getDebugSnapshot()`/`getGraphicsSnapshot()` (`source`, `mixing { kind, note, divisor: 4 }`, `nonlinearDac { kind, note, enabled, curve: 'v*(1.5-0.5*v^3)' }`, `lowPass { kind, note, hz, alpha }`, `ggVolume { kind, note, value }`, `stereo`, `attenuation`). The Registers tab adds four info rows: `Video mode` (`Graphics I (mode 0)`, `Text (mode 1)`, `Graphics II (mode 2)`, `Multicolor (mode 3)`, `Mode 4 (SMS/GG)`), `R1.6 blanking` (`display on` / `blanking` with backdrop index), `Sprite line limit` (`8 sprites per line` in Mode 4, `4 sprites per line` in TMS modes 0/2/3, `none (Text mode)`, with live overflow flag / last overflow line) and `PSG analog (info)` (`ℹ model values`: mixing = sum of four channels / 4, DAC curve, one-pole low-pass with Hz and alpha, GG extra volume 0–15); the PSG tab adds the `Analog model` row with the same note; missing snapshot fields read `not available`. Live examples: `graphics2` shows `Graphics II (mode 2)` · `display on` · `4 sprites per line` · `overflow flag set · last overflow line 8`; `scroll-blank` shows `Mode 4 (SMS/GG)` · `8 sprites per line`; low-pass 8000 Hz = alpha 0.6801 at 44100 Hz. **NES mapper support:** `getGraphicsSnapshot().mapper` adds `support` (loaded ROM), `supportTable` (0–255 from `mapperSupportTable`), `supportLookup` (0–4095 cached `mapperSupportInfo`) and `supportCounts` (`72 implemented · 1 documented fallback · 183 unsupported`); the System tab adds the `Mapper support` row and a lookup form (`[data-dbg-nes-mapper-input]`, default = loaded ROM ID, auto-follow on ROM change, `Check` / Enter, `[data-dbg-nes-mapper-lookup]`) showing `Selected mapper`, `Support status` (`implemented`, `documented fallback`, `not supported`, `invalid ID`) and `Reason`: #0 NROM = `implemented and registered mapper`, #247 = `documented fallback: no public mapper 247 definition, …`, #999 = `not supported` with `no implementation is registered for mapper 999; createMapper rejects this id`, 0–4095 accepted, invalid input/out-of-range explained. **Layout/screenshots:** DE/EN × 1280×800, 390×844, 844×390 checked: page `scrollWidth == clientWidth` in all states, debugger dock 511 px (1280/844) and 389 px (390), picker modal fits (760×640 at 1280, 366×684 at 390, 720×382 at 844; 10 results, 0 clipped entries), all info/lookup rows wrap without horizontal overflow (`rowOverflow 0`); screenshots in `out/`: `round45-picker-{de,en}-{1280x800,390x844,844x390}.png`, `round45-sms-vdp-{de,en}-{1280x800,390x844,844x390}.png`, `round45-nes-mapper-{de,en}-{1280x800,390x844,844x390}.png`, `round45-sms-vdp-scroll-blank-de-1280x800.png`, `round45-sms-psg-{de,en}-1280x800.png`, `round45-nes-mapper-247-de-1280x800.png`, `round45-nes-mapper-999-de-1280x800.png`. No `⚠` in the new rows, labels or hints. Open: the debugger shows only values the core provides (no invented analog measurements), and the mapper lookup answers from the snapshot table (the loaded ROM's own `support` is always available).
- Round 44: `node --test frontend/tests/*.test.mjs` 370/370, `node --test debugger/tests/*.test.mjs` 91/91, `node scripts/check-rom-catalog.mjs` 331/331 (113 NES, 83 GB, 23 SMS/GG, 112 PSX), root `npm test` 1626/1626 (295.49 s), `npm run build` 568 files / 60106.7 KiB in `dist/` (includes `tests/psx/images/polycore-r49-cd.img` and `tests/psx/programs/{mdec-decode,cd-shell-door,memcard-roundtrip}.hex`). The three R50 programs are selectable and run: `mdec-decode.hex` and `memcard-roundtrip.hex` without an image, `cd-shell-door.hex` with the auto-loaded R49 image (framebuffer RGB SHA-256 equals the core goldens; halts in one frame with pass word 1 and marker `600Dh`); the 24×16 VRAM excerpt hash and live MDEC/Memory Card/CD snapshots match the core (status `0x0A44FFFF` with error bit 22, sector `0010` checksum `0x90`, `cardMissing 2`, `shellStatus 4`, `lastSeekDistance 10`, `sectorPeriod 600`). The picker has the visible `R50-Programme` switch (default on: 331 programs; off: 328, `r50` search 0 hits) and the R49 image lists `cd-shell-door.hex` as a sixth consumer. The debugger adds MDEC rows plus the 24×16 RGB555 canvas and corrupt-stream hint, the Memory Card rows plus a 128-byte sector table, and the CD-ROM rows `Door / shell`, `Spin-up`, `Seek distance` and `Speed 1x/2x` live from the core; missing values read `not available`/`nicht verfügbar`, no `⚠`. Browser smoke (headless Chromium via the preview, DE, fresh state): picker on/off/search counts 331/328/3, `mdec-decode.hex` MDEC tab shows 15 live rows, a 24×16 canvas with 384 non-black pixels and the hint `Stream beschädigt: MDEC stream truncated: missing block data …`; `cd-shell-door.hex` auto-loads `polycore-r49-cd.img` and the CD-ROM tab shows `Door / shell` (`shell closed · latch clear · hook bits 0x04 · opens 1 · closes 1`), `Spin-up` (`motor on · spin-up idle · standby commands 1 · pause commands 1`), `Seek distance` (`last distance 10 sectors · total 10 · seek commands 1 · active no`), `Speed 1x/2x` (`1x (mode bit 7 clear) · sector period 600 cycles · speed switches 0`); `memcard-roundtrip.hex` Memory Card tab shows 11 live rows and the sector table (`Port 1 · 0x0010 · 0x90 · 127/128 · 40 43 46 49 …`, `Port 2 · Karte fehlt · nicht verfügbar …`). No `systems/psx`, `systems/gb` or `systems/nes` file was changed. Open: no BIOS/HLE; no screenshot/layout matrix this round; `systems/psx/tools/round50-catalog.js` and the core R50 catalog stay off by default outside the frontend switch.
- Round 43: `node --test frontend/tests/*.test.mjs` 364/364, `node --test debugger/tests/*.test.mjs` 85/85 (after the DE-only i18n fix in `psxCdDataPathRows`), root `npm test` 1604/1604 (341.28 s; full run before that DE-only fix), `npm run build` 561 files / 59890.5 KiB (includes `tests/psx/images/`). All twelve CD programs (R41 `cdrom-commands`, `cdrom-read-mode1`, `cdrom-read-form2-whole`, `cdrom-error-paths`; R48 `cd-xa`, `cd-cdda`, `dma4`; R49 `edcecc-error`, `subchannel-q`, `ring-overflow`, `dma3`, `dma4-timing`) run through the adapter with their catalog image: halt in 1–3 frames, pass word 1 at `0x8001F000` and marker `600Dh`, RGBA framebuffer RGB SHA-256 equals the core goldens; R49 snapshots match the core (EDC/ECC error at LBA 5 with counters 1/1/1, subchannel Q at LBA 5, ring overflow 7/8 sectors `[8..14]` with 5 overruns/skips, DMA3 512 words/2 blocks/1 transfer, DMA4 timing 16 words/3 blocks/2 transfers/102 cycles/3 bus conflicts), save state `blockVersion 1` with 15 blocks. Browser smoke (headless Chromium via the preview, DE, 560×693): picker search `r49` returns the five R49 programs and the `CD-Images (PSX, tests/psx/images/)` section with `polycore-r49-cd.img`; clicking the image shows `CD-Image: polycore-r49-cd.img · 24 Sektoren · 55.1 KiB · 2 Tracks`; all twelve programs start from the picker, auto-load R41/R48/R49 image as required and halt with `data-supported="true"`. On `edcecc-error.hex` the CD-ROM tab shows seven live rows of `[data-dbg-psx-cdpath]` (ring `0 / 8 Sektoren`, EDC/ECC `1`/`1`, sector data `1`, Q-CRC `0`, last sector LBA 5 EDC/ECC failed, Q bytes `0x41 0x01 0x01 0x00 0x00 0x05 0x00 0x02 0x05 0x3E 0x35 0x00`, no English missing-value leak in DE), and the System tab shows `CD image polycore-r49-cd.img · 24 sectors · 56448 B` and `v5 · 15 blocks · Blockversion 1`. No screenshot/layout matrix this round. Open: no BIOS/HLE yet; XA emphasis is detected but not filtered, and the 25-point zigzag resampler, HC05 P-W subchannel, shell/door delays and DMA3 per-cycle timing remain core model limits, not frontend gaps.
- Round 42: `npm test --prefix frontend`: 444 tests, all passing (Node 24, no packages; 361 frontend + 83 debugger; +5 over Round 41: 2 round-42 adapter tests in `psx-adapter.test.mjs` for the R48 rejection (usesCdrom/usesDma4 flags, error regexes with R41/R48 images and DMA channel 4, `inspectPsxRom` → `cd-image-needed`, DE/EN ROM info without `⚠`, no false positives across all programs) and the live snapshots of `cd-xa.hex`, `cd-cdda.hex` and `dma4.hex` run manually on the adapter with the core-owned R48 image (XA file 1/channel 2 mono 37800 Hz 4 bit, 6 XA sectors, 1 channel switch, queue 0..9408, AVOL/AVOLR 0x0080, supplied = consumed, DMA4 1024/2, CDDA starts 1, 3 sectors, Mute 1/Demute 1, DMA4 1536/3, dma4 40 words/6 blocks/4 transfers, DICR mask/master enable, INTC source 3), 1 round-42 catalog test in `rom-catalog.test.mjs` (323 entries, 3 R48 entries with topic/labels/keywords/summary note and searches), 1 in `psx-catalog.test.mjs` (323/104/273, checker 323/323 with `includeRound48Audio`, searches `cd`/`xa`/`cdda`/`dma4`/`r48`, fallback 323) and 1 round-42 debugger test in `psx-graphics.test.mjs` for `psxCdAudioRows` (12 rows live fixture, CD-DA state, missing DMA4 channel, DE values/descriptions, null snapshot = not available in every value, no `⚠`); updated `psx-adapter`, `psx-catalog`, `rom-catalog`, `i18n` and `psx-graphics` expectations for 323 entries / 104 PSX / 273 exact, the R48 notes and the new System/SPU/CD-ROM row texts). Debugger tests standalone (`node --test debugger/tests/*.test.mjs`): 83 tests, all passing (82 before). Root `npm test`: 1593 tests, all passing (302.22 s; +20 over Round 41's 1573, incl. the +5 frontend/debugger tests of this round and the Round 48 core tests on `main`). `npm run roms:check`: 323 files in `tests/roms/` + `tests/psx/bins/` + `tests/psx/programs/` = 323 catalog entries (113 NES, 83 GB, 23 SMS/GG, 104 PSX), 0 missing, 0 extra. `npm run build`: 547 files, 59377.3 KiB in `dist/`. No new dependencies; `systems/`, `core/` and `scripts/` untouched. Browser checks (headless Chromium via the preview, DE/EN):
  - **Picker/catalog**: fallback `Alle 323 Testprogramme (NES, Game Boy, SMS/GG, PSX), nach System gruppiert.` / `All 323 test programs (NES, Game Boy, SMS/GG, PSX), grouped by system.`; chips `Alle (323)`, `Exakt (273)`, `PSX (104)` (DE; EN shows `PSX (104)`). Searching `cd`, `xa`, `cdda`, `dma4` and `r48` each returns the three R48 programs `cd-xa.hex`, `cd-cdda.hex`, `dma4.hex` in the PSX group (`r48` exactly those 3 of 323); DE labels `PSX · CD-Audio · …`, EN labels `PSX · CD audio · …`. The modal fits 1280×800 (760×498, x=260..1020, list 760/760), 390×844 (366×660, x=12..378, list 366/366) and 844×390 (720×382, x=62..782, list 720/720).
  - **CD-ROM tab / CD audio table (`gpu-fill.hex`, live PSX core without image)**: 12 rows: `Audio stream` `inactive · no stream` / `inaktiv · kein Stream`, `Audio queue` `0 / 9408 frames`, `XA channel` `no XA stream yet` / `noch kein XA-Stream` (DE description `Datei nicht verfügbar · Kanal nicht verfügbar`), `XA coefficient set` `4 sets (pos [0, 60, 115, 98] / neg [0, 0, -52, -55]) · active filter index not available` / `nicht verfügbar`, `XA format` `no XA stream yet`, `CD-DA` `inactive` / `inaktiv`, `CD volume (1F801DB0/DB2)` `AVOLL 0x0000 (0) = 0 % · AVOLR 0x0000 (0) = 0 %`, `CD-ROM ATV (volume matrix)` `ATV0 L→L 0x80 (100 %) · ATV1 L→R 0x00 (0 %) · ATV2 R→R 0x80 (100 %) · ATV3 R→L 0x00 (0 %)`, `Mute / Demute` `audio muted no · XA ADPCM muted no · ADPCTL 0x00`, `DMA4 transfer` `ch4 (SPU) · MADR 0x00000000 · BCR 0x00000000 · CHCR 0x00000000 · burst · SPU→RAM · start no · remaining 0 words`, `DMA4 counters` `words 0 · blocks 0 · transfers 0`, `DMA4 IRQ` `DICR ch4 mask no · flag no · master enable no · master flag no · IRQ line clear · INTC source 3 (DMA) no`; the CD-ROM hint and the new CD-audio hint name the R48 model, the R48 test image, the three R48 programs that the frontend does not run and `not available`/`nicht verfügbar`; no `⚠`. Live adapter snapshots of the three programs (unit-tested): `cd-xa.hex` shows `active · XA-ADPCM`, `file 1 · channel 2`, `mono · 37800 Hz · 4 bit · no emphasis`, XA counters 6 sectors/1 channel switch, queue 0..9408, AVOL/AVOLR 0x0080 = 100 %, DMA4 1024 words/2 blocks/2 transfers; `cd-cdda.hex` shows `active · CD-DA`, `active · LBA 18 → next 19 · frame 490/588`, Mute 1/Demute 1, CDDA starts 1/3 sectors, AVOL/AVOLR 0x0080 = 100 %, DMA4 1536 words/3 blocks/3 transfers; `dma4.hex` shows `inactive · no stream`, queue 0/9408, XA `no XA stream yet`, CD volume 0 %, DMA4 40 words/6 blocks/4 transfers and DICR channel-4 mask+flag, master enable+flag, IRQ line asserted, INTC source 3 set.
  - **System/SPU tabs**: `v5 · 15 blocks`; Model limits, BIOS/HLE row and SPU hint/Audio output/Unavailable rows name R48 (XA/CD-DA decoded and mixed at SPUCNT bit 0, AVOL/AVOLR 0x0080 = 100 %, DMA channel 4 RAM↔SPU RAM, external BVOLL/BVOLR silent, no R41/R48 CD programs in the frontend), no `⚠`.
  - **R48 program note**: selecting `cd-xa.hex`, `cd-cdda.hex` or `dma4.hex` in the picker returns `#rom-info` with `data-supported="false"`, `data-warning="false"`, the note `braucht das kern-eigene R41-Test-Image (tests/psx/images/polycore-r41-cd.img) oder das R48-Test-Image (tests/psx/images/polycore-r48-cd.img)` / `needs the core-owned R41 test image … or R48 test image …`, the catalog summary note `Braucht das kern-eigene R48-Test-Image … führt es nicht aus.` / `Needs the core-owned R48 test image … does not run it.` and the error toast naming the R41/R48 images with no `⚠`.
  - **Layout/screenshots**: page `scrollWidth == clientWidth` 1280/1280, 390/390, 844/844 and debugger dock 511/511 at 1280 and 844, 389/389 at 390 in DE and EN; 16 PSX tabs; no `⚠`. Screenshots `round42-cdrom-de-1280.png`, `round42-cdrom-en-1280.png`, `round42-cdrom-de-390x844.png`, `round42-cdrom-en-390x844.png`, `round42-cdrom-de-844x390.png`, `round42-cdrom-en-844x390.png`, `round42-cdaudio-de-1280.png`, `round42-cdaudio-en-1280.png`, `round42-cdaudio-de-390x844.png`, `round42-cdaudio-en-390x844.png`, `round42-cdaudio-de-844x390.png`, `round42-cdaudio-en-844x390.png`, `round42-system-de-1280.png`, `round42-system-en-1280.png`, `round42-system-de-390x844.png`, `round42-system-en-390x844.png`, `round42-system-de-844x390.png`, `round42-system-en-844x390.png`, `round42-spu-de-1280.png`, `round42-spu-en-1280.png`, `round42-picker-r48-de-1280.png`, `round42-picker-r48-en-1280.png`, `round42-picker-r48-de-390x844.png`, `round42-picker-r48-en-390x844.png`, `round42-picker-r48-de-844x390.png`, `round42-picker-r48-en-844x390.png`, `round42-r48info-de-1280.png`, `round42-r48info-en-1280.png`, `round42-r48info-de-390x844.png`, `round42-r48info-en-390x844.png`, `round42-r48info-de-844x390.png` and `round42-r48info-en-844x390.png` (all in `out/`).
- Round 41: `npm test --prefix frontend`: 439 tests, all passing (Node 24, no packages; 357 frontend + 82 debugger; +4 over Round 40: 3 round-41 adapter tests in `psx-adapter.test.mjs` for save-state v5/15 blocks, v3/v4/legacy migration and the INTC program log/next IRQ, plus rewind info/memory/length clamp/back+forward/step; 1 round-41 debugger test in `psx-graphics.test.mjs` for `psxRewindRows`/`psxRewindSummary`, 19 interrupt rows, CPU-OT rows/hint and the v5 System row; updated `psx-adapter`, `save-states`, `rom-catalog`, `psx-catalog`, `i18n` and `psx-graphics` expectations for 320 entries / 101 PSX / 270 exact, `SAVE_STATE_VERSIONS.ps1 = 5`, v5 texts and the new `rewind.nothingForward` key). Debugger tests standalone (`node --test debugger/tests/*.test.mjs`): 82 tests, all passing (81 before). Root `npm test`: 1573 tests, all passing (496.5 s; +23 over Round 40's 1550, incl. the +4 frontend/debugger tests of this round and the Round 47 core tests on `main`). `npm run roms:check`: 320 files in `tests/roms/` + `tests/psx/bins/` + `tests/psx/programs/` = 320 catalog entries (113 NES, 83 GB, 23 SMS/GG, 101 PSX), 0 missing, 0 extra. `npm run build`: 540 files, 59157.6 KiB in `dist/`. No new dependencies; `systems/`, `core/` and `scripts/` untouched. Browser checks (headless Chromium via the preview, DE/EN):
  - **Picker/catalog**: fallback `Alle 320 Testprogramme (NES, Game Boy, SMS/GG, PSX), nach System gruppiert.` / `All 320 test programs (NES, Game Boy, SMS/GG, PSX), grouped by system.`; counts/chips `Alle (320)`, `Exakt (270)` and `PSX (101)` (DE; EN shows `PSX (101)`). Searching `dbg` returns the five PSX debug programs (`dbg-pixels.hex`, `dbg-clip.hex`, `dbg-ot.hex`, `dbg-irq.hex`, `dbg-cpuot.hex`), `irq` includes `dbg-irq.hex`, `cpuot` only `dbg-cpuot.hex`, and `r47` returns `dbg-irq.hex` + `dbg-cpuot.hex` in the PSX group (2 of 101; `polycore-mapper47.nes` also matches the filename). DE/EN labels and summaries carry the golden values (`[0, 1, 4, 5, 6]`, `[73h, 72h, 70h, 60h, 40h]`, hash `2a589ae1…` for dbg-irq; `14000h`, 16 slots, `[7, 11]`, 500 written/400 visible pixels, 0 DMA blocks, source `cpu`, hash `518e2e05…` for dbg-cpuot). The modal fits 1280×800 (760×511, x=260..1020, list 760/760), 390×844 (366×673, x=12..378, list 366/366) and 844×390 (720×382, x=62..782, list 720/720).
  - **Interrupts tab (`dbg-irq.hex`)**: 19 rows with `Service order [0, 1, 4, 5, 6]`, `Pending masks (I_STAT / I_MASK) [73h, 72h, 70h, 60h, 40h]` (live `I_STAT 0x00000000 · I_MASK 0x00000073`), `Pending sources masked [] · unmasked []`, `Next IRQ keiner pending` / `none pending`; DE/EN, no `⚠`. Hash `2a589ae1f2fa2a6328223ff195a29c9244bec633dca49139f6f231e1d79c0eb2`.
  - **GPU tab CPU OT tracker (`dbg-cpuot.hex`)**: hash `518e2e05f2704ddd140bb2b9b01fe8544da5e5a8d6988b0c33e4bc938d942aaf`; `Base 0x00014000`, `Slot count 16`, `Used slots [7, 11] · 2 / 16`, `Source cpu (CPU-Stores)` / `cpu (CPU stores)` with the description separating `cpu` from `dma6`/`dma2`, `Ordering Table base 0x00014000 · 16 slot(s) · used [7, 11] · source cpu (CPU-Stores)`; hint `Kern (R46/R47): SHA-256 518e2e05f270… · 500 Pixel, 0 geclippt, 0 DMA-Blöcke · OT cpu (CPU-Stores) [7, 11]` / `Core (R46/R47): … 500 pixels, 0 clipped, 0 DMA blocks · OT cpu (CPU stores) [7, 11]`. No `⚠`.
  - **Save-state v5 / migration & rewind**: saving `dbg-cpuot.hex` stores `state.version === 5` with 15 block keys (`cpu, tlb, cache, gte, spu, gpu, dma, ot, memory, debug, timers, intc, pads, sio, cdrom`), shelf label `v5`, System row `v5 · 15 blocks`. A v4 copy (new blocks removed) reads `v4 (alt)`, loads with toast `Slot 2 geladen · älterer PS1-Stand (v4) auf v5 migriert: fehlende Blöcke starten im Einschaltzustand · PS1` and System row `v5 · 15 blocks · migriert von v4`; a v3 copy (`cpu, tlb, cache, gte, spu` only) reads `v3 (alt)`, loads with toast `Slot 3 geladen · älterer PS1-Stand (v3) auf v5 migriert: fehlende Blöcke starten im Einschaltzustand · PS1` and row `v5 · 15 blocks · migriert von v3`; the row notes `ℹ Hinweis: Der zuletzt geladene Stand war … und wurde auf v5 migriert.` System tab rewind controls: input `300` (max 1800), info `Rewind aktiv · Position 2/2 im Ring (1 Frames zurück, 0 vor) · Länge 300 Frames (5,0 s) · Speicher 2,24 MB · Einzel-Frame-Schritt verfügbar`; length 150 → ring `150 frames · 2,5 s · fest`, toast `Rewind-Länge: 150 Frames`; 9999 clamps to 1800 with toast `Rewind-Länge: 1800 Frames`; applying 300; `1 s zurückspulen` moves to position 1/2 (Vorlaufen enabled, Weiter/Schritt disabled), `1 s vorlaufen` back to 2/2 (Vorlaufen disabled), `1 Frame zurück` step moves to 1/2. 16 PSX tabs.
  - **Layout/screenshots**: page `scrollWidth == clientWidth` 1280/1280, 390/390, 844/844 and debugger dock 511/511 at 1280 and 844, 389/389 at 390 in DE and EN; rewind controls stay inside the dock at 390 (x=13..368) and 844 (x=349..818); no `⚠`. Screenshots `round41-system-de-1280.png`, `round41-system-en-1280.png`, `round41-rewind-de-1280.png`, `round41-system-migrated-de-1280.png`, `round41-interrupts-de-1280.png`, `round41-interrupts-en-1280.png`, `round41-gpu-cpuot-de-1280.png`, `round41-gpu-cpuot-en-1280.png`, `round41-system-de-390x844.png`, `round41-system-en-390x844.png`, `round41-interrupts-de-390x844.png`, `round41-interrupts-en-390x844.png`, `round41-system-de-844x390.png`, `round41-gpu-cpuot-de-844x390.png`, `round41-gpu-cpuot-en-844x390.png`, `round41-picker-de-1280.png` and `round41-picker-en-390x844.png` (all in `out/`).
- Round 40: `npm test --prefix frontend`: 435 tests, all passing (Node 24, no packages; 354 frontend + 81 debugger; +6 over Round 39: 2 round-40 adapter tests in `psx-adapter.test.mjs` for `gpu3d.coreDebug` on `dbg-pixels`/`dbg-clip`/`dbg-ot`/`3d-cube` (hashes, counters, OT tracker, history, reset) and the save-state v4 round trip + v3/legacy migration, 1 catalog test in `rom-catalog.test.mjs` for 318 entries / 99 PSX / 268 exact and 1 in `psx-catalog.test.mjs` for the R46 debug programs + searches `3D-Kette`/`dbg`/`r46` + the 318/318 checker, 2 round-40 debugger tests in `psx-graphics.test.mjs` for `psx3dRows`/`psx3dCounterTable`/`psxFrameHashRows`/`psx3dHashHistoryTable`/`psx3dHint` core values, `psx3dOtRows`, `psxHashCompare` and the save-state v4/migration System row, DE/EN, missing values and no `⚠`; updated `psx-adapter`, `save-states`, `rom-catalog`, `psx-catalog`, `i18n` and `psx-graphics` expectations for 318 entries, topic `debug`, `SAVE_STATE_VERSIONS.ps1 = 4` and the R46 texts). Debugger tests standalone (`node --test debugger/tests/*.test.mjs`): 81 tests, all passing (79 before). Root `npm test`: 1550 tests, all passing (487.10 s; +17 over Round 39's 1533, incl. the +6 frontend/debugger tests of this round and the Round 46 core tests on `main`). `npm run roms:check`: 318 files in `tests/roms/` + `tests/psx/bins/` + `tests/psx/programs/` = 318 catalog entries (113 NES, 83 GB, 23 SMS/GG, 99 PSX), 0 missing, 0 extra. `npm run build`: 536 files, 59017.1 KiB in `dist/` (copies `tests/psx/programs/`, now 94 files incl. the 17 3D and 3 dbg programs). No new dependencies; `systems/`, `core/` and `scripts/` untouched. Browser checks (headless Chromium via the preview, DE/EN):
  - **Picker**: fallback `Alle 318 Testprogramme` / `All 318 test programs`; chips `Alle (318)`, `Exakt (268)`, `Teilweise (48)`, `Nicht bestimmbar (2)`, `Grob (0)` / `All (318)`, `Exact (268)`, `Partial (48)`, `Not determinable (2)`, `Approximate (0)`, plus `PSX (99)`. Searching `3D-Kette` / `3D pipeline` returns 20 of 318 (17 `3d-*` + `dbg-pixels.hex`, `dbg-clip.hex`, `dbg-ot.hex`), `dbg` returns 3 and `r46` returns 3; DE labels `PSX · Debug · …` and EN labels match the catalog. The modal fits 1280×800 (760×640, x=260..1020, list 748/748), 390×844 (366×660, x=12..378, list 364/364) and 844×390 (720×382, x=62..782, list 708/708); page `scrollWidth == clientWidth` 1280/1280, 390/390, 844/844.
  - **GPU tab core values**: `dbg-pixels.hex` shows hash `1a6f7cd46bc5dc802082be3fa426590e0a682572222b8330dfc2711c2c1199b5`, counters last completed `Polygons 2 · Triangles 3 · Backfaces 0 · Clipped 0 · Pixels 106 · DMA 0` (total equal), history `#1 · 1a6f7cd46bc5… · 2/3/0/0/106/0`, OT `keine OT beobachtet` / `no OT observed`. `dbg-clip.hex` shows hash `00c256686926d995e7ef259e5ff4cb653cbbfbdeef1907164efecaea688d76fd`, counters `1/1/1/2/155/0` and hint `… 155 Pixel, 2 geclippt, 0 DMA-Blöcke`. `dbg-ot.hex` shows hash `518e2e05f2704ddd140bb2b9b01fe8544da5e5a8d6988b0c33e4bc938d942aaf`, counters `0/0/0/0/500/2`, OT `Base 0x00014000 · Slot count 16 · Used slots [7, 11] · 2 / 16 · Source dma6` and hint `Kern (R46): … 500 Pixel, 0 geclippt, 2 DMA-Blöcke · OT dma6 [7, 11]`. Hash compare shows `Gleich: beide Hashes stimmen überein.` (case-insensitive equal) and `Unterschiedlich: die Hashes weichen ab.` / `Different: the hashes do not match.`; empty or non-64-hex input shows the empty/invalid hint, no fake result. No `⚠`.
  - **Save-state v4 / migration**: saving `dbg-ot.hex` into slot 1 stores `state.version === 4`, the shelf shows `v4` (`Spielstände v4`), the System tab `Save state v4 · 10 blocks` and lists `cpu, tlb, cache, gte, spu, gpu, dma, ot, memory, debug` with the v1–v3 migration note. A v3 copy (blocks `cpu, tlb, cache, gte, spu` only) in slot 2 shows `v3 (alt)` in the shelf; loading it shows toast `Slot 2 geladen · älterer PS1-Stand (v3) auf v4 migriert: fehlende GPU/VRAM-, DMA-, OT-, RAM- und Debug-Blöcke auf Einschaltzustand · PS1`, System row `v4 · 10 blocks · migriert von v3` plus `ℹ Hinweis: Der zuletzt geladene Stand war v3 und wurde auf v4 migriert.`, and the GPU tab reads frame `#0`, last completed `noch keiner` / `none yet`, history `0 / 8`, counters current `0`, last completed `nicht verfügbar`.
  - **Layout/screenshots**: 16 PSX tabs, no clipped labels (2 rows at 1280×800 and 844×390, 4 rows at 390×844), page and dock `scrollWidth == clientWidth` at 1280×800, 390×844 and 844×390 in DE and EN; at 390 px the 3D tables scroll inside their wraps (436/420/882 content vs 353 px wrapper), the hash box is 353/353 px and the compare inputs 159/159 px; at 1280/844 the tables fit (467/467). Screenshots `round40-gpu-de-1280.png`, `round40-gpu-en-1280.png`, `round40-gpu-de-390x844.png`, `round40-gpu-en-390x844.png`, `round40-gpu-de-844x390.png`, `round40-gpu-en-844x390.png`, `round40-picker-de-1280.png`, `round40-picker-en-1280.png`, `round40-picker-de-390x844.png`, `round40-picker-en-390x844.png`, `round40-picker-de-844x390.png`, `round40-picker-en-844x390.png` and `round40-system-migrated-de-1280.png` (all in `out/`).
- Round 39: `npm test --prefix frontend`: 429 tests, all passing (Node 24, no packages; 350 frontend + 79 debugger; +4 over Round 38: 1 round-39 adapter test in `psx-adapter.test.mjs` for the `gpu3d` snapshot of all 17 `3d-*.hex` programs/`psxOtSlot()`/reset and 3 round-39 debugger tests for `psx3dRows`/`psx3dFrameTable`/`psx3dPolygonTable`/`psx3dHint`, DE/EN, not-available fields and no `⚠`; updated `psx-catalog`, `rom-catalog`, `i18n` and root catalog tests for 315 entries / 96 PSX / 265 exact, topic `3d`, `romInfo.psx3dNote`, the updated GTE note and the removed GTE→GPU filter/supplement). Debugger tests standalone (`node --test debugger/tests/*.test.mjs`): 79 tests, all passing (76 before). Root `npm test`: 1533 tests, all passing (433.95 s; +4 frontend tests over R38 plus the Round 45 core tests already on `main`). `npm run roms:check`: 315 files in `tests/roms/` + `tests/psx/bins/` + `tests/psx/programs/` = 315 catalog entries (113 NES, 83 GB, 23 SMS/GG, 96 PSX), 0 missing, 0 extra. `npm run build`: 529 files, 58860.4 KiB in `dist/` (copies `tests/psx/programs/`, now 91 files incl. the 17 3D programs). No new dependencies; `systems/` and `core/` untouched; `scripts/check-rom-catalog.mjs` only lost the GTE→GPU filter/supplement. Browser checks (headless Chromium via the preview, DE/EN):
  - **PSX catalog / 3D picker**: picker fallback `Alle 315 Testprogramme` / `All 315 test programs`, chips `Alle (315)`, `Exakt (265)`, `Teilweise (48)`, `Nicht bestimmbar (2)`, `Grob (0)`, `Favoriten (0)`, `NES (113)`, `Game Boy (83)`, `SMS/GG (23)`, `PSX (96)`. Searching `3D-Kette` / `3D pipeline` (and `r45`) returns 17 of 315 test ROMs with all 17 `PSX · 3D-Kette · …` / `PSX · 3D pipeline · …` labels, DE/EN summaries and keywords. The picker modal fits at 1280×800 (760×640, x=260..1020, list 748 px, internal scroll), 390×844 (366×684, x=12..378, list scrolls internally) and 844×390 (720×382, x=62..782, list scrolls internally); page, dialog and list have `scrollWidth == clientWidth`.
  - **GPU tab 3D block with `3d-cube.hex`**: the program loads on PS1 without an image, runs 4,441 instructions and halts (PC `80000490`). The 3D block in the existing GPU tab shows `Current frame #1 · 28 polygon(s) · 28 triangle(s)`, triangles sent `28`, polygons sent `28` (`0 textured, 0 Gouraud, 0 semi-transparent`), `Discarded by NCLIP` `32`, NCLIP results `kept 28 · zero 0 · discarded 32 · calls 60 · last MAC0 0x000015CC`, `Discarded by GPU clip` `not available`/`nicht verfügbar`, live depth slot `SZ3 182 → slot 10`, last projected `SZ3 182 → slot 10`, `Ordering Table` and `Frame hash` `not available` with the core-exports-none explanations, the model-value info note, the frame table `#1 | 28 | 28 | 0 | 28 | 32 | not available` and a 10-row GP0 polygon table (`0x200000FF`, `Polygon (triangle, flat)`, 3 vertices, textured `no`, semi `no`); hint `3D chain active in frame #1: 28 GP0 polygon(s) (28 triangle(s)) sent to the GPU, NCLIP 60 call(s) with 32 discarded backface(s)… GPU clip counters and frame hashes are not available`. No `⚠`; 16 PSX tabs with no clipped labels and no horizontal page overflow at 1280×800, 390×844 and 844×390 in DE and EN; the 3D tables scroll inside `.dbg-psx-3d-wrap` at 390 px (353 px wrapper vs 436/420 px content) and fit at 1280 px (467/467). Live checks with `3d-order-ot.hex` (2 polygons/2 triangles; rows `0x200000FF` and `0x2000FF00`), `3d-textured-quad.hex` (2 quads → 4 triangles, 2 textured, one semi-transparent; GP0 words `0x2C808080`/`0x2E808080`) and `3d-backface.hex` (0 GP0 polygons, NCLIP 1 call with 1 discarded backface; empty polygon table names `3d-backface.hex`).
  - **ROM info model note**: `3d-cube.hex` shows the 3D model value note in `#rom-info` (DE `Hinweis zu 3D-Modellwerten (kein Fehler, keine Hardware-Werte): … H=128, TRZ=128 … H/SZ3-Regel … 15 - min(15, SZ3>>5) …`, EN `3D model value note …`), while `gte-rtps.hex` shows the updated GTE note (`Since round 45 the GTE→GPU chain runs via the 3D programs (3d-*.hex)…`) without the 3D model note; both have no `⚠`. The PSX notice overlay in the DE screenshot carries the same GTE→GPU/model-values info and the limits (no CD images, BIOS/HLE missing, no frontend save states, core save state without VRAM/OT).
  - **Layout/screenshots**: `scrollWidth == clientWidth` at 1280×800 (1280/1280), 390×844 (390/390) and 844×390 (844/844) in DE and EN with the debugger open. Screenshots `round39-gpu-de-1280.png`, `round39-gpu-en-1280.png`, `round39-gpu-de-390x844.png`, `round39-gpu-en-390x844.png`, `round39-gpu-de-844x390.png`, `round39-gpu-en-844x390.png`, `round39-picker-topics-de-1280.png`, `round39-picker-topics-en-1280.png`, `round39-picker-topics-de-390x844.png`, `round39-picker-topics-en-390x844.png`, `round39-picker-topics-de-844x390.png`, `round39-picker-topics-en-844x390.png` (all in `out/`).
- Round 37: `npm test --prefix frontend`: 419 tests, all passing (Node 24, no packages; 348 frontend + 71 debugger; +5: 1 round-37 test in `psx-adapter.test.mjs` for all 26 `gte-*.hex` programs running without a CD image/BIOS with zero-initialised registers, live `gte` snapshots, register 31 = command cycles, `lzcr` from `readLzcr()`, `flag === controlRegisters[31]`, `usesGte` and `modelLimits` `['MMU/TLB','cache','BIOS/HLE']`, plus 4 GTE debugger tests for `psxGteRows`, `psxGteRegisterTable` and `psxGteHint` (last command/cycles, decoded FLAG bits 31/30, MAC overflow 25–30, error bits 23–30, lower bits 12–22, overflow/saturation, LZCR, counters, unknown-opcode no-op, missing fields as `not available`/`nicht verfügbar`, 32+32 register tables with name/width/access/value, zero-state/live hints); updated `psx-catalog`, `rom-catalog`, `i18n` and `tests/sms/round35.test.js` for 274 entries / 55 PSX / 224 exact, topic `gte`, `psx.notice`/`romInfo.psxGteNote` and the removed GTE filter/supplement; obsolete `GTE, MMU/TLB, cache, BIOS/HLE` limit assertions updated). Debugger tests standalone (`node --test debugger/tests/*.test.mjs`): 71 tests, all passing (67 before). Root `npm test`: 1450 tests, all passing (470.5 s; +5 frontend tests over base `c0d3250`). `npm run roms:check`: 274 files in `tests/roms/` + `tests/psx/bins/` + `tests/psx/programs/` = 274 catalog entries (113 NES, 83 GB, 23 SMS/GG, 55 PSX), 0 missing, 0 extra (frontend filter and CLI run the same direct check, no GTE filter/supplement). `npm run build`: 480 files, 58080.9 KiB in `dist/` (copies `tests/psx/programs/`, now 50 files incl. the 26 GTE programs). No new dependencies; `systems/psx/`, `systems/nes/`, `systems/gb/` and `core/` untouched; `scripts/check-rom-catalog.mjs` only lost the GTE filter/supplement. Browser checks (headless Chromium via the preview, DE/EN):
  - **PSX catalog / GTE picker**: picker fallback `Alle 274 Testprogramme` / `All 274 test programs`, chips `Alle (274)`, `Exakt (224)`, `Teilweise (48)`, `Nicht bestimmbar (2)`, `Grob (0)`, `Favoriten (0)`, `NES (113)`, `Game Boy (83)`, `SMS/GG (23)`, `PSX (55)`. Searching `grafik/vektorrechnung` / `vector math` returns `26 von 274 Test-ROMs` / `26 of 274 test ROMs`; all 26 entries carry `PSX · Grafik/Vektorrechnung · …` / `PSX · Graphics/Vector math · …` labels (e.g. `Register 0–31, Masken, geschützte Register`, `Zykluszählung je Befehl (Register 31)`, `UNR/DIV Division, Sättigung, Division durch 0`) and survive DE/EN switching. The picker modal fits at 1280×800 (760×640, x=260..1020, list 748 px, internal scroll) and 390×844 (366×684, x=12..378, list 354 px, internal scroll); page and dialog/list `scrollWidth == clientWidth`.
  - **GTE tab without a GTE program**: with the previously resumed `spu-adsr.hex` loaded (a program without COP2), the GTE tab is usable and shows the hint `Note: load a GTE test program (gte-*.hex) and run it – this program does not use the GTE, so the registers stay 0.` (DE `Hinweis: Lade ein GTE-Testprogramm (gte-*.hex) und starte es – dieses Programm nutzt die GTE nicht, daher bleiben die Register 0.`), all 32 data and 32 control register rows read `0x00000000`, FLAG `0x00000000 · no flag bits set`, last command `not available` (EN) / `nicht verfügbar` (DE), LZCR `32 leading bits` straight from `readLzcr()` for LZCS=0, command cycles and last command not available, no `⚠`.
  - **GTE tab with `gte-flags.hex` without a CD image**: the program loads and halts on PS1 without any image; the GTE tab shows `Last GTE command` `NCLIP · opcode 0x06 · 8 cycles`, `Command cycles` `8 cycles`, `FLAG` `0x80008000 · 31 Error (E), 15 MAC0 negative overflow`, bit 31 `set`, bit 30 `clear`, error bits 23–30 and lower bits 12–22 each named set/clear, `Overflow flags` `yes · 15 MAC0 negative overflow`, `Saturation flags` `no saturation flag set`, `LZCR` `32 leading bits`, `Commands executed` `6 commands · 0 unknown`, `Unavailable` `not available`/`nicht verfügbar`, and the model note naming the honest GPU limit. Both register tables show 32 rows: data samples `VXY0 0x00008001`, `VZ0 0x00000064`, `RGBC 0x99000000`, `SXY2 (SX2/SY2) 0x80008000`, `MAC1/2/3` `0xFFFFFFFF`, `SXYP` `reads 0 · write pushes SXY FIFO`, `IRGB` `reads 0 · write expands IRGB into IR1-3`, `ORGB` `reads 0 · write ignored`, `LZCS` `read/write · write updates LZCR`, `LZCR / cycles` `read-only · returns last command cycles` `0x00000008`; control samples `H 0x00000001`, `FLAG` `read/write (write mask 0x7FFFF000)` `0x80008000`. Registers change when another GTE program runs (unit-tested for all 26: every program changes at least one register/FLAG/data word, `gte-registers.hex` writes FLAG 0x1000/LZCR 8 with 0 commands, `gte-flags.hex` ends at 6 commands / 8 cycles / FLAG 0x80008000).
  - **Info note (honest, not an error)**: the visible PSX notice reads DE `ℹ PSX (R3000A, GTE, 2 MiB RAM, GPU, DMA, Timer, INTC, Controller, CD-ROM, SPU): MMU/TLB, Cache und BIOS/HLE fehlen noch; GTE-, SPU- und CD-ROM-Modellwerte sind Hinweise, kein Fehler. ℹ GTE-Ergebnisse fließen noch nicht in die GPU-Darstellung (keine gezeichneten Polygone; die GPU kann Dreiecke rastern, aber die GTE→GPU-Kopplung fehlt). …` and EN `… ℹ GTE results do not yet flow into the GPU display (no drawn polygons; the GPU can rasterise triangles, but the GTE→GPU link is missing). …`; the ROM info line contains `romInfo.psxGteNote` and the System tab shows the `GTE` row `present · results not yet in GPU display` with `no drawn polygons`, `GPU rasteriser can draw triangles (round 39)`, `no GTE→GPU link`, `note, not an error`.
  - **Layout / 14 tabs**: page `scrollWidth == clientWidth` and `.dbg-body` `scrollWidth == clientWidth` at 1280×800, 390×844 and 844×390 in DE and EN. At 1280 the dock is `512×742` at `x=768`, tab strip `469×60` with 14 tabs in 2 rows × 7 columns (62 px each, none clipped, GTE last); at 390×844 the dock is `390×786` at `x=0, y=58`, strip `355×88` with 5 columns (5+5+4, 66 px tabs, none clipped), body `379/379`; at 844×390 the dock is `512×332` at `x=332`, strip `469×60` with 7 columns (62 px tabs, none clipped). GTE pane stays inside the dock (`469/469` desktop/landscape, `355/355` mobile); the register tables scroll inside `.dbg-psx-gte-wrap` (390: wrapper `355 px` client vs `457`/`420 px` content), and the longer PSX graphics meta line `R3000A · GTE · GPU · DMA · timers · INTC · SIO · CD-ROM · SPU` wraps in `.dbg-sec-head` (285×27 at 390) instead of widening the body (fixed from 402 px scrollWidth to 379/379). Screenshots `round37-gte-1280-de.png`, `round37-gte-1280-en.png`, `round37-gte-390x844-de.png`, `round37-gte-390x844-en.png`, `round37-gte-844x390-de.png`, `round37-gte-844x390-en.png`, `round37-gte-registers-1280-de.png`, `round37-gte-registers-1280-en.png`, `round37-picker-gte-1280-de.png`, `round37-picker-gte-1280-en.png`, `round37-picker-gte-390x844-de.png`, `round37-picker-gte-390x844-en.png` (all in `out/`).
- Round 36: `npm test --prefix frontend`: 414 tests, all passing (Node 24, no packages; 347 frontend + 67 debugger; +5: 3 round-36 tests in `psx-adapter.test.mjs` for the core SPU attachment and initial snapshot (24 voices, model limits `GTE, MMU/TLB, cache, BIOS/HLE`, `audio` capabilities and `spu` in the graphics snapshot), all seven R42 programs running without an image with audible in-range stereo L/R drain and complete frame accounting, and live KON/ENDX/Hall-preset/IRQ9 snapshots plus silent frames reported as silent (`lastPeak 0`) and the interleaved `drainAudio()`; 2 debugger tests for `psxSpuRows` (live register/transfer/reverb/noise/audio decode, model note, `Unavailable`, missing fields as `not available`/`nicht verfügbar`, `no samples yet` vs `silent` vs host audio off) and `psxSpuVoiceRows` (all 24 rows, KON/KOFF/ENDX summary, loop flags, missing voice fields as `nicht verfügbar`); updated `psx-catalog`, `rom-catalog`, `i18n` and `tests/sms/round35.test.js` for 248 entries / 29 PSX / 198 exact, topic `spu`, the removed `SPU_ONLY_TEST_PROGRAMS` exception, the SPU notice/facts/limits and the new `romInfo.psxSpuNote`). Debugger tests standalone (`node --test debugger/tests/*.test.mjs`): 67 tests, all passing (65 before). Root `npm test`: 1400 tests, all passing (519.5 s; 1368 before, +27 PSX round-42 core tests and +5 frontend tests). `npm run roms:check`: 248 files in `tests/roms/` + `tests/psx/bins/` + `tests/psx/programs/` = 248 catalog entries (113 NES, 83 GB, 23 SMS/GG, 29 PSX), 0 missing, 0 extra. `npm run build`: 449 files, 57798.7 KiB in `dist/` (copies `tests/psx/programs/`, now 24 files). No new dependencies; `systems/` and `core/` untouched, `scripts/` only lost the `SPU_ONLY_TEST_PROGRAMS` exception in `check-rom-catalog.mjs`. Browser checks (headless Chromium via the preview, DE/EN):
  - **PSX catalog / SPU programs**: the picker shows chips `Alle (248)`, `Exact (198)`, `Favoriten (0)`, `NES (113)`, `Game Boy (83)`, `SMS/GG (23)`, `PSX (29)` and fallback `Alle 248 Testprogramme`; searching `spu` returns `7 of 248 test ROMs` with all seven `PSX · Audio/SPU · …` entries (`ADSR (attack, decay, sustain, release)`, `loop/repeat, ENDX, end+mute`, `noise LFSR, NON, capture`, `pitch modulation (PMON)`, `Hall reverb, 10 presets, work area`, `transfer FIFO, ManualWrite, DMAwrite/DMAread, STATX`, `IRQ9, IRQA, handler`); loading `spu-adsr.hex` works without an image and the ROM info ends with the SPU ADSR summary; the notice reads `ℹ PSX (R3000A, 2 MiB RAM, GPU, DMA, Timer, INTC, Controller, CD-ROM, SPU): GTE, MMU/TLB, Cache und BIOS/HLE fehlen noch; SPU- und CD-ROM-Modellwerte sind Hinweise, kein Fehler. …` (EN `… SPU and CD-ROM model values are info notes, not errors. …`); the picker at 1280×800 shows `Audio/SPU` labels and `PSX (29)`, no horizontal overflow.
  - **SPU debugger tab**: on `spu-adsr.hex` (halted after 34,173 instructions / 1 frame, PC `0x8000063C`) the SPU tab shows `Control` `0xC000 · enabled · unmuted · transfer Stopped`, `Status` `0x0000 · no flags set`, `Transfer address` `TSA 0x0400 → byte 0x02010 · Stopped`, `Transfer FIFO` `0/32 halfwords`, `Main volume L/R` `MVOLL 0x3FFF / MVOLR 0x3FFF · current 0x7FFE / 0x7FFE`, `Reverb` `preset Custom · ESA 0x0000 → byte 0x00000 · work area 524288 B`, 32 reverb registers `0x0000 …`, `IRQ address` `IRQA 0x0000 → byte 0x00000`, `IRQ flags` `IRQ9 flag clear · enable no · line clear`, `Key On / Off` `KON 0x000001 · KOFF 0x000001`, `ENDX` `0x000000 · no voice ended`, `Noise LFSR` `LFSR 0x0003 · timer 130896`, `Voices` `24/24 · 1 active`, `Audio output` `Peak 12% · RMS 6% · audible signal` (`44 44.1 kHz stereo frame(s) generated by the core · 0 pending · 0 queued · 44 drained to the mixer`), the info-only `Model note` (`ℹ info`: 768 CPU cycles, exact 512-entry Gaussian table, 39-tap FIR/20-tap upsampler, 10 PSX-SPX presets, 32 CPU cycles per halfword, `not errors`) and `Unavailable` `nicht verfügbar` (EN `not available`) listing DMA4, CD-DA/XA/external audio, reverb IRQs and RAM_CTRL limits; no `⚠` anywhere in the pane. DE shows `nicht verfügbar` in the hint and missing fields.
  - **Stimmen tab**: 11 columns (`#, Key, ADSR phase, ADSR level, Vol L/R, Pitch, Start, Repeat, Loop, ENDX, Active`) and all 24 rows; row 0 reads `0 | on | Sustain | 0x3FFF | 0x7FFE / 0x7FFE | 0x1000 | 0x02000 | 0x02000 | 0x07 · start+end+repeat | no | on`, rows 1–23 read `off | Off | 0x0000 | 0x0000 / 0x0000 | 0x0000 | 0x00000 | 0x00000 | 0x00 | no | off`; summary rows `Voices 24/24 listed`, `ENDX 0x000000 · no voice ended`, `Key registers KON 0x000001 · KOFF 0x000001 · pending KON 0x000000 / KOFF 0x000000`. Missing voice fields render `nicht verfügbar`/`not available` (unit-tested; live core provides all rows).
  - **Audio path**: `window.__polycore.audio.pushStereo` (instrumented before loading) received one stereo block `44/44` frames at `44100` Hz with peak `0.1244` while `spu-adsr.hex` ran; the adapter snapshot reports `generatedFrames 44, pendingFrames 0, queuedFrames 0, drainedFrames 44, droppedOutputFrames 0, lastPeak 0.1244, lastRms 0.0552`, matching the app mixer handoff with the existing volume slider (`70%`) and mute button (`aria-pressed=false`). The transport meter shows `0%` after halt because `_setRunState('halted')` flushes the mixer and resets Peak/RMS (existing behaviour for all cores); the SPU tab keeps the drained block's Peak/RMS. No audible Web Audio output was heard or captured in the headless browser (no user gesture, so `AudioContext` stays locked; Web Audio scheduling itself is covered by unit tests against a fake `AudioContext`), and CD-DA/XA audio remains silent by design.
  - **Layout/screenshots**: page `scrollWidth == clientWidth` at 1280×800 (1280/1280), 390×844 (390/390) and 844×390 (844/844) in DE and EN with the debugger open. At 1280 the dock is `512×742` at `x=768`, tab strip `467/467` (13 tabs, 7 columns, 62 px each, none clipped), Stimmen table wrapper `467 px` client vs `596 px` content (scrolls inside its own box); at 390×844 the dock is `390×786` at `x=0, y=58`, strip `353/353` with 5 columns (5+5+3, 66 px tabs, none clipped), voices wrapper `353 px` vs `596 px`; at 844×390 the dock is `512×332` at `x=332`, strip `467/467` with 7 columns (62 px tabs, none clipped), voices wrapper `467 px` vs `596 px`. Screenshots `round36-spu-1280-de.png`, `round36-spu-1280-en.png`, `round36-voices-1280-de.png`, `round36-voices-1280-en.png`, `round36-picker-spu-1280-en.png`, `round36-spu-390x844-de.png`, `round36-spu-390x844-en.png`, `round36-voices-390x844-de.png`, `round36-voices-390x844-en.png`, `round36-spu-844x390-de.png`, `round36-spu-844x390-en.png`, `round36-voices-844x390-de.png`, `round36-voices-844x390-en.png` (all in `out/`).
- Round 35: `npm test --prefix frontend`: 409 tests, all passing (Node 24, no packages; 344 frontend + 65 debugger; +5: 3 round-35 tests in `psx-adapter.test.mjs` for the empty CD-ROM snapshot, a live Getparam/FIFO/IRQ/data-FIFO snapshot and rejection of the four R41 programs plus `inspectPsxRom`, updated `modelLimits` and ROM-info notes; 2 debugger tests for `psxCdromRows` with bytes/commands/sector and DE `nicht verfügbar`; updated `psx-catalog`, `rom-catalog`, `i18n` and `tests/sms/round35.test.js` for 241 entries / 22 PSX / 191 exact and the new notice, CD-ROM note and needs-image note). Debugger tests standalone (`node --test debugger/tests/*.test.mjs`): 65 tests, all passing (63 before). Root `npm test`: 1368 tests, all passing (437.3 s; 1330 before, +33 PSX round-41 core tests and +5 frontend tests). `npm run roms:check`: 241 files in `tests/roms/` + `tests/psx/bins/` + `tests/psx/programs/` = 241 catalog entries (113 NES, 83 GB, 23 SMS/GG, 22 PSX), 0 missing, 0 extra. `npm run build`: 441 files, 57525.4 KiB, green (copies `tests/psx/programs/` including the four round-41 programs to `dist/`; the R41 CD image at `tests/psx/images/` is not copied). No new dependencies; `systems/` and `core/` untouched (NES/GB/SMS adapters unchanged). Browser checks (headless Chromium via the preview, DE/EN):
  - **PSX catalog / image notice**: the picker shows chips `Alle (241)`, `NES (113)`, `Game Boy (83)`, `SMS/GG (23)`, `PSX (22)` and fallback `Alle 241 Testprogramme`; searching `r41` shows four entries (`cdrom-commands.hex`, `cdrom-read-mode1.hex`, `cdrom-read-form2-whole.hex`, `cdrom-error-paths.hex`) with DE/EN labels and summaries; loading `cdrom-commands.hex` fails with the toast `PS1 konnte nicht gestartet werden: Unsupported PSX test program: it accesses the CD-ROM controller (0x1F801800-0x1F801803) and needs a CD-ROM image…` and the ROM info shows `PSX · nicht unterstützt · ℹ … R41-Test-Image … das Frontend lädt keine CD-Images …` (EN `PSX · not supported · ℹ This test program accesses the CD-ROM controller and needs the core-owned R41 test image…`); `alu.hex` stays loaded, the notice reads `ℹ PSX (R3000A, 2 MiB RAM, GPU, DMA, Timer, INTC, Controller, CD-ROM): SPU, GTE, MMU/TLB, Cache und BIOS/HLE fehlen noch; CD-ROM-Modellwerte sind Hinweise, kein Fehler…` (EN `…SPU, GTE, MMU/TLB, cache and BIOS/HLE are still missing; CD-ROM model values are info notes, not errors…`).
  - **Debugger CD-ROM**: 11 PSX tabs (`State, COP0, GPU, VRAM, DMA, Timer, Interrupts, Controller, CD-ROM, Memory, System`); the CD-ROM tab shows `Index / HSTS` `bank 0 · HSTS 0x18`, `IRQ flags` `HINTSTS 0 · None · HINTMSK 0x00 · IRQ line clear`, `Pending responses` `none`, `Last response` `none`, `Parameter FIFO`/`Response FIFO` `empty · 0/16`, `Data FIFO` `empty`, `Commands` `none`, `Sector header`/`Sector subheader` `nicht verfügbar` (EN `not available`), `Sector` `none`, `Status` `motor off · shell closed · not reading · not seeking`, `Position` `SETLOC LBA 0 · position LBA 0 · last delivered LBA not available`, `Disc image` `none loaded`, `Counters` all zero and the `Unavailable` row listing disc image loading, audio, DMA3, EDC/ECC, subchannel Q; the live snapshot and fixtures are covered by tests (Getparam answer bytes in the Response FIFO, HINTSTS/HINTMSK, data FIFO next bytes, accepted command names; writes ignored while busy are not logged).
  - **Layout/screenshots**: page `scrollWidth == clientWidth` at 1280×800 (1280/1280), 390×844 (390/390) and 844×390 (844/844) in DE and EN. At 1280 the dock is 512×742 with an 11-tab two-row grid strip (`469×60`, six columns, no clipped labels); at 390×844 the dock is 390×786 with a `355 px` two-row strip and toolbar `390 px`; at 844×390 the dock is 512×332 (`x=332`, strip `467×60`, body `501 px`, no overflow). The picker at 390×844 (`r41`, four results) stays at `390/390` with internal list scroll. Screenshots `round35-psx-1280-de.png`, `round35-psx-1280-en.png`, `round35-cdrom-1280-de.png`, `round35-cdrom-1280-en.png`, `round35-picker-cdrom-1280-de.png`, `round35-picker-cdrom-1280-en.png`, `round35-needs-image-1280-de.png`, `round35-needs-image-1280-en.png`, `round35-psx-390x844-de.png`, `round35-psx-390x844-en.png`, `round35-cdrom-390x844-de.png`, `round35-cdrom-390x844-en.png`, `round35-picker-cdrom-390x844-en.png`, `round35-psx-844x390-de.png`, `round35-psx-844x390-en.png`, `round35-cdrom-844x390-de.png`, `round35-cdrom-844x390-en.png`.
- Round 34: `npm test --prefix frontend`: 404 tests, all passing (Node 24, no packages; 341 frontend + 63 debugger; +13: 5 tests in new `psx-input.test.mjs` for the keyboard/Gamepad API plan, deadzone, combined masks, extra key guard and DE/EN plan consistency; 4 round-34 tests in `psx-adapter.test.mjs` for the four round-40 programs on `PsxSystem` with golden frames/logs, live timer/INTC snapshots without clearing flags, Select-gated SIO0 controller state, generic→PSX pad mapping and the updated limits; 4 debugger tests for `psxTimerRows`, `psxInterruptRows`, `psxControllerRows`, `psxControllerPlanRows` DE/EN and the updated System rows; updated `psx-catalog`, `rom-catalog`, `i18n` and `tests/sms/round35.test.js` for 237 entries / 18 PSX / 187 exact and the new notice, limits and timer note). Debugger tests standalone (`node --test debugger/tests/*.test.mjs`): 63 tests, all passing (59 before). Root `npm test`: 1330 tests, all passing (430.6 s; 1283 before). `npm run roms:check`: 237 files in `tests/roms/` + `tests/psx/bins/` + `tests/psx/programs/` = 237 catalog entries (113 NES, 83 GB, 23 SMS/GG, 18 PSX), 0 missing, 0 extra. `npm run build`: 434 files, 57340.7 KiB, green (copies `tests/psx/programs/` including the four round-40 programs to `dist/`). No new dependencies; `systems/` and `core/` untouched (NES/GB/SMS adapters unchanged). Browser checks (headless Chromium via the preview, DE/EN):
  - **PSX catalog / input**: the picker shows chips `Alle (237)`, `NES (113)`, `Game Boy (83)`, `SMS/GG (23)`, `PSX (18)` and fallback `Alle 237 Testprogramme`; loading `pad-query.hex` shows the live frame `#42FF42` when Select (Space) is held during Reset, and the Controller tab reports `Pressed buttons Select`, `CTRL 0x1001`, `STAT 0x0005`, `RX FIFO empty · 0/8`, `transfers 5 · ignored 1 · ACKs 4` (the DR write without Select was ignored by the core). Holding Space+Enter+ArrowUp+KeyA+KeyX+KeyO+KeyV+KeyT+KeyW+KeyS+KeyD+ArrowLeft+ArrowDown+ArrowRight during Reset produced `Pressed buttons Select, Start, Up, Right, Down, Left, Triangle, Circle, Cross, Square`; a mocked standard Gamepad API pad (buttons 0–3, 8, 9, left stick Y=0.9) produced `Select, Start, Down, Triangle, Circle, Cross, Square`.
  - **Debugger Timer/Interrupts/Controller**: on `timer-compare-irq.hex` the Timer tab shows `Timer 2 counter 0x0015 · target 0x003C · IRQ active yes` with `MODE 0x0C58 · Sync off · Reset yes · Compare yes · Overflow no · Repeat yes · Toggle no · Clock source system clock · INTF 1 (no IRQ) · EQUF yes · OVFF no · IRQ request no · I_STAT source yes · I_MASK no`; the Interrupts tab shows `I_STAT 0x00000040`, `I_MASK 0x00000000`, `IRQ line to CPU clear`, `Last exception Interrupt (0) · EPC 0x80000258`, the 11 named bits and `Bit 6 · TIMER2 I_STAT set · I_MASK not set · line inactive`. All three tabs live-update on reload/language change; EN switches rows/not-available text and the Controller plan (`Arrow keys or WASD`, `Enter / Space`, `X = Cross · O = Circle · V = Square · T = Triangle`, Gamepad API buttons, Select gate) while DE shows the German plan.
  - **Layout/screenshots**: `scrollWidth == clientWidth` at 1280×800 (1280/1280), 390×844 (390/390) and 844×390 (844/844) in DE and EN. At 1280 the 10 PSX tabs fit one row (`469 px`, no overflow); at 844×390 the 512 px dock keeps one 32 px tab row; at 390×844 the dock is 390×786 with a two-row 60 px tab strip (`scrollWidth 353 == clientWidth 353`, no overflow), the notice wraps below the canvas and the transport toolbar stays 390 px wide; PS1→pad-query→timer-compare→EN→DE updates the notice/limits (`ℹ PSX (R3000A, 2 MiB RAM, GPU, DMA, Timer, INTC, Controller): CD, SPU, GTE, MMU/TLB, Cache und BIOS fehlen noch…` / EN `…CD, SPU, GTE, MMU/TLB, cache and BIOS are still missing…`) and the timer note. Screenshots `round34-picker-psx-1280-de.png`, `round34-psx-1280-de.png`, `round34-psx-1280-en.png`, `round34-psx-1280-timer-de.png`, `round34-psx-timer-program-1280-de.png`, `round34-psx-390x844-de.png`, `round34-psx-390x844-en.png`, `round34-psx-844x390-de.png`, `round34-psx-844x390-en.png`, `round34-psx-debugger-timer-1280-de.png`, `round34-psx-debugger-timer-1280-en.png`, `round34-psx-debugger-interrupts-1280-de.png`, `round34-psx-debugger-interrupts-1280-en.png`, `round34-psx-debugger-controller-1280-de.png`, `round34-psx-debugger-controller-1280-en.png`, `round34-psx-debugger-controller-live-1280-de.png`, `round34-psx-debugger-controller-live-1280-en.png`, `round34-psx-debugger-tabs-390x844-de.png`, `round34-psx-debugger-tabs-390x844-en.png`, `round34-psx-debugger-tabs-844x390-de.png`, `round34-psx-debugger-tabs-844x390-en.png`.
- Round 33: `npm test --prefix frontend`: 391 tests, all passing (Node 24, no packages; 332 frontend + 59 debugger; +12: `psx-gpu-log.test.mjs` for GP0/GP1 names, round-33 tests in `psx-adapter.test.mjs` for real 320×240 frames, the 10-entry command log without parameter/upload data, step/reset sync, GPU/DMA snapshots, `dma-block`/`dma-linked-list` and updated model limits, updated `psx-catalog.test.mjs` for 14 PSX entries / 233 counts / routing/build markup and the GPU note/FPS hint, updated `rom-catalog`, `i18n`, `tests/sms/round35.test.js`, and debugger tests for GPU status/commands, DMA rows, VRAM readout and the new system limits). Debugger tests standalone (`node --test debugger/tests/*.test.mjs`): 59 tests, all passing (55 before). Root `npm test`: 1283 tests, all passing (432.4 s; 1271 before). `npm run roms:check`: 233 files in `tests/roms/` + `tests/psx/bins/` + `tests/psx/programs/` = 233 catalog entries (113 NES, 83 GB, 23 SMS/GG, 14 PSX), 0 missing, 0 extra. `npm run build`: 424 files, 57194.2 KiB, green (copies `tests/psx/programs/` to `dist/tests/psx/programs/`). No new dependencies; `systems/` and `core/` untouched (NES/GB/SMS adapters unchanged). Browser checks (headless Chromium via the preview, DE/EN):
  - **PSX GPU / catalog**: the picker lists 233 options with chips `Alle (233)`, `NES (113)`, `Game Boy (83)`, `SMS/GG (23)`, `PSX (14)` and fallback `Alle 233 Testprogramme`; searching `gpu-fill` shows group `PlayStation (PSX) 1 von 14` with DE label/summary; loading `gpu-fill.hex` fetches `/tests/psx/programs/gpu-fill.hex` (200) and shows the real frame: canvas `320×240`, pixels `(0,0)` red `255,0,0,255`, `(16,16)` green `0,255,0,255`, `(319,239)` red; notice DE `ℹ PSX (R3000A, 2 MiB RAM, GPU, DMA): CD, SPU, Timer, INTC, Controller und BIOS fehlen noch…` / EN `…CD, SPU, timer, INTC, controller and BIOS are still missing…`, ROM info facts with GPU/DMA plus the DE/EN GPU note sentence; FPS hint hidden while halted.
  - **Debugger GPU/VRAM/DMA**: tabs `State, COP0, GPU, VRAM, DMA, Memory, System`, meta `R3000A · GPU · DMA`; GPU tab shows `GPUSTAT 0x14023800`, `Ready … IDLE yes · WFEP yes · RFFL no`, `DMA request no`, `Field 1 · long`, `Interlaced no`, `DMA direction 0 · off`, `Display area X 600–3160 · Y 16–256 · start 0,0`, 5 GP0 rows (`0x1F801810` + name + raw word, e.g. `Fill Rectangle 0x020000FF`) and 6 GP1 rows (`0x1F801814`, `Reset GPU`, `Display Enable`, `Display Start`, `Display Mode`, ranges). VRAM tab draws the live 1024×512 canvas (pixel `(0,0)` red, `(16,16)` green; colour meta `1024×512 halfwords · 1 MiB · RGB555 colour · zoom 1×`), hover readout `Halfword 0x03C10 · x=16, y=15 · raw 0x001F · RGB555 0x001F (R31 G0 B0) · mask bit 0`; mask view switches meta to `mask bit 15` and on `gpu-mask.hex` paints 3840 bright mask pixels; zoom 2× sets the canvas to 2048×1024 inside the scrolling box (`scrollWidth 2048`, wrap `clientWidth 467` desktop / `353` mobile) while the page stays at viewport width; DMA tab shows 11 rows (`DPCR 0x07654321`, `DICR 0x00000000`, DICR flags, IRQ line and seven channels `DMA0 · MDECin` … `DMA6 · OTC` with direction, sync mode, remaining words/bytes and flag).
  - **Slow-core FPS hint**: a temporary loop program uploaded via file input ran at 25.9–27.4 fps; the notice showed EN `Note: the PSX core runs at 25.9 fps – slower than 60 fps.` and DE `Hinweis: Der PSX-Kern läuft mit 25,9 fps – langsamer als 60 fps.` while the status bar read `25.9 fps`/`25,9 fps`; the hint disappears again when a halted program runs.
  - **Layout/screenshots**: page `scrollWidth == clientWidth` at 1280×800 (1280/1280), 390×844 (390/390) and 844×390 (844/844) in DE and EN. At 390×844 the debugger dock is 390×786 (`scrollWidth 389`, no horizontal overflow); the 7 PSX tabs and 4 VRAM buttons stay inside the dock, the VRAM toolbar wraps to 46 px height (`Colour/Mask bit/1×/2×` + meta) and the canvas scrolls inside 355 px; main view notice sits below the canvas. At 844×390 the dock is 512×332, VRAM box 469 px wide with internal scroll, notice DE/EN sits between D-pad and action/menu buttons clear of canvas (canvas bottom 219, notice top 226.7) and touch controls, also with the slow-hint inline. PS1→NES→PS1 switches back to `PPU Graphics`/`vertical mirroring · CHR ROM` with the notice hidden and restores `PSX System`/State/notice, no page overflow; browser console had only Canvas2D `willReadFrequently` warnings from test pixel probing, no app errors. Screenshots `round33-psx-1280-de.png`, `round33-psx-1280-en.png`, `round33-psx-gpu-fill-1280-de.png`, `round33-picker-psx-1280-de.png`, `round33-psx-debugger-gpu-1280-de.png`, `round33-psx-debugger-gpu-1280-en.png`, `round33-psx-debugger-vram-1280-de.png`, `round33-psx-debugger-vram-1280-en.png`, `round33-psx-debugger-vram-mask-1280-de.png`, `round33-psx-debugger-vram-mask-gpu-mask-1280-de.png`, `round33-psx-debugger-vram-2x-1280-de.png`, `round33-psx-debugger-dma-1280-de.png`, `round33-psx-debugger-dma-1280-en.png`, `round33-psx-390x844-de.png`, `round33-psx-390x844-en.png`, `round33-psx-844x390-de.png`, `round33-psx-844x390-en.png`, `round33-psx-debugger-vram-390x844-de.png`, `round33-psx-debugger-vram-390x844-en.png`, `round33-psx-debugger-vram-844x390-de.png`, `round33-psx-debugger-vram-844x390-en.png`, `round33-psx-slow-fps-1280-de.png`, `round33-psx-slow-fps-1280-en.png`.
- Round 32: `npm test --prefix frontend`: 379 tests, all passing (Node 24, no packages; 354 before; +25: `psx-adapter.test.mjs` across all 5 binaries, snapshots, halt, load delay/exceptions, memory map and rejection paths, `psx-catalog.test.mjs` for the 5 PSX catalog entries/keywords/DE/EN summaries and 224 counts, `debugger/tests/psx-graphics.test.mjs` for PSX rows, COP0/State/Memory/System helpers and `not available`, plus updated `rom-catalog`, `i18n` and `helpers` assertions). Debugger tests standalone (`node --test debugger/tests/*.test.mjs`): 55 tests, all passing (49 before). Root `npm test`: 1232 tests, all passing. `npm run roms:check`: 224 files in `tests/roms/` + `tests/psx/bins/` = 224 catalog entries (113 NES, 83 GB, 23 SMS/GG, 5 PSX), 0 missing, 0 extra. `npm run build`: 412 files, 56973.2 KiB, green (copies `tests/psx/bins/` to `dist/tests/psx/bins/`). No new dependencies, `systems/` and `core/` untouched. No WASM build exists for PSX; the adapter runs on the pure-JS core. Browser checks (headless Chromium via the preview, DE/EN):
  - **PS1 load / notice**: selecting PS1 loads the `alu.hex` demo, shows `Angehalten`/`Halted` at PC `0x800100B4` after 45 instructions, the `ℹ PSX-Grundstein … GPU, CD, SPU, Timer, DMA und INTC fehlen noch` notice (DE/EN) and ROM info facts plus ℹ limits; 1280×800 page 1280/1280, notice below the canvas. Picker: 224 options in 4 groups, chips `Alle (224)`, `NES (113)`, `Game Boy (83)`, `SMS/GG (23)`, `PSX (5)`, group `PlayStation (PSX) 5 von 5`; search `psx` → 5, `syscall` → 1 (`exceptions.hex`), DE/EN descriptions shown.
  - **Debugger**: 35 register rows in 2 columns (32 GPR, PC, HI/LO), `FRAME 000001` / `TICKS 45` / `INSTR 45` / `ABSOLUTE not available`, PSX tabs State/COP0/Memory/System, 8-digit disassembly, memory header `3 GiB · KUSEG/KSEG0/KSEG1`, NES tabs hidden, NES subrow hidden. `exceptions.hex` (loaded via picker, search `syscall`) halts at PC `0x80000170` with 138 ticks / 132 instructions, State `Last exception Syscall (8) · EPC 0x8000014C` (`BD yes · BT no · vector 0x80000080 · BadVAddr not available`), COP0 `Cause 0x80000020`, `EPC 0x8000014C`, `SR 0x00000000`, `BadVAddr 0x00000000`; Memory rows show KUSEG/KSEG0/KSEG1 aliasing `0x10800` and KSEG2 `not mapped`; System tab lists program, ℹ model limits and `not available` for save state/input.
  - **Files and regressions**: a foreign `bios-dump.bin` containing a Sony BIOS string is rejected while PS1 is active (`PS1 konnte nicht gestartet werden: Unsupported PSX file: BIOS dumps are not supported…`, ROM info `nicht unterstützt` + warning); the `alu.hex` text as a local file named `alu-copy.psx` loads on PS1 (`alu-copy.psx geladen · echter PlayStation R3000A-Kern`). Switching PS1→NES→PS1 with the dock open swaps title `PSX System`↔`PPU Graphics`, registers, tabs and counters, hides/shows the notice and restores NES `Ticks`/`Absolute`.
  - **Layout/screenshots**: page `scrollWidth == clientWidth` at 1280×800 (1280/1280), 390×844 (390/390) and 844×390 (844/844) in DE and EN; at 390×844 the notice sits between canvas and touch controls; at 844×390 the stage reserves a bottom strip for the notice (`body.is-psx`), which sits left-aligned beside SELECT/START with no overlap of canvas or buttons. Screenshots `round32-psx-alu-1280-de.png`, `round32-psx-alu-1280-en.png`, `round32-psx-debugger-cop0-1280-de.png`, `round32-psx-debugger-memory-1280-de.png`, `round32-psx-debugger-system-1280-de.png`, `round32-psx-exceptions-1280-de.png`, `round32-psx-file-psx-1280-de.png`, `round32-psx-reject-bios-1280-de.png`, `round32-nes-after-psx-1280-de.png`, `round32-picker-psx-1280-de.png`, `round32-picker-psx-1280-en.png`, `round32-picker-psx-390x844-de.png`, `round32-psx-390x844-de.png`, `round32-psx-390x844-en.png`, `round32-psx-844x390-de.png`, `round32-psx-844x390-en.png`, `round32-psx-debugger-390x844-de.png`, `round32-psx-debugger-390x844-en.png`, `round32-psx-debugger-844x390-en.png`.
- Round 31: `npm test --prefix frontend`: 354 tests, all passing (Node 24, no packages; 350 before; +4: round-31 test in `nes-adapter.test.mjs` for `cycleBase`/`absoluteCycles` and the reset timeline, round-31 test in `save-states.test.mjs` for CPU/APU block versions, old CPU blocks and CPU v3 rejection, round-31 test in `rom-info.test.mjs` for the `nesNotes` info hint and the updated round-30/31 catalog test in `rom-catalog.test.mjs`; updated `i18n`/`recording` assertions for the new DE/EN keys and CPU-version rejection message; +1 debugger test `nesCycleCounters` in `debugger/tests/nes-graphics.test.mjs`). Debugger tests standalone (`node --test debugger/tests/*.test.mjs`): 49 tests, all passing (48 before). Root `npm test`: 1174 tests, all passing. `npm run roms:check`: 219 files in `tests/roms/` = 219 catalog entries (113 NES, 83 GB, 23 SMS/GG), 0 missing, 0 extra. `npm run build`: 398 files, 56809.7 KiB, green. No new dependencies, `systems/` and `core/` untouched. Browser checks (headless Chromium via the preview, DE and EN, 1280×800, 390×844, 844×390; screenshots `out/round31-*.png`):
  - **Picker/catalog**: 219 options; search `subdot` → 1 with label `Runde 36/37 · MMC5 ExRAM-Sub-Dot & Same-Dot`, `4015` → 1 with label `Runde 36/37 · APU $4015 (Status-Projektion)`; catalog stays 219 = 219 without new ROM files.
  - **Layout**: page `scrollWidth == clientWidth` at 1280×800 (1280/1280), 390×844 (390/390) and 844×390 (844/844); picker inside the viewport at all three (760×640 at x=260..1020, 366×684 at x=12..378, 720×382 at x=62..782), shelf inside the viewport at all three (560×650 at x=569..1129, 374×679 at x=8..382, and after the CSS fix 828×225 at x=8..836, y=66..291 with internal vertical scroll), debugger dock 512×742 / 390×786 / 512×332 with no horizontal overflow. Screenshots `round31-1280x800.png`, `round31-390x844.png`, `round31-844x390.png`, `round31-picker-*.png`, `round31-shelf-*.png`, `round31-debugger-*.png`, `round31-apu-1280x800.png`.
  - **Debugger**: for `polycore-mmc5-exram-subdot.nes` the 6502 counters show `Ticks 1,757,045` and `Absolute 1,757,052` (exactly +7); after loading an old CPU v1 state they are equal (`246,254,950`/`246,254,950`, `cycleBase 0`) and after Reset again +7 (`744,506`/`744,513`). MMC5 tab shows `MMC5A last reset detection` `not available` and `MMC5A timer after reset` `$0000 · stopped · IRQ no · PCM trip no`; `PCM` `PCM $00 · write mode` with `negative linear in the mixer, 255 = -2× DMC full scale`; `Audio polarity` `inverted pulses (shared APU pulse LUT) · PCM negative linear (255 = -2× DMC full scale)`. APU Mixer tab for `polycore-apu-4015.nes` shows `Frame status reads` `none`, `IRQ poll delay` `normal · IRQ polled after the instruction`, `Frame IRQ` `flag yes · inhibit no · 4-step · step 3`; EN rows show `not available` and the same values.
  - **Save-state view**: saved slot shows `v2 · CPU v2 · APU v2 · Mapper MMC5 v3`; injected old CPU v1 slot shows `CPU v1 (alt · mit Default geladen)`, loads with toast `alter CPU-Block (v1) mit Default geladen: cycleBase 0` and equal tick/absolute counters; injected old unversioned CPU slot shows the same legacy label. Injected mapper v4 slot shows `abgelehnt: MMC5 v4 wird nicht unterstützt (unterstützt v1–v3)` with a load button; a real click on `Laden` produces the banner `Zustand abgelehnt · Slot 3: Nicht unterstützte Mapper-Block-Version: gefunden 4, erwartet 1, 2 oder 3.` with the core message `Invalid NES2 save-state block: unsupported mapper state version 4 (expected 1, 2 or 3)`, the toast, and removes the load button from that slot. EN shows `CPU v1 (old · loaded with defaults)`, `State rejected` and the same core message.
- Round 30: `npm test --prefix frontend`: 350 tests, all passing (Node 24, no packages; 346 before; +4: round-30 test in `rom-catalog.test.mjs` for the three new NES ROMs, labels/summaries/keywords and 219/113/169/48/2 counts, round-30 test in `save-states.test.mjs` for MMC5 v3 `mmc5a` fields, sparse/partial fields, v2-with-MMC5A, v1 plain shape, v4 rejection and `mapperBlockLegacy`/`mapperBlockUnsupported`, round-30 test in `nes-adapter.test.mjs` for live MMC5A pins/strobes/timer and APU `frameStatusReads`/`irqPollDelayed`/frame-IRQ copies, and the new `apuIrqRows` test in `debugger/tests/nes-graphics.test.mjs`; updated `i18n`/`rom-info`/`recording` assertions for the new DE/EN keys, MMC5 limits text and mapper-version rejection message). Debugger tests standalone (`node --test debugger/tests/*.test.mjs`): 48 tests, all passing (47 before). Root `npm test`: 1162 tests, all passing (includes frontend and debugger tests). `npm run roms:check`: 219 files in `tests/roms/` = 219 catalog entries (113 NES, 83 GB, 23 SMS/GG), 0 missing, 0 extra. `npm run build`: 398 files, 56750.4 KiB, green. No new dependencies, `systems/` and `core/` untouched. Browser checks (headless Chromium via the preview, DE, 1280×800, 390×844, 844×390; screenshots `out/round30-*.png`: `round30-1280x800.png`, `round30-390x844.png`, `round30-844x390.png`, `round30-picker-1280x800.png`, `round30-picker-390x844.png`, `round30-picker-844x390.png`, `round30-debugger-1280x800.png`, `round30-apu-1280x800.png`, `round30-shelf-1280x800.png`):
  - **Picker/catalog**: 219 option buttons and 219 stars, chips `Alle (219)`, `Exakt (169)`, `Teilweise (48)`, `Nicht bestimmbar (2)`, `Grob (0)`, `Favoriten (0)`, `NES (113)`, `Game Boy (83)`, `SMS/GG (23)`, status `219 von 219 Test-ROMs`; `#rom-picker-search` focused on open; search `exram subdot` → 1 (`polycore-mmc5-exram-subdot.nes`), `r36` → 3 (all round-36 ROMs), `Teilweise` → 48, `SMS/GG` → 23; star on `polycore-cpu-interrupts.nes` set `★`/`aria-pressed=true` and `Favoriten (1)`, Favorites filter → 1 entry, remove restored `Favoriten (0)`. Synchronous filter/render latency measured 0.9–14.7 ms; no chip overlaps (`chipsInside` true, 0 overlapping pairs), list `scrollWidth == clientWidth` at every viewport.
  - **Layout**: page `scrollWidth == clientWidth` and no horizontal overflow at 1280×800 (1280/1280), 390×844 (390/390) and 844×390 (844/844). Picker cards: 1280×800 → 760×640 at x=260..1020, y=12..652, list 748 px wide / 302 px high (5506 px scroll); 390×844 → 366×684 at x=12..378, y=12..696, list 243 px high (10891 px scroll); 844×390 → 720×382 at x=62..782, y=4..386, list 93 px high (5563 px scroll). All chips stay inside the card, all cards fit the viewport, debugger closed by default.
  - **Debugger**: MMC5 tab for `polycore-mmc5-exram-subdot.nes` shows live rows `MMC5A pins` `CL3 in 0 · SL3 in 0 · $5207=$C0 · $5208=$00`, `MMC5A strobes` `CL3 0 · SL3 0 · last none yet`, `MMC5A 16-bit timer` `$0000 · stopped · IRQ no` (alongside mapper/PRG/CHR/ExRAM rows; `not available`/`none yet` fallbacks covered by tests). APU Mixer tab for `polycore-apu-4015.nes` shows `Frame status reads` `none`, `IRQ poll delay` `normal · IRQ polled after the instruction` with `CPU IRQ line yes · APU IRQ output asserted`, `Frame IRQ` `flag yes · inhibit no · 4-step · step 3` and 7 mixer bars.
  - **Save-state view**: saved v3 slot shows `v2 · Mapper MMC5 v3` and details `MMC5 v3: ExRAM Siege CPU 1 / PPU 1 · Pending-Writes 0 · Letzter Konflikt Dot 5464901, Adresse $0AA, Modus 2, Gewinner ppu · PPU-Dots 5896542 · MMC5A $5207=$C0 $5208=$00 · Pins CL3/SL3 0/0 · Strobes CL3/SL3 0/0 · Letzter Strobe keiner · Timer $0000 gestoppt · Timer-IRQ nein`; injected slots: v2 → `… · v2 · Mapper MMC5 v2 (alt)` with v3-style fields as carried, v1 → `… · v1 (alt) · Mapper MMC5 v1 (alt)`, v4 → `… · v2 · Mapper MMC5 v4 · abgelehnt: MMC5 v4 wird nicht unterstützt (unterstützt v1–v3)` marked `is-bad` with only `Überschreiben`/delete (no load button). Shelf widened to 560 px: at 1280×800 it is 560×540 at x=569..1129, y=127..667, all 4 slots fit without scroll, no horizontal overflow (`scrollWidth == clientWidth`).
- Round 29: `npm test --prefix frontend`: 346 tests, all passing (Node 24, no packages; 340 before; +5 frontend tests in `rom-catalog.test.mjs` for 216/110/83/23 and the 16 round-35 entries with group, DE/EN summary and keywords, in `i18n.test.mjs` for the round-29 keys, in `rom-info.test.mjs` for the two `ℹ` hints and all 16 ROMs, in `save-states.test.mjs` for `saveStateSms35Block()` including v3 compatibility and sparse/NA fields, and in `sms-adapter.test.mjs` for the round-29 snapshot/state fields; +1 debugger test in `debugger/tests/sms-graphics.test.mjs` for the new SMS/GG rows, `not available` fallbacks and `SMS35 v1` system row). Debugger tests standalone (`node --test debugger/tests/*.test.mjs`): 47 tests, all passing (46 before). Root `npm test`: 1148 tests, all passing (1142 before). `npm run roms:check`: 216 files in `tests/roms/` = 216 catalog entries (110 NES, 83 GB, 23 SMS/GG), 0 missing, 0 extra. `npm run build`: 395 files, 56603.3 KiB, green. No new dependencies, `systems/` and `core/` untouched. Browser checks (headless Chromium via the preview, DE, 1280×800, no screenshots required): picker chips `Alle (216)`, `NES (110)`, `Game Boy (83)`, `SMS/GG (23)` and accuracy `Exakt (167)`, `Teilweise (47)`, `Nicht bestimmbar (2)`, `Grob (0)`; searches `316`, `Teiler`, `BIOS`, `Scroll-Lock` and `Stereo` find the expected round-35 ROMs; loading `polycore-r35-gg-psg-stereo.gg` shows both `ℹ` lines in ROM-info and the saved shelf slot shows `v3 · SMS35 v1` with line IRQ counter, GG CRAM latch, noise phase, GG volume, region and BIOS fields; an injected old v3 state without the block shows plain `v3` and no SMS35 detail line. Debugger SMS tabs for that ROM show live core values: Registers with VRAM read latch `$00` and GG CRAM latch `$00`, Line IRQ with countdown/delay `316 dots (model value, not cycle-exact)` plus sprite overflow `set` and collision `clear`, Scroll with R0.6/R0.7 locks, PSG with tone dividers, volume, noise phase, GG stereo port `$06` and GG volume, System with IO/BIOS, `state block SMS35 v1` and the three `ℹ` model limits.
- Round 28: `npm test --prefix frontend`: 340 tests, all passing (Node 24, no packages; +3: round 28 tests in `rom-catalog.test.mjs` for the two new MMC5 ROMs/topics/summaries and 200/110 counts, in `save-states.test.mjs` for MMC5 v2 `exramArbitration`/`exramPendingWrites`/`exramLastConflict`/`ppuTotalDots` and v1 compatibility, and in `nes-adapter.test.mjs` for the arbitration snapshot, copies, split ROM and partial mapper fields; updated counts to 200/151/47/2/0 and round-27 `i18n`/`rom-info` tests to the new facts, four limits and state-detail keys; `debugger/tests/nes-graphics.test.mjs`: 12 tests, all passing, MMC5 rows extended with arbitration, pending writes, last conflict, documented audio polarity and static MMC5A pins plus `not available`/`none`/`none yet` cases). Root `npm test`: 1109 tests, all passing (includes frontend and debugger tests). `npm run roms:check`: 200 files in `tests/roms/` = 200 catalog entries (110 NES, 83 GB, 7 SMS/GG), 0 missing, 0 extra, 0 duplicates. `npm run build`: 379 files, 56029.7 KiB, green. No new dependencies. Browser checks (headless Chromium via the preview, DE, no screenshots required; 1280×800, 390×844, 844×390):
  - **Picker:** 200 options, chips `Alle (200)` / `Exakt (151)` / `Teilweise (47)` / `Nicht bestimmbar (2)` / `Grob (0)`, system chips `NES (110)` / `Game Boy (83)` / `SMS/GG (7)`, search `mmc5` → 12 hits including both new ROMs, `polycore-mmc5-split` → 1. At 1280×800 the dialog is 760×640 at x=260, y=12..652 (search 718×44, list 302 px, scroll 4967 px, footer 582..651); at 390×844 it is 366×684 at (12,12)..(378,696) (close 44×44, search 340×44, list 243 px scrollable, footer 626..695); at 844×390 it is 720×382 at (62,4)..(782,386) (close 44×44, search 694×44, list 93 px scrollable, footer 326..385). All fit the viewport without page overflow.
  - **Debugger:** MMC5 tab shows 19 rows; `ExRAM arbitration` with live CPU/PPU win counts and the same-dot rule, `ExRAM pending writes` (`none` when empty) and `Last ExRAM conflict` with dot/address/mode/winner; no horizontal row overflow. Dock: 1280×800 → 512×742 at x=768..1280, y=58..800; 390×844 → 390×786 at x=0..390, y=58..844; 844×390 → 512×332 at x=332..844, y=58..390. `.dbg-body` scrolls (1280×800: 694/2779 px; 844×390: 284/2779 px), so all rows including `Audio polarity` and `MMC5A pins` are reachable; no page overflow.
  - **State view:** slot 1 shows `… · v2 · Mapper MMC5 v2` plus the detail line `MMC5 v2: ExRAM Siege CPU 321 / PPU 136 · Pending-Writes 0 · Letzter Konflikt Dot 22340501, Adresse $3C0, Modus 2, Gewinner ppu · PPU-Dots 22424724` (also in `title`). Shelf fits and scrolls where needed: 1280×800 → 404×543 at x=569..973, y=125..667, details fully visible (bottom 375), no scroll; 390×844 → 374×679 at x=8..382, y=66..745, all 4 slots fit (scroll 677/677), slot button 53×44; 844×390 → 404×240 at x=383..787, y=55..295, list scrolls (541/238 px), last slot button 73×44 reachable within the viewport after scrolling. No page overflow at any viewport.
- Round 27: `npm test --prefix frontend`: 337 tests, all passing (Node 24, no packages; +5: round 27 tests in `rom-catalog.test.mjs` for the seven MMC5 ROMs/topics/summaries and mapper-5 estimates, in `i18n.test.mjs` for the DE/EN keys and fallback 198, in `save-states.test.mjs` for `saveStateMapperBlocks`, in `nes-adapter.test.mjs` for the seven ROMs, MMC5A snapshot and sparse mapper fields, and in `rom-info.test.mjs` for the MMC5/MMC5A `ℹ` estimate hint without `⚠`; updated counts to 198/151/45/2/0; `debugger/tests/nes-graphics.test.mjs`: 12 tests, all passing, MMC5 rows extended with "not available", estimates and MMC5A values). Root `npm test`: 1098 tests, all passing (includes frontend and debugger tests). `npm run roms:check`: 198 files in `tests/roms/` = 198 catalog entries (108 NES, 83 GB, 7 SMS/GG), 0 missing, 0 extra, 0 duplicates. `npm run build`: 377 files, 55837.4 KiB, green. No new dependencies. Browser checks (headless Chromium via the preview, 1280×800, DE): picker 198 options/stars, chips `Alle (198)`, `NES (108)`, `Game Boy (83)`, `SMS/GG (7)`, accuracy `Alle (198)`, `Exakt (151)`, `Teilweise (45)`, `Nicht bestimmbar (2)`, `Grob (0)`, search `mmc5` → 10 hits (8 with topic `mmc5`), nametables ROM info with the `ℹ` hint and 16 populated MMC5 debugger rows (`not available` only for missing fields), MMC5A info/submapper and `estimate · pin inputs 0` pins row with `$5207–$520A`/timer, save-state slot `· v2 · Mapper MMC5 v1` (also `title`). Other viewports and screenshots were not re-checked in this round.
- Round 26: `npm test --prefix frontend`: 332 tests, all passing (Node 24, no packages; +4: round 26 tests in `rom-catalog.test.mjs` for the round-32 ROMs/topics/summaries and the undetermined mapper counts, in `rom-info.test.mjs` for byte-12 timing NTSC/PAL/Dendy and MMC3 IRQ revisions A/B/C/MC-ACC, in `i18n.test.mjs` for the DE/EN keys and fallback 191, and in `nes-adapter.test.mjs` for `mapper.irqRevision`/Dendy region; updated counts to 191/151/38/2/0 and mapper 247 undetermined; `debugger/tests/nes-graphics.test.mjs` checks the new `IRQ revision` row). Root `npm test`: 1079 tests, all passing (includes frontend and debugger tests). `npm run roms:check`: 191 files in `tests/roms/` = 191 catalog entries (101 NES, 83 GB, 7 SMS/GG), 0 missing, 0 extra, 0 duplicates. `npm run build`: 368 files, 55119.6 KiB, green. No new dependencies. Browser checks (headless Chromium via the preview, 1280×800, 1024×768 and 568×320, DE/EN; screenshots `out/round26-*.png`):
  - **Picker/catalog**: 191 option buttons and 191 stars (44×44), chips `Alle (191)`, `Favoriten (0)`, `NES (101)`, `Game Boy (83)`, `SMS/GG (7)`, accuracy `Alle (191)`, `Exakt (151)`, `Teilweise (38)`, `Nicht bestimmbar (2)`, `Grob (0)`; EN `All (191)`, `Favourites (0)`, `NES (101)`, `Game Boy (83)`, `SMS/GG (7)`, `Exact (151)`, `Partial (38)`, `Not determinable (2)`, `Approximate (0)`; `#rom-picker-search` focused on open; wheel scrolled the list (1280×800: client 302 px / scroll 4775 px; 568×320: client 94 px / scroll 9242 px, scrollTop 294). Searches: `mmc3-rev` → 3 rev ROMs, `fallflanken` → `polycore-mmc3-mcacc.nes`, `byte 12` → 3 timing ROMs, `scanline 291` → `polycore-timing-dendy.nes`, `mc-acc` → 4 MMC3 revision ROMs; accuracy chips filtered to 2 undetermined (the two 247 ROMs), 0 approximate (empty state), 38 partial, 151 exact. ROM info (DE/EN) for `polycore-mmc3-rev-a.nes` shows `Mapper #4 · MMC3A · unterstützt · Submapper 4 · MMC3-IRQ-Revision A · Timing: NTSC` + summary, rev-b `Submapper 0 · MMC3-IRQ-Revision B`, rev-c `MMC3C · Submapper 2 · MMC3-IRQ-Revision C`, mcacc `MC-ACC · Submapper 3 · MMC3-IRQ-Revision MC-ACC`; timing ROMs show `Timing: NTSC` / `Timing: PAL` / `Timing: Dendy` (DE/EN, Dendy never shown as PAL) + summaries; `polycore-timing-dendy.nes` had no IRQ revision row; no submapper warnings.
  - **Mapper dialog**: 73 rows, status counts 42 full / 30 partial / 0 approximate / 1 undetermined (matches the core's 73 IDs), subtitle `Alle 73 Mapper-IDs, die der NES-Kern unterstützt. Grob nachgebildet: 0. Nicht bestimmbar (Fallback): 1.`, chips `Alle (73)`, `Nicht bestimmbar (1)`, `Nur grob nachgebildet (0)`; row 247 shows badge `Nicht bestimmbar (Fallback)` with the core evidence (NESdev, FCEUX, Mesen, MAME, no schematic), row 4 lists IRQ revisions A/B/C/MC-ACC, A12 filter and reload lockout; filter `Nicht bestimmbar (1)` → 1 row (247, status `1 von 73 Mappern`), filter `Nur grob nachgebildet (0)` → empty state `Kein Mapper passt zu Suche und Filter.` (table hidden).
  - **Debugger**: NES System tab shows `IRQ revision` `A` for `polycore-mmc3-rev-a.nes`, `B` for rev-b, `C` for rev-c, `MC-ACC` for mcacc (with the explanation `A = old style (NEC MMC3A), B = Sharp new style, C = hard-wired mirroring, MC-ACC = A12 falling-edge prescaler`), and no row for `polycore-timing-dendy.nes`; mapper row `MMC3 · #4`. `getDebugSnapshot().mapper.irqRevision` and `getGraphicsSnapshot().mapper.irqRevision` agree.
  - **Layout**: at 1280×800 picker card 760×640 at x=260, y=12..652, transport y=655..770 (768 px wide with dock open, dock x=768; 3 px gap), mapper dialog 980×776 at (150,12) ending y=788, 0 page overflow; at 1024×768 picker card 760×608 at (132,12) ending y=620, transport y=623..738, mapper dialog 980×744 at (22,12) ending y=756; at 568×320 picker full-frame 552×312 at (8,4), search 144×44 px DE / 140×44 px EN beside the horizontally scrollable accuracy chips (376/380 px client, 416/436 px scroll), list 94 px, footer visible, 191 options with 44 px height, transport 568×61 at y=229..290 `overflow: auto`, statusbar y=290..320, page 568×320; mapper dialog 552×312 at (8,4), table client 128 px / scroll 10994 px, close 44×44; all chips and visible transport buttons ≥44 px. No app console errors.
- Round 25: `npm test --prefix frontend`: 328 tests, all passing (Node 24, no packages; +3: new `round 25` tests in `rom-catalog.test.mjs` for the round-31 ROMs/topics/summaries, in `i18n.test.mjs` for the DE/EN keys and fallback 184, and in `save-states.test.mjs` for `saveStateSlotVersion`; updated counts in `rom-catalog.test.mjs` to 184/148/34/2 and mapper 85 partial, NES state version 2 in `save-states.test.mjs`/`recording.test.mjs`, mapper 85 sub-mappers in `rom-info.test.mjs`). Root `npm test`: 1067 tests, all passing (includes the frontend tests). `npm run roms:check`: 184 files in `tests/roms/` = 184 catalog entries (94 NES, 83 GB, 7 SMS/GG), 0 missing, 0 extra, 0 duplicates. `npm run build`: 361 files, 54184.9 KiB, green. No new dependencies. Browser checks (headless Chromium via the preview, 1280×800, 1024×768 and 568×320, DE/EN; screenshots `out/round25-*.png`):
  - **Picker/catalog/groups**: 184 option buttons and 184 stars (44×44), chips `Alle (184)`, `NES (94)`, `Game Boy (83)`, `SMS/GG (7)`, `Exakt (148)`, `Teilweise (34)`, `Grob (2)`; EN `All (184)`, `Favourites (0)`, `Exact (148)`, `Partial (34)`, `Approximate (2)`; `#rom-picker-search` focused on open; mouse wheel scrolled the list (1280×800: client 302 px / scroll 4583 px, scrollTop 600; 568×320: client 94 px / scroll 8906 px, scrollTop 394). Searches: `save-state` → 3, `opll` → `polycore-vrc7-fm.nes`, `vrc7` → 3, `mapper247-banking` and `nibble wrap` → `polycore-mapper247-banking.nes`, `Grob` → 2, `Teilweise` → 34. `polycore-vrc7-fm.nes` loaded from the picker: `#rom-info` (DE and EN) shows the short OPLL summary and no unknown-submapper warning (submapper 2 = VRC7a), `lastRom` set; the picker option tooltip carries the summary. Mapper dialog: 73 rows, 1 approximate (247), 30 partial, row 85 partial with the OPLL limits, `Nur grob nachgebildet (1)` filter → 1 row, subtitle uses the singular form.
  - **Layout/transport**: picker card at 1280×800 760×640 at x=260, y=12..652, transport y=669 with dock closed (17 px gap) and y=655 with dock open (transport 768×115, dock x=768, 3 px gap); at 1024×768 card 760×608 at x=132, y=12..620, transport y=623 (115 px, dock closed and open, overlay dock x=512), 0 children outside, page = viewport, visible transport buttons 44×44; at 568×320 picker full-frame 552×312 at (8,4), search 228×44 px (DE) / 207×44 px (EN), list 94 px, footer visible, transport 568×61 px at y=229..290 with `overflow: auto`, statusbar y=290..320, page 568×320, no horizontal overflow. The save-state shelf at 568×320 is pinned above the transport row (552×155 px at y=66..221, 8 px gap, scrollable content 380 px, 44×44 buttons) instead of being clipped by the scrollable row; at 1280×800 it is 380 px wide above the Spielstände button.
  - **Save-state UI**: shelf hint `Spielstände v2` (EN `Save states v2`); slot rows show `· v2`, `· v1 (alt)` / `· v1 (old)` and `· v3` from the stored state (`saveStateSlotVersion`); saving a slot wrote `state.version = 2` with `block.tag = 'NES2'`. Loading legacy slot 2 (v1, no block) showed toast `Slot 2 geladen · älterer Stand, wird auf v2 umgeschrieben · NES`, loaded, and rewrote the slot to `version 2` + `block.tag = 'NES2'`; the reopened shelf showed `· v2`, the shelf closed and the machine kept running. Corrupt NES2 block (slot 3): banner `Zustand abgelehnt`, reason `Der NES2-Block des Zustands ist ungültig oder beschädigt.`, core message `Invalid NES2 save-state block: payload length mismatch (block says 1361, payload has 1354)`, slot marked `abgelehnt: Invalid NES2 save-state block: …` with only Overwrite/delete, toast `Zustand nicht geladen: …`, machine unchanged. Foreign ROM slot (slot 4): reason `Der Zustand gehört zu einem anderen ROM.` plus core message `NES save state belongs to a different ROM (state checksum 0000000000000000, current ROM checksum 9250a081fd989d29)`. Version 3 slot: `Falsche Version: gefunden 3, erwartet 2.` plus `Unsupported NES save state version 3 (expected 2)`. Loading the legacy slot at 568×320 worked through the pinned shelf. No app console errors.
- Round 24: `npm test --prefix frontend`: 324 tests, all passing (Node 24, no packages; +3 in `rom-catalog.test.mjs` for the four new ROMs/search, accuracy classification/combinations and favourites, +1 in `helpers.test.mjs` for `sanitizeFavorites`, +1 in `i18n.test.mjs` for markup and DE/EN texts). Root `npm test`: 1056 tests, all passing (includes the frontend tests). `npm run roms:check`: 177 files in `tests/roms/` = 177 catalog entries (89 NES, 81 GB, 7 SMS/GG), 0 missing, 0 extra, 0 duplicates. `npm run build`: 353 files, 53438.7 KiB, green. No new dependencies. Browser checks (headless Chromium via the preview, 1280×800, 1024×768 and 568×320, DE/EN; screenshots `out/round24-*.png`):
  - **Picker/accuracy/favourites**: 177 option buttons and 177 star buttons (44×44), chips `Alle (177)`, `Favoriten (3)`, `NES (89)`, `Game Boy (81)`, `SMS/GG (7)`, `Exakt (143)`, `Teilweise (31)`, `Grob (3)`; `polycore-mapper19-audio.nes`, `polycore-fme7-512k.nes`, `polycore-vrc7b.nes` and `polycore-mmc5-scanline.nes` present and searchable (`vrc7b`, `fme7-512k`, `mmc5 scanline`, `pin22`); `Grob` + `vrc7` → 2 hits, `Grob` + `Game Boy` → empty state + reset; clicking the star kept the dialog open, set `favorites` in localStorage, updated `Favoriten (3)` and the star to `★`/`aria-pressed=true`; the Favourites chip showed 3 entries across NES and Game Boy and survived a reload (demo still running, no auto-start); EN `All (177)`, `Favourites (3)`, `Exact (143)`, `Partial (31)`, `Approximate (3)` and English star labels.
  - **Layout/resume**: at 1280×800 with the debugger open the transport is 768×115 px in two rows, dock x=768, 0 children outside, page 1280×800; at 1024×768 the transport is 1024×115 px with dock closed and the overlay dock starts at x=512 with dock open (0 overflow); at 568×320 the transport is 568×61 px with `overflow: auto`, no page overflow, all buttons ≥44 px. Loading `polycore-fme7-512k.nes` set `lastRom`; after reload the demo kept running and the hint read `Weiter mit polycore-fme7-512k.nes` / `Continue with polycore-fme7-512k.nes` (badge NES); at 568×320 the hint is 57 px high, main button 290×44 px (DE) / 310×44 px (EN), close 44×44 px, touch overlay hidden, play area 114 px, no overflow; clicking the hint loaded the ROM and hid the hint. Picker at 568×320: accuracy chips beside the search (230 px DE / 209 px EN search), list 94 px, footer visible, no overflow. Mapper dialog: 73 rows, 2 approximate (`85, 247`), 5/19/69 partial, row 4 with the updated limit text. No app console errors.
- Round 30: no frontend logic changed; catalog and mapper table follow the NES core (`frontend/src/rom-catalog.js`: 177 ROMs = 89 NES, 81 GB, 7 SMS/GG incl. `polycore-mapper19-audio.nes`, `polycore-fme7-512k.nes`, `polycore-vrc7b.nes`, `polycore-mmc5-scanline.nes`; `frontend/src/nes-mappers.js`: 73 rows, `APPROXIMATE_MAPPER_COUNT = 2`, only 85 and 247 approximate, 5/19/69 partial with updated limits). `npm test --prefix frontend`: 319 tests, all passing. Root `npm test`: 1051 tests, all passing. `npm run roms:check`: 177 files in `tests/roms/` = 177 catalog entries (89 NES, 81 GB, 7 SMS/GG), 0 missing, 0 extra, 0 duplicates. `npm run build`: 353 files, 53424.2 KiB, green. No new dependencies; no browser checks this round.
- Round 23: `npm test --prefix frontend`: 319 tests, all passing (3×; Node 24, no packages; +1 in `helpers.test.mjs` for `sanitizeLastRom`/`lastRom`, +1 in `i18n.test.mjs` for the resume hint markup and DE/EN texts; mapper status assertions for 4, 6, 9, 11, 15, 215 adjusted in `rom-catalog.test.mjs`). Root `npm test`: 1045 tests, all passing (3×; includes the frontend tests). `npm run roms:check`: 170 files in `tests/roms/` = 170 catalog entries (85 NES, 78 GB, 7 SMS/GG), 0 missing, 0 extra, 0 duplicates. `npm run build`: 346 files, 47294.9 KiB, green. No new dependencies. Mapper table: 73 rows, only 5, 19, 69, 85, 247 approximate; 9 and 11 implemented (notes only), 15 and 215 partial, row 4 with the PRG-RAM-protect/MMC6/A12/MC-ACC limits, row 6 referring to the same mapper-4 limits. Browser checks (headless Chromium via the preview, 1280×800, 1024×768 and 568×320, DE/EN; screenshots `out/round23-*.png`):
  - **Transport layout**: at 1280×800 with the debugger open the stage column is 768 px wide, `.transport` is 768×115 px in two rows, no child is outside the bar and the dock starts at x=768 (no overlap); at 1024×768 the bar is 1024×115 px in two rows (dock closed) and the existing dock drawer overlays it when open; at 568×320 the bar is 568×61 px with `overflow: auto` and the page does not scroll horizontally.
  - **Picker/catalog**: 170 buttons in 3 groups (85 NES, 78 GB, 7 SMS/GG), chips `Alle (170)`, `NES (85)`, `Game Boy (78)`, `SMS/GG (7)`, `polycore-mapper115.nes`, `polycore-mapper90b.nes` and `polycore-mapper255-ram.nes` present; `mapper 90` → 4 hits including `polycore-mapper90b.nes`, `mapper 255` → 2 hits including `polycore-mapper255-ram.nes`.
  - **Resume hint**: loading `polycore-mapper115.nes` from the picker set `lastRom` (`kind: 'test'`, `system: 'nes'`); after reload the demo was still running (no auto-start) and `#resume-hint` showed **Weiter mit polycore-mapper115.nes** / badge **NES**; EN showed **Continue with polycore-mapper115.nes**; click loaded the ROM and hid the hint; close hid it. Local file `polycore-mapper255-ram.nes` set `lastRom.kind = 'file'`; after reload **ROM erneut öffnen: polycore-mapper255-ram.nes**, click opened the file chooser and hid the hint. At 568×320 the hint is 57 px high, main button 291×44 px, close 44×44 px, touch overlay hidden while the hint is visible, no page overflow. No app console errors.
  - **Mapper dialog**: 73 rows, 5 approximate rows (`5, 19, 69, 85, 247`), subtitle 73 IDs / 5 approximate, status Implemented for 9 and 11, Partial for 15 and 215, row 4 with the new limit text.
- Round 29: `npm test --prefix frontend`: 317 tests, all passing (Node 24,
  no packages; updated catalog/mapper assertions in `rom-catalog.test.mjs` for the round-29 counts (170 files, 73 mapper rows, 5 approximate flags) and
  the checker's missing/extra/duplicate detection, search/chips/empty state,
  the 73-row mapper table against the README and the mirroring/approximate
  ROM info. Root `npm test`: 1043 tests, all passing; `systems/gb/` and
  `systems/sms/` were untouched. `npm run roms:check`: 170 files in
  `tests/roms/` = 170 catalog entries (85 NES, 78 GB, 7 SMS/GG), 0 missing,
  0 extra, 0 duplicates. `npm run build`: 346 files, 47283.0 KiB, green. Browser checks from Frontend-Runde 22 (headless Chromium, desktop
  1280×800 and landscape 568×320, DE and EN; screenshots `out/round22-*.png`):
  - **Quick picker**: `#rom-picker-btn` opened the dialog with focus in
    `#rom-picker-search`, 170 buttons in 3 groups (85 NES, 78 GB, 7 SMS/GG),
    chip counts `Alle (170)`, `NES (85)`, `Game Boy (78)`, `SMS/GG (7)` and
    status `170 von 170 Test-ROMs`; the 27 round-28 mapper ROMs
    (`polycore-mapper15.nes` … `polycore-mapper255.nes`) are all in the NES
    group. Query `mapper 255` → 2 hits (`polycore-mapper255.nes`,
    `polycore-mapper255-ram.nes`), `gibtsnicht` → `Keine Treffer für
    „gibtsnicht“`, list hidden, empty state with reset visible; reset restored
    170 hits and focus in the search field. Chip NES +
    `vrc` → 9 hits (e.g. `polycore-mapper22.nes` … `polycore-vrc7.nes`);
    ArrowDown from the search field focused the first option, ArrowDown/End/
    ArrowUp/Home moved through the options and ArrowUp on the first returned to
    the search field; Enter loaded the first hit.
  - **Loading**: `polycore-vrc7.nes` loaded from the picker (`Mapper #85 · VRC7
    · unterstützt · Spiegelung: vertikal · PRG 128 KiB · CHR 64 KiB · ⚠ grob
    nachgebildet`, toast `polycore-vrc7.nes auf NES geladen`);
    `polycore-sms-demo.sms` loaded from `tests/roms/sms/` (`SMS · echter Master
    System / Game Gear-Kern`), `polycore-gg-demo.gg` loaded as Game Gear
    (`Game Gear · MODE 4 · LIVE VDP`). EN switching changed picker, empty state,
    mapper dialog and status text (`170 of 170 test ROMs`, `Pick a test ROM`,
    `Mapper table (73 IDs)`); no console errors or warnings.
  - **Mapper dialog**: footer button opened `#mapper-dialog` over the still-open
    picker with focus in `#mapper-search`, 73 rows, headers ID/Name/Board/Note/
    Status, 5 approximate rows with badge `Grob nachgebildet`, legend and
    subtitle `Alle 73 Mapper-IDs … 5 davon sind nur grob nachgebildet`;
    chip `Nur grob nachgebildet` → 5 rows (5, 19, 69, 85, 247), search `vrc7` →
    row 85, `zzzz` → empty state with reset, reset → 73 rows; Escape/close returned focus to the
    picker's mapper button while the picker stayed open.
  - **SMS/GG debugger**: with `polycore-sms-demo.sms` loaded the SMS tab bar
    showed VRAM, Patterns, Palettes, Sprites, Registers, Line IRQ, Scroll, PSG,
    Z80, System. Patterns (Mode 4) drew a 256×128 canvas with 1098 non-black
    pixels in 6 colours, meta `Mode 4 · 4 bpp · 512 tiles · 32×16 grid · 32
    bytes/tile`; the palette toggle switched the hint to sprite palette CRAM
    `$10-$1F`. Palettes showed 16 BG + 16 sprite swatches with RGB hex and raw
    code (`BG 0 #000000`, `BG 1 #0000FF`, …; SMS `6-bit · 1 byte/colour`, Game
    Gear `12-bit · 2 bytes/colour`), plus the 64-byte CRAM hex viewer. VRAM
    showed 256 bytes/page, Sprites 3 rows (2 entries + header), Registers 12
    rows, Line IRQ 4, Scroll 5, PSG 6, Z80 9 and System 8 rows; GG demo switched
    the palettes to 12-bit CRAM.
  - **568×320 landscape**: picker card 552×312 at (8,4), no overflow; close,
    search, all four chips, options and footer button measured 44 px high, the
    topbar ROMs button measured 44×44 (icon only); subtitle and hint hidden and
    the empty state kept its reset button fully inside the card. Mapper card
    552×312 with a 44 px close/search/chips and a horizontally scrollable table
    (scroll width 541 vs 517); stack and Escape closed mapper then picker.
    The SMS/GG debugger dock stayed usable, tab bar at the top of the scroll
    area, pattern canvas 469×235 wide.
  - **Honest limits**: TMS modes 0–3 patterns are not drawn (the core snapshot
    carries no decoded 1-bpp pattern view); the tab says so instead of drawing
    placeholder pixels. The mapper table is a status overview: known gaps are
    per mapper in the note column, but the 5 remaining approximate flags are a
    coarse judgement, not a per-feature test. At 1280×800 with the debugger open the
    existing transport bar still overflows into the dock area (not changed in
    this round; the debugger screenshots scroll the view above it). Catalog
    labels are static, so `npm run roms:check` must be run (and the catalog
    updated) whenever a ROM is added. Only headless Chromium was tested, not a
    physical device.
- Round 21: `npm test --prefix frontend`: 308 tests, all passing (Node 24, no
  packages; 1 new test in `i18n.test.mjs` for the round-21 UI, plus extended
  `gamepad.test.mjs`/`helpers.test.mjs` expectations for `padMaps.sms`). Root
  `npm test`: 995 tests, all passing (3×); `systems/sms/`,
  `systems/nes/` and `systems/gb/` were not changed in this round, only read
  and bound. `npm run build`: 274 files, 29736.4 KiB, green (the ROM move
  itself adds or removes no files; the total includes the merged NES/GB
  rounds). Browser checks with headless Chromium (desktop
  1280×800, landscape 568×320; screenshots `out/round21-*.png`):
  - **SMS and Game Gear in the browser**: selecting `SMS · echter Kern — Sega
    Master System` loaded `polycore-sms-demo.sms` from `tests/roms/sms/` on
    the real `Sega Master System / Game Gear` core (not Mock-8), canvas
    256×192, 49,152 non-black pixels with 5 colours, 60.0 fps, ROM info
    `Mapper #0 · Sega mapper · unterstützt · PRG 32 KiB · CHR —`. Selecting
    `GG · echter Kern — Sega Game Gear` loaded `polycore-gg-demo.gg`, canvas
    160×144, 23,040 non-black pixels, 60.0 fps. The EN switch changed status
    (`Running`), transport (`Save states`, `Rewind`, `Recording`, `Link`),
    ROM info (`supported`) and canvas aria (`Sega Master System screen, 256
    by 192 pixels` / `Sega Game Gear screen, 160 by 144 pixels`); no console
    errors.
  - **Input**: holding `ArrowRight` on the SMS demo moved the player sprite
    (RAM `$C000` 100 → 125); `Enter` incremented the Pause NMI counter
    (`$C004` 0 → 1); on the GG demo `Enter` incremented the Start NMI counter
    (`$C004` 0 → 1). A fake gamepad with the bottom A button pressed produced
    input mask `16` (frontend bit A → SMS button 1). In the Controls dialog
    the new **SMS / GG** button was active and the action column read
    `1 (A)`, `2 (B)`, `Start` while the GG console was active (and `Pause`
    for SMS); `padMaps.sms` defaults are A=0, B=1, Start=9
    (`out/round21-steuerung-sms-gamepad.png`).
  - **ROM list and quick loader**: the Test ROM select lists all seven
    SMS/GG ROMs; `_startTestRom('polycore-sms-vdp.sms')` loaded from
    `tests/roms/sms/` on the SMS core and `_startTestRom('polycore-gg-sound.gg')`
    on the GG core. The round-27 NES ROMs `polycore-apu27.nes` and
    `polycore-input27.nes` are in the select and loaded on the real NES core
    with NROM ROM info (`out/round21-nes-apu27.png`,
    `out/round21-nes-input27.png`).
  - **Screenshots**: `out/round21-sms-de.png`, `out/round21-sms-en.png`,
    `out/round21-gg-de.png`, `out/round21-gg-en.png`,
    `out/round21-sms-568x320.png`, `out/round21-gg-568x320.png`,
    `out/round21-gg-568x320-en.png`; at 568×320 the compact HUD sits at
    `x 488–562`, `y 62–110` right of the SMS canvas (`x 190–378`) and GG
    canvas (`x 204–364`), with no horizontal page overflow. Honest limits:
    headless Chromium with synthetic keyboard/gamepad input only; the debugger
    panel stays English; no physical controller or phone.
- Round 20: `npm test --prefix frontend`: 307 tests, all passing (Node 24, no
  packages; 7 new: `i18n.test.mjs` +3 for DE/EN key parity/placeholders,
  `formatNumber` and the `data-i18n*` wiring in `index.html`,
  `recording.test.mjs` +1 for English recording/replay/save-state errors,
  `gamepad.test.mjs` +1 for English labels/status/monitor,
  `rom-info.test.mjs` +1 for German/English NES/GB/SMS summaries,
  `rewind.test.mjs` +1 for German title and decimal comma). Root `npm test`:
  978 tests, all passing (includes the merged NES/GB rounds; `systems/nes/`
  and `systems/gb/` were not changed in this round, only read and bound).
  Browser checks with headless Chromium (desktop 1280×800, landscape 844×390
  and 568×320; screenshots `out/round20-*.png`):
  - **Deterministic GB adapter test**: the `state blob untouched` flake came
    from the GB core's `Rtc::serialize()` reading the real host clock
    (`std::time` -> Emscripten `emscripten_date_now` -> `Date.now()`), so two
    captures straddling a second boundary differed. `frontend/tests/gb-adapter.test.mjs`
    now pins `Date.now = () => 1_700_000_000_000` for the test process and
    restores it in `test.after`; the test still compares the full blob
    byte-for-byte. `node --test frontend/tests/gb-adapter.test.mjs`: 70/70,
    full frontend and root runs stayed green repeatedly.
  - **Rest of the UI on DE/EN**: topbar, transport, stage/drop/touch,
    play toolbar, link cable panel, controls dialog, recording dialog,
    gamepad status, rewind texts, toasts and error messages (file/ROM, link,
    save states, recording/replay, gamepad, performance) switch live between
    German and English; the choice persists in settings. Checked in the
    browser: German dialogs read `Steuerung`, `Aufnahme`, `Wiedergabe`,
    `Link-Kabel`, `Gilt für NES`, `Totzone für den linken Stick 0,45`;
    English reads `Controls`, `Input recording`, `Playback`, `Link cable`,
    `Applies to NES`, `Left stick deadzone 0.45`; English link test buttons
    show `Load serial_link_master.gb on this console`; a rejected slot shows
    `State rejected` / `Slot 1: The core rejected the state.` in English and
    `Zustand abgelehnt` / `Slot 1: Der Kern hat den Zustand abgelehnt.` in
    German (raw core message preserved); English recording status shows
    `Recording ready · 32 frames · 0.53 s` / `Recorded from frame 2391 ·
    frames 2391–2422`, and the canvas aria-label switches to `Nintendo
    Entertainment System screen, 256 by 240 pixels`. A scan of main page,
    help, controls, recording, recording dialog, shelf and link panel in EN
    found no German UI text left; the developer debugger panel keeps its
    technical English labels (`Debugger`, `Step instr`, `Nametable`, ...).
  - **Compact HUD on 568×320**: the HUD moved to the top-right free strip
    (`x 436.5–562`, `y 62–110.1`, 125.5×48.1 px), with the title and long
    labels hidden and short row prefixes (`FPS`, `Frame`, `P95`, `Rewind`) at
    8.5 px. It no longer covers the canvas (`x 190–378`, `y 66.5–220.5`) or
    the touch A/B buttons (start at `y 113`); at 844×390 it sits at
    `x 711.8–838`, `y 62–110.1`, canvas right edge 557.5, A/B start at
    `y 158.5`. In play view it is shifted below the toolbar (+50 px). The
    over-budget hint is hidden in the compact HUD; the warn colour and border
    remain (`out/round20-mobile-568x320-leistung.png`,
    `out/round20-mobile-568x320-leistung-en.png`,
    `out/round20-mobile-844x390-leistung.png`,
    `out/round20-desktop-topbar-en.png`,
    `out/round20-desktop-steuerung-de.png`,
    `out/round20-desktop-link-de.png`,
    `out/round20-desktop-aufnahme-en.png`). Honest limits: the debugger panel
    stays English by design; the compact HUD shows technical prefixes in both
    languages; headless Chromium only, no physical phone/controller.
- Round 19: `npm test --prefix frontend`: 300 tests, all passing (Node 24, no
  packages; 14 new: `haptics.test.mjs` 6, `i18n.test.mjs` 4,
  `perf.test.mjs` +2 for `percentile()` and P95/over-budget texts,
  `gb-adapter.test.mjs` +1 for real rumble transitions of `rumble_test.gb`,
  and `helpers.test.mjs` +1 for `language`/`rumbleEnabled` settings). Root
  `npm test`: 958 tests, all passing (includes the merged NES/GB rounds;
  `systems/nes/` and `systems/gb/` were not changed in this round, only read
  and bound). Browser checks with headless Chromium (desktop 1280×800, mobile
  portrait 390×844, landscape 844×390 and 568×320; screenshots
  `out/round19-*.png`):
  - **Rumble (GB core -> controller / phone)**: `rumble_test.gb` produced the
    core events 1–4 on frames 1, 5, 6, 7 (ON/OFF/ON/OFF) and stayed at event
    4 and motor OFF for the remaining 293 frames. With a fake
    `Xbox Wireless Controller (STANDARD GAMEPAD)` exposing
    `vibrationActuator.playEffect/reset`, the app made exactly 4 actuator
    calls (`playEffect('dual-rumble', { duration: 800, strongMagnitude:
    0.85, weakMagnitude: 0.45 })`, `reset`, `playEffect`, `reset`) and no
    further call over the next ~60–116 steady frames (not every frame).
    Unchecking **Rumble (Vibration) einschalten** (label 193×44) saved
    `rumbleEnabled: false` and a reloaded `rumble_test.gb` produced 0 calls;
    re-enabling produced 4 new calls. With `maxTouchPoints: 5` and no pad,
    `navigator.vibrate` received `[120, 0, 120, 0]` and `lastOutput` was
    `mobile` (`out/round19-desktop-rumble.png`,
    `out/round19-mobile-390x844-steuerung-rumble.png`).
  - **Performance P95 and budget hint**: on `dmg_basic.gb` the overlay showed
    `FPS 60,0`, `Frame-Zeit 2,05 ms`, `Frame-Zeit P95 2,90 ms`, level `ok`,
    hint hidden. With CDP CPU throttling 20× it showed `FPS 18,0`, `Frame-Zeit
    43,70 ms`, `Frame-Zeit P95 46,30 ms` and the visible hint `Über Budget
    (16,74 ms)` (title `Die Frame-Zeit liegt über dem Budget für flüssiges
    Spielen von 16,74 ms.`), level `slow`; a throttled NES run showed `Frame-Zeit
    P95 132,00 ms` + `Über Budget (16,64 ms)` and the compact HUD at 568×320 /
    844×390 was 175×84 px with no overlap with any touch button. While paused
    the P95 shows `—` and the hint hides (level `idle`); in English the
    overlay reads `Performance`, `Frame time P95`, `Over budget (16.67 ms)`
    (`out/round19-desktop-leistung-p95.png`,
    `out/round19-mobile-568x320-leistung.png`, `out/round19-mobile-844x390.png`).
    `percentile()` uses the bench's nearest-rank rule (100 samples -> 95,
    20 samples -> 19).
  - **Language DE/EN**: fresh settings are German (`<html lang="de">`).
    German shelf: `Spielstände`, `Laden`/`Speichern`, `Leer`, `Noch kein
    Spielstand`, date `22. Dez., 19:51`; switching to **EN** persisted
    `language: "en"` and showed `Save states`, `Load`/`Save`, `Empty`, `No
    save state yet`, date `Dec 22, 07:51 PM`, plus English help/perf/rumble
    labels; a rejected NES slot showed `Overwrite` in English and
    `Überschreiben` in German with meta `rejected: …` / `abgelehnt: …`.
    After a page reload the language was still English and the shelf button
    read `Save states` (`out/round19-desktop-spielstaende-de.png`,
    `out/round19-desktop-spielstaende-en.png`).
  - **Shortcuts and help dialog**: the `?` button (44×44; desktop icon-only at
    1280, label `Hilfe` above 1400) and `#lang-switch` (`DE`/`EN`, each
    44×44) sit in the transport bar. The help dialog lists `F5` Zustand
    speichern, `F8` Zustand laden, `Backspace` Zurückspulen (gedrückt halten)
    and `P` Pause / Weiter, note `Aktiver Slot: 1`, close 44×44, done 81×44;
    `?` opened and closed it, `Esc` closed it and reset `aria-expanded`.
    With focus in a temporary text input, `p`, `?`, `F5` and `Backspace` left
    the status `running`, the help closed and the slot count `0/4`; outside
    the input `P` paused/resumed, `F5` saved slot 1 (`1/4`, toast `Saved slot
    1 · NES`), `F8` loaded it and holding `Backspace` switched to `rewinding`
    and released to `paused` (`out/round19-desktop-hilfe.png`,
    `out/round19-mobile-390x844-hilfe.png`).
  - **Focus and sizes**: keyboard Tab showed a 3 px accent ring (`solid 3px
    rgb(255, 92, 56)`, offset 2 px) on `#help-btn` and on the `DE`/`EN`
    buttons (`out/round19-fokus-tastatur.png`). At 390×844 the help button,
    both language buttons and the shelf button are 44×44, the rumble switch
    label is 193×44, the performance switch label 314×44, dialog close
    44×44, `Auf Standard zurücksetzen` 176×44, `Fertig` 59×44, and the help
    card (366×502) fits the viewport without overflow; no document overflow
    at 390×844, 844×390 or 568×320 (`out/round19-mobile-390x844.png`,
    `out/round19-mobile-390x844-steuerung-rumble.png`). Honest weak spots:
    only headless Chromium with synthetic gamepads and a fake
    `navigator.vibrate` was tested, not a physical controller or phone (real
    vibration needs a user gesture and browser permission); slot dates follow
    the browser's local timezone; legacy UI outside the shelf, help, rumble
    and performance areas keeps its earlier mix of English and German.
- Round 18: `npm test --prefix frontend`: 286 tests, all passing (Node 24, no
  packages; 12 new: `gamepad.test.mjs` 4, `perf.test.mjs` 3, deadzone/list in
  `input.test.mjs`, `padMaps` migration in `helpers.test.mjs`, GB error
  descriptions in `recording.test.mjs`, `getRewindMemoryBytes` in
  `nes-adapter.test.mjs`, and a GB slot round-trip + foreign ROM/cartridge/
  wrong-version rejection test in `gb-adapter.test.mjs`). Root `npm test`: 930
  tests, all passing (includes the merged NES/GB rounds; `systems/nes/` and
  `systems/gb/` were not changed in this round). Browser checks with headless
  Chromium (desktop 1280×800, mobile portrait 390×844, landscape 844×390 and
  568×320, normal and play view; screenshots `out/round18-*.png`):
  - **Gamepad**: a fake standard-mapped pad `Xbox Wireless Controller
    (STANDARD GAMEPAD)` with A+Start and stick `[0.92, -0.1]` gave mask `1048`
    (A+Start+Rechts), toast `Controller verbunden: …`, status bar
    `Controller: …`, dialog status `Verbunden: …`, list `Controller 1
    (aktiv): …` and monitor `Gedrückt: A, Start · Stick: 0,92 / -0,10
    (Totzone 0,45) · rechts`; dialog table rows and headings are German
    (`Oben ↑ D-↑`, `Gamepad-Zuordnung für NES`)
    (`out/round18-desktop-gamepad.png`).
  - **Per-system mapping and deadzone**: in the Game Boy tab, binding A to pad
    button 2 showed `X`, toast `A ↔ X zugeordnet · Game Boy`, and saved
    `padMaps.gb.a = 2`, `x = 0` while `padMaps.nes.a = 0`; the NES tab still
    showed `A`. After closing the dialog, switching the system to GB gave
    `input.padMap.a = 2` and back to NES `a = 0`. Moving the deadzone slider to
    0.20 saved `padDeadzone = 0.2`, label `0,20`, and stick 0.30 counted as
    `rechts` (`Stick: 0,30 / 0,00 (Totzone 0,20) · rechts`, mask still 1048).
    A `gamepaddisconnected` event with no pads gave toast `Controller getrennt:
    …`, hid the status-bar item and monitor and reset the dialog status to `Kein
    Controller verbunden. Controller anschließen und eine Taste drücken.`; a
    reconnect restored the status-bar item.
  - **Performance overlay**: enabled through `#opt-perf-overlay` (label 358×44)
    and shown over the stage: `FPS 60,0`, `Frame-Zeit 13,66 ms`, `Rewind-Puffer
    29,80 MB · 137/300` (live growth to `66,38 MB · 300/300`, level `ok`); while
    paused `FPS 0,0`, `Frame-Zeit —`, rewind value kept, level `idle`. In play
    view the `Leistung` button (80×44) toggled the overlay off/on with toasts
    `Leistungsanzeige ausgeblendet` / `Leistungsanzeige eingeblendet`
    (`out/round18-desktop-leistung.png`,
    `out/round18-desktop-leistung-pause.png`,
    `out/round18-mobile-844x390-play-leistung.png`). On 568×320 and 844×390 the
    HUD switched to a compact centred box (175×57) and no longer overlapped any
    touch button (previously it covered the D-pad up button).
  - **Game Boy states**: on `dmg_basic.gb`, saving slot 1 and loading it
    through the shelf while paused restored the stored frame and tick counts
    (`frames 39`, `ticks 2727628`, registers and framebuffer matched), closed
    the shelf and showed toast `Loaded slot 1 · GB`. A stored slot with
    `state.version = 99` showed the banner `Zustand
    abgelehnt` / `Slot 1: Falsche Version: gefunden 99, erwartet 5.` / core
    message `Unsupported Game Boy save state version: 99 (expected 5)`, slot
    meta `abgelehnt: …`, only Overwrite/delete buttons, toast `Zustand nicht
    geladen: …` and left the run state unchanged (`out/round18-desktop-gb-
    zustand-version.png`). Loading the slot on `timer_corners_test.gb` (same 32
    KiB ROM-only shape, different ROM) showed `Slot 1: Der Zustand gehört zu
    einem anderen ROM.` and `save-state belongs to a different ROM (state
    checksum 8a0d5c49, current ROM checksum d91435b4)`; the run stayed
    `running` (frames 24 → 42) and the 44×44 close button hides the banner
    (`out/round18-desktop-gb-zustand-rom.png`).
  - **Focus and sizes**: Tab focus shows a 3 px accent ring (`solid 3px
    rgb(255, 92, 56)`, offset 2 px) on `.bind-btn` (200×44) and the other new
    controls (`out/round18-fokus-tastatur.png`). All new interactive elements
    are at least 44 px high in the desktop dialog and at 390×844: pad system
    buttons 64×44 / 83×44, bind buttons 113×44 on mobile, deadzone slider
    129×44 (label 48), performance switch label 314×44, footer buttons 44,
    banner close and dialog close 44×44, play-view `Leistung` 80×44. No
    horizontal overflow at 390×844, 844×390 or 568×320; transport fits
    390/390 and 568/568 px; touch buttons are at least 44×44
    (`out/round18-mobile-390x844.png`,
    `out/round18-mobile-390x844-steuerung.png`,
    `out/round18-mobile-568x320.png`). Honest weak spots: only headless
    Chromium with synthetic gamepads was tested, not a physical controller or
    phone; FPS/frame time in headless vary (58–60 fps with the overlay, 54,2
    fps in one earlier run which correctly showed level `slow`); existing
    English labels in the save-states shelf (`Save states`, `Overwrite`,
    `Empty`, date format) were left unchanged; on 568×320 the compact HUD uses
    9 px text and covers the top centre of the canvas (not the touch buttons).
- Round 17: `npm test --prefix frontend`: 274 tests, all passing (Node 24, no
  packages; 7 new: 4 `recording.test.mjs` helper tests and 3 NES adapter
  recording/replay tests using `resetCold()`). `make -j4 test` in `systems/gb`:
  236 tests / 24,927 checks, all passing. Root `npm test`: 906 tests, all
  passing (includes GB round 17 merge `ae6e26f`, NES round 23 and
  frontend/debugger). Merge: `freebuff/gb-core` (`93be826`) merged into `main`
  (`bef1654`, NES-only changes since `b74471f`) without conflicts as `ae6e26f`
  and pushed to `origin/main`; `systems/nes/` and `systems/gb/` were not changed
  in this round. Browser checks with headless Chromium (desktop 1280×800,
  mobile portrait 390×844, landscape 844×390 and 568×320, normal and play
  view; screenshots `out/round17-*.png`):
  - **Recording, download, reload, identical replay**: on `polycore-example.nes`
    started and stopped a recording (156 frames · 2,60 s, start frame 142, 84
    frames with input including `RIGHT=128`); the download produced
    `polycore-aufnahme-polycore-example-2026-12-22T20-33-48-280Z.json` (22,259
    bytes, copied to `out/round17-recording-original.json`); reloading showed
    `Aufnahme bereit · 156 Frames · 2,60 s` / `Geladen aus … · Frames 142–297`;
    replay finished with `Lauf identisch · 156 Frames ab Frame 142 verglichen`,
    detail `Alle Frame-Prüfsummen stimmen mit der Aufnahme überein.`, status bar
    `Lauf identisch` and toast `Lauf identisch · 156 Frames`
    (`out/round17-desktop-replay-identisch.png`).
  - **Tampered replay**: a copy with the checksum of frame 232 replaced by
    `0000000000000000` (`out/round17-recording-tampered.json`) showed while
    running `Abweichung ab Frame 232 · 115 / 156 Frames`, then
    `Abweichung ab Frame 232 · 1 von 156 Frames`, detail `Erwartet
    0000000000000000, erhalten e8e90157858153bf · 1 von 156 Frames weichen ab`,
    status bar `Abweichung Frame 232`
    (`out/round17-desktop-replay-abweichung.png`).
  - **Save-state warnings**: a slot with `state.version = 99` was rejected with
    banner reason `Slot 1: Falsche Version: gefunden 99, erwartet 1.` and core
    message `Unsupported NES save state version 99 (expected 1)`; a slot with
    `state.romChecksum = '0000000000000000'` with `Slot 2: Der Zustand gehört
    zu einem anderen ROM.` and `NES save state belongs to a different ROM (state
    checksum 0000000000000000, current ROM checksum ba3eadd3c687509b)`; slot meta
    showed `abgelehnt: …`, toasts `Zustand nicht geladen: …`, the run stayed
    `running`, and the 44×44 banner close button hid the banner
    (`out/round17-desktop-save-state-version.png`,
    `out/round17-desktop-save-state-rom.png`).
  - **Rewind replay switch**: with `Aufnahme mit abspielen beim Zurückspulen` on,
    a finished replay was followed by holding `Backspace` for 1.4 s; it rewound
    to frame 244 and releasing resumed `running` with replay active from frame
    238 (`Wiedergabe läuft ab Frame 238`, 60 frames), finishing with `Lauf
    identisch · 60 Frames` and toast while the run kept going
    (`out/round17-desktop-rewind-auto-replay.png`). With the switch off the
    same rewind ended in `paused` and no replay.
  - **Mobile/layout**: at 390×844 the transport fits (390/390 px, seven
    44×44 buttons) and all dialog buttons are 44 px high with a 44×44 close
    button; the dialog body scrolls and the footer stays visible. At 844×390
    all touch buttons are at least 44 px (D-pad 51, A/B 61, small 44), canvas
    overlap is 0 and Play-toolbar buttons are 44 px high. At 568×320 after the
    fixes the touch buttons are 44/55 px wide (rewind 44, SELECT/START 55),
    A/B sit 14 px higher, no touch button overlaps the canvas or each other,
    the transport fits (568/568 px) and Exit in play view is 44×44
    (`out/round17-mobile-390x844-aufnahme.png`,
    `out/round17-mobile-390x844-haupt.png`,
    `out/round17-mobile-844x390-quer.png`,
    `out/round17-mobile-844x390-play.png`,
    `out/round17-mobile-568x320.png`,
    `out/round17-mobile-568x320-play.png`). Honest weak spots: only headless
    Chromium viewports were tested, not a physical phone; the portrait dialog
    scrolls; existing English labels, date formats and debugger/shelf wording
    were left unchanged (all new visible texts are German).
- Round 16: `npm test --prefix frontend`: 267 tests, all passing (Node 24, no
  packages; 8 new: rewind helpers/setting, adapter rewind + live length,
  PPUMASK write and debugger grayscale/emphasis parity). Root `npm test`: 890
  tests, all passing (includes NES round 22 and the 8 new frontend/debugger
  tests). `npm run build` succeeds (227 files, 24622.7 KiB; hidden files and
  `build/` folders filtered). Hosted preview:
  **https://polycore-q9ounq-preview.freebuff.site/?rom=polycore-example.nes**
  (Cloudflare Worker, assets from `dist/`, republished for round 16). Browser
  check with headless Chromium (desktop 1280×800, narrow landscape 568×320,
  640×360, 667×375, 844×390; normal view and play/fullscreen view; screenshots
  `out/round16-*.png`):
  - **Rewind**: holding `Backspace` switched to `rewinding` (status `Rewind`,
    body `is-rewinding`, badge visible, transport rewind `aria-pressed=true`)
    and stepped frames back; on release it stopped in `paused` (badge hidden,
    `Resume`). Changing the Controls-dialog rewind length to 2 s changed
    `getRewindInfo().capacity` to 120 and the display to `x / 2.0 s`; with the
    default it showed `x / 5.0 s`. The touch button produced
    `sources=['touch']` and the same visible state; the Play-toolbar button
    worked in fullscreen (`is-play-view`). The debugger badge showed `RUNNING`
    → `REWIND` → `PAUSED` with blue stage outline and badge.
  - **Debugger colour switches**: Palette-tab clicks toggled `PPUMASK` live
    `$1E` → `$1F` (grayscale) → `$3F` (red + grayscale), updated the meta line
    and turned swatch 0 from `rgb(0,0,0)` to `rgb(102,102,102)` to
    `rgb(102,85,85)`; the main picture showed the core's pink/red emphasis
    output. Unit tests compare `nesOutputRgb`/`renderNesScreen` against the
    real `Ppu` framebuffer for every colour, several masks and NTSC/PAL.
  - **Test ROMs**: `polycore-mapper22.nes` loaded as `Mapper #22 · VRC2a ·
    supported · PRG 256 KiB · CHR 128 KiB`; `polycore-namco163-8ch.nes`
    loaded and ran (`Mapper #19 · Namco 163 · supported · PRG 128 KiB · CHR
    64 KiB · submapper 5`); both and `polycore-vrc2b/c.nes` were present in the
    round-15 test ROM list (round 22: `#rom-picker-btn` / `#rom-picker-dialog`).
  - **Narrow landscape**: after the CSS fixes no canvas overlap with D-pad,
    A/B, menu row or Play toolbar at 568×320, 640×360, 667×375 or 844×390
    (measured rectangles); in play view at 568×320 the canvas is 248×203
    between toolbar and bottom row, at 667×375 it is 293×240. Honest weak
    spots: the rewind badge overlaps the top edge of the canvas in play view,
    the canvas is smaller at 568×320 to stay clear, the topbar hides the test
    ROM selector and truncates system names below 640 px, the status bar cuts
    ROM info, the transport bar omits ROM chip/audio meter, and the small
    touch buttons are 25 px high (D-pad 42 px at 568×320), below the usual
    44 px touch-target guideline. Only headless Chromium viewports were tested,
    not a physical phone.
  - **Hosted preview**: deployed and checked over HTTPS after the final build;
    the page loaded the NES core, the rewind display and colour switches.
- Round 15: `npm test --prefix frontend`: 259 tests, all passing (Node 24, no
  packages; 5 new tests for GB/SMS/normal ROM-info, touch mask input and the
  SGB setting/adapter). Root `npm test`: 864 tests, all passing (GB/GBC round
  15+16 merge `865c349`, NES round 19, frontend and debugger);
  `make -C systems/gb -j4 test`: 232 tests / 24821 checks, all passing.
  `npm run build` succeeds (220 files, 23334.6 KiB; hidden files and `build/`
  folders filtered). Hosted preview: **https://polycore-q9ounq-preview.freebuff.site/?rom=polycore-example.nes**
  (Cloudflare Worker `scripts/sites-worker.js` + `deploy.json`, assets from
  `dist/`). Browser check with Chromium (desktop and 844×390 mobile landscape;
  screenshots `out/round15-example-ui.png`, `out/round15-mobile-landscape.png`):
  - **Example ROM & info line**: `?rom=polycore-example.nes` loaded and ran
    (`Mapper #0 · NROM · supported · PRG 16 KiB · CHR 8 KiB`), 57 test-ROM
    options present; the deployed preview loaded the NES core and the same ROM
    over HTTPS with no console errors.
  - **Own ROMs**: file picker loaded `polycore-mmc4.nes` (`Mapper #10 · MMC4 ·
    supported · PRG 64 KiB · CHR 32 KiB`), drag and drop loaded
    `mbc5_test.gb` (`Mapper #3 · MBC5 · PRG 512 KiB · RAM 32 KiB · type 0x1B`),
    and a synthetic mapper-8 file showed `Mapper #8 · Unknown mapper · not
    supported · PRG 16 KiB · CHR 8 KiB` with the core's supported-mapper
    error toast.
  - **Mobile/fullscreen**: touch pad produced input mask `24` (Right+A) and
    returned to `0` on release; in 844×390 landscape the D-pad sat at the left
    (x=14), A/B at the right (x=698), Select/Start bottom-right, canvas
    centered; fullscreen entered `is-play-view` with only Pause/Reset/Exit
    visible and exited cleanly. The SGB checkbox toggled
    `sgb.hardware/active` live on `sgb_round16_test.gb`.
  - **Gamepad**: a synthetic standard-mapped pad yielded mask `24` for D-pad
    Right + A, reported `Gamepad: Test Pad (STANDARD GAMEPAD)` and showed the
    connect toast.
  - **Hosted preview**: `sites inspect` confirmed the preview environment
    published; `/`, the example ROM, `sgb_round16_test.gb`, `gb_core.wasm` and
    `rom-info.js` returned 200, and the deployed page loaded the example ROM,
    ran the GB/SGB ROM and toggled SGB live.
- Round 14: `npm test --prefix frontend`: 244 tests, all passing (Node 24, no
  packages). Root `npm test`: 589 tests, all passing (GB/GBC round-14 merge
  `cc82109`, NES mapper 6/7/9/10/11/66/71 tests, SMS/GG, shared core, frontend
  and debugger); `make -C systems/gb -j4 test`: 211 tests / 22968 checks, all
  passing. `npm run build` succeeds (229 files, 32973.7 KiB). Browser check with
  real Chromium screenshots (saved under `out/`):
  - **NES System tab** (`out/round14-nes-mmc4-system.png`,
    `out/round14-nes-camerica-system.png`): all seven mapper ROMs loaded from
    the topbar **Test ROMs…** select; the System tab showed `MMC3 clone · #6`,
    `AxROM · #7`, `MMC2 · #9`, `MMC4 · #10`, `Color Dreams · #11`, `GxROM ·
    #66` and `Camerica · #71` with iNES format, PRG/CHR sizes, PRG RAM,
    mirroring, scroll and sprite size; MMC4 showed `64 KiB PRG · CHR ROM
    32 KiB` and `PRG RAM 8 KiB`, Camerica `128 KiB PRG · CHR RAM 8 KiB` and
    `single-screen high`.
  - **Link panel & test ROM select** (`out/round14-link-panel.png`,
    `out/round14-link-panel-roms.png`): the panel kept the old GB test ROM
    rows, Round 7, SMS/GG, Round 8–10 and Round 13 grids and added **Round 14
    ROMs** plus the partner column; `out/round14-link-panel-roms.png` includes
    `lyc_vblank_test.gb` and `timer_corners_test.gb`.
  - **Audio meter** (`out/round14-audio-meter.png`): on `cgb_basic.gb` with
    CH2 enabled (`$FF17=$F0`, `$FF19=$86`, NR50/NR51 on), `AudioContext.state`
    was `running`, `baseLatency=0.01`, `outputLatency=0.01`, `leadTime=0.05`
    and the transport meter showed **PEAK 47% / RMS 11%** (`lastPeak≈0.474`,
    `lastRms≈0.107`, tooltip `Peak 47% · RMS 11% · WebAudio latency 10 ms`);
    the GB **Audio output** row matched the same block.
  - **Save state & `gb-test.html`**: on `polycore-camerica.nes` slot 1 saved
    and loaded through the shelf (`save=true`, `load=true`, registers/PC
    restored); `gb-test.html` listed 37 ROM buttons and loaded old
    `mbc6_test.gb` (`mapper: MBC6`) and new `timer_corners_test.gb`
    (`mapper: ROM-only`).
- Round 13: `npm test --prefix frontend`: 241 tests, all passing (Node 24, no
  packages). Root `npm test`: 577 tests, all passing (GB/GBC incl. round-12/13
  core merge, NES Runde 9 merged from `main`, SMS/GG, shared core, frontend
  and debugger). `npm run build` succeeds (153 files, 16514.6 KiB). Browser check with real
  Chromium screenshots (saved under `out/`):
  - **Link ring** (`out/round13-link-ring.png`): the Link panel showed the
    Ring selector at `4 cores`, Delay `128 T`, the Cores list with Core 2–4
    each loaded with `serial_link_slave.gb`, and `Connected`; the main
    `serial_link_master.gb` and all three partners exchanged bytes over the
    bridge (`main: 8 sent / 8 received · partner: 2 sent / 2 received · core
    3: 2 sent / 2 received · core 4: 2 sent / 2 received`), all four pair rows
    showed `total 8`, and the ROM markers were `5a`, `5a`, `ee`, `ee`.
  - **Double-speed hint** (`out/round13-link-speed-hint.png`): with
    `link_echo_cgb_master.gb` (CGB, KEY1 double speed, `MODE CGB 2×`) linked
    to `dmg_basic.gb` (DMG), the panel showed the Doppeltempo-Hinweis text
    (524288 Hz over the DMG 500 kHz limit, partner not clocked, master reads
    `$FF`); with a CGB partner the hint stayed hidden.
  - **GB Audio tab** (`out/round13-gb-audio-pcm.png`): on `cgb_basic.gb` with
    CH2 enabled, the Audio tab showed `PCM12 $F0` (`CH2 $0F / CH1 $00`),
    `PCM34 $00`, and `Audio output Peak 47% · RMS 12%` with `audible signal`
    and `0 sample frame(s) queued`; `gfx.pcm` matched `$F0`/`$00` and
    `gfx.audioOutput.lastPeak` was ≈0.47.
  - **NES MMC5** (`out/round13-nes-mmc5.png`,
    `out/round13-nes-mmc5-split-irq.png`, `out/round13-nes-mmc5-exram.png`):
    `polycore-mmc5.nes` showed Mapper `MMC5A · PRG 4×8 KiB`, PRG regs
    `$5114=$80 $5115=$82 $5116=$83 $5117=$87`, PRG slots
    `$8000:ROM#0 $A000:ROM#2 $C000:ROM#3 $E000:ROM#7`, CHR regs
    `$5120`–`$512B`, Split `right side` (threshold 16, bank 3, ExRAM row 0),
    IRQ clear (target 80, `$5204=$40`) and PCM `$80`/multiplier `173×211=36503`;
    the ExRAM hex viewer showed the 1 KiB in 4 pages with Prev/Next (`page
    1/4`, bytes `00 01 02 03 ...`) and Next switched pages.
  - **NES APU Mixer** (`out/round13-nes-apu-mixer.png`,
    `out/round13-nes-apu-mixer-mmc5.png`): `polycore-apu-timing.nes` showed
    `60/60 frames`, Triangle 100%, Noise 53%, DMC 99% and Mix 71% bars plus
    peak percentages; `polycore-mmc5.nes` showed MMC5 PCM 50% and Mix 35%.
- Round 12: `npm test --prefix frontend`: 231 tests, all passing (Node 24, no
  packages). Root `npm test`: 535 tests, all passing (NES round 7/8 merged
  from `main`, GB/GBC, SMS/GG, shared core, frontend and debugger).
  `npm run build` succeeds (141 files, 15970.8 KiB). Browser check with real
  Chromium screenshots (saved under `out/`):
  - **Controls dialog** (`out/round12-controls-options.png`): Console options
    showed PAL (313 lines), SMS1 quirks, GG ghosting, Strength 0.25, 3D
    glasses, Lightgun X/Y and GBC color correction (standard off). Clicking
    PAL/quirks/ghosting (strength 0.50)/3D/lightgun (X=100, Y=120) kept the
    same SMS adapter object and ROM hash; the live snapshot reported
    region `pal`, 313 lines, quirks on, ghosting 0.50, 3D connected and
    lightgun `{x:100, y:120}`; values persisted in settings.
  - **GG System tab** (`out/round12-gg-system.png`,
    `out/round12-gg-system-options.png`): showed `PAL`, `313 lines/frame`,
    `SMS1 quirks on`, `GG ghosting on · strength 0.50`, `Lightgun X 100 ·
    Y 120 · P1`, `3D glasses on` and `Save state v3 · SMS/GG`
    (`polycore-sms-state · JSON envelope v1 · core blob version 3`).
  - **Link panel** (`out/round12-link-smsgg-roms.png`): the SMS/GG ROMs row
    listed all five required ROMs in full; clicking `polycore-sms-vdp.sms`
    loaded it on the SMS core, `polycore-gg-sound.gg` switched to GG, **Same
    ROM** created the partner and **Link starten** connected; a GG UART byte
    showed `main: 1 sent / 0 received · partner: 0 sent / 1 received` and
    clicking **Reset stats** reset the line to `0 sent / 0 received` while
    staying connected.
  - **GBC System + shelf** (`out/round12-gbc-shelf.png`): toggling GBC color
    correction live on `cgb_basic.gb` gave `Color correction on`,
    `Save state v5 · PGB1`, `Speed Normal Speed`, and the Save states panel
    showed `Save states v5 · Stored in this browser`.
  - **GB double speed** (`out/round12-gb-double-speed.png`):
    `double_speed_test.gb` loaded from the link quick grid as GBC (CGB header
    flag), ran with `KEY1 $FE`, `MODE CGB 2×` and System rows `Speed Double
    Speed`, `Color correction on`, `Save state v5 · PGB1`.
  - **`gg-test.html`** (`out/round12-gg-test-live.png`): `polycore-gg-sound.gg`
    stayed on the same core object while PAL, SMS1 quirks, ghosting
    (strength 0.50) and 3D glasses were toggled; the status block updated to
    `region: PAL`, `313 lines/frame`, `SMS1 quirks on`, `ghosting on 0.50`,
    `3D glasses on` without a ROM reload.
- Round 11: `npm test --prefix frontend`: 227 tests, all passing (Node 24, no
  packages). Root `npm test`: 506 tests, all passing (NES incl. round 6 after
  the merge, GB/GBC, SMS/GG core tests incl. SMS/GG round 4/5, shared core,
  frontend and debugger). `npm run build` succeeds (137 files, 15762.2 KiB).
  Browser check with real Chromium screenshots (saved under `out/`):
  - **SMS System tab** (`out/round11-sms-system.png`): `polycore-sms-demo.sms`
    showed VDP mode `192 lines` (Mode 4 · 192/224/240-line modes · 262 lines
    per frame · 256×192), PAL/NTSC `NTSC`, SMS1 quirks `off`, GG ghosting
    `off`, link cable `disconnected`, lightgun `off` and 3D glasses `off`;
    each row's long description wrapped inside the panel.
  - **GG System + PSG** (`out/round11-gg-psg.png`, `out/round11-gg-link.png`):
    `polycore-gg-demo.gg` showed all seven System rows (VDP geometry 160×144,
    PAL/NTSC, quirks, GG ghosting, link cable GG 8N1, lightgun, 3D glasses)
    and the PSG tab listed CH1 `L +0.00 · R −1.00`, CH2 `L +0.82 · R +0.00`,
    CH3/CH4 `L +0.00 · R +0.00` and Stereo `$21` with `mix L +0.21 · R
    −0.25 · nonlinear DAC curve · low-pass 8000 Hz`.
  - **Link panel** (`out/round11-link-start.png`, `out/round11-link-stats.png`):
    after clicking **Same ROM** the partner showed `polycore-gg-demo.gg` on a
    160×144 canvas and the button read **Link starten**; clicking it showed
    `Connected`, switched the button to **Link trennen**, linked both cores
    and reset them together. After enabling the GG UART and sending `$A5`
    from the main core, the stats line read `main: 1 sent / 0 received ·
    partner: 0 sent / 1 received · main → $A5 / ← $00 · partner → $00 / ←
    $A5`, and the System tab row showed `connected · peer linked` with `TX 1`.
  - **`gg-test.html`** (`out/round11-gg-test.png`): the page showed all seven
    ROM buttons (including the five required `polycore-sms-vdp.sms`,
    `polycore-sms-sound.sms`, `polycore-gg-sound.gg`,
    `polycore-sms-psg-ramp.sms`, `polycore-mapper-test.sms`); each required
    ROM loaded with its own ROM hash and frame/audio progress. With PAL, SMS1
    quirks, GG ghosting `0.35`, 3D glasses and lightgun `110/70` enabled, the
    status read `region: PAL`, `313 lines/frame`, `SMS1 quirks on`, `ghosting
    on 0.35`, `lightgun X 110 · Y 70 · P1`, `3D glasses on`, GG stereo `CH1 R
    · CH2 L`, `PSG levels: CH1 +1.00 · CH2 −0.82 ...`, `mix L −0.21 · R
    +0.25` and `DAC nonlinear (dacCurve(0.5)=0.688)`.
- Round 10: `npm test --prefix frontend`: 221 tests, all passing (Node 24, no
  packages). Root `npm test`: 489 tests, all passing (NES, GB/GBC, SMS/GG core
  tests incl. SMS/GG round 5, shared core, frontend and debugger). `npm run build` succeeds
  (135 files, 15700.2 KiB). Browser check with real Chromium screenshots
  (saved under `out/`):
  - **MBC6** (`out/round10-debugger-mbc6.png`): loading `mbc6_test.gb` from
    the link panel showed Mapper `MBC6` (`id mbc6 · cart $20 · 64 ROM banks ·
    32 KiB RAM · battery`), Save state `v5 · PGB1`, and `MBC6 flash`
    `flash on · write on · sector 0 unprotected` (the ROM reached `$C010=0x5A`).
  - **Link panel** (`out/round10-link-panel.png`): the new "Round 8–10 ROMs"
    grid listed all twelve buttons (`sgb`, `rumble`, `ir`, `stop`, `mbc1m`,
    `huc1`, `huc3`, `mmm01`, `tama5`, `mbc7`, `camera`, `mbc6`) and each
    loaded its ROM from `tests/roms/gb/`.
  - **SGB option wired** (`out/round10-debugger-sgb.png`): with `sgb: true`
    the GB demo showed SGB `standby` plus the SGB PAL/ATTR/MASK_EN rows in
    the System tab; after loading `sgb_test.gb` the same rows stayed visible
    and the Save states shelf hint read `Save states v5 · Stored in this
    browser…`.
  - **Rumble status** (`out/round10-gbtest-rumble.png`): on `gb-test.html`
    `rumble_test.gb` showed `Rumble: ON · host output active` for 60
    consecutive animation frames (the 900 ms hold after the motor pulses;
    live `rumbleActive` was false again by then) with the "Rumble output"
    checkbox visible and checked throughout; the ROM ended with
    `$C010=0x5A`, the status block showed `save-state: v5`, and the ROM row
    included `mbc6_test.gb`.
- Round 9: `npm test --prefix frontend`: 219 tests, all passing (Node 24, no
  packages). Root `npm test`: 425 tests, all passing (NES, GB/GBC, SMS/GG core
  tests, shared core, frontend and debugger). `npm run build` succeeds
  (128 files, 14327.8 KiB). Browser check with real Chromium screenshots
  (saved under `out/`):
  - **GB demo + System tab** (`out/round9-debugger-system.png`): `dmg_basic.gb`
    ran on the real WASM core; the debugger System tab showed Mapper
    `ROM-only`, Rumble `n/a`, SGB `off`, IR port (FF56) `sender off ·
    receiver dark`, KEY1 `$FF`, Boot ROM `unmapped`, and idle OAM/HDMA/GDMA
    rows; values wrap cleanly beside their descriptions.
  - **MBC7** (`out/round9-debugger-mbc7.png`, `out/round9-gbtest-mbc7.png`):
    uploading `mbc7_test.gb` showed Mapper `MBC7` (`cart $22 · 16 ROM banks ·
    battery`), Rumble `off` (`MBC7 (0x4000 bit 3) · header rumble bit set ·
    motor off`), MBC7 sensor `X $81D0 · Y $81D0` (`latched`) and MBC7 EEPROM
    `256 bytes · EWEN off`. On `gb-test.html` the mapper line read
    `mapper: MBC7`, save RAM 256 B; after `setAccelerometer(0x1234, 0xabcd)`
    and Reset, RAM `$C000` was `34 12 CD AB CA FE`, the sensor reported
    `X $1234 · Y $ABCD`, EWEN was on and EEPROM word 5 was `$CAFE`
    (bytes `FE CA`).
  - **Camera** (`out/round9-debugger-camera-rows.png`,
    `out/round9-debugger-camera.png`, `out/round9-gbtest-camera.png`,
    `out/round9-gbtest-camera-status.png`): uploading `camera_test.gb`
    showed Mapper `Game Boy Camera` (`cart $FC · 128 KiB RAM · battery`),
    Camera `capture idle · 0/32446` (`regs deselected (SRAM) · rejections 0`),
    Camera regs `reg0 $03 · exp $0000` (`reg1 $80 (invert on)`, capture start,
    invert on) and Camera mock image `128×112 · 4 levels` (histogram
    `0:3584 1:3584 2:3584 3:3584`). The preview canvas rendered the 4-level
    block pattern (white/grey/dark/black pixels) with its caption below. The
    `gb-test.html` status showed `mapper: Game Boy Camera`, `save RAM: 131072
    B`, the Rumble/SGB/IR line, and the test page screenshot shows the visible
    "Rumble output" checkbox next to the new round-8/9 ROM buttons.
- Round 8: `npm test --prefix frontend`: 201 tests, all passing (Node 24, no
  packages). Root `npm test`: 407 tests, all passing (NES, GB/GBC, SMS/GG core
  tests, shared core, frontend and debugger). `npm run build` succeeds
  (115 files, 10954.9 KiB). Browser check with real Chromium screenshots
  (saved under `out/`):
  - **SMS main page** (`out/round8-sms-vram.png`): switching the selector to
    `SMS · real core — Sega Master System` loaded `polycore-sms-demo.sms` on
    the real SMS/GG core (status `SMS · 256×192 · PAR 1:1`, `real Sega Master
    System / Game Gear core`); the debugger showed `SMS/GG Z80`, `MODEL Master
    System`, PC `$01CA`, HALT set, and the VRAM tab with 16 KiB in 256-byte
    pages (`$0000-$00FF · page 1/64`). Holding `ArrowRight` moved the player
    sprite right (`$C000` 100 → 142); `X` (button 1) and `Enter` (Pause)
    incremented the demo's counter at `$C004` from 0 to 1, and the game kept
    running at ~60 fps.
  - **SMS debugger tabs** (`out/round8-sms-cram.png`,
    `out/round8-sms-sprites.png`, `out/round8-sms-registers.png`,
    `out/round8-sms-lineirq.png`, `out/round8-sms-scroll.png`,
    `out/round8-sms-psg.png`, `out/round8-sms-z80.png`): all seven tabs
    rendered live data. CRAM showed 32 colour swatches and the 6-bit CRAM
    bytes with the SMS explanation; Sprites listed 2 Mode-4 sprites for SAT
    `$3F00` (player X `$8E`/Y 63/tile 03, 8×8, off-screen dimming); Registers
    decoded R0 `$04` (Mode 4), R1 `$60` (display + VBlank IRQ), R2 `$FF`
    (name table `$3800`), R5 `$FF` (SAT `$3F00`), R7 `$00` (backdrop 16);
    Line IRQ showed line IRQ disabled, VBlank enabled, down-counter 254 /
    reload 255; Scroll showed R8 → 37 px, R9 latched at 0, name table
    `$3800`; PSG showed CH1 `$1F5` 0 dB, CH2 `$1A3` −4 dB, CH3/CH4 mute with
    noise LFSR, mono mixing and latch ch 1; Z80 showed A `$02`, F `$10`,
    PC `$01CA`, IX/IY `$0000`, alternate registers `$0000`, flag H set, IM 1,
    IFF1/IFF2 on, `HALT halted`, I `$00`/R `$1C` and the live cycle count.
  - **Game Gear** (`out/round8-gg-psg.png`, `out/round8-gg-sprites.png`):
    switching to `GG · real core — Sega Game Gear` loaded
    `polycore-gg-demo.gg` at 160×144 (`MODEL Game Gear`, title `GG ·
    PolyCore`); holding `ArrowLeft` moved the sprite left (`$C000` 100 → 64)
    and `Enter` (Start) incremented `$C004` to 1. The PSG tab showed stereo
    `$21` (`GG port $06: CH1 R · CH2 L · CH3 off · CH4 off`), CH1 `$1F6`
    0 dB, CH2 `$1A3` −4 dB, CH3/CH4 mute; the Sprites tab listed the two
    Game Gear sprites in Mode 4.
- Round 7: `npm test --prefix frontend`: 184 tests, all passing (Node 24, no
  packages). Root `npm test`: 344 tests, all passing (NES core, shared core,
  frontend and debugger). `npm run build` succeeds (104 files, 10759.6 KiB,
  incl. the 8 MiB `mbc5_large_test.gb`). Browser check
  with real Chromium screenshots (saved under `out/`):
  - **Main page** (`out/round7-main.png`): the app loaded the GB demo on the
    real WASM core, debugger open with the new `System` tab next to
    Tilemap/Patterns/OAM/Palettes/LCD/Serial/Audio.
  - **Test-ROM buttons** (`out/round7-testroms.png`): the Link panel showed the
    existing Master/Slave/Wave audio buttons and the new "Round 7 ROMs" grid
    with all twelve filenames, each loading the matching ROM under
    `tests/roms/gb/`.
  - **System tab** (`out/round7-debugger-system.png`): after loading
    `double_speed_test.gb` the app switched to GBC, the CPU Mode counter read
    `CGB 2×`, and the System tab showed Mapper `ROM-only`, Rumble `n/a`,
    KEY1 `$FE` (`double speed (KEY1.7 = 1) · prepare clear`), Boot ROM
    `unmapped` (`FF50 $01`) and idle OAM/HDMA/GDMA rows; the live snapshot
    had `key1: {value: 254, currentSpeed: true, prepare: false, cgb: true}`.
  - **HDMA registers** (`out/round7-debugger-hdma.png`): after
    `hdma_gdma_test.gb` the System tab showed HDMA1–2 `$C0 $20` (source
    `$C020`), HDMA3–4 `$19 $20` (dest `$1920`), HDMA5 `$FF` (inactive,
    bit 7 = 1) and GDMA `idle`; the live `dma` block carried
    `hdmaSource: 49184`, `hdmaDest: 6432`, `hdma1..4: 192, 32, 25, 32`.
  - **PPU pipeline** (`out/round7-debugger-ppu.png`): with `ppu_fifo_test.gb`
    paused in mode 3 (LY 0, dot 92), the LCD tab showed PPU FIFO `16 / 0`
    (`BG FIFO 16/16`, `OBJ FIFO 0/16`), Fetcher `step 0` (tile, timer 2,
    tile `$02`, pixel 16), Mode 3 `172 dots` and Quirks `none`.
  - **GB test page** (`out/round7-gbtest-mbc5large.png`,
    `out/round7-gbtest-doublespeed.png`): the two new buttons loaded on
    `gb-test.html`; status read `ROM: mbc5_large_test.gb (8388608 bytes,
    9AA1683D)`, `mapper: MBC5`, `save RAM: 131072 B` (getSaveRam 131072) for
    one, and `mode: CGB double speed`, `KEY1` `$FE` for the other.
- Round 6: `npm test --prefix frontend`: 169 tests, all passing (Node 24, no
  packages). Root `npm test`: 329 tests, all passing (NES core, shared core,
  frontend and debugger). `npm run build` succeeds (91 files).
- Round 6 browser check with real Chromium screenshots (saved under `out/`):
  - **Link cable** (`out/round6-link-connected.png`): GB demo switched to
    `serial_link_master.gb`, partner `serial_link_slave.gb` loaded in the
    panel, Connect clicked while the master had already run standalone
    (frame 46); Connect reset both cores, the status showed `Connected`, the
    transfer stats read `Transfers: 8 main, 2 partner · main sent $4B /
    received $FF`, both cores were at frame 72, RAM marker `$C010` was `$5A`
    on both, the master received `A1 A2` (`$C000/$C001`) and the partner
    received `31 32`; both serial snapshots reported `linked: true`.
  - **Serial tab** (`out/round6-debugger-serial.png`): SB `$FF`, SC `$7F`
    (`bit 7 clear · internal clock selected · normal 8192 Hz clock`),
    Transfer `idle`, Link `linked` (while the cable was coupled).
  - **Audio tab** (`out/round6-debugger-audio.png`): after loading
    `audio_wave_test.gb` on the main console the Audio tab showed NR52 `$F4`
    (`APU on · CH1 off · CH2 off · CH3 on · CH4 off`), Channels `CH3 active`,
    NR50 `$77` and NR51 `$44` (`CH3 L+R`); the snapshot matched
    `audio.channels:[false,false,true,false]` and the cable had disconnected
    cleanly when the main ROM changed.
  - **Legacy save slot** (`out/round6-legacy-slot.png`): a v1 GB slot injected
    into slot 2 was listed as `incompatible (old GB save v1) — overwrite or
    delete` with only `Overwrite` and `×` (no Load); clicking the row's load
    path through `_loadSlot` returned false, showed `Could not load slot 2:
    Game Boy save-state version 1 is no longer supported (current version
    3). The slot was left unchanged.`, kept the raw slot payload identical and
    did not touch the running core. The pre-existing v1 slot 1 was flagged the
    same way.
- Round 5: `npm test --prefix frontend`: 153 tests, all passing (Node 24, no
  packages). Root `npm test`: 313 tests, all passing (NES core, shared core,
  frontend and debugger). `npm run build` succeeds.
- Round 5 browser check with real Chromium screenshots (saved under `out/`):
  - **DMG** (`dmg_basic.gb`): Tilemap shows the green VRAM map with the cyan
    scroll viewport outline at the top-left and the dark tile matching the
    live canvas; Patterns shows both 128×128 tables with DMG shades; OAM
    lists 40 sprites (sprite 00: Y=20, X=18, TILE=02, P0, 8×8) with the rest
    dimmed off-screen; Palettes shows BGP/OBP0/OBP1 `$E4` with four shades
    each; LCD lists LCDC `$93`, STAT `$81` (mode 1, LY≠LYC), LY `$90` (line
    144), LYC `$00`, SCX/SCY `$00/$00`, WX/WY `$00/$00`.
  - **GBC** (`cgb_basic.gb`): Tilemap renders the red background with the
    green attribute-cell tile at (8,0) and the CGB header; Palettes shows BG
    palettes 0–7 (P0 red `001F`, P1 green `03E0`, unused white `7FFF`) and
    OBJ palettes 0–7 (all `0000`), with RGB555 hex codes.
  - **NES** (`polycore-demo.nes` and uploaded `polycore-mmc1-scroll.nes`):
    the 256×240 tilemap matches the live canvas; the scroll demo updates
    scroll X live, shows the red/blue nametable split and moving sprites;
    the Sprites button removes the sprite overlay and changes the info line
    to `sprites off`; clicking a tile shows index, palette, attribute,
    nametable/bank and coordinates (e.g. `Tile $02 · Palette 0 · Attr $00 ·
    NT1 → bank 1`).
- Round 4: `npm test --prefix frontend`: 142 tests, all passing (Node 24, no
  packages). Root `npm test`: 302 tests, all passing (NES core, shared core,
  frontend and debugger).
- Chromium via the local server with the real NES demo
  (`tests/roms/polycore-demo.nes`, served on the real NES core; no console
  errors, all module requests 200): selector shows "NES · real core — …" and
  "demo core" for the other systems; status bar shows "real NES core"; the
  demo runs at ~60 fps with pixel-crisp 2x canvas scaling (256x240 at
  585x480 CSS px, PAR 8:7); holding ArrowRight/LEFT moves the ship (RAM `$00`);
  debugger shows `NES 6502` registers/flags (I and Z set), FRAME/TICKS
  counters, real 6502 disassembly around PC and the ROM hex dump at PC; Pause
  freezes the frame, "Step instr" advances PC by one instruction (`LDA $03`,
  2 bytes, 3 ticks); a breakpoint at `0xC0E6` stops the run with
  `Break · 0xC0E6`; memory jump to `0010` shows RAM; switching to GB/GBC loads
  the Mock-8 demo (160x144, "Mock-8 demo core") and hides the graphics
  section (round 4: GB/GBC now run on the real WASM core); switching back
  loads the real NES core/demo again; dropping an
  invalid `.nes` shows the loader error and keeps the running demo. Mock-8 UI
  behaviour (remapping, save-state thumbnails, shortcuts, drag & drop, invalid
  input feedback) was verified in round 1.
- Round 3 browser checks (`polycore-demo.nes`, debugger open):
  - **PPU Graphics**: Nametable tab shows 128 rows of 2 KiB hex data from live
    VRAM; Patterns tab shows two 128×128 canvases – bank 0 has four colours
    from BG palette 0, the tag `BG + SPR` and matches the CHR bytes
    pixel-for-pixel (1024 sampled pixels, 0 mismatches); bank 1 is empty and
    tagged `unused`; OAM tab has 64 sprites (sprite 0: X=32, Y=63, tile 03,
    attr 00, flags `P0`; 63 off-screen `F0` entries dimmed); Palette tab has 32
    swatches in BG 0–3 / SPR 0–3 rows, all colour codes match the core palette
    (0 mismatches).
  - **Save/Load**: paused at frame 2604 (dot-PPU core), saved slot 4, moved 5
    frames left (RAM `$00` 53 → 48, picture changed), loaded slot 4 via the
    shelf: framebuffer and canvas match the saved state immediately
    (byte-identical, no extra step), RAM `$00`=53, PC, ticks and PPU position
    (`scanline`/`dot`/`frame`/`v`/`t`/`x`/`w`) are identical, status stays
    Paused. Slot size ≈ 364 KB. States without `ppu.framebuffer` (older format)
    are covered by unit tests: they load and keep the current picture until the
    next frame.
  - **BRK**: a test ROM (BRK at `0x8004`, handler increments `$13`, loop
    increments `$12` modulo 256) loaded through the real file input: the
    observed status sequence was `Paused → BRK · 0x8004 → Running`
    (`data-state="brk"`), the debugger showed `BRK · 8004`, the toast read
    `BRK at 0x8004 — CPU continues`; `isHalted()` stayed false, Play and Step
    stayed enabled, frames advanced (1 at the BRK stop → 28 after 450 ms), ticks
    advanced, RAM `$10`=1, `$11`=2, `$13`=1 and `$12` kept counting. After the
    1.6 s notice the status returned to `Running` while frames kept advancing
    (118 frames). The same ROM still yields a valid graphics snapshot.
  - **Mapper 4 in the browser**: `tests/roms/polycore-mmc3.nes` loaded through
    the file input runs on the real core (`mapper: { id: 4, name: 'MMC3' }`,
    43 frames in the sample, 61,440 non-black pixels) and the graphics views
    show its nametable, pattern data and vertical mirroring.
- Round 4 browser checks (Chromium via the local server, no console errors;
  only Canvas2D `willReadFrequently` warnings from the test's own
  `getImageData` reads):
  - **Selector / cores**: 19 entries; "GB · real core — Game Boy" and
    "GBC · real core — Game Boy Color" are separate, both report the real
    "Game Boy / Color" core (WASM loaded with the `application/wasm` MIME).
  - **DMG (`tests/roms/gb/dmg_basic.gb`)**: loaded via the GB demo; canvas
    160×144, pixels `(0,0)` COLOR2 `#306230`, `(8,0)` COLOR1 `#8bac0f`,
    sprite `(16,16)` COLOR3 `#0f380f`; real keyboard `KeyX`/`KeyZ` (A/B) toggle
    the palette (input masks 16 and 32 seen during the hold, palette inverted
    and restored); debugger shows `GB/GBC SM83`, A/B/C/D/E/H/L/F + PC/SP, flags
    Z/N/H/C, pairs BC/DE/HL and Mode DMG; PPU graphics section hidden. Slot 1
    saved through the UI (`polycore.v1.state.gb.0`, 191,132 chars JSON, entry
    state `system:'gb'`, PGB1 blob 189,364 base64 chars); after advancing frames
    and inverting the palette, loading the slot via the shelf restored canvas
    and framebuffer byte-identically, plus registers, frames and ticks, while
    paused. `dmg_basic.gb` uploaded through the file input from GBC switched
    the selector to GB (toast `switched to GB`).
  - **CGB (`tests/roms/gb/cgb_basic.gb`)**: loaded via the GBC entry/demo and
    through the real file input while GB was selected (the CGB header flag
    0x80 switched the selector to GBC, toast `switched to GBC`); core snapshot
    `cgb:true`, canvas pixels `(0,0)` red `#ff0000` and `(8,0)` green
    `#00ff00`; debugger Mode CGB, flags Z/N/H/C, pairs; graphics hidden. GBC
    slot 1 under `polycore.v1.state.gbc.0` (191,065 chars JSON, state
    `system:'gbc'`, GB slot untouched); saving, advancing 3 frames and loading
    restored canvas/framebuffer (byte-identical) and registers/frames/ticks
    immediately while paused.
  - **NES tilemap**: Nametable tab default hex: 128 rows, first address `2000`,
    bytes match PPU VRAM; meta `2 KB · $2000-$27FF`. Tilemap view shows the
    512×240 canvas; all canvas bytes match an independent render from the live
    graphics snapshot (0 mismatches over 512×240×4 bytes; 61,248 non-black
    pixels). Bank button `$2800-$2FFF` switches meta to
    `2 KB · $2800-$2FFF · four-screen bank` and renders bank 2 (empty/backdrop
    for the vertical-mirroring demo, 0 non-black pixels, 0 render mismatches);
    after writing tile 1 into `ppu.vram[0x800]` via the core, bank 2 renders
    64 pixels (8×8 tile, 0 mismatches, 192 changed pixel bytes); hex view for
    bank 2 starts at `2800` and its first row matches VRAM `0x800`.
  - **NES memory reads**: with PPU `status=0x80`, `w=1`, `v=0x2000`, `t=0x1234`,
    `x=3`, `readBuffer=0x5A`, `openBus=0xA5`, APU `frameIrq=true` and
    controller shift register `0x01`, jumping the debugger memory view to
    `2000` showed `$2002=85`, `$2004=63`, `$2007=5A`, `$200A=85` (mirror), and
    to `4000` showed `$4015=40`, `$4016=41`, `$4017=40`; after five debugger
    refreshes all PPU fields, `frameIrq`, shift registers, strobe and DMA
    cycles were unchanged.
  - **NES save slot size**: compact slot JSON 39,990 chars (framebuffer RLE
    data 3,152 chars in `nes-palette-rle-v1`, thumbnail 3,243 chars) versus
    the legacy raw-base64 slot at 364,479 chars (327,680-char framebuffer;
    round 3 ≈ 364 KB). Both the compact state and a legacy raw-base64 state
    built from slot 1 loaded through the shelf with immediately correct canvas
    and framebuffer bytes, matching registers, frames, ticks and PPU position.
  - **Round 49**: Save-state files download and load through the shelf buttons and `Shift+F5`/`Shift+F8` (44 px buttons, 390 and 1280 widths, no horizontal overflow): an exported NES file (`polycore-state-nes-polycore-demo-2026-12-28.json`) imported back with a success toast; a foreign GB envelope (`… gehoert zum Game Boy-Kern, nicht zum NES-Kern`) and broken JSON were rejected with inline alert and toast; SMS export produced `polycore-state-sms-polycore-sms-demo-2026-12-28.json`. The in-game status line showed live R56 values for NES (`Sprite-Eval 0/8 · Byte 0/4 · Overflow aus · DMC-IRQ aus (0↑/0↓)`, full 370 px with the debugger open), SMS (`Kollision aus · Overflow aus`) and GG (`… · Stereo $21 (CH1 R · CH2 L · CH3 off · CH4 off)`, full 453 px), and the debugger Timing tab showed `R56 IRQ edges` in the live DMC description. The perf overlay showed real core values (`Kern-FPS 60,0`, `Letzter Frame 6,50 ms`, level `ok`) and switched off again. At 390 px the status line keeps 233 px for the live text, the shelf popover fits 8..382 px, and the export/import buttons are 171×44 px. Frontend + debugger tests 494/494, root `npm test` 1733/1733, `npm run typecheck` 0 errors (499 with global `checkJs`, 331 scoped, details in `frontend/TYPECHECK-TODO.md`), build 677 files / 64061.3 KiB.
- Covered by unit tests with fakes, not in a real browser: gamepad polling
  and pad remapping (no physical controller attached) and Web Audio output
  (scheduling is tested against a fake `AudioContext`; no speakers were
  involved). The JAM/KIL halt UI state is covered by adapter/unit tests, not
  by a dedicated browser run.

## Legal

The repository contains no copyrighted ROMs or BIOS files. The demo ROMs are
generated by our own assemblers. Systems without a real core (all except NES,
GB/GBC and SMS/GG) run arbitrary dropped files as raw Mock-8 code purely as a
UI demonstration; GB/GBC ROMs run on the real WASM core, SMS/GG ROMs on the
real JS core, and invalid images are rejected. Use only backups you legally own.
