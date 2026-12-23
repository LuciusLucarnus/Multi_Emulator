/**
 * PolyCore – NES iNES mapper 87 (J87 / Jaleco Jfxx).
 *
 * - CPU $8000-$FFFF: fixed 32 KiB PRG ROM (16 KiB PRG is mirrored). J87 has
 *   no PRG banking and no PRG RAM; reads at $6000-$7FFF return open bus.
 * - PPU $0000-$1FFF: 8 KiB switchable CHR ROM bank (up to 32 KiB = 4 banks).
 * - Register at CPU $6000-$7FFF (write): bits 0-1 select the CHR bank with
 *   swapped bit order (bit 0 = CHR bank bit 1, bit 1 = CHR bank bit 0). This
 *   is the difference from mapper 101, which uses the same board wiring in
 *   normal bit order.
 * - The register is in cartridge RAM space, not over PRG ROM, so there are
 *   no bus conflicts. Writes to $8000-$FFFF are ignored.
 * - Mirroring is fixed by the header; no IRQ or audio expansion.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER87_PRG_SIZE = 32768;
export const MAPPER87_CHR_BANK_SIZE = 8192;
export const MAPPER87_MAX_CHR_SIZE = 0x8000; // 4 x 8 KiB
export const MAPPER87_REGISTER_START = 0x6000;
export const MAPPER87_REGISTER_END = 0x8000;

export class Mapper87 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'J87';
    const prgLength = cartridge.prgRom.length;
    if (prgLength !== 16384 && prgLength !== MAPPER87_PRG_SIZE) {
      throw new Error(
        `J87 needs 16 KiB or 32 KiB PRG ROM, got ${prgLength} bytes`,
      );
    }
    if (cartridge.hasChrRam) {
      throw new Error('J87 needs CHR ROM in 8 KiB banks, got CHR RAM');
    }
    const chrLength = cartridge.chrRom.length;
    if (
      chrLength === 0 ||
      chrLength % MAPPER87_CHR_BANK_SIZE !== 0 ||
      chrLength > MAPPER87_MAX_CHR_SIZE
    ) {
      throw new Error(
        `J87 needs CHR ROM in 8 KiB banks (8-32 KiB), got ${chrLength} bytes`,
      );
    }
    this.prgMirrored = prgLength === 16384;
    this.chrBanks = chrLength / MAPPER87_CHR_BANK_SIZE;
    this.reset();
  }

  reset() {
    this.bankSelect = 0;
    this.chrBank = 0;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  cpuRead(address) {
    if (address >= 0x8000) {
      const offset = (address - 0x8000) & (this.prgMirrored ? 0x3fff : 0x7fff);
      return this.cartridge.prgRom[offset];
    }
    return this.openBusByte();
  }

  cpuWrite(address, value) {
    if (address >= MAPPER87_REGISTER_START && address < MAPPER87_REGISTER_END) {
      // J87 swaps the two CHR bank select bits (unlike mapper 101).
      const raw = (((value & 0x01) << 1) | ((value & 0x02) >> 1)) & 0x03;
      this.bankSelect = raw;
      this.chrBank = raw % this.chrBanks;
    }
  }

  ppuRead(address) {
    address &= 0x1fff;
    const bank = this.chrBank % this.chrBanks;
    return this.cartridge.chrRom[bank * MAPPER87_CHR_BANK_SIZE + address];
  }

  ppuWrite() {
    // CHR ROM only.
  }

  saveState() {
    return {
      version: 1,
      bankSelect: this.bankSelect,
      chrBank: this.chrBank,
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    if (Number.isFinite(state.bankSelect)) {
      this.bankSelect = state.bankSelect & 0x03;
      this.chrBank = this.bankSelect % this.chrBanks;
    } else {
      this.chrBank = (state.chrBank ?? 0) % this.chrBanks;
      this.bankSelect = this.chrBank;
    }
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(87, Mapper87);
