/**
 * PolyCore – NES iNES mapper 34 (BNROM / NINA-001 / NINA-002).
 *
 * iNES mapper 34 combines two unrelated discrete-logic boards from
 * Irem/Nintendo and American Video Entertainment. NES 2.0 submappers
 * disambiguate them: submapper 1 is NINA-001/NINA-002, submapper 2 is BNROM.
 * For headers without a valid submapper the CHR size decides: CHR-ROM above
 * 8 KiB is NINA-001, CHR-RAM or CHR-ROM up to 8 KiB is BNROM.
 *
 * BNROM (Irem/Nintendo, Deadly Towers):
 * - CPU $8000-$FFFF: 32 KiB switchable PRG ROM bank (up to 128 KiB).
 * - Register $8000-$FFFF (write): bits 0-1 select the 32 KiB PRG bank.
 * - AND-type bus conflicts: the latched value is write & PRG-ROM byte at the
 *   write address (the ROM keeps driving the bus during the write).
 * - PPU $0000-$1FFF: 8 KiB unbanked CHR RAM/ROM; no PRG RAM.
 *
 * NINA-001/NINA-002 (AVE):
 * - CPU $6000-$7FFF: 8 KiB unbanked PRG RAM.
 * - CPU $8000-$FFFF: 32 KiB switchable PRG ROM bank (up to 128 KiB).
 * - Register $7FFD (write): bits 0-1 select the 32 KiB PRG bank.
 * - Register $7FFE (write): bits 0-3 select the 4 KiB CHR bank at PPU $0000.
 * - Register $7FFF (write): bits 0-3 select the 4 KiB CHR bank at PPU $1000.
 * - The three registers sit on top of PRG RAM: every write to $7FFD-$7FFF
 *   also updates the RAM byte, and reading those addresses returns the RAM
 *   value (which equals the last written register value). There are no bus
 *   conflicts; writes to $8000-$FFFF are ignored.
 *
 * Mirroring is fixed by the header (boards use a solder pad), there is no
 * IRQ or audio expansion.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER34_PRG_BANK_SIZE = 32768;
export const MAPPER34_NINA_CHR_BANK_SIZE = 4096;
export const MAPPER34_MAX_PRG_SIZE = 0x20000; // 4 x 32 KiB (NINA-002)
export const MAPPER34_MAX_CHR_SIZE = 0x10000; // 16 x 4 KiB (NINA-001)

const NINA001_REG_PRG = 0x7ffd;
const NINA001_REG_CHR0 = 0x7ffe;
const NINA001_REG_CHR1 = 0x7fff;

function resolveBoard(cartridge) {
  const submapper = cartridge.submapper ?? 0;
  if (submapper === 1) return 'nina001';
  if (submapper === 2) return 'bnrom';
  const chrLength = cartridge.hasChrRam ? 0 : cartridge.chrRom.length;
  return chrLength > 8192 ? 'nina001' : 'bnrom';
}

export class Mapper34 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'BNROM/NINA-001';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % MAPPER34_PRG_BANK_SIZE !== 0) {
      throw new Error(
        `BNROM/NINA-001 needs PRG ROM in 32 KiB banks, got ${prgLength} bytes`,
      );
    }
    if (prgLength > MAPPER34_MAX_PRG_SIZE) {
      throw new Error(
        `BNROM/NINA-001 supports at most 128 KiB PRG ROM, got ${prgLength} bytes`,
      );
    }
    this.board = resolveBoard(cartridge);
    if (this.board === 'bnrom') {
      if (!cartridge.hasChrRam && cartridge.chrRom.length !== 8192) {
        throw new Error(
          `BNROM needs 8 KiB of CHR ROM/RAM, got ${cartridge.chrRom.length} bytes`,
        );
      }
      this.chrBanks = 1;
    } else {
      if (!cartridge.hasChrRam) {
        const chrLength = cartridge.chrRom.length;
        if (chrLength === 0 || chrLength % MAPPER34_NINA_CHR_BANK_SIZE !== 0) {
          throw new Error(
            `NINA-001 needs CHR ROM in 4 KiB banks or CHR RAM, got ${chrLength} bytes`,
          );
        }
        if (chrLength > MAPPER34_MAX_CHR_SIZE) {
          throw new Error(
            `NINA-001 supports at most 64 KiB CHR ROM, got ${chrLength} bytes`,
          );
        }
      }
      this.chrBanks = cartridge.hasChrRam
        ? Math.max(1, Math.floor(cartridge.chrRam.length / MAPPER34_NINA_CHR_BANK_SIZE))
        : cartridge.chrRom.length / MAPPER34_NINA_CHR_BANK_SIZE;
    }
    this.prgBanks = prgLength / MAPPER34_PRG_BANK_SIZE;
    this.reset();
  }

  reset() {
    this.prgBank = 0;
    this.chrBank0 = 0;
    this.chrBank1 = 0;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  cpuRead(address) {
    if (address >= 0x8000) {
      const bank = this.prgBank % this.prgBanks;
      return this.cartridge.prgRom[bank * MAPPER34_PRG_BANK_SIZE + (address - 0x8000)];
    }
    if (this.board === 'nina001' && address >= 0x6000 && address < 0x8000) {
      return this.readPrgRam(address - 0x6000);
    }
    return this.openBusByte();
  }

  cpuWrite(address, value) {
    value &= 0xff;
    if (address >= 0x8000) {
      if (this.board !== 'bnrom') return;
      // BNROM: AND-type bus conflict with the currently mapped PRG ROM byte.
      const effective = value & this.cpuRead(address);
      this.prgBank = effective & 0x03;
      return;
    }
    if (this.board !== 'nina001' || address < 0x6000) return;
    // NINA-001 registers sit on top of PRG RAM: the write always reaches RAM.
    this.writePrgRam(address - 0x6000, value);
    if (address === NINA001_REG_PRG) this.prgBank = value & 0x03;
    else if (address === NINA001_REG_CHR0) this.chrBank0 = value & 0x0f;
    else if (address === NINA001_REG_CHR1) this.chrBank1 = value & 0x0f;
  }

  ppuAddressOffset(address) {
    if (this.board === 'bnrom') return address;
    const bank = ((address < 0x1000 ? this.chrBank0 : this.chrBank1) % this.chrBanks);
    return bank * MAPPER34_NINA_CHR_BANK_SIZE + (address & 0x0fff);
  }

  ppuRead(address) {
    address &= 0x1fff;
    const offset = this.ppuAddressOffset(address);
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const offset = this.ppuAddressOffset(address);
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      version: 1,
      board: this.board,
      prgBank: this.prgBank,
      chrBank0: this.chrBank0,
      chrBank1: this.chrBank1,
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    this.prgBank = (state.prgBank ?? 0) % this.prgBanks;
    if (this.board === 'nina001') {
      this.chrBank0 = (state.chrBank0 ?? 0) & 0x0f;
      this.chrBank1 = (state.chrBank1 ?? 0) & 0x0f;
    } else {
      this.chrBank0 = 0;
      this.chrBank1 = 0;
    }
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(34, Mapper34);
