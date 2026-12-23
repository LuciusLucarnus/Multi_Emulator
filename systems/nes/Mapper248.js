/**
 * PolyCore – NES mapper 248 (bad duplicate of mapper 115).
 *
 * NESdev documents mapper 248 as a mistaken assignment for games that belong
 * to mapper 115 (Kasheng SFC boards). Because the project list treats 248 as
 * a simple multicart slot, PolyCore provides the same simple, deterministic
 * control as mapper 247:
 * - Write $8000-$FFFF: bits 3-0 = 32 KiB PRG bank, bits 7-4 = 8 KiB CHR bank.
 * - 8 KiB PRG RAM at $6000-$7FFF, header-fixed mirroring, no IRQ or bus
 *   conflicts.
 * Games that really need the Kasheng SFC/MMC3 clone are not covered by this
 * simple fallback; use a proper mapper 115 implementation for those.
 */
import { registerMapper } from './Mapper.js';
import { Multicart247Base } from './Mapper247.js';

export class Mapper248 extends Multicart247Base {
  constructor(cartridge) {
    super(cartridge, 'Multicart (bad mapper 248 alias)');
  }
}

registerMapper(248, Mapper248);
