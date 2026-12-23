/**
 * PolyCore – NES iNES mapper 250 (Nitra multicart).
 *
 * Standard MMC3 PRG/CHR banking, mirroring, PRG RAM and scanline IRQ, but
 * the registers are decoded with address line A10 in place of A0 and the
 * address low byte (A7-A0) supplies the written value; the data bus is
 * ignored. Registers therefore live at $8000/$8400, $9000/$9400,
 * $A000/$A400, $B000/$B400, $C000/$C400, $D000/$D400, $E000/$E400 and
 * $F000/$F400 (plus mirrors). No bus conflicts.
 */
import { registerMapper } from './Mapper.js';
import { Mapper4 } from './Mapper4.js';

export class Mapper250 extends Mapper4 {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Nitra MMC3 (mapper 250)';
    this.busConflicts = false;
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    if (address < 0x8000) {
      super.cpuWrite(address, value);
      return;
    }
    const group = address & 0xe000;
    const parity = (address & 0x0400) !== 0 ? 1 : 0;
    const latchValue = address & 0x00ff;
    super.cpuWrite(group | parity, latchValue);
  }
}

registerMapper(250, Mapper250);
