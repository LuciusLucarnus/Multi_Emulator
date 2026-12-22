/**
 * PolyCore – NES mapper 68 (Sunsoft-4, After Burner / Maharaja).
 *
 * Clean-room implementation based on the NESdev wiki:
 * - PRG ROM: 16 KiB banks up to 256 KiB. $8000-$BFFF is switchable through
 *   $F000-$FFFF bits 0-3; $C000-$FFFF is fixed to the last 16 KiB bank.
 * - PRG RAM: 8 KiB at $6000-$7FFF is enabled by $F000-$FFFF bit 4. While
 *   disabled, reads return CPU open bus and writes are ignored (the
 *   Nantettatte!! Baseball licensing timer in that window is not modelled).
 * - CHR pattern tables: four 2 KiB windows controlled by $8000-$8FFF,
 *   $9000-$9FFF, $A000-$AFFF and $B000-$BFFF. CHR capacity is up to
 *   256 KiB ROM; CHR RAM boards use the same mapping for reads and writes.
 * - Nametables: $E000-$EFFF bits 0-1 select vertical (0), horizontal (1),
 *   single-screen lower (2) or single-screen upper (3); bit 4 switches PPU
 *   $2000-$2FFF from internal 2 KiB CIRAM to CHR-ROM nametable banks.
 *   $C000-$CFFF selects CIRAM page 0's 1 KiB CHR bank and $D000-$DFFF
 *   selects page 1's; only bits 6-0 are used and D7 is ignored/treated as
 *   1, so the bank value is stored as (value & $7F) | $80. Mirroring works
 *   the same way in CIRAM and CHR-ROM modes:
 *     vertical:    NT0/NT2 -> page 0, NT1/NT3 -> page 1
 *     horizontal:  NT0/NT1 -> page 0, NT2/NT3 -> page 1
 *     single NT0:  all four   -> page 0
 *     single NT1:  all four   -> page 1
 *   In CHR-ROM nametable mode, nametable writes are dropped (CHR-ROM is
 *   read-only). The mapper owns a 2 KiB CIRAM array that is included in its
 *   save-state. Bank values wrap modulo the available banks.
 * - No cartridge IRQ and no expansion audio. Sunsoft-4 submapper 1 (dual
 *   cartridge system with external option ROM) is not modelled.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const SUNSOFT4_MIRRORING_MODES = Object.freeze(['vertical', 'horizontal', 'single', 'single-high']);

/** Which nametable page (0/1) each of the four PPU nametables uses. */
export const SUNSOFT4_MIRRORING_PAGES = Object.freeze([
  Object.freeze([0, 1, 0, 1]), // vertical
  Object.freeze([0, 0, 1, 1]), // horizontal
  Object.freeze([0, 0, 0, 0]), // single-screen lower
  Object.freeze([1, 1, 1, 1]), // single-screen upper
]);

function headerMirroringMode(mirroring) {
  switch (mirroring) {
    case 'vertical':
      return 0;
    case 'horizontal':
      return 1;
    case 'single':
    case 'single-low':
      return 2;
    case 'single-high':
      return 3;
    default:
      // Sunsoft-4 has no four-screen mode; fall back to vertical.
      return 0;
  }
}

export class Mapper68 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Sunsoft-4';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 16384 !== 0) {
      throw new Error(`${this.name} needs PRG ROM in 16 KiB banks, got ${prgLength} bytes`);
    }
    if (prgLength > 0x40000) {
      throw new Error(`${this.name} supports at most 256 KiB PRG ROM, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength === 0 || chrLength % 2048 !== 0) {
        throw new Error(`${this.name} needs CHR ROM in 2 KiB banks or CHR RAM, got ${chrLength} bytes`);
      }
      if (chrLength > 0x40000) {
        throw new Error(`${this.name} supports at most 256 KiB CHR ROM, got ${chrLength} bytes`);
      }
    }
    this.prgBanks = prgLength / 16384;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 2048))
      : cartridge.chrRom.length / 2048;
    this.ntBankCount = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 1024))
      : cartridge.chrRom.length / 1024;
    this.defaultMirroringMode = headerMirroringMode(cartridge.mirroring);
    this.ciram = new Uint8Array(0x800);
    this.reset();
  }

  reset() {
    this.prgBank = 0;
    this.chrBankRegs = new Uint8Array(4);
    this.ntBankRegs = new Uint8Array(2);
    this.mirroringMode = this.defaultMirroringMode;
    this.useChrNametables = false;
    this.wramEnable = false;
    this.ciram.fill(0);
    this.restoreMirroring(SUNSOFT4_MIRRORING_MODES[this.mirroringMode]);
  }

  openBusByte() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  cpuRead(address) {
    address &= 0xffff;
    if (address >= 0x6000 && address < 0x8000) {
      if (!this.wramEnable) return this.openBusByte();
      return this.readPrgRam(address - 0x6000);
    }
    if (address < 0x8000) return this.openBusByte();
    const bank = this.prgBankFor(address);
    return this.cartridge.prgRom[bank * 0x4000 + (address & 0x3fff)];
  }

  prgBankFor(address) {
    if (address < 0xc000) return this.prgBank % this.prgBanks;
    return this.prgBanks - 1;
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      if (this.wramEnable) this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address < 0x8000) return;

    switch (address & 0xf000) {
      case 0x8000:
        this.chrBankRegs[0] = value;
        break;
      case 0x9000:
        this.chrBankRegs[1] = value;
        break;
      case 0xa000:
        this.chrBankRegs[2] = value;
        break;
      case 0xb000:
        this.chrBankRegs[3] = value;
        break;
      case 0xc000:
        this.ntBankRegs[0] = (value & 0x7f) | 0x80;
        break;
      case 0xd000:
        this.ntBankRegs[1] = (value & 0x7f) | 0x80;
        break;
      case 0xe000:
        this.mirroringMode = value & 0x03;
        this.useChrNametables = (value & 0x10) !== 0;
        this.setMirroring(SUNSOFT4_MIRRORING_MODES[this.mirroringMode]);
        break;
      case 0xf000:
        this.prgBank = value & 0x0f;
        this.wramEnable = (value & 0x10) !== 0;
        break;
      default:
        break;
    }
  }

  /** 2 KiB CHR pattern bank index for a PPU $0000-$1FFF address. */
  chrBankFor(address) {
    const window = (address >> 11) & 0x03;
    return this.chrBankRegs[window] % this.chrBanks;
  }

  ppuRead(address) {
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * 0x800 + (address & 0x7ff);
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * 0x800 + (address & 0x7ff);
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  /** Internal CIRAM page (0 or 1) or CHR nametable bank for a PPU table. */
  nametableSource(address) {
    const offset = address & 0x0fff;
    const page = (offset >> 10) & 0x03;
    return SUNSOFT4_MIRRORING_PAGES[this.mirroringMode][page];
  }

  ppuReadNametable(address) {
    const offset = address & 0x0fff;
    const within = offset & 0x03ff;
    const source = this.nametableSource(address);
    if (!this.useChrNametables) {
      return this.ciram[(source << 10) | within];
    }
    const bank = this.ntBankRegs[source] % this.ntBankCount;
    const index = bank * 0x400 + within;
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[index % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[index % this.cartridge.chrRom.length];
  }

  ppuWriteNametable(address, value) {
    const offset = address & 0x0fff;
    const within = offset & 0x03ff;
    const source = this.nametableSource(address);
    if (!this.useChrNametables) {
      this.ciram[(source << 10) | within] = value & 0xff;
      return;
    }
    // CHR-ROM nametables are read-only. CHR RAM boards can be written.
    if (!this.cartridge.hasChrRam) return;
    const bank = this.ntBankRegs[source] % this.ntBankCount;
    const index = bank * 0x400 + within;
    this.cartridge.chrRam[index % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      prgBank: this.prgBank,
      chrBankRegs: Array.from(this.chrBankRegs),
      ntBankRegs: Array.from(this.ntBankRegs),
      mirroring: this.mirroring,
      mirroringMode: this.mirroringMode,
      useChrNametables: this.useChrNametables,
      wramEnable: this.wramEnable,
      ciram: Array.from(this.ciram),
    };
  }

  loadState(state) {
    if (!state) return;
    this.prgBank = (state.prgBank ?? 0) & 0x0f;
    this.chrBankRegs.fill(0);
    if (Array.isArray(state.chrBankRegs)) {
      for (let i = 0; i < this.chrBankRegs.length; i++) {
        this.chrBankRegs[i] = (state.chrBankRegs[i] ?? 0) & 0xff;
      }
    }
    this.ntBankRegs.fill(0);
    if (Array.isArray(state.ntBankRegs)) {
      for (let i = 0; i < this.ntBankRegs.length; i++) {
        this.ntBankRegs[i] = (state.ntBankRegs[i] ?? 0) & 0xff;
      }
    }
    this.mirroringMode = Number.isInteger(state.mirroringMode)
      ? state.mirroringMode & 0x03
      : state.mirroring
        ? headerMirroringMode(state.mirroring)
        : this.defaultMirroringMode;
    this.useChrNametables = !!state.useChrNametables;
    this.wramEnable = !!state.wramEnable;
    this.ciram.fill(0);
    if (Array.isArray(state.ciram)) {
      const count = Math.min(state.ciram.length, this.ciram.length);
      for (let i = 0; i < count; i++) this.ciram[i] = state.ciram[i] & 0xff;
    }
    this.restoreMirroring(SUNSOFT4_MIRRORING_MODES[this.mirroringMode]);
  }
}

registerMapper(68, Mapper68);
