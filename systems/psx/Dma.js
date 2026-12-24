/**
 * PolyCore – PlayStation 1 DMA controller (channels 2 GPU and 6 OTC).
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
 * - all DMA transfers run synchronously inside the CHCR/DPCR write; there is
 *   no cycle timing, chopping, CPU stall, channel priority arbitration, bus
 *   request delay or FIFO back-pressure. GPUSTAT ready bits represent the
 *   command parser state, not a timed GPU busy period.
 * - DMA addresses use the default 8 MiB RAM window (000000h-7FFFFFh); the
 *   2 MiB main RAM is mirrored inside that window. Addresses >= 800000h raise
 *   the bus-error flag (bit 15).
 * - channel 2 GPU->RAM direction, burst mode (SyncMode 0) and reserved mode 3
 *   are stubs with a clear message; channels 0,1,3,4,5 (MDECin/MDECout/
 *   CDROM/SPU/PIO) have working registers but their transfers are stubs with a
 *   clear message in `lastMessage` / `stubMessages`.
 * - CHCR writable-bit masks and the exact read-back of unused bits are the
 *   model choice; CHCR bit 24 auto-clears on completion and bit 28 on start.
 */
import { PSX_RAM_SIZE } from './Memory.js';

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
export const DMA_IMPLEMENTED_CHANNELS = Object.freeze([2, 6]);
export const DMA_STUB_CHANNELS = Object.freeze([0, 1, 3, 4, 5]);

export const DMA_DPCR_RESET = 0x07654321;
export const DMA_RAM_WINDOW = 0x800000; // default 8 MiB main-RAM window
export const DMA_END_MARKER = 0xffffff;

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
    this.reset();
    if (this.gpu) {
      // GP1(04h) controls whether DMA2 may send words to GP0.
      this.gpu.onDmaDirectionChange = () => this._serviceChannel(DMA_CHANNEL.GPU);
    }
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
    return this;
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
      case DMA_CHANNEL.OTC:
        this._runOtc();
        break;
      case DMA_CHANNEL.GPU:
        this._runGpu();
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
    const perSlice = (this.dicr & (1 << channel)) !== 0;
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
    const perNode = (this.dicr & (1 << channel)) !== 0;
    let address = this.madr[channel] & 0xffffff;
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
  }
}

export { PsxDma as Dma };
