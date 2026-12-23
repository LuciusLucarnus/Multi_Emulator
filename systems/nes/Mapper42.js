/**
 * PolyCore – NES iNES mapper 42 (FDS conversion, e.g. Ai Senshi Nicol).
 *
 * - PRG ROM: 8 KiB banks. CPU $6000-$7FFF maps a switchable 8 KiB PRG ROM
 *   bank (there is no PRG RAM); CPU $8000-$FFFF mirrors the last 32 KiB of
 *   PRG ROM.
 * - PPU $0000-$1FFF: 8 KiB CHR ROM bank selected by register $8000. Boards
 *   with CHR RAM (Bio Miracle conversion) ignore the CHR register and expose
 *   8 KiB unbanked CHR RAM.
 * - Registers are decoded with mask $E003:
 *     $8000 (even bank): CHR bank bits 0-3
 *     $E000: PRG bank bits 0-3 for $6000-$7FFF
 *     $E001: bit 3 mirroring (0 vertical, 1 horizontal)
 *     $E002: bit 0 IRQ enable (0 disables, acknowledges and resets the timer)
 * - IRQ: 15-bit CPU-cycle counter. Starting from zero, the IRQ line stays low
 *   for 24576 cycles and high for 8192 cycles, repeating every 32768 cycles
 *   (asserted while counter bits 14 and 13 are both set).
 * - No expansion audio.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER42_PRG_BANK_SIZE = 8192;
export const MAPPER42_CHR_BANK_SIZE = 8192;
export const MAPPER42_IRQ_LOW_CYCLES = 24576;
export const MAPPER42_IRQ_HIGH_CYCLES = 8192;
export const MAPPER42_IRQ_PERIOD = 32768;

export class Mapper42 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'FDS conversion';
    const prgLength = cartridge.prgRom.length;
    if (prgLength < 0x8000 || prgLength % MAPPER42_PRG_BANK_SIZE !== 0) {
      throw new Error(
        `FDS conversion (mapper 42) needs PRG ROM in 8 KiB banks (at least 32 KiB), got ${prgLength} bytes`,
      );
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength === 0 || chrLength % MAPPER42_CHR_BANK_SIZE !== 0) {
        throw new Error(
          `FDS conversion (mapper 42) needs CHR ROM in 8 KiB banks or CHR RAM, got ${chrLength} bytes`,
        );
      }
    }
    this.prgBanks = prgLength / MAPPER42_PRG_BANK_SIZE;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / MAPPER42_CHR_BANK_SIZE))
      : cartridge.chrRom.length / MAPPER42_CHR_BANK_SIZE;
    this.reset();
  }

  reset() {
    this.prgBank = 0;
    this.chrBank = 0;
    this.irqEnabled = false;
    this.irqCounter = 0;
    this.irqPending = false;
    this.restoreMirroring('vertical');
  }

  get irqLine() {
    return this.irqPending;
  }

  cpuRead(address) {
    address &= 0xffff;
    if (address >= 0x6000 && address < 0x8000) {
      const bank = this.prgBank % this.prgBanks;
      return this.cartridge.prgRom[bank * MAPPER42_PRG_BANK_SIZE + (address - 0x6000)];
    }
    if (address >= 0x8000) {
      const offset = this.cartridge.prgRom.length - 0x8000 + (address - 0x8000);
      return this.cartridge.prgRom[offset];
    }
    return this.openBusByte();
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address < 0x8000) return;
    switch (address & 0xe003) {
      case 0x8000:
        this.chrBank = value & 0x0f;
        break;
      case 0xe000:
        this.prgBank = value & 0x0f;
        break;
      case 0xe001:
        this.setMirroring((value & 0x08) !== 0 ? 'horizontal' : 'vertical');
        break;
      case 0xe002:
        this.irqEnabled = (value & 0x01) !== 0;
        if (!this.irqEnabled) {
          this.irqPending = false;
          this.irqCounter = 0;
        }
        break;
      default:
        break;
    }
  }

  advanceCpuCycles(cycles) {
    if (!this.irqEnabled) return;
    const count = Math.trunc(Number(cycles));
    if (!Number.isFinite(count) || count <= 0) return;
    for (let i = 0; i < count; i++) {
      this.irqCounter = (this.irqCounter + 1) & 0x7fff;
      this.irqPending = (this.irqCounter & 0x6000) === 0x6000;
    }
  }

  ppuRead(address) {
    address &= 0x1fff;
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[address % this.cartridge.chrRam.length];
    }
    const bank = this.chrBank % this.chrBanks;
    return this.cartridge.chrRom[bank * MAPPER42_CHR_BANK_SIZE + address];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    this.cartridge.chrRam[address % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      version: 1,
      prgBank: this.prgBank,
      chrBank: this.chrBank,
      mirroring: this.mirroring,
      irqEnabled: this.irqEnabled,
      irqCounter: this.irqCounter,
      irqPending: this.irqPending,
    };
  }

  loadState(state) {
    if (!state) return;
    this.prgBank = (state.prgBank ?? 0) & 0x0f;
    this.chrBank = (state.chrBank ?? 0) & 0x0f;
    this.irqEnabled = state.irqEnabled === true;
    this.irqCounter = (state.irqCounter ?? 0) & 0x7fff;
    this.irqPending = state.irqPending === true;
    this.restoreMirroring(
      state.mirroring === 'horizontal' ? 'horizontal' : 'vertical',
    );
  }
}

registerMapper(42, Mapper42);
