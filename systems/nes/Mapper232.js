/**
 * PolyCore – NES mapper 232 (Camerica/Codemasters Quattro, BF9096).
 *
 * PRG ROM banking (16 KiB pages, 64 KiB outer blocks):
 * - CPU $8000-$BFFF: write selects the 64 KiB PRG block from bits 3-4:
 *   bit 3 = block bit 0, bit 4 = block bit 1 (`(value >> 3) & 3`).
 * - CPU $C000-$FFFF: write selects the 16 KiB page from bits 0-1. That page
 *   is mapped at $8000-$BFFF; page 3 of the selected block stays fixed at
 *   $C000-$FFFF.
 * - NES 2.0 submapper 1 (Aladdin Deck Enhancer / ALGQV11) swaps the two
 *   outer-block bits. Plain iNES and submapper 0 use the normal BF9096 order.
 * - Supported PRG sizes: 64..256 KiB in 16 KiB banks (4-bit bank index wraps
 *   modulo the actual bank count for smaller ROMs). No PRG RAM/PRG-ROM at
 *   $6000-$7FFF; no bus conflicts; no IRQ and no expansion audio.
 *
 * CHR: fixed 8 KiB CHR RAM (Quattro hardware). CHR ROM is accepted read-only
 * for convenience and mapped unchanged across the 8 KiB window.
 *
 * Mirroring is fixed by the cartridge wiring; there is no mirroring register.
 *
 * License/lockout block (CIC stun control):
 * - Writes to $E000-$FFFF also drive the Camerica CIC stun latch. The latch
 *   is the inverse of CPU A0 at the write address (even address -> 1, odd
 *   address -> 0). Quattro software toggles it around $E000/$E001 (or
 *   $FFF0/$FFF1) to operate the lockout-defeat circuit. The latch is exposed
 *   as `cicStunLatch` (alias `licenseLatch`) and stored in save states.
 * - Writes in $E000-$FFFF still update the 16 KiB page register because that
 *   register covers all of $C000-$FFFF.
 *
 * Save states contain prgBlock, prgPage, mirroring and cicStunLatch.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const QUATTRO_PRG_PAGE_SIZE = 16384;
export const QUATTRO_PRG_BLOCK_SIZE = 65536;
export const QUATTRO_MAX_PRG_SIZE = 262144;

export class Mapper232 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Codemasters Quattro';
    const prgLength = cartridge.prgRom.length;
    if (prgLength < QUATTRO_PRG_BLOCK_SIZE || prgLength % QUATTRO_PRG_PAGE_SIZE !== 0) {
      throw new Error(
        `Codemasters Quattro needs at least 64 KiB PRG ROM in 16 KiB banks, got ${prgLength} bytes`,
      );
    }
    if (prgLength > QUATTRO_MAX_PRG_SIZE) {
      throw new Error(
        `Codemasters Quattro supports at most 256 KiB PRG ROM, got ${prgLength} bytes`,
      );
    }
    if (!cartridge.hasChrRam && cartridge.chrRom.length === 0) {
      throw new Error('Codemasters Quattro needs 8 KiB CHR RAM or CHR ROM');
    }
    this.prgBanks = prgLength / QUATTRO_PRG_PAGE_SIZE;
    this.prgBlocks = this.prgBanks / 4;
    this.submapper = cartridge.submapper ?? 0;
    this.isAladdin = this.submapper === 1;
    this.busConflicts = false;
    this.reset();
  }

  reset() {
    this.prgBlock = 0;
    this.prgPage = 0;
    this.cicStunLatch = 0;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  /** Alias for the Camerica lockout/license latch at $E000-$FFFF. */
  get licenseLatch() {
    return this.cicStunLatch;
  }

  /** Decode the 2-bit outer block value, applying the Aladdin bit swap. */
  decodeOuterBlock(value) {
    const raw = (value >> 3) & 0x03;
    if (this.isAladdin) return ((raw & 1) << 1) | ((raw >> 1) & 1);
    return raw;
  }

  prgBankFor(address) {
    if (address < 0x8000) return null;
    if (address < 0xc000) {
      return (this.prgBlock * 4 + this.prgPage) % this.prgBanks;
    }
    return (this.prgBlock * 4 + 3) % this.prgBanks;
  }

  cpuRead(address) {
    if (address < 0x8000) return this.openBusByte();
    const bank = this.prgBankFor(address);
    return this.cartridge.prgRom[bank * QUATTRO_PRG_PAGE_SIZE + (address & 0x3fff)];
  }

  cpuWrite(address, value) {
    if (address < 0x8000) return;
    value &= 0xff;
    if (address < 0xc000) {
      this.prgBlock = this.decodeOuterBlock(value);
      return;
    }
    this.prgPage = value & 0x03;
    if (address >= 0xe000) {
      // CIC stun / license latch is the inverse of CPU A0 on the write.
      this.cicStunLatch = (address & 1) === 0 ? 1 : 0;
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
      prgBlock: this.prgBlock,
      prgPage: this.prgPage,
      cicStunLatch: this.cicStunLatch,
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    this.prgBlock = (state.prgBlock ?? 0) & 0x03;
    this.prgPage = (state.prgPage ?? 0) & 0x03;
    if (state.cicStunLatch !== undefined) {
      this.cicStunLatch = state.cicStunLatch ? 1 : 0;
    } else if (state.licenseLatch !== undefined) {
      this.cicStunLatch = state.licenseLatch ? 1 : 0;
    } else {
      this.cicStunLatch = 0;
    }
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(232, Mapper232);
