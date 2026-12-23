/**
 * PolyCore – NES iNES mapper 242 (address-latch multicart, UNL-43272 / ET-113).
 *
 * A write to $8000-$FFFF latches the CPU address (the data byte is ignored):
 *   A15=1, A14..A11 unused, A10=C (chip select), A9=L, A8=m (solder pads,
 *   treated as 0), A7=O (NROM mode), A6-A5=Q (outer PRG A18-A17),
 *   A4-A3=PP, A2=p, A1=M (mirroring: 0 vertical, 1 horizontal),
 *   A0=S (PRG A14 source).
 *
 * PRG ROM is 16 KiB banked: the inner 16 KiB bank is PPp (or PP0 when S=1),
 * with Q selecting the 128 KiB outer block. O=0 is UNROM-like with the
 * lower window switchable and the upper window fixed to inner bank 0 (L=0)
 * or 7 (L=1). O=1 is NROM-128 (S=0, switchable 16 KiB bank mirrored in both
 * windows) or NROM-256 (S=1, 32 KiB bank). C=0 selects a second 128 KiB chip
 * at file offset 512 KiB when the image has one (ET-113 640 KiB images);
 * otherwise the first chip is used. CHR is 8 KiB unbanked CHR RAM, writable
 * only while O=0. The Waixing variant with battery/NES 2.0 PRG-RAM exposes
 * 8 KiB PRG RAM at $6000-$7FFF; otherwise those reads are open bus.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER242_PRG_BANK_SIZE = 16384;

export class Mapper242 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Address-latch multicart (UNL-43272)';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % MAPPER242_PRG_BANK_SIZE !== 0) {
      throw new Error(
        `Address-latch multicart needs PRG ROM in 16 KiB banks, got ${prgLength} bytes`,
      );
    }
    if (!cartridge.hasChrRam && cartridge.chrRom.length === 0) {
      throw new Error('Address-latch multicart needs CHR RAM or CHR ROM');
    }
    this.prgBanks = prgLength / MAPPER242_PRG_BANK_SIZE;
    this.prgLength = prgLength;
    this.hasPrgRam =
      cartridge.battery === true || (cartridge.header?.prgRamSize ?? 0) > 0;
    this.reset();
  }

  reset() {
    this.latch = 0;
    this.nromMode = false;
    this.setMirroring('vertical');
  }

  openBusByte() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  cpuRead(address) {
    address &= 0xffff;
    if (address >= 0x6000 && address < 0x8000) {
      if (this.hasPrgRam) return this.readPrgRam(address - 0x6000);
      return this.openBusByte();
    }
    if (address < 0x8000) return this.openBusByte();
    const latch = this.latch;
    const chipSelect = (latch >> 10) & 1;
    const l = (latch >> 9) & 1;
    const o = (latch >> 7) & 1;
    const q = (latch >> 5) & 3;
    const pp = (latch >> 3) & 3;
    const p = (latch >> 2) & 1;
    const s = latch & 1;
    const cpuA14 = (address >> 14) & 1;
    let inner;
    if (o === 0) {
      if (cpuA14 === 0) inner = (pp << 1) | (s ? 0 : p);
      else inner = l ? 7 : 0;
    } else if (s === 0) {
      inner = (pp << 1) | p;
    } else {
      inner = (pp << 1) | cpuA14;
    }
    const chipOffsetBanks =
      chipSelect === 0 && this.prgLength >= 0x0a0000 ? 0x80000 / MAPPER242_PRG_BANK_SIZE : 0;
    const bank = (chipOffsetBanks + (q << 3) + inner) % this.prgBanks;
    return this.cartridge.prgRom[
      bank * MAPPER242_PRG_BANK_SIZE + (address & 0x3fff)
    ];
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      if (this.hasPrgRam) this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address < 0x8000) return;
    this.latch = address;
    this.nromMode = ((address >> 7) & 1) !== 0;
    this.setMirroring((address & 0x02) !== 0 ? 'horizontal' : 'vertical');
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
    // NROM modes (O=1) write-protect CHR RAM.
    if (this.nromMode) return;
    address &= 0x1fff;
    this.cartridge.chrRam[address % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      latch: this.latch,
      nromMode: this.nromMode,
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    this.latch = (state.latch ?? 0) & 0xffff;
    this.nromMode = state.nromMode === true || ((this.latch >> 7) & 1) !== 0;
    const mirroring =
      state.mirroring === 'horizontal' || state.mirroring === 'vertical'
        ? state.mirroring
        : (this.latch & 0x02) !== 0
          ? 'horizontal'
          : 'vertical';
    this.restoreMirroring(mirroring);
  }
}

registerMapper(242, Mapper242);
