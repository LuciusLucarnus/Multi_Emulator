/**
 * PolyCore – NES mapper 210 (Namco 175 / Namco 340).
 *
 * Mapper 210 is a cost-reduced Namco 163 ASIC without IRQ, expansion audio,
 * internal sound RAM or ROM nametables:
 * - CPU $8000-$9FFF, $A000-$BFFF, $C000-$DFFF: switchable 8 KiB PRG banks
 *   (6-bit registers); $E000-$FFFF is fixed to the last 8 KiB PRG bank.
 * - PPU $0000-$1FFF: eight 1 KiB CHR banks selected with full 8-bit values
 *   (up to 256 KiB CHR ROM; CHR RAM is accepted unbanked for fixtures).
 * - Registers occupy $800-byte windows decoded by `address & $7800`:
 *   $8000-$B800: eight CHR select registers (1 KiB page each);
 *   $C000-$C7FF: External PRG RAM enable, bit 0 = 1 enables (Namco 175 only);
 *   $E000-$E7FF: PRG select 1 (bits 0-5 -> $8000); Namco 340 additionally
 *     uses bits 6-7 for mirroring:
 *       0 = one-screen A (lower), 1 = vertical,
 *       2 = one-screen B (upper), 3 = horizontal;
 *   $E800-$EFFF: PRG select 2 (bits 0-5 -> $A000);
 *   $F000-$F7FF: PRG select 3 (bits 0-5 -> $C000);
 *   $F800-$FFFF: unused (the 163's sound/IRQ registers do not exist here).
 *
 * Variant selection follows NESdev:
 * - NES 2.0 submapper 1: Namco 175;
 * - NES 2.0 submapper 2: Namco 340;
 * - NES 2.0 submapper 0/other or iNES 1.0: Namco 175 when the header specifies
 *   PRG RAM or the battery flag is set (NESdev's legacy heuristic), otherwise
 *   Namco 340.
 * Namco 175 has hard-wired horizontal/vertical mirroring from the header and
 * optional PRG RAM at $6000-$7FFF (sizes below 8 KiB are mirrored; the $C000
 * enable bit resets to 0/disabled). Namco 340 has mirroring control, no
 * PRG RAM ($6000-$7FFF is open bus) and ignores $C000 writes.
 *
 * Bus conflicts: NESdev documents "No" bus conflicts for both Namco 175 and
 * Namco 340 (ASIC disables PRG ROM output during writes). Register values are
 * therefore NOT ANDed with the ROM byte at the write address. `busConflicts`
 * is exposed as `false` and tested explicitly.
 *
 * There is no cartridge IRQ and no expansion audio; `irqLine` stays false.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const NAMCO210_MIRRORING = Object.freeze(['single', 'vertical', 'single-high', 'horizontal']);
export const NAMCO210_PRG_REGS = 3;
export const NAMCO210_CHR_REGS = 8;

function normalizeHeaderMirroring(mirroring, allowSingle) {
  if (mirroring === 'horizontal' || mirroring === 'vertical') return mirroring;
  if (allowSingle && (mirroring === 'single' || mirroring === 'single-high')) return mirroring;
  return 'vertical';
}

export class Mapper210 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    const isNes20 = cartridge.format === 'NES 2.0';
    const submapper = isNes20 ? (cartridge.submapper ?? 0) : 0;
    const headerPrgRam = cartridge.header?.prgRamSize ?? 0;
    const hasHeaderRam = headerPrgRam > 0 || cartridge.battery === true;
    if (submapper === 1) this.variant = 'n175';
    else if (submapper === 2) this.variant = 'n340';
    else this.variant = hasHeaderRam ? 'n175' : 'n340';
    this.submapper = submapper;
    this.name = this.variant === 'n175' ? 'Namco 175' : 'Namco 340';
    this.busConflicts = false;

    const prgLength = cartridge.prgRom.length;
    if (prgLength < 0x8000 || prgLength % 0x2000 !== 0 || prgLength > 0x80000) {
      throw new Error(
        `${this.name} needs PRG ROM in 8 KiB banks up to 512 KiB (at least 32 KiB), got ${prgLength} bytes`,
      );
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength === 0 || chrLength % 0x400 !== 0 || chrLength > 0x40000) {
        throw new Error(
          `${this.name} needs CHR ROM in 1 KiB banks up to 256 KiB or CHR RAM, got ${chrLength} bytes`,
        );
      }
    }
    this.prgBanks = prgLength / 0x2000;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 0x400))
      : cartridge.chrRom.length / 0x400;

    // External PRG RAM exists only on Namco 175 boards that declare battery or
    // NES 2.0 PRG RAM. The cartridge allocates a default 8 KiB buffer even for
    // headers without RAM, so gate access on the header information.
    this.prgRamSize = 0;
    if (this.variant === 'n175' && hasHeaderRam) {
      const declared = headerPrgRam > 0 ? headerPrgRam : 0x2000;
      this.prgRamSize = Math.min(0x2000, declared, cartridge.prgRam.length || declared);
    }
    this.reset();
  }

  reset() {
    this.prgBankRegs = new Uint8Array(NAMCO210_PRG_REGS);
    this.chrBankRegs = new Uint8Array(NAMCO210_CHR_REGS);
    this.wramEnabled = false;
    if (this.variant === 'n175') {
      this.restoreMirroring(normalizeHeaderMirroring(this.cartridge.mirroring, false));
    } else {
      this.restoreMirroring(normalizeHeaderMirroring(this.cartridge.mirroring, true));
    }
  }

  openBusByte() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  cpuRead(address) {
    address &= 0xffff;
    if (address >= 0x6000 && address < 0x8000) {
      if (this.variant === 'n175' && this.prgRamSize > 0 && this.wramEnabled) {
        return this.cartridge.prgRam[(address - 0x6000) % this.prgRamSize];
      }
      return this.openBusByte();
    }
    if (address < 0x8000) return this.openBusByte();
    let bank;
    if (address < 0xa000) bank = this.prgBankRegs[0];
    else if (address < 0xc000) bank = this.prgBankRegs[1];
    else if (address < 0xe000) bank = this.prgBankRegs[2];
    else bank = this.prgBanks - 1;
    bank %= this.prgBanks;
    return this.cartridge.prgRom[bank * 0x2000 + (address & 0x1fff)];
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      if (this.variant === 'n175' && this.prgRamSize > 0 && this.wramEnabled) {
        this.cartridge.prgRam[(address - 0x6000) % this.prgRamSize] = value;
      }
      return;
    }
    if (address < 0x8000) return;
    // No AND-type bus conflicts: Namco 175/340 disable PRG ROM during writes.
    switch (address & 0x7800) {
      case 0x0000:
      case 0x0800:
      case 0x1000:
      case 0x1800:
      case 0x2000:
      case 0x2800:
      case 0x3000:
      case 0x3800:
        this.chrBankRegs[(address & 0x7800) >> 11] = value;
        break;
      case 0x4000:
        if (this.variant === 'n175') this.wramEnabled = (value & 0x01) !== 0;
        break;
      case 0x6000:
        this.prgBankRegs[0] = value & 0x3f;
        if (this.variant === 'n340') {
          this.setMirroring(NAMCO210_MIRRORING[(value >> 6) & 0x03]);
        }
        break;
      case 0x6800:
        this.prgBankRegs[1] = value & 0x3f;
        break;
      case 0x7000:
        this.prgBankRegs[2] = value & 0x3f;
        break;
      case 0x7800:
      default:
        // $F800-$FFFF: unused on the 175/340; other windows are mapped above.
        break;
    }
  }

  ppuRead(address) {
    address &= 0x1fff;
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[address % this.cartridge.chrRam.length];
    }
    const window = (address >> 10) & 7;
    const bank = this.chrBankRegs[window] % this.chrBanks;
    const offset = bank * 0x400 + (address & 0x3ff);
    return this.cartridge.chrRom[offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    this.cartridge.chrRam[address % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      variant: this.variant,
      prgBankRegs: Array.from(this.prgBankRegs),
      chrBankRegs: Array.from(this.chrBankRegs),
      mirroring: this.mirroring,
      wramEnabled: this.wramEnabled,
    };
  }

  loadState(state) {
    if (!state) return;
    if (Array.isArray(state.prgBankRegs)) {
      for (let i = 0; i < this.prgBankRegs.length; i++) {
        this.prgBankRegs[i] = (state.prgBankRegs[i] ?? 0) & 0x3f;
      }
    }
    if (Array.isArray(state.chrBankRegs)) {
      for (let i = 0; i < this.chrBankRegs.length; i++) {
        this.chrBankRegs[i] = (state.chrBankRegs[i] ?? 0) & 0xff;
      }
    }
    if (this.variant === 'n175') this.wramEnabled = state.wramEnabled === true;
    const savedMirroring = state.mirroring;
    if (this.variant === 'n175') {
      this.restoreMirroring(normalizeHeaderMirroring(this.cartridge.mirroring, false));
    } else {
      const valid = NAMCO210_MIRRORING.includes(savedMirroring)
        ? savedMirroring
        : normalizeHeaderMirroring(this.cartridge.mirroring, true);
      this.restoreMirroring(valid);
    }
  }
}

registerMapper(210, Mapper210);
