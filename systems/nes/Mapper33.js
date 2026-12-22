/**
 * PolyCore – NES mapper 33 (Taito TC0190 / TC0350 subset).
 *
 * Bank registers (CPU $8000-$BFFF, decoded through addr & $A003; A12-A2 are
 * ignored and $C000-$FFFF does not reach the mapper):
 * - $8000: [.MPP PPPP] mirroring (0 = vertical, 1 = horizontal) and 8 KiB
 *   PRG bank at $8000 (bits 5-0)
 * - $8001: [..PP PPPP] 8 KiB PRG bank at $A000 (bits 5-0)
 * - $8002: [CCCC CCCC] 2 KiB CHR bank at PPU $0000 (value in 2 KiB units,
 *   full 8 bits -> up to 512 KiB CHR)
 * - $8003: [CCCC CCCC] 2 KiB CHR bank at PPU $0800
 * - $A000-$A003: four 1 KiB CHR banks at PPU $1000, $1400, $1800, $1C00
 *   (full 8 bits -> first 256 KiB of CHR)
 *
 * PRG layout: $8000 = reg 0, $A000 = reg 1, $C000 = second-last 8 KiB bank,
 * $E000 = last 8 KiB bank. PRG RAM is available at $6000-$7FFF through the
 * base cartridge RAM when the header declares it.
 *
 * Mapper 33 has no cartridge IRQ (irqLine stays false). Save states contain
 * both PRG registers, all six CHR registers and the current mirroring.
 */
import { Mapper, registerMapper } from './Mapper.js';

export class TaitoBankingBase extends Mapper {
  constructor(cartridge, name) {
    super(cartridge);
    this.name = name;
    const prgLength = cartridge.prgRom.length;
    if (prgLength < 32768 || prgLength % 8192 !== 0 || prgLength > 0x80000) {
      throw new Error(`${name} needs PRG ROM in 8 KiB banks (32-512 KiB), got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength < 8192 || chrLength % 1024 !== 0 || chrLength > 0x80000) {
        throw new Error(
          `${name} needs CHR ROM in 1 KiB banks (8-512 KiB) or CHR RAM, got ${chrLength} bytes`,
        );
      }
    }
    this.prgBanks = prgLength / 8192;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 1024))
      : cartridge.chrRom.length / 1024;
    this.reset();
  }

  reset() {
    this.prgBankRegs = new Uint8Array(2);
    this.chrBankRegs = new Uint8Array(6);
    const initialMirroring = this.cartridge.mirroring === 'horizontal' ? 'horizontal' : 'vertical';
    this.restoreMirroring(initialMirroring);
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) {
      return this.readPrgRam(address - 0x6000);
    }
    if (address < 0x8000) return this.openBusByte();
    const bank = this.prgBankFor(address);
    return this.cartridge.prgRom[bank * 0x2000 + (address & 0x1fff)];
  }

  prgBankFor(address) {
    let bank;
    if (address < 0xa000) bank = this.prgBankRegs[0];
    else if (address < 0xc000) bank = this.prgBankRegs[1];
    else if (address < 0xe000) bank = this.prgBanks - 2;
    else bank = this.prgBanks - 1;
    return bank % this.prgBanks;
  }

  /** 1 KiB CHR bank index for a PPU pattern address. */
  chrBankFor(address) {
    address &= 0x1fff;
    let bank;
    if (address < 0x0800) {
      bank = this.chrBankRegs[0] * 2 + (address >> 10);
    } else if (address < 0x1000) {
      bank = this.chrBankRegs[1] * 2 + ((address - 0x0800) >> 10);
    } else {
      bank = this.chrBankRegs[2 + ((address - 0x1000) >> 10)];
    }
    return bank % this.chrBanks;
  }

  /** Hook for mappers that observe PPU A12 fetches (mapper 48 IRQ). */
  onPpuRead(_address) {}

  ppuRead(address) {
    address &= 0x1fff;
    this.onPpuRead(address);
    const bank = this.chrBankFor(address);
    const offset = bank * 0x400 + (address & 0x3ff);
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * 0x400 + (address & 0x3ff);
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      prgBankRegs: Array.from(this.prgBankRegs),
      chrBankRegs: Array.from(this.chrBankRegs),
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    if (Array.isArray(state.prgBankRegs)) {
      for (let i = 0; i < this.prgBankRegs.length; i++) {
        this.prgBankRegs[i] = (state.prgBankRegs[i] ?? 0) & 0x3f;
      }
    }
    if (Array.isArray(state.chrBankRegs)) {
      for (let i = 0; i < this.chrBankRegs.length; i++) {
        this.chrBankRegs[i] = (state.chrBankRegs[i] ?? 0) & 0xff;
      }
    }
    const mirroring =
      state.mirroring === 'horizontal' || state.mirroring === 'vertical'
        ? state.mirroring
        : this.cartridge.mirroring;
    this.restoreMirroring(mirroring);
  }
}

export class Mapper33 extends TaitoBankingBase {
  constructor(cartridge) {
    super(cartridge, 'Taito TC0190');
  }

  cpuWrite(address, value) {
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address < 0x8000 || address >= 0xc000) return;
    switch (address & 0xa003) {
      case 0x8000:
        this.prgBankRegs[0] = value & 0x3f;
        this.setMirroring((value & 0x40) !== 0 ? 'horizontal' : 'vertical');
        break;
      case 0x8001:
        this.prgBankRegs[1] = value & 0x3f;
        break;
      case 0x8002:
        this.chrBankRegs[0] = value;
        break;
      case 0x8003:
        this.chrBankRegs[1] = value;
        break;
      case 0xa000:
      case 0xa001:
      case 0xa002:
      case 0xa003:
        this.chrBankRegs[2 + (address & 0x03)] = value;
        break;
      default:
        break;
    }
  }
}

registerMapper(33, Mapper33);
