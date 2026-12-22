/**
 * PolyCore – NES iNES mapper 23 (Konami VRC2b / VRC4e/VRC4f).
 *
 * Plain iNES and NES 2.0 submapper 0 use the combined VRC4e/VRC4f decoder
 * (VRC4 is presumed; the VRC4f wiring overlaps the VRC2b address map).
 * NES 2.0 submapper 1 selects VRC4f (A0/A1), submapper 2 selects VRC4e
 * (A2/A3), and submapper 3 selects VRC2b (A0/A1) with the one-bit Microwire
 * latch at $6000-$6FFF instead of WRAM or VRC4 features. Submapper 4 is the
 * documented unused VRC2 allocation with the VRC4e wiring.
 */
import { registerMapper } from './Mapper.js';
import { Vrc2Base } from './Vrc2.js';

function resolveVariant(cartridge) {
  const sub = cartridge.submapper ?? 0;
  switch (sub) {
    case 1:
      return { name: 'VRC4f', isVrc2: false, wirings: ['VRC4f'] };
    case 2:
      return { name: 'VRC4e', isVrc2: false, wirings: ['VRC4e'] };
    case 3:
      return { name: 'VRC2b', isVrc2: true, wirings: ['VRC2b'] };
    case 4:
      return { name: 'VRC2', isVrc2: true, wirings: ['VRC4e'] };
    default:
      return { name: 'VRC4e/f', isVrc2: false, wirings: ['VRC4f', 'VRC4e'] };
  }
}

export class Mapper23 extends Vrc2Base {
  constructor(cartridge) {
    super(cartridge, resolveVariant(cartridge));
    this.variant = this.name;
    this.submapper = cartridge.submapper ?? 0;
  }
}

registerMapper(23, Mapper23);
