/**
 * PolyCore – NES iNES mapper 105 (NES-EVENT, Nintendo World Championships).
 *
 * MMC1-style serial register interface (five LSB-first writes, bit 7 resets
 * the shift register and forces PRG mode 3 while keeping the mirroring bits):
 * - $8000-$9FFF control: bits 0-1 mirroring (MMC1 encoding), bits 2-3 PRG
 *   mode. The CHR mode bit is ignored because CHR is 8 KiB unbanked RAM.
 * - $A000-$BFFF PRG reg A / timer control `I O A A .`: I (bit 4) runs the
 *   30-bit CPU-cycle IRQ timer when 0 and resets/acknowledges it when 1;
 *   writing I=0 then I=1 unlocks PRG banking. O (bit 3) selects the second
 *   128 KiB PRG chip; A (bits 2-1) selects the 32 KiB bank of the first chip.
 * - $E000-$FFFF PRG reg B `W B B B B`: W (bit 4) disables the 8 KiB PRG RAM
 *   at $6000-$7FFF; B (bits 3-0) selects the bank in the second chip.
 * - $C000-$DFFF is unused (CHR banking is not connected).
 *
 * Before unlocking, the first 32 KiB of the first PRG chip is hard-wired at
 * $8000-$FFFF. After unlocking: O=0 maps a 32 KiB bank of the first chip;
 * O=1 uses the second chip with MMC1-style PRG modes (32 KiB, fixed first
 * 16 KiB + B, or B + fixed last 16 KiB).
 *
 * The 30-bit timer increments every CPU cycle while I=0. DIP switches set
 * bits 28-25 of the threshold (default all open = $20000000); the threshold
 * is configurable through `irqThreshold` / `setIrqThreshold()` for tests.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const MAPPER105_PRG_BANK_SIZE = 8192;
export const MAPPER105_MAX_PRG_SIZE = 0x40000;
export const MAPPER105_DEFAULT_IRQ_THRESHOLD = 0x20000000;

const MIRRORING_MODES = Object.freeze(['single', 'single-high', 'vertical', 'horizontal']);

export class Mapper105 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'NES-EVENT';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 16384 !== 0) {
      throw new Error(`NES-EVENT needs PRG ROM in 16 KiB banks, got ${prgLength} bytes`);
    }
    if (prgLength < 0x8000) {
      throw new Error(`NES-EVENT needs at least 32 KiB of PRG ROM, got ${prgLength} bytes`);
    }
    if (prgLength > MAPPER105_MAX_PRG_SIZE) {
      throw new Error(
        `NES-EVENT supports at most 256 KiB PRG ROM, got ${prgLength} bytes`,
      );
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength !== 0 && chrLength % 8192 !== 0) {
        throw new Error(
          `NES-EVENT needs 8 KiB CHR RAM (or CHR ROM in 8 KiB banks), got ${chrLength} bytes`,
        );
      }
    }
    this.prgBanks = prgLength / MAPPER105_PRG_BANK_SIZE;
    this.irqThreshold = MAPPER105_DEFAULT_IRQ_THRESHOLD;
    this.reset();
  }

  reset() {
    this.shiftRegister = 0;
    this.shiftCount = 0;
    this.control = 0x0c; // PRG mode 3, mirroring from header
    this.prgA = 0;
    this.prgB = 0;
    this.wramDisabled = false;
    this.unlocked = false;
    this.timerRunSeen = false;
    this.timerRunning = true; // I resets to 0
    this.irqTimer = 0;
    this.irqPending = false;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  get irqLine() {
    return this.irqPending;
  }

  openBusByte() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  setIrqThreshold(value) {
    const threshold = Number(value);
    if (!Number.isFinite(threshold) || threshold <= 0) {
      throw new RangeError(`Invalid NES-EVENT IRQ threshold: ${String(value)}`);
    }
    this.irqThreshold = Math.min(0x3fffffff, Math.max(1, Math.trunc(threshold)));
  }

  /** 8 KiB PRG bank index at a CPU address ($8000-$FFFF). */
  prgBankFor(address) {
    const offsetWindow = ((address - 0x8000) >> 13) & 3; // 0..3 within 32 KiB
    if (!this.unlocked) return offsetWindow % this.prgBanks;
    const prgMode = (this.control >> 2) & 0x03;
    const prgChip = (this.prgA >> 3) & 1;
    if (prgChip === 0) {
      const bankA = (this.prgA >> 1) & 0x03;
      return (bankA * 4 + offsetWindow) % this.prgBanks;
    }
    const chipBase = Math.min(16, this.prgBanks); // 128 KiB = 16 x 8 KiB
    const bankB = this.prgB & 0x0f;
    if (prgMode === 0 || prgMode === 1) {
      // 32 KiB bank B at $8000-$FFFF; bit 0 of B is ignored for 32 KiB banks.
      return (chipBase + ((bankB >> 1) & 0x03) * 4 + offsetWindow) % this.prgBanks;
    }
    if (prgMode === 2) {
      // Fixed first 16 KiB of the second chip at $8000-$BFFF, B at $C000+.
      if (offsetWindow < 2) return (chipBase + offsetWindow) % this.prgBanks;
      return (chipBase + (bankB & 0x07) * 2 + (offsetWindow - 2)) % this.prgBanks;
    }
    // Mode 3: B at $8000-$BFFF, fixed last 16 KiB of the second chip at $C000+.
    if (offsetWindow < 2) {
      return (chipBase + (bankB & 0x07) * 2 + offsetWindow) % this.prgBanks;
    }
    return (chipBase + 14 + (offsetWindow - 2)) % this.prgBanks;
  }

  cpuRead(address) {
    address &= 0xffff;
    if (address >= 0x6000 && address < 0x8000) {
      if (this.wramDisabled) return this.openBusByte();
      return this.readPrgRam(address - 0x6000);
    }
    if (address < 0x8000) return this.openBusByte();
    const bank = this.prgBankFor(address);
    return this.cartridge.prgRom[bank * MAPPER105_PRG_BANK_SIZE + (address & 0x1fff)];
  }

  writeSerialRegister(address, value) {
    if (address < 0xa000) {
      this.control = value & 0x1f;
      this.setMirroring(MIRRORING_MODES[value & 0x03] ?? 'vertical');
    } else if (address < 0xc000) {
      this.prgA = value & 0x1f;
      const timerReset = (value & 0x10) !== 0;
      if (timerReset) {
        if (this.timerRunSeen) {
          this.unlocked = true;
          this.timerRunSeen = false;
        }
        this.timerRunning = false;
        this.irqTimer = 0;
        this.irqPending = false;
      } else {
        this.timerRunSeen = true;
        this.timerRunning = true;
      }
    } else if (address >= 0xe000) {
      this.prgB = value & 0x1f;
      this.wramDisabled = (value & 0x10) !== 0;
    }
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      if (!this.wramDisabled) this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address < 0x8000) return;
    if (value & 0x80) {
      this.shiftRegister = 0;
      this.shiftCount = 0;
      // MMC1 reset: force PRG mode 3 while preserving mirroring bits.
      this.control = (this.control & 0x03) | 0x0c;
      return;
    }
    this.shiftRegister |= (value & 1) << this.shiftCount;
    this.shiftCount += 1;
    if (this.shiftCount === 5) {
      const completed = this.shiftRegister & 0x1f;
      this.shiftRegister = 0;
      this.shiftCount = 0;
      this.writeSerialRegister(address, completed);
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

  advanceCpuCycles(cycles) {
    const count = Math.max(0, Math.floor(cycles));
    if (count === 0 || !this.timerRunning) return;
    const before = this.irqTimer;
    const after = before + count;
    if (after >= this.irqThreshold || before >= this.irqThreshold) {
      this.irqPending = true;
    }
    // 30-bit counter wraps modulo 2^30; once armed the pending flag stays.
    this.irqTimer = after & 0x3fffffff;
    if (after >= 0x40000000 && (after & 0x3fffffff) >= this.irqThreshold) {
      this.irqPending = true;
    }
  }

  saveState() {
    return {
      shiftRegister: this.shiftRegister,
      shiftCount: this.shiftCount,
      control: this.control,
      prgA: this.prgA,
      prgB: this.prgB,
      mirroring: this.mirroring,
      wramDisabled: this.wramDisabled,
      unlocked: this.unlocked,
      timerRunSeen: this.timerRunSeen,
      timerRunning: this.timerRunning,
      irqTimer: this.irqTimer,
      irqThreshold: this.irqThreshold,
      irqPending: this.irqPending,
    };
  }

  loadState(state) {
    if (!state) return;
    this.shiftRegister = (state.shiftRegister ?? 0) & 0x1f;
    this.shiftCount = (state.shiftCount ?? 0) & 7;
    this.control = (state.control ?? 0x0c) & 0x1f;
    this.prgA = (state.prgA ?? 0) & 0x1f;
    this.prgB = (state.prgB ?? 0) & 0x1f;
    this.wramDisabled = state.wramDisabled === true;
    this.unlocked = state.unlocked === true;
    this.timerRunSeen = state.timerRunSeen === true;
    this.timerRunning = state.timerRunning !== false;
    this.irqTimer = (state.irqTimer ?? 0) & 0x3fffffff;
    if (Number.isFinite(state.irqThreshold) && state.irqThreshold > 0) {
      this.irqThreshold = Math.min(0x3fffffff, Math.trunc(state.irqThreshold));
    }
    this.irqPending = state.irqPending === true;
    const mirroring = MIRRORING_MODES.includes(state.mirroring)
      ? state.mirroring
      : this.cartridge.mirroring;
    this.restoreMirroring(mirroring);
  }
}

registerMapper(105, Mapper105);
