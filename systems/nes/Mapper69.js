/**
 * PolyCore – NES mapper 69 (Sunsoft FME-7 / Sunsoft 5A / Sunsoft 5B).
 *
 * FME-7 banking:
 * - $8000-$9FFF writes the 4-bit command register; $A000-$BFFF writes the
 *   command parameter (commits the command).
 * - Commands $0-$7 select eight 1 KiB CHR banks for PPU $0000-$1FFF.
 * - Command $8 controls the CPU $6000-$7FFF window:
 *   bits 0-5 bank, bit 6 RAM/ROM select (0 ROM, 1 RAM), bit 7 RAM enable.
 *   With RAM selected but disabled (bit 7 clear) reads return open bus and
 *   writes are ignored; with ROM selected the selected 8 KiB PRG bank is
 *   mapped read-only.
 * - Commands $9-$B select 8 KiB PRG banks at $8000, $A000 and $C000;
 *   $E000-$FFFF is fixed to the last 8 KiB PRG bank. Both ROM and RAM bank
 *   numbers wrap modulo the available banks.
 * - Command $C selects nametable mirroring: 0 vertical, 1 horizontal,
 *   2 single (lower), 3 single-high. (Mesen, MAME, BizHawk, QuickNES and
 *   hardware HDL all decode 0=vertical, 1=horizontal; NESdev's table text
 *   has the A10/A11 labels swapped.)
 * - Commands $D-$F control the 16-bit CPU-cycle IRQ counter. Command $D:
 *   bit 7 counter enable, bit 0 IRQ output enable; every write to command
 *   $D acknowledges a pending IRQ. Commands $E/$F set the low/high counter
 *   byte directly. When enabled the counter decrements once per CPU cycle;
 *   wrapping $0000 -> $FFFF raises the IRQ line if IRQ output is enabled.
 *
 * Sunsoft 5B audio:
 * - Writes to $C000-$DFFF select one of 16 internal YM2149F-style registers
 *   (bits 0-3); a nonzero upper nibble disables subsequent writes to
 *   $E000-$FFFF (YM2149F write gating). $E000 writes the selected register.
 * - Registers $00-$05 are three 12-bit tone periods (low byte, high nibble),
 *   $06 is the 5-bit noise period, $07 mixes tone/noise per channel (1
 *   disables), $08-$0A hold envelope-enable (bit 4) and 4-bit volume,
 *   $0B/$0C hold the 16-bit envelope period and $0D selects the envelope
 *   shape (continue, attack, alternate, hold) and resets the envelope.
 * - Tone and noise counters advance every 16 CPU clocks and toggle/output
 *   when they reach max(1, period), giving Clock/(32*period). Noise is a
 *   17-bit LFSR with taps at bits 0 and 3 (equivalent to NESdev's bits 16
 *   and 13 after the right shift). Envelope clocks every 16 CPU clocks with
 *   the same period rule and supplies a 5-bit level mapped to 4-bit volume
 *   units for the APU mixer.
 * - `audioMix` exposes `sunsoftPulse1`, `sunsoftPulse2`, `sunsoftPulse3`
 *   as signed channel outputs in -15..15 units (tone/noise gating, volume,
 *   envelope, logarithmic DAC, AC coupling and soft-knee amplifier applied),
 *   plus `sunsoftMix` (signed sum, -45..45) and `sunsoftNoise` (0 or 15) as
 *   a raw noise LFSR monitor. Noise is already folded into the channel
 *   outputs according to register $07; do not add `sunsoftNoise` separately
 *   to the mix. `audioLevel` is `sunsoftMix`.
 * - Amplifier model (analog 5B output path, updated once per 16-CPU-cycle
 *   generator tick):
 *   1. Each channel uses a 32-step logarithmic DAC, 1.5 dB per step. Volume
 *      v > 0 selects DAC level 2v+1 (volume 15 = level 31 = 0 dB); levels 0
 *      and 1 are muted. The envelope unit replaces the volume field with its
 *      raw 5-bit level.
 *   2. The three channels are summed linearly after a first-order ~20 Hz
 *      AC-coupling high-pass per channel.
 *   3. The sum passes a static soft-knee nonlinearity: threshold is twice
 *      the volume-12 amplitude (`2.24 * 10 ** (-9/20)`, about 0.7947) and
 *      ratio 2.7:1 (`g = (1 + excess/threshold) ** (1/2.7 - 1)`). There is
 *      no gain memory/release state in this static curve.
 *   4. A shared ~12 Hz output high-pass removes DC before scaling by 15.
 *   The result is bipolar, so `mixExpansionAudio` consumes `sunsoftMix`
 *   directly with its original nonlinear pulse mixer curve.
 * - The 5B audio path is present only on boards with at most 256 KiB PRG
 *   (Sunsoft 5B). The 512 KiB FME-7 has no audio; its $C000-$FFFF writes are
 *   ignored and `audioMix`/`audioLevel` stay silent. A 5A board (256 KiB,
 *   no audio) is indistinguishable from a 5B in iNES/NES 2.0 headers, so
 *   the audio path is enabled for all <=256 KiB images.
 * - I/O ports A/B are YM2149F registers $0E/$0F. Register $07 bits 6/7
 *   select output (1) or input (0) for port A/B; port output latches live in
 *   registers $0E/$0F and unconnected inputs read high via pull-ups (0xFF).
 *   On the 5B the CPU interface is write-only ($C000 select / $E000 data),
 *   so CPU reads of $C000-$FFFF still return PRG ROM. The internal port
 *   state is exposed through `readRegister()`/`readPort()` and `setPortInput()`
 *   and is included in save states.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const SUNSOFT5B_TONE_DIVIDER = 16;
export const SUNSOFT5B_CHANNELS = 3;
export const SUNSOFT5B_REGISTERS = 16;
export const SUNSOFT5B_CPU_CLOCK_HZ = 1789773;
export const SUNSOFT5B_DAC_STEPS = 32;
export const SUNSOFT5B_DAC_STEP_DB = 1.5;
export const SUNSOFT5B_HIGHPASS_HZ = 20;
export const SUNSOFT5B_OUTPUT_HIGHPASS_HZ = 12;
export const SUNSOFT5B_AMPLIFIER_THRESHOLD = 2.24 * 10 ** (-9 / 20);
export const SUNSOFT5B_AMPLIFIER_RATIO = 2.7;
export const SUNSOFT5B_OUTPUT_SCALE = 15;
const SUNSOFT5B_TICK_SECONDS = SUNSOFT5B_TONE_DIVIDER / SUNSOFT5B_CPU_CLOCK_HZ;
function highpassAlpha(cutoffHz) {
  return 1 / (1 + 2 * Math.PI * cutoffHz * SUNSOFT5B_TICK_SECONDS);
}
export const SUNSOFT5B_HIGHPASS_ALPHA = highpassAlpha(SUNSOFT5B_HIGHPASS_HZ);
export const SUNSOFT5B_OUTPUT_HIGHPASS_ALPHA = highpassAlpha(SUNSOFT5B_OUTPUT_HIGHPASS_HZ);
/** DAC level 0/1 mute, then 30 levels of 1.5 dB down to level 31 = 0 dB. */
export const SUNSOFT5B_DAC_LEVELS = Object.freeze(Array.from({ length: SUNSOFT5B_DAC_STEPS }, (_, level) =>
  level <= 1 ? 0 : 10 ** (-((SUNSOFT5B_DAC_STEPS - 1 - level) * SUNSOFT5B_DAC_STEP_DB) / 20)));

const MIRRORING_MODES = Object.freeze(['vertical', 'horizontal', 'single', 'single-high']);

function normalizeMirroring(mirroring) {
  return mirroring === 'four' ? 'vertical' : mirroring;
}

/** Standalone Sunsoft 5B (YM2149F-style) expansion audio generator. */
export class Sunsoft5bAudio {
  constructor() {
    this.reset();
  }

  reset() {
    this.registers = new Uint8Array(SUNSOFT5B_REGISTERS);
    this.registerSelect = 0;
    this.writeEnabled = true;
    this.prescaler = 0;
    this.toneCounters = new Uint16Array(SUNSOFT5B_CHANNELS);
    this.toneOutputs = [0, 0, 0];
    this.noiseCounter = 0;
    this.noiseLfsr = 1;
    this.noiseOutput = 0;
    this.envelopeCounter = 0;
    this.envelopeLevel = 31;
    this.envelopeDirection = -1;
    this.envelopeFinished = false;
    // Analog output path state: per-channel ~20 Hz AC coupling, static
    // soft-knee nonlinearity (no memory), shared ~12 Hz output AC coupling.
    this.channelHighPassInput = [0, 0, 0];
    this.channelHighPassOutput = [0, 0, 0];
    this.outputHighPassInput = 0;
    this.outputHighPassOutput = 0;
    this.channelMix = [0, 0, 0];
    this.mixTotal = 0;
    this._audioMix = Object.freeze({
      sunsoftPulse1: 0,
      sunsoftPulse2: 0,
      sunsoftPulse3: 0,
      sunsoftNoise: 0,
      sunsoftMix: 0,
    });
    // YM2149F port A/B input pin states (unconnected TTL pull-ups read high).
    this.portInputs = [0xff, 0xff];
  }

  /** Write the audio register-select port ($C000-$DFFF). */
  writeRegisterSelect(value) {
    value &= 0xff;
    this.registerSelect = value & 0x0f;
    this.writeEnabled = (value & 0xf0) === 0;
  }

  /** Write the audio data port ($E000-$FFFF). */
  writeData(value) {
    if (!this.writeEnabled) return;
    this.writeRegister(this.registerSelect, value);
  }

  /** Write one internal register (0..15) with hardware masks. */
  writeRegister(register, value) {
    const reg = register & 0x0f;
    const byte = value & 0xff;
    if (reg <= 5) {
      this.registers[reg] = reg & 1 ? byte & 0x0f : byte;
    } else if (reg === 6) {
      this.registers[6] = byte & 0x1f;
    } else if (reg === 7) {
      // Bits 0-5 are tone/noise disable; bits 6/7 are port A/B direction
      // (1 = output, 0 = input). Keep all bits for port control; the audio
      // path masks the mixer bits with 0x3f.
      this.registers[7] = byte;
    } else if (reg >= 8 && reg <= 10) {
      this.registers[reg] = byte & 0x1f;
    } else if (reg === 11) {
      this.registers[11] = byte;
    } else if (reg === 12) {
      this.registers[12] = byte;
    } else if (reg === 13) {
      this.registers[13] = byte & 0x0f;
      this.resetEnvelope();
    } else {
      // Ports $0E/$0F are I/O port A/B output latches. The port pins are
      // unconnected on the 5B, but register readback and direction follow
      // the YM2149F (register $07 bits 6/7).
      this.registers[reg] = byte;
    }
  }

  /** Set external input pin levels for port 0 (A / $0E) or 1 (B / $0F). */
  setPortInput(port, value) {
    const index = port === 1 ? 1 : 0;
    this.portInputs[index] = value & 0xff;
  }

  /** Set both port input pin bytes at once (A = $0E, B = $0F). */
  setPortInputs(portA, portB) {
    this.setPortInput(0, portA);
    this.setPortInput(1, portB);
  }

  /** True when port 0 (A) / 1 (B) is programmed as an output. */
  portIsOutput(port) {
    const index = port === 1 ? 1 : 0;
    const directionBit = index === 0 ? 6 : 7;
    return ((this.registers[7] >> directionBit) & 1) === 1;
  }

  /** Read port 0 (A) / 1 (B): output latch bits for outputs, pin bits for inputs. */
  readPort(port) {
    const index = port === 1 ? 1 : 0;
    if (this.portIsOutput(index)) return this.registers[14 + index] & 0xff;
    return this.portInputs[index] & 0xff;
  }

  /** Read an internal YM2149F register (ports return their mixed pin/latch state). */
  readRegister(register) {
    const reg = register & 0x0f;
    if (reg === 14) return this.readPort(0);
    if (reg === 15) return this.readPort(1);
    return this.registers[reg] & 0xff;
  }

  resetEnvelope() {
    const shape = this.registers[13] & 0x0f;
    const attack = (shape & 0x04) !== 0;
    this.envelopeCounter = 0;
    this.envelopeDirection = attack ? 1 : -1;
    this.envelopeLevel = attack ? 0 : 31;
    this.envelopeFinished = false;
  }

  tonePeriod(channel) {
    const index = (channel & 3) * 2;
    return this.registers[index] | ((this.registers[index + 1] & 0x0f) << 8);
  }

  noisePeriod() {
    return this.registers[6] & 0x1f;
  }

  envelopePeriod() {
    return this.registers[11] | (this.registers[12] << 8);
  }

  channelVolume(channel) {
    const value = this.registers[8 + channel] & 0x1f;
    if ((value & 0x10) !== 0) return this.envelopeLevel >> 1;
    return value & 0x0f;
  }

  channelOutput(channel) {
    const ch = channel & 3;
    const mixer = this.registers[7] & 0x3f;
    const toneEnabled = ((mixer >> ch) & 1) === 0;
    const noiseEnabled = ((mixer >> (ch + 3)) & 1) === 0;
    const toneOn = toneEnabled ? this.toneOutputs[ch] !== 0 : true;
    const noiseOn = noiseEnabled ? this.noiseOutput !== 0 : true;
    if (!toneOn || !noiseOn) return 0;
    return this.channelVolume(ch);
  }

  /** DAC level selected by volume/envelope for a channel (0..31). */
  channelDacLevel(channel) {
    const value = this.registers[8 + (channel & 3)] & 0x1f;
    if ((value & 0x10) !== 0) return this.envelopeLevel & 0x1f;
    const volume = value & 0x0f;
    if (volume === 0) return 0;
    return Math.min(31, 2 * volume + 1);
  }

  /** Logarithmic DAC amplitude of a gated channel (0..1). */
  channelAmplitude(channel) {
    if (this.channelOutput(channel) === 0) return 0;
    return SUNSOFT5B_DAC_LEVELS[this.channelDacLevel(channel)] ?? 0;
  }

  /** Apply one analog-path update after the 16-cycle generator tick. */
  updateAmplifier() {
    let sum = 0;
    for (let ch = 0; ch < SUNSOFT5B_CHANNELS; ch++) {
      const amplitude = this.channelAmplitude(ch);
      const previousIn = this.channelHighPassInput[ch];
      const highPassed = SUNSOFT5B_HIGHPASS_ALPHA *
        (this.channelHighPassOutput[ch] + amplitude - previousIn);
      this.channelHighPassInput[ch] = amplitude;
      this.channelHighPassOutput[ch] = highPassed;
      sum += highPassed;
    }
    // Static soft-knee nonlinearity on the summed channels.
    const magnitude = Math.abs(sum);
    let shaped = sum;
    if (magnitude > SUNSOFT5B_AMPLIFIER_THRESHOLD) {
      const excess = magnitude - SUNSOFT5B_AMPLIFIER_THRESHOLD;
      const gain = (1 + excess / SUNSOFT5B_AMPLIFIER_THRESHOLD) **
        (1 / SUNSOFT5B_AMPLIFIER_RATIO - 1);
      shaped = sum * gain;
    }
    // Shared output AC coupling (~12 Hz).
    const output = SUNSOFT5B_OUTPUT_HIGHPASS_ALPHA *
      (this.outputHighPassOutput + shaped - this.outputHighPassInput);
    this.outputHighPassInput = shaped;
    this.outputHighPassOutput = output;
    const scaled = output * SUNSOFT5B_OUTPUT_SCALE;
    const clampUnit = (value) => Math.max(-15, Math.min(15, value));
    let mixSum = 0;
    for (let ch = 0; ch < SUNSOFT5B_CHANNELS; ch++) {
      let value;
      if (ch === SUNSOFT5B_CHANNELS - 1) {
        value = scaled - mixSum;
      } else {
        value = magnitude > 1e-12
          ? scaled * (this.channelHighPassOutput[ch] / sum)
          : 0;
      }
      value = clampUnit(value);
      this.channelMix[ch] = value;
      mixSum += value;
    }
    this.mixTotal = mixSum;
    this._audioMix = Object.freeze({
      sunsoftPulse1: this.channelMix[0],
      sunsoftPulse2: this.channelMix[1],
      sunsoftPulse3: this.channelMix[2],
      // Monitor only: noise is already folded into the pulse outputs by $07.
      sunsoftNoise: this.noiseOutput ? 15 : 0,
      sunsoftMix: this.mixTotal,
    });
  }

  get audioMix() {
    return this._audioMix;
  }

  get audioLevel() {
    return this._audioMix.sunsoftMix;
  }

  clockNoise() {
    const feedback = (this.noiseLfsr & 1) ^ ((this.noiseLfsr >> 3) & 1);
    this.noiseLfsr = (this.noiseLfsr >> 1) | (feedback << 16);
    this.noiseOutput = this.noiseLfsr & 1;
  }

  completeEnvelopeRamp() {
    const shape = this.registers[13] & 0x0f;
    const continueFlag = (shape & 0x08) !== 0;
    const alternate = (shape & 0x02) !== 0;
    const hold = (shape & 0x01) !== 0;
    if (!continueFlag) {
      this.envelopeLevel = 0;
      this.envelopeFinished = true;
      return;
    }
    if (alternate) {
      this.envelopeDirection = -this.envelopeDirection;
      if (hold) {
        // Flip to the opposite end once, then hold.
        this.envelopeLevel = this.envelopeDirection > 0 ? 31 : 0;
        this.envelopeFinished = true;
        return;
      }
      this.envelopeLevel = this.envelopeDirection > 0 ? 0 : 31;
      return;
    }
    if (hold) {
      this.envelopeFinished = true;
      return;
    }
    // Continued sawtooth: restart from the starting end of the ramp.
    this.envelopeLevel = this.envelopeDirection > 0 ? 0 : 31;
  }

  stepEnvelope() {
    if (this.envelopeFinished) return;
    if (this.envelopeDirection > 0) {
      if (this.envelopeLevel >= 31) {
        this.completeEnvelopeRamp();
        return;
      }
      this.envelopeLevel += 1;
    } else {
      if (this.envelopeLevel <= 0) {
        this.completeEnvelopeRamp();
        return;
      }
      this.envelopeLevel -= 1;
    }
  }

  /** One 16-CPU-clock generator tick shared by tone, noise and envelope. */
  tickGenerators() {
    for (let ch = 0; ch < SUNSOFT5B_CHANNELS; ch++) {
      this.toneCounters[ch] += 1;
      if (this.toneCounters[ch] >= Math.max(1, this.tonePeriod(ch))) {
        this.toneCounters[ch] = 0;
        this.toneOutputs[ch] ^= 1;
      }
    }
    this.noiseCounter += 1;
    if (this.noiseCounter >= Math.max(1, this.noisePeriod())) {
      this.noiseCounter = 0;
      this.clockNoise();
    }
    this.envelopeCounter += 1;
    if (this.envelopeCounter >= Math.max(1, this.envelopePeriod())) {
      this.envelopeCounter = 0;
      this.stepEnvelope();
    }
    this.updateAmplifier();
  }

  /** Advance the audio generators by CPU cycles (including DMA cycles). */
  advanceCpuCycles(cycles) {
    let remaining = Math.max(0, Math.trunc(cycles));
    while (remaining > 0) {
      const step = Math.min(SUNSOFT5B_TONE_DIVIDER - this.prescaler, remaining);
      this.prescaler += step;
      remaining -= step;
      if (this.prescaler >= SUNSOFT5B_TONE_DIVIDER) {
        this.prescaler = 0;
        this.tickGenerators();
      }
    }
  }

  saveState() {
    return {
      registers: Array.from(this.registers),
      registerSelect: this.registerSelect,
      writeEnabled: this.writeEnabled,
      prescaler: this.prescaler,
      toneCounters: Array.from(this.toneCounters),
      toneOutputs: this.toneOutputs.slice(),
      noiseCounter: this.noiseCounter,
      noiseLfsr: this.noiseLfsr,
      noiseOutput: this.noiseOutput,
      envelopeCounter: this.envelopeCounter,
      envelopeLevel: this.envelopeLevel,
      envelopeDirection: this.envelopeDirection,
      envelopeFinished: this.envelopeFinished,
      channelHighPassInput: this.channelHighPassInput.slice(),
      channelHighPassOutput: this.channelHighPassOutput.slice(),
      outputHighPassInput: this.outputHighPassInput,
      outputHighPassOutput: this.outputHighPassOutput,
      channelMix: this.channelMix.slice(),
      mixTotal: this.mixTotal,
      portInputs: this.portInputs.slice(),
    };
  }

  loadState(state) {
    if (!state) return;
    if (Array.isArray(state.registers)) {
      const count = Math.min(state.registers.length, this.registers.length);
      for (let i = 0; i < count; i++) this.registers[i] = state.registers[i] & 0xff;
    }
    this.registerSelect = (state.registerSelect ?? 0) & 0x0f;
    this.writeEnabled = state.writeEnabled ?? true;
    this.prescaler = (state.prescaler ?? 0) & 0x0f;
    if (Array.isArray(state.toneCounters)) {
      for (let i = 0; i < SUNSOFT5B_CHANNELS; i++) {
        this.toneCounters[i] = (state.toneCounters[i] ?? 0) & 0xffff;
      }
    }
    if (Array.isArray(state.toneOutputs)) {
      this.toneOutputs = [0, 0, 0].map((_, i) => (state.toneOutputs[i] ? 1 : 0));
    }
    this.noiseCounter = (state.noiseCounter ?? 0) & 0xffff;
    this.noiseLfsr = (state.noiseLfsr ?? 1) & 0x1ffff;
    this.noiseOutput = state.noiseOutput ? 1 : 0;
    this.envelopeCounter = (state.envelopeCounter ?? 0) & 0xffff;
    this.envelopeLevel = Math.max(0, Math.min(31, state.envelopeLevel ?? 31));
    this.envelopeDirection = state.envelopeDirection === 1 ? 1 : -1;
    this.envelopeFinished = !!state.envelopeFinished;
    const readTriple = (value) => (Array.isArray(value)
      ? [0, 1, 2].map((i) => Number(value[i]) || 0)
      : [0, 0, 0]);
    this.channelHighPassInput = readTriple(state.channelHighPassInput);
    this.channelHighPassOutput = readTriple(state.channelHighPassOutput);
    this.outputHighPassInput = Number.isFinite(state.outputHighPassInput)
      ? state.outputHighPassInput
      : 0;
    this.outputHighPassOutput = Number.isFinite(state.outputHighPassOutput)
      ? state.outputHighPassOutput
      : 0;
    if (Array.isArray(state.channelMix)) {
      this.channelMix = [0, 1, 2].map((i) =>
        Math.max(-15, Math.min(15, Number(state.channelMix[i]) || 0)),
      );
    } else {
      this.channelMix = [0, 0, 0];
    }
    this.mixTotal = Number.isFinite(state.mixTotal)
      ? state.mixTotal
      : this.channelMix[0] + this.channelMix[1] + this.channelMix[2];
    this._audioMix = Object.freeze({
      sunsoftPulse1: this.channelMix[0],
      sunsoftPulse2: this.channelMix[1],
      sunsoftPulse3: this.channelMix[2],
      sunsoftNoise: this.noiseOutput ? 15 : 0,
      sunsoftMix: this.mixTotal,
    });
    if (Array.isArray(state.portInputs)) {
      this.portInputs = [0, 1].map((i) => (state.portInputs[i] ?? 0xff) & 0xff);
    } else {
      this.portInputs = [0xff, 0xff];
    }
  }
}

export class Mapper69 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'Sunsoft FME-7';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 8192 !== 0) {
      throw new Error(`Sunsoft FME-7 needs PRG ROM in 8 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % 1024 !== 0)) {
      throw new Error(
        `Sunsoft FME-7 needs CHR ROM in 1 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`,
      );
    }
    this.prgBanks = prgLength / 8192;
    this.audioSupported = prgLength <= 0x40000;
    this.silentAudioMix = Object.freeze({
      sunsoftPulse1: 0,
      sunsoftPulse2: 0,
      sunsoftPulse3: 0,
      sunsoftNoise: 0,
      sunsoftMix: 0,
    });
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 1024))
      : cartridge.chrRom.length / 1024;
    this.prgRamBanks = Math.max(1, Math.floor((cartridge.prgRam?.length ?? 0) / 8192));
    this.defaultMirroring = normalizeMirroring(cartridge.mirroring);
    this.audio = new Sunsoft5bAudio();
    this.reset();
  }

  reset() {
    this.command = 0;
    this.chrRegs = new Uint8Array(8);
    this.prgRegs = new Uint8Array(4); // command 8, 9, A, B (command 8 keeps full byte)
    this.irqCounter = 0;
    this.irqCounterEnabled = false;
    this.irqEnabled = false;
    this.irqPending = false;
    this.audio.reset();
    this.restoreMirroring(this.defaultMirroring);
  }

  get irqLine() {
    return this.irqPending;
  }

  get audioMix() {
    return this.audioSupported ? this.audio.audioMix : this.silentAudioMix;
  }

  get audioLevel() {
    return this.audioSupported ? this.audio.audioLevel : 0;
  }

  openBusByte() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  prgBankAt8000() {
    return this.prgRegs[1] & 0x3f;
  }

  prgBankAtA000() {
    return this.prgRegs[2] & 0x3f;
  }

  prgBankAtC000() {
    return this.prgRegs[3] & 0x3f;
  }

  prgBankAt6000() {
    return this.prgRegs[0] & 0x3f;
  }

  ramSelectedAt6000() {
    return (this.prgRegs[0] & 0x40) !== 0;
  }

  ramEnabledAt6000() {
    return (this.prgRegs[0] & 0x80) !== 0;
  }

  readPrgRamAt6000(offset) {
    const ram = this.cartridge.prgRam;
    if (!ram || ram.length === 0) return this.openBusByte();
    const index = (this.prgBankAt6000() * 0x2000 + (offset & 0x1fff)) % ram.length;
    return ram[index];
  }

  writePrgRamAt6000(offset, value) {
    const ram = this.cartridge.prgRam;
    if (!ram || ram.length === 0) return;
    const index = (this.prgBankAt6000() * 0x2000 + (offset & 0x1fff)) % ram.length;
    ram[index] = value & 0xff;
  }

  cpuRead(address) {
    if (address < 0x6000) return this.openBusByte();
    if (address < 0x8000) {
      if (this.ramSelectedAt6000()) {
        if (!this.ramEnabledAt6000()) return this.openBusByte();
        return this.readPrgRamAt6000(address - 0x6000);
      }
      const bank = this.prgBankAt6000() % this.prgBanks;
      return this.cartridge.prgRom[bank * 0x2000 + (address & 0x1fff)];
    }
    let bank;
    if (address < 0xa000) bank = this.prgBankAt8000();
    else if (address < 0xc000) bank = this.prgBankAtA000();
    else if (address < 0xe000) bank = this.prgBankAtC000();
    else bank = this.prgBanks - 1;
    bank %= this.prgBanks;
    return this.cartridge.prgRom[bank * 0x2000 + (address & 0x1fff)];
  }

  cpuWrite(address, value) {
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      if (this.ramSelectedAt6000() && this.ramEnabledAt6000()) {
        this.writePrgRamAt6000(address - 0x6000, value);
      }
      return;
    }
    if (address >= 0xc000 && address < 0xe000) {
      if (this.audioSupported) this.audio.writeRegisterSelect(value);
      return;
    }
    if (address >= 0xe000) {
      if (this.audioSupported) this.audio.writeData(value);
      return;
    }
    if (address < 0x8000) return;
    if (address < 0xa000) {
      this.command = value & 0x0f;
      return;
    }
    if (address >= 0xa000 && address < 0xc000) {
      this.commitCommand(this.command, value);
    }
  }

  commitCommand(command, value) {
    const cmd = command & 0x0f;
    if (cmd <= 7) {
      this.chrRegs[cmd] = value;
    } else if (cmd === 8) {
      this.prgRegs[0] = value;
    } else if (cmd >= 9 && cmd <= 11) {
      this.prgRegs[cmd - 8] = value & 0x3f;
    } else if (cmd === 12) {
      const mode = value & 0x03;
      this.setMirroring(MIRRORING_MODES[mode]);
    } else if (cmd === 13) {
      this.irqCounterEnabled = (value & 0x80) !== 0;
      this.irqEnabled = (value & 0x01) !== 0;
      // Every write to the IRQ control command acknowledges a pending IRQ.
      this.irqPending = false;
    } else if (cmd === 14) {
      this.irqCounter = (this.irqCounter & 0xff00) | value;
    } else if (cmd === 15) {
      this.irqCounter = (this.irqCounter & 0x00ff) | (value << 8);
    }
  }

  chrBankFor(address) {
    const window = (address >> 10) & 7;
    return this.chrRegs[window] % this.chrBanks;
  }

  ppuRead(address) {
    address &= 0x1fff;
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

  /** Advance the CPU-cycle IRQ counter and 5B audio by `cycles` CPU cycles. */
  advanceCpuCycles(cycles) {
    const count = Math.max(0, Math.trunc(cycles));
    if (count <= 0) return;
    if (this.irqCounterEnabled) {
      let remaining = count;
      while (remaining > 0) {
        const cyclesToWrap = this.irqCounter + 1;
        if (remaining < cyclesToWrap) {
          this.irqCounter -= remaining;
          remaining = 0;
        } else {
          remaining -= cyclesToWrap;
          this.irqCounter = 0xffff;
          if (this.irqEnabled) this.irqPending = true;
        }
      }
    }
    if (this.audioSupported) this.audio.advanceCpuCycles(count);
  }

  saveState() {
    return {
      command: this.command,
      chrRegs: Array.from(this.chrRegs),
      prgRegs: Array.from(this.prgRegs),
      mirroring: this.mirroring,
      irqCounter: this.irqCounter,
      irqCounterEnabled: this.irqCounterEnabled,
      irqEnabled: this.irqEnabled,
      irqPending: this.irqPending,
      audio: this.audio.saveState(),
    };
  }

  loadState(state) {
    if (!state) return;
    this.command = (state.command ?? 0) & 0x0f;
    if (Array.isArray(state.chrRegs)) {
      for (let i = 0; i < this.chrRegs.length; i++) this.chrRegs[i] = (state.chrRegs[i] ?? 0) & 0xff;
    }
    if (Array.isArray(state.prgRegs)) {
      for (let i = 0; i < this.prgRegs.length; i++) this.prgRegs[i] = (state.prgRegs[i] ?? 0) & 0xff;
    }
    this.irqCounter = (state.irqCounter ?? 0) & 0xffff;
    this.irqCounterEnabled = !!state.irqCounterEnabled;
    this.irqEnabled = !!state.irqEnabled;
    this.irqPending = !!state.irqPending;
    this.audio.loadState(state.audio);
    this.restoreMirroring(state.mirroring ?? this.defaultMirroring);
  }
}

registerMapper(69, Mapper69);
