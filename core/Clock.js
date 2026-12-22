/**
 * PolyCore – shared clock and timer helpers.
 *
 * A Timer fires a callback every `period` ticks and is driven by a Clock.
 * Periods may be fractional (e.g. CPU cycles per audio sample).
 */
export class Timer {
  /**
   * @param {number} period ticks between expirations (may be fractional)
   * @param {(timer: Timer) => void} [onExpire]
   */
  constructor(period, onExpire = null) {
    if (!(period > 0)) throw new RangeError('Timer period must be > 0');
    this.period = period;
    this.onExpire = onExpire;
    this.enabled = true;
    this.expirations = 0;
    this.elapsed = 0;
  }

  reset() {
    this.elapsed = 0;
    this.expirations = 0;
  }

  /** Advance the timer and return how often it expired. */
  tick(cycles = 1) {
    if (!this.enabled || cycles <= 0) return 0;
    this.elapsed += cycles;
    let fired = 0;
    while (this.elapsed >= this.period) {
      this.elapsed -= this.period;
      fired++;
      this.expirations++;
      if (this.onExpire) this.onExpire(this);
    }
    return fired;
  }
}

/**
 * A Clock counts ticks at a fixed frequency and drives a set of timers.
 * System cores use it for audio frame sequencers, sample clocks, etc.
 */
export class Clock {
  /** @param {number} frequency ticks per second (e.g. 1789773 for NTSC NES CPU) */
  constructor(frequency = 1) {
    if (!(frequency > 0)) throw new RangeError('Clock frequency must be > 0');
    this.frequency = frequency;
    this.cycles = 0;
    /** @type {Set<Timer>} */
    this.timers = new Set();
    /** Cached iteration order; rebuilt only when timers are added/removed. */
    this._timerSnapshot = null;
    this._tickDepth = 0;
    this._addedDuringTick = null;
  }

  /**
   * Add a timer. Accepts a Timer instance or (period, onExpire).
   * @returns {Timer}
   */
  addTimer(periodOrTimer, onExpire = null) {
    const timer = periodOrTimer instanceof Timer ? periodOrTimer : new Timer(periodOrTimer, onExpire);
    this.timers.add(timer);
    timer._clockRemoved = false;
    if (this._tickDepth > 0) {
      timer._clockAddedDuringTick = true;
      if (this._addedDuringTick === null) this._addedDuringTick = [];
      this._addedDuringTick.push(timer);
    } else {
      timer._clockAddedDuringTick = false;
    }
    this._timerSnapshot = null;
    return timer;
  }

  removeTimer(timer) {
    timer._clockRemoved = true;
    this._timerSnapshot = null;
    return this.timers.delete(timer);
  }

  tick(cycles = 1) {
    if (cycles < 0) throw new RangeError('Clock.tick cycles must be >= 0');
    this.cycles += cycles;
    const snapshot = this._timerSnapshot || (this._timerSnapshot = Array.from(this.timers));
    this._tickDepth++;
    for (let i = 0; i < snapshot.length; i++) {
      const timer = snapshot[i];
      // Timers removed during this tick are skipped; timers added during
      // this tick start on the next tick and are skipped here.
      if (!timer._clockRemoved && !timer._clockAddedDuringTick) timer.tick(cycles);
    }
    this._tickDepth--;
    if (this._tickDepth === 0 && this._addedDuringTick !== null) {
      const added = this._addedDuringTick;
      for (let i = 0; i < added.length; i++) added[i]._clockAddedDuringTick = false;
      this._addedDuringTick = null;
    }
    return this.cycles;
  }

  /** Elapsed time in seconds. */
  get seconds() {
    return this.cycles / this.frequency;
  }

  reset() {
    this.cycles = 0;
    this._timerSnapshot = null;
    for (const timer of this.timers) timer.reset();
  }
}
