/**
 * PolyCore – NES mappers 64 and 158 (Tengen RAMBO-1 / 800032 / 800037).
 *
 * RAMBO-1 is Tengen's improved MMC3-like ASIC with 3 switchable 8 KiB PRG
 * windows plus the last 8 KiB bank fixed at $E000, and three switched CHR
 * halves (one 1 KiB mode and two 2 KiB modes).
 *
 * Registers decode with mask $E001 (even/odd pairs in each 8 KiB block):
 * - $8000 even: bank select
 *     bits 3-0: register index R0-R9 or RF (15) for the next $8001 write
 *     bit 5:    K, full 1 KiB CHR mode (R8/R9 used at $0400/$0C00)
 *     bit 6:    P, swap R6 and RF between $8000 and $C000
 *     bit 7:    C, invert the two 4 KiB CHR halves
 * - $8001 odd: bank data (full 8 bits) for the selected register
 *     R0/R1: 2 KiB CHR banks (or 1 KiB at $0000/$0800 in K=1 mode)
 *     R2-R5: 1 KiB CHR banks at $1000-$1FFF (or $0000-$0FFF when C=1)
 *     R6/R7/RF: 8 KiB PRG banks at $8000/$A000/$C000 (R6/RF swapped by P)
 *     R8/R9: extra 1 KiB CHR banks at $0400/$0C00 in K=1 mode
 * - $A000 even: nametable arrangement, bit 0 (0 vertical, 1 horizontal).
 *   Mapper 158 ignores this register; its CHR A17 pin drives CIRAM A10.
 * - $A001 odd: nothing.
 * - $C000 even: IRQ latch.
 * - $C001 odd: bit 0 selects IRQ mode (0 scanline/A12, 1 CPU cycle), clears
 *   the counter, requests a reload and resets the 2-bit/four-stage CPU
 *   prescaler to 0.
 * - $E000 even: disable IRQ and acknowledge/cancel a pending output.
 * - $E001 odd: enable IRQ without acknowledging a pending output.
 *
 * IRQ counter operation (NESdev RAMBO-1):
 * - On a reload requested by $C001, the counter is loaded with the latch
 *   value ORed with 1 when the latch is non-zero (the documented "odd kick").
 * - Otherwise a zero counter reloads the latch without firing; a non-zero
 *   counter decrements.
 * - When the counter reaches zero while enabled, the IRQ asserts after four
 *   CPU cycles (`RAMBO1_IRQ_DELAY`). The scanline mode uses the documented
 *   16-M2-low filter: each CPU cycle (M2 falling edge) with PPU A12 low
 *   increments a 4-bit counter up to 16; a cycle with A12 high clocks the
 *   IRQ counter only when that filter reached 16 and then resets it to 0.
 *   The CPU cycle mode clocks every fourth CPU cycle (`advanceCpuCycles`),
 *   i.e. through the four-stage prescaler reset by $C001.
 * - No PRG RAM is present on RAMBO-1; $6000-$7FFF reads open bus.
 *
 * Mapper 158 (Tengen 800037, Alien Syndrome) is the same ASIC with CHR A17
 * wired to CIRAM A10 instead of CHR ROM A17. It has 2 KiB internal CIRAM
 * nametable RAM; the nametable page for PPU $2000-$2FFF / $3000-$3EFF is
 * bit 7 of the CHR bank register selected for the corresponding 1 KiB PPU
 * slot (after K and C), and CHR ROM sees bank bits 0-6 only. The board has
 * at most 128 KiB PRG ROM, so PRG bank bits are limited to 0-3 on mapper 158.
 *
 * Mapper 64 mirroring follows MMC3/Mesen/MAME register convention (0 vertical,
 * 1 horizontal); the NESdev page's A10/A11 wording is ambiguous.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const RAMBO1_IRQ_DELAY = 4;
export const RAMBO1_PRESCALER_MASK = 0x03;

const PRG_BANK_SIZE = 0x2000;
const CHR_BANK_SIZE = 0x0400;

const MIRRORING_MODES = Object.freeze(['vertical', 'horizontal']);

export class Mapper64 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.variant = cartridge.mapperId;
    this.isMapper158 = cartridge.mapperId === 158;
    this.name = 'Tengen RAMBO-1';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % PRG_BANK_SIZE !== 0) {
      throw new Error(`${this.name} needs PRG ROM in 8 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength === 0 || chrLength % CHR_BANK_SIZE !== 0) {
        throw new Error(
          `${this.name} needs CHR ROM in 1 KiB banks or CHR RAM, got ${chrLength} bytes`,
        );
      }
    }
    this.prgBanks = prgLength / PRG_BANK_SIZE;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / CHR_BANK_SIZE))
      : cartridge.chrRom.length / CHR_BANK_SIZE;
    this.ciram = new Uint8Array(0x800);
    if (this.isMapper158) {
      // Mapper 158 overrides nametable accesses: CHR A17 drives CIRAM A10.
      this.ppuReadNametable = (address) => this.readCiram(address);
      this.ppuWriteNametable = (address, value) => this.writeCiram(address, value);
    }
    this.reset();
  }

  reset() {
    this.bankSelect = 0;
    this.bankRegs = new Uint8Array(16);
    this.mirroringLatch = 0;
    this.irqLatch = 0;
    this.irqCounter = 0;
    this.irqReload = false;
    this.irqEnabled = false;
    this.irqPending = false;
    this.irqMode = false; // false = scanline/A12, true = CPU cycle
    this.irqPrescaler = 0; // 2-bit / four-stage divider
    this.irqDelay = 0; // CPU cycles until a fired IRQ reaches the line
    this.lastA12 = 0;
    this.m2Filter = 0; // 16-M2-low scanline filter counter (0..16)
    this.ciram.fill(0);
    const initialMirroring = this.cartridge.mirroring === 'horizontal' ? 'horizontal' : 'vertical';
    this.restoreMirroring(initialMirroring);
  }

  get irqLine() {
    return this.irqPending;
  }

  openBusByte() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  // --- CPU memory -----------------------------------------------------------

  cpuRead(address) {
    address &= 0xffff;
    if (address >= 0x6000 && address < 0x8000) return this.openBusByte();
    if (address < 0x8000) return this.openBusByte();
    const bank = this.prgBankFor(address);
    return this.cartridge.prgRom[bank * PRG_BANK_SIZE + (address & 0x1fff)];
  }

  prgBankFor(address) {
    const last = this.prgBanks - 1;
    const swap = (this.bankSelect & 0x40) !== 0;
    let raw;
    if (address < 0xa000) raw = swap ? this.bankRegs[15] : this.bankRegs[6];
    else if (address < 0xc000) raw = this.bankRegs[7];
    else if (address < 0xe000) raw = swap ? this.bankRegs[6] : this.bankRegs[15];
    else return last;
    // 800037 boards only wire PRG A13-A16 (16 banks / 128 KiB).
    const masked = this.isMapper158 ? raw & 0x0f : raw;
    return masked % this.prgBanks;
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address < 0x8000) return; // no PRG RAM / no registers below $8000
    const odd = (address & 1) !== 0;
    switch (address & 0xe000) {
      case 0x8000:
        if (!odd) {
          this.bankSelect = value;
        } else {
          const index = this.bankSelect & 0x0f;
          if (
            index <= 5 ||
            index === 6 ||
            index === 7 ||
            index === 8 ||
            index === 9 ||
            index === 15
          ) {
            this.bankRegs[index] = value;
          }
        }
        break;
      case 0xa000:
        if (!odd) {
          this.mirroringLatch = value & 0x01;
          // Mapper 158 leaves $A000 disconnected; CHR A17 drives CIRAM A10.
          if (!this.isMapper158) {
            this.setMirroring(MIRRORING_MODES[this.mirroringLatch]);
          }
        }
        break;
      case 0xc000:
        if (!odd) {
          this.irqLatch = value;
        } else {
          this.irqMode = (value & 0x01) !== 0;
          this.irqCounter = 0;
          this.irqReload = true;
          this.irqPrescaler = 0;
        }
        break;
      case 0xe000:
        if (!odd) {
          // Disable and acknowledge/cancel any pending or delayed IRQ.
          this.irqEnabled = false;
          this.irqPending = false;
          this.irqDelay = 0;
        } else {
          // Enable without acknowledging an already pending IRQ.
          this.irqEnabled = true;
        }
        break;
      default:
        break;
    }
  }

  // --- CHR memory -----------------------------------------------------------

  /**
   * Raw CHR bank register value selected for one PPU 1 KiB window (0..7),
   * including the K/C mode bits and the register's bit 7 (mapper 158 page).
   */
  chrRawForWindow(window) {
    const w = window & 7;
    const inverted = (this.bankSelect & 0x80) !== 0;
    const k = (this.bankSelect & 0x20) !== 0;
    const slot = inverted ? w ^ 4 : w;
    let reg;
    if (slot < 4) {
      if (k) reg = [0, 8, 1, 9][slot];
      else reg = slot < 2 ? 0 : 1;
    } else {
      reg = 2 + (slot - 4);
    }
    return this.bankRegs[reg];
  }

  chrBankValueForWindow(window) {
    const w = window & 7;
    const inverted = (this.bankSelect & 0x80) !== 0;
    const k = (this.bankSelect & 0x20) !== 0;
    const raw = this.chrRawForWindow(w);
    if (k) return raw;
    // 2 KiB banks ignore the register's low bit and pass PPU A10 through.
    const slot = inverted ? w ^ 4 : w;
    if (slot < 4) return (raw & 0xfe) | (slot & 1);
    return raw;
  }

  chrBankFor(address) {
    const window = (address & 0x1fff) >> 10;
    let value = this.chrBankValueForWindow(window);
    if (this.isMapper158) {
      // CHR A17 is routed to CIRAM A10, so CHR ROM sees bank bits 0-6.
      value &= 0x7f;
    }
    return value % this.chrBanks;
  }

  clockA12(address) {
    // Only the A12 level is tracked here; the actual scanline clock happens
    // in advanceCpuCycles() through the 16-M2-low filter.
    this.lastA12 = (address & 0x1000) !== 0 ? 1 : 0;
  }

  ppuRead(address) {
    address &= 0x1fff;
    this.clockA12(address);
    const bank = this.chrBankFor(address);
    const offset = bank * CHR_BANK_SIZE + (address & 0x3ff);
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * CHR_BANK_SIZE + (address & 0x3ff);
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  // --- Mapper 158 nametables -------------------------------------------------

  /** PPU 1 KiB pattern slot corresponding to a nametable/attribute address. */
  nametableSlotFor(address) {
    const offset = address & 0x0fff;
    const a12 = (address & 0x1000) !== 0 ? 4 : 0;
    return a12 | ((offset >> 10) & 3);
  }

  /** CIRAM page (0/1) selected by bit 7 of the CHR register for this address. */
  nametablePageFor(address) {
    const slot = this.nametableSlotFor(address);
    return (this.chrRawForWindow(slot) >> 7) & 1;
  }

  readCiram(address) {
    const page = this.nametablePageFor(address);
    return this.ciram[(page << 10) | (address & 0x3ff)];
  }

  writeCiram(address, value) {
    const page = this.nametablePageFor(address);
    this.ciram[(page << 10) | (address & 0x3ff)] = value & 0xff;
  }

  // --- IRQ ------------------------------------------------------------------

  /**
   * Clock the 8-bit IRQ counter. Called once per scanline A12 rise (mode 0)
   * or once per prescaled CPU tick (mode 1).
   */
  clockIrqCounter() {
    if (this.irqReload) {
      this.irqReload = false;
      const latch = this.irqLatch;
      this.irqCounter = latch !== 0 ? (latch | 1) & 0xff : 0;
    } else if (this.irqCounter === 0) {
      this.irqCounter = this.irqLatch;
      return;
    } else {
      this.irqCounter = (this.irqCounter - 1) & 0xff;
    }
    if (this.irqCounter === 0 && this.irqEnabled) {
      this.irqDelay = RAMBO1_IRQ_DELAY;
    }
  }

  /** Advance CPU-cycle timers (cycle-mode prescaler and IRQ output delay). */
  advanceCpuCycles(cycles) {
    if (!(cycles > 0)) return;
    const steps = Math.trunc(cycles);
    for (let i = 0; i < steps; i++) {
      if (this.irqDelay > 0) {
        this.irqDelay -= 1;
        if (this.irqDelay === 0 && this.irqEnabled) this.irqPending = true;
      }
      if (this.irqMode) {
        this.irqPrescaler = (this.irqPrescaler + 1) & RAMBO1_PRESCALER_MASK;
        if (this.irqPrescaler === 0) this.clockIrqCounter();
      } else if (this.lastA12 === 1) {
        if (this.m2Filter >= 16) this.clockIrqCounter();
        this.m2Filter = 0;
      } else if (this.m2Filter < 16) {
        this.m2Filter += 1;
      }
    }
  }

  // --- save states ----------------------------------------------------------

  saveState() {
    const state = {
      variant: this.variant,
      bankSelect: this.bankSelect,
      bankRegs: Array.from(this.bankRegs),
      mirroring: this.mirroring,
      mirroringLatch: this.mirroringLatch,
      irqLatch: this.irqLatch,
      irqCounter: this.irqCounter,
      irqReload: this.irqReload,
      irqEnabled: this.irqEnabled,
      irqPending: this.irqPending,
      irqMode: this.irqMode,
      irqPrescaler: this.irqPrescaler,
      irqDelay: this.irqDelay,
      lastA12: this.lastA12,
      m2Filter: this.m2Filter,
    };
    if (this.isMapper158) state.ciram = Array.from(this.ciram);
    return state;
  }

  loadState(state) {
    if (!state) return;
    this.bankSelect = state.bankSelect ?? 0;
    if (Array.isArray(state.bankRegs)) {
      this.bankRegs.fill(0);
      const count = Math.min(state.bankRegs.length, this.bankRegs.length);
      for (let i = 0; i < count; i++) this.bankRegs[i] = state.bankRegs[i] & 0xff;
    }
    this.mirroringLatch = (state.mirroringLatch ?? 0) & 1;
    this.irqLatch = state.irqLatch ?? 0;
    this.irqCounter = state.irqCounter ?? 0;
    this.irqReload = !!state.irqReload;
    this.irqEnabled = !!state.irqEnabled;
    this.irqPending = !!state.irqPending;
    this.irqMode = !!state.irqMode;
    this.irqPrescaler = (state.irqPrescaler ?? 0) & RAMBO1_PRESCALER_MASK;
    this.irqDelay = state.irqDelay ?? 0;
    this.lastA12 = state.lastA12 ?? 0;
    this.m2Filter = Math.max(0, Math.min(16, state.m2Filter ?? 0));
    if (this.isMapper158) {
      this.ciram.fill(0);
      if (Array.isArray(state.ciram)) {
        const count = Math.min(state.ciram.length, this.ciram.length);
        for (let i = 0; i < count; i++) this.ciram[i] = state.ciram[i] & 0xff;
      }
    }
    this.restoreMirroring(
      this.isMapper158
        ? this.cartridge.mirroring === 'horizontal'
          ? 'horizontal'
          : 'vertical'
        : state.mirroring ?? this.cartridge.mirroring ?? 'vertical',
    );
  }
}

registerMapper(64, Mapper64);
registerMapper(158, Mapper64);
