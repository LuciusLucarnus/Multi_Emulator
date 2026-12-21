/**
 * PolyCore – ROM/cartridge loader interface.
 *
 * Every system registers one or more RomFormat objects (e.g. iNES for NES)
 * with a RomLoader. The loader detects the format from the file bytes and
 * returns a Cartridge instance (system-specific subclasses live in
 * systems/<system>/).
 */

export class Cartridge {
  /**
   * @param {object} meta
   * @param {string} [meta.system] short system id, e.g. 'nes'
   * @param {string} [meta.title]
   * @param {number} [meta.mapperId]
   * @param {number} [meta.mapperSubId]
   * @param {Uint8Array} [meta.prgRom]
   * @param {Uint8Array} [meta.chrRom]
   * @param {'horizontal'|'vertical'|'four'|'single'} [meta.mirroring]
   * @param {boolean} [meta.battery]
   * @param {'ntsc'|'pal'|'dendy'|'multi'} [meta.region]
   * @param {object|null} [meta.header]
   */
  constructor(meta = {}) {
    this.system = meta.system ?? 'unknown';
    this.title = meta.title ?? '';
    this.mapperId = meta.mapperId ?? 0;
    this.mapperSubId = meta.mapperSubId ?? 0;
    this.prgRom = toUint8Array(meta.prgRom ?? new Uint8Array(0));
    this.chrRom = toUint8Array(meta.chrRom ?? new Uint8Array(0));
    this.mirroring = meta.mirroring ?? 'horizontal';
    this.battery = meta.battery ?? false;
    this.region = meta.region ?? 'ntsc';
    this.header = meta.header ?? null;
  }

  get prgSize() {
    return this.prgRom.length;
  }

  get chrSize() {
    return this.chrRom.length;
  }

  /**
   * Read from the cartridge's CPU address space (0x0000 = start of the
   * cartridge window). System-specific subclasses implement this.
   */
  read8(offset) {
    throw new Error(`${this.constructor.name}.read8() is not implemented`);
  }

  write8(offset, value) {
    // Writes to ROM are ignored unless a mapper handles them.
  }

  /** Save mapper/cartridge state (e.g. PRG RAM). */
  saveState() {
    return {};
  }

  loadState(state) {
    // No state by default.
  }
}

export class RomFormat {
  /**
   * @param {object} definition
   * @param {string} definition.id unique id, e.g. 'ines'
   * @param {string} definition.name human readable name
   * @param {string[]} [definition.extensions] e.g. ['.nes']
   * @param {(bytes: Uint8Array) => boolean} definition.detect
   * @param {(bytes: Uint8Array, options: object) => Cartridge} definition.load
   */
  constructor({ id, name, extensions = [], detect, load }) {
    if (!id || typeof detect !== 'function' || typeof load !== 'function') {
      throw new TypeError('RomFormat needs id, detect() and load()');
    }
    this.id = id;
    this.name = name ?? id;
    this.extensions = extensions;
    this.detect = detect;
    this.parse = load;
  }

  load(bytes, options = {}) {
    return this.parse(bytes, options);
  }
}

export class RomLoader {
  constructor() {
    /** @type {RomFormat[]} */
    this.formats = [];
  }

  /** Register a RomFormat or a plain {id, detect, load} definition. */
  register(format) {
    const entry = format instanceof RomFormat ? format : new RomFormat(format);
    if (this.formats.some((f) => f.id === entry.id)) {
      throw new Error(`ROM format '${entry.id}' is already registered`);
    }
    this.formats.push(entry);
    return entry;
  }

  unregister(id) {
    const before = this.formats.length;
    this.formats = this.formats.filter((f) => f.id !== id);
    return this.formats.length !== before;
  }

  findFormat(bytes) {
    const data = toUint8Array(bytes);
    return this.formats.find((format) => {
      try {
        return format.detect(data);
      } catch {
        return false;
      }
    }) ?? null;
  }

  get supportedFormats() {
    return this.formats.map((f) => ({ id: f.id, name: f.name, extensions: [...f.extensions] }));
  }

  /**
   * Detect the format and load the ROM.
   * @param {ArrayBuffer|Uint8Array|number[]} bytes
   */
  load(bytes, options = {}) {
    const data = toUint8Array(bytes);
    if (data.length === 0) throw new Error('ROM file is empty');
    const format = this.findFormat(data);
    if (!format) {
      const known = this.formats.map((f) => f.name).join(', ') || 'none';
      throw new Error(`Unknown ROM format (supported: ${known})`);
    }
    const cartridge = format.load(data, options);
    if (!cartridge || typeof cartridge.read8 !== 'function') {
      throw new TypeError(`ROM format '${format.id}' did not return a Cartridge`);
    }
    if (!cartridge.header) cartridge.header = { format: format.id };
    return cartridge;
  }
}

/** Normalise ArrayBuffer / typed array / Buffer / number[] to Uint8Array. */
export function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (Array.isArray(data)) return Uint8Array.from(data);
  throw new TypeError('Expected binary data (ArrayBuffer, Uint8Array or number[])');
}
