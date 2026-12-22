/**
 * PolyCore – NES mapper 66 (GxROM: GNROM / MHROM).
 *
 * One bank latch at $8000-$FFFF:
 * - Bits 5-4 select the 32 KiB PRG ROM bank at CPU $8000-$FFFF.
 * - Bits 1-0 select the 8 KiB CHR ROM bank at PPU $0000-$1FFF.
 * - Bits 7-6 and 3-2 are unused. Bank numbers wrap modulo the available banks.
 * - Mirroring is hardwired from the iNES header; no PRG RAM, IRQ or audio.
 *
 * GNROM/MHROM have AND-type bus conflicts: the latch receives the written
 * value ANDed with the ROM byte at the write address (read through the
 * currently mapped PRG bank). NES 2.0 defines no bus-conflict submapper
 * variants for mapper 66, so conflicts are always enabled. A write-safe ROM
 * uses table bytes that equal the value being written.
 */
import { Mapper, registerMapper } from './Mapper.js';

export class Mapper66 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'GxROM';
    const prgLength = cartridge.prgRom.length;
    if (prgLength < 32768 || prgLength % 32768 !== 0) {
      throw new Error(`GxROM needs PRG ROM in 32 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % 8192 !== 0)) {
      throw new Error(`GxROM needs CHR ROM in 8 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgBanks = prgLength / 32768;
    this.chrBanks = cartridge.hasChrRam ? 1 : cartridge.chrRom.length / 8192;
    this.busConflicts = true; // GNROM/MHROM always have AND-type bus conflicts
    this.reset();
  }

  reset() {
    this.prgBank = 0;
    this.chrBank = 0;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  cpuRead(address) {
    if (address < 0x8000) return this.openBusByte();
    return this.cartridge.prgRom[(this.prgBank * 0x8000 + (address - 0x8000)) % this.cartridge.prgRom.length];
  }

  cpuWrite(address, value) {
    if (address < 0x8000) return;
    value &= 0xff;
    if (this.busConflicts) value &= this.cpuRead(address) & 0xff; // AND-type bus conflicts
    this.prgBank = ((value >> 4) & 0x03) % this.prgBanks;
    this.chrBank = (value & 0x03) % this.chrBanks;
  }

  ppuRead(address) {
    address &= 0x1fff;
    if (this.cartridge.hasChrRam) return this.cartridge.chrRam[address % this.cartridge.chrRam.length];
    const offset = this.chrBank * 0x2000 + address;
    return this.cartridge.chrRom[offset % this.cartridge.chrRom.length];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    this.cartridge.chrRam[address % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return { prgBank: this.prgBank, chrBank: this.chrBank, mirroring: this.mirroring };
  }

  loadState(state) {
    if (!state) return;
    this.prgBank = (state.prgBank ?? 0) % this.prgBanks;
    this.chrBank = (state.chrBank ?? 0) % this.chrBanks;
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(66, Mapper66);
