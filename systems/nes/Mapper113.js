/**
 * PolyCore – NES iNES mapper 113 (HES NTD-8).
 *
 * Used by unlicensed HES games such as Lion King (Sachen), Huang Di,
 * Deathbots and Thunderbolt.
 *
 * - CPU $8000-$FFFF: 32 KiB switchable PRG ROM bank (up to 256 KiB = 8 banks).
 * - PPU $0000-$1FFF: 8 KiB switchable CHR ROM bank (up to 128 KiB = 16 banks);
 *   CHR RAM is accepted for tests.
 * - Control register at CPU addresses matching (address & $E100) == $4100:
 *   $4100-$41FF, $4300-$43FF, $4500-$45FF, ..., $5F00-$5FFF. Data bits
 *   `MCPP PCCC`: M (bit 7) = mirroring (0 horizontal, 1 vertical),
 *   PP (bits 5-3) = 32 KiB PRG bank, C (bits 2-0 and 6) = 8 KiB CHR bank
 *   (bit 6 is the high bank bit, so banks 8-15 are reachable).
 * - The register lives in expansion space, not over PRG ROM, so there are no
 *   bus conflicts. Unlike mapper 79 there is no $8000-$FFFF compatibility
 *   latch: writes at $8000-$FFFF are ignored. Reads in the register range
 *   and at $6000-$7FFF return open bus.
 * - Mirroring comes from the header until the first register write; no PRG
 *   RAM, IRQ or audio expansion.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER113_PRG_BANK_SIZE = 32768;
export const MAPPER113_CHR_BANK_SIZE = 8192;
export const MAPPER113_MAX_PRG_SIZE = 0x40000; // 8 x 32 KiB
export const MAPPER113_MAX_CHR_SIZE = 0x20000; // 16 x 8 KiB
export const MAPPER113_REGISTER_MASK = 0xe100;
export const MAPPER113_REGISTER_VALUE = 0x4100;

export class Mapper113 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'HES NTD-8';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % MAPPER113_PRG_BANK_SIZE !== 0) {
      throw new Error(
        `HES NTD-8 needs PRG ROM in 32 KiB banks, got ${prgLength} bytes`,
      );
    }
    if (prgLength > MAPPER113_MAX_PRG_SIZE) {
      throw new Error(
        `HES NTD-8 supports at most 256 KiB PRG ROM, got ${prgLength} bytes`,
      );
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (
        chrLength === 0 ||
        chrLength % MAPPER113_CHR_BANK_SIZE !== 0 ||
        chrLength > MAPPER113_MAX_CHR_SIZE
      ) {
        throw new Error(
          `HES NTD-8 needs CHR ROM in 8 KiB banks (8-128 KiB) or CHR RAM, got ${chrLength} bytes`,
        );
      }
    }
    this.prgBanks = prgLength / MAPPER113_PRG_BANK_SIZE;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / MAPPER113_CHR_BANK_SIZE))
      : cartridge.chrRom.length / MAPPER113_CHR_BANK_SIZE;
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
    return this.cartridge.prgRom[
      bank * MAPPER113_PRG_BANK_SIZE + (address - 0x8000)
    ];
  }

  cpuWrite(address, value) {
    if ((address & MAPPER113_REGISTER_MASK) === MAPPER113_REGISTER_VALUE) {
      this.applyBankSelect(value);
    }
  }

  applyBankSelect(value) {
    value &= 0xff;
    this.bankSelect = value;
    this.prgBank = (value >> 3) & 0x07;
    this.chrBank = (value & 0x07) | ((value & 0x40) >> 3);
    this.setMirroring((value & 0x80) !== 0 ? 'vertical' : 'horizontal');
  }

  ppuOffset(address) {
    const bank = this.chrBank % this.chrBanks;
    return bank * MAPPER113_CHR_BANK_SIZE + (address & 0x1fff);
  }

  ppuRead(address) {
    const offset = this.ppuOffset(address);
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    const offset = this.ppuOffset(address);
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
      const mirroring = state.mirroring === 'vertical' ? 0x80 : 0;
      const prg = (state.prgBank ?? 0) & 0x07;
      const chr = (state.chrBank ?? 0) & 0x0f;
      const value = mirroring | (prg << 3) | (chr & 0x07) | ((chr & 0x08) << 3);
      this.applyBankSelect(value);
    }
    if (Number.isFinite(state.prgBank)) this.prgBank = state.prgBank & 0x07;
    if (Number.isFinite(state.chrBank)) this.chrBank = state.chrBank & 0x0f;
    if (state.mirroring === 'vertical' || state.mirroring === 'horizontal') {
      this.restoreMirroring(state.mirroring);
    }
  }
}

registerMapper(113, Mapper113);
