/**
 * PolyCore – NES iNES mapper 118 (TxSROM: TLSROM / TKSROM).
 *
 * Standard MMC3 PRG banking, mirroring, PRG RAM and scanline IRQ, except:
 * - CHR A17 drives CIRAM A10 instead of the MMC3's normal CIRAM A10 output.
 *   The MMC3 CHR bank registers' bit 7 (M) therefore selects the 1 KiB CIRAM
 *   page for the nametable slots:
 *     2 KiB CHR mode: R0.M for $2000-$27FF, R1.M for $2800-$2FFF.
 *     1 KiB CHR mode: R2.M..R5.M for $2000-$23FF/$2400-$27FF/$2800-$2BFF/
 *     $2C00-$2FFF.
 *   The corresponding M bit is ignored when that CHR register is mapped to
 *   $1000-$1FFF in the other CHR mode.
 * - CHR bank bits D6..D0 select the 1/2 KiB CHR bank (bit 7 is the mirroring
 *   bit). $A000 mirroring writes have no effect.
 * - TKSROM has 8 KiB PRG RAM (optional battery); TLSROM has none. The
 *   cartridge's PRG RAM window is used as usual (header RAM size).
 * - No bus conflicts.
 */
import { registerMapper } from './Mapper.js';
import { Mapper4 } from './Mapper4.js';

export class Mapper118 extends Mapper4 {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'TxSROM/TLSROM (mapper 118)';
    this.busConflicts = false;
  }

  reset() {
    super.reset();
    if (!this.ciram) this.ciram = new Uint8Array(0x800);
    else this.ciram.fill(0);
  }

  cpuWrite(address, value) {
    // The $A000 mirroring register is bypassed by CHR A17 -> CIRAM A10.
    if (address >= 0xa000 && address < 0xc000 && (address & 1) === 0) return;
    super.cpuWrite(address, value);
  }

  /** CHR register index whose M bit drives CIRAM A10 for a nametable address. */
  nametableRegisterFor(address) {
    const offset = address & 0x0fff;
    const table = (offset >> 10) & 3;
    const inverted = (this.bankSelect & 0x80) !== 0;
    if (!inverted) return table < 2 ? 0 : 1;
    return 2 + table;
  }

  nametableOffset(address) {
    const offset = address & 0x0fff;
    const within = offset & 0x3ff;
    const reg = this.nametableRegisterFor(address);
    const page = (this.bankRegs[reg] >> 7) & 1;
    return (page << 10) | within;
  }

  ppuReadNametable(address) {
    return this.ciram[this.nametableOffset(address)];
  }

  ppuWriteNametable(address, value) {
    this.ciram[this.nametableOffset(address)] = value & 0xff;
  }

  saveState() {
    return { ...super.saveState(), ciram: Array.from(this.ciram) };
  }

  loadState(state) {
    if (!state) return;
    super.loadState(state);
    this.ciram.fill(0);
    if (Array.isArray(state.ciram)) {
      const count = Math.min(state.ciram.length, this.ciram.length);
      for (let i = 0; i < count; i++) this.ciram[i] = state.ciram[i] & 0xff;
    }
  }
}

registerMapper(118, Mapper118);
