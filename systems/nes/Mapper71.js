/**
 * PolyCore – NES mapper 71 (Camerica / Codemasters).
 *
 * A UxROM-like board with a hardwired 8 KiB CHR RAM:
 * - A write to $C000-$FFFF selects the 16 KiB PRG ROM bank at $8000-$BFFF
 *   (bits 0-3); $C000-$FFFF is fixed to the last 16 KiB PRG ROM bank.
 * - A write to $9000-$9FFF (Fire Hawk / BF9097 mirroring latch) selects
 *   single-screen mirroring from bit 4: 0 = lower page, 1 = upper page.
 *   Writes to $8000-$8FFF and $A000-$BFFF are ignored; games that write $00
 *   to $8000 on startup keep their header mirroring until $9000-$9FFF is hit.
 * - No PRG RAM, no bus conflicts, no IRQ/audio; CHR is fixed 8 KiB RAM.
 *
 * The newer mirroring latch is decoded unconditionally (as is common for
 * iNES mapper 71 without NES 2.0 submapper data) because other Camerica
 * games never write to $9000-$9FFF.
 */
import { Mapper, registerMapper } from './Mapper.js';

export class Mapper71 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Camerica';
    const prgLength = cartridge.prgRom.length;
    if (prgLength < 32768 || prgLength % 16384 !== 0) {
      throw new Error(`Camerica needs at least 32 KiB PRG ROM in 16 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && cartridge.chrRom.length === 0) {
      throw new Error('Camerica needs 8 KiB CHR RAM or CHR ROM');
    }
    this.prgBanks = prgLength / 16384;
    this.reset();
  }

  reset() {
    this.prgBank = 0;
    this.mirrorLatch = null;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  cpuRead(address) {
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
    if (address < 0x8000) return;
    value &= 0xff;
    if (address >= 0xc000) {
      this.prgBank = (value & 0x0f) % this.prgBanks;
      return;
    }
    if (address >= 0x9000 && address < 0xa000) {
      this.mirrorLatch = (value >> 4) & 1;
      this.setMirroring(this.mirrorLatch ? 'single-high' : 'single');
    }
  }

  ppuRead(address) {
    address &= 0x1fff;
    if (this.cartridge.hasChrRam) return this.cartridge.chrRam[address % this.cartridge.chrRam.length];
    return this.cartridge.chrRom[address % this.cartridge.chrRom.length];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    this.cartridge.chrRam[address % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return { prgBank: this.prgBank, mirrorLatch: this.mirrorLatch, mirroring: this.mirroring };
  }

  loadState(state) {
    if (!state) return;
    this.prgBank = (state.prgBank ?? 0) % this.prgBanks;
    this.mirrorLatch = state.mirrorLatch ?? null;
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(71, Mapper71);
