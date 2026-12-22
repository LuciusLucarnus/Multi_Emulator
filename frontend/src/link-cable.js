// Link cable glue: couples the main GB/GBC core with a second partner core
// over the serial port (GbAdapter.connectSerial/disconnectSerial) or couples
// two SMS/GG adapters through their Gear-to-Gear link (SmsAdapter has the same
// connectSerial/disconnectSerial interface). DOM-free so Node tests can drive
// it with real GB or SMS/GG adapters.
//
// Scheduling: the two coupled cores exchange serial bits inside their
// execution. Running one whole frame of the internal-clock side before the
// external-clock side gets CPU time clocks both transfers before the slave
// can re-arm, so connected frames run in 256-cycle slices (partner first via
// GbAdapter.runFrameLockstep). Standalone/unlinked partner frames use the
// normal runFrame path.

export const LINK_SLICE_CYCLES = 256;

export function createEmptyLinkStats() {
  return {
    mainSent: 0,
    mainReceived: 0,
    partnerSent: 0,
    partnerReceived: 0,
    lastFromMain: null,
    lastFromPartner: null,
  };
}

export class LinkCable {
  /** @param {{ onChange?: ((link: LinkCable) => void)|null }} [options] */
  constructor({ onChange = null } = {}) {
    this.main = null;
    this.mainName = '';
    this.mainLabel = '';
    this.partner = null;
    this.partnerName = '';
    this.partnerLabel = '';
    this.connected = false;
    this.partnerMask = 0;
    this.stats = createEmptyLinkStats();
    // Adapter counter snapshots taken when stats are reset; SMS/GG adapters
    // report absolute TX/RX counters, so new transfers are measured from here.
    this._serialBase = { mainSent: 0, mainReceived: 0, partnerSent: 0, partnerReceived: 0 };
    this.onChange = onChange;
  }

  _notify() {
    if (typeof this.onChange !== 'function') return;
    try {
      this.onChange(this);
    } catch {
      // UI callbacks must never break emulation.
    }
  }

  /** True when the main core is a GB/GBC adapter with the serial link API. */
  canLink() {
    return !!(this.main
      && typeof this.main.connectSerial === 'function'
      && typeof this.main.disconnectSerial === 'function');
  }

  /** Attach the main console core (disconnects when the core changes). */
  setMain(core, { name = '', label = '' } = {}) {
    if (this.main !== core) {
      this.disconnect();
      this.main = core || null;
      this.mainName = name;
      this.mainLabel = label;
      this.resetStats();
      this._notify();
      return true;
    }
    if (this.mainName !== name || this.mainLabel !== label) {
      this.mainName = name;
      this.mainLabel = label;
      this._notify();
    }
    return false;
  }

  /** Attach a second GB/GBC adapter as the link partner (replaces the old one). */
  setPartner(core, { name = '', label = '' } = {}) {
    if (!core || typeof core.connectSerial !== 'function') {
      throw new TypeError('Link partner must be a GB/GBC core or SMS/GG core');
    }
    this.disconnect();
    const old = this.partner;
    if (old && old !== core) {
      try {
        old.destroy?.();
      } catch {
        // ignore teardown errors of a replaced partner
      }
    }
    this.partner = core;
    this.partnerName = name;
    this.partnerLabel = label;
    this.partnerMask = 0;
    this.resetStats();
    this._notify();
    return true;
  }

  /** Remove and destroy the partner core. */
  clearPartner() {
    this.disconnect();
    const old = this.partner;
    this.partner = null;
    this.partnerName = '';
    this.partnerLabel = '';
    this.partnerMask = 0;
    if (old) {
      try {
        old.destroy?.();
      } catch {
        // ignore teardown errors
      }
    }
    this.resetStats();
    this._notify();
  }

  resetStats() {
    this.stats = createEmptyLinkStats();
    const read = (core) => (core && typeof core.getSerialState === 'function' ? core.getSerialState() : null);
    const main = read(this.main);
    const partner = read(this.partner);
    this._serialBase = {
      mainSent: main ? main.txCount | 0 : 0,
      mainReceived: main ? main.rxCount | 0 : 0,
      partnerSent: partner ? partner.txCount | 0 : 0,
      partnerReceived: partner ? partner.rxCount | 0 : 0,
    };
  }

  /**
   * Couple main and partner and reset both cores, so serial test ROMs (and
   * games that set up serial state at boot) start together after coupling.
   * Returns true when the cores are linked.
   */
  connect() {
    if (!this.canLink() || !this.partner || typeof this.partner.connectSerial !== 'function') return false;
    if (this.connected && this.main.serialLinked) return true;
    let ok = false;
    try {
      ok = this.main.connectSerial(this.partner) === true;
    } catch {
      ok = false;
    }
    if (ok) {
      this.connected = true;
      this.partnerMask = 0;
      try {
        this.main.reset?.();
      } catch {
        // ignore reset errors of a main core
      }
      try {
        this.partner.reset?.();
      } catch {
        // ignore reset errors of a partner core
      }
      this.resetStats();
      this._notify();
    }
    return ok;
  }

  /** Uncouple the cores (both sides become unlinked). Returns true if it was connected. */
  disconnect() {
    const was = this.connected;
    if (this.main && typeof this.main.disconnectSerial === 'function') {
      try {
        const linked = typeof this.main.serialLinked === 'boolean' ? this.main.serialLinked : was;
        if (linked) this.main.disconnectSerial();
      } catch {
        // ignore
      }
    }
    if (this.partner && typeof this.partner.disconnectSerial === 'function') {
      try {
        const linked = typeof this.partner.serialLinked === 'boolean' ? this.partner.serialLinked : was;
        if (linked) this.partner.disconnectSerial();
      } catch {
        // ignore
      }
    }
    this.connected = false;
    if (was) this._notify();
    return was;
  }

  toggle() {
    if (this.connected) {
      this.disconnect();
      return false;
    }
    return this.connect();
  }

  /** onSerialByte callback for the main core: (sent by main, received by main). */
  notifyMain(sent, received) {
    if (this.main && typeof this.main.getSerialState === 'function') {
      this.syncSerialStats();
      return;
    }
    this.stats.mainSent += 1;
    this.stats.mainReceived += 1;
    this.stats.lastFromMain = { sent: sent & 0xff, received: received & 0xff };
    this._notify();
  }

  /** onSerialByte callback for the partner core: (sent by partner, received). */
  notifyPartner(sent, received) {
    if (this.partner && typeof this.partner.getSerialState === 'function') {
      this.syncSerialStats();
      return;
    }
    this.stats.partnerSent += 1;
    this.stats.partnerReceived += 1;
    this.stats.lastFromPartner = { sent: sent & 0xff, received: received & 0xff };
    this._notify();
  }

  /** Sync counters/last bytes from adapters that expose getSerialState() (SMS/GG). */
  syncSerialStats() {
    const read = (core) => (core && typeof core.getSerialState === 'function' ? core.getSerialState() : null);
    const main = read(this.main);
    const partner = read(this.partner);
    if (!main && !partner) return;
    let changed = false;
    const apply = (state, sentKey, recvKey, lastKey) => {
      if (!state) return;
      const sent = state.txCount | 0;
      const received = state.rxCount | 0;
      // A core reset can rewind its counters; re-base so counters never go negative.
      if (sent < this._serialBase[sentKey]) this._serialBase[sentKey] = sent;
      if (received < this._serialBase[recvKey]) this._serialBase[recvKey] = received;
      const dSent = Math.max(0, sent - this._serialBase[sentKey]);
      const dRecv = Math.max(0, received - this._serialBase[recvKey]);
      if (dSent === this.stats[sentKey] && dRecv === this.stats[recvKey]) return;
      this.stats[sentKey] = dSent;
      this.stats[recvKey] = dRecv;
      this.stats[lastKey] = {
        sent: state.lastTxByte !== undefined && state.lastTxByte !== null ? state.lastTxByte & 0xff : 0,
        received: state.lastRxByte !== undefined && state.lastRxByte !== null ? state.lastRxByte & 0xff : 0,
      };
      changed = true;
    };
    apply(main, 'mainSent', 'mainReceived', 'lastFromMain');
    apply(partner, 'partnerSent', 'partnerReceived', 'lastFromPartner');
    if (changed) this._notify();
  }

  setPartnerMask(mask) {
    this.partnerMask = mask & 0xfff;
  }

  pressPartnerBit(bit, pressed) {
    if (pressed) this.partnerMask |= bit & 0xfff;
    else this.partnerMask &= ~(bit & 0xfff);
  }

  /** Run one frame of the partner alone and discard its audio. */
  runPartnerFrame() {
    if (!this.partner) return null;
    const result = this.partner.runFrame(this.partnerMask);
    if (typeof this.partner.drainAudio === 'function') this.partner.drainAudio();
    return result;
  }

  resetPartner() {
    if (!this.partner) return;
    this.partner.reset();
    if (typeof this.partner.drainAudio === 'function') this.partner.drainAudio();
    this.resetStats();
    this._notify();
  }

  /**
   * Run one frame of the game. While connected to a GB partner with lock-step
   * support, both cores run in 256-cycle slices and the main FrameResult is
   * returned. Otherwise the partner runs first (so a waiting external-clock
   * transfer is armed) and `runMain` runs the main core.
   * @param {number} mainMask
   * @param {() => object} runMain
   */
  runFramePair(mainMask, runMain) {
    const main = this.main;
    const breakpoints = typeof main?.getBreakpoints === 'function' ? main.getBreakpoints() : [];
    const lockstep = this.connected
      && this.partner
      && main
      && typeof main.runFrameLockstep === 'function'
      && breakpoints.length === 0;
    if (lockstep) {
      const result = main.runFrameLockstep(this.partner, mainMask, this.partnerMask, LINK_SLICE_CYCLES);
      if (typeof this.partner.drainAudio === 'function') this.partner.drainAudio();
      this.syncSerialStats();
      return result;
    }
    if (this.partner) this.runPartnerFrame();
    const result = runMain();
    this.syncSerialStats();
    return result;
  }
}
