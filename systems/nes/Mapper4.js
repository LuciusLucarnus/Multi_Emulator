/**
 * PolyCore – NES mapper 4 (MMC3 / MMC6 / TxROM / HxROM).
 *
 * - $8000: bank select (bits 0-2 register, bit 6 PRG mode, bit 7 CHR A12
 *   inversion); $8001: bank data for the selected register.
 * - R0/R1 select 2 KiB CHR banks, R2-R5 four 1 KiB CHR banks (arrangement
 *   depends on the CHR inversion bit).
 * - R6/R7 select switchable 8 KiB PRG banks; two more banks are fixed to the
 *   last and second-to-last 8 KiB bank.
 * - $A000: mirroring (0 vertical, 1 horizontal); $A001: PRG RAM protect
 *   (not modelled for plain MMC3: PRG RAM is always enabled and writable).
 * - $C000 IRQ latch, $C001 IRQ reload flag, $E000 disable + acknowledge,
 *   $E001 enable + acknowledge. The scanline counter is clocked on every
 *   rising edge of PPU address line A12 seen during pattern-table fetches.
 *
 * MMC6 (NES 2.0 mapper 4 submapper 1) shares the MMC3 banking, mirroring and
 * IRQ registers with a different PRG-RAM scheme:
 * - Internal 1 KiB PRG RAM mirrored four times over $7000-$7FFF (two 512-byte
 *   banks: $7000-$71FF / $7400-$75FF / $7800-$79FF / $7C00-$7DFF use bank 0,
 *   $7200-$73FF / $7600-$77FF / $7A00-$7BFF / $7E00-$7FFF use bank 1).
 *   $6000-$6FFF is not implemented and reads CPU open bus.
 * - $8000 bit 5 enables the PRG RAM (0 = disabled, reads open bus). While
 *   disabled, $A001 is held at 0 and writes to it are ignored.
 * - $A001 bits 7-4 = HhLl: bit 5/4 enable reading/writing bank 0, bit 7/6
 *   enable reading/writing bank 1. If neither bank is readable the whole
 *   $7000-$7FFF range reads open bus; if only the other bank is readable a
 *   disabled bank reads back 0. Writes require both read and write enable.
 * - Detection is unambiguous only for NES 2.0 submapper 4:1; plain iNES and
 *   other mapper-4 submappers keep the MMC3 behavior and name.
 *
 * The secondary-OAM/CPU-cycle accuracy of the real MMC3 counter revision
 * filter is not modelled; every A12 rising edge clocks the counter once.
 * Four-screen cartridges use the PPU's 4 KiB nametable RAM as four independent
 * screens and ignore $A000 mirroring writes.
 */
import { Mapper, registerMapper } from './Mapper.js';

export class Mapper4 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.isMmc6 = cartridge.mapperId === 4 && cartridge.format === 'NES 2.0' && cartridge.submapper === 1;
    this.name = this.isMmc6 ? 'MMC6' : 'MMC3';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 8192 !== 0) {
      throw new Error(`${this.name} needs PRG ROM in 8 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % 1024 !== 0)) {
      throw new Error(`${this.name} needs CHR ROM in 1 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgBanks = prgLength / 8192;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 1024))
      : cartridge.chrRom.length / 1024;
    this.fourScreen = cartridge.mirroring === 'four';
    // MMC6 internal 1 KiB battery-backed PRG RAM. Kept in the mapper state
    // because it is independent of the cartridge's header-declared PRG RAM.
    this.mmc6Ram = this.isMmc6 ? new Uint8Array(1024) : null;
    this.reset();
  }

  reset() {
    this.bankSelect = 0;
    this.bankRegs = new Uint8Array(8);
    this.irqLatch = 0;
    this.irqCounter = 0;
    this.irqReload = false;
    this.irqEnabled = false;
    this.irqPending = false;
    this.lastA12 = 0;
    this.mmc6Protect = 0;
    this.restoreMirroring(this.fourScreen ? 'four' : this.cartridge.mirroring);
  }

  get irqLine() {
    return this.irqPending;
  }

  openBusByte() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  /** True when the MMC6 PRG-RAM enable bit in $8000 bit 5 is set. */
  mmc6RamEnabled() {
    return this.isMmc6 && (this.bankSelect & 0x20) !== 0;
  }

  /** Read one of the two 512-byte MMC6 RAM banks (address = $7000-$7FFF). */
  mmc6Read(address) {
    if (address >= 0x7000 && address < 0x8000) {
      const ram = this.mmc6Ram;
      if (!this.mmc6RamEnabled()) return this.openBusByte();
      const bank = (address >> 9) & 1;
      const readBit = bank === 0 ? 0x20 : 0x80;
      const otherReadBit = bank === 0 ? 0x80 : 0x20;
      if ((this.mmc6Protect & readBit) === 0) {
        // Neither bank readable: open bus. Only the other bank readable: 0.
        return (this.mmc6Protect & otherReadBit) === 0 ? this.openBusByte() : 0;
      }
      return ram[(bank << 9) | (address & 0x1ff)];
    }
    return this.openBusByte();
  }

  /** Write one of the two 512-byte MMC6 RAM banks if enabled. */
  mmc6Write(address, value) {
    if (address < 0x7000 || address >= 0x8000) return;
    if (!this.mmc6RamEnabled()) return;
    const bank = (address >> 9) & 1;
    const readBit = bank === 0 ? 0x20 : 0x80;
    const writeBit = bank === 0 ? 0x10 : 0x40;
    if ((this.mmc6Protect & readBit) === 0 || (this.mmc6Protect & writeBit) === 0) return;
    this.mmc6Ram[(bank << 9) | (address & 0x1ff)] = value & 0xff;
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) {
      if (this.isMmc6) return this.mmc6Read(address);
      return this.readPrgRam(address - 0x6000);
    }
    if (address < 0x8000) return 0;
    return this.cartridge.prgRom[(this.prgBankFor(address) * 0x2000 + (address & 0x1fff)) % this.cartridge.prgRom.length];
  }

  prgBankFor(address) {
    const last = this.prgBanks - 1;
    const secondLast = Math.max(0, last - 1);
    const modeSwap = (this.bankSelect & 0x40) !== 0;
    let bank;
    if (address < 0xa000) bank = modeSwap ? secondLast : this.bankRegs[6];
    else if (address < 0xc000) bank = this.bankRegs[7];
    else if (address < 0xe000) bank = modeSwap ? this.bankRegs[6] : secondLast;
    else bank = last;
    return bank % this.prgBanks;
  }

  cpuWrite(address, value) {
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      if (this.isMmc6) this.mmc6Write(address, value);
      else this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address < 0x8000) return;
    const even = (address & 1) === 0;
    switch (address & 0xe000) {
      case 0x8000:
        if (even) {
          this.bankSelect = value;
          if (this.isMmc6 && (value & 0x20) === 0) this.mmc6Protect = 0;
        } else {
          this.bankRegs[this.bankSelect & 7] = value;
        }
        break;
      case 0xa000:
        if (even) {
          if (!this.fourScreen) this.setMirroring((value & 1) !== 0 ? 'horizontal' : 'vertical');
        } else if (this.isMmc6) {
          // $A001 HhLl xxxx: ignored while PRG RAM is disabled via $8000 bit 5.
          if (this.mmc6RamEnabled()) this.mmc6Protect = value & 0xf0;
        }
        // Plain MMC3 PRG RAM protect is not modelled.
        break;
      case 0xc000:
        if (even) this.irqLatch = value;
        else this.irqReload = true;
        break;
      case 0xe000:
        if (even) {
          this.irqEnabled = false;
          this.irqPending = false;
        } else {
          this.irqEnabled = true;
          this.irqPending = false;
        }
        break;
    }
  }

  /** 1 KiB CHR bank index for a PPU pattern address. */
  chrBankFor(address) {
    const inverted = (this.bankSelect & 0x80) !== 0;
    const r = this.bankRegs;
    let bank;
    if (!inverted) {
      if (address < 0x0800) bank = (r[0] & 0xfe) + (address >> 10);
      else if (address < 0x1000) bank = (r[1] & 0xfe) + ((address - 0x0800) >> 10);
      else bank = r[2 + ((address - 0x1000) >> 10)];
    } else if (address < 0x1000) {
      bank = r[2 + (address >> 10)];
    } else if (address < 0x1800) {
      bank = (r[0] & 0xfe) + ((address - 0x1000) >> 10);
    } else {
      bank = (r[1] & 0xfe) + ((address - 0x1800) >> 10);
    }
    return bank % this.chrBanks;
  }

  clockA12(address) {
    const a12 = (address & 0x1000) !== 0 ? 1 : 0;
    if (a12 && this.lastA12 === 0) this.clockIrqCounter();
    this.lastA12 = a12;
  }

  clockIrqCounter() {
    if (this.irqCounter === 0 || this.irqReload) {
      this.irqCounter = this.irqLatch;
      this.irqReload = false;
    } else {
      this.irqCounter = (this.irqCounter - 1) & 0xff;
    }
    if (this.irqCounter === 0 && this.irqEnabled) this.irqPending = true;
  }

  ppuRead(address) {
    address &= 0x1fff;
    this.clockA12(address);
    const bank = this.chrBankFor(address);
    const offset = bank * 0x400 + (address & 0x3ff);
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * 0x400 + (address & 0x3ff);
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    const state = {
      bankSelect: this.bankSelect,
      bankRegs: Array.from(this.bankRegs),
      mirroring: this.mirroring,
      irqLatch: this.irqLatch,
      irqCounter: this.irqCounter,
      irqReload: this.irqReload,
      irqEnabled: this.irqEnabled,
      irqPending: this.irqPending,
      lastA12: this.lastA12,
    };
    if (this.isMmc6) {
      state.mmc6Protect = this.mmc6Protect;
      state.mmc6Ram = Array.from(this.mmc6Ram);
    }
    return state;
  }

  loadState(state) {
    if (!state) return;
    this.bankSelect = state.bankSelect ?? 0;
    if (state.bankRegs) this.bankRegs.set(state.bankRegs);
    this.irqLatch = state.irqLatch ?? 0;
    this.irqCounter = state.irqCounter ?? 0;
    this.irqReload = state.irqReload ?? false;
    this.irqEnabled = state.irqEnabled ?? false;
    this.irqPending = state.irqPending ?? false;
    this.lastA12 = state.lastA12 ?? 0;
    if (this.isMmc6) {
      this.mmc6Protect = (state.mmc6Protect ?? 0) & 0xf0;
      this.mmc6Ram.fill(0);
      if (Array.isArray(state.mmc6Ram)) {
        const count = Math.min(state.mmc6Ram.length, this.mmc6Ram.length);
        for (let i = 0; i < count; i++) this.mmc6Ram[i] = state.mmc6Ram[i] & 0xff;
      }
    }
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(4, Mapper4);
