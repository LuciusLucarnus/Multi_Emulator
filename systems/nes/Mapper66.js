/**
 * PolyCore – NES mapper 66 (GxROM: GNROM / MHROM).
 *
 * - CPU $8000-$FFFF: one switchable 32 KiB PRG ROM bank selected by bits 4-5
 *   of the latch written to $8000-$FFFF (bank numbers wrap).
 * - PPU $0000-$1FFF: one switchable 8 KiB CHR ROM bank selected by bits 0-1
 *   (wrap); CHR RAM uses the same banking.
 * - Mirroring is fixed from the header; no PRG RAM, IRQ or audio.
 *
 * Simplification: real GNROM/MHROM boards have AND-type bus conflicts. Like
 * the existing Mapper2/Mapper7 cores, bank writes use the written value
 * directly; software that uses conflict-safe alias tables still works. Set
 * `mapper.busConflicts = true` to AND the written value with the mapped PRG
 * ROM byte at the write address (the `$6000-$7FFF` range is always ignored).
 */
import { Mapper, registerMapper } from './Mapper.js';

export class Mapper66 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'GxROM';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 32768 !== 0) {
      throw new Error(`GxROM needs PRG ROM in 32 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % 8192 !== 0)) {
      throw new Error(`GxROM needs CHR ROM in 8 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgBanks = prgLength / 32768;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 8192))
      : cartridge.chrRom.length / 8192;
    this.busConflicts = false;
    this.reset();
  }

  reset() {
    this.prgBank = 0;
    this.chrBank = 0;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  cpuRead(address) {
    if (address < 0x8000) return 0;
    const offset = address - 0x8000;
    return this.cartridge.prgRom[(this.prgBank * 0x8000 + offset) % this.cartridge.prgRom.length];
  }

  cpuWrite(address, value) {
    if (address < 0x8000) return;
    value &= 0xff;
    if (this.busConflicts) {
      const offset = (this.prgBank * 0x8000 + (address - 0x8000)) % this.cartridge.prgRom.length;
      value &= this.cartridge.prgRom[offset];
    }
    this.prgBank = ((value >> 4) & 0x03) % this.prgBanks;
    this.chrBank = (value & 0x03) % this.chrBanks;
  }

  chrBankFor(address) {
    address &= 0x1fff;
    return this.chrBank % this.chrBanks;
  }

  ppuRead(address) {
    address &= 0x1fff;
    const offset = this.chrBank * 0x2000 + address;
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[offset % this.cartridge.chrRom.length];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const offset = this.chrBank * 0x2000 + address;
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      prgBank: this.prgBank,
      chrBank: this.chrBank,
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    this.prgBank = (state.prgBank ?? 0) % this.prgBanks;
    this.chrBank = (state.chrBank ?? 0) % this.chrBanks;
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(66, Mapper66);
