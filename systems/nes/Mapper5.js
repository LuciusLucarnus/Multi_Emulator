/**
 * PolyCore – NES mapper 5 (MMC5 / ExROM).
 *
 * PRG:
 * - $5100 bits 0-1 select modes 0 (32 KiB), 1 (2x16 KiB), 2 (16+8+8 KiB)
 *   and 3 (4x8 KiB); registers $5114-$5117 hold the bank values.
 * - $5113 selects the 8 KiB PRG-RAM bank at $6000-$7FFF. In modes 1-3 the
 *   registers $5114-$5116 with bit 7 clear map PRG-RAM into $8000-$DFFF;
 *   $5117 always maps ROM. Writes to PRG-RAM are enabled only when $5102 is
 *   set to %10 and $5103 to %01.
 * - NES 2.0 submapper 0 is MMC5, submapper 1 is MMC5A (reported by $5010
 *   bit 0); other submapper values fall back to MMC5. PRG-RAM size comes from
 *   the NES 2.0 header (8 KiB default for iNES).
 *
 * CHR:
 * - $5101 bits 0-1 select 8 KiB, 4 KiB, 2 KiB or 1 KiB CHR banks. Registers
 *   $5120-$512B are 10-bit registers laid out according to the mode at write
 *   time (NESdev table); $5130 supplies the upper bank bits. $5120-$5127
 *   serve sprites and (normally) background, $5128-$512B background when
 *   8x16 sprites are active. CHR-RAM writes go through the same mapping.
 * - Extended attribute mode and vertical split use a 4 KiB CHR bank from
 *   ExRAM bits 0-5 + $5130 (extended attributes) or $5202 (vertical split).
 *
 * ExRAM and nametables:
 * - 1 KiB ExRAM at CPU $5C00-$5FFF and as a PPU nametable source. $5104
 *   modes 0-3 select extra nametable (CPU access during rendering only),
 *   extended attributes, CPU read/write, and CPU read-only. $5105 maps each
 *   PPU nametable page to CIRAM page 0/1, ExRAM, or fill mode ($5106/$5107).
 * - Extended Attribute Mode uses each ExRAM byte at the same nametable offset
 *   for palette bits 7-6 and 4 KiB CHR bank bits 0-5; attribute fetches return
 *   the palette replicated across all four attribute fields. Extended
 *   attributes apply per 8x8 tile; the normal PPU attribute table stays
 *   16x16 (four tiles share one attribute byte).
 * - Vertical split ($5200-$5202) substitutes ExRAM as nametable for the left
 *   or right tile region; $5201 scrolls its rows, $5202 selects its 4 KiB CHR
 *   bank. Each scanline has 34 background fetch slots: tiles 0/1 are
 *   prefetched at dots 321-336 for the next scanline, tiles 2..31 are fetched
 *   during dots 1-256, and tiles 32/33 are off-screen dummy fetches. The split
 *   row wraps 240->0 and prefetched tiles use the next line's row. On the
 *   right side tile T-1 stays normal and tile T is the first split tile; on
 *   the left side tiles 0..T-1 are split and T is normal. Fine X shifts the
 *   boundary by 0..7 pixels, coarse X does not move it. Split attributes are
 *   ordinary NES attribute quadrants in ExRAM ($3C0-$3FF) shifted by the
 *   split tile row/column, and split CHR uses the CL board wiring: CHR
 *   A19-A12 from $5202, A11-A0 from the PPU address.
 *
 * Scanline IRQ, multiplier and audio:
 * - $5203 scanline target, $5204 enable/status: bit 7 pending (cleared by a
 *   read), bit 6 "in frame". With a real PPU, scanline detection snoops PPU
 *   nametable reads: three consecutive reads of the same $2000-$2FFF byte
 *   followed by the next PPU read (normally the attribute fetch) start the
 *   frame on scanline 0 or advance the counter; targets 0 and $F0-$FF never
 *   fire. A frame ends after three CPU cycles without a PPU read, on
 *   scanline 241, on a $2001 write that disables both rendering bits, on a
 *   PPU $2002 vblank read, on OAM DMA and on $FFFA/$FFFB reads. $5204 reads
 *   clear only pending. A fake PPU without readNametable() falls back to
 *   scanline boundary callbacks.
 * - $5205/$5206 are the 8x8->16 multiplier operands and product bytes.
 * - $5010/$5011 implement the 8-bit PCM DAC in write mode and read-mode PCM
 *   sampling from $8000-$BFFF; writing/reading $00 trips the PCM IRQ, read
 *   $5010 reports and acknowledges it. $5000-$5007 implement the two MMC5
 *   pulse channels (no sweep, 240 Hz envelope/length clocked at M2/7424,
 *   length lookup table shared with the APU, phase reset on $5003/$5007).
 *   $5015 enables the pulses on write and returns the two length-counter
 *   status bits (bits 0-1, like APU $4015) on read. Both pulse outputs are
 *   fed into the APU pulse mixer term through the external-audio hook.
 *   Digital path (NESdev MMC5_audio, MesenCE Mmc5Audio.h, MAME mmc5.cpp):
 *   MMC5 pulses have the same LUT weight as APU pulses but are inverted, and
 *   the linear 8-bit PCM DAC is inverted with twice the full DMC swing
 *   (-(pcm/255) * 2 * MIXER_DMC_FULL; the extra high bit extends the range, it
 *   is not a gain switch). MesenCE and MAME both model only this digital
 *   inverted sum and do not simulate any analog component.
 *   Analog board network (NOT modelled, documented boundary): NESdev
 *   MMC5_audio Hardware shows the HVC-ETROM-02 circuit. Pin 2 (DAC) goes
 *   through R2 = 15 kOhm + C3 = 100 nF into the inverting summing amplifier
 *   input at pin 1, whose feedback resistor R4 = 10 kOhm returns from pin 100
 *   (output -> cartridge edge 46, via R9 = 10 kOhm on NES-ExROM). Pin 3
 *   (pulse waves) joins the same pin 1 node through R1 = 15 kOhm + C2 = 100 nF
 *   and the 2A03 audio input joins through R3 = 15 kOhm + C4 = 100 nF (NES-ExROM
 *   boards omit R3/C4; EKROM/EWROM change R1 to 6.8 kOhm, +6.9 dB pulse
 *   volume). Pin 2 no-load voltage follows (value/255)*(0.4*AVcc)+0.1*AVcc
 *   (0.5..2.5 V at AVcc = 5 V); C3 blocks the 0.1*AVcc DC offset, so the
 *   15 kOhm/100 nF pairs are AC-coupling/high-pass networks (~106 Hz with
 *   15 kOhm, not a low-pass) and R4/R2 gives a nominal inverting gain of
 *   -2/3. No source gives a closed-form pin-100 output (intvref, op-amp
 *   behavior, component tolerances, board variants and current limiting are
 *   not specified), so `MMC5_AUDIO_ANALOG` records the documented topology
 *   and the emulator keeps the exact digital path without an analog filter.
 * - MMC5A registers ($5207-$520A, $5800-$5BFF) follow the NESdev MMC5A
 *   description. $5207 (reset $C0) selects CL3/SL3 I/O direction (bit 6/7,
 *   1 = input) and function mode (bit 0 = CL3 $5800 read strobe, bit 1 =
 *   SL3 $5800 write strobe). $5208 writes bits 7/6 = SL3/CL3 output latches
 *   and reads bits 7/6 = current pin levels, lower bits open bus. In function
 *   mode a pin is driven high normally and pulses low on !(M2) for a read
 *   (CL3) or write (SL3) in $5800-$5BFF; the access itself still returns open
 *   bus and stores nothing. Input pins read the external `mmc5aPinInputCl3` /
 *   `mmc5aPinInputSl3` levels (default 0: unconnected/no external device).
 *   The !(M2) low pulse is modelled as an access event with the CPU bus cycle
 *   (cycle/dot stamp in `mmc5aLastStrobe`), not as an analog waveform; NESdev
 *   documents the event, MesenCE/MAME do not implement MMC5A, and Ares only
 *   assigns an immediate low level without a scheduled return high. CL3 is
 *   also the inverse of `$5204` bit 0 on the letterless MMC5 (NESdev pinout),
 *   while MMC5A uses pins 97/98 as GPIOs.
 *   $5209/$520A form a 16-bit CPU-cycle hardware timer that starts on a $5209
 *   write when the combined value is non-zero, sets its own IRQ flag on the
 *   1->0 transition and stops, and is acknowledged by reading $5209 (which
 *   reports bit 7 only while stopped; lower bits open bus). The timer is
 *   independent of $5204 and is cleared by reset detection (NESdev MMC5 /
 *   MMC5_audio: an M2 gap of >= ~11.2 us or AVcc loss clears the timer/IRQ
 *   flag and the $5010 PCM IRQ trip). This emulator generates no abnormal M2
 *   gap or AVcc loss, so `reset()` clears the timer/IRQ/PCM-trip fields via
 *   `detectReset()`, while the public hook lets board tests model a gap or
 *   AVcc reset detection. `reset()` also performs the existing full mapper
 *   power-on/reset initialization; the chip's exact reset-detection subset
 *   for all registers remains a model boundary.
 *
 * ExRAM arbitration and sub-dot reads:
 * - CPU ExRAM writes are timestamped at the final PPU dot of their M2 write
 *   cycle (`3 * CPU cycle + 2`). Pending writes are not visible to PPU reads
 *   that occur on earlier dots: `exramValueAt()` returns the value before the
 *   earliest pending write later than the PPU dot. If a PPU ExRAM read occurs
 *   on exactly the write dot, the ExRAM mode resolves the conflict: the PPU
 *   wins in modes 2/3 (the CPU write is cancelled, its previous value and the
 *   `previous` chain of later writes to that byte are restored) and the CPU
 *   wins in modes 0/1 (the PPU read sees the new value). Counters, pending
 *   writes and the MMC5A pin/strobe fields are saved in mapper save-state
 *   version 3; versions 1 and 2 still load with defaults. The same-dot rule
 *   and the unit of arbitration (the PPU nametable read dot) are a documented
 *   model: NESdev (ExRAM is "touchy" and only gives per-mode access rules),
 *   MesenCE MMC5.h (separate WriteRam and nametable callbacks), MAME mmc5.cpp
 *   (separate CPU and PPU paths) and FCEUX mmc5.cpp define no CPU/PPU same-dot
 *   ExRAM arbitration, so no authentic source fixes the die-level order. The
 *   only priority statement found (CPU writes win) is for a reverse-engineered
 *   pirate TTL clone, not for Nintendo's MMC5. Deterministic source rules that
 *   ARE tested: in modes 0/1 a CPU write outside rendering stores 0 (MesenCE
 *   WriteRam, MAME), in mode 2 CPU writes always work and in mode 3 CPU reads
 *   work while writes are ignored, and in modes 2/3 a mapped PPU nametable read
 *   returns 0 (MesenCE empty nametable, MAME `BIT(control, 1) -> 0`) while
 *   still taking part in the modelled arbitration. `$5204` bit 0 is the
 *   abnormal-M2/A0 latch: the exact sequence is undocumented, MesenCE/FCEUX
 *   return it as 0, and this emulator generates no abnormal M2 sequence, so
 *   it always reads 0.
 *
 * Known simplifications: PRG-RAM is presented as a contiguous superset of up
 * to 64 KiB (selected banks wrap modulo the available RAM). $5204 bit 0
 * (abnormal M2/A0 sequence latch) reads 0 because no abnormal M2 sequence is
 * generated. External MMC5A pin inputs default to 0 because no released game
 * (and no test board) drives pins 97/98; Just Breed's $5800 writes only strobe
 * the pins when function mode is enabled. Audio uses the NESdev/MAME model:
 * both pulses share the APU pulse curve at equal weight with inverted
 * polarity, PCM is inverted and linear with twice the full DMC swing; the
 * analog board network (pin 2 DAC formula, 15 kOhm/100 nF coupling, 10 kOhm
 * feedback, see `MMC5_AUDIO_ANALOG`) is not simulated.
 */
import { Mapper, registerMapper } from './Mapper.js';
import { DUTY_TABLE, LENGTH_TABLE } from './Apu.js';

/**
 * Documented MMC5 analog audio board network (NESdev MMC5_audio Hardware,
 * HVC-ETROM-02 schematic). These constants record the verified topology for
 * tests/documentation only; the emulator intentionally does NOT apply this
 * network (MesenCE Mmc5Audio.h and MAME mmc5.cpp are digital-only too).
 */
export const MMC5_AUDIO_ANALOG = Object.freeze({
  modelled: false,
  pinDac: 2,
  pinPulse: 3,
  pinAmplifierInput: 1,
  pinAmplifierOutput: 100,
  dacOffsetAvcc: 0.1,
  dacSwingAvcc: 0.4,
  rDacSeriesOhms: 15000,
  cDacSeriesFarads: 100e-9,
  rPulseSeriesOhms: 15000,
  cPulseSeriesFarads: 100e-9,
  rApuSeriesOhms: 15000,
  cApuSeriesFarads: 100e-9,
  rFeedbackOhms: 10000,
  rOutputSeriesOhms: 10000,
  pulseVariantR1Ohms: 6800,
  pulseVariantGainDb: 6.9,
});

const ATTRIB_BY_PALETTE = [0x00, 0x55, 0xaa, 0xff];
const MMC5_ENVELOPE_PERIOD = 7424; // M2 / 7424 (~241 Hz, shared with length)

/** One MMC5 pulse channel: duty + envelope + length, no sweep. */
class Mmc5Pulse {
  constructor() {
    this.reset();
  }

  reset() {
    this.enabled = false;
    this.duty = 0;
    this.dutyIndex = 0;
    this.period = 0;
    this.timerElapsed = 0;
    this.length = 0;
    this.lengthHalt = false;
    this.envelope = { start: false, loop: false, constant: false, volume: 0, divider: 0, decay: 0 };
  }

  write(reg, value) {
    value &= 0xff;
    switch (reg) {
      case 0: {
        this.duty = (value >> 6) & 3;
        this.lengthHalt = (value & 0x20) !== 0;
        const env = this.envelope;
        env.loop = (value & 0x20) !== 0;
        env.constant = (value & 0x10) !== 0;
        env.volume = value & 0x0f;
        break;
      }
      case 1:
        // $5001 is not implemented: the MMC5 pulses have no sweep unit.
        break;
      case 2:
        this.period = (this.period & 0x0700) | value;
        break;
      case 3:
        this.period = (this.period & 0x00ff) | ((value & 0x07) << 8);
        if (this.enabled) this.length = LENGTH_TABLE[(value >> 3) & 0x1f];
        this.envelope.start = true;
        this.dutyIndex = 0;
        break;
      default:
        break;
    }
  }

  setEnabled(enabled) {
    this.enabled = !!enabled;
    if (!this.enabled) this.length = 0;
  }

  clockEnvelope() {
    const env = this.envelope;
    if (env.start) {
      env.start = false;
      env.decay = 15;
      env.divider = env.volume;
    } else if (env.divider === 0) {
      env.divider = env.volume;
      if (env.decay > 0) env.decay--;
      else if (env.loop) env.decay = 15;
    } else {
      env.divider--;
    }
  }

  clockLength() {
    if (!this.lengthHalt && this.length > 0) this.length--;
  }

  tick(cycles) {
    this.timerElapsed += cycles;
    const periodCycles = Math.max(2, (this.period + 1) * 2);
    while (this.timerElapsed >= periodCycles) {
      this.timerElapsed -= periodCycles;
      this.dutyIndex = (this.dutyIndex + 1) & 7;
    }
  }

  get output() {
    if (!this.enabled || this.length === 0) return 0;
    if (!DUTY_TABLE[this.duty][this.dutyIndex]) return 0;
    return this.envelope.constant ? this.envelope.volume : this.envelope.decay;
  }

  saveState() {
    return {
      enabled: this.enabled,
      duty: this.duty,
      dutyIndex: this.dutyIndex,
      period: this.period,
      timerElapsed: this.timerElapsed,
      length: this.length,
      lengthHalt: this.lengthHalt,
      envelope: { ...this.envelope },
    };
  }

  loadState(state) {
    if (!state) return;
    this.enabled = !!state.enabled;
    this.duty = state.duty ?? 0;
    this.dutyIndex = state.dutyIndex ?? 0;
    this.period = state.period ?? 0;
    this.timerElapsed = state.timerElapsed ?? 0;
    this.length = state.length ?? 0;
    this.lengthHalt = !!state.lengthHalt;
    if (state.envelope) this.envelope = { ...this.envelope, ...state.envelope };
  }
}

export class Mapper5 extends Mapper {
  constructor(cartridge) {
    super(cartridge);
    this.name = 'MMC5';
    const prgLength = cartridge.prgRom.length;
    if (prgLength === 0 || prgLength % 8192 !== 0) {
      throw new Error(`MMC5 needs PRG ROM in 8 KiB banks, got ${prgLength} bytes`);
    }
    if (!cartridge.hasChrRam && (cartridge.chrRom.length === 0 || cartridge.chrRom.length % 1024 !== 0)) {
      throw new Error(`MMC5 needs CHR ROM in 1 KiB banks or CHR RAM, got ${cartridge.chrRom.length} bytes`);
    }
    this.prgBanks = prgLength / 8192;
    this.chrBanks = cartridge.hasChrRam
      ? Math.max(1, Math.floor(cartridge.chrRam.length / 1024))
      : cartridge.chrRom.length / 1024;
    this.ramBanks = Math.max(1, Math.floor((cartridge.prgRam ? cartridge.prgRam.length : 0) / 8192));
    this.submapper = cartridge.submapper ?? 0;
    this.variant = this.submapper === 1 ? 'MMC5A' : 'MMC5';
    this.isMmc5a = this.submapper === 1;
    this.ppu = null;
    /** Optional CPU open-bus source wired by Nes (returns the last bus byte). */
    this.openBus = null;
    this.pulse1 = new Mmc5Pulse();
    this.pulse2 = new Mmc5Pulse();

    this.ciram = new Uint8Array(0x800);
    this.exram = new Uint8Array(0x400);
    this.prgRegs = new Uint8Array(4);
    this.vromBank = new Uint16Array(12);
    this.ntMap = new Uint8Array(4);
    this.slotRam = [false, false, false, false];
    this.slotRamBank = new Uint8Array(4);
    this.slotRomBank = new Uint8Array(4);
    this.reset();
  }

  reset() {
    // Values from the MMC5 reset detection (NESdev) plus deterministic
    // power-on values for registers without a documented reset value.
    this.prgMode = 3;
    this.chrMode = 0;
    this.ramProtect1 = 1;
    this.ramProtect2 = 2;
    this.exramMode = 3;
    this.ntMap.fill(0);
    this.fillTile = 0;
    this.fillAttr = 0;
    this.wramBase = 0;
    this.prgRegs.set([0xfc, 0xfd, 0xfe, 0xff]);
    this.vromBank.fill(0x3ff);
    this.highChr = 0;
    this.lastChrSet = 0;
    this.splitEnabled = false;
    this.splitRight = false;
    this.splitThreshold = 0;
    this.splitScroll = 0;
    this.splitBank = 0;
    this.irqTarget = 0;
    this.irqPending = false;
    this.irqEnabled = false;
    this.inFrame = false;
    this.scanlineCounter = 0;
    this.lastPpuReadAddr = 0xffff;
    this.ntMatchCount = 0;
    this.ppuIdleCounter = 0;
    this.ppuMaskRendering = false;
    this.idleClearPending = false;
    this.idleCyclesPrecounted = false;
    this.mult1 = this.isMmc5a ? 0xff : 0;
    this.mult2 = this.isMmc5a ? 0xff : 0;
    this.pcmValue = 0;
    this.pcmMode = 0;
    this.pcmIrqEnabled = false;
    this.pcmIrqTripped = false;
    this.soundEnable = 0;
    this.audioCycleAccumulator = 0;
    this.pulse1.reset();
    this.pulse2.reset();
    this.mmc5aPortControl = 0xc0;
    this.mmc5aPortData = 0;
    this.mmc5aPinInputCl3 = 0;
    this.mmc5aPinInputSl3 = 0;
    this.mmc5aCl3Strobes = 0;
    this.mmc5aSl3Strobes = 0;
    this.mmc5aLastStrobe = null;
    this.detectReset();
    this.exByte = 0;
    this.exramArbitration = { cpuWins: 0, ppuWins: 0 };
    this.exramPendingWrites = [];
    this.exramLastConflict = null;
    this.ciram.fill(0);
    this.exram.fill(0);
    this.updatePrgSlots();
  }

  get irqLine() {
    return (
      (this.irqPending && this.irqEnabled) ||
      (this.pcmIrqTripped && this.pcmIrqEnabled) ||
      (this.isMmc5a && this.mmc5aTimerIrqFlag)
    );
  }

  /** Current PCM DAC level (0..255) for the APU external-audio hook. */
  get audioLevel() {
    return this.pcmValue;
  }

  /** Current MMC5 pulse output levels (0..15 each) for the APU mixer. */
  get pulse1Output() {
    return this.pulse1.output;
  }

  get pulse2Output() {
    return this.pulse2.output;
  }

  /** Combined audio state consumed by Apu.mix() through externalAudio. */
  get audioMix() {
    return { pcm: this.pcmValue, pulse1: this.pulse1.output, pulse2: this.pulse2.output };
  }

  /** Current CPU open-bus byte (0 when no bus is wired, e.g. unit tests). */
  readOpenBus() {
    return typeof this.openBus === 'function' ? this.openBus() & 0xff : 0;
  }

  /** True when the wired PPU supports the hardware nametable-read snoop. */
  hasPpuReadSnoop() {
    return !!(this.ppu && typeof this.ppu.readNametable === 'function');
  }

  /**
   * Called by Nes before stepping the PPU for this CPU batch: accumulate
   * quiet M2 cycles tentatively; any PPU read in the step cancels the clear.
   */
  advanceCpuIdleBeforePpu(cycles) {
    if (!this.hasPpuReadSnoop()) return;
    this.idleCyclesPrecounted = true;
    if (!this.inFrame) {
      this.ppuIdleCounter = 0;
      this.idleClearPending = false;
      return;
    }
    this.ppuIdleCounter += cycles;
    if (this.ppuIdleCounter >= 3) this.idleClearPending = true;
  }

  clearInFrameAfterIdle() {
    this.inFrame = false;
    this.lastPpuReadAddr = 0xffff;
    this.ntMatchCount = 0;
    this.ppuIdleCounter = 0;
    this.idleClearPending = false;
  }

  /** Advance MMC5 audio and MMC5A hardware timer by CPU cycles. */
  advanceCpuCycles(cycles) {
    if (!(cycles > 0)) {
      if (this.idleCyclesPrecounted) this.idleCyclesPrecounted = false;
      return;
    }
    if (this.hasPpuReadSnoop()) {
      if (this.idleCyclesPrecounted) {
        this.idleCyclesPrecounted = false;
        if (this.idleClearPending) this.clearInFrameAfterIdle();
      } else if (this.inFrame) {
        this.ppuIdleCounter += cycles;
        if (this.ppuIdleCounter >= 3) this.clearInFrameAfterIdle();
      }
    }
    this.pulse1.tick(cycles);
    this.pulse2.tick(cycles);
    this.audioCycleAccumulator += cycles;
    while (this.audioCycleAccumulator >= MMC5_ENVELOPE_PERIOD) {
      this.audioCycleAccumulator -= MMC5_ENVELOPE_PERIOD;
      this.pulse1.clockEnvelope();
      this.pulse1.clockLength();
      this.pulse2.clockEnvelope();
      this.pulse2.clockLength();
    }
    if (this.isMmc5a && this.mmc5aTimerRunning) {
      if (cycles >= this.mmc5aTimerValue) {
        this.mmc5aTimerValue = 0;
        this.mmc5aTimerRunning = false;
        this.mmc5aTimerIrqFlag = true;
      } else {
        this.mmc5aTimerValue -= cycles;
      }
    }
    const ppuDot = this.currentPpuDot();
    if (ppuDot !== null) this.pruneExramWrites(ppuDot);
  }

  /** CL3/SL3 pin levels for MMC5A $5208: bit 7 = SL3, bit 6 = CL3. */
  readMmc5aPorts() {
    const control = this.mmc5aPortControl;
    const cl3Function = (control & 0x01) !== 0;
    const sl3Function = (control & 0x02) !== 0;
    const cl3Input = (control & 0x40) !== 0;
    const sl3Input = (control & 0x80) !== 0;
    const cl3Output = (this.mmc5aPortData & 0x40) !== 0 ? 1 : 0;
    const sl3Output = (this.mmc5aPortData & 0x80) !== 0 ? 1 : 0;
    // Function mode ignores the I/O direction bits and normally drives the
    // pin high; the low !(M2) pulse only exists during the access cycle itself.
    const cl3 = cl3Function ? 1 : cl3Input ? (this.mmc5aPinInputCl3 ? 1 : 0) : cl3Output;
    const sl3 = sl3Function ? 1 : sl3Input ? (this.mmc5aPinInputSl3 ? 1 : 0) : sl3Output;
    return (sl3 << 7) | (cl3 << 6);
  }

  /** Set the external levels driven onto the CL3/SL3 input pins. */
  setMmc5aPinInputs(cl3, sl3) {
    this.mmc5aPinInputCl3 = cl3 ? 1 : 0;
    this.mmc5aPinInputSl3 = sl3 ? 1 : 0;
  }

  /**
   * MMC5 reset detection (NESdev MMC5 / MMC5_audio): an M2 gap of >= ~11.2 us
   * (positive or negative) or AVcc loss clears the $5209/$520A timer when
   * active, clears its IRQ flag, and clears the $5010 PCM IRQ trip flag. This
   * emulator generates no abnormal M2 gaps, so the only live path is system
   * reset; the hook is exposed for boards/tests that model one.
   */
  detectReset() {
    this.mmc5aTimerValue = 0;
    this.mmc5aTimerRunning = false;
    this.mmc5aTimerIrqFlag = false;
    this.pcmIrqTripped = false;
  }

  /** Absolute CPU cycle of the current read/write bus access (if wired). */
  currentCpuAccessCycle(kind) {
    const provider = kind === 'read'
      ? (typeof this.readCycleProvider === 'function' ? this.readCycleProvider : this.cpuCycleProvider)
      : this.cpuCycleProvider;
    const value = typeof provider === 'function' ? provider() : null;
    return Number.isFinite(value) ? Math.floor(value) : null;
  }

  /** Record an MMC5A $5800-$5BFF access; function mode pulses the pin on !M2. */
  recordMmc5aStrobe(kind, address) {
    const control = this.mmc5aPortControl;
    let pin = null;
    if (kind === 'read' && (control & 0x01) !== 0) {
      this.mmc5aCl3Strobes = (this.mmc5aCl3Strobes + 1) & 0x7fffffff;
      pin = 'CL3';
    } else if (kind === 'write' && (control & 0x02) !== 0) {
      this.mmc5aSl3Strobes = (this.mmc5aSl3Strobes + 1) & 0x7fffffff;
      pin = 'SL3';
    }
    if (pin === null) return;
    const cycle = this.currentCpuAccessCycle(kind);
    const dot = cycle !== null ? cycle * 3 + 2 : this.currentPpuDot();
    this.mmc5aLastStrobe = {
      pin,
      kind,
      address: address & 0xffff,
      cycle,
      dot,
    };
  }

  /** PRG slot bookkeeping: which register controls each 8 KiB CPU slot. */
  updatePrgSlots() {
    const regForSlot = [
      [3, 3, 3, 3],
      [1, 1, 3, 3],
      [1, 1, 2, 3],
      [0, 1, 2, 3],
    ][this.prgMode];
    const sizeMask = [
      [3, 3, 3, 3],
      [1, 1, 1, 1],
      [1, 1, 0, 0],
      [0, 0, 0, 0],
    ][this.prgMode];
    for (let slot = 0; slot < 4; slot++) {
      const reg = regForSlot[slot];
      const mask = sizeMask[slot];
      const value = this.prgRegs[reg];
      const bank = ((value & ~mask) & 0x7f) | (slot & mask);
      this.slotRam[slot] = reg !== 3 && (value & 0x80) === 0;
      this.slotRamBank[slot] = bank & 0x07;
      this.slotRomBank[slot] = bank % this.prgBanks;
    }
  }

  prgRamWritable() {
    return (this.ramProtect1 & 0x03) === 2 && (this.ramProtect2 & 0x03) === 1;
  }

  readPrgRamBank(bank, offset) {
    const ram = this.cartridge.prgRam;
    if (!ram || ram.length === 0) return this.readOpenBus();
    const ramBanks = Math.max(1, Math.floor(ram.length / 0x2000));
    const index = ((bank % ramBanks) * 0x2000 + (offset & 0x1fff)) % ram.length;
    return ram[index];
  }

  writePrgRamBank(bank, offset, value) {
    if (!this.prgRamWritable()) return;
    const ram = this.cartridge.prgRam;
    if (!ram || ram.length === 0) return;
    const ramBanks = Math.max(1, Math.floor(ram.length / 0x2000));
    const index = ((bank % ramBanks) * 0x2000 + (offset & 0x1fff)) % ram.length;
    ram[index] = value & 0xff;
  }

  readPrgRomBank(bank, offset) {
    const rom = this.cartridge.prgRom;
    return rom[(bank * 0x2000 + (offset & 0x1fff)) % rom.length];
  }

  /** CPU PRG bank number for a ROM address in $8000-$FFFF (debug/tests). */
  prgBankFor(address) {
    const slot = (address >> 13) & 3;
    return this.slotRam[slot] ? null : this.slotRomBank[slot];
  }

  cpuRead(address) {
    address &= 0xffff;
    if (this.isMmc5a && address >= 0x5800 && address <= 0x5bff) {
      // Memoryless peripheral range: the access only pulses the configured
      // CL3/SL3 pin on !M2; the read itself returns CPU open bus.
      this.recordMmc5aStrobe('read', address);
      return this.readOpenBus();
    }
    if (address >= 0x6000 && address < 0x8000) {
      return this.readPrgRamBank(this.wramBase, address - 0x6000);
    }
    if (address >= 0x8000) {
      const slot = (address >> 13) & 3;
      let value;
      if (this.slotRam[slot]) {
        value = this.readPrgRamBank(this.slotRamBank[slot], address & 0x1fff);
      } else {
        value = this.readPrgRomBank(this.slotRomBank[slot], address & 0x1fff);
      }
      if (address < 0xc000 && this.pcmMode === 1) this.handlePcmValue(value);
      if (address === 0xfffa || address === 0xfffb) this.resetScanlineCounter();
      return value;
    }

    switch (address) {
      case 0x5010: {
        const result = ((this.pcmIrqTripped && this.pcmIrqEnabled) ? 0x80 : 0) | (this.isMmc5a ? 0x01 : 0x00);
        this.pcmIrqTripped = false;
        return result;
      }
      case 0x5015:
        // Like APU $4015, read returns the two length-counter status bits.
        return (this.pulse1.length > 0 ? 0x01 : 0) | (this.pulse2.length > 0 ? 0x02 : 0);
      case 0x5204: {
        const result = (this.irqPending ? 0x80 : 0) | (this.inFrame ? 0x40 : 0);
        this.irqPending = false;
        return result;
      }
      case 0x5205:
        return (this.mult1 * this.mult2) & 0xff;
      case 0x5206:
        return ((this.mult1 * this.mult2) >> 8) & 0xff;
      case 0x5208:
        if (!this.isMmc5a) return this.readOpenBus();
        return this.readMmc5aPorts() | (this.readOpenBus() & 0x3f);
      case 0x5209: {
        if (!this.isMmc5a) return this.readOpenBus();
        // While the timer runs, the status bit reads 0.
        const flag = this.mmc5aTimerIrqFlag && !this.mmc5aTimerRunning;
        const result = (flag ? 0x80 : 0) | (this.readOpenBus() & 0x7f);
        this.mmc5aTimerIrqFlag = false;
        return result;
      }
      default:
        if (address >= 0x5c00 && address <= 0x5fff) {
          return (this.exramMode & 0x02) ? this.exram[address & 0x3ff] : this.readOpenBus();
        }
        // Write-only registers, $5800-$5BFF and unmapped MMC5 ranges return
        // the last value on the CPU data bus (open bus).
        return this.readOpenBus();
    }
  }

  cpuWrite(address, value) {
    address &= 0xffff;
    value &= 0xff;
    if (address >= 0x6000 && address < 0x8000) {
      this.writePrgRamBank(this.wramBase, address - 0x6000, value);
      return;
    }
    if (address >= 0x8000) {
      const slot = (address >> 13) & 3;
      if (this.slotRam[slot]) this.writePrgRamBank(this.slotRamBank[slot], address & 0x1fff, value);
      return;
    }
    if (address >= 0x5c00 && address <= 0x5fff) {
      const offset = address & 0x3ff;
      const previous = this.exram[offset];
      if (this.exramMode === 2) {
        this.exram[offset] = value;
        this.queueExramWrite(offset, value, previous);
      } else if (this.exramMode === 0 || this.exramMode === 1) {
        // Modes 0/1: writable only while the PPU is in-frame; outside
        // rendering hardware writes 0 (NESdev: "ignored or corruption",
        // MAME/Mesen both write 0).
        const allowed = this.exramWriteAllowed();
        const nextValue = allowed ? value : 0;
        this.exram[offset] = nextValue;
        if (allowed) this.queueExramWrite(offset, nextValue, previous);
      }
      return;
    }

    switch (address) {
      case 0x5010:
        this.pcmIrqEnabled = (value & 0x80) !== 0;
        this.pcmMode = value & 0x01;
        break;
      case 0x5011:
        if (this.pcmMode === 0) this.handlePcmValue(value);
        break;
      case 0x5015:
        this.soundEnable = value & 0x03;
        this.pulse1.setEnabled((this.soundEnable & 0x01) !== 0);
        this.pulse2.setEnabled((this.soundEnable & 0x02) !== 0);
        break;
      case 0x5100:
        this.prgMode = value & 0x03;
        this.updatePrgSlots();
        break;
      case 0x5101:
        this.chrMode = value & 0x03;
        break;
      case 0x5102:
        this.ramProtect1 = value & 0x03;
        break;
      case 0x5103:
        this.ramProtect2 = value & 0x03;
        break;
      case 0x5104:
        this.exramMode = value & 0x03;
        break;
      case 0x5105:
        this.ntMap[0] = value & 0x03;
        this.ntMap[1] = (value >> 2) & 0x03;
        this.ntMap[2] = (value >> 4) & 0x03;
        this.ntMap[3] = (value >> 6) & 0x03;
        break;
      case 0x5106:
        this.fillTile = value;
        break;
      case 0x5107:
        this.fillAttr = value & 0x03;
        break;
      case 0x5113:
        this.wramBase = value & 0x07;
        break;
      case 0x5114:
      case 0x5115:
      case 0x5116:
      case 0x5117:
        this.prgRegs[address - 0x5114] = value;
        this.updatePrgSlots();
        break;
      case 0x5130:
        this.highChr = value & 0x03;
        break;
      case 0x5200:
        this.splitEnabled = (value & 0x80) !== 0;
        this.splitRight = (value & 0x40) !== 0;
        this.splitThreshold = value & 0x1f;
        break;
      case 0x5201:
        this.splitScroll = value;
        break;
      case 0x5202:
        this.splitBank = value;
        break;
      case 0x5203:
        this.irqTarget = value;
        break;
      case 0x5204:
        this.irqEnabled = (value & 0x80) !== 0;
        break;
      case 0x5205:
        this.mult1 = value;
        break;
      case 0x5206:
        this.mult2 = value;
        break;
      case 0x5207:
        if (this.isMmc5a) this.mmc5aPortControl = value & 0xc3;
        break;
      case 0x5208:
        if (this.isMmc5a) this.mmc5aPortData = value & 0xc0;
        break;
      case 0x5209:
        if (this.isMmc5a) {
          this.mmc5aTimerValue = (this.mmc5aTimerValue & 0xff00) | value;
          this.mmc5aTimerRunning = this.mmc5aTimerValue !== 0;
        }
        break;
      case 0x520a:
        if (this.isMmc5a) {
          this.mmc5aTimerValue = (this.mmc5aTimerValue & 0x00ff) | (value << 8);
        }
        break;
      default:
        if (address >= 0x5120 && address <= 0x512b) {
          this.writeChrBank(address - 0x5120, value);
        } else if (address >= 0x5000 && address <= 0x5003) {
          this.pulse1.write(address - 0x5000, value);
        } else if (address >= 0x5004 && address <= 0x5007) {
          this.pulse2.write(address - 0x5004, value);
        } else if (this.isMmc5a && address >= 0x5800 && address <= 0x5bff) {
          // MMC5A peripheral range: memoryless write; pulses SL3 in function mode.
          this.recordMmc5aStrobe('write', address);
        }
        break;
    }
  }

  writeChrBank(index, value) {
    const reg = this.vromBank;
    switch (this.chrMode) {
      case 0:
        reg[index] = (reg[index] & 0x006) | ((value & 0x7f) << 3) | (value & 1);
        break;
      case 1:
        reg[index] = (reg[index] & 0x002) | ((value & 0xff) << 2) | (value & 1);
        break;
      case 2:
        reg[index] = ((this.highChr & 0x01) << 9) | ((value & 0xff) << 1) | (value & 1);
        break;
      default:
        reg[index] = ((this.highChr & 0x03) << 8) | (value & 0xff);
        break;
    }
    this.lastChrSet = index >= 8 ? 1 : 0;
  }

  handlePcmValue(value) {
    if ((value & 0xff) === 0) {
      this.pcmIrqTripped = true;
    } else {
      this.pcmValue = value & 0xff;
      this.pcmIrqTripped = false;
    }
  }

  resetScanlineCounter() {
    this.inFrame = false;
    this.scanlineCounter = 0;
    this.irqPending = false;
    this.lastPpuReadAddr = 0xffff;
    this.ntMatchCount = 0;
    this.ppuIdleCounter = 0;
    this.idleClearPending = false;
  }

  detectScanlineFromSnoop() {
    if (!this.inFrame) {
      this.inFrame = true;
      this.scanlineCounter = 0;
      if (this.irqTarget === 0 || this.irqTarget >= 240) this.irqPending = false;
    } else if (this.scanlineCounter === 239) {
      // The detection after scanline 239 is the 241st scanline: end the
      // frame and reset the IRQ counter/pending flag (MAME ppu_read_snoop).
      this.resetScanlineCounter();
    } else {
      this.scanlineCounter = (this.scanlineCounter + 1) & 0xff;
      if (this.irqTarget >= 1 && this.irqTarget < 240 && this.scanlineCounter === this.irqTarget) {
        this.irqPending = true;
      }
    }
  }

  /** PPU nametable/attribute read snoop used for MMC5 scanline detection. */
  onPpuNametableRead(address, context = {}) {
    if (!context || !context.rendering) return;
    this.ppuIdleCounter = 0;
    this.idleClearPending = false;
    // Sprite pattern-tile garbage fetches read the nametable between pattern
    // fetches; they do not count as scanline-start reads.
    if (context.sprite) return;
    const addr = address & 0x3fff;
    if (this.ntMatchCount >= 2) {
      this.detectScanlineFromSnoop();
    } else if (addr >= 0x2000 && addr <= 0x2fff && addr === this.lastPpuReadAddr) {
      this.ntMatchCount += 1;
    }
    if (addr !== this.lastPpuReadAddr) this.ntMatchCount = 0;
    this.lastPpuReadAddr = addr;
  }

  /** $2001 write snoop: rendering off clears in-frame; off->on resets. */
  onPpuMaskWrite(value, address = 0x2001) {
    if ((address & 0xffff) !== 0x2001) return;
    const wasRendering = this.ppuMaskRendering;
    const rendering = (value & 0x18) !== 0;
    this.ppuMaskRendering = rendering;
    if (!rendering) {
      this.clearInFrameAfterIdle();
    } else if (!wasRendering) {
      this.resetScanlineCounter();
    }
  }

  /** Called by the PPU at the start of every scanline (dot 0). */
  onPpuScanline(scanline) {
    if (this.hasPpuReadSnoop()) {
      // The read snoop tracks scanlines 0-239; vblank still resets the IRQ.
      if (scanline >= 241) this.resetScanlineCounter();
      return;
    }
    const rendering = this.ppu ? this.ppu.renderingEnabled() : false;
    if (scanline >= 240) {
      this.inFrame = false;
      if (scanline >= 241) this.irqPending = false;
      return;
    }
    if (!rendering) {
      this.inFrame = false;
      return;
    }
    if (!this.inFrame) {
      this.inFrame = true;
      this.scanlineCounter = 0;
      if (this.irqTarget === 0 || this.irqTarget >= 240) this.irqPending = false;
    } else {
      this.scanlineCounter = (this.scanlineCounter + 1) & 0xff;
      if (this.irqTarget >= 1 && this.irqTarget < 240 && this.scanlineCounter === this.irqTarget) {
        this.irqPending = true;
      }
    }
  }

  onOamDma() {
    this.resetScanlineCounter();
  }

  onPpuStatusRead(value) {
    if ((value & 0x80) !== 0) this.resetScanlineCounter();
  }

  // --- Nametable / ExRAM / substitutions ----------------------------------

  renderingEnabled() {
    if (!this.ppu) return true;
    return typeof this.ppu.renderingEnabled === 'function' ? this.ppu.renderingEnabled() : (this.ppu.mask & 0x18) !== 0;
  }

  /** True when a CPU ExRAM write in mode 0/1 is accepted (in-frame). */
  exramWriteAllowed() {
    if (this.ppu && typeof this.ppu.readNametable === 'function') return this.inFrame;
    return this.renderingEnabled();
  }

  /** Current monotonic PPU dot timeline (null in standalone mapper tests). */
  currentPpuDot() {
    return this.ppu && Number.isFinite(this.ppu.totalDots) ? this.ppu.totalDots : null;
  }

  /** Queue one accepted CPU ExRAM write for same-dot collision checks. */
  queueExramWrite(address, value, previous) {
    const cycle = typeof this.cpuCycleProvider === 'function' ? this.cpuCycleProvider() : null;
    if (!Number.isFinite(cycle)) return;
    const dot = Math.floor(cycle) * 3 + 2;
    const now = this.currentPpuDot();
    if (now !== null && dot < now) return;
    if (now !== null) this.pruneExramWrites(now);
    this.exramPendingWrites.push({
      dot,
      address: address & 0x3ff,
      value: value & 0xff,
      previous: previous & 0xff,
      mode: this.exramMode,
    });
    if (this.exramPendingWrites.length > 32) {
      this.exramPendingWrites.splice(0, this.exramPendingWrites.length - 32);
    }
  }

  /** Drop pending write timestamps older than the current PPU dot. */
  pruneExramWrites(nowDot) {
    if (!Number.isFinite(nowDot)) return;
    const pending = this.exramPendingWrites;
    let keep = 0;
    for (let i = 0; i < pending.length; i++) {
      if (pending[i].dot >= nowDot) pending[keep++] = pending[i];
    }
    pending.length = keep;
  }

  /**
   * ExRAM value visible to a PPU read at `ppuDot`. CPU writes queued for later
   * dots are not visible yet: the earliest pending write after the read dot
   * carries the value before it (`previous`). Returns the current byte when no
   * future write touches this address.
   */
  exramValueAt(index, ppuDot) {
    const idx = index & 0x3ff;
    if (!Number.isFinite(ppuDot)) return this.exram[idx];
    let earliest = null;
    const pending = this.exramPendingWrites;
    for (let i = 0; i < pending.length; i++) {
      const write = pending[i];
      if (write.address !== idx || write.dot <= ppuDot) continue;
      if (earliest === null || write.dot < earliest.dot) earliest = write;
    }
    return earliest ? earliest.previous : this.exram[idx];
  }

  /**
   * Resolve a PPU ExRAM read at its current dot, including the sub-dot view
   * (future pending writes hidden) and same-dot CPU/PPU conflicts. Modes 2/3:
   * PPU wins, reverts the CPU write and its previous-value chain; modes 0/1:
   * CPU wins, PPU reads the new value.
   */
  arbitrateExramRead(address, context = {}) {
    const idx = address & 0x3ff;
    const ppuDot = this.currentPpuDot();
    if (!context || !context.rendering || ppuDot === null) return;
    const pending = this.exramPendingWrites;
    for (let i = 0; i < pending.length; i++) {
      const write = pending[i];
      if (write.dot !== ppuDot || write.address !== idx) continue;
      const ppuWins = (this.exramMode & 0x02) !== 0;
      if (ppuWins) {
        // Cancel the pending write. Later queued writes to the same byte keep
        // their final value but now start from the cancelled write's previous
        // value; when no later write exists the visible byte is restored.
        pending.splice(i, 1);
        for (let j = i; j < pending.length; j++) {
          const later = pending[j];
          if (later.address === idx && later.previous === write.value) later.previous = write.previous;
        }
        let hasLater = false;
        for (let j = 0; j < pending.length; j++) {
          if (pending[j].address === idx && pending[j].dot > ppuDot) {
            hasLater = true;
            break;
          }
        }
        if (!hasLater) this.exram[idx] = write.previous;
        this.exramArbitration.ppuWins += 1;
        this.exramLastConflict = { dot: ppuDot, address: idx, mode: this.exramMode, winner: 'ppu' };
      } else {
        // CPU wins: the write stays effective; drop the timestamp so the same
        // dot cannot arbitrate twice.
        pending.splice(i, 1);
        this.exramArbitration.cpuWins += 1;
        this.exramLastConflict = { dot: ppuDot, address: idx, mode: this.exramMode, winner: 'cpu' };
      }
      break;
    }
  }

  /** Full PPU ExRAM read: same-dot conflict first, then the sub-dot value. */
  readExramForPpu(address, context = {}) {
    const idx = address & 0x3ff;
    this.arbitrateExramRead(idx, context);
    return this.exramValueAt(idx, this.currentPpuDot());
  }

  splitActiveFor(context) {
    if (!this.splitEnabled || !context.rendering || context.sprite) return false;
    if ((this.exramMode & 0x02) !== 0) return false;
    if (!this.renderingEnabled()) return false;
    const tileColumn = context.tileColumn ?? 0;
    if (tileColumn >= 34) return false;
    return this.splitRight ? tileColumn >= this.splitThreshold : tileColumn < this.splitThreshold;
  }

  splitYFor(scanline) {
    let y = this.splitScroll + (scanline ?? 0);
    if (this.splitScroll >= 240) {
      if (y < 256) return y;
      y -= 256;
    }
    return y % 240;
  }

  ppuReadNametable(address, context = {}) {
    const offset = address & 0x0fff;
    const page = (offset >> 10) & 3;
    const within = offset & 0x03ff;
    const attr = context.attribute ?? within >= 0x3c0;
    const rendering = !!context.rendering;

    if (rendering && this.splitActiveFor(context)) {
      const y = this.splitYFor(context.scanline);
      const tile = (context.tileColumn ?? 0) & 0x1f;
      if (attr) {
        // Attribute table in ExRAM uses ordinary NES attribute quadrants.
        // The split tile index (row<<5 | column) selects both the attribute
        // byte and the 2-bit quadrant, then the palette is replicated across
        // all four fields so the PPU's shift picks the same palette (Mesen2
        // MMC5.h, MAME mmc5.cpp nt_r).
        const splitTile = ((y & 0xf8) << 2) | tile;
        const attrIndex = 0x3c0 | ((splitTile & 0x380) >> 4) | ((splitTile & 0x1f) >> 2);
        const attrByte = this.readExramForPpu(attrIndex, context);
        const shift = ((splitTile >> 4) & 0x04) | (splitTile & 0x02);
        const palette = (attrByte >> shift) & 0x03;
        return ATTRIB_BY_PALETTE[palette];
      }
      const tileIndex = ((y >> 3) << 5) | tile;
      return this.readExramForPpu(tileIndex, context);
    }

    let extendedByte = null;
    if (rendering && this.exramMode === 1 && this.renderingEnabled()) {
      if (attr) {
        return ATTRIB_BY_PALETTE[(this.exByte >> 6) & 0x03];
      }
      this.exByte = this.readExramForPpu(within, context);
      extendedByte = this.exByte;
    }

    const source = this.ntMap[page];
    switch (source) {
      case 0:
      case 1:
        return this.ciram[(source << 10) | within];
      case 2:
        if ((this.exramMode & 0x02) !== 0) {
          // Modes 2/3: the PPU nametable read returns zero, but the ExRAM
          // port still arbitrates against a same-dot CPU write (PPU wins).
          this.readExramForPpu(within, context);
          return 0;
        }
        if (extendedByte !== null) return extendedByte;
        return this.readExramForPpu(within, context);
      default:
        return attr ? ATTRIB_BY_PALETTE[this.fillAttr & 0x03] : this.fillTile;
    }
  }

  ppuWriteNametable(address, value) {
    const offset = address & 0x0fff;
    const page = (offset >> 10) & 3;
    const within = offset & 0x03ff;
    const source = this.ntMap[page];
    if (source === 0 || source === 1) {
      this.ciram[(source << 10) | within] = value & 0xff;
    } else if (source === 2) {
      if ((this.exramMode & 0x02) === 0) this.exram[within] = value & 0xff;
    }
  }

  // --- CHR banking ---------------------------------------------------------

  independentChrBanks() {
    return !!(this.ppu && (this.ppu.ctrl & 0x20) !== 0 && (this.ppu.mask & 0x18) !== 0);
  }

  chrAddressFor(reg, address) {
    const regs = this.vromBank;
    switch (this.chrMode) {
      case 0: {
        const r = regs[reg >= 8 ? 11 : 7];
        return ((r >>> 3) << 13) | (address & 0x1fff);
      }
      case 1: {
        const r = regs[reg | 3];
        return ((r >>> 2) << 12) | (address & 0x0fff);
      }
      case 2: {
        const r = regs[reg | 1];
        return ((r >>> 1) << 11) | (address & 0x07ff);
      }
      default:
        return ((regs[reg & 0x0f] & 0x3ff) << 10) | (address & 0x03ff);
    }
  }

  chrReadAt(address) {
    if (this.cartridge.hasChrRam) {
      const ram = this.cartridge.chrRam;
      return ram[address % ram.length];
    }
    const rom = this.cartridge.chrRom;
    return rom[address % rom.length];
  }

  chrWriteAt(address, value) {
    if (!this.cartridge.hasChrRam) return;
    const ram = this.cartridge.chrRam;
    ram[address % ram.length] = value & 0xff;
  }

  backgroundChrAddress(address, context = {}) {
    if (context.rendering && !context.sprite) {
      if (this.splitActiveFor(context)) {
        // CL board wiring (NESdev MMC5_pinout, MAME mmc5.cpp): the split
        // region's 4 KiB bank supplies CHR A19-A12, PPU A11-A0 stay intact.
        return ((this.splitBank & 0xff) << 12) | (address & 0x0fff);
      }
      if (this.exramMode === 1 && this.renderingEnabled()) {
        const bank = (this.exByte & 0x3f) | ((this.highChr & 0x03) << 6);
        return (bank << 12) | (address & 0x0fff);
      }
    }
    const bank = (address >> 10) & 7;
    let reg;
    if (!context.rendering) {
      if (this.independentChrBanks() && this.lastChrSet === 1) reg = 8 + (bank & 3);
      else reg = bank;
    } else if (context.sprite) {
      reg = bank;
    } else if (this.independentChrBanks()) {
      reg = 8 + (bank & 3);
    } else {
      reg = bank;
    }
    return this.chrAddressFor(reg, address);
  }

  ppuRead(address, context = {}) {
    address &= 0x1fff;
    const mapped = this.backgroundChrAddress(address, context);
    return this.chrReadAt(mapped);
  }

  ppuWrite(address, value) {
    address &= 0x1fff;
    const mapped = this.backgroundChrAddress(address, { rendering: false, sprite: false });
    this.chrWriteAt(mapped, value);
  }

  saveState() {
    return {
      prgMode: this.prgMode,
      chrMode: this.chrMode,
      ramProtect1: this.ramProtect1,
      ramProtect2: this.ramProtect2,
      exramMode: this.exramMode,
      ntMap: Array.from(this.ntMap),
      fillTile: this.fillTile,
      fillAttr: this.fillAttr,
      wramBase: this.wramBase,
      prgRegs: Array.from(this.prgRegs),
      vromBank: Array.from(this.vromBank),
      highChr: this.highChr,
      lastChrSet: this.lastChrSet,
      splitEnabled: this.splitEnabled,
      splitRight: this.splitRight,
      splitThreshold: this.splitThreshold,
      splitScroll: this.splitScroll,
      splitBank: this.splitBank,
      irqTarget: this.irqTarget,
      irqPending: this.irqPending,
      irqEnabled: this.irqEnabled,
      inFrame: this.inFrame,
      scanlineCounter: this.scanlineCounter,
      lastPpuReadAddr: this.lastPpuReadAddr,
      ntMatchCount: this.ntMatchCount,
      ppuIdleCounter: this.ppuIdleCounter,
      ppuMaskRendering: this.ppuMaskRendering,
      idleClearPending: this.idleClearPending,
      idleCyclesPrecounted: this.idleCyclesPrecounted,
      mult1: this.mult1,
      mult2: this.mult2,
      pcmValue: this.pcmValue,
      pcmMode: this.pcmMode,
      pcmIrqEnabled: this.pcmIrqEnabled,
      pcmIrqTripped: this.pcmIrqTripped,
      soundEnable: this.soundEnable,
      audioCycleAccumulator: this.audioCycleAccumulator,
      pulse1: this.pulse1.saveState(),
      pulse2: this.pulse2.saveState(),
      mmc5aPortControl: this.mmc5aPortControl,
      mmc5aPortData: this.mmc5aPortData,
      mmc5aPinInputCl3: this.mmc5aPinInputCl3,
      mmc5aPinInputSl3: this.mmc5aPinInputSl3,
      mmc5aCl3Strobes: this.mmc5aCl3Strobes,
      mmc5aSl3Strobes: this.mmc5aSl3Strobes,
      mmc5aLastStrobe: this.mmc5aLastStrobe ? { ...this.mmc5aLastStrobe } : null,
      mmc5aTimerValue: this.mmc5aTimerValue,
      mmc5aTimerRunning: this.mmc5aTimerRunning,
      mmc5aTimerIrqFlag: this.mmc5aTimerIrqFlag,
      exByte: this.exByte,
      exramArbitration: { ...this.exramArbitration },
      exramPendingWrites: this.exramPendingWrites.map((write) => ({ ...write })),
      exramLastConflict: this.exramLastConflict ? { ...this.exramLastConflict } : null,
      ciram: Array.from(this.ciram),
      exram: Array.from(this.exram),
    };
  }

  loadState(state) {
    if (!state) return;
    this.prgMode = state.prgMode ?? 3;
    this.chrMode = state.chrMode ?? 0;
    this.ramProtect1 = state.ramProtect1 ?? 1;
    this.ramProtect2 = state.ramProtect2 ?? 2;
    this.exramMode = state.exramMode ?? 3;
    if (state.ntMap) this.ntMap.set(state.ntMap);
    this.fillTile = state.fillTile ?? 0;
    this.fillAttr = state.fillAttr ?? 0;
    this.wramBase = state.wramBase ?? 0;
    if (state.prgRegs) this.prgRegs.set(state.prgRegs);
    if (state.vromBank) this.vromBank.set(state.vromBank);
    this.highChr = state.highChr ?? 0;
    this.lastChrSet = state.lastChrSet ?? 0;
    this.splitEnabled = state.splitEnabled ?? false;
    this.splitRight = state.splitRight ?? false;
    this.splitThreshold = state.splitThreshold ?? 0;
    this.splitScroll = state.splitScroll ?? 0;
    this.splitBank = state.splitBank ?? 0;
    this.irqTarget = state.irqTarget ?? 0;
    this.irqPending = state.irqPending ?? false;
    this.irqEnabled = state.irqEnabled ?? false;
    this.inFrame = state.inFrame ?? false;
    this.scanlineCounter = state.scanlineCounter ?? 0;
    this.lastPpuReadAddr = state.lastPpuReadAddr ?? 0xffff;
    this.ntMatchCount = state.ntMatchCount ?? 0;
    this.ppuIdleCounter = state.ppuIdleCounter ?? 0;
    this.ppuMaskRendering = state.ppuMaskRendering ?? false;
    this.idleClearPending = state.idleClearPending ?? false;
    this.idleCyclesPrecounted = state.idleCyclesPrecounted ?? false;
    this.mult1 = state.mult1 ?? 0;
    this.mult2 = state.mult2 ?? 0;
    this.pcmValue = state.pcmValue ?? 0;
    this.pcmMode = state.pcmMode ?? 0;
    this.pcmIrqEnabled = state.pcmIrqEnabled ?? false;
    this.pcmIrqTripped = state.pcmIrqTripped ?? false;
    this.soundEnable = state.soundEnable ?? 0;
    this.audioCycleAccumulator = state.audioCycleAccumulator ?? 0;
    if (state.pulse1) {
      this.pulse1.loadState(state.pulse1);
    } else {
      this.pulse1.reset();
      this.pulse1.setEnabled((this.soundEnable & 0x01) !== 0);
    }
    if (state.pulse2) {
      this.pulse2.loadState(state.pulse2);
    } else {
      this.pulse2.reset();
      this.pulse2.setEnabled((this.soundEnable & 0x02) !== 0);
    }
    this.mmc5aPortControl = state.mmc5aPortControl ?? 0xc0;
    this.mmc5aPortData = state.mmc5aPortData ?? 0;
    this.mmc5aPinInputCl3 = state.mmc5aPinInputCl3 ? 1 : 0;
    this.mmc5aPinInputSl3 = state.mmc5aPinInputSl3 ? 1 : 0;
    this.mmc5aCl3Strobes = Math.max(0, Math.trunc(state.mmc5aCl3Strobes ?? 0));
    this.mmc5aSl3Strobes = Math.max(0, Math.trunc(state.mmc5aSl3Strobes ?? 0));
    this.mmc5aLastStrobe = state.mmc5aLastStrobe && typeof state.mmc5aLastStrobe === 'object'
      ? {
        pin: state.mmc5aLastStrobe.pin === 'SL3' ? 'SL3' : 'CL3',
        kind: state.mmc5aLastStrobe.kind === 'write' ? 'write' : 'read',
        address: (state.mmc5aLastStrobe.address ?? 0) & 0xffff,
        cycle: Number.isFinite(state.mmc5aLastStrobe.cycle) ? Math.trunc(state.mmc5aLastStrobe.cycle) : null,
        dot: Number.isFinite(state.mmc5aLastStrobe.dot) ? Math.trunc(state.mmc5aLastStrobe.dot) : null,
      }
      : null;
    this.mmc5aTimerValue = state.mmc5aTimerValue ?? 0;
    this.mmc5aTimerRunning = state.mmc5aTimerRunning ?? false;
    this.mmc5aTimerIrqFlag = state.mmc5aTimerIrqFlag ?? false;
    this.exByte = state.exByte ?? 0;
    this.exramArbitration = {
      cpuWins: Math.max(0, Math.trunc(state.exramArbitration?.cpuWins ?? 0)),
      ppuWins: Math.max(0, Math.trunc(state.exramArbitration?.ppuWins ?? 0)),
    };
    this.exramPendingWrites = Array.isArray(state.exramPendingWrites)
      ? state.exramPendingWrites.map((write) => ({
        dot: Math.trunc(write.dot),
        address: (write.address ?? 0) & 0x3ff,
        value: (write.value ?? 0) & 0xff,
        previous: (write.previous ?? 0) & 0xff,
        mode: (write.mode ?? 0) & 0x03,
      }))
      : [];
    this.exramLastConflict = state.exramLastConflict && typeof state.exramLastConflict === 'object'
      ? { ...state.exramLastConflict }
      : null;
    if (state.ciram) this.ciram.set(state.ciram);
    if (state.exram) this.exram.set(state.exram);
    this.updatePrgSlots();
  }

  /**
   * Versioned snapshot embedded in the NES2 save-state block. Version 2 adds
   * ExRAM arbitration counters/pending writes and the PPU dot timeline in
   * the PPU extension; version 3 adds the MMC5A pin inputs, strobe counters
   * and last-strobe record. Version-1 and version-2 blocks still load with
   * defaults for the missing fields. Old top-level v2 states without this
   * block load from state.mapper.
   */
  saveStateV2() {
    return { name: this.name, version: 3, state: this.saveState() };
  }

  loadStateV2(state) {
    if (!state) return;
    if (state.version !== 1 && state.version !== 2 && state.version !== 3) {
      throw new Error(`Invalid NES2 save-state block: unsupported MMC5 mapper state version ${String(state.version)}`);
    }
    if (state.state) this.loadState(state.state);
  }
}

registerMapper(5, Mapper5);
