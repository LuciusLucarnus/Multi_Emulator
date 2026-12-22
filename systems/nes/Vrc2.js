/**
 * PolyCore – shared Konami VRC2/VRC4 core for iNES mappers 21, 23 and 25.
 *
 * The VRC2 and VRC4 are closely related ASICs. PCB variants wire two of the
 * CPU address lines (A0-A7) to the VRC's register-select pins, producing the
 * different iNES mapper numbers. This core models:
 *
 * - PRG ROM: two switchable 8 KiB banks at $8000/$A000 and two fixed 8 KiB
 *   banks at $C000/$E000 (second-to-last and last). VRC4 adds the $9002 swap
 *   mode: with bit 1 set, $8000 is fixed to the second-to-last bank and the
 *   $800x register controls $C000 instead. VRC2 has only the VRC2 layout.
 * - CHR ROM/RAM: eight 1 KiB windows selected by 8 pairs of low/high nibble
 *   registers. VRC2 ignores bit 4 of the high-nibble registers (256 KiB CHR
 *   limit); VRC4 uses 9 bits (512 KiB CHR limit).
 * - Nametable mirroring: VRC4 supports vertical, horizontal and both
 *   one-screen layouts; VRC2 only vertical/horizontal (bit 1 ignored).
 * - $6000-$7FFF: VRC4 has a WRAM enable bit in $9002 (bit 0); when clear,
 *   reads return CPU open bus and writes are ignored. VRC2 boards either
 *   expose a single-bit Microwire latch at $6000-$6FFF (upper 7 read bits are
 *   open bus) or, for VRC2c (mapper 25 submapper 3), 8 KiB PRG RAM.
 * - VRC4 IRQ: 8-bit latch split across $F000/$F001, control $F002
 *   (M = cycle mode, E = enable, A = enable after acknowledge), acknowledge
 *   $F003. In scanline mode the prescaler divides CPU cycles by 341/3
 *   (114, 114, 113) and resets to 341 when control is written with E set;
 *   cycle mode clocks the counter every CPU cycle. When enabled, clocking
 *   increments the counter; wrapping from $FF reloads the latch and raises
 *   the IRQ line. VRC2 has no IRQ.
 *
 * `submapper` / PCB variant selection is resolved by the concrete mapper
 * files (Mapper21.js, Mapper23.js, Mapper25.js). Combined variants (NES 2.0
 * submapper 0, and plain iNES 1.0) OR together the register-select bits of
 * the two PCB wirings, matching the historical iNES compatibility behaviour.
 */
import { Mapper } from './Mapper.js';

/** Register-select wiring: [chip A0 <- CPU bit, chip A1 <- CPU bit]. */
export const VRC_WIRINGS = Object.freeze({
  VRC2a: Object.freeze([1, 0]),
  VRC2b: Object.freeze([0, 1]),
  VRC2c: Object.freeze([1, 0]),
  VRC4a: Object.freeze([1, 2]),
  VRC4b: Object.freeze([1, 0]),
  VRC4c: Object.freeze([6, 7]),
  VRC4d: Object.freeze([3, 2]),
  VRC4e: Object.freeze([2, 3]),
  VRC4f: Object.freeze([0, 1]),
});

const MIRRORING_MODES = Object.freeze(['vertical', 'horizontal', 'single', 'single-high']);

export class Vrc2Base extends Mapper {
  /**
   * @param {import('./NesCartridge.js').NesCartridge} cartridge
   * @param {{
   *   name: string,
   *   isVrc2: boolean,
   *   wirings: string[],
   *   vrc2Ram?: boolean,
   *   vrc2Latch?: boolean,
   *   chrShift?: number,
   *   maxPrg?: number,
   *   maxChr?: number,
   * }} options
   */
  constructor(cartridge, options) {
    super(cartridge);
    this.name = options.name;
    this.isVrc2 = !!options.isVrc2;
    this.isVrc4 = !this.isVrc2;
    this.wirings = options.wirings.slice();
    this.vrc2Ram = !!options.vrc2Ram;
    this.hasVrc2Latch = options.vrc2Latch !== false;
    // VRC2a (mapper 22) loses register bit 0 on the CHR bank outputs:
    // the effective 1 KiB bank is (low | high << 4) >> 1 (7-bit, 128 KiB).
    this.chrShift = options.chrShift ?? 0;
    this.maxPrg = options.maxPrg ?? 0x40000;
    this.maxChr = options.maxChr ?? (this.isVrc2 ? 0x40000 : 0x80000);

    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 8192 !== 0) {
      throw new Error(`${this.name} needs PRG ROM in 8 KiB banks, got ${prgLength} bytes`);
    }
    if (prgLength > this.maxPrg) {
      throw new Error(
        `${this.name} supports at most ${this.maxPrg / 1024} KiB PRG ROM, got ${prgLength} bytes`,
      );
    }
    if (prgLength < 0x4000) {
      throw new Error(`${this.name} needs at least 16 KiB of PRG ROM, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength === 0 || chrLength % 1024 !== 0) {
        throw new Error(
          `${this.name} needs CHR ROM in 1 KiB banks or CHR RAM, got ${chrLength} bytes`,
        );
      }
      if (chrLength > this.maxChr) {
        throw new Error(
          `${this.name} supports at most ${this.maxChr / 1024} KiB CHR ROM, got ${chrLength} bytes`,
        );
      }
    }

    this.prgBanks = prgLength / 8192;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 1024))
      : cartridge.chrRom.length / 1024;

    this.reset();
  }

  reset() {
    this.prgReg0 = 0;
    this.prgReg1 = 0;
    this.prgSwap = false;
    this.wramEnabled = false;
    this.vrc2Latch = 0;
    this.chrLow = new Uint8Array(8);
    this.chrHigh = new Uint8Array(8);
    this.irqLatch = 0;
    this.irqCounter = 0;
    this.irqPrescaler = 0;
    this.irqEnabled = false;
    this.irqEnabledAfterAck = false;
    this.irqCycleMode = false;
    this.irqPending = false;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  get irqLine() {
    return this.irqPending;
  }

  readOpenBus() {
    if (typeof this.openBus === 'function') return this.openBus() & 0xff;
    if (typeof this.openBus === 'number') return this.openBus & 0xff;
    return 0;
  }

  /** Decode the wired register-select bits to a canonical 2-bit register index. */
  decodeRegister(address) {
    let bits = 0;
    for (const wiring of this.wirings) {
      const wiringBits = VRC_WIRINGS[wiring];
      if (!wiringBits) throw new Error(`Unknown VRC wiring: ${wiring}`);
      const a0 = (address >> wiringBits[0]) & 1;
      const a1 = (address >> wiringBits[1]) & 1;
      bits |= a0 | (a1 << 1);
    }
    return bits & 3;
  }

  cpuRead(address) {
    if (address < 0x6000) return this.readOpenBus();
    if (address < 0x8000) {
      if (this.isVrc2) {
        if (this.vrc2Ram) return this.readPrgRam(address - 0x6000);
        if (address < 0x7000) {
          if (this.hasVrc2Latch) return (this.readOpenBus() & 0xfe) | (this.vrc2Latch & 1);
          // VRC2a/351618 ties the EEPROM data pin low: D0 reads 0, upper bits open bus.
          return this.readOpenBus() & 0xfe;
        }
        return this.readOpenBus();
      }
      if (!this.wramEnabled) return this.readOpenBus();
      return this.readPrgRam(address - 0x6000);
    }
    const bank = this.prgBankFor(address);
    const offset = bank * 0x2000 + (address & 0x1fff);
    return this.cartridge.prgRom[offset % this.cartridge.prgRom.length];
  }

  /** 8 KiB PRG bank mapped at a CPU address ($8000-$FFFF). */
  prgBankFor(address) {
    const last = this.prgBanks - 1;
    const secondLast = Math.max(0, last - 1);
    if (address < 0xa000) {
      return (this.isVrc2 || !this.prgSwap ? this.prgReg0 : secondLast) % this.prgBanks;
    }
    if (address < 0xc000) return this.prgReg1 % this.prgBanks;
    if (address < 0xe000) {
      return (this.isVrc2 || !this.prgSwap ? secondLast : this.prgReg0) % this.prgBanks;
    }
    return last;
  }

  cpuWrite(address, value) {
    value &= 0xff;
    if (address < 0x6000) return;
    if (address < 0x8000) {
      if (this.isVrc2) {
        if (this.vrc2Ram) {
          this.writePrgRam(address - 0x6000, value);
        } else if (address < 0x7000 && this.hasVrc2Latch) {
          this.vrc2Latch = value & 1;
        }
      } else if (this.wramEnabled) {
        this.writePrgRam(address - 0x6000, value);
      }
      return;
    }

    const canonical = (address & 0xf000) | this.decodeRegister(address);
    const reg = canonical & 0x0f;
    switch (canonical & 0xf000) {
      case 0x8000:
        this.prgReg0 = value & 0x1f;
        break;
      case 0x9000:
        this.writeControlRegister(reg, value);
        break;
      case 0xa000:
        this.prgReg1 = value & 0x1f;
        break;
      case 0xb000:
      case 0xc000:
      case 0xd000:
      case 0xe000:
        this.writeChrRegister(canonical, value);
        break;
      case 0xf000:
        this.writeIrqRegister(reg, value);
        break;
    }
  }

  writeControlRegister(reg, value) {
    if (this.isVrc2) {
      // VRC2 decodes $9000-$9003 as its mirroring register; bit 1 is ignored.
      this.setMirroring((value & 1) !== 0 ? 'horizontal' : 'vertical');
      return;
    }
    // VRC4: only canonical $9000 mirroring, $9002 swap/WRAM, $9003 external select.
    if (reg === 0) {
      this.setMirroring(MIRRORING_MODES[value & 3]);
    } else if (reg === 2) {
      this.wramEnabled = (value & 1) !== 0;
      this.prgSwap = (value & 2) !== 0;
    }
  }

  writeChrRegister(canonical, value) {
    const group = ((canonical >> 12) & 7) - 3; // 0=B, 1=C, 2=D, 3=E
    const reg = canonical & 0x0f; // 0/1 = bank 0 low/high, 2/3 = bank 1 low/high
    const bank = group * 2 + ((reg >> 1) & 1);
    if (reg & 1) {
      this.chrHigh[bank] = value & (this.isVrc2 ? 0x0f : 0x1f);
    } else {
      this.chrLow[bank] = value & 0x0f;
    }
  }

  writeIrqRegister(reg, value) {
    if (this.isVrc2) return; // VRC2 has no IRQ device
    switch (reg) {
      case 0:
        this.irqLatch = (this.irqLatch & 0xf0) | (value & 0x0f);
        break;
      case 1:
        this.irqLatch = (this.irqLatch & 0x0f) | ((value & 0x0f) << 4);
        break;
      case 2:
        this.irqEnabledAfterAck = (value & 1) !== 0;
        this.irqEnabled = (value & 2) !== 0;
        this.irqCycleMode = (value & 4) !== 0;
        this.irqPrescaler = 341;
        if (this.irqEnabled) this.irqCounter = this.irqLatch;
        this.irqPending = false;
        break;
      case 3:
        this.irqPending = false;
        this.irqEnabled = this.irqEnabledAfterAck;
        break;
    }
  }

  /** 1 KiB CHR bank index for a PPU pattern address. */
  chrBankFor(address) {
    const window = (address >> 10) & 7;
    let bank = this.chrLow[window] | (this.chrHigh[window] << 4);
    if (this.chrShift) bank >>= this.chrShift;
    return bank % this.chrBanks;
  }

  ppuRead(address) {
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * 1024 + (address & 0x3ff);
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * 1024 + (address & 0x3ff);
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  /** Advance the VRC4 IRQ prescaler/counter by CPU cycles. */
  advanceCpuCycles(cycles) {
    if (this.isVrc2) return;
    const count = Math.max(0, Math.floor(cycles));
    for (let i = 0; i < count; i++) this.clockCpuCycle();
  }

  clockCpuCycle() {
    if (this.isVrc2 || !this.irqEnabled) return;
    if (this.irqCycleMode) {
      this.clockIrqCounter();
      return;
    }
    this.irqPrescaler -= 3;
    if (this.irqPrescaler <= 0) {
      this.irqPrescaler += 341;
      this.clockIrqCounter();
    }
  }

  clockIrqCounter() {
    if (this.irqCounter === 0xff) {
      this.irqCounter = this.irqLatch;
      this.irqPending = true;
    } else {
      this.irqCounter = (this.irqCounter + 1) & 0xff;
    }
  }

  saveState() {
    return {
      variant: this.name,
      prgReg0: this.prgReg0,
      prgReg1: this.prgReg1,
      prgSwap: this.prgSwap,
      wramEnabled: this.wramEnabled,
      vrc2Latch: this.vrc2Latch,
      chrShift: this.chrShift,
      chrLow: Array.from(this.chrLow),
      chrHigh: Array.from(this.chrHigh),
      mirroring: this.mirroring,
      irqLatch: this.irqLatch,
      irqCounter: this.irqCounter,
      irqPrescaler: this.irqPrescaler,
      irqEnabled: this.irqEnabled,
      irqEnabledAfterAck: this.irqEnabledAfterAck,
      irqCycleMode: this.irqCycleMode,
      irqPending: this.irqPending,
    };
  }

  loadState(state) {
    if (!state) return;
    this.prgReg0 = (state.prgReg0 ?? 0) & 0x1f;
    this.prgReg1 = (state.prgReg1 ?? 0) & 0x1f;
    this.prgSwap = !!state.prgSwap;
    this.wramEnabled = !!state.wramEnabled;
    this.vrc2Latch = (state.vrc2Latch ?? 0) & 1;
    if (Array.isArray(state.chrLow)) {
      for (let i = 0; i < 8; i++) this.chrLow[i] = (state.chrLow[i] ?? 0) & 0x0f;
    }
    if (Array.isArray(state.chrHigh)) {
      for (let i = 0; i < 8; i++) {
        this.chrHigh[i] = (state.chrHigh[i] ?? 0) & (this.isVrc2 ? 0x0f : 0x1f);
      }
    }
    this.irqLatch = (state.irqLatch ?? 0) & 0xff;
    this.irqCounter = (state.irqCounter ?? 0) & 0xff;
    this.irqPrescaler = Number.isFinite(state.irqPrescaler) ? state.irqPrescaler : 0;
    this.irqEnabled = !!state.irqEnabled;
    this.irqEnabledAfterAck = !!state.irqEnabledAfterAck;
    this.irqCycleMode = !!state.irqCycleMode;
    this.irqPending = !!state.irqPending;
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}
