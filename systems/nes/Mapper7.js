/**
 * PolyCore – NES mapper 7 (AxROM: AMROM, ANROM, AN1ROM, AOROM).
 *
 * - CPU $8000-$FFFF maps one switchable 32 KiB PRG ROM bank. Writes to
 *   $8000-$FFFF select the bank in bits 0-2 (bank numbers wrap modulo the
 *   number of 32 KiB banks).
 * - Bit 4 of the same write selects the 1 KiB nametable page used for all
 *   four nametables: 0 = lower page ("single" mirroring), 1 = upper page
 *   ("single-high" mirroring).
 * - CHR is 8 KiB RAM (or fixed CHR ROM if a test cartridge provides it),
 *   not bankswitched.
 * - PRG RAM is not present on AxROM boards; CPU reads in $6000-$7FFF return
 *   0 and writes are ignored.
 *
 * Bus conflicts on AMROM/AOROM and submapper-specific AND conflicts are not
 * modelled (the written value wins, as permitted for submapper 0). Oversized
 * 512 KiB AxROM variants that repurpose bit 3 as PRG bank bit 3 are not
 * modelled.
 */
import { Mapper, registerMapper } from './Mapper.js';

export class Mapper7 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'AxROM';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 32768 !== 0) {
      throw new Error(`AxROM needs PRG ROM in 32 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && cartridge.chrRom.length === 0) {
      throw new Error('AxROM needs 8 KiB CHR RAM or CHR ROM');
    }
    this.prgBanks = prgLength / 32768;
    this.reset();
  }

  reset() {
    this.prgBank = 0;
    this.nametablePage = 0;
    this.restoreMirroring('single');
  }

  cpuRead(address) {
    if (address < 0x8000) return this.openBusByte();
    const offset = address - 0x8000;
    return this.cartridge.prgRom[(this.prgBank * 0x8000 + offset) % this.cartridge.prgRom.length];
  }

  cpuWrite(address, value) {
    if (address < 0x8000) return;
    value &= 0xff;
    this.prgBank = (value & 0x07) % this.prgBanks;
    this.nametablePage = (value & 0x10) !== 0 ? 1 : 0;
    this.setMirroring(this.nametablePage ? 'single-high' : 'single');
  }

  ppuRead(address) {
    address &= 0x1fff;
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[address % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[address % this.cartridge.chrRom.length];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    this.cartridge.chrRam[address % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      prgBank: this.prgBank,
      nametablePage: this.nametablePage,
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    this.prgBank = (state.prgBank ?? 0) % this.prgBanks;
    this.nametablePage = state.nametablePage ?? (state.mirroring === 'single-high' ? 1 : 0);
    this.restoreMirroring(state.mirroring ?? (this.nametablePage ? 'single-high' : 'single'));
  }
}

registerMapper(7, Mapper7);
