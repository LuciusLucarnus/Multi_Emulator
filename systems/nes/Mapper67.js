/**
 * PolyCore – NES mapper 67 (Sunsoft-3, Fantasy Zone II / Mito Koumon II).
 *
 * Clean-room implementation based on the NESdev wiki:
 * - PRG ROM: 16 KiB banks up to 256 KiB. $8000-$BFFF is switchable through
 *   the register at $F800-$FFFF (bits 0-3, bit 4 is an unused latch);
 *   $C000-$FFFF is fixed to the last 16 KiB PRG bank.
 * - CHR ROM/RAM: four 2 KiB windows controlled by registers at $8800-$8FFF,
 *   $9800-$9FFF, $A800-$AFFF and $B800-$BFFF. Only six CHR bank pins exist,
 *   so register bits 7-6 are ignored (bank value masked with $3F). CHR
 *   capacity is at most 128 KiB (64 banks). CHR RAM boards use the same
 *   mapping for reads and writes.
 * - Mirroring: $E800-$EFFF bits 0-1 select vertical (0), horizontal (1),
 *   single-screen lower (2) or single-screen upper (3). The iNES header
 *   mirroring is the reset default; four-screen headers fall back to vertical.
 * - IRQ: a 16-bit down-counter clocked every CPU cycle via
 *   advanceCpuCycles(). $C800-$CFFF is a write-twice register: the first
 *   write loads the high byte, the second write loads the low byte (it
 *   changes the live counter directly, not a reload latch). $D800-$DFFF
 *   bit 4 enables/pauses counting and resets the write toggle; per NESdev it
 *   does NOT acknowledge an IRQ. When the counter wraps $0000 -> $FFFF the
 *   mapper asserts IRQ and pauses itself (irqEnabled = false). Any write to
 *   the low half of a 4 KiB register block (address mask $8800 matching
 *   $8000, i.e. $8000-$87FF, $9000-$97FF, ..., $F000-$F7FF) acknowledges a
 *   pending IRQ.
 * - PRG RAM is not present on Sunsoft-3 carts and reads return 0. There is
 *   no expansion audio. Save-states include all banks, mirroring and IRQ
 *   state (counter, enable, pending, write toggle).
 */
import { Mapper, registerMapper } from './Mapper.js';

export const SUNSOFT3_MIRRORING_MODES = Object.freeze(['vertical', 'horizontal', 'single', 'single-high']);

function headerMirroringMode(mirroring) {
  switch (mirroring) {
    case 'vertical':
      return 0;
    case 'horizontal':
      return 1;
    case 'single':
    case 'single-low':
      return 2;
    case 'single-high':
      return 3;
    default:
      // Sunsoft-3 has no four-screen mode; fall back to vertical.
      return 0;
  }
}

export class Mapper67 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Sunsoft-3';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 16384 !== 0) {
      throw new Error(`${this.name} needs PRG ROM in 16 KiB banks, got ${prgLength} bytes`);
    }
    if (prgLength > 0x40000) {
      throw new Error(`${this.name} supports at most 256 KiB PRG ROM, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength === 0 || chrLength % 2048 !== 0) {
        throw new Error(`${this.name} needs CHR ROM in 2 KiB banks or CHR RAM, got ${chrLength} bytes`);
      }
      if (chrLength > 0x20000) {
        throw new Error(`${this.name} supports at most 128 KiB CHR ROM, got ${chrLength} bytes`);
      }
    }
    this.prgBanks = prgLength / 16384;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 2048))
      : cartridge.chrRom.length / 2048;
    this.defaultMirroringMode = headerMirroringMode(cartridge.mirroring);
    this.reset();
  }

  reset() {
    this.prgBank = 0;
    this.chrBankRegs = new Uint8Array(4);
    this.irqCounter = 0;
    this.irqWriteLatch = false; // false: next $C800 write sets the high byte
    this.irqEnabled = false;
    this.irqPending = false;
    this.mirroringMode = this.defaultMirroringMode;
    this.restoreMirroring(SUNSOFT3_MIRRORING_MODES[this.mirroringMode]);
  }

  get irqLine() {
    return this.irqPending;
  }

  cpuRead(address) {
    address &= 0xffff;
    if (address < 0x8000) return this.openBusByte();
    const bank = this.prgBankFor(address);
    return this.cartridge.prgRom[bank * 0x4000 + (address & 0x3fff)];
  }

  prgBankFor(address) {
    if (address < 0xc000) return this.prgBank % this.prgBanks;
    return this.prgBanks - 1;
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address < 0x8000) return;

    // NESdev: mask $8800 = $8000 (A15 = 1, A11 = 0) acknowledges the IRQ.
    if ((address & 0x8800) === 0x8000) {
      this.irqPending = false;
      return;
    }

    switch (address & 0xf800) {
      case 0x8800:
        this.chrBankRegs[0] = value & 0x3f;
        break;
      case 0x9800:
        this.chrBankRegs[1] = value & 0x3f;
        break;
      case 0xa800:
        this.chrBankRegs[2] = value & 0x3f;
        break;
      case 0xb800:
        this.chrBankRegs[3] = value & 0x3f;
        break;
      case 0xc800:
        if (!this.irqWriteLatch) {
          this.irqCounter = (this.irqCounter & 0x00ff) | (value << 8);
        } else {
          this.irqCounter = (this.irqCounter & 0xff00) | value;
        }
        this.irqWriteLatch = !this.irqWriteLatch;
        break;
      case 0xd800:
        this.irqEnabled = (value & 0x10) !== 0;
        this.irqWriteLatch = false;
        break;
      case 0xe800:
        this.mirroringMode = value & 0x03;
        this.setMirroring(SUNSOFT3_MIRRORING_MODES[this.mirroringMode]);
        break;
      case 0xf800:
        this.prgBank = value & 0x0f;
        break;
      default:
        break;
    }
  }

  /** 2 KiB CHR bank index for a PPU $0000-$1FFF address. */
  chrBankFor(address) {
    const window = (address >> 11) & 0x03;
    return this.chrBankRegs[window] % this.chrBanks;
  }

  ppuRead(address) {
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * 0x800 + (address & 0x7ff);
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * 0x800 + (address & 0x7ff);
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  /** Advance the CPU-cycle down-counter by `cycles` cycles. */
  advanceCpuCycles(cycles) {
    const count = Math.max(0, Math.trunc(Number(cycles) || 0));
    if (count <= 0 || !this.irqEnabled) return;
    let remaining = count;
    while (remaining > 0 && this.irqEnabled) {
      if (this.irqCounter === 0) {
        // $0000 -> $FFFF wrap: assert IRQ and pause counting.
        this.irqCounter = 0xffff;
        this.irqPending = true;
        this.irqEnabled = false;
        break;
      }
      const toZero = this.irqCounter;
      if (remaining <= toZero) {
        this.irqCounter -= remaining;
        remaining = 0;
      } else {
        this.irqCounter = 0;
        remaining -= toZero;
      }
    }
  }

  saveState() {
    return {
      prgBank: this.prgBank,
      chrBankRegs: Array.from(this.chrBankRegs),
      mirroring: this.mirroring,
      mirroringMode: this.mirroringMode,
      irqCounter: this.irqCounter,
      irqWriteLatch: this.irqWriteLatch,
      irqEnabled: this.irqEnabled,
      irqPending: this.irqPending,
    };
  }

  loadState(state) {
    if (!state) return;
    this.prgBank = (state.prgBank ?? 0) & 0x0f;
    this.chrBankRegs.fill(0);
    if (Array.isArray(state.chrBankRegs)) {
      for (let i = 0; i < this.chrBankRegs.length; i++) {
        this.chrBankRegs[i] = (state.chrBankRegs[i] ?? 0) & 0x3f;
      }
    }
    this.irqCounter = (state.irqCounter ?? 0) & 0xffff;
    this.irqWriteLatch = !!state.irqWriteLatch;
    this.irqEnabled = !!state.irqEnabled;
    this.irqPending = !!state.irqPending;
    const fallbackMode = Number.isInteger(state.mirroringMode)
      ? state.mirroringMode & 0x03
      : state.mirroring
        ? headerMirroringMode(state.mirroring)
        : this.defaultMirroringMode;
    this.mirroringMode = fallbackMode;
    this.restoreMirroring(SUNSOFT3_MIRRORING_MODES[this.mirroringMode]);
  }
}

registerMapper(67, Mapper67);
