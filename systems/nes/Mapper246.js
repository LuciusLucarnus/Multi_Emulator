/**
 * PolyCore – NES iNES mapper 246 (C&E G0151-1, Fengshenbang / FSB).
 *
 * - Four 8 KiB PRG windows at $8000/$A000/$C000/$E000 selected by writes
 *   to $6000-$6003 (data bits 5-0 = PRG A18-A13, up to 512 KiB).
 * - Four 2 KiB CHR windows at PPU $0000/$0800/$1000/$1800 selected by
 *   writes to $6004-$6007 (data bits = CHR A18-A11, up to 512 KiB; CHR RAM
 *   is accepted with the same bank offsets into its buffer).
 * - 2 KiB battery-backed PRG RAM at $6800-$6FFF only. $6000-$67FF and
 *   $7000-$7FFF read open bus.
 * - Register $6003 is initialized to $FF at power-on. Reads from the reset
 *   vector area ($FFE4-$FFE7, $FFEC-$FFEF, $FFF4-$FFF7, $FFFC-$FFFF) force
 *   PRG A17 high in the $E000 window, as if $6003 were ORed with $10.
 * - Fixed header mirroring, no IRQ, no bus conflicts (writes do not AND with
 *   the ROM byte).
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER246_PRG_BANK_SIZE = 8192;
export const MAPPER246_CHR_BANK_SIZE = 2048;
export const MAPPER246_MAX_PRG_SIZE = 0x80000;
export const MAPPER246_MAX_CHR_SIZE = 0x80000;
export const MAPPER246_PRG_RAM_SIZE = 2048;

function resetVectorAddress(address) {
  return (
    (address >= 0xffe4 && address <= 0xffe7) ||
    (address >= 0xffec && address <= 0xffef) ||
    (address >= 0xfff4 && address <= 0xfff7) ||
    (address >= 0xfffc && address <= 0xffff)
  );
}

export class Mapper246 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'C&E G0151-1';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % MAPPER246_PRG_BANK_SIZE !== 0) {
      throw new Error(
        `C&E G0151-1 needs PRG ROM in 8 KiB banks, got ${prgLength} bytes`,
      );
    }
    if (prgLength > MAPPER246_MAX_PRG_SIZE) {
      throw new Error(
        `C&E G0151-1 supports at most 512 KiB PRG ROM, got ${prgLength} bytes`,
      );
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength === 0 || chrLength % MAPPER246_CHR_BANK_SIZE !== 0) {
        throw new Error(
          `C&E G0151-1 needs CHR ROM in 2 KiB banks or CHR RAM, got ${chrLength} bytes`,
        );
      }
      if (chrLength > MAPPER246_MAX_CHR_SIZE) {
        throw new Error(
          `C&E G0151-1 supports at most 512 KiB CHR ROM, got ${chrLength} bytes`,
        );
      }
    }
    this.prgBanks = prgLength / MAPPER246_PRG_BANK_SIZE;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / MAPPER246_CHR_BANK_SIZE))
      : cartridge.chrRom.length / MAPPER246_CHR_BANK_SIZE;
    this.reset();
  }

  reset() {
    this.prgRegs = new Uint8Array(4);
    this.chrRegs = new Uint8Array(4);
    this.prgRegs[3] = 0xff; // power-on value of $6003
    this.restoreMirroring(this.cartridge.mirroring);
  }

  openBusByte() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  cpuRead(address) {
    address &= 0xffff;
    if (address >= 0x6800 && address < 0x7000) {
      return this.readPrgRam(address - 0x6800);
    }
    if (address < 0x8000) return this.openBusByte();
    const window = (address >> 13) & 3;
    let bank = this.prgRegs[window] & 0x3f;
    if (window === 3 && resetVectorAddress(address)) bank |= 0x10;
    bank %= this.prgBanks;
    return this.cartridge.prgRom[
      bank * MAPPER246_PRG_BANK_SIZE + (address & 0x1fff)
    ];
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address >= 0x6000 && address <= 0x6003) {
      this.prgRegs[address - 0x6000] = value & 0x3f;
      return;
    }
    if (address >= 0x6004 && address <= 0x6007) {
      this.chrRegs[address - 0x6004] = value;
      return;
    }
    if (address >= 0x6800 && address < 0x7000) {
      this.writePrgRam(address - 0x6800, value);
    }
  }

  ppuRead(address) {
    address &= 0x1fff;
    const window = (address >> 11) & 3;
    const bank = (this.chrRegs[window] % this.chrBanks) & 0xff;
    const offset = bank * MAPPER246_CHR_BANK_SIZE + (address & 0x07ff);
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[offset % this.cartridge.chrRom.length];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const window = (address >> 11) & 3;
    const bank = (this.chrRegs[window] % this.chrBanks) & 0xff;
    const offset = bank * MAPPER246_CHR_BANK_SIZE + (address & 0x07ff);
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      prgRegs: Array.from(this.prgRegs),
      chrRegs: Array.from(this.chrRegs),
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    if (Array.isArray(state.prgRegs)) {
      for (let i = 0; i < 4; i++) this.prgRegs[i] = (state.prgRegs[i] ?? 0) & 0xff;
    } else {
      this.prgRegs.fill(0);
      this.prgRegs[3] = 0xff;
    }
    if (Array.isArray(state.chrRegs)) {
      for (let i = 0; i < 4; i++) this.chrRegs[i] = (state.chrRegs[i] ?? 0) & 0xff;
    } else {
      this.chrRegs.fill(0);
    }
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(246, Mapper246);
