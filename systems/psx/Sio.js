/**
 * PolyCore – PlayStation 1 SIO0 controller/memory-card port and SIO1 stub.
 *
 * Register layout (PSX-SPX "Controllers and Memory Cards" and "Serial
 * Interfaces SIO", https://psx-spx.consoledev.net/serialinterfacessio/):
 * - 0x1F801040 DR (1F801040h JOY_RX_DATA R / JOY_TX_DATA W)
 * - 0x1F801044 SR (STATUS, read-only)
 * - 0x1F801048 MR (MODE, R/W, stored 013Fh mask; bit 8 CPOL)
 * - 0x1F80104A CR (CTRL, 16-bit at 4Ah)
 * - 0x1F80104E BAUD (16-bit)
 * - 0x1F801050-0x1F80105F: SIO1 is a clear stub.
 *
 * JOY_STAT bits modelled (PSX-SPX JOY_STAT): 0 TX Ready Flag 1, 1 RX FIFO
 * not empty, 2 TX Ready Flag 2 (idle), 7 /ACK input level (0=high, 1=low;
 * DSR wired to /ACK), 9 Interrupt Request (sticky, IRQ7). Bits 3-6, 8, 10
 * are zero; bits 11-31 baud timer are returned as 0.
 *
 * JOY_CTRL bits: 0 TXEN, 1 /JOY Select (0=high/deselected, 1=selected low),
 * 2 RXEN, 4 ACK/IRQ clear (write 1 clears JOY_STAT.9 and error flags, write
 * only), 6 RESET/INTRST (reset most JOY registers, write only), 8-9 RX IRQ
 * mode, 10 TX IRQ enable, 11 RX IRQ enable, 12 ACK IRQ enable (DSRIEN),
 * 13 slot select (0=port1, 1=port2). Stored bits: 0-2 and 8-13 (3F07h).
 * TX/RX FIFO interrupts are stored but not generated; only the /ACK (DSR)
 * interrupt is wired to I_STAT.7.
 *
 * Transfer model:
 * - Writing DR starts a byte transfer ONLY when CTRL.1 (Select) is active
 *   (low) and CTRL.0 TXEN is set. Otherwise the write is ignored and counted
 *   in `ignoredTransfers` (negative-test case "transfer only while Select is
 *   started").
 * - The transfer completes after SIO_ACK_DELAY_CYCLES CPU cycles. This delay
 *   is an explicit MODEL VALUE, not the hardware /ACK delay: PSX-SPX says the
 *   PSX kernel ignores /ACK within the first 2-3 us (~68-100 CPU cycles) after
 *   the last SCK edge, controller /ACK low is "around 100 clk cycles" and
 *   measurements show /ACK falling ~1613-1755 cycles after a JOY_DATA write
 *   (byte transfer ~1194-1226 cycles at SCK 250 kHz). Hardware byte/bit timing
 *   (SCK 250 kHz, 8 bits at JOY_BAUD, ~1084 cycles data) is not modelled.
 *   Upon completion the pad response byte is pushed into the 8-entry RX FIFO;
 *   if the pad returned /ACK, JOY_STAT.7 (DSR) goes high for
 *   SIO_ACK_PULSE_CYCLES=100 (PSX-SPX: >= 2 us / "around 100 clk cycles";
 *   measured 90-152 cycles, so this is an empirically supported model
 *   value), and if CTRL.12 DSRIEN is
 *   set JOY_STAT.9 is set and the IRQ7 line goes active. JOY_STAT.9 is
 *   cleared only by CTRL.4 (ACK/IRQ clear) or CTRL.6 reset. Clearing
 *   CTRL.4 while /ACK is still low is immediately allowed here; the PSX-SPX
 *   hardware glitch ("cannot acknowledge JOY_STAT.9 while /ACK input is still
 *   low") is documented as not modelled.
 * - DR reads pop the oldest RX byte (8-bit read one entry; 16-bit read one
 *   entry plus preview of the next in bits 8-15; 32-bit read four entries),
 *   matching the PSX-SPX FIFO preview notes. Empty reads return FFh.
 * - Clearing Select aborts a pending byte and reselecting restarts the pad
 *   protocol session (address byte expected first), model assumption.
 * - SIO1 reads return 0, writes are ignored, and both record a clear message
 *   in `lastMessage`/`stubMessages` and increment `stubAccesses`.
 */
import { Pads, PAD_HIZ_BYTE } from './Pads.js';
import { MemoryCard, MEMORY_CARD_ADDRESS } from './MemoryCard.js';

/** Versioned SIO save-state block (Round 47, save-state v5). */
export const SIO_SAVE_STATE_SYSTEM = 'PSX';
export const SIO_SAVE_STATE_BLOCK = 'sio';
export const SIO_SAVE_STATE_VERSION = 1;

export const PSX_SIO_BASE = 0x1f801040;
export const PSX_SIO_END = 0x1f80105f;
export const PSX_SIO0_BASE = 0x1f801040;
export const PSX_SIO1_BASE = 0x1f801050;

/** Model value, not the hardware /ACK time (see header; measured /ACK fall ~1613-1755 cycles after DR write). */
export const SIO_ACK_DELAY_CYCLES = 100;
/** Model value supported by PSX-SPX (~100 clk cycles, >=2 us) and measurements (90-152 cycles). */
export const SIO_ACK_PULSE_CYCLES = 100;

export const SIO_REGISTER = Object.freeze({
  DR: 0x00,
  SR: 0x04,
  MR: 0x08,
  CR: 0x0a,
  BAUD: 0x0e,
});

export const SIO_STATUS = Object.freeze({
  TX_READY: 0x0001,
  RX_READY: 0x0002,
  TX_EMPTY: 0x0004,
  PARITY_ERROR: 0x0008,
  ACK_LOW: 0x0080,
  DSR: 0x0080,
  IRQ: 0x0200,
});

export const SIO_CTRL = Object.freeze({
  TX_ENABLE: 0x0001,
  SELECT: 0x0002,
  RX_ENABLE: 0x0004,
  ACK_CLEAR: 0x0010,
  ERRRST: 0x0010,
  RESET: 0x0040,
  INTRST: 0x0040,
  RX_IRQ_MODE_MASK: 0x0300,
  TX_IRQ_ENABLE: 0x0400,
  RX_IRQ_ENABLE: 0x0800,
  ACK_IRQ_ENABLE: 0x1000,
  DSRIEN: 0x1000,
  PORT_SELECT: 0x2000,
  STORED_MASK: 0x3f07,
});

export const SIO_MODE_MASK = 0x013f; // bits 0-5 baud factor, bit 8 CPOL; bits 6-7 read 0
export const SIO_RX_FIFO_SIZE = 8;

export const SIO_NOT_MODELLED = Object.freeze([
  'bit-level serial timing (SCK 250 kHz, CPOL/CPHA, BAUD reload/factor timer) is not modelled; transfers complete after the model delay SIO_ACK_DELAY_CYCLES=100 CPU cycles (not the hardware /ACK timing: PSX-SPX says kernel ignores /ACK for 2-3 us, measured /ACK fall ~1613-1755 cycles after DR write, byte transfer ~1194-1226 cycles)',
  'JOY_STAT.7 /ACK pulse length is the model value SIO_ACK_PULSE_CYCLES=100 CPU cycles (PSX-SPX "around 100 clk cycles"/>=2 us, measurements 90-152 cycles)',
  'JOY_STAT.9 cannot be acknowledged while /ACK is still low on hardware (PSX-SPX glitch); this model allows CTRL.4 at any time',
  'TX/RX FIFO interrupts (CTRL.10/11/8-9) are stored but do not request IRQ; only the /ACK interrupt (CTRL.12 -> IRQ7) is wired',
  'TXEN latching after a DR write and RXEN "force high" timing are simplified; transfer requires CTRL.1 Select and CTRL.0 TXEN at DR write time',
  'CTRL.6 reset resets MODE/BAUD/CTRL too (PSX-SPX says "most JOY_registers"; exact set is an assumption)',
  '32-bit SIO0 accesses pack MODE/CTRL (or BAUD in the upper half at 0Ch) as a model; PSX-SPX marks them CROP',
  'SIO1 is a stub with a clear message (no serial port 1 registers/FIFO)',
]);

export const SIO1_STUB_MESSAGE = 'SIO1 (0x1F801050-0x1F80105F) is not implemented in the PSX foundation (stub): serial port 1 accesses are ignored';

export class PsxSio {
  /**
   * @param {{pads?: Pads, onIrqLine?: (active:boolean)=>void}} [options]
   */
  constructor(options = {}) {
    this.pads = options.pads ?? new Pads();
    // Round 50: one memory card per controller port; port 1 has a card, port 2 is empty.
    if (Array.isArray(options.cards)) {
      this.cards = [0, 1].map((index) => (options.cards[index] instanceof MemoryCard
        ? options.cards[index]
        : options.cards[index] ? new MemoryCard(options.cards[index]) : null));
    } else {
      this.cards = [new MemoryCard(), null];
    }
    this.onIrqLine = typeof options.onIrqLine === 'function' ? options.onIrqLine : () => {};
    this.lastMessage = '';
    this.stubMessages = [];
    this.stubAccesses = 0;
    this.transfers = 0;
    this.ignoredTransfers = 0;
    this.acks = 0;
    this.bytesWritten = 0;
    this.cardMissing = 0;
    this.cardResponses = 0;
    this.sessionDevice = null;
    this.lastExchange = null;
    this.reset();
  }

  reset() {
    this.mode = 0;
    this.ctrl = 0;
    this.baud = 0;
    this.rxFifo = [];
    this.pending = null;
    this.dsrTicks = 0;
    this.parityError = false;
    this.irqFlag = false;
    this.sessionDevice = null;
    this.ignored8BitWrites = 0;
    this.ignored8BitReads = 0;
    for (const card of this.cards ?? []) {
      if (card) card.resetSession();
    }
    this.onIrqLine(false);
    return this;
  }

  _softReset() {
    this.mode = 0;
    this.baud = 0;
    this.ctrl = 0;
    this.rxFifo = [];
    this.pending = null;
    this.dsrTicks = 0;
    this.parityError = false;
    this.sessionDevice = null;
    for (const card of this.cards ?? []) {
      if (card) card.resetSession();
    }
    this._setIrqFlag(false);
  }

  _setIrqFlag(value) {
    const next = !!value;
    if (next === this.irqFlag) return;
    this.irqFlag = next;
    this.onIrqLine(this.irqFlag);
  }

  _note(message) {
    this.lastMessage = message;
    this.stubMessages.push(message);
    if (this.stubMessages.length > 64) this.stubMessages.shift();
  }

  _stubAccess(operation, offset, value) {
    this.stubAccesses++;
    const valueText = value === undefined ? '' : ` = 0x${(Number(value) >>> 0).toString(16)}`;
    this._note(`${SIO1_STUB_MESSAGE} (${operation} offset 0x${(Number(offset) >>> 0).toString(16)}${valueText})`);
  }

  // ---- SIO0 register state -------------------------------------------------

  _status() {
    let status = 0;
    if (!this.pending) status |= SIO_STATUS.TX_READY;
    if (this.rxFifo.length > 0) status |= SIO_STATUS.RX_READY;
    if (!this.pending) status |= SIO_STATUS.TX_EMPTY;
    if (this.parityError) status |= SIO_STATUS.PARITY_ERROR;
    if (this.dsrTicks > 0) status |= SIO_STATUS.DSR;
    if (this.irqFlag) status |= SIO_STATUS.IRQ;
    return status >>> 0;
  }

  _writeDr(byte) {
    const value = Number(byte) & 0xff;
    this.bytesWritten++;
    const select = (this.ctrl & SIO_CTRL.SELECT) !== 0;
    const txEnable = (this.ctrl & SIO_CTRL.TX_ENABLE) !== 0;
    if (!select || !txEnable) {
      this.ignoredTransfers++;
      const reason = !select
        ? 'Select (CTRL.1) is not active'
        : 'TXEN (CTRL.0) is not set';
      this._note(`SIO0 DR write 0x${value.toString(16)} ignored: ${reason} (transfer requires Select and TXEN)`);
      return;
    }
    const port = (this.ctrl & SIO_CTRL.PORT_SELECT) !== 0 ? 1 : 0;
    // Writing while a byte is pending overwrites the old pending byte (PSX-SPX).
    this.pending = { byte: value, remaining: SIO_ACK_DELAY_CYCLES, port };
  }

  _completeTransfer() {
    const pending = this.pending;
    this.pending = null;
    if (!pending) return;
    this.transfers++;
    const pad = this.pads.get(pending.port);
    const card = this.cards?.[pending.port] ?? null;
    // Round 50: session routing. The first byte 81h addresses a memory card;
    // any other first byte selects the controller pad for the whole session.
    if (this.sessionDevice === null) {
      if (pending.byte === MEMORY_CARD_ADDRESS) {
        this.sessionDevice = 'card';
        if (card) {
          card.resetSession();
          // resetSession clears the protocol state; replay this first byte.
        }
      } else {
        this.sessionDevice = 'pad';
      }
    }
    let result;
    if (this.sessionDevice === 'card') {
      if (card) {
        result = card.exchange(pending.byte);
        this.cardResponses++;
      } else {
        result = { response: 0xff, ack: false, addressed: false, device: 'card-missing' };
        this.cardMissing++;
      }
    } else {
      result = { response: PAD_HIZ_BYTE, ack: false, addressed: false, device: 'pad' };
      if (pad && typeof pad.exchange === 'function') result = pad.exchange(pending.byte);
    }
    this._pushRx(result.response & 0xff);
    this.lastExchange = { sent: pending.byte, port: pending.port, ...result };
    if (result.ack) {
      this.acks++;
      this.dsrTicks = SIO_ACK_PULSE_CYCLES;
      if ((this.ctrl & SIO_CTRL.DSRIEN) !== 0) this._setIrqFlag(true);
    }
  }

  _pushRx(byte) {
    this.rxFifo.push(byte & 0xff);
    if (this.rxFifo.length > SIO_RX_FIFO_SIZE) this.rxFifo.shift();
  }

  _popRx() {
    if (this.rxFifo.length === 0) return 0xff;
    return this.rxFifo.shift() & 0xff;
  }

  _readDr16() {
    // 16-bit read removes only ONE FIFO entry (PSX-SPX); next byte is preview.
    const first = this._popRx();
    const preview = this.rxFifo.length > 0 ? this.rxFifo[0] : 0xff;
    return (first | (preview << 8)) & 0xffff;
  }

  _readDr32() {
    // 32-bit read removes up to FOUR FIFO entries (PSX-SPX).
    let value = 0;
    for (let i = 0; i < 4; i++) value |= this._popRx() << (i * 8);
    return value >>> 0;
  }

  _writeCtrl(raw) {
    const value = Number(raw) & 0xffff;
    if ((value & SIO_CTRL.INTRST) !== 0) {
      this._softReset();
      return;
    }
    const oldSelect = (this.ctrl & SIO_CTRL.SELECT) !== 0;
    this.ctrl = value & SIO_CTRL.STORED_MASK;
    if ((value & SIO_CTRL.ERRRST) !== 0) {
      this.parityError = false;
      this._setIrqFlag(false);
    }
    const newSelect = (this.ctrl & SIO_CTRL.SELECT) !== 0;
    const port = (this.ctrl & SIO_CTRL.PORT_SELECT) !== 0 ? 1 : 0;
    if (oldSelect && !newSelect) {
      // Deselect aborts a pending byte (model assumption).
      this.pending = null;
      const card = this.cards?.[(this.ctrl & SIO_CTRL.PORT_SELECT) !== 0 ? 1 : 0] ?? null;
      if (card) card.resetSession();
      this.sessionDevice = null;
    } else if (!oldSelect && newSelect) {
      this.pads.beginSession(port);
      const card = this.cards?.[port] ?? null;
      if (card) card.resetSession();
      this.sessionDevice = null;
    }
  }

  // ---- ticking -------------------------------------------------------------

  /** Advance SIO0 timers by elapsed CPU cycles. */
  tick(cpuCycles = 1) {
    let remaining = Math.max(0, Number(cpuCycles) || 0);
    while (remaining > 0) {
      if (this.pending) {
        const step = Math.min(remaining, this.pending.remaining);
        this.pending.remaining -= step;
        remaining -= step;
        if (this.pending.remaining <= 0) this._completeTransfer();
        if (remaining === 0) break;
      }
      if (this.dsrTicks > 0) {
        const step = Math.min(remaining, this.dsrTicks);
        this.dsrTicks -= step;
        remaining -= step;
        if (remaining === 0) break;
      }
      if (!this.pending && this.dsrTicks <= 0) break;
    }
  }

  // ---- bus access ----------------------------------------------------------

  read8(offset) {
    const off = (Number(offset) >>> 0) & 0x1f;
    if (off >= 0x10) {
      this._stubAccess('read8', off);
      return 0;
    }
    if (off === 0) return this._popRx();
    if (off === 1) return 0;
    const reg = off & 0x0e;
    let value;
    if (reg === 0x04) value = this._status();
    else if (reg === 0x08) value = this.mode & SIO_MODE_MASK;
    else if (reg === 0x0a) value = this.ctrl & SIO_CTRL.STORED_MASK;
    else if (reg === 0x0e) value = this.baud & 0xffff;
    else return 0;
    return (value >>> ((off & 1) * 8)) & 0xff;
  }

  read16(offset) {
    const off = (Number(offset) >>> 0) & 0x1f;
    if (off >= 0x10) {
      this._stubAccess('read16', off);
      return 0;
    }
    if (off < 4) return this._readDr16();
    const reg = off & 0x0e;
    if (reg === 0x04) return this._status() & 0xffff;
    if (reg === 0x08) return this.mode & SIO_MODE_MASK;
    if (reg === 0x0a) return this.ctrl & SIO_CTRL.STORED_MASK;
    if (reg === 0x0e) return this.baud & 0xffff;
    return 0;
  }

  read32(offset) {
    const off = (Number(offset) >>> 0) & 0x1f;
    if (off >= 0x10) {
      this._stubAccess('read32', off);
      return 0;
    }
    if (off < 4) return this._readDr32();
    if ((off & 0x0c) === 0x04) return this._status() >>> 0;
    if ((off & 0x0c) === 0x08) return ((this.mode & SIO_MODE_MASK) | ((this.ctrl & SIO_CTRL.STORED_MASK) << 16)) >>> 0;
    if ((off & 0x0c) === 0x0c) return ((this.baud & 0xffff) << 16) >>> 0;
    return 0;
  }

  write8(offset, physicalOrValue, maybeValue) {
    const value = Number(maybeValue === undefined ? physicalOrValue : maybeValue) & 0xff;
    const off = (Number(offset) >>> 0) & 0x1f;
    if (off >= 0x10) {
      this._stubAccess('write8', off, value);
      return;
    }
    if (off === 0) {
      this._writeDr(value);
      return;
    }
    if (off === 1) return;
    const reg = off & 0x0e;
    const high = (off & 1) !== 0;
    if (reg === 0x04) return; // STATUS read-only
    if (reg === 0x08) {
      this.mode = high ? ((this.mode & 0x00ff) | (value << 8)) & SIO_MODE_MASK : ((this.mode & 0xff00) | value) & SIO_MODE_MASK;
    } else if (reg === 0x0a) {
      const next = high ? ((this.ctrl & 0x00ff) | (value << 8)) : ((this.ctrl & 0xff00) | value);
      this._writeCtrl(next);
    } else if (reg === 0x0e) {
      this.baud = high ? ((this.baud & 0x00ff) | (value << 8)) : ((this.baud & 0xff00) | value);
    }
  }

  write16(offset, physicalOrValue, maybeValue) {
    const value = Number(maybeValue === undefined ? physicalOrValue : maybeValue) & 0xffff;
    const off = (Number(offset) >>> 0) & 0x1f;
    if (off >= 0x10) {
      this._stubAccess('write16', off, value);
      return;
    }
    if (off < 4) {
      this._writeDr(value & 0xff);
      return;
    }
    const reg = off & 0x0e;
    if (reg === 0x04) return; // STATUS read-only
    if (reg === 0x08) this.mode = value & SIO_MODE_MASK;
    else if (reg === 0x0a) this._writeCtrl(value);
    else if (reg === 0x0e) this.baud = value & 0xffff;
  }

  write32(offset, physicalOrValue, maybeValue) {
    const value = Number(maybeValue === undefined ? physicalOrValue : maybeValue) >>> 0;
    const off = (Number(offset) >>> 0) & 0x1f;
    if (off >= 0x10) {
      this._stubAccess('write32', off, value);
      return;
    }
    if (off < 4) {
      this._writeDr(value & 0xff);
      return;
    }
    if ((off & 0x0c) === 0x08) {
      this.mode = value & SIO_MODE_MASK;
      this._writeCtrl((value >>> 16) & 0xffff);
    } else if ((off & 0x0c) === 0x0c) {
      this.baud = (value >>> 16) & 0xffff;
    }
  }

  /** Versioned SIO block: SIO0 registers/FIFOs/timers/IRQ, SIO1 stub and counters. */
  saveState() {
    return {
      system: SIO_SAVE_STATE_SYSTEM,
      block: SIO_SAVE_STATE_BLOCK,
      version: SIO_SAVE_STATE_VERSION,
      state: {
        mode: this.mode & 0xffff,
        ctrl: this.ctrl & 0xffff,
        baud: this.baud & 0xffff,
        rxFifo: this.rxFifo.map((byte) => Number(byte) & 0xff),
        pending: this.pending ? {
          byte: Number(this.pending.byte) & 0xff,
          remaining: Math.max(0, Math.trunc(Number(this.pending.remaining) || 0)),
          port: Number(this.pending.port) & 1,
        } : null,
        dsrTicks: Math.max(0, Math.trunc(Number(this.dsrTicks) || 0)),
        parityError: !!this.parityError,
        irqFlag: !!this.irqFlag,
        ignored8BitWrites: this.ignored8BitWrites,
        ignored8BitReads: this.ignored8BitReads,
        lastMessage: this.lastMessage,
        stubMessages: [...this.stubMessages],
        stubAccesses: this.stubAccesses,
        transfers: this.transfers,
        ignoredTransfers: this.ignoredTransfers,
        acks: this.acks,
        bytesWritten: this.bytesWritten,
        cardMissing: this.cardMissing,
        cardResponses: this.cardResponses,
        sessionDevice: this.sessionDevice,
        cards: (this.cards ?? []).map((card) => (card ? card.saveState() : null)),
        lastExchange: this.lastExchange ? JSON.parse(JSON.stringify(this.lastExchange)) : null,
      },
    };
  }

  loadState(block) {
    if (!block || typeof block !== 'object') return false;
    const blockName = typeof block.block === 'string' ? block.block.toLowerCase() : '';
    if (blockName && blockName !== SIO_SAVE_STATE_BLOCK && blockName !== 'psx_sio') {
      throw new RangeError(`Unsupported PSX save-state block '${block.block}' for SIO`);
    }
    const version = Number(block.version ?? 0);
    if (version > SIO_SAVE_STATE_VERSION) {
      throw new RangeError(`Unsupported SIO save-state version ${version} (max ${SIO_SAVE_STATE_VERSION})`);
    }
    const state = block.state && typeof block.state === 'object' ? block.state : block;
    if (!state || typeof state !== 'object') return false;
    const num = (value, fallback = 0) => {
      const number = Number(value);
      return Number.isFinite(number) ? number : fallback;
    };
    const count = (value) => Math.max(0, Math.trunc(num(value)));
    this.reset();
    this.mode = num(state.mode) & SIO_MODE_MASK;
    this.ctrl = num(state.ctrl) & SIO_CTRL.STORED_MASK;
    this.baud = num(state.baud) & 0xffff;
    this.rxFifo = Array.isArray(state.rxFifo)
      ? state.rxFifo.slice(-SIO_RX_FIFO_SIZE).map((byte) => num(byte) & 0xff)
      : [];
    this.pending = state.pending && typeof state.pending === 'object'
      ? {
        byte: num(state.pending.byte) & 0xff,
        remaining: Math.max(0, Math.trunc(num(state.pending.remaining))),
        port: num(state.pending.port) & 1,
      }
      : null;
    this.dsrTicks = count(state.dsrTicks);
    this.parityError = !!state.parityError;
    this.irqFlag = !!state.irqFlag;
    this.ignored8BitWrites = count(state.ignored8BitWrites);
    this.ignored8BitReads = count(state.ignored8BitReads);
    this.lastMessage = typeof state.lastMessage === 'string' ? state.lastMessage : '';
    this.stubMessages = Array.isArray(state.stubMessages)
      ? state.stubMessages.filter((message) => typeof message === 'string').slice(-64)
      : [];
    this.stubAccesses = count(state.stubAccesses);
    this.transfers = count(state.transfers);
    this.ignoredTransfers = count(state.ignoredTransfers);
    this.acks = count(state.acks);
    this.bytesWritten = count(state.bytesWritten);
    this.cardMissing = count(state.cardMissing);
    this.cardResponses = count(state.cardResponses);
    this.sessionDevice = state.sessionDevice === 'card' || state.sessionDevice === 'pad' ? state.sessionDevice : null;
    if (Array.isArray(state.cards)) {
      this.cards = [0, 1].map((index) => {
        const cardState = state.cards[index];
        if (cardState === undefined && index === 1) return null;
        if (!cardState) return index === 1 ? null : new MemoryCard();
        return new MemoryCard().loadState(cardState);
      });
    } else {
      // Old v5 states without cards: power-on default card on port 1, empty port 2.
      this.cards = [new MemoryCard(), null];
    }
    this.lastExchange = state.lastExchange && typeof state.lastExchange === 'object'
      ? JSON.parse(JSON.stringify(state.lastExchange))
      : null;
    if (this.irqFlag) this.onIrqLine(true);
    return true;
  }
}

export { PsxSio as Sio };
