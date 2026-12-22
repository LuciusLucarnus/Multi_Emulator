/**
 * PolyCore – shared memory bus.
 *
 * A bus maps address ranges to devices. A device is an object with
 * `read(offset, address)` and/or `write(offset, address, value)`.
 * `offset` is the address relative to the start of the mapped range,
 * `address` is the full (unmasked) address.
 */
export class MemoryBus {
  /**
   * @param {number} size total addressable size in bytes (e.g. 0x10000 for a 64 KiB bus)
   */
  constructor(size = 0x10000) {
    if (!Number.isInteger(size) || size <= 0) {
      throw new RangeError('MemoryBus size must be a positive integer');
    }
    this.size = size;
    /** @type {{start:number, end:number, device:object, name:string}[]} */
    this.regions = [];
    this.openBusValue = 0;
  }

  /**
   * Map a device into the bus.
   * @param {number} start first address (inclusive)
   * @param {number} end last address (inclusive)
   * @param {{read?:Function, write?:Function}} device
   * @param {string} [name]
   */
  map(start, end, device, name = '') {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end >= this.size) {
      throw new RangeError(`Invalid bus range 0x${start.toString(16)}-0x${end.toString(16)}`);
    }
    if (!device || (typeof device.read !== 'function' && typeof device.write !== 'function')) {
      throw new TypeError('Bus device needs a read() and/or write() method');
    }
    const region = { start, end, device, name };
    this.regions.push(region);
    return region;
  }

  /** Remove a region returned by map(). */
  unmap(region) {
    const index = this.regions.indexOf(region);
    if (index >= 0) this.regions.splice(index, 1);
    return index >= 0;
  }

  /** Find the first mapped region that contains an address. */
  findRegion(address) {
    for (let i = 0; i < this.regions.length; i++) {
      const region = this.regions[i];
      if (address >= region.start && address <= region.end) return region;
    }
    return null;
  }

  read8(address) {
    address = address & (this.size - 1 >= 0xffff ? 0xffff : this.size - 1);
    const region = this.findRegion(address);
    if (!region || typeof region.device.read !== 'function') return this.openBusValue;
    const value = region.device.read(address - region.start, address) & 0xff;
    this.openBusValue = value;
    return value;
  }

  write8(address, value) {
    address = address & (this.size - 1 >= 0xffff ? 0xffff : this.size - 1);
    value &= 0xff;
    this.openBusValue = value;
    const region = this.findRegion(address);
    if (!region || typeof region.device.write !== 'function') return;
    region.device.write(address - region.start, address, value);
  }

  /** Little-endian 16-bit read. */
  read16(address) {
    return this.read8(address) | (this.read8((address + 1) & 0xffff) << 8);
  }

  /** Little-endian 16-bit write. */
  write16(address, value) {
    this.write8(address, value & 0xff);
    this.write8((address + 1) & 0xffff, (value >> 8) & 0xff);
  }

  readBlock(address, length) {
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i++) out[i] = this.read8((address + i) & 0xffff);
    return out;
  }

  writeBlock(address, data) {
    for (let i = 0; i < data.length; i++) this.write8((address + i) & 0xffff, data[i]);
  }

  /** Call reset() on every mapped device that has one. */
  reset() {
    const seen = new Set();
    for (const region of this.regions) {
      if (region.device && typeof region.device.reset === 'function' && !seen.has(region.device)) {
        seen.add(region.device);
        region.device.reset();
      }
    }
  }
}
