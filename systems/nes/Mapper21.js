/**
 * PolyCore – NES iNES mapper 21 (Konami VRC4a/VRC4c).
 *
 * Plain iNES and NES 2.0 submapper 0 use the combined VRC4a/VRC4c address
 * decoder (both PCB wirings at once; VRC4 is presumed). NES 2.0 submappers
 * 1 and 2 select the single VRC4a (A1/A2) and VRC4c (A6/A7) wirings.
 * Submappers 3 and 4 are the documented (unused) VRC2 allocations with the
 * same wirings; they disable VRC4-only mirroring/swap/IRQ and expose the
 * VRC2 Microwire latch at $6000-$6FFF.
 */
import { registerMapper } from './Mapper.js';
import { Vrc2Base } from './Vrc2.js';

function resolveVariant(cartridge) {
  const sub = cartridge.submapper ?? 0;
  switch (sub) {
    case 1:
      return { name: 'VRC4a', isVrc2: false, wirings: ['VRC4a'] };
    case 2:
      return { name: 'VRC4c', isVrc2: false, wirings: ['VRC4c'] };
    case 3:
      return { name: 'VRC2', isVrc2: true, wirings: ['VRC4a'] };
    case 4:
      return { name: 'VRC2', isVrc2: true, wirings: ['VRC4c'] };
    default:
      return { name: 'VRC4a/c', isVrc2: false, wirings: ['VRC4a', 'VRC4c'] };
  }
}

export class Mapper21 extends Vrc2Base {
  constructor(cartridge) {
    super(cartridge, resolveVariant(cartridge));
    this.variant = this.name;
    this.submapper = cartridge.submapper ?? 0;
  }
}

registerMapper(21, Mapper21);
