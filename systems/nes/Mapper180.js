/**
 * PolyCore – NES iNES mapper 180 (inverted UxROM, Crazy Climber).
 *
 * - CPU $8000-$BFFF: fixed to the first 16 KiB PRG ROM bank.
 * - CPU $C000-$FFFF: 16 KiB PRG ROM bank selected by bits 0-2 of a write to
 *   $8000-$FFFF (banks wrap modulo the number of 16 KiB banks).
 * - AND-type bus conflicts: the effective value is the written byte ANDed
 *   with the PRG ROM byte currently mapped at the write address.
 * - PPU $0000-$1FFF: 8 KiB unbanked CHR RAM/ROM.
 * - No PRG RAM, no IRQ, fixed header mirroring.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER180_PRG_BANK_SIZE = 16384;

export class Mapper180 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'UxROM (inverted)';
    const prgLength = cartridge.prgRom.length;
    if (prgLength < 0x8000 || prgLength % MAPPER180_PRG_BANK_SIZE !== 0) {
      throw new Error(
        `UxROM (inverted) needs at least two 16 KiB PRG banks, got ${prgLength} bytes`,
      );
    }
    if (!cartridge.hasChrRam && cartridge.chrRom.length < 8192) {
      throw new Error('UxROM (inverted) needs 8 KiB CHR RAM or CHR ROM');
    }
    this.prgBanks = prgLength / MAPPER180_PRG_BANK_SIZE;
    this.reset();
  }

  reset() {
    this.prgBank = 0;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  cpuRead(address) {
    address &= 0xffff;
    if (address < 0x8000) return this.openBusByte();
    const offset = address & 0x3fff;
    const bank = address < 0xc000 ? 0 : this.prgBank % this.prgBanks;
    return this.cartridge.prgRom[bank * MAPPER180_PRG_BANK_SIZE + offset];
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    if (address < 0x8000) return;
    const romByte = this.cpuRead(address);
    const effective = (value & 0xff) & romByte;
    this.prgBank = effective & 0x07;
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
      version: 1,
      prgBank: this.prgBank,
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    this.prgBank = (state.prgBank ?? 0) & 0x07;
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(180, Mapper180);
