/**
 * PolyCore – NES iNES mapper 15 (K-1029 / K-1030P, 100-in-1 multicarts).
 *
 * A write to $8000-$FFFF latches the data byte and the low two address bits:
 * - Address A1-A0 = banking mode SS:
 *     0: NROM-256, 32 KiB window, PRG A14 from CPU A14.
 *     1: UNROM, lower 16 KiB switchable; CPU A14=1 forces PRG A14-A16=111.
 *     2: NROM-64, 8 KiB bank (PRG A13 = data bit 7) mirrored over $8000-$FFFF.
 *     3: NROM-128, 16 KiB bank mirrored over $8000-$FFFF.
 * - Data bits 5-0 feed PRG A19-A14; bit 6 selects mirroring
 *   (0 vertical, 1 horizontal); bit 7 is PRG A13 in mode 2.
 * - 8 KiB CHR RAM is write-protected in modes 0 and 3 and writable in modes
 *   1 and 2. CHR ROM (test fixtures) is read-only.
 * - No PRG RAM, no IRQ, no expansion audio. Bus conflicts are not modelled
 *   (the data byte wins).
 *
 * The real K-1029 has no PRG RAM; board hacks often add 8 KiB RAM. This
 * implementation follows the documented K-1029 hardware and returns open bus
 * in $6000-$7FFF.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER15_PRG_BANK_SIZE = 16384;

export class Mapper15 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'K-1029/K-1030P (100-in-1)';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % MAPPER15_PRG_BANK_SIZE !== 0) {
      throw new Error(
        `100-in-1 (K-1029) needs PRG ROM in 16 KiB banks, got ${prgLength} bytes`,
      );
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength < 8192) {
        throw new Error('100-in-1 (K-1029) needs 8 KiB CHR RAM or CHR ROM');
      }
    }
    this.prgBanks = prgLength / MAPPER15_PRG_BANK_SIZE;
    this.reset();
  }

  reset() {
    this.latch = 0;
    this.bankingMode = 0;
    this.prgBankBits = 0;
    this.prgA13 = 0;
    this.mirroringSelect = 0;
    this.restoreMirroring('vertical');
  }

  applyLatch(address, value) {
    this.latch = value & 0xff;
    this.bankingMode = address & 0x03;
    this.prgBankBits = this.latch & 0x3f;
    this.mirroringSelect = (this.latch >> 6) & 1;
    this.prgA13 = (this.latch >> 7) & 1;
    this.setMirroring(this.mirroringSelect ? 'horizontal' : 'vertical');
  }

  prgByte(address) {
    const prg = this.cartridge.prgRom;
    const offset = address & 0x3fff;
    const cpuA14 = (address >> 14) & 1;
    const d = this.prgBankBits;
    let physical;
    switch (this.bankingMode) {
      case 0: {
        // NROM-256: 32 KiB aligned, PRG A14 driven by CPU A14.
        const bank16 = (d & 0x3e) | cpuA14;
        physical = bank16 * 0x4000 + offset;
        break;
      }
      case 1: {
        // UNROM: lower 16 KiB switchable; upper half fixed to A14-A16=111.
        const bank16 = cpuA14 === 0 ? d : (d & 0x38) | 0x07;
        physical = bank16 * 0x4000 + offset;
        break;
      }
      case 2: {
        // NROM-64: 8 KiB bank = 16 KiB bank d, half selected by data bit 7.
        physical = d * 0x4000 + this.prgA13 * 0x2000 + (address & 0x1fff);
        break;
      }
      case 3:
      default: {
        // NROM-128: 16 KiB bank mirrored at both halves.
        physical = d * 0x4000 + offset;
        break;
      }
    }
    return prg[physical % prg.length];
  }

  cpuRead(address) {
    address &= 0xffff;
    if (address >= 0x8000) return this.prgByte(address);
    return this.openBusByte();
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    if (address >= 0x8000) this.applyLatch(address, value & 0xff);
  }

  chrWritable() {
    return this.cartridge.hasChrRam && (this.bankingMode === 1 || this.bankingMode === 2);
  }

  ppuRead(address) {
    address &= 0x1fff;
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[address % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[address % this.cartridge.chrRom.length];
  }

  ppuWrite(address, value) {
    if (!this.chrWritable()) return;
    address &= 0x1fff;
    this.cartridge.chrRam[address % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      version: 1,
      latch: this.latch,
      bankingMode: this.bankingMode,
      prgBankBits: this.prgBankBits,
      prgA13: this.prgA13,
      mirroringSelect: this.mirroringSelect,
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    this.latch = (state.latch ?? 0) & 0xff;
    this.bankingMode = ((state.bankingMode ?? 0) & 0x03);
    this.prgBankBits = (state.prgBankBits ?? state.latch ?? 0) & 0x3f;
    this.prgA13 = (state.prgA13 ?? ((state.latch ?? 0) >> 7)) & 1;
    this.mirroringSelect = (state.mirroringSelect ?? ((state.latch ?? 0) >> 6)) & 1;
    const mirroring = state.mirroring === 'horizontal' || state.mirroring === 'vertical'
      ? state.mirroring
      : this.mirroringSelect
        ? 'horizontal'
        : 'vertical';
    this.restoreMirroring(mirroring);
  }
}

registerMapper(15, Mapper15);
