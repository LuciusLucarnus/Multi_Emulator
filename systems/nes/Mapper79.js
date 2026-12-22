/**
 * PolyCore – NES iNES mapper 79 (AVE NINA-03 / NINA-06, Sachen 3015).
 *
 * - CPU $8000-$FFFF: 32 KiB switchable PRG ROM bank (up to 64 KiB).
 * - PPU $0000-$1FFF: 8 KiB switchable CHR ROM bank (up to 64 KiB); CHR RAM
 *   is accepted for tests.
 * - Control register at CPU addresses matching (address & $E100) == $4100:
 *   $4100-$41FF, $4300-$43FF, $4500-$45FF, ..., $5F00-$5FFF. Data bits
 *   `.... PCCC`: P (bit 3) selects the 32 KiB PRG bank, CCC (bits 0-2) the
 *   8 KiB CHR bank. The register lives in expansion space, not over PRG ROM,
 *   so the real NINA-03/06 boards have no bus conflicts. Reads in the
 *   register range return open bus.
 * - Compatibility latch at $8000-$FFFF: mapper 79 additionally accepts the
 *   CNROM/mapper-148 style writes used by mapper 3 ROMs mislabeled as mapper
 *   79 (FCEUX errata). The same `.... PCCC` bits are latched, but with
 *   AND-type bus conflicts: effective value = write & PRG-ROM byte at the
 *   write address. A clean CNROM-style write of 0-3 keeps P clear.
 * - Mirroring is fixed by the header (solder pad); no PRG RAM, IRQ or audio.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER79_PRG_BANK_SIZE = 32768;
export const MAPPER79_CHR_BANK_SIZE = 8192;
export const MAPPER79_MAX_PRG_SIZE = 0x10000; // 2 x 32 KiB
export const MAPPER79_MAX_CHR_SIZE = 0x10000; // 8 x 8 KiB
export const MAPPER79_REGISTER_MASK = 0xe100;
export const MAPPER79_REGISTER_VALUE = 0x4100;

export class Mapper79 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'NINA-03/06';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % MAPPER79_PRG_BANK_SIZE !== 0) {
      throw new Error(
        `NINA-03/06 needs PRG ROM in 32 KiB banks, got ${prgLength} bytes`,
      );
    }
    if (prgLength > MAPPER79_MAX_PRG_SIZE) {
      throw new Error(
        `NINA-03/06 supports at most 64 KiB PRG ROM, got ${prgLength} bytes`,
      );
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength === 0 || chrLength % MAPPER79_CHR_BANK_SIZE !== 0) {
        throw new Error(
          `NINA-03/06 needs CHR ROM in 8 KiB banks or CHR RAM, got ${chrLength} bytes`,
        );
      }
      if (chrLength > MAPPER79_MAX_CHR_SIZE) {
        throw new Error(
          `NINA-03/06 supports at most 64 KiB CHR ROM, got ${chrLength} bytes`,
        );
      }
    }
    this.prgBanks = prgLength / MAPPER79_PRG_BANK_SIZE;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / MAPPER79_CHR_BANK_SIZE))
      : cartridge.chrRom.length / MAPPER79_CHR_BANK_SIZE;
    this.reset();
  }

  reset() {
    this.bankSelect = 0;
    this.prgBank = 0;
    this.chrBank = 0;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  cpuRead(address) {
    if (address < 0x8000) return this.openBusByte();
    const bank = this.prgBank % this.prgBanks;
    return this.cartridge.prgRom[bank * MAPPER79_PRG_BANK_SIZE + (address - 0x8000)];
  }

  cpuWrite(address, value) {
    value &= 0xff;
    if ((address & MAPPER79_REGISTER_MASK) === MAPPER79_REGISTER_VALUE) {
      // NINA-03/06 hardware register in expansion space: no bus conflicts.
      this.applyBankSelect(value);
      return;
    }
    if (address >= 0x8000) {
      // CNROM/mapper-148 compatibility latch with AND-type bus conflicts.
      const effective = value & this.cpuRead(address);
      this.applyBankSelect(effective);
    }
  }

  applyBankSelect(value) {
    this.bankSelect = value & 0x0f;
    this.prgBank = (value >> 3) & 1;
    this.chrBank = value & 0x07;
  }

  ppuRead(address) {
    address &= 0x1fff;
    const bank = this.chrBank % this.chrBanks;
    const offset = bank * MAPPER79_CHR_BANK_SIZE + address;
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const bank = this.chrBank % this.chrBanks;
    const offset = bank * MAPPER79_CHR_BANK_SIZE + address;
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      version: 1,
      bankSelect: this.bankSelect,
      prgBank: this.prgBank,
      chrBank: this.chrBank,
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    if (Number.isFinite(state.bankSelect)) {
      this.applyBankSelect(state.bankSelect & 0xff);
    } else {
      this.applyBankSelect(
        (((state.prgBank ?? 0) & 1) << 3) | ((state.chrBank ?? 0) & 0x07),
      );
    }
    if (Number.isFinite(state.prgBank)) this.prgBank = state.prgBank & 1;
    if (Number.isFinite(state.chrBank)) this.chrBank = state.chrBank & 0x07;
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(79, Mapper79);
