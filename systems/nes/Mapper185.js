/**
 * PolyCore – NES iNES mapper 185 (CNROM with CHR-ROM copy protection).
 *
 * - PRG ROM: 32 KiB fixed at $8000-$FFFF; no PRG RAM.
 * - CHR ROM: 8 KiB fixed window at PPU $0000-$1FFF; writes are ignored.
 * - Register latch at $8000-$FFFF with AND-type bus conflicts (the latch gets
 *   the written byte ANDed with the PRG ROM byte at the write address). Only
 *   latch bits 0-1 (CS1/CS2) matter for protection.
 * - NES 2.0 submapper 4/5/6/7 enables CHR ROM only while latch bits 0-1 hold
 *   the value 0/1/2/3. Otherwise CHR reads return PPU open bus.
 * - Submapper 0 (iNES) uses the documented heuristic: the first two CHR/PPU
 *   reads after reset return $FF, then CHR ROM stays enabled.
 * - Fixed header mirroring, no IRQ, no expansion audio.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER185_PRG_SIZE = 32768;
export const MAPPER185_CHR_SIZE = 8192;

export class Mapper185 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    const isNes2 = cartridge.format === 'NES 2.0';
    this.submapper = isNes2 ? (cartridge.submapper ?? 0) : 0;
    this.name =
      this.submapper >= 4 && this.submapper <= 7
        ? `CNROM copy protection (185.${this.submapper})`
        : 'CNROM copy protection';
    if (cartridge.prgRom.length !== MAPPER185_PRG_SIZE) {
      throw new Error(
        `CNROM copy protection (mapper 185) needs exactly 32 KiB PRG ROM, got ${cartridge.prgRom.length} bytes`,
      );
    }
    if (cartridge.hasChrRam || cartridge.chrRom.length !== MAPPER185_CHR_SIZE) {
      throw new Error(
        `CNROM copy protection (mapper 185) needs exactly 8 KiB CHR ROM, got ${cartridge.hasChrRam ? 'CHR RAM' : `${cartridge.chrRom.length} bytes`}`,
      );
    }
    this.reset();
  }

  reset() {
    this.latch = 0;
    this.chrReadCount = 0;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  /** True when CHR-ROM reads are currently enabled. */
  get chrEnabled() {
    if (this.submapper >= 4 && this.submapper <= 7) {
      return (this.latch & 0x03) === this.submapper - 4;
    }
    return this.chrReadCount >= 2;
  }

  cpuRead(address) {
    address &= 0xffff;
    if (address >= 0x8000) return this.cartridge.prgRom[address - 0x8000];
    return this.openBusByte();
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    if (address < 0x8000) return;
    const romByte = this.cartridge.prgRom[address - 0x8000];
    const effective = (value & 0xff) & romByte;
    this.latch = effective & 0x0f;
  }

  ppuOpenBus() {
    if (this.ppu && typeof this.ppu.openBus === 'number') return this.ppu.openBus & 0xff;
    return this.openBusByte();
  }

  ppuRead(address) {
    address &= 0x1fff;
    if (this.submapper === 0) {
      if (this.chrReadCount < 2) {
        this.chrReadCount += 1;
        return 0xff;
      }
      return this.cartridge.chrRom[address];
    }
    if (!this.chrEnabled) return this.ppuOpenBus();
    return this.cartridge.chrRom[address];
  }

  ppuWrite() {
    // CHR ROM only.
  }

  saveState() {
    return {
      version: 1,
      latch: this.latch,
      chrReadCount: this.chrReadCount,
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    this.latch = (state.latch ?? 0) & 0x0f;
    this.chrReadCount = (state.chrReadCount ?? 0) & 0x03;
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(185, Mapper185);
