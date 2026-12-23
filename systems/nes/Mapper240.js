/**
 * PolyCore – NES mapper 240 (C&E multicart boards).
 *
 * Register writes are decoded by two board variants:
 * - Jing Ke Xin Zhuan: (address & $E800) === $4800
 * - Sheng Huo Lie Zhuan: (address & $E100) === $4100
 * Data bits 7-4 select a 32 KiB PRG ROM bank; bits 3-0 select an 8 KiB CHR
 * ROM bank. Bank numbers wrap modulo the available banks. 8 KiB PRG RAM is
 * mapped at $6000-$7FFF, mirroring is fixed by the header, and there are no
 * bus conflicts or IRQs.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER240_PRG_BANK_SIZE = 32768;
export const MAPPER240_CHR_BANK_SIZE = 8192;
export const MAPPER240_REGISTER_MASK_A = 0xe800;
export const MAPPER240_REGISTER_VALUE_A = 0x4800;
export const MAPPER240_REGISTER_MASK_B = 0xe100;
export const MAPPER240_REGISTER_VALUE_B = 0x4100;

export class Mapper240 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'CnE multicart';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % MAPPER240_PRG_BANK_SIZE !== 0) {
      throw new Error(`CnE multicart needs PRG ROM in 32 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % MAPPER240_CHR_BANK_SIZE !== 0)) {
      throw new Error(`CnE multicart needs CHR ROM in 8 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgBanks = prgLength / MAPPER240_PRG_BANK_SIZE;
    this.chrBanks = cartridge.hasChrRam
      ? 1
      : cartridge.chrRom.length / MAPPER240_CHR_BANK_SIZE;
    this.busConflicts = false;
    this.reset();
  }

  reset() {
    this.prgBank = 0;
    this.chrBank = 0;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  isRegister(address) {
    return (
      (address & MAPPER240_REGISTER_MASK_A) === MAPPER240_REGISTER_VALUE_A ||
      (address & MAPPER240_REGISTER_MASK_B) === MAPPER240_REGISTER_VALUE_B
    );
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) return this.readPrgRam(address - 0x6000);
    if (address < 0x8000) return this.openBusByte();
    const bank = this.prgBank % this.prgBanks;
    return this.cartridge.prgRom[bank * MAPPER240_PRG_BANK_SIZE + (address - 0x8000)];
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (this.isRegister(address)) {
      this.prgBank = ((value >> 4) & 0x0f) % this.prgBanks;
      this.chrBank = (value & 0x0f) % this.chrBanks;
    }
  }

  ppuRead(address) {
    address &= 0x1fff;
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[address % this.cartridge.chrRam.length];
    }
    const bank = this.chrBank % this.chrBanks;
    return this.cartridge.chrRom[bank * MAPPER240_CHR_BANK_SIZE + address];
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

registerMapper(240, Mapper240);
