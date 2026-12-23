/**
 * PolyCore – NES iNES mapper 254 (BTL Pikachu Y2K).
 *
 * Standard MMC3 PRG/CHR banking, mirroring, PRG RAM and scanline IRQ, plus:
 * - A write to $A001-$BFFF (odd) sets the PRG-RAM read XOR mask.
 * - Until the game writes to $8000-$9FFE (even, the normal bank-select
 *   register) at least once, PRG-RAM reads are XORed with that mask.
 * - After the first $8000 write, PRG-RAM reads return the raw RAM byte.
 * PRG-RAM writes are never XORed. The XOR mask and the reset-detection flag
 * are kept in the save state. No bus conflicts.
 */
import { registerMapper } from './Mapper.js';
import { Mapper4 } from './Mapper4.js';

export class Mapper254 extends Mapper4 {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Pikachu Y2K (mapper 254)';
    this.busConflicts = false;
  }

  reset() {
    super.reset();
    this.xorMask = 0;
    this.xorDisabled = false;
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) {
      if (this.isNes2 && !this.mmc3WramEnabled) return this.openBusByte();
      const value = this.readPrgRam(address - 0x6000);
      return this.xorDisabled ? value : value ^ this.xorMask;
    }
    return super.cpuRead(address);
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address >= 0x8000 && address < 0xa000 && (address & 1) === 0) {
      this.xorDisabled = true;
      super.cpuWrite(address, value);
      return;
    }
    if (address >= 0xa000 && address < 0xc000 && (address & 1) === 1) {
      this.xorMask = value;
      super.cpuWrite(address, value);
      return;
    }
    super.cpuWrite(address, value);
  }

  saveState() {
    return {
      ...super.saveState(),
      xorMask: this.xorMask,
      xorDisabled: this.xorDisabled,
    };
  }

  loadState(state) {
    if (!state) return;
    super.loadState(state);
    this.xorMask = (state.xorMask ?? 0) & 0xff;
    this.xorDisabled = !!state.xorDisabled;
  }
}

registerMapper(254, Mapper254);
