/**
 * PolyCore – NES iNES mapper 22 (Konami VRC2a, PCB 351618).
 *
 * VRC2a is the third VRC2 board wiring and has its own bank logic compared
 * with VRC2b (mapper 23 submapper 3) and VRC2c (mapper 25 submapper 3):
 * - CPU A0/A1 are swapped for register selection. All registers live in the
 *   $8000/$9000/$A000/$B000-$E000 groups; only the low two address bits
 *   select the sub-register, so the canonical even/odd nibble pairs appear
 *   at $B000/$B002, $B001/$B003, $C000/$C002, $C001/$C003 etc.
 * - PRG ROM: 8 KiB switchable banks at $8000 ($800x) and $A000 ($A00x) with
 *   5-bit bank numbers, and the last 16 KiB fixed at $C000/$E000. There is
 *   no VRC4 swap mode, no PRG RAM and no IRQ device.
 * - CHR ROM/RAM: eight 1 KiB windows from 8-bit low/high nibble pairs, but
 *   the CHR bank outputs are wired one bit lower on this PCB. The effective
 *   bank is `(low | high << 4) >> 1`, i.e. the written bit 0 is lost and the
 *   board reaches at most 128 KiB of CHR.
 * - Nametable mirroring at $9000-$9003 uses only bit 0 (0 vertical, 1
 *   horizontal); bit 1 is ignored.
 * - $6000-$6FFF has the VRC2 Microwire latch on VRC2b boards, but PCB 351618
 *   ties the EEPROM data pin to ground: reads return open bus with D0 low
 *   and writes do not change a latch. $7000-$7FFF is open bus.
 */
import { registerMapper } from './Mapper.js';
import { Vrc2Base } from './Vrc2.js';

export const VRC2A_CHR_SHIFT = 1;

export class Mapper22 extends Vrc2Base {
  constructor(cartridge) {
    super(cartridge, {
      name: 'VRC2a',
      isVrc2: true,
      wirings: ['VRC2a'],
      vrc2Latch: false,
      chrShift: VRC2A_CHR_SHIFT,
      maxChr: 0x20000,
    });
    this.variant = this.name;
    this.submapper = cartridge.submapper ?? 0;
  }
}

registerMapper(22, Mapper22);
