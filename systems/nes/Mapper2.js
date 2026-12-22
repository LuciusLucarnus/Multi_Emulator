/**
 * PolyCore – NES mapper 2 (UxROM: UNROM, UOROM, ...).
 *
 * - PRG ROM: 16 KiB banks. A write to $8000-$FFFF selects the bank mapped
 *   at $8000-$BFFF; $C000-$FFFF is fixed to the last bank.
 * - CHR: 8 KiB CHR RAM is typical; CHR ROM is read-only if present.
 * - PRG RAM at $6000-$7FFF is always enabled.
 *
 * PRG bank numbers wrap modulo the number of 16 KiB banks; bus conflicts are
 * not modelled (the written value wins).
 */
import { Mapper, registerMapper } from './Mapper.js';

export class Mapper2 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'UxROM';
    const prgLength = cartridge.prgRom.length;
    if (prgLength < 32768 || prgLength % 16384 !== 0) {
      throw new Error(`UxROM needs at least two 16 KiB PRG banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && cartridge.chrRom.length === 0) {
      throw new Error('UxROM needs CHR RAM or CHR ROM');
    }
    this.prgBanks = prgLength / 16384;
    this.reset();
  }

  reset() {
    this.prgBank = 0;
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) return this.readPrgRam(address - 0x6000);
    if (address < 0x8000) return this.openBusByte();
    const bank = address < 0xc000 ? this.prgBank % this.prgBanks : this.prgBanks - 1;
    return this.cartridge.prgRom[(bank * 0x4000 + (address & 0x3fff)) % this.cartridge.prgRom.length];
  }

  cpuWrite(address, value) {
    if (address >= 0x6000 && address < 0x8000) {
      this.writePrgRam(address - 0x6000, value);
    } else if (address >= 0x8000) {
      this.prgBank = value & 0x1f;
    }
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
    return { prgBank: this.prgBank };
  }

  loadState(state) {
    if (state) this.prgBank = state.prgBank ?? 0;
  }
}

registerMapper(2, Mapper2);
