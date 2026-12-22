/**
 * PolyCore – NES mapper 4 (MMC3 / TxROM).
 *
 * - $8000: bank select (bits 0-2 register, bit 6 PRG mode, bit 7 CHR A12
 *   inversion); $8001: bank data for the selected register.
 * - R0/R1 select 2 KiB CHR banks, R2-R5 four 1 KiB CHR banks (arrangement
 *   depends on the CHR inversion bit).
 * - R6/R7 select switchable 8 KiB PRG banks; two more banks are fixed to the
 *   last and second-to-last 8 KiB bank.
 * - $A000: mirroring (0 vertical, 1 horizontal); $A001: PRG RAM protect
 *   (not modelled: PRG RAM is always enabled and writable).
 * - $C000 IRQ latch, $C001 IRQ reload flag, $E000 disable + acknowledge,
 *   $E001 enable + acknowledge. The scanline counter is clocked on every
 *   rising edge of PPU address line A12 seen during pattern-table fetches.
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
    this.name = 'MMC3';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 8192 !== 0) {
      throw new Error(`MMC3 needs PRG ROM in 8 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % 1024 !== 0)) {
      throw new Error(`MMC3 needs CHR ROM in 1 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgBanks = prgLength / 8192;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 1024))
      : cartridge.chrRom.length / 1024;
    this.fourScreen = cartridge.mirroring === 'four';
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
    this.restoreMirroring(this.fourScreen ? 'four' : this.cartridge.mirroring);
  }

  get irqLine() {
    return this.irqPending;
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) return this.readPrgRam(address - 0x6000);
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
      this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address < 0x8000) return;
    const even = (address & 1) === 0;
    switch (address & 0xe000) {
      case 0x8000:
        if (even) this.bankSelect = value;
        else this.bankRegs[this.bankSelect & 7] = value;
        break;
      case 0xa000:
        if (even) {
          if (!this.fourScreen) this.setMirroring((value & 1) !== 0 ? 'horizontal' : 'vertical');
        }
        // $A001 PRG RAM protect: not modelled.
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
    return {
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
  }

  loadState(state) {
    if (!state) return;
    this.bankSelect = state.bankSelect;
    this.bankRegs.set(state.bankRegs);
    this.irqLatch = state.irqLatch;
    this.irqCounter = state.irqCounter;
    this.irqReload = state.irqReload;
    this.irqEnabled = state.irqEnabled;
    this.irqPending = state.irqPending;
    this.lastA12 = state.lastA12 ?? 0;
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(4, Mapper4);
