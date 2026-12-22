/**
 * PolyCore – NES mapper 1 (MMC1: SxROM / UxROM-style boards).
 *
 * - Serial port: five writes (LSB first) to $8000-$FFFF fill an internal
 *   shift register; the destination register is selected by address bits
 *   13-14. A write with bit 7 set resets the shift register and sets the
 *   PRG mode to 3.
 * - PRG: $8000-$BFFF and $C000-$FFFF in 16 KiB banks (32 KiB, fixed/switch,
 *   fixed-first or fixed-last modes).
 * - CHR: 8 KiB switching or two independent 4 KiB banks; CHR RAM is fixed.
 * - Mirroring: single-screen lower/upper, vertical or horizontal, changed
 *   at runtime through the control register.
 *
 * Simplifications: the consecutive-cycle write ignore and PRG RAM disable
 * bit are not modelled (writes always reach the shift register and PRG RAM
 * is always readable/writable).
 */
import { Mapper, registerMapper } from './Mapper.js';

const MIRRORING = ['single', 'single-high', 'vertical', 'horizontal'];

export class Mapper1 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'MMC1';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 16384 !== 0) {
      throw new Error(`MMC1 needs PRG ROM in 16 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % 4096 !== 0)) {
      throw new Error(`MMC1 needs CHR ROM in 4 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgBanks = prgLength / 16384;
    this.chrBanks4k = cartridge.hasChrRam ? 0 : cartridge.chrRom.length / 4096;
    this.chrRam4k = cartridge.hasChrRam ? Math.max(1, Math.floor(cartridge.chrRam.length / 4096)) : 0;
    this.reset();
  }

  reset() {
    this.control = 0x0c; // PRG mode 3, single-screen lower mirroring
    this.chrBank0 = 0;
    this.chrBank1 = 0;
    this.prgBank = 0;
    this.shiftRegister = 0;
    this.shiftCount = 0;
    this.restoreMirroring('single');
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) return this.readPrgRam(address - 0x6000);
    if (address < 0x8000) return this.openBusByte();
    const bank = address >= 0xc000 ? this.prgBankHigh() : this.prgBankLow();
    const offset = address & 0x3fff;
    return this.cartridge.prgRom[(bank * 0x4000 + offset) % this.cartridge.prgRom.length];
  }

  prgBankLow() {
    const mode = (this.control >> 2) & 3;
    if (mode === 2) return 0;
    if (mode === 3) return this.prgBank % this.prgBanks;
    return this.prgBank & 0x0e;
  }

  prgBankHigh() {
    const mode = (this.control >> 2) & 3;
    if (mode === 0 || mode === 1) return ((this.prgBank & 0x0e) + 1) % this.prgBanks;
    if (mode === 2) return this.prgBank % this.prgBanks;
    return this.prgBanks - 1;
  }

  cpuWrite(address, value) {
    if (address >= 0x6000 && address < 0x8000) {
      this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address < 0x8000) return;
    value &= 0xff;
    if (value & 0x80) {
      this.shiftRegister = 0;
      this.shiftCount = 0;
      this.control |= 0x0c;
      return;
    }
    this.shiftRegister |= (value & 1) << this.shiftCount;
    this.shiftCount++;
    if (this.shiftCount < 5) return;
    const data = this.shiftRegister & 0x1f;
    this.shiftRegister = 0;
    this.shiftCount = 0;
    switch ((address >> 13) & 3) {
      case 0:
        this.control = data;
        this.setMirroring(MIRRORING[data & 3]);
        break;
      case 1:
        this.chrBank0 = data;
        break;
      case 2:
        this.chrBank1 = data;
        break;
      case 3:
        this.prgBank = data;
        break;
    }
  }

  /** Map a PPU pattern address to a physical 4 KiB CHR bank and offset. */
  chrLocation(address) {
    address &= 0x1fff;
    const offset = address & 0x0fff;
    if (this.cartridge.hasChrRam) {
      const slot = this.control & 0x10 ? (address < 0x1000 ? this.chrBank0 : this.chrBank1) : (this.chrBank0 & 0x1e) + (address >> 12);
      return { bank: slot % this.chrRam4k, offset };
    }
    if (this.control & 0x10) {
      const bank = address < 0x1000 ? this.chrBank0 : this.chrBank1;
      return { bank: bank % this.chrBanks4k, offset };
    }
    // 8 KiB mode: bit 0 of the bank number is ignored.
    const bank = (this.chrBank0 & 0x1e) + (address >> 12);
    return { bank: bank % this.chrBanks4k, offset };
  }

  ppuRead(address) {
    const { bank, offset } = this.chrLocation(address);
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[(bank * 0x1000 + offset) % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[bank * 0x1000 + offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    const { bank, offset } = this.chrLocation(address);
    this.cartridge.chrRam[(bank * 0x1000 + offset) % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      control: this.control,
      chrBank0: this.chrBank0,
      chrBank1: this.chrBank1,
      prgBank: this.prgBank,
      shiftRegister: this.shiftRegister,
      shiftCount: this.shiftCount,
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    this.control = state.control;
    this.chrBank0 = state.chrBank0;
    this.chrBank1 = state.chrBank1;
    this.prgBank = state.prgBank;
    this.shiftRegister = state.shiftRegister ?? 0;
    this.shiftCount = state.shiftCount ?? 0;
    this.restoreMirroring(state.mirroring ?? 'single');
  }
}

registerMapper(1, Mapper1);
