/**
 * PolyCore – NES mapper 247 (nicht bestimmbar / undocumented multicart).
 *
 * Status: NOT DETERMINABLE, not an emulation of a known board. Evidence:
 * - NESdev Wiki has no mapper 247 page (the mapper grid links 247, but
 *   https://www.nesdev.org/wiki/INES_Mapper_247 does not exist), and the
 *   NES 2.0 submapper table has no entry for it.
 * - FCEUX src/ines.cpp has the 247 registration commented out
 *   (`// {"", 247, Mapper247_Init}`), so FCEUX does not implement it.
 * - Mesen/MesenCE has no mapper 247 implementation in its mapper factory.
 * - MAME marks mapper 247 as unused.
 * No public schematic, board name or bank-register definition is known.
 * PolyCore therefore keeps a deterministic documented fallback, NOT a claim
 * about real mapper-247 images:
 * - Write $8000-$FFFF: bits 3-0 select a 32 KiB PRG ROM bank (up to 512 KiB),
 *   bits 7-4 select an 8 KiB CHR ROM bank (up to 128 KiB); both wrap modulo
 *   the available banks.
 * - $6000-$7FFF: 8 KiB PRG RAM, read/write.
 * - Header-fixed mirroring, no IRQ, no bus conflicts.
 * Real mapper 247 dumps may need a different register assignment; there is
 * nothing to verify it against, so this mapper stays a fallback.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER247_PRG_BANK_SIZE = 32768;
export const MAPPER247_CHR_BANK_SIZE = 8192;

export class Multicart247Base extends Mapper {
  constructor(cartridge, name) {
    super(cartridge);
    this.name = name;
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % MAPPER247_PRG_BANK_SIZE !== 0) {
      throw new Error(`${name} needs PRG ROM in 32 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % MAPPER247_CHR_BANK_SIZE !== 0)) {
      throw new Error(`${name} needs CHR ROM in 8 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgBanks = prgLength / MAPPER247_PRG_BANK_SIZE;
    this.chrBanks = cartridge.hasChrRam
      ? 1
      : cartridge.chrRom.length / MAPPER247_CHR_BANK_SIZE;
    this.busConflicts = false;
    this.reset();
  }

  reset() {
    this.prgBank = 0;
    this.chrBank = 0;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) return this.readPrgRam(address - 0x6000);
    if (address < 0x8000) return this.openBusByte();
    const bank = this.prgBank % this.prgBanks;
    return this.cartridge.prgRom[bank * MAPPER247_PRG_BANK_SIZE + (address - 0x8000)];
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address < 0x8000) return;
    this.prgBank = (value & 0x0f) % this.prgBanks;
    this.chrBank = ((value >> 4) & 0x0f) % this.chrBanks;
  }

  ppuRead(address) {
    address &= 0x1fff;
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[address % this.cartridge.chrRam.length];
    }
    const bank = this.chrBank % this.chrBanks;
    return this.cartridge.chrRom[bank * MAPPER247_CHR_BANK_SIZE + address];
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

export class Mapper247 extends Multicart247Base {
  constructor(cartridge) {
    super(cartridge, 'Multicart (undocumented 247)');
  }
}

registerMapper(247, Mapper247);
