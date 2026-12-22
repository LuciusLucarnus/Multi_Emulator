/**
 * PolyCore – NES mapper 6 (MMC3 clone).
 *
 * The Round-9 task groups iNES mapper 6 under "MMC3 clone": it uses the MMC3
 * register set ($8000/$8001 bank select/data, $A000 mirroring, $C000/$C001
 * IRQ latch/reload, $E000/$E001 IRQ disable/enable) with the same PRG/CHR
 * banking and A12 scanline counter as Mapper4. It is therefore a thin
 * subclass with its own name.
 *
 * Note: NESdev assigns iNES mapper 6 to FFE Magic Card disk conversions.
 * That FFE register set is not modelled here; this class implements the
 * requested MMC3-clone behaviour. Bus conflicts and four-screen VRAM use the
 * same approximations as Mapper4.
 */
import { Mapper4 } from './Mapper4.js';
import { registerMapper } from './Mapper.js';

export class Mapper6 extends Mapper4 {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'MMC3 clone';
  }
}

registerMapper(6, Mapper6);
