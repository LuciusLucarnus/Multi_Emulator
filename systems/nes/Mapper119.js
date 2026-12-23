/**
 * PolyCore – NES iNES mapper 119 (TQROM).
 *
 * Standard MMC3 with one difference: the CHR bank data byte is
 * `xCDD DDDD`, where C (bit 6) selects the chip for the CHR bank:
 *   0: CHR ROM, 1 KiB banks 0-63 (up to 64 KiB).
 *   1: 8 KiB CHR RAM on the board (1 KiB banks, lower 3 bits used).
 * PRG banking, mirroring, PRG RAM handling and scanline IRQ are standard
 * MMC3. CHR RAM is internal to the mapper (it is not described by the iNES
 * header), so it is kept in the mapper save state. Writes to CHR ROM banks
 * are ignored. No bus conflicts.
 */
import { registerMapper } from './Mapper.js';
import { Mapper4 } from './Mapper4.js';

export class Mapper119 extends Mapper4 {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'TQROM (mapper 119)';
    this.busConflicts = false;
    this.chrRam = new Uint8Array(8192);
    this.chrRomBanks = cartridge.hasChrRam
      ? 0
      : Math.max(1, Math.floor(cartridge.chrRom.length / 1024));
  }

  reset() {
    super.reset();
    if (!this.chrRam) this.chrRam = new Uint8Array(8192);
    else this.chrRam.fill(0);
  }

  /** Decode the MMC3 CHR bank byte for a PPU pattern address. */
  chrSelectionFor(address) {
    const inverted = (this.bankSelect & 0x80) !== 0;
    const r = this.bankRegs;
    let reg;
    let sub = 0;
    let twoK = false;
    if (!inverted) {
      if (address < 0x0800) {
        reg = 0;
        sub = (address >> 10) & 1;
        twoK = true;
      } else if (address < 0x1000) {
        reg = 1;
        sub = ((address - 0x0800) >> 10) & 1;
        twoK = true;
      } else {
        reg = 2 + ((address - 0x1000) >> 10);
      }
    } else if (address < 0x1000) {
      reg = 2 + (address >> 10);
    } else if (address < 0x1800) {
      reg = 0;
      sub = ((address - 0x1000) >> 10) & 1;
      twoK = true;
    } else {
      reg = 1;
      sub = ((address - 0x1800) >> 10) & 1;
      twoK = true;
    }
    const value = r[reg] & 0xff;
    const useRam = (value & 0x40) !== 0;
    let bank;
    if (twoK) {
      // Bits 5-1 select the 2 KiB bank, bit 0 is ignored; sub selects 1 KiB half.
      bank = (((value & 0x3e) >> 1) * 2 + sub) & 0x3f;
    } else {
      bank = value & 0x3f;
    }
    return { useRam, bank };
  }

  ppuRead(address) {
    address &= 0x1fff;
    this.clockA12(address);
    const { useRam, bank } = this.chrSelectionFor(address);
    const offset = address & 0x3ff;
    if (useRam) return this.chrRam[((bank % 8) << 10) | offset];
    if (this.chrRomBanks === 0) return 0;
    return this.cartridge.chrRom[((bank % this.chrRomBanks) << 10) | offset];
  }

  ppuWrite(address, value) {
    address &= 0x1fff;
    const { useRam, bank } = this.chrSelectionFor(address);
    if (!useRam) return;
    this.chrRam[((bank % 8) << 10) | (address & 0x3ff)] = value & 0xff;
  }

  saveState() {
    return { ...super.saveState(), chrRam: Array.from(this.chrRam) };
  }

  loadState(state) {
    if (!state) return;
    super.loadState(state);
    this.chrRam.fill(0);
    if (Array.isArray(state.chrRam)) {
      const count = Math.min(state.chrRam.length, this.chrRam.length);
      for (let i = 0; i < count; i++) this.chrRam[i] = state.chrRam[i] & 0xff;
    }
  }
}

registerMapper(119, Mapper119);
