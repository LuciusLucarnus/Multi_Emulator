/**
 * PolyCore – NES mapper 4 (MMC3 / MMC6 / TxROM / HxROM).
 *
 * - $8000: bank select (bits 0-2 register, bit 6 PRG mode, bit 7 CHR A12
 *   inversion); $8001: bank data for the selected register.
 * - R0/R1 select 2 KiB CHR banks, R2-R5 four 1 KiB CHR banks (arrangement
 *   depends on the CHR inversion bit).
 * - R6/R7 select switchable 8 KiB PRG banks; two more banks are fixed to the
 *   last and second-to-last 8 KiB bank.
 * - $A000: mirroring (bit 0: 0 vertical, 1 horizontal). Bit 3 additionally
 *   selects 4-screen mirroring (PPU 4 KiB VRAM) for normal boards; clearing
 *   bit 3 returns to the bit-0 H/V selection. Header four-screen cartridges
 *   stay four-screen and ignore $A000.
 * - $A001: PRG RAM protect (bit 7 enable, bit 6 deny writes). For NES 2.0
 *   non-MMC6 submitters it is implemented (reset: disabled, reads open bus);
 *   plain iNES mapper 4 keeps the historical always-enabled/writable RAM so
 *   MMC6/iNES conflated ROMs keep working.
 * - $C000 IRQ latch, $C001 IRQ reload, $E000 disable + acknowledge,
 *   $E001 enable + acknowledge. The scanline counter is clocked on rising
 *   edges of PPU A12 after A12 was low for three CPU M2 falling edges
 *   (Sharp/MMC6/NEC), or on A12 falling edges through an 8-stage prescaler
 *   (Acclaim MC-ACC).
 * - $C001 immediately ORs the counter with $80 (Sharp MMC3A/B/C), $F0 (NEC
 *   MMC3A) or $FF (NEC MMC3B/C) to keep it from reaching zero on the next
 *   clock, and requests a reload. After a clock that consumed the reload
 *   flag, another $C001 write is ignored until the next clock (the known
 *   "$C001 reload glitch"); MC-ACC keeps its prescaler reset behavior.
 * - IRQ revision A (old style, Sharp MMC3A/NEC): the IRQ asserts only when
 *   the counter changes to 0 (from decrementing or a requested reload); a
 *   latch of 0 gives one IRQ, not one per scanline. Revision B (Sharp
 *   MMC3B) and C (MMC3C) assert whenever the counter equals 0 and IRQ is
 *   enabled; C additionally has hard-wired mirroring on submapper 2.
 *
 * NES 2.0 mapper 4 submitters (the IRQ revision is selected by the header):
 * - 0: Sharp MMC3B/C, new-style IRQ (repeated IRQs on $C000 = 0). This is
 *   also the plain-iNES behavior; `irqRevision = 'B'`.
 * - 1: MMC6 (Sharp new-style IRQ, PRG-RAM scheme below; 'B').
 * - 2: MMC3C with hard-wired mirroring: the header mirroring is fixed and
 *   $A000 writes (including bit 3) are ignored; `irqRevision = 'C'`.
 * - 3: Acclaim MC-ACC: IRQ clocked on A12 falling edges through a ÷8 pulse
 *   prescaler (first falling edge clocks, eighth resets); $C001 resets the
 *   prescaler. IRQ trigger is new-style (Sharp-like); `irqRevision = 'MC-ACC'`.
 * - 4: NEC MMC3A, old-style IRQ (`irqRevision = 'A'`; $C001 OR $F0; a latch
 *   of 0 gives only one IRQ per reload request).
 * - 5: T9552 (Waixing): standard Sharp MMC3B plus an external T9552 address
 *   scrambling chip. The ROM file is stored in the $5000=$02 bank order;
 *   power-on $5000=$00 therefore boots with scrambled PRG A14-A17 and CHR
 *   A12-A17 until the game writes $02 to $5000. Register $5000 (mirrored
 *   through $5FFF) uses bits 0-2: bits 0-1 select the PRG pattern (0-3,
 *   bit 2 ignored) and bits 0-2 select the CHR pattern (0-7). Other
 *   submitters fall back to standard Sharp MMC3 behavior.
 *
 * T9552 scrambling uses the documented NESdev line tables. For each MMC3
 * output address line, the current pattern column selects the ROM file
 * address line. Because submapper 5 files use the $02 order, pattern 2 is
 * the identity (and pattern 6 is identical for PRG). Mapper 249 (T9552 on
 * early Waixing boards) uses the $00 file order, so pattern 0 is the
 * identity there; Mapper4 applies the $00-order remapping for mapper 249
 * while keeping the submapper 5 behavior unchanged. The tables cover PRG
 * A14-A17 and CHR A12-A17; address lines outside those ranges pass through
 * unchanged. Scrambling applies to every MMC3 bank selection, including the
 * fixed last/second-to-last PRG banks.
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
 * - Detection is unambiguous only for NES 2.0 submapper 4:1; plain iNES keeps
 *   the MMC3 behavior and name.
 *
 * A12 filter details: the full system samples M2 through advanceCpuCycles()
 * (three low samples are required before a rising edge clocks). Direct
 * mapper unit calls without a running CPU use the legacy immediate-edge
 * path, while tests can call advanceCpuCycles() to exercise the filter.
 * MC-ACC uses the documented 8-falling-edge prescaler instead. Four-screen
 * cartridges use the PPU's 4 KiB nametable RAM as four independent screens.
 */
import { Mapper, registerMapper } from './Mapper.js';

// T9552 scrambling tables (NESdev): rows are the MMC3 output address lines
// (PRG A14-A17, CHR A12-A17); each column is the current $5000 pattern and
// lists the ROM file address line that the output line is rerouted to.
// Files for mapper 4 submapper 5 use the $5000=$02 bank order, so column 2 is
// the identity mapping. PRG patterns 4-7 alias patterns 0-3 (bit 2 ignored).
const T9552_PRG_LINES = Object.freeze([
  Object.freeze([17, 16, 14, 15]), // pattern 0: A14->A17, A15->A16, A16->A14, A17->A15
  Object.freeze([16, 17, 15, 14]), // pattern 1: A14->A16, A15->A17, A16->A15, A17->A14
  Object.freeze([14, 15, 16, 17]), // pattern 2: identity
  Object.freeze([15, 14, 17, 16]), // pattern 3: A14->A15, A15->A14, A16->A17, A17->A16
]);
const T9552_CHR_LINES = Object.freeze([
  Object.freeze([13, 17, 16, 12, 14, 15]),
  Object.freeze([15, 14, 12, 13, 17, 16]),
  Object.freeze([12, 13, 14, 15, 16, 17]), // pattern 2: identity
  Object.freeze([14, 15, 13, 17, 12, 16]),
  Object.freeze([16, 13, 17, 12, 15, 14]),
  Object.freeze([13, 17, 12, 14, 15, 16]),
  Object.freeze([16, 12, 14, 15, 13, 17]),
  Object.freeze([12, 16, 17, 13, 14, 15]),
]);

/** Scramble an 8 KiB PRG bank index through T9552 lines PRG A14-A17. */
function scrambleT9552PrgBank(bank, pattern) {
  const lines = T9552_PRG_LINES[pattern & 3];
  // A13 (bank bit 0) and A18+ (bit 5+) are not wired through the T9552.
  let result = bank & ~0x1e;
  for (let i = 0; i < 4; i++) {
    if ((bank & (1 << (i + 1))) !== 0) result |= 1 << (lines[i] - 13);
  }
  return result;
}

/** Scramble a 1 KiB CHR bank index through T9552 lines CHR A12-A17. */
function scrambleT9552ChrBank(bank, pattern) {
  const lines = T9552_CHR_LINES[pattern & 7];
  // A10/A11 (bank bits 0-1) are not wired through the T9552.
  let result = bank & ~0xfc;
  for (let i = 0; i < 6; i++) {
    if ((bank & (1 << (i + 2))) !== 0) result |= 1 << (lines[i] - 10);
  }
  return result & 0xff;
}

// Mapper 249 files use the $00 bank order (pattern 0 is the identity), while
// the tables above are relative to the $02 order used by mapper 4 submapper 5.
// Remap with F0^-1 so that pattern 0 becomes the identity for mapper 249.
function inverseT9552PrgPattern0(bank) {
  const lines = T9552_PRG_LINES[0];
  let result = bank & ~0x1e;
  for (let i = 0; i < 4; i++) {
    if ((bank & (1 << (lines[i] - 13))) !== 0) result |= 1 << (i + 1);
  }
  return result;
}

function inverseT9552ChrPattern0(bank) {
  const lines = T9552_CHR_LINES[0];
  let result = bank & ~0xfc;
  for (let i = 0; i < 6; i++) {
    if ((bank & (1 << (lines[i] - 10))) !== 0) result |= 1 << (i + 2);
  }
  return result & 0xff;
}

export class Mapper4 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.isNes2 = cartridge.format === 'NES 2.0';
    this.submapper = this.isNes2 ? cartridge.submapper : 0;
    this.isMmc6 = cartridge.mapperId === 4 && this.isNes2 && cartridge.submapper === 1;
    // Submapper 5 keeps the standard Sharp MMC3 core and adds the T9552
    // scrambling chip; mmc3Variant stays 'standard' for the core behavior.
    // Mapper 249 is the same board with the $00 bank order.
    this.isMapper249 = cartridge.mapperId === 249;
    this.isT9552 =
      (cartridge.mapperId === 4 && this.isNes2 && cartridge.submapper === 5) || this.isMapper249;
    this.t9552Order00 = this.isMapper249;
    this.mmc3Variant = this.isMmc6
      ? 'mmc6'
      : ({ 0: 'sharp', 2: 'hardwired', 3: 'mc-acc', 4: 'nec' }[this.submapper] ?? 'standard');
    // IRQ revision selected by the NES 2.0 submapper: 4 = A (old style,
    // $C001 OR $F0), 0 = B (Sharp new style), 2 = C (MMC3C hard-wired),
    // 3 = MC-ACC (falling-edge prescaler). Unknown/plain-iNES = B (Sharp).
    this.mmc3Revision = this.isMmc6
      ? 'B'
      : ({ 2: 'C', 3: 'MC-ACC', 4: 'A' }[this.submapper] ?? 'B');
    this.irqRevision = this.mmc3Revision;
    this.hardwiredMirroring = this.mmc3Variant === 'hardwired';
    this.name = this.isMmc6 ? 'MMC6' : this.isMapper249 ? 'T9552 (mapper 249)' : 'MMC3';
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
    // Plain iNES keeps historically always-enabled PRG RAM; NES 2.0 non-MMC6
    // submitters use the MMC3 $A001 enable/write-protect bits.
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
    this.reloadLocked = false;
    this.lastA12 = 0;
    this.a12LowCycles = 0;
    this.m2Observed = false;
    this.mcAccPrescaler = 0;
    this.mirroringRegister = 0;
    this.t9552Register = 0;
    this.mmc6Protect = 0;
    this.mmc3WramEnabled = !this.isNes2;
    this.mmc3WramWriteProtected = false;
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
      if (this.isNes2 && !this.mmc3WramEnabled) return this.openBusByte();
      return this.readPrgRam(address - 0x6000);
    }
    if (address < 0x8000) return this.openBusByte();
    return this.cartridge.prgRom[(this.prgBankFor(address) * 0x2000 + (address & 0x1fff)) % this.cartridge.prgRom.length];
  }

  /** Apply the T9552 PRG line scrambling to an MMC3 output bank index. */
  scramblePrgBank(bank) {
    if (!this.isT9552) return bank;
    const scrambled = scrambleT9552PrgBank(bank, this.t9552Register & 0x03);
    return this.t9552Order00 ? inverseT9552PrgPattern0(scrambled) : scrambled;
  }

  /** Apply the T9552 CHR line scrambling to an MMC3 output bank index. */
  scrambleChrBank(bank) {
    if (!this.isT9552) return bank;
    const scrambled = scrambleT9552ChrBank(bank, this.t9552Register & 0x07);
    return this.t9552Order00 ? inverseT9552ChrPattern0(scrambled) : scrambled;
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
    return this.scramblePrgBank(bank) % this.prgBanks;
  }

  cpuWrite(address, value) {
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      if (this.isMmc6) {
        this.mmc6Write(address, value);
      } else if (!this.isNes2 || (this.mmc3WramEnabled && !this.mmc3WramWriteProtected)) {
        this.writePrgRam(address - 0x6000, value);
      }
      return;
    }
    if (this.isT9552 && (address & 0xf000) === 0x5000) {
      // T9552 scratch register: bits 0-2 select CHR pattern, bits 0-1 the
      // PRG pattern (bit 2 is ignored for PRG). Data bits 3-7 are ignored.
      this.t9552Register = value & 0x07;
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
          this.mirroringRegister = value;
          if (!this.fourScreen && !this.hardwiredMirroring) {
            if ((value & 0x08) !== 0) this.setMirroring('four');
            else this.setMirroring((value & 1) !== 0 ? 'horizontal' : 'vertical');
          }
        } else if (this.isMmc6) {
          // $A001 HhLl xxxx: ignored while PRG RAM is disabled via $8000 bit 5.
          if (this.mmc6RamEnabled()) this.mmc6Protect = value & 0xf0;
        } else if (this.isNes2) {
          // NES 2.0 MMC3 PRG-RAM protect: bit 7 enable, bit 6 deny writes.
          this.mmc3WramEnabled = (value & 0x80) !== 0;
          this.mmc3WramWriteProtected = (value & 0x40) !== 0;
        }
        break;
      case 0xc000:
        if (even) {
          this.irqLatch = value;
        } else {
          // $C001 forces the counter above 127 immediately. Sharp chips OR
          // $80, NEC MMC3A OR $F0 and later NEC chips OR $FF.
          const orValue = this.mmc3Variant === 'nec' ? 0xf0 : 0x80;
          this.irqCounter = (this.irqCounter | orValue) & 0xff;
          if (this.mmc3Variant === 'mc-acc') {
            this.mcAccPrescaler = 0;
            this.irqReload = true;
          } else if (!this.reloadLocked) {
            this.irqReload = true;
          }
        }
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

  /** Raw CHR bank register value before scrambling and size wrapping. */
  rawChrBankFor(address) {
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
    return bank;
  }

  /** 1 KiB CHR bank index for a PPU pattern address. */
  chrBankFor(address) {
    return this.scrambleChrBank(this.rawChrBankFor(address)) % this.chrBanks;
  }

  /** Sample the A12 filter once per CPU M2 falling edge. */
  advanceCpuCycles(cycles) {
    if (!(cycles > 0)) return;
    this.m2Observed = true;
    if (this.mmc3Variant === 'mc-acc') return;
    if (this.lastA12 === 0) {
      this.a12LowCycles = Math.min(3, this.a12LowCycles + cycles);
    } else {
      this.a12LowCycles = 0;
    }
  }

  clockA12(address) {
    const a12 = (address & 0x1000) !== 0 ? 1 : 0;
    if (this.mmc3Variant === 'mc-acc') {
      // MC-ACC: pulse prescaler clocked by A12 falling edges. The first
      // falling edge clocks the IRQ counter, the eighth resets the prescaler.
      if (a12 === 0 && this.lastA12 === 1) {
        this.mcAccPrescaler += 1;
        if (this.mcAccPrescaler === 1) {
          this.clockIrqCounter();
        } else if (this.mcAccPrescaler >= 8) {
          this.mcAccPrescaler = 0;
        }
      }
      this.lastA12 = a12;
      return;
    }
    if (a12 && this.lastA12 === 0) {
      // Filtered edge: A12 must have been low for 3 M2 falling edges.
      if (!this.m2Observed || this.a12LowCycles >= 3) this.clockIrqCounter();
      this.a12LowCycles = 0;
    } else if (a12 === 0 && this.lastA12 === 1) {
      this.a12LowCycles = 0;
    }
    this.lastA12 = a12;
  }

  clockIrqCounter() {
    const oldCounter = this.irqCounter;
    const reloadRequested = this.irqReload;
    const reloaded = this.irqCounter === 0 || reloadRequested;
    if (reloaded) {
      this.irqCounter = this.irqLatch;
      this.irqReload = false;
    } else {
      this.irqCounter = (this.irqCounter - 1) & 0xff;
    }
    // Reload-flag lockout: a clock that consumed the reload flag blocks a new
    // $C001 request until the following clock.
    this.reloadLocked = reloadRequested;
    let fires;
    if (this.mmc3Variant === 'nec' || this.mmc3Revision === 'A') {
      // Old-style (Sharp MMC3A/NEC): single IRQ when the counter changes to 0.
      // A requested $C001 reload counts as a change because it first forces
      // the counter high; an automatic 0 -> 0 reload does not.
      const changedToZero =
        this.irqCounter === 0 && (reloadRequested || (!reloaded && oldCounter !== 0));
      fires = changedToZero && this.irqEnabled;
    } else {
      // New-style (Sharp MMC3B/C, MMC6, MC-ACC): IRQ whenever the counter is 0.
      fires = this.irqCounter === 0 && this.irqEnabled;
    }
    if (fires) this.irqPending = true;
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
      mirroringRegister: this.mirroringRegister,
      irqLatch: this.irqLatch,
      irqCounter: this.irqCounter,
      irqReload: this.irqReload,
      irqEnabled: this.irqEnabled,
      irqPending: this.irqPending,
      reloadLocked: this.reloadLocked,
      lastA12: this.lastA12,
      a12LowCycles: this.a12LowCycles,
      m2Observed: this.m2Observed,
      mcAccPrescaler: this.mcAccPrescaler,
    };
    if (this.isMmc6) {
      state.mmc6Protect = this.mmc6Protect;
      state.mmc6Ram = Array.from(this.mmc6Ram);
    } else {
      state.mmc3WramEnabled = this.mmc3WramEnabled;
      state.mmc3WramWriteProtected = this.mmc3WramWriteProtected;
    }
    if (this.isT9552) state.t9552Register = this.t9552Register;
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
    this.reloadLocked = state.reloadLocked ?? false;
    this.lastA12 = state.lastA12 ?? 0;
    this.a12LowCycles = state.a12LowCycles ?? 0;
    this.m2Observed = state.m2Observed ?? false;
    this.mcAccPrescaler = state.mcAccPrescaler ?? 0;
    if (state.mirroringRegister !== undefined) {
      this.mirroringRegister = state.mirroringRegister & 0xff;
    } else if (state.mirroring === 'four') {
      this.mirroringRegister = 0x08;
    } else if (state.mirroring === 'horizontal') {
      this.mirroringRegister = 0x01;
    } else {
      this.mirroringRegister = 0;
    }
    if (this.isMmc6) {
      this.mmc6Protect = (state.mmc6Protect ?? 0) & 0xf0;
      this.mmc6Ram.fill(0);
      if (Array.isArray(state.mmc6Ram)) {
        const count = Math.min(state.mmc6Ram.length, this.mmc6Ram.length);
        for (let i = 0; i < count; i++) this.mmc6Ram[i] = state.mmc6Ram[i] & 0xff;
      }
    } else {
      // Legacy states without these fields keep the old always-enabled RAM.
      this.mmc3WramEnabled = state.mmc3WramEnabled ?? true;
      this.mmc3WramWriteProtected = state.mmc3WramWriteProtected ?? false;
    }
    if (this.isT9552) this.t9552Register = (state.t9552Register ?? 0) & 0x07;
    let mirroring;
    if (this.fourScreen) mirroring = 'four';
    else if (this.hardwiredMirroring) mirroring = this.cartridge.mirroring;
    else if (state.mirroring !== undefined) mirroring = state.mirroring;
    else if ((this.mirroringRegister & 0x08) !== 0) mirroring = 'four';
    else mirroring = (this.mirroringRegister & 1) !== 0 ? 'horizontal' : 'vertical';
    this.restoreMirroring(mirroring);
  }
}

registerMapper(4, Mapper4);
