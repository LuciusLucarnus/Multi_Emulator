/**
 * PolyCore – NES cartridge.
 *
 * Holds the parsed iNES/NES 2.0 data, PRG RAM/CHR RAM and exposes the
 * common Cartridge interface. The actual memory mapping is done by the
 * mapper (see Mapper.js, Mapper0.js).
 */
import { Cartridge, toUint8Array } from '../../core/Cartridge.js';

/** Clamp RAM sizes from malformed headers/direct callers to a safe default. */
function ramSize(value, fallback, max) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return Math.min(fallback, max);
  return Math.min(Math.floor(numeric), max);
}

export class NesCartridge extends Cartridge {
  /**
   * @param {object} parsed output of parseInes()
   * @param {{title?: string}} [options]
   */
  constructor(parsed, options = {}) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new TypeError('NesCartridge requires parsed iNES header data');
    }
    if (!Number.isInteger(parsed.mapper) || parsed.mapper < 0 || parsed.mapper > 0xfff) {
      throw new Error(`Invalid NES mapper ID: ${String(parsed.mapper)}`);
    }
    const submapper = parsed.submapper ?? 0;
    if (!Number.isInteger(submapper) || submapper < 0 || submapper > 0x0f) {
      throw new Error(`Invalid NES submapper ID: ${String(parsed.submapper)}`);
    }
    const program = options && typeof options === 'object' ? options : {};

    let prgRom;
    let chrRom;
    try {
      prgRom = toUint8Array(parsed.prgRom);
      chrRom = toUint8Array(parsed.chrRom ?? new Uint8Array(0));
    } catch (error) {
      throw new TypeError(`NES cartridge data has invalid PRG/CHR ROM: ${error.message}`);
    }
    if (prgRom.length === 0) throw new Error('NES cartridge data has no PRG ROM');

    super({
      system: 'nes',
      title: program.title ?? '',
      mapperId: parsed.mapper,
      mapperSubId: submapper,
      prgRom,
      chrRom,
      mirroring: parsed.mirroring,
      battery: parsed.battery,
      region: parsed.region,
      header: parsed,
    });

    this.format = parsed.format ?? 'iNES';
    this.submapper = submapper;
    this.consoleType = parsed.consoleType ?? 0;
    this.trainer = Boolean(parsed.trainer);
    this.trainerData = parsed.trainerData ?? null;
    this.hasChrRam = parsed.chrRomSize === 0 || (parsed.chrRomSize == null && chrRom.length === 0);

    // iNES does not describe PRG RAM; boards with battery or NES 2.0 data do.
    this.prgRam = new Uint8Array(ramSize(parsed.prgRamSize, 8192, 0x10000));
    this.prgRamSize = this.prgRam.length;

    this.chrRam = this.hasChrRam
      ? new Uint8Array(ramSize(parsed.chrRamSize, 8192, 0x20000))
      : null;
    this.chrRamSize = this.chrRam ? this.chrRam.length : 0;

    // Diagnostics: header notes plus trainer load result. Consoles expose
    // these so a ROM with a trainer or unusual header loads with a notice.
    this.loadWarnings = Array.isArray(parsed.warnings) ? parsed.warnings.slice() : [];
    this.trainerLoaded = false;
    this.trainerAddress = 0x7000;
    if (this.trainer) {
      const data = parsed.trainerData;
      if (data && (Array.isArray(data) || ArrayBuffer.isView(data)) && data.length === 512) {
        if (this.prgRam.length >= 0x1000 + 512) {
          this.prgRam.set(data, 0x1000); // CPU $7000-$71FF
          this.trainerLoaded = true;
        } else {
          this.loadWarnings.push(
            `Trainer present but PRG-RAM is only ${this.prgRam.length} bytes; trainer was not loaded (needs at least 4608 bytes)`,
          );
        }
      } else {
        this.loadWarnings.push('Trainer flag set but the 512-byte trainer payload is missing; trainer was not loaded');
      }
    }
  }

  /** Cartridge-level RAM is handled by the mapper; direct reads use mapper 0 layout. */
  read8(offset) {
    const prgLength = this.prgRom.length;
    if (prgLength === 0) return 0;
    const address = offset & 0x7fff;
    if (address < (prgLength === 16384 ? 0x4000 : 0x8000)) {
      return this.prgRom[address % prgLength];
    }
    return this.prgRom[address % prgLength];
  }

  saveState() {
    return {
      prgRam: Array.from(this.prgRam),
      chrRam: this.chrRam ? Array.from(this.chrRam) : null,
    };
  }

  /** Rewind variant: typed-array copies avoid Array.from overhead/memory. */
  saveStateForRewind() {
    return {
      prgRam: this.prgRam.slice(),
      chrRam: this.chrRam ? this.chrRam.slice() : null,
    };
  }

  loadState(state) {
    if (!state) return;
    if (Array.isArray(state.prgRam) || ArrayBuffer.isView(state.prgRam)) {
      const count = Math.min(state.prgRam.length, this.prgRam.length);
      for (let i = 0; i < count; i++) this.prgRam[i] = state.prgRam[i];
    }
    if (this.chrRam && (Array.isArray(state.chrRam) || ArrayBuffer.isView(state.chrRam))) {
      const count = Math.min(state.chrRam.length, this.chrRam.length);
      for (let i = 0; i < count; i++) this.chrRam[i] = state.chrRam[i];
    }
  }
}
