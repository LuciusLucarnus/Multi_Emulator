// Toggleable debugger panel: CPU registers, disassembly around PC, memory hex
// viewer with jump-to-address, breakpoints, step instruction and counters.
//
// The panel is core-agnostic. It talks to a small "backend" object supplied by
// the frontend:
//   snapshot(): CpuSnapshot
//   readMemory(address, length): Uint8Array
//   disassembleAround(pc, before, after): DisasmLine[]      (optional)
//   disassemble(addr, count): DisasmLine[]                  (fallback)
//   disassembleAt(addr): DisasmLine | null                  (optional, breakpoint list)
//   memorySize(): number                                    (optional)
//   graphics(): GraphicsSnapshot                            (optional, NES or GB/GBC PPU views)
// See frontend/src/core-interface.md for the snapshot / disassembly shapes.

import {
  hex,
  formatBytes,
  parseAddress,
  addressDigits,
  buildHexRows,
  alignDown,
  clampMemoryBase,
  recenterBase,
  formatCount,
} from './format.js';
import {
  decodeOam,
  renderPatternTable,
  renderNesScreen,
  nesTileAt,
  paletteSwatch,
  nesColorControl,
  nesColorBit,
  nesOutputPalette,
  backgroundPaletteColors,
  apuLevelPercent,
  apuMixerSummary,
  apuIrqRows,
  nesCycleCounters,
  mmc5SummaryRows,
  mmc5ExramPage as mmc5ExramPageData,
  nesMapperLookupRows,
  nesSystemRows,
  nesTimingRows,
  nesSprite0Rows,
  PATTERN_SIZE,
  TILEMAP_WIDTH,
  TILEMAP_HEIGHT,
} from './nes-graphics.js';
import {
  renderGbTilemap,
  renderGbPatterns,
  decodeGbOam,
  gbSpriteFlags,
  decodeLcdc,
  decodeStat,
  gbPaletteColors,
  gbSerialRows,
  gbAudioRows,
  gbPpuTimingRows,
  gbSystemRows,
  gbCameraPixels,
  GB_TILEMAP_WIDTH,
  GB_TILEMAP_HEIGHT,
  GB_PATTERN_SIZE,
} from './gb-graphics.js';
import {
  smsColorRGB,
  smsRgbHex,
  decodeSmsSprites,
  smsSpriteFlags,
  smsRegisterRows,
  smsVdpNamedRows,
  smsLineIrqRows,
  smsScrollRows,
  smsPsgRows,
  smsPsgStereoMeters,
  smsZ80Rows,
  smsSystemRows,
  smsPaletteGroups,
  smsPatternInfo,
  renderSmsPatterns,
  SMS_PATTERN_WIDTH,
  SMS_PATTERN_HEIGHT,
  SMS_VRAM_SIZE,
} from './sms-graphics.js';
import {
  loadDebuggerState,
  saveDebuggerState,
  resetDebuggerState,
} from './debugger-state.js';
import {
  PSX_NOT_AVAILABLE,
  psxRegisterCells,
  psxCycleCounters,
  psxStateRows,
  psxCop0Rows,
  psxMemoryRows,
  psxSystemRows,
  psxGpuStatusRows,
  psxGpuCommandRows,
  psx3dRows,
  psx3dFrameTable,
  psx3dPolygonTable,
  psx3dHint,
  psxFrameHashRows,
  psx3dCounterTable,
  psx3dHashHistoryTable,
  psx3dOtRows,
  psxHashCompare,
  psxDmaRows,
  psxCdromRows,
  psxMdecRows,
  psxMdecImage,
  psxMdecHint,
  psxMemCardRows,
  psxMemCardSectorTable,
  psxCdDataPathRows,
  psxCdAudioRows,
  psxGteRows,
  psxGteRegisterTable,
  psxGteHint,
  psxTlbRows,
  psxTlbEntryTable,
  psxTlbRegisterRow,
  psxTlbHint,
  psxCacheRows,
  psxCacheTagTable,
  psxCacheHint,
  psxSpuRows,
  psxSpuVoiceRows,
  psxTimerRows,
  psxInterruptRows,
  psxRewindRows,
  psxRewindSummary,
  psxControllerRows,
  psxControllerPlanRows,
  psxVramReadout,
  isPsxVram,
} from './psx-graphics.js';

const DISASM_BEFORE = 3;
const DISASM_AFTER = 9;
const MEM_ROWS = 8;
const BYTES_PER_ROW = 16;
const MEM_PAGE = MEM_ROWS * BYTES_PER_ROW;
const PSX_VRAM_WIDTH = 1024;
const PSX_VRAM_HEIGHT = 512;

const REG_ORDER = ['A', 'B', 'C', 'D', 'E', 'H', 'L', 'F'];

function esc(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function mirroringLabel(mirroring) {
  switch (mirroring) {
    case 'vertical':
      return 'vertical';
    case 'horizontal':
      return 'horizontal';
    case 'four':
      return 'four-screen';
    case 'single-high':
      return 'single-screen high';
    case 'single':
    case 'single-low':
      return 'single-screen';
    default:
      return mirroring || 'single-screen';
  }
}

const ICON = {
  bug: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4.5" y="5.5" width="7" height="8" rx="3.2"/><path d="M5.5 5.5V4.3a2.5 2.5 0 0 1 5 0v1.2M1.8 8h2.7M11.5 8h2.7M2 12l2.6-1M14 12l-2.6-1M2.4 4.6l2.3 1.3M13.6 4.6l-2.3 1.3"/></svg>',
  close: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
  step: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3.5l6.5 4.5L3 12.5z" fill="currentColor" stroke="none"/><path d="M12.5 3.5v9"/></svg>',
  play: '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M4.5 3.2l8 4.8-8 4.8z"/></svg>',
  pause: '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><rect x="3.5" y="3" width="3.2" height="10" rx="0.8"/><rect x="9.3" y="3" width="3.2" height="10" rx="0.8"/></svg>',
  reset: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 8a4.8 4.8 0 1 0 1.5-3.5"/><path d="M3 2.8v2.7h2.7"/></svg>',
  prev: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5L5.5 8 10 12.5"/></svg>',
  next: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5L10.5 8 6 12.5"/></svg>',
  remove: '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>',
};

const TEMPLATE = `
<div class="dbg" data-state="paused">
  <header class="dbg-head">
    <div class="dbg-title">
      <span class="dbg-title-icon">${ICON.bug}</span>
      <span class="dbg-title-text">Debugger</span>
      <span class="dbg-core" data-dbg-core>Mock-8</span>
    </div>
    <span class="dbg-status" data-dbg-status role="status" aria-live="polite"><span class="dbg-status-dot"></span><span data-dbg-status-text>PAUSED</span></span>
    <button type="button" class="dbg-iconbtn" data-dbg-reset-settings aria-label="Reset debugger settings" title="Reset debugger settings">${ICON.reset}</button>
    <button type="button" class="dbg-iconbtn" data-dbg-close aria-label="Close debugger" title="Close debugger (\`)">${ICON.close}</button>
  </header>
  <div class="dbg-unsupported" data-dbg-unsupported hidden>This core does not provide debugger data yet.</div>
  <div class="dbg-body">
    <section class="dbg-section" aria-labelledby="dbg-cpu-title">
      <div class="dbg-sec-head"><h3 id="dbg-cpu-title">CPU</h3><span class="dbg-meta" data-dbg-core-meta>Mock-8</span></div>
      <div class="dbg-regs" data-dbg-regs></div>
      <div class="dbg-subrow">
        <div class="dbg-flags" data-dbg-flags aria-label="CPU flags"></div>
        <div class="dbg-pairs" data-dbg-pairs></div>
      </div>
      <div class="dbg-counters" data-dbg-counters></div>
      <div class="dbg-actions">
        <button type="button" class="dbg-btn dbg-btn-primary" data-dbg-step title="Step one instruction (F10)">${ICON.step}<span>Step instr</span></button>
        <button type="button" class="dbg-btn" data-dbg-run title="Run or pause (P)"><span data-dbg-run-icon>${ICON.play}</span><span data-dbg-run-label>Run</span></button>
        <button type="button" class="dbg-btn" data-dbg-reset title="Reset console (F2)">${ICON.reset}<span>Reset</span></button>
      </div>
    </section>

    <section class="dbg-section dbg-graphics" data-dbg-graphics aria-labelledby="dbg-gfx-title" hidden>
      <div class="dbg-sec-head"><h3 id="dbg-gfx-title" data-dbg-gfx-title>PPU Graphics</h3><span class="dbg-meta" data-dbg-gfx-meta></span></div>

      <div class="dbg-tabs" data-dbg-nes-tabs role="tablist" aria-label="NES graphics views">
        <button type="button" class="dbg-tab is-active" role="tab" data-dbg-gfx-tab="nametable" aria-selected="true">Nametable</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-gfx-tab="patterns" aria-selected="false">Patterns</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-gfx-tab="oam" aria-selected="false">OAM</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-gfx-tab="palette" aria-selected="false">Palette</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-gfx-tab="mmc5" aria-selected="false">MMC5</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-gfx-tab="timing" aria-selected="false">Timing</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-gfx-tab="system" aria-selected="false">System</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-gfx-tab="apumixer" aria-selected="false">APU Mixer</button>
      </div>
      <div class="dbg-gfx-pane" data-dbg-gfx-pane="nametable" role="tabpanel">
        <div class="dbg-gfx-nt-bar">
          <span data-dbg-gfx-nt-meta>2 KB &#183; $2000-$27FF</span>
          <div class="dbg-gfx-nt-controls">
            <div class="dbg-seg" role="group" aria-label="Nametable view">
              <button type="button" class="dbg-seg-btn is-active" data-dbg-nt-view="hex" aria-pressed="true">Hex</button>
              <button type="button" class="dbg-seg-btn" data-dbg-nt-view="tilemap" aria-pressed="false">Tilemap</button>
            </div>
            <div class="dbg-seg" data-dbg-nt-bank-group role="group" aria-label="Nametable bank">
              <button type="button" class="dbg-seg-btn is-active" data-dbg-nt-bank="0" aria-pressed="true" title="First nametable pair ($2000-$27FF)">$2000-$27FF</button>
              <button type="button" class="dbg-seg-btn" data-dbg-nt-bank="1" aria-pressed="false" title="Four-screen bank ($2800-$2FFF)">$2800-$2FFF</button>
            </div>
            <div class="dbg-seg" data-dbg-nt-sprites-group role="group" aria-label="Sprite overlay" hidden>
              <button type="button" class="dbg-seg-btn is-active" data-dbg-nt-sprites aria-pressed="true" title="Show OAM sprites on top of the background">Sprites</button>
            </div>
          </div>
        </div>
        <div class="dbg-tilemap" data-dbg-nt-tilemap hidden>
          <canvas class="dbg-tilemap-canvas" data-dbg-nt-canvas width="256" height="240" aria-label="Rendered NES screen with scroll, mirroring and sprite overlay"></canvas>
        </div>
        <div class="dbg-gfx-nt-info" data-dbg-nt-info hidden></div>
        <div class="dbg-gfx-tile" data-dbg-nt-tile-info hidden></div>
        <div class="dbg-hex dbg-gfx-scroll" data-dbg-nt role="grid" aria-label="Nametable VRAM hex viewer"></div>
        <p class="dbg-hint">Tilemap: 256&#215;240 PPU output with live scroll and mirroring; click a tile to inspect index, palette and attribute. Hex: 2 KB nametable bank ($2000-$27FF or four-screen $2800-$2FFF).</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-gfx-pane="patterns" role="tabpanel" hidden>
        <div class="dbg-patterns">
          <figure class="dbg-pattern">
            <canvas class="dbg-pattern-canvas" data-dbg-pattern="0" width="128" height="128" aria-label="Pattern table $0000-$0FFF"></canvas>
            <figcaption><span>$0000-$0FFF</span><span class="dbg-pattern-tag" data-dbg-pattern-tag="0"></span></figcaption>
          </figure>
          <figure class="dbg-pattern">
            <canvas class="dbg-pattern-canvas" data-dbg-pattern="1" width="128" height="128" aria-label="Pattern table $1000-$1FFF"></canvas>
            <figcaption><span>$1000-$1FFF</span><span class="dbg-pattern-tag" data-dbg-pattern-tag="1"></span></figcaption>
          </figure>
        </div>
        <p class="dbg-hint">256 tiles per bank, drawn with background palette 0.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-gfx-pane="oam" role="tabpanel" hidden>
        <div class="dbg-gfx-sub"><span data-dbg-gfx-oam-meta>64 entries</span><span class="dbg-meta">Y = top - 1; $EF-$FF off-screen</span></div>
        <div class="dbg-oam dbg-gfx-scroll" data-dbg-oam role="table" aria-label="OAM sprite table"></div>
      </div>
      <div class="dbg-gfx-pane" data-dbg-gfx-pane="palette" role="tabpanel" hidden>
        <div class="dbg-color-bar">
          <span class="dbg-color-meta" data-dbg-color-meta>PPUMASK $00 · no colour control</span>
          <div class="dbg-seg dbg-color-switches" role="group" aria-label="NES PPUMASK colour control">
            <button type="button" class="dbg-seg-btn" data-dbg-color="gray" aria-pressed="false" title="Greyscale (PPUMASK bit 0): masks colours to $x0">Grayscale</button>
            <button type="button" class="dbg-seg-btn" data-dbg-color="red" aria-pressed="false" title="Red emphasis (PPUMASK bit 5; bit 6 on PAL/Dendy)">Red</button>
            <button type="button" class="dbg-seg-btn" data-dbg-color="green" aria-pressed="false" title="Green emphasis (PPUMASK bit 6; bit 5 on PAL/Dendy)">Green</button>
            <button type="button" class="dbg-seg-btn" data-dbg-color="blue" aria-pressed="false" title="Blue emphasis (PPUMASK bit 7)">Blue</button>
          </div>
        </div>
        <div class="dbg-palettes">
          <div class="dbg-palette-col"><h4>Background</h4><div data-dbg-pal-bg></div></div>
          <div class="dbg-palette-col"><h4>Sprites</h4><div data-dbg-pal-sp></div></div>
        </div>
        <p class="dbg-hint">Switches write PPUMASK ($2001) bits 0 and 5-7 into the live core; the next frame renders with them. Swatches, patterns and tilemap show the core's output: grayscale masks to $30 first, each emphasis bit darkens the other two channels to 84 % ($xE/$xF stay unchanged), PAL/Dendy swaps red and green.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-gfx-pane="mmc5" role="tabpanel" hidden>
        <div class="dbg-gfx-nt-bar">
          <span data-dbg-mmc5-exram-meta>1 KiB ExRAM &#183; $5C00-$5FFF</span>
          <div class="dbg-gfx-nt-controls">
            <div class="dbg-seg" role="group" aria-label="ExRAM page">
              <button type="button" class="dbg-seg-btn" data-dbg-mmc5-exram-prev aria-label="Previous 256 ExRAM bytes">Prev</button>
              <button type="button" class="dbg-seg-btn" data-dbg-mmc5-exram-next aria-label="Next 256 ExRAM bytes">Next</button>
            </div>
          </div>
        </div>
        <div class="dbg-lcd dbg-mmc5-rows" data-dbg-mmc5-rows role="table" aria-label="MMC5 ExRAM, PRG/CHR bank registers, split and IRQ status"></div>
        <div class="dbg-hex dbg-gfx-scroll" data-dbg-mmc5-exram role="grid" aria-label="MMC5 ExRAM hex viewer"></div>
        <p class="dbg-hint">MMC5: ExRAM ($5C00-$5FFF, 1 KiB), PRG/CHR/ExRAM modes ($5100/$5101/$5104), PRG bank registers $5114-$5117 and mapped $8000-$FFFF slots, CHR bank registers $5120-$512B/$5130, nametable mapping $5105 with fill tile/palette ($5106/$5107), vertical split (boundary x = 8*T - (SCX & 7)), scanline IRQ ($5203 target, $5204 pending/in-frame), 8×8 multiplier ($5205/$5206), PCM and the ExRAM same-dot arbitration (CPU/PPU wins, pending writes, last conflict). MMC5A shows live pins ($5207/$5208), CL3/SL3 strobe counters with the last strobe, the 16-bit timer ($5209/$520A), the last reset detection and the live timer state after reset. Audio is digital (both pulses inverted on the shared APU pulse LUT, PCM negative linear with 255 = -2× DMC full scale). The model limits are notes, not errors: analog audio network, ExRAM sub-dot/same-dot model, external MMC5A board wiring and !(M2) as a strobe event (not a waveform), MMC5A reset detection only via detectReset()/reset, and PRG RAM as a 64 KiB superset. Rows say "not available" when the core does not provide a value. ExRAM is shown in 256-byte pages; Prev/Next step one page.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-gfx-pane="system" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-nes-system role="table" aria-label="NES system: mapper, mapper support, cartridge, PRG/CHR memory, mirroring and scroll"></div>
        <div class="dbg-gfx-sub"><span>Mapper lookup (ID 0–4095)</span><span class="dbg-meta">implemented · documented fallback · not supported</span></div>
        <form class="dbg-jump" data-dbg-nes-mapper-form novalidate>
          <label class="dbg-input-wrap">
            <span class="dbg-prefix">#</span>
            <input class="dbg-input" data-dbg-nes-mapper-input type="text" inputmode="numeric" autocomplete="off" spellcheck="false" maxlength="5" placeholder="247" aria-label="NES mapper ID (0-4095)">
          </label>
          <button type="submit" class="dbg-btn dbg-btn-small">Check</button>
        </form>
        <div class="dbg-lcd" data-dbg-nes-mapper-lookup role="table" aria-label="NES mapper support lookup for the chosen mapper ID"></div>
        <p class="dbg-hint">Mapper name and number, cartridge format, PRG/CHR memory sizes, mirroring, PPU scroll, sprite-0 hit ($2002 bit 6, with hit line/dot when the core provides them) and the left-8-pixel PPUMASK mask from the live core, read without side effects. ℹ Mapper support comes from the core's mapperSupportInfo / mapperSupportTable: implemented = exact registered mapper, documented fallback = accepted but not exact (mapper 247), not supported = createMapper rejects the ID with the stated reason. The lookup defaults to the loaded ROM's mapper ID and accepts 0–4095 (iNES 0–255, NES 2.0 up to 4095). Missing fields read "not available".</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-gfx-pane="timing" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-nes-timing role="table" aria-label="NES timing: PPU position, VBlank start, sprite overflow, sprite-0 timing, DMC loops and MMC3 IRQ/A12"></div>
        <div class="dbg-gfx-sub"><span>Sprite-0 hits (last 8)</span><span class="dbg-meta">newest first</span></div>
        <div class="dbg-lcd" data-dbg-nes-sprite0 role="table" aria-label="Last NES sprite-0 hits with frame, scanline and dot"></div>
        <p class="dbg-hint">Timing from the live NES core, sampled by the adapter: PPU frame/scanline/dot, VBlank start, R56 sprite evaluation (dot-exact secondary OAM fill, overflow at the 9th in-range Y on dot 129 of the previous line), sprite-0 timing with the last hits, DMC loop/IRQ edge state and MMC3 IRQ/A12 filter fields. ℹ The NES VBlank flag sets at scanline 241 dot 1 (Dendy: 291 dot 1), not at dot 316; 316 dots is the exact SMS/GG line-IRQ delay, shown in the SMS VDP and Line IRQ views. Values the core does not provide read "not available".</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-gfx-pane="apumixer" role="tabpanel" hidden>
        <div class="dbg-gfx-sub"><span data-dbg-apu-mixer-meta>No frame history yet</span><span class="dbg-meta">last frames &#183; oldest &#8594; newest</span></div>
        <div class="dbg-apu-mixer" data-dbg-apu-mixer role="table" aria-label="APU channel levels of the last frames"></div>
        <div class="dbg-lcd dbg-apu-irq" data-dbg-apu-irq role="table" aria-label="APU frame counter, sweep, DMC, frame IRQ reads and CPU IRQ poll delay status"></div>
        <p class="dbg-hint">Channel peaks per frame (Pulse 1/2, Triangle, Noise, DMC, MMC5 PCM and the mixed output, 0-100 %) of the last 60 frames, sampled from the live APU without side effects. The rightmost bar is the newest frame. Below: $4017 frame-counter mode (4-step/5-step), frame-IRQ state, pulse sweep target and mute flag per pulse, DMC remaining length/address and whether DMA halt cycles run, then pending $4015 frame-IRQ reads (frameStatusReads), the CPU IRQ-poll delay (irqPollDelayed); the $4015 projection resolves status bits at the read cycle with a read-only DMC shadow (max 64 events, a model note, not an error). Values show "not available" when the core does not provide them.</p>
      </div>

      <div class="dbg-tabs dbg-gb-tabs" data-dbg-gb-tabs role="tablist" aria-label="Game Boy graphics views" hidden>
        <button type="button" class="dbg-tab is-active" role="tab" data-dbg-gb-tab="tilemap" aria-selected="true">Tilemap</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-gb-tab="patterns" aria-selected="false">Patterns</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-gb-tab="oam" aria-selected="false">OAM</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-gb-tab="palettes" aria-selected="false">Palettes</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-gb-tab="lcd" aria-selected="false">LCD</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-gb-tab="serial" aria-selected="false">Serial</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-gb-tab="audio" aria-selected="false">Audio</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-gb-tab="system" aria-selected="false">System</button>
      </div>
      <div class="dbg-gfx-pane" data-dbg-gb-pane="tilemap" role="tabpanel">
        <div class="dbg-gfx-nt-bar">
          <span data-dbg-gb-tilemap-meta>32&#215;32 &#183; BG $9800</span>
          <div class="dbg-gfx-nt-controls">
            <div class="dbg-seg" role="group" aria-label="Game Boy map">
              <button type="button" class="dbg-seg-btn is-active" data-dbg-gb-map="bg" aria-pressed="true" title="Background map (LCDC.3)">BG</button>
              <button type="button" class="dbg-seg-btn" data-dbg-gb-map="win" aria-pressed="false" title="Window map (LCDC.6)">WIN</button>
            </div>
          </div>
        </div>
        <div class="dbg-tilemap dbg-tilemap-gb">
          <canvas class="dbg-tilemap-canvas dbg-gb-tilemap-canvas" data-dbg-gb-tilemap-canvas width="256" height="256" aria-label="Game Boy 32x32 tilemap with scroll or window viewport outline"></canvas>
        </div>
        <div class="dbg-gfx-tile" data-dbg-gb-tilemap-info></div>
        <p class="dbg-hint">32&#215;32 tiles (256&#215;256 px). Outline: BG scroll viewport (SCX/SCY, 160&#215;144, wraps) or window area (WX/WY) on the window map.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-gb-pane="patterns" role="tabpanel" hidden>
        <div class="dbg-patterns">
          <figure class="dbg-pattern">
            <canvas class="dbg-pattern-canvas" data-dbg-gb-pattern="8000" width="128" height="128" aria-label="Game Boy pattern table $8000 (unsigned tiles)"></canvas>
            <figcaption><span>$8000-$8FFF</span><span class="dbg-pattern-tag">unsigned</span></figcaption>
          </figure>
          <figure class="dbg-pattern">
            <canvas class="dbg-pattern-canvas" data-dbg-gb-pattern="8800" width="128" height="128" aria-label="Game Boy pattern table $8800 (signed tiles)"></canvas>
            <figcaption><span>$8800-$97FF</span><span class="dbg-pattern-tag">signed</span></figcaption>
          </figure>
        </div>
        <p class="dbg-hint" data-dbg-gb-pattern-hint>256 tiles per table, drawn with BG palette 0.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-gb-pane="oam" role="tabpanel" hidden>
        <div class="dbg-gfx-sub"><span data-dbg-gb-oam-meta>40 sprites</span><span class="dbg-meta">Y/X raw OAM (screen = Y&minus;16, X&minus;8)</span></div>
        <div class="dbg-oam dbg-gfx-scroll dbg-oam-gb" data-dbg-gb-oam role="table" aria-label="Game Boy OAM sprite table"></div>
      </div>
      <div class="dbg-gfx-pane" data-dbg-gb-pane="palettes" role="tabpanel" hidden>
        <div data-dbg-gb-palettes></div>
        <p class="dbg-hint" data-dbg-gb-palette-hint></p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-gb-pane="lcd" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-gb-lcd role="table" aria-label="Game Boy LCD registers"></div>
      </div>
      <div class="dbg-gfx-pane" data-dbg-gb-pane="serial" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-gb-serial role="table" aria-label="Game Boy serial registers"></div>
        <p class="dbg-hint">SB/SC, running transfer and link state from the live core, read without a bus access or side effects.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-gb-pane="audio" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-gb-audio role="table" aria-label="Game Boy audio status"></div>
        <p class="dbg-hint">NR52, active channels, NR50 master volume and NR51 panning, read from the APU state without side effects.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-gb-pane="system" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-gb-system role="table" aria-label="Game Boy system status: mapper, rumble, SGB, IR, MBC7, Camera, KEY1, DMA and boot ROM"></div>
        <div class="dbg-camera-preview" data-dbg-gb-camera-wrap hidden>
          <canvas class="dbg-camera-canvas" data-dbg-gb-camera width="128" height="112" aria-label="Game Boy Camera mock image (128x112, 4 levels)"></canvas>
          <span class="dbg-meta">Game Boy Camera mock image · 128&#215;112 · 4 levels</span>
        </div>
        <p class="dbg-hint">ROM info (mapper, rumble), KEY1 double speed, boot ROM (FF50), OAM/HDMA/GDMA registers, plus SGB status (PAL set, attributes, MASK_EN), the GBC IR port (FF56), MBC7 sensor/EEPROM and the Camera capture/registers/mock image, read from the debug words and core getters.</p>
      </div>

      <div class="dbg-tabs dbg-sms-tabs" data-dbg-sms-tabs role="tablist" aria-label="Master System / Game Gear views" hidden>
        <button type="button" class="dbg-tab is-active" role="tab" data-dbg-sms-tab="vram" aria-selected="true">VRAM</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-sms-tab="patterns" aria-selected="false">Patterns</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-sms-tab="cram" aria-selected="false">Palettes</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-sms-tab="sprites" aria-selected="false">Sprites</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-sms-tab="registers" aria-selected="false">VDP</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-sms-tab="lineirq" aria-selected="false">Line IRQ</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-sms-tab="scroll" aria-selected="false">Scroll</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-sms-tab="psg" aria-selected="false">PSG</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-sms-tab="z80" aria-selected="false">Z80</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-sms-tab="system" aria-selected="false">System</button>
      </div>
      <div class="dbg-gfx-pane" data-dbg-sms-pane="vram" role="tabpanel" hidden>
        <div class="dbg-gfx-nt-bar">
          <span data-dbg-sms-vram-meta>16 KiB · $0000-$00FF</span>
          <div class="dbg-gfx-nt-controls">
            <div class="dbg-seg" role="group" aria-label="VRAM page">
              <button type="button" class="dbg-seg-btn" data-dbg-sms-vram-prev aria-label="Previous 256 VRAM bytes">Prev</button>
              <button type="button" class="dbg-seg-btn" data-dbg-sms-vram-next aria-label="Next 256 VRAM bytes">Next</button>
            </div>
          </div>
        </div>
        <div class="dbg-hex dbg-gfx-scroll" data-dbg-sms-vram role="grid" aria-label="VDP VRAM hex viewer"></div>
        <p class="dbg-hint">16 KiB VRAM in 256-byte pages, 16 bytes per row; Prev/Next step one page.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-sms-pane="patterns" role="tabpanel" hidden>
        <div class="dbg-gfx-sub">
          <span data-dbg-sms-patterns-meta>512 tiles · 32×16</span>
          <div class="dbg-seg" role="group" aria-label="Pattern palette">
            <button type="button" class="dbg-seg-btn is-active" data-dbg-sms-pattern-palette="bg" aria-pressed="true">BG palette 0</button>
            <button type="button" class="dbg-seg-btn" data-dbg-sms-pattern-palette="sprite" aria-pressed="false">Sprite palette 16</button>
          </div>
        </div>
        <figure class="dbg-pattern">
          <canvas class="dbg-pattern-canvas dbg-sms-pattern-canvas" data-dbg-sms-patterns width="256" height="128" aria-label="SMS Mode 4 pattern tiles (512 tiles, 32 by 16)"></canvas>
        </figure>
        <p class="dbg-hint" data-dbg-sms-patterns-hint>Mode 4 pattern tiles: 512 tiles (8×8, 4 bpp) in a 32×16 grid, decoded from live VRAM with the selected 16-colour CRAM palette. Bit 7 is the leftmost pixel. TMS modes 0–3 use 1 bpp patterns and are not drawn here.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-sms-pane="cram" role="tabpanel" hidden>
        <div class="dbg-sms-palettes" data-dbg-sms-palettes></div>
        <div class="dbg-hex" data-dbg-sms-cram role="grid" aria-label="VDP CRAM hex viewer"></div>
        <p class="dbg-hint" data-dbg-sms-cram-hint></p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-sms-pane="sprites" role="tabpanel" hidden>
        <div class="dbg-gfx-sub"><span data-dbg-sms-sprites-meta>sprites</span><span class="dbg-meta">Y = top − 1; $D0 terminator</span></div>
        <div class="dbg-oam dbg-gfx-scroll dbg-oam-sms" data-dbg-sms-sprites role="table" aria-label="VDP sprite list"></div>
      </div>
      <div class="dbg-gfx-pane" data-dbg-sms-pane="registers" role="tabpanel" hidden>
        <div class="dbg-gfx-sub"><span>TMS9918 / SMS VDP registers (live)</span><span class="dbg-meta">names · values · unused bits</span></div>
        <div class="dbg-lcd" data-dbg-sms-vdp-named role="table" aria-label="Named VDP registers: mode, table bases, backdrop colour, sprite size/zoom, display and interrupts"></div>
        <div class="dbg-gfx-sub"><span>Raw registers R0–R10 &amp; latches</span><span class="dbg-meta">live from the core</span></div>
        <div class="dbg-lcd" data-dbg-sms-registers role="table" aria-label="VDP registers"></div>
        <p class="dbg-hint">SMS/GG VDP (TMS9918-compatible): video mode (Graphics I/II, Multicolor, Text, Mode 4), display on/off, name-table, colour-table, pattern-generator, sprite-attribute and sprite-pattern bases, backdrop colour index with live CRAM RGB, sprite size and zoom, VBlank and line interrupt enable with live pending flags, and the bits set in unused register positions. Raw R0–R10, the VRAM read latch (buffer, address, code, toggle) and the Game Gear CRAM latch follow below. Values the core does not provide read "not available". ℹ PSG analog values are model values, not hardware measurements.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-sms-pane="lineirq" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-sms-lineirq role="table" aria-label="VDP line interrupt status"></div>
        <p class="dbg-hint">Line IRQ (R0.4, reload R10), IRQ delay countdown, VBlank IRQ (R1.5), pending flags, the Z80 INT line and the sprite overflow/collision flags. ℹ The 316-dot line IRQ delay is pinned exact, and the collision row names the first colliding SAT pair with line and dot.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-sms-pane="scroll" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-sms-scroll role="table" aria-label="VDP scroll state"></div>
        <p class="dbg-hint">R8/R9 scroll values, the R9 frame latch and the R0 scroll locks: R0 bit 6 locks horizontal scroll in the top 16 lines, R0 bit 7 locks vertical scroll in the right 64 columns.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-sms-pane="psg" role="tabpanel" hidden>
        <div class="dbg-sms-stereo" data-dbg-sms-stereo role="group" aria-label="PSG channel stereo pairs"></div>
        <p class="dbg-sms-stereo-note" data-dbg-sms-stereo-note></p>
        <div class="dbg-lcd" data-dbg-sms-psg role="table" aria-label="SN76489 PSG channels"></div>
        <p class="dbg-hint">SN76489: three square channels plus noise with 10-bit tone divider, 16-step volume/attenuation, noise phase and Game Gear stereo routing (port $06) with extra GG volume. ℹ Round 51 analog model values (info, not errors): mixing = sum of four channels / 4, nonlinear DAC curve v*(1.5-0.5*v^3) for |v| ≤ 1, one-pole low-pass (default 8000 Hz) and GG extra volume 0–15; missing fields read "not available".</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-sms-pane="z80" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-sms-z80 role="table" aria-label="Z80 registers, flags and interrupt status"></div>
        <p class="dbg-hint">Z80 main/alternate registers, flags, interrupt mode (IM), IFF1/IFF2, HALT and IRQ/NMI lines.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-sms-pane="system" role="tabpanel" hidden>
        <div class="dbg-sms-fm">
          <label class="dbg-sms-fm-toggle"><input type="checkbox" data-dbg-sms-fm-toggle> <span>FM (YM2413) add-on</span></label>
          <span class="dbg-sms-fm-state" data-dbg-sms-fm-state></span>
          <p class="dbg-sms-fm-hint" data-dbg-sms-fm-hint></p>
        </div>
        <div class="dbg-lcd" data-dbg-sms-system role="table" aria-label="SMS/GG system: VDP mode, PAL/NTSC, region and BIOS, SMS1 quirks, GG ghosting, link cable, lightgun, 3D glasses, FM add-on and model limits"></div>
        <p class="dbg-hint">VDP output mode (192/224/240 lines), PAL/NTSC timing, controller region and BIOS state, SMS1 quirks, Game Gear LCD ghosting, Gear-to-Gear link cable, Lightgun and SegaScope 3-D glasses. ℹ Model limits: 316-dot line IRQ delay is pinned exact (R56), post-BIOS/GG power-on registers are modelled, PSG DAC and low-pass remain open (hints, not errors).</p>
      </div>

      <div class="dbg-tabs dbg-psx-tabs" data-dbg-psx-tabs role="tablist" aria-label="PlayStation views" hidden>
        <button type="button" class="dbg-tab is-active" role="tab" data-dbg-psx-tab="state" aria-selected="true">State</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-psx-tab="cop0" aria-selected="false">COP0</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-psx-tab="gpu" aria-selected="false">GPU</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-psx-tab="vram" aria-selected="false">VRAM</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-psx-tab="mdec" aria-selected="false">MDEC</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-psx-tab="dma" aria-selected="false">DMA</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-psx-tab="timer" aria-selected="false">Timer</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-psx-tab="interrupts" aria-selected="false">Interrupts</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-psx-tab="controller" aria-selected="false">Controller</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-psx-tab="memcard" aria-selected="false">Memory Card</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-psx-tab="cdrom" aria-selected="false">CD-ROM</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-psx-tab="spu" aria-selected="false">SPU</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-psx-tab="voices" aria-selected="false">Stimmen</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-psx-tab="memory" aria-selected="false">Memory</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-psx-tab="system" aria-selected="false">System</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-psx-tab="gte" aria-selected="false">GTE</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-psx-tab="tlb" aria-selected="false">TLB</button>
        <button type="button" class="dbg-tab" role="tab" data-dbg-psx-tab="cache" aria-selected="false">Cache</button>
      </div>
      <div class="dbg-gfx-pane" data-dbg-psx-pane="state" role="tabpanel">
        <div class="dbg-lcd" data-dbg-psx-state role="table" aria-label="R3000A execution state: halt, delay slot, pending branch, load delay and last exception"></div>
        <p class="dbg-hint">Live R3000A execution state: halt/end-loop detection, branch delay slot, pending branch, load delay slot and the last exception. Fields the PSX core does not provide read "not available".</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-psx-pane="cop0" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-psx-cop0 role="table" aria-label="R3000A COP0 registers SR, Cause, EPC and BadVAddr"></div>
        <p class="dbg-hint">COP0 registers from the live R3000A core: SR (Status), Cause, EPC and BadVAddr with decoded mode, interrupt and exception bits.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-psx-pane="gpu" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-psx-gpu role="table" aria-label="PSX GPU status: GPUSTAT ready bits, DMA request/direction, field, interlace and display area"></div>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>3D chain · per frame</span><span class="dbg-meta">GP0 polygons · NCLIP · SZ3 → OT slot</span></div>
        <div class="dbg-lcd" data-dbg-psx-3d role="table" aria-label="PSX 3D chain: per-frame GP0 polygons and triangles, NCLIP kept and discarded, GPU clip counter, live SZ3 to ordering-table slot, OT tracker and live frame hash"></div>
        <div class="dbg-psx-3d-wrap">
          <table class="dbg-psx-3d-table" data-dbg-psx-3d-frames aria-label="3D chain per frame: frame, polygons, triangles, textured, NCLIP kept, NCLIP discarded and GPU clip discarded"></table>
        </div>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>Last GP0 polygon commands (10)</span><span class="dbg-meta">vertices · texture flag · semi flag</span></div>
        <div class="dbg-psx-3d-wrap">
          <table class="dbg-psx-3d-table" data-dbg-psx-3d-polys aria-label="Last GP0 polygon commands: frame, GP0 word, command name, vertex count, texture flag and semi-transparency flag"></table>
        </div>
        <p class="dbg-hint dbg-psx-3d-hint" data-dbg-psx-3d-hint role="status" aria-live="off">Load and run a 3D or debug test program (3d-*.hex, dbg-*.hex) to see the GP0 polygon and NCLIP counters, SZ3 → OT slot, core counters, frame hash and OT tracker live.</p>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>GPU counters · per frame</span><span class="dbg-meta">current frame · last completed · total</span></div>
        <div class="dbg-psx-3d-wrap">
          <table class="dbg-psx-3d-table" data-dbg-psx-counters aria-label="PSX GPU counters per frame: polygons, triangles, backfaces rejected, clipped primitives, pixels, DMA blocks"></table>
        </div>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>Frame hash · live</span><span class="dbg-meta">SHA-256 · 320×240 RGB888 · 230400 B</span></div>
        <code class="dbg-psx-frame-hash" data-dbg-psx-frame-hash>not available</code>
        <div class="dbg-lcd" data-dbg-psx-frame-hash-info role="table" aria-label="PSX frame hash info: frame, algorithm, last completed frame and history"></div>
        <div class="dbg-psx-hash-compare">
          <div class="dbg-psx-hash-inputs">
            <input type="text" class="dbg-psx-hash-input" data-dbg-psx-hash-a maxlength="64" spellcheck="false" autocomplete="off" autocapitalize="off" aria-label="SHA-256 frame hash A" placeholder="Hash A (SHA-256)">
            <input type="text" class="dbg-psx-hash-input" data-dbg-psx-hash-b maxlength="64" spellcheck="false" autocomplete="off" autocapitalize="off" aria-label="SHA-256 frame hash B" placeholder="Hash B (SHA-256)">
          </div>
          <span class="dbg-psx-hash-result" data-dbg-psx-hash-result role="status" aria-live="polite"></span>
        </div>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>Frame history · last 8 completed</span><span class="dbg-meta">frame · hash · counters</span></div>
        <div class="dbg-psx-3d-wrap">
          <table class="dbg-psx-3d-table" data-dbg-psx-hash-history aria-label="PSX frame history: frame, hash, polygons, triangles, backfaces rejected, clipped primitives, pixels, DMA blocks"></table>
        </div>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>Ordering table tracker</span><span class="dbg-meta">base · slots · source</span></div>
        <div class="dbg-lcd" data-dbg-psx-ot role="table" aria-label="PSX ordering table tracker: base, slot count, used slots, source"></div>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>Last GP0 commands</span><span class="dbg-meta">0x1F801810 · newest last</span></div>
        <div class="dbg-lcd" data-dbg-psx-gp0-cmds role="table" aria-label="Last GP0 commands with address and name"></div>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>Last GP1 commands</span><span class="dbg-meta">0x1F801814 · newest last</span></div>
        <div class="dbg-lcd" data-dbg-psx-gp1-cmds role="table" aria-label="Last GP1 commands with address and name"></div>
        <p class="dbg-hint">GPUSTAT and display registers straight from the PSX GPU core (1 MiB VRAM, hardware-style rasteriser, 320×240 RGB888 output). The command lists show the last GP0/GP1 writes with port address, decoded name and raw word; only command starts are logged, not parameter words or upload data. The 3D chain block shows what actually went to the GPU: GP0 polygons and triangles per emulator frame, NCLIP results observed from the GTE, live SZ3 → model OT slot (15 - min(15, SZ3>>5), Round 45 convention) and the last 10 GP0 polygon commands with vertex and texture flag. Since Round 46 the core supplies the real values: SHA-256 frame hash live and in a history of the last 8 completed frames, GPU/GTE/DMA counters per frame (polygons, triangles, backfaces rejected, clipped primitives, pixels, DMA blocks), cumulative totals and the OT tracker (base, slot count, used slots, source). Round 47 adds CPU-written OT entries shown as source cpu (visibly distinguished from dma6/dma2). Missing values still read “not available” / “nicht verfügbar”; the core does not track VBlank/GPU-IRQ timing. ℹ Model limits: ready bits are parser state, there is no FIFO backlog or timed GPU busy period.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-psx-pane="vram" role="tabpanel" hidden>
        <div class="dbg-psx-vram-bar">
          <div class="dbg-seg" role="group" aria-label="VRAM colour mode">
            <button type="button" class="dbg-seg-btn is-active" data-dbg-psx-vram-mode="color" aria-pressed="true">Colour</button>
            <button type="button" class="dbg-seg-btn" data-dbg-psx-vram-mode="mask" aria-pressed="false">Mask bit</button>
          </div>
          <div class="dbg-seg" role="group" aria-label="VRAM zoom">
            <button type="button" class="dbg-seg-btn is-active" data-dbg-psx-vram-zoom="1" aria-pressed="true">1×</button>
            <button type="button" class="dbg-seg-btn" data-dbg-psx-vram-zoom="2" aria-pressed="false">2×</button>
          </div>
          <span class="dbg-meta" data-dbg-psx-vram-meta>VRAM not available</span>
        </div>
        <div class="dbg-psx-vram-readout" data-dbg-psx-vram-readout role="status" aria-live="off">VRAM not available</div>
        <div class="dbg-psx-vram-wrap">
          <canvas class="dbg-psx-vram-canvas" data-dbg-psx-vram-canvas width="1024" height="512" aria-label="PSX VRAM 1024 by 512 halfwords"></canvas>
        </div>
        <p class="dbg-hint">Live 1024×512 halfword VRAM (1 MiB) from the GPU core. Colour mode decodes RGB555 like the GPU output (bit 15 ignored); mask mode shows bit 15 (STP/mask bit) bright on dark. Hover the picture to read the halfword address, raw value and RGB555 value; 2× zoom scrolls inside the box without widening the panel.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-psx-pane="mdec" role="tabpanel" hidden>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>Decoded MDEC picture (VRAM excerpt)</span><span class="dbg-meta" data-dbg-psx-mdec-image-meta>VRAM excerpt not available</span></div>
        <div class="dbg-psx-mdec-layout">
          <div class="dbg-psx-mdec-wrap">
            <canvas class="dbg-psx-mdec-canvas" data-dbg-psx-mdec-image width="24" height="16" aria-label="Decoded MDEC picture: 24 by 16 pixel VRAM excerpt at x=0, y=0"></canvas>
          </div>
          <p class="dbg-hint dbg-psx-mdec-hint" data-dbg-psx-mdec-hint role="status" aria-live="off">Load and run mdec-decode.hex to see the decoded picture and the live MDEC status.</p>
        </div>
        <div class="dbg-lcd" data-dbg-psx-mdec role="table" aria-label="PSX MDEC status: status register bits, Busy, DREQ0, DREQ1, output depth, error flag, last error, command counters and tables"></div>
        <p class="dbg-hint">MDEC (1F801820h-1F801827h) straight from the core: status register with Busy (bit 29), DREQ0 data-in (bit 28), DREQ1 data-out (bit 27), output depth (bits 26-25: 4/8/24/15 bpp), signed/bit15, error flag (bit 22), block and remaining words, the last error message, command counters and the loaded quant/scale tables. The picture is the 24×16 halfword VRAM excerpt at (0,0) in RGB555 (the golden picture of mdec-decode.hex) and updates live; when a stream is corrupt or truncated the note above names the cause and error bit 22 stays set. ℹ MDEC model values (info, not errors): software RLE/IDCT/YUV decode, 4/8/24/15-bit output, DMA0/DMA1 with 16×16 raster reorder inside the DMA controller, error bit 22 and message on truncated streams, no cycle timing or FIFO back-pressure. Missing fields read "not available" / "nicht verfügbar".</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-psx-pane="dma" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-psx-dma role="table" aria-label="PSX DMA: DPCR, DICR flags, IRQ line and seven channels with direction and remaining size"></div>
        <p class="dbg-hint">DMA controller state from the core: channels 0-6 (MADR/BCR/CHCR), DPCR enables and DICR masks/flags. Channel 2 (GPU), channel 3 (CDROM FIFO to RAM), channel 4 (SPU, timed since Round 49) and channel 6 (OTC) transfer; channels 0/1/5 are register stubs. Channel 0/1 (MDEC in/out, Round 50) move MDEC words with 16×16 raster reorder; channel 5 is a register stub. Remaining size comes from BCR (burst/block); linked lists carry no word count. DMA2/3/6 run synchronously without cycle timing or FIFO back-pressure; DMA4 is timed (4 cycles/word, 16 cycles block overhead, 2 cycles per CPU bus conflict, model values) and waits with START set for the SPU/CD FIFO.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-psx-pane="timer" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-psx-timers role="table" aria-label="PSX timers 0-2: counter, target, mode bits, flags and IRQ state"></div>
        <p class="dbg-hint">Live root counters Timer 0-2 (CURRENT/TARGET/MODE) from the core: Sync (GATF/GATM), Reset (ZRET), Compare, Overflow, Repeat (REPT), Toggle (LEVL), clock source, INTF/EQUF/OVFF and whether the timer's IRQ source is set in I_STAT. Timing assumptions: dot clock from the video clock divided by N (10/8/7/5/4 by width), HBlank every 2154 CPU cycles, pulse width 2 timer ticks.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-psx-pane="interrupts" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-psx-interrupts role="table" aria-label="PSX INTC: I_STAT and I_MASK bit list, IRQ line to CPU and last accepted exception"></div>
        <p class="dbg-hint">INTC registers I_STAT (write 0 clears, write 1 leaves unchanged) and I_MASK (write 1 enables) with all 11 sources. The IRQ line to the CPU is (I_STAT &amp; I_MASK) != 0 and drives Cause.IP2; the CPU takes the Interrupt exception when Status.IEc and Status.IM2 are also set. Last exception is the most recent exception taken by the R3000A core.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-psx-pane="controller" role="tabpanel" hidden>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>Binding plan</span><span class="dbg-meta">keyboard · Gamepad API</span></div>
        <div class="dbg-lcd" data-dbg-psx-controller-plan role="table" aria-label="PSX controller keyboard and gamepad binding plan"></div>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>Live controller state</span><span class="dbg-meta">SIO0 0x1F801040–0x1F80104F</span></div>
        <div class="dbg-lcd" data-dbg-psx-controller role="table" aria-label="PSX controller: JOY_MODE, BAUD, CTRL, STAT, RX FIFO, Select and pressed buttons"></div>
        <p class="dbg-hint">SIO0 controller port registers and the DigitalPad (ID 5A41) on port 1. Pressed buttons are active-low; the host input mask updates the pad register, but the core transfers bytes only while JOY_CTRL.1 (Select) and TXEN are active and ignores DR writes without Select. Since Round 50 SIO0 also carries the 128 KiB memory card on port 1 (port 2 empty, FFh without /ACK; see the Memory Card tab). Fields the core does not provide (analog pressure, multitap, rumble, exact SCK timing, SIO1) read "not available"; the current language uses "nicht verfügbar" on German.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-psx-pane="memcard" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-psx-memcard role="table" aria-label="PSX memory card: present cards, content, checksums, flag, last command, missing card and counters"></div>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>Card content · used sectors</span><span class="dbg-meta">port · sector · checksum · non-zero bytes · 128-byte content (hex)</span></div>
        <div class="dbg-psx-memcard-wrap">
          <table class="dbg-psx-memcard-table" data-dbg-psx-memcard-sectors aria-label="PSX memory card sectors: port, sector number, checksum, non-zero bytes and the 128-byte sector content in hex"></table>
        </div>
        <p class="dbg-hint">Memory Card on SIO0 (JOY byte protocol) straight from the core: 128 KiB (1024 × 128-byte sectors) on port 1, no card on port 2 by default (FFh without /ACK, counted in cardMissing). The table shows the card content live: every used sector with its XOR checksum (address MSB/LSB plus the 128 data bytes) and the full 128-byte sector in hex; the summary shows flag (08h new, 00h after the first write), last memory-card command, last SIO0 exchange, missing card and counters. ℹ Memory Card model values (info, not errors): 128 KiB RAM card, JOY byte protocol with FLAG/Read/Write/Get ID and XOR checksums, 100-cycle SIO model byte delay. Data and checksums come live from the core; the card is part of save state v5 (sio block). Missing fields read "not available" / "nicht verfügbar".</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-psx-pane="cdrom" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-psx-cdrom role="table" aria-label="PSX CD-ROM controller: index/HSTS, IRQ flags, FIFOs, commands, sector header/subheader, EDC/ECC state"></div>
        <p class="dbg-hint">CD-ROM controller 0x1F801800-0x1F801803 straight from the core: index/HSTS, HINTSTS/HINTMSK IRQ flags and line to INTC source 2, parameter/result/data FIFOs with bytes, last accepted commands with names, and the current sector header/subheader with EDC/ECC/Q-CRC state when the core holds one. ℹ CD-ROM model values (info, not errors): timings 120/240/300/600 CPU cycles, fixed Test-20h answer 99h,02h,01h,C3h, XA-ADPCM (18 sound groups, 4 filter pairs, mono/stereo, 37.8/18.9 kHz, 4 bit; 8 bit is a model path, 4-tap Gaussian resampling with the SPU table instead of the 25-point zigzag) and CDDA (588 stereo frames per sector, 44.1 kHz) are decoded and mixed into the SPU CD input since Round 48, Mute/Demute and the ATV matrix (80h = 100 %) work. Round 49/43 adds the real data path: EDC/ECC, subchannel Q, 8-sector ring, DMA3 and timed DMA4; the frontend loads the R41/R48/R49 test images from tests/psx/images/ (picker or automatic on program start) and runs the twelve CD programs. Round 50/44 adds the shell/door hook (1F801060h), pause/standby spin-up, seek distance timing and 1x/2x mode; the rows Door / shell, Spin-up, Seek distance and Speed 1x/2x show the live core values. Missing fields read "not available" / "nicht verfügbar".</p>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>CD data path (Round 49 core values)</span><span class="dbg-meta">8-sector ring · BFRD/DRQSTS · EDC/ECC · subchannel Q · DMA3</span></div>
        <div class="dbg-lcd" data-dbg-psx-cdpath role="table" aria-label="PSX CD data path: 8-sector ring, BFRD/DRQSTS, EDC/ECC error counters, subchannel Q and DMA3 transfer/counters"></div>
        <p class="dbg-hint">ℹ CD data path live from the core (Round 49): 8-sector read-ahead ring (fill level and LBAs of buffered sectors, overruns, skipped sectors, flushes), BFRD/DRQSTS (data FIFO position and remaining bytes, BFRD reloads and mid-sector writes), cumulative EDC/ECC/sector-data/Q-CRC error counters with the last presented sector check, synthesised subchannel Q (LBA, track, index, relative/absolute MSF, 12 bytes, CRC-16 status; GetlocP = Q bytes 1..8) and DMA3 (CD FIFO to RAM: MADR/BCR/CHCR, waitingForCdrom, resume state, words/blocks/transfers). DMA4 counters with timed cycles and CPU bus conflicts are in the CD audio table. Model values are marked as such; raw P-W subchannel, ISO9660, HC05 quirks, DMA3 per-cycle timing, DMA4 chopping/stalls/priority/FIFO back-pressure and the hardware 25-point zigzag are "not available"; XA emphasis is detected but not filtered and external audio (BVOLL/BVOLR) stays silent. Missing fields read "not available" / "nicht verfügbar".</p>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>CD audio (Round 48 core values)</span><span class="dbg-meta">XA-ADPCM · CD-DA · 1F801DB0/DB2 · DMA4</span></div>
        <div class="dbg-lcd" data-dbg-psx-cdaudio role="table" aria-label="PSX CD audio: stream and queue, XA channel/coefficient set/format, CD-DA, CD volume, ATV matrix, Mute/Demute and DMA4 status with counters and IRQ"></div>
        <p class="dbg-hint">ℹ CD audio live from the core (Round 48): audio stream and queue length (frames of 9408 max.), XA channel, coefficient sets and mono/stereo/rate/bit depth/emphasis, CD-DA sector and frame position, CD volume AVOLL/AVOLR 1F801DB0h/1F801DB2h in percent (0x0080 = 100 %), ATV matrix (80h = 100 %), Mute/Demute with ADPCTL, DMA4 transfer (MADR/BCR/CHCR) with timing and counters, and DICR/INTC IRQ. Modelled values are marked as such; XA emphasis is detected but not filtered, external audio (BVOLL/BVOLR) stays silent, the active XA coefficient set per sound group and the hardware 25-point zigzag resampler are "not available" (the core stores no filter index and resamples with a 4-tap Gaussian table). The R48 programmes (cd-xa.hex, cd-cdda.hex, dma4.hex) run in the frontend with the core-owned test image tests/psx/images/polycore-r48-cd.img (loaded by the picker or automatically at program start). Missing fields read "not available" / "nicht verfügbar".</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-psx-pane="spu" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-psx-spu role="table" aria-label="PSX SPU registers: control, status, transfer address and FIFO, main volume, reverb registers and preset, IRQ address and flags, key and modulation registers, noise LFSR and audio output"></div>
        <p class="dbg-hint">SPU registers 0x1F801C00-0x1F801FFF straight from the core: control (SPUCNT), status (SPUSTAT), transfer address (TSA) and FIFO, main volume L/R, reverb preset plus all 32 reverb registers, IRQ address (IRQA) and IRQ9 flags, KON/KOFF, PMON, NON, EON, ENDX and the noise LFSR. ℹ SPU model values (info, not errors): 768 CPU cycles per 44.1 kHz stereo sample, exact 512-entry Gaussian interpolation table, 39-tap FIR/20-tap upsampler reverb coefficients with 10 presets (PSX-SPX/DuckStation model, not a silicon measurement), transfer FIFO 32 CPU cycles/halfword. ℹ Round 48: CD-DA/XA from the CD-ROM decoder are mixed when SPUCNT bit 0 is set (AVOL/AVOLR 0x0080 = 100 %, capture gets the CD input before AVOL) and DMA channel 4 connects RAM and SPU RAM; the CD-ROM tab (CD audio table) shows queue, XA/CD-DA state, CD volume, mute and DMA4. ℹ Not modelled: external audio (BVOLL/BVOLR, silent), reverb IRQs and RAM_CTRL units beyond one bank. Audio output is the stereo samples callback into the app audio mixer (volume/mute in the transport bar); Peak 0% or 0 frames is shown as silent or no samples yet, never as audible output. Missing fields read "not available" / "nicht verfügbar".</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-psx-pane="voices" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-psx-voice-summary role="table" aria-label="PSX SPU voice summary: voice count, ENDX and KON/KOFF registers"></div>
        <div class="dbg-psx-voices-wrap">
          <table class="dbg-psx-voices" data-dbg-psx-voices aria-label="PSX SPU voices: key state, ADSR phase and level, current volume, pitch, start and repeat address, loop flags, ENDX and active state"></table>
        </div>
        <p class="dbg-hint">All 24 SPU voices straight from the core: key state is derived from the ADSR phase (Attack/Decay/Sustain = keyed on, Release = key off, Off = silent; the core keeps only the global KON/KOFF write registers), ADSR phase and level (ENVX), current voice volume L/R, pitch, start address (SSA × 8) and repeat address (LSAX × 8) in bytes, loop flags from the current ADPCM block header (bit 2 Loop Start, bit 0 Loop End, bit 1 Loop Repeat), ENDX bit and active/off. Fields the core does not provide read "not available" / "nicht verfügbar". The table scrolls inside its own box on narrow screens.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-psx-pane="memory" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-psx-memory role="table" aria-label="PSX memory map KUSEG, KSEG0, KSEG1 and KSEG2"></div>
        <p class="dbg-hint">Virtual address map: KSEG0 and KSEG1 alias the 2 MiB main RAM through the 29-bit physical mask; KUSEG and KSEG2 translate through the TLB model (the real PlayStation 1 has no TLB; KUSEG is direct-mapped on hardware), and FFFE0000h–FFFE01FFh is the CPU-internal Cache-Control window. The hex viewer above reads the same regions without side effects.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-psx-pane="system" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-psx-system role="table" aria-label="PSX system: program, model limits and unsupported features"></div>
        <p class="dbg-hint">ℹ Model limits (not errors): BIOS/HLE is not built yet; save states are core version 5 with all 15 blocks and block version 1 (CPU, TLB, cache, GTE, SPU, GPU/VRAM, DMA, OT, 2 MiB RAM, debug values, timers, INTC, pads, SIO, CD-ROM; every versioned block is v1, the CPU block has no version field), old v4/v5 states load with defaults for the optional Round 49 fields (empty ring, counters 0, Q from the image) and Round 50 fields (MDEC idle, cards as created, shell closed), and v1–v4 states load migrated; the rewind ring is on by default (300 frames, up to 1800) and controlled below. TLB (model: 64 entries, 4 KiB–16 MiB, V/D/G, Random 8–63; the real PlayStation 1 has no TLB) and cache (model: 256 I-cache tags, BCC, IsC, D-cache via scratchpad; no CACHE instruction, no bus timing) work and are shown live in the TLB and Cache tabs. GTE (COP2: 32 data and 32 control registers, all 22 commands, FLAG/saturation, cycle count per command), GPU, DMA (including channel 4 for the SPU), timers, INTC, DigitalPad, SIO0, the CD-ROM controller (with XA-ADPCM/CD-DA decoder, audio queue, Mute/Demute and ATV matrix) and the SPU (24 ADPCM voices, ADSR, noise, pitch modulation, reverb with 10 presets, transfer FIFO, IRQ9, 44.1 kHz stereo output with CD input and AVOL/AVOLR 0x0080 = 100 %) work; the frontend loads the R41/R48/R49 raw CD test images from tests/psx/images/ through the picker (or automatically when a CD program starts) and runs the twelve CD programs (R41/R48/R49) plus the R50 CD program cd-shell-door.hex (R49 image) and all plain-text test programs. Round 50 adds MDEC (RLE/IDCT/YUV, 4/8/15/24-bit, DMA0/DMA1, error bit 22) and the 128 KiB memory card (JOY protocol, port 1 card, port 2 empty); both have their own tabs. ℹ GTE note (not an error): the GTE→GPU 3D chain (3d-*.hex, dbg-*.hex) draws GP0 polygons via the GPU since round 45; the GPU tab shows observed polygons, NCLIP results and SZ3 → OT slot per frame plus the Round 46 core values (live SHA-256 frame hash and history, GPU/GTE/DMA counters, OT tracker; round 47 adds CPU-written OT with source cpu; missing values read not available). 3D model values (test camera H=128/TRZ=128, H/SZ3 rule, SZ3→OT slot 15-min(15,SZ3>>5), own texture/CLUT pattern) are info notes, not hardware values. ℹ SPU model values (info, not errors): 768 CPU cycles/sample, Gaussian interpolation (512-entry table), reverb FIR coefficients/presets, transfer FIFO 32 CPU cycles/halfword; CD-DA/XA are mixed when SPUCNT bit 0 is set (AVOL/AVOLR 0x0080 = 100 %) and resampled with the SPU 4-tap Gaussian table (model value), external audio (BVOLL/BVOLR) stays silent, DMA4 is timed (4/16/2 cycles, model values) and reverb IRQs are not modelled. ℹ CD-ROM model values (info): timings 120/240/300/600 CPU cycles, fixed Test-20h answer 99h,02h,01h,C3h, XA-ADPCM (18 sound groups, 4 filter pairs, mono/stereo, 37.8/18.9 kHz, 4 bit; 8 bit and 4-tap Gaussian resampling with the SPU table are model values, emphasis detected but not filtered) and CDDA (588 stereo frames, 44.1 kHz) are decoded and mixed, Mute/Demute and the ATV matrix (80h = 100 %) work; EDC/ECC (Mode 1 and Form 1; Form 2 4-byte EDC), synthesised subchannel Q, the 8-sector ring, BFRD/DRQSTS, DMA3 and timed DMA4 (4/16/2 cycles, model values) are modelled since Round 49. Timer/controller assumptions: video-clock dot divider N (10/8/7/5/4), HBlank 2154 CPU cycles, pulse width 2 timer ticks, ACK delay and /ACK pulse 100 CPU cycles each.</p>
        <div class="dbg-gfx-sub dbg-psx-sub"><span data-dbg-psx-rewind-length>Rewind length (frames)</span><span class="dbg-meta" data-dbg-psx-rewind-meta>default 300 · max 1800 · 60 fps</span></div>
        <div class="dbg-psx-rewind" data-dbg-psx-rewind role="group" aria-label="PSX rewind controls">
          <div class="dbg-psx-rewind-row">
            <input type="number" class="dbg-psx-rewind-input" data-dbg-psx-rewind-frames min="1" max="1800" step="1" value="300" inputmode="numeric" aria-label="Rewind length in frames">
            <button type="button" class="dbg-btn dbg-btn-small" data-dbg-psx-rewind-apply>Set length</button>
          </div>
          <div class="dbg-psx-rewind-buttons">
            <button type="button" class="dbg-btn dbg-btn-small" data-dbg-psx-rewind-back>Rewind 1 s</button>
            <button type="button" class="dbg-btn dbg-btn-small" data-dbg-psx-rewind-step>1 frame back</button>
            <button type="button" class="dbg-btn dbg-btn-small" data-dbg-psx-rewind-forward>Forward 1 s</button>
          </div>
        </div>
        <p class="dbg-hint dbg-psx-rewind-info" data-dbg-psx-rewind-info role="status" aria-live="off">Rewind not available.</p>
        <div class="dbg-lcd" data-dbg-psx-rewind-rows role="table" aria-label="PSX rewind ring: state, length, position, memory, single-frame step"></div>
      </div>
      <div class="dbg-gfx-pane" data-dbg-psx-pane="gte" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-psx-gte role="table" aria-label="PSX GTE summary: last command and cycles, decoded FLAG bits 31-12, overflow and saturation flags, LZCR and command counters"></div>
        <p class="dbg-hint dbg-psx-gte-hint" data-dbg-psx-gte-hint role="status" aria-live="off">Load a GTE test program (gte-*.hex) and run it to see live values; without a GTE program the registers stay 0.</p>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>Data registers 0–31</span><span class="dbg-meta">readDataRegister · CR0–31</span></div>
        <div class="dbg-psx-gte-wrap">
          <table class="dbg-psx-gte-table" data-dbg-psx-gte-data aria-label="GTE data registers 0-31: index, name, width, read/write access and value"></table>
        </div>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>Control registers 0–31</span><span class="dbg-meta">readControlRegister · CR32–63</span></div>
        <div class="dbg-psx-gte-wrap">
          <table class="dbg-psx-gte-table" data-dbg-psx-gte-control aria-label="GTE control registers 0-31: index, name, width, read/write access and value"></table>
        </div>
        <p class="dbg-hint">GTE (COP2) straight from the core: all 32 data registers and all 32 control registers with name, width, access and live value, the last COP2 command with name and cycle count, FLAG decoded (bit 31 Error, bit 30 MAC1 positive overflow, error bits 23–30 and lower bits 12–22 individually named, each set/clear), overflow and saturation flags, LZCR via readLzcr() and the command counters. Values are 0 before a GTE program runs; the hint above says when a GTE test program (gte-*.hex) must be loaded. ℹ GTE model values (info, not errors): UNR/Newton-Raphson divide, 44-bit MAC1–3/32-bit MAC0 arithmetic, synchronous execution in one CPU step without pipeline stalls/CU2 gate, unknown opcode 1 cycle, registers 15/28/29 read 0, register 31 reads the last command cycle count, LZCR via readLzcr(). ℹ GTE→GPU: the 3d-*.hex programs draw GP0 polygons through the GPU; the GPU tab shows the 3D chain per frame (GP0 polygons/triangles, NCLIP kept/discarded, SZ3 → OT slot, last 10 GP0 polygon commands); 3D model values are info notes, not hardware values. GPU clip counters, the OT pointer and frame hashes are not exported by the core and read "not available" / "nicht verfügbar" (note, not an error).</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-psx-pane="tlb" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-psx-tlb role="table" aria-label="TLB summary: entries, translations, faults, probes, Random and last-used availability"></div>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>COP0 registers</span><span class="dbg-meta">readCop0 · Index · Random · EntryHi · EntryLo0 · EntryLo1 · Context · BadVAddr · EPC</span></div>
        <div class="dbg-psx-tlb-regs-wrap">
          <table class="dbg-psx-tlb-regs-table" data-dbg-psx-tlb-regs aria-label="TLB register row: Index, Random, EntryHi, EntryLo0, EntryLo1, Context, BadVAddr and EPC"></table>
        </div>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>TLB entries 0–63</span><span class="dbg-meta">64 entries · V/D/G flags · PageMask · size</span></div>
        <div class="dbg-psx-tlb-wrap">
          <table class="dbg-psx-tlb-table" data-dbg-psx-tlb-table aria-label="TLB entries 0-63: index, VPN, ASID, PFN, V/D/G flags, PageMask and page size"></table>
        </div>
        <p class="dbg-hint dbg-psx-tlb-hint" data-dbg-psx-tlb-hint role="status" aria-live="off">Load and run a TLB test program (tlb-*.hex) to see entries and registers live; without one the entries and registers stay 0.</p>
        <p class="dbg-hint">ℹ The real PlayStation 1 has no TLB. The TLB in this project is a 64-entry model (4 KiB–16 MiB, dual flags V/D/G, Random 8–63) that old programs need, so KUSEG can translate and TLB exceptions can be tested – a model note, not an error. The core does not track a last-used entry, so none is marked and “not available” is shown instead. Entries the snapshot does not provide read “not available” / “nicht verfügbar”.</p>
      </div>
      <div class="dbg-gfx-pane" data-dbg-psx-pane="cache" role="tabpanel" hidden>
        <div class="dbg-lcd" data-dbg-psx-cache role="table" aria-label="Cache summary: BCC, IsC/CM, isolated mode, I-cache and D-cache state, counters and last CPU address mapping"></div>
        <div class="dbg-gfx-sub dbg-psx-sub"><span>I-cache tags 0–255</span><span class="dbg-meta">256 lines · tag address · valid bits · raw word</span></div>
        <div class="dbg-psx-cache-wrap">
          <table class="dbg-psx-cache-table" data-dbg-psx-cache-tags aria-label="I-cache tags 0-255: index, tag address, valid bits, valid words and raw word"></table>
        </div>
        <p class="dbg-hint dbg-psx-cache-hint" data-dbg-psx-cache-hint role="status" aria-live="off">Load and run a cache test program (cache-*.hex) to see BCC, IsC, tags and the address mapping live; without one BCC stays at its reset value and the counters stay 0.</p>
        <p class="dbg-hint">ℹ The real PlayStation 1 has a 4 KiB I-cache and a 1 KiB scratchpad. This project models 256 I-cache tag lines (address + 4 valid bits), BCC (reset 0001E988h, mask FFFFFBBFh), IsC isolation and D-cache via the scratchpad; the R3000A has no CACHE instruction and there is no bus timing – model notes, not errors. The mapping row shows the last CPU address virtual → physical → region (RAM, Scratchpad, I/O, BIOS, Expansion 1–3, unmapped). Missing fields read “not available” / “nicht verfügbar”.</p>
      </div>
    </section>

    <section class="dbg-section" aria-labelledby="dbg-dis-title">
      <div class="dbg-sec-head"><h3 id="dbg-dis-title">Disassembly</h3><span class="dbg-meta">around PC</span></div>
      <div class="dbg-disasm" data-dbg-disasm role="list" aria-label="Disassembly around program counter"></div>
      <p class="dbg-hint">Click a row's dot to toggle a breakpoint.</p>
    </section>

    <section class="dbg-section" aria-labelledby="dbg-mem-title">
      <div class="dbg-sec-head"><h3 id="dbg-mem-title">Memory</h3><span class="dbg-meta" data-dbg-mem-size>64 KiB</span></div>
      <form class="dbg-jump" data-dbg-mem-form novalidate>
        <label class="dbg-input-wrap">
          <span class="dbg-prefix">0x</span>
          <input class="dbg-input" data-dbg-mem-input type="text" autocomplete="off" spellcheck="false" maxlength="10" placeholder="FF00" aria-label="Jump to memory address (hex)">
        </label>
        <button type="submit" class="dbg-btn dbg-btn-small">Go</button>
        <button type="button" class="dbg-btn dbg-btn-small" data-dbg-mem-pc title="Jump to PC">PC</button>
        <span class="dbg-spacer"></span>
        <button type="button" class="dbg-iconbtn dbg-iconbtn-small" data-dbg-mem-prev aria-label="Previous memory page" title="Previous ${MEM_PAGE} bytes">${ICON.prev}</button>
        <button type="button" class="dbg-iconbtn dbg-iconbtn-small" data-dbg-mem-next aria-label="Next memory page" title="Next ${MEM_PAGE} bytes">${ICON.next}</button>
        <label class="dbg-follow" title="Keep the memory view around PC"><input type="checkbox" data-dbg-follow checked><span>Follow</span></label>
      </form>
      <div class="dbg-hex" data-dbg-mem role="grid" aria-label="Memory hex viewer"></div>
    </section>

    <section class="dbg-section" aria-labelledby="dbg-bp-title">
      <div class="dbg-sec-head"><h3 id="dbg-bp-title">Breakpoints</h3><span class="dbg-meta" data-dbg-bp-count>0</span></div>
      <div class="dbg-bplist" data-dbg-bplist></div>
      <form class="dbg-jump" data-dbg-bp-form novalidate>
        <label class="dbg-input-wrap">
          <span class="dbg-prefix">0x</span>
          <input class="dbg-input" data-dbg-bp-input type="text" autocomplete="off" spellcheck="false" maxlength="10" placeholder="Address" aria-label="Breakpoint address (hex)">
        </label>
        <button type="submit" class="dbg-btn dbg-btn-small">Add</button>
        <span class="dbg-spacer"></span>
        <button type="button" class="dbg-btn dbg-btn-small dbg-btn-quiet" data-dbg-bp-clear>Clear all</button>
      </form>
    </section>
  </div>
</div>`;

export class DebuggerPanel {
  /**
   * @param {{
   *   root: HTMLElement,
   *   getBackend: () => object | null,
   *   actions?: { onStep?: Function, onRunToggle?: Function, onReset?: Function, onResetSettings?: Function },
   *   onBreakpointsChange?: (breakpoints: Set<number>) => void,
   *   onClose?: () => void,
   *   getLang?: () => 'de' | 'en',
   *   storage?: Storage | null,
   * }} options
   */
  constructor({ root, getBackend, actions = {}, onBreakpointsChange = null, onClose = null, getLang = null, storage = null }) {
    this.root = root;
    this.getBackend = getBackend;
    this.getLang = typeof getLang === 'function' ? getLang : null;
    this.actions = actions;
    this.onBreakpointsChange = onBreakpointsChange;
    this.onClose = onClose;
    this.storage = storage;
    this.breakpoints = new Set();
    this.memoryBase = null;
    this.followPc = true;
    this.lastSnapshot = null;
    const saved = loadDebuggerState(storage);
    this.gfxTab = saved.tabs.nes;
    this.gbTab = saved.tabs.gb;
    this.gbMap = 'bg';
    this.smsTab = saved.tabs.sms;
    this.psxTab = saved.tabs.psx;
    this.psxVramMode = 'color';
    this.psxVramZoom = 1;
    this.psxVramHover = null;
    this.smsVramPage = 0;
    this.smsPatternPalette = 'bg';
    this.ntView = 'hex';
    this.ntBank = 0;
    this.ntSprites = true;
    this.ntClick = null;
    this.mmc5ExramPage = 0;
    this.nesMapperAuto = true;
    this.nesMapperLoadedId = null;
    this.nesMapperId = '';
    this.lastGfx = null;
    this._status = { state: 'paused', detail: '' };
    this._build();
  }

  _build() {
    this.root.innerHTML = TEMPLATE;
    const q = (sel) => this.root.querySelector(sel);
    this.els = {
      panel: q('.dbg'),
      body: q('.dbg-body'),
      unsupported: q('[data-dbg-unsupported]'),
      core: q('[data-dbg-core]'),
      coreMeta: q('[data-dbg-core-meta]'),
      statusText: q('[data-dbg-status-text]'),
      resetSettings: q('[data-dbg-reset-settings]'),
      close: q('[data-dbg-close]'),
      regs: q('[data-dbg-regs]'),
      flags: q('[data-dbg-flags]'),
      pairs: q('[data-dbg-pairs]'),
      counters: q('[data-dbg-counters]'),
      step: q('[data-dbg-step]'),
      run: q('[data-dbg-run]'),
      runIcon: q('[data-dbg-run-icon]'),
      runLabel: q('[data-dbg-run-label]'),
      reset: q('[data-dbg-reset]'),
      disasm: q('[data-dbg-disasm]'),
      memSize: q('[data-dbg-mem-size]'),
      memForm: q('[data-dbg-mem-form]'),
      memInput: q('[data-dbg-mem-input]'),
      memPc: q('[data-dbg-mem-pc]'),
      memPrev: q('[data-dbg-mem-prev]'),
      memNext: q('[data-dbg-mem-next]'),
      follow: q('[data-dbg-follow]'),
      mem: q('[data-dbg-mem]'),
      bpCount: q('[data-dbg-bp-count]'),
      bpList: q('[data-dbg-bplist]'),
      bpForm: q('[data-dbg-bp-form]'),
      bpInput: q('[data-dbg-bp-input]'),
      bpClear: q('[data-dbg-bp-clear]'),
      graphics: q('[data-dbg-graphics]'),
      gfxMeta: q('[data-dbg-gfx-meta]'),
      nesTabs: q('[data-dbg-nes-tabs]'),
      gbTabs: q('[data-dbg-gb-tabs]'),
      gfxTabs: [...this.root.querySelectorAll('[data-dbg-gfx-tab]')],
      gfxPanes: [...this.root.querySelectorAll('[data-dbg-gfx-pane]')],
      nt: q('[data-dbg-nt]'),
      ntMeta: q('[data-dbg-gfx-nt-meta]'),
      ntViews: [...this.root.querySelectorAll('[data-dbg-nt-view]')],
      ntBanks: [...this.root.querySelectorAll('[data-dbg-nt-bank]')],
      ntBankGroup: q('[data-dbg-nt-bank-group]'),
      ntSpritesGroup: q('[data-dbg-nt-sprites-group]'),
      ntSpritesBtn: q('[data-dbg-nt-sprites]'),
      ntCanvas: q('[data-dbg-nt-canvas]'),
      ntTilemap: q('[data-dbg-nt-tilemap]'),
      ntInfo: q('[data-dbg-nt-info]'),
      ntTileInfo: q('[data-dbg-nt-tile-info]'),
      patternCanvases: [q('[data-dbg-pattern="0"]'), q('[data-dbg-pattern="1"]')],
      patternTags: [q('[data-dbg-pattern-tag="0"]'), q('[data-dbg-pattern-tag="1"]')],
      oam: q('[data-dbg-oam]'),
      oamMeta: q('[data-dbg-gfx-oam-meta]'),
      palBg: q('[data-dbg-pal-bg]'),
      palSp: q('[data-dbg-pal-sp]'),
      mmc5Rows: q('[data-dbg-mmc5-rows]'),
      nesSystem: q('[data-dbg-nes-system]'),
      nesTiming: q('[data-dbg-nes-timing]'),
      nesSprite0: q('[data-dbg-nes-sprite0]'),
      nesMapperForm: q('[data-dbg-nes-mapper-form]'),
      nesMapperInput: q('[data-dbg-nes-mapper-input]'),
      nesMapperLookup: q('[data-dbg-nes-mapper-lookup]'),
      mmc5Exram: q('[data-dbg-mmc5-exram]'),
      mmc5ExramMeta: q('[data-dbg-mmc5-exram-meta]'),
      mmc5ExramPrev: q('[data-dbg-mmc5-exram-prev]'),
      mmc5ExramNext: q('[data-dbg-mmc5-exram-next]'),
      apuMixer: q('[data-dbg-apu-mixer]'),
      apuMixerMeta: q('[data-dbg-apu-mixer-meta]'),
      apuIrq: q('[data-dbg-apu-irq]'),
      colorMeta: q('[data-dbg-color-meta]'),
      colorButtons: [...this.root.querySelectorAll('[data-dbg-color]')],
      gbTabsList: [...this.root.querySelectorAll('[data-dbg-gb-tab]')],
      gbPanes: [...this.root.querySelectorAll('[data-dbg-gb-pane]')],
      gbMapButtons: [...this.root.querySelectorAll('[data-dbg-gb-map]')],
      gbTilemapCanvas: q('[data-dbg-gb-tilemap-canvas]'),
      gbTilemapMeta: q('[data-dbg-gb-tilemap-meta]'),
      gbTilemapInfo: q('[data-dbg-gb-tilemap-info]'),
      gbPatternCanvases: [q('[data-dbg-gb-pattern="8000"]'), q('[data-dbg-gb-pattern="8800"]')],
      gbPatternHint: q('[data-dbg-gb-pattern-hint]'),
      gbOam: q('[data-dbg-gb-oam]'),
      gbOamMeta: q('[data-dbg-gb-oam-meta]'),
      gbPalettes: q('[data-dbg-gb-palettes]'),
      gbPaletteHint: q('[data-dbg-gb-palette-hint]'),
      gbLcd: q('[data-dbg-gb-lcd]'),
      gbSerial: q('[data-dbg-gb-serial]'),
      gbAudio: q('[data-dbg-gb-audio]'),
      gbSystem: q('[data-dbg-gb-system]'),
      gbCamera: q('[data-dbg-gb-camera]'),
      gbCameraWrap: q('[data-dbg-gb-camera-wrap]'),
      smsTabs: q('[data-dbg-sms-tabs]'),
      smsTabsList: [...this.root.querySelectorAll('[data-dbg-sms-tab]')],
      smsPanes: [...this.root.querySelectorAll('[data-dbg-sms-pane]')],
      smsVramMeta: q('[data-dbg-sms-vram-meta]'),
      smsVramPrev: q('[data-dbg-sms-vram-prev]'),
      smsVramNext: q('[data-dbg-sms-vram-next]'),
      smsVram: q('[data-dbg-sms-vram]'),
      smsPalettes: q('[data-dbg-sms-palettes]'),
      smsCram: q('[data-dbg-sms-cram]'),
      smsCramHint: q('[data-dbg-sms-cram-hint]'),
      smsPatterns: q('[data-dbg-sms-patterns]'),
      smsPatternsMeta: q('[data-dbg-sms-patterns-meta]'),
      smsPatternsHint: q('[data-dbg-sms-patterns-hint]'),
      smsPatternPaletteButtons: [...this.root.querySelectorAll('[data-dbg-sms-pattern-palette]')],
      smsSprites: q('[data-dbg-sms-sprites]'),
      smsSpritesMeta: q('[data-dbg-sms-sprites-meta]'),
      smsRegisters: q('[data-dbg-sms-registers]'),
      smsVdpNamed: q('[data-dbg-sms-vdp-named]'),
      smsLineIrq: q('[data-dbg-sms-lineirq]'),
      smsScroll: q('[data-dbg-sms-scroll]'),
      smsPsg: q('[data-dbg-sms-psg]'),
      smsStereo: q('[data-dbg-sms-stereo]'),
      smsStereoNote: q('[data-dbg-sms-stereo-note]'),
      smsFmToggle: q('[data-dbg-sms-fm-toggle]'),
      smsFmState: q('[data-dbg-sms-fm-state]'),
      smsFmHint: q('[data-dbg-sms-fm-hint]'),
      smsZ80: q('[data-dbg-sms-z80]'),
      smsSystem: q('[data-dbg-sms-system]'),
      gfxTitle: q('[data-dbg-gfx-title]'),
      psxTabs: q('[data-dbg-psx-tabs]'),
      psxTabsList: [...this.root.querySelectorAll('[data-dbg-psx-tab]')],
      psxPanes: [...this.root.querySelectorAll('[data-dbg-psx-pane]')],
      psxState: q('[data-dbg-psx-state]'),
      psxCop0: q('[data-dbg-psx-cop0]'),
      psxGpu: q('[data-dbg-psx-gpu]'),
      psx3d: q('[data-dbg-psx-3d]'),
      psx3dFrames: q('[data-dbg-psx-3d-frames]'),
      psx3dPolys: q('[data-dbg-psx-3d-polys]'),
      psx3dHint: q('[data-dbg-psx-3d-hint]'),
      psxCounters: q('[data-dbg-psx-counters]'),
      psxFrameHash: q('[data-dbg-psx-frame-hash]'),
      psxFrameHashInfo: q('[data-dbg-psx-frame-hash-info]'),
      psxHashA: q('[data-dbg-psx-hash-a]'),
      psxHashB: q('[data-dbg-psx-hash-b]'),
      psxHashResult: q('[data-dbg-psx-hash-result]'),
      psxHashHistory: q('[data-dbg-psx-hash-history]'),
      psxOt: q('[data-dbg-psx-ot]'),
      psxGp0Commands: q('[data-dbg-psx-gp0-cmds]'),
      psxGp1Commands: q('[data-dbg-psx-gp1-cmds]'),
      psxDma: q('[data-dbg-psx-dma]'),
      psxTimers: q('[data-dbg-psx-timers]'),
      psxInterrupts: q('[data-dbg-psx-interrupts]'),
      psxMdec: q('[data-dbg-psx-mdec]'),
      psxMdecCanvas: q('[data-dbg-psx-mdec-image]'),
      psxMdecMeta: q('[data-dbg-psx-mdec-image-meta]'),
      psxMdecHint: q('[data-dbg-psx-mdec-hint]'),
      psxMemcard: q('[data-dbg-psx-memcard]'),
      psxMemcardSectors: q('[data-dbg-psx-memcard-sectors]'),
      psxCdrom: q('[data-dbg-psx-cdrom]'),
      psxCdPath: q('[data-dbg-psx-cdpath]'),
      psxCdAudio: q('[data-dbg-psx-cdaudio]'),
      psxSpu: q('[data-dbg-psx-spu]'),
      psxGte: q('[data-dbg-psx-gte]'),
      psxGteHint: q('[data-dbg-psx-gte-hint]'),
      psxGteData: q('[data-dbg-psx-gte-data]'),
      psxGteControl: q('[data-dbg-psx-gte-control]'),
      psxTlb: q('[data-dbg-psx-tlb]'),
      psxTlbRegs: q('[data-dbg-psx-tlb-regs]'),
      psxTlbTable: q('[data-dbg-psx-tlb-table]'),
      psxTlbHint: q('[data-dbg-psx-tlb-hint]'),
      psxCache: q('[data-dbg-psx-cache]'),
      psxCacheTags: q('[data-dbg-psx-cache-tags]'),
      psxCacheHint: q('[data-dbg-psx-cache-hint]'),
      psxVoiceSummary: q('[data-dbg-psx-voice-summary]'),
      psxVoices: q('[data-dbg-psx-voices]'),
      psxController: q('[data-dbg-psx-controller]'),
      psxControllerPlan: q('[data-dbg-psx-controller-plan]'),
      psxVramCanvas: q('[data-dbg-psx-vram-canvas]'),
      psxVramMeta: q('[data-dbg-psx-vram-meta]'),
      psxVramReadout: q('[data-dbg-psx-vram-readout]'),
      psxVramModeButtons: [...this.root.querySelectorAll('[data-dbg-psx-vram-mode]')],
      psxVramZoomButtons: [...this.root.querySelectorAll('[data-dbg-psx-vram-zoom]')],
      psxMemory: q('[data-dbg-psx-memory]'),
      psxSystem: q('[data-dbg-psx-system]'),
      psxRewindLength: q('[data-dbg-psx-rewind-length]'),
      psxRewindMeta: q('[data-dbg-psx-rewind-meta]'),
      psxRewindFrames: q('[data-dbg-psx-rewind-frames]'),
      psxRewindApply: q('[data-dbg-psx-rewind-apply]'),
      psxRewindBack: q('[data-dbg-psx-rewind-back]'),
      psxRewindStep: q('[data-dbg-psx-rewind-step]'),
      psxRewindForward: q('[data-dbg-psx-rewind-forward]'),
      psxRewindInfo: q('[data-dbg-psx-rewind-info]'),
      psxRewindRows: q('[data-dbg-psx-rewind-rows]'),
      psxRewind: q('[data-dbg-psx-rewind]'),
    };

    this.els.close.addEventListener('click', () => this.onClose?.());
    this.els.step.addEventListener('click', () => this.actions.onStep?.());
    this.els.run.addEventListener('click', () => this.actions.onRunToggle?.());
    this.els.reset.addEventListener('click', () => this.actions.onReset?.());
    this.els.resetSettings?.addEventListener('click', () => this.resetSettings());
    this.els.smsFmToggle?.addEventListener('change', () => {
      this.actions.onSmsFm?.(!!this.els.smsFmToggle.checked);
    });
    this.els.psxRewindApply?.addEventListener('click', () => this._emitPsxRewind('apply'));
    this.els.psxRewindBack?.addEventListener('click', () => this._emitPsxRewind('back'));
    this.els.psxRewindStep?.addEventListener('click', () => this._emitPsxRewind('step'));
    this.els.psxRewindForward?.addEventListener('click', () => this._emitPsxRewind('forward'));
    this.els.psxRewindFrames?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      this._emitPsxRewind('apply');
    });

    // Disassembly: toggle breakpoint via gutter dot
    this.els.disasm.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-bp-toggle]');
      if (!btn) return;
      this.toggleBreakpoint(Number(btn.dataset.bpToggle));
    });

    // Breakpoint list: remove
    this.els.bpList.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-bp-remove]');
      if (!btn) return;
      this.removeBreakpoint(Number(btn.dataset.bpRemove));
    });

    // Memory controls
    this.els.memForm.addEventListener('submit', (event) => {
      event.preventDefault();
      this.jumpToMemoryInput();
    });
    this.els.memInput.addEventListener('input', () => this.els.memInput.removeAttribute('aria-invalid'));
    // Round 45: NES mapper lookup follows the loaded ROM until the user types
    // or submits a chosen ID (0-4095); a ROM change re-enables the auto-follow.
    if (this.els.nesMapperForm) {
      this.els.nesMapperForm.addEventListener('submit', (event) => {
        event.preventDefault();
        this.nesMapperAuto = false;
        this.nesMapperId = this.els.nesMapperInput ? this.els.nesMapperInput.value : '';
        if (this._isNesGfx(this.lastGfx)) this._renderNesSystem(this.lastGfx);
      });
    }
    if (this.els.nesMapperInput) {
      this.els.nesMapperInput.addEventListener('input', () => {
        this.nesMapperAuto = false;
        this.nesMapperId = this.els.nesMapperInput.value;
        if (this._isNesGfx(this.lastGfx)) this._renderNesSystem(this.lastGfx);
      });
    }
    this.els.memPc.addEventListener('click', () => {
      const pc = this.lastSnapshot?.registers?.PC ?? 0;
      this._setMemoryBase(recenterBase(pc, MEM_PAGE, this._memorySize()), { force: true });
      this.refresh();
    });
    this.els.memPrev.addEventListener('click', () => this._pageMemory(-1));
    this.els.memNext.addEventListener('click', () => this._pageMemory(1));
    this.els.follow.addEventListener('change', () => {
      this.followPc = this.els.follow.checked;
      if (this.followPc && this.lastSnapshot) {
        this._setMemoryBase(recenterBase(this.lastSnapshot.registers.PC, MEM_PAGE, this._memorySize()), { force: true });
      }
      this.refresh();
    });

    // Breakpoint form
    this.els.bpForm.addEventListener('submit', (event) => {
      event.preventDefault();
      this.addBreakpointFromInput();
    });
    this.els.bpInput.addEventListener('input', () => this.els.bpInput.removeAttribute('aria-invalid'));
    this.els.bpClear.addEventListener('click', () => this.clearBreakpoints());

    // PPU graphics tabs
    for (const tab of this.els.gfxTabs) {
      tab.addEventListener('click', () => {
        this.gfxTab = tab.dataset.dbgGfxTab;
        this._applyGfxTab();
        this._rememberTabs();
      });
    }
    for (const tab of this.els.gbTabsList) {
      tab.addEventListener('click', () => {
        this.gbTab = tab.dataset.dbgGbTab;
        this._applyGbTab();
        this._rememberTabs();
      });
    }
    for (const tab of this.els.smsTabsList) {
      tab.addEventListener('click', () => {
        this.smsTab = tab.dataset.dbgSmsTab;
        this._applySmsTab();
        this._rememberTabs();
      });
    }
    for (const tab of this.els.psxTabsList) {
      tab.addEventListener('click', () => {
        this.psxTab = tab.dataset.dbgPsxTab;
        this._applyPsxTab();
        this._rememberTabs();
        if (this.psxTab === 'vram' && this.lastGfx && this.lastGfx.kind === 'psx') this._renderPsxVram(this.lastGfx);
      });
    }
    for (const input of [this.els.psxHashA, this.els.psxHashB]) {
      if (input) input.addEventListener('input', () => this._updatePsxHashCompare());
    }
    for (const btn of this.els.psxVramModeButtons) {
      btn.addEventListener('click', () => {
        this.psxVramMode = btn.dataset.dbgPsxVramMode === 'mask' ? 'mask' : 'color';
        if (this.lastGfx && this.lastGfx.kind === 'psx') this._renderPsxVram(this.lastGfx);
      });
    }
    for (const btn of this.els.psxVramZoomButtons) {
      btn.addEventListener('click', () => {
        this.psxVramZoom = Number(btn.dataset.dbgPsxVramZoom) === 2 ? 2 : 1;
        if (this.lastGfx && this.lastGfx.kind === 'psx') this._renderPsxVram(this.lastGfx);
      });
    }
    if (this.els.psxVramCanvas) {
      this.els.psxVramCanvas.addEventListener('mousemove', (event) => this._onPsxVramPointer(event));
      this.els.psxVramCanvas.addEventListener('mouseleave', () => {
        this.psxVramHover = null;
        this._updatePsxVramReadout();
      });
    }
    this.els.smsVramPrev.addEventListener('click', () => this._pageSmsVram(-1));
    this.els.smsVramNext.addEventListener('click', () => this._pageSmsVram(1));
    for (const btn of this.els.smsPatternPaletteButtons) {
      btn.addEventListener('click', () => {
        this.smsPatternPalette = btn.dataset.dbgSmsPatternPalette === 'sprite' ? 'sprite' : 'bg';
        if (this.lastGfx && this.lastGfx.kind === 'sms') this._renderSmsPatterns(this.lastGfx);
      });
    }
    if (this.els.mmc5ExramPrev) {
      this.els.mmc5ExramPrev.addEventListener('click', () => {
        this.mmc5ExramPage = Math.max(0, this.mmc5ExramPage - 1);
        if (this._isNesGfx(this.lastGfx)) this._renderMmc5(this.lastGfx);
      });
    }
    if (this.els.mmc5ExramNext) {
      this.els.mmc5ExramNext.addEventListener('click', () => {
        this.mmc5ExramPage += 1;
        if (this._isNesGfx(this.lastGfx)) this._renderMmc5(this.lastGfx);
      });
    }

    // Nametable view (hex / tilemap), bank ($2000-$27FF / four-screen $2800-$2FFF)
    // and sprite overlay; click a tilemap pixel to inspect a background tile.
    for (const btn of this.els.ntViews) {
      btn.addEventListener('click', () => {
        this.ntView = btn.dataset.dbgNtView;
        if (this._isNesGfx(this.lastGfx)) this._renderNametable(this.lastGfx);
        else this._syncNtControls(null);
      });
    }
    for (const btn of this.els.ntBanks) {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        this.ntBank = Number(btn.dataset.dbgNtBank);
        if (this._isNesGfx(this.lastGfx)) this._renderNametable(this.lastGfx);
        else this._syncNtControls(null);
      });
    }
    if (this.els.ntSpritesBtn) {
      this.els.ntSpritesBtn.addEventListener('click', () => {
        this.ntSprites = !this.ntSprites;
        if (this._isNesGfx(this.lastGfx)) this._renderNametable(this.lastGfx);
        else this._syncNtControls(null);
      });
    }
    if (this.els.ntCanvas) {
      this.els.ntCanvas.addEventListener('click', (event) => {
        const gfx = this.lastGfx;
        if (!this._isNesGfx(gfx) || this.ntView !== 'tilemap') return;
        const rect = this.els.ntCanvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const x = Math.floor(((event.clientX - rect.left) / rect.width) * TILEMAP_WIDTH);
        const y = Math.floor(((event.clientY - rect.top) / rect.height) * TILEMAP_HEIGHT);
        this.ntClick = { x, y };
        this._updateNtTileInfo(gfx);
      });
    }

    // NES PPUMASK colour-control switches (Grayscale / Red / Green / Blue emphasis).
    for (const btn of this.els.colorButtons) {
      btn.addEventListener('click', () => this.toggleColorControl(btn.dataset.dbgColor));
    }

    // Game Boy tilemap selector (BG / window map).
    for (const btn of this.els.gbMapButtons) {
      btn.addEventListener('click', () => {
        this.gbMap = btn.dataset.dbgGbMap === 'win' ? 'win' : 'bg';
        if (this.lastGfx && this.lastGfx.kind === 'gb') this._renderGbTilemapView(this.lastGfx);
        else this._syncGbMapControls(null);
      });
    }
  }

  // --- public API ----------------------------------------------------------

  /** Current breakpoint set (copy). */
  getBreakpoints() {
    return new Set(this.breakpoints);
  }

  setBreakpoints(addresses, { notify = false } = {}) {
    this.breakpoints = new Set([...addresses].map(Number).filter((n) => Number.isInteger(n) && n >= 0));
    if (notify) this._notifyBreakpoints();
    this.refresh();
  }

  toggleBreakpoint(address) {
    if (!Number.isInteger(address) || address < 0) return;
    const hadFocus = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.bpToggle === String(address);
    if (this.breakpoints.has(address)) this.breakpoints.delete(address);
    else this.breakpoints.add(address);
    this._notifyBreakpoints();
    this.refresh();
    if (hadFocus) {
      const btn = this.els.disasm.querySelector(`[data-bp-toggle="${address}"]`);
      if (btn) btn.focus({ preventScroll: true });
    }
  }

  removeBreakpoint(address) {
    if (this.breakpoints.delete(address)) {
      this._notifyBreakpoints();
      this.refresh();
    }
  }

  clearBreakpoints({ notify = true } = {}) {
    if (!this.breakpoints.size) return;
    this.breakpoints.clear();
    if (notify) this._notifyBreakpoints();
    this.refresh();
  }

  /** Reset memory window + breakpoints, e.g. after loading a new ROM. */
  resetView({ keepBreakpoints = false } = {}) {
    if (!keepBreakpoints) this.breakpoints.clear();
    this.memoryBase = null;
    this.followPc = true;
    this.lastSnapshot = null;
    this.els.follow.checked = true;
    this.els.memInput.value = '';
    this.els.bpInput.value = '';
    this.els.memInput.removeAttribute('aria-invalid');
    this.els.bpInput.removeAttribute('aria-invalid');
    this.ntClick = null;
  }

  /**
   * Update the run-state pill and the Run / Step buttons.
   * @param {'running'|'paused'|'breakpoint'|'halted'} state
   * @param {string} [detail] e.g. "0142" for breakpoints, "brk"/"halt" for halted
   */
  setStatus(state, detail = '') {
    this._status = { state, detail };
    this.els.panel.dataset.state = state;
    let text = 'PAUSED';
    if (state === 'running') text = 'RUNNING';
    else if (state === 'rewinding') text = 'REWIND';
    else if (state === 'brk') text = detail ? `BRK · ${detail}` : 'BRK';
    else if (state === 'breakpoint') text = detail ? `BREAK · ${detail}` : 'BREAKPOINT';
    else if (state === 'halted') text = detail === 'brk' ? 'BRK' : 'HALTED';
    this.els.statusText.textContent = text;
    this.els.panel.dataset.state = state;
    const halted = state === 'halted';
    // A BRK notice means the CPU hit BRK and keeps running.
    const running = state === 'running' || state === 'brk';
    this.els.runIcon.innerHTML = running ? ICON.pause : ICON.play;
    this.els.runLabel.textContent = running ? 'Pause' : 'Run';
    this.els.run.disabled = halted;
    this.els.step.disabled = halted;
    this.els.run.title = running ? 'Pause (P)' : halted ? 'CPU is halted — reset to run' : 'Run (P)';
  }

  /** Re-render everything from the backend. */
  refresh() {
    this._syncSettingsButton();
    const backend = this.getBackend ? this.getBackend() : null;
    if (!backend || typeof backend.snapshot !== 'function') {
      // No core yet (or the core has no debug API): keep the panel DOM intact
      // so the controls still exist once a debug-capable core is loaded.
      this.els.panel.classList.add('is-unsupported');
      this.els.unsupported.hidden = false;
      return;
    }
    let snap;
    try {
      snap = backend.snapshot();
    } catch {
      return;
    }
    if (!snap || !snap.registers) return;
    this.lastSnapshot = snap;
    this.els.panel.classList.remove('is-unsupported');
    this.els.unsupported.hidden = true;

    const memSize = this._memorySize(backend, snap);
    const digits = addressDigits(memSize);
    // 6502/SM83/Z80 addresses are 16-bit; the PSX R3000A PC is a full 32-bit address.
    const pc = snap.arch === 'mips' ? (snap.registers.PC >>> 0) : (snap.registers.PC & 0xffff);
    const coreName = snap.coreName || 'Core';

    if (this.els.core.textContent !== coreName) this.els.core.textContent = coreName;
    if (this.els.coreMeta.textContent !== coreName) this.els.coreMeta.textContent = coreName;
    this.els.memSize.textContent = memSize >= 0x40000000
      ? `${Math.round(memSize / 0x40000000)} GiB · KUSEG/KSEG0/KSEG1`
      : `${Math.round(memSize / 1024)} KiB`;

    // Memory window: follow PC when it leaves the page, or center on first use.
    if (this.memoryBase === null) {
      this._setMemoryBase(recenterBase(pc, MEM_PAGE, memSize));
    } else if (this.followPc && (pc < this.memoryBase || pc >= this.memoryBase + MEM_PAGE)) {
      this._setMemoryBase(recenterBase(pc, MEM_PAGE, memSize));
    }

    this._renderRegisters(snap, digits);
    this._renderGraphics(backend);
    this._renderDisassembly(backend, snap, pc, memSize);
    this._renderMemory(backend, this.memoryBase, memSize, pc);
    this._renderBreakpoints(backend, memSize);
  }

  // --- persistent debugger settings (Round 47) ------------------------------

  /** Persist the chosen tab per system in localStorage (polycore.v1.debugger). */
  _rememberTabs() {
    saveDebuggerState({
      version: 1,
      tabs: { nes: this.gfxTab, gb: this.gbTab, sms: this.smsTab, psx: this.psxTab },
    }, this.storage);
  }

  _syncSettingsButton() {
    const btn = this.els.resetSettings;
    if (!btn) return;
    const de = typeof this.getLang === 'function' && this.getLang() === 'de';
    const label = de ? 'Debugger-Einstellungen zurücksetzen (Tabs, Systeme, FM)' : 'Reset debugger settings (tabs, systems, FM)';
    if (btn.title !== label) btn.title = label;
    if (btn.getAttribute('aria-label') !== label) btn.setAttribute('aria-label', label);
  }

  /** Reset tabs + systems to defaults, clear the key and reset FM/picker filters via the app. */
  resetSettings() {
    const fresh = resetDebuggerState(this.storage);
    this.gfxTab = fresh.tabs.nes;
    this.gbTab = fresh.tabs.gb;
    this.smsTab = fresh.tabs.sms;
    this.psxTab = fresh.tabs.psx;
    this.actions.onResetSettings?.();
    this._applyGfxTab();
    this._applyGbTab();
    this._applySmsTab();
    this._applyPsxTab();
    this.refresh();
    return fresh;
  }

  // --- PPU graphics views (real NES core) ----------------------------------

  _applyGfxTab() {
    for (const tab of this.els.gfxTabs) {
      const active = tab.dataset.dbgGfxTab === this.gfxTab;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    }
    for (const pane of this.els.gfxPanes) {
      pane.hidden = pane.dataset.dbgGfxPane !== this.gfxTab;
    }
  }

  _applyGbTab() {
    for (const tab of this.els.gbTabsList) {
      const active = tab.dataset.dbgGbTab === this.gbTab;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    }
    for (const pane of this.els.gbPanes) {
      pane.hidden = pane.dataset.dbgGbPane !== this.gbTab;
    }
  }

  _applySmsTab() {
    for (const tab of this.els.smsTabsList) {
      const active = tab.dataset.dbgSmsTab === this.smsTab;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    }
    for (const pane of this.els.smsPanes) {
      pane.hidden = pane.dataset.dbgSmsPane !== this.smsTab;
    }
  }

  _applyPsxTab() {
    for (const tab of this.els.psxTabsList) {
      const active = tab.dataset.dbgPsxTab === this.psxTab;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    }
    for (const pane of this.els.psxPanes) {
      pane.hidden = pane.dataset.dbgPsxPane !== this.psxTab;
    }
  }

  // --- PSX GPU commands / VRAM (Round 33) ----------------------------------

  _renderPsxGte(gte, lang) {
    const langCode = typeof lang === 'string' ? lang : 'en';
    this._renderSmsRows(this.els.psxGte, psxGteRows(gte, langCode));
    if (this.els.psxGteHint) {
      const text = psxGteHint(gte, langCode);
      if (this.els.psxGteHint.textContent !== text) this.els.psxGteHint.textContent = text;
    }
    const renderTable = (el, kind) => {
      if (!el) return;
      const data = psxGteRegisterTable(gte, kind, langCode);
      const head = `<thead><tr>${data.columns.map((col) => `<th scope="col">${esc(col)}</th>`).join('')}</tr></thead>`;
      if (!data.rows) {
        el.innerHTML = `${head}<tbody><tr><td colspan="${data.columns.length}">${esc(data.missing || '')}</td></tr></tbody>`;
        return;
      }
      const body = data.rows.map((row) => {
        const cells = row.cells.map((cell, index) => `<td${index === 0 ? ' class="dbg-psx-gte-index"' : ''}>${esc(cell)}</td>`).join('');
        return `<tr>${cells}</tr>`;
      }).join('');
      el.innerHTML = `${head}<tbody>${body}</tbody>`;
    };
    renderTable(this.els.psxGteData, 'data');
    renderTable(this.els.psxGteControl, 'control');
  }

  _renderPsxTable(el, data) {
    if (!el) return;
    const columns = Array.isArray(data && data.columns) ? data.columns : [];
    const head = `<thead><tr>${columns.map((col) => `<th scope="col">${esc(col)}</th>`).join('')}</tr></thead>`;
    if (!data || !data.rows) {
      el.innerHTML = `${head}<tbody><tr><td colspan="${Math.max(1, columns.length)}">${esc((data && data.missing) || '')}</td></tr></tbody>`;
      return;
    }
    const body = data.rows.map((row) => {
      const cells = (row.cells || []).map((cell, index) => `<td${index === 0 ? ' class="dbg-psx-num"' : ''}>${esc(cell)}</td>`).join('');
      return `<tr${row.active ? ' class="is-active"' : ''}>${cells}</tr>`;
    }).join('');
    el.innerHTML = `${head}<tbody>${body}</tbody>`;
  }

  _emitPsxRewind(action) {
    const raw = this.els.psxRewindFrames ? Number(this.els.psxRewindFrames.value) : NaN;
    const frames = Number.isFinite(raw) ? Math.max(1, Math.min(1800, Math.floor(raw))) : 300;
    this.actions.onRewind?.({ action, frames });
  }

  _renderPsxRewind(rewind, lang) {
    const langCode = typeof lang === 'string' ? lang : 'en';
    const de = langCode === 'de';
    const info = rewind && typeof rewind === 'object' ? rewind : null;
    if (this.els.psxRewindRows) this._renderSmsRows(this.els.psxRewindRows, psxRewindRows(info, langCode));
    if (this.els.psxRewindInfo) {
      const text = psxRewindSummary(info, langCode);
      if (this.els.psxRewindInfo.textContent !== text) this.els.psxRewindInfo.textContent = text;
    }
    const labels = de ? {
      length: 'Rewind-Länge (Frames)',
      meta: 'Standard 300 · Maximum 1800 · 60 fps',
      apply: 'Länge setzen',
      back: '1 s zurückspulen',
      step: '1 Frame zurück',
      forward: '1 s vorlaufen',
      input: 'Rewind-Länge in Frames',
      group: 'PSX-Rewind-Steuerung',
    } : {
      length: 'Rewind length (frames)',
      meta: 'default 300 · max 1800 · 60 fps',
      apply: 'Set length',
      back: 'Rewind 1 s',
      step: '1 frame back',
      forward: 'Forward 1 s',
      input: 'Rewind length in frames',
      group: 'PSX rewind controls',
    };
    const setText = (el, text) => { if (el && el.textContent !== text) el.textContent = text; };
    setText(this.els.psxRewindLength, labels.length);
    setText(this.els.psxRewindMeta, labels.meta);
    setText(this.els.psxRewindApply, labels.apply);
    setText(this.els.psxRewindBack, labels.back);
    setText(this.els.psxRewindStep, labels.step);
    setText(this.els.psxRewindForward, labels.forward);
    if (this.els.psxRewindFrames) this.els.psxRewindFrames.setAttribute('aria-label', labels.input);
    if (this.els.psxRewind) this.els.psxRewind.setAttribute('aria-label', labels.group);
    const supported = !!info && info.available !== false && info.enabled !== false && Number(info.maxFrames || 0) > 0;
    const max = info && Number.isFinite(Number(info.maxFrames)) ? Math.max(1, Math.trunc(Number(info.maxFrames))) : 1800;
    if (this.els.psxRewindFrames) {
      this.els.psxRewindFrames.max = String(max);
      this.els.psxRewindFrames.disabled = !supported;
      if (supported && document.activeElement !== this.els.psxRewindFrames) {
        const fixed = Number(info.fixedFrames);
        const length = Number.isFinite(fixed) && fixed > 0 ? Math.trunc(fixed) : Math.trunc(Number(info.capacity) || 300);
        const text = String(length);
        if (this.els.psxRewindFrames.value !== text) this.els.psxRewindFrames.value = text;
      }
    }
    if (this.els.psxRewindApply) this.els.psxRewindApply.disabled = !supported;
    if (this.els.psxRewindBack) this.els.psxRewindBack.disabled = !(info && info.canRewind === true);
    if (this.els.psxRewindStep) this.els.psxRewindStep.disabled = !(info && info.supportsSingleStep === true && info.canRewind === true);
    if (this.els.psxRewindForward) this.els.psxRewindForward.disabled = !(info && info.canForward === true);
  }

  _renderPsx3d(gpu3d, lang) {
    const langCode = typeof lang === 'string' ? lang : 'en';
    this._renderSmsRows(this.els.psx3d, psx3dRows(gpu3d, langCode));
    if (this.els.psx3dHint) {
      const text = psx3dHint(gpu3d, langCode);
      if (this.els.psx3dHint.textContent !== text) this.els.psx3dHint.textContent = text;
    }
    this._renderPsxTable(this.els.psx3dFrames, psx3dFrameTable(gpu3d, langCode));
    this._renderPsxTable(this.els.psx3dPolys, psx3dPolygonTable(gpu3d, langCode));
    const na = langCode === 'de' ? 'nicht verfügbar' : 'not available';
    if (this.els.psxFrameHash) {
      const core = gpu3d && gpu3d.coreDebug && gpu3d.coreDebug.available === true ? gpu3d.coreDebug : null;
      const hash = core && typeof core.frameHash === 'string' && core.frameHash ? core.frameHash : '';
      const text = hash || na;
      if (this.els.psxFrameHash.textContent !== text) this.els.psxFrameHash.textContent = text;
    }
    this._renderSmsRows(this.els.psxFrameHashInfo, psxFrameHashRows(gpu3d, langCode));
    this._renderPsxTable(this.els.psxCounters, psx3dCounterTable(gpu3d, langCode));
    this._renderPsxTable(this.els.psxHashHistory, psx3dHashHistoryTable(gpu3d, langCode));
    this._renderSmsRows(this.els.psxOt, psx3dOtRows(gpu3d, langCode));
    this._updatePsxHashCompare(langCode);
  }

  _updatePsxHashCompare(lang) {
    if (!this.els.psxHashResult) return;
    const langCode = typeof lang === 'string' ? lang : (typeof this.getLang === 'function' ? this.getLang() : 'en');
    const result = psxHashCompare(this.els.psxHashA ? this.els.psxHashA.value : '', this.els.psxHashB ? this.els.psxHashB.value : '', langCode);
    this.els.psxHashResult.textContent = result.text;
    this.els.psxHashResult.dataset.state = result.state;
    this.els.psxHashResult.classList.toggle('is-equal', result.state === 'equal');
    this.els.psxHashResult.classList.toggle('is-different', result.state === 'different');
    this.els.psxHashResult.classList.toggle('is-invalid', result.state === 'invalid');
  }

  _renderPsxTlb(tlb, lang) {
    const langCode = typeof lang === 'string' ? lang : 'en';
    this._renderSmsRows(this.els.psxTlb, psxTlbRows(tlb, langCode));
    if (this.els.psxTlbHint) {
      const text = psxTlbHint(tlb, langCode);
      if (this.els.psxTlbHint.textContent !== text) this.els.psxTlbHint.textContent = text;
    }
    const regs = psxTlbRegisterRow(tlb, langCode);
    this._renderPsxTable(this.els.psxTlbRegs, {
      columns: regs.columns,
      rows: regs.missing ? null : [{ active: false, cells: regs.values }],
      missing: regs.missing,
    });
    this._renderPsxTable(this.els.psxTlbTable, psxTlbEntryTable(tlb, langCode));
  }

  _renderPsxCache(cache, lang) {
    const langCode = typeof lang === 'string' ? lang : 'en';
    this._renderSmsRows(this.els.psxCache, psxCacheRows(cache, langCode));
    if (this.els.psxCacheHint) {
      const text = psxCacheHint(cache, langCode);
      if (this.els.psxCacheHint.textContent !== text) this.els.psxCacheHint.textContent = text;
    }
    this._renderPsxTable(this.els.psxCacheTags, psxCacheTagTable(cache, langCode));
  }

  _renderPsxVoices(spu, lang) {
    const el = this.els.psxVoices;
    if (!el) return;
    const data = psxSpuVoiceRows(spu, lang);
    const head = `<thead><tr>${data.columns.map((col) => `<th scope="col">${esc(col)}</th>`).join('')}</tr></thead>`;
    if (!data.rows) {
      el.innerHTML = `${head}<tbody><tr><td colspan="${data.columns.length}">${esc(data.missing || '')}</td></tr></tbody>`;
      return;
    }
    const body = data.rows.map((row) => {
      const cells = row.cells.map((cell, index) => `<td${index === 0 ? ' class="dbg-psx-voice-index"' : ''}>${esc(cell)}</td>`).join('');
      return `<tr class="${row.active ? 'is-active' : ''}">${cells}</tr>`;
    }).join('');
    el.innerHTML = `${head}<tbody>${body}</tbody>`;
  }

  _renderPsxCommands(gpu) {
    const render = (el, port) => {
      if (!el) return;
      const rows = psxGpuCommandRows(gpu, port);
      if (rows === null) {
        el.innerHTML = `<p class="dbg-empty-line">GP${port === 'gp1' ? '1' : '0'} command log ${PSX_NOT_AVAILABLE}.</p>`;
        return;
      }
      if (!rows.length) {
        el.innerHTML = `<p class="dbg-empty-line">No GP${port === 'gp1' ? '1' : '0'} commands yet.</p>`;
        return;
      }
      el.innerHTML = rows.map((cmd) => `<div class="dbg-lcd-row dbg-psx-cmd" role="row"><span class="dbg-lcd-name">${esc(cmd.address)}</span><span class="dbg-lcd-value">${esc(cmd.name)}</span><span class="dbg-lcd-desc">${esc(cmd.word)}</span></div>`).join('');
    };
    render(this.els.psxGp0Commands, 'gp0');
    render(this.els.psxGp1Commands, 'gp1');
  }

  _renderPsxMdec(gfx, lang = 'en') {
    const langCode = typeof lang === 'string' ? lang : 'en';
    const mdec = gfx && gfx.mdec && typeof gfx.mdec === 'object' ? gfx.mdec : null;
    this._renderSmsRows(this.els.psxMdec, psxMdecRows(mdec, langCode));
    if (this.els.psxMdecHint) {
      const hint = psxMdecHint(mdec, langCode);
      if (this.els.psxMdecHint.textContent !== hint) this.els.psxMdecHint.textContent = hint;
    }
    const gpu = gfx && gfx.gpu && typeof gfx.gpu === 'object' ? gfx.gpu : null;
    const vram = gpu ? gpu.vram : null;
    const region = mdec && mdec.vramRegion && typeof mdec.vramRegion === 'object' ? mdec.vramRegion : null;
    const picture = region ? psxMdecImage(vram, region) : null;
    if (this.els.psxMdecMeta) {
      const meta = picture
        ? `${picture.width}×${picture.height} halfwords at (${picture.x},${picture.y}) · RGB555 · ${picture.halfwords} halfwords`
        : langCode.toLowerCase().startsWith('de') ? 'VRAM-Ausschnitt nicht verfügbar' : 'VRAM excerpt not available';
      if (this.els.psxMdecMeta.textContent !== meta) this.els.psxMdecMeta.textContent = meta;
    }
    const canvas = this.els.psxMdecCanvas;
    if (!canvas) return;
    const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    if (!picture || !ctx || typeof ctx.createImageData !== 'function' || typeof ctx.putImageData !== 'function') {
      if (ctx && typeof ctx.clearRect === 'function') ctx.clearRect(0, 0, canvas.width || 24, canvas.height || 16);
      return;
    }
    if (canvas.width !== picture.width) canvas.width = picture.width;
    if (canvas.height !== picture.height) canvas.height = picture.height;
    const image = ctx.createImageData(picture.width, picture.height);
    image.data.set(picture.pixels);
    ctx.putImageData(image, 0, 0);
  }

  _renderPsxMemCard(gfx, lang = 'en') {
    const langCode = typeof lang === 'string' ? lang : 'en';
    const mc = gfx && gfx.memoryCard && typeof gfx.memoryCard === 'object' ? gfx.memoryCard : null;
    this._renderSmsRows(this.els.psxMemcard, psxMemCardRows(mc, langCode));
    this._renderPsxTable(this.els.psxMemcardSectors, psxMemCardSectorTable(mc, langCode));
  }

  _renderPsxVram(gfx) {
    const gpu = gfx && gfx.gpu && typeof gfx.gpu === 'object' ? gfx.gpu : null;
    const vram = gpu ? gpu.vram : null;
    const available = isPsxVram(vram);
    const canvas = this.els.psxVramCanvas;
    const mode = this.psxVramMode === 'mask' ? 'mask' : 'color';
    const zoom = this.psxVramZoom === 2 ? 2 : 1;
    for (const btn of this.els.psxVramModeButtons) {
      const active = btn.dataset.dbgPsxVramMode === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    for (const btn of this.els.psxVramZoomButtons) {
      const active = Number(btn.dataset.dbgPsxVramZoom) === zoom;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    if (this.els.psxVramMeta) {
      const meta = available
        ? `1024×512 halfwords · 1 MiB · ${mode === 'mask' ? 'mask bit 15' : 'RGB555 colour'} · zoom ${zoom}×`
        : `VRAM ${PSX_NOT_AVAILABLE}`;
      if (this.els.psxVramMeta.textContent !== meta) this.els.psxVramMeta.textContent = meta;
    }
    if (canvas) {
      canvas.style.width = `${PSX_VRAM_WIDTH * zoom}px`;
      canvas.style.height = `${PSX_VRAM_HEIGHT * zoom}px`;
    }
    if (!available || !canvas) {
      const ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
      if (ctx && typeof ctx.clearRect === 'function') ctx.clearRect(0, 0, PSX_VRAM_WIDTH, PSX_VRAM_HEIGHT);
      this._updatePsxVramReadout();
      return;
    }
    const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    if (!ctx || typeof ctx.createImageData !== 'function' || typeof ctx.putImageData !== 'function') {
      this._updatePsxVramReadout();
      return;
    }
    if (canvas.width !== PSX_VRAM_WIDTH) canvas.width = PSX_VRAM_WIDTH;
    if (canvas.height !== PSX_VRAM_HEIGHT) canvas.height = PSX_VRAM_HEIGHT;
    const image = ctx.createImageData(PSX_VRAM_WIDTH, PSX_VRAM_HEIGHT);
    const data = image.data;
    const maskView = mode === 'mask';
    const total = PSX_VRAM_WIDTH * PSX_VRAM_HEIGHT;
    for (let i = 0, p = 0; i < total; i++, p += 4) {
      const value = vram[i] & 0xffff;
      if (maskView) {
        const set = (value & 0x8000) !== 0;
        data[p] = set ? 255 : 16;
        data[p + 1] = set ? 190 : 20;
        data[p + 2] = set ? 80 : 28;
      } else {
        const r = value & 31;
        const g = (value >>> 5) & 31;
        const b = (value >>> 10) & 31;
        data[p] = (r << 3) | (r >>> 2);
        data[p + 1] = (g << 3) | (g >>> 2);
        data[p + 2] = (b << 3) | (b >>> 2);
      }
      data[p + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    this._updatePsxVramReadout();
  }

  _updatePsxVramReadout() {
    const el = this.els.psxVramReadout;
    if (!el) return;
    const gpu = this.lastGfx && this.lastGfx.kind === 'psx' && this.lastGfx.gpu && typeof this.lastGfx.gpu === 'object'
      ? this.lastGfx.gpu
      : null;
    const vram = gpu ? gpu.vram : null;
    if (!isPsxVram(vram)) {
      const text = `VRAM ${PSX_NOT_AVAILABLE}`;
      if (el.textContent !== text) el.textContent = text;
      return;
    }
    const hover = this.psxVramHover;
    let text;
    if (!hover) {
      text = 'Hover a pixel for its halfword address, raw value and RGB555 value';
    } else {
      const { x, y } = hover;
      text = psxVramReadout(x, y, vram[(y << 10) | x]);
    }
    if (el.textContent !== text) el.textContent = text;
  }

  _onPsxVramPointer(event) {
    const canvas = this.els.psxVramCanvas;
    const gpu = this.lastGfx && this.lastGfx.kind === 'psx' && this.lastGfx.gpu && typeof this.lastGfx.gpu === 'object'
      ? this.lastGfx.gpu
      : null;
    const vram = gpu ? gpu.vram : null;
    if (!canvas || !isPsxVram(vram) || !event || typeof canvas.getBoundingClientRect !== 'function') return;
    const rect = canvas.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return;
    const fx = (event.clientX - rect.left) / rect.width;
    const fy = (event.clientY - rect.top) / rect.height;
    if (fx < 0 || fx >= 1 || fy < 0 || fy >= 1) return;
    const x = Math.min(PSX_VRAM_WIDTH - 1, Math.max(0, Math.floor(fx * PSX_VRAM_WIDTH)));
    const y = Math.min(PSX_VRAM_HEIGHT - 1, Math.max(0, Math.floor(fy * PSX_VRAM_HEIGHT)));
    this.psxVramHover = { x, y };
    this._updatePsxVramReadout();
  }

  _isNesGfx(gfx) {
    return !!gfx && gfx.kind !== 'gb' && gfx.kind !== 'sms' && gfx.kind !== 'psx';
  }

  _renderGraphics(backend) {
    const fn = backend && typeof backend.graphics === 'function' ? backend.graphics : null;
    if (!fn) {
      this.lastGfx = null;
      this.els.graphics.hidden = true;
      return;
    }
    let gfx;
    try {
      gfx = fn();
    } catch {
      gfx = null;
    }
    const isGb = !!gfx && gfx.kind === 'gb';
    const isSms = !!gfx && gfx.kind === 'sms';
    const isPsx = !!gfx && gfx.kind === 'psx';
    const validGb = isGb && gfx.vram && gfx.oam && gfx.registers && gfx.bgCram && gfx.objCram && gfx.dmgColors;
    const validSms = isSms && gfx.vram && gfx.cram && gfx.registers && gfx.z80 && gfx.psg;
    const validPsx = isPsx && gfx.memory && gfx.execution && gfx.cop0 && gfx.program;
    const validNes = this._isNesGfx(gfx) && gfx.nametables && gfx.pattern && gfx.oam && gfx.palette && gfx.paletteRgb;
    if (!validNes) {
      this.nesMapperLoadedId = null;
      this.nesMapperAuto = true;
    }
    if (!validGb && !validSms && !validPsx && !validNes) {
      this.lastGfx = null;
      this.els.graphics.hidden = true;
      return;
    }
    this.lastGfx = gfx;
    this.els.graphics.hidden = false;
    this._canSetMask = !!(backend && typeof backend.setPpuMask === 'function');
    const gfxMeta = isGb
      ? `${gfx.cgb ? 'CGB' : 'DMG'} · LIVE VRAM/OAM`
      : isSms
        ? `${gfx.model === 'gg' ? 'Game Gear' : 'Master System'} · MODE ${gfx.mode} · LIVE VDP`
        : isPsx
          ? 'R3000A · TLB · cache · GTE · GPU · DMA · timers · INTC · SIO · CD-ROM · SPU'
          : `${mirroringLabel(gfx.mirroring)} mirroring · CHR ${gfx.chrRam ? 'RAM' : 'ROM'}`;
    if (this.els.gfxMeta.textContent !== gfxMeta) this.els.gfxMeta.textContent = gfxMeta;
    const gfxTitle = isPsx ? 'PSX System' : 'PPU Graphics';
    if (this.els.gfxTitle && this.els.gfxTitle.textContent !== gfxTitle) this.els.gfxTitle.textContent = gfxTitle;
    if (isGb) {
      this.els.nesTabs.hidden = true;
      this.els.gbTabs.hidden = false;
      this.els.smsTabs.hidden = true;
      this.els.psxTabs.hidden = true;
      for (const pane of this.els.gfxPanes) pane.hidden = true;
      for (const pane of this.els.smsPanes) pane.hidden = true;
      for (const pane of this.els.psxPanes) pane.hidden = true;
      this._renderGbTilemapView(gfx);
      this._renderGbPatterns(gfx);
      this._renderGbOam(gfx);
      this._renderGbPalettes(gfx);
      this._renderGbLcd(gfx);
      this._renderGbSerial(gfx);
      this._renderGbAudio(gfx);
      this._renderGbSystem(gfx);
      this._applyGbTab();
      return;
    }
    if (isSms) {
      this.els.nesTabs.hidden = true;
      this.els.gbTabs.hidden = true;
      this.els.smsTabs.hidden = false;
      this.els.psxTabs.hidden = true;
      for (const pane of this.els.gfxPanes) pane.hidden = true;
      for (const pane of this.els.gbPanes) pane.hidden = true;
      for (const pane of this.els.psxPanes) pane.hidden = true;
      this._renderSmsVram(gfx);
      this._renderSmsPatterns(gfx);
      this._renderSmsCram(gfx);
      this._renderSmsSprites(gfx);
      this._renderSmsRows(this.els.smsVdpNamed, smsVdpNamedRows(gfx));
      this._renderSmsRows(this.els.smsRegisters, smsRegisterRows(gfx));
      this._renderSmsRows(this.els.smsLineIrq, smsLineIrqRows(gfx));
      this._renderSmsRows(this.els.smsScroll, smsScrollRows(gfx));
      this._renderSmsRows(this.els.smsPsg, smsPsgRows(gfx));
      this._renderSmsStereo(gfx);
      this._renderSmsRows(this.els.smsZ80, smsZ80Rows(gfx));
      this._renderSmsRows(this.els.smsSystem, smsSystemRows(gfx));
      this._syncSmsFm(gfx);
      this._applySmsTab();
      return;
    }
    if (isPsx) {
      this.els.nesTabs.hidden = true;
      this.els.gbTabs.hidden = true;
      this.els.smsTabs.hidden = true;
      this.els.psxTabs.hidden = false;
      for (const pane of this.els.gfxPanes) pane.hidden = true;
      for (const pane of this.els.gbPanes) pane.hidden = true;
      for (const pane of this.els.smsPanes) pane.hidden = true;
      this._renderSmsRows(this.els.psxState, psxStateRows(gfx));
      this._renderSmsRows(this.els.psxCop0, psxCop0Rows(gfx));
      const lang = typeof this.getLang === 'function' ? this.getLang() : 'en';
      this._renderSmsRows(this.els.psxGpu, psxGpuStatusRows(gfx.gpu));
      this._renderPsxCommands(gfx.gpu);
      this._renderPsx3d(gfx.gpu3d, lang);
      this._renderSmsRows(this.els.psxDma, psxDmaRows(gfx.dma));
      this._renderSmsRows(this.els.psxTimers, psxTimerRows(gfx.timers, lang));
      this._renderSmsRows(this.els.psxInterrupts, psxInterruptRows(gfx.interrupts, lang));
      this._renderSmsRows(this.els.psxControllerPlan, psxControllerPlanRows(lang));
      this._renderSmsRows(this.els.psxController, psxControllerRows(gfx.controller, lang));
      this._renderPsxMdec(gfx, lang);
      this._renderPsxMemCard(gfx, lang);
      this._renderSmsRows(this.els.psxCdrom, psxCdromRows(gfx.cdrom, lang));
      this._renderSmsRows(this.els.psxCdPath, psxCdDataPathRows(gfx, lang));
      this._renderSmsRows(this.els.psxCdAudio, psxCdAudioRows(gfx, lang));
      this._renderSmsRows(this.els.psxSpu, psxSpuRows(gfx.spu, lang));
      this._renderPsxGte(gfx.gte, lang);
      this._renderPsxTlb(gfx.tlb, lang);
      this._renderPsxCache(gfx.cache, lang);
      this._renderSmsRows(this.els.psxVoiceSummary, psxSpuVoiceRows(gfx.spu, lang).summary);
      this._renderPsxVoices(gfx.spu, lang);
      this._renderSmsRows(this.els.psxMemory, psxMemoryRows(gfx));
      this._renderSmsRows(this.els.psxSystem, psxSystemRows(gfx, lang));
      this._renderPsxRewind(gfx.rewind, lang);
      if (this.psxTab === 'vram') this._renderPsxVram(gfx);
      this._applyPsxTab();
      return;
    }
    this.els.nesTabs.hidden = false;
    this.els.gbTabs.hidden = true;
    this.els.smsTabs.hidden = true;
    this.els.psxTabs.hidden = true;
    for (const pane of this.els.gbPanes) pane.hidden = true;
    for (const pane of this.els.smsPanes) pane.hidden = true;
    for (const pane of this.els.psxPanes) pane.hidden = true;
    this._renderNametable(gfx);
    this._renderPatterns(gfx);
    this._renderOam(gfx);
    this._renderPalette(gfx);
    this._renderMmc5(gfx);
    this._renderNesTiming(gfx);
    this._renderNesSystem(gfx);
    this._renderApuMixer(gfx);
    this._applyGfxTab();
  }

  // --- Sega Master System / Game Gear views --------------------------------

  _pageSmsVram(delta) {
    this.smsVramPage = Math.max(0, Math.min(63, this.smsVramPage + delta));
    if (this.lastGfx && this.lastGfx.kind === 'sms') this._renderSmsVram(this.lastGfx);
  }

  _renderSmsVram(gfx) {
    const vram = gfx.vram || new Uint8Array(0);
    const pages = Math.max(1, Math.ceil(Math.max(vram.length, SMS_VRAM_SIZE) / 256));
    this.smsVramPage = Math.max(0, Math.min(pages - 1, this.smsVramPage));
    const start = this.smsVramPage * 256;
    const end = Math.min(vram.length, start + 256);
    this.els.smsVramMeta.textContent = `16 KiB · $${hex(start, 4)}-$${hex(Math.max(start, end - 1), 4)} · page ${this.smsVramPage + 1}/${pages}`;
    this.els.smsVramPrev.disabled = this.smsVramPage <= 0;
    this.els.smsVramNext.disabled = this.smsVramPage >= pages - 1;
    let html = '';
    for (let base = start; base < end; base += 16) {
      html += `<div class="dbg-hex-row" role="row"><span class="dbg-hex-addr">${hex(base, 4)}</span><span class="dbg-hex-bytes">`;
      for (let i = 0; i < 16 && base + i < end; i++) {
        html += `<span class="dbg-hex-byte">${hex(vram[base + i], 2)}</span>`;
      }
      html += '</span></div>';
    }
    this.els.smsVram.innerHTML = html;
  }

  _renderSmsCram(gfx) {
    const cram = gfx.cram || new Uint8Array(0);
    const groups = smsPaletteGroups(gfx);
    const modelLabel = gfx.model === 'gg' ? '12-bit · 2 bytes/colour' : '6-bit · 1 byte/colour';
    let palettes = '';
    for (const group of groups) {
      let swatches = '';
      for (const entry of group.entries) {
        swatches += `<div class="dbg-sms-swatch" title="${esc(entry.name)} · CRAM $${hex(entry.index, 2)} · ${entry.hex} · ${entry.raw}">`
          + `<span class="dbg-sms-swatch-color" style="background:${entry.hex}"></span>`
          + `<span class="dbg-swatch-code">${esc(entry.name)}</span>`
          + `<span class="dbg-sms-swatch-hex">${entry.hex}</span></div>`;
      }
      palettes += `<section class="dbg-sms-palette-group" data-sms-palette="${group.id}" aria-label="${esc(group.label)}">`
        + `<div class="dbg-sms-palette-head"><span class="dbg-sms-palette-title">${esc(group.label)}</span><span class="dbg-meta">CRAM ${group.range} · ${modelLabel}</span></div>`
        + `<div class="dbg-sms-swatches">${swatches}</div></section>`;
    }
    if (this.els.smsPalettes) this.els.smsPalettes.innerHTML = palettes;
    let html = '';
    for (let base = 0; base < cram.length; base += 16) {
      html += `<div class="dbg-hex-row" role="row"><span class="dbg-hex-addr">${hex(base, 4)}</span><span class="dbg-hex-bytes">`;
      for (let i = 0; i < 16 && base + i < cram.length; i++) {
        html += `<span class="dbg-hex-byte">${hex(cram[base + i], 2)}</span>`;
      }
      html += '</span></div>';
    }
    this.els.smsCram.innerHTML = html;
    this.els.smsCramHint.textContent = gfx.model === 'gg'
      ? 'Game Gear 12-bit CRAM (64 bytes, 2 bytes per colour) · 16 BG + 16 sprite colours'
      : 'Master System 6-bit CRAM (%00BBGGRR) · 16 BG + 16 sprite colours in 64 bytes';
  }

  _renderSmsPatterns(gfx) {
    const info = smsPatternInfo(gfx);
    if (this.els.smsPatternsMeta) this.els.smsPatternsMeta.textContent = info.message;
    for (const btn of this.els.smsPatternPaletteButtons) {
      const active = btn.dataset.dbgSmsPatternPalette === this.smsPatternPalette;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
      btn.disabled = !info.mode4;
    }
    const canvas = this.els.smsPatterns;
    const ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    if (!ctx) return;
    if (info.mode4) {
      const data = renderSmsPatterns(gfx, { palette: this.smsPatternPalette });
      if (data && typeof ctx.createImageData === 'function') {
        const img = ctx.createImageData(SMS_PATTERN_WIDTH, SMS_PATTERN_HEIGHT);
        img.data.set(data);
        ctx.putImageData(img, 0, 0);
      }
    } else if (typeof ctx.clearRect === 'function') {
      ctx.clearRect(0, 0, SMS_PATTERN_WIDTH, SMS_PATTERN_HEIGHT);
      if (typeof ctx.fillRect === 'function') {
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, SMS_PATTERN_WIDTH, SMS_PATTERN_HEIGHT);
      }
    }
    if (this.els.smsPatternsHint) {
      this.els.smsPatternsHint.textContent = info.mode4
        ? `Mode 4 pattern tiles: 512 tiles (8×8, 4 bpp) in a 32×16 grid, decoded from live VRAM with the ${this.smsPatternPalette === 'sprite' ? 'sprite palette (CRAM $10-$1F)' : 'BG palette (CRAM $00-$0F)'}. Bit 7 is the leftmost pixel.`
        : `TMS mode ${info.mode}: patterns are 1 bpp in this mode. The core snapshot has no decoded TMS pattern view, so only Mode 4 is drawn here.`;
    }
  }

  _renderSmsSprites(gfx) {
    const sprites = decodeSmsSprites(gfx);
    this.els.smsSpritesMeta.textContent = `${sprites.length} sprite${sprites.length === 1 ? '' : 's'} · SAT $${hex(gfx.satBase ?? 0, 4)} · Mode ${gfx.mode} · ${gfx.model === 'gg' ? 'Game Gear' : 'Master System'}`;
    let html = '<div class="dbg-oam-row dbg-oam-sms-row dbg-oam-head" role="row"><span>#</span><span>Y</span><span>X</span><span>Tile</span><span>Flags</span><span>Size</span></div>';
    for (const s of sprites) {
      html += `<div class="dbg-oam-row dbg-oam-sms-row${s.visible ? '' : ' is-off'}" role="row" data-sprite="${s.index}">`
        + `<span>${s.index}</span><span>${hex(s.y, 2)}</span><span>${hex(s.x, 2)}</span><span>${hex(s.tile, 2)}</span>`
        + `<span class="dbg-oam-flags">${esc(smsSpriteFlags(s))}</span><span>${s.width}×${s.height}</span></div>`;
    }
    if (!sprites.length) html += '<div class="dbg-oam-row"><span class="dbg-empty-line">No sprites (SAT starts with $D0).</span></div>';
    this.els.smsSprites.innerHTML = html;
  }

  _renderSmsRows(el, rows) {
    el.innerHTML = rows.map(([name, value, desc]) => `<div class="dbg-lcd-row" role="row"><span class="dbg-lcd-name">${esc(name)}</span><span class="dbg-lcd-value">${esc(value)}</span><span class="dbg-lcd-desc">${esc(desc)}</span></div>`).join('');
  }

  /** Round 46: small left/right bars per PSG channel (GG stereo pairs, SMS both equal). */
  _renderSmsStereo(gfx) {
    const el = this.els.smsStereo;
    const noteEl = this.els.smsStereoNote;
    if (!el) return;
    const info = smsPsgStereoMeters(gfx);
    const sideHtml = (side, label) => {
      const route = side.route === null ? '?' : side.route ? 'on' : 'off';
      const hasPct = side.percent !== null && side.percent !== undefined;
      const fill = hasPct ? Math.max(0, Math.min(100, side.percent)) : 0;
      const state = side.route === false ? ' is-off' : (side.active ? ' is-active' : '');
      return `<div class="dbg-sms-stereo-side${state}">`
        + `<span class="dbg-sms-stereo-side-label">${label}</span>`
        + `<span class="dbg-sms-stereo-track" role="meter" aria-label="${label} level" aria-valuemin="0" aria-valuemax="100"${hasPct ? ` aria-valuenow="${fill}"` : ''}><span class="dbg-sms-stereo-fill" style="width:${fill}%"></span></span>`
        + `<span class="dbg-sms-stereo-val">${esc(side.text)}</span>`
        + `<span class="dbg-sms-stereo-route">${route}</span>`
        + `</div>`;
    };
    const head = `<div class="dbg-sms-stereo-head"><span class="dbg-sms-stereo-name">PSG</span><span class="dbg-sms-stereo-model">${info.model === 'gg' ? 'Game Gear stereo · L/R per channel' : 'Master System mono · L = R'}</span></div>`;
    const rows = info.channels.map((ch) => `<div class="dbg-sms-stereo-ch" data-channel="${ch.channel}">`
      + `<span class="dbg-sms-stereo-name">${esc(ch.label)}</span>`
      + `<div class="dbg-sms-stereo-pairs">${sideHtml(ch.left, 'L')}${sideHtml(ch.right, 'R')}</div>`
      + `</div>`).join('');
    el.dataset.model = info.model;
    el.innerHTML = head + rows;
    if (noteEl) noteEl.textContent = info.note;
  }

  /** Round 46: sync the SMS FM switch, state line and model-value hint. */
  _syncSmsFm(gfx) {
    const toggle = this.els.smsFmToggle;
    const stateEl = this.els.smsFmState;
    const hintEl = this.els.smsFmHint;
    const fm = gfx && gfx.fm && typeof gfx.fm === 'object' ? gfx.fm : null;
    const isGg = !!(gfx && gfx.model === 'gg');
    const enabled = !!(fm && fm.enabled === true);
    if (toggle) {
      toggle.disabled = isGg;
      toggle.checked = enabled && !isGg;
    }
    const model = fm && fm.model && typeof fm.model === 'object' ? fm.model : {};
    const tStates = Number.isFinite(Number(model.tStatesPerUpdate)) ? Number(model.tStatesPerUpdate) : 72;
    const fmChannels = Number.isFinite(Number(model.channels)) ? Number(model.channels) : 9;
    const voices = Number.isFinite(Number(model.rhythmVoices)) ? Number(model.rhythmVoices) : 5;
    const gain = Number.isFinite(Number(model.mixGain)) ? Number(model.mixGain).toFixed(1) : '1.0';
    if (stateEl) {
      if (!fm) stateEl.textContent = 'FM state not available';
      else if (isGg) stateEl.textContent = 'not available on Game Gear · SMS add-on only';
      else if (!enabled) stateEl.textContent = 'off · default (fmEnabled=false)';
      else stateEl.textContent = `on · FM ${fm.fmOn ? 'on' : 'silent'}${fm.rhythmMode ? ' · rhythm mode' : ''} · audio control $${String((Number(fm.audioControl) || 0) & 3).padStart(2, '0')}${fm.psgMuted ? ' · PSG muted' : ''}`;
    }
    if (hintEl) {
      hintEl.textContent = `YM2413 add-on, ℹ model values, not hardware measurements: ${fmChannels} FM channels (18 operators) + ${voices} rhythm voices, one OPLL update per ${tStates} CPU T-states, output sum / 8192 clamped, FM+PSG mix gain ${gain}; no analog DAC, reconstruction filter or external FM/PSG mixer network. Default off keeps the standard SMS PSG timing. Ports $F0–$F2.`;
    }
  }

  _syncNtControls(gfx) {
    const hasBank2 = !!(gfx && gfx.nametables2);
    if (!hasBank2) this.ntBank = 0;
    for (const btn of this.els.ntViews) {
      const active = btn.dataset.dbgNtView === this.ntView;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    for (const btn of this.els.ntBanks) {
      const bank = Number(btn.dataset.dbgNtBank);
      const active = bank === this.ntBank;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
      if (bank === 1) btn.disabled = !hasBank2;
    }
    if (this.els.ntSpritesBtn) {
      this.els.ntSpritesBtn.classList.toggle('is-active', this.ntSprites);
      this.els.ntSpritesBtn.setAttribute('aria-pressed', String(this.ntSprites));
    }
  }

  _syncGbMapControls(gfx) {
    const regs = gfx ? gfx.registers : null;
    for (const btn of this.els.gbMapButtons) {
      const key = btn.dataset.dbgGbMap === 'win' ? 'win' : 'bg';
      const active = key === this.gbMap;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
      if (regs) {
        const lcdc = regs.lcdc ?? 0;
        const base = key === 'win' ? (lcdc & 0x40 ? 0x9c00 : 0x9800) : (lcdc & 0x08 ? 0x9c00 : 0x9800);
        btn.textContent = `${key === 'win' ? 'WIN' : 'BG'} $${hex(base, 4)}`;
      }
    }
  }

  _renderNametable(gfx) {
    const bank = this.ntBank === 1 && gfx.nametables2 ? 1 : 0;
    const bytes = bank === 1 ? gfx.nametables2 : gfx.nametables;
    const showTilemap = this.ntView === 'tilemap';
    this._syncNtControls(gfx);
    if (this.els.ntBankGroup) this.els.ntBankGroup.hidden = showTilemap;
    if (this.els.ntSpritesGroup) this.els.ntSpritesGroup.hidden = !showTilemap;
    this.els.ntTilemap.hidden = !showTilemap;
    this.els.nt.hidden = showTilemap;
    if (this.els.ntInfo) this.els.ntInfo.hidden = !showTilemap;
    if (this.els.ntTileInfo) this.els.ntTileInfo.hidden = !showTilemap;
    if (showTilemap) {
      this.els.ntMeta.textContent = `256×240 · scroll ${gfx.scrollX ?? 0},${gfx.scrollY ?? 0} · ${mirroringLabel(gfx.mirroring)}`;
      const ctx = this.els.ntCanvas && typeof this.els.ntCanvas.getContext === 'function'
        ? this.els.ntCanvas.getContext('2d')
        : null;
      if (ctx && typeof ctx.createImageData === 'function') {
        const img = ctx.createImageData(TILEMAP_WIDTH, TILEMAP_HEIGHT);
        img.data.set(renderNesScreen(gfx, { sprites: this.ntSprites }));
        ctx.putImageData(img, 0, 0);
      }
      if (this.els.ntInfo) {
        this.els.ntInfo.textContent = `Scroll X ${gfx.scrollX ?? 0} · Y ${gfx.scrollY ?? 0} · ${mirroringLabel(gfx.mirroring)} · BG $${hex(gfx.backgroundTable === 0x1000 ? 0x1000 : 0, 4)} · SPR $${hex(gfx.spriteTable === 0x1000 ? 0x1000 : 0, 4)} · ${gfx.spriteHeight === 16 ? '8×16' : '8×8'} · sprites ${this.ntSprites ? 'on' : 'off'}`;
      }
      this._updateNtTileInfo(gfx);
      return;
    }
    this.els.ntMeta.textContent = bank === 1
      ? '2 KB · $2800-$2FFF · four-screen bank'
      : '2 KB · $2000-$27FF';
    const baseAddr = bank === 1 ? 0x2800 : 0x2000;
    let html = '';
    for (let base = 0; base < bytes.length; base += 16) {
      html += `<div class="dbg-hex-row" role="row"><span class="dbg-hex-addr">${hex(baseAddr + base, 4)}</span><span class="dbg-hex-bytes">`;
      for (let i = 0; i < 16 && base + i < bytes.length; i++) {
        html += `<span class="dbg-hex-byte">${hex(bytes[base + i], 2)}</span>`;
      }
      html += '</span></div>';
    }
    this.els.nt.innerHTML = html;
  }

  _updateNtTileInfo(gfx) {
    const el = this.els.ntTileInfo;
    if (!el) return;
    if (!this.ntClick) {
      el.textContent = 'Click a tile to inspect its index, palette and attributes.';
      return;
    }
    const t = nesTileAt(gfx, this.ntClick.x, this.ntClick.y);
    el.textContent = `Tile $${hex(t.tile, 2)} · Palette ${t.palette} · Attr $${hex(t.attr, 2)} · NT${t.nametable} → bank ${t.physicalBank} · tile ${t.col},${t.row}`;
  }

  // --- Game Boy / Game Boy Color graphics views ----------------------------

  _renderGbTilemapView(gfx) {
    const map = this.gbMap === 'win' ? 'win' : 'bg';
    const lcdc = gfx.registers.lcdc ?? 0;
    this._syncGbMapControls(gfx);
    const bgBase = lcdc & 0x08 ? 0x9c00 : 0x9800;
    const winBase = lcdc & 0x40 ? 0x9c00 : 0x9800;
    this.els.gbTilemapMeta.textContent = `32×32 · BG $${hex(bgBase, 4)} · WIN $${hex(winBase, 4)}`;
    const ctx = this.els.gbTilemapCanvas && typeof this.els.gbTilemapCanvas.getContext === 'function'
      ? this.els.gbTilemapCanvas.getContext('2d')
      : null;
    if (ctx && typeof ctx.createImageData === 'function') {
      const img = ctx.createImageData(GB_TILEMAP_WIDTH, GB_TILEMAP_HEIGHT);
      img.data.set(renderGbTilemap(gfx, { map, overlay: true }));
      ctx.putImageData(img, 0, 0);
    }
    const r = gfx.registers;
    const window = lcdc & 0x20 ? `X ${r.wx} Y ${r.wy}` : 'off';
    this.els.gbTilemapInfo.textContent = `Scroll X ${r.scx} · Y ${r.scy} · Window ${window} · ${lcdc & 0x10 ? '$8000' : '$8800'} tiles${gfx.cgb ? ' · CGB attributes' : ''} · ${map === 'win' ? 'window' : 'background'} map`;
  }

  _renderGbPatterns(gfx) {
    if (this.els.gbPatternHint) {
      this.els.gbPatternHint.textContent = gfx.cgb
        ? 'VRAM bank 0 · 256 tiles per table · CGB BG palette 0 colours'
        : 'VRAM bank 0 · 256 tiles per table · DMG BGP colours';
    }
    const tables = ['8000', '8800'];
    for (let i = 0; i < tables.length; i++) {
      const canvas = this.els.gbPatternCanvases[i];
      const ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
      if (ctx && typeof ctx.createImageData === 'function') {
        const img = ctx.createImageData(GB_PATTERN_SIZE, GB_PATTERN_SIZE);
        img.data.set(renderGbPatterns(gfx, { table: tables[i] }));
        ctx.putImageData(img, 0, 0);
      }
    }
  }

  _renderGbOam(gfx) {
    const lcdc = gfx.registers.lcdc ?? 0;
    const sprites = decodeGbOam(gfx.oam, lcdc, gfx.cgb);
    this.els.gbOamMeta.textContent = `${lcdc & 0x04 ? '8×16' : '8×8'} sprites · 40 entries`;
    let html = '<div class="dbg-oam-row dbg-oam-gb-row dbg-oam-head" role="row"><span>#</span><span>Y</span><span>X</span><span>Tile</span><span>Flags</span><span>Size</span></div>';
    for (const s of sprites) {
      const flags = gbSpriteFlags(s, gfx.cgb);
      const size = s.size === 16 ? '8×16' : '8×8';
      html += `<div class="dbg-oam-row dbg-oam-gb-row${s.visible ? '' : ' is-off'}" role="row" data-sprite="${s.index}">`
        + `<span class="dbg-oam-idx">${hex(s.index, 2)}</span>`
        + `<span>${hex(s.y, 2)}</span><span>${hex(s.x, 2)}</span><span>${hex(s.tile, 2)}</span>`
        + `<span class="dbg-oam-flags" title="P = palette, B = VRAM bank (CGB), H/V = flip, BG = behind background">${flags}</span>`
        + `<span>${size}</span></div>`;
    }
    this.els.gbOam.innerHTML = html;
  }

  _renderGbPalettes(gfx) {
    if (!gfx.cgb) {
      const rows = [
        ['BGP', gfx.registers.bgp ?? 0],
        ['OBP0', gfx.registers.obp0 ?? 0],
        ['OBP1', gfx.registers.obp1 ?? 0],
      ];
      this.els.gbPalettes.innerHTML = rows.map(([name, value]) => {
        const cells = [0, 1, 2, 3].map((ci) => {
          const shade = (value >> (ci * 2)) & 3;
          const rgb = gfx.dmgColors[shade] ?? [0, 0, 0];
          const css = `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
          return `<div class="dbg-swatch" title="${name} colour ${ci} → shade ${shade} · ${css}">`
            + `<span class="dbg-swatch-color" style="background:${css}"></span>`
            + `<span class="dbg-swatch-code">S${shade}</span></div>`;
        }).join('');
        return `<div class="dbg-palette-row"><span class="dbg-palette-name dbg-palette-name-wide">${name} $${hex(value, 2)}</span><div class="dbg-swatches">${cells}</div></div>`;
      }).join('');
      this.els.gbPaletteHint.textContent = 'Colour index 0–3 → DMG shade 0–3 (S0 lightest … S3 darkest); BGP for BG/window, OBP0/OBP1 for sprites.';
      return;
    }
    const column = (kind, title) => {
      let rows = '';
      for (let p = 0; p < 8; p++) {
        const colors = gbPaletteColors(gfx, kind, p);
        const cells = colors.map((rgb, ci) => {
          const cram = kind === 'obj' ? gfx.objCram : gfx.bgCram;
          const base = p * 8 + ci * 2;
          const raw = ((cram[base] ?? 0) | ((cram[base + 1] ?? 0) << 8)) & 0x7fff;
          const css = `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
          return `<div class="dbg-swatch" title="${title} palette ${p} colour ${ci} · RGB555 $${hex(raw, 4)} · ${css}">`
            + `<span class="dbg-swatch-color" style="background:${css}"></span>`
            + `<span class="dbg-swatch-code">${hex(raw, 4)}</span></div>`;
        }).join('');
        rows += `<div class="dbg-palette-row"><span class="dbg-palette-name">P${p}</span><div class="dbg-swatches">${cells}</div></div>`;
      }
      return `<div class="dbg-palette-col"><h4>${title} palettes 0–7</h4><div>${rows}</div></div>`;
    };
    this.els.gbPalettes.innerHTML = `<div class="dbg-palettes dbg-palettes-cgb">${column('bg', 'Background')}${column('obj', 'Sprites')}</div>`;
    this.els.gbPaletteHint.textContent = 'CGB palette RAM: 8 BG + 8 OBJ palettes × 4 colours; code = RGB555 hex.';
  }

  _renderGbLcd(gfx) {
    const r = gfx.registers;
    const lcdc = decodeLcdc(r.lcdc);
    const stat = decodeStat(r.stat);
    const lcdcParts = [
      lcdc.lcdOn ? 'LCD on' : 'LCD off',
      lcdc.bgOn ? 'BG on' : 'BG off',
      lcdc.spritesOn ? 'OBJ on' : 'OBJ off',
      lcdc.windowEnable ? 'WIN on' : 'WIN off',
      `tiles $${lcdc.tileData === 0x8000 ? '8000' : '8800'}`,
      `BG $${hex(lcdc.bgMap, 4)}`,
      `WIN $${hex(lcdc.windowMap, 4)}`,
      `OBJ ${lcdc.spriteHeight}px`,
    ];
    const statParts = [`mode ${stat.mode}`, stat.lycEqual ? 'LY=LYC' : 'LY≠LYC'];
    const irq = [];
    if (stat.hblankIrq) irq.push('HBlank');
    if (stat.vblankIrq) irq.push('VBlank');
    if (stat.oamIrq) irq.push('OAM');
    if (stat.lycIrq) irq.push('LYC');
    if (irq.length) statParts.push(`IRQ ${irq.join('+')}`);
    const rows = [
      ['LCDC', `$${hex(r.lcdc, 2)}`, lcdcParts.join(' · ')],
      ['STAT', `$${hex(r.stat, 2)}`, statParts.join(' · ')],
      ['LY', `$${hex(r.ly, 2)}`, `scanline ${r.ly} (0–153)`],
      ['LYC', `$${hex(r.lyc, 2)}`, stat.lycEqual ? 'LY = LYC' : 'LY ≠ LYC'],
      ['SCX / SCY', `$${hex(r.scx, 2)} / $${hex(r.scy, 2)}`, `scroll X ${r.scx} · Y ${r.scy}`],
      ['WX / WY', `$${hex(r.wx, 2)} / $${hex(r.wy, 2)}`, `window X ${r.wx} (screen ${Math.max(0, r.wx - 7)}) · Y ${r.wy}`],
    ];
    if (gfx.cgb) {
      rows.push(['VBK / OPRI', `$0${r.vbk & 1} / $${hex(r.opri, 2)}`, `VRAM bank ${r.vbk & 1} · OBJ priority ${r.opri & 1 ? 'CGB' : 'DMG'}`]);
      rows.push(['BCPS / OCPS', `$${hex(r.bcps, 2)} / $${hex(r.ocps, 2)}`, `BG idx ${r.bcps & 0x3f}${r.bcps & 0x80 ? ' auto' : ''} · OBJ idx ${r.ocps & 0x3f}${r.ocps & 0x80 ? ' auto' : ''}`]);
    }
    rows.push(...gbPpuTimingRows(gfx));
    this.els.gbLcd.innerHTML = rows.map(([name, value, desc]) => `<div class="dbg-lcd-row" role="row"><span class="dbg-lcd-name">${name}</span><span class="dbg-lcd-value">${value}</span><span class="dbg-lcd-desc">${desc}</span></div>`).join('');
  }

  _renderGbSerial(gfx) {
    if (!this.els.gbSerial) return;
    this.els.gbSerial.innerHTML = gbSerialRows(gfx.serial).map(([name, value, desc]) => `<div class="dbg-lcd-row" role="row"><span class="dbg-lcd-name">${name}</span><span class="dbg-lcd-value">${value}</span><span class="dbg-lcd-desc">${desc}</span></div>`).join('');
  }

  _renderGbAudio(gfx) {
    if (!this.els.gbAudio) return;
    this.els.gbAudio.innerHTML = gbAudioRows(gfx.audio, gfx).map(([name, value, desc]) => `<div class="dbg-lcd-row" role="row"><span class="dbg-lcd-name">${name}</span><span class="dbg-lcd-value">${value}</span><span class="dbg-lcd-desc">${desc}</span></div>`).join('');
  }

  _renderGbSystem(gfx) {
    if (!this.els.gbSystem) return;
    this.els.gbSystem.innerHTML = gbSystemRows(gfx).map(([name, value, desc]) => `<div class="dbg-lcd-row" role="row"><span class="dbg-lcd-name">${name}</span><span class="dbg-lcd-value">${value}</span><span class="dbg-lcd-desc">${desc}</span></div>`).join('');
    const cam = gfx && gfx.camera;
    const image = cam && cam.present ? cam.image : null;
    if (this.els.gbCameraWrap) this.els.gbCameraWrap.hidden = !image;
    const canvas = this.els.gbCamera;
    if (image && canvas && typeof canvas.getContext === 'function') {
      const ctx = canvas.getContext('2d');
      if (ctx && typeof ctx.createImageData === 'function') {
        const width = canvas.width || 128;
        const height = canvas.height || 112;
        const img = ctx.createImageData(width, height);
        img.data.set(gbCameraPixels(image, width, height));
        ctx.putImageData(img, 0, 0);
      }
    }
  }

  _renderPatterns(gfx) {
    const colors = backgroundPaletteColors(gfx.palette);
    const outputPalette = nesOutputPalette(gfx.paletteRgb, gfx.mask ?? 0, gfx.region ?? 'ntsc');
    for (const bank of [0, 1]) {
      const canvas = this.els.patternCanvases[bank];
      const ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
      if (ctx && typeof ctx.createImageData === 'function') {
        const img = ctx.createImageData(PATTERN_SIZE, PATTERN_SIZE);
        img.data.set(renderPatternTable(gfx.pattern, bank, colors, outputPalette));
        ctx.putImageData(img, 0, 0);
      }
      const tags = [];
      if ((gfx.backgroundTable ?? 0) === bank * 0x1000) tags.push('BG');
      if ((gfx.spriteTable ?? 0) === bank * 0x1000) tags.push('SPR');
      if (this.els.patternTags[bank]) this.els.patternTags[bank].textContent = tags.length ? tags.join(' + ') : 'unused';
    }
  }

  _renderOam(gfx) {
    const sprites = decodeOam(gfx.oam);
    this.els.oamMeta.textContent = `${gfx.spriteHeight === 16 ? '8×16' : '8×8'} sprites · 64 entries`;
    let html = '<div class="dbg-oam-row dbg-oam-head" role="row"><span>#</span><span>X</span><span>Y</span><span>Tile</span><span>Attr</span><span>Flags</span></div>';
    for (const s of sprites) {
      const flags = [`P${s.palette}`];
      if (s.flipH) flags.push('H');
      if (s.flipV) flags.push('V');
      if (s.priority) flags.push('BG');
      html += `<div class="dbg-oam-row${s.visible ? '' : ' is-off'}" role="row" data-sprite="${s.index}">`
        + `<span class="dbg-oam-idx">${hex(s.index, 2)}</span>`
        + `<span>${hex(s.x, 2)}</span><span>${hex(s.y, 2)}</span><span>${hex(s.tile, 2)}</span><span>${hex(s.attr, 2)}</span>`
        + `<span class="dbg-oam-flags" title="P = palette, H = flip horizontal, V = flip vertical, BG = behind background">${flags.join(' ')}</span></div>`;
    }
    this.els.oam.innerHTML = html;
  }

  _renderMmc5(gfx) {
    if (!this.els.mmc5Rows) return;
    const mc = gfx.mmc5 || null;
    this.els.mmc5Rows.innerHTML = mmc5SummaryRows(mc).map(([name, value, desc]) => `<div class="dbg-lcd-row" role="row"><span class="dbg-lcd-name">${esc(name)}</span><span class="dbg-lcd-value">${esc(value)}</span><span class="dbg-lcd-desc">${esc(desc)}</span></div>`).join('');
    if (!mc) {
      this.mmc5ExramPage = 0;
      if (this.els.mmc5Exram) this.els.mmc5Exram.innerHTML = '';
      if (this.els.mmc5ExramMeta) this.els.mmc5ExramMeta.textContent = 'No MMC5 cartridge loaded';
      if (this.els.mmc5ExramPrev) this.els.mmc5ExramPrev.disabled = true;
      if (this.els.mmc5ExramNext) this.els.mmc5ExramNext.disabled = true;
      return;
    }
    const page = mmc5ExramPageData(mc.exram, this.mmc5ExramPage);
    if (this.els.mmc5ExramPrev) this.els.mmc5ExramPrev.disabled = page.page <= 0;
    if (this.els.mmc5ExramNext) this.els.mmc5ExramNext.disabled = page.page >= page.pages - 1;
    if (this.els.mmc5ExramMeta) {
      const end = Math.max(page.start, page.end - 1);
      this.els.mmc5ExramMeta.textContent = `1 KiB ExRAM · $5C00-$5FFF · page ${page.page + 1}/${page.pages} · $${hex(page.start, 4)}-$${hex(end, 4)}`;
    }
    if (this.els.mmc5Exram) {
      let html = '';
      for (const row of page.rows) {
        html += `<div class="dbg-hex-row" role="row"><span class="dbg-hex-addr">${hex(row.address, 4)}</span><span class="dbg-hex-bytes">`;
        for (const byte of row.bytes) html += `<span class="dbg-hex-byte">${hex(byte, 2)}</span>`;
        html += '</span></div>';
      }
      this.els.mmc5Exram.innerHTML = html;
    }
  }

  _renderNesTiming(gfx) {
    const rowsHtml = (rows) => rows.map(([name, value, desc]) =>
      `<div class="dbg-lcd-row" role="row"><span class="dbg-lcd-name">${esc(name)}</span><span class="dbg-lcd-value">${esc(value)}</span><span class="dbg-lcd-desc">${esc(desc)}</span></div>`).join('');
    const timing = gfx && gfx.timing && typeof gfx.timing === 'object' ? gfx.timing : null;
    if (this.els.nesTiming) this.els.nesTiming.innerHTML = rowsHtml(nesTimingRows(timing));
    if (this.els.nesSprite0) this.els.nesSprite0.innerHTML = rowsHtml(nesSprite0Rows(timing && timing.sprite0));
  }

  _renderNesSystem(gfx) {
    if (!this.els.nesSystem) return;
    this.els.nesSystem.innerHTML = nesSystemRows(gfx).map(([name, value, desc]) =>
      `<div class="dbg-lcd-row" role="row"><span class="dbg-lcd-name">${esc(name)}</span><span class="dbg-lcd-value">${esc(value)}</span><span class="dbg-lcd-desc">${esc(desc)}</span></div>`).join('');
    const mapper = gfx && gfx.mapper && typeof gfx.mapper === 'object' ? gfx.mapper : null;
    const loadedId = mapper && Number.isInteger(mapper.id) ? mapper.id : null;
    if (this.nesMapperLoadedId !== loadedId) {
      this.nesMapperLoadedId = loadedId;
      this.nesMapperAuto = true;
    }
    const input = this.els.nesMapperInput;
    if (this.nesMapperAuto && input && loadedId !== null) {
      const text = String(loadedId);
      if (input.value !== text) input.value = text;
      this.nesMapperId = text;
    }
    if (this.els.nesMapperLookup) {
      const requested = input ? input.value : this.nesMapperId;
      this.els.nesMapperLookup.innerHTML = nesMapperLookupRows(gfx, requested).map(([name, value, desc]) =>
        `<div class="dbg-lcd-row" role="row"><span class="dbg-lcd-name">${esc(name)}</span><span class="dbg-lcd-value">${esc(value)}</span><span class="dbg-lcd-desc">${esc(desc)}</span></div>`).join('');
    }
  }

  _renderApuMixer(gfx) {
    if (this.els.apuIrq) {
      this.els.apuIrq.innerHTML = apuIrqRows(gfx && gfx.apuMixer).map(([name, value, desc]) =>
        `<div class="dbg-lcd-row" role="row"><span class="dbg-lcd-name">${esc(name)}</span><span class="dbg-lcd-value">${esc(value)}</span><span class="dbg-lcd-desc">${esc(desc)}</span></div>`).join('');
    }
    const host = this.els.apuMixer;
    if (!host) return;
    const summary = apuMixerSummary(gfx.apuMixer);
    if (this.els.apuMixerMeta) {
      this.els.apuMixerMeta.textContent = summary.frames > 0
        ? `${summary.frames}/${summary.window} frames · channel peaks (0–100 %)`
        : 'No frame history yet · run a frame to sample the APU';
    }
    if (!summary.rows.length) {
      host.innerHTML = '<div class="dbg-apu-empty">No APU mixer data yet.</div>';
      return;
    }
    let html = '';
    for (const row of summary.rows) {
      let bars = '';
      for (let i = 0; i < row.levels.length; i++) {
        const pct = apuLevelPercent(row.id, row.levels[i]);
        bars += `<span class="dbg-apu-bar" data-dbg-apu-bar="${i}" style="height:${Math.max(2, pct)}%" title="${esc(row.label)} · frame ${i + 1}/${row.levels.length} · ${pct}%"></span>`;
      }
      html += `<div class="dbg-apu-row" role="row" data-dbg-apu-channel="${row.id}">`
        + `<span class="dbg-apu-name">${esc(row.label)}</span>`
        + `<span class="dbg-apu-bars" aria-label="${esc(row.label)} levels of the last ${row.levels.length} frames">${bars}</span>`
        + `<span class="dbg-apu-value">${row.lastPct}%<span class="dbg-apu-peak">peak ${row.peakPct}%</span></span>`
        + '</div>';
    }
    host.innerHTML = html;
  }

  /** Toggle one PPUMASK colour-control bit in the live core via the adapter. */
  toggleColorControl(kind) {
    const gfx = this.lastGfx;
    if (!this._isNesGfx(gfx)) return false;
    const backend = this.getBackend ? this.getBackend() : null;
    if (!backend || typeof backend.setPpuMask !== 'function') return false;
    const bit = nesColorBit(kind, gfx.region ?? 'ntsc');
    if (!bit) return false;
    const mask = gfx.mask ?? 0;
    const ok = backend.setPpuMask((mask ^ bit) & 0xff);
    if (ok) this.refresh();
    return !!ok;
  }

  _renderPalette(gfx) {
    const mask = gfx.mask ?? 0;
    const region = gfx.region ?? 'ntsc';
    const control = nesColorControl(mask, region);
    const active = [];
    if (control.red) active.push('red');
    if (control.green) active.push('green');
    if (control.blue) active.push('blue');
    if (control.grayscale) active.push('grayscale');
    if (this.els.colorMeta) {
      const regionLabel = region === 'pal' ? 'PAL' : region === 'dendy' ? 'Dendy' : 'NTSC';
      this.els.colorMeta.textContent = `PPUMASK $${hex(mask, 2)} · ${regionLabel}${control.palSwap ? ' (red/green swap)' : ''} · ${active.length ? active.join(' + ') : 'no colour control'}`;
    }
    for (const btn of this.els.colorButtons) {
      const kind = btn.dataset.dbgColor;
      const on = kind === 'gray' ? control.grayscale : !!control[kind];
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
      btn.disabled = !this._canSetMask;
    }
    const swatch = (index, label) => {
      const { nes, r, g, b } = paletteSwatch(gfx.palette, index, gfx.paletteRgb, { mask, region });
      const rgb = `rgb(${r}, ${g}, ${b})`;
      return `<div class="dbg-swatch" title="${label} · NES colour ${hex(nes, 2)} · ${rgb}">`
        + `<span class="dbg-swatch-color" style="background:${rgb}"></span>`
        + `<span class="dbg-swatch-code">${hex(nes, 2)}</span></div>`;
    };
    const rows = (base, prefix) => [0, 1, 2, 3].map((p) => {
      const cells = [0, 1, 2, 3].map((c) => swatch(base + p * 4 + c, `${prefix === 'BG' ? 'Background' : 'Sprite'} palette ${p} · colour ${c}`)).join('');
      return `<div class="dbg-palette-row"><span class="dbg-palette-name">${prefix} ${p}</span><div class="dbg-swatches">${cells}</div></div>`;
    }).join('');
    this.els.palBg.innerHTML = rows(0x00, 'BG');
    this.els.palSp.innerHTML = rows(0x10, 'SPR');
  }

  // --- internals -----------------------------------------------------------

  _memorySize(backend = null, snap = this.lastSnapshot) {
    if (snap && Number.isFinite(snap.memorySize)) return snap.memorySize;
    const b = backend || (this.getBackend ? this.getBackend() : null);
    try {
      const size = b && typeof b.memorySize === 'function' ? b.memorySize() : null;
      if (Number.isFinite(size) && size > 0) return size;
    } catch {
      // ignore
    }
    return 0x10000;
  }

  _notifyBreakpoints() {
    this.onBreakpointsChange?.(new Set(this.breakpoints));
  }

  _setMemoryBase(base, { force = false } = {}) {
    this.memoryBase = clampMemoryBase(base, MEM_PAGE, this._memorySize());
    if (force || document.activeElement !== this.els.memInput) {
      this.els.memInput.value = hex(this.memoryBase, addressDigits(this._memorySize()));
      this.els.memInput.removeAttribute('aria-invalid');
    }
  }

  _pageMemory(direction) {
    if (this.memoryBase === null) return;
    this.followPc = false;
    this.els.follow.checked = false;
    this._setMemoryBase(this.memoryBase + direction * MEM_PAGE, { force: true });
    this.refresh();
  }

  jumpToMemoryInput() {
    const memSize = this._memorySize();
    const value = parseAddress(this.els.memInput.value, { memorySize: memSize });
    if (value === null) {
      this.els.memInput.setAttribute('aria-invalid', 'true');
      this.els.memInput.focus();
      return false;
    }
    this.els.memInput.removeAttribute('aria-invalid');
    this.followPc = false;
    this.els.follow.checked = false;
    this._setMemoryBase(alignDown(value, 16), { force: true });
    this.refresh();
    return true;
  }

  addBreakpointFromInput() {
    const memSize = this._memorySize();
    const value = parseAddress(this.els.bpInput.value, { memorySize: memSize });
    if (value === null) {
      this.els.bpInput.setAttribute('aria-invalid', 'true');
      this.els.bpInput.focus();
      return false;
    }
    this.els.bpInput.removeAttribute('aria-invalid');
    this.breakpoints.add(value);
    this.els.bpInput.value = '';
    this._notifyBreakpoints();
    this.refresh();
    return true;
  }

  _renderRegisters(snap, digits) {
    const r = snap.registers;
    // 6502 snapshots (real NES core) carry A/X/Y/P/SP/PC; SM83 (Game Boy),
    // Z80 (SMS/GG) and Mock-8 carry A/B/C/D/E/H/L/F + PC/SP and pairs.
    const arch = snap.arch === '6502' ? '6502'
      : snap.arch === 'sm83' ? 'sm83'
        : snap.arch === 'z80' ? 'z80'
          : snap.arch === 'mips' ? 'mips' : 'mock';
    let html = '';
    if (arch === 'mips') {
      // Round 32: PSX R3000A shows the 32 GPRs plus PC/HI/LO as 8-digit hex;
      // values the core does not provide read "not available".
      for (const cell of psxRegisterCells(snap)) {
        const value = cell.value === null ? 'not available' : hex(cell.value, 8);
        html += `<div class="dbg-reg${cell.wide ? ' dbg-reg-wide' : ''}${cell.pc ? ' dbg-reg-pc' : ''}"><span class="dbg-reg-name">${esc(cell.name)}</span><span class="dbg-reg-value">${value}</span></div>`;
      }
    } else if (arch === '6502') {
      for (const name of ['A', 'X', 'Y', 'P']) {
        html += `<div class="dbg-reg"><span class="dbg-reg-name">${name}</span><span class="dbg-reg-value">${hex(r[name] ?? 0, 2)}</span></div>`;
      }
      html += `<div class="dbg-reg dbg-reg-wide dbg-reg-pc"><span class="dbg-reg-name">PC</span><span class="dbg-reg-value">${hex(r.PC ?? 0, digits)}</span></div>`;
      html += `<div class="dbg-reg dbg-reg-wide"><span class="dbg-reg-name">SP</span><span class="dbg-reg-value">${hex(r.SP ?? 0, 2)}</span></div>`;
    } else {
      for (const name of REG_ORDER) {
        html += `<div class="dbg-reg"><span class="dbg-reg-name">${name}</span><span class="dbg-reg-value">${hex(r[name] ?? 0, 2)}</span></div>`;
      }
      html += `<div class="dbg-reg dbg-reg-wide dbg-reg-pc"><span class="dbg-reg-name">PC</span><span class="dbg-reg-value">${hex(r.PC ?? 0, digits)}</span></div>`;
      html += `<div class="dbg-reg dbg-reg-wide"><span class="dbg-reg-name">SP</span><span class="dbg-reg-value">${hex(r.SP ?? 0, digits)}</span></div>`;
    }
    this.els.regs.innerHTML = html;
    this.els.regs.classList.toggle('dbg-regs-mips', arch === 'mips');
    const subrow = this.els.flags.closest('.dbg-subrow');
    if (subrow) subrow.hidden = arch === 'mips';
    if (arch === 'mips') {
      // R3000A snapshots have no condition flags or register pairs; hide the
      // 6502/SM83/Z80 sub-row and show Ticks/Instr/Absolute counters (Absolute
      // is "not available" because the PSX core has no cycleBase).
      this.els.flags.innerHTML = '';
      this.els.pairs.innerHTML = '';
      this.els.pairs.hidden = true;
      const counters = psxCycleCounters(snap).map((counter) => `<div class="dbg-counter" data-cycle-counter="${esc(counter.id)}"><span class="dbg-counter-label" title="${esc(counter.title)}">${esc(counter.label)}</span><span class="dbg-counter-value">${counter.value === null ? 'not available' : formatCount(counter.value)}</span></div>`).join('');
      this.els.counters.innerHTML = `
      <div class="dbg-counter"><span class="dbg-counter-label">Frame</span><span class="dbg-counter-value">${String(snap.frames ?? 0).padStart(6, '0')}</span></div>
      ${counters}`;
      return;
    }

    const f = snap.flags || {};
    const flagDefs = arch === '6502'
      ? [['n', 'Negative'], ['v', 'Overflow'], ['d', 'Decimal'], ['i', 'IRQ disable'], ['z', 'Zero'], ['c', 'Carry']]
      : arch === 'sm83'
        ? [['z', 'Zero'], ['n', 'Subtract'], ['h', 'Half carry'], ['c', 'Carry']]
        : arch === 'z80'
          ? [['s', 'Sign'], ['z', 'Zero'], ['h', 'Half carry'], ['pv', 'Parity/Overflow'], ['n', 'Subtract'], ['c', 'Carry']]
          : [['z', 'Zero'], ['n', 'Negative'], ['c', 'Carry']];
    const flagHtml = flagDefs.map(([key, label]) => {
      const on = !!f[key];
      return `<span class="dbg-flag${on ? ' is-on' : ''}" title="${label} flag" aria-label="${label} flag ${on ? 'set' : 'clear'}">${key.toUpperCase()}</span>`;
    }).join('');
    this.els.flags.innerHTML = flagHtml;

    if (arch === '6502') {
      this.els.pairs.innerHTML = '';
      this.els.pairs.hidden = true;
    } else {
      const pairs = snap.pairs || {};
      const pairNames = arch === 'z80' ? ['BC', 'DE', 'HL', 'IX', 'IY'] : ['BC', 'DE', 'HL'];
      this.els.pairs.hidden = false;
      this.els.pairs.innerHTML = pairNames.map((name) => `<span class="dbg-pair"><span class="dbg-pair-name">${name}</span>${hex(pairs[name] ?? 0, 4)}</span>`).join('');
    }

    const modeCounter = arch === 'sm83' && typeof snap.cgb === 'boolean'
      ? `<div class="dbg-counter"><span class="dbg-counter-label">Mode</span><span class="dbg-counter-value">${snap.cgb ? (snap.doubleSpeed ? 'CGB 2×' : 'CGB') : 'DMG'}</span></div>`
      : arch === 'z80' && snap.model
        ? `<div class="dbg-counter"><span class="dbg-counter-label">Model</span><span class="dbg-counter-value">${snap.model === 'gg' ? 'Game Gear' : 'Master System'}</span></div>`
        : '';
    // Round 31: 6502 cores show both the zero-based tick counter and the
    // absolute timeline (cycleBase + cycles); missing fields read "not available".
    const cycleCounters = arch === '6502'
      ? nesCycleCounters(snap).map((counter) => `<div class="dbg-counter" data-cycle-counter="${esc(counter.id)}"><span class="dbg-counter-label" title="${esc(counter.title)}">${esc(counter.label)}</span><span class="dbg-counter-value">${counter.value === null ? 'not available' : formatCount(counter.value)}</span></div>`).join('')
      : `<div class="dbg-counter"><span class="dbg-counter-label" title="CPU cycles since reset">Ticks</span><span class="dbg-counter-value">${formatCount(snap.ticks ?? 0)}</span></div>`;
    this.els.counters.innerHTML = `
      <div class="dbg-counter"><span class="dbg-counter-label">Frame</span><span class="dbg-counter-value">${String(snap.frames ?? 0).padStart(6, '0')}</span></div>
      ${cycleCounters}${modeCounter}`;
  }

  _renderDisassembly(backend, snap, pc, memSize) {
    const digits = addressDigits(memSize);
    let lines = [];
    try {
      if (backend && typeof backend.disassembleAround === 'function') {
        lines = backend.disassembleAround(pc, DISASM_BEFORE, DISASM_AFTER) || [];
      } else if (backend && typeof backend.disassemble === 'function') {
        lines = backend.disassemble(pc, DISASM_BEFORE + 1 + DISASM_AFTER) || [];
      }
    } catch {
      lines = [];
    }
    let html = '';
    for (const line of lines) {
      const addr = snap.arch === 'mips' ? (line.address >>> 0) : (line.address & 0xffff);
      const isPc = addr === pc;
      const hasBp = this.breakpoints.has(addr);
      const addrText = hex(addr, digits);
      html += `<div class="dbg-dis-row${isPc ? ' is-pc' : ''}${hasBp ? ' has-bp' : ''}" role="listitem" data-addr="${addr}"${isPc ? ' aria-current="true"' : ''}>`
        + `<button type="button" class="dbg-bp-toggle" data-bp-toggle="${addr}" aria-pressed="${hasBp}" aria-label="Toggle breakpoint at ${addrText}" title="Toggle breakpoint at ${addrText}"><span class="dbg-bp-dot"></span></button>`
        + `<span class="dbg-dis-addr">${addrText}</span>`
        + `<span class="dbg-dis-bytes">${formatBytes(line.bytes || [])}</span>`
        + `<span class="dbg-dis-text">${esc(line.text)}</span>`
        + '</div>';
    }
    if (!html) html = '<p class="dbg-empty-line">No disassembly available.</p>';
    this.els.disasm.innerHTML = html;
  }

  _renderMemory(backend, base, memSize, pc) {
    const digits = addressDigits(memSize);
    let bytes;
    try {
      bytes = backend.readMemory(base, MEM_PAGE);
    } catch {
      bytes = new Uint8Array(0);
    }
    const rows = buildHexRows(bytes || new Uint8Array(0), { baseAddress: base, bytesPerRow: BYTES_PER_ROW, pc });
    let html = '';
    for (const row of rows) {
      html += `<div class="dbg-hex-row" role="row"><span class="dbg-hex-addr">${hex(row.address, digits)}</span><span class="dbg-hex-bytes">`;
      for (const cell of row.cells) {
        if (!cell) continue;
        html += `<span class="dbg-hex-byte${cell.isPc ? ' is-pc' : ''}">${cell.hex}</span>`;
      }
      html += `</span><span class="dbg-hex-ascii">${esc(row.ascii)}</span></div>`;
    }
    if (!html) html = '<p class="dbg-empty-line">No memory data.</p>';
    this.els.mem.innerHTML = html;
  }

  _renderBreakpoints(backend, memSize) {
    const digits = addressDigits(memSize);
    const addrs = [...this.breakpoints].sort((a, b) => a - b);
    this.els.bpCount.textContent = String(addrs.length);
    if (!addrs.length) {
      this.els.bpList.innerHTML = '<p class="dbg-empty-line">No breakpoints yet. Click a dot in the disassembly or add an address below.</p>';
      return;
    }
    let html = '';
    for (const addr of addrs) {
      let text = '';
      try {
        const line = typeof backend.disassembleAt === 'function' ? backend.disassembleAt(addr) : null;
        text = line ? line.text : '';
      } catch {
        text = '';
      }
      const addrText = hex(addr, digits);
      html += `<div class="dbg-bp-row"><span class="dbg-bp-dot is-on"></span><span class="dbg-bp-addr">${addrText}</span><span class="dbg-bp-text">${esc(text)}</span>`
        + `<button type="button" class="dbg-iconbtn dbg-iconbtn-small" data-bp-remove="${addr}" aria-label="Remove breakpoint at ${addrText}" title="Remove breakpoint">${ICON.remove}</button></div>`;
    }
    this.els.bpList.innerHTML = html;
  }
}
