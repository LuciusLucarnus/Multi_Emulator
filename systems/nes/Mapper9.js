/**
 * PolyCore – NES mapper 9 (MMC2 / PxROM).
 *
 * PRG:
 * - $A000-$AFFF bits 0-3 select the 8 KiB PRG ROM bank at $8000-$9FFF.
 * - $A000-$FFFF is fixed to the last three 8 KiB PRG ROM banks (bank N-3 at
 *   $A000, N-2 at $C000, N-1 at $E000).
 *
 * CHR:
 * - Two 4 KiB windows with two latched 4 KiB banks each:
 *   $B000 selects the $FD bank and $C000 the $FE bank for PPU $0000-$0FFF;
 *   $D000 selects the $FD bank and $E000 the $FE bank for PPU $1000-$1FFF.
 * - PPU reads of $0FD8 and $0FE8 switch latch 0 (left table) to $FD/$FE for
 *   subsequent reads. Reads of $1FD8-$1FDF and $1FE8-$1FEF switch latch 1
 *   (right table). The triggering read still uses the old bank; the latch
 *   changes after the byte is returned.
 * - Both latches reset to $FE. Register bank numbers are 5 bits and wrap
 *   modulo the available 4 KiB CHR banks. CHR-RAM, if present, uses the same
 *   mapping for reads and writes (writes never trigger latches).
 *
 * Mirroring:
 * - $F000-$FFFF bit 0 selects 0 = vertical, 1 = horizontal mirroring. A
 *   header four-screen layout stays active until the first $F000 write, as on
 *   the Punch-Out!! dump with the four-screen header bit set.
 *
 * PRG RAM:
 * - The base helper exposes the 8 KiB PRG RAM for the PlayChoice-10 variant
 *   and iNES headers with RAM; consumer PNROM boards simply have no battery.
 *   No IRQ or expansion audio. Bus conflicts are not present on MMC2.
 */
import { Mapper, registerMapper } from './Mapper.js';

export class Mapper9 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'MMC2';
    const prgLength = cartridge.prgRom.length;
    if (prgLength < 32768 || prgLength % 8192 !== 0) {
      throw new Error(`MMC2 needs at least 32 KiB PRG ROM in 8 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % 4096 !== 0)) {
      throw new Error(`MMC2 needs CHR ROM in 4 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgBanks = prgLength / 8192;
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
    return this.cartridge.prgRom[(bank * 0x2000 + (address & 0x1fff)) % this.cartridge.prgRom.length];
  }

  prgBankFor(address) {
    if (address < 0x8000) return null;
    if (address < 0xa000) return this.prgBank % this.prgBanks;
    return this.prgBanks - 3 + Math.floor((address - 0xa000) / 0x2000);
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

  /** Apply MMC2 latch rules after a PPU pattern byte was fetched. */
  observePpuRead(address) {
    address &= 0x1fff;
    if (address === 0x0fd8) this.leftLatch = 0;
    else if (address === 0x0fe8) this.leftLatch = 1;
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

registerMapper(9, Mapper9);
