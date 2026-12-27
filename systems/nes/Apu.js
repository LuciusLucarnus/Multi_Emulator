/**
 * PolyCore – NES 2A03 APU.
 *
 * Implemented:
 * - two pulse channels (duty, envelope, sweep unit, length counter)
 * - triangle channel (linear counter, length counter, 32-step sequence)
 * - noise channel (envelope, length counter, LFSR)
 * - DMC channel (sample fetch through the CPU bus, delta playback, loop, IRQ)
 * - frame sequencer ($4017, exact 4-step / 5-step event schedule, frame IRQ)
 * - status register ($4015) and a downsampled mono sample buffer. Reads at a
 *   CPU cycle project live channel status there: frame-event length-counter
 *   clocks up to and including the read cycle, DMC bytes-remaining/IRQ via a
 *   read-only DMC shadow, and the frame-IRQ flag across its same-cycle window.
 *   The DMC shadow runs to the exact target cycle without an event-count stop;
 *   a fixed-size ring buffer records the newest DMA transactions (Round 38).
 *
 * Mixing uses the NESdev hardware-measured lookup tables for pulse and TND
 * (blargg's DAC measurements: pulse 95.52 / (8128 / n + 100), TND
 * 163.67 / (24329 / n + 100) with n = 3*triangle + 2*noise + dmc). The
 * nonlinear curve compresses simultaneous channels instead of adding them
 * linearly; linearMixChannels() keeps the NESdev linear approximation only
 * as a reference for the before/after level table. MMC5 pulse/PCM channels
 * are mixed separately with inverted polarity (NESdev MMC5_audio, MAME
 * mmc5.cpp): both MMC5 pulses share the APU pulse curve at equal weight,
 * PCM is linear with twice the full DMC swing (high bit as extra bit), and
 * both subtract from the APU output. The analog filter chain is applied by
 * sample().
 *
 * Frame counter: NTSC 4-step clocks at 7457/14913/22371/29829 with the IRQ
 * flag set across the three consecutive CPU cycles 29828-29830 (power-on
 * alignment); the post cycle at 29830 clears the readable flag when inhibit
 * is set. Writes to $4017 take effect after 3 or 4 CPU cycles depending on
 * the actual CPU write-cycle parity; 5-step writes clock quarter+half once.
 * DMC fetches go through a scheduled DMA transaction (load/reload alignment),
 * not through a synchronous memory read, and expose their CPU stall cycles.
 *
 * DMC DMA bus phase: the APU takes the actual CPU read/write cycle type from
 * `busPhaseSource(cycle)` (wired by Nes to Cpu6502.busCycleAt) and the write
 * anchor from `cpuCycleProvider` (wired to Cpu6502.currentWriteCycle). DMA
 * halt attempts fail on CPU write cycles and retry on the next cycle; after
 * the halt the dummy cycle and a get/put alignment determine the 3/4-cycle
 * stall. Without a source (standalone tests) cycles are treated as reads and
 * get/put is derived from even/odd cycles (getOnEvenCycles = true).
 *
 * Round 11 adds the two DMC stop glitches (aborted DMA and the late-CPU
 * unexpected reload), OAM DMA overlap hooks and an output RC filter chain.
 * Round 12 completes the chain with blargg's measured NES response: 90 Hz
 * high-pass, 440 Hz high-pass, 14 kHz low-pass and the ultrasonic 243 kHz
 * LC/output low-pass (Famicom: 37 Hz high-pass, 14 kHz and 243 kHz low-pass).
 * The raw mixer result stays available through mix(); pushSample()/sample()
 * apply the analog filter when enabled (default).
 */
import { Clock, Timer } from '../../core/Clock.js';
import { NTSC_TIMING, frameSequencerForTiming } from './Timing.js';

export const DUTY_TABLE = [
  [0, 1, 0, 0, 0, 0, 0, 0],
  [0, 1, 1, 0, 0, 0, 0, 0],
  [0, 1, 1, 1, 1, 0, 0, 0],
  [1, 0, 0, 1, 1, 1, 1, 1],
];

export const LENGTH_TABLE = [
  10, 254, 20, 2, 40, 4, 80, 6, 160, 8, 60, 10, 14, 12, 26, 14,
  12, 16, 24, 18, 48, 20, 96, 22, 192, 24, 72, 26, 16, 28, 32, 30,
];

export const TRIANGLE_SEQUENCE = [
  15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0,
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
];

export const NOISE_PERIOD_TABLE = [4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068];

/** NTSC DMC playback rate periods in CPU cycles. */
export const DMC_RATE_TABLE = [428, 380, 340, 320, 286, 254, 226, 214, 190, 160, 142, 128, 106, 84, 72, 54];

// Frame sequencer nominal event times (CPU cycles from the start of a
// sequencer run, as listed by NESdev "APU Frame Counter"). Writes to $4017
// shift the first step by the reset delay plus the APU phase alignment below.
// Source: https://www.nesdev.org/wiki/APU_Frame_Counter (4-step: 7457/14913/
// 22371/29829; 5-step: 7457/14913/22371/37281, no frame IRQ in 5-step mode).
export const FRAME_SEQUENCER_4_STEP = Object.freeze([7457, 14913, 22371, 29829]);
export const FRAME_SEQUENCER_4_STEP_PERIOD = 29830;
export const FRAME_SEQUENCER_5_STEP = Object.freeze([7457, 14913, 22371, 37281]);
export const FRAME_SEQUENCER_5_STEP_PERIOD = 37282;
export const PAL_FRAME_SEQUENCER_4_STEP_PERIOD = 33254;
export const PAL_FRAME_SEQUENCER_5_STEP_PERIOD = 41566;

// $4017 bit definitions (NESdev "APU Frame Counter"): bit 7 selects the
// 5-step sequence (no frame IRQ), bit 6 inhibits the frame interrupt and
// clears a pending frame-IRQ flag immediately.
export const APU_FRAME_COUNTER_MODE5_BIT = 0x80;
export const APU_FRAME_COUNTER_IRQ_INHIBIT_BIT = 0x40;

// NESdev "APU Frame Counter": a $4017 write resets the sequencer 3 CPU cycles
// later when the write lands on an even APU/CPU cycle, 4 cycles later when it
// lands on an odd cycle (the reset point is aligned to the APU phase; this
// parity is the standard emulator approximation used by the CPU-write anchor).
export const APU_FRAME_COUNTER_RESET_DELAY_EVEN_CYCLES = 3;
export const APU_FRAME_COUNTER_RESET_DELAY_ODD_CYCLES = 4;

// Frame IRQ readable window relative to the step-4 event (NESdev/NES APU
// Frame Counter): the flag becomes readable at step4-1 and stays set through
// the post cycle at step4+1; with interrupt inhibit it is set on the first
// two cycles and cleared again on the post cycle (Mesen/AccuracyCoin model).
export const APU_FRAME_IRQ_PRE_OFFSET_CYCLES = -1;
export const APU_FRAME_IRQ_POST_OFFSET_CYCLES = 1;

// Bit 5 of $4000/$4004/$400C halts the length counter of pulse 1/2 and noise
// (NESdev "APU Pulse"/"APU Noise"). On the triangle, $4008 bit 7 is the
// linear-counter control flag and also halts the length counter (NESdev
// "APU Triangle"); both bits are named here instead of using bare literals.
export const APU_LENGTH_HALT_BIT = 0x20;
export const APU_TRIANGLE_LENGTH_CONTROL_BIT = 0x80;

// $4015 read bits (NESdev "APU Status"): bits 0-3 length counters, bit 4 DMC
// active, bit 5 open bus, bit 6 frame IRQ, bit 7 DMC IRQ. Reading $4015 clears
// only the frame IRQ flag; it returns the latched status bits and does not
// clear length counters or the DMC IRQ flag (a $4015 write clears DMC IRQ).
export const APU_STATUS_PULSE1_BIT = 0x01;
export const APU_STATUS_PULSE2_BIT = 0x02;
export const APU_STATUS_TRIANGLE_BIT = 0x04;
export const APU_STATUS_NOISE_BIT = 0x08;
export const APU_STATUS_DMC_ACTIVE_BIT = 0x10;
export const APU_STATUS_FRAME_IRQ_BIT = 0x40;
export const APU_STATUS_DMC_IRQ_BIT = 0x80;

// DMC DMA timing (NESdev "DMC DMA"): a halt on a get cycle needs halt + dummy
// + get = 3 CPU cycles; a halt on a put cycle needs one extra alignment cycle
// = 4 cycles. A load DMA after a $4015 write tries to halt on the get cycle of
// the second APU cycle, which lands 3 or 4 CPU cycles after the write depending
// on the write-cycle phase (4 on a get/even anchor, 3 on a put/odd anchor).
export const DMC_DMA_HALT_GET_CYCLES = 3;
export const DMC_DMA_HALT_PUT_CYCLES = 4;
export const DMC_DMA_LOAD_DELAY_ON_GET_CYCLES = 4;
export const DMC_DMA_LOAD_DELAY_ON_PUT_CYCLES = 3;

// Pulse sweep rules (NESdev "APU Sweep"): periods below 8 always mute, a
// target period above $7FF mutes, and pulse 1 negate uses one's complement
// (subtracts change + 1) while pulse 2 uses two's complement (change only).
export const SWEEP_MIN_PERIOD = 8;
export const SWEEP_MAX_TARGET = 0x7ff;
export const SWEEP_PULSE1_NEGATE_ONES_COMPLEMENT_BIAS = 1;

/**
 * Hardware-measured NES APU mixer lookup tables (NESdev APU_Mixer, derived
 * from blargg's DAC measurements). The pulse table covers the two APU pulses
 * (0..30); entries up to 60 stay for legacy callers. The TND table covers
 * 3*triangle + 2*noise + dmc (0..202). MMC5 PCM is an 8-bit linear channel
 * with twice the DMC full-scale swing: 0..255 maps to 0..254 DMC-equivalent
 * units, so value 128 matches full DMC and 255 is the 2x high-bit range.
 */
export const MIXER_PCM_UNITS = 254;
export const MIXER_MAX_TND_INDEX = 45 + 30 + 127;
export const MIXER_PULSE_TABLE = new Float64Array(61);
export const MIXER_TND_TABLE = new Float64Array(MIXER_MAX_TND_INDEX + 2);
for (let n = 1; n < MIXER_PULSE_TABLE.length; n++) {
  MIXER_PULSE_TABLE[n] = 95.52 / (8128 / n + 100);
}
for (let n = 1; n < MIXER_TND_TABLE.length; n++) {
  MIXER_TND_TABLE[n] = 163.67 / (24329 / n + 100);
}
/** Output level of a full-scale APU DMC channel (7-bit level 127). */
export const MIXER_DMC_FULL = MIXER_TND_TABLE[127];

// DMC level table: every DMC output step 0..127 seen through the TND mixer
// index n = dmc. Values match the NESdev lookup approximation
// 163.67 / (24329 / n + 100) (NESdev APU_Mixer "Lookup table"). The exact
// NESdev DAC formula (159.79 / (1 / (tri/8227 + noise/12241 + dmc/22638) + 100))
// differs by at most a few percent; the lookup table is the digital pin used by
// the core. Frozen copy so callers cannot mutate the active table.
export const MIXER_DMC_TABLE = Object.freeze(Array.from({ length: 128 }, (_, n) => (
  n === 0 ? 0 : 163.67 / (24329 / n + 100)
)));

// Round 51 analog audit summary for the NES APU/MMC5 mixer. Digital pins are
// exact NESdev formulas/tables; analog parts are marked as model values.
export const NES_APU_MIXER_MODEL = Object.freeze({
  source: 'NESdev APU_Mixer (blargg DAC measurements) and MMC5_audio',
  digital: Object.freeze({
    pulseTable: Object.freeze({
      kind: 'pinned',
      formula: '95.52 / (8128 / n + 100), n = pulse1 + pulse2, 0..30',
      source: 'NESdev APU_Mixer (lookup table)',
    }),
    tndTable: Object.freeze({
      kind: 'pinned',
      formula: '163.67 / (24329 / n + 100), n = 3*triangle + 2*noise + dmc, 0..202',
      source: 'NESdev APU_Mixer (lookup table)',
    }),
    dmcLevelTable: Object.freeze({
      kind: 'pinned',
      formula: 'MIXER_DMC_TABLE[dmc] = 163.67 / (24329 / dmc + 100), dmc 0..127',
      source: 'NESdev APU_Mixer (lookup table, DMC coefficient 22638)',
    }),
    mmc5PulsePolarity: Object.freeze({
      kind: 'pinned',
      formula: 'both MMC5 pulses share the APU pulse curve; sum is subtracted from APU output',
      source: 'NESdev MMC5_audio / MAME mmc5.cpp',
    }),
    mmc5PcmWeight: Object.freeze({
      kind: 'pinned',
      formula: '-(pcm/255) * 2 * MIXER_DMC_FULL; high PCM bit is an extra bit',
      source: 'NESdev MMC5_audio',
    }),
  }),
  analog: Object.freeze({
    kind: 'model',
    note: 'NES RCA filter chain (90 Hz HP, 440 Hz HP, 14 kHz LP, 243 kHz LP) and MMC5 summing network are modelled from NESdev descriptions, not measured on a board',
  }),
});
/**
 * Full-scale MMC5 PCM swing. NESdev MMC5_audio: the 8-bit PCM DAC is
 * equivalent to the APU at equivalent input and can become twice as loud
 * through its extra high bit; value 255 is twice the 7-bit DMC full scale and
 * value 128 is about one DMC full scale. The high bit extends the code range
 * linearly; it is not a separate gain switch.
 */
export const MIXER_PCM_FULL_SWING = 2 * MIXER_DMC_FULL;

/**
 * Expansion-audio contribution for VRC6, Namco 163, Sunsoft 5B and VRC7
 * cartridges. These channels are mixed as additional nonlinear sources after
 * the base NES mixer: VRC6 pulse1/pulse2 (0..15 each) join a pulse-like term,
 * the VRC6 sawtooth (0..15) uses a TND-like term, and the signed Namco 163
 * average (`namcoMix`, roughly -8..7) adds or subtracts a TND-weighted term.
 * The three Sunsoft 5B pulse outputs (`sunsoftPulse1`..`sunsoftPulse3`, 0..15
 * each; noise is already folded into them by its mixer register) join another
 * pulse-like term. VRC7's signed FM mix (`vrc7Mix`, -15..15, or the average
 * of `vrc7Channels`) adds or subtracts a TND-weighted term. Returns 0 for an
 * absent or empty expansion object so legacy mixer callers are unchanged.
 */
export function mixExpansionAudio(expansion) {
  if (!expansion || typeof expansion !== 'object') return 0;
  const clamp = (value, max) => Math.max(0, Math.min(max, Number(value) || 0));
  let out = 0;
  const vrc6Pulses = clamp(expansion.vrc6Pulse1, 15) + clamp(expansion.vrc6Pulse2, 15);
  if (vrc6Pulses > 0) out += 95.52 / (8128 / vrc6Pulses + 100);
  const sunsoftMix = Number(expansion.sunsoftMix);
  if (Number.isFinite(sunsoftMix)) {
    if (sunsoftMix !== 0) {
      const magnitude = Math.min(45, Math.abs(sunsoftMix));
      out += Math.sign(sunsoftMix) * (95.52 / (8128 / magnitude + 100));
    }
  } else {
    const sunsoftPulses =
      clamp(expansion.sunsoftPulse1, 15) +
      clamp(expansion.sunsoftPulse2, 15) +
      clamp(expansion.sunsoftPulse3, 15);
    if (sunsoftPulses > 0) out += 95.52 / (8128 / sunsoftPulses + 100);
  }
  const mapper18Adpcm = clamp(expansion.mapper18Adpcm, 15);
  if (mapper18Adpcm > 0) out += 95.52 / (8128 / mapper18Adpcm + 100);
  const saw = clamp(expansion.vrc6Saw, 15);
  if (saw > 0) out += 163.67 / (24329 / saw + 100);
  let namco = Number(expansion.namcoMix);
  if (!Number.isFinite(namco) && Array.isArray(expansion.namcoRaw)) {
    let sum = 0;
    for (const value of expansion.namcoRaw) sum += Number(value) || 0;
    namco = sum / 15;
  }
  if (Number.isFinite(namco) && namco !== 0) {
    const magnitude = Math.min(16, Math.abs(namco) * 2);
    const requestedGain = Number(expansion.namcoGain);
    const gain = Number.isFinite(requestedGain) && requestedGain > 0 ? requestedGain : 1;
    out += Math.sign(namco) * (163.67 / (24329 / magnitude + 100)) * gain;
  }
  let vrc7 = Number(expansion.vrc7Mix);
  if (!Number.isFinite(vrc7) && Array.isArray(expansion.vrc7Channels)) {
    let sum = 0;
    let count = 0;
    for (const value of expansion.vrc7Channels) {
      const n = Number(value);
      if (Number.isFinite(n)) {
        sum += n;
        count += 1;
      }
    }
    vrc7 = count > 0 ? sum / count : 0;
  }
  if (Number.isFinite(vrc7) && vrc7 !== 0) {
    const magnitude = Math.min(30, Math.abs(vrc7) * 2);
    out += Math.sign(vrc7) * (163.67 / (24329 / magnitude + 100));
  }
  return out;
}

/**
 * Hardware-measured nonlinear APU mixer, exposed for tests and callers. The
 * optional sixth argument is the external 8-bit MMC5 PCM channel ($5011)
 * with inverted polarity and linear 2x DMC full-scale swing (value 128 is
 * one DMC full scale, 255 is twice that). The optional seventh and eighth
 * arguments are the two MMC5 pulse outputs (0..15 each); they use the APU
 * pulse lookup curve at equal weight with inverted polarity. The optional
 * ninth argument is an expansion-audio object for VRC6/Namco 163/Sunsoft
 * 5B/VRC7 (`vrc6Pulse1`, `vrc6Pulse2`, `vrc6Saw`, `namcoMix`,
 * `sunsoftPulse1..3`, `vrc7Mix`/`vrc7Channels`). Calls with five arguments
 * keep the exact legacy output; zero MMC5 arguments also leave it unchanged.
 */
export function mixChannels(
  pulse1,
  pulse2,
  triangle,
  noise,
  dmc,
  pcm = 0,
  mmc5Pulse1 = 0,
  mmc5Pulse2 = 0,
  expansion = null,
) {
  const safe = (value) => (Number.isFinite(value) ? value : 0);
  const clampLevel = (value, max) => Math.max(0, Math.min(max, Math.round(safe(value))));
  const pulse = clampLevel(safe(pulse1) + safe(pulse2), 30);
  const expansionOut = mixExpansionAudio(expansion);
  const pulseOut = MIXER_PULSE_TABLE[pulse];
  const triangleLevel = clampLevel(triangle, 15);
  const noiseLevel = clampLevel(noise, 15);
  const dmcLevel = clampLevel(dmc, 127);
  const tndIndex = 3 * triangleLevel + 2 * noiseLevel + dmcLevel;
  let baseOut = pulseOut;
  if (tndIndex > 0) {
    const low = Math.min(MIXER_MAX_TND_INDEX, tndIndex);
    baseOut += MIXER_TND_TABLE[low];
  }
  const mmc5PulseSum = clampLevel(safe(mmc5Pulse1), 15) + clampLevel(safe(mmc5Pulse2), 15);
  const mmc5PulseOut = MIXER_PULSE_TABLE[mmc5PulseSum];
  const pcmLevel = Math.max(0, Math.min(255, safe(pcm)));
  const mmc5PcmOut = (pcmLevel / 255) * MIXER_PCM_FULL_SWING;
  return baseOut + expansionOut - mmc5PulseOut - mmc5PcmOut;
}

/**
 * NESdev linear approximation of the APU mixer, kept as a reference for the
 * before/after level table and for tests. The real audio path uses the
 * nonlinear lookup curve in mixChannels().
 *
 *   pulse_out = 0.00752 * (pulse1 + pulse2)
 *   tnd_out   = 0.00851 * triangle + 0.00494 * noise + 0.00335 * dmc
 */
export function linearMixChannels(pulse1, pulse2, triangle, noise, dmc) {
  const safe = (value) => (Number.isFinite(value) ? value : 0);
  const clamp = (value, max) => Math.max(0, Math.min(max, safe(value)));
  const pulse = Math.min(30, clamp(pulse1, 15) + clamp(pulse2, 15));
  return (
    0.00752 * pulse +
    0.00851 * clamp(triangle, 15) +
    0.00494 * clamp(noise, 15) +
    0.00335 * clamp(dmc, 127)
  );
}

// Legacy formula scales kept as exported constants for callers/tests that refer
// to them; the active mixer uses the lookup tables above.
export const MIXER_PULSE_SCALE = 8128;
export const MIXER_TND_TRIANGLE_SCALE = 8227;
export const MIXER_TND_NOISE_SCALE = 12241;
export const MIXER_TND_DMC_SCALE = 22638;

/** NES RCA output analog filter corners (NESdev APU_Mixer / blargg). */
export const NES_RC_HIGHPASS_HZ = 90;
export const NES_RC_HIGHPASS2_HZ = 440;
export const NES_RC_HIGHPASS_440_HZ = NES_RC_HIGHPASS2_HZ;
export const NES_RC_LOWPASS_HZ = 14000;
/** Ultrasonic LC/output low-pass (lidnariq: ~243 kHz time constant). */
export const NES_RC_LOWPASS2_HZ = 243000;
export const NES_RC_ULTRASONIC_LOWPASS_HZ = NES_RC_LOWPASS2_HZ;
/** Famicom output only specifies the 37 Hz high-pass directly. */
export const FAMICOM_RC_HIGHPASS_HZ = 37;

/**
 * Complete first-order analog output chain clocked at the host sample rate:
 * NES: 90 Hz high-pass, 440 Hz high-pass, 14 kHz low-pass, 243 kHz low-pass.
 * Famicom: 37 Hz high-pass (no 440 Hz stage), 14 kHz and 243 kHz low-pass.
 * States are plain scalars so save states stay JSON-serializable; old save
 * states without the Round 12 stages load the new stages from zero state.
 */
export class NesRcFilter {
  constructor(sampleRate = 44100, model = 'nes') {
    if (!(sampleRate > 0)) throw new RangeError('RC filter sampleRate must be > 0');
    this.sampleRate = sampleRate;
    this.model = model === 'famicom' ? 'famicom' : 'nes';
    this.highpassHz = this.model === 'famicom' ? FAMICOM_RC_HIGHPASS_HZ : NES_RC_HIGHPASS_HZ;
    this.highpass2Hz = NES_RC_HIGHPASS2_HZ;
    this.lowpassHz = NES_RC_LOWPASS_HZ;
    this.lowpass2Hz = NES_RC_LOWPASS2_HZ;
    this.usesSecondHighpass = this.model !== 'famicom';
    this.stages = this.usesSecondHighpass ? ['hp90', 'hp440', 'lp14k', 'lp243k'] : ['hp37', 'lp14k', 'lp243k'];
    this.updateCoefficients();
    this.reset();
  }

  updateCoefficients() {
    const dt = 1 / this.sampleRate;
    const rcHigh = 1 / (2 * Math.PI * this.highpassHz);
    const rcHigh2 = 1 / (2 * Math.PI * this.highpass2Hz);
    const rcLow = 1 / (2 * Math.PI * this.lowpassHz);
    const rcLow2 = 1 / (2 * Math.PI * this.lowpass2Hz);
    this.highpassAlpha = rcHigh / (rcHigh + dt);
    this.highpass2Alpha = rcHigh2 / (rcHigh2 + dt);
    this.lowpassAlpha = dt / (rcLow + dt);
    this.lowpass2Alpha = dt / (rcLow2 + dt);
  }

  reset(baseline = 0) {
    // Start the high-pass stage at its quiescent DC point. Callers that feed
    // a constant DC level (e.g. the idle triangle DAC level) can pass that
    // level so the first sample is already zero instead of a startup pop.
    const dc = Number.isFinite(baseline) ? baseline : 0;
    this.hpPrevInput = dc;
    this.hpPrevOutput = 0;
    this.hp2PrevInput = 0;
    this.hp2PrevOutput = 0;
    this.lpPrevOutput = 0;
    this.lp2PrevOutput = 0;
    this.lastOutput = 0;
  }

  process(input) {
    let sample = this.highpassAlpha * (this.hpPrevOutput + input - this.hpPrevInput);
    this.hpPrevInput = input;
    this.hpPrevOutput = sample;
    if (this.usesSecondHighpass) {
      const hp2 = this.highpass2Alpha * (this.hp2PrevOutput + sample - this.hp2PrevInput);
      this.hp2PrevInput = sample;
      this.hp2PrevOutput = hp2;
      sample = hp2;
    }
    const lp = this.lpPrevOutput + this.lowpassAlpha * (sample - this.lpPrevOutput);
    this.lpPrevOutput = lp;
    const lp2 = this.lp2PrevOutput + this.lowpass2Alpha * (lp - this.lp2PrevOutput);
    this.lp2PrevOutput = lp2;
    this.lastOutput = lp2;
    return lp2;
  }

  saveState() {
    return {
      model: this.model,
      sampleRate: this.sampleRate,
      hpPrevInput: this.hpPrevInput,
      hpPrevOutput: this.hpPrevOutput,
      hp2PrevInput: this.hp2PrevInput,
      hp2PrevOutput: this.hp2PrevOutput,
      lpPrevOutput: this.lpPrevOutput,
      lp2PrevOutput: this.lp2PrevOutput,
      lastOutput: this.lastOutput,
    };
  }

  loadState(state) {
    if (!state) return;
    if (state.model === 'famicom' || state.model === 'nes') this.model = state.model;
    this.highpassHz = this.model === 'famicom' ? FAMICOM_RC_HIGHPASS_HZ : NES_RC_HIGHPASS_HZ;
    this.usesSecondHighpass = this.model !== 'famicom';
    this.stages = this.usesSecondHighpass ? ['hp90', 'hp440', 'lp14k', 'lp243k'] : ['hp37', 'lp14k', 'lp243k'];
    if (Number.isFinite(state.sampleRate) && state.sampleRate > 0) this.sampleRate = state.sampleRate;
    this.updateCoefficients();
    this.hpPrevInput = state.hpPrevInput ?? 0;
    this.hpPrevOutput = state.hpPrevOutput ?? 0;
    this.hp2PrevInput = state.hp2PrevInput ?? 0;
    this.hp2PrevOutput = state.hp2PrevOutput ?? 0;
    this.lpPrevOutput = state.lpPrevOutput ?? 0;
    this.lp2PrevOutput = state.lp2PrevOutput ?? 0;
    this.lastOutput = state.lastOutput ?? 0;
  }
}

/** Convenience factory for tests/callers. */
export function createNesRcFilter(sampleRate = 44100, model = 'nes') {
  return new NesRcFilter(sampleRate, model);
}

function setTimerPeriod(timer, period) {
  if (timer.period === period) return;
  timer.period = period;
  if (timer.elapsed > period) timer.elapsed = period;
}

export class Envelope {
  constructor() {
    this.start = false;
    this.loop = false;
    this.constant = false;
    this.volume = 0;
    this.divider = 0;
    this.decay = 0;
  }

  write(value) {
    this.loop = (value & 0x20) !== 0;
    this.constant = (value & 0x10) !== 0;
    this.volume = value & 0x0f;
  }

  clock() {
    if (this.start) {
      this.start = false;
      this.decay = 15;
      this.divider = this.volume;
    } else if (this.divider === 0) {
      this.divider = this.volume;
      if (this.decay > 0) this.decay--;
      else if (this.loop) this.decay = 15;
    } else {
      this.divider--;
    }
  }

  get output() {
    return this.constant ? this.volume : this.decay;
  }

  saveState() {
    return {
      start: this.start,
      loop: this.loop,
      constant: this.constant,
      volume: this.volume,
      divider: this.divider,
      decay: this.decay,
    };
  }

  loadState(state) {
    Object.assign(this, state);
  }
}

export class LengthCounter {
  constructor() {
    this.value = 0;
    this.halt = false;
    this.enabled = false;
  }

  /** Load a length table entry; ignored while the channel is disabled. */
  load(index) {
    if (this.enabled) this.value = LENGTH_TABLE[index & 0x1f];
  }

  clock() {
    if (!this.halt && this.value > 0) this.value--;
  }

  setEnabled(enabled) {
    this.enabled = !!enabled;
    if (!this.enabled) this.value = 0;
  }

  saveState() {
    return { value: this.value, halt: this.halt, enabled: this.enabled };
  }

  loadState(state) {
    Object.assign(this, state);
  }
}

export class SweepUnit {
  constructor(isChannel1) {
    this.isChannel1 = isChannel1;
    this.enabled = false;
    this.period = 0;
    this.negate = false;
    this.shift = 0;
    this.reload = false;
    this.divider = 0;
  }

  write(value) {
    this.enabled = (value & 0x80) !== 0;
    this.period = (value >> 4) & 7;
    this.negate = (value & 0x08) !== 0;
    this.shift = value & 7;
    this.reload = true;
  }

  /**
   * Target period for the current shift/negate settings (clamped at 0).
   * Pulse 1 subtracts change + 1 in negate mode (one's complement); pulse 2
   * subtracts change only (two's complement). Source: NESdev "APU Sweep".
   */
  target(period) {
    const change = period >> this.shift;
    const bias = this.isChannel1 ? SWEEP_PULSE1_NEGATE_ONES_COMPLEMENT_BIAS : 0;
    const target = this.negate ? period - change - bias : period + change;
    return Math.max(0, target);
  }

  /** True when the sweep unit silences the channel for this period. */
  isMuting(period) {
    return period < SWEEP_MIN_PERIOD || this.target(period) > SWEEP_MAX_TARGET;
  }

  /**
   * Clock the sweep unit on a half frame.
   * @param {number} period current pulse period
   * @returns {number} the new period (unchanged if no update happened)
   */
  clock(period) {
    let next = period;
    if (this.divider === 0 && this.enabled && this.shift > 0 && !this.isMuting(period)) {
      next = this.target(period);
    }
    if (this.divider === 0 || this.reload) {
      this.divider = this.period;
      this.reload = false;
    } else {
      this.divider--;
    }
    return next;
  }

  saveState() {
    return {
      isChannel1: this.isChannel1,
      enabled: this.enabled,
      period: this.period,
      negate: this.negate,
      shift: this.shift,
      reload: this.reload,
      divider: this.divider,
    };
  }

  loadState(state) {
    Object.assign(this, state);
  }
}

export class PulseChannel {
  constructor(apu, isChannel1) {
    this.apu = apu;
    this.isChannel1 = isChannel1;
    this.envelope = new Envelope();
    this.length = new LengthCounter();
    this.sweep = new SweepUnit(isChannel1);
    this.enabled = false;
    this.duty = 0;
    this.dutyIndex = 0;
    this.period = 0;
    this.muted = true;
    this.timer = apu.clock.addTimer(2, () => this.clockTimer());
  }

  clockTimer() {
    this.dutyIndex = (this.dutyIndex + 1) & 7;
    this.applyPeriod();
  }

  applyPeriod() {
    setTimerPeriod(this.timer, Math.max(1, (this.period + 1) * 2));
    this.updateMute();
  }

  sweepTarget() {
    return this.sweep.target(this.period);
  }

  updateMute() {
    this.muted = this.sweep.isMuting(this.period);
  }

  write(reg, value) {
    switch (reg) {
      case 0:
        this.duty = (value >> 6) & 3;
        this.length.halt = (value & APU_LENGTH_HALT_BIT) !== 0;
        this.envelope.write(value);
        break;
      case 1:
        this.sweep.write(value);
        this.updateMute();
        break;
      case 2:
        this.period = (this.period & 0x0700) | value;
        this.applyPeriod();
        break;
      case 3:
        this.period = (this.period & 0x00ff) | ((value & 0x07) << 8);
        this.length.load(value >> 3);
        this.envelope.start = true;
        this.dutyIndex = 0; // writing $4003/$4007 resets the duty sequencer
        this.applyPeriod();
        break;
      default:
        break;
    }
  }

  clockEnvelope() {
    this.envelope.clock();
  }

  clockLength() {
    this.length.clock();
  }

  clockSweep() {
    const next = this.sweep.clock(this.period);
    if (next !== this.period) {
      this.period = next;
      this.applyPeriod();
    }
  }

  get output() {
    if (!this.enabled || this.length.value === 0 || this.muted) return 0;
    return DUTY_TABLE[this.duty][this.dutyIndex] ? this.envelope.output : 0;
  }

  setEnabled(enabled) {
    this.enabled = !!enabled;
    this.length.setEnabled(this.enabled);
  }

  saveState() {
    return {
      enabled: this.enabled,
      duty: this.duty,
      dutyIndex: this.dutyIndex,
      period: this.period,
      muted: this.muted,
      timerPeriod: this.timer.period,
      timerElapsed: this.timer.elapsed,
      envelope: this.envelope.saveState(),
      length: this.length.saveState(),
      sweep: this.sweep.saveState(),
    };
  }

  loadState(state) {
    Object.assign(this, {
      enabled: state.enabled,
      duty: state.duty,
      dutyIndex: state.dutyIndex,
      period: state.period,
      muted: state.muted,
    });
    this.envelope.loadState(state.envelope);
    this.length.loadState(state.length);
    if (state.sweep) {
      this.sweep.loadState(state.sweep);
    } else {
      // Backwards compatibility with Runde-1 save states.
      this.sweep.enabled = state.sweepEnabled;
      this.sweep.period = state.sweepPeriod;
      this.sweep.negate = state.sweepNegate;
      this.sweep.shift = state.sweepShift;
      this.sweep.reload = state.sweepReload;
      this.sweep.divider = state.sweepDivider;
    }
    this.timer.period = state.timerPeriod;
    this.timer.elapsed = state.timerElapsed;
  }
}

export class TriangleChannel {
  constructor(apu) {
    this.length = new LengthCounter();
    this.enabled = false;
    this.control = false;
    this.linearReloadValue = 0;
    this.linearCounter = 0;
    this.linearReloadFlag = false;
    this.period = 0;
    this.sequenceIndex = 0;
    this.timer = apu.clock.addTimer(1, () => this.clockTimer());
  }

  applyPeriod() {
    setTimerPeriod(this.timer, Math.max(1, this.period + 1));
  }

  clockTimer() {
    const active = this.enabled && this.length.value > 0 && this.linearCounter > 0 && this.period >= 2;
    if (active) this.sequenceIndex = (this.sequenceIndex + 1) & 31;
  }

  clockLinearCounter() {
    if (this.linearReloadFlag) this.linearCounter = this.linearReloadValue;
    else if (this.linearCounter > 0) this.linearCounter--;
    if (!this.control) this.linearReloadFlag = false;
  }

  write(reg, value) {
    switch (reg) {
      case 0:
        this.control = (value & APU_TRIANGLE_LENGTH_CONTROL_BIT) !== 0;
        this.length.halt = this.control; // control flag also halts the length counter
        this.linearReloadValue = value & 0x7f;
        this.linearReloadFlag = true;
        break;
      case 2:
        this.period = (this.period & 0x0700) | value;
        this.applyPeriod();
        break;
      case 3:
        this.period = (this.period & 0x00ff) | ((value & 0x07) << 8);
        this.length.load(value >> 3);
        this.linearReloadFlag = true;
        this.applyPeriod();
        break;
      default:
        break;
    }
  }

  clockLength() {
    this.length.clock();
  }

  get output() {
    // Silencing the triangle only stops the sequencer; the DAC keeps the last
    // sequence value (power-on position 0 outputs 15). It never forces 0.
    return TRIANGLE_SEQUENCE[this.sequenceIndex];
  }

  setEnabled(enabled) {
    this.enabled = !!enabled;
    this.length.setEnabled(this.enabled);
  }

  saveState() {
    return {
      enabled: this.enabled,
      control: this.control,
      linearReloadValue: this.linearReloadValue,
      linearCounter: this.linearCounter,
      linearReloadFlag: this.linearReloadFlag,
      period: this.period,
      sequenceIndex: this.sequenceIndex,
      timerElapsed: this.timer.elapsed,
      length: this.length.saveState(),
    };
  }

  loadState(state) {
    Object.assign(this, {
      enabled: state.enabled,
      control: state.control,
      linearReloadValue: state.linearReloadValue,
      linearCounter: state.linearCounter,
      linearReloadFlag: state.linearReloadFlag,
      period: state.period,
      sequenceIndex: state.sequenceIndex,
    });
    this.length.loadState(state.length);
    this.timer.elapsed = state.timerElapsed;
    this.timer.period = Math.max(1, this.period + 1);
  }
}

export class NoiseChannel {
  constructor(apu) {
    this.envelope = new Envelope();
    this.length = new LengthCounter();
    this.enabled = false;
    this.mode = false;
    this.periodIndex = 0;
    this.lfsr = 1;
    this.timer = apu.clock.addTimer(NOISE_PERIOD_TABLE[0], () => this.clockTimer());
  }

  applyPeriod() {
    setTimerPeriod(this.timer, NOISE_PERIOD_TABLE[this.periodIndex & 0x0f]);
  }

  clockTimer() {
    const tap = this.mode ? 6 : 1;
    const feedback = (this.lfsr & 1) ^ ((this.lfsr >> tap) & 1);
    this.lfsr = (this.lfsr >> 1) | (feedback << 14);
  }

  write(reg, value) {
    switch (reg) {
      case 0:
        this.length.halt = (value & APU_LENGTH_HALT_BIT) !== 0;
        this.envelope.write(value);
        break;
      case 2:
        this.mode = (value & 0x80) !== 0;
        this.periodIndex = value & 0x0f;
        this.applyPeriod();
        break;
      case 3:
        this.length.load(value >> 3);
        this.envelope.start = true;
        break;
      default:
        break;
    }
  }

  clockEnvelope() {
    this.envelope.clock();
  }

  clockLength() {
    this.length.clock();
  }

  get output() {
    if (!this.enabled || this.length.value === 0 || (this.lfsr & 1) !== 0) return 0;
    return this.envelope.output;
  }

  setEnabled(enabled) {
    this.enabled = !!enabled;
    this.length.setEnabled(this.enabled);
  }

  saveState() {
    return {
      enabled: this.enabled,
      mode: this.mode,
      periodIndex: this.periodIndex,
      lfsr: this.lfsr,
      timerElapsed: this.timer.elapsed,
      envelope: this.envelope.saveState(),
      length: this.length.saveState(),
    };
  }

  loadState(state) {
    Object.assign(this, {
      enabled: state.enabled,
      mode: state.mode,
      periodIndex: state.periodIndex,
      lfsr: state.lfsr,
    });
    this.envelope.loadState(state.envelope);
    this.length.loadState(state.length);
    this.timer.elapsed = state.timerElapsed;
    this.applyPeriod();
  }
}

/** Fixed capacity of the read-only DMC shadow's DMA transaction ring. */
export const DMC_SHADOW_EVENT_CAPACITY = 64;

/**
 * Fixed-size ring buffer used by the DMC shadow. Pushing past the capacity
 * overwrites the oldest entry, so the shadow simulation never stops early
 * while callers keep the newest `capacity` events in chronological order.
 */
export class DmcShadowEventRing {
  constructor(capacity = DMC_SHADOW_EVENT_CAPACITY) {
    const size = Math.trunc(capacity);
    if (!(size > 0) || !Number.isFinite(size)) {
      throw new RangeError('DMC shadow event ring capacity must be a positive integer');
    }
    this.capacity = size;
    this.buffer = new Array(size);
    this.start = 0;
    this.length = 0;
    this.eventCount = 0;
  }

  push(event) {
    if (this.length < this.capacity) {
      this.buffer[(this.start + this.length) % this.capacity] = event;
      this.length++;
    } else {
      this.buffer[this.start] = event;
      this.start = (this.start + 1) % this.capacity;
    }
    this.eventCount++;
    return this;
  }

  get droppedEvents() {
    return this.eventCount - this.length;
  }

  /** Ring contents from oldest to newest. */
  toArray() {
    const out = new Array(this.length);
    for (let i = 0; i < this.length; i++) out[i] = this.buffer[(this.start + i) % this.capacity];
    return out;
  }
}

export class DmcChannel {
  constructor(apu) {
    this.apu = apu;
    this.stopGlitches = apu.dmcStopGlitches !== false;
    this.lateRevision = apu.dmcLateRevision !== false;
    this.timer = apu.clock.addTimer(DMC_RATE_TABLE[0], () => this.clockTimer());
    this.reset();
  }

  reset() {
    this.enabled = false;
    this.irqEnabled = false;
    this.loop = false;
    this.rateIndex = 0;
    this.outputLevel = 0; // 7-bit counter, directly writable via $4011
    this.sampleAddress = 0;
    this.sampleLength = 0;
    this.currentAddress = 0xc000;
    this.bytesRemaining = 0;
    this.bufferValid = false;
    this.sampleBuffer = 0;
    this.shiftRegister = 0;
    this.bitsRemaining = 0;
    this.irqFlag = false;
    // DMC memory-reader DMA transaction. Load DMAs (after $4015) and reload
    // DMAs (after the output unit empties the buffer) schedule separately.
    this.dmaPending = false;
    this.dmaType = null;
    this.dmaReadyAt = null;
    this.dmaActive = false;
    this.dmaFetchAt = null;
    this.dmaHaltAt = null;
    this.lastDmaCycles = 0;
    this.dmaStallCyclesTotal = 0;
    this.currentDmaType = null;
    this.abortPendingAt = null;
    this.abortedDmaCount = 0;
    this.unexpectedDmaCount = 0;
    this.lastFetchCycle = null;
    this.lastFetchCount = 0;
    this.oamOverlap = false;
    this.oamOverlapExtensions = 0;
    this.oamPostCycles = 0;
    this.lastDmaExtraCycles = 0;
    this.lastTimerClockCycle = null;
    this.timerClockCount = 0;
    this.readConflictCount = 0;
    this.lastReadConflictCycle = null;
    this.lastReadConflictExtraReads = 0;
    this.timer.period = DMC_RATE_TABLE[0];
    this.timer.elapsed = 0;
  }

  /** Output level sent to the mixer (0..127), even when playback is idle. */
  get output() {
    return this.outputLevel;
  }

  write(reg, value) {
    value &= 0xff;
    switch (reg) {
      case 0: // $4010
        this.irqEnabled = (value & 0x80) !== 0;
        if (!this.irqEnabled) this.irqFlag = false;
        this.loop = (value & 0x40) !== 0;
        this.rateIndex = value & 0x0f;
        setTimerPeriod(this.timer, DMC_RATE_TABLE[this.rateIndex]);
        break;
      case 1: // $4011
        this.outputLevel = value & 0x7f;
        break;
      case 2: // $4012
        this.sampleAddress = value;
        break;
      case 3: // $4013
        this.sampleLength = value;
        break;
      default:
        break;
    }
  }

  cancelDma() {
    this.dmaPending = false;
    this.dmaType = null;
    this.dmaReadyAt = null;
    this.dmaActive = false;
    this.dmaFetchAt = null;
    this.dmaHaltAt = null;
    this.currentDmaType = null;
    this.oamOverlap = false;
  }

  /**
   * Dry-run the DMC from the current APU clock to `untilCycle` without
   * mutating live state. The simulation always reaches `untilCycle` (no
   * event-count cutoff); a fixed-size ring buffer keeps the newest DMA halt
   * transactions (including write-cycle retries) so CPU-lagged writes and
   * $2007 read conflicts can be resolved at the real CPU cycle. `events` is
   * the ring contents in chronological order, `eventCount` the total number
   * of recorded transactions and `droppedEvents` how many older entries were
   * overwritten by the ring.
   */
  simulateTo(untilCycle, { eventCapacity = DMC_SHADOW_EVENT_CAPACITY } = {}) {
    const realClock = Math.floor(this.apu.clock.cycles);
    const until = Math.floor(untilCycle);
    const eventRing = new DmcShadowEventRing(eventCapacity);
    if (!(until >= realClock)) {
      return {
        events: [],
        eventCapacity: eventRing.capacity,
        eventCount: 0,
        droppedEvents: 0,
        shadow: null,
        endCycle: realClock,
      };
    }
    const clone = Object.assign(Object.create(Object.getPrototypeOf(this)), this);
    clone.timer = { period: this.timer.period, elapsed: this.timer.elapsed, enabled: this.timer.enabled };
    const proxy = {
      clock: { cycles: realClock },
      oamDmaActive: false,
      readMemory: this.apu.readMemory ? () => 0 : null,
      cpuStallCycles: 0,
      isGetCycle: (cycle) => this.apu.isGetCycle(cycle),
      cpuCycleType: (cycle) => this.apu.cpuCycleType(cycle),
      currentCpuCycle: () => proxy.clock.cycles,
    };
    proxy.dmc = clone;
    clone.apu = proxy;
    const processAt = (t) => {
      proxy.clock.cycles = t;
      if (Number.isFinite(clone.abortPendingAt) && clone.abortPendingAt <= t) {
        clone.completeAbortedDma(clone.abortPendingAt);
      }
      if (clone.dmaPending && Number.isFinite(clone.dmaReadyAt) && clone.dmaReadyAt <= t) {
        const scheduledAt = clone.dmaReadyAt;
        const type = clone.dmaType;
        const result = clone.startDma(scheduledAt);
        if (result !== false) {
          eventRing.push({
            type,
            scheduledAt,
            haltAt: clone.dmaHaltAt,
            cycles: clone.lastDmaCycles,
            at: t,
          });
        }
      }
      if (clone.dmaActive && Number.isFinite(clone.dmaFetchAt) && clone.dmaFetchAt <= t) {
        clone.completeDmaFetch();
      }
    };
    let t = realClock;
    processAt(t);
    while (t < until) {
      t++;
      proxy.clock.cycles = t;
      clone.timer.elapsed += 1;
      let fired = 0;
      while (clone.timer.elapsed >= clone.timer.period && fired++ < 10000) {
        clone.timer.elapsed -= clone.timer.period;
        clone.clockTimer();
      }
      processAt(t);
    }
    return {
      events: eventRing.toArray(),
      eventCapacity: eventRing.capacity,
      eventCount: eventRing.eventCount,
      droppedEvents: eventRing.droppedEvents,
      shadow: clone,
      endCycle: t,
    };
  }

  /**
   * Return the DMA transaction that would halt the CPU on `cycle` (or null).
   * A load/reload DMA's halt cycle is the first cycle on which the CPU was
   * actually halted; the 3/4-cycle transaction then repeats the halted CPU
   * read on its dummy/alignment no-op cycles.
   */
  predictDmaAt(cycle) {
    const target = Math.floor(cycle);
    if (!(target >= Math.floor(this.apu.clock.cycles))) return null;
    const sim = this.simulateTo(target);
    for (const event of sim.events) {
      if (event.haltAt === target) return event;
    }
    return null;
  }

  /** First reload DMA start event that can produce a stop glitch at write `now`. */
  findReloadDmaNearStop(now) {
    if (!this.enabled || !this.stopGlitches) return null;
    const current = Math.floor(this.apu.clock.cycles);
    const period = Math.max(1, this.timer.period);
    const horizon = Math.max(now, current) + Math.max(period * 12 + 64, 600);
    const sim = this.simulateTo(horizon);
    let firstAfter = null;
    for (const event of sim.events) {
      if (event.type !== 'reload') continue;
      if (event.haltAt <= now && now < event.haltAt + event.cycles) return event;
      if (event.haltAt > now) {
        firstAfter = event;
        break;
      }
    }
    return firstAfter;
  }

  /** Record a DMC DMA register-read conflict from the CPU integration path. */
  noteRegisterReadConflict(cycle, totalReads) {
    this.readConflictCount++;
    this.lastReadConflictCycle = Math.floor(cycle);
    this.lastReadConflictExtraReads = Math.max(0, Math.floor(totalReads) - 1);
  }

  /**
   * Enable/disable DMC playback. Disabling clears bytes-remaining and keeps
   * the already-fetched sample byte and shift register (hardware tail). Near a
   * scheduled reload halt it can start and abort a 1-cycle DMA blip; a stop
   * during an already running DMA transaction cuts that DMA down to the same
   * single abort cycle (no memory read).
   */
  setEnabled(enabled, writeCycle = null) {
    if (!enabled) {
      const now = Number.isFinite(writeCycle) ? Math.floor(writeCycle) : Math.floor(this.apu.currentCpuCycle());
      const clockNow = Math.floor(this.apu.clock.cycles);
      let abortAt = null;
      let activeAbort = false;
      if (this.stopGlitches) {
        if (this.dmaActive && now >= this.dmaHaltAt && now < this.dmaFetchAt) {
          activeAbort = true;
        } else if (!this.dmaActive) {
          const event = this.findReloadDmaNearStop(now);
          if (event) {
            const delayed = event.haltAt !== event.scheduledAt;
            const delta = event.haltAt - now;
            const inRunningWindow = event.haltAt <= now && now < event.haltAt + event.cycles;
            if (!delayed && (delta === 2 || delta === 3 || inRunningWindow)) {
              abortAt = event.haltAt;
            }
          }
        }
      }
      this.enabled = false;
      this.bytesRemaining = 0;
      if (activeAbort) {
        const charged = this.lastDmaCycles;
        const overlap = !!this.oamOverlap;
        const reduction = Math.max(0, charged - 1);
        if (!overlap) {
          this.dmaStallCyclesTotal = Math.max(0, this.dmaStallCyclesTotal - reduction);
          if (this.apu.cpuStallCycles !== undefined) {
            this.apu.cpuStallCycles = Math.max(0, this.apu.cpuStallCycles - reduction);
          }
        }
        this.cancelDma();
        this.abortPendingAt = null;
        this.lastDmaCycles = 1;
        this.lastDmaExtraCycles = 1;
        this.abortedDmaCount++;
        return;
      }
      if (abortAt !== null) {
        this.cancelDma();
        this.abortPendingAt = Math.max(abortAt, clockNow);
        this.abortedDmaCount++;
        return;
      }
      this.cancelDma();
      return;
    }
    this.enabled = true;
    if (this.bytesRemaining === 0) this.restartSample();
    this.requestBufferFetch('load');
  }

  restartSample() {
    this.currentAddress = 0xc000 + (this.sampleAddress << 6);
    this.bytesRemaining = (this.sampleLength << 4) + 1;
  }

  read(addr) {
    return this.apu.readMemory ? this.apu.readMemory(addr) & 0xff : 0;
  }

  /** Queue a DMC DMA fetch when the sample buffer is empty and bytes remain. */
  requestBufferFetch(type = 'reload') {
    if (!this.enabled || this.bufferValid || this.bytesRemaining === 0) return false;
    if (this.dmaPending || this.dmaActive) return false;
    // A load DMA is anchored at the actual $4015 CPU write cycle (when Nes
    // provides cpuCycleProvider); reloads are scheduled from the APU clock.
    const now = type === 'load' ? this.apu.currentCpuCycle() : this.apu.clock.cycles;
    let readyAt;
    if (type === 'load') {
      // NESdev "DMC DMA": the load DMA tries to halt on a get cycle during the
      // 2nd APU cycle after the write, landing 3 or 4 CPU cycles later.
      readyAt = now + (this.apu.isGetCycle(now)
        ? DMC_DMA_LOAD_DELAY_ON_GET_CYCLES
        : DMC_DMA_LOAD_DELAY_ON_PUT_CYCLES);
    } else {
      // Reload DMAs are scheduled on the next put cycle.
      let candidate = Math.floor(now) + 1;
      while (this.apu.isGetCycle(candidate)) candidate++;
      readyAt = candidate;
    }
    this.dmaPending = true;
    this.dmaType = type;
    this.dmaReadyAt = readyAt;
    this.dmaActive = false;
    this.dmaFetchAt = null;
    this.currentDmaType = type;
    return true;
  }

  /** Compatibility helper: request a refill instead of reading synchronously. */
  fillBuffer() {
    return this.requestBufferFetch('reload');
  }

  /** Start the halt/dummy/alignment/get transaction at its scheduled cycle. */
  startDma(at) {
    const overlapOam = !!this.apu.oamDmaActive;
    // A DMA halt attempt fails on CPU write cycles (PUT); retry on each
    // following cycle until a CPU read cycle is reached. During OAM DMA the
    // CPU is already halted, so the DMC halt/dummy/alignment cycles overlap
    // the OAM transfer instead of costing CPU stalls of their own.
    let haltAt = Math.floor(at);
    let guard = 0;
    if (!overlapOam) {
      while (this.apu.cpuCycleType(haltAt) === 'write') {
        haltAt++;
        if (++guard > 32) {
          this.dmaReadyAt = haltAt;
          return false;
        }
      }
    }
    this.currentDmaType = this.dmaType;
    this.dmaPending = false;
    this.dmaType = null;
    this.dmaReadyAt = null;
    this.dmaActive = true;
    this.dmaHaltAt = haltAt;
    // NESdev "DMC DMA": a halt on a get cycle needs halt + dummy + get (3
    // cycles); a halt on a put cycle needs an extra alignment cycle (4 cycles).
    const getCycle = this.apu.isGetCycle(haltAt);
    const cycles = getCycle ? DMC_DMA_HALT_GET_CYCLES : DMC_DMA_HALT_PUT_CYCLES;
    this.dmaFetchAt = haltAt + cycles - 1;
    this.lastDmaCycles = cycles;
    this.oamOverlap = overlapOam;
    if (!overlapOam) {
      this.dmaStallCyclesTotal += cycles;
      this.apu.cpuStallCycles = (this.apu.cpuStallCycles ?? 0) + cycles;
    }
    return cycles;
  }

  /** Complete the memory read after the DMA stall cycles have elapsed. */
  completeDmaFetch() {
    const wasType = this.currentDmaType;
    this.dmaActive = false;
    this.dmaFetchAt = null;
    this.oamOverlap = false;
    if (!this.enabled || this.bytesRemaining === 0 || this.bufferValid) {
      this.dmaHaltAt = null;
      this.currentDmaType = null;
      return false;
    }
    const fetchCycle = Math.floor(this.apu.clock.cycles);
    this.sampleBuffer = this.read(this.currentAddress);
    this.dmaHaltAt = null;
    this.bufferValid = true;
    this.currentAddress++;
    if (this.currentAddress > 0xffff) this.currentAddress = 0x8000;
    this.bytesRemaining--;
    this.lastFetchCycle = fetchCycle;
    this.lastFetchCount++;
    this.currentDmaType = null;
    if (this.bytesRemaining === 0) {
      if (this.loop) {
        this.restartSample();
      } else {
        if (this.irqEnabled) this.irqFlag = true;
        // Implicit stop glitch: a 1-byte non-looping sample whose load DMA
        // finishes near the output unit's next byte boundary can trigger an
        // aborted DMA (2/3 cycles before the would-be halt) or, on late
        // RP2A03G/H CPUs, a full duplicate reload DMA one cycle before it.
        if (this.stopGlitches && wasType === 'load' && this.sampleLength === 0 && this.apu.readMemory) {
          this.handleImplicitStop(fetchCycle);
        }
      }
    }
    return true;
  }

  /** Resolve the 1-byte non-looping implicit-stop window. */
  handleImplicitStop(fetchCycle) {
    if (!this.enabled || this.bufferValid === false) return;
    const period = this.timer.period;
    if (!(period > 0)) return;
    let haltAt;
    if (this.lastTimerClockCycle === fetchCycle) {
      // The load DMA ended on the same cycle as the output unit's timer
      // boundary: the byte moves into the shifter and the would-be reload
      // halt attempt is one cycle later.
      haltAt = Math.floor(fetchCycle) + 1;
      while (this.apu.isGetCycle(haltAt)) haltAt++;
    } else {
      let due = period - this.timer.elapsed;
      if (due <= 0) due = period;
      const boundary = fetchCycle + Math.ceil(due) + this.bitsRemaining * period;
      haltAt = Math.floor(boundary) + 1;
      while (this.apu.isGetCycle(haltAt)) haltAt++;
    }
    const delta = haltAt - fetchCycle;
    if (delta === 2 || delta === 3) {
      if (this.apu.cpuCycleType(haltAt) === 'write') return;
      this.abortPendingAt = haltAt;
      this.abortedDmaCount++;
      return;
    }
    if (delta === 1 && this.lateRevision) {
      // Move the first byte into the shift register, restart the address and
      // force a duplicate reload DMA from the same address. The fetched extra
      // byte is played after the first byte because the buffer is retained.
      if (this.bitsRemaining === 0) {
        this.shiftRegister = this.sampleBuffer;
        this.bufferValid = false;
        this.bitsRemaining = 8;
      }
      this.currentAddress = 0xc000 + (this.sampleAddress << 6);
      this.bytesRemaining = 1;
      this.unexpectedDmaCount++;
      // Do not let the normal requestBufferFetch suppress this forced request.
      this.dmaPending = true;
      this.dmaType = 'reload';
      this.currentDmaType = 'reload';
      this.dmaReadyAt = haltAt;
      this.dmaActive = false;
      this.dmaFetchAt = null;
    }
  }

  /** Complete a 1-cycle aborted DMC DMA (explicit or implicit stop glitch). */
  completeAbortedDma(at) {
    this.abortPendingAt = null;
    this.lastDmaCycles = 1;
    this.lastDmaExtraCycles = 1;
    const overlapOam = !!this.apu.oamDmaActive;
    this.dmaStallCyclesTotal += 1;
    if (!overlapOam) this.apu.cpuStallCycles = (this.apu.cpuStallCycles ?? 0) + 1;
    return at;
  }

  clockTimer() {
    this.lastTimerClockCycle = Math.floor(this.apu.clock.cycles);
    this.timerClockCount++;
    // Output unit: start a new byte cycle when the shifter is empty. It only
    // checks the 1-byte buffer at timer clocks; a DMA fills it asynchronously.
    if (this.bitsRemaining === 0) {
      if (!this.bufferValid) return;
      this.shiftRegister = this.sampleBuffer;
      this.bufferValid = false;
      this.bitsRemaining = 8;
      if (this.enabled && this.bytesRemaining > 0) this.requestBufferFetch('reload');
    }

    if (this.shiftRegister & 1) {
      if (this.outputLevel < 126) this.outputLevel += 2;
    } else if (this.outputLevel > 1) {
      this.outputLevel -= 2;
    }
    this.shiftRegister >>= 1;
    this.bitsRemaining--;
  }

  saveState() {
    return {
      enabled: this.enabled,
      irqEnabled: this.irqEnabled,
      loop: this.loop,
      rateIndex: this.rateIndex,
      outputLevel: this.outputLevel,
      sampleAddress: this.sampleAddress,
      sampleLength: this.sampleLength,
      currentAddress: this.currentAddress,
      bytesRemaining: this.bytesRemaining,
      bufferValid: this.bufferValid,
      sampleBuffer: this.sampleBuffer,
      shiftRegister: this.shiftRegister,
      bitsRemaining: this.bitsRemaining,
      irqFlag: this.irqFlag,
      dmaPending: this.dmaPending,
      dmaType: this.dmaType,
      dmaReadyAt: this.dmaReadyAt,
      dmaActive: this.dmaActive,
      dmaFetchAt: this.dmaFetchAt,
      dmaHaltAt: this.dmaHaltAt,
      lastDmaCycles: this.lastDmaCycles,
      dmaStallCyclesTotal: this.dmaStallCyclesTotal,
      currentDmaType: this.currentDmaType,
      abortPendingAt: this.abortPendingAt,
      abortedDmaCount: this.abortedDmaCount,
      unexpectedDmaCount: this.unexpectedDmaCount,
      lastFetchCycle: this.lastFetchCycle,
      lastFetchCount: this.lastFetchCount,
      oamOverlap: this.oamOverlap,
      oamOverlapExtensions: this.oamOverlapExtensions,
      oamPostCycles: this.oamPostCycles,
      lastDmaExtraCycles: this.lastDmaExtraCycles,
      lastTimerClockCycle: this.lastTimerClockCycle,
      timerClockCount: this.timerClockCount,
      readConflictCount: this.readConflictCount,
      lastReadConflictCycle: this.lastReadConflictCycle,
      lastReadConflictExtraReads: this.lastReadConflictExtraReads,
      timerPeriod: this.timer.period,
      timerElapsed: this.timer.elapsed,
    };
  }

  loadState(state) {
    const { timerPeriod, timerElapsed, ...fields } = state;
    Object.assign(this, fields);
    this.dmaPending = state.dmaPending ?? false;
    this.dmaType = state.dmaType ?? null;
    this.dmaReadyAt = state.dmaReadyAt ?? null;
    this.dmaActive = state.dmaActive ?? false;
    this.dmaFetchAt = state.dmaFetchAt ?? null;
    this.dmaHaltAt = state.dmaHaltAt ?? null;
    this.lastDmaCycles = state.lastDmaCycles ?? 0;
    this.dmaStallCyclesTotal = state.dmaStallCyclesTotal ?? 0;
    this.currentDmaType = state.currentDmaType ?? null;
    this.abortPendingAt = state.abortPendingAt ?? null;
    this.abortedDmaCount = state.abortedDmaCount ?? 0;
    this.unexpectedDmaCount = state.unexpectedDmaCount ?? 0;
    this.lastFetchCycle = state.lastFetchCycle ?? null;
    this.lastFetchCount = state.lastFetchCount ?? 0;
    this.oamOverlap = state.oamOverlap ?? false;
    this.oamOverlapExtensions = state.oamOverlapExtensions ?? 0;
    this.oamPostCycles = state.oamPostCycles ?? 0;
    this.lastDmaExtraCycles = state.lastDmaExtraCycles ?? 0;
    this.lastTimerClockCycle = state.lastTimerClockCycle ?? null;
    this.timerClockCount = state.timerClockCount ?? 0;
    this.readConflictCount = state.readConflictCount ?? 0;
    this.lastReadConflictCycle = state.lastReadConflictCycle ?? null;
    this.lastReadConflictExtraReads = state.lastReadConflictExtraReads ?? 0;
    this.timer.period = timerPeriod;
    this.timer.elapsed = timerElapsed;
  }
}

export class Apu {
  /**
   * @param {{sampleRate?: number, timing?: object, maxBufferedSamples?: number,
   *   rcFilter?: boolean|'nes'|'famicom', rcFilterModel?: 'nes'|'famicom',
   *   dmcStopGlitches?: boolean, dmcLateRevision?: boolean}} [options]
   */
  constructor(options = {}) {
    this.timing = options.timing ?? NTSC_TIMING;
    this.sampleRate = options.sampleRate ?? 44100;
    if (!(this.sampleRate > 0)) throw new RangeError('APU sampleRate must be > 0');
    this.maxBufferedSamples = options.maxBufferedSamples ?? 48000;
    const filterOption = options.rcFilter ?? true;
    this.rcFilterEnabled = filterOption !== false;
    this.rcFilterModel = options.rcFilterModel ?? (filterOption === 'famicom' ? 'famicom' : 'nes');
    if (this.rcFilterModel !== 'famicom') this.rcFilterModel = 'nes';
    this.analogFilter = new NesRcFilter(this.sampleRate, this.rcFilterModel);
    this.dmcStopGlitches = options.dmcStopGlitches !== false;
    this.dmcLateRevision = options.dmcLateRevision !== false;
    this.oamDmaActive = false;
    this.lastRawSample = 0;
    this.lastOutputSample = 0;

    this.clock = new Clock(this.timing.cpuFrequency);
    /** Hook for DMC sample fetches, wired by Nes to the CPU bus. */
    this.readMemory = null;
    /** CPU stall cycles reported by DMC DMA transactions, consumed by Nes. */
    this.cpuStallCycles = 0;
    /**
     * Optional CPU bus-phase source `(absoluteCpuCycle) => 'read' | 'write' |
     * undefined`, wired by Nes to Cpu6502.busCycleAt. It lets DMC DMA halt
     * attempts fail on real CPU write cycles instead of guessing from parity.
     */
    this.busPhaseSource = null;
    /**
     * Optional provider for the absolute CPU cycle of the write currently
     * being executed (wired to Cpu6502.currentWriteCycle). Anchors $4015 DMC
     * load DMAs and $4017 frame-counter reset delays at the real write cycle.
     */
    this.cpuCycleProvider = null;
    /** Get cycles are the first half of each APU cycle; configurable phase. */
    this.getOnEvenCycles = true;
    /**
     * Optional external audio callback, wired by Nes for MMC5 audio. It may
     * return a numeric 8-bit PCM level (legacy) or an object
     * `{ pcm, pulse1, pulse2 }` with the PCM level and both MMC5 pulse outputs.
     */
    this.externalAudio = null;
    // Debug/test hook: set false to exercise the event-loop step path
    // (both paths must produce identical state and samples).
    this.useStepFastPath = true;
    this.pulse1 = new PulseChannel(this, true);
    this.pulse2 = new PulseChannel(this, false);
    this.triangle = new TriangleChannel(this);
    this.noise = new NoiseChannel(this);
    this.dmc = new DmcChannel(this);
    // The frame sequencer is driven cycle-exactly by Apu.step(), not by a
    // generic Clock timer, so its 3/4-cycle reset delay and the three-cycle
    // IRQ window can be scheduled on exact CPU cycles.
    this.frameTimer = { period: FRAME_SEQUENCER_4_STEP_PERIOD, elapsed: 0 };
    this.sampleTimer = this.clock.addTimer(this.timing.cpuFrequency / this.sampleRate, () => this.pushSample());
    this.sampleBuffer = [];

    const freshPulse = (channel) => {
      channel.enabled = false;
      channel.duty = 0;
      channel.dutyIndex = 0;
      channel.period = 0;
      channel.muted = true;
      channel.envelope = new Envelope();
      channel.length = new LengthCounter();
      channel.sweep = new SweepUnit(channel.isChannel1);
      setTimerPeriod(channel.timer, 2);
    };
    this.freshPulse = freshPulse;
    this.reset();
  }

  reset() {
    this.clock.reset();
    this.frameMode5 = false;
    this.frameIrqInhibit = false;
    this.frameIrq = false;
    this.frameStep = 0;
    this.framePendingValue = null;
    this.framePendingFireAt = null;
    this.frameEventAt = null;
    this.frameIrqPreAt = null;
    this.frameIrqPostAt = null;
    this.frameResetAt = 0;
    this.frameTimerElapsed = 0;
    /** Pending CPU $4015 reads resolved against the frame event schedule. */
    this.frameStatusReads = [];
    this.cpuStallCycles = 0;
    this.oamDmaActive = false;
    this.lastRawSample = 0;
    this.lastOutputSample = 0;
    this.sampleBuffer.length = 0;

    this.freshPulse(this.pulse1);
    this.freshPulse(this.pulse2);

    this.triangle.enabled = false;
    this.triangle.control = false;
    this.triangle.linearReloadValue = 0;
    this.triangle.linearCounter = 0;
    this.triangle.linearReloadFlag = false;
    this.triangle.period = 0;
    this.triangle.sequenceIndex = 0;
    this.triangle.length = new LengthCounter();
    setTimerPeriod(this.triangle.timer, 1);

    this.noise.enabled = false;
    this.noise.mode = false;
    this.noise.periodIndex = 0;
    this.noise.lfsr = 1;
    this.noise.envelope = new Envelope();
    this.noise.length = new LengthCounter();
    setTimerPeriod(this.noise.timer, NOISE_PERIOD_TABLE[0]);

    this.dmc.reset();
    this.frameTimer.period = FRAME_SEQUENCER_4_STEP_PERIOD;
    this.frameTimer.elapsed = 0;
    this.sampleTimer.period = this.timing.cpuFrequency / this.sampleRate;
    this.sampleTimer.elapsed = 0;
    // Power-on acts like a 4-step sequence anchored one cycle past reset so
    // its nominal schedule starts at 7457/14913/22371/29829 and the IRQ flag
    // spans the three CPU cycles 29828-29830.
    this.resetFrameSequencer(1, false, { enablePreIrq: true });
    // Charge the output high-pass to the idle mixer DC level (the triangle
    // DAC holds sequence position 0 = 15). A ROM that never writes the APU
    // therefore produces exact zero samples, while an active channel still
    // sees the usual AC-coupled step response.
    this.analogFilter.reset(this.rcFilterEnabled ? this.mix() : 0);
  }

  /** Wire a CPU bus-phase source (see constructor). */
  setBusPhaseSource(source) {
    this.busPhaseSource = typeof source === 'function' ? source : null;
    return this;
  }

  /** Wire a provider for the absolute CPU cycle of a current CPU write. */
  setCpuCycleProvider(provider) {
    this.cpuCycleProvider = typeof provider === 'function' ? provider : null;
    return this;
  }

  /** Absolute CPU cycle of the write being executed, or the APU clock. */
  currentCpuCycle() {
    const value = typeof this.cpuCycleProvider === 'function' ? this.cpuCycleProvider() : null;
    return Number.isFinite(value) ? Math.floor(value) : this.clock.cycles;
  }

  /** True when a CPU cycle falls in the get (read-capable) half of the APU cycle. */
  isGetCycle(cycle) {
    return (((Math.floor(cycle) & 1) === 0) === this.getOnEvenCycles);
  }

  /** Actual CPU bus type for a cycle; standalone callers default to read. */
  cpuCycleType(cycle) {
    if (typeof this.busPhaseSource === 'function') {
      const value = this.busPhaseSource(cycle);
      if (value === 'write' || value === 'W' || value === 'w' || value === true || value === 1) return 'write';
      if (value === 'read' || value === 'R' || value === 'r' || value === false || value === 0) return 'read';
    }
    return 'read';
  }

  /** Process DMC events that are already due at the current boundary. */
  serviceDmcAt(now) {
    if (Number.isFinite(this.dmc.abortPendingAt) && this.dmc.abortPendingAt <= now) {
      this.dmc.completeAbortedDma(this.dmc.abortPendingAt);
    }
    if (this.dmc.dmaPending && Number.isFinite(this.dmc.dmaReadyAt) && this.dmc.dmaReadyAt <= now) {
      this.dmc.startDma(this.dmc.dmaReadyAt);
    }
    if (this.dmc.dmaActive && Number.isFinite(this.dmc.dmaFetchAt) && this.dmc.dmaFetchAt <= now) {
      this.dmc.completeDmaFetch();
    }
  }

  /** Predict whether a DMC DMA would halt the CPU on `cycle`; returns event or null. */
  predictDmcDmaAt(cycle) {
    return this.dmc.predictDmaAt(cycle);
  }

  /** True when the APU asserts the CPU IRQ line. */
  get irqLine() {
    return (this.frameIrq && !this.frameIrqInhibit) || this.dmc.irqFlag;
  }

  /** Consume and return CPU stall cycles raised by DMC DMA since the last call. */
  takeCpuStallCycles() {
    const stalls = this.cpuStallCycles;
    this.cpuStallCycles = 0;
    return stalls;
  }

  /** Region-specific APU frame sequencer schedule (NTSC / PAL). */
  frameSchedule(mode5 = this.frameMode5) {
    const schedule = frameSequencerForTiming(this.timing);
    return mode5 ? schedule.fiveStep : schedule.fourStep;
  }

  /** Advance the APU by a number of CPU cycles, processing exact events. */
  step(cycles) {
    if (!(cycles > 0)) return;
    let remaining = cycles;
    let guard = 0;
    const start = this.clock.cycles;
    this.serviceDmcAt(start);
    // Fast path: when no scheduled frame/DMC event falls inside this short
    // CPU step, advance the clock and timers in one call (identical cycles,
    // sample timing and frameTimer bookkeeping).
    const dmcFast = this.dmc;
    const end = start + cycles;
    const frameSafe = (this.framePendingFireAt === null || this.framePendingFireAt > end) &&
      (this.frameEventAt === null || this.frameEventAt > end) &&
      (this.frameIrqPreAt === null || this.frameIrqPreAt > end) &&
      (this.frameIrqPostAt === null || this.frameIrqPostAt > end) &&
      this.frameStatusReads.length === 0;
    if (this.useStepFastPath && frameSafe &&
      !dmcFast.dmaPending && !dmcFast.dmaActive &&
      (dmcFast.abortPendingAt === null || dmcFast.abortPendingAt > end) &&
      (!dmcFast.timer.enabled || dmcFast.timer.period - dmcFast.timer.elapsed > cycles)) {
      this.clock.tick(cycles);
      this.frameTimerElapsed = Math.max(0, this.clock.cycles - this.frameResetAt);
      this.frameTimer.elapsed = this.frameTimerElapsed;
      return;
    }
    while (remaining > 0) {
      const now = this.clock.cycles;
      const target = now + remaining;
      let next = target;
      let time = this.framePendingFireAt;
      if (time > now && time < next) next = time;
      time = this.frameEventAt;
      if (time > now && time < next) next = time;
      time = this.frameIrqPreAt;
      if (time > now && time < next) next = time;
      time = this.frameIrqPostAt;
      if (time > now && time < next) next = time;
      if (this.frameStatusReads.length > 0) {
        time = this.frameStatusReads[0].cycle;
        if (time > now && time < next) next = time;
      }
      const dmc = this.dmc;
      time = dmc.abortPendingAt;
      if (time > now && time < next) next = time;
      if (dmc.dmaPending) {
        time = dmc.dmaReadyAt;
        if (time > now && time < next) next = time;
      }
      if (dmc.dmaActive) {
        time = dmc.dmaFetchAt;
        if (time > now && time < next) next = time;
      }
      // Split long steps at the DMC timer so its callback sees the exact cycle.
      if (dmc.timer.enabled) {
        let due = dmc.timer.period - dmc.timer.elapsed;
        if (due <= 0) due = dmc.timer.period;
        time = now + due;
        if (time > now && time < next) next = time;
      }

      const delta = next - now;
      if (!(delta > 0)) break;
      this.clock.tick(delta);
      remaining -= delta;
      const t = this.clock.cycles;

      if (this.framePendingFireAt !== null && this.framePendingFireAt <= t) {
        const value = this.framePendingValue;
        this.framePendingValue = null;
        this.framePendingFireAt = null;
        this.resetFrameSequencer(t, (value & APU_FRAME_COUNTER_MODE5_BIT) !== 0, { enablePreIrq: true });
      }

      if (dmc.abortPendingAt !== null && dmc.abortPendingAt <= t) {
        dmc.completeAbortedDma(dmc.abortPendingAt);
      }
      if (dmc.dmaPending && dmc.dmaReadyAt <= t) {
        dmc.startDma(dmc.dmaReadyAt);
      }
      if (dmc.dmaActive && dmc.dmaFetchAt <= t) {
        dmc.completeDmaFetch();
      }

      // The flag is set on the pre cycle, on the step-4 cycle and on the post
      // cycle (three consecutive CPU cycles). With interrupt inhibit set, the
      // readable flag still appears during the first two cycles and is
      // cleared on the post cycle (Mesen / AccuracyCoin behavior).
      if (this.frameIrqPreAt !== null && this.frameIrqPreAt <= t) {
        if (!this.frameMode5) this.frameIrq = true;
        this.frameIrqPreAt = null;
      }
      if (this.frameEventAt !== null && this.frameEventAt <= t) {
        this.processFrameEvent(this.frameEventAt);
      }
      if (this.frameIrqPostAt !== null && this.frameIrqPostAt <= t) {
        if (!this.frameMode5) {
          this.frameIrq = true;
          if (this.frameIrqInhibit) this.frameIrq = false;
        }
        this.frameIrqPostAt = null;
      }

      // Apply deferred $4015 read side effects after all events at this
      // cycle. A flag set in the read cycle was reported as 1 and survives.
      while (this.frameStatusReads.length > 0 && this.frameStatusReads[0].cycle <= t) {
        const pendingRead = this.frameStatusReads.shift();
        if (!pendingRead.setAtRead) this.frameIrq = false;
      }

      this.frameTimerElapsed = Math.max(0, this.clock.cycles - this.frameResetAt);
      this.frameTimer.elapsed = this.frameTimerElapsed;
      if (++guard > cycles * 8 + 1000) break;
    }
  }

  writeReg(address, value) {
    value &= 0xff;
    if (address >= 0x4000 && address <= 0x4003) {
      this.pulse1.write(address - 0x4000, value);
    } else if (address >= 0x4004 && address <= 0x4007) {
      this.pulse2.write(address - 0x4004, value);
    } else if (address >= 0x4008 && address <= 0x400b) {
      this.triangle.write(address - 0x4008, value);
    } else if (address >= 0x400c && address <= 0x400f) {
      this.noise.write(address - 0x400c, value);
    } else if (address >= 0x4010 && address <= 0x4013) {
      this.dmc.write(address - 0x4010, value);
    } else if (address === 0x4015) {
      this.writeStatus(value);
    } else if (address === 0x4017) {
      this.writeFrameCounter(value);
    }
  }

  writeStatus(value) {
    this.pulse1.setEnabled((value & 0x01) !== 0);
    this.pulse2.setEnabled((value & 0x02) !== 0);
    this.triangle.setEnabled((value & 0x04) !== 0);
    this.noise.setEnabled((value & 0x08) !== 0);
    this.dmc.irqFlag = false; // any write to $4015 clears the DMC IRQ flag
    this.dmc.setEnabled((value & 0x10) !== 0, this.currentCpuCycle());
  }

  /** Value of $4015 without the read side effect (frame IRQ flag stays set). */
  peekStatus() {
    let result = 0;
    if (this.pulse1.length.value > 0) result |= APU_STATUS_PULSE1_BIT;
    if (this.pulse2.length.value > 0) result |= APU_STATUS_PULSE2_BIT;
    if (this.triangle.length.value > 0) result |= APU_STATUS_TRIANGLE_BIT;
    if (this.noise.length.value > 0) result |= APU_STATUS_NOISE_BIT;
    if (this.dmc.bytesRemaining > 0) result |= APU_STATUS_DMC_ACTIVE_BIT;
    if (this.dmc.irqFlag) result |= APU_STATUS_DMC_IRQ_BIT;
    if (this.frameIrq) result |= APU_STATUS_FRAME_IRQ_BIT;
    return result;
  }

  readStatus() {
    const result = this.peekStatus();
    // NESdev "APU Status": reading $4015 clears only the frame IRQ flag; the
    // DMC IRQ flag is cleared by a $4015 write, and length status stays live.
    this.frameIrq = false;
    return result;
  }

  /**
   * Simulate the frame-IRQ flag state at `targetCycle` without mutating the
   * live sequencer. Returns { flag, setAtTarget } where setAtTarget is true
   * when an event on the target cycle set the flag (so the read reports 1 and
   * must not clear it).
   */
  frameIrqStateAt(targetCycle) {
    let mode5 = this.frameMode5;
    let inhibit = this.frameIrqInhibit;
    let flag = this.frameIrq;
    let pendingValue = this.framePendingValue;
    let pendingFireAt = this.framePendingFireAt;
    let eventAt = this.frameEventAt;
    let preAt = this.frameIrqPreAt;
    let postAt = this.frameIrqPostAt;
    let step = this.frameStep;
    let setAtTarget = false;
    let halfClocks = 0;
    const target = Math.floor(targetCycle);
    let guard = 0;
    while (guard++ < 10000) {
      let next = Infinity;
      let kind = null;
      if (pendingFireAt !== null && pendingFireAt <= target && pendingFireAt < next) {
        next = pendingFireAt;
        kind = 'pending';
      }
      if (preAt !== null && preAt <= target && preAt < next) {
        next = preAt;
        kind = 'pre';
      }
      if (eventAt !== null && eventAt <= target && eventAt < next) {
        next = eventAt;
        kind = 'event';
      }
      if (postAt !== null && postAt <= target && postAt < next) {
        next = postAt;
        kind = 'post';
      }
      if (kind === null) break;
      const t = next;
      if (kind === 'pending') {
        const value = pendingValue;
        pendingValue = null;
        pendingFireAt = null;
        mode5 = (value & APU_FRAME_COUNTER_MODE5_BIT) !== 0;
        step = 0;
        const schedule = this.frameSchedule(mode5);
        eventAt = t + schedule.firstOffset;
        postAt = null;
        preAt = !mode5 ? t + schedule.irqPreOffset : null;
      } else if (kind === 'pre') {
        if (!mode5) {
          flag = true;
          if (t === target) setAtTarget = true;
        }
        preAt = null;
      } else if (kind === 'event') {
        const schedule = this.frameSchedule(mode5);
        const halfClock = mode5 ? (step === 1 || step === 4) : (step === 1 || step === 3);
        if (halfClock) halfClocks += 1;
        if (!mode5 && step === 3) {
          flag = true;
          if (t === target) setAtTarget = true;
          postAt = t + 1;
          preAt = t + schedule.period - 1;
        }
        eventAt = t + schedule.intervals[step];
        step = (step + 1) % schedule.intervals.length;
      } else {
        if (!mode5) {
          flag = true;
          if (inhibit) flag = false;
          if (t === target && !inhibit) setAtTarget = true;
        }
        postAt = null;
      }
    }
    return { flag, setAtTarget: setAtTarget && flag, halfClocks };
  }

  /**
   * $4015 read at a known CPU cycle. All readable status bits are evaluated
   * as of the read cycle (NESdev APU status / AccuracyCoin): length-counter
   * half-frame clocks up to and including the target cycle decrement the
   * counters, DMC bytes-remaining/IRQ come from the read-only DMC shadow, and
   * the frame-IRQ flag resolves across its three-cycle set/clear window. The
   * frame-IRQ read side effect is applied later in step() at the exact cycle;
   * a flag set on the read cycle reads as 1 and is not cleared.
   */
  readStatusAt(cycle) {
    const target = Math.floor(cycle);
    if (!Number.isFinite(target) || target <= this.clock.cycles) {
      // Events at the current APU clock boundary are already processed.
      return this.readStatus();
    }
    const simulated = this.frameIrqStateAt(target);
    const halfClocks = simulated.halfClocks ?? 0;
    let status = 0;
    const lengthAtTarget = (length) => {
      const value = Math.max(0, length.value - (length.halt ? 0 : halfClocks));
      return value > 0;
    };
    if (lengthAtTarget(this.pulse1.length)) status |= APU_STATUS_PULSE1_BIT;
    if (lengthAtTarget(this.pulse2.length)) status |= APU_STATUS_PULSE2_BIT;
    if (lengthAtTarget(this.triangle.length)) status |= APU_STATUS_TRIANGLE_BIT;
    if (lengthAtTarget(this.noise.length)) status |= APU_STATUS_NOISE_BIT;
    let dmcBytesRemaining = this.dmc.bytesRemaining;
    let dmcIrqFlag = this.dmc.irqFlag;
    const dmc = this.dmc;
    if (target > this.clock.cycles && dmc.enabled &&
      (dmc.bytesRemaining > 0 || dmc.dmaPending || dmc.dmaActive || dmc.abortPendingAt !== null)) {
      const shadow = dmc.simulateTo(target).shadow;
      if (shadow) {
        dmcBytesRemaining = shadow.bytesRemaining;
        dmcIrqFlag = shadow.irqFlag;
      }
    }
    if (dmcBytesRemaining > 0) status |= APU_STATUS_DMC_ACTIVE_BIT;
    if (dmcIrqFlag) status |= APU_STATUS_DMC_IRQ_BIT;
    if (simulated.flag) status |= APU_STATUS_FRAME_IRQ_BIT;
    this.frameStatusReads.push({ cycle: target, setAtRead: simulated.setAtTarget });
    if (this.frameStatusReads.length > 1) {
      for (let i = 1; i < this.frameStatusReads.length; i++) {
        const entry = this.frameStatusReads[i];
        if (entry.cycle < this.frameStatusReads[i - 1].cycle) {
          this.frameStatusReads.sort((a, b) => a.cycle - b.cycle);
          break;
        }
      }
    }
    return status;
  }

  writeFrameCounter(value) {
    // Interrupt inhibit takes effect immediately; mode and sequencer reset
    // are applied 3 or 4 CPU cycles later (APU phase alignment).
    this.frameIrqInhibit = (value & APU_FRAME_COUNTER_IRQ_INHIBIT_BIT) !== 0;
    if (this.frameIrqInhibit) this.frameIrq = false;
    // Anchor the reset delay at the actual CPU write cycle when Nes wires
    // cpuCycleProvider; otherwise use the APU clock (standalone tests).
    const now = this.currentCpuCycle();
    this.framePendingValue = value & 0xff;
    this.framePendingFireAt = now +
      ((now & 1) === 0
        ? APU_FRAME_COUNTER_RESET_DELAY_EVEN_CYCLES
        : APU_FRAME_COUNTER_RESET_DELAY_ODD_CYCLES);
  }

  resetFrameSequencer(resetTime, mode5, { enablePreIrq = true, clockImmediate = true } = {}) {
    this.frameMode5 = !!mode5;
    this.frameStep = 0;
    this.frameResetAt = resetTime;
    const schedule = this.frameSchedule(this.frameMode5);
    this.frameEventAt = resetTime + schedule.firstOffset;
    this.frameIrqPostAt = null;
    this.frameIrqPreAt = !this.frameMode5 && enablePreIrq ? resetTime + schedule.irqPreOffset : null;
    this.frameTimer.period = schedule.period;
    this.frameTimer.elapsed = 0;
    this.frameTimerElapsed = 0;
    if (this.frameMode5 && clockImmediate) {
      // Writing $4017 with bit 7 set clocks quarter + half frame once after
      // the 3/4-cycle reset delay (envelopes/linear counter and length/sweep).
      this.clockQuarterFrame();
      this.clockHalfFrame();
    }
  }

  processFrameEvent(at) {
    const mode5 = this.frameMode5;
    const step = this.frameStep;
    const schedule = this.frameSchedule(mode5);
    if (mode5) {
      if (step === 0) {
        this.clockQuarterFrame();
      } else if (step === 1) {
        this.clockQuarterFrame();
        this.clockHalfFrame();
      } else if (step === 2) {
        this.clockQuarterFrame();
      } else if (step === 4) {
        this.clockQuarterFrame();
        this.clockHalfFrame();
      }
    } else if (step === 0) {
      this.clockQuarterFrame();
    } else if (step === 1) {
      this.clockQuarterFrame();
      this.clockHalfFrame();
    } else if (step === 2) {
      this.clockQuarterFrame();
    } else if (step === 3) {
      this.clockQuarterFrame();
      this.clockHalfFrame();
      // The readable flag is set even while inhibited; the post cycle clears
      // it again when inhibit is active (see step() post handling).
      this.frameIrq = true;
      this.frameIrqPostAt = at + APU_FRAME_IRQ_POST_OFFSET_CYCLES;
      this.frameIrqPreAt = at + schedule.period + APU_FRAME_IRQ_PRE_OFFSET_CYCLES;
    }
    const intervals = schedule.intervals;
    this.frameEventAt = at + intervals[step];
    this.frameStep = (step + 1) % intervals.length;
  }

  clockFrameSequencer() {
    this.processFrameEvent(this.clock.cycles);
  }

  clockQuarterFrame() {
    this.pulse1.clockEnvelope();
    this.pulse2.clockEnvelope();
    this.triangle.clockLinearCounter();
    this.noise.clockEnvelope();
  }

  clockHalfFrame() {
    this.pulse1.clockLength();
    this.pulse2.clockLength();
    this.triangle.clockLength();
    this.noise.clockLength();
    this.pulse1.clockSweep();
    this.pulse2.clockSweep();
  }

  /** Current mixed output, roughly 0..1. */
  mix() {
    let pcm = 0;
    let mmc5Pulse1 = 0;
    let mmc5Pulse2 = 0;
    let expansion = null;
    const external = typeof this.externalAudio === 'function' ? this.externalAudio() : 0;
    if (typeof external === 'number') {
      pcm = external;
    } else if (external && typeof external === 'object') {
      pcm = external.pcm ?? 0;
      mmc5Pulse1 = external.pulse1 ?? 0;
      mmc5Pulse2 = external.pulse2 ?? 0;
      const hasExpansion =
        external.vrc6Pulse1 !== undefined ||
        external.vrc6Pulse2 !== undefined ||
        external.vrc6Saw !== undefined ||
        external.namcoMix !== undefined ||
        Array.isArray(external.namcoRaw) ||
        external.sunsoftPulse1 !== undefined ||
        external.sunsoftPulse2 !== undefined ||
        external.sunsoftPulse3 !== undefined ||
        external.vrc7Mix !== undefined ||
        Array.isArray(external.vrc7Channels) ||
        external.sunsoftMix !== undefined ||
        external.mapper18Adpcm !== undefined;
      if (hasExpansion) expansion = external;
    }
    return mixChannels(
      this.pulse1.output,
      this.pulse2.output,
      this.triangle.output,
      this.noise.output,
      this.dmc.output,
      pcm,
      mmc5Pulse1,
      mmc5Pulse2,
      expansion,
    );
  }

  /**
   * Produce one output sample: raw nonlinear mixer result followed by the
   * optional NES/Famicom RC high-pass and low-pass stages.
   */
  sample() {
    const raw = this.mix();
    this.lastRawSample = raw;
    const filtered = this.rcFilterEnabled ? this.analogFilter.process(raw) : raw;
    this.lastOutputSample = filtered;
    return filtered;
  }

  pushSample() {
    this.sampleBuffer.push(this.sample());
    if (this.sampleBuffer.length > this.maxBufferedSamples) {
      this.sampleBuffer.splice(0, this.sampleBuffer.length - this.maxBufferedSamples);
    }
  }

  /** Return and clear all buffered audio samples (Float32Array). */
  drainSamples() {
    const out = Float32Array.from(this.sampleBuffer);
    this.sampleBuffer.length = 0;
    return out;
  }

  saveState() {
    return {
      clockCycles: this.clock.cycles,
      frameMode5: this.frameMode5,
      frameIrqInhibit: this.frameIrqInhibit,
      frameIrq: this.frameIrq,
      frameStep: this.frameStep,
      framePendingValue: this.framePendingValue,
      framePendingFireAt: this.framePendingFireAt,
      frameEventAt: this.frameEventAt,
      frameIrqPreAt: this.frameIrqPreAt,
      frameIrqPostAt: this.frameIrqPostAt,
      frameResetAt: this.frameResetAt,
      frameTimerElapsed: Math.max(0, this.clock.cycles - this.frameResetAt),
      frameTimerPeriod: this.frameTimer.period,
      sampleTimerElapsed: this.sampleTimer.elapsed,
      frameStatusReads: this.frameStatusReads.map((read) => ({ ...read })),
      cpuStallCycles: this.cpuStallCycles,
      rcFilterEnabled: this.rcFilterEnabled,
      rcFilterModel: this.rcFilterModel,
      rcFilter: this.analogFilter.saveState(),
      lastRawSample: this.lastRawSample,
      lastOutputSample: this.lastOutputSample,
      getOnEvenCycles: this.getOnEvenCycles,
      pulse1: this.pulse1.saveState(),
      pulse2: this.pulse2.saveState(),
      triangle: this.triangle.saveState(),
      noise: this.noise.saveState(),
      dmc: this.dmc.saveState(),
    };
  }

  loadState(state) {
    this.clock.cycles = state.clockCycles;
    this.frameMode5 = state.frameMode5;
    this.frameIrqInhibit = state.frameIrqInhibit;
    this.frameIrq = state.frameIrq;
    this.frameStep = state.frameStep;
    this.frameTimerElapsed = state.frameTimerElapsed ?? 0;
    this.frameTimer.period = state.frameTimerPeriod ?? FRAME_SEQUENCER_4_STEP_PERIOD;
    this.frameTimer.elapsed = this.frameTimerElapsed;
    this.sampleTimer.elapsed = state.sampleTimerElapsed;
    this.sampleTimer.period = this.timing.cpuFrequency / this.sampleRate;
    this.frameStatusReads = Array.isArray(state.frameStatusReads)
      ? state.frameStatusReads
        .filter((read) => read && Number.isFinite(read.cycle))
        .map((read) => ({ cycle: Math.floor(read.cycle), setAtRead: !!read.setAtRead }))
      : [];
    this.cpuStallCycles = state.cpuStallCycles ?? 0;
    if (typeof state.rcFilterEnabled === 'boolean') this.rcFilterEnabled = state.rcFilterEnabled;
    if (state.rcFilterModel === 'famicom' || state.rcFilterModel === 'nes') this.rcFilterModel = state.rcFilterModel;
    this.analogFilter.loadState(state.rcFilter);
    this.lastRawSample = state.lastRawSample ?? 0;
    this.lastOutputSample = state.lastOutputSample ?? 0;
    if (typeof state.getOnEvenCycles === 'boolean') this.getOnEvenCycles = state.getOnEvenCycles;
    this.pulse1.loadState(state.pulse1);
    this.pulse2.loadState(state.pulse2);
    this.triangle.loadState(state.triangle);
    this.noise.loadState(state.noise);
    if (state.dmc) this.dmc.loadState(state.dmc);

    if (Number.isFinite(state.frameEventAt)) {
      this.framePendingValue = state.framePendingValue ?? null;
      this.framePendingFireAt = state.framePendingFireAt ?? null;
      this.frameEventAt = state.frameEventAt;
      this.frameIrqPreAt = state.frameIrqPreAt ?? null;
      this.frameIrqPostAt = state.frameIrqPostAt ?? null;
      this.frameResetAt = state.frameResetAt ?? this.clock.cycles;
    } else {
      // Legacy save state without the cycle-exact frame schedule: restart
      // the sequencer at the saved position instead of dropping events.
      this.framePendingValue = null;
      this.framePendingFireAt = null;
      this.frameResetAt = this.clock.cycles;
      // Do not generate the 5-step immediate quarter/half clock while loading:
      // that write-only side effect must not mutate restored envelope/length/sweep state.
      this.resetFrameSequencer(this.clock.cycles, this.frameMode5, {
        enablePreIrq: false,
        clockImmediate: false,
      });
      this.frameStep = Math.min(state.frameStep ?? 0, this.frameMode5 ? 4 : 3);
    }
    this.sampleBuffer.length = 0;
  }

  /**
   * Save-state version 2 extras. The undrained output queue is transport, not
   * emulator state: it is never written into a snapshot and loading clears it
   * (same as v1/rewind), so consumed PCM is not replayed. The field remains in
   * the block for a stable schema and validates as an array.
   */
  saveStateV2() {
    return {
      version: 2,
      sampleBuffer: [],
      frameStatusReads: this.frameStatusReads.map((read) => ({ ...read })),
    };
  }

  /**
   * Restore version 2 extras; always clear the output queue. Version-1
   * payloads without frameStatusReads default to an empty pending list.
   */
  loadStateV2(state) {
    this.sampleBuffer.length = 0;
    this.frameStatusReads = state && Array.isArray(state.frameStatusReads)
      ? state.frameStatusReads
        .filter((read) => read && Number.isFinite(read.cycle))
        .map((read) => ({ cycle: Math.floor(read.cycle), setAtRead: !!read.setAtRead }))
      : [];
  }
}

export { Timer };
