/**
 * PolyCore – NES mapper 11 (Color Dreams).
 *
 * One bank latch at $8000-$FFFF (bits 7-4 CHR, bits 1-0 PRG):
 * - CPU $8000-$FFFF maps one switchable 32 KiB PRG ROM bank (bits 0-1).
 * - PPU $0000-$1FFF maps one switchable 8 KiB CHR ROM bank (bits 4-7).
 * - Bits 2-3 are the CIC lockout-defeat charge pump and are ignored.
 * - Mirroring is hardwired from the iNES header; no PRG RAM, IRQ or audio.
 *
 * Bus conflicts follow the NESdev Color Dreams submapper rules for NES 2.0:
 * - submapper 2: AND-type bus conflicts; the applied latch value is the
 *   written value ANDed with the ROM byte at the write address (commercial
 *   boards).
 * - submapper 1: no bus conflicts (e.g. Free Fall prototype boards that
 *   disable PRG-ROM during writes).
 * - submapper 0 (and unknown): NESdev safety default, no bus conflicts.
 * For legacy iNES 1.0 headers (no submapper field) the commercial AND-type
 * conflict model is kept, matching the existing PolyCore test ROMs (which
 * use conflict-safe table writes, so both models agree).
 */
import { Mapper, registerMapper } from './Mapper.js';

export class Mapper11 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Color Dreams';
    const prgLength = cartridge.prgRom.length;
    if (prgLength < 32768 || prgLength % 32768 !== 0) {
      throw new Error(`Color Dreams needs PRG ROM in 32 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % 8192 !== 0)) {
      throw new Error(`Color Dreams needs CHR ROM in 8 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgBanks = prgLength / 32768;
    this.chrBanks = cartridge.hasChrRam ? 1 : cartridge.chrRom.length / 8192;
    // NES 2.0 specifies Color Dreams conflict behavior per submapper; iNES 1.0
    // keeps the commercial AND-conflict board behavior for compatibility.
    this.busConflicts = cartridge.format === 'NES 2.0'
      ? cartridge.submapper === 2
      : true;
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
    this.prgBank = (value & 0x03) % this.prgBanks;
    this.chrBank = ((value >> 4) & 0x0f) % this.chrBanks;
  }

  ppuRead(address) {
    address &= 0x1fff;
    if (this.cartridge.hasChrRam) return this.cartridge.chrRam[address % this.cartridge.chrRam.length];
    const bank = this.chrBank % this.chrBanks;
    const offset = bank * 0x2000 + address;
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

registerMapper(11, Mapper11);
