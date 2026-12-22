/**
 * PolyCore – NES mapper 10 (MMC4 / FxROM).
 *
 * PRG:
 * - CPU $6000-$7FFF: fixed 8 KiB PRG RAM.
 * - CPU $8000-$BFFF: 16 KiB switchable PRG ROM bank selected by $A000-$AFFF
 *   bits 0-3 (bank numbers wrap modulo the available 16 KiB banks).
 * - CPU $C000-$FFFF: fixed to the last 16 KiB PRG ROM bank.
 *
 * CHR:
 * - Two 4 KiB windows with two latched 4 KiB banks each, as on MMC2:
 *   $B000 (FD) / $C000 (FE) for PPU $0000-$0FFF and $D000 (FD) / $E000 (FE)
 *   for PPU $1000-$1FFF. Bank registers use 5 bits and wrap modulo the
 *   available 4 KiB CHR banks; CHR RAM uses the same mapping.
 * - PPU reads $0FD8-$0FDF / $0FE8-$0FEF switch the left latch to FD / FE;
 *   reads $1FD8-$1FDF / $1FE8-$1FEF switch the right latch to FD / FE.
 *   The triggering read still uses the old bank; the latch changes after the
 *   byte is returned. Both latches reset to FE.
 *
 * Mirroring:
 * - $F000-$FFFF bit 0: 0 = vertical, 1 = horizontal.
 *
 * No IRQ, no expansion audio, no bus conflicts (ASIC mapper). Save states
 * carry PRG/CHR bank registers, latches and mirroring; PRG RAM is saved by
 * the cartridge snapshot.
 */
import { Mapper, registerMapper } from './Mapper.js';

export class Mapper10 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'MMC4';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 16384 !== 0) {
      throw new Error(`MMC4 needs PRG ROM in 16 KiB banks, got ${prgLength} bytes`);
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
    if (address < 0x8000) return 0;
    if (address < 0xc000) {
      return this.cartridge.prgRom[(this.prgBank * 0x4000 + (address & 0x3fff)) % this.cartridge.prgRom.length];
    }
    const last = this.prgBanks - 1;
    return this.cartridge.prgRom[(last * 0x4000 + (address & 0x3fff)) % this.cartridge.prgRom.length];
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

  /** Apply MMC4 latch rules after a PPU pattern byte was fetched. */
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
