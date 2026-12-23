/**
 * PolyCore – NES iNES mapper 89 (Sunsoft-2 on Sunsoft-3).
 *
 * Used by Sunsoft games such as Mito Koumon II / Tenka no Goikenban.
 *
 * - CPU $8000-$BFFF: 16 KiB switchable PRG ROM bank (up to 128 KiB = 8 banks).
 * - CPU $C000-$FFFF: last 16 KiB PRG ROM bank fixed.
 * - PPU $0000-$1FFF: 8 KiB switchable CHR ROM bank (up to 128 KiB = 16 banks).
 * - Register at CPU $8000-$FFFF (write), data `CPPP MCCC`:
 *   C (bit 7) = CHR bank bit 3, PPP (bits 6-4) = PRG bank bits 0-2,
 *   M (bit 3) = mirroring (0 = one-screen low, 1 = one-screen high),
 *   CCC (bits 0-2) = CHR bank bits 0-2.
 *   The mapper overrides the header mirroring: reset is one-screen low.
 * - AND-type bus conflicts: effective value = write & PRG-ROM byte at the
 *   write address (the ROM keeps driving the bus while the CPU writes).
 * - No PRG RAM; reads at $6000-$7FFF return open bus.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER89_PRG_BANK_SIZE = 16384;
export const MAPPER89_CHR_BANK_SIZE = 8192;
export const MAPPER89_MAX_PRG_SIZE = 0x20000; // 8 x 16 KiB
export const MAPPER89_MAX_CHR_SIZE = 0x20000; // 16 x 8 KiB
export const MAPPER89_REGISTER_START = 0x8000;

export class Mapper89 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Sunsoft-2 (Sunsoft-3)';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % MAPPER89_PRG_BANK_SIZE !== 0) {
      throw new Error(
        `Sunsoft-2 (Sunsoft-3) needs PRG ROM in 16 KiB banks, got ${prgLength} bytes`,
      );
    }
    if (prgLength > MAPPER89_MAX_PRG_SIZE) {
      throw new Error(
        `Sunsoft-2 (Sunsoft-3) supports at most 128 KiB PRG ROM, got ${prgLength} bytes`,
      );
    }
    if (cartridge.hasChrRam) {
      throw new Error(
        'Sunsoft-2 (Sunsoft-3) needs CHR ROM in 8 KiB banks, got CHR RAM',
      );
    }
    const chrLength = cartridge.chrRom.length;
    if (
      chrLength === 0 ||
      chrLength % MAPPER89_CHR_BANK_SIZE !== 0 ||
      chrLength > MAPPER89_MAX_CHR_SIZE
    ) {
      throw new Error(
        `Sunsoft-2 (Sunsoft-3) needs CHR ROM in 8 KiB banks (8-128 KiB), got ${chrLength} bytes`,
      );
    }
    this.prgBanks = prgLength / MAPPER89_PRG_BANK_SIZE;
    this.chrBanks = chrLength / MAPPER89_CHR_BANK_SIZE;
    this.reset();
  }

  reset() {
    this.bankSelect = 0;
    this.prgBank = 0;
    this.chrBank = 0;
    this.restoreMirroring('single-low');
  }

  cpuRead(address) {
    if (address < 0x8000) return this.openBusByte();
    if (address < 0xc000) {
      const bank = this.prgBank % this.prgBanks;
      return this.cartridge.prgRom[
        bank * MAPPER89_PRG_BANK_SIZE + (address - 0x8000)
      ];
    }
    const fixedBank = this.prgBanks - 1;
    return this.cartridge.prgRom[
      fixedBank * MAPPER89_PRG_BANK_SIZE + (address - 0xc000)
    ];
  }

  cpuWrite(address, value) {
    if (address < MAPPER89_REGISTER_START) return;
    value &= 0xff;
    // AND-type bus conflict with the currently mapped PRG ROM byte.
    const effective = value & this.cpuRead(address);
    this.applyBankSelect(effective);
  }

  applyBankSelect(value) {
    value &= 0xff;
    this.bankSelect = value;
    this.prgBank = (value >> 4) & 0x07;
    this.chrBank = (value & 0x07) | ((value & 0x80) >> 4);
    this.setMirroring((value & 0x08) !== 0 ? 'single-high' : 'single-low');
  }

  ppuRead(address) {
    address &= 0x1fff;
    const bank = this.chrBank % this.chrBanks;
    return this.cartridge.chrRom[bank * MAPPER89_CHR_BANK_SIZE + address];
  }

  ppuWrite() {
    // CHR ROM only.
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
    let value;
    if (Number.isFinite(state.bankSelect)) {
      value = state.bankSelect & 0xff;
    } else {
      const prg = (state.prgBank ?? 0) & 0x07;
      const chr = (state.chrBank ?? 0) & 0x0f;
      const mirror = state.mirroring === 'single-high' ? 0x08 : 0;
      value = ((chr & 0x08) << 4) | (prg << 4) | mirror | (chr & 0x07);
    }
    this.applyBankSelect(value);
    if (Number.isFinite(state.prgBank)) this.prgBank = state.prgBank & 0x07;
    if (Number.isFinite(state.chrBank)) this.chrBank = state.chrBank & 0x0f;
    this.restoreMirroring(
      state.mirroring === 'single-high' || state.mirroring === 'single-low'
        ? state.mirroring
        : this.mirroring,
    );
  }
}

registerMapper(89, Mapper89);
