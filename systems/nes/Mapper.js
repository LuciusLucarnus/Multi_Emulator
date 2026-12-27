/**
 * PolyCore – NES cartridge (mapper) interface and registry.
 *
 * Mappers translate CPU accesses ($4020-$FFFF) and PPU pattern-table
 * accesses ($0000-$1FFF) to cartridge ROM/RAM. Additional mappers register
 * themselves with registerMapper(id, class).
 */
export class Mapper {
  /** @param {import('./NesCartridge.js').NesCartridge} cartridge */
  constructor(cartridge) {
    this.cartridge = cartridge;
    this.id = cartridge.mapperId;
    this.name = 'Mapper';
    this.mirroring = cartridge.mirroring;
    /** Optional callback set by the system when the mapper changes mirroring. */
    this.onMirroring = null;
  }

  /** True while the mapper asserts the CPU IRQ line. */
  get irqLine() {
    return false;
  }

  reset() {}

  /** Change nametable mirroring at runtime and notify the PPU. */
  setMirroring(mirroring) {
    if (this.mirroring === mirroring) return;
    this.mirroring = mirroring;
    if (this.onMirroring) this.onMirroring(mirroring);
  }

  /** Restore mirroring from a save state and always resync the PPU. */
  restoreMirroring(mirroring) {
    this.mirroring = mirroring;
    if (this.onMirroring) this.onMirroring(mirroring);
  }

  /** Last byte on the CPU data bus, or 0 for standalone mapper tests. */
  openBusByte() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  /** CPU read in $4020-$FFFF. Unmapped ranges return CPU open bus. */
  cpuRead(address) {
    return this.openBusByte();
  }

  /** CPU write in $4020-$FFFF. */
  cpuWrite(address, value) {}

  /** PPU read in $0000-$1FFF (pattern tables). */
  ppuRead(address) {
    return 0;
  }

  /** PPU write in $0000-$1FFF (CHR RAM). */
  ppuWrite(address, value) {}

  /** PRG RAM helpers (offset 0x0000-0x1FFF = $6000-$7FFF). */
  readPrgRam(offset) {
    const ram = this.cartridge.prgRam;
    if (!ram || ram.length === 0) return this.openBusByte();
    return ram[offset % ram.length];
  }

  writePrgRam(offset, value) {
    const ram = this.cartridge.prgRam;
    if (!ram || ram.length === 0) return;
    ram[offset % ram.length] = value & 0xff;
  }

  saveState() {
    return {};
  }

  loadState(state) {
    // nothing by default
  }
}

const registry = new Map();

/** Register a mapper class for a mapper number. */
export function registerMapper(id, mapperClass) {
  registry.set(id, mapperClass);
  return mapperClass;
}

/** Instantiate the mapper for a cartridge. Throws for unsupported mappers. */
export function createMapper(cartridge) {
  if (!cartridge || typeof cartridge !== 'object') {
    throw new TypeError('createMapper requires an NES cartridge');
  }
  const mapperId = cartridge.mapperId;
  if (!Number.isInteger(mapperId) || mapperId < 0 || mapperId > 0xfff) {
    throw new Error(`Invalid NES mapper ID: ${String(mapperId)}`);
  }
  const MapperClass = registry.get(mapperId);
  if (!MapperClass) {
    const supported = [...registry.keys()].sort((a, b) => a - b).join(', ');
    throw new Error(
      `NES mapper ${mapperId} is not supported yet (${mapperSupportInfo(mapperId).reason}; supported mappers: ${supported || 'none'})`,
    );
  }
  return new MapperClass(cartridge);
}

export function supportedMappers() {
  return [...registry.keys()].sort((a, b) => a - b);
}

export function isMapperSupported(id) {
  return registry.has(id);
}

/** Documented fallback mapper IDs (still reported as fallback, not exact). */
const FALLBACK_MAPPER_IDS = new Set([247]);

/**
 * Clear answer for any mapper ID 0-4095: implemented, documented fallback, or
 * unsupported with a reason. Covers the whole 0-255 iNES range (and NES 2.0
 * extended IDs up to 0xFFF).
 */
export function mapperSupportInfo(id) {
  if (!Number.isInteger(id) || id < 0 || id > 0xfff) {
    throw new Error(`Invalid NES mapper ID: ${String(id)}`);
  }
  const MapperClass = registry.get(id);
  if (!MapperClass) {
    return Object.freeze({
      id,
      supported: false,
      kind: 'unsupported',
      name: null,
      reason: `no implementation is registered for mapper ${id}; createMapper rejects this id`,
    });
  }
  if (FALLBACK_MAPPER_IDS.has(id)) {
    return Object.freeze({
      id,
      supported: true,
      kind: 'fallback',
      name: MapperClass.name,
      reason: 'documented fallback: no public mapper 247 definition, uses the documented multicart fallback behaviour (not an exact implementation)',
    });
  }
  return Object.freeze({
    id,
    supported: true,
    kind: 'implemented',
    name: MapperClass.name,
    reason: 'implemented and registered mapper',
  });
}

/** Complete 0-255 answer table for tests, docs and tooling. */
export function mapperSupportTable() {
  const table = [];
  for (let id = 0; id <= 0xff; id++) table.push(mapperSupportInfo(id));
  return table;
}
