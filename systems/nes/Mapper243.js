/**
 * PolyCore – NES mapper 243 (Sachen SA-020A).
 *
 * - Index register: write at addresses with (address & $C101) === $4100;
 *   data bits 2-0 select one of eight internal 3-bit registers.
 * - Data register: read/write at addresses with (address & $C101) === $4101;
 *   reads and writes return/store the selected register's three bits.
 * - PRG: 32 KiB bank at $8000-$FFFF selected by R5 bits 1-0.
 * - CHR: 8 KiB bank at $0000-$1FFF selected by R2 bit 0 (A13), R4 bit 0 (A14)
 *   and R6 bits 1-0 (A16-A15).
 * - Mirroring: R7 bits 1-0: 0 = S0-S0-S0-S1 ([0,0,0,1] CIRAM pages),
 *   1 = horizontal, 2 = vertical, 3 = single-screen page 1.
 * - No PRG RAM/IRQ/bus conflicts. Registers 0, 1 and 3 are plain storage.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER243_PRG_BANK_SIZE = 32768;
export const MAPPER243_CHR_BANK_SIZE = 8192;
export const MAPPER243_REGISTER_MASK = 0xc101;
export const MAPPER243_INDEX_ADDRESS = 0x4100;
export const MAPPER243_DATA_ADDRESS = 0x4101;
export const MAPPER243_NAMETABLE_PAGES = Object.freeze([
  Object.freeze([0, 0, 0, 1]),
  Object.freeze([0, 0, 1, 1]),
  Object.freeze([0, 1, 0, 1]),
  Object.freeze([1, 1, 1, 1]),
]);

export class Mapper243 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Sachen SA-020A';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % MAPPER243_PRG_BANK_SIZE !== 0) {
      throw new Error(`Sachen SA-020A needs PRG ROM in 32 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % MAPPER243_CHR_BANK_SIZE !== 0)) {
      throw new Error(`Sachen SA-020A needs CHR ROM in 8 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgBanks = prgLength / MAPPER243_PRG_BANK_SIZE;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / MAPPER243_CHR_BANK_SIZE))
      : cartridge.chrRom.length / MAPPER243_CHR_BANK_SIZE;
    this.busConflicts = false;
    this.ciram = new Uint8Array(0x800);
    this.reset();
  }

  reset() {
    this.index = 0;
    this.registers = new Uint8Array(8);
    this.ciram.fill(0);
    this.restoreMirroring(this.cartridge.mirroring);
  }

  get prgBank() {
    return (this.registers[5] & 0x03) % this.prgBanks;
  }

  get chrBank() {
    const bank =
      (this.registers[2] & 0x01) |
      ((this.registers[4] & 0x01) << 1) |
      ((this.registers[6] & 0x03) << 2);
    return bank % this.chrBanks;
  }

  nametableMode() {
    return this.registers[7] & 0x03;
  }

  cpuRead(address) {
    address &= 0xffff;
    if ((address & MAPPER243_REGISTER_MASK) === MAPPER243_DATA_ADDRESS) {
      return this.registers[this.index & 0x07] & 0x07;
    }
    if (address < 0x8000) return this.openBusByte();
    const bank = this.prgBank;
    return this.cartridge.prgRom[bank * MAPPER243_PRG_BANK_SIZE + (address - 0x8000)];
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    const masked = address & MAPPER243_REGISTER_MASK;
    if (masked === MAPPER243_INDEX_ADDRESS) {
      this.index = value & 0x07;
      return;
    }
    if (masked === MAPPER243_DATA_ADDRESS) {
      this.registers[this.index & 0x07] = value & 0x07;
      return;
    }
  }

  nametableIndex(address) {
    const value = address & 0x0fff;
    const table = (value >> 10) & 0x03;
    const page = MAPPER243_NAMETABLE_PAGES[this.nametableMode()][table];
    return (page << 10) | (value & 0x03ff);
  }

  ppuReadNametable(address) {
    return this.ciram[this.nametableIndex(address)];
  }

  ppuWriteNametable(address, value) {
    this.ciram[this.nametableIndex(address)] = value & 0xff;
  }

  ppuRead(address) {
    address &= 0x1fff;
    const bank = this.chrBank;
    const offset = bank * MAPPER243_CHR_BANK_SIZE + address;
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const bank = this.chrBank;
    const offset = bank * MAPPER243_CHR_BANK_SIZE + address;
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      version: 1,
      index: this.index,
      registers: Array.from(this.registers),
      mirroring: this.mirroring,
      ciram: Array.from(this.ciram),
    };
  }

  loadState(state) {
    if (!state) return;
    this.index = (state.index ?? 0) & 0x07;
    if (Array.isArray(state.registers)) {
      for (let i = 0; i < 8; i++) this.registers[i] = (state.registers[i] ?? 0) & 0x07;
    }
    this.ciram.fill(0);
    if (Array.isArray(state.ciram)) {
      const count = Math.min(state.ciram.length, this.ciram.length);
      for (let i = 0; i < count; i++) this.ciram[i] = state.ciram[i] & 0xff;
    }
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(243, Mapper243);
