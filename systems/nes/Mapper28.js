/**
 * PolyCore – NES mapper 28 (Action 53 homebrew multicart).
 *
 * Clean-room implementation based on the NESdev wiki:
 * - Register select: any write to $5000-$5FFF selects one of four registers.
 *   Bit 7 selects supervisor (1) vs user (0) registers; bit 0 selects register
 *   0 or 1 inside the group. The selected value is written to $8000-$FFFF.
 * - Register $00: CHR RAM bank (bits 1-0 select an 8 KiB page of the 32 KiB
 *   CHR RAM). Bit 4 updates bit 0 of the mirroring mode while in a 1-screen
 *   mode (0 or 1).
 * - Register $01: inner PRG bank (bits 3-0). Bit 4 updates mirroring bit 0
 *   while in a 1-screen mode.
 * - Register $80: mode (bits 5-4 outer bank size 32/64/128/256 KiB, bits 3-2
 *   PRG bank mode: 0/1 = 32 KiB, 2 = fixed bottom of outer bank at $8000
 *   with switchable current bank at $C000, 3 = switchable current bank at
 *   $8000 with fixed top of outer bank at $C000, bits 1-0 mirroring:
 *   0 1-screen lower, 1 1-screen upper, 2 vertical, 3 horizontal).
 * - Register $81: outer PRG bank (8 bits). The bank calculation follows the
 *   NESdev reference implementation; banks wrap modulo the ROM size when
 *   software selects a larger bank than the physical ROM provides.
 * - Power-on maps the last 16 KiB of PRG ROM at $C000-$FFFF (the rest of the
 *   state is unspecified; this model picks the last 32 KiB pair at
 *   $8000-$FFFF and the header mirroring). Mapper state is unchanged by
 *   reset(), as on hardware.
 * - There are no bus conflicts, no IRQ and no audio. 32 KiB CHR RAM is
 *   internal to the mapper (the board always has 32 KiB PPU RAM for CHR).
 *   Optional PRG RAM at $6000-$7FFF is exposed when present on the cartridge.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const ACTION53_CHR_RAM_SIZE = 0x8000;
export const ACTION53_MIRRORING = Object.freeze([
  'single',
  'single-high',
  'vertical',
  'horizontal',
]);
export const ACTION53_BANK_SIZE_MASKS = Object.freeze([0x01, 0x03, 0x07, 0x0f]);

function headerMirroringMode(mirroring) {
  switch (mirroring) {
    case 'single':
    case 'single-low':
      return 0;
    case 'single-high':
      return 1;
    case 'horizontal':
      return 3;
    case 'vertical':
    case 'four':
    default:
      // Action 53 has no four-screen mode; fall back to vertical.
      return 2;
  }
}

export class Mapper28 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Action 53';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 16384 !== 0) {
      throw new Error(`Action 53 needs PRG ROM in 16 KiB banks, got ${prgLength} bytes`);
    }
    if (prgLength > 0x800000) {
      throw new Error(`Action 53 supports at most 8 MiB PRG ROM, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam) {
      throw new Error(
        `Action 53 uses 32 KiB CHR RAM and needs CHR-RAM (CHR ROM size 0), got ${cartridge.chrRom.length} bytes of CHR ROM`,
      );
    }
    this.prgBanks = prgLength / 16384;
    this.chrRam = new Uint8Array(ACTION53_CHR_RAM_SIZE);
    this._powerOn();
  }

  /**
   * Deterministic power-on state: the last 16 KiB of the ROM is mapped at
   * $C000-$FFFF. The rest is unspecified on hardware, so choose the last
   * 32 KiB pair at $8000-$FFFF and the iNES header mirroring.
   */
  _powerOn() {
    const lastBank = this.prgBanks - 1;
    this.selectedRegister = 0x00;
    this.chrBank = 0;
    this.innerBank = lastBank & 0x0f;
    this.outerBank = (Math.floor(lastBank / 2)) & 0xff;
    this.mirroringMode = headerMirroringMode(this.cartridge.mirroring);
    // PRG mode 2 (fixed bottom of outer 32K at $8000, switchable bank at
    // $C000) with 32 KiB outer size and header mirroring.
    this.mode = (0 << 4) | (2 << 2) | this.mirroringMode;
    this.restoreMirroring(ACTION53_MIRRORING[this.mirroringMode]);
  }

  /**
   * Mapper state is unchanged by a console reset on Action 53 hardware. Only
   * re-apply the current mirroring to the PPU so a reset cannot leave the
   * PPU out of sync with the mapper register.
   */
  reset() {
    this.restoreMirroring(ACTION53_MIRRORING[this.mirroringMode]);
  }

  openBusByte() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  _updateMirroringFromMode() {
    this.mirroringMode = this.mode & 0x03;
    this.setMirroring(ACTION53_MIRRORING[this.mirroringMode]);
  }

  _applyMirrorBitFromData(value) {
    // Only the 1-screen modes 0 and 1 take mirroring bit 0 from D4 of $00/$01.
    if ((this.mirroringMode & 0x02) !== 0) return;
    const nextMode = (this.mode & ~0x01) | ((value >> 4) & 0x01);
    if (nextMode !== this.mode) {
      this.mode = nextMode;
      this._updateMirroringFromMode();
    }
  }

  /** Inner 16 KiB PRG bank selected for a CPU address ($8000-$FFFF). */
  prgBankFor(address) {
    const cpuA14 = (address >> 14) & 0x01;
    const outer = this.outerBank << 1;
    let bankMode = this.mode >> 2; // [SS1 SS0 PP1 PP0]
    if (((bankMode ^ cpuA14) & 0x03) === 0x02) {
      // Access to the fixed half behaves like 32 KiB mode 0: the outer bank
      // passes straight through and the inner bank is ignored.
      bankMode = 0;
    }
    let current = this.innerBank & 0x0f;
    if ((bankMode & 0x02) === 0) {
      current = (current << 1) | cpuA14;
    }
    const bankSizeMask = ACTION53_BANK_SIZE_MASKS[(bankMode >> 2) & 0x03];
    const bank = ((current & bankSizeMask) | (outer & ~bankSizeMask)) >>> 0;
    return bank % this.prgBanks;
  }

  cpuRead(address) {
    address &= 0xffff;
    if (address >= 0x6000 && address < 0x8000) {
      return this.readPrgRam(address - 0x6000);
    }
    if (address < 0x8000) return this.openBusByte();
    const bank = this.prgBankFor(address);
    return this.cartridge.prgRom[bank * 0x4000 + (address & 0x3fff)];
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address >= 0x5000 && address < 0x6000) {
      // D7 = supervisor/user, D0 = register number inside the group.
      this.selectedRegister = value & 0x81;
      return;
    }
    if (address < 0x8000) return;
    switch (this.selectedRegister) {
      case 0x00:
        this.chrBank = value & 0x03;
        this._applyMirrorBitFromData(value);
        break;
      case 0x01:
        this.innerBank = value & 0x0f;
        this._applyMirrorBitFromData(value);
        break;
      case 0x80:
        this.mode = value & 0x3f;
        this._updateMirroringFromMode();
        break;
      case 0x81:
        this.outerBank = value;
        break;
      default:
        break;
    }
  }

  ppuRead(address) {
    const bank = this.chrBank & 0x03;
    return this.chrRam[(bank * 0x2000 + (address & 0x1fff)) % this.chrRam.length];
  }

  ppuWrite(address, value) {
    const bank = this.chrBank & 0x03;
    this.chrRam[(bank * 0x2000 + (address & 0x1fff)) % this.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      selectedRegister: this.selectedRegister,
      chrBank: this.chrBank,
      innerBank: this.innerBank,
      outerBank: this.outerBank,
      mode: this.mode,
      mirroring: this.mirroring,
      mirroringMode: this.mirroringMode,
      chrRam: Array.from(this.chrRam),
    };
  }

  loadState(state) {
    if (!state) return;
    this.selectedRegister = (state.selectedRegister ?? 0) & 0x81;
    this.chrBank = (state.chrBank ?? 0) & 0x03;
    this.innerBank = (state.innerBank ?? 0) & 0x0f;
    this.outerBank = (state.outerBank ?? 0) & 0xff;
    this.mode = (state.mode ?? 0) & 0x3f;
    this.mirroringMode = Number.isInteger(state.mirroringMode)
      ? state.mirroringMode & 0x03
      : state.mirroring
        ? ACTION53_MIRRORING.indexOf(state.mirroring)
        : this.mode & 0x03;
    if (this.mirroringMode < 0) this.mirroringMode = this.mode & 0x03;
    if (Array.isArray(state.chrRam)) {
      this.chrRam.fill(0);
      const count = Math.min(state.chrRam.length, this.chrRam.length);
      for (let i = 0; i < count; i++) this.chrRam[i] = state.chrRam[i] & 0xff;
    }
    this.restoreMirroring(ACTION53_MIRRORING[this.mirroringMode]);
  }
}

registerMapper(28, Mapper28);
