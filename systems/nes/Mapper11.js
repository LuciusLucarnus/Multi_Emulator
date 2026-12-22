/**
 * PolyCore – NES mapper 11 (Color Dreams / Wisdom Tree).
 *
 * Note: the Round-10 task groups mappers 10 and 11 under "MMC4", but iNES
 * mapper 10 is Nintendo's MMC4 (see Mapper10.js); iNES mapper 11 is the
 * discrete Color Dreams board. This class implements the actual mapper 11.
 *
 * - CPU $8000-$FFFF: one 32 KiB switchable PRG ROM bank selected by bits 0-1
 *   of a latch written anywhere in $8000-$FFFF (banks wrap).
 * - PPU $0000-$1FFF: one 8 KiB switchable CHR ROM bank selected by latch
 *   bits 4-7 (16 banks, wrapping); CHR RAM uses the same banking.
 * - Bits 2-3 control the CIC charge pump and are not emulated.
 * - Mirroring is fixed from the header (no register).
 * - PRG RAM is not present; $6000-$7FFF reads return 0 and writes are ignored.
 *
 * Bus conflicts: NES 2.0 submapper 2 uses AND-type bus conflicts (written
 * value AND ROM byte at the write address). Submappers 0 (unknown, safe
 * default) and 1 (conflict-free board) apply the written value directly.
 */
import { Mapper, registerMapper } from './Mapper.js';

export class Mapper11 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Color Dreams';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 32768 !== 0) {
      throw new Error(`Color Dreams needs PRG ROM in 32 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % 8192 !== 0)) {
      throw new Error(`Color Dreams needs CHR ROM in 8 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgBanks = prgLength / 32768;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 8192))
      : cartridge.chrRom.length / 8192;
    this.submapper = cartridge.submapper ?? 0;
    this.busConflicts = this.submapper === 2;
    this.reset();
  }

  reset() {
    this.prgBank = 0;
    this.chrBank = 0;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  cpuRead(address) {
    if (address < 0x8000) return 0;
    const offset = address - 0x8000;
    return this.cartridge.prgRom[(this.prgBank * 0x8000 + offset) % this.cartridge.prgRom.length];
  }

  cpuWrite(address, value) {
    if (address < 0x8000) return;
    value &= 0xff;
    if (this.busConflicts) {
      const offset = (this.prgBank * 0x8000 + (address - 0x8000)) % this.cartridge.prgRom.length;
      value &= this.cartridge.prgRom[offset];
    }
    this.prgBank = (value & 0x03) % this.prgBanks;
    this.chrBank = ((value >> 4) & 0x0f) % this.chrBanks;
  }

  chrBankFor(address) {
    address &= 0x1fff;
    return this.chrBank % this.chrBanks;
  }

  ppuRead(address) {
    address &= 0x1fff;
    const offset = this.chrBank * 0x2000 + address;
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[offset % this.cartridge.chrRom.length];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const offset = this.chrBank * 0x2000 + address;
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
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

registerMapper(11, Mapper11);
