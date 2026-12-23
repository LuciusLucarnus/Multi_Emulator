/**
 * PolyCore – NES mapper 255 (110-in-1 multicart, duplicate of mapper 225).
 *
 * Writes to $8000-$FFFF latch the CPU address (the written data byte is
 * ignored):
 *   A~[1BMZ PPPP PpCC CCCC]
 *   - B (A14) + C (A5-A0): 8 KiB CHR bank (up to 1 MiB, wraps modulo banks)
 *   - M (A13): mirroring (0 = vertical / PPU A10, 1 = horizontal / PPU A11)
 *   - Z (A12): PRG bank size (0 = 32 KiB at $8000-$FFFF, 1 = 16 KiB at
 *     $8000 and $C000)
 *   - B (A14) + P4..P0 (A11-A7) [and p = A6 in 16 KiB mode] select the PRG
 *     bank: 32 KiB bank = ((B << 5) | (A11-A7)), 16 KiB bank =
 *     ((B << 6) | (A11-A6)).
 * In 16 KiB mode the selected 16 KiB bank is visible at both $8000-$BFFF and
 * $C000-$FFFF (mirrored). CHR RAM boards are mapped unbanked (8 KiB). There is
 * no IRQ, and no bus conflict. The optional 74'670 footprint provides 16 bits
 * of RAM as four 4-bit registers at $5800-$5803 (mirrored through $5804-$5FFF;
 * upper data bits read CPU open bus); $6000-$7FFF reads open bus. The banking
 * latch boots as 0 for determinism (real hardware latches are random).
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER255_PRG_BANK_SIZE = 16384;
export const MAPPER255_CHR_BANK_SIZE = 8192;

export class Mapper255 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = '110-in-1 (mapper 225 duplicate)';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % MAPPER255_PRG_BANK_SIZE !== 0) {
      throw new Error(`110-in-1 needs PRG ROM in 16 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % MAPPER255_CHR_BANK_SIZE !== 0)) {
      throw new Error(`110-in-1 needs CHR ROM in 8 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgBanks = prgLength / MAPPER255_PRG_BANK_SIZE;
    this.chrBanks = cartridge.hasChrRam
      ? 1
      : cartridge.chrRom.length / MAPPER255_CHR_BANK_SIZE;
    this.busConflicts = false;
    this.reset();
  }

  reset() {
    this.latch = 0;
    this.ram670 = new Uint8Array(4);
    this.restoreMirroring('vertical');
  }

  latchFields(latch = this.latch) {
    return {
      b: (latch >> 14) & 1,
      m: (latch >> 13) & 1,
      z: (latch >> 12) & 1,
      prg32: (((latch >> 14) & 1) << 5) | ((latch >> 7) & 0x1f),
      prg16: (((latch >> 14) & 1) << 6) | ((latch >> 6) & 0x3f),
      chrBank: (((latch >> 14) & 1) << 6) | (latch & 0x3f),
    };
  }

  prgBankFor(address) {
    const { z, prg32, prg16 } = this.latchFields();
    if (z) return prg16 % this.prgBanks;
    return (prg32 * 2 + ((address >> 14) & 1)) % this.prgBanks;
  }

  chrBankFor() {
    return this.latchFields().chrBank % this.chrBanks;
  }

  cpuRead(address) {
    address &= 0xffff;
    if (address >= 0x5800 && address < 0x6000) {
      return (this.openBusByte() & 0xf0) | (this.ram670[address & 3] & 0x0f);
    }
    if (address < 0x8000) return this.openBusByte();
    const bank = this.prgBankFor(address);
    return this.cartridge.prgRom[bank * MAPPER255_PRG_BANK_SIZE + (address & 0x3fff)];
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    if (address >= 0x5800 && address < 0x6000) {
      this.ram670[address & 3] = value & 0x0f;
      return;
    }
    if (address < 0x8000) return;
    // The written data byte is ignored; the address lines themselves are latched.
    this.latch = address & 0xffff;
    const { m } = this.latchFields();
    this.setMirroring(m ? 'horizontal' : 'vertical');
  }

  ppuRead(address) {
    address &= 0x1fff;
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[address % this.cartridge.chrRam.length];
    }
    const bank = this.chrBankFor();
    return this.cartridge.chrRom[bank * MAPPER255_CHR_BANK_SIZE + address];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    this.cartridge.chrRam[address % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      version: 1,
      latch: this.latch,
      mirroring: this.mirroring,
      ram670: Array.from(this.ram670),
    };
  }

  loadState(state) {
    if (!state) return;
    this.latch = (state.latch ?? 0) & 0xffff;
    this.ram670.fill(0);
    if (Array.isArray(state.ram670)) {
      for (let i = 0; i < 4; i++) this.ram670[i] = (state.ram670[i] ?? 0) & 0x0f;
    }
    const { m } = this.latchFields();
    const saved = state.mirroring;
    this.restoreMirroring(
      saved === 'vertical' || saved === 'horizontal' || saved === 'single' || saved === 'single-high' || saved === 'four'
        ? saved
        : m
          ? 'horizontal'
          : 'vertical',
    );
  }
}

registerMapper(255, Mapper255);
