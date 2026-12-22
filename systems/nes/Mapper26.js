/**
 * PolyCore – NES mapper 26 (Konami VRC6b, A0/A1 swapped).
 *
 * Same chip as mapper 24; register writes decode A0/A1 swapped, so the
 * register normally at $x001 lives at $x002 and vice versa. Audio registers,
 * CHR/PRG banking, $B003 bank style and the VRC IRQ use the same shared core.
 */
import { registerMapper } from './Mapper.js';
import { Vrc6 } from './Vrc6.js';

export class Mapper26 extends Vrc6 {
  constructor(cartridge) {
    super(cartridge, 'VRC6b');
  }
}

registerMapper(26, Mapper26);
