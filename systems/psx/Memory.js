/**
 * PolyCore – PlayStation 1 address map, physical regions and bus.
 *
 * Virtual map (R3000A, 32-bit, little-endian):
 * - KUSEG 00000000h-7FFFFFFFh: translated through the TLB by the CPU (Round
 *   44 model). The legacy PsxBus virtual read/write API keeps its direct
 *   KUSEG = physical & 1FFFFFFFh mapping for existing tests/debug callers.
 * - KSEG0 80000000h-9FFFFFFFh: cached direct mapping, physical = address &
 *   1FFFFFFFh.
 * - KSEG1 A0000000h-BFFFFFFFh: uncached direct mapping, same physical mask;
 *   bypasses the I-cache and the scratchpad (PSX-SPX).
 * - KSEG2 C0000000h-FFFFFFFFh: TLB-translated in the CPU, except the
 *   CPU-internal Cache-Control register window FFFE0000h-FFFE01FFh (BCC at
 *   FFFE0130h). The legacy bus marks KSEG2 unmapped.
 *
 * Physical regions (29-bit, 00000000h-1FFFFFFFh):
 * - main RAM: 2 MiB (00000000h-001FFFFFh), mirrored across the first 8 MiB
 *   (00000000h-007FFFFFh, physical modulo 2 MiB; PSX-SPX RAM mirror). Physical
 *   addresses 00800000h and above are not RAM; unpopulated gaps read 0 and
 *   ignore writes.
 * - scratchpad: 1 KiB (1F800000h-1F8003FFh), enabled only when BCC.RAM and
 *   BCC.DS are set (CPU passes allowScratchpad); KSEG1 alias 3F800000->
 *   BF800000h is unmapped. Outside the 1 KiB window reads 0 / ignores writes.
 * - expansion 1 (DEV0): 8 MiB window 1F000000h-1F7FFFFFh (PSX-SPX: default
 *   512 KiB, max 8 MiB). Optional `expansion` backing array (writable in this
 *   model); without backing reads 0 and ignores writes; beyond the window
 *   unmapped.
 * - expansion 2 (DEV8): 8 KiB 1F802000h-1F803FFFh; expansion 3 (DEV1): 2 MiB
 *   1FA00000h-1FBFFFFFh. Unpopulated windows read 0 / ignore writes; devices
 *   can be mapped over them with mapRegion().
 * - HW registers (I/O): 4 KiB 1F801000h-1F801FFFh. Only ranges registered
 *   with mapRegion() answer; unpopulated addresses read 0 / ignore writes and
 *   count as unmapped. Gaps 1F800400h-1F800FFFh are unmapped.
 * - BIOS ROM: 512 KiB 1FC00000h-1FC7FFFFh. Optional `bios` backing (loadBios
 *   or options.bios); writes are always ignored and counted (biosWrites);
 *   reads without backing return 0; beyond 1FC7FFFFh unmapped.
 *
 * Device interface (all methods optional; addresses are physical, offsets
 * relative to the mapped region):
 *   read8(offset, address), read16(offset, address), read32(offset, address)
 *   write8(offset, address, value), write16(...), write32(...)
 * A generic `read(offset, address)` / `write(offset, address, value)` 8-bit
 * fallback is also accepted. Missing typed methods are assembled from bytes.
 */
export const PSX_RAM_SIZE = 2 * 1024 * 1024;
export const PSX_RAM_MIRROR_SIZE = 4 * PSX_RAM_SIZE;
export const PSX_PHYSICAL_MASK = 0x1fffffff;
export const PSX_PHYSICAL_SPACE = 0x20000000;

export const PSX_SCRATCHPAD_START = 0x1f800000;
export const PSX_SCRATCHPAD_SIZE = 0x400;
export const PSX_SCRATCHPAD_END = PSX_SCRATCHPAD_START + PSX_SCRATCHPAD_SIZE - 1;

export const PSX_IO_START = 0x1f801000;
export const PSX_IO_SIZE = 0x1000;
export const PSX_IO_END = PSX_IO_START + PSX_IO_SIZE - 1;

export const PSX_EXPANSION1_START = 0x1f000000;
export const PSX_EXPANSION1_SIZE = 0x800000;
export const PSX_EXPANSION1_END = PSX_EXPANSION1_START + PSX_EXPANSION1_SIZE - 1;

export const PSX_EXPANSION2_START = 0x1f802000;
export const PSX_EXPANSION2_SIZE = 0x2000;
export const PSX_EXPANSION2_END = PSX_EXPANSION2_START + PSX_EXPANSION2_SIZE - 1;

export const PSX_EXPANSION3_START = 0x1fa00000;
export const PSX_EXPANSION3_SIZE = 0x200000;
export const PSX_EXPANSION3_END = PSX_EXPANSION3_START + PSX_EXPANSION3_SIZE - 1;

export const PSX_BIOS_START = 0x1fc00000;
export const PSX_BIOS_SIZE = 0x80000;
export const PSX_BIOS_END = PSX_BIOS_START + PSX_BIOS_SIZE - 1;

/**
 * Documented physical region table (sizes and out-of-range/unpopulated
 * behaviour). `window` is the decoded span in physical address space when it
 * differs from `size` (RAM mirror, expansion maximum windows).
 */
export const PSX_MEMORY_REGIONS = Object.freeze([
  Object.freeze({
    name: 'main-ram',
    start: 0x00000000,
    end: PSX_RAM_MIRROR_SIZE - 1,
    size: PSX_RAM_SIZE,
    window: PSX_RAM_MIRROR_SIZE,
    mirrored: true,
    writable: true,
    behavior: '2 MiB RAM mirrored across the first 8 MiB (modulo 2 MiB); physical >= 00800000h is unmapped (read 0, write ignored)',
  }),
  Object.freeze({
    name: 'scratchpad',
    start: PSX_SCRATCHPAD_START,
    end: PSX_SCRATCHPAD_END,
    size: PSX_SCRATCHPAD_SIZE,
    window: PSX_SCRATCHPAD_SIZE,
    mirrored: false,
    writable: true,
    behavior: '1 KiB D-RAM; KSEG1 alias and disabled BCC.RAM/DS are unmapped; outside reads 0 / writes ignored',
  }),
  Object.freeze({
    name: 'expansion1',
    start: PSX_EXPANSION1_START,
    end: PSX_EXPANSION1_END,
    size: 0x80000,
    window: PSX_EXPANSION1_SIZE,
    mirrored: false,
    writable: true,
    behavior: 'DEV0 window 8 MiB (default 512 KiB, max 8 MiB); optional backing array; unpopulated reads 0 / writes ignored',
  }),
  Object.freeze({
    name: 'io',
    start: PSX_IO_START,
    end: PSX_IO_END,
    size: PSX_IO_SIZE,
    window: PSX_IO_SIZE,
    mirrored: false,
    writable: true,
    behavior: '4 KiB HW register window; mapped devices answer, gaps and unmapped registers read 0 / writes ignored (counted unmapped)',
  }),
  Object.freeze({
    name: 'expansion2',
    start: PSX_EXPANSION2_START,
    end: PSX_EXPANSION2_END,
    size: PSX_EXPANSION2_SIZE,
    window: PSX_EXPANSION2_SIZE,
    mirrored: false,
    writable: true,
    behavior: 'DEV8 8 KiB window; mapRegion() device or unpopulated (read 0 / writes ignored)',
  }),
  Object.freeze({
    name: 'expansion3',
    start: PSX_EXPANSION3_START,
    end: PSX_EXPANSION3_END,
    size: PSX_EXPANSION3_SIZE,
    window: PSX_EXPANSION3_SIZE,
    mirrored: false,
    writable: true,
    behavior: 'DEV1 2 MiB window; mapRegion() device or unpopulated (read 0 / writes ignored)',
  }),
  Object.freeze({
    name: 'bios',
    start: PSX_BIOS_START,
    end: PSX_BIOS_END,
    size: PSX_BIOS_SIZE,
    window: PSX_BIOS_SIZE,
    mirrored: false,
    writable: false,
    behavior: '512 KiB BIOS ROM; read-only (writes ignored/counted), optional backing; beyond 1FC7FFFFh unmapped',
  }),
]);

export const PSX_REGION = Object.freeze({
  KUSEG: 'KUSEG',
  KSEG0: 'KSEG0',
  KSEG1: 'KSEG1',
  KSEG2: 'KSEG2',
});

export const PSX_REGION_RANGES = Object.freeze({
  KUSEG: Object.freeze({ start: 0x00000000, end: 0x7fffffff }),
  KSEG0: Object.freeze({ start: 0x80000000, end: 0x9fffffff }),
  KSEG1: Object.freeze({ start: 0xa0000000, end: 0xbfffffff }),
  KSEG2: Object.freeze({ start: 0xc0000000, end: 0xffffffff }),
});

/** Decode the virtual-address region of an R3000A address. */
export function psxAddressRegion(address) {
  const a = address >>> 0;
  if (a < 0x80000000) return { name: PSX_REGION.KUSEG, cached: true };
  if (a < 0xa0000000) return { name: PSX_REGION.KSEG0, cached: true };
  if (a < 0xc0000000) return { name: PSX_REGION.KSEG1, cached: false };
  return { name: PSX_REGION.KSEG2, cached: true };
}

/**
 * Legacy virtual-to-physical translation stub used by the direct PsxBus API
 * and the frontend adapter. The CPU translates KUSEG/KSEG2 through PsxTlb.
 * KSEG0/KSEG1/KUSEG share the 29-bit physical mask here; KSEG2 is unmapped.
 */
export class PsxMemoryMap {
  translate(address) {
    const a = address >>> 0;
    const region = psxAddressRegion(a);
    if (region.name === PSX_REGION.KSEG2) {
      return { ...region, mapped: false, physical: null };
    }
    return { ...region, mapped: true, physical: a & PSX_PHYSICAL_MASK };
  }
}

function normalizeBacking(bytes, size) {
  if (!bytes || typeof bytes.length !== 'number') return null;
  const target = new Uint8Array(size);
  const count = Math.min(bytes.length, size);
  for (let i = 0; i < count; i++) target[i] = bytes[i] & 0xff;
  return target;
}

export class PsxBus {
  constructor(options = {}) {
    const ramSize = options.ramSize ?? PSX_RAM_SIZE;
    if (!Number.isInteger(ramSize) || ramSize < 0 || ramSize > PSX_PHYSICAL_SPACE) {
      throw new RangeError(`Invalid PSX RAM size ${ramSize}`);
    }
    this.map = options.map ?? new PsxMemoryMap();
    this.ramSize = ramSize;
    this.ram = new Uint8Array(ramSize);
    this.scratchpad = new Uint8Array(PSX_SCRATCHPAD_SIZE);
    this.bios = normalizeBacking(options.bios, PSX_BIOS_SIZE);
    this.expansion = normalizeBacking(options.expansion, PSX_EXPANSION1_SIZE);
    /** @type {{start:number,end:number,device:object,name:string}[]} */
    this.regions = [];
    this.unmappedReads = 0;
    this.unmappedWrites = 0;
    this.scratchpadReads = 0;
    this.scratchpadWrites = 0;
    this.biosReads = 0;
    this.biosWrites = 0;
    this.expansionReads = 0;
    this.expansionWrites = 0;
    this.peekReads = 0;
    this.peekDeviceSkips = 0;
    this.lastMappedRegion = null;
    /** True after legacy loadWords() placed a program at a KUSEG address. */
    this.legacyKusegPreloaded = false;
    /**
     * Optional CPU-side RAM write hook (Round 47): called after a CPU store
     * (R3000A._writePhysical passes source:'cpu') writes main RAM, never for
     * DMA or debug/legacy bus writes. Arguments: (offset, width, value).
     */
    this.onCpuRamWrite = null;
    /** Round 49: CPU data-bus access hook (DMA4 bus conflicts). */
    this.onCpuBusAccess = null;
  }

  loadBios(bytes) {
    this.bios = normalizeBacking(bytes, PSX_BIOS_SIZE);
    return !!this.bios;
  }

  /** Map a physical address range to a device. No overlap with RAM/others. */
  mapRegion(start, end, device, name = '') {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start ||
      end >= PSX_PHYSICAL_SPACE) {
      throw new RangeError(`Invalid PSX bus range 0x${start.toString(16)}-0x${end.toString(16)}`);
    }
    if (!device || (typeof device !== 'object' && typeof device !== 'function')) {
      throw new TypeError('PSX bus device must be an object');
    }
    if (start < this.ramSize) {
      throw new RangeError(`PSX bus range 0x${start.toString(16)} overlaps main RAM`);
    }
    for (const region of this.regions) {
      if (start <= region.end && end >= region.start) {
        throw new RangeError(`PSX bus range 0x${start.toString(16)} overlaps ${region.name || 'region'}`);
      }
    }
    const region = { start, end, device, name };
    this.regions.push(region);
    this.regions.sort((a, b) => a.start - b.start);
    return region;
  }

  unmapRegion(region) {
    const index = this.regions.indexOf(region);
    if (index >= 0) this.regions.splice(index, 1);
    return index >= 0;
  }

  /** Legacy virtual translation (direct map, no TLB); null when unmapped. */
  physicalAddress(address) {
    return this.map.translate(address).physical;
  }

  findRegion(physical, width = 1) {
    const end = physical + width - 1;
    for (const region of this.regions) {
      if (physical >= region.start && end <= region.end) return region;
    }
    return null;
  }

  // ---- RAM helpers (physical offsets inside RAM) ---------------------------

  readRam8(physical) {
    return this.ram[physical] & 0xff;
  }

  writeRam8(physical, value) {
    this.ram[physical] = value & 0xff;
  }

  readRam16(physical) {
    return (this.ram[physical] | (this.ram[physical + 1] << 8)) >>> 0;
  }

  writeRam16(physical, value) {
    this.ram[physical] = value & 0xff;
    this.ram[physical + 1] = (value >>> 8) & 0xff;
  }

  readRam32(physical) {
    return (
      this.ram[physical] |
      (this.ram[physical + 1] << 8) |
      (this.ram[physical + 2] << 16) |
      (this.ram[physical + 3] << 24)
    ) >>> 0;
  }

  writeRam32(physical, value) {
    this.ram[physical] = value & 0xff;
    this.ram[physical + 1] = (value >>> 8) & 0xff;
    this.ram[physical + 2] = (value >>> 16) & 0xff;
    this.ram[physical + 3] = (value >>> 24) & 0xff;
  }

  deviceRead8(region, offset, address) {
    const device = region.device;
    if (typeof device.read8 === 'function') return device.read8(offset, address) & 0xff;
    if (typeof device.read === 'function') return device.read(offset, address) & 0xff;
    return 0;
  }

  deviceWrite8(region, offset, address, value) {
    const device = region.device;
    if (typeof device.write8 === 'function') device.write8(offset, address, value & 0xff);
    else if (typeof device.write === 'function') device.write(offset, address, value & 0xff);
  }

  /**
   * Classify a physical access. Returns one of:
   * {type:'ram', offset}, {type:'scratchpad', offset}, {type:'device', region,
   * offset}, {type:'bios', offset}, {type:'expansion', regionName, offset},
   * {type:'unmapped'}.
   */
  _classifyPhysical(physical, width = 1, allowScratchpad = true) {
    const start = physical >>> 0;
    const end = start + width - 1;
    if (start >= PSX_PHYSICAL_SPACE || end >= PSX_PHYSICAL_SPACE) return { type: 'unmapped' };
    if (this.ramSize > 0) {
      const mirroring = this.ramSize === PSX_RAM_SIZE;
      if (mirroring && end < PSX_RAM_MIRROR_SIZE) {
        return { type: 'ram', offset: start % this.ramSize };
      }
      if (!mirroring && end < this.ramSize) {
        return { type: 'ram', offset: start };
      }
    }
    if (allowScratchpad && start >= PSX_SCRATCHPAD_START && end <= PSX_SCRATCHPAD_END) {
      return { type: 'scratchpad', offset: start - PSX_SCRATCHPAD_START };
    }
    const region = this.findRegion(start, width);
    if (region) return { type: 'device', region, offset: start - region.start };
    if (start >= PSX_BIOS_START && end <= PSX_BIOS_END) {
      return { type: 'bios', offset: start - PSX_BIOS_START };
    }
    if (start >= PSX_EXPANSION1_START && end <= PSX_EXPANSION1_END) {
      return { type: 'expansion', regionName: 'expansion1', offset: start - PSX_EXPANSION1_START };
    }
    if (start >= PSX_EXPANSION2_START && end <= PSX_EXPANSION2_END) {
      return { type: 'expansion', regionName: 'expansion2', offset: start - PSX_EXPANSION2_START };
    }
    if (start >= PSX_EXPANSION3_START && end <= PSX_EXPANSION3_END) {
      return { type: 'expansion', regionName: 'expansion3', offset: start - PSX_EXPANSION3_START };
    }
    return { type: 'unmapped' };
  }

  // ---- Physical access API (used by the CPU after TLB/segment translation) --

  readPhysical8(physical, options = {}) {
    return this._readPhysical(physical >>> 0, 1, options.allowScratchpad !== false) & 0xff;
  }

  readPhysical16(physical, options = {}) {
    return this._readPhysical(physical >>> 0, 2, options.allowScratchpad !== false) & 0xffff;
  }

  readPhysical32(physical, options = {}) {
    return this._readPhysical(physical >>> 0, 4, options.allowScratchpad !== false) >>> 0;
  }

  writePhysical8(physical, value, options = {}) {
    this._writePhysical(physical >>> 0, 1, value & 0xff, options.allowScratchpad !== false, options.source === 'cpu');
  }

  writePhysical16(physical, value, options = {}) {
    this._writePhysical(physical >>> 0, 2, value & 0xffff, options.allowScratchpad !== false, options.source === 'cpu');
  }

  writePhysical32(physical, value, options = {}) {
    this._writePhysical(physical >>> 0, 4, value >>> 0, options.allowScratchpad !== false, options.source === 'cpu');
  }

  _readPhysical(physical, width, allowScratchpad) {
    const access = this._classifyPhysical(physical, width, allowScratchpad);
    if (typeof this.onCpuBusAccess === 'function'
      && (access.type === 'ram' || (access.type === 'device' && access.region.name === 'spu'))) {
      this.onCpuBusAccess({ type: access.type, region: access.region?.name ?? null, offset: access.offset, width, write: false });
    }
    switch (access.type) {
      case 'ram':
        this.lastMappedRegion = 'main-ram';
        if (width === 1) return this.readRam8(access.offset);
        if (width === 2) return this.readRam16(access.offset);
        return this.readRam32(access.offset);
      case 'scratchpad': {
        this.lastMappedRegion = 'scratchpad';
        this.scratchpadReads++;
        if (width === 1) return this.scratchpad[access.offset] & 0xff;
        if (width === 2) {
          return (this.scratchpad[access.offset] | (this.scratchpad[access.offset + 1] << 8)) & 0xffff;
        }
        return (
          this.scratchpad[access.offset] |
          (this.scratchpad[access.offset + 1] << 8) |
          (this.scratchpad[access.offset + 2] << 16) |
          (this.scratchpad[access.offset + 3] << 24)
        ) >>> 0;
      }
      case 'device': {
        const region = access.region;
        this.lastMappedRegion = region.name || null;
        if (width === 1) return this.deviceRead8(region, access.offset, physical);
        if (width === 2) {
          if (typeof region.device.read16 === 'function') {
            return region.device.read16(access.offset, physical) & 0xffff;
          }
          const lo = this.deviceRead8(region, access.offset, physical);
          const hi = this.deviceRead8(region, access.offset + 1, physical + 1);
          return (lo | (hi << 8)) & 0xffff;
        }
        if (typeof region.device.read32 === 'function') {
          return region.device.read32(access.offset, physical) >>> 0;
        }
        let value = 0;
        for (let i = 0; i < 4; i++) {
          value |= this.deviceRead8(region, access.offset + i, physical + i) << (i * 8);
        }
        return value >>> 0;
      }
      case 'bios': {
        this.lastMappedRegion = 'bios';
        this.biosReads++;
        if (!this.bios) return 0;
        let value = 0;
        for (let i = 0; i < width; i++) value |= this.bios[access.offset + i] << (i * 8);
        return value >>> 0;
      }
      case 'expansion': {
        this.lastMappedRegion = access.regionName;
        this.expansionReads++;
        if (access.regionName !== 'expansion1' || !this.expansion) return 0;
        let value = 0;
        for (let i = 0; i < width; i++) {
          const offset = access.offset + i;
          if (offset < this.expansion.length) value |= this.expansion[offset] << (i * 8);
        }
        return value >>> 0;
      }
      default:
        this.unmappedReads++;
        return 0;
    }
  }

  _writePhysical(physical, width, value, allowScratchpad, fromCpu = false) {
    const access = this._classifyPhysical(physical, width, allowScratchpad);
    if (typeof this.onCpuBusAccess === 'function'
      && (access.type === 'ram' || (access.type === 'device' && access.region.name === 'spu'))) {
      this.onCpuBusAccess({ type: access.type, region: access.region?.name ?? null, offset: access.offset, width, write: true });
    }
    switch (access.type) {
      case 'ram':
        this.lastMappedRegion = 'main-ram';
        if (width === 1) this.writeRam8(access.offset, value);
        else if (width === 2) this.writeRam16(access.offset, value);
        else this.writeRam32(access.offset, value);
        if (fromCpu && typeof this.onCpuRamWrite === 'function') {
          this.onCpuRamWrite(access.offset, width, value >>> 0);
        }
        return;
      case 'scratchpad': {
        this.lastMappedRegion = 'scratchpad';
        this.scratchpadWrites++;
        for (let i = 0; i < width; i++) {
          this.scratchpad[access.offset + i] = (value >>> (i * 8)) & 0xff;
        }
        return;
      }
      case 'device': {
        const region = access.region;
        this.lastMappedRegion = region.name || null;
        if (width === 1) {
          this.deviceWrite8(region, access.offset, physical, value);
        } else if (width === 2) {
          if (typeof region.device.write16 === 'function') {
            region.device.write16(access.offset, physical, value & 0xffff);
          } else {
            this.deviceWrite8(region, access.offset, physical, value & 0xff);
            this.deviceWrite8(region, access.offset + 1, physical + 1, (value >>> 8) & 0xff);
          }
        } else if (typeof region.device.write32 === 'function') {
          region.device.write32(access.offset, physical, value >>> 0);
        } else {
          for (let i = 0; i < 4; i++) {
            this.deviceWrite8(region, access.offset + i, physical + i, (value >>> (i * 8)) & 0xff);
          }
        }
        return;
      }
      case 'bios':
        this.lastMappedRegion = 'bios';
        this.biosWrites++;
        return;
      case 'expansion': {
        this.lastMappedRegion = access.regionName;
        this.expansionWrites++;
        if (access.regionName !== 'expansion1' || !this.expansion) return;
        for (let i = 0; i < width; i++) {
          const offset = access.offset + i;
          if (offset < this.expansion.length) this.expansion[offset] = (value >>> (i * 8)) & 0xff;
        }
        return;
      }
      default:
        this.unmappedWrites++;
    }
  }

  /**
   * Side-effect-free physical reads (I-cache fills, debug peeks). A device
   * region returns 0 without calling any device method; counters used for
   * read diagnostics are not changed (only peekReads/peekDeviceSkips).
   */
  peekPhysical32(physical, options = {}) {
    const start = physical >>> 0;
    this.peekReads++;
    const allowScratchpad = options.allowScratchpad !== false;
    const access = this._classifyPhysical(start, 4, allowScratchpad);
    if (access.type === 'device') {
      this.peekDeviceSkips++;
      return 0;
    }
    if (access.type === 'ram') return this.readRam32(access.offset);
    if (access.type === 'scratchpad') {
      return (
        this.scratchpad[access.offset] |
        (this.scratchpad[access.offset + 1] << 8) |
        (this.scratchpad[access.offset + 2] << 16) |
        (this.scratchpad[access.offset + 3] << 24)
      ) >>> 0;
    }
    if (access.type === 'bios') {
      if (!this.bios) return 0;
      return (
        this.bios[access.offset] |
        (this.bios[access.offset + 1] << 8) |
        (this.bios[access.offset + 2] << 16) |
        (this.bios[access.offset + 3] << 24)
      ) >>> 0;
    }
    if (access.type === 'expansion') {
      if (access.regionName !== 'expansion1' || !this.expansion) return 0;
      let value = 0;
      for (let i = 0; i < 4; i++) {
        const offset = access.offset + i;
        if (offset < this.expansion.length) value |= this.expansion[offset] << (i * 8);
      }
      return value >>> 0;
    }
    return 0;
  }

  peekPhysical8(physical, options = {}) {
    this.peekReads++;
    const allowScratchpad = options.allowScratchpad !== false;
    const access = this._classifyPhysical(physical >>> 0, 1, allowScratchpad);
    if (access.type === 'device') {
      this.peekDeviceSkips++;
      return 0;
    }
    if (access.type === 'ram') return this.readRam8(access.offset);
    if (access.type === 'scratchpad') return this.scratchpad[access.offset] & 0xff;
    if (access.type === 'bios') return this.bios ? this.bios[access.offset] & 0xff : 0;
    if (access.type === 'expansion' && access.regionName === 'expansion1' && this.expansion) {
      return access.offset < this.expansion.length ? this.expansion[access.offset] & 0xff : 0;
    }
    return 0;
  }

  // ---- Legacy virtual API (direct map, no TLB; used by tests/devices) -------

  _legacyPhysical(address) {
    const translated = this.map.translate(address);
    if (!translated.mapped) return null;
    return translated;
  }

  read8(address) {
    const translated = this._legacyPhysical(address);
    if (!translated) {
      this.unmappedReads++;
      return 0;
    }
    return this.readPhysical8(translated.physical, {
      allowScratchpad: translated.name !== PSX_REGION.KSEG1,
    });
  }

  write8(address, value) {
    const translated = this._legacyPhysical(address);
    if (!translated) {
      this.unmappedWrites++;
      return;
    }
    this.writePhysical8(translated.physical, value & 0xff, {
      allowScratchpad: translated.name !== PSX_REGION.KSEG1,
    });
  }

  read16(address) {
    const translated = this._legacyPhysical(address);
    if (!translated) {
      this.unmappedReads++;
      return 0;
    }
    return this.readPhysical16(translated.physical, {
      allowScratchpad: translated.name !== PSX_REGION.KSEG1,
    });
  }

  write16(address, value) {
    const translated = this._legacyPhysical(address);
    if (!translated) {
      this.unmappedWrites++;
      return;
    }
    this.writePhysical16(translated.physical, value & 0xffff, {
      allowScratchpad: translated.name !== PSX_REGION.KSEG1,
    });
  }

  read32(address) {
    const translated = this._legacyPhysical(address);
    if (!translated) {
      this.unmappedReads++;
      return 0;
    }
    return this.readPhysical32(translated.physical, {
      allowScratchpad: translated.name !== PSX_REGION.KSEG1,
    });
  }

  write32(address, value) {
    const translated = this._legacyPhysical(address);
    if (!translated) {
      this.unmappedWrites++;
      return;
    }
    this.writePhysical32(translated.physical, value >>> 0, {
      allowScratchpad: translated.name !== PSX_REGION.KSEG1,
    });
  }

  /** Load a word array into memory at a virtual address (tests/debugger). */
  loadWords(address, words) {
    let a = address >>> 0;
    if (a < 0x80000000 && words.length > 0) this.legacyKusegPreloaded = true;
    for (const word of words) {
      this.write32(a, word >>> 0);
      a = (a + 4) >>> 0;
    }
    return a;
  }
}
