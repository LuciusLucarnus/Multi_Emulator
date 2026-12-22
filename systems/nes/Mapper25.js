/**
 * PolyCore – NES iNES mapper 25 (Konami VRC2c / VRC4b/VRC4d).
 *
 * Plain iNES and NES 2.0 submapper 0 use the combined VRC4b/VRC4d decoder
 * (VRC4 is presumed; the VRC4b wiring overlaps the VRC2c address map).
 * NES 2.0 submapper 1 selects VRC4b (A1/A0), submapper 2 selects VRC4d
 * (A3/A2), and submapper 3 selects VRC2c (A1/A0), which has 8 KiB PRG RAM
 * at $6000-$7FFF instead of the Microwire latch and no VRC4 features.
 * Submapper 4 is the documented unused VRC2 allocation with the VRC4d wiring.
 */
import { registerMapper } from './Mapper.js';
import { Vrc2Base } from './Vrc2.js';

function resolveVariant(cartridge) {
  const sub = cartridge.submapper ?? 0;
  switch (sub) {
    case 1:
      return { name: 'VRC4b', isVrc2: false, wirings: ['VRC4b'] };
    case 2:
      return { name: 'VRC4d', isVrc2: false, wirings: ['VRC4d'] };
    case 3:
      return { name: 'VRC2c', isVrc2: true, wirings: ['VRC2c'], vrc2Ram: true };
    case 4:
      return { name: 'VRC2', isVrc2: true, wirings: ['VRC4d'] };
    default:
      return { name: 'VRC4b/d', isVrc2: false, wirings: ['VRC4b', 'VRC4d'] };
  }
}

export class Mapper25 extends Vrc2Base {
  constructor(cartridge) {
    super(cartridge, resolveVariant(cartridge));
    this.variant = this.name;
    this.submapper = cartridge.submapper ?? 0;
  }
}

registerMapper(25, Mapper25);
