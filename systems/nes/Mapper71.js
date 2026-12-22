/**
 * PolyCore – NES mapper 71 (Camerica / Codemasters, BF909x).
 *
 * PRG:
 * - CPU $8000-$BFFF: 16 KiB switchable PRG ROM bank from writes to
 *   $C000-$FFFF, bits 0-3 for the common BF9093 (Fire Hawk's BF9097 uses
 *   bits 0-2; bank numbers wrap modulo the available 16 KiB banks).
 * - CPU $C000-$FFFF: fixed to the last 16 KiB PRG ROM bank.
 * - No PRG RAM/IRQ/audio; bus conflicts are not present.
 *
 * CHR:
 * - 8 KiB fixed CHR RAM (or fixed CHR ROM if a cartridge provides it).
 *
 * Mirroring:
 * - Fixed horizontal/vertical from the cartridge header by default.
 * - NES 2.0 submapper 1 is Fire Hawk (BF9097): writes to $9000-$9FFF set
 *   mapper-controlled 1-screen mirroring from bit 0. As on FCEUX, mirroring
 *   stays at the header value until the first write in that range, so games
 *   that only write $00 to $8000 on startup are not affected.
 *
 * The CIC stun latch ($E000-$FFFF A0) is not modelled.
 */
import { Mapper, registerMapper } from './Mapper.js';

export class Mapper71 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Camerica';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 16384 !== 0) {
      throw new Error(`Camerica needs PRG ROM in 16 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % 8192 !== 0)) {
      throw new Error(`Camerica needs CHR RAM or 8 KiB CHR ROM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgBanks = prgLength / 16384;
    this.fireHawk = (cartridge.submapper ?? 0) === 1;
    this.reset();
  }

  reset() {
    this.prgBank = 0;
    this.nametablePage = 0;
    this.mirroringControlled = false;
    this.restoreMirroring(this.cartridge.mirroring === 'single-high' ? 'single-high' : this.cartridge.mirroring);
  }

  cpuRead(address) {
    if (address < 0x8000) return 0;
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
    if (address < 0x8000) return;
    if (this.fireHawk && address >= 0x9000 && address < 0xa000) {
      this.nametablePage = value & 0x01;
      this.mirroringControlled = true;
      this.setMirroring(this.nametablePage ? 'single-high' : 'single');
    }
    if (address >= 0xc000) {
      const mask = this.fireHawk ? 0x07 : 0x0f;
      this.prgBank = (value & mask) % this.prgBanks;
    }
  }

  ppuRead(address) {
    address &= 0x1fff;
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[address % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[address % this.cartridge.chrRom.length];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    this.cartridge.chrRam[address % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      prgBank: this.prgBank,
      nametablePage: this.nametablePage,
      mirroringControlled: this.mirroringControlled,
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    this.prgBank = (state.prgBank ?? 0) % this.prgBanks;
    this.nametablePage = state.nametablePage ?? 0;
    this.mirroringControlled = state.mirroringControlled ?? false;
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(71, Mapper71);
