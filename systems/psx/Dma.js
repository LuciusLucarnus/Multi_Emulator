/**
 * PolyCore – PlayStation 1 DMA controller (channels 2 GPU, 3 CD-ROM, 4 SPU and 6 OTC).
 *
 * Sources (PSX-SPX, https://psx-spx.consoledev.net/dmachannels/):
 * - register layout D#_MADR/BCR/CHCR at 1F801080h+N*10h, DPCR at 1F8010F0h,
 *   DICR at 1F8010F4h; DPCR reset 07654321h.
 * - CHCR bits: direction (0=device->RAM, 1=RAM->device), step (+4/-4), chopping,
 *   SyncMode 0=burst, 1=block/slice, 2=linked list, 3=reserved, start bit 24,
 *   trigger bit 28, bus snoop bit 30. Channel 6 (OTC) only has writable bits
 *   24/28/30 and bit 1 always reads 1 (psx.wiki/tests/dmatime read-back:
 *   FFFFFFFFh reads 51000002h).
 * - Channel 2: block mode (BS words per block x BA blocks) and linked-list
 *   mode. Linked-list header: bits 0-23 NPTR (next node, 0xFFFFFF = end),
 *   bits 24-31 DC (number of data words following the header); data words go
 *   to GP0. MADR ends at the end marker; a marker >= 0x800000h other than
 *   0xFFFFFFh raises the DICR bus-error flag (psx.wiki dmatime: FFFFFEh and
 *   800000h set 80008000h, FFFFFFh completes normally).
 * - Channel 6 OTC: burst transfer writing a reverse linked list. Starting at
 *   D6_MADR, each word is (address-4) and the last word is 00FFFFFFh; MADR
 *   and BCR keep their start values (psx.wiki dmatime).
 * - Channel 3 CD-ROM (Round 49): reads the CD data FIFO (RDDATA) into main
 *   RAM, direction 0 only (RAM->CDROM is a stub). SyncMode 0 = burst (BC
 *   words), SyncMode 1 = block mode (BS x BA). If the FIFO is empty the
 *   channel waits (CHCR.24 stays set, waitingForCdrom) until BFRD/DRQSTS
 *   loads data via cdrom.onDataRequest; an exhausted FIFO mid-transfer keeps
 *   START set and resumes on the next BFRD. Counters: cdromWords/cdromBlocks/
 *   cdromTransfers.
 * - Channel 4 SPU (Round 48/49): transfers 32-bit words between main RAM and
 *   SPU RAM through the SPU transfer address (TSA), two halfwords per word.
 *   CHCR bit0=1 is RAM->SPU (DMA write, SPUCNT transfer mode 2), bit0=0 is
 *   SPU->RAM (DMA read, SPUCNT transfer mode 3). SyncMode 0 = burst (BC words,
 *   MADR/BCR keep start values like OTC); SyncMode 1 = request/block mode
 *   (BS words per block x BA blocks, BS/BA = 0 means 10000h, BA decrements to
 *   zero). Word counters: MADR advances +/-4 per word, BCR high half follows
 *   the remaining blocks, SPU transferAddress advances 2 bytes per halfword,
 *   and `counters.spuWords`/`spuBlocks`/`spuTransfers` count the work. DICR
 *   channel bit 4 and timing bit 4 work like the other channels; the master
 *   flag drives IRQ3 through the existing DICR line. If SPUCNT is not in the
 *   matching DMA transfer mode, the channel waits (CHCR.24 stays set) until
 *   SPUCNT changes. Note: DMA4 connects main RAM and SPU RAM (PSX-SPX); CD
 *   audio is decoded in Cdrom.js and mixed directly into the SPU, not moved by
 *   DMA4.
 * - DICR: bits 0-5 timing (0 = completion only, 1 = every slice/list node;
 *   bit 6 reads 0), bit 15 bus-error flag (R/W), bits 16-22 channel masks,
 *   bit 23 master enable, bits 24-30 channel flags (write 1 to clear),
 *   bit 31 read-only master flag = b15 OR (b23 AND any flag). psx.wiki
 *   dmatime hardware results are used for the flag gating: a channel flag is
 *   set when its own mask bit (16+n) is set, regardless of bit 23; bit 31 and
 *   IRQ3 rise only when bit 23 is also set (the stable PSX-SPX text says both
 *   bit 16+n and bit 23 are required; this conflict is documented in README).
 *
 * Model boundaries (also in systems/psx/README.md):
 * - channels 2 (GPU), 6 (OTC) and 3 (CD-ROM, FIFO-driven) complete inside
 *   the CHCR/DPCR write or BFRD callback; DMA3 has no per-word cycle timing.
 *   DMA4 is cycle-timed via dma.tick() (4 cycles/word, 16-cycle block
 *   overhead, 2-cycle CPU RAM/SPU access conflict penalty) but there is still
 *   no chopping, CPU stall, channel priority arbitration or SPU FIFO
 *   back-pressure. GPUSTAT ready bits represent the command parser state, not
 *   a timed GPU busy period. DMA4 counters: spuWords/spuBlocks/spuTransfers,
 *   spuCycles and spuBusConflicts.
 * - DMA addresses use the default 8 MiB RAM window (000000h-7FFFFFh); the
 *   2 MiB main RAM is mirrored inside that window. Addresses >= 800000h raise
 *   the bus-error flag (bit 15).
 * - channel 2 GPU->RAM direction, burst mode (SyncMode 0) and reserved mode 3
 *   are stubs with a clear message; channel 4 SPU SyncMode 2 (linked list) /
 *   SyncMode 3, channel 3 RAM->CDROM/SyncMode 2/3 and channels 0,1,5
 *   (MDECin/MDECout/PIO) have working registers but their transfers are stubs
 *   with a clear message in `lastMessage` / `stubMessages`.
 * - CHCR writable-bit masks and the exact read-back of unused bits are the
 *   model choice; CHCR bit 24 auto-clears on completion and bit 28 on start.
 */
import { PSX_RAM_SIZE } from './Memory.js';
import { mdecMacroblockWords, mdecRasterWordIndex, MDEC_OUTPUT_DEPTH } from './Mdec.js';

export const PSX_DMA_BASE = 0x1f801080;
export const PSX_DMA_DPCR = 0x1f8010f0;
export const PSX_DMA_DICR = 0x1f8010f4;
export const PSX_DMA_END = 0x1f8010ff;

export const DMA_CHANNEL_COUNT = 7;
export const DMA_CHANNEL = Object.freeze({
  MDEC_IN: 0,
  MDEC_OUT: 1,
  GPU: 2,
  CDROM: 3,
  SPU: 4,
  PIO: 5,
  OTC: 6,
});

export const DMA_CHANNEL_NAMES = Object.freeze([
  'MDECin', 'MDECout', 'GPU', 'CDROM', 'SPU', 'PIO', 'OTC',
]);

/** Channels whose transfers are implemented; all others are clear stubs. */
export const DMA_IMPLEMENTED_CHANNELS = Object.freeze([0, 1, 2, 3, 4, 6]);
export const DMA_STUB_CHANNELS = Object.freeze([5]);

/**
 * Round 49 DMA4 cycle model (CPU cycles at 33.8688 MHz):
 * - each 32-bit word takes DMA_SPU_WORD_CYCLES cycles;
 * - each block in SyncMode 1 has DMA_SPU_BLOCK_OVERHEAD_CYCLES extra;
 * - every CPU access to main RAM or SPU while DMA4 is active costs
 *   DMA_SPU_CONFLICT_CYCLES extra (bus conflict, counted in spuBusConflicts).
 * These are documented model values, not measured silicon timings.
 */
export const DMA_SPU_WORD_CYCLES = 4;
export const DMA_SPU_BLOCK_OVERHEAD_CYCLES = 16;
export const DMA_SPU_CONFLICT_CYCLES = 2;

export const DMA_DPCR_RESET = 0x07654321;
export const DMA_RAM_WINDOW = 0x800000; // default 8 MiB main-RAM window
export const DMA_END_MARKER = 0xffffff;

/** Versioned DMA save-state block (Round 46). */
export const DMA_SAVE_STATE_SYSTEM = 'PSX';
export const DMA_SAVE_STATE_BLOCK = 'dma';
export const DMA_SAVE_STATE_VERSION = 1;

export const DMA_CHCR = Object.freeze({
  DIRECTION_TO_RAM: 0x00000001,
  STEP_BACKWARD: 0x00000002,
  CHOPPING: 0x00000100,
  SYNC_MASK: 0x00000600,
  SYNC_BURST: 0,
  SYNC_BLOCK: 1,
  SYNC_LINKED_LIST: 2,
  START: 0x01000000,
  TRIGGER: 0x10000000,
  BUS_SNOOP: 0x40000000,
});

export const DMA_DICR = Object.freeze({
  TIMING_MASK: 0x0000003f,
  BUS_ERROR: 0x00008000,
  MASK_SHIFT: 16,
  MASK_MASK: 0x007f0000,
  MASTER_ENABLE: 0x00800000,
  FLAG_SHIFT: 24,
  FLAG_MASK: 0x7f000000,
  MASTER_FLAG: 0x80000000,
});

/** Writable CHCR bits for channels 0..5 (model choice; see file header). */
const CHCR_WRITABLE_MASK = 0x71770703;
/** Channel 6: only bits 30,28,24 writable; bit 1 always reads 1. */
const CHCR6_WRITABLE_MASK = 0x51000000;
const CHCR6_FORCED_BITS = 0x00000002;

export class PsxDma {
  /**
   * @param {{bus?: import('./Memory.js').PsxBus, gpu?: import('./Gpu.js').Gpu}} [options]
   */
  constructor(options = {}) {
    this.bus = options.bus ?? null;
    this.gpu = options.gpu ?? null;
    this.spu = options.spu ?? null;
    this.cdrom = options.cdrom ?? null;
    this.mdec = options.mdec ?? null;
    this.reset();
    if (this.gpu) {
      // GP1(04h) controls whether DMA2 may send words to GP0.
      this.gpu.onDmaDirectionChange = () => this._serviceChannel(DMA_CHANNEL.GPU);
    }
  }

  /** Attach the SPU after construction (psx.wiki/PSX-SPX DMA4). */
  setSpu(spu) {
    this.spu = spu ?? null;
    return this;
  }

  /** Attach the CD-ROM controller after construction (DMA3). */
  setCdrom(cdrom) {
    this.cdrom = cdrom ?? null;
    return this;
  }

  /** Attach the MDEC after construction (DMA0 MDECin / DMA1 MDECout). */
  setMdec(mdec) {
    this.mdec = mdec ?? null;
    return this;
  }

  reset() {
    this.madr = new Uint32Array(DMA_CHANNEL_COUNT);
    this.bcr = new Uint32Array(DMA_CHANNEL_COUNT);
    this.chcr = new Uint32Array(DMA_CHANNEL_COUNT);
    this.chcr[DMA_CHANNEL.OTC] = CHCR6_FORCED_BITS;
    this.dpcr = DMA_DPCR_RESET;
    this.dicr = 0;
    this.irqLine = false; // DICR bit 31 level (IRQ3 source; INTC not built yet)
    this.irq3Pulses = 0; // 0->1 transitions of bit 31 (for tests/diagnostics)
    this.busErrors = 0;
    this.stubTransfers = 0;
    this.lastMessage = '';
    this.stubMessages = [];
    this.waitingForGpu = false;
    this.waitingForSpu = false;
    this.waitingForCdrom = false;
    this.waitingForMdec = [false, false];
    this.spuActive = null;
    this.cdromResume = null;
    this.mdecResume = [null, null];
    if (this.spu) this.spu.pauseTransferMachine = false;
    this.counters = {
      gpuBlocks: 0, spuWords: 0, spuBlocks: 0, spuTransfers: 0,
      spuBusConflicts: 0, spuCycles: 0, cdromWords: 0, cdromBlocks: 0, cdromTransfers: 0,
      mdecInWords: 0, mdecInBlocks: 0, mdecInTransfers: 0,
      mdecOutWords: 0, mdecOutBlocks: 0, mdecOutTransfers: 0,
    };
    this.orderingTable = { base: null, slotCount: 0, usedSlots: [], source: null };
    /** CPU RAM write history for the current frame (Round 47 CPU OT tracking). */
    this.cpuRamWrites = new Map();
    return this;
  }

  // ---- debug counters and ordering-table tracking (Round 46) ---------------

  getCounters() {
    return { dmaBlocks: this.counters.gpuBlocks };
  }

  getOrderingTable() {
    if (this.orderingTable.source === 'cpu') this._refreshCpuOt();
    return {
      base: this.orderingTable.base,
      slotCount: this.orderingTable.slotCount,
      usedSlots: [...this.orderingTable.usedSlots],
      source: this.orderingTable.source,
    };
  }

  resetFrameOt() {
    this.orderingTable = { base: null, slotCount: 0, usedSlots: [], source: null };
    this.cpuRamWrites.clear();
    return this;
  }

  /**
   * Classify one RAM word as an OT slot entry (Round 47). A slot counts as
   * used when it holds a packet header (DC > 0 in the top byte) or points to
   * an external packet header (aligned RAM address outside the slot array
   * whose header word has DC > 0). Chain links (pointer inside the OT) and
   * the 00FFFFFFh terminator are not used slots.
   */
  _isUsedOtSlotWord(slotAddress, base, slotCount) {
    const word = this._ramRead32(slotAddress & ~3) >>> 0;
    if ((word >>> 24) > 0) return true;
    const pointer = word & 0xffffff;
    if (pointer === DMA_END_MARKER || pointer === 0 || (pointer & 3) !== 0) return false;
    const regionStart = base & ~3;
    const regionEnd = regionStart + slotCount * 4;
    if (pointer >= regionStart && pointer < regionEnd) return false;
    if (pointer >= DMA_RAM_WINDOW) return false;
    const header = this._ramRead32(pointer & ~3) >>> 0;
    return (header >>> 24) > 0;
  }

  _recomputeOtUsedSlots() {
    const { base, slotCount } = this.orderingTable;
    if (base === null || slotCount <= 0) return [];
    const used = [];
    for (let slot = 0; slot < slotCount; slot++) {
      if (this._isUsedOtSlotWord(base + slot * 4, base, slotCount)) used.push(slot);
    }
    return used;
  }

  /** Infer a CPU-built reverse linked-list OT from the frame's CPU RAM writes. */
  _deriveCpuOrderingTable() {
    const writes = this.cpuRamWrites;
    if (!writes || writes.size === 0) return null;
    let best = null;
    for (const [address, entry] of writes) {
      if ((entry.value & 0xffffff) !== DMA_END_MARKER) continue;
      let maxSlot = 0;
      for (const [otherAddress, otherEntry] of writes) {
        if (otherAddress <= address) continue;
        if ((otherAddress & 3) !== 0) continue;
        if ((otherEntry.value & 0xffffff) !== ((otherAddress - 4) & 0xffffff)) continue;
        const slot = (otherAddress - address) / 4;
        if (Number.isInteger(slot) && slot > maxSlot) maxSlot = slot;
      }
      const slotCount = maxSlot + 1;
      if (!best || slotCount > best.slotCount || (slotCount === best.slotCount && address < best.base)) {
        best = { base: address & 0xffffff, slotCount };
      }
    }
    if (!best) return null;
    return best;
  }

  /**
   * CPU store hook (Round 47): called by PsxBus for direct CPU RAM writes only
   * (never DMA/legacy/debug writes). Tracks direct writes into an existing OT
   * region and derives a CPU-filled OT when no DMA6/DMA2 tracker exists.
   */
  noteCpuRamWrite(offset, width, value) {
    if (width !== 4) return;
    const address = (Number(offset) >>> 0) & 0x7fffff & ~3;
    const word = this._ramRead32(address) >>> 0;
    if (this.cpuRamWrites.has(address)) this.cpuRamWrites.delete(address);
    this.cpuRamWrites.set(address, { value: word });
    if (this.cpuRamWrites.size > 4096) {
      const oldest = this.cpuRamWrites.keys().next().value;
      this.cpuRamWrites.delete(oldest);
    }

    let ot = this.orderingTable;
    if (ot.base !== null && ot.source !== 'dma2') {
      const regionStart = ot.base & ~3;
      const regionEnd = regionStart + ot.slotCount * 4;
      if (address >= regionStart && address < regionEnd) {
        const slot = (address - regionStart) / 4;
        const used = new Set(ot.usedSlots);
        if (this._isUsedOtSlotWord(address, ot.base, ot.slotCount)) used.add(slot);
        else used.delete(slot);
        ot.usedSlots = [...used].sort((a, b) => a - b);
        return;
      }
      // A DMA-created OT keeps its DMA source for writes outside the region;
      // a CPU-derived OT may still grow when further chain links are written.
      if (ot.source !== 'cpu') return;
    }
    if (ot.source === null || ot.source === 'cpu') {
      const derived = this._deriveCpuOrderingTable();
      if (!derived) return;
      this.orderingTable = {
        base: derived.base,
        slotCount: derived.slotCount,
        usedSlots: [],
        source: 'cpu',
      };
      this.orderingTable.usedSlots = this._recomputeOtUsedSlots();
    }
  }

  _refreshCpuOt() {
    if (this.orderingTable.source !== 'cpu') return;
    this.orderingTable.usedSlots = this._recomputeOtUsedSlots();
  }

  setOrderingTable(ot = {}) {
    const baseValue = ot.base === null || ot.base === undefined ? null : Number(ot.base);
    const base = baseValue !== null && Number.isFinite(baseValue) ? (baseValue & 0xffffff) : null;
    const rawSlotCount = Number(ot.slotCount);
    const slotCount = Number.isFinite(rawSlotCount) ? Math.max(0, Math.min(65536, Math.trunc(rawSlotCount))) : 0;
    const slots = new Set();
    if (Array.isArray(ot.usedSlots)) {
      for (const slot of ot.usedSlots) {
        const value = Number(slot);
        if (Number.isInteger(value) && value >= 0 && value < slotCount) slots.add(value);
      }
    }
    const source = typeof ot.source === 'string' && ot.source.length > 0 ? ot.source : null;
    this.orderingTable = {
      base: base === null ? null : base,
      slotCount: base === null ? 0 : slotCount,
      usedSlots: base === null ? [] : [...slots].sort((a, b) => a - b),
      source: base === null ? null : source,
    };
    return this;
  }

  _mergeLinkedListOt(visited) {
    if (visited.length === 0) return;
    let { base } = this.orderingTable;
    let { slotCount } = this.orderingTable;
    let { source } = this.orderingTable;
    if (base === null) {
      let min = Infinity;
      let max = -Infinity;
      for (const node of visited) {
        if (node.address < min) min = node.address;
        if (node.address > max) max = node.address;
      }
      base = min & 0xffffff;
      slotCount = Math.floor((max - min) / 4) + 1;
      source = 'dma2';
    }
    const used = new Set(this.orderingTable.usedSlots);
    const counts = new Map();
    for (const node of visited) counts.set(node.address, Math.max(counts.get(node.address) ?? 0, node.count));
    const slotFor = (address) => {
      const offset = address - base;
      if (offset < 0 || offset % 4 !== 0) return null;
      const slot = offset / 4;
      return slot < slotCount ? slot : null;
    };
    for (const node of visited) {
      const slot = slotFor(node.address);
      if (slot === null) continue;
      if (node.count > 0) {
        // Packet header stored directly in the slot word.
        used.add(slot);
      } else if (typeof node.next === 'number' && (counts.get(node.next) ?? 0) > 0) {
        // Empty slot node whose next pointer leads to an external packet
        // header with DC > 0 (standard OTC slot -> packet pointer layout).
        used.add(slot);
      }
    }
    this.orderingTable = {
      base,
      slotCount,
      usedSlots: [...used].sort((a, b) => a - b),
      source,
    };
  }

  // ---- register read/write -------------------------------------------------

  /** PsxBus device signature: offset = physical - PSX_DMA_BASE. */
  write32(offset, physicalOrValue, maybeValue) {
    const value = (maybeValue === undefined ? physicalOrValue : maybeValue) >>> 0;
    const off = (offset >>> 0) & 0xff;
    if (off < 0x70) {
      const channel = off >>> 4;
      const reg = off & 0x0f;
      if (reg === 0x0) {
        this.madr[channel] = value & 0xffffff;
        return;
      }
      if (reg === 0x4) {
        this.bcr[channel] = value;
        return;
      }
      if (reg === 0x8) {
        this._writeChcr(channel, value);
        return;
      }
      return;
    }
    if (off === 0x70) {
      this.dpcr = value;
      this._serviceChannel(DMA_CHANNEL.OTC);
      this._serviceChannel(DMA_CHANNEL.GPU);
      this._serviceChannel(DMA_CHANNEL.CDROM);
      this._serviceChannel(DMA_CHANNEL.SPU);
      this._serviceChannel(DMA_CHANNEL.MDEC_IN);
      this._serviceChannel(DMA_CHANNEL.MDEC_OUT);
      return;
    }
    if (off === 0x74) {
      this._writeDicr(value);
      return;
    }
    // 1F8010F8h/FCh: not modelled (read-only/unknown values in hardware).
  }

  /** PsxBus device signature. */
  read32(offset) {
    const off = (offset >>> 0) & 0xff;
    if (off < 0x70) {
      const channel = off >>> 4;
      const reg = off & 0x0f;
      if (reg === 0x0) return this.madr[channel] >>> 0;
      if (reg === 0x4) return this.bcr[channel] >>> 0;
      if (reg === 0x8) return this.chcr[channel] >>> 0;
      return 0;
    }
    if (off === 0x70) return this.dpcr >>> 0;
    if (off === 0x74) return this.dicr >>> 0;
    return 0;
  }

  read16(offset) {
    return this.read32(offset) & 0xffff;
  }

  read8(offset) {
    return this.read32(offset) & 0xff;
  }

  write8() {
    this._note('8-bit DMA register writes are not modelled');
  }

  write16() {
    this._note('16-bit DMA register writes are not modelled');
  }

  _chcrMask(channel) {
    return channel === DMA_CHANNEL.OTC ? CHCR6_WRITABLE_MASK : CHCR_WRITABLE_MASK;
  }

  _writeChcr(channel, value) {
    const mask = this._chcrMask(channel);
    let next = (this.chcr[channel] & ~mask) | (value & mask);
    if (channel === DMA_CHANNEL.OTC) next = (next & ~0x00000002) | CHCR6_FORCED_BITS;
    this.chcr[channel] = next >>> 0;
    if ((next & DMA_CHCR.START) === 0) return;
    this._serviceChannel(channel);
  }

  // ---- DICR / interrupts ---------------------------------------------------

  _writeDicr(value) {
    const oldFlags = this.dicr & DMA_DICR.FLAG_MASK;
    const clearFlags = (value & DMA_DICR.FLAG_MASK) >>> 0;
    const flags = (oldFlags & ~clearFlags) >>> 0;
    // Bits 0-5 timing (bit 6 reads 0), bit 15 bus error (R/W), bits 16-23 masks.
    let next = ((value & 0x00ff803f) | flags) >>> 0;
    // bits 7-14 zero; bit 31 is read-only and recomputed.
    next &= 0x7fffffff;
    this.dicr = next;
    this._updateMasterFlag();
  }

  _updateMasterFlag() {
    const was = (this.dicr & DMA_DICR.MASTER_FLAG) !== 0;
    const busError = (this.dicr & DMA_DICR.BUS_ERROR) !== 0;
    const masterEnable = (this.dicr & DMA_DICR.MASTER_ENABLE) !== 0;
    const flags = (this.dicr & DMA_DICR.FLAG_MASK) !== 0;
    const now = busError || (masterEnable && flags);
    this.dicr = ((this.dicr & 0x7fffffff) | (now ? 0x80000000 : 0)) >>> 0;
    this.irqLine = now;
    if (now && !was) this.irq3Pulses++;
  }

  _setChannelFlag(channel) {
    // Hardware (psx.wiki dmatime): the flag is set when the channel's mask bit
    // (16+n) is enabled, regardless of bit 23. Stable PSX-SPX says both are
    // needed; the hardware result is used here and the conflict is documented.
    if ((this.dicr & (1 << (DMA_DICR.MASK_SHIFT + channel))) === 0) return;
    this.dicr = (this.dicr | (1 << (DMA_DICR.FLAG_SHIFT + channel))) >>> 0;
    this._updateMasterFlag();
  }

  _raiseBusError(channel, address) {
    this.busErrors++;
    this.dicr = (this.dicr | DMA_DICR.BUS_ERROR) >>> 0;
    this._updateMasterFlag();
    this._note(`DMA channel ${channel} (${DMA_CHANNEL_NAMES[channel]}) bus error at 0x${((address >>> 0) & 0xffffff).toString(16).padStart(6, '0')}`);
  }

  _note(message) {
    this.lastMessage = message;
    this.stubMessages.push(message);
    if (this.stubMessages.length > 64) this.stubMessages.shift();
  }

  _stub(channel, reason) {
    this.stubTransfers++;
    this._note(`DMA channel ${channel} (${DMA_CHANNEL_NAMES[channel]}) is not implemented in the PSX foundation (stub): ${reason}`);
  }

  // ---- RAM access ----------------------------------------------------------

  _ramSize() {
    return (this.bus && this.bus.ramSize) || PSX_RAM_SIZE;
  }

  _ramRead32(address) {
    if (!this.bus) return 0;
    const size = this._ramSize();
    return this.bus.readRam32((address & 0x7fffff) & (size - 1)) >>> 0;
  }

  _ramWrite32(address, value) {
    if (!this.bus) return;
    const size = this._ramSize();
    this.bus.writeRam32((address & 0x7fffff) & (size - 1), value >>> 0);
  }

  _channelEnabled(channel) {
    return ((this.dpcr >>> (channel * 4 + 3)) & 1) !== 0;
  }

  // ---- channel dispatch ----------------------------------------------------

  _serviceChannel(channel) {
    if ((this.chcr[channel] & DMA_CHCR.START) === 0) return;
    if (!this._channelEnabled(channel)) return; // waits for DPCR master enable
    switch (channel) {
      case DMA_CHANNEL.MDEC_IN:
      case DMA_CHANNEL.MDEC_OUT:
        this._runMdec(channel);
        break;
      case DMA_CHANNEL.OTC:
        this._runOtc();
        break;
      case DMA_CHANNEL.GPU:
        this._runGpu();
        break;
      case DMA_CHANNEL.SPU:
        this._runSpu();
        break;
      case DMA_CHANNEL.CDROM:
        this._runCdrom();
        break;
      default:
        // Registers are readable/writable; the transfer itself is a stub.
        this.chcr[channel] = (this.chcr[channel] & ~(DMA_CHCR.START | DMA_CHCR.TRIGGER)) >>> 0;
        this._stub(channel, 'transfer not run');
        break;
    }
  }

  // ---- channel 6: OTC ------------------------------------------------------

  _runOtc() {
    let chcr = this.chcr[DMA_CHANNEL.OTC];
    chcr &= ~DMA_CHCR.TRIGGER; // cleared on begin
    this.chcr[DMA_CHANNEL.OTC] = chcr >>> 0;
    const count = (this.bcr[DMA_CHANNEL.OTC] & 0xffff) || 0x10000;
    let address = this.madr[DMA_CHANNEL.OTC] & 0xffffff;
    for (let i = 0; i < count; i++) {
      if (address >= DMA_RAM_WINDOW) {
        this._raiseBusError(DMA_CHANNEL.OTC, address);
        this.chcr[DMA_CHANNEL.OTC] = (this.chcr[DMA_CHANNEL.OTC] & ~DMA_CHCR.START) >>> 0;
        return;
      }
      const value = i === count - 1 ? DMA_END_MARKER : ((address - 4) & 0xffffff);
      this._ramWrite32(address & ~3, value);
      address = (address - 4) & 0xffffff;
    }
    // MADR and BCR keep their start values for OTC (psx.wiki dmatime).
    this.chcr[DMA_CHANNEL.OTC] = (this.chcr[DMA_CHANNEL.OTC] & ~DMA_CHCR.START) >>> 0;
    const base = (this.madr[DMA_CHANNEL.OTC] - (count - 1) * 4) & 0xffffff;
    this.orderingTable = { base, slotCount: count, usedSlots: [], source: 'dma6' };
    this._setChannelFlag(DMA_CHANNEL.OTC);
  }

  // ---- channel 2: GPU ------------------------------------------------------

  _runGpu() {
    const channel = DMA_CHANNEL.GPU;
    let chcr = this.chcr[channel] >>> 0;
    const sync = (chcr >>> 9) & 3;
    const direction = chcr & 1;
    if (!this.gpu) {
      this._stub(channel, 'no GPU is connected');
      this.chcr[channel] = (chcr & ~(DMA_CHCR.START | DMA_CHCR.TRIGGER)) >>> 0;
      return;
    }
    if (direction === 0) {
      this._stub(channel, 'GPU->RAM direction (GP0 C0h readback via DMA) is not implemented');
      this.chcr[channel] = (chcr & ~DMA_CHCR.START) >>> 0;
      return;
    }
    if (sync === 0) {
      this._stub(channel, 'burst mode (SyncMode 0) is not implemented');
      this.chcr[channel] = (chcr & ~(DMA_CHCR.START | DMA_CHCR.TRIGGER)) >>> 0;
      return;
    }
    if (sync === 3) {
      this._stub(channel, 'reserved SyncMode 3 is not implemented');
      this.chcr[channel] = (chcr & ~(DMA_CHCR.START | DMA_CHCR.TRIGGER)) >>> 0;
      return;
    }
    // The GPU must request writes: GP1(04h) direction 1 (WFNF) or 2 (WFEP).
    const gpuDirection = this.gpu.dmaDirection & 3;
    if (gpuDirection !== 1 && gpuDirection !== 2) {
      // Hardware keeps CHCR.24 set until GP1(04h) selects a write direction.
      this.waitingForGpu = true;
      return;
    }
    this.waitingForGpu = false;
    chcr &= ~DMA_CHCR.TRIGGER; // cleared on begin
    this.chcr[channel] = chcr >>> 0;
    if (sync === 1) this._runGpuBlock();
    else this._runGpuLinkedList();
  }

  _runGpuBlock() {
    const channel = DMA_CHANNEL.GPU;
    const chcr = this.chcr[channel] >>> 0;
    const step = (chcr & DMA_CHCR.STEP_BACKWARD) !== 0 ? -4 : 4;
    const bcr = this.bcr[channel] >>> 0;
    const blockSize = (bcr & 0xffff) || 0x10000;
    const blockCount = ((bcr >>> 16) & 0xffff) || 0x10000;
    const perSlice = (this.dicr & (1 << (DMA_DICR.MASK_SHIFT + channel))) !== 0;
    let address = this.madr[channel] & 0xffffff;
    for (let block = 0; block < blockCount; block++) {
      for (let i = 0; i < blockSize; i++) {
        if (address >= DMA_RAM_WINDOW) {
          this.madr[channel] = address;
          this.chcr[channel] = (this.chcr[channel] & ~DMA_CHCR.START) >>> 0;
          this._raiseBusError(channel, address);
          return;
        }
        const word = this._ramRead32(address & ~3);
        this.gpu.writeGp0(word);
        address = (address + step) & 0xffffff;
      }
      this.madr[channel] = address;
      this.counters.gpuBlocks += 1;
      const blocksLeft = blockCount - block - 1;
      // Hardware keeps BS in the low half and decrements BA to zero.
      this.bcr[channel] = (((blocksLeft & 0xffff) << 16) | blockSize) >>> 0;
      if (perSlice) this._setChannelFlag(channel);
    }
    this.madr[channel] = address;
    this.bcr[channel] = blockSize & 0xffff;
    this.chcr[channel] = (this.chcr[channel] & ~DMA_CHCR.START) >>> 0;
    this._setChannelFlag(channel);
  }

  _runGpuLinkedList() {
    const channel = DMA_CHANNEL.GPU;
    const chcr = this.chcr[channel] >>> 0;
    const step = (chcr & DMA_CHCR.STEP_BACKWARD) !== 0 ? -4 : 4;
    const perNode = (this.dicr & (1 << (DMA_DICR.MASK_SHIFT + channel))) !== 0;
    let address = this.madr[channel] & 0xffffff;
    const visited = [];
    try {
      for (let guard = 0; guard < 1000000; guard++) {
        const headerAddress = address & 0xffffff;
        if (headerAddress >= DMA_RAM_WINDOW) {
          this.madr[channel] = headerAddress;
          this.chcr[channel] = (this.chcr[channel] & ~DMA_CHCR.START) >>> 0;
          this._raiseBusError(channel, headerAddress);
          return;
        }
        const header = this._ramRead32(headerAddress & ~3);
        const next = header & 0xffffff;
        const count = (header >>> 24) & 0xff;
        let dataAddress = (headerAddress + 4) & 0xffffff;
        for (let i = 0; i < count; i++) {
          if (dataAddress >= DMA_RAM_WINDOW) {
            this.madr[channel] = dataAddress;
            this.chcr[channel] = (this.chcr[channel] & ~DMA_CHCR.START) >>> 0;
            this._raiseBusError(channel, dataAddress);
            return;
          }
          this.gpu.writeGp0(this._ramRead32(dataAddress & ~3));
          dataAddress = (dataAddress + step) & 0xffffff;
        }
        visited.push({ address: headerAddress, count, next });
        if (count > 0) this.counters.gpuBlocks += 1;
        this.madr[channel] = next;
        if (perNode) this._setChannelFlag(channel);
        if (next === DMA_END_MARKER) {
          this.chcr[channel] = (this.chcr[channel] & ~DMA_CHCR.START) >>> 0;
          this._setChannelFlag(channel);
          return;
        }
        if (next >= DMA_RAM_WINDOW) {
          // 0x800000h..0xFFFFFEh: invalid address ends the list with a bus error
          // (psx.wiki dmatime: FFFFFEh and 800000h -> DICR 80008000h, MADR=next).
          this.chcr[channel] = (this.chcr[channel] & ~DMA_CHCR.START) >>> 0;
          this._raiseBusError(channel, next);
          return;
        }
        address = next;
      }
      this._stub(channel, 'linked list exceeded 1000000 nodes (loop guard)');
      this.chcr[channel] = (this.chcr[channel] & ~DMA_CHCR.START) >>> 0;
    } finally {
      this._mergeLinkedListOt(visited);
    }
  }

  // ---- channel 4: SPU ------------------------------------------------------

  _runSpu() {
    const channel = DMA_CHANNEL.SPU;
    if (this.spuActive) return;
    let chcr = this.chcr[channel] >>> 0;
    const sync = (chcr >>> 9) & 3;
    const direction = chcr & 1; // 1=RAM->SPU (DMA write), 0=SPU->RAM (DMA read)
    const spu = this.spu;
    if (!spu) {
      this._stub(channel, 'no SPU is connected');
      this.chcr[channel] = (chcr & ~(DMA_CHCR.START | DMA_CHCR.TRIGGER)) >>> 0;
      return;
    }
    if (sync === 2 || sync === 3) {
      this._stub(channel, sync === 2 ? 'linked list mode (SyncMode 2) is not implemented' : 'reserved SyncMode 3 is not implemented');
      this.chcr[channel] = (chcr & ~(DMA_CHCR.START | DMA_CHCR.TRIGGER)) >>> 0;
      return;
    }
    // PSX-SPX SPU RAM DMA-Write/Read: SPUCNT transfer mode must be DMA write
    // (2) or DMA read (3); otherwise the hardware waits for DREQ.
    const requiredMode = direction === 1 ? 2 : 3;
    const spuMode = (spu.spuCnt >> 4) & 3;
    if (spuMode !== requiredMode) {
      this.waitingForSpu = true;
      this.lastMessage = `DMA channel 4 (SPU) waits for SPUCNT transfer mode ${requiredMode} (DMA ${direction === 1 ? 'write' : 'read'}); current mode ${spuMode}`;
      return;
    }
    this.waitingForSpu = false;
    chcr &= ~DMA_CHCR.TRIGGER; // cleared on begin
    this.chcr[channel] = chcr >>> 0;
    const step = (chcr & DMA_CHCR.STEP_BACKWARD) !== 0 ? -4 : 4;
    const bcr = this.bcr[channel] >>> 0;
    const perSlice = (this.dicr & (1 << (DMA_DICR.MASK_SHIFT + channel))) !== 0;
    const address = this.madr[channel] & 0xffffff;
    if (sync === 0) {
      const wordCount = (bcr & 0xffff) || 0x10000;
      this.spuActive = {
        sync: 0,
        direction,
        step,
        address,
        wordCount,
        wordsDone: 0,
        blockSize: wordCount,
        blockCount: 1,
        block: 0,
        wordInBlock: 0,
        atBlockStart: false,
        cyclesToNext: DMA_SPU_WORD_CYCLES,
        perSlice,
      };
      if (direction === 0) this._setSpuReadPause(true);
      return;
    }
    // SyncMode 1 request/block mode: BS words per block x BA blocks.
    const blockSize = (bcr & 0xffff) || 0x10000;
    const blockCount = ((bcr >>> 16) & 0xffff) || 0x10000;
    this.spuActive = {
      sync: 1,
      direction,
      step,
      address,
      wordCount: blockSize * blockCount,
      wordsDone: 0,
      blockSize,
      blockCount,
      block: 0,
      wordInBlock: 0,
      atBlockStart: true,
      cyclesToNext: DMA_SPU_BLOCK_OVERHEAD_CYCLES,
      perSlice,
    };
    if (direction === 0) this._setSpuReadPause(true);
  }

  /** Round 49: keep SPU's FIFO machine from touching TSA during timed DMA4 read. */
  _setSpuReadPause(active) {
    if (this.spu) this.spu.pauseTransferMachine = !!active;
  }

  /** Advance a timed DMA4 transfer by CPU cycles. Returns transferred words. */
  tick(cpuCycles = 1) {
    let budget = Math.max(0, Number(cpuCycles) || 0);
    if (!this.spuActive || budget <= 0) return 0;
    const active = this.spuActive;
    let words = 0;
    while (budget > 0 && this.spuActive === active) {
      const spend = Math.min(budget, Math.max(0, active.cyclesToNext));
      active.cyclesToNext -= spend;
      budget -= spend;
      this.counters.spuCycles += spend;
      if (active.cyclesToNext > 0) break;
      if (active.atBlockStart) {
        active.atBlockStart = false;
        active.cyclesToNext = DMA_SPU_WORD_CYCLES;
        continue;
      }
      const channel = DMA_CHANNEL.SPU;
      if (active.address >= DMA_RAM_WINDOW) {
        this.madr[channel] = active.address;
        this.chcr[channel] = (this.chcr[channel] & ~DMA_CHCR.START) >>> 0;
        this.spuActive = null;
        this._setSpuReadPause(false);
        this._raiseBusError(channel, active.address);
        break;
      }
      if (active.direction === 1) {
        this.spu.dmaWriteWord(this._ramRead32(active.address & ~3));
      } else {
        this._ramWrite32(active.address & ~3, this.spu.dmaReadWord());
      }
      active.address = (active.address + active.step) & 0xffffff;
      active.wordsDone++;
      active.wordInBlock++;
      this.counters.spuWords++;
      words++;
      if (active.sync === 0) {
        if (active.wordInBlock >= active.wordCount) {
          // Burst mode keeps MADR/BCR at their start values (model).
          this.counters.spuBlocks += 1;
          this.counters.spuTransfers += 1;
          this.chcr[channel] = (this.chcr[channel] & ~DMA_CHCR.START) >>> 0;
          this.spuActive = null;
          this._setSpuReadPause(false);
          this._setChannelFlag(channel);
          break;
        }
        active.cyclesToNext = DMA_SPU_WORD_CYCLES;
        continue;
      }
      if (active.wordInBlock >= active.blockSize) {
        this.madr[channel] = active.address;
        this.counters.spuBlocks += 1;
        const blocksLeft = active.blockCount - active.block - 1;
        this.bcr[channel] = (((blocksLeft & 0xffff) << 16) | active.blockSize) >>> 0;
        if (active.perSlice) this._setChannelFlag(channel);
        active.block++;
        active.wordInBlock = 0;
        if (active.block >= active.blockCount) {
          this.madr[channel] = active.address;
          this.bcr[channel] = active.blockSize & 0xffff;
          this.counters.spuTransfers += 1;
          this.chcr[channel] = (this.chcr[channel] & ~DMA_CHCR.START) >>> 0;
          this.spuActive = null;
          this._setSpuReadPause(false);
          this._setChannelFlag(channel);
          break;
        }
        active.atBlockStart = true;
        active.cyclesToNext = DMA_SPU_BLOCK_OVERHEAD_CYCLES;
        continue;
      }
      active.cyclesToNext = DMA_SPU_WORD_CYCLES;
    }
    return words;
  }

  /**
   * Round 49 bus conflict hook: called by PsxBus for CPU data accesses to main
   * RAM or SPU while DMA4 is active. Each access delays DMA4 by
   * DMA_SPU_CONFLICT_CYCLES and increments spuBusConflicts.
   */
  noteCpuBusAccess(access = {}) {
    if (!this.spuActive) return false;
    const isRam = access.type === 'ram';
    const isSpu = access.type === 'device' && access.region === 'spu';
    if (!isRam && !isSpu) return false;
    this.counters.spuBusConflicts += 1;
    this.spuActive.cyclesToNext += DMA_SPU_CONFLICT_CYCLES;
    return true;
  }

  // ---- channel 3: CD-ROM data -> RAM (Round 49) ----------------------------

  _cdromFifoHasData() {
    return !!(this.cdrom && this.cdrom.dataActive
      && this.cdrom.dataActive.pos < this.cdrom.dataActive.bytes.length);
  }

  _syncCdromResumeRegisters(resume) {
    const channel = DMA_CHANNEL.CDROM;
    this.madr[channel] = resume.address >>> 0;
    if (resume.sync === 1) {
      const blocksLeft = resume.blockCount - resume.block;
      this.bcr[channel] = (((blocksLeft & 0xffff) << 16) | resume.blockSize) >>> 0;
    }
  }

  _runCdrom() {
    const channel = DMA_CHANNEL.CDROM;
    let chcr = this.chcr[channel] >>> 0;
    const sync = (chcr >>> 9) & 3;
    const direction = chcr & 1;
    if (!this.cdrom) {
      this._stub(channel, 'no CD-ROM is connected');
      this.chcr[channel] = (chcr & ~(DMA_CHCR.START | DMA_CHCR.TRIGGER)) >>> 0;
      return;
    }
    if (direction === 1) {
      this._stub(channel, 'RAM->CDROM direction is not supported (CD-ROM is read-only)');
      this.chcr[channel] = (chcr & ~(DMA_CHCR.START | DMA_CHCR.TRIGGER)) >>> 0;
      return;
    }
    if (sync === 2 || sync === 3) {
      this._stub(channel, sync === 2 ? 'linked list mode (SyncMode 2) is not implemented' : 'reserved SyncMode 3 is not implemented');
      this.chcr[channel] = (chcr & ~(DMA_CHCR.START | DMA_CHCR.TRIGGER)) >>> 0;
      return;
    }
    if (!this._cdromFifoHasData()) {
      // Hardware waits for DRQSTS (BFRD loaded data); CHCR.24 stays set.
      this.waitingForCdrom = true;
      this.lastMessage = 'DMA channel 3 (CDROM) waits for CD data FIFO (BFRD/DRQSTS)';
      return;
    }
    this.waitingForCdrom = false;
    if (!this.cdromResume) {
      const step = (chcr & DMA_CHCR.STEP_BACKWARD) !== 0 ? -4 : 4;
      const bcr = this.bcr[channel] >>> 0;
      let resume;
      if (sync === 0) {
        const wordCount = (bcr & 0xffff) || 0x10000;
        resume = {
          sync: 0,
          step,
          address: this.madr[channel] & 0xffffff,
          wordCount,
          wordsDone: 0,
          blockSize: wordCount,
          blockCount: 1,
          block: 0,
          wordInBlock: 0,
          perSlice: (this.dicr & (1 << (DMA_DICR.MASK_SHIFT + channel))) !== 0,
        };
      } else {
        const blockSize = (bcr & 0xffff) || 0x10000;
        const blockCount = ((bcr >>> 16) & 0xffff) || 0x10000;
        resume = {
          sync: 1,
          step,
          address: this.madr[channel] & 0xffffff,
          wordCount: blockSize * blockCount,
          wordsDone: 0,
          blockSize,
          blockCount,
          block: 0,
          wordInBlock: 0,
          perSlice: (this.dicr & (1 << (DMA_DICR.MASK_SHIFT + channel))) !== 0,
        };
      }
      this.cdromResume = resume;
      chcr &= ~DMA_CHCR.TRIGGER;
      this.chcr[channel] = chcr >>> 0;
    }
    const resume = this.cdromResume;
    for (;;) {
      if (!this._cdromFifoHasData()) {
        // FIFO ran dry mid-transfer: keep START set, wait for the next BFRD.
        this._syncCdromResumeRegisters(resume);
        this.waitingForCdrom = true;
        this.lastMessage = 'DMA channel 3 (CDROM) waits for next CD data FIFO load (BFRD)';
        return;
      }
      if (resume.address >= DMA_RAM_WINDOW) {
        this.madr[channel] = resume.address >>> 0;
        this.chcr[channel] = (this.chcr[channel] & ~DMA_CHCR.START) >>> 0;
        this.cdromResume = null;
        this._raiseBusError(channel, resume.address);
        return;
      }
      let word = 0;
      for (let i = 0; i < 4; i++) word |= (this.cdrom.read8(2) & 0xff) << (i * 8);
      this._ramWrite32(resume.address & ~3, word >>> 0);
      resume.address = (resume.address + resume.step) & 0xffffff;
      resume.wordsDone++;
      resume.wordInBlock++;
      this.counters.cdromWords++;
      if (resume.sync === 0) {
        if (resume.wordInBlock >= resume.wordCount) {
          // Burst mode keeps MADR/BCR at their start values (model).
          this.counters.cdromBlocks += 1;
          this.counters.cdromTransfers += 1;
          this.cdromResume = null;
          this.chcr[channel] = (this.chcr[channel] & ~DMA_CHCR.START) >>> 0;
          this._setChannelFlag(channel);
          return;
        }
        continue;
      }
      if (resume.wordInBlock >= resume.blockSize) {
        this.madr[channel] = resume.address >>> 0;
        this.counters.cdromBlocks += 1;
        const blocksLeft = resume.blockCount - resume.block - 1;
        this.bcr[channel] = (((blocksLeft & 0xffff) << 16) | resume.blockSize) >>> 0;
        if (resume.perSlice) this._setChannelFlag(channel);
        resume.block++;
        resume.wordInBlock = 0;
        if (resume.block >= resume.blockCount) {
          this.madr[channel] = resume.address >>> 0;
          this.bcr[channel] = resume.blockSize & 0xffff;
          this.counters.cdromTransfers += 1;
          this.cdromResume = null;
          this.chcr[channel] = (this.chcr[channel] & ~DMA_CHCR.START) >>> 0;
          this._setChannelFlag(channel);
          return;
        }
      }
    }
  }

  // ---- channels 0/1: MDECin / MDECout (Round 50) ---------------------------

  _syncMdecResumeRegisters(channel, resume) {
    this.madr[channel] = resume.address >>> 0;
    if (resume.sync === 1) {
      const blocksLeft = resume.blockCount - resume.block;
      this.bcr[channel] = (((blocksLeft & 0xffff) << 16) | resume.blockSize) >>> 0;
    } else {
      this.bcr[channel] = (this.bcr[channel] & 0xffff0000) | (resume.blockSize & 0xffff);
    }
  }

  _runMdec(channel) {
    const isOut = channel === DMA_CHANNEL.MDEC_OUT;
    let chcr = this.chcr[channel] >>> 0;
    const sync = (chcr >>> 9) & 3;
    const direction = chcr & 1;
    if (!this.mdec) {
      this._stub(channel, 'no MDEC is connected');
      this.chcr[channel] = (chcr & ~(DMA_CHCR.START | DMA_CHCR.TRIGGER)) >>> 0;
      return;
    }
    // PSX-SPX: MDECin direction must be 1 (RAM->MDEC), MDECout direction 0.
    if (isOut ? direction !== 0 : direction !== 1) {
      this._stub(channel, isOut
        ? 'MDECout direction must be 0 (MDEC->RAM)'
        : 'MDECin direction must be 1 (RAM->MDEC)');
      this.chcr[channel] = (chcr & ~(DMA_CHCR.START | DMA_CHCR.TRIGGER)) >>> 0;
      return;
    }
    if (sync === 2 || sync === 3) {
      this._stub(channel, sync === 2 ? 'linked list mode (SyncMode 2) is not implemented' : 'reserved SyncMode 3 is not implemented');
      this.chcr[channel] = (chcr & ~(DMA_CHCR.START | DMA_CHCR.TRIGGER)) >>> 0;
      return;
    }
    const request = isOut ? this.mdec.hasOutputRequest() : this.mdec.hasInputRequest();
    if (!request) {
      // Wait for DREQ0/DREQ1 (parameters complete or decoded output ready).
      this.waitingForMdec[channel] = true;
      this.lastMessage = isOut
        ? 'DMA channel 1 (MDECout) waits for MDEC output (DREQ1/MDEC1.29)'
        : 'DMA channel 0 (MDECin) waits for MDEC parameter request (DREQ0/MDEC1.30)';
      return;
    }
    this.waitingForMdec[channel] = false;
    if (!this.mdecResume[channel]) {
      const step = (chcr & DMA_CHCR.STEP_BACKWARD) !== 0 ? -4 : 4;
      const bcr = this.bcr[channel] >>> 0;
      let resume;
      if (sync === 0) {
        const wordCount = (bcr & 0xffff) || 0x10000;
        resume = {
          sync: 0,
          step,
          startAddress: this.madr[channel] & 0xffffff,
          address: this.madr[channel] & 0xffffff,
          wordCount,
          wordsDone: 0,
          blockSize: wordCount,
          blockCount: 1,
          block: 0,
          wordInBlock: 0,
          perSlice: (this.dicr & (1 << (DMA_DICR.MASK_SHIFT + channel))) !== 0,
        };
      } else {
        const blockSize = (bcr & 0xffff) || 0x10000;
        const blockCount = ((bcr >>> 16) & 0xffff) || 0x10000;
        resume = {
          sync: 1,
          step,
          startAddress: this.madr[channel] & 0xffffff,
          address: this.madr[channel] & 0xffffff,
          wordCount: blockSize * blockCount,
          wordsDone: 0,
          blockSize,
          blockCount,
          block: 0,
          wordInBlock: 0,
          perSlice: (this.dicr & (1 << (DMA_DICR.MASK_SHIFT + channel))) !== 0,
        };
      }
      this.mdecResume[channel] = resume;
      chcr &= ~DMA_CHCR.TRIGGER;
      this.chcr[channel] = chcr >>> 0;
    }
    const resume = this.mdecResume[channel];
    const depth = this.mdec.depth & 3;
    const color = depth === MDEC_OUTPUT_DEPTH.BPP24 || depth === MDEC_OUTPUT_DEPTH.BPP15;
    const macroWords = mdecMacroblockWords(depth);
    for (;;) {
      if (isOut && !this.mdec.hasOutputRequest()) {
        this._syncMdecResumeRegisters(channel, resume);
        this.waitingForMdec[channel] = true;
        this.lastMessage = 'DMA channel 1 (MDECout) waits for more MDEC output (DREQ1)';
        return;
      }
      if (!isOut && !this.mdec.hasInputRequest()) {
        this._syncMdecResumeRegisters(channel, resume);
        this.waitingForMdec[channel] = true;
        this.lastMessage = 'DMA channel 0 (MDECin) waits for MDEC parameters (DREQ0)';
        return;
      }
      if (resume.address >= DMA_RAM_WINDOW) {
        this.madr[channel] = resume.address >>> 0;
        this.chcr[channel] = (this.chcr[channel] & ~DMA_CHCR.START) >>> 0;
        this.mdecResume[channel] = null;
        this._raiseBusError(channel, resume.address);
        return;
      }
      let destAddress = resume.address & ~3;
      if (isOut && resume.step > 0 && color) {
        const wordInMacro = resume.wordsDone % macroWords;
        const macroStart = ((resume.startAddress + Math.floor(resume.wordsDone / macroWords) * macroWords * 4) & 0xffffff);
        const rasterOffset = mdecRasterWordIndex(wordInMacro, depth);
        destAddress = (macroStart + rasterOffset * 4) & 0xffffff;
        if (destAddress >= DMA_RAM_WINDOW) {
          this.madr[channel] = destAddress;
          this.chcr[channel] = (this.chcr[channel] & ~DMA_CHCR.START) >>> 0;
          this.mdecResume[channel] = null;
          this._raiseBusError(channel, destAddress);
          return;
        }
      }
      if (isOut) {
        const word = this.mdec.read32(0) >>> 0;
        this._ramWrite32(destAddress, word);
        this.counters.mdecOutWords++;
      } else {
        const word = this._ramRead32(resume.address & ~3);
        this.mdec.write32(0, word);
        this.counters.mdecInWords++;
      }
      resume.address = (resume.address + resume.step) & 0xffffff;
      resume.wordsDone++;
      resume.wordInBlock++;
      if (resume.sync === 0) {
        if (resume.wordInBlock >= resume.wordCount) {
          this.madr[channel] = resume.address >>> 0;
          this.bcr[channel] = (this.bcr[channel] & 0xffff0000) | (resume.blockSize & 0xffff);
          if (isOut) {
            this.counters.mdecOutBlocks += 1;
            this.counters.mdecOutTransfers += 1;
          } else {
            this.counters.mdecInBlocks += 1;
            this.counters.mdecInTransfers += 1;
          }
          this.mdecResume[channel] = null;
          this.chcr[channel] = (this.chcr[channel] & ~DMA_CHCR.START) >>> 0;
          this._setChannelFlag(channel);
          return;
        }
        continue;
      }
      if (resume.wordInBlock >= resume.blockSize) {
        this.madr[channel] = resume.address >>> 0;
        if (isOut) this.counters.mdecOutBlocks += 1;
        else this.counters.mdecInBlocks += 1;
        const blocksLeft = resume.blockCount - resume.block - 1;
        this.bcr[channel] = (((blocksLeft & 0xffff) << 16) | resume.blockSize) >>> 0;
        if (resume.perSlice) this._setChannelFlag(channel);
        resume.block++;
        resume.wordInBlock = 0;
        if (resume.block >= resume.blockCount) {
          this.madr[channel] = resume.address >>> 0;
          this.bcr[channel] = resume.blockSize & 0xffff;
          if (isOut) this.counters.mdecOutTransfers += 1;
          else this.counters.mdecInTransfers += 1;
          this.mdecResume[channel] = null;
          this.chcr[channel] = (this.chcr[channel] & ~DMA_CHCR.START) >>> 0;
          this._setChannelFlag(channel);
          return;
        }
      }
    }
  }

  /** Versioned DMA block: channel registers, DICR/IRQ state, counters and OT tracker. */
  saveState() {
    return {
      system: DMA_SAVE_STATE_SYSTEM,
      block: DMA_SAVE_STATE_BLOCK,
      version: DMA_SAVE_STATE_VERSION,
      state: {
        madr: Array.from(this.madr, (value) => value >>> 0),
        bcr: Array.from(this.bcr, (value) => value >>> 0),
        chcr: Array.from(this.chcr, (value) => value >>> 0),
        dpcr: this.dpcr >>> 0,
        dicr: this.dicr >>> 0,
        irqLine: this.irqLine,
        irq3Pulses: this.irq3Pulses,
        busErrors: this.busErrors,
        stubTransfers: this.stubTransfers,
        lastMessage: this.lastMessage,
        stubMessages: [...this.stubMessages],
        waitingForGpu: this.waitingForGpu,
        waitingForSpu: this.waitingForSpu,
        waitingForCdrom: this.waitingForCdrom,
        waitingForMdec: this.waitingForMdec.map(Boolean),
        mdec: this.mdec ? this.mdec.saveState() : null,
        spuActive: this.spuActive ? { ...this.spuActive } : null,
        cdromResume: this.cdromResume ? { ...this.cdromResume } : null,
        mdecResume: this.mdecResume.map((entry) => (entry ? { ...entry } : null)),
        counters: { ...this.counters },
        orderingTable: this.getOrderingTable(),
      },
    };
  }

  loadState(block) {
    if (!block || typeof block !== 'object') return false;
    const blockName = typeof block.block === 'string' ? block.block.toLowerCase() : '';
    if (blockName && blockName !== DMA_SAVE_STATE_BLOCK && blockName !== 'psx_dma' && blockName !== 'dma') {
      throw new RangeError(`Unsupported PSX save-state block '${block.block}' for DMA`);
    }
    const version = Number(block.version ?? 0);
    if (version > DMA_SAVE_STATE_VERSION) {
      throw new RangeError(`Unsupported DMA save-state version ${version} (max ${DMA_SAVE_STATE_VERSION})`);
    }
    const state = block.state && typeof block.state === 'object' ? block.state : block;
    if (!state || typeof state !== 'object') return false;
    const num = (value, fallback = 0) => {
      const number = Number(value);
      return Number.isFinite(number) ? number : fallback;
    };
    this.reset();
    const restoreArray = (target, source) => {
      if (!Array.isArray(source)) return;
      for (let i = 0; i < DMA_CHANNEL_COUNT && i < source.length; i++) target[i] = num(source[i]) >>> 0;
    };
    restoreArray(this.madr, state.madr);
    restoreArray(this.bcr, state.bcr);
    restoreArray(this.chcr, state.chcr);
    // Channel 6 keeps its forced bit 1 read-back like a register write would.
    this.chcr[DMA_CHANNEL.OTC] = (this.chcr[DMA_CHANNEL.OTC] & ~0x00000002) | CHCR6_FORCED_BITS;
    this.dpcr = num(state.dpcr, DMA_DPCR_RESET) >>> 0;
    this.dicr = num(state.dicr) >>> 0;
    this.irqLine = !!state.irqLine;
    this.irq3Pulses = Math.max(0, Math.trunc(num(state.irq3Pulses)));
    this.busErrors = Math.max(0, Math.trunc(num(state.busErrors)));
    this.stubTransfers = Math.max(0, Math.trunc(num(state.stubTransfers)));
    this.lastMessage = typeof state.lastMessage === 'string' ? state.lastMessage : '';
    this.stubMessages = Array.isArray(state.stubMessages)
      ? state.stubMessages.filter((message) => typeof message === 'string').slice(-64)
      : [];
    this.waitingForGpu = !!state.waitingForGpu;
    this.waitingForSpu = !!state.waitingForSpu;
    this.waitingForCdrom = !!state.waitingForCdrom;
    this.waitingForMdec = [0, 1].map((index) => !!state.waitingForMdec?.[index]);
    if (this.mdec) {
      if (state.mdec && typeof state.mdec === 'object') this.mdec.loadState(state.mdec);
      else this.mdec.reset();
    }
    this.spuActive = state.spuActive && typeof state.spuActive === 'object' ? { ...state.spuActive } : null;
    this.cdromResume = state.cdromResume && typeof state.cdromResume === 'object' ? { ...state.cdromResume } : null;
    this.mdecResume = [0, 1].map((index) => (state.mdecResume?.[index] && typeof state.mdecResume[index] === 'object'
      ? { ...state.mdecResume[index] }
      : null));
    this._setSpuReadPause(!!(this.spuActive && this.spuActive.direction === 0));
    const counters = state.counters && typeof state.counters === 'object' ? state.counters : {};
    this.counters = {
      gpuBlocks: Math.max(0, Math.trunc(num(counters.gpuBlocks))),
      spuWords: Math.max(0, Math.trunc(num(counters.spuWords))),
      spuBlocks: Math.max(0, Math.trunc(num(counters.spuBlocks))),
      spuTransfers: Math.max(0, Math.trunc(num(counters.spuTransfers))),
      spuBusConflicts: Math.max(0, Math.trunc(num(counters.spuBusConflicts))),
      spuCycles: Math.max(0, Math.trunc(num(counters.spuCycles))),
      cdromWords: Math.max(0, Math.trunc(num(counters.cdromWords))),
      cdromBlocks: Math.max(0, Math.trunc(num(counters.cdromBlocks))),
      cdromTransfers: Math.max(0, Math.trunc(num(counters.cdromTransfers))),
      mdecInWords: Math.max(0, Math.trunc(num(counters.mdecInWords))),
      mdecInBlocks: Math.max(0, Math.trunc(num(counters.mdecInBlocks))),
      mdecInTransfers: Math.max(0, Math.trunc(num(counters.mdecInTransfers))),
      mdecOutWords: Math.max(0, Math.trunc(num(counters.mdecOutWords))),
      mdecOutBlocks: Math.max(0, Math.trunc(num(counters.mdecOutBlocks))),
      mdecOutTransfers: Math.max(0, Math.trunc(num(counters.mdecOutTransfers))),
    };
    if (state.orderingTable && typeof state.orderingTable === 'object') {
      this.setOrderingTable(state.orderingTable);
    }
    return true;
  }
}

export { PsxDma as Dma };
