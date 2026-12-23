/**
 * PolyCore – NES iNES mapper 245 (Waixing F003).
 *
 * MMC3 clone with 8 KiB battery-backed PRG RAM and 8 KiB unbanked CHR RAM.
 * The MMC3's CHR A11 output is repurposed as PRG A19: bit 1 (value $02) of
 * the currently active MMC3 CHR bank register selects the 512 KiB PRG half
 * for the whole CPU $8000-$FFFF window. Because PPU A12 is grounded, only
 * CHR registers 0/1 (with $8000 bit 7 = 0, 2 KiB mode) or 2-5 (bit 7 = 1,
 * 1 KiB mode) are functional; they select which tile range uses which outer
 * PRG bank. Both pattern tables are wired directly to the 8 KiB CHR RAM, so
 * the MMC3 CHR banks do not affect PPU addresses.
 * Mirroring, PRG RAM and scanline IRQ are standard MMC3. No bus conflicts.
 */
import { registerMapper } from './Mapper.js';
import { Mapper4 } from './Mapper4.js';

export class Mapper245 extends Mapper4 {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Waixing F003 (mapper 245)';
    this.busConflicts = false;
    const prgLength = cartridge.prgRom.length;
    if (prgLength > 0x100000) {
      throw new Error(`Waixing F003 supports at most 1 MiB PRG ROM, got ${prgLength} bytes`);
    }
  }

  reset() {
    super.reset();
    this.activeOuter = 0;
  }

  /** MMC3 CHR register index that supplies the tiles at a PPU address. */
  activeChrRegister(address) {
    const slot = (address >> 10) & 7;
    const inverted = (this.bankSelect & 0x80) !== 0;
    if (!inverted) {
      if (slot < 2) return 0;
      if (slot < 4) return 1;
      return slot - 2;
    }
    if (slot < 4) return slot + 2;
    if (slot < 6) return 0;
    return 1;
  }

  updateActiveOuter(address) {
    const reg = this.activeChrRegister(address);
    this.activeOuter = (this.bankRegs[reg] >> 1) & 1;
  }

  ppuRead(address) {
    address &= 0x1fff;
    this.clockA12(address);
    this.updateActiveOuter(address);
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[address % this.cartridge.chrRam.length];
    }
    const chr = this.cartridge.chrRom;
    if (!chr || chr.length === 0) return 0;
    return chr[address % chr.length];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    this.updateActiveOuter(address);
    this.cartridge.chrRam[address % this.cartridge.chrRam.length] = value & 0xff;
  }

  prgBankFor(address) {
    const modeSwap = (this.bankSelect & 0x40) !== 0;
    let inner;
    if (address < 0xa000) inner = modeSwap ? 62 : this.bankRegs[6] & 0x3f;
    else if (address < 0xc000) inner = this.bankRegs[7] & 0x3f;
    else if (address < 0xe000) inner = modeSwap ? this.bankRegs[6] & 0x3f : 62;
    else inner = 63;
    return (this.activeOuter * 64 + inner) % this.prgBanks;
  }

  saveState() {
    return { ...super.saveState(), activeOuter: this.activeOuter };
  }

  loadState(state) {
    if (!state) return;
    super.loadState(state);
    this.activeOuter = state.activeOuter ? 1 : 0;
  }
}

registerMapper(245, Mapper245);
