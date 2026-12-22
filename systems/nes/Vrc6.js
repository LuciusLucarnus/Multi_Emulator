/**
 * PolyCore – Konami VRC6 (iNES mappers 24/VRC6a and 26/VRC6b).
 *
 * PRG:
 * - $6000-$7FFF: fixed 8 KiB PRG RAM, enabled by $B003 bit 7. When disabled
 *   reads return the CPU open bus value and writes are ignored.
 * - $8000-$BFFF: 16 KiB switchable PRG ROM bank ($8000-$8003, bits 0-3).
 * - $C000-$DFFF: 8 KiB switchable PRG ROM bank ($C000-$C003, bits 0-4).
 * - $E000-$FFFF: fixed to the last 8 KiB PRG ROM bank.
 *
 * CHR:
 * - Eight 1 KiB CHR registers R0-R7 at $D000-$D003 and $E000-$E003, wrapping
 *   modulo the available CHR ROM/RAM banks. CHR-RAM writes use the same
 *   mapping.
 * - $B003 bits 0-1 select the banking mode:
 *   0 = eight independent 1 KiB banks (R0-R7);
 *   1 = four 2 KiB banks using R0-R3 (bit 5 passes PPU A10 through, otherwise
 *       both halves use the same register LSB);
 *   2/3 = four 1 KiB banks R0-R3 at $0000-$0FFF and two 2 KiB banks R4-R5 at
 *       $1000-$1FFF.
 * - $B003 bit 4 (CHR-ROM nametables) and the extended mode 1-3 nametable
 *   tables are not modelled; CIRAM nametables use the mode-0 mirroring bits:
 *   $B003 & $0C = 0 vertical, 4 horizontal, 8 single (lower), C single-high.
 * - Both variants use the same registers; mapper 26 (VRC6b) swaps A0 and A1
 *   for every register access ($x001 becomes $x002 and vice versa).
 *
 * IRQ (VRC IRQ, shared with VRC4/VRC7):
 * - $F000 IRQ latch, $F001 control (M cycle mode, E enable, A enable after
 *   acknowledge), $F002 acknowledge. CPU cycles are counted via
 *   advanceCpuCycles(); scanline mode uses the 341-dot prescaler stepping by
 *   3 per CPU cycle, producing the 114/114/113 cadence.
 *
 * Audio:
 * - VRC6 audio has two pulse channels (4-bit volume, 8 duty settings, ignore
 *   duty, 12-bit period) and a sawtooth channel (6-bit rate, 12-bit period,
 *   8-bit accumulator, 14-step cycle). $9003 controls halt (bit 0) and global
 *   16x (bit 1) / 256x (bit 2, overrides bit 1) frequency shifts.
 * - The mapper exposes `audioMix` with `vrc6Pulse1` (0-15), `vrc6Pulse2`
 *   (0-15) and `vrc6Saw` (0-15). The pulses output their 4-bit volume units;
 *   the hardware 5-bit sawtooth output (accumulator >> 3, 0-31) is scaled to
 *   0-15 units by dropping its LSB (accumulator >> 4). `audioLevel` is the
 *   unnormalised hardware sum (0-61) for tests/debugging.
 *
 * Audio clocks on every CPU cycle (unless $9003 bit 0 freezes all three
 * oscillators); state and save-state support are deterministic.
 */
import { Mapper } from './Mapper.js';

export const VRC6_PULSE_DUTY_STEPS = 16;
export const VRC6_SAW_STEPS = 14;

/** One VRC6 pulse channel (two instances in Vrc6Audio). */
export class Vrc6Pulse {
  constructor() {
    this.reset();
  }

  reset() {
    this.volume = 0;
    this.dutyCycle = 0;
    this.ignoreDuty = false;
    this.frequency = 1;
    this.enabled = false;
    this.timer = 1;
    this.step = 0;
    this.frequencyShift = 0;
  }

  /** Write a normalized register (offset 0 = control, 1 = period low, 2 = period high/enable). */
  writeReg(offset, value) {
    value &= 0xff;
    switch (offset & 3) {
      case 0:
        this.volume = value & 0x0f;
        this.dutyCycle = (value >> 4) & 0x07;
        this.ignoreDuty = (value & 0x80) !== 0;
        break;
      case 1:
        this.frequency = (this.frequency & 0x0f00) | value;
        break;
      case 2:
        this.frequency = (this.frequency & 0x00ff) | ((value & 0x0f) << 8);
        this.enabled = (value & 0x80) !== 0;
        if (!this.enabled) this.step = 0;
        break;
      default:
        break;
    }
  }

  setFrequencyShift(shift) {
    this.frequencyShift = shift & 0x0f;
  }

  /** Advance one CPU cycle. Disabled channels freeze their timer. */
  clock() {
    if (!this.enabled) return;
    this.timer -= 1;
    if (this.timer === 0) {
      this.step = (this.step + 1) & 0x0f;
      this.timer = (this.frequency >> this.frequencyShift) + 1;
    }
  }

  /** Current 4-bit pulse output (volume while enabled and duty says on). */
  get output() {
    if (!this.enabled) return 0;
    if (this.ignoreDuty) return this.volume;
    return this.step <= this.dutyCycle ? this.volume : 0;
  }

  saveState() {
    return {
      volume: this.volume,
      dutyCycle: this.dutyCycle,
      ignoreDuty: this.ignoreDuty,
      frequency: this.frequency,
      enabled: this.enabled,
      timer: this.timer,
      step: this.step,
      frequencyShift: this.frequencyShift,
    };
  }

  loadState(state) {
    if (!state) return;
    this.volume = state.volume ?? 0;
    this.dutyCycle = state.dutyCycle ?? 0;
    this.ignoreDuty = state.ignoreDuty ?? false;
    this.frequency = state.frequency ?? 1;
    this.enabled = state.enabled ?? false;
    this.timer = state.timer ?? 1;
    this.step = state.step ?? 0;
    this.frequencyShift = state.frequencyShift ?? 0;
  }
}

/** VRC6 sawtooth channel: 8-bit accumulator, 6 additions then reset every 14 steps. */
export class Vrc6Saw {
  constructor() {
    this.reset();
  }

  reset() {
    this.accumulatorRate = 0;
    this.accumulator = 0;
    this.frequency = 1;
    this.enabled = false;
    this.timer = 1;
    this.step = 0;
    this.frequencyShift = 0;
  }

  /** Write a normalized register (offset 0 = rate, 1 = period low, 2 = period high/enable). */
  writeReg(offset, value) {
    value &= 0xff;
    switch (offset & 3) {
      case 0:
        this.accumulatorRate = value & 0x3f;
        break;
      case 1:
        this.frequency = (this.frequency & 0x0f00) | value;
        break;
      case 2:
        this.frequency = (this.frequency & 0x00ff) | ((value & 0x0f) << 8);
        this.enabled = (value & 0x80) !== 0;
        if (!this.enabled) {
          // Clearing E forces the accumulator to zero and resets the phase;
          // the frequency divider is not reset.
          this.accumulator = 0;
          this.step = 0;
        }
        break;
      default:
        break;
    }
  }

  setFrequencyShift(shift) {
    this.frequencyShift = shift & 0x0f;
  }

  /** Advance one CPU cycle. Disabled channels freeze their timer. */
  clock() {
    if (!this.enabled) return;
    this.timer -= 1;
    if (this.timer === 0) {
      this.step = (this.step + 1) % VRC6_SAW_STEPS;
      this.timer = (this.frequency >> this.frequencyShift) + 1;
      if (this.step === 0) {
        this.accumulator = 0;
      } else if ((this.step & 1) === 0) {
        this.accumulator = (this.accumulator + this.accumulatorRate) & 0xff;
      }
    }
  }

  /** Hardware 5-bit sawtooth output (accumulator bits 7-3), 0-31. */
  get rawOutput() {
    return this.enabled ? (this.accumulator >> 3) & 0x1f : 0;
  }

  /** Sawtooth output in 0-15 mixer units (hardware 5-bit value scaled by 1/2). */
  get output() {
    return this.enabled ? (this.accumulator >> 4) & 0x0f : 0;
  }

  saveState() {
    return {
      accumulatorRate: this.accumulatorRate,
      accumulator: this.accumulator,
      frequency: this.frequency,
      enabled: this.enabled,
      timer: this.timer,
      step: this.step,
      frequencyShift: this.frequencyShift,
    };
  }

  loadState(state) {
    if (!state) return;
    this.accumulatorRate = state.accumulatorRate ?? 0;
    this.accumulator = state.accumulator ?? 0;
    this.frequency = state.frequency ?? 1;
    this.enabled = state.enabled ?? false;
    this.timer = state.timer ?? 1;
    this.step = state.step ?? 0;
    this.frequencyShift = state.frequencyShift ?? 0;
  }
}

/** The three VRC6 audio channels plus global $9003 frequency control. */
export class Vrc6Audio {
  constructor() {
    this.pulse1 = new Vrc6Pulse();
    this.pulse2 = new Vrc6Pulse();
    this.saw = new Vrc6Saw();
    this.reset();
  }

  reset() {
    this.pulse1.reset();
    this.pulse2.reset();
    this.saw.reset();
    this.halted = false;
    this.frequencyShift = 0;
  }

  /** Write a register using its normalized (mapper 24) address. */
  writeRegister(address, value) {
    const normalized = address & 0xf003;
    value &= 0xff;
    switch (normalized) {
      case 0x9000:
      case 0x9001:
      case 0x9002:
        this.pulse1.writeReg(normalized, value);
        break;
      case 0x9003: {
        this.halted = (value & 0x01) !== 0;
        // 256x (bit 2) overrides 16x (bit 1); both right-shift the 12-bit period.
        const shift = (value & 0x04) !== 0 ? 8 : (value & 0x02) !== 0 ? 4 : 0;
        this.frequencyShift = shift;
        this.pulse1.setFrequencyShift(shift);
        this.pulse2.setFrequencyShift(shift);
        this.saw.setFrequencyShift(shift);
        break;
      }
      case 0xa000:
      case 0xa001:
      case 0xa002:
        this.pulse2.writeReg(normalized, value);
        break;
      case 0xb000:
      case 0xb001:
      case 0xb002:
        this.saw.writeReg(normalized, value);
        break;
      default:
        break;
    }
  }

  /** Advance all three channels by one CPU cycle (halt freezes the oscillators). */
  clock() {
    if (this.halted) return;
    this.pulse1.clock();
    this.pulse2.clock();
    this.saw.clock();
  }

  /** Mixer units: pulses 0-15, saw scaled from its 5-bit output to 0-15. */
  get audioMix() {
    return {
      vrc6Pulse1: this.pulse1.output,
      vrc6Pulse2: this.pulse2.output,
      vrc6Saw: this.saw.output,
    };
  }

  /** Unnormalised VRC6 DAC sum in hardware units (0-15 + 0-15 + 0-31). */
  get audioLevel() {
    return this.pulse1.output + this.pulse2.output + this.saw.rawOutput;
  }

  saveState() {
    return {
      halted: this.halted,
      frequencyShift: this.frequencyShift,
      pulse1: this.pulse1.saveState(),
      pulse2: this.pulse2.saveState(),
      saw: this.saw.saveState(),
    };
  }

  loadState(state) {
    if (!state) return;
    this.halted = state.halted ?? false;
    this.frequencyShift = state.frequencyShift ?? 0;
    this.pulse1.loadState(state.pulse1);
    this.pulse2.loadState(state.pulse2);
    this.saw.loadState(state.saw);
    // Older/partial states may not carry per-channel shift fields.
    this.pulse1.frequencyShift = state.pulse1?.frequencyShift ?? this.frequencyShift;
    this.pulse2.frequencyShift = state.pulse2?.frequencyShift ?? this.frequencyShift;
    this.saw.frequencyShift = state.saw?.frequencyShift ?? this.frequencyShift;
  }
}

/** Shared VRC6 mapper core; subclasses register it as mapper 24 or 26. */
export class Vrc6 extends Mapper {
  constructor(cartridge, variant = 'VRC6a') {
    super(cartridge);
    this.name = variant;
    this.variant = variant;
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 8192 !== 0) {
      throw new Error(`VRC6 needs PRG ROM in 8 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % 1024 !== 0)) {
      throw new Error(`VRC6 needs CHR ROM in 1 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgBanks = prgLength / 8192;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 1024))
      : cartridge.chrRom.length / 1024;
    this.audio = new Vrc6Audio();
    this.reset();
  }

  reset() {
    this.prg16Bank = 0;
    this.prg8Bank = 0;
    this.chrRegs = new Uint8Array(8);
    // Banking style: mode 0, bit 5 set, CIRAM nametables; PRG RAM disabled.
    this.bankingMode = 0x20;
    this.irqLatch = 0;
    this.irqCounter = 0;
    this.irqEnable = false;
    this.irqMode = false;
    this.irqAckOnAck = false;
    this.irqPending = false;
    this.irqPrescaler = 341;
    this.audio.reset();
    this.restoreMirroring(this.cartridge.mirroring);
  }

  get irqLine() {
    return this.irqPending;
  }

  get audioMix() {
    return this.audio.audioMix;
  }

  get audioLevel() {
    return this.audio.audioLevel;
  }

  /** PRG RAM is enabled only while $B003 bit 7 is set. */
  prgRamEnabled() {
    return (this.bankingMode & 0x80) !== 0;
  }

  openBusByte() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) {
      if (!this.prgRamEnabled()) return this.openBusByte();
      return this.readPrgRam(address - 0x6000);
    }
    if (address < 0x8000) return this.openBusByte();
    return this.cartridge.prgRom[this.prgOffsetFor(address) % this.cartridge.prgRom.length];
  }

  /** PRG ROM byte offset for $8000-$FFFF (no modulo on the byte index itself). */
  prgOffsetFor(address) {
    const offset = address & 0x1fff;
    let bank;
    if (address < 0xa000) {
      bank = (this.prg16Bank & 0x0f) * 2;
    } else if (address < 0xc000) {
      bank = (this.prg16Bank & 0x0f) * 2 + 1;
    } else if (address < 0xe000) {
      bank = this.prg8Bank & 0x1f;
    } else {
      bank = this.prgBanks - 1;
    }
    bank %= this.prgBanks;
    return bank * 0x2000 + offset;
  }

  /**
   * Normalize a CPU address for register decoding. VRC6a uses A0/A1 straight;
   * VRC6b swaps A0 and A1 before applying the $F003 mirror mask.
   */
  normalizeRegister(address) {
    let addr = address;
    if (this.variant === 'VRC6b') {
      addr = (addr & 0xfffc) | ((addr & 0x01) << 1) | ((addr & 0x02) >> 1);
    }
    return addr & 0xf003;
  }

  cpuWrite(address, value) {
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      if (this.prgRamEnabled()) this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address < 0x8000) return;
    const reg = this.normalizeRegister(address);
    switch (reg) {
      case 0x8000:
      case 0x8001:
      case 0x8002:
      case 0x8003:
        this.prg16Bank = value & 0x0f;
        break;
      case 0xc000:
      case 0xc001:
      case 0xc002:
      case 0xc003:
        this.prg8Bank = value & 0x1f;
        break;
      case 0xb003:
        this.bankingMode = value;
        this.applyMirroringFromBankingMode();
        break;
      case 0xd000:
      case 0xd001:
      case 0xd002:
      case 0xd003:
        this.chrRegs[reg & 0x03] = value;
        break;
      case 0xe000:
      case 0xe001:
      case 0xe002:
      case 0xe003:
        this.chrRegs[4 + (reg & 0x03)] = value;
        break;
      case 0xf000:
        this.irqLatch = value;
        break;
      case 0xf001:
        this.writeIrqControl(value);
        break;
      case 0xf002:
        this.acknowledgeIrq();
        break;
      default:
        // $9000-$9003, $A000-$A002, $B000-$B002 audio registers.
        if (
          (reg >= 0x9000 && reg <= 0x9003) ||
          (reg >= 0xa000 && reg <= 0xa002) ||
          (reg >= 0xb000 && reg <= 0xb002)
        ) {
          this.audio.writeRegister(reg, value);
        }
        break;
    }
  }

  /** CIRAM nametable mirroring from the VRC6 $B003 mode-0 bits (commercial games). */
  applyMirroringFromBankingMode() {
    // Bit 4 selects CHR-ROM nametables, which are not modelled here; keep the
    // current CIRAM mirroring in that case.
    if ((this.bankingMode & 0x10) !== 0) return;
    let mirroring;
    switch (this.bankingMode & 0x0c) {
      case 0x00:
        mirroring = 'vertical';
        break;
      case 0x04:
        mirroring = 'horizontal';
        break;
      case 0x08:
        mirroring = 'single';
        break;
      default:
        mirroring = 'single-high';
        break;
    }
    this.setMirroring(mirroring);
  }

  /** 1 KiB CHR bank index for a PPU $0000-$1FFF address. */
  chrBankFor(address) {
    address &= 0x1fff;
    const mode = this.bankingMode & 0x03;
    const passA10 = (this.bankingMode & 0x20) !== 0;
    let bank;
    if (mode === 0) {
      bank = this.chrRegs[address >> 10];
    } else if (mode === 1) {
      const regIndex = address >> 11; // 2 KiB windows R0-R3
      const pairPage = (address >> 10) & 1;
      bank = this.chrRegs[regIndex] & 0xff;
      if (passA10) bank = (bank & 0xfe) | pairPage;
    } else {
      if (address < 0x1000) {
        bank = this.chrRegs[address >> 10]; // 1 KiB windows R0-R3
      } else {
        const regIndex = 4 + ((address >> 11) & 1); // 2 KiB windows R4/R5
        const pairPage = (address >> 10) & 1;
        bank = this.chrRegs[regIndex] & 0xff;
        if (passA10) bank = (bank & 0xfe) | pairPage;
      }
    }
    return bank % this.chrBanks;
  }

  ppuRead(address) {
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * 0x400 + (address & 0x03ff);
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * 0x400 + (address & 0x03ff);
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  // --- VRC IRQ -------------------------------------------------------------

  writeIrqControl(value) {
    this.irqMode = (value & 0x04) !== 0;
    this.irqEnable = (value & 0x02) !== 0;
    this.irqAckOnAck = (value & 0x01) !== 0;
    // Any write acknowledges a pending IRQ and resets the prescaler.
    this.irqPending = false;
    this.irqPrescaler = 341;
    if (this.irqEnable) this.irqCounter = this.irqLatch & 0xff;
  }

  acknowledgeIrq() {
    this.irqPending = false;
    this.irqEnable = this.irqAckOnAck;
    // Acknowledge writes do not touch the counter or prescaler.
  }

  clockIrqCounter() {
    if (this.irqCounter === 0xff) {
      this.irqCounter = this.irqLatch & 0xff;
      this.irqPending = true;
    } else {
      this.irqCounter = (this.irqCounter + 1) & 0xff;
    }
  }

  clockIrqCycle() {
    if (!this.irqEnable) return;
    if (this.irqMode) {
      this.clockIrqCounter();
      return;
    }
    this.irqPrescaler -= 3;
    if (this.irqPrescaler <= 0) {
      this.irqPrescaler += 341;
      this.clockIrqCounter();
    }
  }

  /** Advance IRQ timer and all three audio channels by CPU cycles. */
  advanceCpuCycles(cycles) {
    const count = Math.max(0, Math.trunc(Number(cycles) || 0));
    for (let i = 0; i < count; i++) {
      this.clockIrqCycle();
      this.audio.clock();
    }
  }

  saveState() {
    return {
      variant: this.variant,
      prg16Bank: this.prg16Bank,
      prg8Bank: this.prg8Bank,
      chrRegs: Array.from(this.chrRegs),
      bankingMode: this.bankingMode,
      mirroring: this.mirroring,
      irqLatch: this.irqLatch,
      irqCounter: this.irqCounter,
      irqEnable: this.irqEnable,
      irqMode: this.irqMode,
      irqAckOnAck: this.irqAckOnAck,
      irqPending: this.irqPending,
      irqPrescaler: this.irqPrescaler,
      audio: this.audio.saveState(),
    };
  }

  loadState(state) {
    if (!state) return;
    this.prg16Bank = (state.prg16Bank ?? 0) & 0x0f;
    this.prg8Bank = (state.prg8Bank ?? 0) & 0x1f;
    this.chrRegs.fill(0);
    if (Array.isArray(state.chrRegs)) {
      this.chrRegs.set(state.chrRegs.slice(0, 8).map((v) => v & 0xff));
    }
    this.bankingMode = state.bankingMode ?? 0x20;
    this.irqLatch = state.irqLatch ?? 0;
    this.irqCounter = state.irqCounter ?? 0;
    this.irqEnable = state.irqEnable ?? false;
    this.irqMode = state.irqMode ?? false;
    this.irqAckOnAck = state.irqAckOnAck ?? false;
    this.irqPending = state.irqPending ?? false;
    this.irqPrescaler = state.irqPrescaler ?? 341;
    if (state.audio) this.audio.loadState(state.audio);
    else this.audio.reset();
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}
