/**
 * PolyCore – NES mapper 3 (CNROM).
 *
 * - PRG ROM: 16 KiB (mirrored at $8000 and $C000) or 32 KiB, fixed.
 * - CHR ROM: 8 KiB banks selected by writes to $8000-$FFFF.
 * - CHR RAM (when the header has no CHR ROM): 8 KiB fixed, writes ignored
 *   for banking.
 *
 * CHR bank numbers are wrapped modulo the number of 8 KiB banks; bus conflicts
 * are not modelled (the written value wins).
 */
import { Mapper, registerMapper } from './Mapper.js';

export class Mapper3 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'CNROM';
    const prgLength = cartridge.prgRom.length;
    if (prgLength !== 16384 && prgLength !== 32768) {
      throw new Error(`CNROM needs 16 KiB or 32 KiB PRG ROM, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % 8192 !== 0)) {
      throw new Error(`CNROM needs CHR ROM in 8 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgMask = prgLength === 16384 ? 0x3fff : 0x7fff;
    this.chrBanks = cartridge.hasChrRam ? 0 : cartridge.chrRom.length / 8192;
    this.reset();
  }

  reset() {
    this.chrBank = 0;
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) return this.readPrgRam(address - 0x6000);
    if (address >= 0x8000) return this.cartridge.prgRom[(address - 0x8000) & this.prgMask];
    return this.openBusByte();
  }

  cpuWrite(address, value) {
    if (address >= 0x6000 && address < 0x8000) {
      this.writePrgRam(address - 0x6000, value);
    } else if (address >= 0x8000 && this.chrBanks > 1) {
      this.chrBank = value % this.chrBanks;
    }
  }

  ppuRead(address) {
    address &= 0x1fff;
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[address % this.cartridge.chrRam.length];
    }
    const bank = this.chrBanks > 1 ? this.chrBank % this.chrBanks : 0;
    return this.cartridge.chrRom[bank * 0x2000 + address];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    this.cartridge.chrRam[address % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return { chrBank: this.chrBank };
  }

  loadState(state) {
    if (state) this.chrBank = state.chrBank ?? 0;
  }
}

registerMapper(3, Mapper3);
