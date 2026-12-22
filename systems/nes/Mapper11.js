/**
 * PolyCore – NES mapper 11 (Color Dreams).
 *
 * One bank latch at $8000-$FFFF (bits 7-4 CHR, bits 1-0 PRG):
 * - CPU $8000-$FFFF maps one switchable 32 KiB PRG ROM bank (bits 0-1).
 * - PPU $0000-$1FFF maps one switchable 8 KiB CHR ROM bank (bits 4-7).
 * - Bits 2-3 are the CIC lockout-defeat charge pump and are ignored.
 * - Mirroring is hardwired from the iNES header; no PRG RAM, IRQ or audio.
 *
 * The commercial COLORDREAMS board has AND-type bus conflicts: the applied
 * latch value is the written value ANDed with the ROM byte at the write
 * address. That behaviour is modelled here (a write-safe test ROM uses
 * table bytes that equal the value being written).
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
    this.reset();
  }

  reset() {
    this.prgBank = 0;
    this.chrBank = 0;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  cpuRead(address) {
    if (address < 0x8000) return 0;
    return this.cartridge.prgRom[(this.prgBank * 0x8000 + (address - 0x8000)) % this.cartridge.prgRom.length];
  }

  cpuWrite(address, value) {
    if (address < 0x8000) return;
    value &= 0xff;
    value &= this.cpuRead(address) & 0xff; // AND-type bus conflicts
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
