/**
 * PolyCore – PlayStation 1 interrupt controller (INTC).
 *
 * Sources:
 * - PSX-SPX "Interrupts" (https://psx-spx.consoledev.net/interrupts/):
 *   1F801070h I_STAT (R=Status, W=Acknowledge) and 1F801074h I_MASK (R/W).
 *   Acknowledge: Write I_STAT (0=Clear Bit, 1=No change): iStat &= value.
 *   Mask: 0=disabled, 1=enabled. Bits 0-10 are used, bits 11-15 are always
 *   zero. Sources (0 VBlank, 1 GPU, 2 CDROM, 3 DMA, 4 Timer0, 5 Timer1,
 *   6 Timer2, 7 Pad/Memcard ACK, 8 SIO, 9 SPU, 10 Lightpen).
 * - The interrupt request bits in I_STAT are edge-triggered: they get set
 *   ONLY when the source changes from false to true. Writing 1 to I_STAT does
 *   NOT set a bit; writing 0 clears it. Writing 1 to I_MASK enables a source.
 * - If "(I_STAT AND I_MASK)=nonzero" then COP0 Cause.IP2 (bit 10) is set;
 *   the CPU executes the interrupt only if Status.IM2 (bit 10) and
 *   Status.IEc (bit 0) are also set. Cause.IP2 is driven here with
 *   R3000A.setInterruptLines(0x04) (bit 2 -> Cause bit 10).
 * - IRQCTRL is proper with 32-bit accesses (PSX-SPX I/O map); 16-bit writes
 *   are modelled as low-16 writes (documented assumption), 8-bit writes are
 *   counted and noted.
 *
 * The prompt wording "write 1 clears or sets at the same bits" is clarified by
 * the source: at I_STAT a written 1 means "no change" and 0 clears; at I_MASK
 * a written 1 enables/sets and 0 disables/clears. Both directions are tested
 * in tests/psx/interrupt.test.js.
 */
export const PSX_INTC_BASE = 0x1f801070;
export const PSX_I_STAT = 0x1f801070;
export const PSX_I_MASK = 0x1f801074;
export const PSX_INTC_END = 0x1f801077;

export const INTC_VALID_MASK = 0x07ff;

/** Versioned INTC save-state block (Round 47, save-state v5). */
export const INTC_SAVE_STATE_SYSTEM = 'PSX';
export const INTC_SAVE_STATE_BLOCK = 'intc';
export const INTC_SAVE_STATE_VERSION = 1;

/**
 * Service order when several sources are pending at once (Round 47 model):
 * ascending I_STAT bit number, VBlank (bit 0) first, Lightpen (bit 10) last.
 * The hardware INTC ORs all enabled sources into one CPU IP2 line; the order
 * in which software acknowledges them is defined here as a documented model.
 */
export const INTC_PRIORITY_ORDER = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

export const INTC_SOURCE = Object.freeze({
  VBLANK: 0,
  GPU: 1,
  CDROM: 2,
  DMA: 3,
  TIMER0: 4,
  TIMER1: 5,
  TIMER2: 6,
  PAD: 7,
  SIO: 8,
  SPU: 9,
  LIGHTPEN: 10,
});

export const INTC_IRQ_LINE = 0x04; // bit 2 -> Cause.IP2 (bit 10)

export class PsxIntc {
  /** @param {{cpu?: object}} [options] */
  constructor(options = {}) {
    this.cpu = options.cpu ?? null;
    this.reset();
  }

  reset() {
    this.iStat = 0;
    this.iMask = 0;
    /** Last sampled level of each of the 11 source lines (edge detector). */
    this.lineStates = new Uint8Array(11);
    this.irqLine = false;
    this.irqEdges = 0;
    this.ignored8BitWrites = 0;
    this.lastMessage = '';
    this._driveCpu();
    return this;
  }

  /** Attach/detach the R3000A CPU whose Cause.IP bits are driven. */
  attachCpu(cpu) {
    this.cpu = cpu ?? null;
    this._driveCpu();
    return this;
  }

  _driveCpu() {
    const active = (this.iStat & this.iMask & INTC_VALID_MASK) !== 0;
    if (active && !this.irqLine) this.irqEdges++;
    this.irqLine = active;
    if (this.cpu && typeof this.cpu.setInterruptLines === 'function') {
      this.cpu.setInterruptLines(active ? INTC_IRQ_LINE : 0);
    }
    return active;
  }

  /** Recompute Cause.IP2 after external changes (e.g. CPU Status wrote). */
  updateCpu() {
    return this._driveCpu();
  }

  /**
   * Drive one source line. I_STAT is edge-triggered: a 0->1 transition sets
   * the bit; while the line stays high a cleared I_STAT bit is NOT set again.
   */
  setLine(source, active) {
    const bitIndex = Number(source) | 0;
    if (bitIndex < 0 || bitIndex > 10) return;
    const on = !!active;
    const was = this.lineStates[bitIndex] !== 0;
    this.lineStates[bitIndex] = on ? 1 : 0;
    if (on && !was) {
      this.iStat = (this.iStat | (1 << bitIndex)) & INTC_VALID_MASK;
    }
    this._driveCpu();
  }

  /** One edge pulse: high then low (used by pulse-event IRQ sources). */
  pulse(source) {
    this.setLine(source, true);
    this.setLine(source, false);
  }

  /** Alias for pulse (request one edge on a source). */
  raiseIrq(source) {
    this.pulse(source);
  }

  /**
   * Pending sources in documented service order (ascending I_STAT bit).
   * With `masked=true` (default) only enabled sources (I_STAT & I_MASK) are
   * returned; with `masked=false` all pending I_STAT bits are returned.
   */
  getPendingSources(masked = true) {
    const bits = (masked ? (this.iStat & this.iMask) : this.iStat) & INTC_VALID_MASK;
    const sources = [];
    for (const source of INTC_PRIORITY_ORDER) {
      if ((bits & (1 << source)) !== 0) sources.push(source);
    }
    return sources;
  }

  /** Highest-priority pending source, or null when none is pending. */
  getHighestPriorityPending(masked = true) {
    const sources = this.getPendingSources(masked);
    return sources.length > 0 ? sources[0] : null;
  }

  /** Versioned INTC block: I_STAT, I_MASK, source line levels and diagnostics. */
  saveState() {
    return {
      system: INTC_SAVE_STATE_SYSTEM,
      block: INTC_SAVE_STATE_BLOCK,
      version: INTC_SAVE_STATE_VERSION,
      state: {
        iStat: this.iStat & INTC_VALID_MASK,
        iMask: this.iMask & INTC_VALID_MASK,
        lineStates: Array.from(this.lineStates, (value) => (value ? 1 : 0)),
        irqLine: this.irqLine,
        irqEdges: this.irqEdges,
        ignored8BitWrites: this.ignored8BitWrites,
        lastMessage: this.lastMessage,
      },
    };
  }

  loadState(block) {
    if (!block || typeof block !== 'object') return false;
    const blockName = typeof block.block === 'string' ? block.block.toLowerCase() : '';
    if (blockName && blockName !== INTC_SAVE_STATE_BLOCK && blockName !== 'psx_intc') {
      throw new RangeError(`Unsupported PSX save-state block '${block.block}' for INTC`);
    }
    const version = Number(block.version ?? 0);
    if (version > INTC_SAVE_STATE_VERSION) {
      throw new RangeError(`Unsupported INTC save-state version ${version} (max ${INTC_SAVE_STATE_VERSION})`);
    }
    const state = block.state && typeof block.state === 'object' ? block.state : block;
    if (!state || typeof state !== 'object') return false;
    const num = (value, fallback = 0) => {
      const number = Number(value);
      return Number.isFinite(number) ? number : fallback;
    };
    this.reset();
    this.iStat = num(state.iStat) & INTC_VALID_MASK;
    this.iMask = num(state.iMask) & INTC_VALID_MASK;
    if (Array.isArray(state.lineStates)) {
      for (let i = 0; i < this.lineStates.length && i < state.lineStates.length; i++) {
        this.lineStates[i] = state.lineStates[i] ? 1 : 0;
      }
    }
    this.irqEdges = Math.max(0, Math.trunc(num(state.irqEdges)));
    this.ignored8BitWrites = Math.max(0, Math.trunc(num(state.ignored8BitWrites)));
    this.lastMessage = typeof state.lastMessage === 'string' ? state.lastMessage : '';
    // Restore the CPU output level exactly without counting a new edge.
    this.irqLine = (this.iStat & this.iMask & INTC_VALID_MASK) !== 0;
    if (this.cpu && typeof this.cpu.setInterruptLines === 'function') {
      this.cpu.setInterruptLines(this.irqLine ? INTC_IRQ_LINE : 0);
    }
    return true;
  }

  read32(offset) {
    const off = (Number(offset) >>> 0) & 0x07;
    if (off < 4) return this.iStat >>> 0;
    return this.iMask >>> 0; // offsets 4-7: I_MASK (byte/halfword lanes included)
  }

  read16(offset) {
    const off = (Number(offset) >>> 0) & 0x07;
    const value = off < 4 ? this.iStat : this.iMask;
    return (value >>> ((off & 2) ? 16 : 0)) & 0xffff;
  }

  read8(offset) {
    const off = (Number(offset) >>> 0) & 0x07;
    const value = off < 4 ? this.iStat : this.iMask;
    return (value >>> ((off & 3) * 8)) & 0xff;
  }

  write32(offset, physicalOrValue, maybeValue) {
    const value = Number(maybeValue === undefined ? physicalOrValue : maybeValue) >>> 0;
    const off = (Number(offset) >>> 0) & 0x07;
    if (off < 4) {
      // Acknowledge: 0 = clear bit, 1 = no change. Writing 1 never sets.
      this.iStat = (this.iStat & value) & INTC_VALID_MASK;
    } else {
      // I_MASK: normal R/W, 1 = enabled, bits 11-15 always 0.
      this.iMask = value & INTC_VALID_MASK;
    }
    this._driveCpu();
  }

  write16(offset, physicalOrValue, maybeValue) {
    const value = (Number(maybeValue === undefined ? physicalOrValue : maybeValue) >>> 0) & 0xffff;
    this.write32(offset, 0, value);
  }

  write8(offset, physicalOrValue, maybeValue) {
    this.ignored8BitWrites++;
    const value = (Number(maybeValue === undefined ? physicalOrValue : maybeValue) >>> 0) & 0xff;
    this.lastMessage = `8-bit IRQCTRL write (offset 0x${((Number(offset) >>> 0) & 0x07).toString(16)}, value 0x${value.toString(16)}) is not modelled: PSX-SPX uses 32-bit accesses`;
  }
}

export { PsxIntc as Intc, PsxIntc as InterruptController };
