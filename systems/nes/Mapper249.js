/**
 * PolyCore – NES iNES mapper 249 (Waixing T9552).
 *
 * MMC3 with an external T9552 address scrambling chip, using the $00 bank
 * order (pattern 0 is the identity). Mapper 4 submapper 5 is the same board
 * with the $02 bank order. Register $5000-$5FFF write bits 0-2 select the
 * CHR scrambling pattern 0-7 (bits 0-1 also select the PRG pattern 0-3).
 * PRG/CHR windows, mirroring, PRG RAM and scanline IRQ are standard MMC3.
 * The scrambling tables live in Mapper4.js.
 */
import { registerMapper } from './Mapper.js';
import { Mapper4 } from './Mapper4.js';

export class Mapper249 extends Mapper4 {
  constructor(cartridge) {
    super(cartridge);
    // Mapper4 sets isT9552 and the $00-order remapping for mapper 249.
    this.name = 'T9552 (mapper 249)';
    this.busConflicts = false;
  }
}

registerMapper(249, Mapper249);
