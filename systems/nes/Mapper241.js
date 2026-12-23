/**
 * PolyCore – NES mapper 241 (BxROM-like board with WRAM).
 *
 * - CPU $8000-$FFFF: 32 KiB switchable PRG ROM bank, selected by the low four
 *   bits of any write to $8000-$FFFF (up to 512 KiB, wraps modulo banks).
 * - PPU $0000-$1FFF: unbanked 8 KiB CHR RAM (CHR ROM accepted read-only for
 *   synthetic cartridges).
 * - CPU $6000-$7FFF: 8 KiB PRG RAM, read/write.
 * - Mirroring is fixed by the header; no bus conflicts, no IRQ.
 * - The optional LPC speech chip at $5000-$5FFF is not modelled; reads there
 *   return CPU open bus.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER241_PRG_BANK_SIZE = 32768;
export const MAPPER241_MAX_PRG_SIZE = 0x80000;

export class Mapper241 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'BxROM (WRAM)';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % MAPPER241_PRG_BANK_SIZE !== 0) {
      throw new Error(`BxROM (WRAM) needs PRG ROM in 32 KiB banks, got ${prgLength} bytes`);
    }
    if (prgLength > MAPPER241_MAX_PRG_SIZE) {
      throw new Error(`BxROM (WRAM) supports at most 512 KiB PRG ROM, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && cartridge.chrRom.length === 0) {
      throw new Error('BxROM (WRAM) needs 8 KiB CHR RAM or CHR ROM');
    }
    this.prgBanks = prgLength / MAPPER241_PRG_BANK_SIZE;
    this.busConflicts = false;
    this.reset();
  }

  reset() {
    this.prgBank = 0;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) return this.readPrgRam(address - 0x6000);
    if (address < 0x8000) return this.openBusByte();
    const bank = this.prgBank % this.prgBanks;
    return this.cartridge.prgRom[bank * MAPPER241_PRG_BANK_SIZE + (address - 0x8000)];
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address >= 0x8000) this.prgBank = (value & 0x0f) % this.prgBanks;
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
    this.prgBank = (state.prgBank ?? 0) % this.prgBanks;
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(241, Mapper241);
