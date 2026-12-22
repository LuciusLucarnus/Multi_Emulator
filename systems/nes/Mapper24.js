/**
 * PolyCore – NES mapper 24 (Konami VRC6a, A0/A1 straight).
 *
 * See Vrc6.js for PRG/CHR banking, mirroring control, VRC IRQ and the two
 * pulse + sawtooth expansion audio channels.
 */
import { registerMapper } from './Mapper.js';
import { Vrc6 } from './Vrc6.js';

export class Mapper24 extends Vrc6 {
  constructor(cartridge) {
    super(cartridge, 'VRC6a');
  }
}

registerMapper(24, Mapper24);
