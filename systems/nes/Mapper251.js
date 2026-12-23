/**
 * PolyCore – NES iNES mapper 251.
 *
 * NESdev documents mapper 251 as a duplicate of mapper 45 (GA23C ASIC):
 * an MMC3 clone with four outer bank registers written successively at
 * address $6000 (even addresses in $6000-$6FFF). A write to $6001 (odd
 * addresses in $6000-$6FFF) resets the outer registers, releases the
 * register lock and restarts the write pointer at register #0.
 *
 * Outer registers:
 *   r0: CHR A10-A17 OR value.
 *   r1: bits 7-6 = PRG A20-A19, bits 5-0 = PRG A13-A18 OR value.
 *   r2: bits 7-6 = CHR A20-A21 and PRG A21-A22; bits 5-4 = CHR A19-A18;
 *       bits 3-0 = number of CHR bank bits taken from the MMC3 (0xF = 8
 *       bits, 0xE = 7 bits, ... 0x8 = 1 bit, 0x7..0 = 0 bits).
 *   r3: bit 6 = lock outer registers; bits 5-0 = PRG-AND mask (inverted:
 *       0x00 = 512 KiB / all 6 MMC3 bits, 0x20 = 256 KiB / 5 bits).
 * PRG RAM reads remain available; writes to the register windows go to the
 * outer registers, not RAM. MMC3 banking, mirroring and IRQ are standard.
 */
import { registerMapper } from './Mapper.js';
import { Mapper4 } from './Mapper4.js';

export class Mapper251 extends Mapper4 {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'GA23C (mapper 251)';
    this.busConflicts = false;
  }

  reset() {
    super.reset();
    this.outerRegs = new Uint8Array(4);
    this.outerPointer = 0;
    this.outerLocked = false;
  }

  resetOuterRegisters() {
    this.outerRegs.fill(0);
    this.outerPointer = 0;
    this.outerLocked = false;
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    const decoded = address & 0xf001;
    if (decoded === 0x6000) {
      if (!this.outerLocked) {
        const index = this.outerPointer & 3;
        this.outerRegs[index] = value;
        this.outerPointer = (index + 1) & 3;
        if (index === 3 && (value & 0x40) !== 0) this.outerLocked = true;
      }
      return;
    }
    if (decoded === 0x6001) {
      this.resetOuterRegisters();
      return;
    }
    super.cpuWrite(address, value);
  }

  rawPrgBankFor(address) {
    const modeSwap = (this.bankSelect & 0x40) !== 0;
    let bank;
    if (address < 0xa000) bank = modeSwap ? 62 : this.bankRegs[6] & 0x3f;
    else if (address < 0xc000) bank = this.bankRegs[7] & 0x3f;
    else if (address < 0xe000) bank = modeSwap ? this.bankRegs[6] & 0x3f : 62;
    else bank = 63;
    return bank & 0x3f;
  }

  prgBankFor(address) {
    const r1 = this.outerRegs[1];
    const r2 = this.outerRegs[2];
    const r3 = this.outerRegs[3];
    const prgMask = (~r3) & 0x3f;
    const orValue = ((r1 & 0xff) | (((r2 >> 6) & 3) << 8)) >>> 0;
    const physical = orValue | (this.rawPrgBankFor(address) & prgMask);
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
    return bank & 0xff;
  }

  chrMask() {
    const count = this.outerRegs[2] & 0x0f;
    const bits = count >= 8 ? count - 7 : 0;
    if (bits <= 0) return 0;
    return (1 << bits) - 1;
  }

  chrBankFor(address) {
    const r0 = this.outerRegs[0];
    const r2 = this.outerRegs[2];
    const orValue = (r0 | (((r2 >> 4) & 3) << 8) | (((r2 >> 6) & 3) << 10)) >>> 0;
    const physical = orValue | (this.rawChrBankFor(address) & this.chrMask());
    return physical % this.chrBanks;
  }

  saveState() {
    return {
      ...super.saveState(),
      outerRegs: Array.from(this.outerRegs),
      outerPointer: this.outerPointer,
      outerLocked: this.outerLocked,
    };
  }

  loadState(state) {
    if (!state) return;
    super.loadState(state);
    this.outerRegs.fill(0);
    if (Array.isArray(state.outerRegs)) {
      for (let i = 0; i < 4; i++) this.outerRegs[i] = (state.outerRegs[i] ?? 0) & 0xff;
    }
    this.outerPointer = (state.outerPointer ?? 0) & 3;
    this.outerLocked = !!state.outerLocked;
  }
}

registerMapper(251, Mapper251);
