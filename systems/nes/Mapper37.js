/**
 * PolyCore – NES iNES mapper 37 (Nintendo MMC3 multicart).
 *
 * Used by Super Mario Bros. + Tetris + Nintendo World Cup (PAL). Three
 * MMC3-compatible games share one ROM:
 * - Standard MMC3 PRG/CHR banking, mirroring and scanline IRQ.
 * - $6000-$7FFF: outer bank select `.... .QBB` (Q = bit 2, B = bits 1-0).
 *   The register is only writable while the MMC3 PRG-RAM enable/write
 *   protection allows it; it is not readable (the range reads open bus).
 * - PRG: 8 KiB inner banks, 64/128 KiB outer windows. A17 = Q. A16 is
 *   forced high when B = 3, otherwise the MMC3 PRG A16 output is ANDed with
 *   Q. Values 0-2 select $00000-$0FFFF, 3 selects $10000-$1FFFF, values
 *   4-6 select $20000-$3FFFF and 7 selects $30000-$3FFFF.
 * - CHR: 1/2 KiB inner banks; Q drives CHR A17 (128 KiB windows).
 * - No PRG RAM/PRG-ROM at $6000-$7FFF; no bus conflicts.
 */
import { registerMapper } from './Mapper.js';
import { Mapper4 } from './Mapper4.js';

export class Mapper37 extends Mapper4 {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'MMC3 Multicart (mapper 37)';
    this.busConflicts = false;
  }

  reset() {
    super.reset();
    this.outerRegister = 0;
  }

  canWriteOuter() {
    return !this.isNes2 || (this.mmc3WramEnabled && !this.mmc3WramWriteProtected);
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) return this.openBusByte();
    return super.cpuRead(address);
  }

  cpuWrite(address, value) {
    if (address >= 0x6000 && address < 0x8000) {
      if (this.canWriteOuter()) this.outerRegister = value & 0x07;
      return;
    }
    super.cpuWrite(address, value);
  }

  rawPrgBankFor(address) {
    const last = this.prgBanks - 1;
    const secondLast = Math.max(0, last - 1);
    const modeSwap = (this.bankSelect & 0x40) !== 0;
    let bank;
    if (address < 0xa000) bank = modeSwap ? secondLast : this.bankRegs[6];
    else if (address < 0xc000) bank = this.bankRegs[7];
    else if (address < 0xe000) bank = modeSwap ? this.bankRegs[6] : secondLast;
    else bank = last;
    return bank & 0x3f;
  }

  prgBankFor(address) {
    const q = (this.outerRegister >> 2) & 1;
    const b = this.outerRegister & 3;
    const inner = this.rawPrgBankFor(address);
    const innerA16 = (inner >> 3) & 1;
    const a16 = b === 3 ? 1 : innerA16 & q;
    const physical = (q << 4) | (a16 << 3) | (inner & 7);
    return physical % this.prgBanks;
  }

  rawChrBankFor(address) {
    const inverted = (this.bankSelect & 0x80) !== 0;
    const r = this.bankRegs;
    let bank;
    if (!inverted) {
      if (address < 0x0800) bank = (r[0] & 0xfe) + (address >> 10);
      else if (address < 0x1000) bank = (r[1] & 0xfe) + ((address - 0x0800) >> 10);
      else bank = r[2 + ((address - 0x1000) >> 10)];
    } else if (address < 0x1000) {
      bank = r[2 + (address >> 10)];
    } else if (address < 0x1800) {
      bank = (r[0] & 0xfe) + ((address - 0x1000) >> 10);
    } else {
      bank = (r[1] & 0xfe) + ((address - 0x1800) >> 10);
    }
    return bank & 0x7f;
  }

  chrBankFor(address) {
    const q = (this.outerRegister >> 2) & 1;
    return ((q << 7) | this.rawChrBankFor(address)) % this.chrBanks;
  }

  saveState() {
    return { ...super.saveState(), outerRegister: this.outerRegister };
  }

  loadState(state) {
    if (!state) return;
    super.loadState(state);
    this.outerRegister = (state.outerRegister ?? 0) & 0x07;
  }
}

registerMapper(37, Mapper37);
