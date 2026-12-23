/**
 * PolyCore – NES iNES mapper 206 (Namco 118 / DxROM / Tengen MIMIC-1).
 *
 * Pre-MMC3 Namco ASIC:
 * - CPU $8000-$9FFF: 8 KiB PRG bank selected by bank register 6.
 * - CPU $A000-$BFFF: 8 KiB PRG bank selected by bank register 7.
 * - CPU $C000-$FFFF: last 16 KiB PRG ROM fixed.
 * - NES 2.0 submapper 1 (Namcot 3407/3417/3451 PCBs): unbanked 32 KiB PRG
 *   (the two 8 KiB PRG bank registers are ignored).
 * - CHR: 2 KiB banks selected by registers 0/1 at PPU $0000/$0800, and four
 *   1 KiB banks selected by registers 2-5 at $1000-$1FFF (64 KiB CHR ROM max;
 *   CHR RAM is accepted as unbanked 8 KiB).
 * - Registers use mask $E001: even $8000-$9FFE selects the bank register
 *   (low 3 bits); odd $8001-$9FFF writes the bank data:
 *     bits 5-1 for CHR registers 0/1 (2 KiB banks),
 *     bits 5-0 for CHR registers 2-5 (1 KiB banks),
 *     bits 3-0 for PRG registers 6/7 (8 KiB banks).
 * - No IRQ and no mirroring register (fixed header H/V/four-screen).
 * - PRG RAM is absent on standard boards (reads return open bus). The
 *   Magical Puzzle Popils prototype has 8 KiB battery-backed PRG RAM; RAM is
 *   available when the header declares battery or NES 2.0 PRG RAM.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER206_PRG_BANK_SIZE = 8192;
export const MAPPER206_MAX_PRG_SIZE = 0x20000; // 128 KiB
export const MAPPER206_MAX_CHR_SIZE = 0x10000; // 64 KiB

export class Mapper206 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Namco 118 (DxROM)';
    const isNes2 = cartridge.format === 'NES 2.0';
    this.submapper = isNes2 ? (cartridge.submapper ?? 0) : 0;
    this.unbankedPrg = this.submapper === 1;
    const prgLength = cartridge.prgRom.length;
    if (
      prgLength === 0 ||
      prgLength % MAPPER206_PRG_BANK_SIZE !== 0 ||
      prgLength > MAPPER206_MAX_PRG_SIZE
    ) {
      throw new Error(
        `Namco 118 (DxROM) needs PRG ROM in 8 KiB banks up to 128 KiB, got ${prgLength} bytes`,
      );
    }
    if (this.unbankedPrg && prgLength < 0x8000) {
      throw new Error(
        `Namco 118 (DxROM) submapper 1 needs unbanked 32 KiB PRG ROM, got ${prgLength} bytes`,
      );
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (
        chrLength === 0 ||
        chrLength % 1024 !== 0 ||
        chrLength > MAPPER206_MAX_CHR_SIZE
      ) {
        throw new Error(
          `Namco 118 (DxROM) needs CHR ROM in 1 KiB banks up to 64 KiB or CHR RAM, got ${chrLength} bytes`,
        );
      }
    }
    this.prgBanks = prgLength / MAPPER206_PRG_BANK_SIZE;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 1024))
      : cartridge.chrRom.length / 1024;
    const headerPrgRam = Number(cartridge.header?.prgRamSize) || 0;
    this.prgRamEnabled = headerPrgRam > 0 || cartridge.battery === true;
    this.reset();
  }

  reset() {
    this.bankSelect = 0;
    this.bankRegs = new Uint8Array(8);
    this.restoreMirroring(this.cartridge.mirroring);
  }

  cpuRead(address) {
    address &= 0xffff;
    if (address >= 0x6000 && address < 0x8000) {
      if (this.prgRamEnabled) return this.readPrgRam(address - 0x6000);
      return this.openBusByte();
    }
    if (address < 0x8000) return this.openBusByte();
    const prg = this.cartridge.prgRom;
    if (this.unbankedPrg) {
      return prg[(address - 0x8000) % prg.length];
    }
    if (address < 0xa000) {
      const bank = (this.bankRegs[6] & 0x0f) % this.prgBanks;
      return prg[bank * MAPPER206_PRG_BANK_SIZE + (address & 0x1fff)];
    }
    if (address < 0xc000) {
      const bank = (this.bankRegs[7] & 0x0f) % this.prgBanks;
      return prg[bank * MAPPER206_PRG_BANK_SIZE + (address & 0x1fff)];
    }
    const fixedOffset = prg.length - 0x4000 + (address - 0xc000);
    return prg[fixedOffset];
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      if (this.prgRamEnabled) this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address < 0x8000) return;
    if ((address & 0xe001) === 0x8000) {
      this.bankSelect = value & 0x07;
    } else if ((address & 0xe001) === 0x8001) {
      this.bankRegs[this.bankSelect & 0x07] = value;
    }
  }

  chrByte(address) {
    address &= 0x1fff;
    const chr = this.cartridge.chrRom;
    if (address < 0x0800) {
      const bank2k = (this.bankRegs[0] & 0x3e) >> 1;
      const offset = ((bank2k * 2) % this.chrBanks) * 1024 + (address & 0x07ff);
      return chr[offset % chr.length];
    }
    if (address < 0x1000) {
      const bank2k = (this.bankRegs[1] & 0x3e) >> 1;
      const offset = ((bank2k * 2) % this.chrBanks) * 1024 + (address - 0x0800);
      return chr[offset % chr.length];
    }
    const reg = 2 + ((address - 0x1000) >> 10);
    const bank1k = (this.bankRegs[reg] & 0x3f) % this.chrBanks;
    return chr[(bank1k * 1024 + (address & 0x03ff)) % chr.length];
  }

  ppuRead(address) {
    address &= 0x1fff;
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[address % this.cartridge.chrRam.length];
    }
    return this.chrByte(address);
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    this.cartridge.chrRam[address % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      version: 1,
      bankSelect: this.bankSelect,
      bankRegs: Array.from(this.bankRegs),
      mirroring: this.mirroring,
    };
  }

  loadState(state) {
    if (!state) return;
    this.bankSelect = (state.bankSelect ?? 0) & 0x07;
    this.bankRegs.fill(0);
    if (Array.isArray(state.bankRegs)) {
      for (let i = 0; i < this.bankRegs.length; i++) {
        this.bankRegs[i] = (state.bankRegs[i] ?? 0) & 0xff;
      }
    }
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(206, Mapper206);
