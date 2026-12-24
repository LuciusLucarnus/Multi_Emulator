/**
 * PolyCore – PlayStation 1 address map and bus stub.
 *
 * Address map (R3000A, 32-bit virtual addresses; little-endian):
 * - KUSEG 0x00000000-0x7FFFFFFF: user/kernel cached region. Real hardware
 *   maps it through the TLB; this foundation is a direct-mapped stub
 *   (physical = address & 0x1FFFFFFF), with no TLB translation yet.
 * - KSEG0 0x80000000-0x9FFFFFFF: kernel cached region, same physical mask.
 * - KSEG1 0xA0000000-0xBFFFFFFF: kernel uncached region, same physical mask.
 * - KSEG2 0xC0000000-0xFFFFFFFF: kernel cached region mapped by the TLB; no
 *   TLB is implemented in this round, so KSEG2 is marked unmapped.
 *
 * Physical space is 512 MiB (29-bit, 0x00000000-0x1FFFFFFF). The bus stub
 * provides main RAM (2 MiB at physical 0) and a generic region-mapping hook
 * for later devices (GPU, CD, SPU, timers). No PlayStation peripheral device
 * is implemented here: unmapped reads return 0 and unmapped writes are
 * ignored, with counters for diagnostics.
 */
export const PSX_RAM_SIZE = 2 * 1024 * 1024;
export const PSX_PHYSICAL_MASK = 0x1fffffff;
export const PSX_PHYSICAL_SPACE = 0x20000000;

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
 * Virtual-to-physical translation stub. KUSEG, KSEG0 and KSEG1 share the
 * 29-bit physical mask; KSEG2 is unmapped because no TLB is present.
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

/**
 * Physical-address bus with main RAM and optional device regions.
 *
 * Device interface (all methods optional; addresses are physical, offsets
 * relative to the mapped region):
 *   read8(offset, address), read16(offset, address), read32(offset, address)
 *   write8(offset, address, value), write16(...), write32(...)
 * A generic `read(offset, address)` / `write(offset, address, value)` 8-bit
 * fallback is also accepted. Missing typed methods are assembled from bytes.
 * Later PSX devices plug in through mapRegion() without changing the CPU.
 */
export class PsxBus {
  constructor(options = {}) {
    const ramSize = options.ramSize ?? PSX_RAM_SIZE;
    if (!Number.isInteger(ramSize) || ramSize < 0 || ramSize > PSX_PHYSICAL_SPACE) {
      throw new RangeError(`Invalid PSX RAM size ${ramSize}`);
    }
    this.map = options.map ?? new PsxMemoryMap();
    this.ramSize = ramSize;
    this.ram = new Uint8Array(ramSize);
    /** @type {{start:number,end:number,device:object,name:string}[]} */
    this.regions = [];
    this.unmappedReads = 0;
    this.unmappedWrites = 0;
    this.lastMappedRegion = null;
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

  /** Translate a virtual address to physical space; null when unmapped. */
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

  /** Read a byte device method (typed first, generic fallback). */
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

  read8(address) {
    const { physical, mapped } = this.map.translate(address);
    if (!mapped) {
      this.unmappedReads++;
      return 0;
    }
    if (physical < this.ramSize) {
      this.lastMappedRegion = 'main-ram';
      return this.readRam8(physical);
    }
    const region = this.findRegion(physical, 1);
    if (!region) {
      this.unmappedReads++;
      return 0;
    }
    this.lastMappedRegion = region.name || null;
    return this.deviceRead8(region, physical - region.start, physical);
  }

  write8(address, value) {
    const { physical, mapped } = this.map.translate(address);
    const byte = value & 0xff;
    if (!mapped) {
      this.unmappedWrites++;
      return;
    }
    if (physical < this.ramSize) {
      this.lastMappedRegion = 'main-ram';
      this.writeRam8(physical, byte);
      return;
    }
    const region = this.findRegion(physical, 1);
    if (!region) {
      this.unmappedWrites++;
      return;
    }
    this.lastMappedRegion = region.name || null;
    this.deviceWrite8(region, physical - region.start, physical, byte);
  }

  read16(address) {
    const { physical, mapped } = this.map.translate(address);
    if (!mapped) {
      this.unmappedReads++;
      return 0;
    }
    if (physical < this.ramSize) {
      if (physical + 1 < this.ramSize) {
        this.lastMappedRegion = 'main-ram';
        return this.readRam16(physical);
      }
      this.unmappedReads++;
      return 0;
    }
    const region = this.findRegion(physical, 2);
    if (region) {
      this.lastMappedRegion = region.name || null;
      const offset = physical - region.start;
      if (typeof region.device.read16 === 'function') {
        return region.device.read16(offset, physical) & 0xffff;
      }
      const lo = this.deviceRead8(region, offset, physical);
      const hi = this.deviceRead8(region, offset + 1, physical + 1);
      return (lo | (hi << 8)) & 0xffff;
    }
    // Fall back to byte reads across region boundaries; count one access.
    const before = this.unmappedReads;
    const lo = this.read8(address);
    const hi = this.read8((address + 1) >>> 0);
    if (this.unmappedReads > before) this.unmappedReads = before + 1;
    return (lo | (hi << 8)) & 0xffff;
  }

  write16(address, value) {
    const v = value & 0xffff;
    const { physical, mapped } = this.map.translate(address);
    if (!mapped) {
      this.unmappedWrites++;
      return;
    }
    if (physical < this.ramSize) {
      if (physical + 1 < this.ramSize) {
        this.lastMappedRegion = 'main-ram';
        this.writeRam16(physical, v);
      } else {
        this.unmappedWrites++;
      }
      return;
    }
    const region = this.findRegion(physical, 2);
    if (region) {
      this.lastMappedRegion = region.name || null;
      const offset = physical - region.start;
      if (typeof region.device.write16 === 'function') {
        region.device.write16(offset, physical, v);
      } else {
        this.deviceWrite8(region, offset, physical, v & 0xff);
        this.deviceWrite8(region, offset + 1, physical + 1, (v >>> 8) & 0xff);
      }
      return;
    }
    const before = this.unmappedWrites;
    this.write8(address, v & 0xff);
    this.write8((address + 1) >>> 0, (v >>> 8) & 0xff);
    if (this.unmappedWrites > before) this.unmappedWrites = before + 1;
  }

  read32(address) {
    const { physical, mapped } = this.map.translate(address);
    if (!mapped) {
      this.unmappedReads++;
      return 0;
    }
    if (physical < this.ramSize) {
      if (physical + 3 < this.ramSize) {
        this.lastMappedRegion = 'main-ram';
        return this.readRam32(physical);
      }
      this.unmappedReads++;
      return 0;
    }
    const region = this.findRegion(physical, 4);
    if (region) {
      this.lastMappedRegion = region.name || null;
      const offset = physical - region.start;
      if (typeof region.device.read32 === 'function') {
        return region.device.read32(offset, physical) >>> 0;
      }
      let value = 0;
      for (let i = 0; i < 4; i++) {
        value |= this.deviceRead8(region, offset + i, physical + i) << (i * 8);
      }
      return value >>> 0;
    }
    // Byte fallback for an unaligned/region-crossing access; count one access.
    const before = this.unmappedReads;
    const bytes = [];
    for (let i = 0; i < 4; i++) bytes.push(this.read8((address + i) >>> 0));
    if (this.unmappedReads > before) this.unmappedReads = before + 1;
    return (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0;
  }

  write32(address, value) {
    const v = value >>> 0;
    const { physical, mapped } = this.map.translate(address);
    if (!mapped) {
      this.unmappedWrites++;
      return;
    }
    if (physical < this.ramSize) {
      if (physical + 3 < this.ramSize) {
        this.lastMappedRegion = 'main-ram';
        this.writeRam32(physical, v);
      } else {
        this.unmappedWrites++;
      }
      return;
    }
    const region = this.findRegion(physical, 4);
    if (region) {
      this.lastMappedRegion = region.name || null;
      const offset = physical - region.start;
      if (typeof region.device.write32 === 'function') {
        region.device.write32(offset, physical, v);
      } else {
        for (let i = 0; i < 4; i++) {
          this.deviceWrite8(region, offset + i, physical + i, (v >>> (i * 8)) & 0xff);
        }
      }
      return;
    }
    const before = this.unmappedWrites;
    for (let i = 0; i < 4; i++) this.write8((address + i) >>> 0, (v >>> (i * 8)) & 0xff);
    if (this.unmappedWrites > before) this.unmappedWrites = before + 1;
  }

  /** Load a word array into memory at a virtual address (tests/debugger). */
  loadWords(address, words) {
    let a = address >>> 0;
    for (const word of words) {
      this.write32(a, word >>> 0);
      a = (a + 4) >>> 0;
    }
    return a;
  }
}
