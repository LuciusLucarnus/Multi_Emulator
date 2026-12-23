/**
 * PolyCore – NES iNES mapper 47 (MMC3 multicart: Super Spike V'Ball +
 * Nintendo World Cup).
 *
 * - Standard MMC3 PRG/CHR banking, mirroring and scanline IRQ.
 * - $6000-$7FFF: block select bit 0 (writable only while the MMC3 PRG-RAM
 *   enable/write protection allows it; not readable, reads open bus).
 * - Each 128 KiB block holds 128 KiB PRG (16 x 8 KiB) and 128 KiB CHR
 *   (128 x 1 KiB). The MMC3's fixed last/second-last PRG banks are the last
 *   two banks of the selected block.
 * - No PRG RAM/PRG-ROM at $6000-$7FFF; no bus conflicts.
 */
import { registerMapper } from './Mapper.js';
import { Mapper4 } from './Mapper4.js';

export class Mapper47 extends Mapper4 {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'MMC3 Multicart (mapper 47)';
    this.busConflicts = false;
  }

  reset() {
    super.reset();
    this.block = 0;
  }

  canWriteBlock() {
    return !this.isNes2 || (this.mmc3WramEnabled && !this.mmc3WramWriteProtected);
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) return this.openBusByte();
    return super.cpuRead(address);
  }

  cpuWrite(address, value) {
    if (address >= 0x6000 && address < 0x8000) {
      if (this.canWriteBlock()) this.block = value & 1;
      return;
    }
    super.cpuWrite(address, value);
  }

  prgBankFor(address) {
    const modeSwap = (this.bankSelect & 0x40) !== 0;
    let bank;
    if (address < 0xa000) bank = modeSwap ? 14 : this.bankRegs[6];
    else if (address < 0xc000) bank = this.bankRegs[7];
    else if (address < 0xe000) bank = modeSwap ? this.bankRegs[6] : 14;
    else bank = 15;
    const inner = bank & 0x0f;
    return (this.block * 16 + inner) % this.prgBanks;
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
    return (this.block * 128 + this.rawChrBankFor(address)) % this.chrBanks;
  }

  saveState() {
    return { ...super.saveState(), block: this.block };
  }

  loadState(state) {
    if (!state) return;
    super.loadState(state);
    this.block = (state.block ?? 0) & 1;
  }
}

registerMapper(47, Mapper47);
