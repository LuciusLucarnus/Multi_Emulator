/**
 * PolyCore – NES mapper 115 (Kasheng SFC-02B/-03/-004, also assigned 248).
 *
 * Clean-room implementation following the NESdev wiki:
 * - MMC3-compatible core: $8000/$8001 with mask $E001, R0-R7, PRG RAM,
 *   mirroring ($A000), Sharp new-style A12 scanline IRQ ($C000-$FFFF).
 * - Outer register $6000 (mask $E003): D~[MPN. PPPp]
 *     bit 7 M: 0 = MMC3 mode, 1 = NROM mode
 *     bit 5: PRG A18 (selects the 256 KiB half of a 512 KiB PRG ROM)
 *     bit 4 N (NROM mode): 0 = NROM-128 (p selects the 16 KiB bank),
 *                          1 = NROM-256 (CPU A14 selects the 16 KiB half)
 *     bits 3-0 PPPp (NROM mode): PRG A17-A14
 *   In MMC3 mode the MMC3 bank index supplies PRG A13-A17 (5 bits) and bit 5
 *   supplies A18; the fixed banks are the last two 8 KiB banks inside the
 *   selected 256 KiB half.
 * - $6001 bit 0: CHR A18 (selects the 256 KiB half of a 512 KiB CHR ROM).
 *   MMC3 R0-R5 supply the 8-bit 1 KiB CHR bank number inside that half.
 * - $6002 read: solder-pad bits 0-2 (no pads fitted = 0); $6000/$6001/$6003
 *   are write-only/read open bus. The $6000-$7FFF window is decoded only by
 *   A1-A0 (mask $E003 mirrors every address), so the whole window is outer
 *   registers/pads and there is no PRG RAM, independent of the MMC3 WRAM
 *   interface.
 * - Mapper 248 is the same board (NESdev documents 248 as a bad assignment
 *   for mapper 115) and uses this class unchanged.
 *
 * Limits: the MMC3 A12 filter is the stock Sharp-style edge detector of
 * Mapper4. Save states carry the two outer registers.
 */
import { registerMapper } from './Mapper.js';
import { Mapper4 } from './Mapper4.js';

export const MAPPER115_PRG_BANK_SIZE = 8192;
export const MAPPER115_MAX_PRG_SIZE = 0x80000;
export const MAPPER115_MAX_CHR_SIZE = 0x80000;

export class Mapper115 extends Mapper4 {
  constructor(cartridge) {
    super(cartridge);
    this.name = cartridge.mapperId === 248 ? 'Kasheng SFC (mapper 248 alias)' : 'Kasheng SFC';
    const prgLength = cartridge.prgRom.length;
    if (prgLength < 0x8000) {
      throw new Error(`${this.name} needs at least 32 KiB PRG ROM, got ${prgLength} bytes`);
    }
    if (prgLength > MAPPER115_MAX_PRG_SIZE) {
      throw new Error(`${this.name} supports at most 512 KiB PRG ROM, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && cartridge.chrRom.length > MAPPER115_MAX_CHR_SIZE) {
      throw new Error(
        `${this.name} supports at most 512 KiB CHR ROM, got ${cartridge.chrRom.length} bytes`,
      );
    }
    this.reset();
  }

  reset() {
    super.reset();
    this.prgModeReg = 0; // $6000 outer PRG/NROM register
    this.chrOuter = 0; // $6001 bit 0 = CHR A18
    this.solderPads = (this.cartridge.solderPads ?? 0) & 0x07;
  }

  cpuRead(address) {
    address &= 0xffff;
    if (address >= 0x6000 && address < 0x8000) {
      // Mask $E003 ignores A2-A12: every $600x address mirrors the registers.
      if ((address & 0x0003) === 2) return this.solderPads;
      return this.openBusByte();
    }
    return super.cpuRead(address);
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      const reg = address & 0x0003;
      if (reg === 0) this.prgModeReg = value;
      else if (reg === 1) this.chrOuter = value & 0x01;
      // $6002 (solder pads) and $6003 are read-only/ignored.
      return;
    }
    super.cpuWrite(address, value);
  }

  prgBankFor(address) {
    const reg = this.prgModeReg;
    const bankRegs = this.bankRegs;
    if ((reg & 0x80) !== 0) {
      // NROM mode: 16 KiB bank number from A18, PPP and p/CPU A14.
      const a18 = (reg & 0x20) !== 0 ? 0x10 : 0;
      const pp = (reg >> 1) & 0x07;
      let bank16;
      if ((reg & 0x10) !== 0) {
        bank16 = a18 | (pp << 1) | ((address >> 14) & 1);
      } else {
        bank16 = a18 | (pp << 1) | (reg & 0x01);
      }
      return ((bank16 << 1) | ((address >> 13) & 1)) % this.prgBanks;
    }
    // MMC3 mode: 5-bit MMC3 bank inside the 256 KiB half from $6000 bit 5.
    const a18 = (reg & 0x20) !== 0 ? 0x20 : 0;
    const swap = (this.bankSelect & 0x40) !== 0;
    let bank;
    if (address < 0xa000) bank = swap ? 0x1e : bankRegs[6];
    else if (address < 0xc000) bank = bankRegs[7];
    else if (address < 0xe000) bank = swap ? bankRegs[6] : 0x1e;
    else bank = 0x1f;
    return ((bank & 0x1f) | a18) % this.prgBanks;
  }

  chrBankFor(address) {
    const bank = (this.rawChrBankFor(address & 0x1fff) & 0xff) | (this.chrOuter << 8);
    return bank % this.chrBanks;
  }

  saveState() {
    const state = super.saveState();
    state.prgMode115 = this.prgModeReg;
    state.chrOuter115 = this.chrOuter;
    return state;
  }

  loadState(state) {
    super.loadState(state);
    if (!state) return;
    this.prgModeReg = (state.prgMode115 ?? 0) & 0xff;
    this.chrOuter = (state.chrOuter115 ?? 0) & 0x01;
  }
}

registerMapper(115, Mapper115);
