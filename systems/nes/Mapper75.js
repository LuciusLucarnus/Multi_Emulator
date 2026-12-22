/**
 * PolyCore – NES iNES mapper 75 (Konami VRC1).
 *
 * Used by Konami/Jaleco Famicom titles such as Ganbare Goemon! Karakuri
 * Douchuu, Jajamaru Ninpouchou, King Kong 2, Moero!! Junior Basket,
 * Tetsuwan Atom and Exciting Boxing.
 *
 * Registers (address lines A12-A15 select the register; no bus conflicts):
 * - $8000-$8FFF: PRG select 0 (bits 0-3) for the 8 KiB bank at $8000.
 * - $9000-$9FFF: mirroring (bit 0: 0 = vertical, 1 = horizontal), CHR high
 *   bit for PPU $0000 (bit 1) and CHR high bit for PPU $1000 (bit 2).
 *   The mirroring bit is ignored on 4-screen boards.
 * - $A000-$AFFF: PRG select 1 (bits 0-3) for the 8 KiB bank at $A000.
 * - $C000-$CFFF: PRG select 2 (bits 0-3) for the 8 KiB bank at $C000.
 * - $E000-$EFFF: CHR select 0 low 4 bits for the 4 KiB bank at PPU $0000.
 * - $F000-$FFFF: CHR select 1 low 4 bits for the 4 KiB bank at PPU $1000.
 *
 * PRG ROM capacity is 128 KiB (16 x 8 KiB, bank numbers wrap), the last
 * 8 KiB bank is fixed at $E000-$FFFF. CHR is two switchable 4 KiB windows
 * with 5-bit bank numbers (up to 128 KiB); CHR RAM is supported for tests.
 * There is no PRG RAM, IRQ or audio expansion.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const VRC1_PRG_BANK_SIZE = 8192;
export const VRC1_CHR_BANK_SIZE = 4096;
export const VRC1_MAX_PRG_SIZE = 0x20000;
export const VRC1_MAX_CHR_SIZE = 0x20000;

export class Mapper75 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'VRC1';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % VRC1_PRG_BANK_SIZE !== 0) {
      throw new Error(`VRC1 needs PRG ROM in 8 KiB banks, got ${prgLength} bytes`);
    }
    if (prgLength < 0x4000) {
      throw new Error(`VRC1 needs at least 16 KiB of PRG ROM, got ${prgLength} bytes`);
    }
    if (prgLength > VRC1_MAX_PRG_SIZE) {
      throw new Error(`VRC1 supports at most 128 KiB PRG ROM, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength === 0 || chrLength % VRC1_CHR_BANK_SIZE !== 0) {
        throw new Error(
          `VRC1 needs CHR ROM in 4 KiB banks or CHR RAM, got ${chrLength} bytes`,
        );
      }
      if (chrLength > VRC1_MAX_CHR_SIZE) {
        throw new Error(`VRC1 supports at most 128 KiB CHR ROM, got ${chrLength} bytes`);
      }
    }
    this.prgBanks = prgLength / VRC1_PRG_BANK_SIZE;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / VRC1_CHR_BANK_SIZE))
      : cartridge.chrRom.length / VRC1_CHR_BANK_SIZE;
    this.fourScreen = cartridge.header?.fourScreen === true || cartridge.mirroring === 'four';
    this.reset();
  }

  reset() {
    this.prgBank0 = 0;
    this.prgBank1 = 0;
    this.prgBank2 = 0;
    this.chrLow0 = 0;
    this.chrLow1 = 0;
    this.chrHigh0 = 0;
    this.chrHigh1 = 0;
    this.chrBank0 = 0;
    this.chrBank1 = 0;
    this.mirrorBit = 0;
    if (this.fourScreen) {
      this.restoreMirroring('four');
    } else {
      this.restoreMirroring(this.cartridge.mirroring === 'horizontal' ? 'horizontal' : 'vertical');
    }
  }

  cpuRead(address) {
    if (address < 0x8000) return this.openBusByte();
    let bank;
    if (address < 0xa000) bank = this.prgBank0;
    else if (address < 0xc000) bank = this.prgBank1;
    else if (address < 0xe000) bank = this.prgBank2;
    else bank = this.prgBanks - 1;
    const offset = (bank % this.prgBanks) * VRC1_PRG_BANK_SIZE + (address & 0x1fff);
    return this.cartridge.prgRom[offset];
  }

  cpuWrite(address, value) {
    if (address < 0x8000) return;
    value &= 0xff;
    switch (address & 0xf000) {
      case 0x8000:
        this.prgBank0 = value & 0x0f;
        break;
      case 0x9000:
        this.mirrorBit = value & 1;
        this.chrHigh0 = (value >> 1) & 1;
        this.chrHigh1 = (value >> 2) & 1;
        this.chrBank0 = this.chrLow0 | (this.chrHigh0 << 4);
        this.chrBank1 = this.chrLow1 | (this.chrHigh1 << 4);
        if (!this.fourScreen) {
          this.setMirroring(this.mirrorBit ? 'horizontal' : 'vertical');
        }
        break;
      case 0xa000:
        this.prgBank1 = value & 0x0f;
        break;
      case 0xc000:
        this.prgBank2 = value & 0x0f;
        break;
      case 0xe000:
        this.chrLow0 = value & 0x0f;
        this.chrBank0 = this.chrLow0 | (this.chrHigh0 << 4);
        break;
      case 0xf000:
        this.chrLow1 = value & 0x0f;
        this.chrBank1 = this.chrLow1 | (this.chrHigh1 << 4);
        break;
      default:
        break;
    }
  }

  chrOffset(address) {
    address &= 0x1fff;
    const bank = address < 0x1000 ? this.chrBank0 : this.chrBank1;
    return (bank % this.chrBanks) * VRC1_CHR_BANK_SIZE + (address & 0x0fff);
  }

  ppuRead(address) {
    const offset = this.chrOffset(address);
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    const offset = this.chrOffset(address);
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      version: 1,
      prgBank0: this.prgBank0,
      prgBank1: this.prgBank1,
      prgBank2: this.prgBank2,
      chrBank0: this.chrBank0,
      chrBank1: this.chrBank1,
      chrLow0: this.chrLow0,
      chrLow1: this.chrLow1,
      chrHigh0: this.chrHigh0,
      chrHigh1: this.chrHigh1,
      mirrorBit: this.mirrorBit,
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    this.prgBank0 = (state.prgBank0 ?? 0) & 0x0f;
    this.prgBank1 = (state.prgBank1 ?? 0) & 0x0f;
    this.prgBank2 = (state.prgBank2 ?? 0) & 0x0f;
    if (Number.isFinite(state.chrBank0)) {
      this.chrBank0 = state.chrBank0 & 0x1f;
      this.chrLow0 = state.chrLow0 !== undefined ? state.chrLow0 & 0x0f : this.chrBank0 & 0x0f;
      this.chrHigh0 = state.chrHigh0 !== undefined ? state.chrHigh0 & 1 : (this.chrBank0 >> 4) & 1;
    } else {
      this.chrLow0 = (state.chrLow0 ?? 0) & 0x0f;
      this.chrHigh0 = (state.chrHigh0 ?? 0) & 1;
      this.chrBank0 = this.chrLow0 | (this.chrHigh0 << 4);
    }
    if (Number.isFinite(state.chrBank1)) {
      this.chrBank1 = state.chrBank1 & 0x1f;
      this.chrLow1 = state.chrLow1 !== undefined ? state.chrLow1 & 0x0f : this.chrBank1 & 0x0f;
      this.chrHigh1 = state.chrHigh1 !== undefined ? state.chrHigh1 & 1 : (this.chrBank1 >> 4) & 1;
    } else {
      this.chrLow1 = (state.chrLow1 ?? 0) & 0x0f;
      this.chrHigh1 = (state.chrHigh1 ?? 0) & 1;
      this.chrBank1 = this.chrLow1 | (this.chrHigh1 << 4);
    }
    this.mirrorBit = state.mirrorBit !== undefined
      ? state.mirrorBit & 1
      : state.mirroring === 'horizontal'
        ? 1
        : 0;
    if (this.fourScreen) {
      this.restoreMirroring('four');
    } else {
      this.restoreMirroring(
        state.mirroring === 'horizontal' || state.mirroring === 'vertical'
          ? state.mirroring
          : this.mirrorBit
            ? 'horizontal'
            : 'vertical',
      );
    }
  }
}

registerMapper(75, Mapper75);
