/**
 * PolyCore – NES mapper 10 (MMC4 / FxROM).
 *
 * MMC4 shares the MMC2 CHR-latch register set ($B000-$E000 and $F000
 * mirroring) but uses 16 KiB PRG banks:
 * - $A000-$AFFF bits 0-3 select the 16 KiB PRG ROM bank at $8000-$BFFF.
 * - $C000-$FFFF is fixed to the last 16 KiB PRG ROM bank.
 * - $6000-$7FFF exposes 8 KiB PRG RAM.
 * - CHR: two 4 KiB windows with two latched 4 KiB banks each, exactly like
 *   MMC2. Unlike MMC2, both latches react to the full tile-row ranges:
 *   PPU $0FD8-$0FDF / $0FE8-$0FEF switch the left latch to $FD/$FE and
 *   $1FD8-$1FDF / $1FE8-$1FEF switch the right latch. Per NESdev, MAME and
 *   Nintendulator the latch updates after the triggering byte is fetched, so
 *   the trigger read still returns the old bank and the next read uses the
 *   new bank. All 8 bytes of a $FD/$FE tile come from the old bank.
 * - $F000-$FFFF bit 0 selects vertical (0) or horizontal (1) mirroring.
 *
 * Register bank numbers are 5 bits and wrap modulo the available 4 KiB CHR
 * banks. CHR RAM, if present, uses the same mapping for reads and writes
 * (writes never trigger latches). No IRQ, no expansion audio, no bus
 * conflicts.
 */
import { Mapper, registerMapper } from './Mapper.js';

export class Mapper10 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'MMC4';
    const prgLength = cartridge.prgRom.length;
    if (prgLength < 32768 || prgLength % 16384 !== 0) {
      throw new Error(`MMC4 needs at least 32 KiB PRG ROM in 16 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % 4096 !== 0)) {
      throw new Error(`MMC4 needs CHR ROM in 4 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgBanks = prgLength / 16384;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 4096))
      : cartridge.chrRom.length / 4096;
    this.reset();
  }

  reset() {
    this.prgBank = 0;
    this.leftBanks = new Uint8Array(2);
    this.rightBanks = new Uint8Array(2);
    this.leftLatch = 1; // $FE on reset (0 = $FD, 1 = $FE)
    this.rightLatch = 1;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) return this.readPrgRam(address - 0x6000);
    if (address < 0x8000) return this.openBusByte();
    const bank = this.prgBankFor(address);
    return this.cartridge.prgRom[(bank * 0x4000 + (address & 0x3fff)) % this.cartridge.prgRom.length];
  }

  prgBankFor(address) {
    if (address < 0x8000) return null;
    if (address < 0xc000) return this.prgBank % this.prgBanks;
    return this.prgBanks - 1;
  }

  cpuWrite(address, value) {
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address < 0x8000) return;
    switch (address & 0xf000) {
      case 0xa000:
        this.prgBank = (value & 0x0f) % this.prgBanks;
        break;
      case 0xb000:
        this.leftBanks[0] = value & 0x1f;
        break;
      case 0xc000:
        this.leftBanks[1] = value & 0x1f;
        break;
      case 0xd000:
        this.rightBanks[0] = value & 0x1f;
        break;
      case 0xe000:
        this.rightBanks[1] = value & 0x1f;
        break;
      case 0xf000:
        this.setMirroring((value & 0x01) !== 0 ? 'horizontal' : 'vertical');
        break;
    }
  }

  /** Current 4 KiB CHR bank for a PPU pattern address (without latch updates). */
  chrBankFor(address) {
    address &= 0x1fff;
    if (address < 0x1000) return this.leftBanks[this.leftLatch] % this.chrBanks;
    return this.rightBanks[this.rightLatch] % this.chrBanks;
  }

  /** Apply MMC4 latch rules after a PPU pattern byte was fetched (next read uses new bank). */
  observePpuRead(address) {
    address &= 0x1fff;
    if (address >= 0x0fd8 && address <= 0x0fdf) this.leftLatch = 0;
    else if (address >= 0x0fe8 && address <= 0x0fef) this.leftLatch = 1;
    else if (address >= 0x1fd8 && address <= 0x1fdf) this.rightLatch = 0;
    else if (address >= 0x1fe8 && address <= 0x1fef) this.rightLatch = 1;
  }

  ppuRead(address) {
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * 0x1000 + (address & 0x0fff);
    let value;
    if (this.cartridge.hasChrRam) {
      value = this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    } else {
      value = this.cartridge.chrRom[offset];
    }
    this.observePpuRead(address);
    return value;
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * 0x1000 + (address & 0x0fff);
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      prgBank: this.prgBank,
      leftBanks: Array.from(this.leftBanks),
      rightBanks: Array.from(this.rightBanks),
      leftLatch: this.leftLatch,
      rightLatch: this.rightLatch,
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    this.prgBank = (state.prgBank ?? 0) % this.prgBanks;
    if (state.leftBanks) this.leftBanks.set(state.leftBanks);
    if (state.rightBanks) this.rightBanks.set(state.rightBanks);
    this.leftLatch = state.leftLatch ?? 1;
    this.rightLatch = state.rightLatch ?? 1;
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(10, Mapper10);
