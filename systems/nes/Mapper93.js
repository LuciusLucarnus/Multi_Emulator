/**
 * PolyCore – NES iNES mapper 93 (Sunsoft-2 on Sunsoft-3R).
 *
 * Used by Sunsoft games such as Fantasy Zone (Japan) and Shanghai.
 *
 * - CPU $8000-$BFFF: 16 KiB switchable PRG ROM bank (up to 128 KiB = 8 banks).
 * - CPU $C000-$FFFF: last 16 KiB PRG ROM bank fixed.
 * - PPU $0000-$1FFF: 8 KiB CHR RAM, enabled by register bit 0. While disabled
 *   PPU writes are ignored and PPU reads return the PPU bus (open bus).
 * - Register at CPU $8000-$FFFF (write), data `.PPP ...E`:
 *   PPP (bits 6-4) = PRG bank bits 0-2, E (bit 0) = CHR RAM enable
 *   (disabled at reset). Other bits are ignored.
 * - AND-type bus conflicts: effective value = write & PRG-ROM byte at the
 *   write address.
 * - Mirroring is fixed by the header (boards use a solder pad); no PRG RAM,
 *   IRQ or audio expansion.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER93_PRG_BANK_SIZE = 16384;
export const MAPPER93_MAX_PRG_SIZE = 0x20000; // 8 x 16 KiB
export const MAPPER93_CHR_RAM_SIZE = 8192;
export const MAPPER93_REGISTER_START = 0x8000;

export class Mapper93 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Sunsoft-2 (Sunsoft-3R)';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % MAPPER93_PRG_BANK_SIZE !== 0) {
      throw new Error(
        `Sunsoft-2 (Sunsoft-3R) needs PRG ROM in 16 KiB banks, got ${prgLength} bytes`,
      );
    }
    if (prgLength > MAPPER93_MAX_PRG_SIZE) {
      throw new Error(
        `Sunsoft-2 (Sunsoft-3R) supports at most 128 KiB PRG ROM, got ${prgLength} bytes`,
      );
    }
    if (!cartridge.hasChrRam || !cartridge.chrRam || cartridge.chrRam.length === 0) {
      throw new Error('Sunsoft-2 (Sunsoft-3R) needs 8 KiB CHR RAM, got CHR ROM');
    }
    this.prgBanks = prgLength / MAPPER93_PRG_BANK_SIZE;
    this.chrRam = cartridge.chrRam;
    this.reset();
  }

  reset() {
    this.bankSelect = 0;
    this.prgBank = 0;
    this.chrRamEnabled = false;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  cpuRead(address) {
    if (address < 0x8000) return this.openBusByte();
    if (address < 0xc000) {
      const bank = this.prgBank % this.prgBanks;
      return this.cartridge.prgRom[
        bank * MAPPER93_PRG_BANK_SIZE + (address - 0x8000)
      ];
    }
    const fixedBank = this.prgBanks - 1;
    return this.cartridge.prgRom[
      fixedBank * MAPPER93_PRG_BANK_SIZE + (address - 0xc000)
    ];
  }

  cpuWrite(address, value) {
    if (address < MAPPER93_REGISTER_START) return;
    value &= 0xff;
    // AND-type bus conflict with the currently mapped PRG ROM byte.
    const effective = value & this.cpuRead(address);
    this.bankSelect = effective;
    this.prgBank = (effective >> 4) & 0x07;
    this.chrRamEnabled = (effective & 0x01) !== 0;
  }

  ppuOpenBus() {
    if (this.ppu && typeof this.ppu.openBus === 'number') return this.ppu.openBus & 0xff;
    return this.openBusByte();
  }

  ppuRead(address) {
    if (!this.chrRamEnabled) return this.ppuOpenBus();
    address &= 0x1fff;
    return this.chrRam[address % this.chrRam.length];
  }

  ppuWrite(address, value) {
    if (!this.chrRamEnabled) return;
    address &= 0x1fff;
    this.chrRam[address % this.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      version: 1,
      bankSelect: this.bankSelect,
      prgBank: this.prgBank,
      chrRamEnabled: this.chrRamEnabled,
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    this.bankSelect = Number.isFinite(state.bankSelect)
      ? state.bankSelect & 0xff
      : ((state.prgBank ?? 0) & 0x07) << 4 | (state.chrRamEnabled ? 1 : 0);
    this.prgBank = Number.isFinite(state.prgBank)
      ? state.prgBank & 0x07
      : (this.bankSelect >> 4) & 0x07;
    this.chrRamEnabled = state.chrRamEnabled
      ? true
      : Number.isFinite(state.bankSelect)
        ? (state.bankSelect & 0x01) !== 0
        : false;
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(93, Mapper93);
