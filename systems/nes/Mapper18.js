/**
 * PolyCore – NES mapper 18 (Jaleco SS88006).
 *
 * The SS88006 is a scrambled VRC4-like ASIC with nibble-written registers:
 * only CPU A12-A14 and A0-A1 reach the mapper, so every register pair lives
 * at `addr & $F003` (A2-A11 ignored).
 *
 * PRG ROM (8 KiB banks, up to 512 KiB):
 * - $8000 low/high nibbles -> register 0 at CPU $8000-$9FFF
 * - $A000 low/high nibbles -> register 1 at CPU $A000-$BFFF
 * - $C000 low/high nibbles -> register 2 at CPU $C000-$DFFF
 * - $E000-$FFFF is fixed to the last 8 KiB PRG bank.
 * Each bank uses 6 bits: low four bits at the even address, high two bits at
 * the following odd address.
 *
 * CHR ROM/RAM (1 KiB banks, up to 256 KiB):
 * - Eight 8-bit registers with full low/high nibble pairs at $A000/$A001
 *   through $D002/$D003, covering PPU $0000-$1FFF in 1 KiB windows.
 *
 * Mirroring ($F002, bits 0-1): 0 horizontal, 1 vertical, 2 single (lower),
 * 3 single-high (upper). The iNES header mirroring is the reset default.
 *
 * PRG RAM ($6000-$7FFF, 8 KiB):
 * - $9002 bit 0: chip enable (0 = disabled, reads return CPU open bus)
 * - $9002 bit 1: write enable (1 = writes allowed; opposite of MMC3)
 * The register resets to 0 (RAM disabled) on power-up.
 *
 * IRQ (CPU-cycle countdown):
 * - $E000-$E003 write four nibbles of the 16-bit reload value, LSB first.
 * - $F000 reloads the counter from the reload value and acknowledges IRQ.
 * - $F001 bits: bit 0 enable counting, bit 1 12-bit counter, bit 2 8-bit
 *   counter, bit 3 4-bit counter (bit 3 overrides bit 2 overrides bit 1;
 *   none = 16-bit). Writes always acknowledge IRQ.
 * - While enabled, the counter decrements every CPU cycle. Only the low
 *   4/8/12/16 bits count; the upper bits are preserved. When the low part
 *   borrows from 0 to all ones, the IRQ line is asserted and the counter
 *   keeps running until acknowledged. `advanceCpuCycles()` is called by Nes.
 *
 * $F003 drives the board's uPD7755C/uPD7756C ADPCM speech chip:
 * bit 0 asserts /RESET (must stay asserted >=34 CPU cycles to reset the
 * chip), bit 1 asserts /START (the chip latches sample bits 2-7 when /START
 * is released, i.e. bit 1 goes 1 -> 0), and bits 2-7 carry the sample number.
 * /START is ignored while the chip is busy or for 23 CPU cycles after RESET
 * is released; /BUSY is not wired to the CPU. The chip decodes 4-bit ADPCM
 * nibbles high-nibble first with the uPD775x step/state tables at its 6 kHz
 * nominal rate and produces a 9-bit DAC level exposed as 0..15 expansion
 * audio units (`mapper18Adpcm`). The real chip's internal mask ROM is
 * undumpable, so this core ships a deterministic built-in 32 KiB sample set
 * (64 x 512 bytes) and accepts a replacement buffer via `cartridge.adpcmRom`.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const SS88006_PRG_MASK = 0x3f;
export const SS88006_IRQ_MASKS = Object.freeze([0xffff, 0x0fff, 0x00ff, 0x000f]);
export const SS88006_ADPCM_CPU_CLOCK = 1789773;
export const SS88006_ADPCM_SAMPLE_RATE = 6000;
export const SS88006_ADPCM_RESET_CYCLES = 34;
export const SS88006_ADPCM_START_INHIBIT_CYCLES = 23;
export const SS88006_ADPCM_SAMPLE_COUNT = 64;
export const SS88006_ADPCM_SAMPLE_BYTES = 512;
export const SS88006_ADPCM_STATE_TABLE = Object.freeze([-1, -1, 0, 0, 1, 2, 2, 3, -1, -1, 0, 0, 1, 2, 2, 3]);
export const SS88006_ADPCM_STEP_TABLE = Object.freeze([
  Object.freeze([0, 0, 1, 2, 3, 5, 7, 10, 0, 0, -1, -2, -3, -5, -7, -10]),
  Object.freeze([0, 1, 2, 3, 4, 6, 8, 13, 0, -1, -2, -3, -4, -6, -8, -13]),
  Object.freeze([0, 1, 2, 4, 5, 7, 10, 15, 0, -1, -2, -4, -5, -7, -10, -15]),
  Object.freeze([0, 1, 3, 4, 6, 9, 13, 19, 0, -1, -3, -4, -6, -9, -13, -19]),
  Object.freeze([0, 2, 3, 5, 8, 11, 15, 23, 0, -2, -3, -5, -8, -11, -15, -23]),
  Object.freeze([0, 2, 4, 7, 10, 14, 19, 29, 0, -2, -4, -7, -10, -14, -19, -29]),
  Object.freeze([0, 3, 5, 8, 12, 16, 22, 33, 0, -3, -5, -8, -12, -16, -22, -33]),
  Object.freeze([1, 4, 7, 10, 15, 20, 29, 43, -1, -4, -7, -10, -15, -20, -29, -43]),
  Object.freeze([1, 4, 8, 13, 18, 25, 35, 53, -1, -4, -8, -13, -18, -25, -35, -53]),
  Object.freeze([1, 6, 10, 16, 22, 31, 43, 64, -1, -6, -10, -16, -22, -31, -43, -64]),
  Object.freeze([2, 7, 12, 19, 27, 37, 51, 76, -2, -7, -12, -19, -27, -37, -51, -76]),
  Object.freeze([2, 9, 16, 24, 34, 46, 64, 96, -2, -9, -16, -24, -34, -46, -64, -96]),
  Object.freeze([3, 11, 19, 29, 41, 57, 79, 117, -3, -11, -19, -29, -41, -57, -79, -117]),
  Object.freeze([4, 13, 24, 36, 50, 69, 96, 143, -4, -13, -24, -36, -50, -69, -96, -143]),
  Object.freeze([4, 16, 29, 44, 62, 85, 118, 175, -4, -16, -29, -44, -62, -85, -118, -175]),
  Object.freeze([6, 20, 36, 54, 76, 104, 144, 214, -6, -20, -36, -54, -76, -104, -144, -214]),
]);

let cachedDefaultAdpcmRom = null;

/** Deterministic 32 KiB sample set used when no external ADPCM dump is supplied. */
export function defaultSs88006AdpcmRom() {
  if (cachedDefaultAdpcmRom) return cachedDefaultAdpcmRom;
  const rom = new Uint8Array(SS88006_ADPCM_SAMPLE_COUNT * SS88006_ADPCM_SAMPLE_BYTES);
  const nibbles = SS88006_ADPCM_SAMPLE_BYTES * 2;
  for (let sample = 0; sample < SS88006_ADPCM_SAMPLE_COUNT; sample++) {
    let state = 0;
    let dac = 0;
    const cycles = 2 + (sample & 7);
    let byte = 0;
    for (let n = 0; n < nibbles; n++) {
      const phase = ((n * cycles) / nibbles) % 1;
      const triangle = phase < 0.5 ? phase * 2 : 2 - phase * 2;
      const target = 8 + triangle * 495;
      let bestNibble = 0;
      let bestDistance = Infinity;
      let bestDac = dac;
      let bestState = state;
      for (let nibble = 0; nibble < 16; nibble++) {
        let nextDac = dac + SS88006_ADPCM_STEP_TABLE[state][nibble];
        if (nextDac < 0) nextDac = 0;
        else if (nextDac > 511) nextDac = 511;
        const distance = Math.abs(nextDac - target);
        if (distance < bestDistance) {
          let nextState = state + SS88006_ADPCM_STATE_TABLE[nibble];
          if (nextState < 0) nextState = 0;
          else if (nextState > 15) nextState = 15;
          bestDistance = distance;
          bestNibble = nibble;
          bestDac = nextDac;
          bestState = nextState;
        }
      }
      dac = bestDac;
      state = bestState;
      if (n & 1) {
        byte |= bestNibble;
        rom[sample * SS88006_ADPCM_SAMPLE_BYTES + (n >> 1)] = byte;
        byte = 0;
      } else {
        byte = bestNibble << 4;
      }
    }
  }
  cachedDefaultAdpcmRom = rom;
  return rom;
}

/** NEC uPD7755C/uPD7756C ADPCM speech channel model. */
export class Mapper18Adpcm {
  constructor(rom = null) {
    this.rom = rom instanceof Uint8Array && rom.length > 0 ? rom : defaultSs88006AdpcmRom();
    this.slotBytes = Math.max(1, Math.floor(this.rom.length / SS88006_ADPCM_SAMPLE_COUNT));
    this.reset();
  }

  reset() {
    this.resetAsserted = false;
    this.resetApplied = false;
    this.resetPulseCycles = 0;
    this.startAsserted = false;
    this.startInhibitCycles = 0;
    this.sampleNumber = 0;
    this.latchedSample = 0;
    this.busy = false;
    this.playing = false;
    this.position = 0;
    this.end = 0;
    this.currentByte = 0;
    this.nibbleHigh = true;
    this.state = 0;
    this.dac = 0;
    this.output = 0;
    this.clockAccumulator = 0;
  }

  /** Write the $F003 control register. */
  writeControl(value) {
    value &= 0xff;
    const reset = (value & 0x01) !== 0;
    const start = (value & 0x02) !== 0;
    this.sampleNumber = (value >> 2) & 0x3f;
    if (reset) {
      if (!this.resetAsserted) {
        this.resetAsserted = true;
        this.resetPulseCycles = 0;
        this.resetApplied = false;
      }
      this.startAsserted = start;
      return;
    }
    if (this.resetAsserted) {
      const heldLongEnough = this.resetPulseCycles >= SS88006_ADPCM_RESET_CYCLES;
      this.resetAsserted = false;
      this.resetPulseCycles = 0;
      this.resetApplied = false;
      if (heldLongEnough) {
        this.stopPlayback();
        this.startInhibitCycles = SS88006_ADPCM_START_INHIBIT_CYCLES;
      }
    }
    const releasedStart = this.startAsserted && !start;
    this.startAsserted = start;
    if (releasedStart) {
      if (this.startInhibitCycles > 0 || this.busy) return;
      this.latchedSample = (value >> 2) & 0x3f;
      this.startPlayback(this.latchedSample);
    }
  }

  startPlayback(sampleNumber) {
    const start = (sampleNumber & 0x3f) * this.slotBytes;
    if (start >= this.rom.length) return;
    this.position = start;
    this.end = Math.min(this.rom.length, start + this.slotBytes);
    this.currentByte = this.rom[this.position];
    this.nibbleHigh = true;
    this.state = 0;
    this.dac = 0;
    this.output = 0;
    this.playing = true;
    this.busy = true;
    this.latchedSample = sampleNumber & 0x3f;
    this.clockAccumulator = 0;
  }

  stopPlayback() {
    this.playing = false;
    this.busy = false;
    this.output = 0;
  }

  /** Decode one 4-bit ADPCM nibble (high nibble first). */
  clockNibble() {
    if (!this.playing || this.position >= this.end) {
      this.stopPlayback();
      return;
    }
    const nibble = this.nibbleHigh
      ? (this.currentByte >> 4) & 0x0f
      : this.currentByte & 0x0f;
    if (this.nibbleHigh) {
      this.nibbleHigh = false;
    } else {
      this.nibbleHigh = true;
      this.position += 1;
      if (this.position < this.end) this.currentByte = this.rom[this.position];
    }
    let dac = this.dac + SS88006_ADPCM_STEP_TABLE[this.state][nibble];
    if (dac < 0) dac = 0;
    else if (dac > 511) dac = 511;
    this.dac = dac;
    let state = this.state + SS88006_ADPCM_STATE_TABLE[nibble];
    if (state < 0) state = 0;
    else if (state > 15) state = 15;
    this.state = state;
    this.output = (dac >> 5) & 0x0f;
    if (this.position >= this.end) this.stopPlayback();
  }

  /** Advance the speech chip by CPU cycles (including DMA cycles). */
  advanceCpuCycles(cycles) {
    const count = Math.max(0, Math.trunc(Number(cycles) || 0));
    if (count === 0) return;
    if (this.resetAsserted) {
      this.resetPulseCycles += count;
      if (!this.resetApplied && this.resetPulseCycles >= SS88006_ADPCM_RESET_CYCLES) {
        this.resetApplied = true;
        this.stopPlayback();
        this.state = 0;
        this.dac = 0;
        this.output = 0;
        this.clockAccumulator = 0;
      }
      return;
    }
    let remaining = count;
    if (this.startInhibitCycles > 0) {
      const consumed = Math.min(remaining, this.startInhibitCycles);
      this.startInhibitCycles -= consumed;
      remaining -= consumed;
      if (remaining === 0) return;
    }
    if (!this.playing) return;
    this.clockAccumulator += remaining;
    const period = SS88006_ADPCM_CPU_CLOCK / SS88006_ADPCM_SAMPLE_RATE;
    while (this.playing && this.clockAccumulator >= period) {
      this.clockAccumulator -= period;
      this.clockNibble();
    }
  }

  saveState() {
    return {
      resetAsserted: this.resetAsserted,
      resetApplied: this.resetApplied,
      resetPulseCycles: this.resetPulseCycles,
      startAsserted: this.startAsserted,
      startInhibitCycles: this.startInhibitCycles,
      sampleNumber: this.sampleNumber,
      latchedSample: this.latchedSample,
      busy: this.busy,
      playing: this.playing,
      position: this.position,
      end: this.end,
      currentByte: this.currentByte,
      nibbleHigh: this.nibbleHigh,
      state: this.state,
      dac: this.dac,
      output: this.output,
      clockAccumulator: this.clockAccumulator,
    };
  }

  loadState(state) {
    if (!state) {
      this.reset();
      return;
    }
    this.resetAsserted = !!state.resetAsserted;
    this.resetApplied = !!state.resetApplied;
    this.resetPulseCycles = state.resetPulseCycles ?? 0;
    this.startAsserted = !!state.startAsserted;
    this.startInhibitCycles = state.startInhibitCycles ?? 0;
    this.sampleNumber = (state.sampleNumber ?? 0) & 0x3f;
    this.latchedSample = (state.latchedSample ?? 0) & 0x3f;
    this.busy = !!state.busy;
    this.playing = !!state.playing;
    this.position = state.position ?? 0;
    this.end = state.end ?? 0;
    this.currentByte = state.currentByte ?? 0;
    this.nibbleHigh = state.nibbleHigh ?? true;
    this.state = Math.max(0, Math.min(15, state.state ?? 0));
    this.dac = Math.max(0, Math.min(511, state.dac ?? 0));
    this.output = Math.max(0, Math.min(15, state.output ?? 0));
    this.clockAccumulator = Number.isFinite(state.clockAccumulator) ? state.clockAccumulator : 0;
  }
}

const MIRRORING_MODES = Object.freeze(['horizontal', 'vertical', 'single', 'single-high']);

export class Mapper18 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Jaleco SS88006';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 8192 !== 0) {
      throw new Error(`Jaleco SS88006 needs PRG ROM in 8 KiB banks, got ${prgLength} bytes`);
    }
    if (prgLength > 0x80000) {
      throw new Error(`Jaleco SS88006 supports at most 512 KiB PRG ROM, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength === 0 || chrLength % 1024 !== 0) {
        throw new Error(
          `Jaleco SS88006 needs CHR ROM in 1 KiB banks or CHR RAM, got ${chrLength} bytes`,
        );
      }
      if (chrLength > 0x40000) {
        throw new Error(`Jaleco SS88006 supports at most 256 KiB CHR ROM, got ${chrLength} bytes`);
      }
    }
    this.prgBanks = prgLength / 8192;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 1024))
      : cartridge.chrRom.length / 1024;
    this.adpcm = new Mapper18Adpcm(cartridge.adpcmRom ?? null);
    this._audioMix = { mapper18Adpcm: 0 };
    this.reset();
  }

  reset() {
    this.prgBankRegs = new Uint8Array(3);
    this.chrBankRegs = new Uint8Array(8);
    this.irqReloadNibbles = new Uint8Array(4);
    this.irqReloadValue = 0;
    this.irqCounter = 0;
    this.irqControl = 0;
    this.irqEnabled = false;
    this.irqMask = 0xffff;
    this.irqPending = false;
    this.wramProtect = 0;
    this.mirroringMode = MIRRORING_MODES.indexOf(this.cartridge.mirroring);
    if (this.mirroringMode < 0) this.mirroringMode = 0;
    this.soundRegister = 0;
    this.adpcm.reset();
    this._audioMix.mapper18Adpcm = 0;
    this.restoreMirroring(this.cartridge.mirroring);
  }

  get irqLine() {
    return this.irqPending;
  }

  get audioMix() {
    return this._audioMix;
  }

  get audioLevel() {
    return this.adpcm.output;
  }

  openBusByte() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) {
      if ((this.wramProtect & 1) === 0) return this.openBusByte();
      return this.readPrgRam(address - 0x6000);
    }
    if (address < 0x8000) return this.openBusByte();
    let bank;
    if (address < 0xa000) bank = this.prgBankRegs[0];
    else if (address < 0xc000) bank = this.prgBankRegs[1];
    else if (address < 0xe000) bank = this.prgBankRegs[2];
    else bank = this.prgBanks - 1;
    bank %= this.prgBanks;
    return this.cartridge.prgRom[bank * 0x2000 + (address & 0x1fff)];
  }

  cpuWrite(address, value) {
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      if (this.wramProtect === 0x03) this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address < 0x8000) return;
    const nibble = value & 0x0f;
    const high = (address & 0x01) !== 0;
    switch (address & 0xf003) {
      case 0x8000:
      case 0x8001:
        this.updatePrgBank(0, nibble, high);
        break;
      case 0x8002:
      case 0x8003:
        this.updatePrgBank(1, nibble, high);
        break;
      case 0x9000:
      case 0x9001:
        this.updatePrgBank(2, nibble, high);
        break;
      case 0x9002:
        this.wramProtect = value & 0x03;
        break;
      case 0xa000:
      case 0xa001:
        this.updateChrBank(0, nibble, high);
        break;
      case 0xa002:
      case 0xa003:
        this.updateChrBank(1, nibble, high);
        break;
      case 0xb000:
      case 0xb001:
        this.updateChrBank(2, nibble, high);
        break;
      case 0xb002:
      case 0xb003:
        this.updateChrBank(3, nibble, high);
        break;
      case 0xc000:
      case 0xc001:
        this.updateChrBank(4, nibble, high);
        break;
      case 0xc002:
      case 0xc003:
        this.updateChrBank(5, nibble, high);
        break;
      case 0xd000:
      case 0xd001:
        this.updateChrBank(6, nibble, high);
        break;
      case 0xd002:
      case 0xd003:
        this.updateChrBank(7, nibble, high);
        break;
      case 0xe000:
      case 0xe001:
      case 0xe002:
      case 0xe003:
        this.irqReloadNibbles[address & 3] = nibble;
        this.recomputeIrqReload();
        break;
      case 0xf000:
        this.irqCounter = this.irqReloadValue;
        this.irqPending = false;
        break;
      case 0xf001:
        this.irqControl = nibble;
        this.irqEnabled = (nibble & 0x01) !== 0;
        this.irqMask = SS88006_IRQ_MASKS[
          (nibble & 0x08) !== 0 ? 3 : (nibble & 0x04) !== 0 ? 2 : (nibble & 0x02) !== 0 ? 1 : 0
        ];
        this.irqPending = false;
        break;
      case 0xf002:
        this.mirroringMode = value & 0x03;
        this.setMirroring(MIRRORING_MODES[this.mirroringMode]);
        break;
      case 0xf003:
        this.soundRegister = value;
        this.adpcm.writeControl(value);
        this._audioMix.mapper18Adpcm = this.adpcm.output;
        break;
      default:
        break;
    }
  }

  updatePrgBank(bankNumber, nibble, high) {
    if (high) {
      this.prgBankRegs[bankNumber] =
        ((this.prgBankRegs[bankNumber] & 0x0f) | ((nibble & 0x03) << 4)) & SS88006_PRG_MASK;
    } else {
      this.prgBankRegs[bankNumber] =
        ((this.prgBankRegs[bankNumber] & 0x30) | nibble) & SS88006_PRG_MASK;
    }
  }

  updateChrBank(bankNumber, nibble, high) {
    if (high) {
      this.chrBankRegs[bankNumber] = (this.chrBankRegs[bankNumber] & 0x0f) | ((nibble & 0x0f) << 4);
    } else {
      this.chrBankRegs[bankNumber] = (this.chrBankRegs[bankNumber] & 0xf0) | nibble;
    }
  }

  recomputeIrqReload() {
    this.irqReloadValue =
      this.irqReloadNibbles[0] |
      (this.irqReloadNibbles[1] << 4) |
      (this.irqReloadNibbles[2] << 8) |
      (this.irqReloadNibbles[3] << 12);
  }

  /** Advance the CPU-cycle IRQ countdown and ADPCM channel by `cycles`. */
  advanceCpuCycles(cycles) {
    if (!(cycles > 0)) return;
    const steps = Math.trunc(cycles);
    if (steps <= 0) return;
    if (this.irqEnabled) {
      const mask = this.irqMask & 0xffff;
      const upperMask = (~mask) & 0xffff;
      for (let i = 0; i < steps; i++) {
        const low = this.irqCounter & mask;
        const next = (low - 1) & mask;
        this.irqCounter = (this.irqCounter & upperMask) | next;
        if (low === 0) this.irqPending = true;
      }
    }
    this.adpcm.advanceCpuCycles(steps);
    this._audioMix.mapper18Adpcm = this.adpcm.output;
  }

  /** Map a PPU pattern address to its 1 KiB CHR bank register. */
  chrBankFor(address) {
    const window = (address & 0x1fff) >> 10;
    return this.chrBankRegs[window] % this.chrBanks;
  }

  ppuRead(address) {
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * 0x400 + (address & 0x3ff);
    if (this.cartridge.hasChrRam) return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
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
      prgBankRegs: Array.from(this.prgBankRegs),
      chrBankRegs: Array.from(this.chrBankRegs),
      mirroring: this.mirroring,
      mirroringMode: this.mirroringMode,
      wramProtect: this.wramProtect,
      irqReloadNibbles: Array.from(this.irqReloadNibbles),
      irqReloadValue: this.irqReloadValue,
      irqCounter: this.irqCounter,
      irqControl: this.irqControl,
      irqEnabled: this.irqEnabled,
      irqMask: this.irqMask,
      irqPending: this.irqPending,
      soundRegister: this.soundRegister,
      adpcm: this.adpcm.saveState(),
    };
  }

  loadState(state) {
    if (!state) return;
    if (Array.isArray(state.prgBankRegs)) {
      for (let i = 0; i < 3; i++) this.prgBankRegs[i] = (state.prgBankRegs[i] ?? 0) & SS88006_PRG_MASK;
    }
    if (Array.isArray(state.chrBankRegs)) {
      for (let i = 0; i < 8; i++) this.chrBankRegs[i] = (state.chrBankRegs[i] ?? 0) & 0xff;
    }
    if (Array.isArray(state.irqReloadNibbles)) {
      for (let i = 0; i < 4; i++) this.irqReloadNibbles[i] = (state.irqReloadNibbles[i] ?? 0) & 0x0f;
      this.recomputeIrqReload();
    } else if (Number.isFinite(state.irqReloadValue)) {
      const reload = state.irqReloadValue & 0xffff;
      for (let i = 0; i < 4; i++) this.irqReloadNibbles[i] = (reload >> (i * 4)) & 0x0f;
      this.irqReloadValue = reload;
    }
    this.irqCounter = (state.irqCounter ?? 0) & 0xffff;
    this.irqControl = (state.irqControl ?? 0) & 0x0f;
    this.irqEnabled = !!state.irqEnabled;
    const control = this.irqControl;
    this.irqMask = SS88006_IRQ_MASKS[
      (control & 0x08) !== 0 ? 3 : (control & 0x04) !== 0 ? 2 : (control & 0x02) !== 0 ? 1 : 0
    ];
    this.irqPending = !!state.irqPending;
    this.wramProtect = (state.wramProtect ?? 0) & 0x03;
    this.soundRegister = (state.soundRegister ?? 0) & 0xff;
    if (state.adpcm) this.adpcm.loadState(state.adpcm);
    else this.adpcm.reset();
    this._audioMix.mapper18Adpcm = this.adpcm.output;
    const mirroring =
      state.mirroring ??
      (Number.isInteger(state.mirroringMode) ? MIRRORING_MODES[state.mirroringMode & 0x03] : undefined) ??
      this.cartridge.mirroring;
    this.mirroringMode = Number.isInteger(state.mirroringMode)
      ? state.mirroringMode & 0x03
      : Math.max(0, MIRRORING_MODES.indexOf(mirroring));
    this.restoreMirroring(mirroring);
  }
}

registerMapper(18, Mapper18);
