/**
 * PolyCore – PlayStation 1 controller ports and digital pad protocol.
 *
 * Sources:
 * - PSX-SPX "Controllers and Memory Cards"
 *   (https://psx-spx.consoledev.net/controllersandmemorycards/):
 *   address byte 01h = standard controller, command 42h = read digital pad,
 *   response bytes 41h (ID low), 5Ah (ID high), two active-low button bytes
 *   (0 = pressed): bit0 Select, bit1 L3, bit2 R3, bit3 Start, bit4 Up,
 *   bit5 Right, bit6 Down, bit7 Left, bit8 L2, bit9 R2, bit10 L1, bit11 R1,
 *   bit12 Triangle, bit13 Circle, bit14 Cross, bit15 Square.
 * - Response to the address byte is Hi-Z (read as FFh, documented assumption;
 *   the data line is pulled high). The device pulls /ACK low after the address
 *   byte and after each byte for which another response byte follows; the last
 *   button byte gets no /ACK (PSX-SPX controller signals).
 * - The address byte is only answered by a device when /CS is selected and the
 *   address matches 01h; other commands (memory card 81h etc.) are not
 *   modelled and abort with no /ACK and FFh.
 */
export const PAD_PORT_COUNT = 2;

/** Versioned controller-port save-state block (Round 47, save-state v5). */
export const PAD_SAVE_STATE_SYSTEM = 'PSX';
export const PAD_SAVE_STATE_BLOCK = 'pads';
export const PAD_SAVE_STATE_VERSION = 1;
export const PAD_ADDRESS = 0x01;
export const PAD_READ_COMMAND = 0x42;
export const PAD_ID_DIGITAL_LOW = 0x41;
export const PAD_ID_DIGITAL_HIGH = 0x5a;
export const PAD_ID_DIGITAL = 0x5a41;
export const PAD_HIZ_BYTE = 0xff;

export const PAD_BUTTON = Object.freeze({
  SELECT: 0x0001,
  L3: 0x0002,
  R3: 0x0004,
  START: 0x0008,
  UP: 0x0010,
  RIGHT: 0x0020,
  DOWN: 0x0040,
  LEFT: 0x0080,
  L2: 0x0100,
  R2: 0x0200,
  L1: 0x0400,
  R1: 0x0800,
  TRIANGLE: 0x1000,
  CIRCLE: 0x2000,
  CROSS: 0x4000,
  SQUARE: 0x8000,
});

export const PAD_NOT_MODELLED = Object.freeze([
  'memory cards (81h), analog controllers (73h), multitap, mouse and lightgun protocols',
  'bit-level serial clock timing (SCK 250 kHz, CPOL/CPHA); transfers are modelled per byte',
  'config mode and vibration/rumble commands',
  'Hi-Z response to the address byte is read as FFh (assumption)',
]);

/**
 * Standard digital controller (ID 5A41h). Buttons are active-low; default
 * 0xFFFF means no button pressed.
 */
export class DigitalPad {
  constructor(options = {}) {
    this.buttons = (options.buttons ?? 0xffff) & 0xffff;
    this.address = (options.address ?? PAD_ADDRESS) & 0xff;
    this.state = 0;
    this.sessions = 0;
  }

  resetSession() {
    this.state = 0;
    this.sessions++;
  }

  /** Replace the active-low button mask (0 = pressed). */
  setButtons(mask) {
    this.buttons = Number(mask) & 0xffff;
  }

  /** Press (true) or release (false) one PAD_BUTTON mask (e.g. PAD_BUTTON.START). */
  setButton(mask, pressed) {
    const bitMask = Number(mask) & 0xffff;
    if (pressed) this.buttons = (this.buttons & ~bitMask) & 0xffff;
    else this.buttons = (this.buttons | bitMask) & 0xffff;
  }

  get pressedMask() {
    return (~this.buttons) & 0xffff;
  }

  get selected() {
    return this.state === 1;
  }

  get addressed() {
    return this.state >= 1;
  }

  /**
   * Exchange one byte with the host while /CS is selected.
   * @returns {{response:number, ack:boolean, addressed:boolean}}
   */
  exchange(byte) {
    const value = Number(byte) & 0xff;
    switch (this.state) {
      case 0: // idle / wait for address
        if (value === this.address) {
          this.state = 1;
          return { response: PAD_HIZ_BYTE, ack: true, addressed: true };
        }
        return { response: PAD_HIZ_BYTE, ack: false, addressed: false };
      case 1: // command
        if (value === PAD_READ_COMMAND) {
          this.state = 2;
          return { response: PAD_ID_DIGITAL_LOW, ack: true, addressed: true };
        }
        this.state = 0;
        return { response: PAD_HIZ_BYTE, ack: false, addressed: false };
      case 2: // ID high
        this.state = 3;
        return { response: PAD_ID_DIGITAL_HIGH, ack: true, addressed: true };
      case 3: // buttons low
        this.state = 4;
        return { response: this.buttons & 0xff, ack: true, addressed: true };
      case 4: // buttons high (last byte, no /ACK)
        this.state = 5;
        return { response: (this.buttons >>> 8) & 0xff, ack: false, addressed: true };
      default: // done until next /CS selection
        return { response: PAD_HIZ_BYTE, ack: false, addressed: true };
    }
  }
}

/** Both controller ports; port 1 (index 0) has a digital pad by default. */
export class Pads {
  constructor(options = {}) {
    this.ports = [null, null];
    if (options.port1 !== null) {
      this.attach(0, options.port1 ?? new DigitalPad());
    }
    if (options.port2) this.attach(1, options.port2);
  }

  attach(portIndex, pad = new DigitalPad()) {
    const index = Number(portIndex) | 0;
    if (index < 0 || index >= PAD_PORT_COUNT) throw new RangeError(`Invalid controller port ${portIndex}`);
    this.ports[index] = pad;
    return pad;
  }

  detach(portIndex) {
    const index = Number(portIndex) | 0;
    if (index < 0 || index >= PAD_PORT_COUNT) return false;
    const had = this.ports[index] !== null;
    this.ports[index] = null;
    return had;
  }

  get(portIndex) {
    const index = Number(portIndex) | 0;
    if (index < 0 || index >= PAD_PORT_COUNT) return null;
    return this.ports[index] ?? null;
  }

  /** Called by SIO0 when /CS (SELECT) becomes active for a port. */
  beginSession(portIndex) {
    const pad = this.get(portIndex);
    if (pad && typeof pad.resetSession === 'function') pad.resetSession();
  }

  /** Power-on controller ports: digital pad on port 1, port 2 empty. */
  reset() {
    this.ports = [new DigitalPad(), null];
    return this;
  }

  /** Versioned controller block: both ports with buttons and pad protocol state. */
  saveState() {
    const ports = this.ports.map((pad) => {
      if (!pad || typeof pad !== 'object') return null;
      return {
        buttons: Number(pad.buttons) & 0xffff,
        address: Number(pad.address) & 0xff,
        state: Math.max(0, Math.trunc(Number(pad.state) || 0)),
        sessions: Math.max(0, Math.trunc(Number(pad.sessions) || 0)),
      };
    });
    return {
      system: PAD_SAVE_STATE_SYSTEM,
      block: PAD_SAVE_STATE_BLOCK,
      version: PAD_SAVE_STATE_VERSION,
      state: { portCount: PAD_PORT_COUNT, ports },
    };
  }

  loadState(block) {
    if (!block || typeof block !== 'object') return false;
    const blockName = typeof block.block === 'string' ? block.block.toLowerCase() : '';
    if (blockName && blockName !== PAD_SAVE_STATE_BLOCK && blockName !== 'psx_pads' && blockName !== 'pad') {
      throw new RangeError(`Unsupported PSX save-state block '${block.block}' for pads`);
    }
    const version = Number(block.version ?? 0);
    if (version > PAD_SAVE_STATE_VERSION) {
      throw new RangeError(`Unsupported pads save-state version ${version} (max ${PAD_SAVE_STATE_VERSION})`);
    }
    const state = block.state && typeof block.state === 'object' ? block.state : block;
    if (!state || typeof state !== 'object') return false;
    const ports = Array.isArray(state.ports) ? state.ports : [];
    for (let i = 0; i < PAD_PORT_COUNT; i++) {
      const raw = ports[i];
      if (!raw || typeof raw !== 'object') {
        this.ports[i] = null;
        continue;
      }
      // Restore into an existing pad object so callers that hold a reference
      // see the restored buttons/session state.
      let pad = this.ports[i];
      if (!pad || typeof pad !== 'object') pad = new DigitalPad();
      pad.buttons = Number(raw.buttons) & 0xffff;
      pad.address = raw.address === undefined ? PAD_ADDRESS : Number(raw.address) & 0xff;
      pad.state = Math.max(0, Math.trunc(Number(raw.state) || 0));
      pad.sessions = Math.max(0, Math.trunc(Number(raw.sessions) || 0));
      this.ports[i] = pad;
    }
    return true;
  }
}
