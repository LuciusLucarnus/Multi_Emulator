/**
 * PolyCore – NES mapper 215 (Sugar Softec UNL-8237 / UNL-8237A).
 *
 * NOTE ON THE ASSIGNMENT WORDING: NESdev assigns Namco 175/340 to mapper 210
 * (submappers 1/2), not 215. Mapper 215 is the Sugar Softec MMC3 clone with
 * selectable register scrambling; this module implements the documented
 * hardware (UNL-8237 = submapper 0, UNL-8237A = NES 2.0 submapper 1). Neither
 * mapper 210 nor mapper 215 has documented bus conflicts; writes are not
 * ANDed with the ROM byte.
 *
 * Registers (address mask $F007, i.e. $5000-$5FFF decoded by low 3 bits):
 * - $5000: NROM override/mode register, bits:
 *     M (bit 7): ignore MMC3 PRG bank and use mode bits 0-3/5;
 *     C (bit 6): replace PRG A17/CHR A17 with $5001 bits 4/5 (128 KiB outer);
 *     S (bit 5): NROM-256 (replace 16 KiB bank bit 0 with CPU A14);
 *     BBBb (bits 3-0): PRG bank for NROM override / MMC3 override.
 *   Power-up: $00.
 * - $5001: Outer bank register, power-up $0F:
 *     submapper 0: PP = PRG A18-A19, CC = CHR A18-A19, p/c = A17 when C=1;
 *     submapper 1: PRG A18-A20 / CHR A18-A20 spread over overlapping bits.
 * - $5007: bits 0-2 select scrambling mode 0-7 (power-up 0). Modes 1, 3 and 4
 *   permute the MMC3 register addresses and (for real $8000 bank-select
 *   writes) the low three data bits; modes 0, 2, 5, 6 and 7 are identities.
 * - $6000/$6001/$6007 (writes only): legacy aliases of $5000/$5001/$5007.
 *   NESdev's mapper 114 page documents that mapper 215 "extends and moves"
 *   the old $6000/$6001 registers to $5000/$5001; BizHawk's mapper 215
 *   keeps the old addresses writable for multicarts whose compatibility code
 *   uses them (non-MK3 boards). The addresses are decoded exactly, not through
 *   the $F007 mask, and reads remain ordinary PRG-RAM/open-bus reads. The
 *   aliases share exRegs with $5000/$5001/$5007, so no additional save-state
 *   fields are needed. Board-specific alternative $6xxx registers beyond
 *   these aliases are not documented and are not modelled.
 * - $8000-$FFFF: scrambled MMC3-compatible registers. The implementation
 *   subclasses Mapper4 so CHR/PRG banking, $A000 mirroring, PRG-RAM handling
 *   and the scanline IRQ clocking behave like MMC3. `prgBankFor()` and
 *   `chrBankFor()` apply the outer-bank transformations; register state,
 *   MMC3 banks, IRQ and CIRAM all live in saveState()/loadState().
 */
import { registerMapper } from './Mapper.js';
import { Mapper4 } from './Mapper4.js';

/** Real MMC3 register address permutation (Nesdev table, rows 0-7). */
export const UNL8237_ADDR_LUTS = Object.freeze([
  Object.freeze([0, 1, 2, 3, 4, 5, 6, 7]),
  Object.freeze([3, 2, 0, 4, 1, 5, 6, 7]),
  Object.freeze([0, 1, 2, 3, 4, 5, 6, 7]),
  Object.freeze([5, 0, 1, 2, 3, 7, 6, 4]),
  Object.freeze([3, 1, 0, 5, 2, 4, 6, 7]),
  Object.freeze([0, 1, 2, 3, 4, 5, 6, 7]),
  Object.freeze([0, 1, 2, 3, 4, 5, 6, 7]),
  Object.freeze([0, 1, 2, 3, 4, 5, 6, 7]),
]);

/** Low-three-bit data permutation for the real $8000 bank-select register. */
export const UNL8237_DATA_LUTS = Object.freeze([
  Object.freeze([0, 1, 2, 3, 4, 5, 6, 7]),
  Object.freeze([0, 2, 6, 1, 7, 3, 4, 5]),
  Object.freeze([0, 5, 4, 1, 7, 2, 6, 3]),
  Object.freeze([0, 6, 3, 7, 5, 2, 4, 1]),
  Object.freeze([0, 2, 5, 3, 6, 1, 7, 4]),
  Object.freeze([0, 1, 2, 3, 4, 5, 6, 7]),
  Object.freeze([0, 1, 2, 3, 4, 5, 6, 7]),
  Object.freeze([0, 1, 2, 3, 4, 5, 6, 7]),
]);

export const SUGAR_SOFTEC_OUTER_RESET = 0x0f;

/** Legacy mapper-114-style register addresses kept as writes-only aliases. */
export const SUGAR_SOFTEC_LEGACY_ALIASES = Object.freeze({
  0x6000: 0,
  0x6001: 1,
  0x6007: 2,
});

export class Mapper215 extends Mapper4 {
  constructor(cartridge) {
    super(cartridge);
    this.is8237A = cartridge.format === 'NES 2.0' && cartridge.submapper === 1;
    this.name = this.is8237A ? 'Sugar Softec UNL-8237A' : 'Sugar Softec UNL-8237';
    this.busConflicts = false;
    const prgLength = cartridge.prgRom.length;
    if (prgLength > 0x200000) {
      throw new Error(`${this.name} supports at most 2 MiB PRG ROM, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && cartridge.chrRom.length > 0x200000) {
      throw new Error(`${this.name} supports at most 2 MiB CHR ROM, got ${cartridge.chrRom.length} bytes`);
    }
    // exRegs[0] = $5000 mode, exRegs[1] = $5001 outer bank, exRegs[2] = $5007 scramble.
    this.exRegs = new Uint8Array([0, SUGAR_SOFTEC_OUTER_RESET, 0]);
  }

  reset() {
    super.reset();
    if (this.exRegs) this.exRegs.set([0, SUGAR_SOFTEC_OUTER_RESET, 0]);
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address >= 0x5000 && address < 0x6000) {
      const reg = address & 0xf007;
      if (reg === 0x5000) this.exRegs[0] = value;
      else if (reg === 0x5001) this.exRegs[1] = value;
      else if (reg === 0x5007) this.exRegs[2] = value & 0x07;
      return;
    }
    if (Object.prototype.hasOwnProperty.call(SUGAR_SOFTEC_LEGACY_ALIASES, address)) {
      // Exact legacy aliases ($6000/$6001/$6007). Other $6xxx addresses are
      // not registers; preserve the existing PRG-RAM pass-through for all of
      // $6000-$7FFF, including the aliased writes (BizHawk does the same).
      const index = SUGAR_SOFTEC_LEGACY_ALIASES[address];
      this.exRegs[index] = index === 2 ? value & 0x07 : value;
      super.cpuWrite(address, value);
      return;
    }
    if (address >= 0x8000) {
      const mode = this.exRegs[2] & 0x07;
      const index = ((address >> 12) & 0x06) | (address & 0x01);
      const real = UNL8237_ADDR_LUTS[mode][index];
      const mappedAddress = 0x8000 | ((real & 0x06) << 12) | (real & 0x01);
      let mappedValue = value;
      if (real === 0) {
        mappedValue = (value & 0xc0) | UNL8237_DATA_LUTS[mode][value & 0x07];
      }
      super.cpuWrite(mappedAddress, mappedValue);
      return;
    }
    super.cpuWrite(address, value);
  }

  prgBankFor(address) {
    const mode = this.exRegs ? this.exRegs[0] : 0;
    const outer = this.exRegs ? this.exRegs[1] : SUGAR_SOFTEC_OUTER_RESET;
    if (mode & 0x80) {
      // NROM override: ignore the MMC3 PRG bank and use $5000 bits 0-3/5.
      let bank;
      if (mode & 0x40) {
        if (this.is8237A) {
          bank =
            ((outer & 0x03) << 4) |
            ((outer & 0x08) << 3) |
            (mode & 0x07) |
            ((outer & 0x10) >> 1);
        } else {
          bank = ((outer & 0x03) << 4) | (mode & 0x07) | ((outer & 0x10) >> 1);
        }
      } else if (this.is8237A) {
        bank = ((outer & 0x03) << 4) | ((outer & 0x08) << 3) | (mode & 0x0f);
      } else {
        bank = ((outer & 0x03) << 4) | (mode & 0x0f);
      }
      bank <<= 1; // 16 KiB bank index -> 8 KiB page index
      const slot = (address >> 13) & 0x03;
      if (mode & 0x20) {
        if (this.is8237A) bank &= 0xfc;
        return (bank + slot) % this.prgBanks;
      }
      return (bank + (slot & 0x01)) % this.prgBanks;
    }

    const page = super.prgBankFor(address);
    let physical;
    if (mode & 0x40) {
      // C=1: outer register supplies A17 (bit 4/5) and A18+.
      if (this.is8237A) {
        physical =
          ((outer & 0x03) << 5) |
          ((outer & 0x08) << 4) |
          (page & 0x0f) |
          (outer & 0x10);
      } else {
        physical = ((outer & 0x03) << 5) | (outer & 0x10) | (page & 0x0f);
      }
    } else if (this.is8237A) {
      physical = ((outer & 0x03) << 5) | ((outer & 0x08) << 4) | (page & 0x1f);
    } else {
      physical = ((outer & 0x03) << 5) | (page & 0x1f);
    }
    return physical % this.prgBanks;
  }

  chrBankFor(address) {
    const page = super.chrBankFor(address);
    const mode = this.exRegs ? this.exRegs[0] : 0;
    const outer = this.exRegs ? this.exRegs[1] : SUGAR_SOFTEC_OUTER_RESET;
    let physical;
    if (mode & 0x40) {
      if (this.is8237A) {
        physical = ((outer & 0x0e) << 7) | (page & 0x7f) | ((outer & 0x20) << 2);
      } else {
        physical = ((outer & 0x0c) << 6) | (page & 0x7f) | ((outer & 0x20) << 2);
      }
    } else if (this.is8237A) {
      physical = ((outer & 0x0e) << 7) | page;
    } else {
      physical = ((outer & 0x0c) << 6) | page;
    }
    return physical % this.chrBanks;
  }

  saveState() {
    return {
      ...super.saveState(),
      exRegs: Array.from(this.exRegs),
    };
  }

  loadState(state) {
    if (!state) return;
    super.loadState(state);
    this.exRegs.set([0, SUGAR_SOFTEC_OUTER_RESET, 0]);
    if (Array.isArray(state.exRegs)) {
      this.exRegs[0] = state.exRegs[0] & 0xff;
      this.exRegs[1] = state.exRegs[1] & 0xff;
      this.exRegs[2] = state.exRegs[2] & 0x07;
    }
  }
}

registerMapper(215, Mapper215);
