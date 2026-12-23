/**
 * PolyCore – NES mapper 244 (C&E Decathlon).
 *
 * Documented by emulator implementations (Mesen/BizHawk): a write to
 * $8000-$FFFF updates either the 32 KiB PRG bank or the 8 KiB CHR bank
 * through fixed permutation tables.
 * - value bit 3 = 0: PRG bank = PRG_LUT[(value >> 4) & 3][value & 3]
 * - value bit 3 = 1: CHR bank = CHR_LUT[(value >> 4) & 7][value & 7]
 * Bank numbers wrap modulo the available banks. No PRG RAM, no IRQ, no bus
 * conflicts, header-fixed mirroring.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER244_PRG_BANK_SIZE = 32768;
export const MAPPER244_CHR_BANK_SIZE = 8192;
export const MAPPER244_PRG_LUT = Object.freeze([
  Object.freeze([0, 1, 2, 3]),
  Object.freeze([3, 2, 1, 0]),
  Object.freeze([0, 2, 1, 3]),
  Object.freeze([3, 1, 2, 0]),
]);
export const MAPPER244_CHR_LUT = Object.freeze([
  Object.freeze([0, 1, 2, 3, 4, 5, 6, 7]),
  Object.freeze([0, 2, 1, 3, 4, 6, 5, 7]),
  Object.freeze([0, 1, 4, 5, 2, 3, 6, 7]),
  Object.freeze([0, 4, 1, 5, 2, 6, 3, 7]),
  Object.freeze([0, 4, 2, 6, 1, 5, 3, 7]),
  Object.freeze([0, 2, 4, 6, 1, 3, 5, 7]),
  Object.freeze([7, 6, 5, 4, 3, 2, 1, 0]),
  Object.freeze([7, 6, 5, 4, 3, 2, 1, 0]),
]);

export class Mapper244 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'C&E Decathlon';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % MAPPER244_PRG_BANK_SIZE !== 0) {
      throw new Error(`C&E Decathlon needs PRG ROM in 32 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % MAPPER244_CHR_BANK_SIZE !== 0)) {
      throw new Error(`C&E Decathlon needs CHR ROM in 8 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgBanks = prgLength / MAPPER244_PRG_BANK_SIZE;
    this.chrBanks = cartridge.hasChrRam
      ? 1
      : cartridge.chrRom.length / MAPPER244_CHR_BANK_SIZE;
    this.busConflicts = false;
    this.reset();
  }

  reset() {
    this.prgBank = 0;
    this.chrBank = 0;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  cpuRead(address) {
    if (address < 0x8000) return this.openBusByte();
    const bank = this.prgBank % this.prgBanks;
    return this.cartridge.prgRom[bank * MAPPER244_PRG_BANK_SIZE + (address - 0x8000)];
  }

  cpuWrite(address, value) {
    if (address < 0x8000) return;
    value &= 0xff;
    if ((value & 0x08) !== 0) {
      this.chrBank = MAPPER244_CHR_LUT[(value >> 4) & 0x07][value & 0x07] % this.chrBanks;
    } else {
      this.prgBank = MAPPER244_PRG_LUT[(value >> 4) & 0x03][value & 0x03] % this.prgBanks;
    }
  }

  ppuRead(address) {
    address &= 0x1fff;
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[address % this.cartridge.chrRam.length];
    }
    const bank = this.chrBank % this.chrBanks;
    return this.cartridge.chrRom[bank * MAPPER244_CHR_BANK_SIZE + address];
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
      chrBank: this.chrBank,
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    this.prgBank = (state.prgBank ?? 0) % this.prgBanks;
    this.chrBank = (state.chrBank ?? 0) % this.chrBanks;
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(244, Mapper244);
