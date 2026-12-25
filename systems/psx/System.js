/**
 * PolyCore – PlayStation 1 system wiring for rounds 40-46.
 *
 * Connects the R3000A CPU, RAM/bus, GPU and DMA to timers (Timers.js),
 * interrupt controller (Interrupt.js), controller ports (Pads.js), SIO0/SIO1
 * (Sio.js), the CD-ROM controller (Cdrom.js) and the SPU (Spu.js):
 * - Bus map: GPU 1F801810h-1F801817h, DMA 1F801080h-1F8010FFh,
 *   INTC 1F801070h-1F801077h, Timers 1F801100h-1F80112Fh,
 *   SIO 1F801040h-1F80105Fh, CD-ROM 1F801800h-1F801803h,
 *   SPU 1F801C00h-1F801FFFh.
 * - Timer events call INTC.pulse(4/5/6); DMA's DICR bit 31 level drives
 *   INTC line 3 (DMA); SIO0 JOY_STAT.9/IRQ line drives INTC line 7 (/ACK);
 *   CD-ROM IRQ2 level (HINTMSK & HINTSTS != 0) drives INTC source 2; the
 *   SPU IRQ9 flag (SPUCNT.6/STATX.6, IRQA) drives INTC source 9.
 * - INTC drives R3000A Cause.IP2 via setInterruptLines(0x04) only while
 *   (I_STAT & I_MASK) != 0. The CPU takes the interrupt exception when
 *   Status.IEc and Status.IM2 are also set, vectors to 80000080h (BEV=0),
 *   and RFE returns to the interrupted code.
 * - Each CPU step advances timers, SIO, CD-ROM and the SPU by the returned
 *   CPU cycles (every instruction currently costs 1 cycle), syncs the Timer0
 *   dotclock divider to the GPU horizontal width, then synchronises the DMA
 *   IRQ line and INTC output. The SPU renders 44.1 kHz stereo frames every
 *   768 CPU cycles (StereoOutput callback/queue, see Spu.js).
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
 * - saveState()/loadState() version 4 wrap blocks.cpu/tlb/cache/gte/spu and
 *   the new blocks.gpu (VRAM 1024x512x16, registers, parser, counters), dma
 *   (channels, DICR/IRQ, counters, OT tracker), ot (base, slots, entries),
 *   memory (2 MiB RAM as sparse 4 KiB base64 pages) and debug (frame number,
 *   last frame, counter baseline, NCLIP statistics). Old v1/v2/v3 states and
 *   raw legacy CPU snapshots still load and reset the missing engines/RAM/VRAM
 *   to power-on; saveState() then writes version 4.
 *
 * Model boundaries: no GPU IRQ1, no VBlank source, no cycle-accurate CPU,
 * no bus-error exception, and DMA transfers complete synchronously inside a
 * register write (see the individual modules and README).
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
import { PsxTimers } from './Timers.js';
import { PsxIntc, PSX_INTC_BASE, PSX_INTC_END } from './Interrupt.js';
import { Pads } from './Pads.js';
import { PsxSio, PSX_SIO_BASE, PSX_SIO_END } from './Sio.js';
import { PsxCdrom, PSX_CDROM_BASE, PSX_CDROM_END } from './Cdrom.js';
import { PsxSpu, PSX_SPU_BASE, PSX_SPU_END } from './Spu.js';
import { bytesToBase64, base64ToBytes, normalizeBase64 } from './Base64.js';

export const PSX_GPU_BASE = 0x1f801810;
export const PSX_GPU_END = 0x1f801817;
export const PSX_DMA_BASE = 0x1f801080;
export const PSX_DMA_END = 0x1f8010ff;
export const PSX_TIMERS_BASE = 0x1f801100;
export const PSX_TIMERS_END = 0x1f80112f;
export { PSX_CDROM_BASE, PSX_CDROM_END, PSX_SPU_BASE, PSX_SPU_END };

/** System save-state version with VRAM/OT/DMA/GPU/RAM/debug blocks. */
export const PSX_SAVE_STATE_VERSION = 4;
export const PSX_SAVE_STATE_BLOCKS = Object.freeze([
  'cpu', 'tlb', 'cache', 'gte', 'spu', 'gpu', 'dma', 'ot', 'memory', 'debug',
]);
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
    this.dma = options.dma ?? new PsxDma({ bus: this.bus, gpu: this.gpu });
    this.cdrom = options.cdrom ?? new PsxCdrom({
      onIrqLine: (active) => this.intc.setLine(2, active),
    });
    this.spu = options.spu ?? new PsxSpu({
      onIrqLine: (active) => this.intc.setLine(9, active),
    });

    this.timers.onIrq = (timerIndex, source) => this.intc.pulse(source ?? (4 + timerIndex));
    this.sio.onIrqLine = (active) => this.intc.setLine(7, active);
    this.cdrom.onIrqLine = (active) => this.intc.setLine(2, active);
    this.spu.setIrqLineCallback((active) => this.intc.setLine(9, active));
    if (!this.sio.pads) this.sio.pads = this.pads;
    this._lastDmaIrq = false;

    this._mapDevices();
    if (typeof this.cpu.attachInterruptController === 'function') {
      this.cpu.attachInterruptController(this.intc);
    } else {
      this.intc.attachCpu(this.cpu);
    }
    this._syncDmaIrq();
    this.intc.updateCpu();
    this._resetDebugState();
  }

  _mapDevices() {
    const map = (start, end, device, name) => {
      const existing = this.bus.regions.find((region) => region.start === start && region.end === end);
      if (existing) return;
      this.bus.mapRegion(start, end, device, name);
    };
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
    const cycles = this.cpu.step();
    if (cycles > 0) {
      const width = this._gpuHorizontalWidth();
      if (width !== this.timers.dotClockWidth) this.timers.setDotClockWidth(width);
      this.timers.tick(cycles);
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

  /** Save the full system: CPU/TLB/cache/GTE/SPU plus GPU, DMA, OT, RAM and debug (v4). */
  saveState() {
    return {
      system: 'PSX',
      version: PSX_SAVE_STATE_VERSION,
      blocks: {
        cpu: this.cpu.saveState(),
        tlb: this.tlb.saveState(),
        cache: this.cache.saveState(),
        gte: this.gte.saveState(),
        spu: this.spu.saveState(),
        gpu: this.gpu.saveState(),
        dma: this.dma.saveState(),
        ot: this._saveOtBlock(),
        memory: this._saveMemoryBlock(),
        debug: this._saveDebugBlock(),
      },
    };
  }

  /**
   * Load a PSX state. Version 4 restores VRAM/GPU, DMA, OT content, RAM and
   * debug values; v1/v2/v3 states without these blocks still load and reset
   * the missing engines/RAM/VRAM to power-on defaults (migrated to v4 on the
   * next saveState()). Raw legacy CPU snapshots keep loading as before.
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
      // Raw legacy snapshot: GPU/DMA/RAM/OT/debug are not part of it.
      this.gpu.resetPowerOn();
      this.dma.reset();
      this.bus.ram.fill(0);
      this.gte.setNclipCounters();
      this.frameNumber = 0;
      this.lastFrame = null;
      this._frameBaseline = this._totalCounters();
    }
    this.intc.updateCpu();
    return true;
  }
}

export { PsxSystem as System };
