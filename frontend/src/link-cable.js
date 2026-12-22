// Link cable glue: couples the main GB/GBC core with up to three partner cores
// (2-4 core ring over the serial port) or couples two SMS/GG adapters through
// their Gear-to-Gear link (SmsAdapter has the same connectSerial interface).
// DOM-free so Node tests can drive it with real GB or SMS/GG adapters.
//
// Scheduling: coupled GB cores run in 256-cycle slices so a master never
// clocks a whole transfer before the external-clock side has armed. A pair
// uses GbAdapter.runFrameLockstep(); rings of 3-4 cores use the same slicing
// loop here (partners first, then the internal-clock main core, then cable
// delay advance). Standalone/unlinked partner frames use runFrame().

export const LINK_SLICE_CYCLES = 256;
export const LINK_MAX_CORES = 4;
const GB_FRAME_CYCLES = 70224;

/** True when a CGB main core runs in double speed with a DMG partner: the
 * CGB fast clock (SC.1) reaches 524288 Hz, above the DMG 500 kHz input limit,
 * so the DMG partner is not clocked and the CGB master reads $FF. */
export function isCgbDoubleSpeedWithDmgPartner(mainGfx, partnerGfxList = []) {
  if (!mainGfx) return false;
  const mainCgb = !!(mainGfx.cgb || (mainGfx.key1 && mainGfx.key1.cgb));
  const mainDouble = !!(mainGfx.doubleSpeed || (mainGfx.key1 && mainGfx.key1.currentSpeed));
  if (!mainCgb || !mainDouble) return false;
  return (Array.isArray(partnerGfxList) ? partnerGfxList : [partnerGfxList]).some(
    (gfx) => gfx && typeof gfx.cgb === 'boolean' && gfx.cgb === false,
  );
}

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

/** Per-pair statistics for the active link topology. A pair of cores is an
 * edge of the ring: 2 cores -> 1 pair (both directions), 3 cores -> 3 pairs,
 * 4 cores -> 4 pairs. Sizes follow the ring order 0 -> 1 -> ... -> 0. */
export function createEmptyPairStats(size = 2) {
  const n = Math.max(2, Math.min(LINK_MAX_CORES, Math.floor(Number(size)) || 2));
  const map = new Map();
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const a = Math.min(i, j);
    const b = Math.max(i, j);
    const key = `${a}-${b}`;
    if (!map.has(key)) {
      map.set(key, { a, b, transfers: 0, aToB: 0, bToA: 0, lastA: null, lastB: null });
    }
  }
  return [...map.values()];
}

function createEmptyMemberStats(size = 2) {
  const n = Math.max(1, Math.floor(Number(size)) || 1);
  return Array.from({ length: n }, () => ({ sent: 0, received: 0, last: null }));
}

export class LinkCable {
  /** @param {{ onChange?: ((link: LinkCable) => void)|null }} [options] */
  constructor({ onChange = null } = {}) {
    this.main = null;
    this.mainName = '';
    this.mainLabel = '';
    // Partner slots: slot 0 is the classic single partner, slots 1-2 extend
    // the ring to 3 and 4 cores total (main + up to 3 partners).
    this._slots = [null, null, null];
    this.ringTarget = 2; // configured total core count (2-4)
    this.connected = false;
    this.activeSlot = 0; // UI-selected partner slot for screen/pad preview
    this.stats = createEmptyLinkStats();
    this.pairStats = createEmptyPairStats(2);
    this.memberStats = createEmptyMemberStats(2);
    // Adapter counter snapshots taken when stats are reset; SMS/GG adapters
    // report absolute TX/RX counters, so new transfers are measured from here.
    this._serialBase = { mainSent: 0, mainReceived: 0, partnerSent: 0, partnerReceived: 0 };
    this._roundHook = null;
    this._pairRounds = false;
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

  get partner() {
    return this._slots[0] ? this._slots[0].core : null;
  }

  get partnerName() {
    return this._slots[0] ? this._slots[0].name : '';
  }

  get partnerLabel() {
    return this._slots[0] ? this._slots[0].label : '';
  }

  get partnerMask() {
    return this._slots[0] ? this._slots[0].mask : 0;
  }

  set partnerMask(mask) {
    if (this._slots[0]) this._slots[0].mask = mask & 0xfff;
  }

  get partnerCount() {
    return this._slots.reduce((n, slot) => n + (slot && slot.core ? 1 : 0), 0);
  }

  /** Loaded core count including the main core (up to 4). */
  get ringSize() {
    return (this.main ? 1 : 0) + this.partnerCount;
  }

  get extraPartners() {
    return this._slots.slice(1).filter(Boolean).map((slot) => slot.core);
  }

  /** Slots of the currently configured ring (all must be loaded to connect). */
  _targetSlots() {
    const count = Math.max(1, Math.min(3, (Number(this.ringTarget) || 2) - 1));
    return this._slots.slice(0, count);
  }

  _activeSlots() {
    return this._slots.filter((slot) => slot && slot.core);
  }

  /** All loaded cores in ring order: main, partner 1, partner 2, partner 3. */
  getMemberCores() {
    return [this.main, ...this._slots.map((slot) => (slot ? slot.core : null))].filter(Boolean);
  }

  /** Partner slots including empty ones for UI rendering. */
  getPartnerSlots() {
    return this._slots.map((slot, index) => ({
      slot: index,
      core: slot ? slot.core : null,
      name: slot ? slot.name : '',
      label: slot ? slot.label : '',
      mask: slot ? slot.mask : 0,
      active: index < Math.max(1, Math.min(3, (Number(this.ringTarget) || 2) - 1)),
    }));
  }

  getPartnerSlot(slot = 0) {
    return this._slots[slot] || null;
  }

  /** Human-readable member names in ring order (for stats/hints). */
  getMemberNames() {
    const names = [this.mainName || 'Main'];
    for (const slot of this._slots) {
      if (slot && slot.core) names.push(slot.name || `Partner ${names.length}`);
    }
    return names;
  }

  /** True when the main core is a GB/GBC adapter with the serial link API. */
  canLink() {
    return !!(this.main
      && typeof this.main.connectSerial === 'function'
      && typeof this.main.disconnectSerial === 'function');
  }

  /** True when the main core supports a 2-4 core serial ring (GB/GBC). */
  canRing() {
    return !!(this.canLink() && typeof this.main.connectSerialRing === 'function');
  }

  /** True when the configured ring has every partner core loaded. */
  isReady() {
    if (!this.canLink() || this.ringTarget < 2) return false;
    const targetSlots = this._targetSlots();
    if (targetSlots.length === 0 || targetSlots.some((slot) => !slot || !slot.core)) return false;
    if (targetSlots.some((slot) => typeof slot.core.connectSerial !== 'function')) return false;
    if (targetSlots.length > 1 && !this.canRing()) return false;
    return true;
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

  _destroyCore(core) {
    if (!core) return;
    try {
      core.destroy?.();
    } catch {
      // ignore teardown errors
    }
  }

  _destroySlot(slot) {
    const entry = this._slots[slot];
    if (!entry) return;
    this._destroyCore(entry.core);
    this._slots[slot] = null;
  }

  /** Attach a second GB/GBC adapter as the link partner (replaces all old partners). */
  setPartner(core, { name = '', label = '' } = {}) {
    if (!core || typeof core.connectSerial !== 'function') {
      throw new TypeError('Link partner must be a GB/GBC core or SMS/GG core');
    }
    this.disconnect();
    if (this._slots[0] && this._slots[0].core !== core) this._destroyCore(this._slots[0].core);
    for (let i = 1; i < this._slots.length; i++) this._destroySlot(i);
    this._slots[0] = { core, name, label, mask: 0 };
    this.ringTarget = Math.max(2, Math.min(4, Number(this.ringTarget) || 2));
    if (this.ringTarget > 2 && this.partnerCount < this.ringTarget - 1) this.ringTarget = 2;
    this.resetStats();
    this._notify();
    return true;
  }

  /** Fill/replace one partner slot (0-2) without touching the others. */
  setPartnerAt(slot, core, { name = '', label = '' } = {}) {
    if (slot < 0 || slot > 2) throw new RangeError('Link partner slot must be 0-2');
    if (!core || typeof core.connectSerial !== 'function') {
      throw new TypeError('Link partner must be a GB/GBC core or SMS/GG core');
    }
    if (this._slots.some((entry, index) => index !== slot && entry && entry.core === core)) {
      throw new Error('That core is already part of the link ring');
    }
    if (slot > 0) {
      for (let i = 0; i < slot; i++) {
        if (!this._slots[i] || !this._slots[i].core) {
          throw new Error('Fill the earlier link partner slots first');
        }
      }
    }
    this.disconnect();
    if (this._slots[slot]) this._destroyCore(this._slots[slot].core);
    this._slots[slot] = { core, name, label, mask: 0 };
    this.ringTarget = Math.max(2, Math.min(4, Math.max(Number(this.ringTarget) || 2, slot + 2)));
    this.resetStats();
    this._notify();
    return true;
  }

  /** Add another GB/GBC adapter to the ring (up to 3 partners / 4 cores). */
  addPartner(core, { name = '', label = '' } = {}) {
    if (!core || typeof core.connectSerial !== 'function') {
      throw new TypeError('Link partner must be a GB/GBC core or SMS/GG core');
    }
    if (this._slots.some((entry) => entry && entry.core === core)) {
      throw new Error('That core is already part of the link ring');
    }
    const slot = this._slots.findIndex((entry) => !entry);
    if (slot < 0) throw new RangeError('Link ring supports at most 4 cores (main + 3 partners)');
    return this.setPartnerAt(slot, core, { name, label });
  }

  /** Remove one partner slot/core. Returns true when a partner was removed. */
  removePartner(target = 0) {
    let slot = typeof target === 'number' ? target : this._slots.findIndex((entry) => entry && entry.core === target);
    if (slot < 0 || slot > 2 || !this._slots[slot]) return false;
    this.disconnect();
    this._destroyCore(this._slots[slot].core);
    this._slots.splice(slot, 1);
    this._slots.push(null);
    this.ringTarget = Math.max(2, Math.min(Number(this.ringTarget) || 2, this.partnerCount + 1));
    if (this.activeSlot >= Math.max(1, this.partnerCount)) this.activeSlot = Math.max(0, Math.min(2, this.partnerCount - 1));
    this.resetStats();
    this._notify();
    return true;
  }

  /** Remove and destroy all partner cores. */
  clearPartners() {
    this.disconnect();
    let had = false;
    for (let i = 0; i < this._slots.length; i++) {
      if (this._slots[i]) had = true;
      this._destroySlot(i);
    }
    this.activeSlot = 0;
    this.ringTarget = 2;
    this.resetStats();
    this._notify();
    return had;
  }

  /** Remove and destroy the partner cores (classic single-partner name). */
  clearPartner() {
    return this.clearPartners();
  }

  /** Choose how many cores the ring links (2-4 including the main core). */
  setRingSize(size) {
    const n = Math.max(2, Math.min(LINK_MAX_CORES, Math.round(Number(size)) || 2));
    if (n === this.ringTarget) return n;
    this.disconnect();
    this.ringTarget = n;
    if (this.activeSlot >= Math.max(1, n - 1)) this.activeSlot = Math.max(0, n - 2);
    this.resetStats();
    this._notify();
    return n;
  }

  resetStats() {
    this.stats = createEmptyLinkStats();
    const coreCount = this.connected
      ? Math.max(2, 1 + this._targetSlots().filter((slot) => slot && slot.core).length)
      : Math.max(2, (this.main ? 1 : 0) + this.partnerCount);
    this.pairStats = createEmptyPairStats(Math.min(LINK_MAX_CORES, coreCount));
    this.memberStats = createEmptyMemberStats(coreCount);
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
   * Couple main and partner core(s) and reset all cores, so serial test ROMs
   * (and games that set up serial state at boot) start together after coupling.
   * Returns true when the cores are linked.
   */
  connect() {
    if (!this.isReady()) return false;
    if (this.connected && this.main.serialLinked) return true;
    const targetSlots = this._targetSlots();
    const partnerCores = targetSlots.map((slot) => slot.core);
    let ok = false;
    try {
      ok = partnerCores.length > 1
        ? this.main.connectSerialRing(partnerCores) === true
        : this.main.connectSerial(partnerCores[0]) === true;
    } catch {
      ok = false;
    }
    if (!ok) return false;
    this.connected = true;
    for (const slot of this._slots) if (slot) slot.mask = 0;
    // Bridge-backed links (rings or non-zero delay) report each transfer round
    // so per-pair statistics count every ring edge once.
    if (this.main && this.main.serialBridge) {
      this._pairRounds = true;
      this._roundHook = (outgoing) => this._recordRound(outgoing);
      this.main.onSerialRound = this._roundHook;
    } else {
      this._pairRounds = false;
      this._roundHook = null;
    }
    for (const core of [this.main, ...partnerCores]) {
      try {
        core.reset?.();
      } catch {
        // ignore reset errors of a linked core
      }
      try {
        if (typeof core.drainAudio === 'function') core.drainAudio();
      } catch {
        // ignore audio drain errors
      }
    }
    this.resetStats();
    this._notify();
    return true;
  }

  /** Uncouple all cores (all sides become unlinked). Returns true if it was connected. */
  disconnect() {
    const was = this.connected;
    if (this.main && this._roundHook && this.main.onSerialRound === this._roundHook) {
      this.main.onSerialRound = null;
    }
    this._roundHook = null;
    this._pairRounds = false;
    const cores = [this.main, ...this._slots.map((slot) => (slot ? slot.core : null))].filter(Boolean);
    for (const core of cores) {
      if (typeof core.disconnectSerial !== 'function') continue;
      try {
        const linked = typeof core.serialLinked === 'boolean' ? core.serialLinked : was;
        if (linked) core.disconnectSerial();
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
    this.notifyMember(0, sent, received);
  }

  /** onSerialByte callback for the first partner core: (sent by partner, received). */
  notifyPartner(sent, received) {
    this.notifyMember(1, sent, received);
  }

  /** onSerialByte callback for any ring member (0 = main, 1..3 = partner slots). */
  notifyMember(index, sent, received) {
    const cores = [this.main, ...this._slots.map((slot) => (slot ? slot.core : null))];
    const core = cores[index] || null;
    if (core && typeof core.getSerialState === 'function') {
      this.syncSerialStats();
      return;
    }
    if (!core && index !== 0) return;
    const byteSent = sent & 0xff;
    const byteReceived = received & 0xff;
    while (this.memberStats.length <= index) {
      this.memberStats.push({ sent: 0, received: 0, last: null });
    }
    const member = this.memberStats[index];
    member.sent += 1;
    member.received += 1;
    member.last = { sent: byteSent, received: byteReceived };
    if (index === 0) {
      this.stats.mainSent += 1;
      this.stats.mainReceived += 1;
      this.stats.lastFromMain = { sent: byteSent, received: byteReceived };
    } else if (index === 1) {
      this.stats.partnerSent += 1;
      this.stats.partnerReceived += 1;
      this.stats.lastFromPartner = { sent: byteSent, received: byteReceived };
    }
    if (!this._pairRounds && cores.filter(Boolean).length >= 2) {
      if (index === 0) this._recordPairByte(0, 1, byteSent);
      else if (index === 1) this._recordPairByte(1, 0, byteSent);
    }
    this._notify();
  }

  _findPair(a, b) {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    return this.pairStats.find((pair) => pair.a === lo && pair.b === hi) || null;
  }

  _recordPairByte(from, to, byte) {
    const pair = this._findPair(from, to);
    if (!pair) return;
    if (from === pair.a && to === pair.b) {
      pair.aToB += 1;
      pair.lastA = byte & 0xff;
    } else {
      pair.bToA += 1;
      pair.lastB = byte & 0xff;
    }
    pair.transfers += 1;
  }

  /** One full-duplex transfer round from the bridge: member i sends outgoing[i]
   * to member (i + 1) mod n. Counts every ring edge once per round. */
  _recordRound(outgoing) {
    if (!Array.isArray(outgoing) || outgoing.length < 2) return;
    const n = Math.min(LINK_MAX_CORES, outgoing.length);
    if (this.pairStats.length !== createEmptyPairStats(n).length || this.pairStats.some((pair) => pair.a >= n || pair.b >= n)) {
      this.pairStats = createEmptyPairStats(n);
    }
    for (let i = 0; i < n; i++) {
      const to = (i + 1) % n;
      this._recordPairByte(i, to, outgoing[i] & 0xff);
    }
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

  setPartnerMask(mask, slot = 0) {
    if (this._slots[slot]) this._slots[slot].mask = mask & 0xfff;
  }

  getPartnerMask(slot = 0) {
    return this._slots[slot] ? this._slots[slot].mask : 0;
  }

  pressPartnerBit(bit, pressed, slot = 0) {
    if (!this._slots[slot]) return;
    if (pressed) this._slots[slot].mask |= bit & 0xfff;
    else this._slots[slot].mask &= ~(bit & 0xfff);
  }

  /** Run one frame of one partner core alone and discard its audio. */
  runPartnerFrame(core = this.partner, mask = null) {
    if (!core) return null;
    let inputMask = mask;
    if (inputMask === null) {
      const slot = this._slots.findIndex((entry) => entry && entry.core === core);
      inputMask = this.getPartnerMask(slot >= 0 ? slot : 0);
    }
    const result = core.runFrame(inputMask);
    if (typeof core.drainAudio === 'function') core.drainAudio();
    return result;
  }

  resetPartner() {
    const slots = this._activeSlots();
    if (slots.length === 0) return;
    for (const slot of slots) {
      slot.core.reset();
      if (typeof slot.core.drainAudio === 'function') slot.core.drainAudio();
    }
    this.resetStats();
    this._notify();
  }

  _runRingFrame(mainMask, runMain) {
    const main = this.main;
    const slots = this._targetSlots().filter((slot) => slot && slot.core);
    const partnerCores = slots.map((slot) => slot.core);
    const masks = [mainMask & 0xfff, ...slots.map((slot) => slot.mask & 0xfff)];
    const before = typeof main._instructionCount === 'function' ? main._instructionCount() : 0;
    const width = LINK_SLICE_CYCLES;
    let cycles = 0;
    let stopped = 'frame';
    for (let t = 0; t < GB_FRAME_CYCLES; t += width) {
      const n = Math.min(width, GB_FRAME_CYCLES - t);
      for (let i = partnerCores.length - 1; i >= 0; i--) {
        partnerCores[i].runSlice(masks[i + 1], n);
      }
      cycles += main.runSlice(masks[0], n);
      const bridge = main.serialBridge;
      if (bridge) bridge.advance(n);
      if (typeof main.isHalted === 'function' && main.isHalted()) {
        stopped = 'halt';
        break;
      }
    }
    main.frames += 1;
    for (const partner of partnerCores) partner.frames += 1;
    if (typeof main._syncFramebuffer === 'function') main._syncFramebuffer();
    const instructions = typeof main._instructionCount === 'function'
      ? (main._instructionCount() - before) >>> 0
      : 0;
    return { stopped, breakpoint: null, cycles, instructions, frames: main.frames, ticks: main.ticks };
  }

  /**
   * Run one frame of the game. While connected to GB partner core(s) with
   * lock-step support, all cores run in 256-cycle slices and the main
   * FrameResult is returned. Otherwise partner cores run first (so a waiting
   * external-clock transfer is armed) and `runMain` runs the main core.
   * @param {number} mainMask
   * @param {() => object} runMain
   */
  runFramePair(mainMask, runMain) {
    const main = this.main;
    const breakpoints = typeof main?.getBreakpoints === 'function' ? main.getBreakpoints() : [];
    const targetSlots = this._targetSlots().filter((slot) => slot && slot.core);
    const partnerCores = targetSlots.map((slot) => slot.core);
    const lockstepCapable = !!main
      && typeof main.runFrameLockstep === 'function'
      && typeof main.runSlice === 'function'
      && breakpoints.length === 0;
    if (this.connected && partnerCores.length === 1 && lockstepCapable) {
      const result = main.runFrameLockstep(partnerCores[0], mainMask, targetSlots[0].mask, LINK_SLICE_CYCLES);
      if (typeof partnerCores[0].drainAudio === 'function') partnerCores[0].drainAudio();
      this.syncSerialStats();
      return result;
    }
    if (this.connected && partnerCores.length > 1 && lockstepCapable) {
      const result = this._runRingFrame(mainMask, runMain);
      if (typeof partnerCores[0].drainAudio === 'function') for (const partner of partnerCores) partner.drainAudio();
      this.syncSerialStats();
      return result;
    }
    // Standalone/no lock-step: run loaded partner cores first, then the main.
    const standaloneSlots = this.connected ? targetSlots : this._activeSlots();
    for (const slot of standaloneSlots) {
      if (slot && slot.core) this.runPartnerFrame(slot.core, slot.mask);
    }
    const result = runMain();
    this.syncSerialStats();
    return result;
  }
}
