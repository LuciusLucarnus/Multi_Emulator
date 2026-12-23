/**
 * PolyCore – NES mapper 248 (bad duplicate of mapper 115).
 *
 * NESdev documents mapper 248 as a mistaken assignment for games that belong
 * to mapper 115 (Kasheng SFC boards). PolyCore maps 248 to the exact same
 * Kasheng SFC implementation as mapper 115 ($6000/$6001 outer registers,
 * MMC3 banking and Sharp-style scanline IRQ).
 */
import { registerMapper } from './Mapper.js';
import { Mapper115 } from './Mapper115.js';

export class Mapper248 extends Mapper115 {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Kasheng SFC (mapper 248 alias)';
  }
}

registerMapper(248, Mapper248);
