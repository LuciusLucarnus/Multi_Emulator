/**
 * PolyCore – NES mapper 85 (Konami VRC7).
 *
 * Faithful clean-room implementation based on the NESdev VRC7 and VRC7 audio
 * pages:
 * - PRG ROM: 8 KiB windows. $8000, $A000 and $C000 are switchable through
 *   $8000, $8010/$8008 and $9000 (6-bit bank numbers, modulo PRG size);
 *   $E000-$FFFF is fixed to the last 8 KiB bank. $6000-$7FFF is 8 KiB
 *   PRG RAM, enabled by $E000 bit 7 (reads return open bus and writes are
 *   ignored while protected).
 * - CHR ROM/RAM: eight 1 KiB windows selected by writes to $A000/$A008,
 *   $B000/$B008, $C000/$C008 and $D000/$D008 (8-bit bank numbers; the
 *   $x010 board wiring is folded to $x008 exactly like the VRC7a/VRC7b
 *   address-line difference). CHR RAM boards use the same mapping for
 *   reads and writes.
 * - Mirroring: $E000 bits 0-1 select vertical, horizontal, single-lower
 *   (one-screen A) and single-upper (one-screen B). The iNES header
 *   mirroring is the reset default.
 * - VRC IRQ (shared with VRC4/VRC6): latch $E008/$E010, control $F000
 *   (bit 2 = cycle mode, bit 1 = enable, bit 0 = enable-after-ack),
 *   acknowledge $F008/$F010. Scanline mode uses the 341-step prescaler
 *   stepping by -3 per CPU cycle (114/114/113 cadence); cycle mode clocks
 *   every CPU cycle. The counter increments and wraps $FF -> latch,
 *   raising IRQ. advanceCpuCycles(cycles) ticks IRQ and audio.
 * - Audio ($9010 select, $9030 data): the real VRC7 has SIX 2-operator FM
 *   channels (12 operators), not eight channels; each channel has a
 *   modulator and carrier. Registers are $00-$07 custom patch, $0F test,
 *   $10-$15 frequency low, $20-$25 sustain/trigger/octave/frequency high,
 *   $30-$35 instrument/volume. Instrument 0 selects the 8-byte custom patch;
 *   instruments 1-15 are the VRC7's hardwired ROM patch set (the 15 values
 *   dumped from silicon are in VRC7_PATCH_ROM below). Writing $E000 bit 6
 *   resets/silences the audio registers and ignores $9010/$9030 until bit 6
 *   is cleared.
 * - FM model: 2-operator phase modulation with per-operator envelope
 *   (attack/decay/sustain/release, key-rate scaling, sustain and release
 *   override), hardware multiplier table, feedback/modulation index table,
 *   sine/half-wave operator waveforms, key-level scaling, modulator output
 *   level, inverted 4-bit carrier volume and tremolo/vibrato LFO flags.
 *   Channels are updated at the VRC7's 49,716 Hz rate (one full channel
 *   scan every 72 VRC7 clocks, ~36 NES CPU cycles per sample), accumulating
 *   CPU cycles in advanceCpuCycles(). `audioMix` exposes six signed channel
 *   outputs (`vrc7Channels`, -15..15), their signed mean (`vrc7Mix`) and
 *   activity (`vrc7ActiveChannels`, `vrc7Level`); no APU file is touched
 *   here, the main integration mixes these fields as expansion audio.
 *
 * Audio write timing: the VRC7 register interface requires 6 CPU cycles of
 * quiet time after a write to $9010 (register select) and 42 CPU cycles after
 * a write to $9030 (data), before any further $9010/$9030 access. Writes in
 * that busy window are ignored and counted in `audioRejectedWrites`; the
 * exact CPU write cycle is used when Nes provides `cpuCycleProvider`, and
 * `advanceCpuCycles()` clocks the same window for standalone callers.
 *
 * VRC7b (submapper 1) lacks the audio resonator on real boards: its
 * $9010/$9030 writes are ignored and `audioMix`/`audioLevel` stay silent.
 * VRC7a (submapper 2) and unmarked boards use the audio path.
 *
 * Known simplifications: the 49716 Hz channel scan is treated as
 * simultaneous sample mixing, and exact OPLL dB tables/LFO waveforms are
 * approximated by deterministic linear envelopes and sine LFOs; the analog
 * DAC/output mixer is not modelled.
 */
import { Mapper, registerMapper } from './Mapper.js';

export const VRC7_PRG_BANK_SIZE = 0x2000;
export const VRC7_CHR_BANK_SIZE = 0x400;
export const VRC7_CHANNEL_COUNT = 6;
export const VRC7_OPERATORS_PER_CHANNEL = 2;
export const VRC7_OPERATOR_COUNT = VRC7_CHANNEL_COUNT * VRC7_OPERATORS_PER_CHANNEL;
export const VRC7_CUSTOM_PATCH_REGISTERS = 8;
export const VRC7_PATCH_COUNT = 16; // custom (0) + 15 built-in patches (1..15)
export const VRC7_BUILTIN_PATCH_COUNT = 15;
export const VRC7_SAMPLE_RATE = 49716;
export const VRC7_CPU_CLOCK = 1789773;
export const VRC7_SAMPLE_CYCLES = VRC7_CPU_CLOCK / VRC7_SAMPLE_RATE;
/** NESdev VRC7 audio-port quiet windows in CPU cycles. */
export const VRC7_SELECT_DELAY_CYCLES = 6;
export const VRC7_DATA_DELAY_CYCLES = 42;

/** Multiplier table from the VRC7/OPLL manual (0-15). */
export const VRC7_MULTIPLIER_TABLE = Object.freeze([
  0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 12, 12, 15, 15,
]);

/**
 * Feedback / modulation index table (radians) for the 3-bit FFF field.
 * NESdev: 0, π/16, π/8, π/4, π/2, π, 2π, 4π.
 */
export const VRC7_FEEDBACK_TABLE = Object.freeze([
  0, Math.PI / 16, Math.PI / 8, Math.PI / 4, Math.PI / 2, Math.PI, 2 * Math.PI, 4 * Math.PI,
]);

/**
 * Instrument ROM dump from the VRC7, index 0 is the custom patch slot.
 * Each row is eight bytes: regs $00-$07 as documented on NESdev.
 */
export const VRC7_PATCH_ROM = Object.freeze([
  Object.freeze([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]), // 0 custom
  Object.freeze([0x03, 0x21, 0x05, 0x06, 0xe8, 0x81, 0x42, 0x27]), // 1 Buzzy Bell
  Object.freeze([0x13, 0x41, 0x14, 0x0d, 0xd8, 0xf6, 0x23, 0x12]), // 2 Guitar
  Object.freeze([0x11, 0x11, 0x08, 0x08, 0xfa, 0xb2, 0x20, 0x12]), // 3 Wurly
  Object.freeze([0x31, 0x61, 0x0c, 0x07, 0xa8, 0x64, 0x61, 0x27]), // 4 Flute
  Object.freeze([0x32, 0x21, 0x1e, 0x06, 0xe1, 0x76, 0x01, 0x28]), // 5 Clarinet
  Object.freeze([0x02, 0x01, 0x06, 0x00, 0xa3, 0xe2, 0xf4, 0xf4]), // 6 Synth
  Object.freeze([0x21, 0x61, 0x1d, 0x07, 0x82, 0x81, 0x11, 0x07]), // 7 Trumpet
  Object.freeze([0x23, 0x21, 0x22, 0x17, 0xa2, 0x72, 0x01, 0x17]), // 8 Organ
  Object.freeze([0x35, 0x11, 0x25, 0x00, 0x40, 0x73, 0x72, 0x01]), // 9 Bells
  Object.freeze([0xb5, 0x01, 0x0f, 0x0f, 0xa8, 0xa5, 0x51, 0x02]), // A Vibes
  Object.freeze([0x17, 0xc1, 0x24, 0x07, 0xf8, 0xf8, 0x22, 0x12]), // B Vibraphone
  Object.freeze([0x71, 0x23, 0x11, 0x06, 0x65, 0x74, 0x18, 0x16]), // C Tutti
  Object.freeze([0x01, 0x02, 0xd3, 0x05, 0xc9, 0x95, 0x03, 0x02]), // D Fretless
  Object.freeze([0x61, 0x63, 0x0c, 0x00, 0x94, 0xc0, 0x33, 0xf6]), // E Synth Bass
  Object.freeze([0x21, 0x72, 0x0d, 0x00, 0xc1, 0xd5, 0x56, 0x06]), // F Sweep
]);

/** Decode the 8 patch bytes into modulator/carrier parameters. */
export function decodeVrc7Patch(bytes) {
  const b = bytes;
  const modulate = (flags, levelOrWave, ad, sr, isCarrier) => ({
    tremolo: (flags & 0x80) !== 0,
    vibrato: (flags & 0x40) !== 0,
    sustain: (flags & 0x20) !== 0,
    keyRateScale: (flags & 0x10) !== 0,
    multiplierIndex: flags & 0x0f,
    multiplier: VRC7_MULTIPLIER_TABLE[flags & 0x0f],
    keyLevelScale: (levelOrWave >> 6) & 0x03,
    outputLevel: isCarrier ? 0 : levelOrWave & 0x3f,
    waveform: isCarrier ? (levelOrWave >> 4) & 0x01 : (levelOrWave >> 3) & 0x01,
    feedback: isCarrier ? levelOrWave & 0x07 : 0,
    attackRate: (ad >> 4) & 0x0f,
    decayRate: ad & 0x0f,
    sustainLevel: (sr >> 4) & 0x0f,
    releaseRate: sr & 0x0f,
  });
  return {
    modulator: modulate(b[0], b[2], b[4], b[6], false),
    carrier: modulate(b[1], b[3], b[5], b[7], true),
  };
}

const PATCH_TABLE = Object.freeze(VRC7_PATCH_ROM.map(decodeVrc7Patch));
/** Fixed carrier phase-modulation depth (radians) for the 2-op FM pair. */
export const VRC7_CARRIER_MOD_INDEX = 2 * Math.PI;

// Precomputed tables for the exact same arithmetic as the original inline
// expressions. Reusing them avoids Math.pow/round per channel per sample.
const VRC7_PHASE_DIVISOR = Object.freeze(Array.from({ length: 8 }, (_, octave) => 2 ** (19 - octave)));
const VRC7_ATTACK_INV = Object.freeze(Array.from({ length: 16 }, (_, rate) =>
  1 / Math.max(1, Math.round(18000 / (1 + rate * rate)))));
const VRC7_DECAY_TICKS = Object.freeze(Array.from({ length: 16 }, (_, rate) =>
  Math.max(1, Math.round(30000 / (1 + rate * rate)))));
const VRC7_RELEASE_INV = Object.freeze(Array.from({ length: 16 }, (_, rate) =>
  1 / Math.max(1, Math.round(40000 / (1 + rate * rate)))));
const VRC7_SUSTAIN_LEVELS = Object.freeze(Array.from({ length: 16 }, (_, level) =>
  10 ** (-(level * 3) / 20)));
const VRC7_DECAY_STEP = Object.freeze(Array.from({ length: 16 }, (_, rate) =>
  Object.freeze(Array.from({ length: 16 }, (_, level) =>
    (1 - VRC7_SUSTAIN_LEVELS[level]) / VRC7_DECAY_TICKS[rate]))));
const VRC7_MOD_LEVEL_GAIN = Object.freeze(Array.from({ length: 64 }, (_, level) =>
  10 ** (-(level * 0.75) / 20)));
const VRC7_CARRIER_VOLUME_GAIN = Object.freeze(Array.from({ length: 16 }, (_, volume) =>
  10 ** (-(volume * 3) / 20)));
const VRC7_KSL_GAIN = Object.freeze(Array.from({ length: 4 }, (_, kk) =>
  Object.freeze(Array.from({ length: 8 }, (_, octave) =>
    kk === 0 ? 1 : 10 ** (-(kk * Math.max(0, octave - 1) * 1.5) / 20)))));

function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

function positiveMod(value, divisor) {
  return ((value % divisor) + divisor) % divisor;
}

/** Deterministic 2-operator FM channel state. */
export class Vrc7Channel {
  constructor(index) {
    this.index = index;
    this.reset();
  }

  reset() {
    this.regFreqLow = 0;
    this.regFreqHigh = 0;
    this.regInstrumentVolume = 0;
    this.frequency = 0;
    this.octave = 0;
    this.trigger = false;
    this.sustain = false;
    this.instrument = 0;
    this.volume = 0;
    this.freqValue = 0;
    this.modPhase = 0;
    this.carPhase = 0;
    this.prevMod1 = 0;
    this.prevMod2 = 0;
    this.envelope = {
      mod: { stage: 'off', level: 0 },
      car: { stage: 'off', level: 0 },
    };
    this.output = 0;
  }

  writeFreqLow(value) {
    this.regFreqLow = value & 0xff;
    this.updateFrequency();
  }

  writeFreqHigh(value) {
    this.regFreqHigh = value & 0xff;
    const nextTrigger = (value & 0x10) !== 0;
    this.sustain = (value & 0x20) !== 0;
    if (nextTrigger && !this.trigger) this.keyOn();
    else if (!nextTrigger && this.trigger) this.keyOff();
    this.trigger = nextTrigger;
    this.updateFrequency();
  }

  writeInstrumentVolume(value) {
    this.regInstrumentVolume = value & 0xff;
    this.instrument = (value >> 4) & 0x0f;
    this.volume = value & 0x0f;
  }

  updateFrequency() {
    this.frequency = ((this.regFreqHigh & 0x01) << 8) | this.regFreqLow;
    this.octave = (this.regFreqHigh >> 1) & 0x07;
    this.freqValue = this.octave * 512 + this.frequency;
  }

  keyOn() {
    this.modPhase = 0;
    this.carPhase = 0;
    this.prevMod1 = 0;
    this.prevMod2 = 0;
    this.envelope.mod.stage = 'attack';
    this.envelope.mod.level = 0;
    this.envelope.car.stage = 'attack';
    this.envelope.car.level = 0;
  }

  keyOff() {
    this.envelope.car.stage = 'release';
    if (!this.currentPatch().modulator.sustain) this.envelope.mod.stage = 'release';
  }

  currentPatch() {
    return PATCH_TABLE[this.instrument & 0x0f] || PATCH_TABLE[0];
  }
}

export class Vrc7Audio {
  constructor() {
    this.reset();
  }

  reset() {
    this.registerSelect = 0;
    this.patchBytes = new Uint8Array(VRC7_CUSTOM_PATCH_REGISTERS);
    this.testRegister = 0;
    this.channels = Array.from({ length: VRC7_CHANNEL_COUNT }, (_, i) => new Vrc7Channel(i));
    this.channelOutput = new Array(VRC7_CHANNEL_COUNT).fill(0);
    this.sampleAccumulator = 0;
    this.tremoloPhase = 0;
    this.vibratoPhase = 0;
    this._cachedCustomPatch = decodeVrc7Patch(Array.from(this.patchBytes));
    this._mix = {
      vrc7Channels: new Array(VRC7_CHANNEL_COUNT).fill(0),
      vrc7Mix: 0,
      vrc7ActiveChannels: 0,
      vrc7Level: 0,
    };
  }

  /** Soft reset caused by $E000 bit 6 (clears registers, keeps vibrato LFO). */
  resetRegisters() {
    const vibratoPhase = this.vibratoPhase;
    this.reset();
    this.vibratoPhase = vibratoPhase;
  }

  writeSelect(value) {
    this.registerSelect = value & 0xff;
  }

  writeData(value) {
    const reg = this.registerSelect;
    value &= 0xff;
    if (reg <= 0x07) {
      this.patchBytes[reg] = value;
      this._cachedCustomPatch = decodeVrc7Patch(Array.from(this.patchBytes));
    } else if (reg === 0x0f) {
      this.testRegister = value & 0x0f;
      if (value & 0x02) {
        this.tremoloPhase = 0;
        this.vibratoPhase = 0;
      }
    } else if (reg >= 0x10 && reg <= 0x15) {
      this.channels[reg - 0x10].writeFreqLow(value);
    } else if (reg >= 0x20 && reg <= 0x25) {
      this.channels[reg - 0x20].writeFreqHigh(value);
    } else if (reg >= 0x30 && reg <= 0x35) {
      this.channels[reg - 0x30].writeInstrumentVolume(value);
    }
    // Other register indices are ignored on VRC7 (e.g. $0E rhythm mode is
    // always treated as enabled and only the six FM channels are audible).
  }

  /** Effective VRC7 instrument bytes for a channel (custom or built-in ROM). */
  patchForChannel(channel) {
    if ((channel.instrument & 0x0f) === 0) return Array.from(this.patchBytes);
    return VRC7_PATCH_ROM[channel.instrument & 0x0f];
  }

  decodedPatchForChannel(channel) {
    const inst = channel.instrument & 0x0f;
    if (inst === 0) return this._cachedCustomPatch;
    return PATCH_TABLE[inst];
  }

  /** Advance the VRC7's 49,716 Hz sample tick. */
  tickSample() {
    const fastLfo = (this.testRegister & 0x08) !== 0;
    const lfoHold = (this.testRegister & 0x02) !== 0;
    const forceEnvelope = (this.testRegister & 0x01) !== 0;
    const forceZeroPhase = (this.testRegister & 0x04) !== 0;
    if (lfoHold) {
      this.tremoloPhase = 0;
      this.vibratoPhase = 0;
    } else {
      this.tremoloPhase += (fastLfo ? 64 : 1) * (3.7 / VRC7_SAMPLE_RATE);
      this.vibratoPhase += (fastLfo ? 1024 : 1) * (6.4 / VRC7_SAMPLE_RATE);
      this.tremoloPhase -= Math.floor(this.tremoloPhase);
      this.vibratoPhase -= Math.floor(this.vibratoPhase);
    }
    const tremoloAm = 0.5 - 0.5 * Math.cos(2 * Math.PI * this.tremoloPhase); // 0..1
    const vibrato = Math.sin(2 * Math.PI * this.vibratoPhase);

    for (let ch = 0; ch < VRC7_CHANNEL_COUNT; ch++) {
      const channel = this.channels[ch];
      const inst = channel.instrument & 0x0f;
      const patch = inst === 0 ? this._cachedCustomPatch : PATCH_TABLE[inst];
      const active = channel.trigger || channel.envelope.car.stage !== 'off';
      if (!active || channel.volume === undefined) {
        channel.output = 0;
        this.channelOutput[ch] = 0;
        continue;
      }
      if (channel.trigger) {
        // Key-on state is already initialised; keep envelopes advancing.
      }
      this.advanceOperatorEnvelope(channel, patch.modulator, 'mod', channel.octave, forceEnvelope);
      this.advanceOperatorEnvelope(channel, patch.carrier, 'car', channel.octave, forceEnvelope);
      if (
        channel.envelope.mod.stage === 'off' &&
        channel.envelope.car.stage === 'off' &&
        !channel.trigger
      ) {
        channel.output = 0;
        this.channelOutput[ch] = 0;
        continue;
      }
      if (forceZeroPhase) {
        // Test register bit 2 resets/holds phases at zero: envelopes keep
        // running, but the waveform output is silent (also clears feedback).
        channel.modPhase = 0;
        channel.carPhase = 0;
        channel.prevMod1 = 0;
        channel.prevMod2 = 0;
        channel.output = 0;
        this.channelOutput[ch] = 0;
        continue;
      }

      const base = channel.octave;
      const fnum = channel.frequency & 0x1ff;
      let vibratoScale = 1;
      if (patch.carrier.vibrato || patch.modulator.vibrato) {
        vibratoScale += vibrato * 0.005;
      }
      const phaseDivisor = VRC7_PHASE_DIVISOR[base] ?? 2 ** (19 - base);
      const phaseStep = (fnum / phaseDivisor) * vibratoScale;
      const modStep = phaseStep * patch.modulator.multiplier;
      const carStep = phaseStep * patch.carrier.multiplier;

      // The modulator always phase-modulates the carrier with a fixed depth;
      // the 3-bit feedback field controls self-feedback on the modulator.
      const modIndex = VRC7_CARRIER_MOD_INDEX;
      const fb = VRC7_FEEDBACK_TABLE[patch.carrier.feedback & 0x07];
      const fbInput = (channel.prevMod1 + channel.prevMod2) * 0.5 * fb;
      channel.modPhase += modStep;
      channel.modPhase -= Math.floor(channel.modPhase);
      const modEnv = forceEnvelope ? 1 : channel.envelope.mod.level;
      const modKsl = VRC7_KSL_GAIN[patch.modulator.keyLevelScale & 0x03]?.[base & 0x07] ??
        keyLevelScaleGain(patch.modulator.keyLevelScale, base);
      const modLevel = VRC7_MOD_LEVEL_GAIN[patch.modulator.outputLevel & 0x3f] ??
        10 ** (-(patch.modulator.outputLevel * 0.75) / 20);
      const modPhase = channel.modPhase + fbInput;
      const modRem = ((modPhase % 1) + 1) % 1;
      let modWave = Math.sin(2 * Math.PI * modRem);
      if (patch.modulator.waveform & 1) modWave = modWave > 0 ? modWave : 0;
      let modOut = modWave * modEnv * modKsl * modLevel;
      if (patch.modulator.tremolo) modOut *= 1 - 0.16 * tremoloAm;

      channel.carPhase += carStep;
      channel.carPhase -= Math.floor(channel.carPhase);
      const carEnv = forceEnvelope ? 1 : channel.envelope.car.level;
      const carKsl = VRC7_KSL_GAIN[patch.carrier.keyLevelScale & 0x03]?.[base & 0x07] ??
        keyLevelScaleGain(patch.carrier.keyLevelScale, base);
      const carVolumeGain = VRC7_CARRIER_VOLUME_GAIN[channel.volume] ??
        10 ** (-(channel.volume * 3) / 20);
      const carPhase = channel.carPhase + modOut * modIndex;
      const carRem = ((carPhase % 1) + 1) % 1;
      let carWave = Math.sin(2 * Math.PI * carRem);
      if (patch.carrier.waveform & 1) carWave = carWave > 0 ? carWave : 0;
      let carOut = carWave * carEnv * carKsl * carVolumeGain;
      if (patch.carrier.tremolo) carOut *= 1 - 0.16 * tremoloAm;

      channel.prevMod2 = channel.prevMod1;
      channel.prevMod1 = modOut;
      channel.output = clamp(carOut * 15, -15, 15);
      this.channelOutput[ch] = channel.output;
    }
    this.refreshMix();
  }

  advanceOperatorEnvelope(channel, op, which, octave, forceEnvelope) {
    const env = which === 'mod' ? channel.envelope.mod : channel.envelope.car;
    const rateOffset = op.keyRateScale ? octave * 2 : Math.floor(octave / 2);
    if (env.stage === 'off') {
      env.level = 0;
      return;
    }
    if (env.stage === 'attack') {
      let ar = op.attackRate + rateOffset;
      if (ar > 15) ar = 15;
      else if (ar < 0) ar = 0;
      if (ar === 0) return; // attack halted, output stays silent
      env.level += VRC7_ATTACK_INV[ar];
      if (env.level >= 1) {
        env.level = 1;
        env.stage = 'decay';
      }
    } else if (env.stage === 'decay') {
      let dr = op.decayRate + rateOffset;
      if (dr > 15) dr = 15;
      else if (dr < 0) dr = 0;
      const sustainLevel = VRC7_SUSTAIN_LEVELS[op.sustainLevel & 0x0f];
      if (dr === 0) {
        env.stage = op.sustain ? 'sustain' : 'release';
        return;
      }
      env.level -= VRC7_DECAY_STEP[dr][op.sustainLevel & 0x0f];
      if (env.level <= sustainLevel) {
        env.level = sustainLevel;
        if (op.sustain) env.stage = 'sustain';
        else env.stage = 'release';
      }
    } else if (env.stage === 'sustain') {
      // Hold until key-off (or until a patch without sustain auto-releases).
    } else if (env.stage === 'release') {
      let rr;
      if (which === 'car' && channel.sustain) {
        rr = 5 + rateOffset;
      } else {
        rr = op.releaseRate + rateOffset;
      }
      if (rr > 15) rr = 15;
      else if (rr < 0) rr = 0;
      if (rr === 0) return; // release halted
      env.level -= VRC7_RELEASE_INV[rr];
      if (env.level <= 0) {
        env.level = 0;
        env.stage = 'off';
      }
    }
  }

  refreshMix() {
    const channels = this._mix.vrc7Channels;
    let sum = 0;
    let active = 0;
    let absSum = 0;
    for (let i = 0; i < VRC7_CHANNEL_COUNT; i++) {
      const value = this.channelOutput[i] || 0;
      channels[i] = value;
      sum += value;
      const abs = Math.abs(value);
      absSum += abs;
      if (abs > 1e-6) active += 1;
    }
    this._mix.vrc7Mix = sum / VRC7_CHANNEL_COUNT;
    this._mix.vrc7ActiveChannels = active;
    this._mix.vrc7Level = absSum / VRC7_CHANNEL_COUNT;
    return this._mix;
  }

  get audioMix() {
    return this._mix;
  }

  get audioLevel() {
    return this._mix.vrc7Mix;
  }

  saveState() {
    return {
      registerSelect: this.registerSelect,
      patchBytes: Array.from(this.patchBytes),
      testRegister: this.testRegister,
      sampleAccumulator: this.sampleAccumulator,
      tremoloPhase: this.tremoloPhase,
      vibratoPhase: this.vibratoPhase,
      channelOutput: Array.from(this.channelOutput),
      channels: this.channels.map((channel) => ({
        regFreqLow: channel.regFreqLow,
        regFreqHigh: channel.regFreqHigh,
        regInstrumentVolume: channel.regInstrumentVolume,
        frequency: channel.frequency,
        octave: channel.octave,
        trigger: channel.trigger,
        sustain: channel.sustain,
        instrument: channel.instrument,
        volume: channel.volume,
        freqValue: channel.freqValue,
        modPhase: channel.modPhase,
        carPhase: channel.carPhase,
        prevMod1: channel.prevMod1,
        prevMod2: channel.prevMod2,
        envelope: {
          mod: { stage: channel.envelope.mod.stage, level: channel.envelope.mod.level },
          car: { stage: channel.envelope.car.stage, level: channel.envelope.car.level },
        },
        output: channel.output,
      })),
    };
  }

  loadState(state) {
    if (!state) return;
    this.registerSelect = state.registerSelect ?? 0;
    this.patchBytes.fill(0);
    if (Array.isArray(state.patchBytes)) {
      for (let i = 0; i < VRC7_CUSTOM_PATCH_REGISTERS; i++) {
        this.patchBytes[i] = (state.patchBytes[i] ?? 0) & 0xff;
      }
    }
    this.testRegister = state.testRegister ?? 0;
    this.sampleAccumulator = Number.isFinite(state.sampleAccumulator) ? state.sampleAccumulator : 0;
    this.tremoloPhase = Number.isFinite(state.tremoloPhase) ? state.tremoloPhase : 0;
    this.vibratoPhase = Number.isFinite(state.vibratoPhase) ? state.vibratoPhase : 0;
    this.channelOutput.fill(0);
    if (Array.isArray(state.channelOutput)) {
      for (let i = 0; i < VRC7_CHANNEL_COUNT; i++) this.channelOutput[i] = Number(state.channelOutput[i]) || 0;
    }
    this._cachedCustomPatch = decodeVrc7Patch(Array.from(this.patchBytes));
    if (Array.isArray(state.channels)) {
      for (let i = 0; i < VRC7_CHANNEL_COUNT; i++) {
        const saved = state.channels[i];
        const channel = this.channels[i];
        channel.reset();
        if (!saved) continue;
        channel.regFreqLow = saved.regFreqLow ?? 0;
        channel.regFreqHigh = saved.regFreqHigh ?? 0;
        channel.regInstrumentVolume = saved.regInstrumentVolume ?? 0;
        channel.frequency = saved.frequency ?? 0;
        channel.octave = saved.octave ?? 0;
        channel.trigger = !!saved.trigger;
        channel.sustain = !!saved.sustain;
        channel.instrument = saved.instrument ?? 0;
        channel.volume = saved.volume ?? 0;
        channel.freqValue = saved.freqValue ?? 0;
        channel.modPhase = Number.isFinite(saved.modPhase) ? saved.modPhase : 0;
        channel.carPhase = Number.isFinite(saved.carPhase) ? saved.carPhase : 0;
        channel.prevMod1 = Number.isFinite(saved.prevMod1) ? saved.prevMod1 : 0;
        channel.prevMod2 = Number.isFinite(saved.prevMod2) ? saved.prevMod2 : 0;
        channel.envelope.mod.stage = saved.envelope?.mod?.stage ?? 'off';
        channel.envelope.mod.level = Number.isFinite(saved.envelope?.mod?.level) ? saved.envelope.mod.level : 0;
        channel.envelope.car.stage = saved.envelope?.car?.stage ?? 'off';
        channel.envelope.car.level = Number.isFinite(saved.envelope?.car?.level) ? saved.envelope.car.level : 0;
        channel.output = Number.isFinite(saved.output) ? saved.output : 0;
      }
    }
    this.refreshMix();
  }
}

function operatorWave(phase, waveform) {
  const s = Math.sin(2 * Math.PI * positiveMod(phase, 1));
  if (waveform & 1) return s > 0 ? s : 0;
  return s;
}

function keyLevelScaleGain(kk, octave) {
  if (!kk) return 1;
  // NESdev KSL values 0..3 (none..most); approximate high-octave attenuation.
  const db = kk * Math.max(0, octave - 1) * 1.5;
  return 10 ** (-db / 20);
}

export class Mapper85 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'VRC7';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % VRC7_PRG_BANK_SIZE !== 0) {
      throw new Error(`VRC7 needs PRG ROM in 8 KiB banks, got ${prgLength} bytes`);
    }
    if (prgLength > 0x80000) {
      throw new Error(`VRC7 supports at most 512 KiB PRG ROM, got ${prgLength} bytes`);
    }
    if (prgLength < 0x8000) {
      throw new Error(`VRC7 needs at least 32 KiB PRG ROM, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam) {
      const chrLength = cartridge.chrRom.length;
      if (chrLength === 0 || chrLength % VRC7_CHR_BANK_SIZE !== 0) {
        throw new Error(`VRC7 needs CHR ROM in 1 KiB banks or CHR RAM, got ${chrLength} bytes`);
      }
      if (chrLength > 0x40000) {
        throw new Error(`VRC7 supports at most 256 KiB CHR ROM, got ${chrLength} bytes`);
      }
    }
    this.prgBanks = prgLength / VRC7_PRG_BANK_SIZE;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / VRC7_CHR_BANK_SIZE))
      : cartridge.chrRom.length / VRC7_CHR_BANK_SIZE;
    this.submapper = cartridge.submapper ?? 0;
    this.variant = this.submapper === 1 ? 'VRC7b' : this.submapper === 2 ? 'VRC7a' : 'VRC7';
    this.audioSupported = this.submapper !== 1;
    this.audio = new Vrc7Audio();
    this.silentAudioMix = Object.freeze({
      vrc7Channels: Object.freeze([0, 0, 0, 0, 0, 0]),
      vrc7Mix: 0,
      vrc7ActiveChannels: 0,
      vrc7Level: 0,
    });
    this.reset();
  }

  reset() {
    this.prgBankRegs = new Uint8Array(3);
    this.chrBankRegs = new Uint8Array(8);
    this.controlFlags = 0;
    this.audioMuted = false;
    this.irqLatch = 0;
    this.irqCounter = 0;
    this.irqEnable = false;
    this.irqMode = false;
    this.irqAckOnAck = false;
    this.irqPending = false;
    this.irqPrescaler = 341;
    this.audioCpuCycles = 0;
    this.audioBusyCycles = 0;
    this.audioRejectedWrites = 0;
    this.audio.reset();
    this.restoreMirroring(this.cartridge.mirroring);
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

  /** Current CPU cycle, using the exact write cycle when Nes provides it. */
  currentCpuCycle() {
    if (typeof this.cpuCycleProvider === 'function') {
      const value = this.cpuCycleProvider();
      if (Number.isFinite(value)) return Math.floor(value);
    }
    return this.audioCpuCycles;
  }

  /** Remaining quiet cycles at the actual CPU write cycle. */
  audioQuietAtWrite(cycle) {
    // The CPU computes the write cycle before Nes advances the APU/mapper by
    // the instruction's cycles, so the write can be up to one instruction
    // ahead of audioCpuCycles. Include that in-flight offset when checking.
    const pending = Math.max(0, Math.min(8, cycle - this.audioCpuCycles));
    return this.audioBusyCycles - pending;
  }

  /** Queue one accepted audio port write and start its quiet window. */
  acceptAudioWrite(cycle, quietCycles) {
    const offset = Math.max(0, Math.min(8, cycle - this.audioCpuCycles));
    this.audioBusyCycles = quietCycles + offset;
  }

  prgRamEnabled() {
    return (this.controlFlags & 0x80) !== 0;
  }

  /** Normalize A4-selected register addresses to the A3 ($x008) layout. */
  normalizeAddress(address) {
    let addr = address & 0xffff;
    if ((addr & 0x10) && (addr & 0xf010) !== 0x9010) {
      addr |= 0x08;
      addr &= ~0x10;
    }
    return addr;
  }

  cpuRead(address) {
    if (address >= 0x6000 && address < 0x8000) {
      if (!this.prgRamEnabled()) return this.openBusByte();
      return this.readPrgRam(address - 0x6000);
    }
    if (address < 0x8000) return this.openBusByte();
    const offset = address & 0x1fff;
    let bank;
    if (address < 0xa000) bank = this.prgBankRegs[0];
    else if (address < 0xc000) bank = this.prgBankRegs[1];
    else if (address < 0xe000) bank = this.prgBankRegs[2];
    else bank = this.prgBanks - 1;
    bank %= this.prgBanks;
    return this.cartridge.prgRom[bank * VRC7_PRG_BANK_SIZE + offset];
  }

  cpuWrite(address, value) {
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      if (this.prgRamEnabled()) this.writePrgRam(address - 0x6000, value);
      return;
    }
    if (address < 0x8000) return;
    const addr = this.normalizeAddress(address);
    switch (addr & 0xf038) {
      case 0x8000:
        this.prgBankRegs[0] = value & 0x3f;
        break;
      case 0x8008:
        this.prgBankRegs[1] = value & 0x3f;
        break;
      case 0x9000:
        this.prgBankRegs[2] = value & 0x3f;
        break;
      case 0x9010:
        if (this.audioSupported && !this.audioMuted) {
          const cycle = this.currentCpuCycle();
          if (this.audioQuietAtWrite(cycle) > 0) {
            this.audioRejectedWrites += 1;
          } else {
            this.audio.writeSelect(value);
            this.acceptAudioWrite(cycle, VRC7_SELECT_DELAY_CYCLES);
          }
        }
        break;
      case 0x9030:
        if (this.audioSupported && !this.audioMuted) {
          const cycle = this.currentCpuCycle();
          if (this.audioQuietAtWrite(cycle) > 0) {
            this.audioRejectedWrites += 1;
          } else {
            this.audio.writeData(value);
            this.acceptAudioWrite(cycle, VRC7_DATA_DELAY_CYCLES);
          }
        }
        break;
      case 0xa000:
        this.chrBankRegs[0] = value;
        break;
      case 0xa008:
        this.chrBankRegs[1] = value;
        break;
      case 0xb000:
        this.chrBankRegs[2] = value;
        break;
      case 0xb008:
        this.chrBankRegs[3] = value;
        break;
      case 0xc000:
        this.chrBankRegs[4] = value;
        break;
      case 0xc008:
        this.chrBankRegs[5] = value;
        break;
      case 0xd000:
        this.chrBankRegs[6] = value;
        break;
      case 0xd008:
        this.chrBankRegs[7] = value;
        break;
      case 0xe000:
        this.controlFlags = value;
        this.updateControlState();
        break;
      case 0xe008:
        this.irqLatch = value;
        break;
      case 0xf000:
        this.writeIrqControl(value);
        break;
      case 0xf008:
        this.acknowledgeIrq();
        break;
      default:
        break;
    }
  }

  updateControlState() {
    const modes = ['vertical', 'horizontal', 'single', 'single-high'];
    this.setMirroring(modes[this.controlFlags & 0x03]);
    const mute = (this.controlFlags & 0x40) !== 0;
    if (mute) {
      // Bit 6 resets/silences the expansion audio and ignores $9010/$9030
      // while it remains set.
      if (this.audioSupported) this.audio.resetRegisters();
      this.audioMuted = true;
    } else {
      this.audioMuted = false;
    }
  }

  // --- VRC IRQ -------------------------------------------------------------

  writeIrqControl(value) {
    this.irqMode = (value & 0x04) !== 0;
    this.irqEnable = (value & 0x02) !== 0;
    this.irqAckOnAck = (value & 0x01) !== 0;
    this.irqPending = false;
    this.irqPrescaler = 341;
    if (this.irqEnable) this.irqCounter = this.irqLatch & 0xff;
  }

  acknowledgeIrq() {
    this.irqPending = false;
    this.irqEnable = this.irqAckOnAck;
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

  /** Advance IRQ timer and FM audio by CPU cycles. */
  advanceCpuCycles(cycles) {
    const count = Math.max(0, Math.trunc(Number(cycles) || 0));
    if (count === 0) return;
    this.audioCpuCycles += count;
    if (this.audioBusyCycles > 0) {
      this.audioBusyCycles -= count;
      if (this.audioBusyCycles < 0) this.audioBusyCycles = 0;
    }
    if (this.irqEnable) {
      if (this.irqMode) {
        for (let i = 0; i < count; i++) this.clockIrqCounter();
      } else {
        for (let i = 0; i < count; i++) this.clockIrqCycle();
      }
    }
    if (this.audioSupported) {
      this.audio.sampleAccumulator += count;
      while (this.audio.sampleAccumulator >= VRC7_SAMPLE_CYCLES) {
        this.audio.sampleAccumulator -= VRC7_SAMPLE_CYCLES;
        this.audio.tickSample();
      }
    }
  }

  // --- PPU -----------------------------------------------------------------

  chrBankFor(address) {
    const window = (address >> 10) & 7;
    return this.chrBankRegs[window] % this.chrBanks;
  }

  ppuRead(address) {
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * VRC7_CHR_BANK_SIZE + (address & 0x03ff);
    if (this.cartridge.hasChrRam) {
      return this.cartridge.chrRam[offset % this.cartridge.chrRam.length];
    }
    return this.cartridge.chrRom[offset];
  }

  ppuWrite(address, value) {
    if (!this.cartridge.hasChrRam) return;
    address &= 0x1fff;
    const bank = this.chrBankFor(address);
    const offset = bank * VRC7_CHR_BANK_SIZE + (address & 0x03ff);
    this.cartridge.chrRam[offset % this.cartridge.chrRam.length] = value & 0xff;
  }

  saveState() {
    return {
      variant: this.variant,
      prgBankRegs: Array.from(this.prgBankRegs),
      chrBankRegs: Array.from(this.chrBankRegs),
      controlFlags: this.controlFlags,
      audioMuted: this.audioMuted,
      mirroring: this.mirroring,
      irqLatch: this.irqLatch,
      irqCounter: this.irqCounter,
      irqEnable: this.irqEnable,
      irqMode: this.irqMode,
      irqAckOnAck: this.irqAckOnAck,
      irqPending: this.irqPending,
      irqPrescaler: this.irqPrescaler,
      audioCpuCycles: this.audioCpuCycles,
      audioBusyCycles: this.audioBusyCycles,
      audioRejectedWrites: this.audioRejectedWrites,
      audio: this.audio.saveState(),
    };
  }

  loadState(state) {
    if (!state) return;
    if (Array.isArray(state.prgBankRegs)) {
      for (let i = 0; i < 3; i++) this.prgBankRegs[i] = (state.prgBankRegs[i] ?? 0) & 0x3f;
    }
    if (Array.isArray(state.chrBankRegs)) {
      for (let i = 0; i < 8; i++) this.chrBankRegs[i] = (state.chrBankRegs[i] ?? 0) & 0xff;
    }
    this.controlFlags = state.controlFlags ?? 0;
    this.audioMuted = !!state.audioMuted;
    this.irqLatch = (state.irqLatch ?? 0) & 0xff;
    this.irqCounter = (state.irqCounter ?? 0) & 0xff;
    this.irqEnable = !!state.irqEnable;
    this.irqMode = !!state.irqMode;
    this.irqAckOnAck = !!state.irqAckOnAck;
    this.irqPending = !!state.irqPending;
    this.irqPrescaler = Number.isFinite(state.irqPrescaler) ? state.irqPrescaler : 341;
    this.audioCpuCycles = Number.isFinite(state.audioCpuCycles)
      ? Math.max(0, Math.trunc(state.audioCpuCycles))
      : 0;
    this.audioBusyCycles = Number.isFinite(state.audioBusyCycles)
      ? Math.max(0, Math.trunc(state.audioBusyCycles))
      : 0;
    this.audioRejectedWrites = Number.isFinite(state.audioRejectedWrites)
      ? Math.max(0, Math.trunc(state.audioRejectedWrites))
      : 0;
    if (state.audio) this.audio.loadState(state.audio);
    this.restoreMirroring(state.mirroring ?? this.cartridge.mirroring);
  }
}

registerMapper(85, Mapper85);
