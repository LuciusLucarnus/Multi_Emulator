/**
 * PolyCore – NES mapper 0 (NROM).
 *
 * - PRG ROM: 16 KiB (mirrored at $8000 and $C000) or 32 KiB ($8000-$FFFF)
 * - CHR ROM: 8 KiB, or 8 KiB CHR RAM when the header has no CHR ROM
 * - Optional PRG RAM at $6000-$7FFF
 */
import { Mapper, registerMapper } from './Mapper.js';

export class Mapper0 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'NROM';
    const prgLength = cartridge.prgRom.length;
    if (prgLength !== 16384 && prgLength !== 32768) {
      throw new Error(`NROM needs 16 KiB or 32 KiB PRG ROM, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && cartridge.chrRom.length !== 8192) {
      throw new Error(`NROM needs 8 KiB CHR ROM or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgMask = prgLength === 16384 ? 0x3fff : 0x7fff;
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) return this.readPrgRam(address - 0x6000);
    if (address >= 0x8000) return this.cartridge.prgRom[(address - 0x8000) & this.prgMask];
    return this.openBusByte();
  }

  cpuWrite(address, value) {
    if (address >= 0x6000 && address < 0x8000) this.writePrgRam(address - 0x6000, value);
    // Writes to ROM are ignored on NROM.
  }

  ppuRead(address) {
    address &= 0x1fff;
    if (this.cartridge.hasChrRam) {
      const ram = this.cartridge.chrRam;
      return ram[address % ram.length];
    }
    return this.cartridge.chrRom[address % this.cartridge.chrRom.length];
  }

  ppuWrite(address, value) {
    address &= 0x1fff;
    if (this.cartridge.hasChrRam) {
      const ram = this.cartridge.chrRam;
      ram[address % ram.length] = value & 0xff;
    }
  }
}

registerMapper(0, Mapper0);
