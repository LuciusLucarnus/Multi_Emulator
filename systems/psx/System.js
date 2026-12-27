/**
 * PolyCore – PlayStation 1 system wiring for rounds 40-47.
 *
 * Connects the R3000A CPU, RAM/bus, GPU and DMA to timers (Timers.js),
 * interrupt controller (Interrupt.js), controller ports (Pads.js), SIO0/SIO1
 * (Sio.js), the CD-ROM controller (Cdrom.js) and the SPU (Spu.js):
 * - Bus map: GPU 1F801810h-1F801817h, DMA 1F801080h-1F8010FFh,
 *   INTC 1F801070h-1F801077h, Timers 1F801100h-1F80112Fh,
 *   SIO 1F801040h-1F80105Fh, CD-ROM 1F801800h-1F801803h,
 *   SPU 1F801C00h-1F801FFFh, MDEC 1F801820h-1F801827h, model hook
 *   1F801060h-1F801063h (door open/close, Round 50).
 * - Timer events call INTC.pulse(4/5/6); DMA's DICR bit 31 level drives
 *   INTC line 3 (DMA); SIO0 JOY_STAT.9/IRQ line drives INTC line 7 (/ACK);
 *   CD-ROM IRQ2 level (HINTMSK & HINTSTS != 0) drives INTC source 2; the
 *   SPU IRQ9 flag (SPUCNT.6/STATX.6, IRQA) drives INTC source 9.
 * - INTC drives R3000A Cause.IP2 via setInterruptLines(0x04) only while
 *   (I_STAT & I_MASK) != 0. The CPU takes the interrupt exception when
 *   Status.IEc and Status.IM2 are also set, vectors to 80000080h (BEV=0),
 *   and RFE returns to the interrupted code.
 * - Each CPU step advances GPU scanline/dot timing first (263 lines x 2154
 *   CPU cycles, VBlank pulse at line 240 -> INTC source 0), then timers, SIO,
 *   CD-ROM and the SPU by the returned CPU cycles (every instruction currently
 *   costs 1 cycle). Timer0 dotclock and Timer1 hblank consume the GPU clock
 *   events; the GPU IRQ1 level from GP0(1Fh)/GP1(02h)/GP1(00h) drives INTC
 *   source 1. The SPU renders 44.1 kHz stereo frames every 768 CPU cycles
 *   (StereoOutput callback/queue, see Spu.js).
 * - The GTE (Gte.js) is CPU-internal COP2, not a bus device. System creates
 *   it, attaches it to the CPU and saves it as blocks.gte.
 * - Round 44: System owns the 64-entry TLB (Tlb.js) and cache/cache-control
 *   (Cache.js); both are attached to the CPU and share bus.scratchpad as the
 *   D-cache data store. The bus decodes RAM mirror, scratchpad, expansion,
 *   HW registers and BIOS backing (Memory.js). Legacy bus.loadWords() at a
 *   KUSEG address switches the CPU to the old direct KUSEG mapping for that
 *   preloaded program (frontend R32 compatibility); fresh systems use the TLB.
 * - Round 46 debug interface: getFrameHash() returns the deterministic
 *   SHA-256 (hex) of the current 320x240 RGB888 framebuffer. beginFrame() /
 *   endFrame() delimit a frame: endFrame() computes the frame hash, the
 *   per-frame GPU/GTE/DMA counters and the OT snapshot, increments the frame
 *   number and returns the completed frame record. getDebugSnapshot() returns
 *   the live state (hash, per-frame counters, cumulative counters, OT base and
 *   used slots, last completed frame) through the existing system interface.
 * - saveState()/loadState() version 5 wraps all 15 blocks: cpu, tlb, cache,
 *   gte, spu, gpu (VRAM 1024x512x16, registers, parser, counters, timing),
 *   dma (channels, DICR/IRQ, counters, OT tracker), ot (base, slots, entries),
 *   memory (2 MiB RAM as sparse 4 KiB base64 pages), debug (frame number,
 *   last frame, counter baseline, NCLIP statistics), timers, intc, pads, sio
 *   and cdrom. Old v1-v4 states and raw legacy CPU snapshots still load and
 *   reset missing blocks to power-on defaults; the next saveState() writes
 *   version 5.
 * - Rewind ring buffer (Round 47): up to capacity+1 full v5 states (default
 *   300 frames -> 301 snapshots, configurable to 1800). Uses saveState()/
 *   loadState() and shares unchanged GPU VRAM base64; disabled (`rewind:
 *   false`) means no ring and no snapshot work in step/frame boundaries.
 *
 * Model boundaries: no cycle-accurate CPU, no exact video clock/PAL timing
 * (NTSC 263x2154 model, VBlank at line 240), no bus-error exception, DMA
 * transfers complete synchronously inside a register write, BIOS/HLE and
 * full game CD images are out of scope (see README).
 */
import { PsxBus } from './Memory.js';
import { R3000A } from './R3000A.js';
import { PsxTlb } from './Tlb.js';
import { PsxCache } from './Cache.js';
import { PsxGte } from './Gte.js';
import {
  Gpu,
  GPU_FRAMEBUFFER_WIDTH,
  GPU_FRAMEBUFFER_HEIGHT,
  GPU_FRAMEBUFFER_BYTES,
  GPU_FRAME_HASH_ALGORITHM,
} from './Gpu.js';
import { PsxDma } from './Dma.js';
import { PsxMdec, PSX_MDEC_BASE, PSX_MDEC_END } from './Mdec.js';
import { PsxTimers } from './Timers.js';
import { PsxIntc, PSX_INTC_BASE, PSX_INTC_END } from './Interrupt.js';
import { Pads } from './Pads.js';
import { PsxSio, PSX_SIO_BASE, PSX_SIO_END } from './Sio.js';
import { PsxCdrom, PSX_CDROM_BASE, PSX_CDROM_END } from './Cdrom.js';
import { PsxSpu, PSX_SPU_BASE, PSX_SPU_END } from './Spu.js';
import { bytesToBase64, base64ToBytes, normalizeBase64 } from './Base64.js';
import {
  PsxRewindBuffer,
  PSX_REWIND_DEFAULT_FRAMES,
  PSX_REWIND_MAX_FRAMES,
  PSX_REWIND_FPS,
} from './Rewind.js';

export const PSX_GPU_BASE = 0x1f801810;
export const PSX_GPU_END = 0x1f801817;
export const PSX_DMA_BASE = 0x1f801080;
export const PSX_DMA_END = 0x1f8010ff;
export const PSX_TIMERS_BASE = 0x1f801100;
export const PSX_TIMERS_END = 0x1f80112f;
/** Round 50 model hook register: bit0/1 door open/close (W), shell/motor status (R). */
export const PSX_MODEL_HOOK_BASE = 0x1f801060;
export const PSX_MODEL_HOOK_END = 0x1f801063;
export { PSX_CDROM_BASE, PSX_CDROM_END, PSX_SPU_BASE, PSX_SPU_END, PSX_MDEC_BASE, PSX_MDEC_END };

/**
 * System save-state version 5 (Round 47): adds timers, intc, pads, sio and
 * cdrom blocks to the Round 46 GPU/OT/DMA/RAM/debug blocks.
 */
export const PSX_SAVE_STATE_VERSION = 5;
export const PSX_SAVE_STATE_BLOCKS = Object.freeze([
  'cpu', 'tlb', 'cache', 'gte', 'spu', 'gpu', 'dma', 'ot', 'memory', 'debug',
  'timers', 'intc', 'pads', 'sio', 'cdrom',
]);
export const PSX_SAVE_STATE_V5_BLOCKS = Object.freeze(['timers', 'intc', 'pads', 'sio', 'cdrom']);
export const PSX_RAM_STATE_PAGE_SIZE = 4096;
export const PSX_MEMORY_SAVE_STATE_BLOCK = 'memory';
export const PSX_MEMORY_SAVE_STATE_VERSION = 1;
export const PSX_OT_SAVE_STATE_BLOCK = 'ot';
export const PSX_OT_SAVE_STATE_VERSION = 1;
export const PSX_DEBUG_SAVE_STATE_BLOCK = 'debug';
export const PSX_DEBUG_SAVE_STATE_VERSION = 1;
export const PSX_DEBUG_COUNTER_KEYS = Object.freeze([
  'polygonsDrawn',
  'trianglesDrawn',
  'backfacesRejected',
  'clippedPrimitives',
  'pixelsDrawn',
  'dmaBlocks',
]);

function zeroDebugCounters() {
  return {
    polygonsDrawn: 0,
    trianglesDrawn: 0,
    backfacesRejected: 0,
    clippedPrimitives: 0,
    pixelsDrawn: 0,
    dmaBlocks: 0,
  };
}

function readDebugCounters(source) {
  const counters = zeroDebugCounters();
  if (!source || typeof source !== 'object') return counters;
  for (const key of PSX_DEBUG_COUNTER_KEYS) {
    const value = Number(source[key]);
    counters[key] = Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
  }
  return counters;
}

function diffDebugCounters(total, baseline) {
  const counters = zeroDebugCounters();
  for (const key of PSX_DEBUG_COUNTER_KEYS) counters[key] = total[key] - baseline[key];
  return counters;
}

function cloneDebugValue(value) {
  if (value === null || value === undefined) return null;
  return JSON.parse(JSON.stringify(value));
}

function blockVersion(block, label, maxVersion) {
  const version = Number(block.version ?? 0);
  if (version > maxVersion) {
    throw new RangeError(`Unsupported ${label} save-state version ${version} (max ${maxVersion})`);
  }
  return version;
}

export class PsxSystem {
  constructor(options = {}) {
    this.bus = options.bus ?? new PsxBus();
    this.gte = options.gte ?? new PsxGte();
    // Existing callers (frontend R32 and old tests) preload KUSEG programs via
    // the legacy PsxBus.loadWords() API. Keep the old direct KUSEG mapping for
    // those programs; fresh systems still translate KUSEG through the TLB.
    const legacyKusegDirect = options.legacyKusegDirect ?? (this.bus.legacyKusegPreloaded === true);
    if (options.cpu) {
      this.cpu = options.cpu;
      this.tlb = options.tlb ?? this.cpu.tlb ?? new PsxTlb();
      this.cache = options.cache ?? this.cpu.cache ?? new PsxCache({ scratchpad: this.bus.scratchpad });
      if (!this.cpu.tlb) this.cpu.tlb = this.tlb;
      if (!this.cpu.cache) this.cpu.cache = this.cache;
      this.cpu.legacyKusegDirect = legacyKusegDirect;
    } else {
      this.tlb = options.tlb ?? new PsxTlb();
      this.cache = options.cache ?? new PsxCache({ scratchpad: this.bus.scratchpad });
      this.cpu = new R3000A(this.bus, { tlb: this.tlb, cache: this.cache, legacyKusegDirect });
    }
    if (typeof this.cpu.attachGte === 'function') this.cpu.attachGte(this.gte);
    else this.cpu.gte = this.gte;
    this.intc = options.intc ?? new PsxIntc();
    this.timers = options.timers ?? new PsxTimers();
    this.pads = options.pads ?? new Pads();
    this.sio = options.sio ?? new PsxSio({
      pads: this.pads,
      onIrqLine: (active) => this.intc.setLine(7, active),
    });
    this.gpu = options.gpu ?? new Gpu();
    this.spu = options.spu ?? new PsxSpu({
      onIrqLine: (active) => this.intc.setLine(9, active),
    });
    this.mdec = options.mdec ?? new PsxMdec();
    this.dma = options.dma ?? new PsxDma({ bus: this.bus, gpu: this.gpu, spu: this.spu, mdec: this.mdec });
    if (this.dma && typeof this.dma.setSpu === 'function' && !this.dma.spu) this.dma.setSpu(this.spu);
    if (this.dma && typeof this.dma.setMdec === 'function' && !this.dma.mdec) this.dma.setMdec(this.mdec);
    this.mdec.onInputRequest = () => { if (this.dma) this.dma._serviceChannel(0); };
    this.mdec.onOutputReady = () => { if (this.dma) this.dma._serviceChannel(1); };
    this.cdrom = options.cdrom ?? new PsxCdrom({
      onIrqLine: (active) => this.intc.setLine(2, active),
    });
    // Round 48: CD audio (CD-DA/XA-ADPCM) is pulled once per 44.1 kHz SPU
    // sample; DMA4 (channel 4) is serviced when SPUCNT changes transfer mode.
    this.spu.setCdAudioSource(() => this.cdrom.nextAudioFrame());
    this.spu.onTransferModeChange = () => {
      if (this.dma) this.dma._serviceChannel(4);
    };
    // Round 49: DMA channel 3 (CD data -> RAM) and DMA4 bus-conflict hook.
    if (this.dma && typeof this.dma.setCdrom === 'function') this.dma.setCdrom(this.cdrom);
    this.cdrom.onDataRequest = () => {
      if (this.dma) this.dma._serviceChannel(3);
    };

    this.timers.onIrq = (timerIndex, source) => this.intc.pulse(source ?? (4 + timerIndex));
    this.sio.onIrqLine = (active) => this.intc.setLine(7, active);
    this.cdrom.onIrqLine = (active) => this.intc.setLine(2, active);
    this.spu.setIrqLineCallback((active) => this.intc.setLine(9, active));
    if (!this.sio.pads) this.sio.pads = this.pads;
    this._lastDmaIrq = false;
    // Round 47: GPU IRQ1 line (GPUSTAT.24) -> INTC source 1; CPU RAM write
    // hook -> DMA CPU-OT tracker (direct CPU stores only, never DMA).
    this.gpu.onIrqLine = (active) => this.intc.setLine(1, active);
    if (this.gpu.irq) this.intc.setLine(1, true);
    if (this.bus && typeof this.bus === 'object') {
      this.bus.onCpuRamWrite = (offset, width, value) => this.dma.noteCpuRamWrite(offset, width, value);
      this.bus.onCpuBusAccess = (access) => {
        if (this.dma && typeof this.dma.noteCpuBusAccess === 'function') this.dma.noteCpuBusAccess(access);
      };
    }
    this.rewind = null;
    this._rewindRestoring = false;

    this._mapDevices();
    if (typeof this.cpu.attachInterruptController === 'function') {
      this.cpu.attachInterruptController(this.intc);
    } else {
      this.intc.attachCpu(this.cpu);
    }
    this._syncDmaIrq();
    this.intc.updateCpu();
    this._resetDebugState();
    if (options.rewind !== false && options.rewindSeconds !== 0) {
      const rewindConfig = this._constructorRewindConfig(options);
      this.rewind = new PsxRewindBuffer(this, rewindConfig);
    }
  }

  _constructorRewindConfig(options = {}) {
    const rewindOption = options.rewind;
    const rewindConfig = typeof rewindOption === 'object' && rewindOption !== null ? rewindOption : {};
    const frames = Number.isFinite(options.rewindFrames)
      ? options.rewindFrames
      : Number.isFinite(rewindConfig.frames)
        ? rewindConfig.frames
        : (typeof rewindOption === 'number' && Number.isFinite(rewindOption) ? rewindOption : undefined);
    const capacity = Number.isFinite(rewindConfig.capacity) ? rewindConfig.capacity : undefined;
    const seconds = Number.isFinite(options.rewindSeconds)
      ? options.rewindSeconds
      : Number.isFinite(rewindConfig.seconds) ? rewindConfig.seconds : undefined;
    if (frames !== undefined) return { frames };
    if (capacity !== undefined) return { capacity };
    if (seconds !== undefined) return { seconds };
    return { frames: PSX_REWIND_DEFAULT_FRAMES };
  }

  _resolveRewindOptions(options = {}) {
    const config = options && typeof options === 'object' ? options : {};
    if (Number.isFinite(config.frames)) return { frames: config.frames };
    if (Number.isFinite(config.capacity)) return { capacity: config.capacity };
    if (Number.isFinite(config.seconds)) return { seconds: config.seconds };
    return { frames: PSX_REWIND_DEFAULT_FRAMES };
  }

  _mapDevices() {
    const map = (start, end, device, name) => {
      const existing = this.bus.regions.find((region) => region.start === start && region.end === end);
      if (existing) return;
      this.bus.mapRegion(start, end, device, name);
    };
    const cdrom = this.cdrom;
    this.modelHooks = {
      read8: (offset) => (((Number(offset) >>> 0) & 3) === 0 ? cdrom.shellStatus() : 0),
      read16: (offset) => (((Number(offset) >>> 0) & 3) === 0 ? cdrom.shellStatus() : 0),
      read32: (offset) => (((Number(offset) >>> 0) & 3) === 0 ? cdrom.shellStatus() : 0),
      write8: (offset, physicalOrValue, maybeValue) => {
        if (((Number(offset) >>> 0) & 3) !== 0) return;
        const value = Number(maybeValue === undefined ? physicalOrValue : maybeValue) & 0xff;
        if ((value & 1) !== 0) cdrom.openShell();
        if ((value & 2) !== 0) cdrom.closeShell();
      },
      write16: (offset, physicalOrValue, maybeValue) => {
        if (((Number(offset) >>> 0) & 3) !== 0) return;
        const value = Number(maybeValue === undefined ? physicalOrValue : maybeValue) & 0xff;
        if ((value & 1) !== 0) cdrom.openShell();
        if ((value & 2) !== 0) cdrom.closeShell();
      },
      write32: (offset, physicalOrValue, maybeValue) => {
        if (((Number(offset) >>> 0) & 3) !== 0) return;
        const value = Number(maybeValue === undefined ? physicalOrValue : maybeValue) & 0xff;
        if ((value & 1) !== 0) cdrom.openShell();
        if ((value & 2) !== 0) cdrom.closeShell();
      },
    };
    map(PSX_MODEL_HOOK_BASE, PSX_MODEL_HOOK_END, this.modelHooks, 'modelhooks');
    map(PSX_MDEC_BASE, PSX_MDEC_END, this.mdec, 'mdec');
    map(PSX_GPU_BASE, PSX_GPU_END, this.gpu, 'gpu');
    map(PSX_DMA_BASE, PSX_DMA_END, this.dma, 'dma');
    map(PSX_INTC_BASE, PSX_INTC_END, this.intc, 'intc');
    map(PSX_SIO_BASE, PSX_SIO_END, this.sio, 'sio');
    map(PSX_TIMERS_BASE, PSX_TIMERS_END, this.timers, 'timers');
    map(PSX_CDROM_BASE, PSX_CDROM_END, this.cdrom, 'cdrom');
    map(PSX_SPU_BASE, PSX_SPU_END, this.spu, 'spu');
  }

  /** GPU horizontal resolution from GP1(08h) display mode; used for Timer0 dotclock N. */
  _gpuHorizontalWidth() {
    const mode = this.gpu?.displayMode ?? 0;
    if ((mode & 0x40) !== 0) return 368;
    switch (mode & 0x03) {
      case 0: return 256;
      case 1: return 320;
      case 2: return 512;
      default: return 640;
    }
  }

  _syncDmaIrq() {
    const active = !!this.dma.irqLine;
    if (active !== this._lastDmaIrq) {
      this._lastDmaIrq = active;
      this.intc.setLine(3, active);
    }
  }

  /** Execute one CPU instruction/exception and advance devices. */
  step() {
    this._seedRewindIfNeeded();
    const cycles = this.cpu.step();
    if (cycles > 0) {
      const width = this._gpuHorizontalWidth();
      if (width !== this.timers.dotClockWidth) this.timers.setDotClockWidth(width);
      // GPU scanline/dot timing first; VBlank pulse at line 240 and timer
      // dotclock/hblank ticks come from this same clock (Round 47).
      const gpuEvents = this.gpu.tick(cycles);
      if (gpuEvents.vblankPulses > 0) {
        for (let i = 0; i < gpuEvents.vblankPulses; i++) this.intc.pulse(0);
      }
      this.timers.tick(cycles, gpuEvents);
      if (this.dma && typeof this.dma.tick === 'function') this.dma.tick(cycles);
      this.sio.tick(cycles);
      this.cdrom.tick(cycles);
      this.spu.tick(cycles);
    }
    this._syncDmaIrq();
    this.intc.updateCpu();
    return cycles;
  }

  /** Run until the CPU reaches a self-jump (`j .`) or maxSteps is reached. */
  runUntilHalt(maxSteps = 200000) {
    let steps = 0;
    while (steps < maxSteps && !this.isSelfJump()) {
      this.step();
      steps++;
    }
    return steps;
  }

  isSelfJump(pc = this.cpu.pc) {
    const address = pc >>> 0;
    let word;
    if (typeof this.cpu.peekInstructionWord === 'function') {
      word = this.cpu.peekInstructionWord(address) >>> 0;
    } else {
      word = this.bus.read32(address) >>> 0;
    }
    if ((word >>> 26) !== 2) return false;
    const target = ((((address + 4) & 0xf0000000) | ((word & 0x03ffffff) << 2)) >>> 0);
    return target === address;
  }

  // ---- Round 46: debug values and frame hashing ----------------------------

  _resetDebugState({ resetGteCounters = true } = {}) {
    if (resetGteCounters) this.gte.setNclipCounters();
    this.frameNumber = 0;
    this.lastFrame = null;
    this.dma.resetFrameOt();
    this._frameBaseline = this._totalCounters();
  }

  _totalCounters() {
    const gpu = this.gpu.getCounters();
    return {
      polygonsDrawn: gpu.polygonsDrawn,
      trianglesDrawn: gpu.trianglesDrawn,
      backfacesRejected: this.gte.getNclipCounters().backfacesRejected,
      clippedPrimitives: gpu.clippedPrimitives,
      pixelsDrawn: gpu.pixelsDrawn,
      dmaBlocks: this.dma.getCounters().dmaBlocks,
    };
  }

  /** Start a frame boundary: counters/OT of the next frame start here. */
  beginFrame() {
    this._seedRewindIfNeeded();
    this._frameBaseline = this._totalCounters();
    this.dma.resetFrameOt();
    return this;
  }

  /**
   * Close the current frame: hash the current 320x240 RGB888 framebuffer,
   * capture per-frame counters and the OT snapshot, increment the frame number
   * and use the current totals as baseline for the next frame. The live OT
   * tracker keeps the last frame's OT visible until beginFrame() resets it.
   */
  endFrame() {
    this._seedRewindIfNeeded();
    const total = this._totalCounters();
    const counters = diffDebugCounters(total, this._frameBaseline);
    const frameHash = this.gpu.getFrameHash();
    const orderingTable = this.dma.getOrderingTable();
    this.frameNumber += 1;
    this.lastFrame = {
      frame: this.frameNumber,
      frameHash,
      counters,
      orderingTable,
    };
    this._frameBaseline = total;
    if (this.rewind && !this.rewind.restoring) this.rewind.capture();
    return cloneDebugValue(this.lastFrame);
  }

  /** Deterministic SHA-256 hex over the current 320x240 RGB888 framebuffer. */
  getFrameHash() {
    return this.gpu.getFrameHash();
  }

  /**
   * Existing debug interface for R46 values: frame hash, per-frame GPU/GTE/DMA
   * counters, cumulative counters, OT base/used slots, and the last frame.
   * `orderingTable` is the last completed frame's OT (or the live OT before
   * any endFrame()); `liveOrderingTable` is always the running frame's tracker.
   */
  getDebugSnapshot() {
    const total = this._totalCounters();
    const liveOrderingTable = this.dma.getOrderingTable();
    const orderingTable = this.lastFrame
      ? cloneDebugValue(this.lastFrame.orderingTable)
      : cloneDebugValue(liveOrderingTable);
    return {
      frame: this.frameNumber,
      frameHash: this.gpu.getFrameHash(),
      frameHashInfo: {
        algorithm: GPU_FRAME_HASH_ALGORITHM,
        width: GPU_FRAMEBUFFER_WIDTH,
        height: GPU_FRAMEBUFFER_HEIGHT,
        bytes: GPU_FRAMEBUFFER_BYTES,
      },
      counters: diffDebugCounters(total, this._frameBaseline),
      total,
      orderingTable,
      liveOrderingTable,
      lastFrame: this.lastFrame ? cloneDebugValue(this.lastFrame) : null,
    };
  }

  // ---- Round 46: save-state v4 helpers -------------------------------------

  _readRamWindow32(address) {
    const mask = this.bus.ram.length - 1;
    return this.bus.readRam32((((address & 0x7fffff) & mask) >>> 0)) >>> 0;
  }

  _saveMemoryBlock() {
    const ram = this.bus.ram;
    const pageSize = PSX_RAM_STATE_PAGE_SIZE;
    const pages = [];
    for (let offset = 0; offset < ram.length; offset += pageSize) {
      const end = Math.min(ram.length, offset + pageSize);
      let nonZero = false;
      for (let i = offset; i < end; i++) {
        if (ram[i] !== 0) {
          nonZero = true;
          break;
        }
      }
      if (nonZero) pages.push([offset / pageSize, bytesToBase64(ram.subarray(offset, end))]);
    }
    return {
      system: 'PSX',
      block: PSX_MEMORY_SAVE_STATE_BLOCK,
      version: PSX_MEMORY_SAVE_STATE_VERSION,
      state: { ramSize: ram.length, pageSize, pages },
    };
  }

  _loadMemoryBlock(block) {
    if (!block || typeof block !== 'object') return false;
    const blockName = typeof block.block === 'string' ? block.block.toLowerCase() : '';
    if (blockName && blockName !== PSX_MEMORY_SAVE_STATE_BLOCK && blockName !== 'psx_memory' && blockName !== 'ram') {
      throw new RangeError(`Unsupported PSX save-state block '${block.block}' for memory`);
    }
    blockVersion(block, 'memory', PSX_MEMORY_SAVE_STATE_VERSION);
    const state = block.state && typeof block.state === 'object' ? block.state : block;
    if (!state || typeof state !== 'object') return false;
    const ram = this.bus.ram;
    if (state.ramSize !== undefined && Number(state.ramSize) !== ram.length) {
      throw new RangeError(`Unsupported memory save-state RAM size ${state.ramSize} (expected ${ram.length})`);
    }
    const pageSize = state.pageSize === undefined ? PSX_RAM_STATE_PAGE_SIZE : Number(state.pageSize);
    if (!Number.isInteger(pageSize) || pageSize <= 0) {
      throw new RangeError(`Invalid memory save-state page size ${state.pageSize}`);
    }
    ram.fill(0);
    if (Array.isArray(state.pages)) {
      for (const entry of state.pages) {
        if (!Array.isArray(entry) || entry.length < 2) continue;
        const pageIndex = Number(entry[0]);
        if (!Number.isInteger(pageIndex) || pageIndex < 0) {
          throw new RangeError(`Invalid memory save-state page index ${entry[0]}`);
        }
        const offset = pageIndex * pageSize;
        if (offset >= ram.length) {
          throw new RangeError(`Memory save-state page ${pageIndex} is outside RAM`);
        }
        const length = Math.min(pageSize, ram.length - offset);
        const page = new Uint8Array(length);
        if (typeof entry[1] === 'string') {
          base64ToBytes(normalizeBase64(entry[1]), page);
        } else if (Array.isArray(entry[1]) || entry[1] instanceof Uint8Array) {
          for (let i = 0; i < length && i < entry[1].length; i++) page[i] = Number(entry[1][i]) & 0xff;
        }
        ram.set(page, offset);
      }
    }
    return true;
  }

  _saveOtBlock() {
    const ot = this.dma.getOrderingTable();
    const entries = [];
    if (ot.base !== null) {
      for (let slot = 0; slot < ot.slotCount; slot++) {
        entries.push(this._readRamWindow32(ot.base + slot * 4));
      }
    }
    return {
      system: 'PSX',
      block: PSX_OT_SAVE_STATE_BLOCK,
      version: PSX_OT_SAVE_STATE_VERSION,
      state: {
        base: ot.base,
        slotCount: ot.slotCount,
        usedSlots: ot.usedSlots,
        source: ot.source,
        entries,
      },
    };
  }

  _loadOtBlock(block) {
    if (!block || typeof block !== 'object') return false;
    const blockName = typeof block.block === 'string' ? block.block.toLowerCase() : '';
    if (blockName && blockName !== PSX_OT_SAVE_STATE_BLOCK && blockName !== 'psx_ot') {
      throw new RangeError(`Unsupported PSX save-state block '${block.block}' for OT`);
    }
    blockVersion(block, 'OT', PSX_OT_SAVE_STATE_VERSION);
    const state = block.state && typeof block.state === 'object' ? block.state : block;
    if (!state || typeof state !== 'object') return false;
    this.dma.setOrderingTable({
      base: state.base,
      slotCount: state.slotCount,
      usedSlots: state.usedSlots,
      source: state.source,
    });
    const ot = this.dma.getOrderingTable();
    if (ot.base !== null && Array.isArray(state.entries)) {
      const mask = this.bus.ram.length - 1;
      for (let slot = 0; slot < state.entries.length && slot < ot.slotCount; slot++) {
        const raw = state.entries[slot];
        if (raw === null || raw === undefined) continue;
        const value = Number(raw);
        if (!Number.isFinite(value)) continue;
        const physical = (((ot.base + slot * 4) & 0x7fffff) & mask) >>> 0;
        this.bus.writeRam32(physical, value >>> 0);
      }
    }
    return true;
  }

  _saveDebugBlock() {
    return {
      system: 'PSX',
      block: PSX_DEBUG_SAVE_STATE_BLOCK,
      version: PSX_DEBUG_SAVE_STATE_VERSION,
      state: {
        frameNumber: this.frameNumber,
        lastFrame: this.lastFrame ? cloneDebugValue(this.lastFrame) : null,
        baseline: { ...this._frameBaseline },
        gteNclip: this.gte.getNclipCounters(),
      },
    };
  }

  _loadDebugBlock(block) {
    if (!block || typeof block !== 'object') return false;
    const blockName = typeof block.block === 'string' ? block.block.toLowerCase() : '';
    if (blockName && blockName !== PSX_DEBUG_SAVE_STATE_BLOCK && blockName !== 'psx_debug') {
      throw new RangeError(`Unsupported PSX save-state block '${block.block}' for debug`);
    }
    blockVersion(block, 'debug', PSX_DEBUG_SAVE_STATE_VERSION);
    const state = block.state && typeof block.state === 'object' ? block.state : block;
    if (!state || typeof state !== 'object') return false;
    this.gte.setNclipCounters(state.gteNclip && typeof state.gteNclip === 'object' ? state.gteNclip : {});
    this.frameNumber = Math.max(0, Math.trunc(Number(state.frameNumber) || 0));
    if (state.lastFrame && typeof state.lastFrame === 'object') {
      const last = state.lastFrame;
      const orderingTable = last.orderingTable && typeof last.orderingTable === 'object'
        ? cloneDebugValue(last.orderingTable)
        : { base: null, slotCount: 0, usedSlots: [], source: null };
      this.lastFrame = {
        frame: Math.max(0, Math.trunc(Number(last.frame) || 0)),
        frameHash: typeof last.frameHash === 'string' ? last.frameHash : '',
        counters: readDebugCounters(last.counters),
        orderingTable,
      };
    } else {
      this.lastFrame = null;
    }
    this._frameBaseline = state.baseline && typeof state.baseline === 'object'
      ? readDebugCounters(state.baseline)
      : this._totalCounters();
    return true;
  }

  /**
   * Save the full system (v5): CPU/TLB/cache/GTE/SPU/GPU (incl. timing),
   * DMA/OT/RAM/debug plus timers, INTC, pads, SIO and CD-ROM controller state.
   * `options.gpuVramCache` lets the rewind ring share unchanged VRAM base64.
   */
  saveState(options = {}) {
    const gpuOptions = options && options.gpuVramCache
      ? { vramCache: options.gpuVramCache }
      : undefined;
    const spuOptions = options && options.spuRamCache
      ? { ramCache: options.spuRamCache }
      : undefined;
    return {
      system: 'PSX',
      version: PSX_SAVE_STATE_VERSION,
      blocks: {
        cpu: this.cpu.saveState(),
        tlb: this.tlb.saveState(),
        cache: this.cache.saveState(),
        gte: this.gte.saveState(),
        spu: this.spu.saveState(spuOptions),
        gpu: this.gpu.saveState(gpuOptions),
        dma: this.dma.saveState(),
        ot: this._saveOtBlock(),
        memory: this._saveMemoryBlock(),
        debug: this._saveDebugBlock(),
        timers: this.timers.saveState(),
        intc: this.intc.saveState(),
        pads: this.pads.saveState(),
        sio: this.sio.saveState(),
        cdrom: this.cdrom.saveState(),
      },
    };
  }

  /**
   * Load a PSX state. Version 5 restores all 15 blocks; v1-v4 states load and
   * migrate by resetting the missing Round-47 blocks (timers, INTC, pads, SIO,
   * CD-ROM) and Round-46 blocks (GPU/DMA/OT/RAM/debug) to power-on defaults;
   * the next saveState() writes version 5. Raw legacy CPU snapshots keep
   * loading as before.
   */
  loadState(state) {
    if (!state || typeof state !== 'object') return false;
    if (state.version !== undefined) {
      const version = Number(state.version);
      if (!Number.isFinite(version) || version > PSX_SAVE_STATE_VERSION) {
        throw new RangeError(`Unsupported PSX save-state version ${state.version} (max ${PSX_SAVE_STATE_VERSION})`);
      }
    }
    const blocks = state.blocks && typeof state.blocks === 'object' ? state.blocks : null;
    if (blocks) {
      if (blocks.cpu) this.cpu.loadState(blocks.cpu);
      if (blocks.tlb) this.tlb.loadState(blocks.tlb);
      else this.tlb.reset();
      if (blocks.cache) this.cache.loadState(blocks.cache);
      else this.cache.reset();
      if (blocks.gte) this.gte.loadState(blocks.gte);
      else this.gte.reset();
      if (blocks.spu) this.spu.loadState(blocks.spu);
      else this.spu.reset();
      // Round 46 blocks; missing in v1-v3 -> power-on defaults (migration).
      if (blocks.gpu) this.gpu.loadState(blocks.gpu);
      else this.gpu.resetPowerOn();
      if (blocks.dma) this.dma.loadState(blocks.dma);
      else this.dma.reset();
      if (blocks.memory) this._loadMemoryBlock(blocks.memory);
      else this.bus.ram.fill(0);
      if (blocks.ot) this._loadOtBlock(blocks.ot);
      if (blocks.debug) this._loadDebugBlock(blocks.debug);
      else {
        this.frameNumber = 0;
        this.lastFrame = null;
        this.gte.setNclipCounters();
        this._frameBaseline = this._totalCounters();
      }
      // Round 47 blocks; missing in v1-v4 -> power-on defaults (migration).
      const timersBlock = blocks.timers ?? blocks.timer;
      if (timersBlock) this.timers.loadState(timersBlock);
      else this.timers.reset();
      if (blocks.pads) this.pads.loadState(blocks.pads);
      else this.pads.reset();
      if (this.sio.pads !== this.pads) this.sio.pads = this.pads;
      if (blocks.sio) this.sio.loadState(blocks.sio);
      else this.sio.reset();
      if (blocks.cdrom) this.cdrom.loadState(blocks.cdrom);
      else this.cdrom.reset();
      // INTC last: it restores I_STAT/I_MASK and all source line levels exactly.
      if (blocks.intc) this.intc.loadState(blocks.intc);
      else this.intc.reset();
    } else {
      if (state.gte) this.gte.loadState(state.gte);
      else this.gte.reset();
      if (state.spu) this.spu.loadState(state.spu);
      else this.spu.reset();
      const cpuState = state.cpu ?? state;
      if (cpuState && typeof cpuState === 'object' && !Array.isArray(cpuState)) this.cpu.loadState(cpuState);
      if (state.tlb) this.tlb.loadState(state.tlb);
      else this.tlb.reset();
      if (state.cache) this.cache.loadState(state.cache);
      else this.cache.reset();
      // Raw legacy snapshot: GPU/DMA/RAM/OT/debug/timers/INTC/pads/SIO/CD are
      // not part of it -> power-on defaults.
      this.gpu.resetPowerOn();
      this.dma.reset();
      this.bus.ram.fill(0);
      this.gte.setNclipCounters();
      this.frameNumber = 0;
      this.lastFrame = null;
      this._frameBaseline = this._totalCounters();
      this.timers.reset();
      this.pads.reset();
      if (this.sio.pads !== this.pads) this.sio.pads = this.pads;
      this.sio.reset();
      this.cdrom.reset();
      this.intc.reset();
    }
    this._lastDmaIrq = !!this.dma.irqLine;
    this.intc.updateCpu();
    if (this.rewind && !this._rewindRestoring) {
      this.rewind.clear();
      this.rewind.capture();
    }
    return true;
  }

  // ---- Round 47: rewind ring buffer ---------------------------------------

  _seedRewindIfNeeded() {
    if (this.rewind && this.rewind.entries.length === 0) this.rewind.seedIfEmpty();
  }

  /** Save the current state for the ring; shares unchanged GPU VRAM and SPU RAM base64. */
  _captureRewindState() {
    let vramCache = null;
    let spuRamCache = null;
    if (this.rewind && this.rewind.cursor >= 0) {
      const entry = this.rewind.entries[this.rewind.cursor];
      const liveVersion = this.gpu.vramVersion >>> 0;
      if (entry && entry.vramVersion === liveVersion && typeof entry.vramText === 'string') {
        vramCache = { version: liveVersion, text: entry.vramText };
      }
      const liveSpuVersion = this.spu.ramVersion >>> 0;
      if (entry && entry.spuRamVersion === liveSpuVersion && typeof entry.spuRamText === 'string') {
        spuRamCache = { version: liveSpuVersion, text: entry.spuRamText };
      }
    }
    return this.saveState({ gpuVramCache: vramCache, spuRamCache });
  }

  /** Internal rewind restore: load state without resetting the ring buffer. */
  _loadRewindState(state) {
    const previous = this._rewindRestoring;
    this._rewindRestoring = true;
    try {
      return this.loadState(state);
    } finally {
      this._rewindRestoring = previous;
    }
  }

  /** Turn on the rewind ring buffer (default 300 frames; max 1800). */
  enableRewind(options = {}) {
    const config = typeof options === 'number' ? { frames: options } : this._resolveRewindOptions(options);
    this.rewind = new PsxRewindBuffer(this, config);
    this.rewind.seedIfEmpty();
    return this.rewind;
  }

  disableRewind() {
    this.rewind = null;
  }

  /** Change ring length/options live; false disables, true/enable restores default. */
  setRewindOptions(options = {}) {
    if (options === false) {
      const had = !!this.rewind;
      this.disableRewind();
      return had;
    }
    if (!this.rewind) {
      this.enableRewind(options === true ? {} : options);
      return true;
    }
    const config = options === true || options === undefined || options === null
      ? {}
      : typeof options === 'number' ? { frames: options } : options;
    return this.rewind.setOptions(config);
  }

  captureRewindState() {
    if (!this.rewind) return false;
    return this.rewind.capture();
  }

  /** Rewind by up to `frames` captured frames; returns frames actually rewound. */
  rewindFrames(frames = 1) {
    return this.rewind ? this.rewind.rewindFrames(frames) : 0;
  }

  get canRewind() {
    return !!this.rewind && this.rewind.canRewind;
  }

  getRewindInfo() {
    return this.rewind
      ? this.rewind.info()
      : { enabled: false, capacity: 0, frames: 0, canRewind: false, seconds: 0, fixedFrames: null };
  }

  /** Approximate memory footprint of the rewind ring in bytes (0 when off). */
  getRewindMemoryBytes() {
    return this.rewind ? this.rewind.memoryBytes() : 0;
  }
}

export { PsxSystem as System };
