/**
 * PolyCore – NES cartridge.
 *
 * Holds the parsed iNES/NES 2.0 data, PRG RAM/CHR RAM and exposes the
 * common Cartridge interface. The actual memory mapping is done by the
 * mapper (see Mapper.js, Mapper0.js).
 */
import { Cartridge } from '../../core/Cartridge.js';

export class NesCartridge extends Cartridge {
  /**
   * @param {object} parsed output of parseInes()
   * @param {{title?: string}} [options]
   */
  constructor(parsed, options = {}) {
    super({
      system: 'nes',
      title: options.title ?? '',
      mapperId: parsed.mapper,
      mapperSubId: parsed.submapper,
      prgRom: parsed.prgRom,
      chrRom: parsed.chrRom,
      mirroring: parsed.mirroring,
      battery: parsed.battery,
      region: parsed.region,
      header: parsed,
    });

    this.format = parsed.format;
    this.submapper = parsed.submapper;
    this.consoleType = parsed.consoleType;
    this.trainer = parsed.trainer;
    this.trainerData = parsed.trainerData ?? null;
    this.hasChrRam = parsed.chrRomSize === 0;

    // iNES does not describe PRG RAM; boards with battery or NES 2.0 data do.
    const prgRamSize = parsed.prgRamSize || 8192;
    this.prgRam = new Uint8Array(Math.min(prgRamSize, 0x10000));
    this.prgRamSize = this.prgRam.length;

    this.chrRam = this.hasChrRam
      ? new Uint8Array(Math.min(parsed.chrRamSize || 8192, 0x20000))
      : null;
    this.chrRamSize = this.chrRam ? this.chrRam.length : 0;
  }

  /** Cartridge-level RAM is handled by the mapper; direct reads use mapper 0 layout. */
  read8(offset) {
    const prgLength = this.prgRom.length;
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

  loadState(state) {
    if (!state) return;
    if (Array.isArray(state.prgRam)) {
      const count = Math.min(state.prgRam.length, this.prgRam.length);
      for (let i = 0; i < count; i++) this.prgRam[i] = state.prgRam[i];
    }
    if (this.chrRam && Array.isArray(state.chrRam)) {
      const count = Math.min(state.chrRam.length, this.chrRam.length);
      for (let i = 0; i < count; i++) this.chrRam[i] = state.chrRam[i];
    }
  }
}
