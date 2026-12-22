/**
 * PolyCore – NES iNES mapper 78 (Irem 74HC161/74HC32, Holy Diver/Uchuusen).
 *
 * The board combines a UNROM-style PRG latch and a CNROM-style CHR latch in
 * two 74HC161 counters. Every CPU write to $8000-$FFFF stores the latched
 * value through an AND bus conflict (the written value is ANDed with the PRG
 * ROM byte at the same address):
 *
 *   7  bit  0
 *   CCCC MPPP
 *   |||| |+++- PRG ROM bank (3 bits, 16 KiB at $8000-$BFFF)
 *   |||| +---- Mirroring (game dependent)
 *   ++++------ CHR ROM bank (4 bits, 8 KiB at PPU $0000-$1FFF)
 *
 * PRG ROM: 128 KiB maximum (8 x 16 KiB); the last 16 KiB bank is fixed at
 * $C000-$FFFF. CHR ROM: 128 KiB maximum (16 x 8 KiB); CHR RAM is accepted
 * for tests. There is no PRG RAM, IRQ or audio expansion.
 *
 * Mirroring depends on the board/game:
 * - Holy Diver (NES 2.0 submapper 3, or iNES with the four-screen flag set):
 *   bit 3 = 0 horizontal, 1 vertical.
 * - Uchuusen / Cosmo Carrier (NES 2.0 submapper 1, or plain iNES without the
 *   four-screen flag): bit 3 = 0 single-screen A, 1 single-screen B.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const IREM78_PRG_BANK_SIZE = 16384;
export const IREM78_CHR_BANK_SIZE = 8192;
export const IREM78_MAX_PRG_SIZE = 0x20000;
export const IREM78_MAX_CHR_SIZE = 0x20000;

function resolveGame(cartridge) {
  const submapper = cartridge.submapper ?? 0;
  if (submapper === 3) return 'holyDiver';
  if (submapper === 1) return 'uchuusen';
  if (cartridge.header?.fourScreen || cartridge.mirroring === 'four') return 'holyDiver';
  return 'uchuusen';
}

export class Mapper78 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Irem';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % IREM78_PRG_BANK_SIZE !== 0) {
      throw new Error(`Irem (mapper 78) needs PRG ROM in 16 KiB banks, got ${prgLength} bytes`);
    }
    if (prgLength < IREM78_PRG_BANK_SIZE) {
      throw new Error(`Irem (mapper 78) needs at least 16 KiB of PRG ROM, got ${prgLength} bytes`);
    }
    if (prgLength > IREM78_MAX_PRG_SIZE) {
      throw new Error(`Irem (mapper 78) supports at most 128 KiB PRG ROM, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength === 0 || chrLength % IREM78_CHR_BANK_SIZE !== 0) {
        throw new Error(
          `Irem (mapper 78) needs CHR ROM in 8 KiB banks or CHR RAM, got ${chrLength} bytes`,
        );
      }
      if (chrLength > IREM78_MAX_CHR_SIZE) {
        throw new Error(`Irem (mapper 78) supports at most 128 KiB CHR ROM, got ${chrLength} bytes`);
      }
    }
    this.prgBanks = prgLength / IREM78_PRG_BANK_SIZE;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / IREM78_CHR_BANK_SIZE))
      : cartridge.chrRom.length / IREM78_CHR_BANK_SIZE;
    this.game = resolveGame(cartridge);
    this.reset();
  }

  reset() {
    this.bankSelect = 0;
    this.prgBank = 0;
    this.chrBank = 0;
    this.mirrorBit = 0;
    this.applyMirroring();
  }

  applyMirroring() {
    if (this.game === 'holyDiver') {
      this.restoreMirroring(this.mirrorBit ? 'vertical' : 'horizontal');
    } else {
      this.restoreMirroring(this.mirrorBit ? 'single-high' : 'single');
    }
  }

  cpuRead(address) {
    if (address < 0x8000) return this.openBusByte();
    if (address < 0xc000) {
      const bank = this.prgBank % this.prgBanks;
      return this.cartridge.prgRom[bank * IREM78_PRG_BANK_SIZE + (address - 0x8000)];
    }
    const bank = this.prgBanks - 1;
    return this.cartridge.prgRom[bank * IREM78_PRG_BANK_SIZE + (address - 0xc000)];
  }

  cpuWrite(address, value) {
    if (address < 0x8000) return;
    // Bus conflict: the latch sees written value AND the PRG ROM byte at the
    // same address (UNROM-style 74HC32/74HC161 wiring).
    const romByte = this.cpuRead(address);
    this.applyBankSelect((value & 0xff) & (romByte & 0xff));
  }

  applyBankSelect(value) {
    this.bankSelect = value & 0xff;
    this.prgBank = value & 0x07;
    this.mirrorBit = (value >> 3) & 1;
    this.chrBank = (value >> 4) & 0x0f;
    this.applyMirroring();
  }

  ppuRead(address) {
    address &= 0x1fff;
    const bank = this.chrBank % this.chrBanks;
    const offset = bank * IREM78_CHR_BANK_SIZE + address;
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const bank = this.chrBank % this.chrBanks;
    const offset = bank * IREM78_CHR_BANK_SIZE + address;
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      version: 1,
      game: this.game,
      bankSelect: this.bankSelect,
      prgBank: this.prgBank,
      chrBank: this.chrBank,
      mirrorBit: this.mirrorBit,
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    if (Number.isFinite(state.bankSelect)) {
      this.applyBankSelect(state.bankSelect & 0xff);
    } else {
      this.applyBankSelect(
        (((state.chrBank ?? 0) & 0x0f) << 4) |
          (((state.mirrorBit ?? 0) & 1) << 3) |
          ((state.prgBank ?? 0) & 0x07),
      );
    }
    if (Number.isFinite(state.prgBank)) this.prgBank = state.prgBank & 0x07;
    if (Number.isFinite(state.chrBank)) this.chrBank = state.chrBank & 0x0f;
    if (Number.isFinite(state.mirrorBit)) this.mirrorBit = state.mirrorBit & 1;
    if (typeof state.mirroring === 'string') this.restoreMirroring(state.mirroring);
    else this.applyMirroring();
  }
}

registerMapper(78, Mapper78);
