/**
 * PolyCore – PlayStation 1 root counters / timers (3 channels).
 *
 * Sources (PSX-SPX "Timers", https://psx-spx.consoledev.net/timers/):
 * - 0x1F801100 + N*10h: CURRENT (0), MODE (4), TARGET (8), N = 0..2.
 * - 16-bit counters/targets (TARGET writes keep only the low 16 bits).
 * - MODE bits 0-9 are stored: bit 0 GATF, bits 1-2 GATM, bit 3 ZRET
 *   (reset counter after target), bit 4 CMP (IRQ on target), bit 5 OVFL
 *   (IRQ on FFFF), bit 6 REPT (repeat), bit 7 LEVL (toggle instead of pulse),
 *   bit 8 EXTC (T0: dotclock, T1: hblank), bit 9 PSCL (T2: sysclk/8).
 * - MODE bit 10 INTF is 1 after any MODE write (1 = no IRQ). Bits 11 EQUF
 *   ("reached target") and 12 OVFF ("reached FFFF") are flags; bits 13-15
 *   read 0. Reset MODE reads 0400h.
 * - Clock selection: T0 sysclk (bits 8-9 = 0/2) or dotclock (1/3); T1 sysclk
 *   (0/2) or hblank (1/3); T2 sysclk (0/1) or sysclk/8 (2/3). PSX-SPX also
 *   says T2 enters stop when GATF=1 and GATM=0 or 3 (sync mode), which is
 *   modelled; T0/T1 sync modes are only stored (not modelled).
 * - IRQ: target hit when counter becomes equal to TARGET (EQUF set while the
 *   counter still shows TARGET, i.e. BEFORE the reset/reload), FFFF hit sets
 *   OVFF. ZRET=1 resets the counter to 0 (NOT to target+1) on the following
 *   clock, keeping 0 visible for two sysclk cycles total (the reset tick plus
 *   one held tick; PCSX-Redux/DuckStation and psx.wiki timers2 show 0,0,1,...
 *   and period target+2). ZRET=0 lets the counter run past TARGET up to FFFF;
 *   FFFF -> 0 is the 16-bit overflow and 0 is visible for one sysclk cycle
 *   before counting continues (PSX-SPX "Timers").
 * - One-shot (REPT=0): only the first event (target or overflow, whichever
 *   fires first) requests an IRQ; later events still set EQUF/OVFF but stay
 *   silent until MODE is written again (or COUNTER is written; PSX-SPX/dev
 *   timers mentions both, modelled assumption) re-arms.
 * - Toggle (LEVL=1): MODE write sets INTF=1; every event toggles INTF and an
 *   IRQ edge goes out only on the 1->0 transition (every 2nd event in repeat
 *   mode). With one-shot the first event leaves INTF=0 and no further toggle
 *   happens. Pulse (LEVL=0): every event requests an IRQ and pulls INTF low
 *   for TIMER_PULSE_TICKS.
 * - Target 0 with ZRET=1 keeps the counter at 0, EQUF set and requests no
 *   IRQ (psx.wiki tests/timers2 "target 0: I_STAT 0"); this is modelled.
 * - EQUF/OVFF are cleared by reading MODE (any access touching MODE, also an
 *   upper-byte read; psx.wiki timers2) and by writing MODE. Reading COUNTER
 *   or TARGET clears nothing. Writing COUNTER equal to TARGET or to FFFF sets
 *   EQUF (psx.wiki timers2); one past target does not.
 * - Writing COUNTER holds the written value for one timer clock (DuckStation
 *   uses 1 tick; PSX-SPX says 2 cycles and immediate reads show the value), a
 *   MODE write resets COUNTER to 0 and holds it two sysclk cycles (zero for
 *   non-sysclk sources; PCSX-Redux/psx.wiki sysclk/8 behaviour).
 * - Counter write equal to target/FFFF sets EQUF but does not request an IRQ.
 *
 * Clarification on "8-bit/16-bit compare mode": neither PSX-SPX, psx.wiki
 * nor DuckStation describe such a mode. Root counters are always 16-bit and
 * the compare value is always 16 bit. PSX-SPX marks 8/16-bit register writes
 * as "Unpredictable Things" (only 32-bit accesses are proper). As a
 * documented model assumption, 32-bit and 16-bit writes update the low 16
 * bits, while 8-bit writes are ignored and counted (TIMER_NOT_MODELLED).
 *
 * Round 41 correction of the Round 40 assumptions (sources: PSX-SPX "Timers",
 * "GPU Video Timings"; psx.wiki hardware/timers and tests/timers2):
 * - Round 40's "dotclock 11/7 dots per CPU cycle" was wrong. 11/7 is the
 *   ratio of the old video clock 53.2224 MHz to CPU 33.8688 MHz, not the
 *   timer dotclock. Timer0 dotclock is video clock / N, with N depending on
 *   the GPU horizontal resolution: 256px N=10, 320px N=8, 368px N=7, 512px
 *   N=5, 640px N=4. With nominal NTSC video 53.693175 MHz and CPU 33.8688
 *   MHz the ratio is 715909/451584, giving about 6.30/5.05/4.42/3.16/2.53
 *   CPU cycles per dot (psx.wiki tests/timers2 measured ~6.30/5.05/4.42/
 *   3.16/2.53). The model uses this nominal NTSC rational ratio divided by
 *   N; phase, GPU timing, PAL 53.203425 MHz and exact video clock drift are
 *   model limits. PsxTimers defaults to 320px (N=8); PsxSystem follows the
 *   GPU display mode width. Changing the width resets the fractional model.
 * - HBlank 2154 CPU cycles is a MODEL VALUE, not a proven exact period:
 *   PSX-SPX/psx.wiki document nominal ~2152.5 CPU cycles (63.56 us NTSC;
 *   psx.wiki measurements 2143-2154 with 2154 as measured upper bound).
 *   HBLANK_PERIOD_CPU_CYCLES stays 2154 to keep Round 40 goldens stable.
 * - Pulse width 2 timer input ticks is a MODEL VALUE: PSX-SPX only says "a
 *   few clock cycles" without a number and psx.wiki polling (236/4000 polls
 *   low at target 30) gives no width. TIMER_PULSE_TICKS stays 2.
 * - Sync modes for T0/T1, upper-16 read garbage (returned as 0) and exact
 *   cycle timing of non-sysclk sources are not modelled.
 */
/** Versioned timer save-state block (Round 47, save-state v5). */
export const TIMER_SAVE_STATE_SYSTEM = 'PSX';
export const TIMER_SAVE_STATE_BLOCK = 'timers';
export const TIMER_SAVE_STATE_VERSION = 1;

export const PSX_TIMERS_BASE = 0x1f801100;
export const PSX_TIMERS_END = 0x1f80112f;
export const PSX_TIMER_COUNT = 3;

/** INTC I_STAT source bits driven by the three timers. */
export const TIMER_IRQ_SOURCE = Object.freeze([4, 5, 6]);

export const TIMER_REGISTER = Object.freeze({
  CURRENT: 0,
  MODE: 4,
  TARGET: 8,
});

export const TIMER_MODE = Object.freeze({
  SYNC_ENABLE: 0x0001,
  SYNC_MODE_MASK: 0x000e,
  SYNC_MODE_SHIFT: 1,
  ZRET: 0x0008,
  CMP: 0x0010,
  OVFL: 0x0020,
  REPT: 0x0040,
  LEVL: 0x0080,
  EXTC: 0x0100,
  PSCL: 0x0200,
  INTF: 0x0400,
  EQUF: 0x0800,
  OVFF: 0x1000,
  WRITE_MASK: 0x03ff,
});

export const TIMER_CLOCK = Object.freeze({
  SYSTEM: 'system',
  DOTCLOCK: 'dotclock',
  HBLANK: 'hblank',
  SYSTEM_DIV8: 'system/8',
  STOPPED: 'stopped',
});

export const TIMER_RESET_MODE = 0x0400;
export const TIMER_PULSE_TICKS = 2;
export const TIMER_RESET_DWELL = 2;
export const TIMER_COUNTER_WRITE_DWELL = 1;

/**
 * Nominal NTSC video clock / CPU clock = 53.693175 MHz / 33.8688 MHz
 * = 715909 / 451584 (PSX-SPX GPU video timings / timers). Timer0 dotclock
 * divides this by N (GPU horizontal resolution).
 */
export const DOT_CLOCK_VIDEO_NUMERATOR = 715909;
export const DOT_CLOCK_VIDEO_DENOMINATOR = 451584;
export const DOT_CLOCK_DIVIDER_BY_WIDTH = Object.freeze({
  256: 10,
  320: 8,
  368: 7,
  512: 5,
  640: 4,
});
export const DOT_CLOCK_DEFAULT_WIDTH = 320;
export const DOT_CLOCK_DIVIDER = DOT_CLOCK_DIVIDER_BY_WIDTH[DOT_CLOCK_DEFAULT_WIDTH];
/**
 * Model value: one HBlank tick every 2154 CPU cycles. Nominal NTSC is about
 * 2152.5 cycles (63.56 us), psx.wiki measured 2143-2154; 2154 is a measured
 * upper bound kept as the stable model constant.
 */
export const HBLANK_PERIOD_CPU_CYCLES = 2154; // model value (measured upper bound)
/** Model value: pulse width in timer input ticks (PSX-SPX: "a few clock cycles"). */
export const TIMER_PULSE_MODEL_NOTE = 'pulse width 2 timer input ticks is a model value (PSX-SPX: "a few clock cycles"; psx.wiki polling gives no exact width)';
export const TIMER_PRESCALER_DIV8 = 8;

export const TIMER_NOT_MODELLED = Object.freeze([
  '8-bit/16-bit compare mode does not exist on PS1 root counters: compare is always 16-bit (PSX-SPX timers); 8-bit register writes are ignored as documented assumption',
  'T0/T1 sync modes (GATF/GATM with hblank/vblank) are stored but not gated; only T2 stop/free-run is modelled',
  'dotclock is a model using the nominal NTSC video/CPU ratio 715909/451584 divided by GPU width N (256:10, 320:8, 368:7, 512:5, 640:4); PAL 53.203425 MHz, phase and GPU timing are not modelled',
  'hblank period 2154 CPU cycles is a model value (measured upper bound; nominal NTSC about 2152.5 CPU cycles / 63.56 us); no phase sync to GPU',
  'pulse width 2 timer input ticks is a model value (PSX-SPX says "a few clock cycles"; psx.wiki polling cannot measure the width)',
  'upper 16 bits of 32-bit timer reads return 0 instead of hardware garbage',
  'dwell of non-sysclk sources after MODE/COUNTER writes is 0 (PCSX-Redux/psx.wiki model)',
  'COUNTER write dwell is 1 timer tick (DuckStation) while PSX-SPX mentions 2 clock cycles',
]);

function toUint(value) {
  return Number(value) >>> 0;
}

export class PsxTimers {
  /**
   * @param {{onIrq?: (timerIndex:number)=>void, dotClockWidth?: number}} [options]
   */
  constructor(options = {}) {
    this.onIrq = typeof options.onIrq === 'function' ? options.onIrq : () => {};
    this.dotClockWidth = DOT_CLOCK_DEFAULT_WIDTH;
    this.dotClockDivider = DOT_CLOCK_DIVIDER;
    if (options.dotClockWidth !== undefined) this.setDotClockWidth(options.dotClockWidth);
    this.dotAccumulator = 0;
    this.hblankAccumulator = 0;
    this.prescaleAccumulator = 0;
    this.ignored8BitWrites = 0;
    this.ignored8BitReads = 0;
    this.lastMessage = '';
    this.timers = [0, 1, 2].map((index) => this._newTimer(index));
  }

  _newTimer(index) {
    return {
      index,
      counter: 0,
      target: 0,
      modeBits: 0,
      intfN: true,
      equf: false,
      ovff: false,
      holdTicks: 0,
      pulseTicks: 0,
      irqDone: false,
      irqEvents: 0,
      targetEvents: 0,
      overflowEvents: 0,
    };
  }

  /** Select the GPU horizontal width used by the Timer0 dotclock divider. */
  setDotClockWidth(width) {
    const numeric = Number(width);
    const divider = DOT_CLOCK_DIVIDER_BY_WIDTH[numeric];
    if (!divider) {
      throw new RangeError(`Unsupported GPU horizontal width ${width} for dotclock divider (expected 256, 320, 368, 512 or 640)`);
    }
    if (divider !== this.dotClockDivider) this.dotAccumulator = 0;
    this.dotClockWidth = numeric;
    this.dotClockDivider = divider;
    return this.dotClockDivider;
  }

  reset() {
    this.dotAccumulator = 0;
    this.hblankAccumulator = 0;
    this.prescaleAccumulator = 0;
    this.ignored8BitWrites = 0;
    this.ignored8BitReads = 0;
    this.lastMessage = '';
    for (let i = 0; i < PSX_TIMER_COUNT; i++) this.timers[i] = this._newTimer(i);
    return this;
  }

  // ---- clock selection -----------------------------------------------------

  _clockKind(index, timer = this.timers[index]) {
    const mode = timer.modeBits;
    if (index === 2) {
      const syncEnable = (mode & TIMER_MODE.SYNC_ENABLE) !== 0;
      const syncMode = (mode & TIMER_MODE.SYNC_MODE_MASK) >>> TIMER_MODE.SYNC_MODE_SHIFT;
      if (syncEnable && (syncMode === 0 || syncMode === 3)) return TIMER_CLOCK.STOPPED;
      return (mode & TIMER_MODE.PSCL) !== 0 ? TIMER_CLOCK.SYSTEM_DIV8 : TIMER_CLOCK.SYSTEM;
    }
    if (index === 0 && (mode & TIMER_MODE.EXTC) !== 0) return TIMER_CLOCK.DOTCLOCK;
    if (index === 1 && (mode & TIMER_MODE.EXTC) !== 0) return TIMER_CLOCK.HBLANK;
    return TIMER_CLOCK.SYSTEM;
  }

  _isSystemClockDiv1(index, timer = this.timers[index]) {
    return this._clockKind(index, timer) === TIMER_CLOCK.SYSTEM;
  }

  // ---- ticking -------------------------------------------------------------

  /**
   * Advance all timers by elapsed CPU cycles (each instruction = 1 cycle).
   * System passes the GPU clock events from Gpu.tick() so dotclock and hblank
   * ticks follow the same scanline/dot timing as VBlank; standalone callers
   * keep using the internal fractional accumulators.
   */
  tick(cpuCycles = 1, gpuClock = null) {
    const cycles = Math.max(0, Number(cpuCycles) || 0);
    if (cycles === 0) return;

    let dotTicks;
    let hblankTicks;
    if (gpuClock && Number.isFinite(gpuClock.dotTicks) && Number.isFinite(gpuClock.hblankTicks)) {
      dotTicks = Math.max(0, Math.trunc(gpuClock.dotTicks));
      hblankTicks = Math.max(0, Math.trunc(gpuClock.hblankTicks));
    } else {
      const dotDenominator = DOT_CLOCK_VIDEO_DENOMINATOR * this.dotClockDivider;
      this.dotAccumulator += cycles * DOT_CLOCK_VIDEO_NUMERATOR;
      dotTicks = Math.floor(this.dotAccumulator / dotDenominator);
      this.dotAccumulator %= dotDenominator;

      this.hblankAccumulator += cycles;
      hblankTicks = Math.floor(this.hblankAccumulator / HBLANK_PERIOD_CPU_CYCLES);
      this.hblankAccumulator %= HBLANK_PERIOD_CPU_CYCLES;
    }

    this.prescaleAccumulator += cycles;
    const div8Ticks = Math.floor(this.prescaleAccumulator / TIMER_PRESCALER_DIV8);
    this.prescaleAccumulator %= TIMER_PRESCALER_DIV8;

    for (let index = 0; index < PSX_TIMER_COUNT; index++) {
      const kind = this._clockKind(index);
      let inputTicks = 0;
      if (kind === TIMER_CLOCK.SYSTEM) inputTicks = cycles;
      else if (kind === TIMER_CLOCK.DOTCLOCK) inputTicks = dotTicks;
      else if (kind === TIMER_CLOCK.HBLANK) inputTicks = hblankTicks;
      else if (kind === TIMER_CLOCK.SYSTEM_DIV8) inputTicks = div8Ticks;
      if (inputTicks > 0) this._advanceTimer(index, inputTicks);
    }
  }

  _advanceTimer(index, inputTicks) {
    const t = this.timers[index];
    let remaining = inputTicks;
    const zret = (t.modeBits & TIMER_MODE.ZRET) !== 0;
    const cmp = (t.modeBits & TIMER_MODE.CMP) !== 0;
    const ovfl = (t.modeBits & TIMER_MODE.OVFL) !== 0;
    const sysclk1 = this._isSystemClockDiv1(index, t);

    while (remaining > 0) {
      if (t.pulseTicks > 0) {
        t.pulseTicks--;
        if (t.pulseTicks === 0) t.intfN = true;
      }
      if (t.holdTicks > 0) {
        t.holdTicks--;
        remaining--;
        continue;
      }
      if (zret && t.target === 0) {
        if (t.counter === 0) t.equf = true;
        remaining = 0;
        break;
      }
      if (zret && t.target !== 0 && t.counter === t.target) {
        // Reset happens on the tick after showing TARGET; the reset tick and
        // one held sysclk tick make 0 visible for two cycles total.
        t.counter = 0;
        t.holdTicks = sysclk1 ? TIMER_RESET_DWELL - 1 : 0;
        remaining--;
        continue;
      }
      if (t.counter === 0xffff) {
        // 16-bit wrap; 0 is visible for this one cycle, then counting resumes.
        t.counter = 0;
        remaining--;
        continue;
      }
      t.counter = (t.counter + 1) & 0xffff;
      let fire = false;
      if (t.counter === 0xffff) {
        t.ovff = true;
        t.overflowEvents++;
        if (ovfl) fire = true;
      }
      if (t.target !== 0 && t.counter === t.target) {
        t.equf = true;
        t.targetEvents++;
        if (cmp) fire = true;
      }
      if (fire) this._triggerIrq(index);
      remaining--;
    }
  }

  _triggerIrq(index) {
    const t = this.timers[index];
    const repeat = (t.modeBits & TIMER_MODE.REPT) !== 0;
    if (!repeat && t.irqDone) return;
    t.irqDone = true;
    const toggle = (t.modeBits & TIMER_MODE.LEVL) !== 0;
    if (toggle) {
      t.intfN = !t.intfN;
      if (!t.intfN) {
        t.irqEvents++;
        this.onIrq(index, TIMER_IRQ_SOURCE[index]);
      }
    } else {
      t.intfN = false;
      t.pulseTicks = TIMER_PULSE_TICKS;
      t.irqEvents++;
      this.onIrq(index, TIMER_IRQ_SOURCE[index]);
    }
  }

  /** Request an IRQ edge directly (tests/diagnostics; does not touch flags). */
  pulseIrq(index) {
    if (index < 0 || index >= PSX_TIMER_COUNT) return;
    const t = this.timers[index];
    t.irqEvents++;
    this.onIrq(index, TIMER_IRQ_SOURCE[index]);
  }

  // ---- register read/write -------------------------------------------------

  _readMode(index) {
    const t = this.timers[index];
    const value = (
      (t.modeBits & TIMER_MODE.WRITE_MASK)
      | (t.intfN ? TIMER_MODE.INTF : 0)
      | (t.equf ? TIMER_MODE.EQUF : 0)
      | (t.ovff ? TIMER_MODE.OVFF : 0)
    ) >>> 0;
    // Reading MODE clears both sticky flags (also on a byte/halfword read).
    t.equf = false;
    t.ovff = false;
    return value;
  }

  _peekMode(index) {
    const t = this.timers[index];
    return (
      (t.modeBits & TIMER_MODE.WRITE_MASK)
      | (t.intfN ? TIMER_MODE.INTF : 0)
      | (t.equf ? TIMER_MODE.EQUF : 0)
      | (t.ovff ? TIMER_MODE.OVFF : 0)
    ) >>> 0;
  }

  _writeCounter(index, raw) {
    const t = this.timers[index];
    t.counter = raw & 0xffff;
    // Writing TARGET or FFFF onto the counter sets EQUF (psx.wiki timers2),
    // but never raises an IRQ by itself.
    if (t.counter === t.target || t.counter === 0xffff) t.equf = true;
    // Counter write also re-arms a one-shot timer (documented assumption;
    // MODE write definitely does).
    t.irqDone = false;
    t.pulseTicks = 0;
    t.intfN = true;
    t.holdTicks = this._isSystemClockDiv1(index, t) ? TIMER_COUNTER_WRITE_DWELL : 0;
  }

  _writeMode(index, raw) {
    const t = this.timers[index];
    t.modeBits = raw & TIMER_MODE.WRITE_MASK;
    t.intfN = true;
    t.equf = false;
    t.ovff = false;
    t.counter = 0;
    t.irqDone = false;
    t.pulseTicks = 0;
    const sysclk1 = this._isSystemClockDiv1(index, t);
    t.holdTicks = sysclk1 ? TIMER_RESET_DWELL : 0;
    if (t.target === 0 && (t.modeBits & TIMER_MODE.ZRET) !== 0) t.equf = true;
  }

  _writeTarget(index, raw) {
    this.timers[index].target = raw & 0xffff;
  }

  /** Timer register access, offset relative to 0x1F801100. */
  _accessInfo(offset) {
    const off = (Number(offset) >>> 0) & 0x3f;
    const index = off >>> 4;
    if (index >= PSX_TIMER_COUNT) return null;
    return { index, reg: off & 0x0f };
  }

  read32(offset) {
    const info = this._accessInfo(offset);
    if (!info) return 0;
    const { index, reg } = info;
    const aligned = reg & 0x0c;
    if (aligned === TIMER_REGISTER.CURRENT) return this.timers[index].counter >>> 0;
    if (aligned === TIMER_REGISTER.MODE) return this._readMode(index);
    if (aligned === TIMER_REGISTER.TARGET) return this.timers[index].target >>> 0;
    return 0;
  }

  read16(offset) {
    const info = this._accessInfo(offset);
    if (!info) return 0;
    const { index, reg } = info;
    const aligned = reg & 0x0c;
    const half = (reg & 2) ? 16 : 0;
    if (aligned === TIMER_REGISTER.MODE) {
      // Any access to MODE (including its upper half/byte) clears EQUF/OVFF.
      return (this._readMode(index) >>> half) & 0xffff;
    }
    const value = aligned === TIMER_REGISTER.CURRENT
      ? this.timers[index].counter
      : aligned === TIMER_REGISTER.TARGET
        ? this.timers[index].target
        : 0;
    return (value >>> half) & 0xffff;
  }

  read8(offset) {
    const info = this._accessInfo(offset);
    if (!info) return 0;
    const { index, reg } = info;
    const aligned = reg & 0x0c;
    if (aligned === TIMER_REGISTER.MODE) {
      const value = this._readMode(index);
      return (value >>> ((reg & 3) * 8)) & 0xff;
    }
    const value = aligned === TIMER_REGISTER.CURRENT
      ? this.timers[index].counter
      : aligned === TIMER_REGISTER.TARGET
        ? this.timers[index].target
        : 0;
    return (value >>> ((reg & 3) * 8)) & 0xff;
  }

  write32(offset, physicalOrValue, maybeValue) {
    const value = toUint(maybeValue === undefined ? physicalOrValue : maybeValue);
    const info = this._accessInfo(offset);
    if (!info) return;
    const { index, reg } = info;
    const aligned = reg & 0x0c;
    if (aligned === TIMER_REGISTER.CURRENT) this._writeCounter(index, value);
    else if (aligned === TIMER_REGISTER.MODE) this._writeMode(index, value);
    else if (aligned === TIMER_REGISTER.TARGET) this._writeTarget(index, value);
  }

  /** PSX-SPX marks 16-bit timer writes as "(w32)" unpredictable; model low 16 bits. */
  write16(offset, physicalOrValue, maybeValue) {
    const value = (Number(maybeValue === undefined ? physicalOrValue : maybeValue) >>> 0) & 0xffff;
    this.write32(offset, 0, value);
  }

  write8(offset, physicalOrValue, maybeValue) {
    this.ignored8BitWrites++;
    const value = (Number(maybeValue === undefined ? physicalOrValue : maybeValue) >>> 0) & 0xff;
    this.lastMessage = `8-bit timer write (offset 0x${((Number(offset) >>> 0) & 0x3f).toString(16)}, value 0x${value.toString(16)}) is not modelled: PSX-SPX requires 32-bit timer accesses`;
  }

  /** Versioned timer block: all three channels, accumulators, clock width and diagnostics. */
  saveState() {
    return {
      system: TIMER_SAVE_STATE_SYSTEM,
      block: TIMER_SAVE_STATE_BLOCK,
      version: TIMER_SAVE_STATE_VERSION,
      state: {
        dotClockWidth: this.dotClockWidth,
        dotClockDivider: this.dotClockDivider,
        dotAccumulator: this.dotAccumulator,
        hblankAccumulator: this.hblankAccumulator,
        prescaleAccumulator: this.prescaleAccumulator,
        ignored8BitWrites: this.ignored8BitWrites,
        ignored8BitReads: this.ignored8BitReads,
        lastMessage: this.lastMessage,
        timers: this.timers.map((timer) => ({
          index: timer.index,
          counter: timer.counter & 0xffff,
          target: timer.target & 0xffff,
          modeBits: timer.modeBits & TIMER_MODE.WRITE_MASK,
          intfN: !!timer.intfN,
          equf: !!timer.equf,
          ovff: !!timer.ovff,
          holdTicks: Math.max(0, Math.trunc(timer.holdTicks) || 0),
          pulseTicks: Math.max(0, Math.trunc(timer.pulseTicks) || 0),
          irqDone: !!timer.irqDone,
          irqEvents: Math.max(0, Math.trunc(timer.irqEvents) || 0),
          targetEvents: Math.max(0, Math.trunc(timer.targetEvents) || 0),
          overflowEvents: Math.max(0, Math.trunc(timer.overflowEvents) || 0),
        })),
      },
    };
  }

  loadState(block) {
    if (!block || typeof block !== 'object') return false;
    const blockName = typeof block.block === 'string' ? block.block.toLowerCase() : '';
    if (blockName && blockName !== TIMER_SAVE_STATE_BLOCK && blockName !== 'psx_timers' && blockName !== 'timer') {
      throw new RangeError(`Unsupported PSX save-state block '${block.block}' for timers`);
    }
    const version = Number(block.version ?? 0);
    if (version > TIMER_SAVE_STATE_VERSION) {
      throw new RangeError(`Unsupported timers save-state version ${version} (max ${TIMER_SAVE_STATE_VERSION})`);
    }
    const rawState = block.state && typeof block.state === 'object' ? block.state : block;
    if (!rawState || typeof rawState !== 'object') return false;
    const num = (value, fallback = 0) => {
      const number = Number(value);
      return Number.isFinite(number) ? number : fallback;
    };
    this.reset();
    const width = Number(rawState.dotClockWidth);
    if (DOT_CLOCK_DIVIDER_BY_WIDTH[width]) {
      this.setDotClockWidth(width);
    } else if (Number.isFinite(Number(rawState.dotClockDivider)) && Number(rawState.dotClockDivider) > 0) {
      this.dotClockDivider = Math.max(1, Math.trunc(Number(rawState.dotClockDivider)));
    }
    this.dotAccumulator = Math.max(0, num(rawState.dotAccumulator));
    this.hblankAccumulator = Math.max(0, num(rawState.hblankAccumulator));
    this.prescaleAccumulator = Math.max(0, num(rawState.prescaleAccumulator));
    this.ignored8BitWrites = Math.max(0, Math.trunc(num(rawState.ignored8BitWrites)));
    this.ignored8BitReads = Math.max(0, Math.trunc(num(rawState.ignored8BitReads)));
    this.lastMessage = typeof rawState.lastMessage === 'string' ? rawState.lastMessage : '';
    const savedTimers = Array.isArray(rawState.timers) ? rawState.timers : [];
    for (let i = 0; i < PSX_TIMER_COUNT; i++) {
      const raw = savedTimers[i] && typeof savedTimers[i] === 'object' ? savedTimers[i] : {};
      const t = this.timers[i];
      t.counter = num(raw.counter) & 0xffff;
      t.target = num(raw.target) & 0xffff;
      t.modeBits = num(raw.modeBits) & TIMER_MODE.WRITE_MASK;
      t.intfN = raw.intfN === undefined ? true : !!raw.intfN;
      t.equf = !!raw.equf;
      t.ovff = !!raw.ovff;
      t.holdTicks = Math.max(0, Math.trunc(num(raw.holdTicks)));
      t.pulseTicks = Math.max(0, Math.trunc(num(raw.pulseTicks)));
      t.irqDone = !!raw.irqDone;
      t.irqEvents = Math.max(0, Math.trunc(num(raw.irqEvents)));
      t.targetEvents = Math.max(0, Math.trunc(num(raw.targetEvents)));
      t.overflowEvents = Math.max(0, Math.trunc(num(raw.overflowEvents)));
    }
    return true;
  }
}

export { PsxTimers as Timers };
