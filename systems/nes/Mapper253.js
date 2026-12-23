/**
 * PolyCore – NES mapper 253 (Waixing VRC4e clone, 1 KiB CHR-RAM pages 4/5).
 *
 * Same VRC4e clone as mapper 252; PPU 1 KiB pages 4 and 5 ($1000-$13FF and
 * $1400-$17FF) are internal CHR RAM, all other pages use banked CHR ROM.
 */
import { registerMapper } from './Mapper.js';
import { WaixingVrc4Base, MAPPER253_CHR_RAM_WINDOWS } from './Mapper252.js';

export class Mapper253 extends WaixingVrc4Base {
  constructor(cartridge) {
    super(cartridge, 'VRC4e (Waixing 253)', MAPPER253_CHR_RAM_WINDOWS);
  }
}

registerMapper(253, Mapper253);
